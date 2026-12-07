// 首帧前定好明暗与字号，避免闪白
(function () {
  try {
    var p = JSON.parse(localStorage.getItem("trainer.prefs.v1") || "{}");
    var t = p.theme || "system";
    var dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  } catch (e) { document.documentElement.dataset.theme = "light"; }
})();
