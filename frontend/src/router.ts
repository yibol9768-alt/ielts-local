import { createRouter, createWebHashHistory } from "vue-router";
import { decideStart } from "./lib/firstrun";
import { IS_WEB } from "./web/session";
import { authState, initAuth, onAuthChange } from "./lib/auth";

// 路由表见 reports/pm/PM-SPEC.md §3.3。nav 是侧栏高亮用的分组键。
export const router = createRouter({
  history: createWebHashHistory(),
  scrollBehavior: () => ({ left: 0, top: 0 }),
  routes: [
    { path: "/", redirect: "/today" },
    { path: "/login", name: "login", component: () => import("./views/WebLogin.vue"), meta: { chrome: "none", title: "登录" } },
    { path: "/welcome", name: "welcome", component: () => import("./views/WelcomeView.vue"), meta: { chrome: "none", title: "欢迎" } },
    { path: "/today", name: "today", component: () => import("./views/CoachToday.vue"), meta: { chrome: "app", nav: "today", title: "今天" } },
    { path: "/plan", name: "plan", component: () => import("./views/CoachPlan.vue"), meta: { chrome: "app", nav: "plan", title: "计划" } },
    { path: "/diagnosis", redirect: () => ({ path: "/stats", query: { tab: "ability" } }) },
    { path: "/coach", name: "coach", component: () => import("./views/CoachChat.vue"), meta: { chrome: "app", nav: "coach", title: "教练" } },
    { path: "/library", name: "library", component: () => import("./views/LibraryView.vue"), meta: { chrome: "app", nav: "library", title: "阅读 · 听力" } },
    { path: "/downloads", alias: "/packs", name: "downloads", component: () => import("./views/DownloadsView.vue"), meta: { chrome: "app", nav: "packs", title: "题包" }, beforeEnter: () => (IS_WEB ? "/library" : true) },
    { path: "/writing", name: "writing", component: () => import("./views/WritingView.vue"), meta: { chrome: "app", nav: "writing", title: "写作" } },
    { path: "/write/review/:attemptId", name: "write-review", component: () => import("./views/WriteReview.vue"), meta: { chrome: "none", title: "写作复盘" } },
    { path: "/write/:unitId", name: "write", component: () => import("./views/WriteExam.vue"), meta: { chrome: "none", title: "写作" } },
    { path: "/speaking/t/:id", name: "speaking-topic", component: () => import("./views/SpeakingTopic.vue"), meta: { chrome: "app", nav: "speaking", title: "口语话题" } },
    { path: "/speaking/review", name: "speaking-review", component: () => import("./views/SpeakingTaskReview.vue"), meta: { chrome: "app", nav: "speaking", title: "口语复盘" } },
    { path: "/speaking/practice", name: "speaking-practice", component: () => import("./views/SpeakingPractice.vue"), meta: { chrome: "none", title: "口语练习" } },
    { path: "/speaking", name: "speaking", component: () => import("./views/SpeakingView.vue"), meta: { chrome: "app", nav: "speaking", title: "口语" } },
    { path: "/vocab", name: "vocab", component: () => import("./views/VocabHome.vue"), meta: { chrome: "app", nav: "vocab", title: "单词" } },
    { path: "/vocab/words", name: "vocab-words", component: () => import("./views/VocabWords.vue"), meta: { chrome: "app", nav: "vocab", title: "单词本" } },
    { path: "/vocab/study", name: "vocab-study", component: () => import("./views/VocabStudy.vue"), meta: { chrome: "none", title: "背单词" } },
    { path: "/mock", name: "mock", component: () => import("./views/MockCenterView.vue"), meta: { chrome: "app", nav: "mock", title: "模考" } },
    { path: "/mistakes/drill", name: "mistake-drill", component: () => import("./views/MistakeDrillView.vue"), meta: { chrome: "none", title: "错题专项重刷" } },
    { path: "/stats", name: "stats", component: () => import("./views/StatsView.vue"), meta: { chrome: "app", nav: "stats", title: "报告" } },
    { path: "/membership", name: "membership", component: () => import("./views/MembershipView.vue"), meta: { chrome: "app", nav: "membership", title: "AI 算力" } },
    { path: "/admin", name: "admin", component: () => import("./views/AdminConsoleView.vue"), meta: { chrome: "app", nav: "admin", title: "运维管理" } },
    // 题包管理只在「题包」页：旧链接 /settings?section=packs 转过去
    { path: "/settings", name: "settings", component: () => import("./views/SettingsView.vue"), meta: { chrome: "app", nav: "settings", title: "设置" }, beforeEnter: (to) => (to.query.section === "packs" ? "/downloads" : true) },
    { path: "/exam/:unitId", name: "exam", component: () => import("./views/ExamView.vue"), meta: { chrome: "none", title: "做题" } },
    { path: "/review/:resultId", name: "review", component: () => import("./views/ReviewView.vue"), meta: { chrome: "none", title: "解析" } },
    { path: "/intensive/:unitId", name: "intensive", component: () => import("./views/IntensiveView.vue"), meta: { chrome: "none", title: "精读" } },
    { path: "/:p(.*)*", redirect: "/today" }
  ]
});

// 首次使用：只在应用启动后第一次进 "/" 时判断一次（PM-SPEC §1.3），之后不再强制跳转
let decided = false;
/** 网页版登录成功后：重新做一次“首次使用”判断（新账号进引导） */
export function resetStartDecision() { decided = false; }
// 网页版：学习数据都在账号里，没登录就先去登录页
const signedIn = () => authState.status === "signedIn" || authState.status === "offline";
// 做题 / 写作页具备页内被动 401 失效提示、本机草稿保留与原位重登能力，被动过期时不强踢离页
const INLINE_EXPIRED_ROUTES = new Set(["exam", "write"]);
export function shouldRedirectOnAuthChange(routeName: string | symbol | null | undefined, status = authState.status): boolean {
  if (status === "signedIn" || status === "offline") return false;
  if (routeName === "login") return false;
  if (status === "expired" && INLINE_EXPIRED_ROUTES.has(String(routeName || ""))) return false;
  return true;
}
if (IS_WEB) {
  router.beforeEach(async (to) => {
    if (to.name === "login") return true;
    await initAuth();
    return signedIn() ? true : { path: "/login", query: to.fullPath && to.fullPath !== "/" ? { to: to.fullPath } : {} };
  });
  onAuthChange(() => {
    const cur = router.currentRoute.value;
    if (shouldRedirectOnAuthChange(cur.name)) void router.replace({ path: "/login", query: { to: cur.fullPath } });
  });
}
router.beforeEach(async (to) => {
  if (decided) return true;
  decided = true;
  if (to.redirectedFrom?.path !== "/" && to.path !== "/") return true;
  const dest = await decideStart().catch(() => null);
  return dest && dest !== to.path ? dest : true;
});
router.afterEach((to) => { document.title = to.meta.title && to.name !== "library" ? `${to.meta.title} · 雅思训练` : "雅思训练"; });
