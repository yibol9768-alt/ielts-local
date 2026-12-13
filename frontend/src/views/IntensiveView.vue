<script lang="ts">
import type { AnnoType, HlColor } from "@/intensive/study";

export interface IntensiveExportRole {
  role: string;
  label: string;
  text: string;
}

export interface IntensiveExportAnno {
  ord: number;
  type: AnnoType;
  color?: HlColor | null;
  text: string;
  note?: string | null;
}

export interface IntensiveExportSentence {
  si: number;
  ord: number;
  text: string;
  zh?: string;
  isHard?: boolean;
  breakdown?: IntensiveExportRole[];
  annotations?: IntensiveExportAnno[];
}

export interface IntensiveExportPara {
  label?: string;
  sents: IntensiveExportSentence[];
  paraZh?: string;
}

export interface IntensiveExportWord {
  word: string;
  phonetic?: string;
  pos?: string;
  zh?: string;
  firstOrd?: number;
  context?: string;
}

export interface IntensiveExportHardSentence {
  ord: number;
  text: string;
  translation?: string | null;
  words?: { text: string; translation?: string | null }[];
  breakdown?: IntensiveExportRole[];
}

export interface IntensiveExportInput {
  title: string;
  subtitle?: string;
  partLabel?: string;
  exportedAt?: string;
  paras: IntensiveExportPara[];
  annotations: IntensiveExportAnno[];
  unknownWords: IntensiveExportWord[];
  hardSentences: IntensiveExportHardSentence[];
}

const EXPORT_COLOR_LABELS: Record<HlColor, string> = {
  yellow: "黄色高亮",
  pink: "陶土粉高亮",
  green: "苔绿高亮",
  blue: "雾蓝高亮"
};

export function formatExportAnnoTag(type: AnnoType, color?: HlColor | null): string {
  if (type === "highlight") return EXPORT_COLOR_LABELS[color || "yellow"] || "黄色高亮";
  if (type === "underline") return "下划线";
  if (type === "wavy") return "波浪线";
  return "批注";
}

export function sanitizeExportFilename(title: string): string {
  const clean = String(title || "")
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return `${clean || "ielts-intensive"}-精读学习单.md`;
}

function escapeMdCell(t?: string | null): string {
  return String(t || "").replace(/\|/g, "\\|").replace(/\r?\n+/g, " ").trim() || "—";
}

export function buildIntensiveMarkdown(input: IntensiveExportInput): string {
  const lines: string[] = [];
  const totalSents = input.paras.reduce((acc, p) => acc + p.sents.length, 0);
  const exportedAt = input.exportedAt || new Date().toISOString().slice(0, 10);

  lines.push(`# ${input.title || "雅思精读学习单"}`);
  lines.push("");
  if (input.subtitle?.trim()) {
    lines.push(`> ${input.subtitle.trim()}`);
    lines.push("");
  }
  lines.push(
    `- **出处**：精读 · ${input.partLabel || "阅读"}`,
    `- **导出日期**：${exportedAt}`,
    `- **学习统计**：共 ${totalSents} 句 · 标记「不会」单词 ${input.unknownWords.length} 个 · 难句库 ${input.hardSentences.length} 句 · 高亮与批注 ${input.annotations.length} 条`
  );
  lines.push("");

  lines.push("## 一、逐段精读与核心难句拆解");
  lines.push("");
  if (!input.paras.length) {
    lines.push("（暂无原文段落）");
    lines.push("");
  } else {
    input.paras.forEach((p, pi) => {
      lines.push(`### ${p.label ? `段落 ${p.label}` : `第 ${pi + 1} 段`}`);
      lines.push("");
      for (const sent of p.sents) {
        const hardMark = sent.isHard ? " `★ 难句`" : "";
        lines.push(`**[S${sent.ord}]**${hardMark} ${sent.text}`);
        if (sent.zh?.trim()) {
          lines.push(`- 译文：${sent.zh.trim()}`);
        }
        if (sent.breakdown?.length) {
          const parts = sent.breakdown.map((b) => `\`${b.label}\` ${b.text}`).join(" · ");
          lines.push(`- 结构拆解：${parts}`);
        }
        if (sent.annotations?.length) {
          for (const an of sent.annotations) {
            const tag = formatExportAnnoTag(an.type, an.color);
            const notePart = an.note?.trim() ? ` — 批注：${an.note.trim()}` : "";
            lines.push(`- [${tag}] “${an.text}”${notePart}`);
          }
        }
        lines.push("");
      }
      if (p.paraZh?.trim()) {
        lines.push(`> **整段译文**：${p.paraZh.trim()}`);
        lines.push("");
      }
    });
  }

  lines.push("## 二、四色高亮与批注清单");
  lines.push("");
  if (!input.annotations.length) {
    lines.push("（本篇暂无高亮、下划线或批注）");
    lines.push("");
  } else {
    for (const an of input.annotations) {
      const tag = formatExportAnnoTag(an.type, an.color);
      const notePart = an.note?.trim() ? `\n  - 批注：${an.note.trim()}` : "";
      lines.push(`- **[第 ${an.ord} 句 · ${tag}]** “${an.text}”${notePart}`);
    }
    lines.push("");
  }

  lines.push("## 三、「不会」单词清单");
  lines.push("");
  if (!input.unknownWords.length) {
    lines.push("（本篇暂未标记「不会」的单词或短语）");
    lines.push("");
  } else {
    lines.push("| 单词 / 短语 | 音标 | 词性与释义 | 出处 |");
    lines.push("| --- | --- | --- | --- |");
    for (const w of input.unknownWords) {
      const meaning = [w.pos, w.zh].filter(Boolean).join(" ") || "词书未收录";
      const loc = w.firstOrd ? `第 ${w.firstOrd} 句` : "—";
      lines.push(`| **${escapeMdCell(w.word)}** | ${escapeMdCell(w.phonetic)} | ${escapeMdCell(meaning)} | ${loc} |`);
    }
    lines.push("");
  }

  lines.push("## 四、难句库清单");
  lines.push("");
  if (!input.hardSentences.length) {
    lines.push("（本篇暂未加入句库的难句）");
    lines.push("");
  } else {
    input.hardSentences.forEach((h, idx) => {
      lines.push(`${idx + 1}. **[第 ${h.ord} 句]** ${h.text}`);
      if (h.translation?.trim()) lines.push(`   - 译文：${h.translation.trim()}`);
      if (h.breakdown?.length) {
        const parts = h.breakdown.map((b) => `\`${b.label}\` ${b.text}`).join(" · ");
        lines.push(`   - 结构拆解：${parts}`);
      }
      if (h.words?.length) {
        const ws = h.words.map((w) => (w.translation ? `${w.text}（${w.translation}）` : w.text)).join("、");
        lines.push(`   - 句中生词：${ws}`);
      }
      lines.push("");
    });
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
</script>

<script setup lang="ts">
// 精读：/intensive/:unitId?part=&resultId=&from=&si=
// 左：原文逐句排版（句号、可点、标注、搜索、译文三种显示）；右：句子 / 词汇 / 难句 / 题目；底：进度与快捷键。
// 内容：卷面（原文与题目定位）、逐句译文、作答解析（可选）、词书。
// 学习数据：本地学习接口（docs/ARTICLE-STUDY-API.md，intensive/study.ts）——单词「不会」进单词本，整句「不会」进句库，四色高亮/下划线/波浪线/批注。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api } from "@/lib/api";
import { parseArticle, sentenceSet } from "@/lib/article";
import { typeLabel } from "@/lib/format";
import { prefs, TEXT_SCALES } from "@/lib/prefs";
import { toast } from "@/lib/overlay";
import type { Exam, Group, Part, Question, ReviewData } from "@/lib/types";
import { loadVocab, lookupWord, vs, type Entry } from "@/lib/vocab/store";
import { speak } from "@/lib/vocab/speech";
import { addUnknown, removeUnknown, unknownWordsLink } from "@/exam/unknown";
import { backTarget } from "@/exam/back";
import { answerText } from "@/exam/ctx";
import { alignZh, findAll, pieces, pointInSentence, tokenize, vocabPhrase, type Span, type Tok } from "@/intensive/text";
import { analyze, ROLE_NAME, type Role } from "@/intensive/grammar";
import { addAnno, addSentence, annosIn, cardOf, loadArticle, removeAnnos, removeSentence, st, StudyUnavailable, unmarkWord, updateNote } from "@/intensive/study";
import AnnoPop from "@/intensive/AnnoPop.vue";
import "@/styles/intensive.css";

const route = useRoute();
const router = useRouter();
const unitId = computed(() => String(route.params.unitId || ""));
const VIEW_KEY = "trainer.intensive.view.v1";
const saved = (() => { try { return JSON.parse(localStorage.getItem(VIEW_KEY) || "{}"); } catch { return {}; } })();

interface Sent { si: number; ord: number; pi: number; text: string; toks: Tok[] }
interface Para { label?: string; sents: Sent[] }
const s = reactive({
  loading: true, error: "", part: null as Part | null, title: "", channel: "reading",
  paras: [] as Para[], zh: {} as Record<number, string>, paraZh: {} as Record<number, string>, zhKind: "none" as "sentence" | "para" | "none",
  results: {} as Record<string, { state: string | null; userAnswer: string; rightAnswer: string | null }>,
  cur: -1, zhFold: -1, qHit: [] as number[], qCur: "",
  zhView: (saved.zhView || "hover") as "all" | "hover" | "off", showMarks: saved.showMarks ?? true, tab: (saved.tab || "sent") as "sent" | "vocab" | "hard" | "q",
  vocabFilter: "all" as "all" | "todo" | "done", flash: "", q: "", findIdx: 0, busy: false, exportMenu: false
});
watch(() => [s.zhView, s.showMarks, s.tab], () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify({ zhView: s.zhView, showMarks: s.showMarks, tab: s.tab })); } catch { /* */ } });

const sents = computed(() => s.paras.flatMap((p) => p.sents));
const bySi = computed(() => new Map(sents.value.map((x) => [x.si, x])));
const cur = computed(() => bySi.value.get(s.cur) || null);
const POS_KEY = computed(() => `trainer.intensive.pos.v1:${unitId.value}`);

// ---------------------------------------------------------------- 载入
async function load() {
  s.loading = true; s.error = ""; s.part = null; s.paras = []; s.zh = {}; s.paraZh = {}; s.results = {};
  try {
    const ex = await api.get<Exam>(`/practice/v1/units/${unitId.value}/exam`);
    const want = route.query.part ? String(route.query.part) : "";
    const part = ex?.parts?.find((p) => p.id === want) || ex?.parts?.[0];
    if (!part) throw new Error("没有找到这篇文章");
    s.channel = String(ex.channel || part.channel || "reading");
    const art = parseArticle(part);
    if (!art) throw new Error(s.channel === "listening" ? "这段听力没有原文" : "这篇文章没有可逐句排版的原文");
    s.part = part; s.title = String(part.title || art.title || ex.title || "").trim();
    let ord = 0;
    s.paras = art.paragraphs.map((p, pi) => ({ label: p.label, sents: p.sentences.filter((x) => x.index >= 0 && x.text.trim()).map((x) => ({ si: x.index, ord: ++ord, pi, text: x.text, toks: tokenize(x.text) })) })).filter((p) => p.sents.length);
    await Promise.all([loadZh(part.id), loadResult(), loadVocab().catch(() => null), loadArticle(unitId.value, part.id)]);
    const fromQ = route.query.si != null ? Number(route.query.si) : NaN;
    let last = NaN; try { last = Number(localStorage.getItem(POS_KEY.value)); } catch { /* */ }
    s.cur = bySi.value.has(fromQ) ? fromQ : bySi.value.has(last) ? last : sents.value[0]?.si ?? -1;
  } catch (e: any) { s.error = e?.message || "精读页加载失败"; }
  finally { s.loading = false; }
  await nextTick(); scrollToSi(s.cur, "center", false);
}
async function loadZh(partId: string) {
  try {
    const t = await api.get<{ translations?: { sentenceIndex: number; paragraphIndex?: number; zhText: string }[] } | null>(`/practice/v1/parts/${partId}/sentence-translations`, { locale: "zh-CN" });
    const r = alignZh(sents.value.map((x) => x.si), t?.translations || []);
    s.zhKind = r.kind;
    if (r.kind === "sentence") s.zh = r.zh; else if (r.kind === "para") s.paraZh = r.paraZh;
  } catch { s.zhKind = "none"; }
}
async function loadResult() {
  const rid = route.query.resultId ? String(route.query.resultId) : "";
  if (!rid) return;
  try {
    const d = await api.get<ReviewData>(`/practice/v1/results/${rid}/review`);
    for (const p of d?.parts || []) for (const g of p.groups) for (const q of g.questions) s.results[q.id] = { state: q.state ?? null, userAnswer: q.userAnswer ?? "", rightAnswer: q.rightAnswer ?? null };
  } catch { /* 没有作答记录也能精读 */ }
}
onMounted(() => { load(); window.addEventListener("keydown", onKey); document.addEventListener("mousedown", onDocDown); });
onBeforeUnmount(() => { window.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDocDown); saveDraftNote(); });
watch(unitId, (n, o) => { if (n && n !== o) load(); });
// 触屏（没有悬停）：「悬停显示」改叫「点按显示」，点句子显示译文、再点收起（见 onTextUp）
const TOUCH = typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
watch(() => s.cur, () => { s.zhFold = -1; });
watch(() => s.cur, (v) => { if (v >= 0) try { localStorage.setItem(POS_KEY.value, String(v)); } catch { /* */ } });

// ---------------------------------------------------------------- 返回
const fromReview = computed(() => { try { const b = (window.history.state as any)?.back; return typeof b === "string" && b.startsWith("/review/"); } catch { return false; } });
const back = computed(() => backTarget(route, "library"));
const backText = computed(() => (fromReview.value ? "返回解析" : back.value.text));
function goBack() { if (fromReview.value) router.back(); else router.push(back.value.to); }
function practice() { router.push({ name: "exam", params: { unitId: unitId.value }, query: { from: back.value.from } }); }

// ---------------------------------------------------------------- 生词（词书）与本篇「不会」的词
const posOf = (w: string) => { const e = lookupWord(w); return e ? [...(e.partOfSpeech || []), ...e.senses.map((x) => x.partOfSpeech)] : null; };
const STOP = new Set("the and for are but not you all any can had her was one our out has his how its may new now old see two way who did get let put say she too use this that with from have they will been were what when your than then them some more also into only over such most much many very just made like each other which their there these those about would could should after before being while where because through".split(" "));
/** 生词：词书里查得到、且不是最常见的那一档（柯林斯 5 星且牛津 3000）的词 */
function hard(e: Entry | null, low: string) { return !!e && !STOP.has(low) && low.length >= 3 && !(e.collinsStars === 5 && e.oxford3000); }
const vocabHits = computed(() => {
  void vs.stamp;
  const m = new Map<string, { e: Entry; first: number; n: number; form: string }>();
  for (const x of sents.value) for (const t of x.toks) {
    const e = lookupWord(t.t); if (!hard(e, t.low)) continue;
    const h = m.get(e!.id); if (h) h.n++; else m.set(e!.id, { e: e!, first: x.si, n: 1, form: t.t });
  }
  return [...m.values()];
});
const sentHits = (x: Sent) => { void vs.stamp; const seen = new Set<string>(); const out: { e: Entry; form: string }[] = []; for (const t of x.toks) { const e = lookupWord(t.t); if (hard(e, t.low) && !seen.has(e!.id)) { seen.add(e!.id); out.push({ e: e!, form: t.t }); } } return out; };
// 本篇「不会」的词 = 学习接口里本篇的单词标记 + 解析页旧方式加入单词本、出处是这篇的词（两边都算，避免解析页标过的在这里看不到）
const ukList = computed(() => {
  const out = st.words.map((w) => ({ key: w.wordId, word: w.text, low: w.text.toLowerCase(), article: true }));
  const have = new Set(out.map((x) => x.key));
  for (const [k, sr] of Object.entries(vs.stars)) if (sr.source?.unitId === unitId.value && !have.has(k)) out.push({ key: k, word: sr.word, low: sr.word.toLowerCase(), article: false });
  return out;
});
const ukIds = computed(() => new Set(ukList.value.map((x) => x.key)));
const ukWords = computed(() => new Set(ukList.value.map((x) => x.low)));
const idOf = (word: string) => (word.includes(" ") ? null : lookupWord(word)?.id) || `w:${word.toLowerCase()}`;
function isUkWord(word: string) { return ukIds.value.has(idOf(word)) || ukWords.value.has(word.toLowerCase()); }
const ukCount = computed(() => ukList.value.length);
const hardCount = computed(() => st.sentences.length);
const reviewLink = computed(() => unknownWordsLink(ukList.value.map((x) => x.low), unitId.value));

function studyError(e: unknown, what: string) {
  if (e instanceof StudyUnavailable) toast(`${what}没保存：${e.message}`, "error");
  else toast(`${what}没保存上：${(e as any)?.message || e}`, "error");
}
// 单词「不会」：与做题页、解析页同一条路（exam/unknown.ts）——进单词本（来源带文章标题、id 和原句），学习接口可用时另记一条本篇生词
async function toggleWord(word: string, si?: number) {
  if (s.busy) return; s.busy = true;
  try {
    if (isUkWord(word)) {
      const id = idOf(word);
      const hit = ukList.value.find((x) => x.key === id || x.low === word.toLowerCase());
      const w = hit?.word || word;
      if (hit?.article && !st.words.some((x) => x.text.toLowerCase() === w.toLowerCase())) await unmarkWord(hit.key);
      await removeUnknown(w, unitId.value); // 只移出出处是这篇的生词本条目；本篇生词标记一并取消
      toast(`已取消“不会”：${w}`, "ok");
    } else {
      const x = si != null ? bySi.value.get(si) : sents.value.find((y) => findAll(y.text, word, true).length);
      const r = await addUnknown(word, { title: s.title, unitId: unitId.value, text: x?.text });
      if (st.available && !st.words.some((w) => w.text.toLowerCase() === word.toLowerCase())) toast(`已加入单词本：${word}（本篇生词没记上，学习接口暂不可用）`, "info");
      else toast(r === "added" ? `已加入单词本：${word}` : `已在单词本里：${word}（已记为本篇生词）`, "ok");
    }
  } catch (e) { studyError(e, "单词"); }
  finally { s.busy = false; }
}
function cardWords(x: Sent) {
  return x.toks.flatMap((t) => { const e = lookupWord(t.t); return isUkWord(t.t) || hard(e, t.low) ? [{ text: t.t, translation: e?.senses[0]?.zh || null, wordId: e?.id || null, start: t.s, end: t.e }] : []; });
}
async function toggleSentences(list: Sent[]) {
  if (s.busy) return; s.busy = true;
  const allIn = list.every((x) => cardOf(x.si));
  try {
    for (const x of list) {
      const c = cardOf(x.si);
      if (allIn) { if (c) await removeSentence(c.id); }
      else if (!c) await addSentence(x.si, x.text, s.zh[x.si] || null, cardWords(x));
    }
    const one = list.length === 1 ? `第 ${list[0].ord} 句` : `${list.length} 句`;
    toast(allIn ? `已从句库移出${one}` : `已把${one}加入句库`, "ok");
  } catch (e) { studyError(e, "句库"); }
  finally { s.busy = false; }
}

// ---------------------------------------------------------------- 题目
interface QRow { q: Question; g: Group; num: string; set: number[] }
const qGroups = computed(() => (s.part?.groups || []).map((g) => ({
  g, type: typeLabel({ type: g.type, subtype: g.questionSubtype }, "reading"),
  rows: g.questions.map((q) => ({ q, g, num: String(q.qNumber), set: sentenceSet(q.sentenceIndex).filter((i) => bySi.value.has(i)) }) as QRow)
})));
const qTotal = computed(() => qGroups.value.reduce((n, g) => n + g.rows.length, 0));
const qBySi = computed(() => { const m = new Map<number, QRow[]>(); for (const gg of qGroups.value) for (const r of gg.rows) for (const i of r.set) (m.get(i) || m.set(i, []).get(i)!).push(r); return m; });
const verdict = (q: Question) => { const r = s.results[q.id]; return !r ? "" : r.state == null ? "un" : r.state === "1" ? "ok" : "bad"; };
const qType = (r: QRow) => typeLabel({ type: r.g.type, subtype: r.g.questionSubtype }, "reading");
function stemOf(r: QRow) { const t = String(r.q.question || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); return t || (r.g.type === "matching" ? "匹配题" : "（题干在题组说明里）"); }
function goQuestion(r: QRow) {
  s.qCur = r.num; s.qHit = r.set;
  if (r.set.length) setCur(r.set[0], "center"); else toast(`第 ${r.num} 题没有原文定位`, "info");
}

// ---------------------------------------------------------------- 选句、滚动、键盘
const scroller = ref<HTMLElement | null>(null);
function scrollToSi(si: number, block: "center" | "nearest" = "nearest", smooth = true) {
  const box = scroller.value; const el = box?.querySelector<HTMLElement>(`.ir-s[data-si="${si}"]`); if (!box || !el) return;
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (block === "nearest" && r.top >= b.top + 40 && r.bottom <= b.bottom - 40) return;
  box.scrollTo({ top: box.scrollTop + r.top - b.top - (block === "center" ? (b.height - r.height) / 2 : 60), behavior: smooth ? "smooth" : "auto" });
}
function setCur(si: number, block: "center" | "nearest" = "nearest") { if (!bySi.value.has(si)) return; s.cur = si; if (!s.qHit.includes(si)) { s.qHit = []; s.qCur = ""; } nextTick(() => scrollToSi(si, block)); }
function step(d: number) { const l = sents.value; const i = l.findIndex((x) => x.si === s.cur); const n = l[Math.max(0, Math.min(l.length - 1, i + d))]; if (n) setCur(n.si); }
function page(d: number) {
  const box = scroller.value; if (!box) return;
  box.scrollBy({ top: d * box.clientHeight * 0.85, behavior: "smooth" });
  setTimeout(() => { const b = box.getBoundingClientRect(); const first = [...box.querySelectorAll<HTMLElement>(".ir-s")].find((e) => e.getBoundingClientRect().top >= b.top + 8); if (first) s.cur = Number(first.dataset.si); }, 360);
}
const searchInput = ref<HTMLInputElement | null>(null);
function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  if (e.key === "Escape") { if (s.exportMenu) { s.exportMenu = false; return; } if (pop.value || notePop.value) { pop.value = null; closeNote(); return; } if (s.q) { s.q = ""; return; } }
  if (t?.closest?.("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") { e.preventDefault(); searchInput.value?.focus(); }
    return;
  }
  if (e.key === "j" || e.key === "J") { e.preventDefault(); step(1); }
  else if (e.key === "k" || e.key === "K") { e.preventDefault(); step(-1); }
  else if (e.code === "Space" && !t?.closest?.("button")) { e.preventDefault(); page(e.shiftKey ? -1 : 1); }
  else if (e.key === "/") { e.preventDefault(); searchInput.value?.focus(); }
}

// ---------------------------------------------------------------- 搜索本文
const hits = computed(() => { const q = s.q.trim(); if (q.length < 2) return [] as { si: number; s: number; e: number }[]; return sents.value.flatMap((x) => findAll(x.text, q).map(([a, b]) => ({ si: x.si, s: a, e: b }))); });
watch(() => s.q, () => { s.findIdx = 0; if (hits.value[0]) setCur(hits.value[0].si, "center"); });
function findStep(d: number) { const n = hits.value.length; if (!n) return; s.findIdx = (s.findIdx + d + n) % n; setCur(hits.value[s.findIdx].si, "center"); }

// ---------------------------------------------------------------- 句子渲染：标注 + 不会的词 + 搜索命中
const ANNO_CLS: Record<AnnoType, string> = { highlight: "ir-hl", underline: "ir-ul", wavy: "ir-wv", note: "ir-nt" };
function spansOf(x: Sent): Span[] {
  const out: Span[] = [];
  if (s.showMarks) {
    for (const a of st.annotations) if (a.sentenceIndex === x.si) out.push({ s: a.range.start, e: a.range.end, cls: a.type === "highlight" ? `ir-hl ir-hl-${a.color || "yellow"}` : ANNO_CLS[a.type], id: a.id });
    for (const t of x.toks) if (isUkWord(t.t)) out.push({ s: t.s, e: t.e, cls: "ir-uk", word: t.t });
    for (const w of ukList.value) if (w.low.includes(" ")) for (const [a, b] of findAll(x.text, w.low, true)) out.push({ s: a, e: b, cls: "ir-uk", word: x.text.slice(a, b) });
  }
  hits.value.forEach((h, i) => { if (h.si === x.si) out.push({ s: h.s, e: h.e, cls: i === s.findIdx ? "ir-find cur" : "ir-find" }); });
  if (s.flash) for (const t of x.toks) if (lookupWord(t.t)?.id === s.flash) out.push({ s: t.s, e: t.e, cls: "ir-flash" });
  return out;
}
const notesOf = (si: number) => st.annotations.filter((a) => a.sentenceIndex === si && a.type === "note");
const markCount = computed(() => st.annotations.filter((a) => a.sentenceIndex != null).length + ukCount.value);

// ---------------------------------------------------------------- 选区浮层
interface Rng { si: number; s: number; e: number; text: string }
const pop = ref<null | { x: number; y: number; below: boolean; ranges: Rng[]; phrase: string | null; sents: Sent[]; sentFocus: boolean }>(null);
function trimRange(x: Sent, a: number, b: number): Rng | null {
  while (a < b && /\s/.test(x.text[a])) a++; while (b > a && /\s/.test(x.text[b - 1])) b--;
  // 选到半个词时补全到整词（标注和查词都以词为单位）
  const L = /[A-Za-z0-9'’-]/;
  if (b > a) { while (a > 0 && L.test(x.text[a - 1]) && L.test(x.text[a])) a--; while (b < x.text.length && L.test(x.text[b]) && L.test(x.text[b - 1])) b++; }
  return b > a ? { si: x.si, s: a, e: b, text: x.text.slice(a, b) } : null;
}
function onTextUp(e: MouseEvent) {
  setTimeout(() => {
    const sel = window.getSelection();
    const tgt = e.target as HTMLElement;
    if (!sel || sel.isCollapsed) {
      const stEl = tgt.closest?.(".ir-st") as HTMLElement | null; const si = stEl ? Number(stEl.dataset.si) : NaN; const x = bySi.value.get(si);
      const piece = tgt.closest?.("[data-mid], [data-w]") as HTMLElement | null;
      if (x && piece && s.showMarks) {
        // 点已标注的地方：打开同一个浮层，按钮显示“已开”，再点即取消
        const r = pointInSentence(piece.firstChild || piece, 0);
        const ids = (piece.dataset.mid || "").split(" ").filter(Boolean);
        const a = st.annotations.find((k) => ids.includes(k.id));
        const w = piece.dataset.w || "";
        const tok = x.toks.find((t) => r && t.s <= r.o && t.e > r.o);
        const rng = w && tok ? { si, s: tok.s, e: tok.e, text: tok.t } : a ? { si, s: a.range.start, e: a.range.end, text: x.text.slice(a.range.start, a.range.end) } : tok ? { si, s: tok.s, e: tok.e, text: tok.t } : null;
        if (rng) { openPop(piece.getBoundingClientRect(), [rng], w || vocabPhrase(rng.text), [x], false); setCur(si); return; }
      }
      const rowEl = x ? null : (tgt.closest?.(".ir-s") as HTMLElement | null);
      const hit = x ? si : rowEl ? Number(rowEl.dataset.si) : NaN;
      // 触屏没有悬停：「点按显示」模式下点一句显示它的译文，再点同一句收起
      if (TOUCH && s.zhView === "hover" && hit === s.cur) { s.zhFold = s.zhFold === hit ? -1 : hit; return; }
      if (!Number.isNaN(hit)) setCur(hit);
      return;
    }
    const range = sel.getRangeAt(0);
    const a = pointInSentence(range.startContainer, range.startOffset), b = pointInSentence(range.endContainer, range.endOffset);
    if (!a && !b) return;
    const list = sents.value; const ia = a ? list.findIndex((x) => x.si === a.si) : 0, ib = b ? list.findIndex((x) => x.si === b.si) : list.length - 1;
    const ranges: Rng[] = []; const ss: Sent[] = [];
    for (let i = Math.max(0, ia); i <= ib && i < list.length; i++) {
      const x = list[i]; const r = trimRange(x, i === ia && a ? a.o : 0, i === ib && b ? b.o : x.text.length);
      if (r) { ranges.push(r); ss.push(x); }
    }
    if (!ranges.length) return;
    const phrase = ranges.length === 1 ? vocabPhrase(ranges[0].text) : null;
    const cover = ranges.length === 1 ? ranges[0].text.replace(/\W/g, "").length / Math.max(1, ss[0].text.replace(/\W/g, "").length) : 1;
    openPop(range.getBoundingClientRect(), ranges, phrase, ss, !phrase || cover >= 0.6);
  }, 0);
}
function onTextTouchEnd() {
  window.setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const a = pointInSentence(range.startContainer, range.startOffset), b = pointInSentence(range.endContainer, range.endOffset);
    if (!a && !b) return;
    const list = sents.value; const ia = a ? list.findIndex((x) => x.si === a.si) : 0, ib = b ? list.findIndex((x) => x.si === b.si) : list.length - 1;
    const ranges: Rng[] = []; const ss: Sent[] = [];
    for (let i = Math.max(0, ia); i <= ib && i < list.length; i++) {
      const x = list[i]; const r = trimRange(x, i === ia && a ? a.o : 0, i === ib && b ? b.o : x.text.length);
      if (r) { ranges.push(r); ss.push(x); }
    }
    if (!ranges.length) return;
    const phrase = ranges.length === 1 ? vocabPhrase(ranges[0].text) : null;
    const cover = ranges.length === 1 ? ranges[0].text.replace(/\W/g, "").length / Math.max(1, ss[0].text.replace(/\W/g, "").length) : 1;
    openPop(range.getBoundingClientRect(), ranges, phrase, ss, !phrase || cover >= 0.6);
  }, 60);
}
function openPop(r: DOMRect, ranges: Rng[], phrase: string | null, ss: Sent[], sentFocus: boolean) {
  const below = r.top < 300;
  pop.value = { x: r.left + r.width / 2, y: below ? r.bottom : r.top, below, ranges, phrase, sents: ss, sentFocus };
  closeNote();
}
const popOn = computed(() => {
  const p = pop.value; if (!p) return { hl: null, ul: false, wavy: false, note: false, any: false };
  const all = p.ranges.flatMap((r) => annosIn(r.si, r.s, r.e));
  const hl = all.find((m) => m.type === "highlight");
  return { hl: (hl ? hl.color || "yellow" : null) as HlColor | null, ul: all.some((m) => m.type === "underline"), wavy: all.some((m) => m.type === "wavy"), note: all.some((m) => m.type === "note"), any: all.length > 0 };
});
const popEntry = computed(() => (pop.value?.phrase && !pop.value.phrase.includes(" ") ? lookupWord(pop.value.phrase) : null));
function closeSel() { pop.value = null; window.getSelection()?.removeAllRanges(); }
async function toggleKind(type: AnnoType, color?: HlColor) {
  const p = pop.value; if (!p || s.busy) return;
  closeSel(); s.busy = true;
  try {
    const existing = p.ranges.flatMap((r) => annosIn(r.si, r.s, r.e, type));
    const sameColor = type !== "highlight" || existing.every((m) => (m.color || "yellow") === color);
    if (existing.length) await removeAnnos(existing.map((m) => m.id));
    if (!existing.length || !sameColor) for (const r of p.ranges) await addAnno(r.si, r.s, r.e, r.text, type, color);
    s.showMarks = true;
  } catch (e) { studyError(e, "标注"); }
  finally { s.busy = false; }
}
async function popClear() {
  const p = pop.value; if (!p) return; closeSel();
  try { await removeAnnos(p.ranges.flatMap((r) => annosIn(r.si, r.s, r.e)).map((m) => m.id)); } catch (e) { studyError(e, "标注"); }
}
function popWord() { const p = pop.value; if (!p?.phrase) return; const w = p.phrase, si = p.ranges[0]?.si; closeSel(); toggleWord(w, si); }
function popSentence() { const p = pop.value; if (!p) return; const ss = p.sents; closeSel(); toggleSentences(ss); }

// 批注：句尾小图标，点开看 / 编辑。后端要求批注有文字，所以新批注先是草稿，写了字才保存
const notePop = ref<null | { si: number; x: number; y: number; draft: Rng | null; text: string; status: string }>(null);
function placeNote(r: { left: number; top: number; bottom: number }) {
  return { x: Math.min(Math.max(12, r.left), innerWidth - 340), y: r.bottom + 270 > innerHeight ? Math.max(12, r.top - 270) : r.bottom + 6 };
}
function popNote() {
  const p = pop.value; if (!p) return;
  const r = p.ranges[0]; const box = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0).getBoundingClientRect() : null;
  const has = annosIn(r.si, r.s, r.e, "note").length > 0;
  const at = box && box.width ? box : { left: p.x - 150, top: p.y, bottom: p.y };
  closeSel(); s.showMarks = true;
  notePop.value = { si: r.si, ...placeNote(at), draft: has ? null : r, text: "", status: "" };
  nextTick(() => document.querySelector<HTMLTextAreaElement>(".ir-note-pop textarea")?.focus());
}
function openNote(si: number, ev: MouseEvent) {
  const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
  notePop.value = { si, ...placeNote(r), draft: null, text: "", status: "" };
}
async function saveDraftNote() {
  const n = notePop.value; if (!n?.draft || !n.text.trim()) return;
  const d = n.draft; const text = n.text; n.draft = null; n.text = "";
  try { await addAnno(d.si, d.s, d.e, d.text, "note", undefined, text); n.status = "已保存"; } catch (e) { studyError(e, "批注"); }
}
function closeNote() { if (notePop.value?.draft) saveDraftNote(); notePop.value = null; }
const noteTimers: Record<string, number> = {};
function editNote(id: string, v: string) {
  const n = notePop.value; if (n) n.status = "保存中…";
  clearTimeout(noteTimers[id]);
  if (!v.trim()) { if (n) n.status = "批注不能为空，清空后点「删除」"; return; }
  noteTimers[id] = window.setTimeout(async () => { try { await updateNote(id, v); if (notePop.value) notePop.value.status = "已保存"; } catch (e) { studyError(e, "批注"); } }, 600);
}
async function delNote(id: string) { try { await removeAnnos([id]); if (notePop.value && !notesOf(notePop.value.si).length && !notePop.value.draft) notePop.value = null; } catch (e) { studyError(e, "批注"); } }
function onDocDown(e: MouseEvent) {
  const t = e.target as HTMLElement;
  if (notePop.value && !t.closest(".ir-note-pop, .ir-note-ic")) closeNote();
  if (pop.value && !t.closest(".ir-pop")) pop.value = null;
  if (s.exportMenu && !t.closest(".ir-export-wrap")) s.exportMenu = false;
}

// ---------------------------------------------------------------- 右栏
const curHits = computed(() => (cur.value ? sentHits(cur.value) : []));
const curBreak = computed(() => (cur.value ? analyze(cur.value.text, posOf) : null));
const curPieces = computed(() => { const x = cur.value, b = curBreak.value; if (!x || !b) return []; return pieces(x.text, b.segs.map((g) => ({ s: g.s, e: g.e, cls: `ir-r-${g.role}` }))); });
const roleOrder: Role[] = ["S", "V", "O", "C", "SUB", "CO", "A"];
const curQs = computed(() => (cur.value ? qBySi.value.get(cur.value.si) || [] : []));
const curZh = computed(() => (cur.value ? s.zh[cur.value.si] || "" : ""));
const curParaZh = computed(() => (cur.value && !curZh.value ? s.paraZh[cur.value.pi] || "" : ""));
const curInBank = computed(() => (cur.value ? !!cardOf(cur.value.si) : false));
const vocabRows = computed(() => {
  const rows = vocabHits.value.map((h) => ({ key: h.e.id, word: h.e.headword, form: h.form, e: h.e as Entry | null, n: h.n, first: h.first, in: isUkWord(h.e.headword) || isUkWord(h.form) }));
  const known = new Set(rows.map((r) => r.key));
  for (const w of ukList.value) if (!known.has(w.key)) {
    const x = sents.value.find((y) => findAll(y.text, w.low, true).length);
    rows.push({ key: w.key, word: w.word, form: w.word, e: w.word.includes(" ") ? null : lookupWord(w.word), n: x ? 1 : 0, first: x?.si ?? -1, in: true });
  }
  rows.sort((a, b) => (bySi.value.get(a.first)?.ord ?? 9e9) - (bySi.value.get(b.first)?.ord ?? 9e9));
  return rows.filter((r) => s.vocabFilter === "all" || (s.vocabFilter === "done") === r.in);
});
const vocabTotal = computed(() => vocabHits.value.length);
function vocabRowClick(r: { key: string; first: number }) { s.flash = r.key; if (r.first >= 0) setCur(r.first, "center"); setTimeout(() => { if (s.flash === r.key) s.flash = ""; }, 2400); }
function vocabToggle(r: { word: string; form: string; in: boolean; first: number }) { toggleWord(r.in && isUkWord(r.word) ? r.word : r.form, r.first >= 0 ? r.first : undefined); }
const hardRows = computed(() => st.sentences.map((c) => ({ c, x: bySi.value.get(c.source.sentenceIndex) || null })).sort((a, b) => (a.x?.ord ?? 9e9) - (b.x?.ord ?? 9e9)));
const progress = computed(() => { const i = cur.value ? cur.value.ord : 0; return { i, n: sents.value.length, pct: sents.value.length ? (i / sents.value.length) * 100 : 0 }; });
const say = (t: string) => speak(t, { accent: vs.settings.accent || "en-GB" }).catch(() => null);
const phon = (e: Entry | null) => (e?.phonetic ? `/${e.phonetic.replace(/^\/|\/$/g, "")}/` : "");

// ---------------------------------------------------------------- 精读学习单导出（Markdown & 打印 PDF）
function breakdownOf(x: Sent): IntensiveExportRole[] {
  const br = analyze(x.text, posOf);
  if (!br.ok || !br.segs.length) return [];
  const out: IntensiveExportRole[] = [];
  for (const role of roleOrder) {
    for (const seg of br.segs) {
      if (seg.role !== role) continue;
      const text = x.text.slice(seg.s, seg.e).trim();
      if (text) out.push({ role, label: seg.label || ROLE_NAME[role], text });
    }
  }
  return out;
}

const exportData = computed<IntensiveExportInput>(() => {
  void vs.stamp;
  const annosBySi = new Map<number, IntensiveExportAnno[]>();
  const flatAnnos: IntensiveExportAnno[] = [];
  const sortedAnnos = st.annotations
    .filter((a) => a.sentenceIndex != null)
    .slice()
    .sort((a, b) => {
      const oa = bySi.value.get(a.sentenceIndex!)?.ord ?? 9e9;
      const ob = bySi.value.get(b.sentenceIndex!)?.ord ?? 9e9;
      return oa - ob || a.range.start - b.range.start;
    });
  for (const a of sortedAnnos) {
    const sent = bySi.value.get(a.sentenceIndex!);
    if (!sent) continue;
    const excerpt = (a.range.text || sent.text.slice(a.range.start, a.range.end)).trim();
    if (!excerpt && !a.note?.trim()) continue;
    const item: IntensiveExportAnno = { ord: sent.ord, type: a.type, color: a.color, text: excerpt, note: a.note };
    flatAnnos.push(item);
    const list = annosBySi.get(sent.si) || [];
    list.push(item);
    annosBySi.set(sent.si, list);
  }

  const paras: IntensiveExportPara[] = s.paras.map((p, pi) => ({
    label: p.label,
    paraZh: s.zhKind === "para" ? s.paraZh[pi] || "" : "",
    sents: p.sents.map((x) => {
      const isHard = !!cardOf(x.si);
      const sentAnnos = annosBySi.get(x.si) || [];
      const shouldBreak = isHard || sentAnnos.length > 0 || x.toks.length >= 16;
      return {
        si: x.si,
        ord: x.ord,
        text: x.text,
        zh: s.zhKind === "sentence" ? s.zh[x.si] || "" : "",
        isHard,
        breakdown: shouldBreak ? breakdownOf(x) : [],
        annotations: sentAnnos
      };
    })
  }));

  const unknownWords: IntensiveExportWord[] = ukList.value.map((w) => {
    const e = w.word.includes(" ") ? null : lookupWord(w.word);
    const firstSent = sents.value.find((y) => findAll(y.text, w.low, true).length);
    return {
      word: e?.headword || w.word,
      phonetic: phon(e),
      pos: e?.senses?.[0]?.partOfSpeech || "",
      zh: e?.senses?.slice(0, 2).map((x) => x.zh).filter(Boolean).join("；") || "",
      firstOrd: firstSent?.ord,
      context: firstSent?.text || ""
    };
  }).sort((a, b) => (a.firstOrd ?? 9e9) - (b.firstOrd ?? 9e9));

  const hardSentences: IntensiveExportHardSentence[] = hardRows.value.map((h) => ({
    ord: h.x?.ord ?? h.c.source.sentenceIndex + 1,
    text: h.c.text,
    translation: h.c.translation || (h.x ? s.zh[h.x.si] || s.paraZh[h.x.pi] || null : null),
    words: (h.c.words || []).map((w) => ({ text: w.text, translation: w.translation })),
    breakdown: h.x ? breakdownOf(h.x) : []
  }));

  return {
    title: s.title || "精读学习单",
    subtitle: s.part?.subtitle || "",
    partLabel: s.part?.label || "阅读",
    exportedAt: new Date().toISOString().slice(0, 10),
    paras,
    annotations: flatAnnos,
    unknownWords,
    hardSentences
  };
});

function exportMarkdown() {
  s.exportMenu = false;
  const md = buildIntensiveMarkdown(exportData.value);
  const filename = sanitizeExportFilename(exportData.value.title);
  try {
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出学习单：${filename}`, "ok");
  } catch (e: any) {
    toast(`导出失败：${e?.message || e}`, "error");
  }
}

async function copyMarkdown() {
  s.exportMenu = false;
  const md = buildIntensiveMarkdown(exportData.value);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(md);
      toast("已复制精读学习单（Markdown）", "ok");
      return;
    }
  } catch { /* 回退复制 */ }
  try {
    const el = document.createElement("textarea");
    el.value = md;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    el.remove();
    if (ok) { toast("已复制精读学习单（Markdown）", "ok"); return; }
  } catch { /* 忽略 */ }
  toast("复制没有成功，请尝试直接下载 .md 文件", "error");
}

function printStudySheet() {
  s.exportMenu = false;
  nextTick(() => {
    try { window.print(); }
    catch (e: any) { toast(`无法调起打印：${e?.message || e}`, "error"); }
  });
}
</script>

<template>
  <div class="ir">
    <header class="ir-bar drag">
      <button class="exit-btn" @click="goBack"><Icon name="chev-l" size="sm" />{{ backText }}</button>
      <h1 class="serif ellipsis">{{ s.title || "精读" }}</h1>
      <span class="tag outline">精读 · {{ s.part?.label || "阅读" }}</span>
      <span class="grow" />
      <div v-if="!s.loading && !s.error" class="ir-status" title="本篇标为「不会」的单词与句子">
        <span>本篇生词 <b class="num">{{ ukCount }}</b> 个</span><i>·</i>
        <span>难句 <b class="num">{{ st.available ? hardCount : "—" }}</b> 个</span>
        <template v-if="ukCount || hardCount"><i>·</i><RouterLink class="ir-status-go" :to="reviewLink">去复习<Icon name="chev-r" size="xs" /></RouterLink></template>
      </div>
      <div v-if="!s.loading && !s.error" class="ir-export-wrap">
        <button type="button" class="btn sm ir-export-btn" :class="{ on: s.exportMenu }" aria-haspopup="menu" :aria-expanded="s.exportMenu" title="导出本篇精读学习单（Markdown / 打印 PDF）" @click="s.exportMenu = !s.exportMenu">
          <Icon name="download" size="xs" />导出精读笔记<Icon name="chev-d" size="xs" />
        </button>
        <Transition name="pop">
          <div v-if="s.exportMenu" class="pop menu ir-export-menu" role="menu">
            <button type="button" class="menu-item" role="menuitem" @click="exportMarkdown">
              <Icon name="download" size="sm" /><span class="grow">导出 Markdown 学习单 (.md)</span>
            </button>
            <button type="button" class="menu-item" role="menuitem" @click="copyMarkdown">
              <Icon name="note" size="sm" /><span class="grow">复制 Markdown 内容</span>
            </button>
            <button type="button" class="menu-item" role="menuitem" @click="printStudySheet">
              <Icon name="book" size="sm" /><span class="grow">打印 / 存为 PDF</span>
            </button>
          </div>
        </Transition>
      </div>
      <button v-if="!s.loading && !s.error" class="btn sm" @click="practice"><Icon name="play" size="xs" />做这篇</button>
    </header>

    <div v-if="s.loading" class="ir-loading"><div class="skel" style="width: 36%; height: 26px" /><div class="skel" style="width: 82%; height: 14px" /><div class="skel" style="width: 74%; height: 14px" /><div class="skel" style="width: 78%; height: 14px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="打不开精读" :body="s.error"><button class="btn primary" @click="goBack">{{ backText }}</button></EmptyState>

    <div v-else class="ir-body">
      <section class="ir-left">
        <div class="ir-tools">
          <div class="seg sm ir-scale" role="group" aria-label="字号">
            <button v-for="(t, i) in TEXT_SCALES" :key="t.key" :class="{ on: prefs.textScale === t.key }" :title="`字号：${t.label}`" :aria-label="`字号：${t.label}`" @click="prefs.textScale = t.key"><span :style="{ fontSize: 11 + i * 2.5 + 'px' }">A</span></button>
          </div>
          <div class="ir-zhseg">
            <Icon name="translate" size="sm" />
            <div class="seg sm" role="group" aria-label="译文显示">
              <button :class="{ on: s.zhView === 'all' }" :disabled="s.zhKind === 'none'" @click="s.zhView = 'all'">全部显示</button>
              <button :class="{ on: s.zhView === 'hover' }" :disabled="s.zhKind === 'none'" @click="s.zhView = 'hover'">{{ TOUCH ? "点按显示" : "悬停显示" }}</button>
              <button :class="{ on: s.zhView === 'off' }" :disabled="s.zhKind === 'none'" @click="s.zhView = 'off'">关闭</button>
            </div>
          </div>
          <button class="toggle" :class="{ on: s.showMarks }" :aria-pressed="s.showMarks" :title="s.showMarks ? '隐藏我的标注' : '显示我的标注'" @click="s.showMarks = !s.showMarks"><Icon name="marker" size="sm" />我的标注<span v-if="markCount" class="num">{{ markCount }}</span></button>
          <span class="grow" />
          <label class="ir-find-box" :class="{ on: s.q }">
            <Icon name="search" size="sm" />
            <input ref="searchInput" v-model="s.q" type="search" placeholder="搜索本文" aria-label="搜索本文" @keydown.enter.prevent="findStep($event.shiftKey ? -1 : 1)" @keydown.esc="s.q = ''; ($event.target as HTMLInputElement).blur()" />
            <template v-if="s.q.trim().length >= 2"><span class="num ir-find-n">{{ hits.length ? `${s.findIdx + 1}/${hits.length}` : "0" }}</span>
              <button class="ir-find-btn" aria-label="上一处" :disabled="!hits.length" @click.prevent="findStep(-1)"><Icon name="chev-u" size="xs" /></button>
              <button class="ir-find-btn" aria-label="下一处" :disabled="!hits.length" @click.prevent="findStep(1)"><Icon name="chev-d" size="xs" /></button></template>
          </label>
        </div>
        <div v-if="s.zhKind !== 'sentence'" class="ir-zh-note"><Icon name="info" size="sm" />
          <template v-if="s.zhKind === 'para'">这篇的译文没有按句对齐，已改为整段翻译，显示在每段后面；右侧「句子」里显示所在段落的译文。</template>
          <template v-else>这篇文章没有中文译文。结构拆解和生词不受影响。</template>
        </div>
        <div v-if="st.checked && !st.available" class="ir-zh-note"><Icon name="info" size="sm" />{{ st.error || "学习接口暂不可用" }}：标注、单词本和句库暂时存不了，阅读与拆解不受影响。</div>
        <div ref="scroller" class="ir-scroll selectable" @mouseup="onTextUp" @touchend="onTextTouchEnd">
          <article class="ir-doc" :class="[`zh-${s.zhView}`]">
            <h2 class="ir-title serif">{{ s.title }}</h2>
            <p v-if="s.part?.subtitle" class="ir-sub">{{ s.part.subtitle }}</p>
            <section v-for="(p, pi) in s.paras" :key="pi" class="ir-para">
              <span v-if="p.label" class="ir-plabel serif">{{ p.label }}</span>
              <div v-for="x in p.sents" :key="x.si" class="ir-s" :data-si="x.si" :class="{ cur: s.cur === x.si, qhit: s.qHit.includes(x.si), hard: s.showMarks && !!cardOf(x.si), 'zh-folded': s.zhFold === x.si }">
                <button class="ir-no num" :title="cardOf(x.si) ? `第 ${x.ord} 句 · 已在句库` : `第 ${x.ord} 句`" :aria-label="`第 ${x.ord} 句`" @click="setCur(x.si)">{{ x.ord }}</button>
                <div class="ir-sbody">
                  <span class="ir-st" :data-si="x.si"><span v-for="pc in pieces(x.text, spansOf(x))" :key="pc.s" :class="pc.cls" :data-mid="pc.ids.length ? pc.ids.join(' ') : undefined" :data-w="pc.word">{{ pc.t }}</span></span>
                  <button v-if="s.showMarks && notesOf(x.si).length" class="ir-note-ic" :title="`${notesOf(x.si).length} 条批注，点开查看`" @click.stop="openNote(x.si, $event)"><Icon name="note" size="xs" /><span v-if="notesOf(x.si).length > 1" class="num">{{ notesOf(x.si).length }}</span></button>
                  <span v-for="r in qBySi.get(x.si) || []" :key="r.num" class="ir-qref num" :class="verdict(r.q)" :title="`第 ${r.num} 题的定位`">{{ r.num }}</span>
                  <p v-if="s.zhKind === 'sentence' && s.zhView !== 'off' && s.zh[x.si]" class="ir-zh">{{ s.zh[x.si] }}</p>
                </div>
              </div>
              <p v-if="s.zhKind === 'para' && s.zhView !== 'off' && s.paraZh[pi]" class="ir-zh ir-para-zh"><span class="tag">整段译文</span>{{ s.paraZh[pi] }}</p>
            </section>
          </article>
        </div>
      </section>

      <aside class="ir-side">
        <div class="ir-tabs">
          <div class="seg" role="tablist">
            <button role="tab" :aria-selected="s.tab === 'sent'" :class="{ on: s.tab === 'sent' }" @click="s.tab = 'sent'">句子</button>
            <button role="tab" :aria-selected="s.tab === 'vocab'" :class="{ on: s.tab === 'vocab' }" @click="s.tab = 'vocab'">词汇<em>{{ vocabTotal }}</em></button>
            <button role="tab" :aria-selected="s.tab === 'hard'" :class="{ on: s.tab === 'hard' }" @click="s.tab = 'hard'">难句<em v-if="st.available">{{ hardCount }}</em></button>
            <button role="tab" :aria-selected="s.tab === 'q'" :class="{ on: s.tab === 'q' }" @click="s.tab = 'q'">题目<em>{{ qTotal }}</em></button>
          </div>
        </div>

        <!-- 句子 -->
        <div v-if="s.tab === 'sent'" class="ir-pane">
          <template v-if="cur">
            <div class="ir-sec ir-cur-head">
              <span class="ir-cur-no num">{{ cur.ord }}</span>
              <div class="grow"><b>第 {{ cur.ord }} 句</b><span class="muted"> / 共 {{ progress.n }} 句<template v-if="s.paras[cur.pi]?.label"> · 段落 {{ s.paras[cur.pi].label }}</template></span></div>
              <button class="btn ghost sm icon" title="朗读这句" aria-label="朗读这句" @click="say(cur.text)"><Icon name="vol" size="sm" /></button>
              <button class="btn ghost sm icon" aria-label="上一句" title="上一句（K）" @click="step(-1)"><Icon name="chev-u" size="sm" /></button>
              <button class="btn ghost sm icon" aria-label="下一句" title="下一句（J）" @click="step(1)"><Icon name="chev-d" size="sm" /></button>
            </div>
            <div class="ir-sec">
              <div class="ir-k">译文</div>
              <p v-if="curZh" class="ir-zh-big">{{ curZh }}</p>
              <template v-else-if="curParaZh"><p class="ir-zh-big">{{ curParaZh }}</p><p class="ir-hint">这句没有单独的译文，上面是所在段落的整段翻译。</p></template>
              <p v-else class="ir-hint">这句没有译文。</p>
              <button class="ir-uk-btn wide" :class="{ on: curInBank, off: !st.available }" :aria-pressed="curInBank" @click="toggleSentences([cur])">
                <Icon :name="curInBank ? 'check' : 'text'" size="sm" />{{ curInBank ? "已在句库 · 点击取消" : "这句不会 · 加入句库" }}
              </button>
            </div>
            <div class="ir-sec">
              <div class="ir-k">结构拆解<span class="tag ir-auto">自动拆解 · 仅供参考</span></div>
              <template v-if="curBreak?.ok">
                <p class="ir-roles serif"><span v-for="pc in curPieces" :key="pc.s" :class="pc.cls">{{ pc.t }}</span></p>
                <div class="ir-role-list">
                  <template v-for="r in roleOrder" :key="r">
                    <div v-for="(g, gi) in curBreak.segs.filter((x) => x.role === r)" :key="r + gi" class="ir-role-row">
                      <span class="ir-chip" :class="`ir-c-${r}`">{{ g.label || ROLE_NAME[r] }}</span><span class="serif">{{ cur.text.slice(g.s, g.e) }}</span>
                    </div>
                  </template>
                </div>
              </template>
              <p v-else class="ir-hint">这句太短或结构特殊，没有拆出主干。</p>
            </div>
            <div class="ir-sec">
              <div class="ir-k">本句生词<span class="muted num">{{ curHits.length }}</span></div>
              <p v-if="!vs.books.length" class="ir-hint">还没有安装词书，生词和释义需要词书。<RouterLink to="/downloads">去装词书</RouterLink></p>
              <p v-else-if="!curHits.length" class="ir-hint">这句没有词书里的生词。可以选中任意词查看或加入单词本。</p>
              <div v-for="h in curHits" :key="h.e.id" class="ir-wrow">
                <div class="grow"><b class="serif">{{ h.e.headword }}</b><span class="ir-ph">{{ phon(h.e) }}</span><p class="ir-wzh"><em>{{ h.e.senses[0]?.partOfSpeech }}</em>{{ h.e.senses[0]?.zh }}</p></div>
                <button class="ir-add" :class="{ on: isUkWord(h.form) }" :aria-pressed="isUkWord(h.form)" :title="isUkWord(h.form) ? '已加入单词本，点击取消' : '加入单词本'" @click="toggleWord(h.form, cur.si)"><Icon :name="isUkWord(h.form) ? 'check' : 'plus'" size="sm" /></button>
              </div>
            </div>
            <div v-if="curQs.length" class="ir-sec">
              <div class="ir-k">这句是哪些题的出处</div>
              <div class="row gap-2 ir-wrap"><button v-for="r in curQs" :key="r.num" class="chip-btn num" @click="s.tab = 'q'; goQuestion(r)">第 {{ r.num }} 题 · {{ qType(r) }}</button></div>
            </div>
          </template>
          <p v-else class="ir-hint ir-pad">点左边任意一句开始精读。</p>
        </div>

        <!-- 词汇 -->
        <div v-else-if="s.tab === 'vocab'" class="ir-pane">
          <div class="ir-sec ir-vhead">
            <div class="grow"><b>本篇词汇</b><p class="ir-hint">词书收录的 {{ vocabTotal }} 个较难词 · 已标不会 {{ ukCount }} 个</p></div>
            <div class="seg sm"><button :class="{ on: s.vocabFilter === 'all' }" @click="s.vocabFilter = 'all'">全部</button><button :class="{ on: s.vocabFilter === 'todo' }" @click="s.vocabFilter = 'todo'">未加入</button><button :class="{ on: s.vocabFilter === 'done' }" @click="s.vocabFilter = 'done'">已加入</button></div>
          </div>
          <p v-if="!vs.books.length" class="ir-hint ir-pad">还没有安装词书，装上后这里会列出本篇生词。<RouterLink to="/downloads">去装词书</RouterLink></p>
          <p v-else-if="!vocabRows.length" class="ir-hint ir-pad">{{ s.vocabFilter === "done" ? "还没有从这篇加入单词本的词。" : "没有符合条件的词。" }}</p>
          <div class="ir-vlist">
            <div v-for="r in vocabRows" :key="r.key" class="ir-wrow click" :class="{ flash: s.flash === r.key }" @click="vocabRowClick(r)">
              <div class="grow">
                <b class="serif">{{ r.word }}</b><span class="ir-ph">{{ phon(r.e) }}</span><span v-if="r.n > 1" class="ir-times num">×{{ r.n }}</span>
                <p class="ir-wzh"><template v-if="r.e"><em>{{ r.e.senses[0]?.partOfSpeech }}</em>{{ r.e.senses.slice(0, 2).map((x) => x.zh).join("；") }}</template><template v-else>词书未收录</template></p>
              </div>
              <span v-if="bySi.get(r.first)" class="ir-at num">第 {{ bySi.get(r.first)!.ord }} 句</span>
              <button class="ir-add" :class="{ on: r.in }" :aria-pressed="r.in" :title="r.in ? '已加入单词本，点击取消' : '加入单词本'" @click.stop="vocabToggle(r)"><Icon :name="r.in ? 'check' : 'plus'" size="sm" /></button>
            </div>
          </div>
        </div>

        <!-- 难句 -->
        <div v-else-if="s.tab === 'hard'" class="ir-pane">
          <div v-if="!st.checked" class="ir-pad"><div class="skel" style="height: 48px" /><div class="skel" style="height: 48px; margin-top: 8px" /></div>
          <div v-else-if="!st.available" class="ir-empty">
            <span class="ir-empty-ic"><Icon name="text" /></span>
            <b>句库暂时打不开</b>
            <p>{{ st.error || "学习接口暂不可用" }}。恢复后这里会列出本篇标为「不会」的句子。</p>
          </div>
          <div v-else-if="!hardRows.length" class="ir-empty">
            <span class="ir-empty-ic"><Icon name="text" /></span>
            <b>还没有难句</b>
            <p>在原文里选中一整句，点「整句不会」；或在「句子」里点「这句不会」。加入句库的句子会进背单词的复习（挖空、听写、翻译）。</p>
          </div>
          <div v-else class="ir-vlist">
            <div v-for="h in hardRows" :key="h.c.id" class="ir-hrow" :class="{ cur: s.cur === h.c.source.sentenceIndex }" @click="setCur(h.c.source.sentenceIndex, 'center')">
              <span class="ir-cur-no sm num">{{ h.x?.ord ?? "?" }}</span>
              <div class="grow"><p class="serif ir-htext">{{ h.c.text }}</p><p v-if="h.c.translation" class="ir-wzh">{{ h.c.translation }}</p>
                <p v-if="h.c.words?.length" class="ir-hwords"><span v-for="w in h.c.words.slice(0, 6)" :key="w.start" class="tag">{{ w.text }}</span></p></div>
              <button class="btn ghost sm icon" title="移出句库" aria-label="移出句库" @click.stop="h.x ? toggleSentences([h.x]) : removeSentence(h.c.id)"><Icon name="x" size="sm" /></button>
            </div>
          </div>
        </div>

        <!-- 题目 -->
        <div v-else class="ir-pane">
          <p v-if="!qGroups.length" class="ir-hint ir-pad">这篇没有题目。</p>
          <div v-for="gg in qGroups" :key="gg.g.id" class="ir-qgroup">
            <div class="ir-k">{{ gg.type }}<span class="muted num">{{ gg.rows[0]?.num }}<template v-if="gg.rows.length > 1">–{{ gg.rows[gg.rows.length - 1].num }}</template></span></div>
            <button v-for="r in gg.rows" :key="r.q.id" class="ir-qrow" :class="{ cur: s.qCur === r.num }" @click="goQuestion(r)">
              <span class="ir-qno num" :class="verdict(r.q)">{{ r.num }}</span>
              <span class="grow"><span class="ir-qstem">{{ stemOf(r) }}</span>
                <span v-if="s.results[r.q.id]" class="ir-qans">你的答案 {{ answerText(r.g, r.q.options, s.results[r.q.id].userAnswer) || "未作答" }}<template v-if="verdict(r.q) === 'bad' && s.results[r.q.id].rightAnswer"> · 正确答案 {{ answerText(r.g, r.q.options, String(s.results[r.q.id].rightAnswer).split("|")[0]) }}</template></span></span>
              <span class="ir-at num">{{ r.set.length ? `第 ${bySi.get(r.set[0])?.ord} 句${r.set.length > 1 ? ` 起 ${r.set.length} 句` : ""}` : "无定位" }}</span>
            </button>
          </div>
        </div>
      </aside>
    </div>

    <footer v-if="!s.loading && !s.error" class="ir-foot">
      <span class="ir-prog-t num">第 <b>{{ progress.i }}</b> 句 / 共 {{ progress.n }} 句</span>
      <div class="ir-prog"><i :style="{ width: progress.pct + '%' }" /></div>
      <span class="ir-keys"><span class="kbd">J</span><span class="kbd">K</span> 下一句 / 上一句<i /> <span class="kbd">空格</span> 翻页<i /> <span class="kbd">/</span> 搜索<span class="ir-keys-tip"><i /> 选中文字可标注</span></span>
      <button class="btn sm" :disabled="progress.i <= 1" @click="step(-1)"><Icon name="chev-u" size="xs" />上一句</button>
      <button class="btn sm" :disabled="progress.i >= progress.n" @click="step(1)"><Icon name="chev-d" size="xs" />下一句</button>
    </footer>

    <AnnoPop v-if="pop" :x="pop.x" :y="pop.y" :below="pop.below" :phrase="pop.phrase" :entry="popEntry" :word-uk="!!pop.phrase && isUkWord(pop.phrase)"
      :sent-count="pop.sents.length" :sent-uk="pop.sents.every((x) => !!cardOf(x.si))" :sb-available="st.available" :sent-focus="pop.sentFocus" :on="popOn"
      @hl="(c) => toggleKind('highlight', c)" @ul="toggleKind('underline')" @wavy="toggleKind('wavy')" @note="popNote" @clear="popClear" @word="popWord" @sentence="popSentence" />

    <Teleport to="body">
      <div v-if="notePop" class="pop ir-note-pop" :style="{ left: notePop.x + 'px', top: notePop.y + 'px' }" role="dialog" aria-label="批注">
        <div class="ir-k">第 {{ bySi.get(notePop.si)?.ord }} 句的批注<span class="grow" /><span class="muted ir-note-st">{{ notePop.status }}</span></div>
        <div v-if="notePop.draft" class="ir-note-item">
          <p class="serif ir-note-q">“{{ notePop.draft.text }}”</p>
          <textarea v-model="notePop.text" class="textarea" rows="3" placeholder="写点什么：同义替换、语法点、为什么没读懂…" @keydown.enter.meta.prevent="saveDraftNote" @keydown.enter.ctrl.prevent="saveDraftNote" />
          <div class="row gap-2"><span class="grow muted ir-note-st">⌘/Ctrl + Enter 保存，关掉也会保存</span><button class="btn sm primary" :disabled="!notePop.text.trim()" @click="saveDraftNote">保存批注</button></div>
        </div>
        <div v-for="m in notesOf(notePop.si)" :key="m.id" class="ir-note-item">
          <p class="serif ir-note-q">“{{ m.range.text || bySi.get(notePop.si)?.text.slice(m.range.start, m.range.end) }}”</p>
          <textarea class="textarea" rows="3" :value="m.note || ''" @input="editNote(m.id, ($event.target as HTMLTextAreaElement).value)" />
          <div class="row"><span class="grow" /><button class="btn ghost sm" @click="delNote(m.id)"><Icon name="trash" size="xs" />删除</button></div>
        </div>
      </div>
    </Teleport>

    <!-- 专用于打印 / 存为 PDF 的离线精读学习单排版（屏幕下隐藏，@media print 展开） -->
    <article v-if="!s.loading && !s.error" class="ir-print-sheet" aria-hidden="true">
      <header class="ir-pr-head">
        <div class="ir-pr-kicker">雅思精读学习单 · {{ exportData.partLabel }}</div>
        <h1 class="ir-pr-title serif">{{ exportData.title }}</h1>
        <p v-if="exportData.subtitle" class="ir-pr-sub">{{ exportData.subtitle }}</p>
        <div class="ir-pr-meta">
          <span>导出日期：{{ exportData.exportedAt }}</span>
          <span>共 {{ progress.n }} 句</span>
          <span>不会单词 {{ exportData.unknownWords.length }} 个</span>
          <span>难句库 {{ exportData.hardSentences.length }} 句</span>
          <span>标注与批注 {{ exportData.annotations.length }} 条</span>
        </div>
      </header>

      <section class="ir-pr-sec">
        <h2 class="ir-pr-h2">一、逐段精读与核心难句拆解</h2>
        <div v-for="(p, pi) in exportData.paras" :key="pi" class="ir-pr-para">
          <h3 class="ir-pr-h3">{{ p.label ? `段落 ${p.label}` : `第 ${pi + 1} 段` }}</h3>
          <div v-for="sent in p.sents" :key="sent.si" class="ir-pr-sent" :class="{ hard: sent.isHard }">
            <p class="ir-pr-en serif">
              <span class="ir-pr-no">S{{ sent.ord }}</span>
              <span v-if="sent.isHard" class="ir-pr-hard-tag">难句</span>
              {{ sent.text }}
            </p>
            <p v-if="sent.zh" class="ir-pr-zh">{{ sent.zh }}</p>
            <div v-if="sent.breakdown?.length" class="ir-pr-break">
              <span v-for="(b, bi) in sent.breakdown" :key="bi" class="ir-pr-role">
                <b class="ir-pr-rtag" :class="`ir-c-${b.role}`">{{ b.label }}</b>{{ b.text }}
              </span>
            </div>
            <ul v-if="sent.annotations?.length" class="ir-pr-sannos">
              <li v-for="(an, ai) in sent.annotations" :key="ai">
                <span class="ir-pr-atag" :class="an.type === 'highlight' ? `ir-hl-${an.color || 'yellow'}` : ''">{{ formatExportAnnoTag(an.type, an.color) }}</span>
                “{{ an.text }}”<span v-if="an.note"> — {{ an.note }}</span>
              </li>
            </ul>
          </div>
          <p v-if="p.paraZh" class="ir-pr-parazh"><b>整段译文：</b>{{ p.paraZh }}</p>
        </div>
      </section>

      <section v-if="exportData.annotations.length" class="ir-pr-sec">
        <h2 class="ir-pr-h2">二、四色高亮与批注清单</h2>
        <ul class="ir-pr-list">
          <li v-for="(an, ai) in exportData.annotations" :key="ai" class="ir-pr-card">
            <div class="ir-pr-card-top">
              <span class="ir-pr-no">第 {{ an.ord }} 句</span>
              <span class="ir-pr-atag" :class="an.type === 'highlight' ? `ir-hl-${an.color || 'yellow'}` : ''">{{ formatExportAnnoTag(an.type, an.color) }}</span>
            </div>
            <p class="ir-pr-quote serif">“{{ an.text }}”</p>
            <p v-if="an.note" class="ir-pr-note">批注：{{ an.note }}</p>
          </li>
        </ul>
      </section>

      <section v-if="exportData.unknownWords.length" class="ir-pr-sec">
        <h2 class="ir-pr-h2">三、「不会」单词清单</h2>
        <table class="ir-pr-table">
          <thead><tr><th>单词 / 短语</th><th>音标</th><th>词性与释义</th><th>出处</th></tr></thead>
          <tbody>
            <tr v-for="w in exportData.unknownWords" :key="w.word">
              <td class="serif"><b>{{ w.word }}</b></td>
              <td>{{ w.phonetic || "—" }}</td>
              <td>{{ [w.pos, w.zh].filter(Boolean).join(" ") || "词书未收录" }}</td>
              <td>{{ w.firstOrd ? `第 ${w.firstOrd} 句` : "—" }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section v-if="exportData.hardSentences.length" class="ir-pr-sec">
        <h2 class="ir-pr-h2">四、难句库清单</h2>
        <div v-for="(h, hi) in exportData.hardSentences" :key="hi" class="ir-pr-card">
          <div class="ir-pr-card-top"><span class="ir-pr-no">第 {{ h.ord }} 句</span></div>
          <p class="ir-pr-en serif">{{ h.text }}</p>
          <p v-if="h.translation" class="ir-pr-zh">{{ h.translation }}</p>
          <div v-if="h.breakdown?.length" class="ir-pr-break">
            <span v-for="(b, bi) in h.breakdown" :key="bi" class="ir-pr-role">
              <b class="ir-pr-rtag" :class="`ir-c-${b.role}`">{{ b.label }}</b>{{ b.text }}
            </span>
          </div>
          <p v-if="h.words?.length" class="ir-pr-hwords">
            句中生词：{{ h.words.map((w) => (w.translation ? `${w.text}（${w.translation}）` : w.text)).join("、") }}
          </p>
        </div>
      </section>
    </article>
  </div>
</template>
