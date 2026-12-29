# AudVis 🎧✨

A lightweight, real-time audio visualizer inspired by classic Xbox‑era visuals. Built with **Web Audio API + HTML5 Canvas**, no bundler, no dependencies.

## Features

- **Real-time audio visualization** with a dual-resolution FFT, octave-spaced bands, auto-gain and tempo tracking
- **Audio input modes**
  - **Microphone** (`getUserMedia`, with voice-call processing turned off)
  - **Tab / system audio (desktop)** (`getDisplayMedia`). Chrome and Edge only: tab audio everywhere, full system audio on Windows and ChromeOS
  - **Chrome / Edge extension (desktop)**: listens to a music tab or installed app window with no sharing prompt or "Sharing..." bar
  - **Mobile**: microphone only. Mobile browsers don't let a page capture other apps' audio
- **Visualization modes**
  - **Circular**
  - **Frequency 2x** (mirrored bars from bottom)
  - **Rain Drops** (`frequency3x`, mirrored bars from top + raindrop overlay)
  - **Frequency Bars** (`frequency4x`, 4-quadrant center-out)
  - **Circles** (up to 64 points + trail)
  - **Audio Geometry** (FFT-driven 3D-style point ring with links)
  - **Painter** (3D graph of spectral peaks)
- **Controls**
  - **Sensitivity** slider
  - **Hue** (global palette rotation)
  - **Screen**: *OLED* (default) uses pure black, fully saturated colors, and Display-P3 wide color where the screen supports it. *Standard* is the softer original look
  - **Fullscreen mode** with auto-hiding UI (mouse move / click shows controls)
  - **Pause/Stop** (stops animation + tears down streams)
  - **Reset preferences**
- **Preferences persistence** using `localStorage` (mode, sensitivity, hue, screen)
- **Mobile-friendly layout** + touch optimizations

## Demo

- **`index.html`**: the actual visualizer app (canvas + controls).
- **`demo.html`**: a static “how to use” page. Note: it may mention features that are not currently wired into `index.html` (see **Roadmap**).

## Installation

This is a static project. No build step.

- **Option A (recommended)**: run a local static server (avoids browser permission quirks).

```bash
npx serve .
```

- **Option B**: open `index.html` directly in a browser (works in many browsers, but permissions can be stricter depending on browser settings).

## Chrome / Edge extension

Visualizes a tab, or an installed web app such as YouTube Music, without the sharing prompt and bar. Needs desktop Chrome or Edge 116 or newer.

**Install**

1. Get this project onto your computer (`git pull`, or download the ZIP and unzip it).
2. Open `chrome://extensions` (`edge://extensions` in Edge) and turn on **Developer mode**.
3. Click **Load unpacked** and choose this project's folder, the one with `manifest.json` in it.

An installed app only sees extensions from the browser and profile it was installed from. Don't move or delete the folder afterwards.

**Use**

1. Play music in the YouTube Music app or tab.
2. In that window, click the puzzle-piece icon and then **Audio Visualizer**, or press **Alt+Shift+V** (Option+Shift+V on a Mac).

The visualizer opens in its own window. **Pause** and closing the window stop the visuals, not the music. To switch to another tab, do step 2 there. For true fullscreen, click ⛶ and press **F11** (Ctrl+Cmd+F on a Mac). The shortcut can be changed at `chrome://extensions/shortcuts`.

**After a code change**: click the reload arrow on the extension's card, close the visualizer, then open it again.

## Usage

- **Start microphone**
  - Open `index.html`
  - Click **Start Microphone**
  - Approve permission prompt
- **Visualize system/screen audio (desktop)**
  - Click **Share Screen / System Audio**
  - Select a tab/window/screen
  - If the picker offers it, enable **Share audio**
- **Switch modes**
  - Use **Visualization Type** dropdown
- **Tune visuals**
  - Increase **Sensitivity** for stronger response
  - Adjust **Hue** to rotate the color palette
- **Fullscreen**
  - Click the fullscreen button (⛶)
  - Move mouse / click to reveal controls; press **Esc** to exit

## Project Structure

```text
audVis/
├─ index.html            # Main app shell (controls + canvas)
├─ audio-engine.js       # Audio capture + analysis (no drawing)
├─ script.js             # Render loop, all visual modes, UI
├─ styles.css            # Material-inspired dark UI + fullscreen overlay behavior
├─ manifest.json         # Makes this folder loadable as a Chrome / Edge extension
├─ extension/            # Extension background script + icons
├─ demo.html             # Static usage/demo page (no app logic)
└─ README.md             # Project documentation
```

## Architecture

- **UI (HTML/CSS)**
  - Controls in `index.html` are bound in `AudioVisualizer.setupEventListeners()`
  - Fullscreen mode is a **CSS-driven layout** (`.fullscreen-mode`, `.show-ui`) with JS controlling visibility timing
- **Audio input** (`AudioCapture` in `audio-engine.js`)
  - `openMicrophone()` and `openSystemAudio()` return a stream; `AudioVisualizer.startAudio()` handles both the same way
  - `openExtensionTab()` is the extension's source. Browsers mute a tab while it is captured this way, so the engine plays the sound on (`playThrough`)
  - A share without an audio track is rejected with a message instead of running silently
- **Processing** (`AudioEngine` in `audio-engine.js`)
  - Two FFTs run together: a long one (~85 ms) separates bass notes, a short one (~21 ms) keeps treble hits tight
  - 128 bands from 30 Hz to 16 kHz, spaced by octave above ~200 Hz, measured in dB with a small treble lift
  - Auto-gain follows the loudest band, so quiet and loud sources both fill the canvas; silence stays flat
  - Smoothing is set in milliseconds, so motion doesn't depend on frame rate
  - Outputs: `spectrum`, `smoothSpectrum` (0..255 per band), `bands` (low/mid/high), `beat` (beats, BPM)
  - `StyleEngine` (in `script.js`) turns bands and beats into a smooth **behavior profile**
  - Tuning values (`rangeDb`, `attackMs`, `releaseMs`, `tiltDbPerOctave`, ...) are at the top of `AudioEngine`
- **Render loop**
  - `startVisualization()` runs `requestAnimationFrame` with an explicit **FPS throttle** (`targetFPS = 45`)
  - Audio is analysed on every display frame; drawn frames then update style → `draw()` dispatches to the current mode renderer

## Feature Inventory (audit)

- ✅ **Completed**
  - Microphone input
  - Desktop screen share with audio (when browser supports audio sharing)
  - 7 visualization modes listed in the UI
  - Fullscreen mode with auto-hide controls
  - Preference save/load/reset (mode, sensitivity, hue, screen)
  - Performance-minded rendering (buffer reuse, FPS throttle)

- ⚠️ **In-progress / partially implemented**
  - `demo.html` is maintained alongside `index.html`; if a mode is missing from either, treat that as a bug.

- ❌ **Planned / scaffolded but not integrated**
  - **Audio file upload**: no UI control and no implementation path in `script.js` currently.
  - **Preferences import/export UI**: `exportPreferences()` / `importPreferences()` exist in `script.js`, but no UI elements call them.

## Performance Notes

- **Known hotspots**
  - **Bars + raindrops**: raindrop timers per bar + per-frame updates can add overhead on low-end devices.
  - **Multiple global event listeners**: fullscreen handlers add listeners on enter; cleanup happens on stop.
- **Current mitigations in code**
  - `targetFPS = 45` throttling
  - Typed arrays + buffer reuse (no per-frame allocations in hot paths)
  - Hard caps (e.g., circles limited to 64)
- **Suggested next optimizations**
  - Consider devicePixelRatio-aware canvas scaling with a capped DPR (reduces fill-rate cost on high-DPI)
  - Ensure fullscreen event listeners are removed on exit (currently cleaned up on `stopVisualizer()`, but not on `exitFullscreen()` alone)

## Roadmap

- **UI improvements**
  - Tighten `demo.html` to reflect the live feature set
  - Optional: formalize the Material-inspired dark theme (tokens already exist in `styles.css`)
- **Performance**
  - Adaptive quality mode (auto-tune FPS / particle count based on frame time)
- **More visual modes**
  - Add new `drawX()` method + dropdown option + switch case in `AudioVisualizer.draw()`

## Contributing

- Fork the repo
- Create a feature branch
- Keep changes dependency-free (vanilla HTML/CSS/JS)
- Open a PR with a short summary and screenshots/video if visuals changed

## License

**TBD.** Add a `LICENSE` file (MIT/Apache-2.0/etc.) and update this section accordingly.
