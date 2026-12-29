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
    this._shift = 0;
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
    if (Math.abs(shift) < 1.5) this._shift = 0;
    // A late clock only ever reads low, so the highest reading is the truest
    else if (Math.abs(shift - this._shift) < 1.5) {
      this._shift = Math.max(this._shift, shift);
    } else this._shift = shift;
    return time + this._shift;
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
    const song = `${playing.title}\n${playing.artist}`;
    const changed = song !== this._song;
    if (changed) {
      this._song = song;
      this._stopListening();
      this.stage.setLines([]);
      this._load(song, playing);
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
    const name = `${playing.title} · ${playing.artist}`;
    this._onStatus(`Finding lyrics for ${name}`);
    if (!this._found.has(song)) this._found.set(song, SongLyrics.find(playing));
    let lines = [];
    let source = "";
    let failed = false;
    try {
      ({ lines, source } = await this._found.get(song));
    } catch (error) {
      console.warn("Lyrics lookup failed:", error);
      this._found.delete(song); // try again next time it plays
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
