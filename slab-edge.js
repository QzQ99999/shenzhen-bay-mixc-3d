/* Rounded top and bottom rims of a floor plate. Positions are in source metres. */
(() => {
  "use strict";
  const cache = new WeakMap();
  const steps = 4;
  const crease = Math.cos(35 * Math.PI / 180);
  const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

  function curveSitePerimeter(feature, polygon) {
    // These survey stations clip the exposed end of the site beside the towers.
    // Different floors meet the same boundary at different points.
    const site = window.MALL_DATA?.floors.find(floor => floor.id === "L1")?.site;
    const arc = site?.boundary?.slice(2, 10);
    if (!arc?.length) return polygon;
    const points = polygon.rings[0].map(id => polygon.points[id]);
    function onArc([x, y]) {
      return arc.slice(1).some(([bx, by], i) => {
        const [ax, ay] = arc[i], dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(x - ax - t * dx, y - ay - t * dy) < .025;
      });
    }
    const marked = points.map(onArc);
    const first = marked.findIndex((hit, i) => hit && !marked[(i + marked.length - 1) % marked.length]);
    if (first < 0) return polygon;
    let count = 1;
    while (marked[(first + count) % marked.length]) count++;
    if (count < 3) return polygon;

    // Start on the unchanged part so the continuous curved span never crosses the array seam.
    const start = (first + count + Math.floor((points.length - count) / 2)) % points.length;
    const ring = points.slice(start).concat(points.slice(0, start));
    const begin = (first - start + points.length) % points.length;
    const length = ring.map((p, i) => {
      const q = ring[(i + 1) % ring.length];
      return Math.hypot(q[0] - p[0], q[1] - p[1]);
    });
    function along(id, direction, distance) {
      let remaining = distance, edge = direction > 0 ? id : id - 1;
      while (remaining > length[edge]) {
        remaining -= length[edge];
        edge = (edge + direction + ring.length) % ring.length;
      }
      const a = ring[edge], b = ring[(edge + 1) % ring.length];
      const dx = (b[0] - a[0]) / length[edge], dy = (b[1] - a[1]) / length[edge];
      const offset = direction > 0 ? remaining : length[edge] - remaining;
      return {x: a[0] + dx * offset, y: a[1] + dy * offset, dx, dy, edge};
    }
    const end = begin + count - 1;
    const entryLength = Math.min(34, length[begin] / 2);
    const exitLength = Math.min(34, length[end - 1] / 2);
    const startJoin = along(begin, -1, 28), enterArc = along(begin, 1, entryLength);
    const leaveArc = along(end, -1, exitLength), endJoin = along(end, 1, 28);
    const rounded = ring.slice(0, startJoin.edge + 1);
    rounded.push([startJoin.x, startJoin.y]);
    function cubic(a, b, handleA, handleB) {
      const ax = a.x + a.dx * handleA, ay = a.y + a.dy * handleA;
      const bx = b.x - b.dx * handleB, by = b.y - b.dy * handleB;
      const angle = Math.acos(Math.max(-1, Math.min(1, a.dx * b.dx + a.dy * b.dy)));
      const segments = Math.max(4, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2), Math.ceil(angle / .025));
      for (let j = 1; j <= segments; j++) {
        const t = j / segments, u = 1 - t;
        rounded.push([
          u*u*u*a.x + 3*u*u*t*ax + 3*u*t*t*bx + t*t*t*b.x,
          u*u*u*a.y + 3*u*u*t*ay + 3*u*t*t*by + t*t*t*b.y
        ]);
      }
    }
    // Round both intersections with the site's long straight sides. Across the middle
    // interpolate the survey stations so shops built right up to the arc remain supported.
    cubic(startJoin, enterArc, 28 * 2 / 3, entryLength * 2 / 3);
    const knots = [enterArc];
    for (let i = begin + 1; i < end; i++) {
      const [x, y] = ring[i];
      const dx = (x - ring[i - 1][0]) / length[i - 1] + (ring[i + 1][0] - x) / length[i];
      const dy = (y - ring[i - 1][1]) / length[i - 1] + (ring[i + 1][1] - y) / length[i];
      const len = Math.hypot(dx, dy);
      knots.push({x, y, dx: dx / len, dy: dy / len});
    }
    knots.push(leaveArc);
    for (let i = 1; i < knots.length; i++) {
      const a = knots[i - 1], b = knots[i], handle = Math.hypot(b.x - a.x, b.y - a.y) / 3;
      cubic(a, b, handle, handle);
    }
    cubic(leaveArc, endJoin, exitLength * 2 / 3, 28 * 2 / 3);
    rounded.push(...ring.slice(endJoin.edge + 1));
    return window.MallInterior.polygon({rings: [rounded, ...feature.rings.slice(1)]});
  }

  // The four corners of a rim patch are ordered counter-clockwise in plan.
  function outside(a, b) {
    for (let i = 0; i < 4; i++) {
      const p = a[i], q = a[(i + 1) % 4];
      if (b.every(v => cross(p, q, v) < -1e-10)) return true;
    }
    return false;
  }

  function innerBoundary(points, edges, corners) {
    // Keep neighbouring mitres in order, even around the end of a very short edge.
    for (const {a, b, nx, ny, length} of edges) {
      for (const [id, direction] of [[a, 1], [b, -1]]) {
        const c = corners[id];
        const along = direction * (-ny * c.dx + nx * c.dy);
        if (along > 0) c.scale = Math.min(c.scale, .44 * length / along);
      }
    }
    // A large concave plan or a hole can approach another perimeter more closely
    // than the nominal radius. Reduce only the two colliding patches.
    for (let attempt = 0; attempt < 28; attempt++) {
      const inset = points.map(([x, y], i) => {
        const c = corners[i];
        return c ? [Math.fround(x + c.dx * c.scale), Math.fround(y + c.dy * c.scale)] : [x, y];
      });
      const patches = edges.map(({a, b}) => {
        const quad = [points[a], points[b], inset[b], inset[a]];
        const xs = quad.map(p => p[0]), ys = quad.map(p => p[1]);
        return {a, b, quad, left: Math.min(...xs), right: Math.max(...xs),
          low: Math.min(...ys), high: Math.max(...ys)};
      }).sort((a, b) => a.left - b.left);
      const narrow = new Set();
      for (let i = 0; i < patches.length; i++) {
        const p = patches[i];
        if (p.quad.some((v, k, q) => cross(v, q[(k + 1) % 4], q[(k + 2) % 4]) <= 0)) {
          narrow.add(p.a); narrow.add(p.b);
        }
        for (let j = i + 1; j < patches.length && patches[j].left <= p.right; j++) {
          const q = patches[j];
          if (p.a === q.b || p.b === q.a || q.low > p.high || q.high < p.low) continue;
          if (!outside(p.quad, q.quad) && !outside(q.quad, p.quad)) {
            narrow.add(p.a); narrow.add(p.b); narrow.add(q.a); narrow.add(q.b);
          }
        }
      }
      if (!narrow.size) return inset;
      for (const id of narrow) corners[id].scale *= .5;
    }
    return null;
  }

  function triangulateInset(polygon, inset, corners) {
    const {cap, rings} = polygon;
    // Preserve imported triangulation whenever its diagonals remain inside the face.
    let valid = true;
    for (let i = 0; i < cap.length; i += 3) {
      if (cross(inset[cap[i]], inset[cap[i + 1]], inset[cap[i + 2]]) <= 0) { valid = false; break; }
    }
    if (valid) return cap;
    // Some source cap diagonals end inside a narrow bend after the edge moves.
    // Retriangulate the inset with every original hole and surviving boundary vertex.
    const ids = [], holes = [];
    for (const ring of rings) {
      if (ids.length) holes.push(ids.length);
      for (const id of ring) if (corners[id]) ids.push(id);
    }
    const triangles = window.earcut(ids.flatMap(id => inset[id]), holes, 2).map(i => ids[i]);
    for (let i = 0; i < triangles.length; i += 3) {
      const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2];
      if (cross(inset[a], inset[b], inset[c]) < 0) { triangles[i + 1] = c; triangles[i + 2] = b; }
    }
    return triangles;
  }

  function build(feature, polygon, bottom, top) {
    if (feature.kind !== "slab" || !(top > bottom) || !polygon.sides.length) return null;
    const cached = cache.get(feature);
    if (cached && cached.bottom === bottom && cached.top === top) return cached.mesh;
    polygon = curveSitePerimeter(feature, polygon);
    const {points, sides} = polygon;
    const depth = Math.min((top - bottom) * .42, 2.7);
    const width = Math.min(2.7, Math.max(.85, (top - bottom) * .38));
    const edges = [], before = [], after = [];
    for (let i = 0; i < sides.length; i += 2) {
      const a = sides[i], b = sides[i + 1];
      if (after[a] || before[b]) return null;
      const dx = points[b][0] - points[a][0], dy = points[b][1] - points[a][1];
      const length = Math.hypot(dx, dy);
      const edge = {a, b, nx: dy / length, ny: -dx / length, length};
      edges.push(edge);
      after[a] = before[b] = edge;
    }
    const corners = after.map((out, i) => {
      const prev = before[i], dot = out.nx * prev.nx + out.ny * prev.ny;
      const mx = out.nx + prev.nx, my = out.ny + prev.ny;
      // Limit the length of the bisector at an acute point, not the neighbouring curve.
      const factor = width / Math.max(1 + dot, .5 * Math.hypot(mx, my), 1e-8);
      return {dx: -mx * factor, dy: -my * factor, scale: 1, smooth: dot >= crease,
        nx: mx / (Math.hypot(mx, my) || 1), ny: my / (Math.hypot(mx, my) || 1)};
    });
    const inset = innerBoundary(points, edges, corners);
    if (!inset) return null;
    const cap = triangulateInset(polygon, inset, corners);
    const positions = [], normals = [], indices = [];
    function vertex(x, y, z, nx, ny, nz) {
      positions.push(x, y, z); normals.push(nx, ny, nz);
    }
    for (const [x, y] of inset) vertex(x, y, top, 0, 0, 1);
    for (const [x, y] of inset) vertex(x, y, bottom, 0, 0, -1);
    for (let i = 0; i < cap.length; i += 3) {
      const a = cap[i], b = cap[i + 1], c = cap[i + 2], n = points.length;
      indices.push(a, b, c, n + c, n + b, n + a);
    }
    for (const edge of edges) {
      const start = positions.length / 3;
      // Sweep from the underside over the vertical side and onto the upper face.
      for (const sign of [-1, 1]) {
        for (let k = 0; k <= steps; k++) {
          const step = sign < 0 ? steps - k : k;
          const angle = step * Math.PI / (2 * steps);
          const cs = step === steps ? 0 : Math.cos(angle), sn = Math.sin(angle);
          for (const id of [edge.a, edge.b]) {
            const [x, y] = points[id], [ix, iy] = inset[id], c = corners[id];
            const nx = c.smooth ? c.nx : edge.nx, ny = c.smooth ? c.ny : edge.ny;
            // Elliptic bevels on thin plates need the normal of the ellipse.
            const dx = depth * cs, dz = width * sn, length = Math.hypot(dx, dz);
            const z = sign > 0 ? top - depth * c.scale * (1 - sn) : bottom + depth * c.scale * (1 - sn);
            vertex(ix + (x - ix) * cs, iy + (y - iy) * cs, z, nx * dx / length, ny * dx / length, sign * dz / length);
          }
        }
      }
      for (let i = 0; i < 2 * steps + 1; i++) {
        const a = start + 2 * i;
        indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    const mesh = {positions, normals, indices};
    cache.set(feature, {bottom, top, mesh});
    return mesh;
  }
  window.MallSlabEdge = {build};
})();
