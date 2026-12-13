<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "./ui/Icon.vue";
import BrandMark from "./ui/BrandMark.vue";
import {
  collectLiveSearchItems,
  createSearchIndex,
  highlightMatches,
  type SearchItem
} from "@/lib/searchIndex";
import { isDark, prefs } from "@/lib/prefs";
import { openCoach } from "@/lib/coach/drawer";
import { syncNow } from "@/lib/cloudSync";
import { toast } from "@/lib/overlay";
import { friendlyError } from "@/lib/errors";
import { IS_WEB } from "@/web/session";
import { lib } from "@/lib/library";
import { spk } from "@/lib/speaking";
import { vs } from "@/lib/vocab/store";
import type { WUnitRow } from "@/lib/writing";

const props = withDefaults(
  defineProps<{
    /** 受控开关（支持 v-model:open）；不传时组件内部自管开关状态 */
    open?: boolean;
    /** 是否自动监听全局 ⌘K / Ctrl+K 热键 */
    listenShortcut?: boolean;
    /** 可选传入已加载的写作题目列表，供即时检索 */
    writingUnits?: WUnitRow[];
    /** 可选追加自定义命令或条目 */
    extraItems?: SearchItem[];
  }>(),
  {
    open: undefined,
    listenShortcut: true
  }
);

const emit = defineEmits<{
  "update:open": [value: boolean];
  select: [item: SearchItem];
}>();

const router = useRouter();
const route = useRoute();

const uid = useId();
const listboxId = `cmdk-list-${uid}`;
const inputId = `cmdk-input-${uid}`;

const internalOpen = ref(false);
const isOpen = computed({
  get: () => (props.open !== undefined ? props.open : internalOpen.value),
  set: (v: boolean) => {
    internalOpen.value = v;
    emit("update:open", v);
  }
});

const query = ref("");
const activeIndex = ref(0);
const panelRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLElement | null>(null);

const isMac = computed(() => {
  try {
    return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  } catch {
    return false;
  }
});

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let opener: HTMLElement | null = null;
let scrollLocked = false;
let savedScroll: { htmlOverflow: string; bodyOverflow: string; htmlOverscroll: string; bodyOverscroll: string } | null = null;

function lockScroll() {
  if (scrollLocked || typeof document === "undefined") return;
  savedScroll = {
    htmlOverflow: document.documentElement.style.overflow,
    bodyOverflow: document.body.style.overflow,
    htmlOverscroll: document.documentElement.style.overscrollBehavior,
    bodyOverscroll: document.body.style.overscrollBehavior
  };
  document.documentElement.style.overflow = "hidden";
  document.body.style.overflow = "hidden";
  document.documentElement.style.overscrollBehavior = "none";
  document.body.style.overscrollBehavior = "none";
  scrollLocked = true;
}

function unlockScroll() {
  if (!scrollLocked || typeof document === "undefined") return;
  if (savedScroll) {
    document.documentElement.style.overflow = savedScroll.htmlOverflow;
    document.body.style.overflow = savedScroll.bodyOverflow;
    document.documentElement.style.overscrollBehavior = savedScroll.htmlOverscroll;
    document.body.style.overscrollBehavior = savedScroll.bodyOverscroll;
    savedScroll = null;
  }
  scrollLocked = false;
}

function restoreFocus() {
  const target = opener;
  opener = null;
  if (target && target.isConnected) {
    nextTick(() => {
      if (target.isConnected && (!document.activeElement || document.activeElement === document.body)) {
        target.focus();
      }
    });
  }
}

function openPalette() {
  if (!isOpen.value) {
    opener =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    isOpen.value = true;
  }
}

function closePalette(shouldRestoreFocus = true) {
  if (!isOpen.value) return;
  isOpen.value = false;
  if (!shouldRestoreFocus) opener = null;
}

function togglePalette() {
  if (isOpen.value) closePalette(true);
  else openPalette();
}

function hasNamedOrPathRoute(path: string, name?: string): boolean {
  if (!router) return false;
  return router.getRoutes().some((r) => r.path === path || (name ? r.name === name : false));
}

const builtinActions = computed<SearchItem[]>(() => {
  const darkNow = isDark();
  return [
    {
      id: "act:mock",
      category: "action",
      actionId: "mock",
      title: "开始全真模考",
      subtitle: "整套计时模考与官方风格估分成绩单",
      icon: "target",
      badge: "模考",
      keywords: ["mock", "exam", "full", "全真模考", "模拟考试", "套题"],
      pinyin: ["mokao", "quanzhenmokao", "mk", "qzmk"],
      priority: 10
    },
    {
      id: "act:theme",
      category: "action",
      actionId: "toggle-theme",
      title: "切换深浅色",
      subtitle: darkNow ? "当前：深色模式 · 切换为暖象牙浅色" : "当前：浅色模式 · 切换为暖炭黑深色",
      icon: darkNow ? "sun" : "moon",
      badge: darkNow ? "浅色" : "深色",
      keywords: ["theme", "dark", "light", "appearance", "深色", "浅色", "夜间", "护眼", "外观", "主题"],
      pinyin: ["shense", "qianse", "zhuti", "anhei", "qiehuanshenqianse"],
      priority: 9
    },
    {
      id: "act:account",
      category: "action",
      actionId: "account-ai",
      title: "AI 算力与账号",
      subtitle: "查看会员权益、AI 批改额度与登录账号",
      icon: "spark",
      badge: "账号",
      keywords: ["ai", "account", "quota", "vip", "pro", "membership", "算力", "额度", "会员", "套餐", "登录"],
      pinyin: ["suanli", "zhanghao", "huiyuan", "edu", "aisuanli"],
      priority: 8
    },
    {
      id: "act:mistakes",
      category: "action",
      actionId: "mistakes",
      title: "错题重刷",
      subtitle: "按题型与篇目集中攻克阅读听力错题",
      icon: "repeat",
      badge: "错题",
      keywords: ["mistakes", "wrong", "drill", "retry", "错题本", "重刷", "专项", "错题"],
      pinyin: ["cuoti", "cuotichongshua", "ct", "ctcs"],
      priority: 8
    },
    {
      id: "act:sync",
      category: "action",
      actionId: "sync",
      title: "同步进度",
      subtitle: "立即与云端同步做题记录、单词与草稿",
      icon: "refresh",
      badge: "同步",
      keywords: ["sync", "cloud", "refresh", "同步进度", "云端同步", "备份"],
      pinyin: ["tongbu", "tongbujindu", "tb", "tbjd"],
      priority: 7
    },
    {
      id: "act:coach",
      category: "action",
      actionId: "coach",
      title: "问教练",
      subtitle: "打开 AI 备考教练，解答题目或重排学习计划",
      icon: "chat",
      badge: "教练",
      keywords: ["coach", "ask", "tutor", "chat", "问教练", "督学", "AI教练"],
      pinyin: ["wenjiaolian", "jiaolian", "jl", "wjl"],
      priority: 7
    }
  ];
});

const builtinNav = computed<SearchItem[]>(() => {
  const items: SearchItem[] = [
    {
      id: "nav:today",
      category: "nav",
      title: "今天",
      subtitle: "今日备考任务与每日打卡",
      icon: "sun",
      to: "/today",
      keywords: ["today", "home", "今日", "首页", "任务"],
      pinyin: ["jintian", "jt"]
    },
    {
      id: "nav:plan",
      category: "nav",
      title: "学习计划",
      subtitle: "备考倒计时、阶段目标与周历安排",
      icon: "list",
      to: "/plan",
      keywords: ["plan", "schedule", "calendar", "计划", "日历"],
      pinyin: ["jihua", "xuexijihua", "jh"]
    },
    {
      id: "nav:library",
      category: "nav",
      title: "阅读 · 听力",
      subtitle: "剑桥真题与高频篇目题库",
      icon: "book",
      to: "/library",
      keywords: ["library", "reading", "listening", "阅读", "听力", "题库", "剑桥"],
      pinyin: ["yuedu", "tingli", "tiku", "yd", "tl"]
    },
    {
      id: "nav:writing",
      category: "nav",
      title: "写作",
      subtitle: "Task 1 图表与 Task 2 议论文真题及 AI 批改",
      icon: "pen",
      to: "/writing",
      keywords: ["writing", "essay", "task1", "task2", "写作", "作文"],
      pinyin: ["xiezuo", "zuowen", "xz"]
    },
    {
      id: "nav:speaking",
      category: "nav",
      title: "口语",
      subtitle: "Part 1 / Part 2&3 题库、录音模拟与评分",
      icon: "mic",
      to: "/speaking",
      keywords: ["speaking", "part1", "part2", "part3", "口语", "话题"],
      pinyin: ["kouyu", "ky"]
    },
    {
      id: "nav:vocab",
      category: "nav",
      title: "背单词",
      subtitle: "FSRS 间隔记忆与核心雅思词书",
      icon: "words",
      to: "/vocab",
      keywords: ["vocab", "vocabulary", "words", "单词", "背词", "词书"],
      pinyin: ["danci", "beidanci", "dc"]
    },
    {
      id: "nav:vocab-words",
      category: "nav",
      title: "单词本",
      subtitle: "检索词库、收藏生词与记忆状态",
      icon: "book",
      to: "/vocab/words",
      keywords: ["wordlist", "dictionary", "生词本", "词表", "查词"],
      pinyin: ["danciben", "shengci", "dcb"]
    },
    {
      id: "nav:stats",
      category: "nav",
      title: "学习报告",
      subtitle: "能力画像、估分走势、做题记录与错题本",
      icon: "chart",
      to: "/stats",
      keywords: ["stats", "report", "diagnosis", "报告", "统计", "估分", "画像"],
      pinyin: ["baogao", "tongji", "bg"]
    }
  ];
  if (!IS_WEB) {
    items.push({
      id: "nav:packs",
      category: "nav",
      title: "题包管理",
      subtitle: "下载、导入或启停离线题包",
      icon: "cloud",
      to: "/downloads",
      keywords: ["packs", "downloads", "offline", "题包", "离线", "下载"],
      pinyin: ["tibao", "xiazai", "tb"]
    });
  }
  items.push({
    id: "nav:settings",
    category: "nav",
    title: "设置",
    subtitle: "外观字体、账号安全、数据备份与关于",
    icon: "gear",
    to: "/settings",
    keywords: ["settings", "preferences", "设置", "偏好", "字体"],
    pinyin: ["shezhi", "sz"]
  });
  return items;
});

const searchIndex = computed(() => {
  // 订阅各题库轻量版本号，题库就绪后自动重建索引；绝不主动触发请求
  void lib.stamp;
  void spk.loaded;
  void spk.topics.length;
  void vs.stamp;
  const base = collectLiveSearchItems(
    { lib, spk, vs },
    {
      actions: builtinActions.value,
      nav: builtinNav.value,
      writingUnits: props.writingUnits
    }
  );
  const merged = props.extraItems?.length ? [...base, ...props.extraItems] : base;
  return createSearchIndex(merged);
});

const groups = computed(() => {
  if (!isOpen.value) return [];
  return searchIndex.value.searchGrouped(query.value, { limit: 36, maxPerGroup: 7 });
});

const flatItems = computed<SearchItem[]>(() => groups.value.flatMap((g) => g.items.map((h) => h.item)));

const indexById = computed(() => {
  const m = new Map<string, number>();
  flatItems.value.forEach((it, idx) => m.set(it.id, idx));
  return m;
});

const activeItem = computed(() => flatItems.value[activeIndex.value] ?? null);
const activeOptionId = computed(() => (activeItem.value ? `cmdk-opt-${uid}-${activeIndex.value}` : undefined));

watch(query, () => {
  activeIndex.value = 0;
});

watch(
  () => flatItems.value.length,
  (len) => {
    if (len === 0) activeIndex.value = 0;
    else if (activeIndex.value >= len) activeIndex.value = len - 1;
  }
);

watch(
  isOpen,
  (open) => {
    if (open) {
      if (!opener && typeof document !== "undefined" && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        opener = document.activeElement;
      }
      query.value = "";
      activeIndex.value = 0;
      lockScroll();
      nextTick(() => {
        inputRef.value?.focus();
        inputRef.value?.select();
      });
    } else {
      unlockScroll();
      restoreFocus();
    }
  },
  { immediate: true }
);

function scrollActiveIntoView() {
  nextTick(() => {
    const id = activeOptionId.value;
    if (!id || typeof document === "undefined") return;
    const el = document.getElementById(id);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  });
}

function moveSelection(delta: number) {
  const len = flatItems.value.length;
  if (!len) return;
  activeIndex.value = (activeIndex.value + delta + len) % len;
  scrollActiveIntoView();
}

async function runItem(item: SearchItem) {
  emit("select", item);
  const keepFocusReturn = item.actionId === "toggle-theme" || item.actionId === "sync";
  closePalette(keepFocusReturn);

  if (item.actionId) {
    await executeAction(item.actionId);
    return;
  }
  if (item.to && router) {
    await router.push(item.to).catch(() => null);
  }
}

async function executeAction(actionId: string) {
  switch (actionId) {
    case "mock": {
      if (hasNamedOrPathRoute("/mock", "mock")) {
        await router?.push("/mock").catch(() => null);
      } else {
        await router?.push("/library").catch(() => null);
      }
      break;
    }
    case "toggle-theme": {
      const nextDark = !isDark();
      prefs.theme = nextDark ? "dark" : "light";
      toast(nextDark ? "已切换为深色外观" : "已切换为浅色外观", "ok");
      break;
    }
    case "account-ai": {
      if (hasNamedOrPathRoute("/membership", "membership")) {
        await router?.push("/membership").catch(() => null);
      } else {
        await router?.push({ path: "/settings", query: { section: "account" } }).catch(() => null);
      }
      break;
    }
    case "mistakes": {
      if (hasNamedOrPathRoute("/mistakes/drill", "mistakes-drill")) {
        await router?.push("/mistakes/drill").catch(() => null);
      } else {
        await router?.push({ path: "/stats", query: { tab: "mistakes" } }).catch(() => null);
      }
      break;
    }
    case "sync": {
      try {
        const ok = await syncNow();
        toast(ok ? "学习进度已与云端同步" : "当前暂无需同步或处于访客模式", ok ? "ok" : "info");
      } catch (err) {
        toast(friendlyError(err, "同步暂时失败，请稍后重试"), "error");
      }
      break;
    }
    case "coach": {
      openCoach();
      if (route?.meta?.chrome !== "app") {
        await router?.push("/coach").catch(() => null);
      }
      break;
    }
    default:
      break;
  }
}

function onInputKeydown(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "ArrowDown" || (e.ctrlKey && e.key.toLowerCase() === "n")) {
    e.preventDefault();
    moveSelection(1);
    return;
  }
  if (e.key === "ArrowUp" || (e.ctrlKey && e.key.toLowerCase() === "p")) {
    e.preventDefault();
    moveSelection(-1);
    return;
  }
  if (e.key === "Enter") {
    if (activeItem.value) {
      e.preventDefault();
      void runItem(activeItem.value);
    }
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closePalette(true);
  }
}

function getFocusableElements(): HTMLElement[] {
  if (!panelRef.value) return [];
  return [...panelRef.value.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.tabIndex >= 0 && !el.hasAttribute("disabled")
  );
}

function onGlobalKeydown(e: KeyboardEvent) {
  // 全局 ⌘K / Ctrl+K 打开或关闭
  if (props.listenShortcut && !e.isComposing && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
    e.preventDefault();
    e.stopPropagation();
    togglePalette();
    return;
  }

  if (!isOpen.value) return;

  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closePalette(true);
    return;
  }

  // Tab / Shift+Tab 焦点陷阱
  if (e.key === "Tab" && panelRef.value) {
    const els = getFocusableElements();
    if (!els.length) {
      e.preventDefault();
      inputRef.value?.focus();
      return;
    }
    const first = els[0];
    const last = els[els.length - 1];
    const cur = document.activeElement as HTMLElement | null;
    const inside = !!cur && panelRef.value.contains(cur);
    if (e.shiftKey && (cur === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (cur === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  }
}

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown, true);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown, true);
  unlockScroll();
});

defineExpose({
  openPalette,
  closePalette,
  togglePalette,
  isOpen
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="cmdk-scrim"
      @mousedown.self="closePalette(true)"
    >
      <div
        ref="panelRef"
        class="cmdk-panel"
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
      >
          <!-- 顶部搜索输入行（ARIA 1.2 combobox 规范） -->
          <div class="cmdk-head">
            <Icon name="search" class="cmdk-search-ic" />
            <input
              :id="inputId"
              ref="inputRef"
              v-model="query"
              class="cmdk-input"
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              :aria-controls="listboxId"
              :aria-activedescendant="activeOptionId"
              aria-label="搜索快捷操作、页面、真题、口语话题或词汇"
              placeholder="搜索功能、真题、口语话题或单词…"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              @keydown="onInputKeydown"
            />
            <button
              v-if="query"
              type="button"
              class="cmdk-clear"
              aria-label="清空搜索词"
              @click="query = ''; inputRef?.focus()"
            >
              <Icon name="x" size="xs" />
            </button>
            <button
              type="button"
              class="cmdk-esc"
              aria-label="关闭命令面板"
              @click="closePalette(true)"
            >
              ESC
            </button>
          </div>

          <!-- 分组检索结果 -->
          <div
            :id="listboxId"
            ref="listRef"
            class="cmdk-body"
            role="listbox"
            aria-label="搜索结果"
          >
            <template v-if="groups.length">
              <div
                v-for="g in groups"
                :key="g.category"
                class="cmdk-group"
                role="group"
                :aria-labelledby="`cmdk-grp-${uid}-${g.category}`"
              >
                <div :id="`cmdk-grp-${uid}-${g.category}`" class="cmdk-group-hd">
                  <span>{{ g.label }}</span>
                  <span class="cmdk-group-cnt num">{{ g.items.length }}</span>
                </div>

                <div
                  v-for="hit in g.items"
                  :id="`cmdk-opt-${uid}-${indexById.get(hit.item.id)}`"
                  :key="hit.item.id"
                  class="cmdk-item"
                  :class="{ 'cmdk-active': indexById.get(hit.item.id) === activeIndex }"
                  role="option"
                  :aria-selected="indexById.get(hit.item.id) === activeIndex"
                  @mouseenter="activeIndex = indexById.get(hit.item.id) ?? 0"
                  @mousedown.prevent="runItem(hit.item)"
                >
                  <span class="cmdk-item-ic">
                    <Icon :name="hit.item.icon || 'search'" size="sm" />
                  </span>
                  <span class="cmdk-item-main">
                    <span class="cmdk-item-title">
                      <template v-for="(part, pi) in highlightMatches(hit.item.title, query)" :key="pi">
                        <mark v-if="part.hit" class="cmdk-hl">{{ part.text }}</mark>
                        <template v-else>{{ part.text }}</template>
                      </template>
                    </span>
                    <span v-if="hit.item.subtitle" class="cmdk-item-sub ellipsis">
                      {{ hit.item.subtitle }}
                    </span>
                  </span>
                  <span v-if="hit.item.badge" class="cmdk-badge">{{ hit.item.badge }}</span>
                  <span
                    v-if="indexById.get(hit.item.id) === activeIndex"
                    class="cmdk-enter-hint"
                    aria-hidden="true"
                  >↵</span>
                </div>
              </div>
            </template>

            <div v-else class="cmdk-empty" role="status" aria-live="polite">
              <Icon name="search" size="lg" class="cmdk-empty-ic" />
              <p class="cmdk-empty-title">没有找到与「{{ query }}」相关的内容</p>
              <p class="cmdk-empty-sub">试试输入：全真模考、错题、切换深浅色、口语话题或英文单词</p>
            </div>
          </div>

          <!-- 底部快捷键说明与品牌徽章 -->
          <div class="cmdk-foot">
            <div class="cmdk-hints" aria-hidden="true">
              <span class="cmdk-hint"><kbd class="cmdk-kbd">↑</kbd><kbd class="cmdk-kbd">↓</kbd> 选择</span>
              <span class="cmdk-hint"><kbd class="cmdk-kbd">↵</kbd> 打开</span>
              <span class="cmdk-hint"><kbd class="cmdk-kbd">{{ isMac ? "⌘K" : "Ctrl K" }}</kbd> 切换</span>
            </div>
            <div class="cmdk-brand">
              <BrandMark size="xs" decorative />
              <span class="cmdk-brand-label">雅思训练</span>
            </div>
          </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.cmdk-scrim {
  position: fixed;
  inset: 0;
  z-index: 220;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: min(13dvh, 108px) 16px 24px;
  background: rgba(28, 22, 16, 0.32);
  backdrop-filter: blur(5px);
  -webkit-backdrop-filter: blur(5px);
  overscroll-behavior: contain;
  animation: cmdk-scrim-in var(--dur) var(--ease);
  -webkit-app-region: no-drag;
}

:root[data-theme="dark"] .cmdk-scrim {
  background: rgba(0, 0, 0, 0.58);
}

.cmdk-panel {
  width: 620px;
  max-width: 100%;
  max-height: min(72dvh, 560px);
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  overflow: hidden;
  background: rgba(253, 252, 248, 0.94);
  backdrop-filter: blur(22px) saturate(135%);
  -webkit-backdrop-filter: blur(22px) saturate(135%);
  border: 1px solid var(--c-border-strong);
  box-shadow: var(--sh-pop);
  overscroll-behavior: contain;
  animation: cmdk-panel-in var(--dur-slow) var(--ease);
  -webkit-app-region: no-drag;
}

:root[data-theme="dark"] .cmdk-panel {
  background: rgba(30, 29, 27, 0.94);
  border-color: var(--c-border-strong);
  box-shadow: var(--sh-pop);
}

.cmdk-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--c-divider);
  flex: none;
}

.cmdk-search-ic {
  color: var(--c-primary-text);
  flex: none;
}

.cmdk-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--c-text);
  font-size: 15.5px;
  line-height: 1.4;
  padding: 2px 0;
  outline: none;
  user-select: text;
  cursor: text;
}

.cmdk-input::placeholder {
  color: var(--c-text-3);
  opacity: 0.85;
}

.cmdk-clear {
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: 0;
  background: var(--c-hover);
  color: var(--c-text-2);
  display: grid;
  place-items: center;
  flex: none;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.cmdk-clear:hover {
  background: var(--c-selected);
  color: var(--c-text);
}

.cmdk-esc {
  flex: none;
  border: 1px solid var(--c-border-strong);
  background: var(--c-surface-2);
  color: var(--c-text-3);
  border-radius: 6px;
  padding: 3px 7px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.03em;
  line-height: 1.2;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.cmdk-esc:hover {
  color: var(--c-text);
  background: var(--c-hover);
}

.cmdk-body {
  flex: 1;
  min-height: 120px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px;
  -webkit-overflow-scrolling: touch;
}

.cmdk-group + .cmdk-group {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--c-divider);
}

.cmdk-group-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--c-text-3);
  letter-spacing: 0.04em;
}

.cmdk-group-cnt {
  font-weight: 400;
  opacity: 0.78;
}

.cmdk-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  min-height: 44px;
  padding: 8px 10px;
  border-radius: 12px;
  color: var(--c-text);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease);
}

.cmdk-item.cmdk-active {
  background: var(--c-primary-soft);
}

.cmdk-item.cmdk-active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--c-primary);
}

.cmdk-item-ic {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  color: var(--c-text-2);
  display: grid;
  place-items: center;
  flex: none;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}

.cmdk-item.cmdk-active .cmdk-item-ic {
  background: var(--c-surface);
  border-color: var(--c-primary-soft-2);
  color: var(--c-primary-text);
}

.cmdk-item-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cmdk-item-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--c-text);
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmdk-item-sub {
  font-size: 12px;
  color: var(--c-text-3);
  line-height: 1.35;
}

.cmdk-hl {
  background: transparent;
  color: var(--c-primary-text);
  font-weight: 600;
  text-decoration: underline;
  text-decoration-color: var(--c-primary-soft-2);
  text-underline-offset: 2px;
}

.cmdk-badge {
  flex: none;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--c-surface-3);
  color: var(--c-text-2);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.cmdk-item.cmdk-active .cmdk-badge {
  background: var(--c-surface);
  color: var(--c-primary-text);
}

.cmdk-enter-hint {
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--c-primary-text);
  padding-left: 2px;
}

.cmdk-empty {
  padding: 40px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.cmdk-empty-ic {
  color: var(--c-text-3);
  opacity: 0.55;
  margin-bottom: 4px;
}

.cmdk-empty-title {
  font-size: 14.5px;
  font-weight: 500;
  color: var(--c-text);
}

.cmdk-empty-sub {
  font-size: 12.5px;
  color: var(--c-text-3);
}

.cmdk-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 14px;
  border-top: 1px solid var(--c-divider);
  background: var(--c-surface-2);
  flex: none;
}

.cmdk-hints {
  display: flex;
  align-items: center;
  gap: 14px;
  font-size: 11.5px;
  color: var(--c-text-3);
}

.cmdk-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.cmdk-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  font-family: var(--font-ui);
  font-size: 10.5px;
  color: var(--c-text-2);
  background: var(--c-surface);
  border: 1px solid var(--c-border-strong);
  border-bottom-width: 2px;
  border-radius: 5px;
  line-height: 1;
}

.cmdk-brand {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cmdk-brand-label {
  font-size: 11.5px;
  color: var(--c-text-3);
  font-weight: 500;
}

/* 进场微动效（≤ 200ms，遵守全局动效上限；关闭即刻响应无残留） */
@keyframes cmdk-scrim-in {
  from { opacity: 0; }
}

@keyframes cmdk-panel-in {
  from {
    opacity: 0;
    transform: translateY(-8px) scale(0.985);
  }
}

@media (max-width: 720px) {
  .cmdk-scrim {
    padding: max(12px, env(safe-area-inset-top)) 10px max(12px, env(safe-area-inset-bottom));
    align-items: flex-start;
  }

  .cmdk-panel {
    width: 100%;
    max-height: calc(100dvh - 28px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
    border-radius: 18px;
  }

  .cmdk-head {
    padding: 12px 12px 12px 14px;
  }

  .cmdk-clear,
  .cmdk-esc {
    min-height: 36px;
    min-width: 36px;
  }

  .cmdk-item {
    min-height: 48px;
    padding: 9px 10px;
  }

  .cmdk-foot {
    padding: 9px 12px max(10px, env(safe-area-inset-bottom));
  }

  .cmdk-hints {
    display: none;
  }
}
</style>
