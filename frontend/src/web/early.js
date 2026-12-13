// 网页版首帧脚本：构建时由 vite.config.ts 的 web-shell 插件内联进 index.html（CSP 按内容哈希放行），不走网络。
// 1) 定好明暗（同 public/theme-boot.js）；2) 不等主程序下载完，立刻发首屏数据合包请求（/v1/web/boot），
// 同时读本机上次的合包快照（先显示、后台刷新）；3) 预加载当前页面的代码块；4) 口语页提前拉题库。
// __ROUTES__ 由插件替换成 { 页面: [代码块文件…] }。这里只能用老语法（iOS 15 Safari 也要能跑）。
(function () {
  try {
    var p = JSON.parse(localStorage.getItem("trainer.prefs.v1") || "{}");
    var t = p.theme || "system";
    var dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  } catch (e) { document.documentElement.dataset.theme = "light"; }
  try {
    var ROUTES = __ROUTES__;
    var api = "/web/api";
    var h = location.hash || "";
    var uid = null;
    try { uid = localStorage.getItem("trainer.web.uid"); } catch (e) { /* 隐私模式 */ }
    var page = /^#\/speaking(\/|\?|$)/.test(h) ? "speaking" : /^#\/library/.test(h) ? "library"
      : /^#\/(today)?(\?|$)/.test(h) || h === "" || h === "#" ? "today" : /^#\/login/.test(h) ? "login" : "";
    var W = window.__ieltsBoot = { page: page, t0: Date.now(), uid: uid };
    var head = document.head;
    var preload = function (files) {
      for (var i = 0; files && i < files.length; i++) {
        var l = document.createElement("link");
        if (/\.css$/.test(files[i])) { l.rel = "preload"; l.as = "style"; } else { l.rel = "modulepreload"; }
        l.href = "/web/" + files[i];
        head.appendChild(l);
      }
    };
    preload(ROUTES[page]);
    if (!uid) preload(ROUTES.login);   // 没在这台设备登录过：多半要先进登录页
    if (page === "login") return;
    var boot = function () { return fetch(api + "/v1/web/boot?page=" + page, { credentials: "same-origin", cache: "no-store" }); };
    var refresh = function () {
      var run = function () {
        return fetch(api + "/v1/auth/refresh", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: "{}" })
          .then(function (r) { return r.ok; }, function () { return false; });
      };
      return navigator.locks && navigator.locks.request ? navigator.locks.request("ielts-web-refresh", run) : run();
    };
    W.fresh = boot().then(function (r) {
      // 访问令牌过期（Cookie 已删或到期）：刷新一次再取
      if (r.status === 401) return refresh().then(function (ok) { return ok ? boot() : r; });
      return r;
    }).then(function (r) { return r.status === 200 ? r.json() : r.status === 401 ? r.json().then(function (j) { return { responses: { "/v1/auth/me": { status: 401, body: j } } }; }) : null; })
      .catch(function () { return null; });
    if (uid && self.caches) {
      W.stale = caches.open("ielts-web-data").then(function (c) { return c.match("/web/__boot/" + page); })
        .then(function (r) { return r ? r.json() : null; }).catch(function () { return null; });
    }
    if (page === "speaking") {
      W.topics = fetch("/web/data/speaking-topics.js", { credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    }
  } catch (e) { /* 失败就走原来的逐个请求 */ }
})();
