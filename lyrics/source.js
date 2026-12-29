/**
 * Where the words come from. Either way the result is the same shape:
 *
 *   line: { start, end, words: [{ text, start, end }] }   (seconds)
 *
 * Most synced lyrics only say when a line starts. Those lines are marked
 * `byLine`, and their words arrive together instead of at guessed moments.
 *
 *   SongLyrics - the extension reads which song is playing, and time-synced
 *                lyrics come from karalyr.com (per word) or lrclib.net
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
      const marked = [
        ...text.matchAll(/<(\d+):(\d+(?:[.:]\d+)?)>\s*([^<]*)/g),
      ].filter((m) => m[3].trim());
      if (!marked.length) {
        lines.push(wholeLine(plain, start, end));
        return;
      }
      const words = marked.flatMap(([, m, s, chunk], w) => {
        const from = seconds(m, s);
        const next = marked[w + 1];
        return spreadWords(
          chunk,
          from,
          next ? seconds(next[1], next[2]) : Math.min(end, from + 1),
        );
      });
      lines.push({ start, end: words.at(-1).end, words });
    });
    return lines;
  }

  /** Reads line and word times from LRCLIB's "Lyricsfile" YAML. */
  static parseLyricsfile(yaml) {
    const rows = yaml.split(/\r?\n/);
    const first = rows.findIndex((r) => /^lines:\s*$/.test(r)) + 1;
    if (!first) return [];
    const unquote = (value) => {
      if (value.startsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
      if (value.startsWith('"')) {
        try {
          return JSON.parse(value);
        } catch {
          return value.slice(1, -1);
        }
      }
      return value;
    };

    const raw = [];
    let lineColumn = -1;
    let word = null;
    for (const row of rows.slice(first)) {
      if (/^[a-z]/.test(row)) break; // the next top-level key
      const m = row.match(/^(\s*)(- +)?(\w+):\s*(.*?)\s*$/);
      if (!m) continue;
      const column = m[1].length + (m[2]?.length ?? 0);
      if (lineColumn < 0) lineColumn = column;
      if (m[2]) {
        if (column === lineColumn) raw.push({ words: [] });
        else raw.at(-1).words.push((word = {}));
      }
      const item = column === lineColumn ? raw.at(-1) : word;
      if (item && m[3] !== "words") item[m[3]] = unquote(m[4]);
    }

    const lines = [];
    for (const { text = "", start_ms, end_ms, words } of raw) {
      const start = Number(start_ms) / 1000;
      if (!text.trim() || !Number.isFinite(start)) continue;
      // Syllable-timed files split words; join pieces that have no space between
      const joined = [];
      for (const w of words) {
        const piece = {
          text: w.text ?? "",
          start: Number(w.start_ms) / 1000,
          end: Number(w.end_ms ?? w.start_ms) / 1000,
        };
        const last = joined.at(-1);
        if (last && !/\s$/.test(last.text) && !/^\s/.test(piece.text)) {
          last.text += piece.text;
          last.end = piece.end;
        } else joined.push(piece);
      }
      const timed = joined
        .map((w) => ({ ...w, text: w.text.trim() }))
        .filter((w) => w.text && Number.isFinite(w.start));
      const end = Number(end_ms) / 1000 || start + 4;
      lines.push(
        timed.length
          ? { start, end: timed.at(-1).end, words: timed }
          : wholeLine(text, start, end),
      );
    }
    return lines.sort((a, b) => a.start - b.start);
  }

  static _toLines(record) {
    if (record?.hasWordSync && record.lyricsfile) {
      const lines = SongLyrics.parseLyricsfile(record.lyricsfile);
      if (lines.length) return lines;
    }
    return record?.syncedLyrics ? SongLyrics.parseLrc(record.syncedLyrics) : [];
  }

  static async _ask(address, params, headers = {}) {
    const query = new URLSearchParams(params);
    const response = await fetch(`${address}?${query}`, { headers });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${address}: ${response.status}`);
    return response.json();
  }

  static _askLrclib(path, params) {
    return SongLyrics._ask(`https://lrclib.net/api/${path}`, params, {
      "Lrclib-Client": "audVis (browser extension)",
    });
  }

  /** Karalyr is small, but everything in it is timed word by word. */
  static async _findByWord(params) {
    try {
      const match = await SongLyrics._ask("https://karalyr.com/api/get", params);
      const lines = SongLyrics._toLines(match);
      return lines.some((l) => !l.byLine) ? lines : [];
    } catch (error) {
      console.warn("Word-timed lyrics lookup failed:", error);
      return [];
    }
  }

  /** @returns {Promise<Array>} lines, or [] when nobody has synced this song */
  static async find({ title, artist, album, duration }) {
    const exact = { track_name: title, artist_name: artist };
    if (album) exact.album_name = album;
    if (duration >= 1 && duration <= 3600) {
      exact.duration = Math.round(duration);
    }
    // Without a length it could match another version of the song
    const byWord = exact.duration ? await SongLyrics._findByWord(exact) : [];
    if (byWord.length) return byWord;

    const match = await SongLyrics._askLrclib("get", exact);
    if (match?.instrumental) return [];
    const lines = SongLyrics._toLines(match);
    if (lines.length) return lines;

    // Looser: without "(feat. ...)", "[Official Video]" or extra artists
    const results = await SongLyrics._askLrclib("search", {
      track_name: title.replace(/\s*[([].*?[)\]]/g, "").trim() || title,
      artist_name: artist.split(/,| & | feat\.? /i)[0].trim(),
    });
    const near = (results ?? [])
      .filter((r) => r.syncedLyrics || r.hasWordSync)
      .map((r) => ({ r, off: duration ? Math.abs(r.duration - duration) : 0 }))
      // Another edit of the song would drift out of time
      .filter(({ off }) => off <= 4)
      .sort((a, b) => a.off - b.off);
    return near.length ? SongLyrics._toLines(near[0].r) : [];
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
