/* Shared by the WebGL viewer and the GLB assembly. XY is east/south, Z is up. */
(() => {
  "use strict";

  const siteBackdrops = new Set(["B1", "B1M", "L2", "L3", "L4"]);
  // The assembled shell already contains the L2 promenade deck and edging
  // clipped to the site. The guide keeps their full extent into adjacent blocks.
  const promenadeGuide = new Set(["b9qO1JIkg0", "BmlGqZc4YU"]);
  function partOffset(floor, feature) {
    if (feature.mapLabelBackdrop) return null;
    if (floor.id === "L2" && promenadeGuide.has(feature.id)) return null;
    if (feature.kind !== "slab") return 0;
    if (feature.siteBackdrop) return null;
    const rings = feature.rings;
    // These five maps each carry the site outline as well as their individual floor plates.
    if (siteBackdrops.has(floor.id) && feature.height === 8 && rings.length === 1) {
      let minX = Infinity,
        maxX = -Infinity;
      for (const [x] of rings[0]) {
        minX = Math.min(x, minX);
        maxX = Math.max(x, maxX);
      }
      if (maxX - minX > 1000) return null;
    }
    return floor.surface - 0.01 - feature.base - feature.height;
  }

  function layout(floors) {
    // The source list is in building order, including the B1 mezzanine between B1 and L1.
    const street = floors.findIndex((floor) => floor.id === "L1");
    const datums = [0];
    for (const floor of floors) datums.push(datums[datums.length - 1] + floor.height);
    const streetDatum = datums[Math.max(0, street)];
    const transforms = new Map();
    let nextSlabDepth = 0;
    for (let i = floors.length - 1; i >= 0; i--) {
      const floor = floors[i];
      let highest = floor.surface,
        thickestSlab = 0;
      for (const feature of floor.features) {
        const offset = partOffset(floor, feature);
        if (offset === null) continue;
        highest = Math.max(highest, feature.base + feature.height + offset);
        if (feature.kind === "slab") thickestSlab = Math.max(thickestSlab, feature.height);
      }
      // Guide extrusions are exaggerated. Scale them to fit below the next retained slab.
      const scale = (floor.height - nextSlabDepth) / Math.max(1, highest - floor.surface);
      const elevation = datums[i] - streetDatum - floor.surface * scale;
      transforms.set(floor.id, { elevation, scale });
      nextSlabDepth = (thickestSlab + 0.01) * scale;
    }
    return transforms;
  }

  const groundZ = -.035;
  // glTF only supports finite vertices. The interactive renderer extends this
  // same white ground plane to the horizon using homogeneous coordinates.
  function ground(floors) {
    const street = floors.find(floor => floor.id === "L1") || floors[0];
    const points = street.site?.boundary ?? street.features.flatMap(feature => feature.rings[0]);
    let left = Infinity, right = -Infinity, near = Infinity, far = -Infinity;
    for (const [x,y] of points) {
      left = Math.min(left,x); right = Math.max(right,x);
      near = Math.min(near,y); far = Math.max(far,y);
    }
    const extent = 2 * Math.max(right-left,far-near);
    const x = (left+right)/2, y = (near+far)/2;
    const positions = [x-extent,y-extent,groundZ, x+extent,y-extent,groundZ,
      x+extent,y+extent,groundZ, x-extent,y+extent,groundZ];
    return {parts:[{name:"白色地面",color:"#ffffff",mode:4,positions,indices:[0,1,2,0,2,3]}]};
  }

  window.MallAssembly = {layout,partOffset,groundZ,ground};
})();
