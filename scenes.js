/**
 * The 3D modes, drawn with WebGL onto a hidden canvas that the visualizer then
 * copies to the screen. Each is one object made of thousands of points, and all
 * read the same small texture: the spectrum of the last few seconds, one row
 * per moment.
 *
 *   sphere - a globe pushed outward by the sound
 *   galaxy - a spiral disc: bass is the core, treble the rim
 *   knot   - a rope tied into a three-leaf knot that swells with the sound
 */
class Scenes {
  static NAMES = ["sphere", "galaxy", "knot"];
  static BANDS = 128;
  static ROWS = 160;
  /** Seconds of music visible at once. */
  static SPAN = 5;
  static POINTS = { sphere: 26000, galaxy: 42000, knot: 42000 };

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
    }
    vec2 turn(vec2 p, float a) {
      return mat2(cos(a), sin(a), -sin(a), cos(a)) * p;
    }
    // Keeps the object whole on wide and tall screens
    vec2 fit() {
      return aspect > 1.0 ? vec2(1.0 / aspect, 1.0) : vec2(1.0, aspect);
    }`;

  /** A round, soft point; every mode's points are drawn this way. */
  static POINT = `
    in vec3 vColor;
    in float vShine;
    out vec4 color;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      float ink = smoothstep(1.0, 0.35, d) * vShine;
      if (ink < 0.03) discard;
      vec3 c = mix(vColor, vec3(1.0), 0.25 * smoothstep(0.8, 1.0, vShine));
      color = vec4(c * ink, ink);
    }`;

  /** Where the rope's surface is: s 0..1 along it, round 0..1 around it. */
  static ROPE = `
    vec3 middle(float s) {
      float t = s * 6.28319;
      float out3 = 1.0 + 0.44 * cos(3.0 * t);
      return vec3(out3 * cos(2.0 * t), out3 * sin(2.0 * t), 0.5 * sin(3.0 * t));
    }
    vec3 rope(float s, float round, float skin, out float band, out float l,
              out vec3 normal) {
      float t = s * 6.28319;
      // Each leaf runs from bass at its tip to treble where the leaves cross
      band = pow(abs(fract(s * 3.0 + 0.5) * 2.0 - 1.0), 0.9);
      float side = abs(round * 2.0 - 1.0);
      l = level(band, side * 0.16);
      vec3 along = normalize(middle(s + 0.001) - middle(s - 0.001));
      vec3 up = vec3(cos(3.0 * t) * cos(2.0 * t), cos(3.0 * t) * sin(2.0 * t), sin(3.0 * t));
      up = normalize(up - along * dot(up, along));
      vec3 beside = cross(along, up);
      float a = round * 6.28319;
      normal = up * cos(a) + beside * sin(a);
      float swell = 0.012 * sin(t * 5.0 + time * 0.6);
      float thick = 0.17 + swell + pow(l, 1.5) * 0.2 + bass * 0.02 + beat * 0.006;
      vec3 p = middle(s) + normal * thick * skin;

      float spin = time * 0.13;
      float tilt = 0.5 * sin(time * 0.17);
      float lean = 0.45 * sin(time * 0.13 + 1.0);
      p.xy = turn(p.xy, spin); normal.xy = turn(normal.xy, spin);
      p.yz = turn(p.yz, tilt); normal.yz = turn(normal.yz, tilt);
      p.xz = turn(p.xz, lean); normal.xz = turn(normal.xz, lean);
      return p;
    }
    vec4 place(vec3 p) {
      float depth = 4.2 + p.z;
      return vec4(p.xy * 2.05 * fit(), (depth - 2.0) / 4.5 * depth * 2.0 - depth, depth);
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
    this._galaxy = this._program(
      `
      in float at;
      uniform float count, pointSize;
      out vec3 vColor;
      out float vShine;
      float chance(float n) {
        return fract(sin(mod(at, 4099.0) * 12.9898 + n * 78.233 + floor(at / 4099.0)) * 43758.5453);
      }
      void main() {
        float a = chance(1.0), b = chance(2.0), c = chance(3.0), d = chance(4.0);
        float far = pow((at + 0.5) / count, 0.62); // 0 core .. 1 rim
        bool core = a < 0.10;
        if (core) far *= 0.22;

        // Three arms, dense in the middle of each and thin between them
        float off = (b - 0.5) * 2.0;
        off = sign(off) * pow(abs(off), 2.6) * 1.05;
        float around = floor(c * 3.0) * 2.0944 + off - 3.1 * log(far + 0.12);
        float band = far;
        // The past trails behind each arm
        float l = level(band, abs(off) * 0.2);
        // Every bass note travels from the core to the rim
        float wave = level(0.03, 0.02 + far * 0.34) * (1.0 - 0.55 * far);

        float r = 0.05 + far * 1.28;
        float puff = (d - 0.5) * 2.0;
        float thick = 0.03 + 0.12 * exp(-far * far * 14.0);
        float high = puff * (thick + pow(l, 1.5) * 0.27 + wave * 0.05);
        high += 0.05 * sin(around * 2.0 + time * 0.4) * far;
        vec3 p = vec3(cos(around) * r, high, sin(around) * r);
        if (core) {
          float up = c * 2.0 - 1.0;
          float ring = sqrt(1.0 - up * up);
          p = vec3(cos(b * 6.28319) * ring, up * 0.8, sin(b * 6.28319) * ring) *
              pow(d, 0.7) * (0.19 + 0.10 * bass + 0.02 * beat);
        }

        p.xz = turn(p.xz, -time * 0.10);
        p.yz = turn(p.yz, -0.72 + sin(time * 0.10) * 0.16);
        p.xy = turn(p.xy, 0.22 + sin(time * 0.07) * 0.10);
        float depth = 3.1 + p.z;
        gl_Position = vec4(p.xy * 2.1 * fit(), 0.0, depth);
        float front = smoothstep(4.6, 2.0, depth);
        // A few stars are much bigger than the rest
        float big = 0.8 + 1.5 * pow(chance(5.0), 9.0);
        gl_PointSize = pointSize * big * (0.75 + 1.1 * l) * (3.1 / depth);
        vColor = pure(hue + band * 290.0 + l * 40.0);
        vShine = (0.24 + 1.2 * l + 0.35 * wave) * mix(0.4, 1.0, front);
        vShine *= core ? 0.45 + 0.5 * bass : mix(1.0, 0.45, abs(off) / 1.05);
      }`,
      Scenes.POINT,
    );

    // The rope's points, and the same rope as a solid that hides what is behind
    this._knot = this._program(
      `
      in float at;
      uniform float count, pointSize;
      out vec3 vColor;
      out float vShine;
      ${Scenes.ROPE}
      void main() {
        float s = (at + 0.5) / count;
        float band, l;
        vec3 normal;
        vec3 p = rope(s, fract(at * 0.6180340), 1.0, band, l, normal);
        gl_Position = place(p);
        float facing = smoothstep(-0.2, 0.9, -normal.z);
        float front = smoothstep(5.4, 3.0, gl_Position.w);
        gl_PointSize = pointSize * (0.7 + 1.2 * l) * (4.2 / gl_Position.w);
        vColor = pure(hue + band * 290.0 + l * 40.0);
        vShine = (0.34 + 1.2 * l) * mix(0.25, 1.0, facing) * mix(0.3, 1.0, front);
      }`,
      Scenes.POINT,
    );
    this._solid = this._program(
      `
      in vec2 at;
      ${Scenes.ROPE}
      void main() {
        float band, l;
        vec3 normal;
        gl_Position = place(rope(at.x, at.y, 0.9, band, l, normal));
      }`,
      `
      out vec4 color;
      void main() { color = vec4(0.0); }`,
    );

    this._globe = this._program(
      `
      in float at;
      uniform float count, pointSize;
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
        p.xz = turn(p.xz, a);
        p.yz = turn(p.yz, b);
        float depth = 3.1 + p.z;
        gl_Position = vec4(p.xy * 1.95 * fit(), 0.0, depth);
        float front = smoothstep(4.1, 2.1, depth);
        gl_PointSize = pointSize * (0.7 + 1.5 * l) * (3.1 / depth);
        vColor = pure(hue + band * 290.0 + l * 40.0);
        vShine = (0.26 + 1.1 * l) * mix(0.15, 1.0, front);
      }`,
      Scenes.POINT,
    );

    // A grid that the vertex shader wraps into the rope
    const across = 480;
    const deep = 20;
    const corners = [];
    for (let y = 0; y <= deep; y++) {
      for (let x = 0; x <= across; x++) corners.push(x / across, y / deep);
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
    this._dots = this._shape(Float32Array.from({ length: Math.max(...Object.values(Scenes.POINTS)) }, (_, i) => i), 1);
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

    gl.viewport(0, 0, look.width, look.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (name === "knot") {
      // Only fills in the depth, so the rope's near side hides its far side
      this._use(this._solid, look, sound, timeMs);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.colorMask(false, false, false, false);
      gl.bindVertexArray(this._sheet.vao);
      gl.drawElements(gl.TRIANGLES, this._sheet.count, gl.UNSIGNED_INT, 0);
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
    } else {
      gl.disable(gl.DEPTH_TEST);
    }

    const parts = { sphere: this._globe, galaxy: this._galaxy, knot: this._knot };
    const set = this._use(parts[name], look, sound, timeMs);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const count = Scenes.POINTS[name];
    set("count", count);
    set("pointSize", Math.max(1.6, Math.min(look.width, look.height) / 260));
    gl.bindVertexArray(this._dots.vao);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  /** Switches to a program and gives it the values they all share. */
  _use({ program, place }, look, sound, timeMs) {
    const gl = this.gl;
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
    return set;
  }
}
