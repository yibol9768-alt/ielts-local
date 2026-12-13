<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api, mediaUrl } from "@/lib/api";
import { parseArticle, sentenceSet } from "@/lib/article";
import { clock, dateTime, fmtDuration, typeLabel } from "@/lib/format";
import { prefs, TEXT_SCALES } from "@/lib/prefs";
import { cleanHtml, htmlText } from "@/lib/html";
import type { Annotation, Article, Group, Part, Question, ReviewData } from "@/lib/types";
import { answerParts, CTX, firstAnswer, navItems, type ExamCtx } from "@/exam/ctx";
import { BAND_EST_NOTE, bandEstText, rawToBand } from "@/exam/rawBand";
import Passage from "@/exam/Passage.vue";
import QuestionGroup from "@/exam/QuestionGroup.vue";
import Transcript from "@/review/Transcript.vue";
import LookupPop from "@/vocab/LookupPop.vue";
import AiChat from "@/components/AiChat.vue";
import { aiState } from "@/lib/ai";
import { applyMarks, newAnnoId, vocabPhrase } from "@/exam/annotate";
import { fromAnno, marksAtPoint, readSelection, selFlags, sentenceRange, toAnno, type HlColor, type SelCtx, type SentHit, type VMark } from "@/exam/annoKit";
import AnnoMenu from "@/exam/AnnoMenu.vue";
import MarkPop from "@/exam/MarkPop.vue";
import { addSentence, cardOf, loadArticle, removeSentence, st, type Annotation as StudyAnno } from "@/intensive/study";
import { lookupWord } from "@/lib/vocab/store";
import { addUnknown, removeUnknown, syncUnknown, unknownWordsLink } from "@/exam/unknown";
import { toast } from "@/lib/overlay";
import { createPlayer } from "@/exam/audio";
import { onScrubKey, startScrub } from "@/lib/scrub";
import { reveal } from "@/lib/scroll";
import { backTarget, rememberOrigin } from "@/exam/back";
import { coach, refreshToday } from "@/lib/coach";
import { getReviewMark, invalidateMistakes, markReviewed } from "@/lib/mistakes";
import { IS_WEB } from "@/web/session";

defineOptions({ beforeRouteEnter: rememberOrigin });

const route = useRoute();
const router = useRouter();
const resultId = String(route.params.resultId);
// 返回哪里：今天 / 计划 / 报告 / 题库（按来源，见 exam/back.ts）
const back = backTarget(route, "library");
// 从「今天」进来：顶部提示今天还剩几项
const todayLeft = ref<number | null>(null);
if (back.key === "today") coach.today().then((t) => { todayLeft.value = (t?.tasks || []).filter((x) => x.status !== "done").length; }).catch(() => null);
const compChildren = ref<{ resultId: string; unitId: string }[]>([]); // 整套解析：每个 Part 对应的单篇作答
const VIEW_KEY = "trainer.review.view.v1";
const saved = (() => { try { return JSON.parse(localStorage.getItem(VIEW_KEY) || "{}"); } catch { return {}; } })();

const s = reactive({
  loading: true, error: "", data: null as ReviewData | null, articles: [] as (Article | null)[], partIdx: 0,
  current: "" as string, open: "" as string, flashQ: "" as string, wrongOnly: false, tab: "cards" as "cards" | "paper" | "hard",
  showAnswerSent: saved.showAnswerSent ?? true, zhMode: (saved.zhMode || "off") as "off" | "sentence" | "para", showMyMarks: saved.showMyMarks ?? true,
  showReviewNotes: saved.showReviewNotes ?? true,
  zh: {} as Record<string, Record<number, string>>, history: [] as any[], historyOpen: false, historyMore: false, historyPage: 1,
  modeAsk: !!route.query.fresh, ai: false, scaleMenu: false, dispMenu: false,
  notes: {} as Record<string, { content: string; status: string; revision?: number }>,
  // 听力
  blind: false, clickToPlay: saved.clickToPlay ?? true, repeat: [0, 1, 2, 3, 4].includes(saved.repeat) ? saved.repeat : 0, rate: 1, split: 0.62,
  sel: null as SelCtx | null, at: null as null | { x: number; y: number; top?: number; bottom?: number; ids: string[]; noteOnly?: boolean }, newNote: null as VMark | null, lookup: null as null | { word: string; x: number; y: number }
});
// ---------------------------------------------------------------- 划词标注
// 高亮（4 色）/ 下划线 / 波浪线 / 批注：存文章标注接口，与精读页共用（按句号 + 句内偏移；题目区按 rootScope）；
// 「不会」的单词：原文点状下边线（按这次作答存在本机）+ 单词本 + 本篇生词；整句：句库。接口不可用时明确提示，不在本地临时记。
// 做题时的高亮 / 批注（交卷快照）照旧只读显示，开关在「我的标注」。
const artMarks = ref<VMark[]>([]), sentMarks = ref<VMark[]>([]);
const snapMarks = computed<VMark[]>(() => (s.showMyMarks ? annotations.value.filter((a) => a.type !== "unknown").map((a) => ({ ...fromAnno(a), id: `snap:${a.id}`, readonly: true })) : []));
const ukMarks = computed<VMark[]>(() => uk.value.map((a) => ({ ...fromAnno(a), ukKind: "word" as const })));
const liveMarks = computed<VMark[]>(() => [...artMarks.value, ...ukMarks.value, ...sentMarks.value]);
const allInteractiveMarks = computed<VMark[]>(() => [...liveMarks.value, ...snapMarks.value]);
const flags = computed(() => selFlags(liveMarks.value, s.sel));
const studyPart = ref("");
const textRoot = () => document.querySelector<HTMLElement>(".rv-text [data-anno-root]");
let selT = 0;
function scheduleSelectionRead(delay = 0) {
  if (selT) clearTimeout(selT);
  selT = window.setTimeout(() => {
    selT = 0;
    const c = readSelection(".rv-body", (el) => (el.closest(".ts, p, .v, li")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 400));
    if (c && (c.info || c.phrase || c.word)) { s.sel = c; s.at = null; } else if (!window.getSelection()?.toString()) s.sel = null;
  }, delay);
}
function onPick() {
  scheduleSelectionRead(0);
}
function onTouchEnd() {
  scheduleSelectionRead(40);
}
function onSelectionChange() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!el?.closest(".rv-body") || el.closest(".anno-menu, .mark-pop, input, textarea, select, [contenteditable]")) return;
  scheduleSelectionRead(120);
}
function onMarkClick(e: MouseEvent) {
  const t = e.target as HTMLElement;
  const hit = t.closest<HTMLElement>("mark.anno, .anno-note-ic");
  if (!hit || window.getSelection()?.toString()) return;
  const live = marksAtPoint(t, liveMarks.value);
  const snapNotes = marksAtPoint(t, snapMarks.value.filter((m) => m.type === "note"));
  const merged = [...live];
  for (const sn of snapNotes) if (!merged.some((x) => x.id === sn.id)) merged.push(sn);
  if (!merged.length) return;
  const r = hit.getBoundingClientRect();
  s.sel = null;
  s.at = { x: e.clientX || r.left, y: e.clientY || r.bottom, top: r.top, bottom: r.bottom, ids: merged.map((m) => m.id), noteOnly: hit.classList.contains("anno-note-ic") };
}
const atMarks = computed(() => (s.at ? [...(s.newNote ? [s.newNote] : []), ...s.at.ids.map((id) => allInteractiveMarks.value.find((m) => m.id === id)).filter((m): m is VMark => !!m)] : []));
function jumpToExamNotes(m: VMark) {
  closeAt();
  const rawId = m.id.replace(/^snap:/, "");
  const el = document.getElementById(`en-${rawId}`) || document.querySelector<HTMLElement>(".rv-scroll .exam-notes");
  if (!el) return;
  reveal(el, { block: "center", behavior: "smooth", margin: 12 });
  el.classList.remove("jump-flash"); void el.offsetWidth; el.classList.add("jump-flash");
  window.setTimeout(() => el.classList.remove("jump-flash"), 1700);
}
function closeSel() { window.getSelection()?.removeAllRanges(); s.sel = null; }
function closeAt() {
  flushNote();
  // 批注被清空了：关浮层时删掉（后端要求批注有文字）
  const sess = ns; ns = { sel: null, id: "", text: {} };
  noteSeq = noteSeq.then(() => { const empty = Object.entries(sess.text).filter(([, t]) => !t.trim()).map(([id]) => (id === "new-note" ? sess.id : id)).filter(Boolean); return empty.length ? delArt(empty) : undefined; }).catch(() => null);
  s.at = null; s.newNote = null;
}
const needStudy = () => { if (st.available) return true; toast(`标注暂时存不了：${st.error || "学习接口没有响应"}`, "error"); closeSel(); return false; };
// 选区 → 要保存的片段：原文按句拆开（句内偏移 + 句号），题目区 / 无句子标记时按根内偏移
function pieces(c: SelCtx) {
  const i = c.info!;
  if (c.sents.length) return c.sents.map((x) => { const a = Math.max(i.start, x.start), b = Math.min(i.end, x.end); return { si: x.si, start: a - x.start, end: b - x.start, text: x.text.slice(a - x.start, b - x.start) }; }).filter((x) => x.end > x.start);
  return [{ si: null as number | null, start: i.start, end: i.end, text: i.text }];
}
async function postArt(c: SelCtx, type: "highlight" | "underline" | "wavy" | "note", extra: { color?: HlColor; note?: string } = {}) {
  const i = c.info!; const out: StudyAnno[] = [];
  for (const p of type === "note" ? pieces(c).slice(0, 1) : pieces(c)) {
    const r = await api.post<{ annotation: StudyAnno }>("/local/vocab/annotations", {
      source: st.source, type, ...(type === "highlight" ? { color: extra.color || "yellow" } : {}), ...(extra.note ? { note: extra.note } : {}),
      ...(p.si != null ? { sentenceIndex: p.si } : {}), range: { start: p.start, end: p.end, text: p.text, area: i.area, ...(p.si == null ? { rootScope: i.scope } : {}) }
    });
    out.push(r.annotation);
  }
  st.annotations = [...st.annotations, ...out];
  return out;
}
async function delArt(ids: string[]) {
  for (const id of ids) await api.del(`/local/vocab/annotations/${encodeURIComponent(id)}`);
  const set = new Set(ids); st.annotations = st.annotations.filter((a) => !set.has(a.id));
}
async function run(f: () => Promise<unknown>) { try { await f(); } catch (e: any) { toast(`标注没保存上：${e?.message || e}`, "error"); } }
function doHl(color: HlColor) {
  const c = s.sel; if (!c?.info || !needStudy()) return;
  const same = flags.value.hl === color, ids = flags.value.styled.filter((m) => m.type === "highlight").map((m) => m.id);
  closeSel();
  run(async () => { if (ids.length) await delArt(ids); if (!same) await postArt(c, "highlight", { color }); });
}
function doLine(t: "underline" | "wavy") {
  const c = s.sel; if (!c?.info || !needStudy()) return;
  const ids = flags.value.styled.filter((m) => m.type === t).map((m) => m.id);
  closeSel();
  run(() => (ids.length ? delArt(ids) : postArt(c, t)));
}
// 批注：后端要求有文字，所以先在浮层里写，写了第一个字才保存
function doNote() {
  const c = s.sel; if (!c?.info || !needStudy()) return;
  const ex = flags.value.note; closeSel(); if (s.at) closeAt();
  if (ex) { const el = document.querySelector<HTMLElement>(`.anno-note-ic[data-anno="${ex.id}"]`); const r = el?.getBoundingClientRect(); s.at = { x: r?.left ?? c.x, y: r?.bottom ?? c.y, top: r?.top ?? c.top, bottom: r?.bottom ?? c.bottom, ids: [ex.id], noteOnly: true }; return; }
  s.newNote = { id: "new-note", type: "note", note: "", partId: part.value?.id || "", scope: c.info.scope, start: c.info.start, end: c.info.end, text: c.info.text };
  ns = { sel: c, id: "", text: {} };
  s.at = { x: c.x - 150, y: c.below ? c.y : c.y + 4, top: c.top, bottom: c.bottom, ids: [], noteOnly: true };
}
// 新批注在浮层里一直用临时 id（"new-note"），第一次保存后把后端 id 记在这次会话里，之后的编辑改那一条
interface NoteSess { sel: SelCtx | null; id: string; text: Record<string, string> }
let ns: NoteSess = { sel: null, id: "", text: {} }, noteDirty: VMark | null = null, noteTimer = 0, noteSeq: Promise<unknown> = Promise.resolve();
function setNote(m: VMark, text: string) { ns.text[m.id] = text; noteDirty = m; clearTimeout(noteTimer); noteTimer = window.setTimeout(flushNote, 500); }
function flushNote() {
  clearTimeout(noteTimer); const m = noteDirty; noteDirty = null; if (!m) return;
  const sess = ns, text = sess.text[m.id] ?? "";
  noteSeq = noteSeq.then(async () => {
    if (!text.trim()) return;
    const id = m.id === "new-note" ? sess.id : m.id;
    if (!id) { if (!sess.sel) return; const [a] = await postArt(sess.sel, "note", { note: text }); sess.id = a.id; return; }
    const r = await api.put<{ annotation: StudyAnno }>(`/local/vocab/annotations/${encodeURIComponent(id)}`, { note: text });
    st.annotations = st.annotations.map((a) => (a.id === id ? r.annotation : a));
  }).catch((e) => toast(`批注没保存上：${e?.message || e}`, "error"));
}
function doClear() {
  const ids = flags.value.styled.map((m) => m.id); closeSel();
  if (ids.length && needStudy()) run(() => delArt(ids));
}
function doLookup() { const c = s.sel; if (!c?.word) return; s.lookup = { word: c.word, x: c.x, y: c.y + 20 }; closeSel(); }
async function removeMark(m: VMark) {
  if (m.id === "new-note") { const sess = ns; sess.text = {}; closeAt(); noteSeq = noteSeq.then(() => (sess.id ? delArt([sess.id]) : undefined)).catch(() => null); return; }
  if (m.type === "unknown" && m.ukKind === "sentence") { s.at = null; return removeCard(m.id.slice(3)); }
  if (m.type === "unknown") { s.at = null; return cancelUnknown(m.id); }
  if (s.at) { s.at.ids = s.at.ids.filter((x) => x !== m.id); if (!s.at.ids.length) s.at = null; }
  if (needStudy()) run(() => delArt([m.id]));
}
function paintMarks() {
  const root = textRoot(), am: VMark[] = [], sm: VMark[] = [];
  const pid = part.value?.id || "";
  if (st.available && studyPart.value === pid) {
    for (const a of st.annotations) {
      if (a.sentenceIndex != null) {
        const r = root && sentenceRange(root, a.sentenceIndex); if (!r) continue;
        am.push({ id: a.id, type: a.type, color: a.color, note: a.note || "", partId: pid, scope: root!.dataset.annoRoot!, start: r.start + a.range.start, end: r.start + a.range.end, text: a.range.text || "", si: a.sentenceIndex, area: "text" });
      } else if (a.range.rootScope) am.push({ id: a.id, type: a.type, color: a.color, note: a.note || "", partId: pid, scope: a.range.rootScope, start: a.range.start, end: a.range.end, text: a.range.text || "", area: (a.range.area as "text" | "question") || "text" });
    }
    if (root) for (const c of st.sentences) {
      const r = sentenceRange(root, c.source.sentenceIndex);
      if (r) sm.push({ id: `sc:${c.id}`, type: "unknown", ukKind: "sentence", si: c.source.sentenceIndex, partId: pid, scope: root.dataset.annoRoot!, start: r.start, end: r.end, text: r.text });
    }
  }
  artMarks.value = am; sentMarks.value = sm;
  document.querySelectorAll<HTMLElement>(".review [data-anno-root]").forEach((el) => {
    const sc = el.dataset.annoRoot;
    applyMarks(el, [...snapMarks.value, ...liveMarks.value].filter((m) => m.scope === sc).map(toAnno));
  });
}

// 「不会」的词：存在本机（按这次作答），初值取做题时标的
const UK_KEY = `trainer.unknown.v1:${String(route.params.resultId)}`;
const uk = ref<Annotation[]>([]);
function initUk(snap: Annotation[]) {
  try { const v = localStorage.getItem(UK_KEY); if (v) { uk.value = JSON.parse(v); return; } } catch { /* */ }
  uk.value = snap.filter((a) => a.type === "unknown" && a.ukKind !== "sentence");
}
watch(uk, (v) => { try { localStorage.setItem(UK_KEY, JSON.stringify(v)); } catch { /* */ } nextTick(paintMarks); }, { deep: true });
const ukWords = computed(() => [...new Set([...uk.value.map((a) => (vocabPhrase(a.rangeInfo.text) || "").toLowerCase()), ...(st.available && studyPart.value ? st.words.map((w) => w.text.toLowerCase()) : [])].filter(Boolean))]);
const hardCount = computed(() => (st.available && studyPart.value ? st.sentences.length : null));
// 单词本来源里的“文章 id”：整套解析按所在 Part 取原文章
const articleId = (partId: string) => String((parts.value.find((p) => p.id === partId) as any)?.originalUnitId || s.data?.attempt.unitId || "");
const reviewLink = computed(() => unknownWordsLink(ukWords.value, articleId(part.value?.id || "")));
async function toggleUnknown() {
  const c = s.sel; if (!c) return;
  const ex = flags.value.wordUk, w = c.phrase;
  closeSel();
  if (ex) return cancelUnknown(ex.id);
  if (!w) return;
  const i = c.info;
  uk.value.push({ type: "unknown", ukKind: "word", id: newAnnoId(), partId: part.value?.id || "", noteContent: "", createdAt: new Date().toISOString(),
    rangeInfo: { start: i?.start ?? 0, end: i?.end ?? 0, text: i?.text ?? w, area: i?.area || "text", rootScope: i?.scope || "none" } });
  try {
    const r = await addUnknown(w, { title: isComp ? String(part.value?.title || title.value) : title.value, unitId: articleId(part.value?.id || ""), text: c.context });
    toast(r === "added" ? `已加入单词本：${w}` : `已在单词本里：${w}`, "ok");
  } catch (e: any) { toast(`没能加入单词本：${e?.message || e}`, "error"); }
}
async function cancelUnknown(id: string) {
  const an = uk.value.find((a) => a.id === id); if (!an) return;
  uk.value = uk.value.filter((a) => a.id !== id);
  const w = vocabPhrase(an.rangeInfo.text) || an.rangeInfo.text.trim();
  const still = uk.value.some((a) => (vocabPhrase(a.rangeInfo.text) || "").toLowerCase() === w.toLowerCase());
  const removed = !still && (await removeUnknown(w, articleId(an.partId)).catch(() => false));
  toast(removed ? `已取消“不会”，并移出单词本：${w}` : `已取消“不会”：${w}`, "ok");
}
// 「不会」·整句 → 句库
async function toggleSentence() {
  const c = s.sel; const on = flags.value.sentUk;
  closeSel();
  if (!c?.sents.length) return;
  if (!st.available) { toast(`句库暂不可用：${st.error || "学习接口没有响应"}。这句没有保存。`, "error"); return; }
  try {
    if (on) {
      for (const x of c.sents) { const card = cardOf(x.si); if (card) await removeSentence(card.id); }
      toast(c.sents.length > 1 ? `已移出句库：${c.sents.length} 句` : "已移出句库", "ok");
    } else {
      let n = 0;
      for (const x of c.sents) { if (cardOf(x.si)) continue; await addSentence(x.si, x.text, s.zh[part.value?.id || ""]?.[x.si] || null, cardWords(c.info!.scope, x)); n++; }
      toast(n ? `已加入句库：${n > 1 ? `${n} 句` : ellipsis(c.sents[0].text)}` : "这句已经在句库里了", "ok");
    }
  } catch (e: any) { toast(`句库没保存上：${e?.message || e}`, "error"); }
}
async function removeCard(id: string) {
  if (!st.available) { toast(`句库暂不可用：${st.error || "学习接口没有响应"}`, "error"); return; }
  try { await removeSentence(id); toast("已移出句库", "ok"); } catch (e: any) { toast(`没能移出句库：${e?.message || e}`, "error"); }
}
const ellipsis = (t: string) => (t.length > 36 ? `${t.slice(0, 34)}…` : t);
function cardWords(scope: string, x: SentHit) {
  return uk.value.filter((a) => a.rangeInfo.rootScope === scope && a.rangeInfo.start >= x.start && a.rangeInfo.end <= x.end)
    .map((a) => { const t = (vocabPhrase(a.rangeInfo.text) || a.rangeInfo.text).trim(); const e = t.includes(" ") ? null : lookupWord(t); const off = a.rangeInfo.start - x.start + a.rangeInfo.text.indexOf(t);
      return { text: t, start: off, end: off + t.length, wordId: e?.id || null, translation: e?.senses?.[0]?.zh || null }; });
}
// 「难句」页签：点一句跳回原文
const hardList = computed(() => (st.available && studyPart.value === part.value?.id ? st.sentences : []));
function jumpSentence(si: number) {
  const box = document.querySelector<HTMLElement>(".rv-scroll"); const el = box?.querySelector<HTMLElement>(`[data-si="${si}"]`); if (!box || !el) return;
  reveal(el, { block: "center", behavior: "smooth" });
  el.classList.remove("jump-flash"); void el.offsetWidth; el.classList.add("jump-flash"); window.setTimeout(() => el.classList.remove("jump-flash"), 1700);
}
watch(() => [s.showAnswerSent, s.zhMode, s.showMyMarks, s.showReviewNotes, s.clickToPlay], () => {
  // 合并写回：保留同一键里的倍速、复读等其他设置
  try { const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "{}"); localStorage.setItem(VIEW_KEY, JSON.stringify({ ...v, showAnswerSent: s.showAnswerSent, zhMode: s.zhMode, showMyMarks: s.showMyMarks, showReviewNotes: s.showReviewNotes, clickToPlay: s.clickToPlay, showAnswers: ctx.showAnswers })); } catch { /* */ }
});

const ctx = reactive<ExamCtx>({
  mode: "review", channel: "reading", answers: {}, bookmarks: {}, current: null, picked: null, locked: true, results: {}, showAnswers: saved.showAnswers ?? true,
  setAnswer() {}, toggleBookmark() {}, dropOption() {}, clearSlot() {},
  setCurrent(q) { selectQ(q); },
  // 原文 / 原题里的题号徽标 → 切到「逐题解析」，展开这道题并闪一下
  jumpTo(q) {
    const r = rows.value.find((x) => x.num === q); if (!r) return;
    if (s.wrongOnly && verdict(r.q) === "ok") s.wrongOnly = false;
    s.tab = "cards"; s.flashQ = "";
    selectQ(q, { flash: true });
  },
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
// 完整一套（40 题）给个估分，单篇不给
const bandEst = computed(() => rawToBand(ctx.channel, counts.value.ok, counts.value.total, counts.value.un));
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
// 本篇学习数据（文章标注、本篇生词、句库）：按当前 Part 载入
// 本篇的学习数据（本篇生词 / 句库 / 文章标注）。旧版只记在本地的「不会」词，接口可用后补记一次（每份记录只补一次，之后以接口为准）
const SYNC_KEY = `trainer.unknown.synced.v1:${String(route.params.resultId)}`;
watch(() => part.value?.id, (id) => {
  if (!id) return; studyPart.value = "";
  loadArticle(articleId(id), id).then(async () => {
    if (!st.available || !uk.value.length) return;
    let done = false; try { done = localStorage.getItem(`${SYNC_KEY}:${id}`) === "1"; } catch { /* */ }
    if (done) return;
    await syncUnknown(uk.value.filter((a) => a.partId === id).map((a) => vocabPhrase(a.rangeInfo.text) || "").filter(Boolean));
    try { localStorage.setItem(`${SYNC_KEY}:${id}`, "1"); } catch { /* */ }
  }).catch(() => null).finally(() => { studyPart.value = id; });
});
watch(() => [st.annotations.map((a) => a.id + (a.color || "") + (a.note ? 1 : 0)).join(), st.sentences.length, studyPart.value], () => nextTick(paintMarks));

// ---------------------------------------------------------------- 载入
onMounted(async () => {
  window.addEventListener("keydown", onKey);
  document.addEventListener("mousedown", onDocDown);
  document.addEventListener("selectionchange", onSelectionChange);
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
    initUk(d.annotationSnapshot?.annotations || []);
    ctx.channel = (d.attempt?.channel || d.result?.channel) === "listening" ? "listening" : "reading";
    s.articles = d.parts.map(parseArticle);
    for (const p of d.parts) for (const g of p.groups) {
      const nums = g.questions.map((q) => String(q.qNumber));
      const mkey = g.type === "multiple-choice" && nums.length > 1 ? `${nums[0]}-${nums[nums.length - 1]}` : null;
      for (const q of g.questions) {
        const n = String(q.qNumber);
        ctx.answers[n] = q.userAnswer ?? ""; ctx.results[n] = { state: q.state ?? null, rightAnswer: q.rightAnswer ?? null, userAnswer: q.userAnswer ?? "" };
        if (q.bookmarked) { ctx.bookmarks[n] = true; if (mkey) ctx.bookmarks[mkey] = true; }
      }
    }
    const firstBad = rows.value.find((r) => verdict(r.q) === "bad") || rows.value[0];
    if (firstBad) { s.current = firstBad.num; s.open = firstBad.num; ctx.current = firstBad.num; s.partIdx = firstBad.pi; }
    // 强弱项里的典型错题：?questionId= 或 ?q=题号 直接打开那道题
    const wantId = route.query.questionId ? String(route.query.questionId) : "", wantQ = route.query.q ? String(route.query.q) : "";
    if (wantId || wantQ) { const hit = rows.value.find((r: any) => (wantId && String(r.q?.id) === wantId) || (!wantId && r.num === wantQ)); if (hit) nextTick(() => selectQ(hit.num)); }
    loadTranslations(); loadNotes(); loadHistory();
    if (listening.value) setupAudio();
  } catch (e: any) {
    const m = String(e?.message || "");
    // 后端的英文错误（result not found 等）不直接给用户看
    s.error = !m ? "解析加载失败" : /not\s*found|404/i.test(m) || m === "没有找到这次作答" ? "没有找到这次作答记录。它可能已被删除，或者在别的学习档案里。" : /[\u4e00-\u9fa5]/.test(m) ? m : `解析加载失败（${m}）`;
  }
  finally { s.loading = false; }
  await nextTick(); paintMarks(); focusSentence();
});
onBeforeUnmount(() => { window.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDocDown); document.removeEventListener("selectionchange", onSelectionChange); if (selT) clearTimeout(selT); player?.destroy(); flushNotes(); flushNote(); });

async function loadTranslations() {
  for (const p of parts.value) {
    try {
      const t = await api.get<{ hasTranslations?: boolean; translations?: { sentenceIndex: number; zhText: string }[] }>(`/practice/v1/parts/${p.id}/sentence-translations`, { locale: "zh-CN" });
      const m: Record<number, string> = {};
      for (const x of t?.translations || []) if (x.sentenceIndex != null && x.zhText) m[Number(x.sentenceIndex)] = x.zhText;
      s.zh[p.id] = m;
      // 开着翻译进来：译文插进来后每行变高，刚定位好的答案句会被挤到底边，重新定位一次
      if (p.id === part.value?.id && s.zhMode !== "off" && Object.keys(m).length) nextTick(() => focusSentence());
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
// 「标为已复盘」（reports/redo-tasks-frontend-spec.md）：只在用户主动点击时写入；组卷解析用当前 Part 的单篇子卷 ID。
// 主进程没有这条接口（旧版本）时不显示。切到别的交卷记录 / Part 时重新读，旧请求的结果不覆盖新页面。
const rvm = reactive({ id: "", supported: false, at: null as string | null, busy: false });
const markRows = computed(() => rows.value.filter((r) => !isComp || r.pi === s.partIdx));
const markable = computed(() => {
  const l = markRows.value;
  return l.some((r) => r.q.state != null && r.q.state !== "1") && l.some((r) => String(r.q.userAnswer ?? "").trim() !== "");
});
let markSeq = 0;
watch(() => [histSelId.value, s.data] as const, async ([id]) => {
  const seq = ++markSeq; rvm.id = ""; rvm.supported = false; rvm.at = null;
  if (!id || !s.data) return;
  try { const r = await getReviewMark(id); if (seq !== markSeq) return; rvm.id = id; rvm.supported = r.supported; rvm.at = r.reviewedAt; } catch { /* 读不到就不显示 */ }
}, { immediate: true });
async function markDone() {
  const id = rvm.id; if (!id || rvm.busy) return;
  rvm.busy = true;
  try { const at = await markReviewed(id); if (rvm.id === id) rvm.at = at; invalidateMistakes(); refreshToday().catch(() => null); toast("已标为复盘，这篇不会再排进今天的复盘任务", "ok"); }
  catch { if (rvm.id === id) toast("复盘状态没有保存，可重试", "error"); }
  finally { rvm.busy = false; }
}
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
// opts.flash：从题号徽标跳过来，解析卡片闪一下；opts.toSentence：从解析卡片点过来，原文答案句一定滚到并闪一下
let flashTimer = 0;
function selectQ(num: string, opts: { toggle?: boolean; flash?: boolean; toSentence?: boolean; skipPaperScroll?: boolean } = {}) {
  const r = rows.value.find((x) => x.num === num); if (!r) return;
  s.current = num; ctx.current = num;
  if (r.pi !== s.partIdx) s.partIdx = r.pi;
  s.open = opts.toggle && s.open === num ? "" : num;
  if (opts.flash) { clearTimeout(flashTimer); s.flashQ = num; flashTimer = window.setTimeout(() => { s.flashQ = ""; }, 1600); }
  nextTick(() => {
    focusSentence(!!opts.toSentence);
    const card = document.getElementById(`card-${num}`);
    reveal(card, { block: opts.flash ? "center" : "nearest", behavior: "smooth", margin: 8 });
    if (opts.flash) card?.querySelector<HTMLElement>(".qhead")?.focus({ preventScroll: true });
    // 原题视图：把这道题（含多选题组容器）滚进来
    if (s.tab === "paper" && !opts.skipPaperScroll) reveal(findPaperQuestionEl(num), { block: "nearest", behavior: "smooth", margin: 12 });
  });
}
const answerMarks = computed(() => {
  if (!s.showAnswerSent || !ctx.showAnswers) return {};
  const m: Record<number, { q: string; cls: string }[]> = {};
  for (const r of rows.value.filter((x) => x.pi === s.partIdx)) {
    const set = ansSet(r.q); if (!set.length) continue;
    (m[set[0]] ||= []).push({ q: r.num, cls: verdict(r.q) });
    // 段落标题题的定位是整段，只在段首标题号，不给整段画下划线（选中该题时整段仍会高亮）
    if (r.g.questionSubtype !== "reading_heading" && set.length <= 4) for (const i of set.slice(1)) m[i] ||= [];
  }
  return m;
});
const focusSi = computed(() => (ctx.showAnswers ? ansSet(curRow.value?.q) : []));
function focusSentence(flash = false) {
  const si = focusSi.value[0]; if (si == null) return;
  const el = document.querySelector<HTMLElement>(`.rv-scroll [data-si="${si}"]`);
  const box = el?.closest(".rv-scroll") as HTMLElement | null;
  if (!el || !box) return;
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  const pad = Math.min(30, Math.max(12, Math.round(b.height * 0.14)));
  const offset = Math.min(90, Math.max(24, Math.round(b.height * 0.25)));
  if (r.top < b.top + pad || r.bottom > b.bottom - pad) {
    box.scrollTo({ top: Math.max(0, box.scrollTop + r.top - b.top - offset), behavior: "smooth" });
  }
  if (flash) for (const x of focusSi.value) {
    const e = box.querySelector<HTMLElement>(`[data-si="${x}"]`); if (!e) continue;
    e.classList.remove("jump-flash"); void e.offsetWidth; e.classList.add("jump-flash");
    window.setTimeout(() => e.classList.remove("jump-flash"), 1700);
  }
}
// 「原文定位 · 第 N 句」：按文章里的第几句（从 1 数，与精读页一致），不直接显示内部句号
const sentOrd = computed(() => { let n = 0; const m = new Map<number, number>(); for (const p of article.value?.paragraphs || []) for (const x of p.sentences) if (x.index >= 0 && x.text.trim()) m.set(x.index, ++n); return m; });
function sentLabel(si: number[]) {
  const o = si.map((i) => sentOrd.value.get(i)).filter((x): x is number => x != null);
  if (!o.length) return "";
  return o.length > 1 ? `第 ${o[0]}–${o[o.length - 1]} 句` : `第 ${o[0]} 句`;
}
function sentenceText(si: number[]) {
  const art = article.value; if (!art || !si.length) return "";
  const set = new Set(si);
  return art.paragraphs.flatMap((p) => p.sentences).filter((x) => set.has(x.index)).map((x) => x.text).join(" ");
}
// 答案显示：判断题只显示 TRUE/FALSE/NOT GIVEN（不带 A/B/C），选择题「字母 + 选项内容」
const ansMain = (g: Group, q: Question, v?: string | null) => answerParts(g, q.options, v)[0];
const optLabel = (g: Group, q: Question, v?: string | null) => answerParts(g, q.options, v)[1];
// 区间里含标准答案原词的那一句（填空题能找到；选择题找不到时返回 null）
function answerSi(r: QRow): number | null {
  const set = ansSet(r.q); const art = article.value;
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
// 听力答案句：题包给的区间偶尔漏掉紧跟其后的原文句（如人名拼写 K-E-O-G-H），解析里却引了这句。
// 区间后 8 句内、原文被解析逐字引用的句子，连同中间的句子一起补进区间。阅读不动。
function ansSet(q?: Question | null): number[] {
  const set = sentenceSet(q?.sentenceIndex);
  const art = article.value;
  if (!q || !listening.value || !set.length || !art) return set;
  const ref = analyses(q).map((a) => String(a.content)).join(" ").toLowerCase().replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  if (!ref.trim()) return set;
  const sents = art.paragraphs.flatMap((p) => p.sentences).filter((x) => x.index >= 0);
  const last = Math.max(...set);
  let to = last;
  for (const x of sents) {
    if (x.index <= last || x.index > last + 8) continue;
    const t = x.text.toLowerCase().replace(/\s+/g, " ").trim();
    if (t.length >= 6 && ref.includes(t)) to = x.index;
  }
  if (to === last) return set;
  const extra = sents.map((x) => x.index).filter((i) => i > last && i <= to);
  return [...set, ...extra];
}

// ---------------------------------------------------------------- 做题时的高亮/笔记回显（只读）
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
  // 录音加载失败：之前只是播放键没反应，这里提示并给重试（播放条上同时显示「加载失败 · 重试」）；网页版不指向不存在的「题包」页
  player = createPlayer({
    onError: (c) => toast(
      IS_WEB
        ? `${c.label}没能加载。点「重试」再试一次，或检查网络后重试`
        : `${c.label}没能加载。点「重试」再试一次，反复失败请到「题包」页检查这个题包`,
      "error",
      { ms: 8000, action: { label: "重试", run: () => player?.retry() } }
    )
  });
  player.setPlan(parts.value.map((p, i) => ({ url: mediaUrl(p.audioUrl) || "", partIdx: i, kind: "main" as const, label: `${p.label || "Part"} 录音` })).filter((c) => c.url), false);
  if (RATES.includes(saved.rate) && saved.rate !== 1) player.setRate(saved.rate);
  const i = player.st.plan.findIndex((c) => c.partIdx === s.partIdx);
  if (i >= 0) player.load(i); else player.clear();
  audioReady.value++;
}
// 精听设置（倍速、单句复读）下次打开解析还在
const RATES = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];
function setRate(r: number) { player?.setRate(r); saveListenPrefs(); }
function saveListenPrefs() {
  try { const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "{}"); localStorage.setItem(VIEW_KEY, JSON.stringify({ ...v, rate: player?.st.rate ?? 1, repeat: s.repeat })); } catch { /* 记不住就用默认 */ }
}
watch(() => s.repeat, saveListenPrefs);
watch(() => s.partIdx, (i) => {
  if (!player) return;
  const ci = player.st.plan.findIndex((c) => c.partIdx === i);
  player.pause();
  if (ci >= 0) player.load(ci); else player.clear();
});
function scrub(e: PointerEvent) {
  if (!player?.st.duration) return;
  startScrub(e, e.currentTarget as HTMLElement, (f) => player!.seek(f * player!.st.duration));
}
function scrubKey(e: KeyboardEvent) { if (player) onScrubKey(e, player.st.time, player.st.duration, (t) => player!.seek(t)); }
const repeats = [0, 1, 2, 3, 4];

// ---------------------------------------------------------------- 键盘
function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  if (t?.closest?.("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (e.key === "Escape") { s.historyOpen = false; s.scaleMenu = false; s.dispMenu = false; s.sel = null; if (s.at) closeAt(); return; }
  if (e.key === "Tab" && !e.shiftKey && s.sel && !t?.closest?.(".anno-menu")) { e.preventDefault(); document.querySelector<HTMLElement>(".anno-menu button")?.focus({ preventScroll: true }); return; }
  if (listening.value && transcriptRef.value) {
    if (e.code === "Space" && !e.repeat && !t?.closest?.("button")) { e.preventDefault(); if ((pst.value?.idx ?? -1) >= 0) transcriptRef.value.toggle(); }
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
  if (s.sel && !t.closest(".anno-menu")) s.sel = null;
  if (s.at && !t.closest(".mark-pop")) closeAt();
}
// 解析文字：题包里的 **加粗** 转成 <strong>，再整体走 cleanHtml 清洗
function anaHtml(t?: string | null) { return cleanHtml(String(t || "").replace(/\*\*(?=\S)([^*\n]+?)\*\*/g, "<strong>$1</strong>")); }
function goBack() { router.push(back.to); }
// 精读入口（阅读解析）：精读页由另一个任务做，约定命名路由 "intensive"：/intensive/:unitId?resultId=&part=&from=
const hasIntensive = router.hasRoute("intensive");
function openIntensive() {
  const unitId = String((part.value as any)?.originalUnitId || s.data?.attempt.unitId || "");
  if (!hasIntensive || !unitId) return;
  router.push({ name: "intensive", params: { unitId }, query: { resultId: histSelId.value || resultId, ...(part.value?.id ? { part: part.value.id } : {}), from: back.from } });
}
function again() {
  const d = s.data; if (!d) return;
  if (route.query.composition) router.push({ name: "exam", params: { unitId: "c" }, query: { composition: String(route.query.composition), fresh: "1", from: back.from } });
  else router.push({ name: "exam", params: { unitId: d.attempt.unitId }, query: { fresh: "1", ...(route.query.albumId ? { albumId: String(route.query.albumId) } : {}), from: back.from } });
}
function chooseMode(show: boolean) { ctx.showAnswers = show; s.modeAsk = false; try { const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "{}"); localStorage.setItem(VIEW_KEY, JSON.stringify({ ...v, showAnswers: show })); } catch { /* */ } }
const pickMode = ref<boolean>(saved.showAnswers ?? true);
const navList = computed(() => parts.value.map((p, pi) => p.groups.flatMap((g) => navItems(g).flatMap((it) => it.nums.map((n) => ({ n, pi, q: g.questions.find((q) => String(q.qNumber) === n) }))))));
const partDesc = computed(() => htmlText(part.value?.partDescription || part.value?.description || ""));
const aiQ = computed(() => curRow.value?.num || "");
const aiTab = ref<"q" | "sum">("q");
// 在原题视图里查找目标题号对应的 DOM 容器（兼容多选题组如 Q24-25 共享 #q-24 容器）
function findPaperQuestionEl(num: string): HTMLElement | null {
  const paper = document.querySelector<HTMLElement>(".paper-q");
  if (!paper) return null;
  const direct = paper.querySelector<HTMLElement>(`[id="q-${num}"]`)
    || paper.querySelector<HTMLElement>(`[data-jump="${num}"]`)?.closest<HTMLElement>("[id^='q-']");
  if (direct) return direct;
  const row = rows.value.find((x) => x.num === num);
  if (!row) return null;
  for (const q of row.g.questions) {
    const hit = paper.querySelector<HTMLElement>(`[id="q-${q.qNumber}"]`);
    if (hit) return hit;
  }
  const groupEl = paper.querySelector<HTMLElement>(`[id="g-${row.g.id}"]`);
  return groupEl?.querySelector<HTMLElement>(".cq.multi, [id^='q-']") || groupEl || null;
}
// 反向：解析卡片 → 切回「原题」，定位到这道题并闪一下，焦点放到它的题号上（键盘可以接着按 Enter 跳回解析）
function showInPaper(num: string) {
  s.tab = "paper";
  selectQ(num, { toSentence: true, skipPaperScroll: true });
  nextTick(() => {
    const el = findPaperQuestionEl(num);
    if (!el) return;
    const paper = el.closest<HTMLElement>(".paper");
    const paperQ = el.closest<HTMLElement>(".paper-q");
    if (paper && paperQ && paper.clientHeight > 0) {
      const needH = el.getBoundingClientRect().height + 24;
      if (needH > paperQ.clientHeight) {
        paperSplit.value = Math.min(0.8, Math.max(paperSplit.value, needH / paper.clientHeight));
      }
    }
    nextTick(() => {
      reveal(el, { block: "center", behavior: "auto", margin: 8 });
      el.classList.remove("jump-flash"); void el.offsetWidth; el.classList.add("jump-flash");
      window.setTimeout(() => el.classList.remove("jump-flash"), 1700);
      el.querySelector<HTMLElement>("button.qjump")?.focus({ preventScroll: true });
    });
  });
}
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
const paperSplit = ref(0.64);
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
      <button class="exit-btn" :title="back.text" @click="goBack"><Icon name="arrow-l" size="sm" />{{ back.text }}</button>
      <h1 class="serif ellipsis">{{ title }}</h1>
      <span v-if="part" class="tag outline">{{ listening ? "听力" : "阅读" }} · {{ part.label || part.partNum || "Part 1" }}</span>
      <div v-if="s.data" class="score-strip">
        <span v-if="counts.total - counts.un" class="big num">{{ counts.ok }}<small> / {{ counts.total - counts.un }}</small></span><span v-else class="big">未判分</span>
        <span v-if="bandEst != null" class="band-est" :title="BAND_EST_NOTE">{{ bandEstText(bandEst) }}</span>
        <span class="row gap-1 muted-2 time-item"><Icon name="clock" size="sm" />用时 {{ fmtDuration(s.data.attempt.elapsedSeconds) }}</span>
        <span class="row gap-1 ok-c"><i class="dot" />对 {{ counts.ok }}</span>
        <span class="row gap-1 bad-c"><i class="dot" />错 {{ counts.bad }}</span>
        <span v-if="counts.un" class="row gap-1 muted"><i class="dot" />未判分 {{ counts.un }}</span>
      </div>
      <span class="grow" />
      <template v-if="s.data && rvm.supported && rvm.id && (rvm.at || markable)">
        <span v-if="rvm.at" class="rv-marked" :title="`${dateTime(rvm.at)} 标为已复盘`"><Icon name="check" size="sm" />已复盘</span>
        <button v-else class="btn sm rv-mark-btn" :disabled="rvm.busy" title="看完并核对过错题后点一下：这篇不再排进今天的复盘任务" @click="markDone"><Icon name="check" size="sm" />{{ rvm.busy ? "保存中…" : "标为已复盘" }}</button>
      </template>
      <button v-if="s.data && !listening" class="btn sm intensive-btn" :disabled="!hasIntensive" :title="hasIntensive ? '逐句精读这篇文章：译文、生词、长难句' : '精读页还在制作中'" @click="openIntensive"><Icon name="book" size="sm" />精读</button>
      <div class="hist-wrap">
        <button class="btn sm hist-btn" :title="isComp ? `${histPart?.label || `Part ${s.partIdx + 1}`} 练习记录` : '练习记录'" @click="s.historyOpen = !s.historyOpen"><Icon name="history" size="sm" />
          <span class="hist-l"><template v-if="isComp">{{ histPart?.label || `Part ${s.partIdx + 1}` }} 练习记录</template><template v-else-if="historyIdx >= 0">第 {{ attemptNo(historyIdx) }} 次 · {{ dateTime(s.history[historyIdx]?.submittedAt) }}</template><template v-else>练习记录</template></span><span class="hist-s">记录</span><Icon name="chev-d" size="xs" class="hist-chev" /></button>
        <Transition name="pop">
          <div v-if="s.historyOpen" class="pop menu hist-menu">
            <div class="menu-label">{{ isComp ? `${histPart?.label || `Part ${s.partIdx + 1}`} · ${histPart?.title || ""} 单篇记录` : "练习记录" }} · 共 {{ (s as any).historyTotal || s.history.length }} 次</div>
            <button v-for="(h, i) in s.history" :key="h.id" class="menu-item hist-item" :class="{ on: h.id === histSelId }" @click="router.replace({ name: 'review', params: { resultId: h.id }, query: { ...(route.query.albumId ? { albumId: String(route.query.albumId) } : {}), from: back.from } })">
              <span class="hi-n">第 {{ attemptNo(i) }} 次<template v-if="i === 0">（最近）</template></span>
              <span class="muted num">{{ dateTime(h.submittedAt) }} · 用时 {{ fmtDuration(h.elapsedSeconds) }}</span>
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

    <div v-if="todayLeft != null" class="today-band">
      <Icon name="check" size="sm" /><span>这是「今天」计划里的练习</span><span class="grow" />
      <button class="btn sm" @click="goBack">回到今天（{{ todayLeft ? `还剩 ${todayLeft} 项` : "今天的任务都完成了" }}）<Icon name="chev-r" size="xs" /></button>
    </div>
    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 36%; height: 26px" /><div class="skel" style="width: 82%; height: 14px" /><div class="skel" style="width: 74%; height: 14px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="打不开这次解析" :body="s.error"><button class="btn primary" @click="goBack">{{ back.text }}</button></EmptyState>

    <div v-else-if="part" class="rv-body" @mouseup="onPick" @touchend="onTouchEnd" @click="onMarkClick">
      <!-- 左：原文 / 听力原文 -->
      <section class="rv-passage" :class="{ 'ai-open': s.ai }" :style="{ '--left-w': leftW }">
        <div class="rv-tools">
          <button class="toggle" :class="{ on: s.showAnswerSent && ctx.showAnswers }" :disabled="!ctx.showAnswers" @click="s.showAnswerSent = !s.showAnswerSent"><Icon name="target" size="sm" />答案句</button>
          <button class="toggle" :class="{ on: s.zhMode !== 'off' }" :disabled="!hasZh" :title="hasZh ? '' : '暂无翻译'" @click="s.zhMode = s.zhMode === 'off' ? 'sentence' : 'off'"><Icon name="translate" size="sm" />{{ hasZh ? "翻译" : "暂无翻译" }}</button>
          <div v-if="s.zhMode !== 'off' && !listening" class="seg sm"><button :class="{ on: s.zhMode === 'sentence' }" @click="s.zhMode = 'sentence'">按句</button><button :class="{ on: s.zhMode === 'para' }" @click="s.zhMode = 'para'">按段</button></div>
          <button class="toggle" :class="{ on: s.showMyMarks }" @click="s.showMyMarks = !s.showMyMarks"><Icon name="marker" size="sm" />我的标注<span v-if="annotations.length" class="num">{{ annotations.length }}</span></button>
          <span class="grow" />
          <div v-if="parts.length > 1" class="seg sm"><button v-for="(p, i) in parts" :key="p.id" :class="{ on: i === s.partIdx }" @click="switchPart(i)">{{ p.label || `Part ${i + 1}` }}</button></div>
          <span v-else class="tools-hint muted">{{ listening ? "空格 播放/暂停 · ↑↓ 切句" : "点题号定位答案句" }}</span>
        </div>
        <div class="uk-strip study-strip" title="本篇标为「不会」的单词与句子">
          <Icon name="words" size="sm" />
          <span class="ellipsis">本篇生词 <b class="num">{{ ukWords.length }}</b> 个<i class="sep">·</i>难句 <b class="num">{{ hardCount ?? "—" }}</b> 个<span v-if="ukWords.length" class="muted">：{{ ukWords.slice(0, 5).join("、") }}{{ ukWords.length > 5 ? " …" : "" }}</span></span>
          <span class="grow" />
          <span v-if="st.checked && !st.available" class="muted study-off" :title="st.error">句库暂不可用</span>
          <RouterLink v-if="ukWords.length || hardCount" class="link uk-go" :to="reviewLink">去复习<Icon name="chev-r" size="xs" /></RouterLink>
        </div>
        <div v-if="listening && pst" class="rv-player">
          <button class="pp" :aria-label="pst.playing ? '暂停' : '播放'" :disabled="pst.idx < 0" @click="pst.idx >= 0 && (transcriptRef ? transcriptRef.toggle() : player?.toggle())"><Icon :name="pst.playing ? 'pause' : 'play'" size="sm" /></button>
          <span class="num pt">{{ clock(pst.time) }}</span>
          <div class="scrub no-drag" role="slider" aria-label="播放进度" tabindex="0" :aria-valuemin="0" :aria-valuemax="Math.round(pst.duration)" :aria-valuenow="Math.round(pst.time)" :aria-valuetext="`${clock(pst.time)} / ${clock(pst.duration)}`" @pointerdown="scrub" @keydown="scrubKey"><i :style="{ width: (pst.duration ? (pst.time / pst.duration) * 100 : 0) + '%' }" /></div>
          <button v-if="pst.error" class="p-err" :title="`${pst.error}，点一下重试`" @click="player!.retry()"><Icon name="info" size="xs" />加载失败 · 重试</button>
          <span v-else class="num pt muted">{{ clock(pst.duration) }}</span>
          <select class="rate" :value="pst.rate" aria-label="倍速" @change="setRate(Number(($event.target as HTMLSelectElement).value))"><option v-for="r in RATES" :key="r" :value="r">{{ r.toFixed(1) }}x</option></select>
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
            <div v-for="n in examNotes" :id="`en-${n.id}`" :key="n.id" class="en-item"><p class="quote">{{ n.rangeInfo.text }}</p><p>{{ n.noteContent || "（没有写内容）" }}</p></div>
          </div>
        </div>
      </section>
      <div class="rv-split" title="拖动调整宽度" @pointerdown="splitDown" />

      <!-- 中：逐题解析 / 原题 -->
      <section class="rv-q">
        <div class="rv-q-head">
          <div class="seg sm"><button :class="{ on: s.tab === 'cards' }" @click="s.tab = 'cards'">逐题解析</button><button :class="{ on: s.tab === 'paper' }" @click="s.tab = 'paper'">原题</button><button v-if="!listening" class="hard-tab" :class="{ on: s.tab === 'hard' }" @click="s.tab = 'hard'">难句<span v-if="hardList.length" class="num">{{ hardList.length }}</span></button></div>
          <span class="grow" />
          <label v-if="s.tab === 'cards'" class="row gap-2 muted-2 wrong-only">只看错题<button class="switch" :class="{ on: s.wrongOnly }" @click="s.wrongOnly = !s.wrongOnly" /></label>
        </div>
        <div v-if="s.tab === 'cards'" class="cards">
          <div v-for="r in visibleRows" :id="`card-${r.num}`" :key="r.q.id" class="qcard" :class="{ open: s.open === r.num, cur: s.current === r.num, flash: s.flashQ === r.num }">
            <button class="qhead" :aria-expanded="s.open === r.num" @click="selectQ(r.num, { toggle: true, toSentence: true })">
              <span class="qno" :class="verdict(r.q)">{{ r.num }}</span>
              <span class="ans-line grow">
                <span class="muted-2">你的答案</span>
                <b v-if="r.q.userAnswer" :class="{ strike: verdict(r.q) === 'bad' }">{{ ansMain(r.g, r.q, r.q.userAnswer) }}</b><span v-else class="muted no-ans">未作答</span>
                <span v-if="optLabel(r.g, r.q, r.q.userAnswer)" class="opt-t"> {{ optLabel(r.g, r.q, r.q.userAnswer) }}</span>
                <template v-if="ctx.showAnswers && verdict(r.q) === 'bad' && r.q.rightAnswer"><span class="muted"> · 正确答案 </span><b class="right">{{ ansMain(r.g, r.q, firstAnswer(r.q.rightAnswer)) }}</b><span v-if="optLabel(r.g, r.q, firstAnswer(r.q.rightAnswer))" class="opt-t"> {{ optLabel(r.g, r.q, firstAnswer(r.q.rightAnswer)) }}</span></template>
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
                <template v-for="(a, ai) in analyses(r.q)" :key="ai"><div class="k" :class="{ minor: !a.labelsOne && a.labelsTwo }">{{ a.labelsOne || a.labelsTwo || "解析" }}</div><div class="v" v-html="anaHtml(a.content)" /></template>
                <p v-if="!analyses(r.q).length" class="muted">这道题没有文字解析。</p>
                <template v-if="ansSet(r.q).length && !listening">
                  <div class="k">原文定位<template v-if="sentLabel(ansSet(r.q))"> · {{ sentLabel(ansSet(r.q)) }}</template></div>
                  <p class="quote">“{{ sentenceText(ansSet(r.q)) }}”</p>
                </template>
                <div v-if="listening && ansSet(r.q).length" class="ans-play row gap-2">
                  <button class="btn sm" @click="transcriptRef?.playRange(ansSet(r.q), undefined, true)"><Icon name="play" size="xs" />播放答案句<template v-if="ansSet(r.q).length > 1">（{{ ansSet(r.q).length }} 句）</template></button>
                  <template v-if="ansSet(r.q).length > 1 && ansSet(r.q).length <= 12">
                    <span class="muted-2 ans-from">从某句开始：</span>
                    <button v-for="(si, k) in ansSet(r.q)" :key="si" class="chip-btn num" :class="{ hit: si === answerSi(r) }" :title="si === answerSi(r) ? '这一句里有答案' : `第 ${k + 1} 句`" @click="transcriptRef?.playRange(ansSet(r.q), si, true)">{{ k + 1 }}<template v-if="si === answerSi(r)"> · 答案</template></button>
                  </template>
                </div>
              </div>
              <p v-else class="muted hidden-ans">答案已隐藏。在“显示”里打开即可查看答案与解析。</p>
              <div class="memo">
                <div class="row gap-2 memo-head"><Icon name="note" size="sm" /><span>复盘笔记</span><span class="grow" /><span class="memo-st muted">{{ s.notes[r.q.id]?.status }}</span></div>
                <textarea class="textarea" rows="2" placeholder="写下这题错在哪、下次怎么找…" :value="s.notes[r.q.id]?.content || ''" @input="editNote(r.q.id, ($event.target as HTMLTextAreaElement).value)" />
              </div>
              <div class="row gap-2 qfoot"><button class="btn ghost sm" @click="s.ai = true"><Icon name="chat" size="sm" />问 AI 这道题</button><button class="btn ghost sm to-paper" :aria-label="`第 ${r.num} 题，在原题中查看`" @click="showInPaper(r.num)"><Icon name="target" size="sm" />在原题中查看</button></div>
            </div>
          </div>
          <p v-if="hiddenOk" class="collapsed muted"><Icon name="list" size="sm" />另有 {{ hiddenOk }} 题全对，已折叠</p>
        </div>
        <div v-else-if="s.tab === 'hard'" class="hard-list">
          <div v-if="!st.checked" class="hard-empty muted">正在读取句库…</div>
          <div v-else-if="!st.available" class="hard-empty">
            <Icon name="info" />
            <b>句库暂不可用</b>
            <p>{{ st.error || "本地学习接口没有响应" }}。可以先在原文里标「不会」的词；接口恢复后，选中整句点「整句不会」就能加入句库。</p>
          </div>
          <div v-else-if="!hardList.length" class="hard-empty">
            <Icon name="text" />
            <b>本篇还没有难句</b>
            <p>在左边原文里选中一整句，点浮层里的「整句不会」，这句就会加入句库，以后在背单词里做挖空、听写和翻译复习。</p>
          </div>
          <template v-else>
            <p class="hard-head muted">本篇标为「不会」的句子 · {{ hardList.length }} 句 · 点一句跳回原文</p>
            <div v-for="c in hardList" :key="c.id" class="hard-item">
              <button type="button" class="hard-go" :aria-label="`第 ${c.source.sentenceIndex + 1} 句，跳回原文`" @click="jumpSentence(c.source.sentenceIndex)">
                <span class="hard-no num">{{ c.source.sentenceIndex + 1 }}</span>
                <span class="hard-body"><span class="hard-en serif">{{ c.text }}</span><span v-if="c.translation" class="hard-zh">{{ c.translation }}</span>
                  <span v-if="c.words.length" class="hard-words"><span v-for="w in c.words" :key="w.text + w.start" class="tag">{{ w.text }}<template v-if="w.translation"> · {{ w.translation }}</template></span></span></span>
              </button>
              <button type="button" class="btn ghost sm icon hard-del" :aria-label="`把第 ${c.source.sentenceIndex + 1} 句移出句库`" title="移出句库" @click="removeCard(c.id)"><Icon name="x" size="sm" /></button>
            </div>
          </template>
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
                <span v-else-if="ctx.showAnswers" class="right-ans">{{ ansMain(curRow.g, curRow.q, firstAnswer(curRow.q.rightAnswer)) }} {{ optLabel(curRow.g, curRow.q, firstAnswer(curRow.q.rightAnswer)) }}</span>
                <span v-else class="muted">已隐藏</span></div>
              <div v-if="ctx.showAnswers" class="ana"><template v-for="(a, ai) in analyses(curRow.q)" :key="ai"><div class="k" :class="{ minor: !a.labelsOne && a.labelsTwo }">{{ a.labelsOne || a.labelsTwo || "解析" }}</div><div class="v" v-html="anaHtml(a.content)" /></template></div>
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
          <!-- 整套（3–4 个 Part、40 题）一行放不下：和做题页一样，只展开当前 Part，其余收成「Part 2 对 8/13」，点一下切过去 -->
          <template v-if="pi === s.partIdx || navList.length === 1">
            <span class="pt">{{ parts[pi].label || `Part ${pi + 1}` }}</span>
            <button v-for="it in list" :key="it.n" class="qb num" :class="[it.q ? verdict(it.q) : '', { cur: s.current === it.n, flg: ctx.bookmarks[it.n] }]" @click="selectQ(it.n, { toSentence: true })">{{ it.n }}<i v-if="s.showReviewNotes && it.q && hasNote(it.q.id)" class="note-dot" /></button>
          </template>
          <button v-else class="part-pill" :title="`切到 ${parts[pi].label || `Part ${pi + 1}`}`" @click="switchPart(pi)"><b>{{ parts[pi].label || `Part ${pi + 1}` }}</b><span class="num">对 {{ list.filter((it) => it.q && verdict(it.q) === "ok").length }} / {{ list.length }}</span></button>
        </template>
      </div>
      <div class="right">
        <span class="muted nav-sum">{{ partDesc ? "" : "" }}</span>
        <button class="btn" @click="goBack"><Icon name="arrow-l" size="sm" />{{ back.text }}</button>
        <button class="btn primary" @click="again"><Icon name="refresh" size="sm" />再做一次</button>
      </div>
    </footer>

    <AnnoMenu v-if="s.sel" :sel="s.sel" :on="flags" :tools="!!s.sel.info" :sent-avail="st.available" :sent-hint="st.checked && !st.available ? `句库暂不可用：${st.error || '学习接口没有响应'}` : ''"
      @hl="doHl" @ul="doLine('underline')" @wavy="doLine('wavy')" @note="doNote" @clear="doClear" @lookup="doLookup" @word="toggleUnknown" @sentence="toggleSentence" @close="s.sel = null" />
    <MarkPop v-if="s.at && atMarks.length" :key="s.at.ids.join() + (s.newNote ? 'n' : '') + s.at.x" :x="s.at.x" :y="s.at.y" :top="s.at.top" :bottom="s.at.bottom" :marks="atMarks" :note-only="s.at.noteOnly" :show-jump-notes="examNotes.length > 0" @remove="removeMark" @note="setNote" @jump-notes="jumpToExamNotes" @close="closeAt" />
    <LookupPop v-if="s.lookup" :word="s.lookup.word" :x="s.lookup.x" :y="s.lookup.y" :source="{ title, unitId: s.data?.attempt.unitId }" @close="s.lookup = null" />
    <Modal v-if="s.modeAsk && s.data" title="进入解析" subtitle="进入后可以随时在右上角“显示”里切换。" :width="480" @close="chooseMode(pickMode)">
      <div class="ts-cards">
        <button class="ts-card" :class="{ on: !pickMode }" @click="pickMode = false"><span class="ts-ic"><Icon name="eye-off" /></span><b>不显示答案</b><span>隐藏答案与答案句，先自己复查</span></button>
        <button class="ts-card" :class="{ on: pickMode }" @click="pickMode = true"><span class="ts-ic"><Icon name="eye" /></span><b>显示答案</b><span>显示答案、答案句与解析</span></button>
      </div>
      <p class="mode-score"><template v-if="counts.total - counts.un"><b class="serif num">{{ counts.ok }}</b> / {{ counts.total - counts.un }} 题正确</template><template v-else>这一篇暂无标准答案</template><template v-if="counts.un"> · {{ counts.un }} 题未判分</template><template v-if="bandEst != null"> · {{ bandEstText(bandEst) }}</template> · 用时 {{ fmtDuration(s.data.attempt.elapsedSeconds) }}</p>
      <p v-if="bandEst != null" class="mode-note muted">{{ BAND_EST_NOTE }}</p>
      <template #footer><button class="btn primary" @click="chooseMode(pickMode)">进入解析<Icon name="chev-r" size="sm" /></button></template>
    </Modal>
  </div>
</template>

<style scoped>
.rv-marked { display: inline-flex; align-items: center; gap: 5px; flex: none; font-size: var(--fs-12); color: var(--c-correct-text); white-space: nowrap; padding: 0 4px; }
.rv-mark-btn { flex: none; white-space: nowrap; }
</style>
