/* The fitted shell is in the same metre-based east/south/up frame as the floors. */
(() => {
  "use strict";

  const districts = {A: "A区", B: "B区", B_annex: "B区附楼", Cwest: "C区西苑",
    Ceast: "C区东苑", D: "D区", Dapproach: "D区连接通道", culture: "文化广场",
    tower: "中国华润大厦", podium: "商业裙房", site: "万象城"};
  const surfaces = [
    {field: "wall", label: "外墙"},
    {field: "roof", label: "屋面"},
    {field: "soffit", label: "悬挑底面"},
    {field: "base", label: "底面"},
    {field: "cut", label: "边界切面"},
  ];

  function envelope() {
    const result = [];
    for (const building of window.MALL_ENVELOPE.buildings) {
      const name = (districts[building.group] || building.group) + " · " +
        building.roofHeight + "m · " + building.id;
      for (const {field, label} of surfaces) {
        const indices = building[field];
        if (indices?.length) result.push({name: name + " " + label, color: "#ededed", opacity: .4,
          mode: 4, positions: building.positions, indices});
      }
    }
    return window.MallSurface.smooth(result);
  }

  window.MallAssembly.envelope = envelope;
})();

