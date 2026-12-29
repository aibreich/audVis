class StyleEngine {
  constructor() {
    // Public, smoothed classification (string label for debugging/telemetry)
    this.profile = "mid_energy_balanced";

    // Internal smoothed descriptors (0..1)
    this.energy = 0;
    this.variability = 0;
    this.low = 0;
    this.mid = 0;
    this.high = 0;

    // Beat envelope for subtle modulation (no flashing)
    this._beatEnv = 0;
    this._lastUpdateTs = 0;

    // Smoothed outputs consumed by visuals (avoid per-frame allocations)
    this.out = {
      // Global mapping multipliers (applied in main loop)
      scaleAmp: 0.02, // targetScale = 1 + visualEnergy * scaleAmp
      intensityBase: 0.15,
      intensityAmp: 0.35,

      // Rhythm-based global behavior (small ranges; continuous; no pulses)
      // - `motionSpeedMultiplier` affects time-based motion rates.
      // - `decayRateMultiplier` affects fade/decay speeds (higher = faster decay).
      // - `detailIntensityMultiplier` affects small-detail density (trails/glow/line thickness).
      // - `colorShift` is a subtle 0..1 factor you can map to hue offsets if desired.
      motionSpeedMultiplier: 1.0,
      decayRateMultiplier: 1.0,
      detailIntensityMultiplier: 1.0,
      colorShift: 0.0,

      // Per-mode behavior knobs
      barSpacingScale: 1.0,
      barWidthScale: 1.0,
      barHeightScale: 1.0,

      // Subtle rhythmic modulation
      beatEnv: 0,
    };

    // Tunables (kept conservative to avoid jitter)
    this._alphaEnergy = 0.04;
    this._alphaVariability = 0.06;
    this._alphaBands = 0.08;
    this._alphaOutputs = 0.06;

    // Hysteresis for discrete labels (prevents rapid flipping)
    this._energyLabel = "mid";
    this._variabilityLabel = "balanced";
  }

  update({
    timestampMs,
    combinedNorm,
    normDelta,
    lowNorm,
    midNorm,
    highNorm,
    dominantBand,
    beatDetected,
    bpmEstimate,
  }) {
    // Time step (for beat envelope decay)
    const ts = typeof timestampMs === "number" ? timestampMs : 0;
    const dtMs =
      this._lastUpdateTs > 0 ? Math.max(0, ts - this._lastUpdateTs) : 16;
    this._lastUpdateTs = ts;

    // Smooth descriptors (all 0..1)
    const e = clamp01(combinedNorm);
    const v = clamp01(normDelta);
    this.energy += (e - this.energy) * this._alphaEnergy;
    this.variability += (v - this.variability) * this._alphaVariability;
    this.low += (clamp01(lowNorm) - this.low) * this._alphaBands;
    this.mid += (clamp01(midNorm) - this.mid) * this._alphaBands;
    this.high += (clamp01(highNorm) - this.high) * this._alphaBands;

    // Beat envelope: quick rise on beat, smooth decay
    if (beatDetected) this._beatEnv = Math.min(1, this._beatEnv + 0.25);
    const beatDecayPerMs = 0.0016; // ~0.6s to fade from 1 -> 0
    this._beatEnv = Math.max(0, this._beatEnv - dtMs * beatDecayPerMs);

    // Discrete labels with hysteresis (used only for the profile string)
    this._energyLabel = this._hysteresisEnergyLabel(
      this.energy,
      this._energyLabel,
    );
    this._variabilityLabel = this._hysteresisVariabilityLabel(
      this.variability,
      this._variabilityLabel,
    );

    const bandLabel =
      dominantBand === 0
        ? "bass_heavy"
        : dominantBand === 2
          ? "high_heavy"
          : "balanced";

    // Style profile string (stable, but still updates over time)
    this.profile = `${this._energyLabel}_energy_${this._variabilityLabel}`;

    // Map style → continuous behavior knobs.
    // Goal: feel "aware" but never jumpy; all outputs are smoothed below.
    const target = this._computeTargets({
      energy: this.energy,
      variability: this.variability,
      bandLabel,
      bpmEstimate: typeof bpmEstimate === "number" ? bpmEstimate : 0,
      beatEnv: this._beatEnv,
    });

    // Smooth outputs (single object reused; no allocations)
    for (const k in target) {
      this.out[k] += (target[k] - this.out[k]) * this._alphaOutputs;
    }

    // Expose beat envelope for subtle modulation
    this.out.beatEnv = this._beatEnv;
  }

  _computeTargets({ energy, variability, bandLabel, bpmEstimate, beatEnv }) {
    // Global scale/intensity mappings (kept subtle)
    const scaleAmp = lerp(0.016, 0.028, energy) * lerp(0.95, 1.05, variability);
    const intensityBase = lerp(0.12, 0.2, energy);
    const intensityAmp =
      lerp(0.26, 0.46, energy) * lerp(0.9, 1.08, variability);

    // Bars: tighter + taller for energetic/dynamic, wider + calmer for smooth/low
    const barSpacingScale =
      lerp(1.08, 0.92, energy) * lerp(1.05, 0.95, variability);
    const barWidthScale = lerp(1.1, 0.95, energy);
    const barHeightScale =
      lerp(0.92, 1.12, energy) * lerp(0.95, 1.05, variability);

    const bpm = clamp(bpmEstimate || 0, 0, 220);
    const bpmNorm = bpm > 0 ? clamp01((bpm - 70) / 90) : 0.45; // 70..160 -> 0..1

    // Beat envelope can also gently lift intensity (no pulses)
    const beatLift = 1 + beatEnv * 0.06;

    return {
      scaleAmp: clamp(scaleAmp, 0.012, 0.032),
      intensityBase: clamp(intensityBase, 0.1, 0.24),
      intensityAmp: clamp(intensityAmp * beatLift, 0.22, 0.55),

      // Standardized rhythm behavior knobs (keep within ~1.0..1.1 ranges):
      // - Beat envelope provides short-lived lift.
      // - BPM provides a stable baseline: faster songs = slightly faster motion + decay.
      motionSpeedMultiplier: clamp(
        lerp(0.98, 1.08, bpmNorm) * (1 + beatEnv * 0.04),
        0.95,
        1.12,
      ),
      decayRateMultiplier: clamp(
        lerp(0.98, 1.09, bpmNorm) * (1 + beatEnv * 0.03),
        0.95,
        1.14,
      ),
      detailIntensityMultiplier: clamp(
        lerp(0.98, 1.08, energy) * (1 + beatEnv * 0.05),
        0.95,
        1.15,
      ),
      // Subtle continuous color drift driver (0..1). No direct hue jumps are applied by default.
      colorShift: clamp01(lerp(0.25, 0.75, bpmNorm) * 0.7 + beatEnv * 0.2),

      barSpacingScale: clamp(barSpacingScale, 0.8, 1.2),
      barWidthScale: clamp(barWidthScale, 0.85, 1.2),
      barHeightScale: clamp(barHeightScale, 0.8, 1.25),
    };
  }

  _hysteresisEnergyLabel(x, prev) {
    // Thresholds (with hysteresis band) tuned for combinedNorm 0..1.
    const lowToMid = 0.32;
    const midToHigh = 0.62;
    const h = 0.04;
    if (prev === "low") {
      return x > lowToMid + h ? "mid" : "low";
    }
    if (prev === "high") {
      return x < midToHigh - h ? "mid" : "high";
    }
    // prev === mid
    if (x < lowToMid - h) return "low";
    if (x > midToHigh + h) return "high";
    return "mid";
  }

  _hysteresisVariabilityLabel(x, prev) {
    const smoothToBal = 0.2;
    const balToFast = 0.55;
    const h = 0.05;
    if (prev === "smooth") {
      return x > smoothToBal + h ? "balanced" : "smooth";
    }
    if (prev === "fast") {
      return x < balToFast - h ? "balanced" : "fast";
    }
    // balanced
    if (x < smoothToBal - h) return "smooth";
    if (x > balToFast + h) return "fast";
    return "balanced";
  }
}

function clamp(x, min, max) {
  return x < min ? min : x > max ? max : x;
}
function clamp01(x) {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** H in degrees 0..360, S/L in 0..1. Returns [r,g,b] bytes. */
function hslToRgbBytes(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = clamp(s, 0, 1);
  l = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) {
    r1 = c;
    g1 = x;
  } else if (hp < 2) {
    r1 = x;
    g1 = c;
  } else if (hp < 3) {
    g1 = c;
    b1 = x;
  } else if (hp < 4) {
    g1 = x;
    b1 = c;
  } else if (hp < 5) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  const m = l - c / 2;
  return [
    Math.round(clamp((r1 + m) * 255, 0, 255)),
    Math.round(clamp((g1 + m) * 255, 0, 255)),
    Math.round(clamp((b1 + m) * 255, 0, 255)),
  ];
}

/**
 * Decides how colors reach the canvas.
 *
 * "oled": full saturation, lightness kept near the point where a hue is purest,
 * and the wider Display-P3 range on screens that have it.
 * "standard": exactly the color each mode asks for.
 */
class ScreenPalette {
  /** Fainter than this, an OLED pixel is murky grey and smears; leave it off. */
  static OLED_MIN_ALPHA = 0.06;

  /**
   * A canvas keeps its color range for life, so this is settled on page load.
   * Ordinary screens keep an ordinary canvas: wide color gains nothing there.
   */
  static openContext(canvas) {
    const wide = window.matchMedia("(color-gamut: p3)").matches;
    return canvas.getContext("2d", {
      colorSpace: wide ? "display-p3" : "srgb",
    });
  }

  constructor(ctx) {
    this.oled = true;
    const wideCanvas =
      ctx?.getContextAttributes?.().colorSpace === "display-p3" &&
      !!window.CSS?.supports?.("color", "color(display-p3 1 0 0)");
    // Read on every use: the window can move to another monitor.
    this._wideScreen = wideCanvas
      ? window.matchMedia("(color-gamut: p3)")
      : null;
  }

  get wide() {
    return this.oled && !!this._wideScreen?.matches;
  }

  get minAlpha() {
    return this.oled ? ScreenPalette.OLED_MIN_ALPHA : 0;
  }

  /** H in degrees, S/L/alpha in 0..1. Returns a CSS color. */
  hsl(h, s, l, alpha = 1) {
    if (!this.oled) return `hsla(${h}, ${s * 100}%, ${l * 100}%, ${alpha})`;
    const [r, g, b] = this.hslBytes(h, s, l);
    return this.rgb(r, g, b, alpha);
  }

  /** Same color as hsl(), as [r, g, b] bytes to store and pass to rgb() later. */
  hslBytes(h, s, l) {
    if (!this.oled) return hslToRgbBytes(h, s, l);
    // Past 50% a color only gets whiter, so louder sounds stop just above it.
    let light = l <= 0.5 ? l : 0.5 + (l - 0.5) * 0.3;
    // Pure blue looks far darker than any other hue; lift it a little.
    const fromBlue = Math.abs((((h % 360) + 360) % 360) - 240);
    light *= 1 + 0.16 * Math.max(0, 1 - fromBlue / 45);
    return hslToRgbBytes(h, 1, light);
  }

  rgb(r, g, b, alpha = 1) {
    return this.wide
      ? `color(display-p3 ${r / 255} ${g / 255} ${b / 255} / ${alpha})`
      : `rgba(${r},${g},${b},${alpha})`;
  }

  /** Removes most of the grey from a mix and brings it to full brightness. */
  purify(r, g, b) {
    if (!this.oled) return [r, g, b];
    const grey = Math.min(r, g, b) * 0.9;
    const gain = 255 / Math.max(1, Math.max(r, g, b) - grey);
    return [(r - grey) * gain, (g - grey) * gain, (b - grey) * gain];
  }
}

/** Every mode, in menu order. `scene` modes need WebGL (scenes.js). */
const MODES = [
  { id: "lyrics", name: "Lyrics" },
  { id: "sphere", name: "Sphere", scene: true },
  { id: "spikes", name: "Spikes", scene: true },
  { id: "knot", name: "Knot", scene: true },
  { id: "frequency3x", name: "Rain Drops" },
  { id: "frequency4x", name: "Frequency Bars" },
  { id: "circular", name: "Circular" },
  { id: "audioGeometry", name: "Audio Geometry", scene: true },
];
const DEFAULT_MODE = "frequency3x";

/** A made-up beat, so modes can be tried before any sound is connected. */
class PreviewSignal {
  fill(audio, timestampMs) {
    const t = timestampMs / 1000;
    const beat = t * 1.5;
    const kick = Math.exp(-(beat % 1) * 5);
    const snare = Math.exp(-((beat + 1) % 2) * 6);
    const hat = Math.exp(-((beat * 2) % 1) * 7);
    const n = audio.spectrum.length;
    for (let i = 0; i < n; i++) {
      const x = i / (n - 1);
      const notes =
        Math.max(0, Math.sin(x * 34 + Math.sin(t * 0.7) * 2)) *
        Math.max(0, Math.sin(x * 9 - t * 0.9));
      const level =
        (0.45 + kick * 0.5) * Math.exp(-((x * 8) ** 2)) +
        (0.34 + 0.55 * notes + snare * 0.25) * Math.exp(-((x - 0.35) ** 2) * 9) +
        (0.3 + hat * 0.4 + notes * 0.3) * Math.max(0, x - 0.4) * 1.5;
      const value = 235 * clamp01(level);
      audio.spectrum[i] += (value - audio.spectrum[i]) * 0.3;
      audio.smoothSpectrum[i] += (value - audio.smoothSpectrum[i]) * 0.1;
    }
    audio.bands.lowNorm = 0.3 + kick * 0.5;
    audio.bands.midNorm = 0.35 + snare * 0.3;
    audio.bands.highNorm = 0.2 + hat * 0.3;
    audio.bands.combinedNorm = 0.35 + kick * 0.25;
    audio.beat.beatDetected = Math.floor(beat) !== this._lastBeat;
    this._lastBeat = Math.floor(beat);
  }
}

class AudioVisualizer {
  constructor() {
    // Capture + analysis live in audio-engine.js; this class only draws.
    this.audio = new AudioEngine();
    this.isPlaying = false;
    this.animationId = null;

    this.canvas = document.getElementById("visualizer");
    this.ctx = ScreenPalette.openContext(this.canvas);
    this.palette = new ScreenPalette(this.ctx);
    /** Drawing area in CSS pixels; the canvas itself has more on sharp screens */
    this.view = { width: 0, height: 0 };
    this.pixelRatio = 1;

    this.scenes = new Scenes(document.getElementById("scene"));
    this.lyrics = new LyricsStage(this.palette);
    this.lyricsFeed = new LyricsFeed(this.lyrics, (message) =>
      this.updateStatus(message),
    );
    /** Set until sound is first connected */
    this.preview = new PreviewSignal();

    // Views onto the engine's outputs (same arrays every frame, 0..255 per band)
    this.frequencyData = this.audio.spectrum;

    // Rhythm / beat tracking (kept lightweight, no per-frame allocations)
    this.rhythm = this.audio.beat;
    this.energyNorm = this.audio.bands;
    this._beatPending = false; // a beat seen since the last drawn frame
    this.style = new StyleEngine();
    this.behavior = this.style.out;
    // Continuous (non-beat) energy signal for visuals (smoothed; no spikes)
    this.visualEnergy = 0; // 0..1-ish
    this.visualScale = 1; // smoothed scale derived from visualEnergy
    this.visualIntensity = 0; // 0..1 subtle global intensity (no flashing)
    // Adaptive smoothing state (fast tracks vs slow tracks)
    this._prevTargetEnergy = 0;
    this._deltaEnv = 0.02; // rolling “typical delta” envelope to normalize change rate

    this.sensitivity = 1.0;
    // Hue offset (0..360) to rotate the global rainbow palette
    this.hueOffset = 200;
    this.visualType = DEFAULT_MODE;
    this._lastVisualType = this.visualType;

    // Raindrop effect properties for Frequency 3x
    this.raindrops = [];
    this.raindropInterval = 200; // Create raindrop every 200ms when bars are active (increased from 100ms)
    this.barRaindropTimers = []; // Individual timers for each bar position

    // Frame timing, shown in the debug menu
    this._perf = {
      avgFrameMs: 0,
      lastFrameTs: 0,
    };

    // Audio Geometry (3D particle graph, FFT-driven)
    this._agCap = 1500;
    this._agRing = null;
    this._agHead = 0;
    this._agCount = 0;
    this._agCentroidSm = 0.5;
    this._agAmpSm = 0;
    this._agProjSX = new Float32Array(this._agCap);
    this._agProjSY = new Float32Array(this._agCap);
    this._agProjA = new Float32Array(this._agCap);
    this._agProjSize = new Float32Array(this._agCap);
    this._agProjR = new Uint8Array(this._agCap);
    this._agProjG = new Uint8Array(this._agCap);
    this._agProjB = new Uint8Array(this._agCap);
    this._agShapes = new Float32Array(4096 * Scenes.SHAPE);
    /** When true, draws lines between consecutive temporal particles */
    this._agSequentialLines = true;
    this._agNeighborDistSq = 72 * 72;
    this._agNeighborLookahead = 26;
    this._agMaxAgeMs = 5000;
    this._agFocal = 420;
    /** Fraction of canvas width/height used as padding from each edge (e.g. 0.06 ≈ 6%). */
    this._agMarginPct = 0.06;
    /**
     * Radial softness for screen-space confinement (higher = tighter pull toward center
     * before asymptote; ~0.75–1.05 feels expansive but contained).
     */
    this._agRadialKappa = 0.88;
    /** Multiplier on remapped radius so the cloud sits slightly inside the padded ellipse. */
    this._agInnerScale = 0.9;
    /** Smoothed 0..1 “near boundary” signal used to gently bias new spawns inward. */
    this._agEdgePressure = 0;
    this._agEdgePressureAlpha = 0.13;
    /** Normalized screen radius beyond which we start accumulating edge pressure. */
    this._agEdgePressureStart = 0.72;
    /** Max inward scale applied to new particle x3d/y3d when edge pressure is 1. */
    this._agSpawnInwardMax = 0.1;

    // Drawing runs at up to 60 fps. The classic modes add new particles on a
    // slower tick, so their pace doesn't depend on the screen.
    this.targetFPS = 60;
    this.tickMs = 1000 / 30;
    this.lastFrameTime = 0;
    this._lastTickTime = 0;
    /** Length of this frame, in ticks */
    this.step = 1;
    this.isTick = true;
    // Debounced preference writes (sliders can fire dozens of events per second).
    this._prefsSaveTimer = null;

    this._debugMenuVisible = false;

    // Set only when running as the browser extension
    this.extensionTabId = AudioCapture.extensionTabId;
    document.body.classList.toggle("extension", this.extensionTabId !== null);

    this.setupModes();
    this.setupEventListeners();
    this.setupCanvas();
    this.loadUserPreferences();
    this.updateButtonStates();
    if (this.extensionTabId !== null) this.startExtensionTab();
    this.startVisualization();
  }

  setupModes() {
    const list = document.getElementById("modes");
    this.modes = MODES.filter((m) => !m.scene || this.scenes.supported);
    for (const { id, name } of this.modes) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "mode";
      input.value = id;
      input.addEventListener("change", () => {
        this.setMode(id);
        this.saveUserPreferences();
      });
      const text = document.createElement("span");
      text.textContent = name;
      label.append(input, text);
      list.append(label);
    }
  }

  setMode(id) {
    const mode = this.modes.find((m) => m.id === id) ? id : DEFAULT_MODE;
    this.visualType = mode;
    const input = document.querySelector(`#modes input[value="${mode}"]`);
    input.checked = true;
    input.parentElement.scrollIntoView({ block: "nearest", inline: "center" });
    document.body.classList.toggle("lyrics-mode", mode === "lyrics");
    this.updateLyricsFeed();
  }

  /** Lyrics are only looked up, or listened for, while their mode is open. */
  updateLyricsFeed() {
    if (this.visualType !== "lyrics") {
      this.lyricsFeed.close();
      if (this.isPlaying) this.updateStatus(this._activeMessage);
      return;
    }
    this.lyrics.prepare();
    if (this.isPlaying) {
      this.lyricsFeed.open({
        tabId: this.extensionTabId,
        track: this.audio.stream.getAudioTracks()[0],
      });
    } else {
      this.lyricsFeed.close();
      if (this.preview) this.lyrics.setLines(LyricsStage.sampleLines());
    }
  }

  setupEventListeners() {
    const on = (id, type, handler) =>
      document.getElementById(id).addEventListener(type, handler);

    on("startBtn", "click", () =>
      this.extensionTabId !== null
        ? this.startExtensionTab()
        : this.startMicrophone(),
    );
    on("screenShareBtn", "click", () => this.startScreenShare());
    on("stopBtn", "click", () => this.stopVisualizer());
    on("fullscreenBtn", "click", () => this.toggleFullscreen());
    on("resetPreferencesBtn", "click", () => this.clearUserPreferences());
    on("screenType", "change", (e) => {
      this.setScreenType(e.target.value);
      this.saveUserPreferences();
    });
    on("rhymeMode", "change", (e) => {
      this.lyrics.rhymeMode = e.target.value;
      this.saveUserPreferences();
    });
    for (const id of ["sensitivity", "hueOffset", "lyricsOffset"]) {
      on(id, "input", (e) => {
        this.setSlider(id, Number(e.target.value));
        this.scheduleSaveUserPreferences();
      });
    }

    const settings = document.getElementById("settings");
    const settingsBtn = document.getElementById("settingsBtn");
    const showSettings = (open) => {
      settings.hidden = !open;
      settingsBtn.setAttribute("aria-expanded", String(open));
    };
    settingsBtn.addEventListener("click", () => showSettings(settings.hidden));
    document.addEventListener("pointerdown", (e) => {
      if (!settings.contains(e.target) && !settingsBtn.contains(e.target)) {
        showSettings(false);
      }
    });

    new ResizeObserver(() => this.setupCanvas()).observe(this.canvas);
    // Moving to a monitor with another pixel density doesn't resize the canvas
    window.addEventListener("resize", () => this.setupCanvas());

    for (const type of ["pointermove", "pointerdown", "keydown", "focusin"]) {
      document.addEventListener(type, () => this.wakeControls());
    }
    document
      .querySelector(".debug-menu-close")
      .addEventListener("click", () => this.setDebugMenuVisible(false));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !settings.hidden) {
        showSettings(false);
        settingsBtn.focus();
        return;
      }
      this.onKeydown(e);
    });
  }

  /** Shows the controls, then hides them again once the pointer rests. */
  wakeControls() {
    document.body.classList.remove("idle");
    clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => {
      const busy =
        !this.isPlaying ||
        !document.getElementById("settings").hidden ||
        document.querySelector("#dock :focus-visible");
      if (!busy) document.body.classList.add("idle");
    }, 2500);
  }

  setSlider(id, value) {
    if (id === "sensitivity") this.sensitivity = value;
    else if (id === "hueOffset") this.hueOffset = value;
    else this.lyrics.offset = value;
    document.getElementById(id).value = String(value);
    document.getElementById(`${id}Value`).textContent =
      id === "hueOffset"
        ? String(value)
        : id === "sensitivity"
          ? value.toFixed(1)
          : value === 0
            ? "as is"
            : `${Math.abs(value).toFixed(2)}s ${value > 0 ? "sooner" : "later"}`;
  }

  /** @param {string} type "standard", or "oled" (also used for anything else) */
  setScreenType(type) {
    const oled = type !== "standard";
    this.palette.oled = oled;
    document.body.classList.toggle("oled", oled);
    const select = document.getElementById("screenType");
    if (select) select.value = oled ? "oled" : "standard";
  }

  setDebugMenuVisible(visible) {
    this._debugMenuVisible = !!visible;
    const el = document.getElementById("debugMenu");
    const readout = document.getElementById("debugMenuReadout");
    if (!el) return;
    el.hidden = !this._debugMenuVisible;
    el.setAttribute("aria-hidden", this._debugMenuVisible ? "false" : "true");
    if (this._debugMenuVisible) this.updateDebugMenuReadout();
    else if (readout) readout.textContent = "";
  }

  toggleDebugMenu() {
    this.setDebugMenuVisible(!this._debugMenuVisible);
  }

  onKeydown(e) {
    if (this._debugMenuVisible && e.key === "Escape") {
      this.setDebugMenuVisible(false);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof Element && e.target.closest("input, select")) return;
    const key = e.key.toLowerCase();
    if (key === "d") this.toggleDebugMenu();
    else if (key === "f") this.toggleFullscreen();
    else if (key === "arrowright" || key === "arrowleft") {
      const at = this.modes.findIndex((m) => m.id === this.visualType);
      const by = key === "arrowright" ? 1 : -1;
      const count = this.modes.length;
      this.setMode(this.modes[(at + by + count) % count].id);
      this.saveUserPreferences();
    }
  }

  updateDebugMenuReadout() {
    if (!this._debugMenuVisible) return;
    const readout = document.getElementById("debugMenuReadout");
    if (!readout) return;

    const avgMs = this._perf?.avgFrameMs;
    const fpsFromAvg = avgMs && avgMs > 0 ? (1000 / avgMs).toFixed(1) : null;
    const sr = this.audio.sampleRate;
    const bpm = this.rhythm?.bpmEstimate;
    const bpmLine = bpm && bpm >= 40 && bpm <= 220 ? `${Math.round(bpm)}` : "—";

    const lines = [
      `visual: ${this.visualType}`,
      `canvas: ${this.canvas.width}×${this.canvas.height} (${this.pixelRatio}x)`,
      `screen: ${this.palette.oled ? "OLED" : "standard"}, ${
        this.palette.wide ? "wide color (P3)" : "sRGB color"
      }`,
      `audio: ${this.isPlaying ? "active" : "idle"}${
        sr ? `  ${sr} Hz` : ""
      }`,
      `target FPS: ${this.targetFPS}  frame: ${
        avgMs != null ? avgMs.toFixed(2) + " ms" : "—"
      }${fpsFromAvg ? `  (~${fpsFromAvg} fps)` : ""}`,
      `style profile: ${this.style?.profile ?? "—"}`,
      `beat BPM est.: ${bpmLine}`,
      `low/mid/high: ${[
        this.energyNorm.lowNorm,
        this.energyNorm.midNorm,
        this.energyNorm.highNorm,
      ]
        .map((v) => v.toFixed(2))
        .join(" / ")}`,
      `lyrics: ${this.lyrics.lines.length} lines${this.lyrics.isRap ? ", rap" : ""}`,
    ];
    readout.textContent = lines.join("\n");
  }

  // Debounced wrapper for preference persistence.
  // Rationale: localStorage writes can cause jank on some devices when called per slider tick.
  scheduleSaveUserPreferences(delayMs = 160) {
    if (this._prefsSaveTimer) clearTimeout(this._prefsSaveTimer);
    this._prefsSaveTimer = setTimeout(() => {
      this._prefsSaveTimer = null;
      this.saveUserPreferences();
    }, delayMs);
  }

  /** Matches the canvas to its size on the page and the screen's sharpness. */
  setupCanvas() {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    this.view = { width, height };
    this.pixelRatio = ratio;
    if (
      this.canvas.width !== pixelWidth ||
      this.canvas.height !== pixelHeight
    ) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
  }

  startMicrophone() {
    return this.startAudio(() => AudioCapture.openMicrophone(), {
      request: "Requesting microphone access...",
      active: "Listening through the microphone",
      ended: "The microphone was disconnected.",
    });
  }

  startExtensionTab() {
    return this.startAudio(
      () => AudioCapture.openExtensionTab(this.extensionTabId),
      {
        request: "Connecting to your music...",
        active: "Listening to your music",
        ended:
          "The music tab was closed. Open your music and click the visualizer's extension icon there.",
      },
      { playThrough: true }, // the browser mutes a tab while it is captured
    );
  }

  startScreenShare() {
    if (!AudioCapture.canCaptureSystemAudio()) {
      return this.startAudio(() => AudioCapture.openMicrophone(), {
        request: "This browser can't share system audio, using the microphone...",
        active:
          "Listening through the microphone. This browser can't share system audio, so play music on a speaker nearby.",
        ended: "The microphone was disconnected.",
      });
    }
    return this.startAudio(() => AudioCapture.openSystemAudio(), {
      request: "Choose a tab or screen, and turn on audio sharing...",
      active: "Listening to the shared audio",
      ended: "Screen share ended",
    });
  }

  async startAudio(openStream, messages, options) {
    if (this._starting || this.isPlaying) return;
    this._starting = true;
    this.updateStatus(messages.request, "active");
    try {
      await this.audio.start(
        openStream,
        () => {
          this.stopVisualizer();
          this.updateStatus(messages.ended, "info");
        },
        options,
      );
      this.isPlaying = true;
      this.preview = null;
      this._activeMessage = messages.active;
      this.updateStatus(messages.active, "active");
      this.clearVisuals();
      this.updateLyricsFeed();
      this.startVisualization();
      this.wakeControls();
    } catch (error) {
      console.error("Error starting audio:", error);
      this.updateStatus(this.describeAudioError(error), "error");
    } finally {
      this._starting = false;
      this.updateButtonStates();
    }
  }

  describeAudioError(error) {
    if (error instanceof AudioCaptureError) return error.message;
    switch (error.name) {
      case "NotAllowedError":
        return "Access was denied or cancelled. Allow it and try again.";
      case "NotFoundError":
        return "No audio input was found. Connect a microphone and try again.";
      case "NotReadableError":
        return "The audio device is in use by another app or unavailable.";
      default:
        return "Could not start audio: " + error.message;
    }
  }

  startVisualization() {
    if (this.animationId) return;

    const animate = (timestamp) => {
      if (!this.isPlaying && !this.preview) {
        this.animationId = null;
        return;
      }
      this.animationId = requestAnimationFrame(animate);

      // Listen on every display frame, even ones we don't draw, so short hits
      // that land between drawn frames are not missed.
      if (this.isPlaying) this.audio.update(timestamp);
      else this.preview.fill(this.audio, timestamp);
      if (this.rhythm.beatDetected) this._beatPending = true;

      // Fast screens skip frames; the slack keeps a 60 Hz screen at full 60
      const elapsed = timestamp - this.lastFrameTime;
      if (elapsed < 1000 / this.targetFPS - 3) return;

      const frameMs = Math.min(100, elapsed);
      this._perf.avgFrameMs = this._perf.avgFrameMs
        ? this._perf.avgFrameMs * 0.9 + frameMs * 0.1
        : frameMs;
      this.frameMs = frameMs;
      this.step = frameMs / this.tickMs;
      this.lastFrameTime = timestamp;

      this.isTick = timestamp - this._lastTickTime >= this.tickMs - 3;
      if (this.isTick) {
        this._lastTickTime = timestamp;
        this.updateBehavior(timestamp);
      }
      this.draw();
      if (this.isTick) this._beatPending = false;
      if (this._debugMenuVisible) this.updateDebugMenuReadout();
    };

    this.animationId = requestAnimationFrame(animate);
  }

  /** Turns the sound into the slow-moving values that steer the modes. */
  updateBehavior(timestamp) {
      // Compute energy change rate (already used for adaptive smoothing); reuse for style intelligence.
      const targetEnergyForDelta = this.energyNorm.combinedNorm;
      const deltaForStyle = Math.abs(
        targetEnergyForDelta - this._prevTargetEnergy,
      );

      // Rolling delta envelope (fast attack, slow release)
      if (deltaForStyle > this._deltaEnv)
        this._deltaEnv += (deltaForStyle - this._deltaEnv) * 0.25;
      else this._deltaEnv += (deltaForStyle - this._deltaEnv) * 0.02;
      const normDeltaForStyle = Math.min(
        1,
        deltaForStyle / Math.max(1e-6, this._deltaEnv),
      );

      // Update style engine (smoothed classification + behavior knobs)
      this.style.update({
        timestampMs: timestamp,
        combinedNorm: targetEnergyForDelta,
        normDelta: normDeltaForStyle,
        lowNorm: this.energyNorm.lowNorm,
        midNorm: this.energyNorm.midNorm,
        highNorm: this.energyNorm.highNorm,
        dominantBand: this.energyNorm.dominantBand,
        beatDetected: this._beatPending,
        bpmEstimate: this.rhythm.bpmEstimate,
      });

      // Visual mappings (all smoothed; no spikes):
      // - `visualEnergy` is the primary driver (0..1).
      // - `visualScale` stays subtle; `visualIntensity` can be used to gently boost contrast.
      const targetEnergy = targetEnergyForDelta;

      // Adaptive smoothing:
      // - Measure energy change rate (delta).
      // - High delta => lower smoothing (faster response for rapid transients).
      // - Low delta  => higher smoothing (stable for slow/ambient sections).
      // - Asymmetric smoothing: faster attack, slower decay.
      const delta = deltaForStyle;
      this._prevTargetEnergy = targetEnergy;
      const normDelta = normDeltaForStyle;
      const lerp = (a, b, t) => a + (b - a) * t;

      // Tune: minAlpha/maxAlpha control slow vs fast responsiveness
      const minAlpha = 0.04; // smoothest
      const maxAlpha = 0.22; // snappiest (still non-jittery)
      const baseAlpha = lerp(minAlpha, maxAlpha, normDelta);

      const diff = targetEnergy - this.visualEnergy;
      const alphaEnergy =
        diff >= 0
          ? Math.min(maxAlpha, baseAlpha * 1.15) // faster attack
          : Math.max(minAlpha, baseAlpha * 0.75); // slower decay
      this.visualEnergy += diff * alphaEnergy;

      const targetScale = 1 + this.visualEnergy * this.behavior.scaleAmp; // subtle, style-aware
      // Scale follows energy but slightly more damped than energy
      const alphaScale = Math.max(0.03, baseAlpha * 0.55);
      this.visualScale += (targetScale - this.visualScale) * alphaScale;
      const targetIntensity =
        this.behavior.intensityBase +
        this.visualEnergy * this.behavior.intensityAmp;
      // Intensity should be smoothest to avoid any perceived flashing
      const alphaIntensity = Math.max(0.02, baseAlpha * 0.4);
      this.visualIntensity +=
        (targetIntensity - this.visualIntensity) * alphaIntensity;

  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  /** Forgets everything that is still moving, so nothing carries over. */
  clearVisuals() {
    this.raindrops = [];
    this.barRaindropTimers = [];
    this._barPeaks = null;
    this._ringEchoes = null;
    this._resetAudioGeometry();
    if (this.scenes.supported) this.scenes.clear();
  }

  stopVisualizer() {
    cancelAnimationFrame(this.animationId);
    this.animationId = null;
    this.lyricsFeed.close();
    this.audio.stop();
    this.isPlaying = false;
    this.clearVisuals();
    this.scenes.canvas.hidden = true;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.updateStatus("Paused", "info");
    this.updateButtonStates();
    this.wakeControls();
  }

  draw() {
    if (!this.canvas || !this.ctx) return;
    const ctx = this.ctx;
    const { width: w, height: h } = this.view;
    ctx.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, 0, 0);

    // Reset state that can "stick" across frames/modes (prevents phantom glow/composite).
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.shadowColor = "transparent";

    if (this._lastVisualType !== this.visualType) {
      this.clearVisuals();
      this._lastVisualType = this.visualType;
    }
    ctx.clearRect(0, 0, w, h);
    this.scenes.canvas.hidden = !MODES.find((m) => m.id === this.visualType).scene;

    // These have their own camera, so the energy zoom below isn't for them
    if (Scenes.NAMES.includes(this.visualType)) return this.drawScene();
    if (this.visualType === "audioGeometry") return this.drawAudioGeometry();
    if (this.visualType === "lyrics") return this.drawLyrics();

    // Continuous, subtle energy scale (no beat/pulse spikes).
    const scale = this.visualScale;
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(scale, scale);
    ctx.translate(-w * 0.5, -h * 0.5);
    ctx.globalAlpha = this.strength;

    switch (this.visualType) {
      case "circular":
        this.drawCircular();
        break;
      case "frequency3x":
        this.drawFrequencyBars3x();
        break;
      case "frequency4x":
        this.drawFrequencyBars4x();
        break;
    }

    ctx.restore();
  }

  /** How opaque the flat modes are: a little fainter when it is quiet. */
  get strength() {
    return this.palette.oled
      ? 1
      : 0.85 + Math.min(0.15, this.visualIntensity * 0.15);
  }

  sceneLook() {
    return {
      width: this.canvas.width,
      height: this.canvas.height,
      hue: this.hueOffset,
      oled: this.palette.oled,
      wide: this.palette.wide,
    };
  }

  drawScene() {
    const sound = {
      spectrum: this.frequencyData,
      sensitivity: this.sensitivity,
      energy: this.visualEnergy,
      bass: this.energyNorm.lowNorm,
      beat: this.behavior.beatEnv,
    };
    this.scenes.draw(
      this.visualType, this.sceneLook(), sound, this.lastFrameTime, this.frameMs,
    );
  }

  drawLyrics() {
    if (!this.lyrics.lines.length) return this.drawCircular(); // no words yet
    if (this.preview) {
      // Loop the sample verse
      const [length] = LyricsStage.SAMPLE.at(-1);
      this._sampleTime = ((this._sampleTime ?? 0) + this.frameMs / 1000) % length;
    }
    // Words make room for the controls while those are showing
    const dock = document.body.classList.contains("idle")
      ? 0
      : document.getElementById("dock").offsetHeight;
    this._dockSpace ??= dock;
    this._dockSpace += (dock - this._dockSpace) * (1 - Math.exp(-this.frameMs / 200));
    this.lyrics.draw(
      this.ctx,
      { ...this.view, bottom: this._dockSpace },
      this.preview
        ? this._sampleTime
        : this.lyricsFeed.time - this.audio.outputDelay,
      this.frameMs,
      {
        loudness: clamp01(this.energyNorm.midNorm * this.sensitivity),
        beat: this.behavior.beatEnv,
        hue: this.hueOffset,
      },
    );
  }

  // Raindrop effect methods for Frequency 3x
  createRaindrop(x, width, bottom, value, color) {
    const motion = this.behavior.motionSpeedMultiplier;
    // Rhythm influences motion speed continuously (no pulses)
    const speed = (1.5 + (value / 255) * 2.5) * motion;
    this.raindrops.push({
      x: x + width * 0.2,
      y: bottom,
      width: Math.max(1, width * 0.6),
      height: Math.max(2, bottom * 0.08),
      tail: speed * 9,
      speed,
      alpha: 0.8,
      color, // Same color as the bar it fell from
    });
  }

  updateRaindrops() {
    const decay = this.behavior.decayRateMultiplier;
    // Rhythm influences decay continuously (higher BPM/beatEnv => slightly faster fade)
    this.raindrops = this.raindrops.filter((drop) => {
      drop.y += drop.speed * this.step;
      drop.alpha -= 0.005 * decay * this.step;
      return (
        drop.y - drop.tail < this.view.height &&
        drop.alpha > this.palette.minAlpha
      );
    });
  }

  drawRaindrops() {
    const ctx = this.ctx;
    const baseAlpha = ctx.globalAlpha;
    for (const drop of this.raindrops) {
      ctx.fillStyle = drop.color;
      const trail = drop.alpha * 0.28;
      if (trail > this.palette.minAlpha) {
        ctx.globalAlpha = baseAlpha * trail;
        ctx.fillRect(
          drop.x + drop.width * 0.25, drop.y - drop.tail,
          drop.width * 0.5, drop.tail,
        );
      }
      ctx.globalAlpha = baseAlpha * drop.alpha;
      ctx.fillRect(drop.x, drop.y, drop.width, drop.height);
    }
    ctx.globalAlpha = baseAlpha;
  }

  /** A ring bent by the spectrum, sending echoes of its shape outward. */
  drawCircular() {
    const ctx = this.ctx;
    const { width: w, height: h } = this.view;
    const size = Math.min(w, h);
    const data = this.frequencyData;
    const points = 90; // per half; bass at the bottom, treble at the top

    const shape = new Float32Array(points + 1);
    for (let i = 0; i <= points; i++) {
      const at = (i / points) * (data.length - 1);
      const b = Math.floor(at);
      const next = data[Math.min(b + 1, data.length - 1)];
      const value = data[b] + (next - data[b]) * (at - b);
      shape[i] = clamp01((value / 255) * this.sensitivity);
    }

    this._ringEchoes ??= [];
    this._ringClock = (this._ringClock ?? 0) + this.step;
    if (this._ringClock >= 7) {
      this._ringClock = 0;
      this._ringEchoes.push({ shape, age: 0 });
    }
    for (const echo of this._ringEchoes) echo.age += this.step / 62;
    this._ringEchoes = this._ringEchoes.filter((echo) => echo.age < 1);

    const trace = (levels, radius, reach) => {
      const at = (i) => {
        const half = i <= points;
        const r = radius + levels[half ? i : points * 2 - i] * reach;
        const turn = (i / points) * Math.PI;
        return [w / 2 - Math.sin(turn) * r, h / 2 + Math.cos(turn) * r];
      };
      ctx.beginPath();
      const count = points * 2;
      for (let i = 0; i <= count; i++) {
        const [x, y] = at(i % count);
        const [nx, ny] = at((i + 1) % count);
        // Curves through the midpoints, so the outline has no corners
        if (i === 0) ctx.moveTo((x + nx) / 2, (y + ny) / 2);
        else ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
      }
      ctx.closePath();
    };

    // Colors follow pitch around the ring
    const paint = ctx.createConicGradient(Math.PI / 2, w / 2, h / 2);
    for (let i = 0; i <= 24; i++) {
      const pitch = 1 - Math.abs(i / 12 - 1);
      paint.addColorStop(i / 24, this.palette.hsl(this.getHue(pitch * 290), 0.85, 0.56));
    }
    ctx.strokeStyle = paint;

    const baseAlpha = ctx.globalAlpha;
    const radius = size * 0.235;
    for (const { shape: old, age } of this._ringEchoes) {
      const alpha = 0.6 * (1 - age) ** 1.6;
      if (alpha < this.palette.minAlpha) continue;
      ctx.globalAlpha = baseAlpha * alpha;
      ctx.lineWidth = 1.4;
      trace(old, radius * (1 + age * 0.95), size * 0.13 * (1 - age * 0.35));
      ctx.stroke();
    }
    trace(shape, radius, size * 0.13);
    ctx.globalAlpha = baseAlpha * 0.25;
    ctx.lineWidth = 11;
    ctx.stroke();
    ctx.globalAlpha = baseAlpha;
    ctx.lineWidth = 2.5 + this.visualEnergy * 2;
    ctx.stroke();
  }

  getVizSpectrum() {
    return this.frequencyData;
  }

  // Global hue helper (keeps rainbow behavior; rotates palette via this.hueOffset)
  getHue(value, extra = 0) {
    const base = (this.hueOffset || 0) + (value || 0) + (extra || 0);
    const h = base % 360;
    return h < 0 ? h + 360 : h;
  }

  /**
   * Color from a bar's place in the spectrum, so neighbours blend but bass, mids
   * and treble never match. Louder bars are brighter and lean slightly onward in
   * hue. The sweep stops short of a full circle so the two ends stay different.
   */
  getPitchColor(position, level) {
    const loud = clamp01(level);
    const hue = this.getHue(position * 290, loud * 25);
    return this.palette.hsl(hue, 0.75 + loud * 0.2, 0.34 + loud * 0.3);
  }

  /**
   * Both bar modes. Bass is in the middle and pitch rises toward both sides.
   * config: origin "top" or "center"; reach (share of the height a
   * full bar covers); drops; colorByPitch; shade (0..1, how dark bars start)
   */
  drawBars({ origin, reach, drops = false, colorByPitch = false, shade }) {
    const ctx = this.ctx;
    const { width: w, height: h } = this.view;
    const data = this.getVizSpectrum();

    // As many bars as fit with a clear gap; on phones neighbours share one
    const count = Math.min(data.length, Math.floor(w / 2 / (w < 700 ? 4 : 5.5)));
    const spacing = w / 2 / count;
    const barWidth = spacing * 0.66;
    const detail = this.behavior.detailIntensityMultiplier;
    const response = this.sensitivity * (1 + (detail - 1) * 0.35);
    const full = h * reach * this.behavior.barHeightScale;
    const now = performance.now();

    if (this._barPeaks?.length !== count) {
      this._barPeaks = new Float32Array(count);
    }
    const bars = [];
    for (let i = 0; i < count; i++) {
      const from = Math.floor((i * data.length) / count);
      const to = Math.max(from + 1, Math.floor(((i + 1) * data.length) / count));
      let level = 0;
      for (let b = from; b < to; b++) level = Math.max(level, data[b]);
      const value = level * response;
      const length = (value / 255) * full;
      const color = colorByPitch
        ? this.getPitchColor(i / (count - 1), value / 255)
        : this.palette.hsl(this.getHue(value), 0.7, 0.5);
      this._barPeaks[i] = Math.max(
        length,
        this._barPeaks[i] - h * 0.0035 * this.step,
      );
      bars.push({ value, length, color, peak: this._barPeaks[i] });
    }

    const inset = (spacing - barWidth) / 2;
    const sides = (i) => [w / 2 + i * spacing + inset, w / 2 - (i + 1) * spacing + inset];
    const radius = barWidth / 2;
    bars.forEach(({ length, color }, i) => {
      if (length < 1) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const x of sides(i)) {
        if (origin === "top") {
          ctx.roundRect(x, -radius, barWidth, length + radius, radius);
        } else {
          ctx.roundRect(x, h / 2 - length, barWidth, length * 2, radius);
        }
      }
      ctx.fill();
    });

    // Darker at the root, so the tips are what glows
    const root = origin === "top" ? 0 : h / 2;
    const depth =
      origin === "center"
        ? ctx.createLinearGradient(0, root - full, 0, root + full)
        : ctx.createLinearGradient(0, full, 0, root);
    depth.addColorStop(0, "rgba(0,0,0,0)");
    depth.addColorStop(origin === "center" ? 0.5 : 1, `rgba(0,0,0,${shade})`);
    if (origin === "center") depth.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = depth;
    // Only where it darkens anything: filling the whole screen is slow
    const top = origin === "top" ? -h : root - full;
    ctx.fillRect(-w, top, w * 3, root + full - top);
    ctx.globalCompositeOperation = "source-over";

    if (drops) {
      bars.forEach(({ value, length, color }, i) => {
        if (length <= 15) return;
        if (now - (this.barRaindropTimers[i] ?? 0) <= this.raindropInterval) return;
        this.barRaindropTimers[i] = now;
        for (const x of sides(i)) {
          this.createRaindrop(x, barWidth, length, value, color);
        }
      });
      this.updateRaindrops();
      this.drawRaindrops();
      return;
    }

    // Peak markers hang above each bar and sink slowly
    bars.forEach(({ peak, length, color }, i) => {
      if (peak - length < 3) return;
      ctx.fillStyle = color;
      for (const x of sides(i)) {
        ctx.fillRect(x, h / 2 - peak - 3, barWidth, 2);
        ctx.fillRect(x, h / 2 + peak + 1, barWidth, 2);
      }
    });
  }

  /** Rain Drops: bars hang from the top and shed drops */
  drawFrequencyBars3x() {
    this.drawBars({
      origin: "top",
      reach: 0.21,
      drops: true,
      colorByPitch: true,
      shade: 0.2,
    });
  }

  drawFrequencyBars4x() {
    this.drawBars({ origin: "center", reach: 1 / 3, shade: 0.45 });
  }

  _resetAudioGeometry() {
    this._agHead = 0;
    this._agCount = 0;
    this._agCentroidSm = 0.5;
    this._agAmpSm = 0;
    this._agEdgePressure = 0;
  }

  /**
   * Smoothly maps projected points into a padded inner region (ellipse in normalized space).
   * Updates edge-pressure EMA from pre-remap radii for subtle spawn damping.
   */
  _agRemapSoftBoundaries(sxArr, syArr, count, w, h) {
    const marginPct = clamp(this._agMarginPct, 0.02, 0.22);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const mx = w * marginPct;
    const my = h * marginPct;
    const hx = Math.max(w * 0.06, w * 0.5 - mx);
    const hy = Math.max(h * 0.06, h * 0.5 - my);
    const kappa = clamp(this._agRadialKappa, 0.45, 1.6);
    const innerScale = clamp(this._agInnerScale, 0.72, 0.98);
    const pStart = clamp(this._agEdgePressureStart, 0.35, 0.95);
    const epAlpha = clamp(this._agEdgePressureAlpha, 0.04, 0.35);

    let maxPress = 0;

    for (let i = 0; i < count; i++) {
      const dx = sxArr[i] - cx;
      const dy = syArr[i] - cy;
      const ux = dx / hx;
      const uy = dy / hy;
      const r = Math.sqrt(ux * ux + uy * uy + 1e-12);
      if (r > pStart) {
        const span = Math.max(0.08, 1.05 - pStart);
        const p = clamp01((r - pStart) / span);
        if (p > maxPress) maxPress = p;
      }
    }

    this._agEdgePressure += (maxPress - this._agEdgePressure) * epAlpha;
    this._agEdgePressure = clamp01(this._agEdgePressure);

    for (let i = 0; i < count; i++) {
      const dx = sxArr[i] - cx;
      const dy = syArr[i] - cy;
      const ux = dx / hx;
      const uy = dy / hy;
      const r = Math.sqrt(ux * ux + uy * uy + 1e-12);
      const rk = r * kappa;
      const mag =
        r < 1e-6 ? innerScale : ((1 - Math.exp(-rk)) / rk) * innerScale;
      sxArr[i] = cx + ux * mag * hx;
      syArr[i] = cy + uy * mag * hy;
    }
  }

  _ensureAudioGeomRing() {
    if (this._agRing) return;
    const cap = this._agCap;
    const t0 = performance.now();
    this._agRing = new Array(cap);
    for (let i = 0; i < cap; i++) {
      this._agRing[i] = {
        x3d: 0,
        y3d: 0,
        z3d: 0,
        r: 80,
        g: 140,
        b: 220,
        size: 2,
        born: t0,
      };
    }
  }

  /** @returns {number} ring slot index for the new / overwritten particle */
  _audioGeomAllocSlot() {
    const cap = this._agCap;
    if (this._agCount < cap) {
      const slot = (this._agHead + this._agCount) % cap;
      this._agCount++;
      return slot;
    }
    const slot = this._agHead;
    this._agHead = (this._agHead + 1) % cap;
    return slot;
  }

  drawAudioGeometry() {
    this._ensureAudioGeomRing();

    const { width: w, height: h } = this.view;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const data = this.getVizSpectrum();
    const now = performance.now();
    const cap = this._agCap;
    const ring = this._agRing;
    const maxAge = this._agMaxAgeMs;
    const focal = this._agFocal;
    const sens = Number.isFinite(this.sensitivity) ? this.sensitivity : 1;

    if (this.isTick) {
      const n = data.length;
      let sumMag = 0;
      let weighted = 0;
      let sumSq = 0;
      for (let i = 0; i < n; i++) {
        const m = data[i];
        sumMag += m;
        weighted += i * m;
        sumSq += m * m;
      }
      const centroidBin = sumMag > 6 ? weighted / sumMag : n * 0.32;
      const centroidNorm = clamp01(centroidBin / n);
      const ampRaw = Math.sqrt(sumSq / n) / 255;

      this._agCentroidSm += (centroidNorm - this._agCentroidSm) * 0.16;
      this._agAmpSm += (ampRaw * sens * 1.25 - this._agAmpSm) * 0.2;
      const c = this._agCentroidSm;
      const a = clamp01(this._agAmpSm);

      const L = this.energyNorm ? clamp01(this.energyNorm.lowNorm) : 0.33;
      const M = this.energyNorm ? clamp01(this.energyNorm.midNorm) : 0.33;
      const Hb = this.energyNorm ? clamp01(this.energyNorm.highNorm) : 0.33;
      const bandSum = L + M + Hb + 1e-4;

      const t = (this.lastFrameTime || now) * 0.001;
      const warp = c * Math.PI * 2;
      const orbit = t * (0.38 + a * 0.55);
      const r0 = 2.0 + a * 4.2 + M * 1.35;
      const theta = orbit * 1.22 + warp + Math.sin(t * 0.73 + a * 4.2) * 0.65;
      const phi = orbit * 0.88 + c * 4.5 + Math.cos(t * 0.52) * 0.58;
      const clusterPullX = (c - 0.5) * 2.9 + (Hb - L) * 0.85;
      const clusterPullY = (L - Hb) * 1.75;
      const clusterPullZ = (M - 0.5) * 2.1;

      let x3d = r0 * Math.sin(phi) * Math.cos(theta) + clusterPullX * 0.52;
      let y3d = r0 * Math.sin(phi) * Math.sin(theta) + clusterPullY * 0.52;
      let z3d = r0 * Math.cos(phi) * 0.88 + clusterPullZ * 0.48;
      x3d += Math.sin(t * 1.08 + warp * 2) * (0.28 + a * 1.1);
      y3d += Math.cos(t * 0.97 + a * 6) * (0.22 + a * 0.95);
      z3d += Math.sin(t * 0.82 + c * 8) * (0.38 + a * 0.85);

      const inward =
        1 -
        clamp(this._agSpawnInwardMax, 0, 0.22) * (this._agEdgePressure || 0);
      x3d *= inward;
      y3d *= inward;
      z3d *= 1 - (1 - inward) * 0.35;

      const rCol = Math.min(255, (Hb / bandSum) * 300 + 20);
      const gCol = Math.min(255, (M / bandSum) * 290 + 22);
      const bCol = Math.min(255, (L / bandSum) * 295 + 35);
      const baseSize = 1.15 + a * 6 * sens;

      const slot = this._audioGeomAllocSlot();
      const p = ring[slot];
      p.x3d = x3d;
      p.y3d = y3d;
      p.z3d = z3d;
      const rgb = this.palette.purify(rCol, gCol, bCol);
      p.r = rgb[0] | 0;
      p.g = rgb[1] | 0;
      p.b = rgb[2] | 0;
      p.size = baseSize;
      p.born = now;
    }

    // Particles past their age are invisible; the oldest come first
    while (this._agCount && now - ring[this._agHead].born >= maxAge) {
      this._agHead = (this._agHead + 1) % cap;
      this._agCount--;
    }
    const count = this._agCount;
    const head = this._agHead;
    const rotY = now * 0.00011;
    const rotX = now * 0.000065;
    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);
    const cosX = Math.cos(rotX);
    const sinX = Math.sin(rotX);
    const scaleXY = Math.min(w, h) * 0.15;

    const sxArr = this._agProjSX;
    const syArr = this._agProjSY;
    const aArr = this._agProjA;
    const sArr = this._agProjSize;
    const rArr = this._agProjR;
    const gArr = this._agProjG;
    const bArr = this._agProjB;

    for (let k = 0; k < count; k++) {
      const p = ring[(head + k) % cap];
      const ageMs = now - p.born;
      const lifeA = ageMs >= maxAge ? 0 : 1 - ageMs / maxAge;

      let rx = p.x3d * cosY - p.z3d * sinY;
      let rz = p.x3d * sinY + p.z3d * cosY;
      let ry = p.y3d;
      const ry2 = ry * cosX - rz * sinX;
      rz = ry * sinX + rz * cosX;
      ry = ry2;

      const zClamped = Math.max(-focal * 0.78, Math.min(focal * 1.45, rz));
      const persp = focal / (focal + zClamped);
      sxArr[k] = cx + rx * scaleXY * persp;
      syArr[k] = cy + ry * scaleXY * persp;
      aArr[k] = lifeA;
      sArr[k] = p.size * (0.75 + 0.45 * persp);
      rArr[k] = p.r;
      gArr[k] = p.g;
      bArr[k] = p.b;
    }

    this._agRemapSoftBoundaries(sxArr, syArr, count, w, h);

    // Light only adds up, so the order doesn't matter and nothing is sorted
    let used = 0;
    const add = (x1, y1, x2, y2, half, corner, r, g, b, alpha) => {
      const at = used++ * Scenes.SHAPE;
      if (at + Scenes.SHAPE > this._agShapes.length) {
        const more = new Float32Array(this._agShapes.length * 2);
        more.set(this._agShapes);
        this._agShapes = more;
      }
      const to = this._agShapes;
      to[at] = x1;
      to[at + 1] = y1;
      to[at + 2] = x2;
      to[at + 3] = y2;
      to[at + 4] = half;
      to[at + 5] = corner;
      to[at + 6] = r / 255;
      to[at + 7] = g / 255;
      to[at + 8] = b / 255;
      to[at + 9] = alpha;
    };
    // Links are pale on a standard screen, the particle's own color on OLED
    const { oled, minAlpha } = this.palette;
    const link = (k, j, alpha, r, g, b) =>
      oled
        ? add(sxArr[k], syArr[k], sxArr[j], syArr[j], 0.5, 0,
            rArr[k], gArr[k], bArr[k], alpha * 1.15)
        : add(sxArr[k], syArr[k], sxArr[j], syArr[j], 0.5, 0, r, g, b, alpha);

    const neighMax = Math.min(this._agNeighborLookahead, count - 1);
    const d2Thr = this._agNeighborDistSq;
    for (let k = 0; k < count; k++) {
      // Particles after this one are younger, so its age sets the links' alpha
      const age = aArr[k];
      const near = age * 0.13;
      const lim = age < 0.04 || near < 0.02 ? k : Math.min(k + neighMax, count - 1);
      for (let j = k + 1; j <= lim; j++) {
        const dx = sxArr[k] - sxArr[j];
        const dy = syArr[k] - syArr[j];
        if (dx * dx + dy * dy <= d2Thr) link(k, j, near, 180, 200, 230);
      }
      const next = age * 0.18;
      if (this._agSequentialLines && k + 1 < count && next >= 0.028) {
        link(k, k + 1, next, 140, 190, 255);
      }
      const half = sArr[k] * 0.5;
      if (age >= Math.max(0.02, minAlpha) && half >= 0.175) {
        add(sxArr[k] - half, syArr[k], sxArr[k] + half, syArr[k], half, half,
          rArr[k], gArr[k], bArr[k], age * 0.92);
      }
    }
    const look = {
      ...this.sceneLook(),
      view: this.view,
      zoom: this.visualScale,
      strength: this.strength,
    };
    this.scenes.drawShapes(look, this._agShapes, used);
  }

  updateStatus(message, type = "active") {
    const status = document.getElementById("statusText");
    status.textContent = message;
    status.className = type;
  }

  saveUserPreferences() {
    try {
      const values = {
        visualType: this.visualType,
        sensitivity: this.sensitivity,
        hueOffset: this.hueOffset,
        screenType: this.palette.oled ? "oled" : "standard",
        rhymeMode: this.lyrics.rhymeMode,
        lyricsTiming: this.lyrics.offset,
      };
      for (const [key, value] of Object.entries(values)) {
        localStorage.setItem(`audVis_${key}`, String(value));
      }
    } catch (error) {
      console.warn("Failed to save preferences:", error);
    }
  }

  /** Applies saved settings, or the defaults where nothing is saved. */
  loadUserPreferences() {
    const saved = (key) => {
      try {
        return localStorage.getItem(`audVis_${key}`);
      } catch {
        return null; // storage can be blocked
      }
    };
    const number = (key, fallback) => {
      const text = saved(key);
      return text !== null && Number.isFinite(Number(text))
        ? Number(text)
        : fallback;
    };
    this.setSlider("sensitivity", number("sensitivity", 1));
    this.setSlider("hueOffset", number("hueOffset", 200));
    this.setSlider("lyricsOffset", number("lyricsTiming", 0));
    this.setScreenType(saved("screenType"));
    const rhymes = saved("rhymeMode");
    this.lyrics.rhymeMode = ["always", "off"].includes(rhymes) ? rhymes : "auto";
    document.getElementById("rhymeMode").value = this.lyrics.rhymeMode;
    this.setMode(saved("visualType") ?? DEFAULT_MODE);
  }

  clearUserPreferences() {
    const mode = this.visualType;
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("audVis_")) localStorage.removeItem(key);
      }
    } catch (error) {
      console.warn("Failed to clear preferences:", error);
    }
    this.loadUserPreferences();
    this.setMode(mode); // settings reset, but stay on what is being watched
  }

  updateButtonStates() {
    const isExtension = this.extensionTabId !== null;
    const start = document.getElementById("startBtn");
    document.body.classList.toggle("playing", this.isPlaying);
    document.getElementById("intro").hidden = this.isPlaying;
    document.getElementById("stopBtn").hidden = !this.isPlaying;
    document.getElementById("fullscreenBtn").hidden =
      !document.documentElement.requestFullscreen;
    // One source, already chosen: only Pause and Resume make sense
    document.getElementById("screenShareBtn").hidden =
      isExtension || !AudioCapture.canCaptureSystemAudio();
    if (isExtension) start.textContent = "Resume";
    if (!this.preview) {
      document.getElementById("introText").textContent = isExtension
        ? "Paused. Your music keeps playing."
        : "Paused. Choose what to listen to next.";
    }
  }
}

// Initialize the visualizer when the page loads
document.addEventListener("DOMContentLoaded", () => {
  new AudioVisualizer();
});
