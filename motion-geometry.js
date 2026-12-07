/* Lower-detail indoor geometry for distant moving views. Source units are metres. */
(() => {
  "use strict";

  function segmentDistanceSquared(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.max(0, Math.min(1,
      ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared)) : 0;
    return (p[0] - a[0] - t * dx) ** 2 + (p[1] - a[1] - t * dy) ** 2;
  }

  function cross(a, b, p) {
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  }

  function area(ring) {
    let sum = 0;
    for (let i = 2; i < ring.length; i++) sum += cross(ring[0], ring[i - 1], ring[i]);
    return sum / 2;
  }

  function crossesItself(ring) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      for (let j = i + 2; j < ring.length; j++) {
        if (i === 0 && j === ring.length - 1) continue;
        const c = ring[j], d = ring[(j + 1) % ring.length];
        if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
            Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
        if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return true;
      }
    }
    return false;
  }

  function simplifyRing(ring, toleranceSquared) {
    if (ring.length <= 5) return ring;
    const first = ring[0], last = ring[ring.length - 1];
    const closed = first[0] === last[0] && first[1] === last[1];
    const count = closed ? ring.length - 1 : ring.length;
    let split = 0, longest = 0;
    for (let i = 1; i < count; i++) {
      const d = (ring[i][0] - first[0]) ** 2 + (ring[i][1] - first[1]) ** 2;
      if (d > longest) { longest = d; split = i; }
    }
    if (!split) return ring;

    // Simplify both arcs of the closed ring, including the last-to-first edge.
    const retained = new Set([0, split]);
    const segments = [[0, split], [split, count]];
    while (segments.length) {
      const [start, end] = segments.pop();
      let farthest = -1, maximum = toleranceSquared;
      for (let i = start + 1; i < end; i++) {
        const d = segmentDistanceSquared(ring[i], ring[start], ring[end % count]);
        if (d > maximum) { maximum = d; farthest = i; }
      }
      if (farthest >= 0) {
        retained.add(farthest);
        segments.push([start, farthest], [farthest, end]);
      }
    }
    if (retained.size < 3 || retained.size === count) return ring;
    const simplified = ring.filter((_, i) => retained.has(i));
    const originalArea = area(ring), newArea = area(simplified);
    if (!originalArea || Math.abs(1 - newArea / originalArea) > 0.12 || crossesItself(simplified)) return ring;
    if (closed) simplified.push(last);
    return simplified;
  }

  function floor(source, span) {
    const toleranceSquared = Math.min(0.8, span * 0.0007) ** 2;
    const features = source.features.map(feature => {
      // Keep the same rounded silhouette when the camera starts or stops moving.
      if (feature.kind === "slab") return feature;
      let result = feature;
      // Imported caps reference the original indices. Multiple rings can share very
      // narrow clearances, so preserve their exact boundaries and holes as well.
      if (feature.rings?.length === 1 && !feature.capIndices) {
        const ring = simplifyRing(feature.rings[0], toleranceSquared);
        if (ring !== feature.rings[0]) result = {...feature, rings: [ring]};
      }
      // In a distant view the parking paint and corridor overlays need only their top surface.
      if ((feature.kind === "parking" || feature.kind === "corridor") &&
          feature.height > 0 && feature.height <= 0.3 && Number.isFinite(feature.base)) {
        result = {...result, base: feature.base + feature.height, height: 0};
      }
      return result;
    });
    // The detailed transport meshes are constructed by a lazy getter on the source floor.
    return {...source, features, meshes: []};
  }

  window.MallMotionGeometry = {floor};
})();
