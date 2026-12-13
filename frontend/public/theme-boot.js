// 首帧前定好明暗、字号、阅读字体与状态栏 theme-color，避免首屏闪烁
(function () {
  var root = document.documentElement;
  try {
    var p = JSON.parse(localStorage.getItem("trainer.prefs.v1") || "{}");
    var t = p.theme || "system";
    var dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.textScale = p.textScale === "large" || p.textScale === "xl" ? p.textScale : "regular";
    root.dataset.readFont = p.readFont === "sans" ? "sans" : "serif";
    var color = dark ? "#161614" : "#F5F3EC";
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) {
      var media = metas[i].getAttribute("media") || "";
      var next = t === "system" ? (/dark/.test(media) ? "#161614" : /light/.test(media) ? "#F5F3EC" : color) : color;
      metas[i].setAttribute("content", next);
    }
  } catch (e) {
    root.dataset.theme = "light";
    root.dataset.textScale = "regular";
    root.dataset.readFont = "serif";
  }
})();
