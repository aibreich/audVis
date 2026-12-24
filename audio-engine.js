/**
 * Audio capture and analysis. Nothing in this file draws.
 *
 *   AudioCapture  - asks the browser for a stream (mic, or tab/system audio)
 *   AudioEngine   - turns that stream into the signals the visuals read
 *   BeatTracker   - onsets, beats and BPM
 *   BandEnergy    - low / mid / high energy, normalized 0..1
 *
 * All smoothing is expressed in milliseconds, so the visuals behave the same
 * at 30, 60 or 144 fps.
 */

/** Share of the distance to cover this step for a time constant of `tauMs`. */
function smoothingStep(dtMs, tauMs) {
  return 1 - Math.exp(-dtMs / tauMs);
}

class AudioCaptureError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AudioCaptureError";
    this.code = code;
  }
}

class AudioCapture {
  /**
   * Browsers turn on voice-call processing by default. It gates sustained
   * notes, removes "noise" such as cymbals and flattens dynamics, so it has to
   * be off for music.
   */
  static get RAW_AUDIO() {
    return {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
    };
  }

  static isMobile() {
    return (
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      // iPadOS identifies itself as a Mac
      (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    );
  }

  /** No mobile browser lets a page capture the audio of other apps or tabs. */
  static canCaptureSystemAudio() {
    return (
      !AudioCapture.isMobile() &&
      typeof navigator.mediaDevices?.getDisplayMedia === "function"
    );
  }

  static async openMicrophone() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new AudioCaptureError(
        "unsupported",
        "Microphone access needs a secure page (https or localhost).",
      );
    }
    return navigator.mediaDevices.getUserMedia({
      audio: AudioCapture.RAW_AUDIO,
    });
  }

  static async openSystemAudio() {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      // A video track is mandatory, but the frames are never used.
      video: { frameRate: 1 },
      audio: AudioCapture.RAW_AUDIO,
      systemAudio: "include",
      surfaceSwitching: "include",
    });
    if (stream.getAudioTracks().length === 0) {
      stream.getTracks().forEach((track) => track.stop());
      throw new AudioCaptureError(
        "no-audio",
        "That share had no audio. In Chrome or Edge, share a browser tab and turn on tab audio.",
      );
    }
    return stream;
  }
}

/** Detects onsets from rises in level, then finds the tempo they repeat at. */
class BeatTracker {
  constructor() {
    this.minBeatIntervalMs = 260;
    this.slotMs = 20; // onset history resolution
    this.historySlots = 400; // 8 seconds
    this._history = new Float32Array(this.historySlots);
    this._ordered = new Float32Array(this.historySlots);
    this._acf = new Float32Array(this.historySlots >> 1);
    this.reset();
  }

  reset() {
    this.beatDetected = false;
    this.bpmEstimate = 0;
    this.onset = 0; // rise in level over roughly the last 40 ms
    this._mean = 0;
    this._variance = 0;
    this._armed = true;
    this._lastBeatTs = -Infinity;
    this._history.fill(0);
    this._slot = -1;
    this._slotsSeen = 0;
    this._lastTempoTs = 0;
  }

  /** @param {number} flux summed rise in level since the previous update */
  update(flux, timestampMs, dtMs) {
    this.beatDetected = false;
    this.onset = this.onset * Math.exp(-dtMs / 40) + flux;

    // The threshold follows the track: busy passages need a bigger rise.
    const threshold = Math.max(
      0.06,
      this._mean + 1.3 * Math.sqrt(this._variance),
    );
    if (
      this._armed &&
      this.onset > threshold &&
      timestampMs - this._lastBeatTs >= this.minBeatIntervalMs
    ) {
      this.beatDetected = true;
      this._armed = false;
      this._lastBeatTs = timestampMs;
    } else if (this.onset < threshold * 0.6) {
      this._armed = true;
    }

    const step = smoothingStep(dtMs, 1500);
    const diff = this.onset - this._mean;
    this._mean += diff * step;
    this._variance += (diff * diff - this._variance) * step;

    this._record(timestampMs);
    if (timestampMs - this._lastTempoTs > 500) {
      this._lastTempoTs = timestampMs;
      this._estimateTempo();
    }
  }

  _record(timestampMs) {
    const slot = Math.floor(timestampMs / this.slotMs);
    const n = this.historySlots;
    if (this._slot < 0) this._slot = slot - 1;
    const steps = Math.min(n, slot - this._slot);
    // Frames slower than a slot leave gaps, so fill every slot since last time.
    for (let k = steps - 1; k >= 0; k--) {
      this._history[(slot - k) % n] = this.onset;
    }
    if (steps === 0) {
      const at = slot % n;
      this._history[at] = Math.max(this._history[at], this.onset);
    }
    this._slotsSeen = Math.min(n, this._slotsSeen + steps);
    this._slot = slot;
  }

  /** Autocorrelation of the onset history, scored over 60..180 BPM. */
  _estimateTempo() {
    const n = this.historySlots;
    if (this._slotsSeen < n / 2) return;

    const x = this._ordered;
    let mean = 0;
    for (let i = 0; i < n; i++) {
      x[i] = this._history[(this._slot + 1 + i) % n];
      mean += x[i];
    }
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      x[i] -= mean;
      energy += x[i] * x[i];
    }
    if (energy / n < 1e-5) {
      this.bpmEstimate = 0;
      return;
    }

    const acf = this._acf;
    for (let lag = 0; lag < acf.length; lag++) {
      let sum = 0;
      for (let i = lag; i < n; i++) sum += x[i] * x[i - lag];
      acf[lag] = sum / energy;
    }
    const at = (lag) => {
      const i = Math.floor(lag);
      if (i + 1 >= acf.length) return 0;
      return acf[i] + (acf[i + 1] - acf[i]) * (lag - i);
    };

    let best = 0;
    let bestScore = 0;
    for (let bpm = 60; bpm <= 180; bpm += 0.5) {
      const lag = 60000 / bpm / this.slotMs;
      const repeat = (at(lag) + at(lag * 2) + at(lag * 3)) / 3;
      // A track repeats at half and double its tempo too; prefer the reading
      // nearer 120 BPM. (174 can still read as 87, which is the same pulse.)
      const octaves = Math.log2(bpm / 120);
      const score = repeat * Math.exp(-1.25 * octaves * octaves);
      if (score > bestScore) {
        bestScore = score;
        best = bpm;
      }
    }
    // Too weak to be a pulse: report nothing rather than a random number.
    this.bpmEstimate = bestScore > 0.12 ? best : 0;
  }
}

/**
 * Low / mid / high energy. Each value is half absolute level and half position
 * within the band's recent range, so sustained sound stays visible while
 * changes still stand out.
 */
class BandEnergy {
  constructor() {
    this.minRange = 0.15;
    this._min = new Float32Array(3);
    this._max = new Float32Array(3);
    this.reset();
  }

  reset() {
    this._min.fill(0);
    this._max.fill(0);
    this.lowNorm = 0;
    this.midNorm = 0;
    this.highNorm = 0;
    this.combinedNorm = 0;
    this.dominantBand = 1; // 0 low, 1 mid, 2 high
  }

  update(low, mid, high, dtMs) {
    this.lowNorm = this._normalize(0, low, dtMs);
    this.midNorm = this._normalize(1, mid, dtMs);
    this.highNorm = this._normalize(2, high, dtMs);

    if (this.lowNorm >= this.midNorm && this.lowNorm >= this.highNorm)
      this.dominantBand = 0;
    else if (this.highNorm >= this.midNorm) this.dominantBand = 2;
    else this.dominantBand = 1;

    const combined =
      this.lowNorm * 0.45 + this.midNorm * 0.35 + this.highNorm * 0.2;
    this.combinedNorm +=
      (combined - this.combinedNorm) * smoothingStep(dtMs, 120);
  }

  _normalize(band, x, dtMs) {
    const fast = smoothingStep(dtMs, 60);
    const slow = smoothingStep(dtMs, 4000);
    const min = this._min;
    const max = this._max;
    min[band] += (x - min[band]) * (x < min[band] ? fast : slow);
    max[band] += (x - max[band]) * (x > max[band] ? fast : slow);

    const range = Math.max(this.minRange, max[band] - min[band]);
    const relative = Math.max(0, Math.min(1, (x - min[band]) / range));
    return Math.min(1, 0.5 * x + 0.5 * relative);
  }
}

class AudioEngine {
  constructor({ bandCount = 128, wavePoints = 512 } = {}) {
    // --- Outputs, reused every frame ---
    /** Level per band, 0..255. Fast: what bars and circles should read. */
    this.spectrum = new Float32Array(bandCount);
    /** The same bands with slower motion, for drifting point clouds. */
    this.smoothSpectrum = new Float32Array(bandCount);
    /** Waveform, roughly -1..1, aligned so a steady note stands still. */
    this.wave = new Float32Array(wavePoints);
    this.waveLeft = new Float32Array(wavePoints);
    this.waveRight = new Float32Array(wavePoints);
    this.beat = new BeatTracker();
    this.bands = new BandEnergy();

    // --- Tuning ---
    this.minHz = 30;
    this.maxHz = 16000;
    /** Below this, bands are spaced evenly in Hz; above it, by octave. */
    this.warpHz = 200;
    /** Lifts treble to offset the natural roll-off of music. */
    this.tiltDbPerOctave = 2;
    /** Distance from the loudest recent band down to an empty bar. */
    this.rangeDb = 48;
    /** Auto-gain never amplifies past this, so a silent room stays still. */
    this.minReferenceDb = -62;
    this.referenceFallDbPerSec = 2;
    this.attackMs = 12;
    this.releaseMs = 130;

    this.context = null;
    this.stream = null;
    this._levels = new Float32Array(bandCount);
    this._previousLevels = new Float32Array(bandCount);
    this._resetState();
  }

  get active() {
    return this.stream !== null;
  }

  get sampleRate() {
    return this.context ? this.context.sampleRate : 0;
  }

  /**
   * Opens a stream and starts analysing it. Call from a click handler: the
   * context is created before the permission prompt because Safari only allows
   * that while the click is still being handled.
   *
   * @param {() => Promise<MediaStream>} openStream
   * @param {() => void} onEnded called if the source ends by itself
   */
  async start(openStream, onEnded) {
    this.stop();
    const context = new (window.AudioContext || window.webkitAudioContext)();
    let stream = null;
    try {
      stream = await openStream();
      if (context.state !== "running") await context.resume();
    } catch (error) {
      if (stream) stream.getTracks().forEach((track) => track.stop());
      context.close();
      throw error;
    }

    this.context = context;
    this.stream = stream;
    this._connect();
    // track.stop() does not fire "ended", so this is always the user or the OS.
    stream.getAudioTracks()[0].addEventListener("ended", () => {
      if (this.stream === stream) onEnded();
    });
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach((track) => track.stop());
    if (this.context) this.context.close();
    this.stream = null;
    this.context = null;
    this._resetState();
  }

  /** Reads the current audio. Call once per animation frame. */
  update(timestampMs) {
    if (!this.context) return;
    const dtMs = this._lastTs
      ? Math.max(1, Math.min(100, timestampMs - this._lastTs))
      : 16;
    this._lastTs = timestampMs;

    this._readLevels(dtMs);
    this._updateSpectrum(dtMs);
    this.bands.update(
      this._rangeLevel(this.minHz, 150),
      this._rangeLevel(150, 2000),
      this._rangeLevel(2000, this._topHz),
      dtMs,
    );
    this.beat.update(this._flux(), timestampMs, dtMs);
    this._updateWave(dtMs);
  }

  _resetState() {
    this._lastTs = 0;
    this._referenceDb = -40;
    this._peak = 0;
    this._levels.fill(0);
    this._previousLevels.fill(0);
    this.spectrum.fill(0);
    this.smoothSpectrum.fill(0);
    this.wave.fill(0);
    this.waveLeft.fill(0);
    this.waveRight.fill(0);
    this.beat.reset();
    this.bands.reset();
  }

  /**
   * Two FFT sizes run side by side. The long one separates bass notes; the
   * short one keeps hi-hats and snares tight. Nothing is routed to the
   * speakers, so there is no echo or feedback.
   */
  _connect() {
    const context = this.context;
    const source = context.createMediaStreamSource(this.stream);
    const sizeFor = (seconds) =>
      2 ** Math.round(Math.log2(context.sampleRate * seconds));
    const analyser = (fftSize) => {
      const node = context.createAnalyser();
      node.fftSize = fftSize;
      node.smoothingTimeConstant = 0; // smoothing happens per band instead
      return node;
    };

    this._long = analyser(sizeFor(0.085));
    this._short = analyser(sizeFor(0.021));
    source.connect(this._long);
    source.connect(this._short);

    this._left = analyser(this._long.fftSize);
    this._right = analyser(this._long.fftSize);
    const splitter = context.createChannelSplitter(2);
    source.connect(splitter);
    splitter.connect(this._left, 0);
    splitter.connect(this._right, 1);

    this._longDb = new Float32Array(this._long.frequencyBinCount);
    this._shortDb = new Float32Array(this._short.frequencyBinCount);
    this._time = new Float32Array(this._long.fftSize);
    this._timeLeft = new Float32Array(this._long.fftSize);
    this._timeRight = new Float32Array(this._long.fftSize);
    this._layoutBands();
  }

  /** Band edges in Hz, plus each band's treble lift and FFT blend. */
  _layoutBands() {
    const n = this.spectrum.length;
    this._topHz = Math.min(this.maxHz, this.context.sampleRate * 0.45);
    const warp = (hz) => Math.log((hz + this.warpHz) / this.warpHz);
    const lo = warp(this.minHz);
    const hi = warp(this._topHz);

    this._edges = new Float32Array(n + 1);
    for (let i = 0; i <= n; i++) {
      this._edges[i] =
        this.warpHz * (Math.exp(lo + ((hi - lo) * i) / n) - 1);
    }
    this._tilt = new Float32Array(n);
    this._shortMix = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const hz = (this._edges[i] + this._edges[i + 1]) / 2;
      this._tilt[i] =
        this.tiltDbPerOctave * Math.log2(Math.max(hz, 100) / 1000);
      // 0 = long FFT only, 1 = short FFT only, blended from 1.2 to 2.4 kHz
      this._shortMix[i] = Math.max(0, Math.min(1, Math.log2(hz / 1200)));
    }
  }

  /** Power between two frequencies, in units where a full-scale sine is 0 dB. */
  _bandPower(db, hzFrom, hzTo) {
    const hzPerBin = this.context.sampleRate / 2 / db.length;
    const last = db.length - 1;
    const power = (bin) => 10 ** (db[Math.max(1, Math.min(last, bin))] / 10);
    // Bin b covers b-0.5 .. b+0.5
    const from = hzFrom / hzPerBin;
    const to = hzTo / hzPerBin;
    let sum = 0;
    if (to - from < 2) {
      // Narrower than the FFT can resolve: interpolate instead of repeating bins
      const centre = (from + to) / 2;
      const bin = Math.floor(centre);
      const mix = centre - bin;
      sum = (power(bin) * (1 - mix) + power(bin + 1) * mix) * (to - from);
    } else {
      for (let b = Math.round(from); b <= Math.round(to); b++) {
        const covered = Math.min(to, b + 0.5) - Math.max(from, b - 0.5);
        if (covered > 0) sum += power(b) * covered;
      }
    }
    // Undo the analyser's Blackman window (mean square 0.3046) and the
    // half-amplitude of a one-sided spectrum.
    return (sum * 4) / 0.3046;
  }

  /** Fills `_levels` (0..1 per band) and moves the auto-gain reference. */
  _readLevels(dtMs) {
    this._long.getFloatFrequencyData(this._longDb);
    this._short.getFloatFrequencyData(this._shortDb);
    this._previousLevels.set(this._levels);

    const levels = this._levels;
    let loudest = -Infinity;
    for (let i = 0; i < levels.length; i++) {
      const from = this._edges[i];
      const to = this._edges[i + 1];
      const mix = this._shortMix[i];
      let power = 0;
      if (mix < 1) power += (1 - mix) * this._bandPower(this._longDb, from, to);
      if (mix > 0) power += mix * this._bandPower(this._shortDb, from, to);
      const db = 10 * Math.log10(power + 1e-14) + this._tilt[i];
      levels[i] = db;
      if (db > loudest) loudest = db;
    }

    // Quick to back off when it gets loud, slow to turn up when it gets quiet,
    // so a breakdown still looks quieter than the drop.
    if (loudest > this._referenceDb) {
      this._referenceDb +=
        (loudest - this._referenceDb) * smoothingStep(dtMs, 80);
    } else {
      this._referenceDb = Math.max(
        loudest,
        this._referenceDb - (this.referenceFallDbPerSec * dtMs) / 1000,
      );
    }
    this._referenceDb = Math.max(this.minReferenceDb, this._referenceDb);

    const floorDb = this._referenceDb - this.rangeDb;
    for (let i = 0; i < levels.length; i++) {
      const level = (levels[i] - floorDb) / this.rangeDb;
      levels[i] = level < 0 ? 0 : level > 1 ? 1 : level;
    }
  }

  _updateSpectrum(dtMs) {
    const attack = smoothingStep(dtMs, this.attackMs);
    const release = smoothingStep(dtMs, this.releaseMs);
    const slowAttack = smoothingStep(dtMs, 60);
    const slowRelease = smoothingStep(dtMs, 300);
    for (let i = 0; i < this._levels.length; i++) {
      const target = this._levels[i] * 255;
      const fast = target - this.spectrum[i];
      this.spectrum[i] += fast * (fast > 0 ? attack : release);
      const slow = target - this.smoothSpectrum[i];
      this.smoothSpectrum[i] += slow * (slow > 0 ? slowAttack : slowRelease);
    }
  }

  /** RMS level of the bands whose centre falls in a frequency range. */
  _rangeLevel(hzFrom, hzTo) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < this._levels.length; i++) {
      const hz = (this._edges[i] + this._edges[i + 1]) / 2;
      if (hz < hzFrom || hz >= hzTo) continue;
      sum += this._levels[i] * this._levels[i];
      count++;
    }
    return count ? Math.sqrt(sum / count) : 0;
  }

  /** Rise in level since the last frame, weighted toward kick and bass. */
  _flux() {
    let low = 0;
    let lowCount = 0;
    let rest = 0;
    let restCount = 0;
    for (let i = 0; i < this._levels.length; i++) {
      const rise = Math.max(0, this._levels[i] - this._previousLevels[i]);
      if (this._edges[i] < 180) {
        low += rise;
        lowCount++;
      } else {
        rest += rise;
        restCount++;
      }
    }
    return (0.7 * low) / lowCount + (0.3 * rest) / restCount;
  }

  _updateWave(dtMs) {
    this._long.getFloatTimeDomainData(this._time);
    this._left.getFloatTimeDomainData(this._timeLeft);
    this._right.getFloatTimeDomainData(this._timeRight);

    let peak = 0;
    let rightPeak = 0;
    for (let i = 0; i < this._time.length; i++) {
      peak = Math.max(
        peak,
        Math.abs(this._timeLeft[i]),
        Math.abs(this._timeRight[i]),
      );
      rightPeak = Math.max(rightPeak, Math.abs(this._timeRight[i]));
    }
    this._peak +=
      (peak - this._peak) * smoothingStep(dtMs, peak > this._peak ? 20 : 1500);
    // Same idea as the spectrum's auto-gain, with a floor so hiss stays flat.
    const gain = 0.8 / Math.max(0.01, this._peak);

    // Mono sources leave the right channel empty.
    const right = rightPeak === 0 ? this._timeLeft : this._timeRight;
    const stride = Math.max(1, Math.round(this.sampleRate / 24000));
    const start = this._findTrigger(this.wave.length * stride);
    for (let i = 0; i < this.wave.length; i++) {
      const at = start + i * stride;
      this.wave[i] = this._time[at] * gain;
      this.waveLeft[i] = this._timeLeft[at] * gain;
      this.waveRight[i] = right[at] * gain;
    }
  }

  /**
   * Latest point where the bass-heavy part of the signal crosses zero going
   * up, leaving `length` samples after it. Works like an oscilloscope trigger.
   */
  _findTrigger(length) {
    const time = this._time;
    const latest = time.length - length;
    const smooth = smoothingStep(1000 / this.sampleRate, 1); // ~160 Hz low-pass
    let value = 0;
    let trigger = latest;
    for (let i = 0; i < latest; i++) {
      const next = value + (time[i] - value) * smooth;
      if (value < 0 && next >= 0) trigger = i;
      value = next;
    }
    return trigger;
  }
}
