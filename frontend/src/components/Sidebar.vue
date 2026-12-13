<script setup lang="ts">
import { IS_WEB } from "@/web/session";
// 侧栏（PM-SPEC §3.2 + C24 总合流）：
// 品牌标 + ⌘K 命令检索 → 今天 / 计划 / 报告 → 练习（阅读·听力、写作、口语、单词、全真模考）
// → 底部 问教练 / AI 算力 / 题包 / 问题反馈 / 运维管理（仅 admin）/ 设置 / 账号。
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "./ui/Icon.vue";
import BrandMark from "./ui/BrandMark.vue";
import CoachDrawer from "./CoachDrawer.vue";
import { allUnits, lib, loadLibrary } from "@/lib/library";
import { cs, loadCoach, refillAfterInstall } from "@/lib/coach";
import { drawer, openCoach } from "@/lib/coach/drawer";
import { openCommandPalette, openFeedbackDrawer } from "@/lib/appShell";
import { toast } from "@/lib/overlay";
import UpdateDialog from "./UpdateDialog.vue";
import { beUpd, checkUpdate, dismissBar, ignoreSmall, initBackendUpdate, initUiUpdate, openUpdateDialog, rolledBackNote, sidebarBar, smallReadyVersion, uiUpd } from "@/lib/updater";
import { authState, initAuth, maskPhone } from "@/lib/auth";

const route = useRoute();
const router = useRouter();
const PATHS: [string, RegExp][] = [
  ["today", /^\/today/],
  ["plan", /^\/plan/],
  ["report", /^\/(stats|diagnosis)/],
  ["coach", /^\/coach/],
  ["library", /^\/library/],
  ["writing", /^\/writ/],
  ["speaking", /^\/speaking/],
  ["vocab", /^\/vocab/],
  ["mock", /^\/mock/],
  ["membership", /^\/membership/],
  ["admin", /^\/admin/],
  ["packs", /^\/(downloads|packs)/],
  ["settings", /^\/settings/]
];
const nav = computed(() => PATHS.find(([, re]) => re.test(route.path))?.[0] || String(route.meta.nav || ""));
const unitCount = computed(() => (lib.stamp, allUnits().length));
const active = ref(0);
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const isAdmin = computed(() => (authState.status === "signedIn" || authState.status === "offline") && authState.user?.role === "admin");

// 更新提示条（不打扰：侧栏底部一行，可关）
const uiDismissed = ref("");
const updBar = computed(() => sidebarBar(uiDismissed.value));
function openBar() { if (updBar.value?.kind === "small") router.push("/settings?section=about"); else openUpdateDialog(); }
function closeBar() {
  if (updBar.value?.kind !== "small") { dismissBar(); return; }
  if (!beUpd.supported && !uiUpd.canIgnore) { uiDismissed.value = smallReadyVersion(); return; }
  ignoreSmall().catch(() => null);
}

// 自动回退：温和提示一次
const RB_KEY = "trainer.update.rolledBackSeen";
function noteRollback() {
  const msg = rolledBackNote(); if (!msg) return;
  const v = `${beUpd.rolledBack}|${uiUpd.rolledBack}`;
  try { if (localStorage.getItem(RB_KEY) === v) return; localStorage.setItem(RB_KEY, v); } catch { /* */ }
  toast(msg, "info", { ms: 6000 });
}

// 账号行：未登录「登录」；已登录显示掩码手机号；点开设置页「账号」
const acctLabel = computed(() => (authState.status === "signedIn" || authState.status === "offline") && authState.user ? maskPhone(authState.user.phone) : authState.status === "expired" ? "登录已失效" : "登录");
const todayBadge = computed(() => { const t = cs.today?.tasks; return t?.length ? `${t.filter((x) => x.status === "done").length}/${t.length}` : ""; });

let off: (() => void) | undefined;
onMounted(() => {
  loadLibrary();
  checkUpdate();
  Promise.all([initUiUpdate(), initBackendUpdate()]).then(noteRollback).catch(() => null);
  initAuth();
  if (route.name !== "today") loadCoach().catch(() => null);
  const jobs = new Map<string, string>();
  off = window.trainer?.bank.onProgress((j) => {
    const was = jobs.get(j.id);
    if (["done", "cancelled"].includes(j.state)) jobs.delete(j.id); else jobs.set(j.id, j.state);
    active.value = [...jobs.values()].filter((s) => ["downloading", "verifying", "installing", "queued"].includes(s)).length;
    if (j.state === "done" && was && !active.value && cs.plan) {
      loadLibrary(true).catch(() => null);
      refillAfterInstall().then((filled) => { if (filled) toast("题包装好了，已补上具体题目", "ok"); }).catch(() => null);
    }
  });
});
onBeforeUnmount(() => off?.());

const top = [
  { key: "today", to: "/today", icon: "sun", label: "今天" },
  { key: "plan", to: "/plan", icon: "list", label: "计划" },
  { key: "report", to: "/stats", icon: "chart", label: "报告" }
];
const practice = [
  { key: "library", to: "/library", icon: "book", label: "阅读 · 听力" },
  { key: "writing", to: "/writing", icon: "pen", label: "写作" },
  { key: "speaking", to: "/speaking", icon: "mic", label: "口语" },
  { key: "vocab", to: "/vocab", icon: "words", label: "单词" },
  { key: "mock", to: "/mock", icon: "target", label: "全真模考" }
];
const tabs = [
  { key: "today", to: "/today", icon: "sun", short: "今天" },
  { key: "library", to: "/library", icon: "book", short: "读听" },
  { key: "writing", to: "/writing", icon: "pen", short: "写作" },
  { key: "speaking", to: "/speaking", icon: "mic", short: "口语" },
  { key: "vocab", to: "/vocab", icon: "words", short: "单词" }
];
const moreKeys = ["plan", "report", "mock", "coach", "membership", "packs", "admin", "settings"];
const more = ref(false);
watch(() => route.fullPath, () => { more.value = false; });
const moreKey = (e: KeyboardEvent) => { if (more.value && e.key === "Escape") { e.stopPropagation(); more.value = false; } };
onMounted(() => window.addEventListener("keydown", moreKey));
onBeforeUnmount(() => window.removeEventListener("keydown", moreKey));
</script>
<template>
  <aside class="sidebar">
    <div class="side-top drag" />
    <div class="brand drag">
      <BrandMark size="sm" wordmark />
    </div>
    <button
      type="button"
      class="side-search no-drag"
      aria-label="打开全局命令面板"
      @click="openCommandPalette()"
    >
      <Icon name="search" size="sm" />
      <span class="grow ellipsis">搜索或跳转…</span>
      <kbd class="side-kbd" aria-hidden="true">{{ isMac ? "⌘K" : "Ctrl K" }}</kbd>
    </button>
    <nav class="nav" aria-label="主导航">
      <RouterLink v-for="it in top" :key="it.key" :to="it.to" class="nav-item" :class="{ on: nav === it.key }">
        <Icon :name="it.icon" />
        <span>{{ it.label }}</span>
        <span v-if="it.key === 'today' && todayBadge" class="cnt num">{{ todayBadge }}</span>
      </RouterLink>
      <div class="side-label">练习</div>
      <RouterLink v-for="it in practice" :key="it.key" :to="it.to" class="nav-item" :class="{ on: nav === it.key }">
        <Icon :name="it.icon" />
        <span>{{ it.label }}</span>
        <span v-if="it.key === 'library' && unitCount" class="cnt num">{{ unitCount }}</span>
      </RouterLink>
    </nav>
    <div v-if="updBar" class="side-upd" :class="{ busy: !updBar.closable }" role="status">
      <Icon :name="updBar.icon" size="sm" />
      <button type="button" class="grow side-upd-go" :title="updBar.text" @click="openBar">{{ updBar.text }}</button>
      <button v-if="updBar.closable" type="button" class="side-upd-x" aria-label="忽略这一版" title="忽略这一版（有更新的版本时再提示）" @click="closeBar"><Icon name="x" size="xs" /></button>
    </div>
    <div class="foot">
      <button type="button" class="nav-item side-ask" :class="{ on: drawer.open || nav === 'coach' }" @click="openCoach()">
        <Icon name="chat" /><span>问教练</span>
      </button>
      <RouterLink to="/membership" class="nav-item" :class="{ on: nav === 'membership' }">
        <Icon name="spark" /><span>AI 算力</span>
      </RouterLink>
      <RouterLink v-if="!IS_WEB" to="/downloads" class="nav-item" :class="{ on: nav === 'packs' }">
        <Icon name="cloud" /><span>题包</span><span v-if="active" class="cnt badge num" :title="`${active} 个题包正在下载`">{{ active }}</span>
      </RouterLink>
      <button type="button" class="nav-item side-ask" @click="openFeedbackDrawer()">
        <Icon name="help" /><span>问题反馈</span>
      </button>
      <RouterLink v-if="isAdmin" to="/admin" class="nav-item" :class="{ on: nav === 'admin' }">
        <Icon name="shield" /><span>运维管理</span>
      </RouterLink>
      <RouterLink to="/settings" class="nav-item" :class="{ on: nav === 'settings' && route.query.section !== 'account' }">
        <Icon name="gear" /><span>设置</span>
      </RouterLink>
      <RouterLink v-if="authState.supported" to="/settings?section=account" class="nav-item side-acct" :class="{ on: nav === 'settings' && route.query.section === 'account', warn: authState.status === 'expired' }">
        <Icon name="user" /><span class="num">{{ acctLabel }}</span>
      </RouterLink>
    </div>

    <!-- 手机竖屏（≤720px）：侧栏收成底部标签栏，其余入口放「更多」 -->
    <nav class="tabbar" aria-label="主导航">
      <RouterLink v-for="it in tabs" :key="it.key" :to="it.to" class="tb-item" :class="{ on: nav === it.key && !more }"><Icon :name="it.icon" /><span>{{ it.short }}</span></RouterLink>
      <button type="button" class="tb-item" data-mobile-more-btn :class="{ on: more || moreKeys.includes(nav) }" :aria-expanded="more" @click="more = !more"><Icon name="more" /><span>更多</span><i v-if="active || updBar" class="tab-dot" /></button>
    </nav>
    <div v-if="more" class="more-mask" @click="more = false" />
    <div v-if="more" class="more-sheet" role="dialog" aria-label="更多" data-mobile-more-sheet>
      <div class="more-handle" aria-hidden="true" />
      <button type="button" class="nav-item side-ask" @click="more = false; openCommandPalette()"><Icon name="search" /><span>快速搜索与跳转</span></button>
      <RouterLink to="/mock" class="nav-item" :class="{ on: nav === 'mock' }"><Icon name="target" /><span>全真模考</span></RouterLink>
      <RouterLink to="/plan" class="nav-item" :class="{ on: nav === 'plan' }"><Icon name="list" /><span>计划</span></RouterLink>
      <RouterLink to="/stats" class="nav-item" :class="{ on: nav === 'report' }"><Icon name="chart" /><span>报告</span></RouterLink>
      <button type="button" class="nav-item side-ask" @click="more = false; openCoach()"><Icon name="chat" /><span>问教练</span></button>
      <RouterLink to="/membership" class="nav-item" :class="{ on: nav === 'membership' }"><Icon name="spark" /><span>AI 算力</span></RouterLink>
      <RouterLink v-if="!IS_WEB" to="/downloads" class="nav-item" :class="{ on: nav === 'packs' }"><Icon name="cloud" /><span>题包</span><span v-if="active" class="cnt badge num">{{ active }}</span></RouterLink>
      <button type="button" class="nav-item side-ask" @click="more = false; openFeedbackDrawer()"><Icon name="help" /><span>问题反馈</span></button>
      <RouterLink v-if="isAdmin" to="/admin" class="nav-item" :class="{ on: nav === 'admin' }"><Icon name="shield" /><span>运维管理</span></RouterLink>
      <RouterLink to="/settings" class="nav-item" :class="{ on: nav === 'settings' && route.query.section !== 'account' }"><Icon name="gear" /><span>设置</span></RouterLink>
      <RouterLink v-if="authState.supported" to="/settings?section=account" class="nav-item side-acct" :class="{ on: nav === 'settings' && route.query.section === 'account', warn: authState.status === 'expired' }"><Icon name="user" /><span class="num">{{ acctLabel }}</span></RouterLink>
      <button v-if="updBar" type="button" class="nav-item side-ask" @click="more = false; openBar()"><Icon :name="updBar.icon" /><span>{{ updBar.text }}</span></button>
    </div>
    <CoachDrawer />
    <UpdateDialog />
  </aside>
</template>
<style>
/* 侧栏锁在窗口高度内，极简克制单色建筑质感 */
.sidebar { width: 228px; flex: none; min-height: 0; overflow: clip; background: var(--c-sidebar); border-right: 1px solid var(--c-divider); display: flex; flex-direction: column; padding: 0 12px 12px; }
.side-top { height: 20px; flex: none; margin: 0 -12px; }
:root[data-platform="darwin"] .side-top { height: 42px; }
.brand { display: flex; align-items: center; padding: 2px 8px 14px; }
.side-search {
  display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 8px 0 10px; margin: 0 0 12px;
  border-radius: var(--r-md); border: 1px solid var(--c-border); background: var(--c-surface);
  color: var(--c-text-3); font-size: var(--fs-12); text-align: left; flex: none; cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.side-search:hover { border-color: var(--c-border-strong); color: var(--c-text); background: var(--c-surface); }
.side-search .ic { color: var(--c-text-3); flex: none; }
.side-kbd {
  flex: none; font-family: var(--font-ui); font-size: 10.5px; color: var(--c-text-3);
  padding: 1px 5px; border-radius: 5px; background: var(--c-surface-2); border: 1px solid var(--c-border);
  line-height: 15px;
}
.nav { flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding-bottom: 8px; scrollbar-width: thin; }
.nav-item { display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 10px; border-radius: var(--r-md); color: var(--c-text-2); font-size: var(--fs-13); transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease); cursor: pointer; flex: none; }
.nav-item:hover { background: var(--c-hover); color: var(--c-text); }
.nav-item .ic { color: var(--c-text-3); transition: color var(--dur-fast) var(--ease); }
.nav-item:hover .ic { color: var(--c-text-2); }
.nav-item.on { background: var(--c-surface-3); color: var(--c-text); font-weight: 500; }
.nav-item.on .ic { color: var(--c-text); }
.nav-item .cnt { margin-left: auto; font-size: var(--fs-11); color: var(--c-text-3); font-weight: 400; }
.nav-item .cnt.badge { min-width: 18px; height: 18px; border-radius: 9px; background: var(--c-primary-fill); color: var(--c-on-primary); display: grid; place-items: center; padding: 0 5px; font-weight: 600; }
.side-label { font-size: var(--fs-11); color: var(--c-text-3); padding: 14px 10px 5px; flex: none; }
.side-ask { width: 100%; border: 0; background: transparent; text-align: left; font: inherit; font-size: var(--fs-13); }
.sidebar .foot { flex: none; padding-top: 8px; display: flex; flex-direction: column; gap: 1px; border-top: 1px solid var(--c-divider); }
.sidebar .foot .nav-item { height: 32px; }
.brand, .side-top { flex: none; }
.side-upd { flex: none; margin-bottom: 6px; display: flex; align-items: center; gap: 6px; padding: 7px 6px 7px 10px; border-radius: var(--r-md); background: var(--c-primary-soft); color: var(--c-primary-text); font-size: var(--fs-12); }
.side-upd + .foot { margin-top: 0; }
.side-upd-go { border: 0; background: transparent; color: inherit; font: inherit; font-weight: 500; text-align: left; padding: 0; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-upd-go:hover { text-decoration: underline; }
.side-upd-x { border: 0; background: transparent; color: var(--c-text-3); width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; flex: none; padding: 0; }
.side-upd-x:hover { background: var(--c-hover); color: var(--c-text); }
.side-acct span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-acct.warn, .side-acct.warn .ic { color: var(--c-warn-text); }
.tabbar, .more-mask, .more-sheet { display: none; }
/* 矮屏笔记本（如 1280×720）自适应紧凑节奏：保留完整底部入口不挤占、不裁切 */
@media (min-width: 721px) and (max-height: 760px) {
  .sidebar { padding-bottom: 8px; }
  .side-top { height: 12px; }
  :root[data-platform="darwin"] .side-top { height: 34px; }
  .brand { padding: 0 8px 10px; }
  .side-search { height: 30px; margin-bottom: 8px; }
  .nav { gap: 1px; padding-bottom: 6px; }
  .nav-item { height: 31px; }
  .side-label { padding: 8px 10px 3px; }
  .sidebar .foot { padding-top: 6px; gap: 1px; }
  .sidebar .foot .nav-item { height: 29px; }
}
/* 手机竖屏：桌面版窗口最小 1024px，不会进这里 */
@media (max-width: 720px) {
  .app { flex-direction: column; }
  .app > .app-main { order: 1; flex: 1; min-height: 0; }
  .sidebar { order: 2; width: 100%; padding: 0 0 env(safe-area-inset-bottom); border-right: 0; border-top: 1px solid var(--c-divider); overflow: visible; }
  .sidebar > .side-top, .sidebar > .brand, .sidebar > .side-search, .sidebar > .nav, .sidebar > .side-upd, .sidebar > .foot { display: none; }
  .tabbar { display: flex; height: 58px; }
  /* 软键盘打开时标签栏让位（data-kb 由 lib/mobileKeyboard.ts 设置） */
  :root[data-kb="1"] .sidebar { display: none; }
  .tb-item { flex: 1; min-width: 0; position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; border: 0; background: transparent; font: inherit; font-size: 11px; color: var(--c-text-3); padding: 0; }
  .tb-item.on { color: var(--c-primary-text, var(--c-text)); font-weight: 600; }
  .tb-item.on .ic { color: var(--c-primary-text, var(--c-text)); }
  .tab-dot { position: absolute; top: 9px; left: calc(50% + 8px); width: 7px; height: 7px; border-radius: 50%; background: var(--c-primary-fill); }
  .more-mask { display: block; position: fixed; inset: 0 0 calc(58px + env(safe-area-inset-bottom)) 0; background: var(--c-scrim); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px); z-index: 40; }
  .more-sheet {
    display: flex; flex-direction: column; gap: 2px; position: fixed; left: 0; right: 0;
    bottom: calc(58px + env(safe-area-inset-bottom)); z-index: 41;
    max-height: min(74dvh, calc(100dvh - 88px - env(safe-area-inset-top) - env(safe-area-inset-bottom)));
    overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch;
    background: var(--c-surface); border-top: 1px solid var(--c-border-strong);
    border-radius: 16px 16px 0 0; padding: 8px 12px 12px; box-shadow: var(--sh-pop);
  }
  .more-handle {
    width: 34px; height: 4px; border-radius: var(--r-full); background: var(--c-border-strong);
    margin: 0 auto 6px; flex: none;
  }
  .more-sheet .nav-item { min-height: 44px; height: 44px; font-size: var(--fs-14, 14px); }
  .more-sheet .nav-item span:not(.cnt) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
}
</style>
