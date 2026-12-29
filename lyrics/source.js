/**
 * Where the words come from. Either way the result is the same shape:
 *
 *   line: { start, end, words: [{ text, start, end }] }   (seconds)
 *
 * A word is marked `guessed` when its end is unknown.
 *
 * Most synced lyrics only say when a line starts. Those lines are marked
 * `byLine`, and their words arrive together instead of at guessed moments.
 *
 *   SongLyrics - the extension reads which song is playing, and time-synced
 *                lyrics come from betterlyrics.org (its own or QQ
 *                Music's, per word), karalyr.com (per word) or lrclib.net
 *                (per line)
 *   HeardWords - the browser's speech recognition listens to the same audio
 */

function splitWords(text) {
  const spaced = text.trim().split(/\s+/).filter(Boolean);
  // Chinese, Japanese and Thai don't put spaces between words
  const unspaced = /[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff]/;
  if (!unspaced.test(text) || !window.Intl?.Segmenter) return spaced;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  return spaced.flatMap((part) =>
    [...segmenter.segment(part)].map((s) => s.segment),
  );
}

function countSyllables(text) {
  const vowels = text.toLowerCase().replace(/e\b/, "").match(/[aeiouy]+/g);
  return Math.max(1, vowels ? vowels.length : 1);
}

/** Shares a line's time between its words by syllable count. */
function spreadWords(text, start, end) {
  const words = splitWords(text);
  const weights = words.map((w) => countSyllables(w) + 0.4);
  const total = weights.reduce((sum, w) => sum + w, 0);
  // Nobody holds a short line until the next one starts
  const length = Math.min((end - start) * 0.92, total * 0.42);
  let at = start;
  return words.map((word, i) => {
    const from = at;
    at += (length * weights[i]) / total;
    return { text: word, start: from, end: at };
  });
}

/**
 * Joins syllables into words: a new word starts where there is white space.
 * @param {Array} pieces [{ text, start, end }], text with its spaces
 */
function joinSyllables(pieces) {
  const words = [];
  let open = false;
  for (const { text, start, end } of pieces) {
    const bare = text.trim();
    if (!bare) {
      open = false;
      continue;
    }
    if (!open || /^\s/.test(text)) words.push({ text: "", start, end });
    const word = words.at(-1);
    word.text += bare;
    word.end = end;
    open = !/\s$/.test(text);
  }
  return words.filter((w) => Number.isFinite(w.start) && w.end >= w.start);
}

/** A line whose word times are unknown: all of it appears as it starts. */
function wholeLine(text, start, end) {
  const words = spreadWords(text, start, end);
  const stop = words.at(-1).end; // a fair guess, only used to judge the pace
  const gap = Math.min(0.05, 0.35 / words.length);
  words.forEach((word, i) => {
    word.start = start + i * gap;
    word.end = stop;
  });
  return { start, end: stop, words, byLine: true };
}

class SongLyrics {
  /** "[01:02.30] words" rows, with optional "<01:02.30>" marks per word. */
  static parseLrc(lrc) {
    const seconds = (m, s) => Number(m) * 60 + Number(s.replace(":", "."));
    const rows = [];
    for (const row of lrc.split(/\r?\n/)) {
      const stamps = [...row.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
      const text = row.replace(/\[[^\]]*\]/g, "").trim();
      for (const [, m, s] of stamps) rows.push({ start: seconds(m, s), text });
    }
    rows.sort((a, b) => a.start - b.start);

    const lines = [];
    rows.forEach(({ start, text }, i) => {
      const end = rows[i + 1]?.start ?? start + 5;
      const plain = text.replace(/<[^>]*>/g, " ").trim();
      if (!/[\p{L}\p{N}]/u.test(plain)) return; // blank, or only "♪"
      // An empty mark says when the word before it ends
      const marks = [
        ...text.matchAll(/<(\d+):(\d+(?:[.:]\d+)?)>\s*([^<]*)/g),
      ];
      if (!marks.some((m) => m[3].trim())) {
        lines.push(wholeLine(plain, start, end));
        return;
      }
      const words = marks.flatMap(([, m, s, chunk], w) => {
        const from = seconds(m, s);
        const next = marks[w + 1];
        const to = next ? seconds(next[1], next[2]) : Math.min(end, from + 1);
        const texts = splitWords(chunk);
        if (next && texts.length === 1) {
          return [{ text: texts[0], start: from, end: to }];
        }
        return spreadWords(chunk, from, to).map((w) => ({ ...w, guessed: true }));
      });
      lines.push({ start, end: words.at(-1).end, words });
    });
    return lines;
  }

  /** Apple-style TTML: <p> lines of <span> syllables, spaces between words. */
  static parseTtml(ttml, duration) {
    const seconds = (stamp) =>
      (stamp ?? "").split(":").reduce((sum, n) => sum * 60 + parseFloat(n), 0);
    const doc = new DOMParser().parseFromString(ttml, "text/xml");
    // Longer than the song: made for another edit, which would drift. Shorter
    // proves nothing, because some files end with the last word.
    const length = seconds(doc.querySelector("body")?.getAttribute("dur"));
    if (length && duration && length > duration + 4) return [];

    const lines = [];
    for (const p of doc.querySelectorAll("p")) {
      const pieces = [];
      const collect = (parent) => {
        for (const node of parent.childNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            // The space between two spans belongs to the word before it
            if (/^\s/.test(node.data) && pieces.length) pieces.at(-1).text += " ";
          } else if (node.getAttribute?.("begin")) {
            pieces.push({
              text: node.textContent,
              start: seconds(node.getAttribute("begin")),
              end: seconds(node.getAttribute("end")),
            });
          } else if (node.nodeType === Node.ELEMENT_NODE && !node.hasAttribute("ttm:role")) {
            collect(node); // roles are backing vocals and translations
          }
        }
      };
      collect(p);
      const words = joinSyllables(pieces);
      const start = seconds(p.getAttribute("begin"));
      if (words.length) {
        lines.push({ start: words[0].start, end: words.at(-1).end, words });
      } else if (p.textContent.trim() && Number.isFinite(start)) {
        const end = seconds(p.getAttribute("end")) || start + 4;
        lines.push(wholeLine(p.textContent, start, end));
      }
    }
    return lines.sort((a, b) => a.start - b.start);
  }

  /**
   * QQ Music's QRC: "[start,length]word(start,length)word(start,length)" rows
   * in milliseconds, inside an XML attribute.
   */
  static parseQrc(qrc, { title, duration }) {
    const entities = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };
    const body = (qrc.match(/LyricContent="([\s\S]*?)"\s*\/?>/)?.[1] ?? qrc)
      .replace(/&(quot|amp|lt|gt|apos);/g, (_, name) => entities[name]);
    // Positive moves the words earlier, as in LRC
    const offset = Number(body.match(/^\[offset:\s*(-?\d+)/m)?.[1] ?? 0) / 1000;
    const plain = (text) => text.toLowerCase().replace(/[([].*|[^\p{L}\p{N}]/gu, "");
    const named = plain(body.match(/^\[ti:(.*?)\]\s*$/m)?.[1] ?? "");
    const wanted = plain(title);
    const latin = /^[a-z0-9]+$/;
    if (
      named.length > 2 && latin.test(named) && latin.test(wanted) &&
      !named.includes(wanted) && !wanted.includes(named)
    ) {
      return []; // another song
    }

    const lines = [];
    for (const row of body.split("\n")) {
      const head = row.match(/^\[\d+,\d+\]/);
      if (!head) continue;
      const rest = row.slice(head[0].length);
      const pieces = [];
      let at = 0;
      for (const mark of rest.matchAll(/\((\d+),(\d+)\)/g)) {
        const start = Number(mark[1]) / 1000 - offset;
        const text = rest.slice(at, mark.index);
        pieces.push({ text, start, end: start + Number(mark[2]) / 1000 });
        at = mark.index + mark[0].length;
      }
      const text = pieces.map((p) => p.text).join("").trim();
      // Credits and the title come first, timed as if they were sung
      const label = /^[\p{L} ]{2,24}[:：]/u.test(text);
      const heading = !lines.length && / - /.test(text) && plain(text).startsWith(wanted);
      if (heading || (label && (/ by ?[:：]/i.test(text) || /^[^\x00-\x7f]/.test(text)))) continue;
      // "Singer:" before a line says who sings it
      const singer = pieces.findIndex((p) => /[:：]\s*$/.test(p.text));
      const words = joinSyllables(singer >= 0 && singer < 5 ? pieces.slice(singer + 1) : pieces)
        .filter((w) => /[\p{L}\p{N}]/u.test(w.text));
      if (!words.length) continue;
      lines.push({ start: words[0].start, end: words.at(-1).end, words });
    }
    if (duration && lines.at(-1)?.start > duration + 2) return [];
    return lines.sort((a, b) => a.start - b.start);
  }

  /**
   * LRCLIB also has word times for some songs, but they are computed and run
   * up to a second ahead in sung parts, so only its line times are used.
   */
  static _toLines(record) {
    return record?.syncedLyrics ? SongLyrics.parseLrc(record.syncedLyrics) : [];
  }

  static async _ask(address, params, headers = {}) {
    const query = new URLSearchParams(params);
    const response = await fetch(`${address}?${query}`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${address}: ${response.status}`);
    return response.json();
  }

  static _askLrclib(path, params) {
    return SongLyrics._ask(`https://lrclib.net/api/${path}`, params, {
      "Lrclib-Client": "audVis (browser extension)",
    });
  }

  /**
   * Better Lyrics is free to read for every song it has on file, and refuses
   * others with 401. It files songs under "A, B" where players say "A & B", and
   * often without "(feat. C)".
   * @param {string} path "getLyrics", or "qq/getLyrics" for QQ Music's times
   */
  static async _askBetterLyrics(path, { title, artist, album, duration }) {
    const artists = [artist.replace(/ & /g, ", "), artist, artist.split(/, | & /)[0]];
    const titles = [title, title.replace(/\s*[([](feat|ft|with)\b.*?[)\]]/i, "")];
    const tried = new Set();
    for (const s of titles) {
      for (const a of artists) {
        if (!s || tried.has(`${s}\n${a}`)) continue;
        tried.add(`${s}\n${a}`);
        const answer = await SongLyrics._ask(
          `https://api.betterlyrics.org/${path}`,
          { s, a, al: album ?? "", d: Math.round(duration) },
        ).catch((error) => {
          if (!/: 401$/.test(error.message)) throw error;
        });
        const lines = answer?.ttml
          ? SongLyrics.parseTtml(answer.ttml, duration)
          : answer?.lyrics
            ? SongLyrics.parseQrc(answer.lyrics, { title: s, duration })
            : [];
        if (lines.length) return lines;
      }
    }
    return [];
  }

  /** Everything in Karalyr is timed per word, but often by a computer. */
  static async _askKaralyr({ title, artist, album, duration }) {
    const params = { track_name: title, artist_name: artist };
    if (album) params.album_name = album;
    params.duration = Math.round(duration);
    return SongLyrics._toLines(
      await SongLyrics._ask("https://karalyr.com/api/get", params),
    );
  }

  /**
   * @returns {Promise<{lines: Array, source: string}>} the best timing anyone
   *   has for this song, or no lines when nobody has synced it
   */
  static async find(song) {
    const byWord = (lines) => lines.some((line) => !line.byLine);
    // Without a length it could match another version of the song
    if (!(song.duration >= 1 && song.duration <= 3600)) {
      return { lines: await SongLyrics._findOnLrclib(song), source: "LRCLIB" };
    }
    const quiet = (error) => {
      console.warn("Word-timed lyrics lookup failed:", error);
      return [];
    };
    let offline = null;
    const found = await Promise.all([
      SongLyrics._askBetterLyrics("getLyrics", song).catch(quiet),
      SongLyrics._askBetterLyrics("qq/getLyrics", song).catch(quiet),
      SongLyrics._findOnLrclib(song).catch((error) => {
        offline = error;
        return [];
      }),
    ]);
    const better = found[0];
    let lines = better.length ? better : found[2];
    const helpers = new Set();
    if (lines.length) {
      // Libraries sometimes hold a file made for another release, so they check
      // each other's clock
      const others = better.length ? [found[1], found[2]] : [found[1]];
      let shifts = others.map((other) => steadyShift(lines, other));
      if (shifts.some((by) => Math.abs(by) > 1)) {
        const more = await SongLyrics._searchLrclib(song).catch(quiet);
        // The same file is often there under several albums: one vote each
        const seen = new Set(
          [found[2], ...(better.length ? [] : [lines])].map(SongLyrics._startsOf),
        );
        for (const other of more) {
          if (seen.has(SongLyrics._startsOf(other))) continue;
          seen.add(SongLyrics._startsOf(other));
          shifts.push(steadyShift(lines, other));
        }
        const by = voteShift(shifts);
        if (by) helpers.add("LRCLIB");
        lines = moveLines(lines, by);
      }
    }
    const onOurClock = (other) => {
      const by = lines.length ? steadyShift(lines, other) : 0;
      return Math.abs(by) > 1 ? moveLines(other, -by) : other;
    };
    const qq = onOurClock(found[1]);
    const lrclib = onOurClock(found[2]);
    const main = better.length ? "Better Lyrics" : "LRCLIB";
    const answer = (result) => {
      helpers.delete(main);
      return { lines: result, source: [main, ...helpers].join(", ") };
    };
    const fill = () => {
      for (const [name, other] of [["LRCLIB", lrclib], ["QQ Music", qq]]) {
        if (fillBlanks(lines, other)) helpers.add(name);
      }
    };

    if (byWord(lines)) {
      fill();
      return answer(lines);
    }
    if (byWord(qq) && !lines.length) return { lines: qq, source: "QQ Music" };
    if (byWord(qq)) {
      // QQ Music knows when words are sung but often mishears them, so it only
      // lends its times, and only if it is about the same song
      if (better.length && lrclib.length && outvote(lines, qq, lrclib)) helpers.add("LRCLIB");
      const { pairs, share } = matchWords(lines, qq);
      if (share >= 0.6) {
        fill();
        const timed = borrowTimes(lines, pairs);
        if (byWord(timed)) {
          helpers.add("QQ Music");
          return answer(timed);
        }
      }
    }
    const karalyr = await SongLyrics._askKaralyr(song).catch(quiet);
    if (byWord(karalyr)) return { lines: karalyr, source: "Karalyr" };
    if (fillBlanks(lines, lrclib)) helpers.add("LRCLIB");
    if (!lines.length && offline) throw offline;
    return answer(lines);
  }

  static async _findOnLrclib({ title, artist, album, duration }) {
    const exact = { track_name: title, artist_name: artist };
    if (album) exact.album_name = album;
    if (duration >= 1 && duration <= 3600) {
      exact.duration = Math.round(duration);
    }
    const match = await SongLyrics._askLrclib("get", exact);
    if (match?.instrumental) return [];
    const lines = SongLyrics._toLines(match);
    if (lines.length) return lines;
    return (await SongLyrics._searchLrclib({ title, artist, duration }))[0] ?? [];
  }

  static _startsOf(lines) {
    return lines.map((line) => line.start.toFixed(1)).join();
  }

  /** Every version LRCLIB has of a song at this length, closest first. */
  static async _searchLrclib({ title, artist, duration }) {
    // Looser: without "(feat. ...)", "[Official Video]" or extra artists
    const results = await SongLyrics._askLrclib("search", {
      track_name: title.replace(/\s*[([].*?[)\]]/g, "").trim() || title,
      artist_name: artist.split(/,| & | feat\.? /i)[0].trim(),
    });
    const near = (results ?? [])
      .filter((r) => r.syncedLyrics)
      .map((r) => ({ r, off: duration ? Math.abs(r.duration - duration) : 0 }))
      // Another edit of the song would drift out of time
      .filter(({ off }) => off <= 4)
      .sort((a, b) => a.off - b.off);
    return near.map(({ r }) => SongLyrics._toLines(r)).filter((lines) => lines.length);
  }

  /**
   * Runs inside the music tab (the click on the extension icon allows that)
   * and reports what is playing. A plain function, because Chrome sends its
   * source text to the tab and method syntax doesn't survive that.
   */
  static _readPlayer = function () {
    const info = navigator.mediaSession?.metadata;
    const media = [...document.querySelectorAll("video, audio")]
      .filter((m) => m.duration > 0)
      .sort((a, b) => Number(a.paused) - Number(b.paused))[0];
    if (!info?.title || !media) return null;
    const player = document.getElementById("movie_player");
    return {
      title: info.title,
      artist: info.artist,
      album: info.album,
      at: Date.now(),
      time: media.currentTime,
      playerTime: player?.getCurrentTime?.(),
      duration: player?.getDuration?.() ?? media.duration,
      playing: !media.paused,
      rate: media.playbackRate,
    };
  };

  static async readTab(tabId) {
    const [answer] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: SongLyrics._readPlayer,
    });
    return answer?.result ?? null;
  }
}

class HeardWords {
  static get supported() {
    return !!(window.SpeechRecognition ?? window.webkitSpeechRecognition);
  }

  /** @param {() => number} clock seconds, the time base for the lines */
  constructor(clock, onProblem) {
    this.lines = [];
    this._clock = clock;
    this._onProblem = onProblem;
    this._running = false;
  }

  /** @param {MediaStreamTrack} track the audio being visualized */
  start(track) {
    if (this._running) return;
    this._running = true;
    const Recognition =
      window.SpeechRecognition ?? window.webkitSpeechRecognition;
    const recognition = (this._recognition = new Recognition());
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language;
    let failures = 0;

    recognition.onresult = (event) => {
      failures = 0;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        this._hear(this._session, i, event.results[i][0].transcript);
      }
    };
    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      failures++;
      if (event.error === "network" && failures < 4) return;
      this._running = false;
      this._onProblem(event.error);
    };
    // Browsers end a session after a pause; carry on while the mode is open
    recognition.onend = () => {
      if (!this._running) return;
      this._retry = setTimeout(begin, 250 * 2 ** failures);
    };
    const begin = () => {
      this._session = (this._session ?? 0) + 1;
      this._utterances = new Map();
      try {
        // Browsers that can't take a track ignore it and use the microphone
        recognition.start(track);
      } catch (error) {
        this._running = false;
        this._onProblem(error.name);
      }
    };
    begin();
  }

  stop() {
    this._running = false;
    clearTimeout(this._retry);
    this._recognition?.abort();
  }

  /** The guess for an utterance grows and is corrected as more is heard. */
  _hear(session, index, transcript) {
    const now = this._clock();
    const texts = splitWords(transcript);
    let words = this._utterances.get(index);
    if (!words) this._utterances.set(index, (words = []));

    // Words often arrive in bursts, so new ones are dealt out one by one
    let at = Math.max(now, words.at(-1)?.end ?? 0);
    texts.forEach((text, i) => {
      if (words[i]) {
        words[i].text = text;
        return;
      }
      const word = { text, start: at, end: at + 0.12 };
      at += Math.min(0.12, 0.6 / (texts.length - words.length + 1));
      words.push(word);
      this._place(word);
    });
  }

  _place(word) {
    let line = this.lines.at(-1);
    if (!line || line.words.length >= 6 || word.start - line.end > 1.2) {
      line = { start: word.start, end: word.end, words: [] };
      this.lines.push(line);
      if (this.lines.length > 40) this.lines.shift();
    }
    line.words.push(word);
    line.end = word.end;
    line.revision = (line.revision ?? 0) + 1;
  }
}
