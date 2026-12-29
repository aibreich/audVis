/**
 * Lyrics mode. Every line is a poster standing somewhere in a 3D space, and a
 * camera travels from one to the next. Words appear as they are sung. How much
 * a word is stressed decides its size, its weight, and how the camera moves.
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
    [11.8, "Heavy metal medals on a RENTAL chain"],
    [14.8, ""],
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
    return rows.slice(0, -1).map(([start, text], i) => {
      const words = spreadWords(text, start, rows[i + 1][0]);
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
      if (!this.live && !line.byLine && seconds[i] > usual * 1.6) stress += 0.25;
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
  _measure(ctx, word, stress) {
    const text = word.text.toUpperCase();
    const font = this._font(stress);
    ctx.font = font;
    // Scripts whose letters join up have to be drawn as one piece
    const joined = /[\u0590-\u08ff\u0900-\u0dff]/.test(text);
    const letters = joined ? [text] : Array.from(text);
    let before = "";
    const glyphs = letters.map((letter) => {
      const x = ctx.measureText(before + letter).width - ctx.measureText(letter).width;
      before += letter;
      return { letter, x, half: ctx.measureText(letter).width / 2 };
    });
    return { word, font, glyphs, width: ctx.measureText(text).width, stress };
  }

  /** Splits a line into rows that each fill the poster's width. */
  _compose(ctx, line, aspect) {
    const W = LyricsStage.WIDTH;
    const space = 32;
    const hero = line.words[line.hero];
    const items = line.words.map((w) => this._measure(ctx, w, w.stress));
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
      const miss = Math.abs(Math.log(height / W / aspect));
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
          midY: baseline - size * 35,
        });
        x += (item.width + space) * size;
      }
      y += size * 80;
    });
    return { placed, height: best.height };
  }

  /** Stands the next poster relative to the last; stressed lines turn more. */
  _place(ctx, line, aspect) {
    const W = LyricsStage.WIDTH;
    const last = this.posters.at(-1);
    const { placed, height } = this._compose(ctx, line, aspect);
    const n = (this._count = (this._count ?? 0) + 1);
    const side = n % 2 ? 1 : -1;
    const strong = Math.max(...line.words.map((w) => w.stress));
    const poster = {
      line, placed, height, side,
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
      revision: line.revision,
      tilt: 0,
    };
    if (last) {
      const move = (x, y, z) => {
        const v = LyricsStage._turn(last, x, y, z);
        poster.x = last.x + v[0];
        poster.y = last.y + v[1];
        poster.z = last.z + v[2];
      };
      const gap = (last.height + height) / 2 + W * 0.22;
      poster.yaw = last.yaw;
      if (strong >= 0.8 || n % 5 === 0) {
        // Round a corner
        move(side * W * 1.05, 0, W * 0.35);
        poster.yaw = last.yaw + side * 0.95;
      } else if (n % 4 === 3) {
        // Laid down like a road, seen from low above it
        move(0, gap * 0.9, W * 0.2);
        poster.pitch = -1.05;
      } else if (n % 4 === 1) {
        // Through the last line to the one behind it
        move(side * W * 0.12, 0, W * 1.5);
      } else {
        move(side * W * 0.18, gap, 0);
      }
    }
    this.posters.push(poster);
    if (this.posters.length > 4) this.posters.shift();
    return poster;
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
    const lead = this.live ? 0 : 0.35; // the camera sets off early

    let line = null;
    for (const l of this.lines) {
      if (l.start - lead > now) break;
      line = l;
    }
    if (!line && this.posters.length) {
      this.posters = []; // rewound to before the first line
      this.current = null;
    }
    const aspect = clamp((view.height / view.width) * 0.62, 0.28, 1.15);
    const changed =
      this.current &&
      (this.current.revision !== this.current.line.revision ||
        this.current.aspect !== aspect);
    if (line && line !== this.current?.line) {
      this.current = this._place(ctx, line, aspect);
      this.current.aspect = aspect;
    } else if (changed) {
      const { placed, height } = this._compose(ctx, this.current.line, aspect);
      Object.assign(this.current, {
        placed, height, aspect,
        revision: this.current.line.revision,
      });
    }

    this._moveCamera(view, now, dtMs, sound);
    this._drawDust(ctx, view, sound);
    for (const poster of this.posters) {
      this._drawPoster(ctx, poster, now, dtMs, sound);
    }
  }

  _moveCamera(view, now, dtMs, sound) {
    const W = LyricsStage.WIDTH;
    // Longer lens on tall screens, or posters would look bent
    this.focal = Math.max(view.width, view.height) * 0.95;
    const goal = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, distance: W * 1.6 };
    const poster = this.current;
    if (poster) {
      const fit = Math.max(
        (this.focal * W) / (view.width * 0.8),
        (this.focal * poster.height) / (view.height * 0.62),
      );
      const { line } = poster;
      const stressed = line.words[line.hero];
      let word;
      let hero;
      if (line.byLine) {
        // Nobody knows when the word is sung: visit it in the middle of the line
        const part = (now - line.start) / (line.end - line.start);
        hero = !!stressed && part > 0.3 && part < 0.8;
        word = hero
          ? poster.placed.find((p) => p.word === stressed)
          : { midX: 0, midY: 0 };
      } else {
        word =
          [...poster.placed].reverse().find((p) => p.word.start <= now) ??
          poster.placed[0];
        hero = word.word === stressed;
      }
      hero &&= poster.placed.length > 1;
      const drift = clamp01((now - poster.line.start) / 6);
      // Lean toward the word being sung; close in on the stressed one
      const lean = hero ? 0.6 : 0.22;
      const [dx, dy, dz] = LyricsStage._turn(
        poster, word.midX * lean, word.midY * lean, 0,
      );
      goal.x = poster.x + dx;
      goal.y = poster.y + dy;
      goal.z = poster.z + dz;
      // As close as the stressed word allows without leaving the screen
      const close = (this.focal * word.width * word.size) / (view.width * 0.7);
      goal.distance = hero
        ? clamp(close, fit * 0.5, fit)
        : fit * (1 - drift * 0.05);
      const angle = hero ? -0.34 : 0.3 - drift * 0.14;
      goal.yaw = poster.yaw + poster.side * angle;
      goal.pitch = poster.pitch + (poster.pitch ? 0.6 : hero ? -0.12 : 0.07);
      goal.roll = hero ? poster.side * 0.055 : 0;
    }

    if (!this.camera) {
      this.camera = { ...goal, speed: {} };
    }
    // A critically damped spring per axis: quick to leave, no overshoot
    const camera = this.camera;
    const dt = Math.min(0.05, dtMs / 1000);
    const stiffness = 5.2;
    for (const axis in goal) {
      const speed = camera.speed[axis] ?? 0;
      const pull =
        stiffness * stiffness * (goal[axis] - camera[axis]) - 2 * stiffness * speed;
      camera.speed[axis] = speed + pull * dt;
      camera[axis] += camera.speed[axis] * dt;
    }
    const back = LyricsStage._turn(camera, 0, 0, -camera.distance);
    this.eye = [camera.x + back[0], camera.y + back[1], camera.z + back[2]];
    // Camera axes in world space; projecting is a dot product with each
    this.axes = [
      LyricsStage._turn(camera, 1, 0, 0),
      LyricsStage._turn(camera, 0, 1, 0),
      LyricsStage._turn(camera, 0, 0, 1),
    ];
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
    const across = this._toCamera(LyricsStage._turn(poster, 1, 0, 0), false);
    const down = this._toCamera(LyricsStage._turn(poster, 0, 1, 0), false);
    const toward = LyricsStage._turn(poster, 0, 0, -1);
    const highlight =
      this.rhymeMode === "always" || (this.rhymeMode === "auto" && this.isRap);
    const base = ctx.getTransform();
    // Old lines step back so the current one reads first
    // and leave altogether when they stand between it and the camera
    const depth = this._toCamera([poster.x, poster.y, poster.z])[2];
    const blocking = !isCurrent && depth < this.camera.distance * 1.15;
    const goal = isCurrent ? 1 : blocking ? 0 : 0.22;
    const fadeStep = 1 - Math.exp(-dtMs / (blocking ? 180 : 260));
    poster.light = (poster.light ?? 1) + (goal - (poster.light ?? 1)) * fadeStep;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    for (const item of poster.placed) {
      const { word } = item;
      const age = now - word.start;
      if (age < 0) continue;
      // Loudness at the moment a word lands adds to its punch
      word.punch ??= sound.loudness;
      const arrive = 1 - (1 - clamp01(age / 0.22)) ** 3;
      const singing = isCurrent && now < word.end + 0.08;
      const rhymes = highlight && word.rhyme >= 0;
      let glow = rhymes ? Math.max(0, 1 - age / 0.7) : 0;
      if (rhymes) glow = Math.max(glow, this._echo(word, now));

      let color;
      const light = poster.light * arrive;
      if (rhymes) {
        const hue = sound.hue + word.rhyme * 137.5;
        // Rhymes stay lit longer than other words
        const keep = isCurrent
          ? Math.max(light, glow)
          : light * (1.8 + 2.7 * glow);
        if (keep < Math.max(0.02, this.palette.minAlpha)) continue;
        color = this.palette.hsl(hue, 0.95, 0.55, Math.min(1, keep));
      } else {
        const level = light * (singing ? 1 : 0.55 + item.stress * 0.4);
        color = this.palette.rgb(255, 255, 255, level);
        if (level < Math.max(0.02, this.palette.minAlpha)) continue;
      }
      ctx.fillStyle = color;
      ctx.font = item.font;
      ctx.shadowColor = color;
      ctx.shadowBlur = glow > 0.05 ? glow * 34 : 0;

      // Words fly in from in front of the poster, further for stressed ones
      const lift = (1 - arrive) * (120 + 260 * item.stress * (0.5 + word.punch));
      const grow = singing ? 1 + sound.beat * 0.03 * (0.5 + item.stress) : 1;
      for (const { letter, x, half } of item.glyphs) {
        const s = item.size * grow;
        const px = item.midX + (item.x + x * item.size - item.midX) * grow;
        const py = item.midY + (item.y - item.midY) * grow;
        // Flatten the perspective around the middle of this one letter
        const cx = px + half * s;
        const cy = py - 35 * s;
        const v = LyricsStage._turn(poster, cx, cy, 0);
        const c = this._toCamera([
          poster.x + v[0] + toward[0] * lift,
          poster.y + v[1] + toward[1] * lift,
          poster.z + v[2] + toward[2] * lift,
        ]);
        if (c[2] < 60) continue; // beside or behind the camera
        const f = (this.focal * this.kick) / c[2];
        const a = f * (across[0] - (c[0] / c[2]) * across[2]) * s;
        const b = f * (across[1] - (c[1] / c[2]) * across[2]) * s;
        const d = f * (down[0] - (c[0] / c[2]) * down[2]) * s;
        const e = f * (down[1] - (c[1] / c[2]) * down[2]) * s;
        const sx = this.centre[0] + c[0] * f;
        const sy = this.centre[1] + c[1] * f;
        ctx.setTransform(base);
        ctx.transform(a, b, d, e, sx - a * half + d * 35, sy - b * half + e * 35);
        ctx.fillText(letter, 0, 0);
      }
    }
    ctx.shadowBlur = 0;
    ctx.setTransform(base);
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
