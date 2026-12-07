(() => {
  "use strict";

  const ns = "http://www.w3.org/2000/svg";
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  // Intersect the projected plate outline with a horizontal or vertical line.
  function crossSection(outline, axis, at) {
    const other = axis === "x" ? "y" : "x";
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i], b = outline[(i + 1) % outline.length];
      const start = a[axis], end = b[axis];
      if (start === end || at < Math.min(start, end) || at > Math.max(start, end)) continue;
      const v = a[other] + (b[other] - a[other]) * (at - start) / (end - start);
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
    return [low, high];
  }

  class MallFloorLabels {
    constructor(svg, renderer) {
      this.svg = svg;
      this.renderer = renderer;
      svg.replaceChildren();
      this.rows = renderer.levels.map(level => {
        const group = document.createElementNS(ns, "g");
        const line = document.createElementNS(ns, "path");
        const text = document.createElementNS(ns, "text");
        line.setAttribute("class", "floor-label-leader");
        text.setAttribute("class", "floor-label-name");
        text.setAttribute("dominant-baseline", "central");
        text.textContent = level.floor.id;
        group.append(line, text);
        svg.append(group);
        const outline = level.hull.map(([x, y]) => [
          x * renderer.span + renderer.center[0], y * renderer.span + renderer.center[1]
        ]);
        return {level, group, line, text, outline, side: 1, width: 8.5 * level.floor.id.length};
      }).reverse();
      this.hits = [];
    }

    update() {
      const r = this.renderer, {width, height} = r;
      const opacity = clamp((r.spread - .58) / .32, 0, 1) * clamp(1 - r.focus / .17, 0, 1);
      this.hits.length = 0;
      if (!opacity || !width || !height) {
        if (this.svg.style.display !== "none") this.svg.style.display = "none";
        return;
      }
      this.svg.style.display = "";
      this.svg.style.opacity = opacity;
      const placed = [];
      const pad = Math.min(10, height / 3);
      for (const row of this.rows) {
        const {level} = row;
        row.group.style.display = "none";
        if (!level.travel) continue;
        let elevation = level.floor.surface;
        if (Number.isFinite(level.guideTop) && level.guideTravel) {
          const extraRise = level.guideTravel[2] - level.travel[2];
          elevation = (level.guideTop + extraRise / r.heightScale(level)) * r.span;
        }
        const points = row.outline.map(([x, y]) => r.project(x, y, level.floor.id, elevation))
          .filter(p => p.visible || p.x !== 0 || p.y !== 0);
        if (points.length < 3) continue;
        const xs = points.map(p => p.x), ys = points.map(p => p.y);
        const left = Math.min(...xs), right = Math.max(...xs);
        const top = Math.min(...ys), bottom = Math.max(...ys);
        if (right < 0 || left > width || bottom <= 0 || top >= height || bottom <= top || right <= left) continue;

        // Prefer the right edge; switch only when the other side has clear space.
        // Hysteresis keeps labels on the same side during a slow orbit.
        const needed = row.width + 22;
        if (row.side === 1 && width - right < needed && left > needed + 12) row.side = -1;
        else if (row.side === -1 && width - right > needed + 12) row.side = 1;
        const onRight = row.side === 1;
        // Use a narrow slice of the silhouette, then meet its outer edge. This avoids
        // jumping between both ends of a long straight side as the camera rotates.
        const inset = Math.min(7, (right - left) * .06);
        const slice = crossSection(points, "x", onRight ? right - inset : left + inset);
        if (!Number.isFinite(slice[0])) continue;
        const y = clamp((slice[0] + slice[1]) / 2, Math.max(0, top), Math.min(height, bottom));
        const edge = crossSection(points, "y", y);
        if (!Number.isFinite(edge[0])) continue;
        const x = clamp(onRight ? edge[1] : edge[0], 0, width);
        const labelLeft = clamp(onRight ? x + 22 : x - 22 - row.width, 6, Math.max(6, width - row.width - 6));
        placed.push({row, x, y, labelLeft, labelRight: labelLeft + row.width, labelY: clamp(y, pad, height - pad)});
      }

      // Keep the storey order in neighbouring columns. Unrelated wings can keep
      // their own heights, even if two labels fall on the same screen row.
      const spacing = Math.min(21, (height - 2 * pad) / Math.max(1, placed.length - 1));
      const overlaps = (a, b) => a.labelRight + 8 > b.labelLeft && b.labelRight + 8 > a.labelLeft;
      for (let i = 0; i < placed.length; i++) {
        const item = placed[i];
        for (let j = 0; j < i; j++) {
          if (overlaps(item, placed[j])) item.labelY = Math.max(item.labelY, placed[j].labelY + spacing);
        }
      }
      for (let i = placed.length - 1; i >= 0; i--) {
        const item = placed[i];
        item.labelY = Math.min(item.labelY, height - pad);
        for (let j = i + 1; j < placed.length; j++) {
          if (overlaps(item, placed[j])) item.labelY = Math.min(item.labelY, placed[j].labelY - spacing);
        }
        const {row, x, y, labelLeft, labelRight, labelY} = item;
        const end = row.side === 1 ? labelLeft - 4 : labelRight + 4;
        const elbow = end - row.side * 5;
        row.line.setAttribute("d", row.side * (end - x) > 5 ? `M${x} ${y} L${elbow} ${labelY} H${end}` : "");
        row.text.setAttribute("x", labelLeft);
        row.text.setAttribute("y", labelY);
        row.group.style.display = "";
        this.hits.push(item);
      }
    }

    pick(x, y) {
      if (this.renderer.view !== "stack" || this.renderer.transition) return null;
      const hit = this.hits.find(item =>
        x >= item.labelLeft - 5 && x <= item.labelRight + 5 && Math.abs(y - item.labelY) <= 9);
      return hit?.row.level.floor.id ?? null;
    }
  }

  window.MallFloorLabels = MallFloorLabels;
})();
