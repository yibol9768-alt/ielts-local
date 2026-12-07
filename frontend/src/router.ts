import { createRouter, createWebHashHistory } from "vue-router";

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", redirect: "/today" },
    { path: "/today", name: "today", component: () => import("./views/CoachToday.vue"), meta: { chrome: "app", nav: "plan", title: "今天" } },
    { path: "/plan", name: "plan", component: () => import("./views/CoachPlan.vue"), meta: { chrome: "app", nav: "plan", title: "学习计划" } },
    { path: "/diagnosis", name: "diagnosis", component: () => import("./views/CoachDiagnosis.vue"), meta: { chrome: "app", nav: "diagnosis", title: "强弱项" } },
    { path: "/coach", name: "coach", component: () => import("./views/CoachChat.vue"), meta: { chrome: "app", nav: "coach", title: "教练" } },
    { path: "/library", name: "library", component: () => import("./views/LibraryView.vue"), meta: { chrome: "app", nav: "library", title: "题库" } },
    { path: "/downloads", name: "downloads", component: () => import("./views/DownloadsView.vue"), meta: { chrome: "app", nav: "downloads", title: "下载中心" } },
    { path: "/writing", name: "writing", component: () => import("./views/WritingView.vue"), meta: { chrome: "app", nav: "writing", title: "写作" } },
    { path: "/write/review/:attemptId", name: "write-review", component: () => import("./views/WriteReview.vue"), meta: { chrome: "none", title: "写作复盘" } },
    { path: "/write/:unitId", name: "write", component: () => import("./views/WriteExam.vue"), meta: { chrome: "none", title: "写作" } },
    { path: "/speaking/t/:id", name: "speaking-topic", component: () => import("./views/SpeakingTopic.vue"), meta: { chrome: "app", nav: "speaking", title: "口语话题" } },
    { path: "/speaking/practice", name: "speaking-practice", component: () => import("./views/SpeakingPractice.vue"), meta: { chrome: "none", title: "口语练习" } },
    { path: "/speaking", name: "speaking", component: () => import("./views/SpeakingView.vue"), meta: { chrome: "app", nav: "speaking", title: "口语" } },
    { path: "/vocab", name: "vocab", component: () => import("./views/VocabHome.vue"), meta: { chrome: "app", nav: "vocab", title: "单词" } },
    { path: "/vocab/words", name: "vocab-words", component: () => import("./views/VocabWords.vue"), meta: { chrome: "app", nav: "vocab", title: "单词本" } },
    { path: "/vocab/study", name: "vocab-study", component: () => import("./views/VocabStudy.vue"), meta: { chrome: "none", title: "背单词" } },
    { path: "/stats", name: "stats", component: () => import("./views/StatsView.vue"), meta: { chrome: "app", nav: "stats", title: "统计" } },
    { path: "/settings", name: "settings", component: () => import("./views/SettingsView.vue"), meta: { chrome: "app", nav: "settings", title: "设置" } },
    { path: "/exam/:unitId", name: "exam", component: () => import("./views/ExamView.vue"), meta: { chrome: "none", title: "做题" } },
    { path: "/review/:resultId", name: "review", component: () => import("./views/ReviewView.vue"), meta: { chrome: "none", title: "解析" } },
    { path: "/:p(.*)*", redirect: "/library" }
  ]
});
router.afterEach((to) => { document.title = to.meta.title && to.name !== "library" ? `${to.meta.title} · 雅思训练` : "雅思训练"; });
