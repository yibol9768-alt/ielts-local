import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router";
import { initPrefs } from "./lib/prefs";
import { installRootScrollGuard, resetRoot } from "./lib/scroll";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/exam.css";
import "./styles/ai.css";
import "./styles/review.css";
import "./styles/speaking.css";
import "./styles/coach.css";

// 平台 class：同步判断，避免首屏先按非 Mac 排版再跳动（真实 Mac 隐藏标题栏，左上红绿灯约占 80px）
const root = document.documentElement;
if (/Mac/i.test(navigator.platform) || /Macintosh/.test(navigator.userAgent)) { root.dataset.platform = "darwin"; root.classList.add("is-mac"); }
else root.classList.add(/Win/i.test(navigator.platform) ? "is-win" : "is-linux");
initPrefs();
window.trainer?.info().then((i) => { if (i.platform === "darwin") { root.dataset.platform = "darwin"; root.classList.add("is-mac"); } if (i.fakeMac) root.dataset.fakeMac = "1"; }).catch(() => null);
// 根层永不滚动（见 lib/scroll.ts）；换页后也确认一次
installRootScrollGuard();
router.afterEach(() => { requestAnimationFrame(resetRoot); });
createApp(App).use(router).mount("#app");
