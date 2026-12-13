<script setup lang="ts">
// 错题专项重刷沉浸模式（/mistakes/drill，任务 C14）
// 100% 永久免费开放，不设任何付费墙或次数锁门。
// 支持从 sessionStorage 读取 MistakeBook 组装的队列，或按 query 参数（ch/st/type/resultId/limit）兜底重建队列；
// 自动按 resultId 懒加载原卷解析（题干/选项/解析/原文定位句），离线或接口失败时优雅降级为快速回忆重刷模式。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api } from "@/lib/api";
import { parseArticle, sentenceSet } from "@/lib/article";
import { refreshToday } from "@/lib/coach";
import { cleanHtml, htmlText } from "@/lib/html";
import { fmtDuration, pct } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import {
  buildDrillQueue,
  exportMistakesAnkiTsv,
  exportMistakesMarkdown,
  gradeDrillAnswer,
  loadDrillQueue,
  parseRightAnswers,
  saveDrillQueue,
  type DrillChannelFilter,
  type DrillQuestionItem,
  type DrillStatusFilter
} from "@/lib/mistakeExport";
import {
  invalidateMistakes,
  loadMistakes,
  markReviewed,
  reviewed,
  type MistakeSet
} from "@/lib/mistakes";
import { confirmDialog, toast } from "@/lib/overlay";
import type { Group, Option, Part, Question, ReviewData } from "@/lib/types";

interface DrillAttempt {
  uid: string;
  userAnswer: string;
  correct: boolean;
  skipped: boolean;
}

interface HydratedDetail {
  group: Group | null;
  question: Question | null;
  part: Part | null;
  stemHtml: string;
  groupDescHtml: string;
  options: Option[];
  fullRightAnswer: string;
  analyses: { label: string; html: string }[];
  evidenceSentences: { index: number; text: string; hit: boolean }[];
}

const route = useRoute();
const router = useRouter();
const inputRef = ref<HTMLInputElement | null>(null);

const state = reactive({
  loading: true,
  err: "",
  sourceLabel: "错题专项重刷",
  items: [] as DrillQuestionItem[],
  idx: 0,
  input: "",
  multiPicked: [] as string[],
  showOldWrong: false,
  showPassage: false,
  finished: false,
  startedAt: Date.now(),
  elapsedSec: 0,
  markingUid: "",
  detailLoading: false
});

const attempts = reactive<Record<string, DrillAttempt>>({});
const mastered = reactive<Record<string, boolean>>({});
const reviewCache = reactive<Record<string, ReviewData | null>>({});
const pendingReviews = new Map<string, Promise<void>>();

const qParam = (k: string) => (typeof route.query[k] === "string" ? String(route.query[k]) : "");

const currentItem = computed<DrillQuestionItem | null>(() => state.items[state.idx] ?? null);
const currentAttempt = computed<DrillAttempt | null>(() => (currentItem.value ? attempts[currentItem.value.uid] ?? null : null));
const answeredCount = computed(() => Object.keys(attempts).length);
const correctCount = computed(() => Object.values(attempts).filter((a) => a.correct).length);
const masteredCount = computed(() => state.items.filter((it) => mastered[it.uid]).length);
const progressPct = computed(() => {
  if (!state.items.length) return 0;
  if (state.finished) return 100;
  const done = state.idx + (currentAttempt.value ? 1 : 0);
  return Math.min(100, Math.round((done / state.items.length) * 100));
});

const unmasteredItems = computed<DrillQuestionItem[]>(() =>
  state.items.filter((it) => {
    if (mastered[it.uid]) return false;
    const att = attempts[it.uid];
    if (!att) return true;
    return !att.correct || !mastered[it.uid];
  })
);

// 从已缓存的 ReviewData 解析当前题目的完整题干、选项、解析与原文定位句
const currentDetail = computed<HydratedDetail | null>(() => {
  const item = currentItem.value;
  if (!item) return null;
  const rev = reviewCache[item.resultId];
  if (!rev) return null;

  let matchedPart: Part | null = null;
  let matchedGroup: Group | null = null;
  let matchedQuestion: Question | null = null;

  for (const p of rev.parts || []) {
    if (item.partId && p.id && p.id !== item.partId) continue;
    for (const g of p.groups || []) {
      for (const q of g.questions || []) {
        if ((item.questionId && String(q.id) === item.questionId) || String(q.qNumber) === item.qNumber) {
          matchedPart = p;
          matchedGroup = g;
          matchedQuestion = q;
          break;
        }
      }
      if (matchedQuestion) break;
    }
    if (matchedQuestion) break;
  }

  // 若带 partId 没找到，放宽 partId 再扫一次
  if (!matchedQuestion) {
    for (const p of rev.parts || []) {
      for (const g of p.groups || []) {
        for (const q of g.questions || []) {
          if ((item.questionId && String(q.id) === item.questionId) || String(q.qNumber) === item.qNumber) {
            matchedPart = p;
            matchedGroup = g;
            matchedQuestion = q;
            break;
          }
        }
        if (matchedQuestion) break;
      }
      if (matchedQuestion) break;
    }
  }

  if (!matchedQuestion || !matchedGroup) return null;

  const opts = matchedQuestion.options?.length ? matchedQuestion.options : matchedGroup.options || [];
  const rawStem = matchedQuestion.question || "";
  const stemHtml = rawStem ? cleanHtml(rawStem) : "";
  const rawDesc = matchedGroup.typeDescription || matchedGroup.description || "";
  const groupDescHtml = rawDesc ? cleanHtml(rawDesc) : "";
  const fullRightAnswer = String(matchedQuestion.rightAnswer || item.rightAnswer || "");

  const analyses = (matchedQuestion.analyses || [])
    .slice()
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
    .map((a) => ({
      label: [a.labelsOne, a.labelsTwo].filter(Boolean).join(" · ") || "解析",
      html: cleanHtml(a.content || "")
    }))
    .filter((a) => a.html);

  const evidenceSentences: { index: number; text: string; hit: boolean }[] = [];
  if (matchedPart) {
    const art = parseArticle(matchedPart);
    const hits = new Set(sentenceSet(matchedQuestion.sentenceIndex));
    if (art && hits.size) {
      for (const para of art.paragraphs) {
        const hasHit = para.sentences.some((s) => hits.has(s.index));
        if (!hasHit) continue;
        for (const s of para.sentences) {
          evidenceSentences.push({ index: s.index, text: s.text, hit: hits.has(s.index) });
        }
        if (evidenceSentences.length >= 12) break;
      }
    }
  }

  return {
    group: matchedGroup,
    question: matchedQuestion,
    part: matchedPart,
    stemHtml,
    groupDescHtml,
    options: opts,
    fullRightAnswer,
    analyses,
    evidenceSentences
  };
});

const effectiveRightAnswer = computed(() => currentDetail.value?.fullRightAnswer || currentItem.value?.rightAnswer || "");
const rightAnswerVariants = computed(() => parseRightAnswers(effectiveRightAnswer.value));

const inputMode = computed<"tfng" | "ynng" | "multi" | "choice" | "text">(() => {
  const item = currentItem.value;
  if (!item) return "text";
  const detail = currentDetail.value;
  const sub = detail?.group?.questionSubtype || "";
  const label = item.typeLabel || "";
  const opts = detail?.options || [];

  const optWords = opts.map((o) => String(o.option ?? o.optionContent ?? "").trim().toUpperCase());
  if (
    sub === "judgment_true_false_not_given" ||
    /TFNG/i.test(label) ||
    (optWords.includes("TRUE") && optWords.includes("FALSE"))
  ) {
    return "tfng";
  }
  if (
    sub === "judgment_yes_no_not_given" ||
    /YNNG/i.test(label) ||
    (optWords.includes("YES") && optWords.includes("NO"))
  ) {
    return "ynng";
  }
  if (detail?.group?.type === "multiple-choice" && opts.length > 0) return "multi";
  if (opts.length > 0) return "choice";

  // 离线降级：若答案本身是 TRUE/FALSE/NOT GIVEN 或 YES/NO/NOT GIVEN 也给出快捷选项按钮
  const first = (rightAnswerVariants.value[0] || "").trim().toUpperCase();
  if (["TRUE", "FALSE", "NOT GIVEN"].includes(first)) return "tfng";
  if (["YES", "NO", "NOT GIVEN"].includes(first)) return "ynng";
  return "text";
});

const judgeOptions = computed(() =>
  inputMode.value === "ynng"
    ? [
        { key: "1", value: "YES", label: "YES" },
        { key: "2", value: "NO", label: "NO" },
        { key: "3", value: "NOT GIVEN", label: "NOT GIVEN" }
      ]
    : [
        { key: "1", value: "TRUE", label: "TRUE" },
        { key: "2", value: "FALSE", label: "FALSE" },
        { key: "3", value: "NOT GIVEN", label: "NOT GIVEN" }
      ]
);

const effectiveInput = computed(() =>
  inputMode.value === "multi" ? state.multiPicked.slice().sort().join(",") : state.input.trim()
);

function optText(o: Option): string {
  return htmlText(o.option ?? o.optionContent ?? "") || String(o.option ?? o.optionContent ?? "").trim();
}

function formatRightAnswerDisplay(raw: string): string {
  const variants = parseRightAnswers(raw);
  if (!variants.length) return "—";
  const opts = currentDetail.value?.options || [];
  return variants
    .map((v) => {
      const m = opts.find((o) => o.optionNum.toLowerCase() === v.toLowerCase());
      if (m) {
        const txt = optText(m);
        if (/^(true|false|not given|yes|no)$/i.test(txt)) return txt.toUpperCase();
        return txt ? `${m.optionNum} · ${txt}` : m.optionNum;
      }
      return v;
    })
    .join(" / ");
}

async function ensureReviewLoaded(resultId: string) {
  if (!resultId || resultId in reviewCache) return;
  const existing = pendingReviews.get(resultId);
  if (existing) return existing;
  const p = (async () => {
    state.detailLoading = true;
    try {
      const data = await api.get<ReviewData>(`/practice/v1/results/${encodeURIComponent(resultId)}/review`);
      reviewCache[resultId] = data || null;
    } catch {
      reviewCache[resultId] = null;
    } finally {
      pendingReviews.delete(resultId);
      state.detailLoading = pendingReviews.size > 0;
    }
  })();
  pendingReviews.set(resultId, p);
  return p;
}

async function initDrill() {
  state.loading = true;
  state.err = "";
  try {
    const queryResultId = qParam("resultId");
    const queryCh = (qParam("ch") === "reading" || qParam("ch") === "listening" ? qParam("ch") : "all") as DrillChannelFilter;
    const querySt = (qParam("st") === "done" ? "done" : "todo") as DrillStatusFilter;
    const queryType = qParam("type");
    const rawLimit = qParam("limit");
    const queryLimit = rawLimit && /^\d+$/.test(rawLimit) ? Number(rawLimit) : "all";
    const forceQuery = qParam("source") === "query";

    const cached = !forceQuery ? loadDrillQueue() : null;
    if (cached && cached.items.length > 0) {
      state.items = cached.items;
      state.sourceLabel = cached.sourceLabel || "错题专项重刷";
    } else {
      const allSets = await loadMistakes();
      const filtered = allSets
        .filter((x) => (!queryResultId || x.resultId === queryResultId) && (queryCh === "all" || x.channel === queryCh))
        .filter((x) => {
          reviewed.stamp;
          return queryResultId ? true : !!reviewed.marks[x.resultId] === (querySt === "done");
        })
        .map((x) => ({ ...x, wrong: queryType ? x.wrong.filter((w) => w.typeKey === queryType) : x.wrong }))
        .filter((x) => x.wrong.length > 0);
      const queue = buildDrillQueue(filtered, {
        limit: queryLimit,
        sourceLabel: queryType ? "按题型专项重刷" : queryCh === "listening" ? "听力错题专项重刷" : queryCh === "reading" ? "阅读错题专项重刷" : "错题专项重刷",
        filters: { ch: queryCh, status: querySt, typeKey: queryType || undefined, limit: queryLimit }
      });
      state.items = queue.items;
      state.sourceLabel = queue.sourceLabel;
      if (queue.items.length > 0) saveDrillQueue(queue);
    }

    resetSessionState();
  } catch (e: any) {
    state.err = friendlyError(e, "暂时无法加载错题重刷队列，请稍后重试。");
  }
  state.loading = false;
  if (currentItem.value) {
    void ensureReviewLoaded(currentItem.value.resultId);
    // 预取下一题所在篇目
    const nextItem = state.items[1];
    if (nextItem && nextItem.resultId !== currentItem.value.resultId) {
      void ensureReviewLoaded(nextItem.resultId);
    }
    focusInputSoon();
  }
}

function resetSessionState() {
  state.idx = 0;
  state.input = "";
  state.multiPicked = [];
  state.showOldWrong = false;
  state.showPassage = false;
  state.finished = false;
  state.startedAt = Date.now();
  state.elapsedSec = 0;
  for (const k of Object.keys(attempts)) delete attempts[k];
  for (const k of Object.keys(mastered)) delete mastered[k];
}

function focusInputSoon() {
  nextTick(() => {
    if (inputMode.value === "text" && !currentAttempt.value && !state.finished) {
      inputRef.value?.focus();
    }
  });
}

watch(
  () => state.idx,
  (idx) => {
    state.input = "";
    state.multiPicked = [];
    state.showOldWrong = false;
    state.showPassage = false;
    const item = state.items[idx];
    if (item) {
      void ensureReviewLoaded(item.resultId);
      const nextItem = state.items[idx + 1];
      if (nextItem && nextItem.resultId !== item.resultId) void ensureReviewLoaded(nextItem.resultId);
    }
    focusInputSoon();
  }
);

function pickSingle(val: string) {
  if (currentAttempt.value) return;
  state.input = val;
}

function toggleMulti(val: string) {
  if (currentAttempt.value) return;
  const i = state.multiPicked.indexOf(val);
  if (i >= 0) state.multiPicked.splice(i, 1);
  else state.multiPicked.push(val);
}

function submitCurrent() {
  const item = currentItem.value;
  if (!item || currentAttempt.value) return;
  const val = effectiveInput.value;
  if (!val) {
    toast("请先输入或选择答案，也可以点「跳过看答案」", "info");
    return;
  }
  const ok = gradeDrillAnswer(val, effectiveRightAnswer.value, currentDetail.value?.options);
  attempts[item.uid] = { uid: item.uid, userAnswer: val, correct: ok, skipped: false };
}

function skipCurrent() {
  const item = currentItem.value;
  if (!item || currentAttempt.value) return;
  attempts[item.uid] = { uid: item.uid, userAnswer: "", correct: false, skipped: true };
}

function goNext() {
  if (!state.items.length) return;
  if (state.idx < state.items.length - 1) {
    state.idx++;
  } else {
    state.elapsedSec = Math.max(1, Math.round((Date.now() - state.startedAt) / 1000));
    state.finished = true;
  }
}

async function markItemMastered(item: DrillQuestionItem) {
  if (state.markingUid || mastered[item.uid]) return;
  state.markingUid = item.uid;
  try {
    await markReviewed(item.resultId, { allowLocal: true });
    mastered[item.uid] = true;
    invalidateMistakes();
    refreshToday().catch(() => null);
    toast(`第 ${item.qNumber} 题已标为掌握，并同步更新「${item.title}」复盘状态`, "ok");
  } catch {
    toast("掌握状态暂未保存，可稍后重试", "error");
  }
  state.markingUid = "";
}

function restartUnmastered() {
  const remaining = unmasteredItems.value;
  if (!remaining.length) {
    toast("本轮错题已全部掌握！", "ok");
    return;
  }
  const nextPayload = {
    version: 1 as const,
    createdAt: new Date().toISOString(),
    sourceLabel: `再刷未掌握（${remaining.length} 题）`,
    filters: { ch: "all" as const, status: "todo" as const, limit: "all" as const },
    items: remaining
  };
  saveDrillQueue(nextPayload);
  state.items = remaining;
  state.sourceLabel = nextPayload.sourceLabel;
  resetSessionState();
  focusInputSoon();
}

function itemsToSets(items: DrillQuestionItem[]): MistakeSet[] {
  const map = new Map<string, MistakeSet>();
  for (const it of items) {
    let set = map.get(it.resultId);
    if (!set) {
      set = {
        resultId: it.resultId,
        unitId: it.unitId,
        albumId: it.albumId,
        channel: it.channel,
        title: it.title,
        fullTitle: it.fullTitle,
        at: it.at,
        correct: 0,
        total: 0,
        attempts: 1,
        wrong: []
      };
      map.set(it.resultId, set);
    }
    set.wrong.push({
      questionId: it.questionId,
      qNumber: it.qNumber,
      typeLabel: it.typeLabel,
      typeKey: it.typeKey,
      partId: it.partId,
      userAnswer: attempts[it.uid]?.userAnswer || it.userAnswer,
      rightAnswer: it.rightAnswer
    });
  }
  return [...map.values()];
}

function exportRemaining(format: "md" | "anki") {
  const list = unmasteredItems.value.length ? unmasteredItems.value : state.items;
  const sets = itemsToSets(list);
  const label = unmasteredItems.value.length ? "本次未掌握错题" : state.sourceLabel;
  if (format === "md") {
    exportMistakesMarkdown(sets, { groupBy: "set", filterSummary: label });
    toast(`已导出 ${list.length} 道错题为 Markdown 讲义`, "ok");
  } else {
    exportMistakesAnkiTsv(sets, { filterSummary: label });
    toast(`已导出 ${list.length} 张 Anki 记忆卡片（.tsv）`, "ok");
  }
}

function reviewLinkFor(item: DrillQuestionItem) {
  return {
    name: "review",
    params: { resultId: item.resultId },
    query: {
      from: "mistakes",
      ...(item.questionId ? { questionId: item.questionId } : { q: item.qNumber })
    }
  };
}

async function handleExit() {
  if (!state.finished && answeredCount.value > 0 && state.items.length > 0) {
    const ok = await confirmDialog({
      title: "退出本次专项重刷？",
      body: `已完成 ${answeredCount.value} / ${state.items.length} 题，已标为掌握的记录会保留，未完成进度不会丢失原错题。`,
      ok: "返回错题本",
      cancel: "继续刷题"
    });
    if (!ok) return;
  }
  router.push({ path: "/stats", query: { tab: "mistakes" } });
}

function onKeydown(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    e.preventDefault();
    void handleExit();
    return;
  }
  if (state.loading || state.finished || !currentItem.value) return;

  const target = e.target as HTMLElement | null;
  const inInput = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";

  // 判断题支持 1/2/3 快捷点选（非输入态且未提交）
  if (!inInput && !currentAttempt.value && (inputMode.value === "tfng" || inputMode.value === "ynng")) {
    const hit = judgeOptions.value.find((o) => o.key === e.key);
    if (hit) {
      e.preventDefault();
      pickSingle(hit.value);
      return;
    }
  }

  if (e.key === "Enter") {
    // 若焦点在普通按钮或链接上，交给原生点击避免双触发
    if (!inInput && target && (target.tagName === "BUTTON" || target.tagName === "A")) return;
    e.preventDefault();
    if (!currentAttempt.value) {
      if (effectiveInput.value) submitCurrent();
    } else {
      goNext();
    }
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  void initDrill();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="mdrill">
    <header class="mdrill-top">
      <button type="button" class="btn ghost sm mdrill-back" aria-label="退出专项重刷" @click="handleExit">
        <Icon name="arrow-l" size="sm" />
        <span>退出重刷</span>
      </button>

      <div class="mdrill-mid">
        <span class="mdrill-source ellipsis">{{ state.sourceLabel }}</span>
        <span v-if="!state.loading && state.items.length" class="mdrill-counter num">
          <template v-if="state.finished">已完成 {{ state.items.length }} / {{ state.items.length }} 题</template>
          <template v-else>第 {{ state.idx + 1 }} / {{ state.items.length }} 题</template>
          <span v-if="answeredCount > 0" class="mdrill-tally">
            · 对 <b>{{ correctCount }}</b> / {{ answeredCount }}
          </span>
        </span>
      </div>

      <div class="mdrill-top-r">
        <RouterLink
          v-if="currentItem && !state.finished"
          class="btn ghost sm"
          :to="reviewLinkFor(currentItem)"
          aria-label="查看原卷解析"
        >
          <Icon name="eye" size="sm" />
          <span class="mdrill-hide-m">原卷解析</span>
        </RouterLink>
        <span class="mdrill-kbd-hint mdrill-hide-m" aria-hidden="true">
          <kbd class="kbd">Enter</kbd> 提交/下一题 · <kbd class="kbd">Esc</kbd> 返回
        </span>
      </div>

      <div class="mdrill-prog" role="progressbar" :aria-valuenow="progressPct" aria-valuemin="0" aria-valuemax="100" aria-label="专项重刷进度">
        <i :style="{ width: `${progressPct}%` }" />
      </div>
    </header>

    <main class="mdrill-scroll">
      <div class="mdrill-wrap">
        <div v-if="state.loading" class="card mdrill-card">
          <div class="skel" style="height: 24px; width: 42%; margin-bottom: 14px" />
          <div class="skel" style="height: 76px; border-radius: 12px; margin-bottom: 16px" />
          <div class="skel" style="height: 44px; border-radius: 10px" />
        </div>

        <div v-else-if="state.err" class="card mdrill-card mdrill-center">
          <p class="mdrill-err">{{ state.err }}</p>
          <div class="mdrill-actions">
            <button type="button" class="btn primary" @click="initDrill">重试加载</button>
            <RouterLink class="btn" :to="{ path: '/stats', query: { tab: 'mistakes' } }">返回错题本</RouterLink>
          </div>
        </div>

        <EmptyState
          v-else-if="!state.items.length"
          icon="check"
          title="没有可重刷的错题"
          body="当前筛选条件下没有待重刷错题，可以返回错题本调整筛选条件，或去做新题。"
        >
          <RouterLink class="btn primary" :to="{ path: '/stats', query: { tab: 'mistakes' } }">返回错题本</RouterLink>
        </EmptyState>

        <!-- 收尾战绩卡 -->
        <section v-else-if="state.finished" class="card mdrill-summary" aria-label="本次重刷战绩">
          <div class="mdrill-sum-head">
            <span class="tag primary">专项重刷完成</span>
            <h1 class="serif mdrill-sum-score num">{{ pct((correctCount / state.items.length) * 100) }}</h1>
            <p class="mdrill-sum-sub">
              <template v-if="correctCount === state.items.length">全部一次改对！错题薄弱点已经彻底打通。</template>
              <template v-else-if="correctCount >= state.items.length * 0.7">状态不错，再把剩余 {{ unmasteredItems.length }} 道未掌握错题集中过一遍就稳了。</template>
              <template v-else>发现 {{ unmasteredItems.length }} 道高频易错点，建议立即再刷未掌握错题加深印象。</template>
            </p>
          </div>

          <div class="mdrill-kpis">
            <div class="mdrill-kpi">
              <span class="label">本次刷题</span>
              <strong class="num">{{ state.items.length }} 题</strong>
            </div>
            <div class="mdrill-kpi ok">
              <span class="label">答对题数</span>
              <strong class="num">{{ correctCount }} 题</strong>
            </div>
            <div class="mdrill-kpi primary">
              <span class="label">已标掌握</span>
              <strong class="num">{{ masteredCount }} 题</strong>
            </div>
            <div class="mdrill-kpi">
              <span class="label">本次用时</span>
              <strong class="num">{{ fmtDuration(state.elapsedSec) }}</strong>
            </div>
          </div>

          <div class="mdrill-sum-actions">
            <button
              v-if="unmasteredItems.length"
              type="button"
              class="btn primary lg"
              @click="restartUnmastered"
            >
              <Icon name="repeat" size="sm" />
              再刷未掌握错题（{{ unmasteredItems.length }} 题）
            </button>
            <button type="button" class="btn lg" @click="exportRemaining('md')">
              <Icon name="download" size="sm" />
              导出 Markdown 讲义
            </button>
            <button type="button" class="btn lg" @click="exportRemaining('anki')">
              <Icon name="words" size="sm" />
              导出 Anki 卡片
            </button>
            <RouterLink class="btn ghost lg" :to="{ path: '/stats', query: { tab: 'mistakes' } }">返回错题本</RouterLink>
          </div>

          <div class="mdrill-review-list">
            <h2 class="mdrill-subhead">逐题复盘清单</h2>
            <article v-for="it in state.items" :key="it.uid" class="mdrill-rrow">
              <span class="mdrill-badge" :class="attempts[it.uid]?.correct ? 'ok' : 'bad'">
                <Icon :name="attempts[it.uid]?.correct ? 'check' : 'x'" size="xs" />
              </span>
              <div class="mdrill-rinfo">
                <div class="mdrill-rtitle">
                  <span class="num mdrill-rq">第 {{ it.qNumber }} 题</span>
                  <span class="tag">{{ it.typeLabel }}</span>
                  <span class="ellipsis">{{ it.title }}</span>
                </div>
                <div class="mdrill-rans">
                  本次：<b>{{ attempts[it.uid]?.userAnswer || "未作答" }}</b>
                  · 标准答案：<b class="mdrill-ans-ok">{{ parseRightAnswers(it.rightAnswer)[0] || it.rightAnswer }}</b>
                </div>
              </div>
              <div class="mdrill-ract">
                <span v-if="mastered[it.uid]" class="tag ok"><Icon name="check" size="xs" />已掌握</span>
                <button
                  v-else-if="attempts[it.uid]?.correct"
                  type="button"
                  class="btn sm soft"
                  :disabled="state.markingUid === it.uid"
                  @click="markItemMastered(it)"
                >
                  <Icon name="check" size="xs" />
                  标记已掌握
                </button>
                <RouterLink class="btn ghost sm" :to="reviewLinkFor(it)" :aria-label="`查看第 ${it.qNumber} 题原卷解析`">解析</RouterLink>
              </div>
            </article>
          </div>
        </section>

        <!-- 逐题沉浸重刷卡片 -->
        <article v-else-if="currentItem" class="card mdrill-card">
          <div class="mdrill-meta">
            <span class="tag primary">{{ currentItem.channel === "listening" ? "听力" : "阅读" }}</span>
            <span class="tag outline">{{ currentItem.typeLabel }}</span>
            <span class="tag num">第 {{ currentItem.qNumber }} 题</span>
            <span class="mdrill-passage ellipsis" :title="currentItem.fullTitle">{{ currentItem.title }}</span>
          </div>

          <!-- 原文定位段落（可按需展开；交卷后自动高亮答案句） -->
          <div v-if="currentDetail?.evidenceSentences.length" class="mdrill-ctx-box">
            <button
              type="button"
              class="mdrill-ctx-toggle"
              :aria-expanded="state.showPassage || !!currentAttempt"
              @click="state.showPassage = !state.showPassage"
            >
              <Icon name="book" size="sm" />
              <span>{{ currentAttempt ? "原文答案定位句" : state.showPassage ? "收起原文段落" : "查看原文参考段落" }}</span>
              <Icon :name="state.showPassage || !!currentAttempt ? 'chev-u' : 'chev-d'" size="xs" />
            </button>
            <div v-if="state.showPassage || currentAttempt" class="mdrill-ctx-body selectable">
              <p>
                <span
                  v-for="s in currentDetail.evidenceSentences"
                  :key="s.index"
                  :class="{ 'mdrill-hl': !!currentAttempt && s.hit }"
                >{{ s.text }} </span>
              </p>
            </div>
          </div>

          <!-- 题干区 -->
          <div class="mdrill-stem-box selectable">
            <div v-if="currentDetail?.groupDescHtml" class="mdrill-desc" v-html="currentDetail.groupDescHtml" />
            <div v-if="currentDetail?.stemHtml" class="mdrill-stem" v-html="currentDetail.stemHtml" />
            <div v-else-if="currentItem.stem" class="mdrill-stem">{{ currentItem.stem }}</div>
            <div v-else class="mdrill-stem mdrill-stem-fallback">
              <p>
                <strong>{{ currentItem.fullTitle }}</strong> · 第 <span class="num">{{ currentItem.qNumber }}</span> 题（{{ currentItem.typeLabel }}）
              </p>
              <p class="muted">
                <template v-if="state.detailLoading">正在加载原卷题干与解析…</template>
                <template v-else>快速回忆模式：请直接作答本题，或点击右上角「原卷解析」对照完整卷面。</template>
              </p>
            </div>
          </div>

          <!-- 上次误答提示开关（默认隐藏，避免干扰首次回忆） -->
          <div v-if="!currentAttempt" class="mdrill-hint-row">
            <button type="button" class="link mdrill-hint-btn" @click="state.showOldWrong = !state.showOldWrong">
              {{ state.showOldWrong ? "隐藏上次误答" : "提醒我上次错填了什么" }}
            </button>
            <span v-if="state.showOldWrong" class="mdrill-old-chip">
              上次误答：{{ currentItem.userAnswer || "当时未作答" }}
            </span>
          </div>

          <!-- 作答交互区：判断 / 单选 / 多选 / 填空 -->
          <div class="mdrill-answer-zone">
            <div v-if="inputMode === 'tfng' || inputMode === 'ynng'" class="mdrill-judge-grid" role="group" aria-label="判断题选项">
              <button
                v-for="opt in judgeOptions"
                :key="opt.value"
                type="button"
                class="mdrill-opt mdrill-judge-btn"
                :class="{ on: state.input === opt.value }"
                :aria-pressed="state.input === opt.value"
                :disabled="!!currentAttempt"
                @click="pickSingle(opt.value)"
              >
                <span class="mdrill-opt-key num">{{ opt.key }}</span>
                <span class="mdrill-opt-val">{{ opt.label }}</span>
              </button>
            </div>

            <div v-else-if="inputMode === 'choice' && currentDetail?.options.length" class="mdrill-opt-list" role="group" aria-label="单选题选项">
              <button
                v-for="opt in currentDetail.options"
                :key="opt.optionNum"
                type="button"
                class="mdrill-opt"
                :class="{ on: state.input === opt.optionNum }"
                :aria-pressed="state.input === opt.optionNum"
                :disabled="!!currentAttempt"
                @click="pickSingle(opt.optionNum)"
              >
                <span class="mdrill-opt-key">{{ opt.optionNum }}</span>
                <span class="mdrill-opt-txt">{{ optText(opt) }}</span>
              </button>
            </div>

            <div v-else-if="inputMode === 'multi' && currentDetail?.options.length" class="mdrill-opt-list" role="group" aria-label="多选题选项">
              <button
                v-for="opt in currentDetail.options"
                :key="opt.optionNum"
                type="button"
                class="mdrill-opt"
                :class="{ on: state.multiPicked.includes(opt.optionNum) }"
                :aria-pressed="state.multiPicked.includes(opt.optionNum)"
                :disabled="!!currentAttempt"
                @click="toggleMulti(opt.optionNum)"
              >
                <span class="mdrill-opt-key">{{ opt.optionNum }}</span>
                <span class="mdrill-opt-txt">{{ optText(opt) }}</span>
              </button>
            </div>

            <div v-else class="mdrill-input-wrap">
              <label class="sr-only" for="mdrill-answer-input">输入第 {{ currentItem.qNumber }} 题答案</label>
              <div class="input mdrill-input">
                <input
                  id="mdrill-answer-input"
                  ref="inputRef"
                  v-model="state.input"
                  type="text"
                  autocomplete="off"
                  spellcheck="false"
                  :disabled="!!currentAttempt"
                  placeholder="输入你的答案，按 Enter 立即判分…"
                />
              </div>
            </div>
          </div>

          <!-- 提交前操作条 -->
          <div v-if="!currentAttempt" class="mdrill-actions">
            <button type="button" class="btn primary lg" :disabled="!effectiveInput" @click="submitCurrent">
              <Icon name="check" size="sm" />
              提交判分
            </button>
            <button type="button" class="btn ghost lg" @click="skipCurrent">跳过 · 直接看答案</button>
          </div>

          <!-- 即时判分与解析对比区 -->
          <section
            v-else
            class="mdrill-verdict"
            :class="currentAttempt.correct ? 'ok' : 'bad'"
            aria-live="polite"
          >
            <div class="mdrill-vhead">
              <div class="mdrill-vbadge">
                <Icon :name="currentAttempt.correct ? 'check' : 'x'" size="sm" />
                <strong>
                  {{ currentAttempt.correct ? "答对了！" : currentAttempt.skipped ? "已跳过，对照标准答案复盘" : "还差一点，对照解析巩固一下" }}
                </strong>
              </div>
              <div class="mdrill-vmaster">
                <span v-if="mastered[currentItem.uid]" class="tag ok">
                  <Icon name="check" size="xs" />已标记掌握
                </span>
                <button
                  v-else
                  type="button"
                  class="btn sm"
                  :class="currentAttempt.correct ? 'soft' : 'ghost'"
                  :disabled="state.markingUid === currentItem.uid"
                  @click="markItemMastered(currentItem)"
                >
                  <Icon name="check" size="sm" />
                  {{ state.markingUid === currentItem.uid ? "保存中…" : "标记已掌握" }}
                </button>
              </div>
            </div>

            <div class="mdrill-compare">
              <div class="mdrill-cmp-cell">
                <span class="label">本次作答</span>
                <strong :class="currentAttempt.correct ? 'mdrill-ans-ok' : 'mdrill-ans-bad'">
                  {{ currentAttempt.userAnswer || "未作答" }}
                </strong>
              </div>
              <div class="mdrill-cmp-cell">
                <span class="label">标准答案</span>
                <strong class="mdrill-ans-ok">{{ formatRightAnswerDisplay(effectiveRightAnswer) }}</strong>
              </div>
              <div class="mdrill-cmp-cell">
                <span class="label">上次误答</span>
                <span class="muted-2">{{ currentItem.userAnswer || "未作答" }}</span>
              </div>
            </div>

            <div v-if="currentDetail?.analyses.length" class="mdrill-analyses selectable">
              <div v-for="(an, i) in currentDetail.analyses" :key="i" class="mdrill-an">
                <span class="tag note">{{ an.label }}</span>
                <div class="mdrill-an-body" v-html="an.html" />
              </div>
            </div>
            <div v-else-if="currentItem.analysis" class="mdrill-analyses selectable">
              <div class="mdrill-an">
                <span class="tag note">解析摘要</span>
                <div class="mdrill-an-body">{{ currentItem.analysis }}</div>
              </div>
            </div>

            <div class="mdrill-actions mdrill-next-bar">
              <button type="button" class="btn primary lg" @click="goNext">
                <span>{{ state.idx < state.items.length - 1 ? "下一题" : "查看本次战绩" }}</span>
                <Icon name="chev-r" size="sm" />
              </button>
              <RouterLink class="btn lg" :to="reviewLinkFor(currentItem)">
                <Icon name="eye" size="sm" />
                去原卷精读
              </RouterLink>
            </div>
          </section>
        </article>
      </div>
    </main>
  </div>
</template>

<style scoped>
.mdrill {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--c-bg);
  color: var(--c-text);
}
.mdrill-top {
  position: relative;
  height: var(--titlebar-h);
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 18px 0 calc(18px + var(--lights-w));
  background: var(--c-surface);
  border-bottom: 1px solid var(--c-divider);
  flex: none;
}
.mdrill-back {
  flex: none;
}
.mdrill-mid {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.mdrill-source {
  font-weight: 600;
  font-size: var(--fs-14);
  color: var(--c-text);
}
.mdrill-counter {
  flex: none;
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.mdrill-tally b {
  color: var(--c-correct-text);
  font-weight: 600;
}
.mdrill-top-r {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
}
.mdrill-kbd-hint {
  font-size: var(--fs-11);
  color: var(--c-text-3);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.mdrill-prog {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 3px;
  background: var(--c-divider);
  overflow: hidden;
}
.mdrill-prog > i {
  display: block;
  height: 100%;
  background: var(--c-primary);
  transition: width var(--dur-slow) var(--ease);
}

.mdrill-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 28px 20px 48px;
}
.mdrill-wrap {
  max-width: 760px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.mdrill-card {
  padding: 26px 28px 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  box-shadow: var(--sh-2);
}
.mdrill-center {
  align-items: center;
  text-align: center;
  padding: 40px 24px;
}
.mdrill-err {
  color: var(--c-wrong-text);
  font-size: var(--fs-14);
}
.mdrill-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.mdrill-passage {
  margin-left: auto;
  font-size: var(--fs-12);
  color: var(--c-text-3);
  max-width: 48%;
}

.mdrill-ctx-box {
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  overflow: hidden;
}
.mdrill-ctx-toggle {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 10px 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-12);
  font-weight: 500;
  color: var(--c-text-2);
  cursor: pointer;
  text-align: left;
}
.mdrill-ctx-toggle:hover {
  background: var(--c-hover);
  color: var(--c-text);
}
.mdrill-ctx-toggle .ic:last-child {
  margin-left: auto;
}
.mdrill-ctx-body {
  padding: 12px 16px 14px;
  border-top: 1px solid var(--c-divider);
  font-family: var(--font-read);
  font-size: var(--fs-14);
  line-height: var(--lh-read);
  color: var(--c-text-2);
}
.mdrill-hl {
  background: var(--c-hl-answer);
  color: var(--c-text);
  padding: 1px 3px;
  border-radius: 4px;
}

.mdrill-stem-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mdrill-desc {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.6;
  padding: 8px 12px;
  border-left: 2px solid var(--c-border-strong);
  background: var(--c-surface-2);
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
}
.mdrill-stem {
  font-family: var(--font-read);
  font-size: var(--fs-17);
  line-height: 1.72;
  color: var(--c-text);
}
.mdrill-stem-fallback {
  font-family: var(--font-ui);
  font-size: var(--fs-15);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mdrill-hint-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: var(--fs-12);
}
.mdrill-hint-btn {
  border: 0;
  background: none;
  padding: 0;
  color: var(--c-primary-text);
  cursor: pointer;
}
.mdrill-hint-btn:hover {
  text-decoration: underline;
}
.mdrill-old-chip {
  padding: 2px 10px;
  border-radius: var(--r-full);
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
  font-weight: 500;
}

.mdrill-answer-zone {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mdrill-judge-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.mdrill-opt-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mdrill-opt {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--c-border-strong);
  background: var(--n-0);
  color: var(--c-text);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.mdrill-opt:hover:not(:disabled) {
  border-color: var(--c-primary);
  background: var(--c-surface);
}
.mdrill-opt.on {
  border-color: var(--c-primary);
  background: var(--c-primary-soft);
  color: var(--c-text);
  box-shadow: 0 0 0 2px var(--c-focus);
}
.mdrill-opt:disabled {
  opacity: 0.72;
  cursor: default;
}
.mdrill-judge-btn {
  justify-content: center;
  padding: 14px 12px;
  font-weight: 600;
}
.mdrill-opt-key {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--c-surface-3);
  color: var(--c-text-2);
  font-size: var(--fs-12);
  font-weight: 600;
  display: inline-grid;
  place-items: center;
  flex: none;
}
.mdrill-opt.on .mdrill-opt-key {
  background: var(--c-primary-fill);
  color: var(--c-on-primary);
}
.mdrill-opt-val,
.mdrill-opt-txt {
  font-size: var(--fs-14);
  line-height: 1.5;
}
.mdrill-input {
  height: 46px;
  padding: 0 14px;
  font-size: var(--fs-15);
}

.mdrill-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.mdrill-verdict {
  margin-top: 4px;
  padding: 18px 20px;
  border-radius: var(--r-lg);
  border: 1px solid var(--c-border);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.mdrill-verdict.ok {
  background: var(--c-correct-soft);
  border-color: color-mix(in srgb, var(--c-correct) 44%, var(--c-border));
}
.mdrill-verdict.bad {
  background: var(--c-wrong-soft);
  border-color: color-mix(in srgb, var(--c-wrong) 44%, var(--c-border));
}
.mdrill-vhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.mdrill-vbadge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-15);
}
.mdrill-verdict.ok .mdrill-vbadge {
  color: var(--c-correct-text);
}
.mdrill-verdict.bad .mdrill-vbadge {
  color: var(--c-wrong-text);
}
.mdrill-vmaster {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.mdrill-compare {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.mdrill-cmp-cell {
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface);
  border: 1px solid var(--c-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  word-break: break-word;
}
.mdrill-ans-ok {
  color: var(--c-correct-text);
  font-weight: 600;
}
.mdrill-ans-bad {
  color: var(--c-wrong-text);
  font-weight: 600;
}
.mdrill-analyses {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: var(--c-surface);
  border: 1px solid var(--c-border);
}
.mdrill-an {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}
.mdrill-an-body {
  font-size: var(--fs-13);
  line-height: 1.65;
  color: var(--c-text-2);
}
.mdrill-next-bar {
  padding-top: 2px;
}

/* 收尾战绩卡 */
.mdrill-summary {
  padding: 28px 28px 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  box-shadow: var(--sh-2);
}
.mdrill-sum-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
}
.mdrill-sum-score {
  font-size: 44px;
  line-height: 1.1;
  font-weight: 700;
  color: var(--c-primary-text);
}
.mdrill-sum-sub {
  font-size: var(--fs-14);
  color: var(--c-text-2);
  max-width: 480px;
}
.mdrill-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.mdrill-kpi {
  padding: 12px 14px;
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mdrill-kpi strong {
  font-size: var(--fs-17);
  color: var(--c-text);
}
.mdrill-kpi.ok strong {
  color: var(--c-correct-text);
}
.mdrill-kpi.primary strong {
  color: var(--c-primary-text);
}
.mdrill-sum-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}
.mdrill-review-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--c-divider);
}
.mdrill-subhead {
  font-size: var(--fs-13);
  font-weight: 600;
  color: var(--c-text-2);
  margin-bottom: 4px;
}
.mdrill-rrow {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  border: 1px solid var(--c-divider);
  min-width: 0;
}
.mdrill-badge {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  flex: none;
}
.mdrill-badge.ok {
  background: var(--c-correct-soft);
  color: var(--c-correct-text);
}
.mdrill-badge.bad {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.mdrill-rinfo {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.mdrill-rtitle {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-13);
  min-width: 0;
}
.mdrill-rq {
  font-weight: 600;
  flex: none;
}
.mdrill-rans {
  font-size: var(--fs-12);
  color: var(--c-text-3);
}
.mdrill-ract {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

@media (max-width: 720px) {
  .mdrill-top {
    padding: 0 12px;
    gap: 8px;
  }
  .mdrill-hide-m {
    display: none;
  }
  .mdrill-scroll {
    padding: 16px 12px 36px;
  }
  .mdrill-card,
  .mdrill-summary {
    padding: 18px 16px;
  }
  .mdrill-passage {
    margin-left: 0;
    max-width: 100%;
    width: 100%;
  }
  .mdrill-judge-grid {
    grid-template-columns: 1fr;
  }
  .mdrill-compare {
    grid-template-columns: 1fr;
  }
  .mdrill-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .mdrill-opt,
  .mdrill-ctx-toggle,
  .mdrill-hint-btn,
  .mdrill .btn,
  .mdrill .btn.sm,
  .mdrill .btn.lg {
    min-height: 44px;
    min-width: 44px;
  }
  .mdrill-rrow {
    flex-wrap: wrap;
  }
  .mdrill-ract {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
