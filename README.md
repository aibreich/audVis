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
  - **Lyrics**: words appear as they are sung in a 3D space. Stressed words are larger and pull the camera in, strong lines change its angle, and rhymes share a color in rap
  - **Sphere**, **Galaxy**, **Knot** (WebGL): a globe, a spiral disc and a knotted rope, each made of thousands of points that the spectrum pushes outward
  - **Rain Drops** (`frequency3x`), **Frequency Bars** (`frequency4x`), **Frequency 2x**
  - **Circular** (ring with echoes), **Circles** (64 dots with trails)
  - **Audio Geometry** (mirrored 3D point thread), **Painter** (3D graph of spectral peaks)
- **Controls** (hidden while music plays; move the mouse or tap)
  - **Sensitivity**, **Hue**, **Fullscreen**, **Pause**, **Reset settings**
  - **Screen**: *OLED* (default) uses pure black, fully saturated colors, and Display-P3 wide color where the screen supports it. *Standard* is softer
  - Lyrics mode adds **Highlight rhymes** (in rap, always, never) and **Lyrics timing**
  - Keys: `←` `→` change mode, `F` fullscreen, `D` performance readout
- **Preferences persistence** using `localStorage` (mode and all settings)
- **Mobile-friendly layout** + touch optimizations

## Pages

- **`index.html`**: the visualizer.
- **`demo.html`**: a short guide.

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

## Lyrics mode

Two sources, chosen automatically:

- **Synced lyrics** (extension only): the extension reads the song title, artist, album and position from the music tab and combines what free libraries know: [Better Lyrics](https://better-lyrics.boidu.dev/) leads, QQ Music (served by Better Lyrics) adds word times and [LRCLIB](https://lrclib.net) checks the words and the clock. [Karalyr](https://karalyr.com) is asked when those have no word times. Lines without word times appear whole as they start. (LRCLIB has word times for some songs, but they are computed and drift in sung parts, so they are ignored.) Each request contains the title, artist, album and length. QQ Music often mishears words, so when another library has the song, QQ Music only supplies the word times. Where its lines start unevenly, each line is moved to where the other library has it. If a library's file is seconds off from start to end (made for another release), and two others agree on that, the whole song is moved. Words that a library blanks out (`****`) are filled in from the others. The status line names every library that contributed and the kind of timing.
- **Speech recognition** (microphone, shared tabs, and songs LRCLIB doesn't have): the browser's own `SpeechRecognition`. Most browsers send the audio to their servers for this. It is built for talking, so it misses many sung words. A shared tab can only be transcribed in recent Chrome and Edge; elsewhere the browser listens to the microphone.

Neither runs unless Lyrics mode is open. If words run early or late, adjust **Lyrics timing**.

Rhymes are matched by sound, using a pronunciation list in `lyrics/rhyme-data.js` (English). A song counts as rap when it has many syllables per second.

## Project Structure

```text
audVis/
├─ index.html            # Main app shell (controls + canvas)
├─ audio-engine.js       # Audio capture + analysis (no drawing)
├─ script.js             # Render loop, 2D modes, UI
├─ scenes.js             # WebGL modes: Sphere, Galaxy, Knot
├─ lyrics/
│  ├─ source.js          # lyrics lookup and parsing, speech recognition
│  ├─ timing.js          # combines the words of one library with the times of another
│  ├─ feed.js            # Picks a source and follows the song position
│  ├─ stage.js           # Poster layout, camera and drawing
│  ├─ rhymes.js          # Rhyme matching
│  └─ rhyme-data.js      # Pronunciations (generated)
├─ fonts/                # Archivo (SIL Open Font License)
├─ styles.css            # Page and help page styles
├─ manifest.json         # Makes this folder loadable as a Chrome / Edge extension
├─ extension/            # Extension background script + icons
├─ demo.html             # Static usage/demo page (no app logic)
└─ README.md             # Project documentation
```

## Architecture

- **UI (HTML/CSS)**
  - Controls in `index.html` are bound in `AudioVisualizer.setupEventListeners()`. The mode list comes from `MODES` in `script.js`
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
  - `startVisualization()` runs `requestAnimationFrame` at up to 60 fps (`targetFPS`)
  - Audio is analysed on every display frame. Smoothing and new particles run on a 30 Hz tick, so their pace doesn't depend on the screen; `draw()` dispatches to the current mode

## Adding a mode

Add it to `MODES` in `script.js`, then add a `drawX()` method and a case in `AudioVisualizer.draw()`. Get colors from `this.palette`, so the Screen setting applies, and sizes from `this.view`.

## Contributing

- Fork the repo
- Create a feature branch
- Keep changes dependency-free (vanilla HTML/CSS/JS)
- Open a PR with a short summary and screenshots/video if visuals changed

## License

**TBD.** Add a `LICENSE` file (MIT/Apache-2.0/etc.) and update this section accordingly.
