<script setup lang="ts">
// 报告（PM-SPEC §3.2：合并原「强弱项」与「统计」）：三个页签 ?tab=ability|records|mistakes（错题本）。
//   能力画像 = CoachDiagnosis（嵌入版）；练习记录 = 做题量、正确率趋势、题型与错因分布、练习日历、最近练习。
//   性能改造（C20）：默认进入 ability 时 0 份 review 请求；仅进入 records 时按需加载，优先单次 GET /practice/v1/me/stats-summary，
//   旧端降级至最多 20 条 + concurrency=4 并发池 + AbortController 切页/卸载立即取消。
// 类名统一 rp- 前缀（本页样式非 scoped，裸的 .heat/.c1/.f 曾和单词页、设置页撞名）。
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import CoachDiagnosis from "./CoachDiagnosis.vue";
import SpkAnswerHistory from "@/components/speaking/SpkAnswerHistory.vue";
import { loadSpeakingRecords, type SpeakingRecord } from "@/lib/speakingRecords";
import { cs, loadCoach } from "@/lib/coach";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api } from "@/lib/api";
import { authState } from "@/lib/auth";
import { cloudSync } from "@/lib/cloudSync";
import { currentDraftOwner, draftSessionState, reconcileDraftOwner } from "@/lib/drafts";
import { dateTime, fmtBand, pct, typeLabel } from "@/lib/format";
import { cardList, dayKey, loadVocab, logByDay } from "@/lib/vocab/store";
import { isMastered } from "@/lib/vocab/fsrs";
import type { ReviewData } from "@/lib/types";
import type { ShareCardScoreData, ShareCardStreakData } from "@/lib/shareCard";
import { isWritingOwnershipError, loadWritingHistory, writingErrorInfo, type WRecord } from "@/lib/writing";

const MistakeBook = defineAsyncComponent(() => import("@/components/coach/MistakeBook.vue"));
const SharePosterModal = defineAsyncComponent(() => import("@/components/growth/SharePosterModal.vue"));

const FALLBACK_MAX_REVIEWS = 20;
const FALLBACK_CONCURRENCY = 4;

interface Rec {
  recordId: string;
  channel: string;
  titleEn: string;
  titleZh?: string;
  accuracy: number | null;
  completedAt: string;
  reviewTarget?: { attemptId: string };
}

interface StatsSummaryDay {
  day: string;
  n?: number;
  count?: number;
  q?: number;
  c?: number;
  questions?: number;
  correct?: number;
  acc?: number | null;
  rAcc?: number | null;
  lAcc?: number | null;
}

interface StatsSummaryType {
  channel: "reading" | "listening";
  type: string;
  label?: string;
  n: number;
  correct: number;
  acc: number;
}

interface StatsSummaryRecent {
  attemptId: string;
  recordId?: string;
  unitId?: string;
  channel: "reading" | "listening";
  titleEn: string;
  titleZh?: string;
  accuracy: number | null;
  correct?: number;
  total?: number;
  elapsedSeconds?: number | null;
  completedAt: string;
  blank?: boolean;
}

interface StatsSummaryCauseItem {
  key: string;
  label?: string;
  n: number;
}

interface StatsSummaryResponse {
  totalAttempts: number;
  blankAttempts?: number;
  gradedAttempts?: number;
  totalQuestions: number;
  totalCorrect?: number;
  readingAccuracy: number | null;
  listeningAccuracy: number | null;
  readingQuestions?: number;
  listeningQuestions?: number;
  readingAnswered?: number;
  listeningAnswered?: number;
  byDay: StatsSummaryDay[];
  byType: StatsSummaryType[];
  errorCauses?: StatsSummaryCauseItem[] | { blank: number; spelling: number; judgment: number; comprehension: number };
  errorCausesDetail?: { blank: number; spell: number; form: number; tfng: number; choice: number };
  recent: StatsSummaryRecent[];
}

function isValidStatsSummary(v: unknown): v is StatsSummaryResponse {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.totalAttempts === "number" &&
    Number.isFinite(o.totalAttempts) &&
    Array.isArray(o.byDay) &&
    Array.isArray(o.byType) &&
    Array.isArray(o.recent);
}

const router = useRouter();
const route = useRoute();
const tab = computed(() => (route.query.tab === "records" ? "records" : route.query.tab === "mistakes" ? "mistakes" : "ability"));
// 切页签时清掉错题本自己的筛选参数（ch/st/type/view）
const setTab = (t: "ability" | "records" | "mistakes") => router.replace({ query: { tab: t } });

const shareOpen = ref(false);
const s = reactive({
  loading: false,
  total: 0,
  pages: 1,
  more: false,
  recentN: 10,
  summary: null as StatsSummaryResponse | null,
  recs: [] as Rec[],
  reviews: [] as { rec: Rec; d: ReviewData }[],
  writing: [] as WRecord[],
  writingErr: "",
  speaking: [] as SpeakingRecord[]
});

let sessionEpoch = 0;
let loadSeq = 0;
let unmounted = false;
let recordsLoaded = false;
let recordsDirty = true;
let activeAbort: AbortController | null = null;
let lastOwner = currentDraftOwner();
let lastSwitchSeq = cloudSync.accountSwitchSeq;

function abortActiveLoad() {
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
  loadSeq += 1;
}

function isSessionCurrent(myEpoch: number, myOwner: string | null, mySwitchSeq: number): boolean {
  return !unmounted &&
    myEpoch === sessionEpoch &&
    !draftSessionState.stale &&
    cloudSync.accountSwitchSeq === mySwitchSeq &&
    currentDraftOwner() === myOwner;
}

function resetRecords() {
  s.total = 0;
  s.pages = 1;
  s.more = false;
  s.recentN = 10;
  s.summary = null;
  s.recs = [];
  s.reviews = [];
  s.writing = [];
  s.writingErr = "";
  s.speaking = [];
  recordsLoaded = false;
  recordsDirty = true;
}

async function fetchReviewsBounded(
  items: Rec[],
  signal: AbortSignal,
  isStillValid: () => boolean
): Promise<{ rec: Rec; d: ReviewData }[]> {
  const capped = items.slice(0, FALLBACK_MAX_REVIEWS);
  if (!capped.length) return [];
  const slots: ({ rec: Rec; d: ReviewData } | null)[] = new Array(capped.length).fill(null);
  let cursor = 0;
  const workerCount = Math.min(FALLBACK_CONCURRENCY, capped.length);
  const runWorker = async () => {
    while (!signal.aborted && isStillValid()) {
      const idx = cursor++;
      if (idx >= capped.length) return;
      const item = capped[idx];
      try {
        const d = await api.get<ReviewData>(`/practice/v1/results/${item.reviewTarget?.attemptId || item.recordId}/review`);
        if (signal.aborted || !isStillValid()) return;
        if (d) slots[idx] = { rec: item, d };
      } catch {
        slots[idx] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  if (signal.aborted || !isStillValid()) return [];
  return slots.filter((x): x is { rec: Rec; d: ReviewData } => x !== null);
}

async function loadRecords() {
  abortActiveLoad();
  const mySeq = loadSeq;
  const myEpoch = sessionEpoch;
  const myOwner = currentDraftOwner();
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  if (draftSessionState.stale) {
    resetRecords();
    s.loading = false;
    return;
  }
  const rec = reconcileDraftOwner();
  if (!rec.allowed && rec.reason === "unconfirmed_identity") {
    s.loading = true;
    return;
  }
  const ctl = new AbortController();
  activeAbort = ctl;
  const { signal } = ctl;
  const stillValid = () => !signal.aborted && mySeq === loadSeq && isSessionCurrent(myEpoch, myOwner, mySwitchSeq);

  s.loading = true;
  s.writingErr = "";

  // 1) 优先单次轻量聚合 GET /practice/v1/me/stats-summary（<10KB，0 份 review 瀑布）
  let usedSummary = false;
  try {
    const sum = await api.get<StatsSummaryResponse>("/practice/v1/me/stats-summary");
    if (!stillValid()) return;
    if (isValidStatsSummary(sum)) {
      usedSummary = true;
      s.summary = sum;
      s.reviews = [];
      s.recs = sum.recent.map((r) => ({
        recordId: r.recordId || r.attemptId,
        channel: r.channel,
        titleEn: r.titleEn,
        titleZh: r.titleZh,
        accuracy: r.accuracy,
        completedAt: r.completedAt,
        reviewTarget: { attemptId: r.attemptId }
      }));
      // webapi 返回 gradedAttempts 且 totalAttempts 已含空卷；localBackend 未返回 gradedAttempts 且 totalAttempts 不含空卷
      const hasGradedAttempts = typeof sum.gradedAttempts === "number" && Number.isFinite(sum.gradedAttempts);
      const allAttempts = hasGradedAttempts ? sum.totalAttempts : sum.totalAttempts + (sum.blankAttempts || 0);
      s.total = Math.max(allAttempts, s.recs.length);
      s.pages = 0; // 点击“显示更早的记录”时从第 1 页继续补齐历史列表
    }
  } catch {
    /* 旧端 404/未实现，降级到有限并发池 */
  }
  if (!stillValid()) return;

  // 2) 旧服务端优雅降级：最多取最近 20 条 + concurrency=4 并发池 + AbortController 取消
  if (!usedSummary) {
    s.summary = null;
    try {
      const r = await api.get<{ records?: Rec[]; list?: Rec[]; total?: number }>("/practice/v1/me/practice-history/records", { pageNo: 1, pageSize: 300 });
      if (!stillValid()) return;
      const recs = (r.records || r.list || []).filter((x) => x.channel === "reading" || x.channel === "listening");
      s.recs = recs;
      s.total = Math.max(recs.length, Number(r.total) || 0);
      s.pages = 1;
      const reviews = await fetchReviewsBounded(recs, signal, stillValid);
      if (!stillValid()) return;
      s.reviews = reviews;
    } catch { /* 没有记录 */ }
  }
  if (!stillValid()) return;

  // 3) 写作对账（完整保留 25 号跨账号隔离与错误边界）
  try {
    const writing = await loadWritingHistory();
    if (!stillValid()) return;
    s.writing = writing;
    s.writingErr = "";
  } catch (e: unknown) {
    if (signal.aborted || mySeq !== loadSeq || unmounted || myEpoch !== sessionEpoch || cloudSync.accountSwitchSeq !== mySwitchSeq) return;
    if (draftSessionState.stale) {
      resetRecords();
      s.loading = false;
      return;
    }
    if (isWritingOwnershipError(e) && currentDraftOwner() !== myOwner) return;
    s.writing = [];
    s.writingErr = writingErrorInfo(e, "写作记录加载失败").text;
  }
  if (!stillValid()) return;

  const speaking = await loadSpeakingRecords().then(({ history }) => history).catch(() => []);
  if (!stillValid()) return;
  s.speaking = speaking;

  await loadVocab().catch(() => null);
  if (!stillValid()) return;
  await loadCoach().catch(() => null);
  if (!stillValid()) return;

  recordsLoaded = true;
  recordsDirty = false;
  if (activeAbort === ctl) activeAbort = null;
  s.loading = false;
}

watch(tab, (next, prev) => {
  if (unmounted) return;
  if (prev === "records" && next !== "records") {
    const wasLoading = s.loading;
    abortActiveLoad();
    if (wasLoading) {
      recordsDirty = true;
      s.loading = false;
    }
  }
  if (next === "records" && (!recordsLoaded || recordsDirty)) {
    void loadRecords();
  }
});

watch(
  () => [authState.status, authState.user?.id ?? "", authState.user?.phone ?? "", cloudSync.accountSwitchSeq, draftSessionState.stale] as const,
  ([status, _uid, _phone, switchSeq, stale]) => {
    if (unmounted) return;
    const nextOwner = currentDraftOwner();
    const seqChanged = switchSeq !== lastSwitchSeq;
    const ownerChanged = nextOwner !== lastOwner;
    lastSwitchSeq = switchSeq;
    if (stale) {
      sessionEpoch += 1;
      abortActiveLoad();
      lastOwner = nextOwner;
      resetRecords();
      s.loading = false;
      return;
    }
    if (seqChanged || ownerChanged) {
      sessionEpoch += 1;
      abortActiveLoad();
      lastOwner = nextOwner;
      resetRecords();
      if (tab.value === "records" && (status === "signedIn" || status === "offline" || status === "guest")) {
        void loadRecords();
      } else {
        s.loading = false;
      }
    }
  },
  { flush: "sync" }
);

watch(
  () => cloudSync.dataVersion,
  (v) => {
    if (v <= 0 || unmounted || draftSessionState.stale) return;
    recordsDirty = true;
    if (tab.value === "records" && (authState.status === "signedIn" || authState.status === "offline" || authState.status === "guest")) {
      void loadRecords();
    }
  }
);

onMounted(() => {
  if (tab.value === "records") {
    void loadRecords();
  }
});
onBeforeUnmount(() => {
  unmounted = true;
  abortActiveLoad();
});

// 一题没答就交的空卷（打开看答案、误点交卷）：列在“最近练习”里，但不算进正确率、题型、错因和趋势，
// 与能力画像、错题本的口径一致（主进程 isBlankExamPayload）
const isBlank = (d: ReviewData) => !(d.parts || []).some((p) => (p.groups || []).some((g) => (g.questions || []).some((q) => String(q.userAnswer ?? "").trim() !== "")));
const blankIds = computed(() => {
  const ids = new Set(s.reviews.filter((r) => isBlank(r.d)).map((r) => r.rec.recordId));
  if (s.summary) {
    for (const r of s.summary.recent) {
      if (r.blank) ids.add(r.recordId || r.attemptId);
    }
  }
  return ids;
});
// 逐题（仅降级模式计算）
const qs = computed(() => s.reviews.filter((r) => !blankIds.value.has(r.rec.recordId)).flatMap(({ rec, d }) => d.parts.flatMap((p) => p.groups.flatMap((g) => g.questions.map((q) => ({ ch: rec.channel, day: dayKey(new Date(rec.completedAt.replace(" ", "T"))), type: typeLabel({ type: g.type, subtype: g.questionSubtype }, rec.channel), g, q }))))));
const graded = computed(() => qs.value.filter((x) => x.q.state != null));
const acc = (list: typeof graded.value) => (list.length ? (list.filter((x) => x.q.state === "1").length / list.length) * 100 : null);
// 已判分 ≠ 作答：空着交卷的题也会判分（判错），分开写，和下面错因里的“没作答”对得上
const answered = (x: { q: { userAnswer?: unknown } }) => String(x.q.userAnswer ?? "").trim() !== "";
function gradedSub(ch: "reading" | "listening") {
  if (s.summary) {
    const explicitQ = ch === "reading" ? s.summary.readingQuestions : s.summary.listeningQuestions;
    const q = explicitQ != null
      ? explicitQ
      : s.summary.byType.filter((t) => t.channel === ch).reduce((sum, t) => sum + (Number(t.n) || 0), 0);
    const explicitAns = ch === "reading" ? s.summary.readingAnswered : s.summary.listeningAnswered;
    const ans = explicitAns != null ? explicitAns : q;
    return ans === q ? `${q} 题已判分` : `${q} 题已判分 · 作答 ${ans} 题`;
  }
  const list = graded.value.filter((x) => x.ch === ch);
  const n = list.filter(answered).length;
  return n === list.length ? `${list.length} 题已判分` : `${list.length} 题已判分 · 作答 ${n} 题`;
}
const isUsableWritingBand = (b: unknown): b is number => typeof b === "number" && Number.isFinite(b) && b > 0 && b <= 9;
const writingTile = computed(() => {
  if (s.writingErr) return { k: "写作", v: "—", sub: s.writingErr };
  const total = s.writing.length;
  if (!total) return { k: "写作", v: "0", sub: "篇" };
  const bands = s.writing.map((w) => w.band).filter(isUsableWritingBand);
  if (!bands.length) return { k: "写作", v: `${total}`, sub: "篇 · 未评分" };
  const avg = bands.reduce((a, b) => a + b, 0) / bands.length;
  const sub = bands.length === total
    ? `篇 · AI 均分 ${fmtBand(avg)}`
    : `篇 · ${bands.length} 篇已评 · AI 均分 ${fmtBand(avg)}`;
  return { k: "写作", v: `${total}`, sub };
});
const readingAccValue = computed(() => (s.summary ? s.summary.readingAccuracy : acc(graded.value.filter((x) => x.ch === "reading"))));
const listeningAccValue = computed(() => (s.summary ? s.summary.listeningAccuracy : acc(graded.value.filter((x) => x.ch === "listening"))));
const totalQuestionsCount = computed(() => (s.summary ? s.summary.totalQuestions : qs.value.length));
const blankCount = computed(() => (s.summary ? (s.summary.blankAttempts || 0) : blankIds.value.size));

const tiles = computed(() => [
  { k: "做题", v: `${s.total || s.recs.length}`, sub: `篇 · ${totalQuestionsCount.value} 题${blankCount.value ? ` · ${blankCount.value} 篇空卷不计` : ""}` },
  { k: "阅读正确率", v: pct(readingAccValue.value), sub: gradedSub("reading") },
  { k: "听力正确率", v: pct(listeningAccValue.value), sub: gradedSub("listening") },
  writingTile.value,
  { k: "口语", v: `${s.speaking.length}`, sub: "条练习记录" },
  { k: "单词", v: `${cardList().filter((c) => c.state !== 0).length}`, sub: `已学 · 掌握 ${cardList().filter(isMastered).length}` },
  { k: "连续打卡", v: `${streakDays.value}`, sub: cs.plan ? "天 · 完成至少 1 项计划任务" : "天 · 当天有练习或背词" }
]);

// 正确率趋势（按天，阅读/听力）
const trend = computed(() => {
  if (s.summary) {
    const hasChannelDay = s.summary.byDay.some((d) => d.rAcc != null || d.lAcc != null);
    if (hasChannelDay) {
      const withAcc = s.summary.byDay.filter((d) => d.rAcc != null || d.lAcc != null).slice(-14);
      return {
        days: withAcc.map((d) => d.day),
        r: withAcc.map((d) => (d.rAcc == null ? null : d.rAcc)),
        l: withAcc.map((d) => (d.lAcc == null ? null : d.lAcc))
      };
    }
    const byDayCh = new Map<string, { rSum: number; rN: number; lSum: number; lN: number }>();
    for (const r of s.summary.recent) {
      if (r.blank || r.accuracy == null || !Number.isFinite(r.accuracy)) continue;
      const dt = new Date(String(r.completedAt || "").replace(" ", "T"));
      if (!Number.isFinite(dt.getTime())) continue;
      const d = dayKey(dt);
      let cur = byDayCh.get(d);
      if (!cur) { cur = { rSum: 0, rN: 0, lSum: 0, lN: 0 }; byDayCh.set(d, cur); }
      if (r.channel === "reading") { cur.rSum += r.accuracy; cur.rN += 1; }
      else if (r.channel === "listening") { cur.lSum += r.accuracy; cur.lN += 1; }
    }
    const recentDays = [...byDayCh.keys()].sort().slice(-14);
    if (recentDays.length > 0) {
      return {
        days: recentDays,
        r: recentDays.map((d) => { const e = byDayCh.get(d)!; return e.rN ? e.rSum / e.rN : null; }),
        l: recentDays.map((d) => { const e = byDayCh.get(d)!; return e.lN ? e.lSum / e.lN : null; })
      };
    }
    const fallbackDays = s.summary.byDay.filter((d) => (d.questions ?? d.q ?? 0) > 0 || d.acc != null).slice(-14);
    const onlyListening = s.summary.readingAccuracy == null && s.summary.listeningAccuracy != null;
    const dayAccOf = (d: StatsSummaryDay) => {
      if (d.acc != null && Number.isFinite(d.acc)) return d.acc;
      const q = d.questions ?? d.q ?? 0;
      const c = d.correct ?? d.c ?? 0;
      return q > 0 ? (c / q) * 100 : null;
    };
    return {
      days: fallbackDays.map((d) => d.day),
      r: fallbackDays.map((d) => (onlyListening ? null : dayAccOf(d))),
      l: fallbackDays.map((d) => (onlyListening ? dayAccOf(d) : null))
    };
  }
  const days = [...new Set(graded.value.map((x) => x.day))].sort().slice(-14);
  const line = (ch: string) => days.map((d) => acc(graded.value.filter((x) => x.ch === ch && x.day === d)));
  return { days, r: line("reading"), l: line("listening") };
});
const W = 860, H = 160; // 只决定图的长宽比：卡片约 950px 宽时正好铺满
function path(vals: (number | null)[]) {
  const n = Math.max(1, trend.value.days.length - 1);
  const pts = vals.map((v, i) => (v == null ? null : [(i / n) * W, H - (v / 100) * H] as const)).filter(Boolean) as (readonly [number, number])[];
  return pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
}
const pts = (vals: (number | null)[]) => {
  const n = Math.max(1, trend.value.days.length - 1);
  return vals.map((v, i) => (v == null ? null : { x: (i / n) * W, y: H - (v / 100) * H, v })).filter(Boolean) as { x: number; y: number; v: number }[];
};

// 题型
const types = computed(() => {
  if (s.summary) {
    return s.summary.byType.slice(0, 10).map((t) => ({
      k: `${t.channel === "listening" ? "听" : "读"}·${t.label || t.type}`,
      n: t.n,
      ok: t.correct,
      ch: t.channel,
      acc: t.acc
    }));
  }
  const m = new Map<string, { n: number; ok: number; ch: string }>();
  for (const x of graded.value) {
    const k = `${x.ch === "listening" ? "听" : "读"}·${x.type}`;
    const e = m.get(k) || { n: 0, ok: 0, ch: x.ch };
    e.n++;
    if (x.q.state === "1") e.ok++;
    m.set(k, e);
  }
  return [...m.entries()].map(([k, e]) => ({ k, ...e, acc: (e.ok / e.n) * 100 })).sort((a, b) => b.n - a.n).slice(0, 10);
});

// 错因（按答案判断）
function lev(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const causes = computed(() => {
  const c = { blank: 0, spell: 0, form: 0, tfng: 0, choice: 0 };
  if (s.summary) {
    if (s.summary.errorCausesDetail) {
      c.blank = Number(s.summary.errorCausesDetail.blank) || 0;
      c.spell = Number(s.summary.errorCausesDetail.spell) || 0;
      c.form = Number(s.summary.errorCausesDetail.form) || 0;
      c.tfng = Number(s.summary.errorCausesDetail.tfng) || 0;
      c.choice = Number(s.summary.errorCausesDetail.choice) || 0;
    } else if (Array.isArray(s.summary.errorCauses)) {
      for (const item of s.summary.errorCauses) {
        const n = Number(item?.n) || 0;
        if (item?.key === "blank") c.blank += n;
        else if (item?.key === "spell" || item?.key === "spelling") c.spell += n;
        else if (item?.key === "form") c.form += n;
        else if (item?.key === "tfng" || item?.key === "judgment") c.tfng += n;
        else if (item?.key === "choice" || item?.key === "comprehension") c.choice += n;
      }
    } else if (s.summary.errorCauses && typeof s.summary.errorCauses === "object") {
      c.blank = Number(s.summary.errorCauses.blank) || 0;
      c.spell = Number(s.summary.errorCauses.spelling) || 0;
      c.tfng = Number(s.summary.errorCauses.judgment) || 0;
      c.choice = Number(s.summary.errorCauses.comprehension) || 0;
    }
  } else {
    // 非正确即错：state "0"（留空）和 "2"（答错）等所有非 "1" 的已判分题都计入
    for (const x of graded.value.filter((y) => y.q.state !== "1")) {
      const u = String(x.q.userAnswer || "").trim().toLowerCase();
      const r = String(x.q.rightAnswer || "").split("|").map((t) => t.trim().toLowerCase());
      if (!u) c.blank++;
      else if (x.g.type === "fill-in-the-blank") {
        if (r.some((t) => t.replace(/s$/, "") === u.replace(/s$/, "") || t.replace(/^(the|a|an) /, "") === u.replace(/^(the|a|an) /, ""))) c.form++;
        else if (r.some((t) => lev(t, u) <= 2)) c.spell++;
        else c.choice++;
      } else if (/judgment/.test(x.g.questionSubtype || "")) c.tfng++;
      else c.choice++;
    }
  }
  const total = Object.values(c).reduce((a, b) => a + b, 0) || 1;
  return [
    { k: "没作答", n: c.blank, cls: "rp-c1" },
    { k: "拼写差一点", n: c.spell, cls: "rp-c2" },
    { k: "单复数/冠词", n: c.form, cls: "rp-c3" },
    { k: "判断题混淆", n: c.tfng, cls: "rp-c4" },
    { k: "理解或定位错", n: c.choice, cls: "rp-c5" }
  ].map((x) => ({ ...x, p: (x.n / total) * 100 }));
});
const wrongTotal = computed(() => causes.value.reduce((a, b) => a + b.n, 0));

// 练习日历（做题 + 背单词 + 写作 + 口语）
const heat = computed(() => {
  const count: Record<string, number> = {};
  const add = (d: string, n = 1) => { if (d) count[d] = (count[d] || 0) + n; };
  if (s.summary) {
    for (const d of s.summary.byDay) {
      const n = Number(d.n ?? d.count ?? 0);
      if (Number.isFinite(n) && n > 0) add(d.day, n * 10);
    }
  } else {
    for (const r of s.recs) add(dayKey(new Date(r.completedAt.replace(" ", "T"))), 10);
  }
  for (const w of s.writing) {
    const d = w.at ? new Date(w.at) : null;
    if (d && Number.isFinite(d.getTime())) add(dayKey(d), 10);
  }
  for (const record of s.speaking) {
    const d = record.at ? new Date(record.at) : null;
    if (d && Number.isFinite(d.getTime())) add(dayKey(d), 1);
  }
  for (const [k, list] of logByDay()) add(k, list.length);
  const days: { k: string; n: number; future: boolean; today: boolean }[] = [];
  // 从 17 周前那周的周一起排满 18 列，最后一列是本周（周一到周日，今天之后标 future）。
  // 原来先倒推 125 天再对齐到周一，除周日外都会把本周最近几天（含今天）挤出日历，连续打卡也跟着算成 0。
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 7 * 17);
  const now = new Date();
  const todayK = dayKey(now);
  for (let d = new Date(start); days.length < 7 * 18; d.setDate(d.getDate() + 1)) {
    const k = dayKey(d);
    days.push({ k, n: count[k] || 0, future: d > now, today: k === todayK });
  }
  return days;
});
const activeDays = computed(() => heat.value.filter((d) => d.n).length);
// 全应用同一个“连续打卡”（PM-SPEC §3.5）：有计划时用计划口径（今天页同一个数），没有计划时按“当天有任何练习或背词”连续天数
const streakDays = computed(() => {
  if (cs.plan && cs.today) return cs.today.streak;
  const days = heat.value.filter((d) => !d.future);
  let i = days.length - 1; if (i >= 0 && !days[i].n) i--; // 今天还没练不算断
  let n = 0; for (; i >= 0 && days[i].n; i--) n++;
  return n;
});

// 最近练习：先列 10 条，可以一直往前翻（每页 300 条记录，超出已取的部分再向后端取下一页）
async function showMore() {
  s.recentN += 20;
  if (s.recentN <= s.recs.length || s.recs.length >= s.total || s.more) return;
  const myEpoch = sessionEpoch;
  const myOwner = currentDraftOwner();
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  s.more = true;
  try {
    const r = await api.get<{ records?: Rec[]; list?: Rec[] }>("/practice/v1/me/practice-history/records", { pageNo: s.pages + 1, pageSize: 300 });
    if (!isSessionCurrent(myEpoch, myOwner, mySwitchSeq)) return;
    const seen = new Set(s.recs.map((x) => x.recordId));
    const add = (r.records || r.list || []).filter((x) => (x.channel === "reading" || x.channel === "listening") && !seen.has(x.recordId));
    s.pages++;
    s.recs.push(...add);
    if (!add.length) s.total = s.recs.length;
  } catch { /* 下次再点 */ } finally {
    if (!unmounted && myEpoch === sessionEpoch) s.more = false;
  }
}

const hasExamRecords = computed(() => !!s.recs.length || (s.summary?.totalAttempts || 0) > 0 || (s.summary?.blankAttempts || 0) > 0);
const hasRecords = computed(() => hasExamRecords.value || !!s.writing.length || !!s.writingErr || !!s.speaking.length || cardList().some((c) => c.state !== 0));
const lvl = (n: number) => (n === 0 ? 0 : n < 10 ? 1 : n < 30 ? 2 : n < 60 ? 3 : 4);

// ------------------------------------------------------------ 分享成绩单 / 打卡海报（复用 C11 SharePosterModal，默认按「刷题永久免费」展示）
const L_BAND_TAB: [number, number][] = [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3]];
const R_BAND_TAB: [number, number][] = [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3]];
function accPctToBand(ch: "listening" | "reading", accPct: number | null): number | null {
  if (accPct == null || !Number.isFinite(accPct)) return null;
  const raw = Math.max(0, Math.min(100, accPct)) * 0.4;
  return (ch === "listening" ? L_BAND_TAB : R_BAND_TAB).find(([r]) => raw >= r)?.[1] ?? 2.5;
}
function roundHalfBand(v: number): number { return Math.round(v * 2) / 2; }
function daysUntil(iso?: string | null): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const target = new Date(`${iso}T00:00:00`);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (!Number.isFinite(target.getTime())) return null;
  return Math.max(0, Math.round((target.getTime() - today.getTime()) / 86_400_000));
}

const shareNickname = computed(() => {
  const u = authState.user as (Record<string, unknown> | null);
  const raw = (typeof u?.nickname === "string" && u.nickname) || (typeof u?.nickName === "string" && u.nickName) || "";
  return raw || "备考同学";
});

const shareScoreData = computed<ShareCardScoreData>(() => {
  const rBand = accPctToBand("reading", readingAccValue.value) ?? cs.profile?.currentBand?.reading ?? null;
  const lBand = accPctToBand("listening", listeningAccValue.value) ?? cs.profile?.currentBand?.listening ?? null;
  const wBands = s.writing.map((w) => w.band).filter(isUsableWritingBand);
  const wBand = wBands.length ? roundHalfBand(wBands.reduce((a, b) => a + b, 0) / wBands.length) : (cs.profile?.currentBand?.writing ?? null);
  const spBands = s.speaking.map((x) => x.band).filter(isUsableWritingBand);
  const sBand = spBands.length ? roundHalfBand(spBands.reduce((a, b) => a + b, 0) / spBands.length) : (cs.profile?.currentBand?.speaking ?? null);
  const known = [lBand, rBand, wBand, sBand].filter((x): x is number => typeof x === "number" && x > 0);
  const overall = known.length ? roundHalfBand(known.reduce((a, b) => a + b, 0) / known.length) : (cs.profile?.currentBand?.overall ?? null);
  const examDate = cs.profile?.examDate || cs.plan?.endDate || null;
  const sortedTypes = [...types.value].filter((t) => t.n >= 3).sort((a, b) => b.acc - a.acc);
  return {
    overall,
    skills: { listening: lBand, reading: rBand, writing: wBand, speaking: sBand },
    targetOverall: cs.profile?.targetBand?.overall ?? null,
    examDate,
    countdownDays: daysUntil(examDate),
    attempts: s.total || s.recs.length,
    questions: totalQuestionsCount.value,
    strengthLabel: sortedTypes[0]?.k ?? null,
    weaknessLabel: sortedTypes.length > 1 ? sortedTypes[sortedTypes.length - 1].k : null,
    subtitle: "刷题·精读·背词·模考·跨端同步永久免费"
  };
});

const shareStreakData = computed<ShareCardStreakData>(() => {
  const examDate = cs.profile?.examDate || cs.plan?.endDate || null;
  return {
    streakDays: Math.max(1, streakDays.value),
    totalQuestions: totalQuestionsCount.value,
    masteredWords: cardList().filter(isMastered).length,
    activeDays: activeDays.value,
    totalAttempts: s.total || s.recs.length,
    targetOverall: cs.profile?.targetBand?.overall ?? null,
    countdownDays: daysUntil(examDate),
    quote: "刷题、精读、背词与跨端同步永久免费，只专注把今天的练习落到实处。"
  };
});
</script>

<template>
  <div class="rp">
    <div class="toolbar drag">
      <h1 class="serif">报告</h1>
      <div class="seg sm rp-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="tab === 'ability'" :class="{ on: tab === 'ability' }" @click="setTab('ability')">能力画像</button>
        <button type="button" role="tab" :aria-selected="tab === 'records'" :class="{ on: tab === 'records' }" @click="setTab('records')">练习记录</button>
        <button type="button" role="tab" :aria-selected="tab === 'mistakes'" :class="{ on: tab === 'mistakes' }" @click="setTab('mistakes')">错题本</button>
      </div>
      <span class="grow" />
      <button type="button" class="btn sm soft rp-share-btn" @click="shareOpen = true">
        <Icon name="image" size="sm" /><span>生成分享海报</span>
      </button>
    </div>
    <CoachDiagnosis v-if="tab === 'ability'" embedded />
    <div v-else-if="tab === 'mistakes'" class="rp-scroll"><div class="rp-inner"><MistakeBook /></div></div>
    <div v-else class="rp-scroll">
      <div class="rp-inner">
        <div v-if="s.loading" class="rp-tiles"><div v-for="i in 7" :key="i" class="skel" style="height: 92px; border-radius: 18px" /></div>
        <EmptyState v-else-if="!hasRecords" icon="chart" title="还没有练习记录" body="做一套听力和一套阅读，就能看到估分和强弱项；之后这里会出现正确率走势、题型和错因分析。"><RouterLink to="/stats?tab=ability&diag=1" class="btn primary">开始诊断</RouterLink></EmptyState>
        <template v-else>
          <div class="rp-tiles">
            <div v-for="t in tiles" :key="t.k" class="card rp-tile"><span class="label">{{ t.k }}</span><b class="serif num">{{ t.v }}</b><span class="muted" :title="t.sub">{{ t.sub }}</span></div>
          </div>
          <section v-if="s.speaking.length" class="card rp-card">
            <header><h3 class="serif">口语练习记录</h3></header>
            <SpkAnswerHistory :records="s.speaking" :limit="10" />
          </section>
          <EmptyState v-if="!hasExamRecords" icon="chart" title="还没有阅读听力做题记录" body="做完一篇阅读或听力，这里会出现正确率走势、题型和错因分析。"><RouterLink to="/stats?tab=ability&diag=1" class="btn primary">开始诊断</RouterLink></EmptyState>
          <div v-else class="rp-grid">
            <section class="card rp-card rp-wide">
              <header><h3 class="serif">正确率趋势</h3><span class="grow" /><span class="rp-lg"><i class="rp-r" />阅读</span><span class="rp-lg"><i class="rp-l" />听力</span></header>
              <svg :viewBox="`-34 -10 ${W + 50} ${H + 34}`" class="rp-trend">
                <g v-for="y in [0, 50, 100]" :key="y"><line x1="0" :y1="H - (y / 100) * H" :x2="W" :y2="H - (y / 100) * H" class="rp-gridline" /><text x="-8" :y="H - (y / 100) * H + 4" text-anchor="end" class="rp-tk">{{ y }}%</text></g>
                <path :d="path(trend.r)" class="rp-ln rp-r" /><path :d="path(trend.l)" class="rp-ln rp-l" />
                <circle v-for="(p, i) in pts(trend.r)" :key="'r' + i" :cx="p.x" :cy="p.y" r="3.5" class="rp-dt rp-r"><title>阅读 {{ pct(p.v) }}</title></circle>
                <circle v-for="(p, i) in pts(trend.l)" :key="'l' + i" :cx="p.x" :cy="p.y" r="3.5" class="rp-dt rp-l"><title>听力 {{ pct(p.v) }}</title></circle>
                <text v-for="(d, i) in trend.days" :key="d" :x="(i / Math.max(1, trend.days.length - 1)) * W" :y="H + 20" text-anchor="middle" class="rp-tk">{{ d.slice(5) }}</text>
              </svg>
              <p v-if="trend.days.length < 2" class="muted rp-fine">按天算正确率，再练一天就能连成走势线。</p>
            </section>
            <section class="card rp-card rp-types">
              <header><h3 class="serif">题型正确率</h3></header>
              <div v-for="t in types" :key="t.k" class="rp-trow"><span class="rp-tname">{{ t.k }}</span><div class="bar" :class="{ ok: t.acc >= 70 }"><i :style="{ width: t.acc + '%' }" /></div><b class="num">{{ pct(t.acc) }}</b><span class="muted num">{{ t.n }} 题</span></div>
            </section>
            <section class="card rp-card">
              <header><h3 class="serif">错因分布</h3><span class="grow" /><span class="muted">{{ wrongTotal }} 道错题</span></header>
              <div class="rp-stack"><i v-for="c in causes" :key="c.k" :class="c.cls" :style="{ width: c.p + '%' }" /></div>
              <div v-for="c in causes" :key="c.k" class="rp-crow"><i :class="c.cls" /><span>{{ c.k }}</span><span class="grow" /><b class="num">{{ c.n }}</b><span class="muted num">{{ pct(c.p) }}</span></div>
              <p class="muted rp-fine">按作答与标准答案自动归类，只作参考。</p>
            </section>
            <section class="card rp-card">
              <header><h3 class="serif">练习日历</h3><span class="grow" /><span class="muted num">近 18 周练了 {{ activeDays }} 天</span></header>
              <div class="rp-heat-wrap" role="region" aria-label="近 18 周练习热力图">
                <div class="rp-heat"><i v-for="d in heat" :key="d.k" :class="[`rp-l${lvl(d.n)}`, { 'rp-now': d.today, 'rp-future': d.future }]" :title="`${d.k}`" /></div>
              </div>
              <p class="muted rp-fine">做题、写作、口语和背单词都算练习，颜色越深当天练得越多。</p>
            </section>
            <section class="card rp-card rp-wide">
              <header><h3 class="serif">最近练习</h3><span class="grow" /><span class="muted num">共 {{ s.total || s.recs.length }} 篇</span></header>
              <button v-for="r in s.recs.slice(0, s.recentN)" :key="r.recordId" type="button" class="hist-row2 rp-hist-row" @click="router.push({ path: `/review/${r.reviewTarget?.attemptId || r.recordId}`, query: { from: 'stats' } })">
                <span class="tag">{{ r.channel === "listening" ? "听力" : "阅读" }}</span><b class="grow ellipsis serif">{{ r.titleEn }}</b><span class="muted rp-hist-zh">{{ r.titleZh }}</span>
                <span class="band num" :class="{ none: r.accuracy == null || blankIds.has(r.recordId) }">{{ blankIds.has(r.recordId) ? "未作答" : r.accuracy == null ? "未判分" : pct(r.accuracy) }}</span><span class="muted num rp-hist-dt">{{ dateTime(r.completedAt) }}</span><Icon name="chev-r" size="sm" class="muted" />
              </button>
              <button v-if="s.recentN < (s.total || s.recs.length)" type="button" class="btn ghost sm rp-more" :disabled="s.more" @click="showMore">{{ s.more ? "加载中…" : "显示更早的记录" }}</button>
            </section>
          </div>
        </template>
      </div>
    </div>
    <SharePosterModal
      v-if="shareOpen"
      :initial-template="tab === 'records' ? 'streak' : 'score'"
      :score-data="shareScoreData"
      :streak-data="shareStreakData"
      :default-nickname="shareNickname"
      default-invite-code=""
      @close="shareOpen = false"
    />
  </div>
</template>

<style>
.rp { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.rp > .toolbar { padding-left: 28px; }
.rp > .toolbar h1 { margin-left: 0; }
.rp-tabs { margin-left: 14px; }
.rp-share-btn { flex: none; }
.rp > .coach { min-height: 0; }
.rp-scroll { flex: 1; overflow: auto; }
.rp-inner { max-width: 1080px; margin: 0 auto; padding: 28px 36px 60px; display: flex; flex-direction: column; gap: 18px; }
.rp-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(156px, 1fr)); gap: 12px; }
.rp-tile { padding: 14px 16px 13px; display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow: hidden; }
.rp-tile b { font-size: 28px; font-weight: 500; line-height: 1.2; margin: 2px 0 1px; }
.rp-tile .muted { font-size: var(--fs-11); line-height: 1.45; overflow-wrap: anywhere; word-break: break-word; }
.rp-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 18px; align-items: start; }
.rp-grid .rp-types { grid-row: span 2; }
.rp-card { padding: 4px 18px 16px; overflow: hidden; min-width: 0; }
.rp-card.rp-wide { grid-column: 1 / -1; }
.rp-card > header { display: flex; align-items: center; gap: 10px; padding: 14px 0 10px; font-size: var(--fs-12); }
.rp-card > header h3 { font-size: var(--fs-15); font-weight: 600; }
.rp-lg { display: inline-flex; align-items: center; gap: 5px; color: var(--c-text-2); }
.rp-lg i { width: 14px; height: 3px; border-radius: 2px; display: inline-block; }
.rp-lg .rp-r, .rp-ln.rp-r, .rp-dt.rp-r { background: var(--c-primary); stroke: var(--c-primary); }
.rp-lg .rp-l, .rp-ln.rp-l, .rp-dt.rp-l { background: var(--c-note); stroke: var(--c-note); }
.rp-trend { width: 100%; height: auto; max-height: 230px; display: block; margin-bottom: 4px; }
.rp-trend .rp-gridline { stroke: var(--c-divider); }
.rp-trend .rp-tk { font-size: 11px; fill: var(--c-text-3); font-family: var(--font-ui); }
.rp-trend .rp-ln { fill: none; stroke-width: 2.5; stroke-linejoin: round; }
.rp-trend .rp-dt { fill: var(--c-surface); stroke-width: 2; }
.rp-trow { display: grid; grid-template-columns: minmax(0, 110px) minmax(0, 1fr) 42px 50px; gap: 10px; align-items: center; padding: 5px 0; font-size: var(--fs-13); }
.rp-trow .rp-tname { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rp-trow b { text-align: right; font-weight: 600; }
.rp-trow .muted { font-size: var(--fs-11); text-align: right; }
.rp-trow .bar { height: 7px; }
.rp-stack { display: flex; height: 12px; border-radius: 6px; overflow: hidden; background: var(--c-hover); margin-bottom: 12px; }
.rp-stack i { display: block; height: 100%; }
.rp-c1 { background: var(--n-400); } .rp-c2 { background: var(--c-warn); } .rp-c3 { background: var(--c-note); } .rp-c4 { background: var(--c-wrong); } .rp-c5 { background: var(--c-primary); }
.rp-crow { display: flex; align-items: center; gap: 8px; padding: 4px 0; font-size: var(--fs-13); }
.rp-crow i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; flex: none; }
.rp-crow .muted { min-width: 36px; text-align: right; font-size: var(--fs-12); }
.rp-fine { font-size: var(--fs-11); margin-top: 10px; line-height: 1.6; }
.rp-heat-wrap { max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; padding: 2px 2px 6px; scrollbar-width: thin; }
.rp-heat { display: grid; grid-template-rows: repeat(7, 14px); grid-auto-flow: column; grid-auto-columns: 14px; gap: 4px; width: max-content; margin-top: 2px; }
.rp-heat i { width: 14px; height: 14px; border-radius: 3px; background: var(--c-hover); display: block; }
.rp-heat i.rp-l1 { background: color-mix(in srgb, var(--c-primary) 25%, transparent); } .rp-heat i.rp-l2 { background: color-mix(in srgb, var(--c-primary) 45%, transparent); }
.rp-heat i.rp-l3 { background: color-mix(in srgb, var(--c-primary) 70%, transparent); } .rp-heat i.rp-l4 { background: var(--c-primary); }
.rp-heat i.rp-now { outline: 1.5px solid var(--c-text-2); outline-offset: 1px; } .rp-heat i.rp-future { opacity: .3; }
.rp-card .hist-row2 { padding: 11px 4px; }
.rp-more { width: 100%; margin-top: 8px; }
@media (max-width: 720px) {
  .rp > .toolbar { height: auto; min-height: var(--titlebar-h); padding: 8px 14px; flex-wrap: wrap; gap: 8px; }
  .rp-tabs { margin-left: 0; }
  .rp-tabs button { min-height: 44px; }
  .rp-share-btn { min-height: 44px; padding: 0 12px; }
  .rp-inner { padding: 16px 14px 40px; gap: 14px; }
  .rp-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .rp-tile { padding: 12px 13px; }
  .rp-tile:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .rp-tile b { font-size: 24px; }
  .rp-grid { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .rp-grid .rp-types { grid-row: auto; }
  .rp-card { padding: 4px 14px 14px; }
  .rp-card > header { flex-wrap: wrap; gap: 6px 10px; }
  .rp-trow { grid-template-columns: minmax(76px, 98px) minmax(0, 1fr) 40px 44px; gap: 8px; font-size: var(--fs-12); }
  .rp-card .rp-hist-row { flex-wrap: wrap; gap: 6px 8px; min-height: 44px; padding: 10px 4px; }
  .rp-card .rp-hist-row .rp-hist-zh { display: none; }
  .rp-card .rp-hist-row .rp-hist-dt { font-size: var(--fs-11); }
  .rp-more { min-height: 44px; }
}
</style>
