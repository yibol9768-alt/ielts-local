// 网页版：先装 window.trainer 的 HTTP 实现（桌面构建里 IS_WEB=false，什么也不做）
import "./web/install";
import { createApp, nextTick } from "vue";
import App from "./App.vue";
import { router } from "./router";
import { initPrefs } from "./lib/prefs";
import { installRootScrollGuard, resetPageScroll, resetRoot } from "./lib/scroll";
import { installMobileKeyboard } from "./lib/mobileKeyboard";
import { installMobileBack } from "./lib/mobileBack";
import { initCloudSync } from "./lib/cloudSync";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/exam.css";
import "./styles/ai.css";
import "./styles/review.css";
import "./styles/speaking.css";
import "./styles/coach.css";

// 平台 class：同步判断，避免首屏先按非 Mac 排版再跳动（真实 Mac 隐藏标题栏，左上红绿灯约占 80px）
const root = document.documentElement;
// 网页版没有原生标题栏和红绿灯：不加 is-mac（iPad 的 Safari 也报 Macintosh）
if (import.meta.env.VITE_WEB !== "1" && (/Mac/i.test(navigator.platform) || /Macintosh/.test(navigator.userAgent))) { root.dataset.platform = "darwin"; root.classList.add("is-mac"); }
else root.classList.add(/Win/i.test(navigator.platform) ? "is-win" : "is-linux");
if (import.meta.env.VITE_WEB === "1") { root.classList.add("is-web"); if (/iPhone|iPad|iPod/.test(navigator.userAgent)) root.classList.add("is-ios"); }
initPrefs();
window.trainer?.info().then((i) => { if (i.platform === "darwin") { root.dataset.platform = "darwin"; root.classList.add("is-mac"); } if (i.fakeMac) root.dataset.fakeMac = "1"; }).catch(() => null);
// 根层永不滚动（见 lib/scroll.ts）；换页后也确认一次
installRootScrollGuard();
installMobileKeyboard();
installMobileBack();
router.afterEach((to, from) => {
  if (to.path !== from.path && !to.query.focus) void nextTick(() => resetPageScroll());
  requestAnimationFrame(resetRoot);
});
createApp(App).use(router).mount("#app");
initCloudSync();
