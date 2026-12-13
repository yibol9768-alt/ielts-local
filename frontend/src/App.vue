<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import IconSprite from "./components/ui/IconSprite.vue";
import OverlayHost from "./components/ui/OverlayHost.vue";
import Sidebar from "./components/Sidebar.vue";
import AuthDialog from "./components/AuthDialog.vue";
import { authState, initAuth } from "./lib/auth";
import { appShell, closeFeedbackDrawer, openExternalUrl, toggleCommandPalette } from "./lib/appShell";
import type { StarPromptPayload, StarUsageTracker } from "./lib/githubStar";
import type { GitHubStarCloseReason } from "./components/growth/GitHubStarModal.vue";
import "./styles/setup.css"; // 首次使用与通用滑动条等控件（常驻）

// 3 大全局能力全部懒加载，首屏入口 chunk 0 额外体积成本
const CommandPalette = defineAsyncComponent(() => import("./components/CommandPalette.vue"));
const FeedbackDrawer = defineAsyncComponent(() => import("./components/support/FeedbackDrawer.vue"));
const GitHubStarModal = defineAsyncComponent(() => import("./components/growth/GitHubStarModal.vue"));

const route = useRoute();
const router = useRouter();
const appChrome = computed(() => route.meta.chrome === "app");

type StarMod = typeof import("./lib/githubStar");
let starMod: StarMod | null = null;
let starTracker: StarUsageTracker | null = null;
let unmounted = false;
const starPrompt = ref<StarPromptPayload | null>(null);

function currentUserTier(): string {
  const u = authState.user as (TrainerAccountUser & { tier?: string; plan?: string; isVip?: boolean }) | null;
  if (u?.isVip) return u.tier || u.plan || "pro";
  return appShell.knownTier || u?.tier || u?.plan || "free";
}

function onGlobalCmdk(e: KeyboardEvent) {
  if (!e.isComposing && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    e.stopPropagation();
    toggleCommandPalette();
  }
}

function onStarAction() {
  if (starPrompt.value && starMod) {
    starMod.markStarred(starPrompt.value.scopeKey, { openUrl: false });
  }
}

function onStarSnooze() {
  if (starPrompt.value && starMod) {
    starMod.snoozeStarPrompt(starPrompt.value.scopeKey);
  }
  starPrompt.value = null;
}

function onStarDismissForever() {
  if (starPrompt.value && starMod) {
    starMod.dismissStarPromptForever(starPrompt.value.scopeKey);
  }
  starPrompt.value = null;
}

function onStarClose(reason: GitHubStarCloseReason) {
  if (starPrompt.value && starMod && reason !== "starred_complete") {
    starMod.softDismissStarPrompt(starPrompt.value.scopeKey);
  }
  starPrompt.value = null;
}

watch(
  () => [route.fullPath, authState.user?.id ?? null, appShell.knownTier] as const,
  () => {
    starTracker?.evaluateNow();
  }
);

let off: (() => void) | undefined;
onMounted(() => {
  initAuth();
  window.addEventListener("keydown", onGlobalCmdk, true);
  off = window.trainer?.onMenu((c) => {
    if (c === "nav-back") router.back();
    else if (c === "nav-forward") router.forward();
    else if (/^(open-today|nav-today|coach[:-]today)$/.test(c)) router.push("/today");
  });

  // 按需异步加载求 Star 追踪器（不拖入首屏入口包体）
  void import("./lib/githubStar")
    .then((mod) => {
      if (unmounted) return;
      starMod = mod;
      starTracker = mod.createStarUsageTracker({
        getScopeKey: () => (authState.user?.id ? `acct:${authState.user.id}` : "guest"),
        getTier: currentUserTier,
        getRoutePath: () => route.path,
        getSearch: () => (typeof window !== "undefined" ? window.location.search || window.location.hash : ""),
        onPromptReady: (payload) => {
          mod.markStarPromptShown(payload.scopeKey);
          starPrompt.value = payload;
        }
      });
      starTracker.start();
    })
    .catch(() => null);
});

onBeforeUnmount(() => {
  unmounted = true;
  window.removeEventListener("keydown", onGlobalCmdk, true);
  starTracker?.stop();
  starTracker = null;
  off?.();
});
</script>
<template>
  <IconSprite />
  <div class="fake-lights" aria-hidden="true"><i /><i /><i /></div>
  <div v-if="appChrome" class="app">
    <Sidebar />
    <main class="app-main"><RouterView v-slot="{ Component }"><component :is="Component" :key="route.path" /></RouterView></main>
  </div>
  <RouterView v-else v-slot="{ Component }"><component :is="Component" :key="route.fullPath" /></RouterView>
  <AuthDialog />
  <OverlayHost />
  <CommandPalette v-if="appShell.cmdkMounted" v-model:open="appShell.cmdkOpen" :listen-shortcut="false" />
  <FeedbackDrawer
    v-if="appShell.feedbackMounted"
    :open="appShell.feedbackOpen"
    :default-category="appShell.feedbackCategory"
    :route-path="route.path"
    @close="closeFeedbackDrawer"
  />
  <GitHubStarModal
    v-if="starPrompt"
    :open="!!starPrompt"
    :repo-url="starPrompt.repoUrl"
    :stats="starPrompt.stats"
    :open-external="openExternalUrl"
    @star="onStarAction"
    @snooze="onStarSnooze"
    @dismiss-forever="onStarDismissForever"
    @close="onStarClose"
  />
</template>
<style>
.app { display: flex; height: 100%; overflow: clip; }
.app-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--c-surface); overflow: clip; }
.fake-lights { display: none; }
:root[data-fake-mac="1"] .fake-lights { display: flex; }
</style>
