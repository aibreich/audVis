/**
 * Keeps the lyrics stage supplied while Lyrics mode is open: synced lyrics when
 * the song is known, speech recognition when it isn't.
 */
class LyricsFeed {
  /**
   * @param {LyricsStage} stage
   * @param {(message: string) => void} onStatus
   */
  constructor(stage, onStatus) {
    this.stage = stage;
    this._onStatus = onStatus;
    this._found = new Map(); // song -> promise of { lines, source }
    this._clock = { time: 0, at: 0, rate: 0 };
    this._shifts = [];
  }

  /** Position in the song (or since the page opened, for heard words). */
  get time() {
    if (this._heard) return performance.now() / 1000;
    const { time, at, rate } = this._clock;
    return time + ((Date.now() - at) / 1000) * rate;
  }

  /**
   * The media element's clock is exact, but keeps counting when songs are
   * joined without a gap. The player's own clock restarts with each song, but
   * may update only now and then, so it is used just to spot such a shift.
   */
  _position({ time, playerTime }) {
    if (!Number.isFinite(playerTime)) return time;
    const shift = playerTime - time;
    const shifts = this._shifts;
    if (Math.abs(shift) < 1.5) shifts.length = 0;
    else {
      if (shifts.length && Math.abs(shift - shifts.at(-1)) > 1.5) shifts.length = 0;
      shifts.push(shift);
      if (shifts.length > 40) shifts.shift(); // the last 12 seconds
    }
    if (!shifts.length) return time;
    // A late clock reads low, so the truth is near the highest readings. Not
    // the very highest: one odd reading as songs change would stay for good.
    const sorted = [...shifts].sort((a, b) => a - b);
    return time + sorted[Math.max(0, sorted.length - 3)];
  }

  /** @param {{tabId: number|null, track: MediaStreamTrack}} source */
  open({ tabId, track }) {
    if (this._open) return;
    this._open = true;
    this._track = track;
    this._song = null;
    if (tabId === null) this._listen("Listening for words");
    else this._follow(tabId);
  }

  close() {
    this._open = false;
    clearTimeout(this._timer);
    this._stopListening();
    this._clock = { time: 0, at: 0, rate: 0 };
    this.stage.setLines([]);
  }

  async _follow(tabId) {
    if (!this._open) return;
    try {
      const playing = await SongLyrics.readTab(tabId);
      if (!this._open) return;
      if (playing) this._sync(playing);
      else if (!this._heard) this._listen("Listening for words");
    } catch (error) {
      console.warn("Can't read what the tab is playing:", error);
      if (this._open && !this._heard) this._listen("Listening for words");
    }
    if (this._open) this._timer = setTimeout(() => this._follow(tabId), 300);
  }

  _sync(playing) {
    // The title often changes before the length does, and the wrong length
    // finds the wrong lyrics, so look the song up once both have settled
    const last = this._song;
    const same =
      last?.title === playing.title &&
      last.artist === playing.artist &&
      !(Math.abs(last.duration - playing.duration) > 2);
    if (!same) {
      this._song = playing;
      this._loading = false;
      this._shifts = [];
      this._stopListening();
      this.stage.setLines([]);
    } else if (!this._loading) {
      this._loading = true;
      this._load(last, playing);
    }
    if (this._heard) return;
    // Date.now() is shared between tabs, so the trip here adds no delay
    this._clock = {
      time: this._position(playing),
      at: playing.at,
      rate: playing.playing ? playing.rate : 0,
    };
  }

  async _load(song, playing) {
    const { title, artist, duration } = playing;
    const key = `${title}\n${artist}\n${Math.round(duration)}`;
    const name = `${title} · ${artist}`;
    this._onStatus(`Finding lyrics for ${name}`);
    if (!this._found.has(key)) this._found.set(key, SongLyrics.find(playing));
    let lines = [];
    let source = "";
    let failed = false;
    try {
      ({ lines, source } = await this._found.get(key));
    } catch (error) {
      console.warn("Lyrics lookup failed:", error);
      this._found.delete(key); // try again next time it plays
      failed = true;
    }
    if (!this._open || song !== this._song) return;
    if (lines.length) {
      this.stage.setLines([...LyricsFeed.titleCard(playing, lines), ...lines]);
      const byWord = lines.some((line) => !line.byLine);
      this._onStatus(
        `${name} (timed by ${byWord ? "word" : "line"}, ${source})`,
      );
    } else {
      this._listen(
        failed
          ? "Couldn't reach the lyrics library, listening instead"
          : "No synced lyrics for this song, listening instead",
      );
    }
  }

  /** The song's name fills a long intro. */
  static titleCard({ title, artist }, lines) {
    if (lines[0].start < 4) return [];
    const name = title.replace(/\s*[([].*$/, "") || title;
    const words = [
      ...spreadWords(name, 0.3, 1.8),
      ...spreadWords(artist, 1.8, 3),
    ];
    return [{ start: 0, end: 3, title: true, words }];
  }

  _listen(message) {
    if (!HeardWords.supported) {
      this._onStatus("Live lyrics need Chrome, Edge or Safari");
      return;
    }
    this._heard = new HeardWords(
      () => performance.now() / 1000,
      (problem) =>
        this._onStatus(
          problem === "not-allowed" || problem === "service-not-allowed"
            ? "Speech recognition is blocked in this browser"
            : "This browser couldn't turn the audio into words",
        ),
    );
    this.stage.setLines(this._heard.lines, { live: true });
    this._heard.start(this._track);
    this._onStatus(message);
  }

  _stopListening() {
    this._heard?.stop();
    this._heard = null;
  }
}
