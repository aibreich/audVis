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

      circlesRadiusScale: 1.0,
      circlesSizeScale: 1.0,
      circlesTrailScale: 1.0,

      // Subtle rhythmic modulation
      beatEnv: 0,

      // Optional recommendation (no auto-switch by default)
      recommendedVisualType: "frequency3x",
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

    // Discrete labels with hysteresis (used only for profile string + recommendations)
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

    // Discrete recommendation (smoothed by using conservative switching rules)
    this.out.recommendedVisualType = this._recommendMode({
      energyLabel: this._energyLabel,
      variabilityLabel: this._variabilityLabel,
      bandLabel,
      bpmEstimate,
    });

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

    // Circles: larger radius / slower-looking motion for low energy; tighter + sharper for high energy
    const circlesRadiusScale = lerp(1.18, 0.92, energy);
    const circlesSizeScale = lerp(1.1, 0.92, energy);
    const circlesTrailScale =
      lerp(1.25, 0.85, energy) * lerp(1.1, 0.95, variability);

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

      circlesRadiusScale: clamp(circlesRadiusScale, 0.8, 1.35),
      circlesSizeScale: clamp(circlesSizeScale, 0.8, 1.25),
      circlesTrailScale: clamp(circlesTrailScale, 0.7, 1.5),
    };
  }

  _recommendMode({ energyLabel, variabilityLabel, bandLabel, bpmEstimate }) {
    // Conservative, "suggestion-only" recommendations.
    // Avoid rapid changes: recommendation itself is not auto-applied unless user enables it.
    if (energyLabel === "low" && variabilityLabel === "smooth")
      return "circles";
    if (energyLabel === "high" && variabilityLabel === "fast")
      return "frequency3x";
    return "frequency4x";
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

class AudioVisualizer {
  constructor() {
    // Capture + analysis live in audio-engine.js; this class only draws.
    this.audio = new AudioEngine();
    this.isPlaying = false;
    this.animationId = null;

    this.canvas = document.getElementById("visualizer");
    this.ctx = this.canvas.getContext("2d");
    this.canvas.width = 1400;
    this.canvas.height = 800;

    // Views onto the engine's outputs (same arrays every frame, 0..255 per band)
    this.frequencyData = this.audio.spectrum;
    this.smoothedFrequencyData = this.audio.smoothSpectrum;

    // Lissajous mode buffers (time-domain smoothing; no per-frame allocations)
    this._lissX = new Float32Array(this.audio.wave.length);
    this._lissY = new Float32Array(this.audio.wave.length);
    this._lissT = 0; // running phase for infinity motion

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
    this.visualType = "frequency3x";
    this._lastVisualType = this.visualType;

    // Fullscreen mode properties
    this.isFullscreen = false;
    this.uiTimeout = null;
    this.uiHideDelay = 2000; // Hide UI after 2 seconds of no mouse movement

    // Raindrop effect properties for Frequency 3x
    this.raindrops = [];
    this.lastRaindropTime = 0;
    this.raindropInterval = 200; // Create raindrop every 200ms when bars are active (increased from 100ms)
    this.barRaindropTimers = []; // Individual timers for each bar position

    // Particle flow effect properties
    // Keep a relatively small, fixed pool for performance.
    this.particleFlowParticles = [];
    // Hard-cap to a low, safe range (will be clamped again in init).
    this.particleFlowCount = 120;
    this._particleFlowFrame = 0;

    // Adaptive quality: dynamically adjusts particle count when the renderer is under load.
    // Key design choice: only touches Particle Flow (other modes remain visually identical).
    this._perf = {
      avgFrameMs: 0,
      lastFrameTs: 0,
      lastAdjustTs: 0,
    };
    this._particlePerf = {
      // Conservative thresholds: aim for smoothness over maximum particle density.
      adjustCooldownMs: 2200,
      slowFactor: 1.35, // avgFrameMs > budget * slowFactor => reduce particles
      fastFactor: 0.85, // avgFrameMs < budget * fastFactor => increase particles
      stepDown: 10,
      stepUp: 6,
      minCount: 70,
      maxCount: 140,
    };
    // Tiny cache to reduce per-particle HSLA string churn in Particle Flow.
    // Cleared opportunistically when it grows too large.
    this._hslaCache = new Map();
    this._hslaCacheMax = 2048;

    // Audio Geometry (3D particle graph, FFT-driven)
    this._agCap = 1500;
    this._agRing = null;
    this._agHead = 0;
    this._agCount = 0;
    this._agCentroidSm = 0.5;
    this._agAmpSm = 0;
    this._agProjSX = new Float32Array(this._agCap);
    this._agProjSY = new Float32Array(this._agCap);
    this._agProjZ = new Float32Array(this._agCap);
    this._agProjA = new Float32Array(this._agCap);
    this._agProjSize = new Float32Array(this._agCap);
    this._agProjR = new Uint8Array(this._agCap);
    this._agProjG = new Uint8Array(this._agCap);
    this._agProjB = new Uint8Array(this._agCap);
    this._agSortIdx = new Array(this._agCap);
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

    /**
     * Painter mode: FFT-driven 3D point-cloud graph (reference-style embedding).
     * Tune here; global Sensitivity + Hue still apply on top.
     */
    this.painterConfig = {
      nodeCount: 900,
      spawnPerFrame: 14,
      spawnOnsetBurst: 9,
      connectionDensity: 0.92,
      neighborLookahead: 12,
      neighborDistBase: 48,
      /** Multiplier on 3D→screen spread (larger = more open layout). */
      projectionScale: 7.66,
      /** Applied to spawned node size and drawn radius. */
      nodeSizeScale: 1.15,
      /** Canvas stroke width for graph edges (neighbor + sequential). */
      lineWidth: 1.85,
      maxAgeMs: 5200,
      /** 0 = fixed viewpoint (no slow orbit). Try 0.35–1 for gentle drift. */
      cameraDriftSpeed: 0,
      depthIntensity: 1.06,
      focal: 415,
      sensitivityMultiplier: 1,
      marginPct: 0.054,
      radialKappa: 0.9,
      innerScale: 1.9,
      edgePressureAlpha: 0.12,
      edgePressureStart: 0.72,
      spawnInwardMax: 0.2,
      maxLineSegments: 2200,
    };
    this._painterCap = this.painterConfig.nodeCount;
    this._painterRing = null;
    this._painterHead = 0;
    this._painterCount = 0;
    this._painterPrevSpec = null;
    this._painterCentroidSm = 0.35;
    this._painterFluxSm = 0;
    this._painterAmpSm = 0;
    this._painterPathPhase = 0;
    this._painterAttract = { x: 0, y: 0, z: 0 };
    this._painterEdgePressure = 0;
    const pCap = this._painterCap;
    this._painterProjSX = new Float32Array(pCap);
    this._painterProjSY = new Float32Array(pCap);
    this._painterProjZ = new Float32Array(pCap);
    this._painterProjA = new Float32Array(pCap);
    this._painterProjSize = new Float32Array(pCap);
    this._painterProjR = new Uint8Array(pCap);
    this._painterProjG = new Uint8Array(pCap);
    this._painterProjB = new Uint8Array(pCap);
    this._painterSortIdx = new Array(pCap);

    // Performance controls
    this.targetFPS = 45; // reduce FPS for lower resource usage
    this.lastFrameTime = 0;
    // Debounced preference writes (sliders can fire dozens of events per second).
    this._prefsSaveTimer = null;

    // Optional: auto mode switching (disabled by default; recommendation-only unless enabled)
    this.autoModeSwitch = false;
    this._lastAutoSwitchTs = 0;
    this._autoSwitchCooldownMs = 14000; // slow transitions only

    this._debugMenuVisible = false;

    this.init();
    this.initParticleFlowPool();
    this.loadUserPreferences(); // Load saved preferences
    this.updateButtonStates(); // Initialize button states
  }

  init() {
    this.setupEventListeners();
    this.setupCanvas();
  }

  setupEventListeners() {
    document
      .getElementById("startBtn")
      .addEventListener("click", () => this.startMicrophone());
    document
      .getElementById("screenShareBtn")
      .addEventListener("click", () => this.startScreenShare());
    document
      .getElementById("stopBtn")
      .addEventListener("click", () => this.stopVisualizer());
    document
      .getElementById("fullscreenBtn")
      .addEventListener("click", () => this.toggleFullscreen());
    document
      .getElementById("resetPreferencesBtn")
      .addEventListener("click", () => this.clearUserPreferences());
    document.getElementById("visualType").addEventListener("change", (e) => {
      this.visualType = e.target.value;
      this.saveUserPreferences(); // Save preference
    });
    document.getElementById("sensitivity").addEventListener("input", (e) => {
      this.sensitivity = parseFloat(e.target.value);
      const sensitivityValue = document.getElementById("sensitivityValue");
      if (sensitivityValue) {
        sensitivityValue.textContent = this.sensitivity.toFixed(1);
      }
      // Debounce saves to keep UI responsive while dragging.
      this.scheduleSaveUserPreferences();
    });
    const hueSlider = document.getElementById("hueOffset");
    if (hueSlider) {
      hueSlider.addEventListener("input", (e) => {
        const v = parseInt(e.target.value, 10);
        this.hueOffset = Number.isFinite(v) ? v : 200;
        const hueValue = document.getElementById("hueOffsetValue");
        if (hueValue) hueValue.textContent = String(this.hueOffset);
        // Debounce saves to keep UI responsive while dragging.
        this.scheduleSaveUserPreferences();
      });
    }

    // Handle window resize
    window.addEventListener("resize", () => this.handleResize());

    // Handle fullscreen resize
    window.addEventListener("resize", () => {
      if (this.isFullscreen) {
        this.canvas.width = window.innerWidth;
        this.canvas.height = window.innerHeight;
      }
    });

    const debugMenuEl = document.getElementById("debugMenu");
    const debugCloseBtn = debugMenuEl?.querySelector(".debug-menu-close");
    if (debugCloseBtn) {
      debugCloseBtn.addEventListener("click", () =>
        this.setDebugMenuVisible(false),
      );
    }
    document.addEventListener(
      "keydown",
      (e) => this.onDebugMenuKeydown(e),
      true,
    );
  }

  _isTextEntryTarget(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      const textTypes = new Set([
        "text",
        "search",
        "email",
        "url",
        "tel",
        "password",
        "number",
      ]);
      return textTypes.has(type);
    }
    return false;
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

  onDebugMenuKeydown(e) {
    if (this._debugMenuVisible && e.key === "Escape") {
      this.setDebugMenuVisible(false);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key !== "d" && e.key !== "D") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (this._isTextEntryTarget(e.target)) return;
    e.preventDefault();
    this.toggleDebugMenu();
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
      `canvas: ${this.canvas?.width ?? 0}×${this.canvas?.height ?? 0}`,
      `audio: ${this.isPlaying ? "active" : "idle"}${
        sr ? `  ${sr} Hz` : ""
      }`,
      `target FPS: ${this.targetFPS}  frame: ${
        avgMs != null ? avgMs.toFixed(2) + " ms" : "—"
      }${fpsFromAvg ? `  (~${fpsFromAvg} fps)` : ""}`,
      `style profile: ${this.style?.profile ?? "—"}`,
      `particles: ${this.particleFlowCount ?? "—"} (particle flow pool)`,
      `beat BPM est.: ${bpmLine}`,
      `low/mid/high: ${[
        this.energyNorm.lowNorm,
        this.energyNorm.midNorm,
        this.energyNorm.highNorm,
      ]
        .map((v) => v.toFixed(2))
        .join(" / ")}`,
      `fullscreen: ${this.isFullscreen ? "yes" : "no"}`,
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

  setupCanvas() {
    // Set canvas size based on container and device
    const container = this.canvas.parentElement;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const isMobile = window.innerWidth <= 768;

    if (isMobile) {
      // Mobile-first sizing
      this.canvas.width = rect.width - 20; // Full width minus padding
      this.canvas.height = Math.min(window.innerHeight * 0.5, 400); // 50% of viewport height, max 400px

      // Ensure canvas is properly initialized for mobile
      if (this.canvas.width <= 0 || this.canvas.height <= 0) {
        this.canvas.width = 320; // Fallback width for mobile
        this.canvas.height = 240; // Fallback height for mobile
      }
    } else {
      // Desktop sizing
      this.canvas.width = Math.min(1200, rect.width - 40);
      this.canvas.height = Math.min(800, rect.width * 0.6);
    }

    // Store last canvas size for comparison
    this.lastCanvasSize = {
      width: this.canvas.width,
      height: this.canvas.height,
    };

    // Ensure context is available
    if (!this.ctx) {
      this.ctx = this.canvas.getContext("2d");
    }

    if (this.particleFlowParticles && this.particleFlowParticles.length > 0) {
      this.initParticleFlowPool();
    }
  }

  handleResize() {
    this.setupCanvas();
  }

  startMicrophone() {
    return this.startAudio(() => AudioCapture.openMicrophone(), {
      request: "Requesting microphone access...",
      active: "Microphone active - Speak or play music! (Audio not played back)",
      ended: "The microphone was disconnected.",
    });
  }

  startScreenShare() {
    if (!AudioCapture.canCaptureSystemAudio()) {
      return this.startAudio(() => AudioCapture.openMicrophone(), {
        request: "This browser can't share system audio, using the microphone...",
        active:
          "Listening through the microphone - this browser can't share system audio. Play music on a speaker nearby.",
        ended: "The microphone was disconnected.",
      });
    }
    return this.startAudio(() => AudioCapture.openSystemAudio(), {
      request: "Choose a tab or screen, and turn on audio sharing...",
      active: "Screen share active - Visualizing the shared audio!",
      ended: "Screen share ended",
    });
  }

  async startAudio(openStream, messages) {
    if (this._starting || this.isPlaying) return;
    this._starting = true;
    this.updateStatus(messages.request, "active");
    try {
      await this.audio.start(openStream, () => {
        this.stopVisualizer();
        this.updateStatus(messages.ended, "info");
      });
      this.isPlaying = true;
      this.updateStatus(messages.active, "active");
      this.startVisualization();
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
    if (!this.audio.active) return;
    if (!this.canvas || !this.ctx) return;

    // Ensure canvas and context are properly set up for mobile
    if (this.canvas.width <= 0 || this.canvas.height <= 0) {
      console.warn("Invalid canvas dimensions, resetting...");
      this.setupCanvas();
    }

    const animate = (timestamp) => {
      if (!this.isPlaying || !this.audio.active) return;

      // Listen on every display frame, even ones we don't draw, so short hits
      // that land between drawn frames are not missed.
      this.audio.update(timestamp);
      if (this.rhythm.beatDetected) this._beatPending = true;

      // Throttle to target FPS
      const minDelta = 1000 / this.targetFPS;
      if (this.lastFrameTime && timestamp - this.lastFrameTime < minDelta) {
        this.animationId = requestAnimationFrame(animate);
        return;
      }

      // Lightweight performance tracking for adaptive Particle Flow quality.
      // We track *rendered* frame times (after throttle) so the signal is stable.
      if (!this._perf.lastFrameTs) this._perf.lastFrameTs = timestamp;
      const renderedDelta = timestamp - this._perf.lastFrameTs;
      this._perf.lastFrameTs = timestamp;
      // EMA: stable on jittery clocks; low overhead.
      this._perf.avgFrameMs = this._perf.avgFrameMs
        ? this._perf.avgFrameMs * 0.9 + renderedDelta * 0.1
        : renderedDelta;
      this.lastFrameTime = timestamp;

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

      // Optional auto mode switching (disabled by default)
      if (this.autoModeSwitch) {
        const now = timestamp;
        const rec = this.behavior.recommendedVisualType;
        if (
          rec &&
          rec !== this.visualType &&
          now - this._lastAutoSwitchTs >= this._autoSwitchCooldownMs
        ) {
          this.visualType = rec;
          const visualTypeSelect = document.getElementById("visualType");
          if (visualTypeSelect) visualTypeSelect.value = rec;
          this.saveUserPreferences();
          this._lastAutoSwitchTs = now;
        }
      }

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

      // Adaptive particle count (Particle Flow only).
      // Keeps the rest of the app identical while smoothing the heaviest mode.
      this.maybeAdjustParticleFlowQuality(timestamp);

      this.draw();
      this._beatPending = false;
      if (this._debugMenuVisible) this.updateDebugMenuReadout();
      this.animationId = requestAnimationFrame(animate);
    };

    this.animationId = requestAnimationFrame(animate);
  }

  maybeAdjustParticleFlowQuality(timestampMs) {
    if (this.visualType !== "particleFlow") return;
    const perf = this._perf;
    const cfg = this._particlePerf;
    if (!perf || !cfg) return;

    const budget = 1000 / (this.targetFPS || 45);
    const now = timestampMs || performance.now();
    if (perf.lastAdjustTs && now - perf.lastAdjustTs < cfg.adjustCooldownMs) {
      return;
    }

    const avg = perf.avgFrameMs || 0;
    if (!avg) return;

    let next = this.particleFlowCount || 120;
    if (avg > budget * cfg.slowFactor) {
      next = Math.max(cfg.minCount, next - cfg.stepDown);
    } else if (avg < budget * cfg.fastFactor) {
      next = Math.min(cfg.maxCount, next + cfg.stepUp);
    } else {
      return;
    }

    if (next !== this.particleFlowCount) {
      this.particleFlowCount = next;
      // Reinit the pool to match the new target count.
      this.initParticleFlowPool();
      perf.lastAdjustTs = now;
    }
  }

  stopVisualization() {
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
  }

  toggleFullscreen() {
    if (!this.isFullscreen) {
      this.enterFullscreen();
    } else {
      this.exitFullscreen();
    }
  }

  enterFullscreen() {
    const container = document.querySelector(".container");
    if (!container) return;

    container.classList.add("fullscreen-mode");
    this.isFullscreen = true;

    // Resize canvas to full screen
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;

    // Setup mouse movement detection
    this.setupFullscreenMouseDetection();

    this.updateStatus(
      "Fullscreen mode - Move mouse to show controls, press ESC to exit",
      "active",
    );
  }

  exitFullscreen() {
    const container = document.querySelector(".container");
    if (!container) return;

    container.classList.remove("fullscreen-mode", "show-ui");
    document.body.classList.remove("cursor-hidden");
    this.isFullscreen = false;

    // Restore original canvas size
    this.setupCanvas();

    // Remove fullscreen event listeners immediately (prevents buildup if user toggles
    // fullscreen without stopping the visualizer).
    if (this.fullscreenMouseHandler) {
      container.removeEventListener("mousemove", this.fullscreenMouseHandler);
      container.removeEventListener("click", this.fullscreenMouseHandler);
      this.fullscreenMouseHandler = null;
    }
    if (this.fullscreenKeyHandler) {
      document.removeEventListener("keydown", this.fullscreenKeyHandler);
      this.fullscreenKeyHandler = null;
    }

    // Clear mouse movement timeout
    if (this.uiTimeout) {
      clearTimeout(this.uiTimeout);
      this.uiTimeout = null;
    }

    this.updateStatus("Exited fullscreen mode", "info");
  }

  setupFullscreenMouseDetection() {
    const container = document.querySelector(".container");
    if (!container) return;

    const showUI = () => {
      document.body.classList.remove("cursor-hidden");
      container.classList.add("show-ui");

      // Clear existing timeout
      if (this.uiTimeout) {
        clearTimeout(this.uiTimeout);
      }

      // Hide UI after delay
      this.uiTimeout = setTimeout(() => {
        if (this.isFullscreen) {
          container.classList.remove("show-ui");
          document.body.classList.add("cursor-hidden");
        }
      }, this.uiHideDelay);
    };

    // Show UI immediately when entering fullscreen
    showUI();

    // Track mouse movement
    const handleMouseMove = () => {
      if (this.isFullscreen) {
        showUI();
      }
    };

    // Add event listeners
    container.addEventListener("mousemove", handleMouseMove);
    container.addEventListener("click", handleMouseMove);

    // Add ESC key support for exiting fullscreen
    const handleKeyDown = (e) => {
      if (this.isFullscreen && e.key === "Escape") {
        this.exitFullscreen();
      } else if (this.isFullscreen) {
        showUI();
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    // Store references for cleanup
    this.fullscreenMouseHandler = handleMouseMove;
    this.fullscreenKeyHandler = handleKeyDown;
  }

  stopVisualizer() {
    // Stop the visualization
    this.stopVisualization();

    this.audio.stop();

    // Cleanup fullscreen handlers
    if (this.fullscreenMouseHandler) {
      const container = document.querySelector(".container");
      if (container) {
        container.removeEventListener("mousemove", this.fullscreenMouseHandler);
        container.removeEventListener("click", this.fullscreenMouseHandler);
        document.removeEventListener("keydown", this.fullscreenKeyHandler);
      }
      this.fullscreenMouseHandler = null;
      this.fullscreenKeyHandler = null;
    }

    // Reset state
    this.isPlaying = false;

    // Clear raindrops
    this.raindrops = [];
    this.lastRaindropTime = 0;
    this.barRaindropTimers = []; // Clear individual bar timers

    this._resetAudioGeometry();
    this._resetPainter();

    // Clear canvas - ensure it exists first
    if (this.canvas && this.ctx) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    // Reset status
    this.updateStatus("Visualizer stopped. Ready to start again.", "info");

    // Removed frequency and volume display reset for better performance
    this.updateButtonStates(); // Update button states
  }

  draw() {
    if (!this.canvas || !this.ctx) return;
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // Reset state that can "stick" across frames/modes (prevents phantom glow/composite).
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.shadowColor = "transparent";

    // If mode changed, hard clear once to avoid inheriting previous mode's last frame.
    if (this._lastVisualType !== this.visualType) {
      ctx.clearRect(0, 0, w, h);
      if (
        this._lastVisualType === "audioGeometry" ||
        this.visualType === "audioGeometry"
      ) {
        this._resetAudioGeometry();
      }
      if (this._lastVisualType === "painter" || this.visualType === "painter") {
        this._resetPainter();
      }
    }

    // Lissajous looks best with a subtle decay trail (stable, non-flashy).
    if (this.visualType === "lissajous") {
      // Higher alpha = faster fade (shorter afterimage)
      // Make it noticeably faster (near-clear) while still keeping a tiny trail.
      ctx.fillStyle = "rgba(6, 7, 9, 0.70)";
      ctx.fillRect(0, 0, w, h);
    } else if (this.visualType === "painter") {
      // Full clear + solid backdrop each frame (no stacked semi-transparent fills — those grey out the canvas).
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#0f1014";
      ctx.fillRect(0, 0, w, h);
    } else if (
      this.visualType === "particleFlow" ||
      this.visualType === "audioGeometry"
    ) {
      // No trails: hard clear every frame.
      ctx.clearRect(0, 0, w, h);
    } else {
      ctx.clearRect(0, 0, w, h);
    }

    // Continuous, subtle energy scale (no beat/pulse spikes).
    const scale = this.visualScale || 1;
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(scale, scale);
    ctx.translate(-w * 0.5, -h * 0.5);
    ctx.globalAlpha = 0.85 + Math.min(0.15, this.visualIntensity * 0.15);

    switch (this.visualType) {
      case "waveform":
        this.drawWaveform();
        break;
      case "circular":
        this.drawCircular();
        break;
      case "lissajous":
        this.drawLissajous();
        break;
      case "frequency2x":
        this.drawFrequencyBars2x();
        break;
      case "frequency3x":
        this.drawFrequencyBars3x();
        break;
      case "frequency4x":
        this.drawFrequencyBars4x();
        break;
      case "circles":
        this.drawCircles();
        break;
      case "particleFlow":
        this.drawParticleFlow();
        break;
      case "audioGeometry":
        this.drawAudioGeometry();
        break;
      case "painter":
        this.drawPainter();
        break;
    }

    ctx.restore();

    this._lastVisualType = this.visualType;

    // Removed updateAudioInfo() for better performance
  }

  drawLissajous() {
    if (!this.canvas || !this.ctx) return;

    const ctx = this.ctx;
    const left = this.audio.waveLeft;
    const right = this.audio.waveRight;
    const n = left.length;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // Make the sensitivity slider meaningfully affect Lissajous
    const sens = Number.isFinite(this.sensitivity) ? this.sensitivity : 1;
    // Boost more than other modes, but clamp to keep it stable.
    const sensMul = clamp(0.85 + sens * 0.55, 0.9, 2.1);

    // Time-domain smoothing factor: stable when calm, slightly snappier when energetic.
    const energy = this.visualEnergy || 0;
    const alpha = 0.35 + energy * 0.3; // 0.35..0.65
    const detail = this.behavior ? this.behavior.detailIntensityMultiplier : 1;
    const step = detail < 0.95 ? 2 : 1; // small perf win on "low detail" profiles

    // Left against right, with right delayed a little: identical channels would
    // otherwise collapse into a diagonal line.
    const off = (n * 0.25) | 0;

    // Smooth into normalized [-1..1] buffers (no allocations)
    for (let i = 0; i < n; i++) {
      this._lissX[i] += (left[i] - this._lissX[i]) * alpha;
      this._lissY[i] += (right[(i + off) % n] - this._lissY[i]) * alpha;
    }

    // Visual styling (single stroke, oscilloscope feel)
    const hue = ((this.hueOffset || 0) + 200) % 360;
    const lightness = 54 + energy * 10;
    const a = 0.9;

    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);

    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = `hsla(${hue}, 85%, ${lightness}%, ${a})`;
    ctx.lineWidth = (1.2 + energy * 2.8) * detail * (0.85 + sensMul * 0.35);

    // Subtle glow; energy-driven but kept smooth by visualEnergy
    ctx.shadowColor = `hsla(${hue}, 90%, 60%, 0.65)`;
    ctx.shadowBlur = (8 + energy * 18) * (0.8 + sensMul * 0.35);

    const scale =
      0.44 * Math.min(w, h) * (0.92 + energy * 0.05) * (0.82 + sensMul * 0.28);

    ctx.beginPath();
    for (let i = 0; i < n; i += step) {
      const x = this._lissX[i] * scale;
      const y = this._lissY[i] * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    // Close the loop for a continuous shape (improves stability perception)
    ctx.closePath();
    ctx.stroke();

    ctx.restore();
  }

  // Raindrop effect methods for Frequency 3x
  createRaindrop(x, y, width, height, value) {
    const motion = this.behavior ? this.behavior.motionSpeedMultiplier : 1;
    const raindrop = {
      x: x + width / 2, // Center of the bar
      y: y + height, // Bottom of the bar
      width: Math.max(1, width * 0.3), // 30% of bar width, minimum 1px
      height: Math.max(2, height * 0.1), // 10% of bar height, minimum 2px
      // Rhythm influences motion speed continuously (no pulses)
      speed: (1.5 + (value / 255) * 2.5) * motion,
      alpha: 0.8, // Initial opacity
      value: value, // Store frequency value for color
    };
    this.raindrops.push(raindrop);
  }

  updateRaindrops() {
    const decay = this.behavior ? this.behavior.decayRateMultiplier : 1;
    for (let i = this.raindrops.length - 1; i >= 0; i--) {
      const raindrop = this.raindrops[i];

      // Move raindrop downward
      raindrop.y += raindrop.speed;

      // Fade out more slowly for longer duration
      // Rhythm influences decay continuously (higher BPM/beatEnv => slightly faster fade)
      raindrop.alpha -= 0.005 * decay; // Reduced from 0.01 to 0.005 for longer visibility

      // Remove raindrops that are off canvas or fully transparent
      if (raindrop.y > this.canvas.height || raindrop.alpha <= 0) {
        this.raindrops.splice(i, 1);
      }
    }
  }

  drawRaindrops() {
    this.raindrops.forEach((raindrop) => {
      // Color based on frequency value (same as bars)
      const hue = this.getHue(raindrop.value);
      const saturation = 70;
      const lightness = 50;

      this.ctx.fillStyle = `hsla(${hue}, ${saturation}%, ${lightness}%, ${raindrop.alpha})`;

      // Draw raindrop as a rounded rectangle
      const radius = Math.max(1, raindrop.width * 0.3);
      this.ctx.beginPath();
      this.ctx.moveTo(raindrop.x + radius, raindrop.y);
      this.ctx.lineTo(raindrop.x + raindrop.width - radius, raindrop.y);
      this.ctx.quadraticCurveTo(
        raindrop.x + raindrop.width,
        raindrop.y,
        raindrop.x + raindrop.width,
        raindrop.y + radius,
      );
      this.ctx.lineTo(
        raindrop.x + raindrop.width,
        raindrop.y + raindrop.height,
      );
      this.ctx.lineTo(raindrop.x, raindrop.y + raindrop.height);
      this.ctx.lineTo(raindrop.x, raindrop.y + radius);
      this.ctx.quadraticCurveTo(
        raindrop.x,
        raindrop.y,
        raindrop.x + radius,
        raindrop.y,
      );
      this.ctx.closePath();
      this.ctx.fill();
    });
  }

  drawWaveform() {
    if (!this.canvas) return;

    const ctx = this.ctx;
    const wave = this.audio.wave;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const energy = this.visualEnergy || 0;
    const detail = this.behavior ? this.behavior.detailIntensityMultiplier : 1;
    const colorShift = this.behavior ? this.behavior.colorShift : 0;
    const hue = this.getHue(energy * 255 * this.sensitivity, colorShift * 10);
    const sliceWidth = w / (wave.length - 1);

    const trace = (direction) => {
      ctx.beginPath();
      for (let i = 0; i < wave.length; i++) {
        const v = clamp(wave[i] * this.sensitivity, -1, 1) * direction;
        const x = i * sliceWidth;
        const y = h / 2 + v * h * 0.45;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    // Rhythm/detail gently modulates thickness (continuous, no pulses)
    ctx.lineWidth = 4 * detail;
    ctx.lineJoin = "round";
    ctx.strokeStyle = `hsla(${hue}, 80%, ${45 + energy * 20}%, ${0.35 + energy * 0.3})`;
    trace(-1); // mirror, behind
    ctx.strokeStyle = `hsl(${hue}, 85%, ${55 + energy * 20}%)`;
    trace(1);
  }

  drawCircular() {
    if (!this.frequencyData || this.frequencyData.length === 0) return;
    if (!this.canvas) return;

    const centerX = this.canvas.width / 2;
    const centerY = this.canvas.height / 2;
    const radius = Math.min(centerX, centerY) * 0.6;

    this.ctx.strokeStyle = "#ff6b6b";
    const detail = this.behavior ? this.behavior.detailIntensityMultiplier : 1;
    this.ctx.lineWidth = 3 * detail;

    // Draw multiple circles based on frequency data
    for (let i = 0; i < this.frequencyData.length; i += 4) {
      const value = this.frequencyData[i] * this.sensitivity;
      // Rhythm/detail slightly increases radius responsiveness (continuous)
      const currentRadius = radius + (value / 255) * (100 * detail);
      const alpha = (value / 255) * 0.8 + 0.2;

      const colorShift = this.behavior ? this.behavior.colorShift : 0;
      const hue = this.getHue(value, colorShift * 10);
      this.ctx.strokeStyle = `hsla(${hue}, 70%, 60%, ${alpha})`;
      this.ctx.lineWidth = (value / 255) * 5 + 1;

      this.ctx.beginPath();
      this.ctx.arc(centerX, centerY, currentRadius, 0, 2 * Math.PI);
      this.ctx.stroke();
    }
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

  // Draw a single rounded bar with flat color (rounded top only)
  drawRoundedBarFlat(x, y, width, height, value, radius) {
    const ctx = this.ctx;
    ctx.fillStyle = `hsl(${this.getHue(value)}, 70%, 50%)`;
    const w = width;
    const h = height;
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();
  }

  // Unified bar renderer for all bar-based visual modes
  drawBars(config) {
    const canvas = this.canvas;
    const ctx = this.ctx;
    const data = this.getVizSpectrum();
    if (!canvas || !ctx || !data || data.length === 0) return;

    const behavior = this.behavior;
    const detail = behavior ? behavior.detailIntensityMultiplier : 1;
    // IMPORTANT: some modes must have perfectly stable x-geometry.
    // Locking x disables any time-varying spacing/width modifiers.
    const lockX = !!config.lockX;
    const spacingScale = !lockX && behavior ? behavior.barSpacingScale : 1;
    const widthScale = !lockX && behavior ? behavior.barWidthScale : 1;
    const heightScale = behavior ? behavior.barHeightScale : 1;

    const w = canvas.width;
    const h = canvas.height;
    const totalBars = data.length;
    const centerX = w / 2;
    const centerY = h / 2;

    const barHeight = h * config.barHeightScale * heightScale;

    // Layout-specific spacing/width (keeps exact prior proportions)
    const perSpacing =
      (w / 2 / totalBars) *
      spacingScale; /* both mirrored and center-out use half-width */
    const widthPad = config.layout === "center-out" ? 4 : 5;
    const barWidth = (perSpacing + widthPad) * widthScale;
    const radius = Math.max(2, Math.min(6, barWidth * 0.3));

    const responseScale = this.sensitivity * (1 + (detail - 1) * 0.35);
    const now = config.enableRaindrops ? Date.now() : 0;
    const time =
      config.layout === "center-out" && !lockX
        ? (this.lastFrameTime || 0) * 0.001
        : 0;

    for (let i = 0; i < totalBars; i++) {
      const value = data[i] * responseScale;
      const height = (value / 255) * barHeight;

      if (config.layout === "mirrored") {
        const y = config.origin === "top" ? 0 : h - height;

        // Deterministic x positions (no time-based drift)
        const xRight = centerX + i * perSpacing + (perSpacing - barWidth) / 2;
        const xLeft =
          centerX - (i + 1) * perSpacing + (perSpacing - barWidth) / 2;

        this.drawRoundedBarFlat(xRight, y, barWidth, height, value, radius);
        this.drawRoundedBarFlat(xLeft, y, barWidth, height, value, radius);

        if (config.enableRaindrops && height > 15) {
          if (!this.barRaindropTimers[i]) this.barRaindropTimers[i] = 0;
          if (now - this.barRaindropTimers[i] > this.raindropInterval) {
            this.createRaindrop(xRight, y, barWidth, height, value);
            this.createRaindrop(xLeft, y, barWidth, height, value);
            this.barRaindropTimers[i] = now;
          }
        }
      } else if (config.layout === "center-out") {
        // 4x: bars expand from center in all 4 quadrants (preserves 0.5px overlap)
        // Optional subtle horizontal wobble (intentionally scoped to 4x only)
        const wobbleAmount =
          !lockX && typeof config.xWobbleAmount === "number"
            ? config.xWobbleAmount
            : 0;
        const wobbleSpeed =
          !lockX && typeof config.xWobbleSpeed === "number"
            ? config.xWobbleSpeed
            : 0;
        const wobblePhase =
          !lockX && typeof config.xWobblePhase === "number"
            ? config.xWobblePhase
            : 0.1;
        const xWobble = wobbleAmount
          ? Math.sin(time * wobbleSpeed + i * wobblePhase) * wobbleAmount
          : 0;

        const xRight =
          centerX + i * perSpacing + (perSpacing - barWidth) / 2 + xWobble;
        const xLeft =
          centerX -
          (i + 1) * perSpacing +
          (perSpacing - barWidth) / 2 -
          xWobble;

        const yTop = centerY - height;
        const yBottom = centerY - 0.5;

        this.drawRoundedBarFlat(xRight, yTop, barWidth, height, value, radius);
        this.drawRoundedBarFlat(xLeft, yTop, barWidth, height, value, radius);
        this.drawRoundedBarFlat(
          xRight,
          yBottom,
          barWidth,
          height,
          value,
          radius,
        );
        this.drawRoundedBarFlat(
          xLeft,
          yBottom,
          barWidth,
          height,
          value,
          radius,
        );
      }
    }

    if (config.enableRaindrops) {
      this.updateRaindrops();
      this.drawRaindrops();
    }
  }

  // New: mirrored frequency bars centered on canvas
  drawFrequencyBars2x() {
    this.drawBars({
      layout: "mirrored",
      origin: "bottom",
      barHeightScale: 0.8,
      enableRaindrops: false,
      lockX: true,
    });
  }

  // New: Frequency 3x - Frequency 2x flipped vertically (bars start from top)
  drawFrequencyBars3x() {
    // Old behavior: (canvas.height * 0.35 * heightScale) then * 0.6 on height
    this.drawBars({
      layout: "mirrored",
      origin: "top",
      barHeightScale: 0.35 * 0.6,
      enableRaindrops: true,
      lockX: true,
    });
  }

  // New: 4-quadrant frequency bars centered on canvas
  drawFrequencyBars4x() {
    this.drawBars({
      layout: "center-out",
      origin: "center",
      barHeightScale: 1 / 3,
      enableRaindrops: false,
      // Keep style-driven geometry + allow optional intentional wobble (defaults to 0)
      lockX: false,
      xWobbleAmount: 0,
      xWobbleSpeed: 0,
      xWobblePhase: 0.1,
    });
  }

  // New: Circles visualization - multiple circles positioned around canvas with trailing effects
  drawCircles() {
    if (!this.frequencyData || this.frequencyData.length === 0) return;
    if (!this.canvas) return;

    const data = this.getVizSpectrum();

    const centerX = this.canvas.width / 2;
    const centerY = this.canvas.height / 2;
    const radiusScale = this.behavior ? this.behavior.circlesRadiusScale : 1;
    const sizeScale = this.behavior ? this.behavior.circlesSizeScale : 1;
    const trailScale = this.behavior ? this.behavior.circlesTrailScale : 1;
    const motion = this.behavior ? this.behavior.motionSpeedMultiplier : 1;
    const maxRadius = Math.min(centerX, centerY) * 0.8 * radiusScale;

    // Create circle positions around the canvas
    const circleCount = Math.min(data.length, 64); // Limit to 64 circles for performance
    const angleStep = (2 * Math.PI) / circleCount;

    // Previous positions for trailing effect (typed array, no per-frame object allocations)
    const needed = circleCount * 2;
    if (
      !this.previousCirclePositions ||
      this.previousCirclePositions.length !== needed
    ) {
      this.previousCirclePositions = new Float32Array(needed);
      for (let i = 0; i < needed; i += 2) {
        this.previousCirclePositions[i] = centerX;
        this.previousCirclePositions[i + 1] = centerY;
      }
    }

    for (let i = 0; i < circleCount; i++) {
      // Loudest band in this circle's share, so all of the spectrum is covered
      const from = Math.floor((i * data.length) / circleCount);
      const to = Math.floor(((i + 1) * data.length) / circleCount);
      let level = 0;
      for (let b = from; b < to; b++) level = Math.max(level, data[b]);
      const value = level * this.sensitivity;
      const angle = i * angleStep;

      // Calculate circle position in a spiral pattern
      // Rhythm slightly increases "movement amplitude" (continuous modulation)
      const distance = (value / 255) * maxRadius * (0.97 + 0.03 * motion);
      const x = centerX + Math.cos(angle) * distance;
      const y = centerY + Math.sin(angle) * distance;

      // Store current position for next frame
      const baseIdx = i * 2;
      const prevX = this.previousCirclePositions[baseIdx];
      const prevY = this.previousCirclePositions[baseIdx + 1];
      this.previousCirclePositions[baseIdx] = x;
      this.previousCirclePositions[baseIdx + 1] = y;

      // Circle size based on frequency value
      const circleSize = ((value / 255) * 8 + 2) * sizeScale; // style-aware size

      // Color based on frequency value (like other visualizations)
      const hue = this.getHue(value);
      const saturation = 70 + (value / 255) * 20; // 70% to 90%
      const lightness = 50 + (value / 255) * 30; // 50% to 80%

      // Draw trailing effect (fading trail)
      if (prevX !== x || prevY !== y) {
        const trailLength = Math.min(
          20,
          Math.sqrt((x - prevX) ** 2 + (y - prevY) ** 2),
        );
        const trailSteps = Math.min(
          10,
          Math.floor((trailLength / 2) * trailScale),
        );

        for (let step = 1; step <= trailSteps; step++) {
          const trailX = prevX + (x - prevX) * (step / trailSteps);
          const trailY = prevY + (y - prevY) * (step / trailSteps);
          const trailAlpha = 0.3 * (1 - step / trailSteps); // Fade out trail
          const trailSize = circleSize * (1 - (step / trailSteps) * 0.5); // Shrink trail

          this.ctx.fillStyle = `hsla(${hue}, ${saturation}%, ${lightness}%, ${trailAlpha})`;
          this.ctx.beginPath();
          this.ctx.arc(trailX, trailY, trailSize, 0, 2 * Math.PI);
          this.ctx.fill();
        }
      }

      // Draw main circle
      this.ctx.fillStyle = `hsl(${hue}, ${saturation}%, ${lightness}%)`;
      this.ctx.beginPath();
      this.ctx.arc(x, y, circleSize, 0, 2 * Math.PI);
      this.ctx.fill();

      // Add glow effect for brighter circles
      // Style-aware glow threshold: calmer tracks glow a bit sooner, energetic tracks need stronger peaks.
      const glowThreshold = this.behavior
        ? 110 + (1 - this.visualEnergy) * 20
        : 128;
      if (value > glowThreshold) {
        this.ctx.shadowColor = `hsl(${hue}, ${saturation}%, ${lightness}%)`;
        this.ctx.shadowBlur = circleSize * 2;
        this.ctx.fill();
        this.ctx.shadowBlur = 0; // Reset shadow
      }
    }
  }

  initParticleFlowPool() {
    if (!this.canvas) return;

    // Clamp particle count to a safe range for performance.
    const desiredCount = this.particleFlowCount || 120;
    const count = Math.max(60, Math.min(140, desiredCount));
    this.particleFlowCount = count;
    const w = this.canvas.width || 1200;
    const h = this.canvas.height || 800;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const tau = Math.PI * 2;

    if (
      !this.particleFlowParticles ||
      this.particleFlowParticles.length !== count
    ) {
      // Create a fixed-size pool; objects are reused and never reallocated per-frame.
      this.particleFlowParticles = new Array(count);
      for (let i = 0; i < count; i++) {
        this.particleFlowParticles[i] = {
          x: cx,
          y: cy,
          vx: 0,
          vy: 0,
          life: 0,
          alpha: 0.2,
          // Stable per-particle seed drives variation without extra allocations.
          seed: i * 0.61803398875,
          hueOffset: (i * 17) % 360,
        };
      }
    }

    for (let i = 0; i < count; i++) {
      const p = this.particleFlowParticles[i];
      const angle = (i / count) * tau;
      const band = (i % 23) / 23;
      const radius = minDim * (0.08 + band * 0.36);
      const twist = 0.8 + (i % 7) * 0.17;

      p.x = cx + Math.cos(angle * 1.7 + p.seed) * radius * twist * 0.55;
      p.y = cy + Math.sin(angle * 1.3 + p.seed * 0.9) * radius * twist * 0.55;
      p.vx = Math.cos(angle + p.seed) * 0.2;
      p.vy = Math.sin(angle + p.seed * 1.1) * 0.2;
      p.life = (i % 100) / 100;
      // Base alpha is light; final alpha is modulated during draw.
      p.alpha = 0.15 + (i % 10) * 0.02;
    }

    this._particleFlowFrame = 0;
  }

  respawnParticleFlowParticle(p, index, frame, cx, cy, minDim) {
    const tau = Math.PI * 2;
    const seed = p.seed + index * 0.137 + frame * 0.0017;
    const angle = (seed % 1) * tau;
    const radius = minDim * (0.08 + ((index % 11) / 11) * 0.28);
    const offsetX = Math.cos(angle) * radius;
    const offsetY = Math.sin(angle) * radius;
    const drift = 0.35 + (index % 7) * 0.06;

    p.x = cx + offsetX;
    p.y = cy + offsetY;
    // Give a gentle outward drift without extra trig at runtime.
    p.vx = Math.cos(angle) * drift;
    p.vy = Math.sin(angle) * drift;
    p.alpha = 0.18 + (index % 8) * 0.02;
    p.life = seed % 1;
  }

  _resetAudioGeometry() {
    this._agHead = 0;
    this._agCount = 0;
    this._agCentroidSm = 0.5;
    this._agAmpSm = 0;
    this._agEdgePressure = 0;
  }

  _resetPainter() {
    this._painterHead = 0;
    this._painterCount = 0;
    this._painterCentroidSm = 0.35;
    this._painterFluxSm = 0;
    this._painterAmpSm = 0;
    this._painterPathPhase = 0;
    this._painterAttract = { x: 0, y: 0, z: 0 };
    this._painterEdgePressure = 0;
    if (this._painterPrevSpec && this._painterPrevSpec.length > 0) {
      this._painterPrevSpec.fill(0);
    }
  }

  _painterRemapSoftBoundaries(sxArr, syArr, count, w, h) {
    const pc = this.painterConfig;
    const marginPct = clamp(pc.marginPct ?? 0.054, 0.02, 0.22);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const mx = w * marginPct;
    const my = h * marginPct;
    const hx = Math.max(w * 0.06, w * 0.5 - mx);
    const hy = Math.max(h * 0.06, h * 0.5 - my);
    const kappa = clamp(pc.radialKappa ?? 0.9, 0.45, 1.6);
    const innerScale = clamp(pc.innerScale ?? 0.9, 0.72, 0.98);
    const pStart = clamp(pc.edgePressureStart ?? 0.72, 0.35, 0.95);
    const epAlpha = clamp(pc.edgePressureAlpha ?? 0.12, 0.04, 0.35);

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

    this._painterEdgePressure +=
      (maxPress - this._painterEdgePressure) * epAlpha;
    this._painterEdgePressure = clamp01(this._painterEdgePressure);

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

  _ensurePainterRing() {
    if (this._painterRing) return;
    const cap = this._painterCap;
    const t0 = performance.now();
    this._painterRing = new Array(cap);
    for (let i = 0; i < cap; i++) {
      this._painterRing[i] = {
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

  _painterAllocSlot() {
    const cap = this._painterCap;
    if (this._painterCount < cap) {
      const slot = (this._painterHead + this._painterCount) % cap;
      this._painterCount++;
      return slot;
    }
    const slot = this._painterHead;
    this._painterHead = (this._painterHead + 1) % cap;
    return slot;
  }

  drawPainter() {
    if (!this.canvas || !this.ctx) return;
    this._ensurePainterRing();

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const pc = this.painterConfig;
    const cap = this._painterCap;
    const ring = this._painterRing;
    const now = performance.now();
    const sens = Number.isFinite(this.sensitivity) ? this.sensitivity : 1;
    const sensMul = sens * (pc.sensitivityMultiplier ?? 1);
    const maxAge = pc.maxAgeMs ?? 5200;
    const focalBase = (pc.focal ?? 415) * (pc.depthIntensity ?? 1);
    const maxLines = pc.maxLineSegments ?? 2200;

    const spec = this.smoothedFrequencyData;
    if (!spec || spec.length < 8) return;

    const n = spec.length;
    if (!this._painterPrevSpec || this._painterPrevSpec.length !== n) {
      this._painterPrevSpec = new Float32Array(n);
    }
    const prev = this._painterPrevSpec;

    let sumMag = 0;
    let weighted = 0;
    let sumSq = 0;
    let flux = 0;
    for (let i = 0; i < n; i++) {
      const v = spec[i];
      sumMag += v;
      weighted += i * v;
      sumSq += v * v;
      const d = v - prev[i];
      if (d > 0) flux += d * d;
    }
    flux = Math.sqrt(flux / n) / 255;
    const centroidBin = sumMag > 6 ? weighted / sumMag : n * 0.28;
    const centroidNorm = clamp01(centroidBin / n);
    const ampRaw = Math.sqrt(sumSq / n) / 255;

    this._painterCentroidSm += (centroidNorm - this._painterCentroidSm) * 0.14;
    this._painterFluxSm += (flux - this._painterFluxSm) * 0.24;
    this._painterAmpSm += (ampRaw * sensMul * 1.25 - this._painterAmpSm) * 0.18;

    const c = this._painterCentroidSm;
    const f = this._painterFluxSm;
    const a = clamp01(this._painterAmpSm);

    const i1 = (n * 0.12) | 0;
    const i2 = (n * 0.42) | 0;
    const i3 = (n * 0.72) | 0;
    let low = 0;
    let mid = 0;
    let high = 0;
    for (let i = 0; i < i1; i++) low += spec[i];
    for (let i = i1; i < i2; i++) mid += spec[i];
    for (let i = i2; i < n; i++) high += spec[i];
    const lN = low / (low + mid + high + 1e-6);
    const mN = mid / (low + mid + high + 1e-6);
    const hN = high / (low + mid + high + 1e-6);

    const beatEnv = this.behavior ? clamp01(this.behavior.beatEnv) : 0;
    const beatHit = this._beatPending ? 1 : 0;
    const onset = clamp01(f * 1.85 + beatEnv * 0.45 + beatHit * 0.25);

    const ax = (c - 0.5) * 2.9 + (hN - lN) * 1.05;
    const ay = (mN - 0.5) * 2.1 + f * 1.35;
    const az = (lN - hN) * 0.75 + Math.sin(now * 0.0007) * 0.06;
    this._painterAttract.x += (ax - this._painterAttract.x) * 0.085;
    this._painterAttract.y += (ay - this._painterAttract.y) * 0.085;
    this._painterAttract.z += (az - this._painterAttract.z) * 0.065;

    const t = now * 0.001;
    this._painterPathPhase += 0.018 + f * 0.12 + a * 0.06;

    const peaks = [
      { i: 0, v: 0 },
      { i: 0, v: 0 },
      { i: 0, v: 0 },
      { i: 0, v: 0 },
    ];
    const regions = [
      [0, i1],
      [i1, i2],
      [i2, i3],
      [i3, n],
    ];
    for (let r = 0; r < 4; r++) {
      let maxI = regions[r][0];
      let maxV = -1;
      for (let i = regions[r][0]; i < regions[r][1]; i++) {
        if (spec[i] > maxV) {
          maxV = spec[i];
          maxI = i;
        }
      }
      peaks[r].i = maxI;
      peaks[r].v = maxV / 255;
    }

    const small = Math.min(w, h);
    const mobileTight = small < 520;
    const spawnBase = Math.max(
      3,
      (pc.spawnPerFrame | 0) - (mobileTight ? 4 : 0),
    );
    const burst = Math.floor(onset * (pc.spawnOnsetBurst ?? 9) * sensMul);
    const spawns = clamp(spawnBase + burst, 3, mobileTight ? 18 : 26);

    const inward =
      1 -
      clamp(pc.spawnInwardMax ?? 0.1, 0, 0.22) *
        (this._painterEdgePressure || 0);

    for (let s = 0; s < spawns; s++) {
      const peak = peaks[s % 4];
      const u = peak.i / Math.max(1, n - 1);
      const phase = this._painterPathPhase + s * 0.73 + u * 8.4;
      const branch = (s % 5) * 0.61;
      const arc =
        Math.sin(phase * 0.88 + u * 14.2 + c * 6.28) * (0.55 + f * 1.2);
      const arc2 = Math.cos(phase * 1.07 + branch) * (0.42 + mN * 0.9);

      let x3d =
        this._painterAttract.x * 2.9 +
        (u - 0.5) * 2.55 * sensMul +
        arc +
        Math.sin(t * 0.51 + u * 11.1) * 0.48;
      let y3d =
        this._painterAttract.y * 2.6 +
        arc2 +
        Math.cos(t * 0.44 + f * 10) * 0.52;
      let z3d =
        this._painterAttract.z * 2.15 +
        (u - 0.5) * 1.8 +
        Math.sin(phase * 1.19) * (0.55 + hN * 0.9);

      x3d += (peak.v - 0.2) * 1.1 * sensMul;
      y3d += (onset - 0.15) * 0.85;
      z3d += beatHit * 0.35;

      x3d *= inward;
      y3d *= inward;
      z3d *= 1 - (1 - inward) * 0.35;

      const hueBase = (270 - u * 270 + (this.hueOffset || 0)) % 360;
      const hue = hueBase < 0 ? hueBase + 360 : hueBase;
      const sat = 0.78 + peak.v * 0.12;
      const light = 0.42 + peak.v * 0.22 + onset * 0.08;
      const rgb = hslToRgbBytes(hue, sat, light);
      const rr = rgb[0];
      const gg = rgb[1];
      const bb = rgb[2];

      const ns = pc.nodeSizeScale ?? 1.55;
      const size =
        (0.85 + peak.v * 6.2 * sensMul + onset * 1.05 + beatHit * 0.35) *
        (0.58 + a * 1) *
        ns;

      const slot = this._painterAllocSlot();
      const p = ring[slot];
      p.x3d = x3d;
      p.y3d = y3d;
      p.z3d = z3d;
      p.r = clamp(rr, 0, 255);
      p.g = clamp(gg, 0, 255);
      p.b = clamp(bb, 0, 255);
      p.size = size;
      p.born = now;
    }

    for (let i = 0; i < n; i++) prev[i] = spec[i];

    const count = this._painterCount;
    if (count < 1) return;

    const head = this._painterHead;
    const drift = pc.cameraDriftSpeed ?? 1;
    const rotY = now * 0.000062 * drift;
    const rotX = now * 0.000038 * drift;
    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);
    const cosX = Math.cos(rotX);
    const sinX = Math.sin(rotX);
    const scaleXY = Math.min(w, h) * 0.086 * (pc.projectionScale ?? 1.16);

    const sxArr = this._painterProjSX;
    const syArr = this._painterProjSY;
    const zArr = this._painterProjZ;
    const aArr = this._painterProjA;
    const sArr = this._painterProjSize;
    const rArr = this._painterProjR;
    const gArr = this._painterProjG;
    const bArr = this._painterProjB;
    const idxs = this._painterSortIdx;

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

      const zClamped = Math.max(
        -focalBase * 0.78,
        Math.min(focalBase * 1.45, rz),
      );
      const persp = focalBase / (focalBase + zClamped);
      sxArr[k] = cx + rx * scaleXY * persp;
      syArr[k] = cy + ry * scaleXY * persp;
      zArr[k] = zClamped;
      const distFade = 0.55 + 0.45 * persp;
      aArr[k] = lifeA * distFade;
      sArr[k] = p.size * (0.82 + 0.58 * persp) * distFade;
      rArr[k] = p.r;
      gArr[k] = p.g;
      bArr[k] = p.b;
    }

    this._painterRemapSoftBoundaries(sxArr, syArr, count, w, h);

    // Recenter after projection + remap: audio-driven 3D bias otherwise pulls the cloud sideways.
    let meanSx = 0;
    let meanSy = 0;
    for (let k = 0; k < count; k++) {
      meanSx += sxArr[k];
      meanSy += syArr[k];
    }
    const invC = 1 / count;
    meanSx *= invC;
    meanSy *= invC;
    const shiftX = cx - meanSx;
    const shiftY = cy - meanSy;
    for (let k = 0; k < count; k++) {
      sxArr[k] += shiftX;
      syArr[k] += shiftY;
    }

    for (let k = 0; k < count; k++) idxs[k] = k;
    idxs.length = count;
    idxs.sort((i, j) => zArr[i] - zArr[j]);

    const dens = pc.connectionDensity ?? 0.92;
    const baseDist = (pc.neighborDistBase ?? 48) / (0.35 + dens * 1.2);
    const d2Thr = baseDist * baseDist;
    const neighMax = Math.min(pc.neighborLookahead ?? 12, count - 1);
    const lw = pc.lineWidth ?? 1.85;

    let lineBudget = maxLines;
    ctx.lineWidth = lw;
    ctx.globalCompositeOperation = "source-over";

    for (let u = 0; u < count && lineBudget > 0; u++) {
      const k = idxs[u];
      if (aArr[k] < 0.04) continue;
      const lim = Math.min(k + neighMax, count - 1);
      for (let j = k + 1; j <= lim; j++) {
        const dx = sxArr[k] - sxArr[j];
        const dy = syArr[k] - syArr[j];
        if (dx * dx + dy * dy > d2Thr) continue;
        const alpha = Math.min(aArr[k], aArr[j]) * 0.22;
        if (alpha < 0.028) continue;
        ctx.strokeStyle = `rgba(210,218,242,${alpha})`;
        ctx.beginPath();
        ctx.moveTo(sxArr[k], syArr[k]);
        ctx.lineTo(sxArr[j], syArr[j]);
        ctx.stroke();
        lineBudget--;
        if (lineBudget <= 0) break;
      }
    }

    if (count > 1) {
      ctx.lineWidth = lw * 0.92;
      for (let k = 0; k < count - 1 && lineBudget > 0; k++) {
        const alpha = Math.min(aArr[k], aArr[k + 1]) * 0.2;
        if (alpha < 0.03) continue;
        ctx.strokeStyle = `rgba(190, 215, 255, ${alpha})`;
        ctx.beginPath();
        ctx.moveTo(sxArr[k], syArr[k]);
        ctx.lineTo(sxArr[k + 1], syArr[k + 1]);
        ctx.stroke();
        lineBudget--;
      }
    }

    for (let u = 0; u < count; u++) {
      const k = idxs[u];
      const alpha = aArr[k];
      if (alpha < 0.02) continue;
      const sz = sArr[k];
      if (sz < 0.45) continue;
      ctx.fillStyle = `rgba(${rArr[k]},${gArr[k]},${bArr[k]},${alpha * 0.96})`;
      ctx.beginPath();
      ctx.arc(sxArr[k], syArr[k], sz * 0.56, 0, Math.PI * 2);
      ctx.fill();
    }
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
    if (!this.canvas || !this.ctx) return;
    this._ensureAudioGeomRing();

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const data = this.getVizSpectrum();
    const now = performance.now();
    const cap = this._agCap;
    const ring = this._agRing;
    const maxAge = this._agMaxAgeMs;
    const focal = this._agFocal;
    const sens = Number.isFinite(this.sensitivity) ? this.sensitivity : 1;

    if (data && data.length > 0) {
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
      p.r = rCol | 0;
      p.g = gCol | 0;
      p.b = bCol | 0;
      p.size = baseSize;
      p.born = now;
    }

    const count = this._agCount;
    if (count < 1) return;

    const head = this._agHead;
    const rotY = now * 0.00011;
    const rotX = now * 0.000065;
    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);
    const cosX = Math.cos(rotX);
    const sinX = Math.sin(rotX);
    const scaleXY = Math.min(w, h) * 0.088;

    const sxArr = this._agProjSX;
    const syArr = this._agProjSY;
    const zArr = this._agProjZ;
    const aArr = this._agProjA;
    const sArr = this._agProjSize;
    const rArr = this._agProjR;
    const gArr = this._agProjG;
    const bArr = this._agProjB;
    const idxs = this._agSortIdx;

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
      zArr[k] = zClamped;
      aArr[k] = lifeA;
      sArr[k] = p.size * (0.75 + 0.45 * persp);
      rArr[k] = p.r;
      gArr[k] = p.g;
      bArr[k] = p.b;
    }

    this._agRemapSoftBoundaries(sxArr, syArr, count, w, h);

    for (let k = 0; k < count; k++) idxs[k] = k;
    idxs.length = count;
    idxs.sort((i, j) => zArr[i] - zArr[j]);

    const neighMax = Math.min(this._agNeighborLookahead, count - 1);
    const d2Thr = this._agNeighborDistSq;
    ctx.lineWidth = 1;
    ctx.globalCompositeOperation = "source-over";

    for (let u = 0; u < count; u++) {
      const k = idxs[u];
      if (aArr[k] < 0.04) continue;
      const lim = Math.min(k + neighMax, count - 1);
      for (let j = k + 1; j <= lim; j++) {
        const dx = sxArr[k] - sxArr[j];
        const dy = syArr[k] - syArr[j];
        if (dx * dx + dy * dy > d2Thr) continue;
        const alpha = Math.min(aArr[k], aArr[j]) * 0.22;
        if (alpha < 0.03) continue;
        ctx.strokeStyle = `rgba(180,200,230,${alpha})`;
        ctx.beginPath();
        ctx.moveTo(sxArr[k], syArr[k]);
        ctx.lineTo(sxArr[j], syArr[j]);
        ctx.stroke();
      }
    }

    if (this._agSequentialLines && count > 1) {
      for (let k = 0; k < count - 1; k++) {
        const alpha = Math.min(aArr[k], aArr[k + 1]) * 0.18;
        if (alpha < 0.028) continue;
        ctx.strokeStyle = `rgba(140,190,255,${alpha})`;
        ctx.beginPath();
        ctx.moveTo(sxArr[k], syArr[k]);
        ctx.lineTo(sxArr[k + 1], syArr[k + 1]);
        ctx.stroke();
      }
    }

    for (let u = 0; u < count; u++) {
      const k = idxs[u];
      const alpha = aArr[k];
      if (alpha < 0.02) continue;
      const sz = sArr[k];
      if (sz < 0.35) continue;
      ctx.fillStyle = `rgba(${rArr[k]},${gArr[k]},${bArr[k]},${alpha * 0.92})`;
      ctx.beginPath();
      ctx.arc(sxArr[k], syArr[k], sz * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawParticleFlow() {
    if (!this.canvas || !this.ctx) return;
    if (
      !this.particleFlowParticles ||
      this.particleFlowParticles.length === 0
    ) {
      this.initParticleFlowPool();
    }
    if (!this.particleFlowParticles || this.particleFlowParticles.length === 0)
      return;

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const particles = this.particleFlowParticles;
    const behavior = this.behavior;
    const lowEnergy = this.energyNorm ? clamp01(this.energyNorm.lowNorm) : 0;
    const midEnergy = this.energyNorm ? clamp01(this.energyNorm.midNorm) : 0;
    const highEnergy = this.energyNorm ? clamp01(this.energyNorm.highNorm) : 0;
    const motion = behavior ? behavior.motionSpeedMultiplier : 1;
    const detail = behavior ? behavior.detailIntensityMultiplier : 1;
    const colorShift = behavior ? behavior.colorShift : 0;
    const beatEnv = behavior ? clamp01(behavior.beatEnv) : 0;
    const frame = this._particleFlowFrame++;
    const tau = Math.PI * 2;
    // Beat envelope adds a smooth directional "surge" (no impulses).
    const beatSwirlBoost = 1 + beatEnv * 1.55;
    const beatOutBoost = 1 + beatEnv * 1.15;
    const swirlForce = (0.004 + midEnergy * 0.11) * motion * beatSwirlBoost;
    const outwardForce = (0.02 + lowEnergy * 0.18) * motion * beatOutBoost;
    const jitterForce = (0.001 + highEnergy * 0.035) * (0.85 + detail * 0.15);
    const maxSpeed = 3.2 + lowEnergy * 1.6 + midEnergy * 1.1 + highEnergy * 0.8;
    const minDim = Math.min(cx, cy);
    const maxSpeedSq = maxSpeed * maxSpeed;
    const offscreenLimit = Math.max(40, minDim * 0.18);
    const respawnLimitX = cx * 2 + offscreenLimit;
    const respawnLimitY = cy * 2 + offscreenLimit;

    // Cache style components that are shared across particles.
    const baseHueOffset =
      this.hueOffset +
      colorShift * 80 +
      lowEnergy * 28 +
      midEnergy * 90 +
      highEnergy * 135;
    const saturation = 78;

    const minDimSafe = Math.max(1, minDim);

    // Local helpers to reduce allocations in the hot path.
    const hslaCache = this._hslaCache;
    const hslaCacheMax = this._hslaCacheMax || 2048;
    const getCachedHsla = (hueInt, satInt, lightInt, alphaBucket) => {
      // alphaBucket is an integer 0..100, representing alpha in steps of 0.01.
      // This slightly quantizes alpha but is visually indistinguishable and cuts string churn.
      const key =
        (hueInt & 511) + "|" + satInt + "|" + lightInt + "|" + alphaBucket;
      let v = hslaCache.get(key);
      if (v) return v;
      v = `hsla(${hueInt}, ${satInt}%, ${lightInt}%, ${alphaBucket * 0.01})`;
      hslaCache.set(key, v);
      // Opportunistic cap to avoid unbounded memory growth.
      if (hslaCache.size > hslaCacheMax) hslaCache.clear();
      return v;
    };

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const dx = p.x - cx;
      const dy = p.y - cy;
      const distSq = dx * dx + dy * dy + 0.001;
      const invDist = 1 / Math.sqrt(distSq);
      const radialX = dx * invDist;
      const radialY = dy * invDist;
      const tangentX = -radialY;
      const tangentY = radialX;

      // Beat: gently increases coherence of the swirl (feels like a "direction change").
      const swirlCoherence = 0.75 + (i % 5) * 0.05 + beatEnv * 0.12;
      p.vx += radialX * outwardForce;
      p.vy += radialY * outwardForce;
      p.vx += tangentX * swirlForce * swirlCoherence;
      p.vy += tangentY * swirlForce * swirlCoherence;

      // Lightweight jitter: derived later from a single sin call (see below),
      // avoids multiple trig calls per particle.

      const centerPull = 0.00004 * (1 - lowEnergy);
      p.vx -= dx * centerPull;
      p.vy -= dy * centerPull;

      p.vx *= 0.98;
      p.vy *= 0.98;

      const speedSq = p.vx * p.vx + p.vy * p.vy;
      if (speedSq > maxSpeedSq) {
        const scale = maxSpeed / Math.sqrt(speedSq);
        p.vx *= scale;
        p.vy *= scale;
      }

      p.x += p.vx;
      p.y += p.vy;

      if (
        p.x < -offscreenLimit ||
        p.x > respawnLimitX ||
        p.y < -offscreenLimit ||
        p.y > respawnLimitY
      ) {
        this.respawnParticleFlowParticle(p, i, frame, cx, cy, minDim);
        continue;
      }

      p.life += 0.0025 + highEnergy * 0.003 + midEnergy * 0.0015;
      if (p.life > 1) p.life -= 1;

      // Avoid a 2nd sqrt: dist = 1 / invDist.
      const dist = 1 / invDist;
      const centerMix = 1 - Math.min(1, dist / minDimSafe);

      // Single trig call per particle: drives both pulse and subtle jitter.
      const phase = p.life * tau + p.seed;
      const s = Math.sin(phase);
      const absS = s < 0 ? -s : s;

      // Use the same sin result for a soft size/brightness pulse.
      const pulse = 0.88 + 0.12 * absS;

      // Very small, smooth jitter based on the same phase.
      const jitterX = s * jitterForce;
      const jitterY = (s * 1.31 - 0.2) * jitterForce;
      p.x += jitterX;
      p.y += jitterY;

      // Hue is used as an integer for caching (visual match is unchanged).
      let hue = (baseHueOffset + p.hueOffset) % 360;
      if (hue < 0) hue += 360;
      hue = hue | 0;
      const alpha = clamp(
        p.alpha * 0.7 + centerMix * 0.24 + highEnergy * 0.12,
        0.06,
        0.75,
      );
      const sizeBase =
        1.85 +
        (i % 5) * 0.32 +
        lowEnergy * 0.8 +
        midEnergy * 0.35 +
        highEnergy * 0.45 +
        centerMix * 0.7;
      const size = sizeBase * pulse * 1.3;

      const lightness = (54 + centerMix * 14) | 0;
      const alphaBucket = Math.max(6, Math.min(75, (alpha * 100 + 0.5) | 0));
      ctx.fillStyle = getCachedHsla(hue, saturation, lightness, alphaBucket);
      ctx.fillRect(p.x, p.y, size, size);
    }
  }

  updateStatus(message, type = "active") {
    const statusElement = document.getElementById("statusText");
    const statusContainer = document.querySelector(".status");

    if (statusElement) {
      statusElement.textContent = message;
    }
    if (statusContainer) {
      statusContainer.className = `status ${type}`;
    }
  }

  // Save user preferences to local storage
  saveUserPreferences() {
    try {
      const visualType = document.getElementById("visualType").value;
      const sensitivity = document.getElementById("sensitivity").value;
      const hueOffset =
        document.getElementById("hueOffset")?.value ??
        String(this.hueOffset ?? 200);

      localStorage.setItem("audVis_visualType", visualType);
      localStorage.setItem("audVis_sensitivity", sensitivity);
      localStorage.setItem("audVis_hueOffset", hueOffset);

      // Save additional preferences
      localStorage.setItem("audVis_lastUsed", new Date().toISOString());

      console.log("Preferences saved:", { visualType, sensitivity, hueOffset });

      // Show brief visual feedback
      this.showPreferenceFeedback("Preferences saved!", "success");
    } catch (error) {
      console.warn("Failed to save preferences:", error);
      this.showPreferenceFeedback("Failed to save preferences", "error");
    }
  }

  // Load user preferences from local storage
  loadUserPreferences() {
    try {
      const savedVisualType = localStorage.getItem("audVis_visualType");
      const savedSensitivity = localStorage.getItem("audVis_sensitivity");
      const savedHueOffset = localStorage.getItem("audVis_hueOffset");

      if (savedVisualType) {
        const visualTypeSelect = document.getElementById("visualType");
        const allowedModes = new Set([
          "waveform",
          "circular",
          "lissajous",
          "particleFlow",
          "frequency2x",
          "frequency3x",
          "frequency4x",
          "circles",
          "audioGeometry",
          "painter",
        ]);
        if (visualTypeSelect) {
          const mode = allowedModes.has(savedVisualType)
            ? savedVisualType
            : "frequency3x";
          visualTypeSelect.value = mode;
          this.visualType = mode;
          console.log("Loaded visual type:", mode);
        }
      }

      if (savedSensitivity) {
        const sensitivitySlider = document.getElementById("sensitivity");
        const sensitivityValue = document.getElementById("sensitivityValue");

        if (sensitivitySlider) {
          sensitivitySlider.value = savedSensitivity;
          this.sensitivity = parseFloat(savedSensitivity);
          console.log("Loaded sensitivity:", savedSensitivity);
        }

        if (sensitivityValue) {
          sensitivityValue.textContent =
            parseFloat(savedSensitivity).toFixed(1);
        }
      }

      if (savedHueOffset) {
        const hueSlider = document.getElementById("hueOffset");
        const hueValue = document.getElementById("hueOffsetValue");
        const parsed = parseInt(savedHueOffset, 10);
        const hue = Number.isFinite(parsed) ? parsed : 200;
        this.hueOffset = hue;
        if (hueSlider) hueSlider.value = String(hue);
        if (hueValue) hueValue.textContent = String(hue);
        console.log("Loaded hue offset:", hue);
      }

      // Show feedback if preferences were loaded
      if (savedVisualType || savedSensitivity || savedHueOffset) {
        this.showPreferenceFeedback("Preferences loaded!", "info");
      }
    } catch (error) {
      console.warn("Failed to load preferences:", error);
    }
  }

  // Clear user preferences (useful for resetting to defaults)
  clearUserPreferences() {
    try {
      localStorage.removeItem("audVis_visualType");
      localStorage.removeItem("audVis_sensitivity");
      localStorage.removeItem("audVis_hueOffset");
      console.log("Preferences cleared");

      // Reset to defaults
      this.visualType = "frequency3x";
      this.sensitivity = 1.0;
      this.hueOffset = 200;

      // Update UI
      const visualTypeSelect = document.getElementById("visualType");
      const sensitivitySlider = document.getElementById("sensitivity");
      const sensitivityValue = document.getElementById("sensitivityValue");
      const hueSlider = document.getElementById("hueOffset");
      const hueValue = document.getElementById("hueOffsetValue");

      if (visualTypeSelect) visualTypeSelect.value = this.visualType;
      if (sensitivitySlider) sensitivitySlider.value = this.sensitivity;
      if (sensitivityValue)
        sensitivityValue.textContent = this.sensitivity.toFixed(1);
      if (hueSlider) hueSlider.value = String(this.hueOffset);
      if (hueValue) hueValue.textContent = String(this.hueOffset);

      // Show feedback
      this.showPreferenceFeedback("Preferences reset to defaults!", "info");
    } catch (error) {
      console.warn("Failed to clear preferences:", error);
      this.showPreferenceFeedback("Failed to reset preferences", "error");
    }
  }

  // Show preference feedback to user
  showPreferenceFeedback(message, type = "info") {
    const statusElement = document.getElementById("statusText");
    if (statusElement) {
      const originalText = statusElement.textContent;
      statusElement.textContent = message;

      // Restore original text after 2 seconds
      setTimeout(() => {
        if (statusElement.textContent === message) {
          statusElement.textContent = originalText;
        }
      }, 2000);
    }
  }

  // Export preferences as JSON (for backup/sharing)
  exportPreferences() {
    try {
      const preferences = {
        visualType: document.getElementById("visualType").value,
        sensitivity: document.getElementById("sensitivity").value,
        hueOffset:
          document.getElementById("hueOffset")?.value ??
          String(this.hueOffset ?? 200),
        lastUsed: new Date().toISOString(),
        version: "1.0",
      };

      const dataStr = JSON.stringify(preferences, null, 2);
      const dataBlob = new Blob([dataStr], { type: "application/json" });

      const link = document.createElement("a");
      link.href = URL.createObjectURL(dataBlob);
      link.download = "audVis_preferences.json";
      link.click();

      this.showPreferenceFeedback("Preferences exported!", "success");
    } catch (error) {
      console.warn("Failed to export preferences:", error);
      this.showPreferenceFeedback("Failed to export preferences", "error");
    }
  }

  // Import preferences from JSON file
  async importPreferences(file) {
    try {
      const text = await file.text();
      const preferences = JSON.parse(text);

      if (
        preferences.version &&
        preferences.visualType &&
        preferences.sensitivity
      ) {
        // Update UI with imported preferences
        const visualTypeSelect = document.getElementById("visualType");
        const sensitivitySlider = document.getElementById("sensitivity");
        const sensitivityValue = document.getElementById("sensitivityValue");

        if (visualTypeSelect) {
          const allowedModes = new Set([
            "waveform",
            "circular",
            "lissajous",
            "particleFlow",
            "frequency2x",
            "frequency3x",
            "frequency4x",
            "circles",
            "audioGeometry",
            "painter",
          ]);
          const mode = allowedModes.has(preferences.visualType)
            ? preferences.visualType
            : "frequency3x";
          visualTypeSelect.value = mode;
          this.visualType = mode;
        }

        if (sensitivitySlider) {
          sensitivitySlider.value = preferences.sensitivity;
          this.sensitivity = parseFloat(preferences.sensitivity);
        }

        if (sensitivityValue) {
          sensitivityValue.textContent = parseFloat(
            preferences.sensitivity,
          ).toFixed(1);
        }

        // Save to local storage
        this.saveUserPreferences();

        this.showPreferenceFeedback(
          "Preferences imported successfully!",
          "success",
        );
      } else {
        throw new Error("Invalid preferences file format");
      }
    } catch (error) {
      console.warn("Failed to import preferences:", error);
      this.showPreferenceFeedback("Failed to import preferences", "error");
    }
  }

  // Update button states based on visualizer status
  updateButtonStates() {
    const startBtn = document.getElementById("startBtn");
    const stopBtn = document.getElementById("stopBtn");
    const screenShareBtn = document.getElementById("screenShareBtn");

    if (startBtn && stopBtn && screenShareBtn) {
      if (this.isPlaying) {
        // Visualizer is running
        startBtn.disabled = true;
        screenShareBtn.disabled = true;
        stopBtn.disabled = false;
        stopBtn.hidden = false;

        // Update button text to show current state
        startBtn.textContent = "🎤 Visualizer Active";
        stopBtn.textContent = "⏸ Pause";
        stopBtn.setAttribute("aria-label", "Pause visualizer");
      } else {
        // Visualizer is stopped
        startBtn.disabled = false;
        screenShareBtn.disabled = false;
        stopBtn.disabled = true;
        stopBtn.hidden = true;

        // Reset button text to default
        startBtn.textContent = "🎤 Start Microphone";
        stopBtn.textContent = "⏸ Pause";
        stopBtn.setAttribute("aria-label", "Pause visualizer");
      }
    }
  }
}

// Initialize the visualizer when the page loads
document.addEventListener("DOMContentLoaded", () => {
  new AudioVisualizer();
});
