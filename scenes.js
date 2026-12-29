/**
 * The 3D modes, drawn with WebGL onto a hidden canvas that the visualizer then
 * copies to the screen. All three read the same small texture: the spectrum of
 * the last few seconds, one row per moment.
 *
 *   terrain - the spectrum rolls toward the horizon as a mountain range
 *   tunnel  - the same landscape, wrapped into a tube you fly through
 *   sphere  - a globe of points pushed outward by the sound
 */
class Scenes {
  static NAMES = ["terrain", "tunnel", "sphere"];
  static BANDS = 128;
  static ROWS = 160;
  /** Seconds of music visible at once. */
  static SPAN = 5;
  static POINTS = 26000;

  static HELPERS = `#version 300 es
    precision highp float;
    uniform sampler2D history;
    uniform float newest, slide, hue, time, vivid, aspect, energy, bass, beat;
    const float BANDS = ${Scenes.BANDS}.0;
    const float ROWS = ${Scenes.ROWS}.0;

    // band 0..1 low to high; age 0..1 now to oldest
    float level(float band, float age) {
      float row = newest - age * (ROWS - 2.0) - slide;
      return texture(history, vec2((band * (BANDS - 1.0) + 0.5) / BANDS,
                                   (row + 0.5) / ROWS)).r;
    }
    vec3 pure(float degrees) {
      vec3 k = mod(degrees / 60.0 + vec3(0.0, 4.0, 2.0), 6.0);
      vec3 c = clamp(abs(k - 3.0) - 1.0, 0.0, 1.0);
      return mix(vec3(dot(c, vec3(0.333))), c, mix(0.8, 1.0, vivid));
    }`;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.gl = this.canvas.getContext("webgl2", {
      antialias: true,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
    });
    this._data = new Float32Array(Scenes.BANDS * Scenes.ROWS);
    this._bytes = new Uint8Array(Scenes.BANDS * Scenes.ROWS);
    this._row = 0;
    this._slide = 0;
    if (!this.gl) return;
    this._build();
    this.canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    this.canvas.addEventListener("webglcontextrestored", () => this._build());
  }

  get supported() {
    return !!this.gl;
  }

  _program(vertex, fragment) {
    const gl = this.gl;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, Scenes.HELPERS + source);
      gl.compileShader(shader);
      if (
        !gl.getShaderParameter(shader, gl.COMPILE_STATUS) &&
        !gl.isContextLost()
      ) {
        throw new Error(gl.getShaderInfoLog(shader));
      }
      gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, "at");
    gl.linkProgram(program);
    const places = {};
    const place = (name) =>
      (places[name] ??= gl.getUniformLocation(program, name));
    return { program, place };
  }

  _build() {
    const gl = this.gl;
    this._surface = this._program(
      `
      in vec2 at; // x -1..1 across, y 0..1 into the distance
      uniform float tube;
      out float vBand, vAge, vLevel;
      out vec2 vGrid;
      void main() {
        float age = at.y;
        float band = abs(at.x);
        // The bottom few bands sit in the middle, treble at the sides
        float l = level(band, age);
        vBand = band; vAge = age; vLevel = l; vGrid = at;
        vec3 p;
        if (tube > 0.5) {
          // Low notes on the floor, high notes overhead
          float turn = at.x * 3.14159 + sin(time * 0.11) * 0.5 + age * 0.9;
          float radius = 1.25 - l * 0.62;
          float depth = age * 13.0;
          p = vec3(sin(turn) * radius, -cos(turn) * radius, depth + 0.35);
          p.x += sin(depth * 0.28 + time * 0.23) * 0.055 * depth;
          p.y += cos(depth * 0.23 + time * 0.19) * 0.04 * depth;
          float roll = sin(time * 0.13) * 0.12;
          p.xy = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * p.xy;
        } else {
          float sway = sin(time * 0.09) * 0.16;
          float height = pow(l, 1.2) * (1.1 + 0.5 * (1.0 - band));
          p = vec3(at.x * 4.4, height * 1.3 * smoothstep(-0.03, 0.16, age) - 1.75,
                   age * 8.0 + 1.5);
          p.xz = mat2(cos(sway), sin(sway), -sin(sway), cos(sway)) *
                 (p.xz - vec2(0.0, 4.0)) + vec2(0.0, 4.0);
          float tilt = 0.3;
          p.yz = mat2(cos(tilt), sin(tilt), -sin(tilt), cos(tilt)) * p.yz;
          p.y += 0.45;
        }
        float lens = tube > 0.5 ? 0.95 : 1.25;
        vec2 fit = aspect > 1.0 ? vec2(1.0 / aspect, 1.0) : vec2(1.0, aspect);
        if (tube < 0.5) fit = vec2(1.0 / max(aspect, 0.75), 1.0);
        gl_Position = vec4(p.xy * lens * fit, p.z * 1.002 - 0.2, p.z);
        if (tube < 0.5) gl_Position.y += 0.34 * p.z; // horizon above the middle
      }`,
      `
      in float vBand, vAge, vLevel;
      in vec2 vGrid;
      uniform float tube, slideRows;
      out vec4 color;
      float line(float v, float width) {
        float w = fwidth(v);
        float d = abs(fract(v - 0.5) - 0.5);
        // Far away, lines would merge into a haze: fade them out instead
        return (1.0 - smoothstep(0.0, w * width, d)) * clamp(1.4 - w * 2.2, 0.0, 1.0);
      }
      void main() {
        // Rows travel with the music instead of standing still
        float rows = tube > 0.5 ? 44.0 : 64.0;
        float across = line(vGrid.y * rows + slideRows * rows, 1.9);
        float along = line(vGrid.x * (tube > 0.5 ? 24.0 : 28.0), 1.2);
        float loud = smoothstep(0.02, 0.85, vLevel);
        float ink = across * (0.38 + 1.3 * loud) + along * 0.5 * loud;
        ink += loud * loud * 0.22;
        float near = smoothstep(0.0, 0.05, vAge);
        float far = pow(1.0 - vAge, tube > 0.5 ? 0.9 : 1.1);
        ink *= near * far;
        vec3 c = pure(hue + vBand * 290.0 + loud * 25.0);
        c = mix(c, vec3(1.0), 0.35 * across * smoothstep(0.75, 1.0, vLevel));
        c *= ink;
        // Solid black where nothing shines, so ridges hide what is behind them
        color = vec4(max(c - 0.012 * vivid, 0.0), 1.0);
      }`,
    );

    this._globe = this._program(
      `
      in float at;
      uniform float count, dot;
      out vec3 vColor;
      out float vShine;
      void main() {
        // Evenly spread points: a Fibonacci spiral over the sphere
        float t = (at + 0.5) / count;
        float up = 1.0 - 2.0 * t;
        float around = at * 2.399963;
        float ring = sqrt(1.0 - up * up);
        vec3 n = vec3(cos(around) * ring, up, sin(around) * ring);

        // Bass at the equator, treble at the poles; the past ripples around
        float band = pow(abs(up), 0.85);
        float side = abs(atan(n.x, n.z)) / 3.14159;
        float l = level(band, side * 0.22);
        float swell = 0.055 * sin(n.x * 3.1 + time * 0.5) *
                      sin(n.y * 2.7 - time * 0.37) * sin(n.z * 3.3 + time * 0.43);
        float r = 0.80 + swell + pow(l, 1.5) * 0.45 + bass * 0.05 + beat * 0.015;
        vec3 p = n * r;

        float a = time * 0.16, b = 0.38 + sin(time * 0.11) * 0.18;
        p.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * p.xz;
        p.yz = mat2(cos(b), sin(b), -sin(b), cos(b)) * p.yz;
        float depth = 3.1 + p.z;
        vec2 fit = aspect > 1.0 ? vec2(1.0 / aspect, 1.0) : vec2(1.0, aspect);
        gl_Position = vec4(p.xy * 1.95 * fit, 0.0, depth);
        float front = smoothstep(4.1, 2.1, depth);
        gl_PointSize = dot * (0.7 + 1.5 * l) * (3.1 / depth);
        vColor = pure(hue + band * 290.0 + l * 40.0);
        vShine = (0.26 + 1.1 * l) * mix(0.15, 1.0, front);
      }`,
      `
      in vec3 vColor;
      in float vShine;
      out vec4 color;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float ink = smoothstep(1.0, 0.35, d) * vShine;
        if (ink < 0.03) discard;
        vec3 c = mix(vColor, vec3(1.0), 0.25 * smoothstep(0.8, 1.0, vShine));
        color = vec4(c * ink, ink);
      }`,
    );

    // A sheet of strips across the bands and back in time
    const across = Scenes.BANDS * 2;
    const deep = Scenes.ROWS * 2;
    const corners = [];
    for (let y = 0; y <= deep; y++) {
      for (let x = 0; x <= across; x++) {
        corners.push((x / across) * 2 - 1, y / deep);
      }
    }
    const index = [];
    for (let y = 0; y < deep; y++) {
      for (let x = 0; x < across; x++) {
        const i = y * (across + 1) + x;
        index.push(i, i + 1, i + across + 1, i + 1, i + across + 2, i + across + 1);
      }
    }
    this._sheet = this._shape(new Float32Array(corners), 2);
    this._sheet.count = index.length;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(index), gl.STATIC_DRAW);
    this._dots = this._shape(Float32Array.from({ length: Scenes.POINTS }, (_, i) => i), 1);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.R8, Scenes.BANDS, Scenes.ROWS, 0,
      gl.RED, gl.UNSIGNED_BYTE, this._bytes,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  }

  _shape(values, size) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, size, gl.FLOAT, false, 0, 0);
    return { vao };
  }

  clear() {
    this._bytes.fill(0);
    this._stale = true;
  }

  /** Adds the current spectrum (0..255 per band) to the history. */
  _remember(spectrum, sensitivity, dtMs) {
    const gl = this.gl;
    const { BANDS, ROWS, SPAN } = Scenes;
    const write = () => {
      const row = this._row * BANDS;
      for (let i = 0; i < BANDS; i++) {
        // A little blur across bands keeps ridges smooth instead of spiky
        const v =
          spectrum[i] * 0.5 +
          spectrum[Math.max(0, i - 1)] * 0.25 +
          spectrum[Math.min(BANDS - 1, i + 1)] * 0.25;
        this._bytes[row + i] = Math.min(255, v * sensitivity);
      }
      if (this._stale) return;
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, this._row, BANDS, 1,
        gl.RED, gl.UNSIGNED_BYTE, this._bytes, row,
      );
    };
    this._slide += (dtMs / 1000) * ((ROWS - 2) / SPAN);
    while (this._slide >= 1) {
      this._slide -= 1;
      this._row = (this._row + 1) % ROWS;
      this._passed = ((this._passed ?? 0) + 1) % (ROWS - 2);
      write();
    }
    write();
    if (this._stale) {
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, 0, BANDS, ROWS,
        gl.RED, gl.UNSIGNED_BYTE, this._bytes,
      );
      this._stale = false;
    }
  }

  /**
   * @param {string} name one of Scenes.NAMES
   * @param {object} look {width, height (device pixels), hue, oled, wide}
   * @param {object} sound {spectrum, sensitivity, energy, bass, beat}
   */
  draw(name, look, sound, timeMs, dtMs) {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    if (this.canvas.width !== look.width || this.canvas.height !== look.height) {
      this.canvas.width = look.width;
      this.canvas.height = look.height;
    }
    if ("drawingBufferColorSpace" in gl) {
      gl.drawingBufferColorSpace = look.wide ? "display-p3" : "srgb";
    }
    this._remember(sound.spectrum, sound.sensitivity, dtMs);

    const globe = name === "sphere";
    const { program, place } = globe ? this._globe : this._surface;
    gl.viewport(0, 0, look.width, look.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    const set = (key, value) => gl.uniform1f(place(key), value);
    set("newest", this._row);
    // Shown one row late, so rows glide in instead of popping
    set("slide", 1 - this._slide);
    set("hue", look.hue);
    set("time", (timeMs / 1000) % 10000);
    set("vivid", look.oled ? 1 : 0);
    set("aspect", look.width / look.height);
    set("energy", sound.energy);
    set("bass", sound.bass);
    set("beat", sound.beat);

    if (globe) {
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      set("count", Scenes.POINTS);
      set("dot", Math.max(1.6, Math.min(look.width, look.height) / 260));
      gl.bindVertexArray(this._dots.vao);
      gl.drawArrays(gl.POINTS, 0, Scenes.POINTS);
    } else {
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      set("tube", name === "tunnel" ? 1 : 0);
      set("slideRows", -((this._passed ?? 0) + this._slide) / (Scenes.ROWS - 2));
      gl.bindVertexArray(this._sheet.vao);
      gl.drawElements(gl.TRIANGLES, this._sheet.count, gl.UNSIGNED_INT, 0);
    }
    gl.bindVertexArray(null);
  }
}
