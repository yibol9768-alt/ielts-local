import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router";
import { initPrefs } from "./lib/prefs";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/exam.css";
import "./styles/ai.css";
import "./styles/review.css";

initPrefs();
window.trainer?.info().then((i) => { if (i.platform === "darwin") document.documentElement.dataset.platform = "darwin"; if (i.fakeMac) document.documentElement.dataset.fakeMac = "1"; }).catch(() => null);
createApp(App).use(router).mount("#app");
