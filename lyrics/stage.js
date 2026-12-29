/**
 * Lyrics mode. Every line is a poster standing somewhere in a 3D space, and a
 * camera travels from one to the next. Words appear as they are sung, and a
 * held note stretches its word. How much a word is stressed decides its size,
 * its weight, and how the camera moves.
 *
 * A new poster is joined to an edge of the last one like a page of a folding
 * screen. Seen from in front, two joined pages can't cover each other, whatever
 * the angle between them, so the old line stays readable beside the new one.
 *
 * Letters are projected one by one, so perspective is real while the text
 * stays sharp at any size.
 */
class LyricsStage {
  static WIDTH = 1000; // poster width in world units; everything is relative
  static FONT = '"Archivo", system-ui, sans-serif';
  /** Shown before any music is connected, so the mode can be seen working. */
  static SAMPLE = [
    [0.4, "Midnight on the pavement"],
    [2.2, "I been running through the rain"],
    [4.2, "Painting every PICTURE"],
    [6.0, "with the pressure in my brain"],
    [8.2, "Every little window"],
    [9.8, "got a story and a stain"],
    [11.8, "Heavy metal medals on a RENTAL chain", 1.8], // held for 1.8 s
    [16.2, ""],
  ];

  constructor(palette) {
    this.palette = palette;
    this.rhymes = new RhymeFinder();
    /** "auto" (rap only), "always" or "off" */
    this.rhymeMode = "auto";
    /** Seconds added to the song position, for lyrics that run early or late */
    this.offset = 0;
    this.lines = [];
    this.dust = Array.from({ length: 160 }, () => [
      Math.random(),
      Math.random(),
      Math.random(),
      0.4 + Math.random() * 0.6,
    ]);
    this.setLines([]);
  }

  /** Loads what the mode needs. Safe to call repeatedly. */
  prepare() {
    this._ready ??= Promise.all([
      this.rhymes.load(),
      ...["300", "900"].map((w) =>
        document.fonts.load(`${w} 40px "Archivo"`).catch(() => {}),
      ),
    ]).then(() => {
      // Measured or matched before loading finished: do it again
      this.setLines(this.lines);
    });
    return this._ready;
  }

  setLines(lines, { live = false } = {}) {
    this.lines = lines;
    this.live = live;
    for (const line of lines) for (const w of line.words) w.rhyme = undefined;
    this._annotated = -1;
    this.posters = [];
    this.current = null;
    this.camera = null;
    this._refresh();
  }

  static sampleLines() {
    const rows = LyricsStage.SAMPLE;
    return rows.slice(0, -1).map(([start, text, held = 0], i) => {
      const words = spreadWords(text, start, rows[i + 1][0] - held);
      words.at(-1).end += held;
      return { start, end: words.at(-1).end, words };
    });
  }

  /** Finds rhymes and stress again when the words have changed. */
  _refresh() {
    const version = this.lines.reduce(
      (sum, l) => sum + (l.revision ?? 0) + l.words.length,
      this.lines.length,
    );
    if (version === this._annotated) return;
    this._annotated = version;
    const recent = this.live ? this.lines.slice(-8) : this.lines;
    const sung = recent.filter((l) => !l.title);
    this.rhymes.annotate(sung);
    this.isRap = LyricsStage.soundsLikeRap(sung);
    for (const line of recent) this._stress(line);
  }

  /** Rap packs in more syllables per second than singing does. */
  static soundsLikeRap(lines) {
    const rates = lines
      .filter((l) => l.words.length > 2 && l.end > l.start)
      .map(
        (l) =>
          l.words.reduce((n, w) => n + countSyllables(w.text), 0) /
          (l.end - l.start),
      )
      .sort((a, b) => a - b);
    return rates.length > 0 && rates[rates.length >> 1] >= 3.7;
  }

  /** Gives each word a stress of 0..1 from meaning, place, rhyme and length. */
  _stress(line) {
    const { words } = line;
    const seconds = words.map(
      (w) => (w.end - w.start) / countSyllables(w.text),
    );
    const usual = [...seconds].sort((a, b) => a - b)[seconds.length >> 1] || 1;
    words.forEach((word, i) => {
      const filler = RhymeFinder.FILLER.has(word.text.toLowerCase());
      const letters = word.text.replace(/[^\p{L}]/gu, "");
      const shouted =
        letters.length > 2 && letters === letters.toUpperCase() &&
        letters !== letters.toLowerCase();
      let stress = filler ? 0.05 : 0.3 + Math.min(0.15, letters.length * 0.015);
      if (i === words.length - 1) stress += 0.2;
      if (word.rhyme >= 0) stress += 0.15;
      if (!this.live && !line.byLine && !word.guessed && seconds[i] > usual * 1.6) {
        stress += 0.25;
      }
      if (shouted || /!/.test(word.text)) stress += 0.4;
      word.stress = clamp01(stress);
    });
    const top = Math.max(...words.map((w) => w.stress));
    line.hero = top >= 0.5 ? words.findIndex((w) => w.stress === top) : -1;
  }

  _font(stress) {
    const weight = 300 + Math.round(stress * 6) * 100;
    const stretch = stress > 0.6 ? "expanded" : stress > 0.25 ? "normal" : "condensed";
    return `${weight} ${stretch} 100px ${LyricsStage.FONT}`;
  }

  /** Measures a word at 100px and keeps each letter's offset (with kerning). */
  _measure(ctx, line, word) {
    const { stress } = word;
    const text = word.text.toUpperCase();
    const font = this._font(stress);
    ctx.font = font;
    // Scripts whose letters join up have to be drawn as one piece
    const joined = /[\u0590-\u08ff\u0900-\u0dff]/.test(text);
    const letters = joined ? [text] : Array.from(text);
    let before = "";
    const glyphs = letters.map((letter) => {
      const width = ctx.measureText(letter).width;
      const x = ctx.measureText(before + letter).width - width;
      before += letter;
      return { letter, x, width, from: word.start };
    });
    const natural = ctx.measureText(text).width;
    const timed = !this.live && !line.byLine && !word.guessed;
    const hold = timed ? this._timeLetters(word, glyphs) : null;
    // Room for the stretched word is kept free from the start
    const width = natural + (hold ? hold.extra : 0);
    return { word, font, glyphs, width, stress, hold };
  }

  /**
   * Sets when each letter is sung, and finds the vowel that carries a held
   * note. @returns {{index, from, to, extra}|null} extra: its added width
   */
  _timeLetters(word, glyphs) {
    const total = Array.from(word.text).length;
    const syllables = countSyllables(word.text);
    const usual = 0.24; // seconds a syllable takes when it isn't held
    let parts = word.parts?.length > 1 ? word.parts : null;
    if (!parts) {
      const length = word.end - word.start;
      const spare = length - syllables * usual;
      parts = [{ letters: total, start: word.start, end: word.end }];
      // Only the word is timed: a long one is nearly always held at its end
      if (syllables > 1 && spare > 0.5) {
        const vowels = [...word.text.toLowerCase().replace(/e\b/, "").matchAll(/[aeiouy]+/g)];
        const head = vowels.at(-1)?.index ?? 0;
        const turn = word.start + (syllables - 1) * usual;
        if (head > 0) {
          parts = [
            { letters: head, start: word.start, end: turn },
            { letters: total - head, start: turn, end: word.end },
          ];
        }
      }
    }

    let hold = null;
    let done = 0;
    for (const part of parts) {
      const first = Math.round((done / total) * glyphs.length);
      done += part.letters;
      const last = Math.round((done / total) * glyphs.length);
      const own = glyphs.slice(first, last);
      if (!own.length) continue;
      const length = part.end - part.start;
      const held = length - usual;
      const text = own.map((g) => g.letter).join("");
      const at = held > 0.5 ? LyricsStage._heldVowel(text) : -1;
      own.forEach((glyph, i) => {
        const pace = at < 0 ? length : usual;
        glyph.from = part.start + (pace * i) / own.length;
        // What follows the held vowel is only sung as the note ends
        if (at >= 0 && i > at) glyph.from = Math.max(glyph.from, part.end - 0.12);
      });
      if (at >= 0 && (!hold || held > hold.to - hold.from)) {
        let times = Math.min(2.6, held * 1.1);
        // Letters that are repeated need room for whole ones
        if (!LyricsStage._stretches(own[at].letter)) times = Math.ceil(times);
        const extra = own[at].width * times;
        hold = { index: first + at, from: own[at].from + 0.12, to: part.end - 0.08, extra };
      }
    }
    return hold;
  }

  static _stretches(letter) {
    return /[AEOU]/.test(letter.normalize("NFD"));
  }

  /** The letter a singer would hold: a vowel, but not a silent final E. */
  static _heldVowel(text) {
    const plain = text.normalize("NFD").replace(/\p{M}/gu, "");
    const spoken = plain.replace(/([AEIOUY][^AEIOUY]+)E(?=[^\p{L}]*$)/u, "$1 ");
    const group = [...spoken.matchAll(/[AEIOUY]+/g)].at(-1);
    if (!group) return -1;
    // Round and open letters stretch best
    const best = group[0].search(/[AEOU]/);
    return group.index + Math.max(0, best);
  }

  /** Splits a line into rows that each fill the poster's width. */
  _compose(ctx, line, aspect) {
    const W = LyricsStage.WIDTH;
    const space = 32;
    const hero = line.words[line.hero];
    const items = line.words.map((w) => this._measure(ctx, line, w));
    const widthOf = (row) =>
      row.reduce((sum, it) => sum + it.width + space, -space);

    let best = null;
    const total = widthOf(items);
    for (let count = 1; count <= Math.min(6, items.length); count++) {
      const rows = [[]];
      for (const item of items) {
        const row = rows.at(-1);
        const alone = item.word === hero && items.length > 2;
        const full = widthOf([...row, item]) > (total / count) * 1.12;
        const afterHero = items.length > 2 && row.at(-1)?.word === hero;
        if (row.length && (alone || full || afterHero)) rows.push([item]);
        else row.push(item);
      }
      const sizes = rows.map((r) => Math.min(W / widthOf(r), W * 0.0042));
      const height = sizes.reduce((sum, s) => sum + s * 80, 0);
      // Prefer another shape to a row too small to read
      const small = Math.max(0, Math.log(1.05 / Math.min(...sizes)));
      const miss = Math.abs(Math.log(height / W / aspect)) + small * 1.6;
      if (!best || miss < best.miss) best = { rows, sizes, height, miss };
    }

    const placed = [];
    let y = -best.height / 2;
    best.rows.forEach((row, r) => {
      const size = best.sizes[r];
      let x = (-widthOf(row) * size) / 2;
      const baseline = y + size * 72;
      for (const item of row) {
        placed.push({
          ...item,
          size,
          x,
          y: baseline,
          midX: x + (item.width * size) / 2,
          half: (item.width * size) / 2,
          midY: baseline - size * 35,
        });
        x += (item.width + space) * size;
      }
      y += size * 80;
    });
    const width = Math.max(...best.rows.map((row, r) => widthOf(row) * best.sizes[r]));
    return { placed, width, height: best.height };
  }

  /** Joins the next poster to the last; stressed lines turn more. */
  _place(ctx, line, view) {
    const last = this.posters.at(-1);
    const n = (this._count = (this._count ?? 0) + 1);
    const strong = Math.max(...line.words.map((w) => w.stress)) >= 0.8;
    const poster = {
      line, side: n % 2 ? 1 : -1,
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
    };
    if (last) {
      const angle = strong ? 0.8 : 0.55;
      poster.yaw = last.yaw;
      // Tall screens have no room for two posters side by side
      // and wide ones none for a tall poster with another below it
      const beside =
        view.width > view.height && !last.pitch &&
        (n % 3 !== 0 || last.height > LyricsStage.WIDTH * 0.45);
      if (beside) {
        // Round a corner, turning back at the next one
        this._turnSide = -(this._turnSide ?? -1);
        poster.yaw += this._turnSide * angle;
      } else if (!last.pitch && (strong || n % 2)) {
        // Laid down like a road in front of the wall, or leaning away from it
        poster.pitch = strong || n % 4 === 1 ? -angle : angle * 0.8;
      }
      // The middle of the edge they share
      const gap = LyricsStage.WIDTH * 0.05;
      const edge = beside
        ? LyricsStage._turn(last, last.width / 2 + gap, 0, 0)
        : LyricsStage._turn(last, 0, last.height / 2 + gap, 0);
      poster.joint = {
        beside,
        gap,
        x: last.x + edge[0],
        y: last.y + edge[1],
        z: last.z + edge[2],
      };
    }
    this._fill(ctx, poster, view);
    this.posters.push(poster);
    if (this.posters.length > 3) this.posters.shift();
    return poster;
  }

  /** Lays the words out, keeping the edge that touches the last poster. */
  _fill(ctx, poster, view) {
    const { joint, line } = poster;
    const shape = view.height / view.width;
    const aspect = joint?.beside
      ? clamp(shape * 1.15, 0.4, 1)
      : clamp(shape * 0.5, 0.24, 0.8);
    Object.assign(poster, this._compose(ctx, line, aspect), {
      shape,
      revision: line.revision,
    });
    if (!joint) return;
    const out = joint.beside
      ? LyricsStage._turn(poster, joint.gap + poster.width / 2, 0, 0)
      : LyricsStage._turn(poster, 0, joint.gap + poster.height / 2, 0);
    poster.x = joint.x + out[0];
    poster.y = joint.y + out[1];
    poster.z = joint.z + out[2];
  }

  /** Rotates a vector by yaw, then pitch, then roll (radians). */
  static _turn({ yaw = 0, pitch = 0, roll = 0 }, x, y, z) {
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const x1 = x * cr - y * sr;
    const y1 = x * sr + y * cr;
    const y2 = y1 * cp - z * sp;
    const z2 = y1 * sp + z * cp;
    return [x1 * cy + z2 * sy, y2, -x1 * sy + z2 * cy];
  }

  /**
   * @param {object} view {width, height} in CSS pixels
   * @param {number} time position in the song, in seconds
   * @param {object} sound {loudness 0..1, beat 0..1, hue in degrees}
   */
  draw(ctx, view, time, dtMs, sound) {
    this._refresh();
    const now = time + (this.live ? 0 : this.offset);
    const lead = this.live ? 0 : 0.6; // the camera sets off early

    let line = null;
    for (const l of this.lines) {
      if (l.start - lead > now) break;
      line = l;
    }
    if (!line && this.posters.length) {
      this.posters = []; // rewound to before the first line
      this.current = null;
    }
    const { current } = this;
    if (line && line !== current?.line) {
      this.current = this._place(ctx, line, view);
    } else if (
      current &&
      (current.revision !== current.line.revision ||
        current.shape !== view.height / view.width)
    ) {
      this._fill(ctx, current, view);
    }

    this._moveCamera(view, now, dtMs, sound);
    this._drawDust(ctx, view, sound);
    for (const poster of this.posters) {
      this._drawPoster(ctx, poster, now, dtMs, sound);
    }
  }

  /** Where to stand, looking in a given direction, to just see all posters. */
  _standBack(posters, direction, view) {
    const axes = LyricsStage._axes(direction);
    // Half of the view that may be filled, per unit of distance
    const slopes = [
      (view.width * 0.44) / this.focal,
      (view.height * 0.4) / this.focal,
    ];
    const reach = [-Infinity, -Infinity, -Infinity, -Infinity];
    for (const poster of posters) {
      for (const [i, j] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const v = LyricsStage._turn(
          poster, (i * poster.width) / 2, (j * poster.height) / 2, 0,
        );
        const [x, y, z] = axes.map(
          (a) => a[0] * (poster.x + v[0]) + a[1] * (poster.y + v[1]) + a[2] * (poster.z + v[2]),
        );
        reach[0] = Math.max(reach[0], x - slopes[0] * z);
        reach[1] = Math.max(reach[1], -x - slopes[0] * z);
        reach[2] = Math.max(reach[2], y - slopes[1] * z);
        reach[3] = Math.max(reach[3], -y - slopes[1] * z);
      }
    }
    const x = (reach[0] - reach[1]) / 2;
    const y = (reach[2] - reach[3]) / 2;
    const z = -Math.max(
      (reach[0] + reach[1]) / (2 * slopes[0]),
      (reach[2] + reach[3]) / (2 * slopes[1]),
    );
    return [0, 1, 2].map((k) => axes[0][k] * x + axes[1][k] * y + axes[2][k] * z);
  }

  static _axes(direction) {
    return [
      LyricsStage._turn(direction, 1, 0, 0),
      LyricsStage._turn(direction, 0, 1, 0),
      LyricsStage._turn(direction, 0, 0, 1),
    ];
  }

  _moveCamera(view, now, dtMs, sound) {
    // Longer lens on tall screens, or posters would look bent
    this.focal = Math.max(view.width, view.height) * 0.95;
    const goal = { x: 0, y: 0, z: -1600, yaw: 0, pitch: 0, roll: 0 };
    const poster = this.current;
    if (poster) {
      const { line } = poster;
      const stressed = line.words[line.hero];
      const part = (now - line.start) / Math.max(0.1, line.end - line.start);
      const hero =
        !!stressed && line.words.length > 1 &&
        // By line, nobody knows when the word is sung: its turn is mid-line
        (line.byLine
          ? part > 0.3 && part < 0.8
          : now >= stressed.start && now < Math.max(stressed.end, stressed.start + 0.6));
      const drift = clamp01((now - line.start) / 6);
      // The two newest lines share the view. The camera faces between them,
      // and swings to the new one for its stressed word.
      const pair = this.posters.slice(-2);
      const before = pair[0];
      const toNew = hero ? 0.8 : 0.55;
      const direction = {
        yaw: before.yaw + (poster.yaw - before.yaw) * toNew +
          poster.side * (hero ? -0.16 : 0.12 - drift * 0.1),
        pitch: before.pitch + (poster.pitch - before.pitch) * toNew * 0.8 +
          (hero ? -0.07 : 0.04),
        roll: hero ? poster.side * 0.035 : 0,
      };
      const eye = this._standBack(pair, direction, view);
      Object.assign(goal, direction, { x: eye[0], y: eye[1], z: eye[2] });
    }

    if (!this.camera) {
      this.camera = { ...goal, speed: {} };
    }
    // A critically damped spring per axis: quick to leave, no overshoot
    const camera = this.camera;
    const dt = Math.min(0.05, dtMs / 1000);
    const stiffness = 7;
    for (const axis in goal) {
      const speed = camera.speed[axis] ?? 0;
      const pull =
        stiffness * stiffness * (goal[axis] - camera[axis]) - 2 * stiffness * speed;
      camera.speed[axis] = speed + pull * dt;
      camera[axis] += camera.speed[axis] * dt;
    }
    this.eye = [camera.x, camera.y, camera.z];
    // Camera axes in world space; projecting is a dot product with each
    this.axes = LyricsStage._axes(camera);
    this.centre = [view.width / 2, view.height / 2];
    this.kick = 1 + sound.beat * 0.012;
  }

  _toCamera(v, isPoint = true) {
    const x = isPoint ? v[0] - this.eye[0] : v[0];
    const y = isPoint ? v[1] - this.eye[1] : v[1];
    const z = isPoint ? v[2] - this.eye[2] : v[2];
    return this.axes.map((a) => a[0] * x + a[1] * y + a[2] * z);
  }

  _drawPoster(ctx, poster, now, dtMs, sound) {
    const isCurrent = poster === this.current;
    const isPrevious = poster === this.posters.at(-2);
    const highlight =
      this.rhymeMode === "always" || (this.rhymeMode === "auto" && this.isRap);
    const base = ctx.getTransform();
    // A finished line steps back but stays readable until the next one ends
    const goal = isCurrent ? 1 : !isPrevious ? 0 : now < poster.line.end ? 1 : 0.6;
    const fadeStep = 1 - Math.exp(-dtMs / (goal ? 260 : 90));
    poster.light = (poster.light ?? 1) + (goal - (poster.light ?? 1)) * fadeStep;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const dimmest = Math.max(0.02, this.palette.minAlpha);

    for (const item of poster.placed) {
      const { word, hold } = item;
      // A word is noticed a moment after it starts to appear
      const age = now - word.start + 0.05;
      if (age < 0) continue;
      const arrive = 1 - (1 - clamp01(age / 0.18)) ** 3;
      const singing = now < word.end + 0.08;
      const rhymes = highlight && word.rhyme >= 0;
      let glow = rhymes ? Math.max(0, 1 - age / 0.7) : 0;
      if (rhymes) glow = Math.max(glow, this._echo(word, now));
      if (hold && now > hold.from && singing) glow = Math.max(glow, 0.5);

      const level = poster.light * arrive *
        (singing ? 1 : rhymes ? 0.85 + 0.15 * glow : 0.65 + item.stress * 0.35);
      // Dark colors instead of see-through ones, so pieces of a letter can meet
      const paint = (share) => {
        const lit = Math.min(1, level * share);
        return rhymes
          ? this.palette.hsl(sound.hue + word.rhyme * 137.5, 0.95, 0.55 * lit)
          : this.palette.rgb(...[255, 255, 255].map((v) => Math.round(v * lit)));
      };
      if (level < dimmest) continue;
      ctx.font = item.font;

      // Words grow into the room kept for them, stressed ones from further back
      const grow =
        (1 - (1 - arrive) * (0.2 + 0.4 * item.stress)) *
        (singing && !hold ? 1 + sound.beat * 0.025 * (0.5 + item.stress) : 1);
      const held = hold ? clamp01((now - hold.from) / (hold.to - hold.from)) : 0;
      const extra = hold ? hold.extra * held : 0;
      const wide = item.half * 2 - (hold ? (hold.extra - extra) * item.size : 0);
      const middle = item.x + wide / 2;
      const s = item.size * grow;

      item.glyphs.forEach(({ letter, x, width, from }, i) => {
        // Letters still to be sung wait in the dark
        ctx.fillStyle = ctx.shadowColor = paint(
          0.38 + 0.62 * clamp01((now + 0.05 - from) / 0.1),
        );
        ctx.shadowBlur = glow > 0.05 ? glow * 34 : 0;
        const slide = hold && i > hold.index ? extra : 0;
        const left = middle + (item.x + (x + slide) * item.size - middle) * grow;
        const top = item.midY + (item.y - item.midY) * grow;
        if (hold && i === hold.index && extra > 0.5) {
          this._drawStretched(ctx, base, poster, letter, width, extra, left, top, s);
        } else if (this._flatten(ctx, base, poster, left + (width / 2) * s, top - 35 * s, s, s)) {
          ctx.fillText(letter, -width / 2, 35);
        }
      });
    }
    ctx.shadowBlur = 0;
    ctx.setTransform(base);
  }

  /**
   * Points the canvas at one spot of a poster, flattening the perspective
   * around it. @returns {boolean} false when the spot is behind the camera
   */
  _flatten(ctx, base, poster, x, y, scaleX, scaleY) {
    const across = this._toCamera(LyricsStage._turn(poster, 1, 0, 0), false);
    const down = this._toCamera(LyricsStage._turn(poster, 0, 1, 0), false);
    const v = LyricsStage._turn(poster, x, y, 0);
    const c = this._toCamera([poster.x + v[0], poster.y + v[1], poster.z + v[2]]);
    if (c[2] < 60) return false;
    const f = (this.focal * this.kick) / c[2];
    ctx.setTransform(base);
    ctx.transform(
      f * (across[0] - (c[0] / c[2]) * across[2]) * scaleX,
      f * (across[1] - (c[1] / c[2]) * across[2]) * scaleX,
      f * (down[0] - (c[0] / c[2]) * down[2]) * scaleY,
      f * (down[1] - (c[1] / c[2]) * down[2]) * scaleY,
      this.centre[0] + c[0] * f,
      this.centre[1] + c[1] * f,
    );
    return true;
  }

  _distance(poster, x, y) {
    const v = LyricsStage._turn(poster, x, y, 0);
    return Math.max(60, this._toCamera([poster.x + v[0], poster.y + v[1], poster.z + v[2]])[2]);
  }

  /**
   * A held letter. Round and open ones are cut in half and drawn out in the
   * middle, so their strokes keep their weight; others (I, Y) are repeated.
   */
  _drawStretched(ctx, base, poster, letter, width, extra, left, top, s) {
    const y = top - 35 * s;
    ctx.shadowBlur = 0; // shadows would show where the pieces meet
    if (!LyricsStage._stretches(letter)) {
      const copies = extra / width;
      for (let i = 0; i <= copies + 0.01; i++) {
        if (this._flatten(ctx, base, poster, left + (i + 0.5) * width * s, y, s, s)) {
          ctx.fillText(letter, -width / 2, 35);
        }
      }
      return;
    }
    const half = width / 2;
    const slice = 0.2; // of the letter's middle, drawn out
    // [from, to] in the letter, then where on the poster and how wide
    const pieces = [[-200, half - slice / 2, left + half * s, s]];
    // Short ones, so that the edges follow the perspective smoothly
    const pixels = (extra * s * this.focal) / this._distance(poster, left, y);
    const count = clamp(Math.ceil(pixels / 9), 2, 40);
    const step = (extra + slice) / count;
    for (let i = 0; i < count; i++) {
      pieces.push([
        half - slice / 2, half + slice / 2,
        left + (half - slice / 2 + (i + 0.5) * step) * s, (s * step) / slice,
      ]);
    }
    pieces.push([half + slice / 2, width + 200, left + (half + extra) * s, s]);
    for (const [from, to, x, scaleX] of pieces) {
      ctx.save();
      if (this._flatten(ctx, base, poster, x, y, scaleX, s)) {
        const lap = 0.3 / Math.max(0.05, Math.abs(ctx.getTransform().a));
        ctx.beginPath();
        ctx.rect(from - half - lap, -200, to - from + lap * 2, 400);
        ctx.clip();
        ctx.fillText(letter, -half, 35);
      }
      ctx.restore();
    }
  }

  /** Lights a word up again when a later word lands that rhymes with it. */
  _echo(word, now) {
    let glow = 0;
    for (const { placed } of this.posters) {
      for (const { word: other } of placed) {
        if (other === word || other.rhyme !== word.rhyme) continue;
        const age = now - other.start;
        if (age >= 0 && other.start > word.start) {
          glow = Math.max(glow, 1 - age / 0.7);
        }
      }
    }
    return glow;
  }

  /** Specks around the camera; they are what makes its movement visible. */
  _drawDust(ctx, view, sound) {
    const span = 3600;
    const wrap = (v) => ((v % span) + span) % span;
    const strength = 0.3 + sound.loudness * 0.7;
    for (const [i, [x, y, z, shine]] of this.dust.entries()) {
      const c = this._toCamera(
        [x, y, z].map(
          (v, k) => this.eye[k] + wrap(v * span - this.eye[k]) - span / 2,
        ),
      );
      if (c[2] < 80) continue;
      const f = this.focal / c[2];
      const alpha = shine * strength * clamp01(1.3 - c[2] / (span / 2));
      if (alpha < Math.max(0.05, this.palette.minAlpha)) continue;
      ctx.fillStyle = this.palette.hsl(sound.hue + i * 2, 0.9, 0.6, alpha);
      ctx.beginPath();
      ctx.arc(
        this.centre[0] + c[0] * f,
        this.centre[1] + c[1] * f,
        Math.min(3, 2.4 * f),
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  }
}
