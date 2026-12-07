/* The indoor guide stores each label at its own point and height in source metres. */
(() => {
  "use strict";

  const family = 'Inter, "PingFang SC", "Microsoft YaHei", Arial, sans-serif';
  const styles = {
    text:    {font: `400 14px ${family}`, height: 17, color: "#263031"},
    shop:    {font: `400 12px ${family}`, height: 15, color: "#263032"},
    service: {font: `400 12px ${family}`, height: 15, color: "#304342"},
    parking: {font: `400 11px ${family}`, height: 14, color: "#374144"}
  };
  const cellSize = 64;

  function priority(label) {
    if (label.kind === "text") return 0;
    if (label.kind === "shop") return label.unit || !/^[A-Z]*\d+[A-Z\d-]*$/i.test(label.name) ? 1 : 3;
    return label.kind === "service" ? 2 : 4;
  }

  function reserve(occupied, cols, box) {
    const cells = [];
    const firstCol = Math.floor(box.left / cellSize), lastCol = Math.floor(box.right / cellSize);
    const lastRow = Math.floor(box.bottom / cellSize);
    for (let row = Math.floor(box.top / cellSize); row <= lastRow; row++) {
      for (let col = firstCol; col <= lastCol; col++) {
        const key = row * cols + col;
        if (occupied[key]?.some(b => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top)) return false;
        cells.push(key);
      }
    }
    for (const key of cells) (occupied[key] ??= []).push(box);
    return true;
  }

  class MallInnerLabels {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.floor = null;
      this.entries = [];
      this.painted = false;
    }

    setFloor(floor) {
      this.floor = floor;
      this.entries = floor.labels.map(label => {
        const style = styles[label.kind] || styles.shop;
        this.ctx.font = style.font;
        return {label, style, width: Math.ceil(this.ctx.measureText(label.name).width),
          rank: priority(label)};
      }).sort((a, b) => a.rank - b.rank);
    }

    draw(r) {
      const {canvas, ctx} = this;
      if (!ctx) return;
      if (r.focus <= .68 || r.spread !== 1) {
        if (this.painted) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        this.painted = false;
        return;
      }

      const floor = r.byId.get(r.floorId).floor;
      if (this.floor !== floor) this.setFloor(floor);
      if (canvas.width !== r.canvas.width) canvas.width = r.canvas.width;
      if (canvas.height !== r.canvas.height) canvas.height = r.canvas.height;
      ctx.setTransform(canvas.width / r.width, 0, 0, canvas.height / r.height, 0, 0);
      ctx.clearRect(0, 0, r.width, r.height);
      const amount = (r.focus - .68) / .32;
      ctx.globalAlpha = amount * amount * (3 - 2 * amount);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      this.painted = true;

      const cols = Math.ceil(r.width / cellSize);
      const occupied = [];
      const padding = r.scale >= 3 ? 3 : 5;
      const visible = [];
      let nearest = -1, nearestDistance = 24 * 24;
      for (const entry of this.entries) {
        const {label} = entry;
        const p = r.project(label.x, label.y, floor.id, label.z);
        if (!p.visible) continue;
        if (r.scale >= 8) {
          const distance = (p.x - r.width / 2) ** 2 + (p.y - r.height / 2) ** 2;
          if (distance < nearestDistance) {
            nearest = visible.length;
            nearestDistance = distance;
          }
        }
        visible.push({entry, p});
      }
      // At high zoom, centering a crowded POI makes its name readable first.
      if (nearest > 0) visible.unshift(visible.splice(nearest, 1)[0]);
      for (const {entry, p} of visible) {
        const {label, style, width} = entry;
        const half = width / 2;
        const box = {
          left: p.x - half - padding, right: p.x + half + padding,
          top: p.y - style.height / 2 - 2, bottom: p.y + style.height / 2 + 2
        };
        if (box.left < 0 || box.top < 0 || box.right >= r.width || box.bottom >= r.height) continue;
        if (!reserve(occupied, cols, box)) continue;
        ctx.font = style.font;
        ctx.fillStyle = style.color;
        ctx.fillText(label.name, p.x, p.y);
      }
    }
  }
  window.MallInnerLabels = MallInnerLabels;
})();
