/**
 * Everything drawn with WebGL, on a canvas of its own that lies over the 2D one.
 * It is shown as it is: copying it to the 2D canvas first made every frame wait
 * for the graphics card.
 *
 * Each 3D mode is one object made of thousands of points, and all read the same
 * small texture: the spectrum of the last few seconds, one row per moment.
 *
 *   sphere - a globe pushed outward by the sound
 *   spikes - magnetic liquid: every pitch has its own spike, bass in the middle,
 *            and each hit throws a drop off its tip
 *   knot   - a rope tied into a three-leaf knot that swells with the sound
 *
 * drawShapes() is for flat modes with too many lines and dots to draw one by one.
 */
class Scenes {
  static NAMES = ["sphere", "spikes", "knot"];
  static BANDS = 128;
  static ROWS = 160;
  /** Seconds of music visible at once. */
  static SPAN = 5;
  /** Rings of spikes around the middle one: 1 + 6 + 12 + 18. */
  static RINGS = 3;
  static SPIKES = 37;
  static POINTS = { sphere: 26000, spikes: 48000, knot: 42000 };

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

  /** Numbers per shape: x1, y1, x2, y2, half width, corner radius, r, g, b, a. */
  static SHAPE = 10;
  /** A line, or a dot when both ends are rounded; edges fade over one pixel. */
  static SHAPES = [
    `#version 300 es
    in vec4 ends;
    in vec2 size;
    in vec4 ink;
    uniform vec2 view;
    uniform float zoom, mirror, pixel, strength;
    out vec2 spot;
    flat out vec2 reach;
    flat out float corner;
    flat out vec4 vInk;
    void main() {
      vec2 way = ends.zw - ends.xy;
      float len = length(way);
      way = len > 0.0 ? way / len : vec2(1.0, 0.0);
      reach = vec2(len * 0.5, size.x) / pixel;
      corner = size.y / pixel;
      spot = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * (reach + 1.0);
      vec2 p = (ends.xy + ends.zw) * 0.5 +
               (way * spot.x + vec2(-way.y, way.x) * spot.y) * pixel;
      p = (p / view * 2.0 - 1.0) * zoom;
      gl_Position = vec4(p.x * mirror, -p.y, 0.0, 1.0);
      float alpha = ink.a * strength;
      vInk = vec4(ink.rgb * alpha, alpha);
    }`,
    `#version 300 es
    precision highp float;
    in vec2 spot;
    flat in vec2 reach;
    flat in float corner;
    flat in vec4 vInk;
    out vec4 color;
    void main() {
      vec2 d = abs(spot) - reach + corner;
      float outside = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - corner;
      color = vInk * clamp(0.5 - outside, 0.0, 1.0);
    }`,
  ];

  /** For solids that only fill in the depth. */
  static NOTHING = `
    out vec4 color;
    void main() { color = vec4(0.0); }`;

  /** The magnetic liquid: a low dome with a cone pulled up at every spike. */
  static MAGNET = `
    const int SPIKES = ${Scenes.SPIKES};
    const float GAP = 0.37;   // between neighbours
    const float REACH = 0.225; // foot of a spike
    // height, seconds since its drop left, speed it left with, height then
    uniform vec4 spikes[SPIKES];
    uniform vec2 homes[SPIKES];
    uniform float bands[SPIKES];
    vec2 home(int i) { return homes[i] * GAP; }
    float dome(vec2 q) { return 0.16 * (1.0 - dot(q, q) / 1.7); }
    vec3 skin(int i, float away, float around, out vec3 normal) {
      vec2 way = vec2(cos(around), sin(around));
      vec2 q = home(i) + way * away;
      float tip = 1.0 - away / REACH;
      // Concave sides and a rounded point, as a magnet pulls them
      float cone = pow(tip, 1.7);
      float high = spikes[i].x * 0.78;
      float slope = high * 1.7 * pow(tip, 0.7) / REACH;
      normal = normalize(vec3(way.x * slope, 1.0, way.y * slope));
      return vec3(q.x, dome(q) + high * cone, q.y);
    }
    vec3 view(vec3 p) {
      p.xz = turn(p.xz, time * 0.06);
      p.yz = turn(p.yz, -0.62 + 0.10 * sin(time * 0.13));
      return p;
    }
    vec4 place(vec3 p) {
      p.y -= 0.13;
      float depth = 3.3 + p.z;
      return vec4(p.xy * 2.25 * fit(), (depth - 1.5) / 4.0 * depth * 2.0 - depth, depth);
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

  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = this.canvas.getContext("webgl2", {
      // The points already have soft edges; smoothing them again is slow
      antialias: false,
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
      gl.shaderSource(
        shader, source.startsWith("#version") ? source : Scenes.HELPERS + source,
      );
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
    this._spikes = this._program(
      `
      in float at;
      uniform float count, pointSize;
      out vec3 vColor;
      out float vShine;
      ${Scenes.MAGNET}
      float chance(float n) {
        return fract(sin(mod(at, 4099.0) * 12.9898 + n * 78.233 + floor(at / 4099.0)) * 43758.5453);
      }
      void main() {
        int own = int(mod(at, float(SPIKES)));
        vec4 it = spikes[own];
        float band = bands[own];
        float around = chance(1.0) * 6.28319;
        bool flying = chance(2.0) < 0.16;
        vec3 p, normal;
        float shine, wet = 0.0, size = 1.05 + 1.4 * pow(chance(3.0), 9.0);
        if (flying) {
          // A round drop, thrown by the last hit and pulled back down
          float up = chance(4.0) * 2.0 - 1.0;
          float ring = sqrt(1.0 - up * up);
          normal = vec3(cos(around) * ring, up, sin(around) * ring);
          float t = it.y;
          float high = it.z * t - 1.9 * t * t;
          float big = (0.034 + 0.034 * it.w) * smoothstep(0.0, 0.08, t);
          p = vec3(home(own).x, it.w * 0.78 + high, home(own).y) + normal * big;
          shine = high > -0.1 ? 0.75 : 0.0;
        } else {
          // More dots near the tip, where the spike is steep
          float away = pow(chance(4.0), 1.35) * REACH;
          p = skin(own, away, around, normal);
          float tip = 1.0 - away / REACH;
          shine = 0.36 + (0.35 + 1.0 * tip) * it.x;
          size *= 0.85 + 0.6 * it.x * tip;
        }
        normal = view(normal);
        wet = pow(max(dot(normal, normalize(vec3(-0.45, 0.75, -0.6))), 0.0), 14.0);
        gl_Position = place(view(p));
        gl_PointSize = pointSize * size * (3.3 / gl_Position.w);
        vColor = mix(pure(hue + band * 290.0 + it.x * 40.0), vec3(1.0), 0.45 * wet * it.x);
        vShine = shine * mix(0.35, 1.0, smoothstep(-0.3, 0.6, -normal.z))
               * mix(0.45, 1.0, smoothstep(4.6, 2.2, gl_Position.w)) + 0.5 * wet * it.x;
      }`,
      Scenes.POINT,
    );
    this._magnet = this._program(
      `
      in vec2 at;
      ${Scenes.MAGNET}
      void main() {
        vec3 normal;
        int own = gl_InstanceID;
        vec3 p = skin(own, at.y * at.y * REACH, at.x * 6.28319, normal);
        gl_Position = place(view(p - vec3(0.0, 0.02, 0.0)));
      }`,
      Scenes.NOTHING,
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
      Scenes.NOTHING,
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

    this._flat = this._program(...Scenes.SHAPES);
    const shapes = gl.createVertexArray();
    gl.bindVertexArray(shapes);
    this._shapes = { vao: shapes, buffer: gl.createBuffer(), room: 0 };
    gl.bindBuffer(gl.ARRAY_BUFFER, this._shapes.buffer);
    let offset = 0;
    for (const [name, size] of [["ends", 4], ["size", 2], ["ink", 4]]) {
      const at = gl.getAttribLocation(this._flat.program, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, Scenes.SHAPE * 4, offset * 4);
      gl.vertexAttribDivisor(at, 1);
      offset += size;
    }

    // Grids that the vertex shaders wrap into the rope and into one spike
    this._sheet = this._grid(480, 20);
    this._cone = this._grid(18, 10);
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

  _grid(across, deep) {
    const gl = this.gl;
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
    const { vao } = this._shape(new Float32Array(corners), 2);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(index), gl.STATIC_DRAW);
    return { vao, count: index.length };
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
    this._heights = null;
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
    this._clearFrame(look);
    this._remember(sound.spectrum, sound.sensitivity, dtMs);
    if (name === "spikes") this._raiseSpikes(sound, dtMs);
    const solid = { spikes: this._magnet, knot: this._solid }[name];
    if (solid) {
      // Only fills in the depth, so the near side hides the far side
      this._use(solid, look, sound, timeMs);
      if (name === "spikes") this._placeSpikes(solid);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.colorMask(false, false, false, false);
      const { vao, count } = name === "spikes" ? this._cone : this._sheet;
      gl.bindVertexArray(vao);
      gl.drawElementsInstanced(
        gl.TRIANGLES, count, gl.UNSIGNED_INT, 0, name === "spikes" ? Scenes.SPIKES : 1,
      );
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
    } else {
      gl.disable(gl.DEPTH_TEST);
    }

    const parts = { sphere: this._globe, spikes: this._spikes, knot: this._knot };
    const set = this._use(parts[name], look, sound, timeMs);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (name === "spikes") this._placeSpikes(this._spikes);
    const count = Scenes.POINTS[name];
    set("count", count);
    set("pointSize", Math.max(1.6, Math.min(look.width, look.height) / 260));
    gl.bindVertexArray(this._dots.vao);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  /**
   * Draws lines and dots in one go, their light added up, then mirrored left to
   * right like in a kaleidoscope.
   * @param {object} look as for draw(), plus {view: {width, height} in the shapes'
   *   units, zoom, strength 0..1}
   * @param {Float32Array} shapes Scenes.SHAPE numbers each
   */
  drawShapes(look, shapes, count) {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    this._clearFrame(look);
    const { vao, buffer } = this._shapes;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (this._shapes.room < shapes.length) {
      this._shapes.room = shapes.length;
      gl.bufferData(gl.ARRAY_BUFFER, shapes.byteLength, gl.STREAM_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, shapes, 0, count * Scenes.SHAPE);

    const { program, place } = this._flat;
    gl.useProgram(program);
    gl.uniform2f(place("view"), look.view.width, look.view.height);
    gl.uniform1f(place("pixel"), look.view.width / look.width / look.zoom);
    gl.uniform1f(place("zoom"), look.zoom);
    gl.uniform1f(place("strength"), look.strength);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(vao);
    for (const side of [1, -1]) {
      gl.uniform1f(place("mirror"), side);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
    gl.bindVertexArray(null);
  }

  _clearFrame(look) {
    const gl = this.gl;
    if (this.canvas.width !== look.width || this.canvas.height !== look.height) {
      this.canvas.width = look.width;
      this.canvas.height = look.height;
    }
    if ("drawingBufferColorSpace" in gl) {
      gl.drawingBufferColorSpace = look.wide ? "display-p3" : "srgb";
    }
    gl.viewport(0, 0, look.width, look.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  /** Bass in the middle, higher pitches further out, left and right alike. */
  _layOutSpikes() {
    const n = Scenes.SPIKES;
    this._heights = new Float32Array(n * 4).fill(9);
    this._homes = new Float32Array(n * 2);
    this._pitches = new Float32Array(n);
    this._low = new Float32Array(n);
    this._high = new Float32Array(n);
    const edges = [0.02, 0.08, 0.30, 0.62, 0.97];
    let i = 0;
    for (let ring = 0; ring <= Scenes.RINGS; ring++) {
      for (let k = 0; k < Math.max(1, ring * 6); k++, i++) {
        // Along the six sides of a hexagon
        const side = ring ? Math.floor(k / ring) : 0;
        const along = ring ? (k % ring) / ring : 0;
        const corner = (s) => [
          Math.cos((s * Math.PI) / 3) * ring, Math.sin((s * Math.PI) / 3) * ring,
        ];
        const [ax, ay] = corner(side);
        const [bx, by] = corner(side + 1);
        const x = ax + (bx - ax) * along;
        const y = ay + (by - ay) * along;
        this._homes.set([x, y], i * 2);
        const turn = ring ? Math.abs(Math.atan2(x, y)) / Math.PI : 0.5;
        this._pitches[i] = edges[ring] + (edges[ring + 1] - edges[ring]) * turn;
        this._heights[i * 4] = 0;
      }
    }
  }

  /**
   * Loud, dense music keeps every band high all the time, so a spike shows where
   * its pitch is between its own quietest and loudest of the last few seconds.
   */
  _raiseSpikes({ spectrum, sensitivity }, dtMs) {
    if (!this._heights) this._layOutSpikes();
    const ease = 1 - Math.exp(-dtMs / 3500);
    for (let i = 0; i < Scenes.SPIKES; i++) {
      const at = this._pitches[i] * (Scenes.BANDS - 1);
      const b = Math.floor(at);
      const level =
        ((spectrum[b] * (1 - at + b) + spectrum[b + 1] * (at - b)) / 255) * sensitivity;
      this._low[i] = Math.min(level, this._low[i] + (level - this._low[i]) * ease);
      this._high[i] = Math.max(level, this._high[i] + (level - this._high[i]) * ease);
      const range = Math.max(0.16, this._high[i] - this._low[i]);
      const hit = Math.min(1, Math.max(0, level - this._low[i]) / range);
      const goal = Math.min(1.15, level * (0.22 + 0.95 * hit ** 1.5)) * (i ? 0.92 : 1.3);

      const h = i * 4;
      const before = this._heights[h];
      const tau = goal > before ? 28 : 120;
      const now = before + (goal - before) * (1 - Math.exp(-dtMs / tau));
      this._heights[h] = now;
      this._heights[h + 1] += dtMs / 1000;
      this._climb ??= new Float32Array(Scenes.SPIKES);
      this._climb[i] = Math.max(0, this._climb[i] * Math.exp(-dtMs / 90) + now - before);
      if (this._climb[i] > 0.2 && this._heights[h + 1] > 0.7) {
        this._heights[h + 1] = 0;
        this._heights[h + 2] = 0.55 + 1.1 * now;
        this._heights[h + 3] = now;
        this._climb[i] = 0;
      }
    }
  }

  _placeSpikes({ place }) {
    this.gl.uniform4fv(place("spikes"), this._heights);
    this.gl.uniform2fv(place("homes"), this._homes);
    this.gl.uniform1fv(place("bands"), this._pitches);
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
