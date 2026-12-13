// 网页版：Service Worker 注册，以及“先显示本机快照、后台拿到新数据后页面重读”（prefetch.ts 发出 trainer-web-fresh）。
import { IS_WEB } from "./session";
import "./web.css";

const SW_URL = "/web/sw.js";
const SW_SCOPE = "/web/";
const UPDATE_THROTTLE_MS = 30_000;

function isSwDisabled(): boolean {
  try { return localStorage.getItem("trainer.web.nosw") === "1"; } catch { return false; }
}

if (IS_WEB && typeof window !== "undefined") {
  window.addEventListener("trainer-web-fresh", () => {
    const name = String(location.hash.replace(/^#\/?/, "").split(/[/?]/)[0] || "today");
    // 只重读当前页面用到的共享状态；各页面都是响应式的，数据换了界面跟着更新
    if (name === "today" || name === "plan" || name === "coach") void import("../lib/coach").then((m) => m.loadCoach(true)).catch(() => null);
    if (name === "library" || name === "today" || name === "speaking") void import("../lib/library").then((m) => m.loadLibrary(true)).catch(() => null);
    if (name === "speaking") void import("../lib/speaking").then((m) => m.loadSpeaking(true)).catch(() => null);
  });
  // Service Worker：应用外壳和代码离线缓存，再次打开不走网络。localStorage["trainer.web.nosw"]="1" 可停用（排障用）
  const sw = navigator.serviceWorker;
  if (sw && location.protocol === "https:") {
    const start = () => setTimeout(() => {
      if (isSwDisabled()) { void sw.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())); return; }
      let reg: ServiceWorkerRegistration | null = null;
      let lastCheck = 0;

      const ensureRegistered = (): Promise<ServiceWorkerRegistration | null> =>
        sw.register(SW_URL, { scope: SW_SCOPE, updateViaCache: "none" })
          .then((r) => { reg = r; return r; })
          .catch(() => sw.getRegistration(SW_SCOPE).then((r) => { reg = r ?? null; return reg; }).catch(() => null));

      const checkUpdate = (force = false) => {
        if (isSwDisabled() || navigator.onLine === false) return;
        const now = Date.now();
        if (!force && now - lastCheck < UPDATE_THROTTLE_MS) return;
        lastCheck = now;
        if (reg) void reg.update().catch(() => null);
        else void ensureRegistered();
      };

      void ensureRegistered();
      // 接管后补齐可能被浏览器回收的静态代码；绝不因 controllerchange 主动刷新页面打断作答
      const fill = () => sw.controller?.postMessage("precache");
      if (sw.controller) fill();
      sw.addEventListener("controllerchange", fill);
      // 断网恢复或重新回到前台时触发静默更新检查，待新版全部资源就绪后下次重开生效
      window.addEventListener("online", () => checkUpdate(true));
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") checkUpdate(false);
      });
    }, 200);
    if (document.readyState === "complete") start(); else window.addEventListener("load", start, { once: true });
  }
}
