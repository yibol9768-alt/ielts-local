<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api, mediaUrl } from "@/lib/api";
import { parseArticle, sentenceSet } from "@/lib/article";
import { clock, dateTime, typeLabel } from "@/lib/format";
import { prefs, TEXT_SCALES } from "@/lib/prefs";
import { cleanHtml, htmlText } from "@/lib/html";
import type { Annotation, Article, Group, Part, Question, ReviewData } from "@/lib/types";
import { CTX, firstAnswer, groupOptions, navItems, optText, type ExamCtx } from "@/exam/ctx";
import Passage from "@/exam/Passage.vue";
import QuestionGroup from "@/exam/QuestionGroup.vue";
import Transcript from "@/review/Transcript.vue";
import LookupPop from "@/vocab/LookupPop.vue";
import AiChat from "@/components/AiChat.vue";
import { aiState } from "@/lib/ai";
import { applyMarks } from "@/exam/annotate";
import { createPlayer } from "@/exam/audio";
import { reveal } from "@/lib/scroll";

const route = useRoute();
const router = useRouter();
const resultId = String(route.params.resultId);
const compChildren = ref<{ resultId: string; unitId: string }[]>([]); // 整套解析：每个 Part 对应的单篇作答
const VIEW_KEY = "trainer.review.view.v1";
const saved = (() => { try { return JSON.parse(localStorage.getItem(VIEW_KEY) || "{}"); } catch { return {}; } })();

const s = reactive({
  loading: true, error: "", data: null as ReviewData | null, articles: [] as (Article | null)[], partIdx: 0,
  current: "" as string, open: "" as string, wrongOnly: false, tab: "cards" as "cards" | "paper",
  showAnswerSent: saved.showAnswerSent ?? true, zhMode: (saved.zhMode || "off") as "off" | "sentence" | "para", showMyMarks: saved.showMyMarks ?? true,
  showReviewNotes: saved.showReviewNotes ?? true,
  zh: {} as Record<string, Record<number, string>>, history: [] as any[], historyOpen: false, historyMore: false, historyPage: 1,
  modeAsk: !!route.query.fresh, ai: false, scaleMenu: false, dispMenu: false,
  notes: {} as Record<string, { content: string; status: string; revision?: number }>,
  // 听力
  blind: false, clickToPlay: saved.clickToPlay ?? true, repeat: 0, rate: 1, split: 0.62,
  pick: null as null | { word: string; x: number; y: number }, lookup: null as null | { word: string; x: number; y: number }
});
// 解析页划词查词：选中一个英文单词后出现“查词”
function onPick(e: MouseEvent) {
  setTimeout(() => {
    const sel = window.getSelection(); const w = sel?.toString().trim() || "";
    if (!sel || sel.isCollapsed || !/^[A-Za-z][A-Za-z'-]{1,30}$/.test(w)) { if (!(e.target as HTMLElement).closest?.(".pick-btn")) s.pick = null; return; }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    s.pick = { word: w, x: r.left + r.width / 2, y: r.top };
  }, 0);
}
watch(() => [s.showAnswerSent, s.zhMode, s.showMyMarks, s.showReviewNotes, s.clickToPlay], () => {
  try { localStorage.setItem(VIEW_KEY, JSON.stringify({ showAnswerSent: s.showAnswerSent, zhMode: s.zhMode, showMyMarks: s.showMyMarks, showReviewNotes: s.showReviewNotes, clickToPlay: s.clickToPlay, showAnswers: ctx.showAnswers })); } catch { /* */ }
});

const ctx = reactive<ExamCtx>({
  mode: "review", channel: "reading", answers: {}, bookmarks: {}, current: null, picked: null, locked: true, results: {}, showAnswers: saved.showAnswers ?? true,
  setAnswer() {}, toggleBookmark() {}, dropOption() {}, clearSlot() {},
  setCurrent(q) { selectQ(q); },
  isProjected(g: Group) {
    if (g.type !== "matching" || g.questionSubtype !== "reading_heading") return false;
    const pi = s.data?.parts.findIndex((p) => p.groups.includes(g)) ?? -1; const art = s.articles[pi];
    return !!art && g.questions.every((q) => { const i = Number(q.headingParagraphIndex); return i >= 1 && i <= art.paragraphs.length; });
  },
  partOf(g: Group) { return s.data?.parts.find((p) => p.groups.includes(g)); }
});
provide(CTX, ctx);

const listening = computed(() => ctx.channel === "listening");
const parts = computed<Part[]>(() => s.data?.parts || []);
const part = computed(() => parts.value[s.partIdx]);
const article = computed(() => s.articles[s.partIdx] || null);
interface QRow { q: Question; g: Group; pi: number; num: string }
const rows = computed<QRow[]>(() => parts.value.flatMap((p, pi) => p.groups.flatMap((g) => g.questions.map((q) => ({ q, g, pi, num: String(q.qNumber) })))));
const counts = computed(() => {
  let ok = 0, bad = 0, un = 0;
  for (const r of rows.value) { const st = r.q.state; if (st == null) un++; else if (st === "1") ok++; else bad++; }
  return { ok, bad, un, total: rows.value.length };
});
const verdict = (q: Question) => (q.state == null ? "un" : q.state === "1" ? "ok" : "bad");
// 切 Part：当前题改到该 Part（优先第一道错题），解析、展开卡片、底栏题号一起切
function switchPart(i: number) {
  if (i === s.partIdx || i < 0 || i >= parts.value.length) return;
  const list = rows.value.filter((r) => r.pi === i);
  const r = list.find((x) => verdict(x.q) === "bad") || list[0];
  if (r) selectQ(r.num); else s.partIdx = i;
}
const visibleRows = computed(() => rows.value.filter((r) => r.pi === s.partIdx && (!s.wrongOnly || verdict(r.q) !== "ok")));
const hiddenOk = computed(() => (s.wrongOnly ? rows.value.filter((r) => r.pi === s.partIdx && verdict(r.q) === "ok").length : 0));
const curRow = computed(() => rows.value.find((r) => r.num === s.current));
const annotations = computed<Annotation[]>(() => s.data?.annotationSnapshot?.annotations || []);
const title = computed(() => String(s.data?.unit?.title || parts.value[0]?.title || "答题回顾").trim());

// ---------------------------------------------------------------- 载入
onMounted(async () => {
  window.addEventListener("keydown", onKey);
  document.addEventListener("mousedown", onDocDown);
  try {
    const comp = route.query.composition ? String(route.query.composition) : "";
    let d: ReviewData;
    if (comp) {
      const m = await api.get<any>(`/practice/v1/mixed-practice/compositions/${comp}/review`, { attemptId: resultId });
      compChildren.value = (m.children || []).map((c: any) => ({ resultId: String(c.resultId || ""), unitId: String(c.originalUnitId || "") }));
      d = { parts: m.parts, details: m.details, result: { channel: m.channel, unitId: m.children?.[0]?.originalUnitId },
        attempt: { id: resultId, elapsedSeconds: m.elapsedSeconds, channel: m.channel, unitId: m.children?.[0]?.originalUnitId, submittedAt: m.children?.[0]?.lastAttemptAt, createdAt: "", correctCount: 0, totalCount: 0, accuracy: 0 },
        annotationSnapshot: { annotations: (m.children || []).flatMap((c: any) => c.annotationSnapshot?.annotations || []) }, unit: { id: comp, title: `组卷练习 · ${m.channel === "listening" ? "听力" : "阅读"} ${m.parts?.length || 0} 篇` } } as ReviewData;
    } else d = await api.get<ReviewData>(`/practice/v1/results/${resultId}/review`);
    if (!d?.parts) throw new Error("没有找到这次作答");
    s.data = d;
    ctx.channel = (d.attempt?.channel || d.result?.channel) === "listening" ? "listening" : "reading";
    s.articles = d.parts.map(parseArticle);
    for (const p of d.parts) for (const g of p.groups) for (const q of g.questions) {
      const n = String(q.qNumber);
      ctx.answers[n] = q.userAnswer ?? ""; ctx.results[n] = { state: q.state ?? null, rightAnswer: q.rightAnswer ?? null, userAnswer: q.userAnswer ?? "" };
      if (q.bookmarked) ctx.bookmarks[n] = true;
    }
    const firstBad = rows.value.find((r) => verdict(r.q) === "bad") || rows.value[0];
    if (firstBad) { s.current = firstBad.num; s.open = firstBad.num; ctx.current = firstBad.num; s.partIdx = firstBad.pi; }
    // 强弱项里的典型错题：?questionId= 或 ?q=题号 直接打开那道题
    const wantId = route.query.questionId ? String(route.query.questionId) : "", wantQ = route.query.q ? String(route.query.q) : "";
    if (wantId || wantQ) { const hit = rows.value.find((r: any) => (wantId && String(r.q?.id) === wantId) || (!wantId && r.num === wantQ)); if (hit) nextTick(() => selectQ(hit.num)); }
    loadTranslations(); loadNotes(); loadHistory();
    if (listening.value) setupAudio();
  } catch (e: any) { s.error = e?.message || "解析加载失败"; }
  finally { s.loading = false; }
  await nextTick(); paintMarks(); focusSentence();
});
onBeforeUnmount(() => { window.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDocDown); player?.destroy(); flushNotes(); });

async function loadTranslations() {
  for (const p of parts.value) {
    try {
      const t = await api.get<{ hasTranslations?: boolean; translations?: { sentenceIndex: number; zhText: string }[] }>(`/practice/v1/parts/${p.id}/sentence-translations`, { locale: "zh-CN" });
      const m: Record<number, string> = {};
      for (const x of t?.translations || []) if (x.sentenceIndex != null && x.zhText) m[Number(x.sentenceIndex)] = x.zhText;
      s.zh[p.id] = m;
    } catch { s.zh[p.id] = {}; }
  }
}
const hasZh = computed(() => Object.keys(s.zh[part.value?.id || ""] || {}).length > 0);
// 整套解析里每个 Part 是一篇单独的题目：记录列表按当前 Part 取，并在菜单里写明是哪一篇
const isComp = !!route.query.composition;
const histPart = computed(() => (isComp ? parts.value[s.partIdx] : parts.value[0]));
const histSelId = computed(() => {
  if (!isComp) return resultId;
  const uid = String((histPart.value as any)?.originalUnitId || "");
  return compChildren.value.find((c) => c.unitId === uid)?.resultId || "";
});
let histSeq = 0;
async function loadHistory(page = 1) {
  const pid = histPart.value?.id; if (!pid) return;
  const seq = ++histSeq;
  try {
    const r = await api.get<{ list: any[]; total: number; hasMore: boolean }>("/practice/v1/me/part-attempts", { partId: pid, pageNo: page, pageSize: 20, selectedAttemptId: histSelId.value || resultId });
    if (seq !== histSeq) return;
    s.history = page === 1 ? r.list : [...s.history, ...r.list]; s.historyMore = r.hasMore; s.historyPage = page;
    (s as any).historyTotal = r.total;
  } catch { if (seq === histSeq) s.history = []; }
}
watch(() => histPart.value?.id, (n, o) => { if (isComp && o && n !== o) { s.historyOpen = false; loadHistory(1); } });
const historyIdx = computed(() => (histSelId.value ? s.history.findIndex((h) => h.id === histSelId.value) : -1));
const attemptNo = (i: number) => ((s as any).historyTotal || s.history.length) - i;

// ---------------------------------------------------------------- 选题、答案句
function selectQ(num: string, opts: { toggle?: boolean } = {}) {
  const r = rows.value.find((x) => x.num === num); if (!r) return;
  s.current = num; ctx.current = num;
  if (r.pi !== s.partIdx) s.partIdx = r.pi;
  s.open = opts.toggle && s.open === num ? "" : num;
  nextTick(() => { focusSentence(); reveal(document.getElementById(`card-${num}`), { block: "nearest", behavior: "smooth", margin: 8 }); });
}
const answerMarks = computed(() => {
  if (!s.showAnswerSent || !ctx.showAnswers) return {};
  const m: Record<number, { q: string; cls: string }[]> = {};
  for (const r of rows.value.filter((x) => x.pi === s.partIdx)) {
    const set = sentenceSet(r.q.sentenceIndex); if (!set.length) continue;
    (m[set[0]] ||= []).push({ q: r.num, cls: verdict(r.q) });
    // 段落标题题的定位是整段，只在段首标题号，不给整段画下划线（选中该题时整段仍会高亮）
    if (r.g.questionSubtype !== "reading_heading" && set.length <= 4) for (const i of set.slice(1)) m[i] ||= [];
  }
  return m;
});
const focusSi = computed(() => (ctx.showAnswers ? sentenceSet(curRow.value?.q.sentenceIndex) : []));
function focusSentence() {
  const si = focusSi.value[0]; if (si == null) return;
  const el = document.querySelector<HTMLElement>(`.rv-scroll [data-si="${si}"]`);
  const box = el?.closest(".rv-scroll") as HTMLElement | null;
  if (!el || !box) return;
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (r.top < b.top + 30 || r.bottom > b.bottom - 30) box.scrollTo({ top: box.scrollTop + r.top - b.top - 90, behavior: "smooth" });
}
function sentenceText(si: number[]) {
  const art = article.value; if (!art || !si.length) return "";
  const set = new Set(si);
  return art.paragraphs.flatMap((p) => p.sentences).filter((x) => set.has(x.index)).map((x) => x.text).join(" ");
}
function optLabel(g: Group, q: Question, v?: string | null) {
  if (!v) return "";
  const opts = q.options?.length ? q.options : groupOptions(g);
  const o = opts.find((x) => x.optionNum === v);
  return o ? optText(o) : "";
}
// 区间里含标准答案原词的那一句（填空题能找到；选择题找不到时返回 null）
function answerSi(r: QRow): number | null {
  const set = sentenceSet(r.q.sentenceIndex); const art = article.value;
  if (set.length < 2 || !art) return null;
  const alts = String(r.q.rightAnswer || "").split("|").map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 2 || /\d/.test(x));
  if (!alts.length) return null;
  const norm = (t: string) => ` ${t.toLowerCase().replace(/[^a-z0-9£$%.' -]+/g, " ").replace(/\s+/g, " ")} `;
  const sents = art.paragraphs.flatMap((p) => p.sentences);
  for (const si of set) {
    const t = norm(sents.find((x) => x.index === si)?.text || "");
    if (alts.some((a) => t.includes(` ${a} `) || t.includes(` ${a}.`) || t.includes(` ${a},`))) return si;
  }
  return null;
}
const qType = (r: QRow) => typeLabel({ type: r.g.type, subtype: r.g.questionSubtype }, ctx.channel);
function analyses(q: Question) { return [...(q.analyses || [])].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)).filter((a) => a.content); }

// ---------------------------------------------------------------- 做题时的高亮/笔记回显
function paintMarks() {
  document.querySelectorAll<HTMLElement>(".review [data-anno-root]").forEach((root) => {
    applyMarks(root, s.showMyMarks ? annotations.value.filter((a) => a.rangeInfo.rootScope === root.dataset.annoRoot) : []);
  });
}
watch(() => [s.showMyMarks, s.partIdx, s.tab, s.zhMode, s.showAnswerSent, ctx.showAnswers], () => nextTick(paintMarks));
const examNotes = computed(() => annotations.value.filter((a) => a.type === "note" && a.partId === part.value?.id));

// ---------------------------------------------------------------- 复盘笔记（自动保存）
async function loadNotes() {
  try {
    const ids = rows.value.map((r) => r.q.id).join(",");
    const r = await api.get<{ notes: { questionId: string; content: string; revision: number }[] }>(`/practice/v1/results/${resultId}/question-notes`, { questionIds: ids });
    for (const n of r.notes || []) s.notes[n.questionId] = { content: n.content, status: "已保存", revision: n.revision };
  } catch { /* 没有笔记 */ }
}
const NOTE_MAX = 2000;
const timers: Record<string, number> = {};
function noteOf(qid: string) { return (s.notes[qid] ||= { content: "", status: "" }); }
function editNote(qid: string, v: string) {
  const n = noteOf(qid); n.content = v; n.status = v.length > NOTE_MAX ? `已超出 ${v.length - NOTE_MAX} 字 · 上限 ${NOTE_MAX}` : "保存中…";
  clearTimeout(timers[qid]);
  if (v.length > NOTE_MAX) return;
  timers[qid] = window.setTimeout(() => saveNote(qid), 700);
}
async function saveNote(qid: string) {
  const n = noteOf(qid);
  try { const r = await api.put<{ revision: number }>(`/practice/v1/results/${resultId}/question-notes`, { questionId: qid, content: n.content, baseRevision: n.revision ?? 0 }); n.revision = r?.revision; n.status = "已保存"; }
  catch { n.status = "保存失败，稍后会重试"; timers[qid] = window.setTimeout(() => saveNote(qid), 3000); }
}
function flushNotes() { for (const [qid, t] of Object.entries(timers)) { clearTimeout(t); if (s.notes[qid]?.status === "保存中…") saveNote(qid); } }
const hasNote = (qid: string) => !!s.notes[qid]?.content?.trim();

// ---------------------------------------------------------------- 听力
let player: ReturnType<typeof createPlayer> | null = null;
const audioReady = ref(0);
const pst = computed(() => (audioReady.value, player?.st));
const transcriptRef = ref<InstanceType<typeof Transcript> | null>(null);
function setupAudio() {
  player?.destroy();
  player = createPlayer();
  player.setPlan(parts.value.map((p, i) => ({ url: mediaUrl(p.audioUrl) || "", partIdx: i, kind: "main" as const, label: `${p.label || "Part"} 录音` })).filter((c) => c.url), false);
  const i = player.st.plan.findIndex((c) => c.partIdx === s.partIdx);
  if (i >= 0) player.load(i);
  audioReady.value++;
}
watch(() => s.partIdx, (i) => { if (player) { const ci = player.st.plan.findIndex((c) => c.partIdx === i); player.pause(); if (ci >= 0) player.load(ci); } });
function scrub(e: PointerEvent) {
  if (!player?.st.duration) return;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const set = (x: number) => player!.seek(((x - r.left) / r.width) * player!.st.duration);
  set(e.clientX);
  const mv = (ev: PointerEvent) => set(ev.clientX);
  const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
const repeats = [0, 1, 2, 3, 4];

// ---------------------------------------------------------------- 键盘
function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  if (t?.closest?.("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (e.key === "Escape") { s.historyOpen = false; s.scaleMenu = false; s.dispMenu = false; return; }
  if (listening.value && transcriptRef.value) {
    if (e.code === "Space" && !e.repeat && !t?.closest?.("button")) { e.preventDefault(); transcriptRef.value.toggle(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); transcriptRef.value.move(-1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); transcriptRef.value.move(1); }
  }
  if (!listening.value && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    const list = visibleRows.value; const i = list.findIndex((r) => r.num === s.current);
    const n = list[Math.max(0, Math.min(list.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]; if (n) { e.preventDefault(); selectQ(n.num); }
  }
}
function onDocDown(e: MouseEvent) {
  const t = e.target as HTMLElement;
  if (!t.closest(".hist-wrap")) s.historyOpen = false;
  if (!t.closest(".scale-wrap")) s.scaleMenu = false;
  if (!t.closest(".disp-wrap")) s.dispMenu = false;
}
function back() { if (route.query.from === "today" || route.query.from === "diagnosis") { router.push(`/${route.query.from}`); return; } router.push({ name: "library", query: route.query.albumId ? { albumId: String(route.query.albumId) } : {} }); }
function chooseMode(show: boolean) { ctx.showAnswers = show; s.modeAsk = false; try { localStorage.setItem(VIEW_KEY, JSON.stringify({ ...saved, showAnswers: show })); } catch { /* */ } }
const pickMode = ref<boolean>(saved.showAnswers ?? true);
const navList = computed(() => parts.value.map((p, pi) => p.groups.flatMap((g) => navItems(g).flatMap((it) => it.nums.map((n) => ({ n, pi, q: g.questions.find((q) => String(q.qNumber) === n) }))))));
const partDesc = computed(() => htmlText(part.value?.partDescription || part.value?.description || ""));
const aiQ = computed(() => curRow.value?.num || "");
const aiTab = ref<"q" | "sum">("q");
function goSentence(si: number) {
  if (listening.value) { transcriptRef.value?.playSentence(si); return; }
  const el = document.querySelector<HTMLElement>(`.rv-scroll [data-si="${si}"]`); if (!el) return;
  reveal(el, { block: "center", behavior: "smooth" }); el.classList.add("active"); setTimeout(() => el.classList.remove("active"), 2400);
}
const leftW = computed(() => `${Math.round(s.split * 100)}%`);
function splitDown(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
  e.preventDefault(); document.body.classList.add("col-resizing");
  const mv = (ev: PointerEvent) => { s.split = Math.min(0.75, Math.max(0.3, (ev.clientX - box.left) / box.width)); };
  const up = () => { document.body.classList.remove("col-resizing"); window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
// 原题视图里的横向分隔（题目 / 解析）
const paperSplit = ref(0.58);
function hsplitDown(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
  e.preventDefault(); document.body.classList.add("col-resizing");
  const mv = (ev: PointerEvent) => { paperSplit.value = Math.min(0.85, Math.max(0.2, (ev.clientY - box.top) / box.height)); };
  const up = () => { document.body.classList.remove("col-resizing"); window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
</script>

<template>
  <div class="review" :class="{ listening }">
    <header class="rv-bar drag">
      <button class="btn ghost sm icon" aria-label="返回题库" title="返回题库" @click="back"><Icon name="chev-l" /></button>
      <h1 class="serif ellipsis">{{ title }}</h1>
      <span v-if="part" class="tag outline">{{ listening ? "听力" : "阅读" }} · {{ part.label || part.partNum || "Part 1" }}</span>
      <div v-if="s.data" class="score-strip">
        <span v-if="counts.total - counts.un" class="big num">{{ counts.ok }}<small> / {{ counts.total - counts.un }}</small></span><span v-else class="big">未判分</span>
        <span class="row gap-1 muted-2 time-item"><Icon name="clock" size="sm" />用时 {{ clock(s.data.attempt.elapsedSeconds) }}</span>
        <span class="row gap-1 ok-c"><i class="dot" />对 {{ counts.ok }}</span>
        <span class="row gap-1 bad-c"><i class="dot" />错 {{ counts.bad }}</span>
        <span v-if="counts.un" class="row gap-1 muted"><i class="dot" />未判分 {{ counts.un }}</span>
      </div>
      <span class="grow" />
      <div class="hist-wrap">
        <button class="btn sm hist-btn" @click="s.historyOpen = !s.historyOpen"><Icon name="history" size="sm" />
          <template v-if="isComp">{{ histPart?.label || `Part ${s.partIdx + 1}` }} 练习记录</template><template v-else-if="historyIdx >= 0">第 {{ attemptNo(historyIdx) }} 次 · {{ dateTime(s.history[historyIdx]?.submittedAt) }}</template><template v-else>练习记录</template><Icon name="chev-d" size="xs" /></button>
        <Transition name="pop">
          <div v-if="s.historyOpen" class="pop menu hist-menu">
            <div class="menu-label">{{ isComp ? `${histPart?.label || `Part ${s.partIdx + 1}`} · ${histPart?.title || ""} 单篇记录` : "练习记录" }} · 共 {{ (s as any).historyTotal || s.history.length }} 次</div>
            <button v-for="(h, i) in s.history" :key="h.id" class="menu-item hist-item" :class="{ on: h.id === histSelId }" @click="router.replace({ name: 'review', params: { resultId: h.id }, query: { albumId: route.query.albumId } })">
              <span class="hi-n">第 {{ attemptNo(i) }} 次<template v-if="i === 0">（最近）</template></span>
              <span class="muted num">{{ dateTime(h.submittedAt) }} · 用时 {{ clock(h.elapsedSeconds) }}</span>
              <span class="num hi-s">{{ h.totalCount ? `${h.correctCount}/${h.totalCount}` : "未判分" }}</span>
              <Icon name="check" size="sm" class="check" />
            </button>
            <button v-if="s.historyMore" class="menu-item muted" @click="loadHistory(s.historyPage + 1)">加载更早的记录</button>
            <p v-if="!s.history.length" class="menu-label">还没有记录</p>
          </div>
        </Transition>
      </div>
      <div class="disp-wrap">
        <button class="bar-btn" :class="{ on: s.dispMenu }" title="显示设置" @click="s.dispMenu = !s.dispMenu"><Icon :name="ctx.showAnswers ? 'eye' : 'eye-off'" /><span class="bar-label">显示</span></button>
        <Transition name="pop">
          <div v-if="s.dispMenu" class="pop menu right-menu disp-menu">
            <label class="menu-item"><span class="grow">显示答案与答案句</span><button class="switch" :class="{ on: ctx.showAnswers }" @click="ctx.showAnswers = !ctx.showAnswers" /></label>
            <label class="menu-item"><span class="grow">显示做题高亮与笔记</span><button class="switch" :class="{ on: s.showMyMarks }" @click="s.showMyMarks = !s.showMyMarks" /></label>
            <label class="menu-item"><span class="grow">题号上显示复盘笔记</span><button class="switch" :class="{ on: s.showReviewNotes }" @click="s.showReviewNotes = !s.showReviewNotes" /></label>
          </div>
        </Transition>
      </div>
      <div class="scale-wrap">
        <button class="bar-btn icon" title="字号" @click="s.scaleMenu = !s.scaleMenu"><Icon name="aa" /></button>
        <Transition name="pop">
          <div v-if="s.scaleMenu" class="pop menu right-menu">
            <button v-for="t in TEXT_SCALES" :key="t.key" class="menu-item" :class="{ on: prefs.textScale === t.key }" @click="prefs.textScale = t.key; s.scaleMenu = false">{{ t.label }}<Icon name="check" size="sm" class="check" /></button>
          </div>
        </Transition>
      </div>
      <button class="btn soft sm ai-btn" :class="{ on: s.ai }" @click="s.ai = !s.ai"><Icon name="chat" size="sm" />问 AI</button>
    </header>

    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 36%; height: 26px" /><div class="skel" style="width: 82%; height: 14px" /><div class="skel" style="width: 74%; height: 14px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="打不开这次解析" :body="s.error"><button class="btn primary" @click="back">返回题库</button></EmptyState>

    <div v-else-if="part" class="rv-body" @mouseup="onPick">
      <!-- 左：原文 / 听力原文 -->
      <section class="rv-passage" :style="{ flex: `0 1 ${s.ai ? 'calc(' + leftW + ' - 200px)' : leftW}` }">
        <div class="rv-tools">
          <button class="toggle" :class="{ on: s.showAnswerSent && ctx.showAnswers }" :disabled="!ctx.showAnswers" @click="s.showAnswerSent = !s.showAnswerSent"><Icon name="target" size="sm" />答案句</button>
          <button class="toggle" :class="{ on: s.zhMode !== 'off' }" :disabled="!hasZh" :title="hasZh ? '' : '暂无翻译'" @click="s.zhMode = s.zhMode === 'off' ? 'sentence' : 'off'"><Icon name="translate" size="sm" />{{ hasZh ? "翻译" : "暂无翻译" }}</button>
          <div v-if="s.zhMode !== 'off' && !listening" class="seg sm"><button :class="{ on: s.zhMode === 'sentence' }" @click="s.zhMode = 'sentence'">按句</button><button :class="{ on: s.zhMode === 'para' }" @click="s.zhMode = 'para'">按段</button></div>
          <button class="toggle" :class="{ on: s.showMyMarks }" @click="s.showMyMarks = !s.showMyMarks"><Icon name="marker" size="sm" />我的标注<span v-if="annotations.length" class="num">{{ annotations.length }}</span></button>
          <span class="grow" />
          <div v-if="parts.length > 1" class="seg sm"><button v-for="(p, i) in parts" :key="p.id" :class="{ on: i === s.partIdx }" @click="switchPart(i)">{{ p.label || `Part ${i + 1}` }}</button></div>
          <span v-else class="tools-hint muted">{{ listening ? "空格 播放/暂停 · ↑↓ 切句" : "点题号定位答案句" }}</span>
        </div>
        <div v-if="listening && pst" class="rv-player">
          <button class="pp" :aria-label="pst.playing ? '暂停' : '播放'" @click="transcriptRef?.toggle()"><Icon :name="pst.playing ? 'pause' : 'play'" size="sm" /></button>
          <span class="num pt">{{ clock(pst.time) }}</span>
          <div class="scrub" @pointerdown="scrub"><i :style="{ width: (pst.duration ? (pst.time / pst.duration) * 100 : 0) + '%' }" /></div>
          <span class="num pt muted">{{ clock(pst.duration) }}</span>
          <select class="rate" :value="pst.rate" aria-label="倍速" @change="player!.setRate(Number(($event.target as HTMLSelectElement).value))"><option v-for="r in [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3]" :key="r" :value="r">{{ r.toFixed(1) }}x</option></select>
          <select class="rate" :value="s.repeat" aria-label="单句复读" title="单句复读" @change="s.repeat = Number(($event.target as HTMLSelectElement).value)"><option v-for="r in repeats" :key="r" :value="r">{{ r === 0 ? "连续播放" : `单句 ×${r}` }}</option></select>
          <button class="toggle sm" :class="{ on: s.blind }" title="盲听：隐藏原文" @click="s.blind = !s.blind"><Icon :name="s.blind ? 'eye-off' : 'eye'" size="sm" />{{ s.blind ? "盲听" : "看听" }}</button>
          <button class="toggle sm" :class="{ on: s.clickToPlay }" title="点哪播哪" @click="s.clickToPlay = !s.clickToPlay">点哪播哪</button>
        </div>
        <div class="rv-scroll selectable">
          <Transcript v-if="listening && article?.timed && player" ref="transcriptRef" :key="part.id" :article="article" :audio="player.audio" :blind="s.blind" :click-to-play="s.clickToPlay" :repeat="s.repeat"
            :answer-marks="answerMarks" :zh-mode="s.zhMode" :zh="s.zh[part.id]" :focus-si="focusSi" />
          <div v-else-if="listening" class="no-transcript muted">这段录音没有原文时间轴。</div>
          <div v-else class="rv-text">
            <Passage :key="part.id + s.zhMode" :part="part" :article="article" :answer-marks="answerMarks" :zh-mode="s.zhMode" :zh="s.zh[part.id]" :active-si="focusSi" />
          </div>
          <div v-if="s.showMyMarks && examNotes.length" class="exam-notes">
            <div class="label">做题时的笔记</div>
            <div v-for="n in examNotes" :key="n.id" class="en-item"><p class="quote">{{ n.rangeInfo.text }}</p><p>{{ n.noteContent || "（没有写内容）" }}</p></div>
          </div>
        </div>
      </section>
      <div class="rv-split" title="拖动调整宽度" @pointerdown="splitDown" />

      <!-- 中：逐题解析 / 原题 -->
      <section class="rv-q">
        <div class="rv-q-head">
          <div class="seg sm"><button :class="{ on: s.tab === 'cards' }" @click="s.tab = 'cards'">逐题解析</button><button :class="{ on: s.tab === 'paper' }" @click="s.tab = 'paper'">原题</button></div>
          <span class="grow" />
          <label v-if="s.tab === 'cards'" class="row gap-2 muted-2 wrong-only">只看错题<button class="switch" :class="{ on: s.wrongOnly }" @click="s.wrongOnly = !s.wrongOnly" /></label>
        </div>
        <div v-if="s.tab === 'cards'" class="cards">
          <div v-for="r in visibleRows" :id="`card-${r.num}`" :key="r.q.id" class="qcard" :class="{ open: s.open === r.num, cur: s.current === r.num }">
            <button class="qhead" @click="selectQ(r.num, { toggle: true })">
              <span class="qno" :class="verdict(r.q)">{{ r.num }}</span>
              <span class="ans-line grow">
                <span class="muted-2">你的答案</span>
                <b v-if="r.q.userAnswer" :class="{ strike: verdict(r.q) === 'bad' }">{{ r.q.userAnswer }}</b><span v-else class="muted no-ans">未作答</span>
                <span v-if="optLabel(r.g, r.q, r.q.userAnswer)" class="opt-t"> {{ optLabel(r.g, r.q, r.q.userAnswer) }}</span>
                <template v-if="ctx.showAnswers && verdict(r.q) === 'bad' && r.q.rightAnswer"><span class="muted"> · 正确答案 </span><b class="right">{{ firstAnswer(r.q.rightAnswer) }}</b><span v-if="optLabel(r.g, r.q, firstAnswer(r.q.rightAnswer))" class="opt-t"> {{ optLabel(r.g, r.q, firstAnswer(r.q.rightAnswer)) }}</span></template>
              </span>
              <Icon v-if="hasNote(r.q.id)" name="note" size="sm" class="has-note" />
              <span class="tag">{{ qType(r) }}</span>
              <Icon :name="s.open === r.num ? 'chev-u' : 'chev-d'" size="sm" class="muted" />
            </button>
            <div v-if="s.open === r.num" class="qbody">
              <p v-if="r.q.question && r.g.type !== 'matching'" class="q-stem">{{ r.q.question }}</p>
              <template v-if="r.q.state == null"><p class="ungraded-note"><Icon name="info" size="sm" />未判分（这道题暂无标准答案）</p></template>
              <template v-else-if="ctx.showAnswers && r.q.rightAnswer && r.q.rightAnswer.includes('|')"><p class="alt-ans muted-2">可接受写法：{{ r.q.rightAnswer.split("|").join(" / ") }}</p></template>
              <div v-if="ctx.showAnswers" class="ana">
                <template v-for="(a, ai) in analyses(r.q)" :key="ai"><div class="k">{{ a.labelsOne || "解析" }}</div><div class="v" v-html="cleanHtml(a.content)" /></template>
                <p v-if="!analyses(r.q).length" class="muted">这道题没有文字解析。</p>
                <template v-if="sentenceSet(r.q.sentenceIndex).length && !listening">
                  <div class="k">原文定位 · 第 {{ r.q.sentenceIndex }} 句</div>
                  <p class="quote">“{{ sentenceText(sentenceSet(r.q.sentenceIndex)) }}”</p>
                </template>
                <div v-if="listening && sentenceSet(r.q.sentenceIndex).length" class="ans-play row gap-2">
                  <button class="btn sm" @click="transcriptRef?.playRange(sentenceSet(r.q.sentenceIndex))"><Icon name="play" size="xs" />播放答案句<template v-if="sentenceSet(r.q.sentenceIndex).length > 1">（{{ sentenceSet(r.q.sentenceIndex).length }} 句）</template></button>
                  <template v-if="sentenceSet(r.q.sentenceIndex).length > 1 && sentenceSet(r.q.sentenceIndex).length <= 12">
                    <span class="muted-2 ans-from">从某句开始：</span>
                    <button v-for="(si, k) in sentenceSet(r.q.sentenceIndex)" :key="si" class="chip-btn num" :class="{ hit: si === answerSi(r) }" :title="si === answerSi(r) ? '这一句里有答案' : `第 ${k + 1} 句`" @click="transcriptRef?.playRange(sentenceSet(r.q.sentenceIndex), si)">{{ k + 1 }}<template v-if="si === answerSi(r)"> · 答案</template></button>
                  </template>
                </div>
              </div>
              <p v-else class="muted hidden-ans">答案已隐藏。在“显示”里打开即可查看答案与解析。</p>
              <div class="memo">
                <div class="row gap-2 memo-head"><Icon name="note" size="sm" /><span>复盘笔记</span><span class="grow" /><span class="memo-st muted">{{ s.notes[r.q.id]?.status }}</span></div>
                <textarea class="textarea" rows="2" placeholder="写下这题错在哪、下次怎么找…" :value="s.notes[r.q.id]?.content || ''" @input="editNote(r.q.id, ($event.target as HTMLTextAreaElement).value)" />
              </div>
              <div class="row gap-2 qfoot"><button class="btn ghost sm" @click="s.ai = true"><Icon name="chat" size="sm" />问 AI 这道题</button></div>
            </div>
          </div>
          <p v-if="hiddenOk" class="collapsed muted"><Icon name="list" size="sm" />另有 {{ hiddenOk }} 题全对，已折叠</p>
        </div>
        <div v-else class="paper">
          <div class="paper-q selectable" :style="{ flex: `0 0 ${paperSplit * 100}%` }">
            <QuestionGroup v-for="g in part.groups" :key="g.id" :group="g" :part="part" />
          </div>
          <div class="hsplit" @pointerdown="hsplitDown" />
          <div class="paper-ana">
            <template v-if="curRow">
              <div class="row gap-2"><span class="qno" :class="verdict(curRow.q)">{{ curRow.num }}</span><b>答案</b>
                <span v-if="curRow.q.state == null" class="muted">未判分（暂无标准答案）</span>
                <span v-else-if="ctx.showAnswers" class="right-ans">{{ firstAnswer(curRow.q.rightAnswer) }} {{ optLabel(curRow.g, curRow.q, firstAnswer(curRow.q.rightAnswer)) }}</span>
                <span v-else class="muted">已隐藏</span></div>
              <div v-if="ctx.showAnswers" class="ana"><template v-for="(a, ai) in analyses(curRow.q)" :key="ai"><div class="k">{{ a.labelsOne || "解析" }}</div><div class="v" v-html="cleanHtml(a.content)" /></template></div>
            </template>
            <p v-else class="muted">点击题号查看解析</p>
          </div>
        </div>
      </section>

      <!-- 右：问 AI（第三阶段接入模型） -->
      <aside v-if="s.ai" class="ai-panel">
        <div class="ai-top">
          <div class="ai-head"><span class="ai-spark"><Icon name="chat" size="sm" /></span><b class="serif">问 AI</b>
            <div class="seg sm"><button :class="{ on: aiTab === 'q' }" @click="aiTab = 'q'">{{ aiQ ? `第 ${aiQ} 题` : "这道题" }}</button><button :class="{ on: aiTab === 'sum' }" @click="aiTab = 'sum'">整卷总结</button></div>
            <span class="grow" /><button class="btn ghost sm icon" aria-label="关闭" @click="s.ai = false"><Icon name="x" /></button></div>
          <div v-if="aiState.configured" class="ai-ctx"><Icon name="book" size="sm" /><span>{{ aiTab === "q" ? "已附上：相关原文、题干、选项、你的答案、标准答案与解析" : "已附上：本次每道题的对错、题型与错题" }}</span></div>
        </div>
        <AiChat v-if="aiTab === 'q' && curRow" :key="'q' + curRow.q.id" :scope="`question:${curRow.q.id}`" placeholder="正在请 AI 讲这道题…"
          :auto-action="{ label: '讲讲这道题', path: '/explain', body: { resultId, questionId: curRow.q.id }, prompt: `讲讲第 ${curRow.num} 题` }"
          :actions="[{ label: '重新讲一遍', path: '/explain', body: { resultId, questionId: curRow.q.id }, prompt: `再讲一遍第 ${curRow.num} 题` }]" @sentence="goSentence" />
        <AiChat v-else-if="aiTab === 'sum'" :key="'sum' + resultId" :scope="`result:${resultId}`" placeholder="正在生成整卷报告…"
          :auto-action="{ label: '生成整卷报告', path: '/result-summary', body: { resultId }, prompt: '总结这次练习' }" @sentence="goSentence" />
      </aside>
    </div>

    <footer v-if="s.data" class="exam-nav rv-nav">
      <div class="qnav">
        <template v-for="(list, pi) in navList" :key="pi">
          <span class="pt">{{ parts[pi].label || `Part ${pi + 1}` }}</span>
          <button v-for="it in list" :key="it.n" class="qb num" :class="[it.q ? verdict(it.q) : '', { cur: s.current === it.n, flg: ctx.bookmarks[it.n] }]" @click="selectQ(it.n)">{{ it.n }}<i v-if="s.showReviewNotes && it.q && hasNote(it.q.id)" class="note-dot" /></button>
        </template>
      </div>
      <div class="right">
        <span class="muted nav-sum">{{ partDesc ? "" : "" }}</span>
        <button class="btn" @click="back"><Icon name="arrow-l" size="sm" />返回题库</button>
        <button class="btn primary" @click="route.query.composition ? router.push({ name: 'exam', params: { unitId: 'c' }, query: { composition: String(route.query.composition), fresh: '1' } }) : router.push({ name: 'exam', params: { unitId: s.data.attempt.unitId }, query: { fresh: '1', albumId: route.query.albumId } })"><Icon name="refresh" size="sm" />再做一次</button>
      </div>
    </footer>

    <button v-if="s.pick" class="pop pick-btn" :style="{ left: s.pick.x + 'px', top: s.pick.y + 'px' }" @mousedown.prevent @click="s.lookup = { word: s.pick.word, x: s.pick.x, y: s.pick.y + 20 }; s.pick = null"><Icon name="search" size="sm" />查词 <b>{{ s.pick.word }}</b></button>
    <LookupPop v-if="s.lookup" :word="s.lookup.word" :x="s.lookup.x" :y="s.lookup.y" :source="{ title, unitId: s.data?.attempt.unitId }" @close="s.lookup = null" />
    <Modal v-if="s.modeAsk && s.data" title="进入解析" subtitle="进入后可以随时在右上角“显示”里切换。" :width="480" @close="chooseMode(pickMode)">
      <div class="ts-cards">
        <button class="ts-card" :class="{ on: !pickMode }" @click="pickMode = false"><span class="ts-ic"><Icon name="eye-off" /></span><b>不显示答案</b><span>隐藏答案与答案句，先自己复查</span></button>
        <button class="ts-card" :class="{ on: pickMode }" @click="pickMode = true"><span class="ts-ic"><Icon name="eye" /></span><b>显示答案</b><span>显示答案、答案句与解析</span></button>
      </div>
      <p class="mode-score"><template v-if="counts.total - counts.un"><b class="serif num">{{ counts.ok }}</b> / {{ counts.total - counts.un }} 题正确</template><template v-else>这一篇暂无标准答案</template><template v-if="counts.un"> · {{ counts.un }} 题未判分</template> · 用时 {{ clock(s.data.attempt.elapsedSeconds) }}</p>
      <template #footer><button class="btn primary" @click="chooseMode(pickMode)">进入解析<Icon name="chev-r" size="sm" /></button></template>
    </Modal>
  </div>
</template>
