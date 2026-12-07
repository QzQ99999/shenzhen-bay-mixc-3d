(() => {
  "use strict";

  const canvas = document.getElementById("map");
  const message = document.getElementById("viewer-error");
  const labels = document.getElementById("map-labels");

  function showError(error) {
    console.error(error);
    labels.hidden = true;
    message.textContent = /webgl/i.test(error?.message || "")
      ? "此浏览器无法启动 WebGL 2。请启用图形加速，再重新打开页面。"
      : "模型未能显示。请确认项目文件完整，再刷新页面。";
    message.hidden = false;
  }

  try {
    new window.MallRenderer(canvas, window.MALL_DATA, {
      onError: showError,
      floorLabels: document.getElementById("floor-labels"),
      innerLabels: document.getElementById("inner-labels")
    });
    canvas.addEventListener("webglcontextlost", () => { labels.hidden = true; });
    canvas.addEventListener("webglcontextrestored", () => { labels.hidden = !message.hidden; });
  } catch (error) {
    showError(error);
  }
})();
