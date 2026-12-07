/* Shared cap and wall topology for WebGL and both glTF exports. East/south/up. */
(() => {
  "use strict";
  const cache = new WeakMap();

  function polygon(feature) {
    if (cache.has(feature)) return cache.get(feature);
    const points = [], rings = [], holes = [];
    for (const ring of feature.rings || []) {
      const ids = [];
      for (const point of ring) {
        // Triangulate in the same precision as the final GPU and glTF coordinates.
        const xy = [Math.fround(point[0]), Math.fround(point[1])];
        const last = points[ids[ids.length - 1]];
        if (last && last[0] === xy[0] && last[1] === xy[1]) continue;
        ids.push(points.length);
        points.push(xy);
      }
      const first = points[ids[0]], last = points[ids[ids.length - 1]];
      if (ids.length > 1 && first[0] === last[0] && first[1] === last[1]) {
        points.pop();
        ids.pop();
      }
      if (ids.length < 3) {
        points.length -= ids.length;
        if (!rings.length) break;
        continue;
      }
      if (rings.length) holes.push(ids[0]);
      rings.push(ids);
    }

    const source = feature.capIndices || window.earcut(points.flat(), holes, 2);
    const cap = [], boundary = new Map();
    const count = points.length;
    for (let i = 0; i < source.length; i += 3) {
      const a = source[i];
      let b = source[i + 1], c = source[i + 2];
      const p = points[a], q = points[b], r = points[c];
      const twiceArea = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
      if (twiceArea === 0) continue;
      if (twiceArea < 0) [b, c] = [c, b];
      cap.push(a, b, c);
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        if (!boundary.delete(v * count + u)) boundary.set(u * count + v, [u, v]);
      }
    }
    // Use exactly the boundary emitted by the triangulation. A cap can legally
    // skip collinear ring vertices. Reusing the unfiltered ring here leaves T-joints.
    const sides = Array.from(boundary.values()).flat();
    const result = {points, rings, cap, sides};
    cache.set(feature, result);
    return result;
  }
  window.MallInterior = {polygon};
})();
