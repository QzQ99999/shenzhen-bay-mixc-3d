/* Coordinates are east, south, up. Source heights use the same unit as the plan. */
(() => {
  "use strict";

  const PALETTE = {
    slab: "#f1eee6", corridor: "#fbfaf5", shop: "#e9bd6b", service: "#a9c7bd",
    wall: "#929e9f", other: "#d6d4ca", void: "#e3e5dd"
  };
  const FALLBACK_HEIGHT = {slab: 0.004, corridor: 0.00015, shop: 0.008, service: 0.006, wall: 0.012, other: 0.003, void: 0};
  const OVERVIEW_WHITE = .935;
  const VERTEX_SHADER = `#version 300 es
    layout(location=0) in vec3 position;
    layout(location=1) in vec4 color;
    layout(location=2) in vec3 normal;
    uniform mat4 camera;
    uniform float elevation;
    uniform float verticalScale;
    uniform vec3 worldTranslation;
    uniform float whiteValue;
    uniform float floorColorAmount;
    out vec3 surfaceColor;
    out vec3 surfaceNormal;
    out vec3 worldPosition;
    void main() {
      worldPosition = vec3(position.xy, position.z * verticalScale + elevation) + worldTranslation;
      gl_Position = camera * vec4(worldPosition, 1.);
      surfaceNormal = vec3(normal.xy, normal.z / verticalScale);
      surfaceColor = mix(vec3(whiteValue), color.rgb, floorColorAmount);
    }`;
  const FRAGMENT_SHADER = `#version 300 es
    precision highp float;
    in vec3 surfaceColor;
    in vec3 surfaceNormal;
    in vec3 worldPosition;
    uniform vec3 cameraEye;
    uniform float clipFloor;
    out vec4 pixel;
    ${window.MallStudio.shadowGLSL}
    void main() {
      if (worldPosition.z < clipFloor) discard;
      vec3 n = normalize(surfaceNormal);
      float visibility = studioVisibility(worldPosition, n);
      float key = max(dot(n, studioKeyDirection), 0.) * visibility * studioLightLevels.x;
      float fill = mix(.49, .715, n.z * .5 + .5) * studioLightLevels.y;
      vec3 halfVector = normalize(studioKeyDirection + normalize(cameraEye - worldPosition));
      float highlight = .028 * pow(max(dot(n, halfVector), 0.), 32.) * key;
      vec3 shaded = surfaceColor * (fill + .34 * key) + highlight;
      float peak = max(shaded.r,max(shaded.g,shaded.b));
      if (peak > .94) shaded *= (1.-.06*exp(-((peak-.94)/.06))) / peak;
      pixel = vec4(shaded, 1.);
    }`;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const mix = (a, b, t) => a + (b - a) * t;
  const ORBIT_SPEED = Math.PI / 90; // Two degrees per second.
  const ORBIT_PAUSE_MS = 1700;
  const AT_REST = [0, 0, 0];
  const NO_FLOOR_CUT = -1e6;
  function smooth(start, end, x) {
    const t = clamp((x - start) / (end - start), 0, 1);
    return t * t * (3 - 2 * t);
  }
  const finite = value => typeof value === "number" && Number.isFinite(value);
  const paletteCache = new Map();
  function rgb(value) {
    if (Array.isArray(value)) {
      const scale = Math.max(...value.slice(0, 3)) > 1 ? 255 : 1;
      return value.slice(0, 3).map(v => clamp(v / scale, 0, 1));
    }
    if (paletteCache.has(value)) return paletteCache.get(value);
    let text = String(value || "").replace(/^#/, "");
    if (text.length === 3) text = text.replace(/./g, char => char + char);
    let result;
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(text)) {
      result = [0, 2, 4].map(i => parseInt(text.slice(i, i + 2), 16) / 255);
    } else if (/^rgba?\(/i.test(text)) {
      result = (text.match(/[\d.]+/g) || []).slice(0, 3).map(n => clamp(Number(n) / 255, 0, 1));
    }
    if (!result || result.length !== 3) result = [0.82, 0.82, 0.78];
    paletteCache.set(value, result);
    return result;
  }

  function heights(feature, span) {
    const height = finite(feature.height) ? feature.height : (FALLBACK_HEIGHT[feature.kind] ?? 0.003) * span;
    const base = finite(feature.base) ? feature.base : feature.kind === "slab" ? -height : 0;
    return [base, base + height];
  }

  function isSitePlate(floor, feature) {
    return floor.id === "L1" && feature.kind === "slab" && feature.sourceLayer === "ground";
  }

  function floorOrder(id, index) {
    const match = /^(B|L|F|R)?\s*(\d+(?:\.\d+)?)\s*(M|F)?$/i.exec(String(id));
    return match ? Number(match[2]) * (match[1]?.toUpperCase() === "B" ? -1 : 1) + (match[3]?.toUpperCase() === "M" ? 0.5 : 0) : index;
  }

  // The hull is used only to frame the model. Tessellation always uses every input ring.
  function convexHull(points) {
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    function half(sequence) {
      const result = [];
      for (const p of sequence) {
        while (result.length > 1 && cross(result[result.length - 2], result[result.length - 1], p) <= 0) result.pop();
        result.push(p);
      }
      result.pop();
      return result;
    }
    if (points.length < 3) return points;
    return half(points).concat(half(points.reverse()));
  }

  function createProgram(gl, vertexSource = VERTEX_SHADER, fragmentSource = FRAGMENT_SHADER) {
    const program = gl.createProgram();
    const shaders = [];
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
        const shader = gl.createShader(type);
        shaders.push(shader);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      return program;
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    } finally {
      shaders.forEach(shader => gl.deleteShader(shader));
    }
  }

  function buildGeometry(floor, center, span) {
    const stride = 20;
    let bytes = new Uint8Array(4096 * stride);
    let coordinates = new Float32Array(bytes.buffer), normals = new Int8Array(bytes.buffer);
    let vertexCount = 0;
    const triangles = [], lines = [], ranges = [];
    function rangeFor(offset, mapOutline = false, siteTop = null) {
      const previous = ranges[ranges.length - 1];
      if (!previous || previous.offset !== offset || previous.mapOutline !== mapOutline || previous.siteTop !== siteTop) {
        ranges.push({offset, mapOutline, siteTop, triangleStart:triangles.length, lineStart:lines.length});
      }
    }
    function vertex(x, y, z, tint, nx, ny, nz) {
      if (vertexCount * stride === bytes.length) {
        const expanded = new Uint8Array(bytes.length * 2);
        expanded.set(bytes);
        bytes = expanded;
        coordinates = new Float32Array(bytes.buffer);
        normals = new Int8Array(bytes.buffer);
      }
      const offset = vertexCount * stride, p = offset / 4;
      coordinates[p] = (x - center[0]) / span;
      coordinates[p + 1] = (y - center[1]) / span;
      coordinates[p + 2] = z / span;
      for (let c = 0; c < 3; c++) bytes[offset + 12 + c] = Math.round(255 * tint[c]);
      bytes[offset + 15] = 255;
      normals[offset + 16] = Math.round(nx * 127);
      normals[offset + 17] = Math.round(ny * 127);
      normals[offset + 18] = Math.round(nz * 127);
      return vertexCount++;
    }
    function appendMesh(mesh, tint) {
      const {positions, normals, indices} = mesh;
      const start = vertexCount;
      for (let i = 0; i < positions.length; i += 3) {
        vertex(positions[i], positions[i + 1], positions[i + 2], tint, normals[i], normals[i + 1], normals[i + 2]);
      }
      for (const index of indices) triangles.push(start + index);
    }
    const crease = Math.cos(35 * Math.PI / 180);
    function cornerNormal(face, neighbor) {
      if (!neighbor || face[0]*neighbor[0] + face[1]*neighbor[1] < crease) return face;
      const x = face[0] + neighbor[0], y = face[1] + neighbor[1];
      const length = Math.hypot(x, y);
      return [x / length, y / length];
    }
    for (const feature of floor.features || []) {
      if (feature.mapLabelBackdrop || !feature.rings?.length || (feature.kind === "void" && !feature.color)) continue;
      const polygon = window.MallInterior.polygon(feature);
      const {points,cap,sides} = polygon;
      if (!points.length) continue;
      // The guide also encodes perimeter strokes as thin, filled ribbons on the wall layer.
      const mapOutline = feature.sourceLayer === "wall" && feature.kind === "wall" && feature.height <= .11;
      const [bottom, top] = heights(feature, span);
      rangeFor(window.MallAssembly.partOffset(floor, feature), mapOutline, isSitePlate(floor,feature) ? top / span : null);
      const tint = rgb(feature.color || PALETTE[feature.kind] || PALETTE.other);
      const filled = (feature.opacity ?? 1) > 0;
      if (feature.kind === "slab" && filled) {
        const slab = window.MallSlabEdge?.build(feature, polygon, bottom, top);
        if (slab) {
          appendMesh(slab, tint);
          continue;
        }
      }
      if (filled) {
        const start = vertexCount;
        for (const [x,y] of points) vertex(x,y,top,tint,0,0,1);
        for (const i of cap) triangles.push(start+i);
        if (top !== bottom) {
          const underside = vertexCount;
          for (const [x,y] of points) vertex(x,y,bottom,tint,0,0,-1);
          for (let i=0;i<cap.length;i+=3) triangles.push(underside+cap[i+2],underside+cap[i+1],underside+cap[i]);
          const incoming = [], outgoing = [];
          for (let i=0;i<sides.length;i+=2) {
            const a=sides[i], b=sides[i+1], dx=points[b][0]-points[a][0], dy=points[b][1]-points[a][1];
            const length=Math.hypot(dx,dy);
            outgoing[a] = incoming[b] = [dy/length, -dx/length];
          }
          for (let i=0;i<sides.length;i+=2) {
            const a=sides[i], b=sides[i+1], face=outgoing[a];
            const na=cornerNormal(face,incoming[a]), nb=cornerNormal(face,outgoing[b]);
            const first=vertex(...points[a],bottom,tint,...na,0);
            vertex(...points[b],bottom,tint,...nb,0);
            vertex(...points[b],top,tint,...nb,0);
            vertex(...points[a],top,tint,...na,0);
            triangles.push(first,first+1,first+2,first,first+2,first+3);
          }
        }
      }
      const strokeColor = feature.stroke || feature.strokeColor;
      if (feature.kind !== "slab" && strokeColor && (feature.strokeOpacity ?? 1) >= .1) {
        const stroke = rgb(strokeColor);
        if (stroke[1]>stroke[0] && stroke[1]>stroke[2]) continue;
        const start = vertexCount;
        for (const [x,y] of points) vertex(x,y,top,stroke,0,0,1);
        for (const i of sides) lines.push(start+i);
      }
    }
    rangeFor(0);
    for (const mesh of floor.meshes || []) appendMesh(mesh, rgb(mesh.color));
    const IndexArray = vertexCount > 65535 ? Uint32Array : Uint16Array;
    const elements = new IndexArray(triangles.length + lines.length);
    elements.set(triangles);
    elements.set(lines, triangles.length);
    for (const [i, range] of ranges.entries()) {
      range.triangleCount = (ranges[i + 1]?.triangleStart ?? triangles.length) - range.triangleStart;
      range.lineCount = (ranges[i + 1]?.lineStart ?? lines.length) - range.lineStart;
    }
    return {vertices: bytes.slice(0, vertexCount * stride), elements, triangleCount: triangles.length, lineCount: lines.length, ranges};
  }

  function uploadGeometry(gl, geometry) {
    const vao = gl.createVertexArray();
    const position = gl.createBuffer();
    const index = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, position);
    gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 20, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.BYTE, true, 20, 16);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.elements, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    const indexBytes = geometry.elements.BYTES_PER_ELEMENT;
    return {vao, position, index, indexBytes, indexType: indexBytes === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      triangleCount: geometry.triangleCount, lineCount: geometry.lineCount, ranges: geometry.ranges};
  }

  function releaseMesh(gl, mesh) {
    gl.deleteVertexArray(mesh.vao);
    gl.deleteBuffer(mesh.position);
    gl.deleteBuffer(mesh.index);
  }

  function buildEnvelope(floors, center, span) {
    const parts = window.MallAssembly.envelope(floors);
    const geometry = buildGeometry({meshes: parts}, center, span);
    const points = new Float32Array(geometry.vertices.buffer);
    // Sample the convex plan extent of each height band. The tower crown and
    // the low street blocks must both fit a perspective frame.
    const bands = new Map();
    for (let i = 0; i < points.length; i += 5) {
      const z = points[i + 2], key = Math.floor(z * span / 12);
      if (!bands.has(key)) bands.set(key, {xy: [], lo: z, hi: z});
      const band = bands.get(key);
      band.xy.push([points[i], points[i + 1]]);
      band.lo = Math.min(band.lo, z);
      band.hi = Math.max(band.hi, z);
    }
    const extents = [];
    for (const band of bands.values()) {
      for (const [x, y] of convexHull(band.xy)) {
        extents.push([x, y, band.lo], [x, y, band.hi]);
      }
    }
    return {geometry, extents};
  }

  function measureFloor(floor, index) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const outlines = [];
    for (const feature of floor.features || []) {
      const ring = feature.rings?.[0];
      if (!ring) continue;
      for (const p of ring) {
        if (!finite(p[0]) || !finite(p[1])) continue;
        minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]);
        maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]);
        outlines.push(p);
      }
    }
    return {floor, minX, minY, maxX, maxY, hull: convexHull(outlines), rank: floorOrder(floor.id, index)};
  }

  const sceneCache = new WeakMap();
  function prepareScene(data) {
    if (sceneCache.has(data)) return sceneCache.get(data);
    const levels = data.floors.map(measureFloor).sort((a, b) => a.rank - b.rank);
    const available = levels.filter(l => l.hull.length);
    if (!available.length) throw new Error("模型中没有可绘制的楼层轮廓。");
    const minX = Math.min(...available.map(l => l.minX)), minY = Math.min(...available.map(l => l.minY));
    const maxX = Math.max(...available.map(l => l.maxX)), maxY = Math.max(...available.map(l => l.maxY));
    const span = Math.max(maxX - minX, maxY - minY) || 1;
    const center = [(minX + maxX) / 2, (minY + maxY) / 2];
    for (const [i, level] of levels.entries()) {
      level.slot = i;
      level.hull = level.hull.map(p => [(p[0] - center[0]) / span, (p[1] - center[1]) / span]);
      level.lo = Infinity; level.hi = -Infinity;
      level.guideTop = -Infinity;
      for (const f of level.floor.features || []) {
        const [lo, hi] = heights(f, span);
        level.lo = Math.min(level.lo, lo / span);
        level.hi = Math.max(level.hi, hi / span);
        if (f.kind === "slab" && !f.mapLabelBackdrop && window.MallAssembly.partOffset(level.floor, f) === null) {
          level.guideTop = Math.max(level.guideTop, hi / span);
        }
      }
      if (!finite(level.lo)) level.lo = level.hi = 0;
      for (const mesh of level.floor.meshes || []) {
        for (let j = 2; j < mesh.positions.length; j += 3) {
          level.lo = Math.min(level.lo, mesh.positions[j] / span);
          level.hi = Math.max(level.hi, mesh.positions[j] / span);
        }
      }

    }
    const assembly = window.MallAssembly.layout(levels.map(l => l.floor));
    const modelGrade = -.72 / span;
    let assembledGround = modelGrade;
    const street = levels.find(l => l.floor.id === "L1")?.floor;
    for (const feature of street?.features || []) {
      if (!isSitePlate(street, feature)) continue;
      const [bottom, top] = heights(feature, span);
      const {elevation, scale} = assembly.get(street.id);
      const topZ = elevation + (top + window.MallAssembly.partOffset(street,feature)) * scale;
      assembledGround = Math.min(assembledGround, (topZ - (top - bottom) - .02) / span);
    }
    const scene = {levels, center, span, assembledGround, modelGrade, assembly, geometry: [], users: 0};
    sceneCache.set(data, scene);
    return scene;
  }

  class MallRenderer {
    constructor(canvas, data, options = {}) {
      if (!data?.floors?.length) throw new Error("模型中没有楼层数据。");
      if (typeof window.earcut !== "function") throw new Error("缺少本地多边形三角剖分库。");
      this.canvas = canvas;
      this.options = options;
      this.gl = canvas.getContext("webgl2", {alpha: true, antialias: true, depth: true, premultipliedAlpha: true});
      if (!this.gl) throw new Error("此浏览器未能创建 WebGL 2 上下文，请启用图形加速后重新打开。");
      this.dataset = data;
      this.scene = prepareScene(data);
      this.center = this.scene.center;
      this.span = this.scene.span;
      this.assembly = this.scene.assembly;
      // Every context owns its VAOs and buffers; only immutable CPU data is shared.
      this.levels = this.scene.levels.map(level => ({...level, gpu: null}));
      this.byId = new Map(this.levels.map(l => [l.floor.id, l]));
      this.streetSlot = Math.max(0, this.levels.findIndex(l => l.floor.id === "L1"));
      this.floorId = this.byId.has("L1") ? "L1" : this.levels.find(l => l.hull.length).floor.id;
      this.stackGap = Math.max(0.105, ...this.levels.map(l => (l.hi - l.lo) * 1.6));
      this.view = "assembled";
      this.spread = 0;
      this.focus = 0;
      this.transition = null;
      this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.resumeOrbitAt = 0;
      this.lastOrbitTime = null;
      this.orbitWake = 0;
      this.orbiting = false;
      this.pointers = new Map();
      this.abort = new AbortController();
      this.matrix = new Float32Array(16);
      this.setupGL();
      this.picker = new window.MallFloorPicker(this);
      if (options.floorLabels) this.floorLabels = new window.MallFloorLabels(options.floorLabels, this);
      if (options.innerLabels) this.innerLabels = new window.MallInnerLabels(options.innerLabels);
      this.bind();
      this.updateDescription();
      this.invalidate();
      this.scene.users++;
    }

    setupGL() {
      const gl = this.gl;
      this.program = createProgram(gl);
      this.uniform = {};
      for (const key of ["camera", "cameraEye", "clipFloor", "elevation", "whiteValue", "floorColorAmount", "verticalScale", "worldTranslation"]) this.uniform[key] = gl.getUniformLocation(this.program, key);
      this.studio = new window.MallStudio(gl, createProgram);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.BLEND);
      gl.blendFuncSeparate(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA, gl.ZERO, gl.ONE);
      gl.clearColor(.72, .72, .72, 1);
    }


    envelopeGeometry() {
      return this.scene.envelope ??= buildEnvelope(this.dataset.floors, this.center, this.span);
    }

    heightScale(level, spread = this.spread) {
      return mix(this.assembly.get(level.floor.id).scale, 1, spread);
    }
    rangePlacement(range, base, scale) {
      const offset = (range.offset ?? 0) * (1 - this.spread) * scale / this.span;
      // The site keeps the single-floor slab profile. Anchor its white top to the walking surface.
      return range.siteTop === null ? [base + offset, scale] : [base + offset + range.siteTop * (scale - 1), 1];
    }
    elevation(level, spread = this.spread) {
      const assembled = this.assembly.get(level.floor.id).elevation / this.span;
      const stacked = (level.slot - this.streetSlot) * this.stackGap - this.levels[this.streetSlot].floor.surface / this.span;
      return mix(assembled, stacked, spread);
    }

    preset(view) {
      const rad = Math.PI / 180;
      if (view === "assembled") return {yaw: 199.16156 * rad, tilt: 72.47373 * rad, fov: 33};
      return {yaw: 179 * rad, tilt: (view === "stack" ? 67.8 : 60.58355) * rad, fov: view === "stack" ? 30 : 40};
    }
    orbitAxes(yaw, tilt) {
      const c = Math.cos(yaw), s = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
      return {right: [c, -s, 0], up: [-s * ct, -c * ct, st], back: [s * st, c * st, ct]};
    }
    assembledFrame(pose) {
      // Orbit center and distance measured from the approved 2559 × 1347 opening view.
      const target = [.08993473, .01809586, .04067298];
      let distance = 1.4999645;
      const tanV = Math.tan(pose.fov * Math.PI / 360) * .92;
      const tanH = tanV * this.width / this.height;
      const sin = Math.sin(pose.tilt), cos = Math.cos(pose.tilt);
      const horizontal = Math.hypot(sin, 1 / tanH);
      // Back up on narrower screens just enough to fit a full turn about the same center.
      const include = (x, y, z) => {
        const radius = Math.hypot(x - target[0], y - target[1]);
        const height = z - target[2];
        distance = Math.max(distance, height * cos + radius * horizontal,
          height * (cos + sin / tanV) + radius * Math.abs(sin - cos / tanV),
          height * (cos - sin / tanV) + radius * Math.abs(sin + cos / tanV));
      };
      for (const level of this.levels) {
        const base = this.elevation(level, 0), scale = this.heightScale(level, 0);
        for (const [x, y] of level.hull) {
          include(x, y, base + level.lo * scale);
          include(x, y, base + level.hi * scale);
        }
      }
      for (const point of this.envelopeGeometry().extents) include(...point);
      return {target, distance, width: this.width, height: this.height};
    }
    framePose(view, pose) {
      if (view === "assembled") return this.assembledFrame(pose);
      const {right, up, back} = this.orbitAxes(pose.yaw, pose.tilt);
      const levels = view === "single" ? [this.byId.get(this.floorId)] : this.levels;
      const tanHalfFov = Math.tan(pose.fov * Math.PI / 360);
      const aspect = this.width / this.height;
      const wide = smooth(.8, 1.55, aspect);
      // Leave room for the floor numbers alongside the stack on narrow screens.
      const marginX = view === "stack" ? mix(.115, .13, wide) : mix(.06, .18938, wide);
      const marginY = view === "stack" ? .062 : .11;
      const tanY = tanHalfFov * (1 - 2 * marginY);
      const tanX = tanHalfFov * aspect * (1 - 2 * marginX);
      let left = Infinity, rightmost = -Infinity, low = Infinity, high = -Infinity;
      let nearDepth = -Infinity, farDepth = Infinity;
      const points = [];
      const include = (x, y, z) => {
        const u = right[0] * x + right[1] * y;
        const v = up[0] * x + up[1] * y + up[2] * z;
        const depth = back[0] * x + back[1] * y + back[2] * z;
        points.push([u, v, depth]);
        left = Math.min(left, u - tanX * depth);
        rightmost = Math.max(rightmost, u + tanX * depth);
        low = Math.min(low, v - tanY * depth);
        high = Math.max(high, v + tanY * depth);
        nearDepth = Math.max(nearDepth, depth);
        farDepth = Math.min(farDepth, depth);
      };
      for (const l of levels) {
        const base = this.elevation(l, 1), scale = this.heightScale(l, 1);
        const outline = l.hull;
        for (const [x, y] of outline) {
          include(x, y, base + l.lo * scale);
          include(x, y, base + l.hi * scale);
        }
      }
      if (!finite(left)) return {target: [0, 0, 0], distance: 1, width: this.width, height: this.height};
      // Translate the actual padded frustum until it first contains every hull vertex.
      // This avoids the empty corners of an axis-aligned box around a rotated site.
      const widthFit = pose.centerX === undefined ? (rightmost - left) / (2 * tanX) :
        Math.max(rightmost - pose.centerX, pose.centerX - left) / tanX;
      const eyeDepth = Math.max(widthFit, (high - low) / (2 * tanY), nearDepth + 0.004);
      // Once one dimension fits, center the other in *projected* space as well:
      // a meter on the near edge occupies more pixels than a meter on the far edge.
      const centeredAxis = axis => {
        let low = Infinity, high = -Infinity;
        for (const p of points) { low = Math.min(low, p[axis]); high = Math.max(high, p[axis]); }
        for (let i = 0; i < 22; i++) {
          const mid = (low + high) / 2;
          let min = Infinity, max = -Infinity;
          for (const p of points) {
            const projected = (p[axis] - mid) / (eyeDepth - p[2]);
            min = Math.min(min, projected); max = Math.max(max, projected);
          }
          if (min + max > 0) low = mid; else high = mid;
        }
        return (low + high) / 2;
      };
      // Position the floor stack and single-floor slab at their reference heights in the frame.
      const depth = (nearDepth + farDepth) * 0.5;
      const lift = view === "stack" ? -.010 : .07982;
      const u = pose.centerX ?? centeredAxis(0);
      const v = centeredAxis(1) + lift * tanHalfFov * (eyeDepth - depth);
      const target = right.map((r, k) => r * u + up[k] * v + back[k] * depth);
      return {target, distance: eyeDepth - depth, width: this.width, height: this.height};
    }

    // Fit only the two endpoints. Between them the camera follows the moving model.
    poseFor(view, bookmark, heading, overviewStart) {
      const basis = {...(bookmark?.basis ?? this.preset(view))};
      if (heading !== undefined && heading !== basis.yaw) {
        delete basis.centerX;
        basis.yaw = heading;
      }
      if (bookmark) basis.tilt = bookmark.tilt;
      if (overviewStart) {
        // Keep the viewing direction. Start the axial lift at the current horizontal frame.
        basis.tilt = overviewStart.tilt;
        if (view === "stack") {
          const {right} = this.orbitAxes(basis.yaw, basis.tilt);
          basis.centerX = right.reduce((sum, v, i) => sum + v * (overviewStart.frame.target[i] + overviewStart.orbitOffset[i]), 0);
        }
      }
      const frame = this.framePose(view, basis);
      return {
        basis, yaw: basis.yaw, tilt: basis.tilt,
        fov: basis.fov, frame, scale: bookmark?.scale ?? 1,
        orbitOffset: bookmark?.orbitOffset.slice() ?? [0, 0, 0]
      };
    }
    currentPose() {
      return {basis: this.basis, yaw: this.yaw, tilt: this.tilt, fov: this.fov,
        frame: this.framing, scale: this.scale, orbitOffset: this.orbitOffset.slice()};
    }
    applyPose(pose) {
      this.basis = pose.basis;
      this.yaw = pose.yaw;
      this.tilt = pose.tilt;
      this.fov = pose.fov;
      this.tanHalfFov = Math.tan(pose.fov * Math.PI / 360);
      this.framing = pose.frame;
      this.scale = pose.scale;
      this.orbitOffset = pose.orbitOffset;
    }
    goTo(view, floorId = this.floorId) {
      if (this.transition || !this.framing || view === this.view) return;
      const previous = this.view;
      const from = this.currentPose();
      if (previous === "assembled") this.assembledBookmark = from;
      if (previous === "stack" && view === "single") this.stackBookmark = from;
      this.floorId = floorId;
      this.view = view;
      this.keyboardSelection = false;
      const bookmark = view === "assembled" ? this.assembledBookmark :
        previous === "single" && view === "stack" ? this.stackBookmark : null;
      const overviewStart = previous !== "single" && view !== "single" ? from : null;
      const to = this.poseFor(view, bookmark, this.yaw, overviewStart);
      const start = performance.now();
      const duration = this.reducedMotion.matches ? 0 : (view === "assembled" || previous === "assembled" ? 1450 : 1200);
      this.pauseOrbit(start + duration);
      this.transition = {
        lastFrame: start, elapsed: 0, duration,
        from, to, spreadFrom: this.spread, spreadTo: view === "assembled" ? 0 : 1,
        focusFrom: this.focus, focusTo: view === "single" ? 1 : 0
      };
      this.updateDescription();
      this.invalidate();
    }
    updatePose(now, resized) {
      const anim = this.transition;
      if (!anim) {
        if (!this.framing) this.applyPose(this.poseFor(this.view));
        else if (resized) {
          this.basis = {...this.basis, tilt: this.tilt};
          this.framing = this.framePose(this.view, this.basis);
        }
        return;
      }
      const {from, to} = anim;
      if (resized) to.frame = this.framePose(this.view, to.basis);
      // Lazy GPU uploads on a first visit can stall a frame. Keep the departure visible.
      anim.elapsed += clamp(now - anim.lastFrame, 0, 110);
      anim.lastFrame = now;
      const t = anim.duration ? Math.min(anim.elapsed / anim.duration, 1) : 1;
      const eased = smooth(0, 1, t);
      this.spread = mix(anim.spreadFrom, anim.spreadTo, eased);
      this.focus = mix(anim.focusFrom, anim.focusTo, eased);
      if (t === 1) {
        this.applyPose(to);
        this.transition = null;
        if (this.pendingBack) {
          this.pendingBack = false;
          this.stepBack();
        }
        return;
      }
      const blendVector = (a, b) => a.map((v, i) => mix(v, b[i], eased));
      const blendDistance = (a, b) => a * Math.pow(b / a, eased);
      const yawDelta = Math.atan2(Math.sin(to.yaw - from.yaw), Math.cos(to.yaw - from.yaw));
      this.applyPose({
        basis: to.basis, yaw: from.yaw + yawDelta * eased, tilt: mix(from.tilt, to.tilt, eased),
        fov: mix(from.fov, to.fov, eased), scale: blendDistance(from.scale, to.scale),
        orbitOffset: blendVector(from.orbitOffset, to.orbitOffset),
        frame: {target: blendVector(from.frame.target, to.frame.target), distance: blendDistance(from.frame.distance, to.frame.distance)}
      });
    }

    updateDescription() {
      const description = this.view === "assembled" ? "整栋建筑" :
        this.view === "stack" ? "楼层已展开，键盘选中 " + this.floorId : this.floorId + " 单层";
      this.canvas.setAttribute("aria-label", "深圳湾万象城，" + description);
    }
    stepBack() {
      if (this.view === "assembled" || !this.framing || this.lost) return;
      if (this.transition) {
        this.pendingBack = true;
      } else {
        this.goTo(this.view === "single" ? "stack" : "assembled");
      }
    }
    activate(point, allowTapBack = false) {
      if (this.transition || !this.framing || this.lost) return;
      if (this.view === "assembled") this.goTo("stack");
      else if (this.view === "stack") {
        const floor = point
          ? this.floorLabels?.pick(point.x, point.y) ?? this.picker.pick(point.x, point.y)
          : this.floorId;
        if (floor) this.goTo("single", floor);
        else if (allowTapBack) this.stepBack();
      } else if (allowTapBack) this.stepBack();
    }
    zoomBy(factor, anchor) {
      if (!finite(factor) || factor <= 0) return;
      const zoomPose = (pose, frame) => {
        const before = pose.scale;
        pose.scale = clamp(before * factor, 0.32, 32);
        if (!anchor || !frame) return;
        const axes = this.orbitAxes(pose.yaw, pose.tilt);
        const unitsPerPixel = 2 * frame.distance * Math.tan(pose.fov * Math.PI / 360) / (before * this.height);
        const x = (anchor.x - this.width / 2) * unitsPerPixel;
        const y = (this.height / 2 - anchor.y) * unitsPerPixel;
        const ratio = before / pose.scale;
        // Dolly about the intersection of the cursor ray and the focal plane.
        for (let k = 0; k < 3; k++) pose.orbitOffset[k] += (axes.right[k] * x + axes.up[k] * y) * (1 - ratio);
      };
      zoomPose(this, this.framing);
      if (this.transition) {
        // Keep the wheel adjustment through the remaining animated frames.
        for (const pose of [this.transition.from, this.transition.to]) zoomPose(pose, pose.frame);
      }
      this.invalidate();
    }
    panBy(dx, dy) {
      if (!this.framing || !this.height) return;
      const axes = this.orbitAxes(this.yaw, this.tilt);
      const unitsPerPixel = 2 * this.framing.distance * this.tanHalfFov / (this.scale * this.height);
      for (let k = 0; k < 3; k++) this.orbitOffset[k] += (-dx * axes.right[k] + dy * axes.up[k]) * unitsPerPixel;
      this.invalidate();
    }
    rotateBy(radians) {
      if (!finite(radians)) return;
      this.yaw += radians;
      this.invalidate();
    }
    project(x, y, levelId = this.floorId, height = 0) {
      const level = this.byId.get(levelId);
      if (!level?.travel || !this.width) return {x: 0, y: 0, visible: false};
      const px = (x - this.center[0]) / this.span + level.travel[0], py = (y - this.center[1]) / this.span + level.travel[1];
      const z = height / this.span * this.heightScale(level) + this.elevation(level) + level.travel[2];
      const m = this.matrix;
      const w = m[3] * px + m[7] * py + m[11] * z + m[15];
      if (w <= 0) return {x: 0, y: 0, visible: false};
      const u = ((m[0] * px + m[4] * py + m[8] * z + m[12]) / w + 1) * this.width / 2;
      const v = (1 - (m[1] * px + m[5] * py + m[9] * z + m[13]) / w) * this.height / 2;
      const clipZ = m[2] * px + m[6] * py + m[10] * z + m[14];
      return {x: u, y: v, visible: clipZ >= -w && clipZ <= w && u >= 0 && u <= this.width && v >= 0 && v <= this.height};
    }
    camera(levels) {
      const {right, up, back} = this.orbitAxes(this.yaw, this.tilt);
      const target = this.framing.target.map((value, i) => value + this.orbitOffset[i]);
      const dot = (v, p) => v[0] * p[0] + v[1] * p[1] + v[2] * p[2];
      const focalDistance = this.framing.distance / this.scale;
      // At very fine detail, shorten the field of view rather than driving the
      // camera through a shop roof. The scale on the focal plane is continuous.
      const distance = Math.max(focalDistance, this.framing.distance * 0.34);
      this.cameraEye = target.map((value, i) => value + back[i] * distance);
      const eyeDepth = dot(back, target) + distance;
      const fy = distance / (focalDistance * this.tanHalfFov), fx = fy * this.height / this.width;
      const targetUp = dot(up, target);
      let front = -Infinity;
      if (this.shellOpacity > 0) {
        for (const point of this.envelopeGeometry().extents) {
          front = Math.max(front, dot(back, point));
        }
        front += this.shellLift * back[2];
      }
      for (const l of levels) {
        const z0 = this.elevation(l) + l.lo * this.heightScale(l);
        const z1 = this.elevation(l) + l.hi * this.heightScale(l);
        for (const [x, y] of l.hull) {
          const d = x * back[0] + y * back[1];
          front = Math.max(front, d + Math.max(z0 * back[2], z1 * back[2]));
        }
      }
      // The studio plane extends to the horizon, so use an infinite far plane.
      const near = Math.min(Math.max(.00002, distance * .02, (eyeDepth - front) * .85),
        Math.max(.00002, Math.abs(this.cameraEye[2] - this.groundHeight) * .7));
      this.matrix.set([
        fx * right[0], fy * up[0], -back[0], -back[0],
        fx * right[1], fy * up[1], -back[1], -back[1],
        fx * right[2], fy * up[2], -back[2], -back[2],
        -fx * dot(right, target), -fy * targetUp, eyeDepth - 2 * near, eyeDepth
      ]);
    }

    pauseOrbit(after = performance.now()) {
      this.resumeOrbitAt = Math.max(this.resumeOrbitAt, after + ORBIT_PAUSE_MS);
      this.lastOrbitTime = null;
      const wasOrbiting = this.orbiting;
      this.orbiting = false;
      if (wasOrbiting) this.invalidate();
      this.scheduleOrbit();
    }
    scheduleOrbit() {
      clearTimeout(this.orbitWake);
      if (this.transition || this.pointers.size || this.reducedMotion.matches || document.hidden || this.disposed || this.lost) return;
      // The ambient orbit needs fewer frames than a gesture. Let the GPU idle during a pause.
      const now = performance.now();
      const nextFrame = (this.lastOrbitTime ?? now) + 1000 / 30;
      this.orbitWake = setTimeout(() => this.invalidate(), Math.max(nextFrame, this.resumeOrbitAt) - now);
    }
    advanceOrbit(now) {
      if (this.transition || this.pointers.size || document.hidden || this.reducedMotion.matches || now < this.resumeOrbitAt) return;
      const dt = clamp((now - (this.lastOrbitTime ?? now)) / 1000, 0, .25);
      this.orbiting = true;
      this.lastOrbitTime = now;
      if (!dt) return;
      this.yaw += ORBIT_SPEED * dt * smooth(0, 600, now - this.resumeOrbitAt);
      this.basis = {yaw: this.yaw, tilt: this.tilt, fov: this.fov};
      if (this.view === "assembled") return;
      // Reframe around the visible building or selected floor as its silhouette turns.
      // Ease back from a hand-dragged orbit while preserving the user's zoom and pan.
      const fit = this.framePose(this.view, this.basis);
      const follow = 1 - Math.exp(-3 * dt);
      this.framing = {
        ...fit, distance: mix(this.framing.distance, fit.distance, follow),
        target: fit.target.map((value, i) => mix(this.framing.target[i], value, follow))
      };
    }
    invalidate() {
      if (this.frame || this.disposed || this.lost) return;
      this.frame = requestAnimationFrame(now => {
        this.frame = 0;
        try {
          this.draw(now);
          if (this.transition) this.invalidate();
          else this.scheduleOrbit();
        } catch (error) {
          this.transition = null;
          this.options.onError?.(error);
          console.error(error);
        }
      });
    }

    // Move parallel to the image plane, so every vertex keeps its perspective depth.
    // Solve against the farthest corner of the hull, including its height, rather
    // than using a fixed travel distance that could leave a piece on a wide screen.
    sideExit(level, sign, progress) {
      if (progress === 0) return AT_REST;
      if (progress === 1) return null;
      const m = this.matrix;
      const x = 1.08 * m[3] - sign * m[0];
      const y = 1.08 * m[7] - sign * m[4];
      const z = 1.08 * m[11];
      const w = 1.08 * m[15] - sign * m[12];
      let reach = 0;
      const extreme = this.elevation(level) + (z > 0 ? level.hi : level.lo) * this.heightScale(level);
      for (const [px, py] of level.hull) reach = Math.max(reach, x * px + y * py + z * extreme + w);
      const factor = sign * reach * progress / (m[0] * m[0] + m[4] * m[4]);
      return [m[0] * factor, m[4] * factor, 0];
    }

    placeParts(selected) {
      for (const level of this.levels) {
        const order = level.slot - selected.slot;
        const lag = .085 * (1 - Math.abs(order) / this.levels.length);
        const departure = order ? smooth(lag, .59 + lag, this.focus) : 0;
        level.travel = this.sideExit(level, Math.sign(order), departure);
        level.guideTravel = level.travel;
        if (this.spread < 1 && finite(level.guideTop)) {
          // The extra plates start folded beneath the site, then lift with their floors.
          const top = this.elevation(level, 0) + level.guideTop * this.heightScale(level, 0);
          const belowSite = this.scene.assembledGround - .25 / this.span;
          const shift = Math.min(0, belowSite - top) * (1 - this.spread);
          level.guideTravel = this.spread === 0 ? null : [0, 0, shift];
        }
      }
    }

    draw(now) {
      const gl = this.gl, canvas = this.canvas;
      const resized = this.width !== canvas.clientWidth || this.height !== canvas.clientHeight;
      this.width = canvas.clientWidth;
      this.height = canvas.clientHeight;
      if (!this.width || !this.height || gl.isContextLost()) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(this.width * ratio), h = Math.round(this.height * ratio);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      this.updatePose(now, resized);
      this.advanceOrbit(now);
      const selected = this.byId.get(this.floorId);
      this.groundHeight = this.studio.floorHeight(this);
      // Lowering the studio to expose the slab must not expose basements around its perimeter.
      this.clipFloor = this.spread === 1 ? NO_FLOOR_CUT :
        this.groundHeight + (this.scene.modelGrade - this.scene.assembledGround) * (1 - this.spread);
      // The eased height and the fade share the same progress in both directions.
      const liftProgress = Math.min(this.spread / .78, 1);
      const lifted = liftProgress * (2 - liftProgress);
      this.shellLift = 2.6 * this.stackGap * lifted;
      this.shellOpacity = 1 - lifted;
      let visible = this.focus >= .68 ? [selected] : this.levels;
      visible = visible.filter(level => this.elevation(level) + level.hi * this.heightScale(level) >= this.groundHeight);
      this.camera(visible);
      this.placeParts(selected);
      visible = visible.filter(level => level.travel || level.guideTravel);
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      this.studio.draw(this, visible);
      gl.useProgram(this.program);
      this.studio.bindLight(this.program);
      gl.uniformMatrix4fv(this.uniform.camera, false, this.matrix);
      gl.uniform3fv(this.uniform.cameraEye, this.cameraEye);
      for (const level of visible) this.drawLevel(level);
      if (this.shellOpacity > 0) this.drawEnvelope();
      gl.bindVertexArray(null);
      this.floorLabels?.update();
      this.innerLabels?.draw(this);
      this.warmMeshes();
    }

    drawLevel(level) {
      if (!level.hull.length) return;
      const gl = this.gl;
      const movingOverview = (this.transition || ((this.dragging || this.orbiting) && this.scale < 2 && this.view !== "single")) &&
        (this.focus === 0 || level.floor.id !== this.floorId);
      const mesh = this.transition && level.displayMesh ? level.displayMesh :
        movingOverview ? this.motionMesh(level) : this.fullMesh(level);
      level.displayMesh = mesh;
      const base = this.elevation(level), scale = this.heightScale(level);
      const selected = level.floor.id === this.floorId;
      const white = this.keyboardSelection && selected ? .98 : OVERVIEW_WHITE;
      gl.uniform1f(this.uniform.whiteValue, white);
      // The selected plate receives its original finish after the others leave the frame.
      gl.uniform1f(this.uniform.floorColorAmount, selected ? smooth(.68, 1, this.focus) : 0);
      gl.uniform1f(this.uniform.verticalScale, scale);
      gl.uniform1f(this.uniform.elevation, base);
      gl.uniform1f(this.uniform.clipFloor, this.clipFloor);
      gl.bindVertexArray(mesh.vao);
      const isolated = selected && (this.view === "single" || this.focus > 0);
      if (this.spread === 1 && !isolated) {
        gl.uniform3fv(this.uniform.worldTranslation, level.travel);
        gl.drawElements(gl.TRIANGLES, mesh.triangleCount, mesh.indexType, 0);
        if (mesh.lineCount) {
          gl.drawElements(gl.LINES, mesh.lineCount, mesh.indexType, mesh.triangleCount * mesh.indexBytes);
        }
        return;
      }
      for (const range of mesh.ranges) {
        if (!range.triangleCount || (isolated && range.mapOutline)) continue;
        const travel = range.offset === null ? level.guideTravel : level.travel;
        if (!travel) continue;
        const [elevation, verticalScale] = this.rangePlacement(range, base, scale);
        const site = range.siteTop !== null;
        gl.uniform1f(this.uniform.clipFloor, site ? NO_FLOOR_CUT : this.clipFloor);
        gl.uniform1f(this.uniform.verticalScale, verticalScale);
        gl.uniform3fv(this.uniform.worldTranslation, travel);
        gl.uniform1f(this.uniform.elevation, elevation);
        gl.drawElements(gl.TRIANGLES, range.triangleCount, mesh.indexType, range.triangleStart * mesh.indexBytes);
      }
    }

    fullMesh(level) {
      if (!level.gpu) {
        const geometry = this.scene.geometry[level.slot] ??= buildGeometry(level.floor, this.center, this.span);
        level.gpu = uploadGeometry(this.gl, geometry);
      }
      return level.gpu;
    }
    motionMesh(level) {
      if (!level.motionGPU) {
        const overview = window.MallMotionGeometry.floor(level.floor, this.span);
        level.motionGPU = uploadGeometry(this.gl, buildGeometry(overview, this.center, this.span));
      }
      return level.motionGPU;
    }

    // Prepare one floor per idle callback so the first tap needn't build twelve meshes.
    warmMeshes() {
      if (this.warmup || this.transition || this.lost || this.disposed) return;
      const overview = this.levels.find(level => !level.motionGPU);
      const next = overview || this.levels.find(level => !level.gpu);
      if (!next) return;
      const prepare = () => {
        this.warmup = 0;
        if (this.transition || this.lost || this.disposed) return;
        if (overview) this.motionMesh(next);
        else this.fullMesh(next);
        this.warmMeshes();
      };
      this.warmup = window.requestIdleCallback ? requestIdleCallback(prepare) : setTimeout(prepare, 32);
    }

    drawEnvelope() {
      const gl = this.gl;
      const mesh = this.envelopeMesh();
      // Carry the grade cut with the shell so buried walls stay out of the lifted model.
      gl.uniform1f(this.uniform.clipFloor, this.scene.modelGrade + this.shellLift);
      gl.bindVertexArray(mesh.vao);
      gl.uniform3f(this.uniform.worldTranslation, 0, 0, this.shellLift);
      gl.uniform1f(this.uniform.verticalScale, 1);
      gl.uniform1f(this.uniform.elevation, 0);
      gl.uniform1f(this.uniform.whiteValue, OVERVIEW_WHITE);
      gl.uniform1f(this.uniform.floorColorAmount, 0);
      if (this.shellOpacity < 1) {
        // Blend only the nearest shell surface over the already-drawn opaque floors.
        gl.colorMask(false, false, false, false);
        gl.drawElements(gl.TRIANGLES, mesh.triangleCount, mesh.indexType, 0);
        gl.colorMask(true, true, true, true);
        gl.depthFunc(gl.EQUAL);
        gl.depthMask(false);
        gl.blendColor(0, 0, 0, this.shellOpacity);
        gl.enable(gl.BLEND);
        gl.drawElements(gl.TRIANGLES, mesh.triangleCount, mesh.indexType, 0);
        gl.disable(gl.BLEND);
        gl.depthMask(true);
        gl.depthFunc(gl.LEQUAL);
        return;
      }
      gl.drawElements(gl.TRIANGLES, mesh.triangleCount, mesh.indexType, 0);
    }
    envelopeMesh() {
      return this.envelopeGPU ??= uploadGeometry(this.gl, this.envelopeGeometry().geometry);
    }

    bind() {
      const c = this.canvas;
      const listen = (name, fn, options = {}) => c.addEventListener(name, fn, {...options, signal: this.abort.signal});
      const point = event => {
        const bounds = c.getBoundingClientRect();
        return {x: event.clientX - bounds.left, y: event.clientY - bounds.top};
      };
      const pair = () => {
        const [a, b] = this.pointers.values();
        return {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, length: Math.hypot(a.x - b.x, a.y - b.y)};
      };
      listen("pointerdown", event => {
        if (event.pointerType === "mouse" && event.button > 2) return;
        c.focus({preventScroll: true});
        const at = point(event);
        const click = event.button === 2 || (event.button === 0 && !this.transition);
        this.tap = this.pointers.size === 0 && click ? {id: event.pointerId, button: event.button, ...at} : null;
        this.pointers.set(event.pointerId, at);
        this.pauseOrbit();
        c.setPointerCapture(event.pointerId);
      });
      listen("pointermove", event => {
        const from = this.pointers.get(event.pointerId);
        if (!from) return;
        const to = point(event);
        if (this.tap && Math.hypot(to.x - this.tap.x, to.y - this.tap.y) < 6) return;
        this.tap = null;
        this.dragging = true;
        c.classList.add("is-dragging");
        const dx = to.x - from.x, dy = to.y - from.y;
        const before = this.pointers.size === 2 ? pair() : null;
        this.pointers.set(event.pointerId, to);
        if (this.transition || !this.framing) return;
        if (before) {
          const after = pair();
          if (before.length > 0) this.zoomBy(after.length / before.length, before);
          this.panBy(after.x - before.x, after.y - before.y);
        } else if (this.pointers.size === 1) {
          if (event.pointerType === "touch" || (event.buttons === 1 && !event.shiftKey)) {
            this.yaw += dx * .006;
            this.tilt = clamp(this.tilt - dy * .006, .08, 1.48);
          } else this.panBy(dx, dy);
        }
        this.invalidate();
      });
      for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
        listen(name, event => {
          if (!this.pointers.delete(event.pointerId)) return;
          this.pauseOrbit();
          const tap = this.tap;
          this.tap = null;
          if (!this.pointers.size && this.dragging) {
            this.dragging = false;
            c.classList.remove("is-dragging");
            this.invalidate();
          }
          if (name === "pointerup" && tap?.id === event.pointerId && tap.button === event.button) {
            const at = point(event);
            if (Math.hypot(at.x - tap.x, at.y - tap.y) >= 6) return;
            if (tap.button === 2) this.stepBack();
            else this.activate(at, event.pointerType === "touch");
          }
        });
      }
      listen("contextmenu", event => event.preventDefault());
      listen("wheel", event => {
        event.preventDefault();
        if (!this.framing || this.pointers.size || !event.deltaY || this.lost) return;
        const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.height : 1);
        this.zoomBy(Math.exp(clamp(-pixels * .0016, -1.3, 1.3)), point(event));
      }, {passive: false});
      listen("keydown", event => {
        if (this.transition || !this.framing || event.ctrlKey || event.altKey || event.metaKey) return;
        switch (event.key) {
          case "Enter": case " ": if (!event.repeat) this.activate(undefined, true); break;
          case "Escape": this.stepBack(); break;
          case "ArrowLeft": case "ArrowRight": this.rotateBy(event.key === "ArrowRight" ? .15 : -.15); break;
          case "ArrowUp": case "ArrowDown": {
            if (this.view !== "stack") return;
            const index = this.byId.get(this.floorId).slot + (event.key === "ArrowUp" ? 1 : -1);
            this.floorId = this.levels[clamp(index, 0, this.levels.length - 1)].floor.id;
            this.keyboardSelection = true;
            this.updateDescription();
            this.invalidate();
            break;
          }
          case "+": case "=": this.zoomBy(1.3); break;
          case "-": this.zoomBy(1 / 1.3); break;
          default: return;
        }
        this.pauseOrbit();
        event.preventDefault();
      });
      const syncMotion = () => {
        this.lastOrbitTime = null;
        this.orbiting = false;
        clearTimeout(this.orbitWake);
        if (!document.hidden) this.invalidate();
      };
      document.addEventListener("visibilitychange", syncMotion, {signal: this.abort.signal});
      this.reducedMotion.addEventListener("change", syncMotion, {signal: this.abort.signal});
      listen("webglcontextlost", event => {
        event.preventDefault();
        this.lost = true;
        this.tap = null;
        clearTimeout(this.orbitWake);
        this.lastOrbitTime = null;
        this.orbiting = false;
        cancelAnimationFrame(this.frame);
        this.frame = 0;
      });
      listen("webglcontextrestored", () => {
        this.levels.forEach(level => { level.gpu = null; level.motionGPU = null; level.displayMesh = null; });
        this.envelopeGPU = null;
        this.setupGL();
        this.lost = false;
        this.invalidate();
      });
      this.observer = new ResizeObserver(() => this.invalidate());
      this.observer.observe(c);
    }
    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      cancelAnimationFrame(this.frame);
      clearTimeout(this.orbitWake);
      if (window.cancelIdleCallback) cancelIdleCallback(this.warmup);
      else clearTimeout(this.warmup);
      this.abort.abort();
      this.observer.disconnect();
      const gl = this.gl;
      for (const mesh of [...this.levels.flatMap(l => [l.gpu, l.motionGPU]), this.envelopeGPU]) {
        if (!mesh) continue;
        releaseMesh(gl, mesh);
      }
      gl.deleteProgram(this.program);
      this.studio.dispose();
      this.picker.dispose();
      this.levels.forEach(l => { l.gpu = null; });
      this.envelopeGPU = null;
      if (--this.scene.users === 0) {
        this.scene.geometry.length = 0;
        sceneCache.delete(this.dataset);
      }
    }
  }
  window.MallRenderer = MallRenderer;
})();
