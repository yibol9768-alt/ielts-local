// 精读页与本地学习接口（repo-public/docs/ARTICLE-STUDY-API.md）：本篇的单词标记、句库卡、文字标注。
// 读：GET /local/vocab/article；写：article-words / sentences / annotations。复习队列由背单词页用 /local/vocab/review-queue。
// 接口不可用（旧版后端对未知路径回 data:null）时 st.available=false，界面给空状态，不在前端临时记。
import { reactive } from "vue";
import { api, ApiError } from "@/lib/api";
import { currentBook, vs, type Entry } from "@/lib/vocab/store";
import type { Card } from "@/lib/vocab/fsrs";

export interface StudySource { packId?: string; unitId: string; partId?: string }
export interface ArticleWord { wordId: string; text: string; translation: string | null; source: StudySource }
export interface CardWord { text: string; translation: string | null; wordId: string | null; start: number; end: number }
export interface SentenceCard {
  id: string; source: StudySource & { sentenceIndex: number }; text: string; translation: string | null; words: CardWord[]; note: string | null; createdAt: string;
  prompts?: unknown; review?: unknown;
}
export type AnnoType = "highlight" | "underline" | "wavy" | "note";
export type HlColor = "yellow" | "pink" | "green" | "blue";
export interface Annotation {
  id: string; source: StudySource; type: AnnoType; color: HlColor | null; note: string | null; sentenceIndex: number | null;
  range: { start: number; end: number; text?: string | null; area?: string; rootScope?: string | null }; createdAt: string; updatedAt: string;
}
/** 后端接受的四种高亮色；显示色全部取自 tokens.css（见 styles/intensive.css） */
export const HL_COLORS: { key: HlColor; label: string }[] = [
  { key: "yellow", label: "黄" }, { key: "pink", label: "陶土粉" }, { key: "green", label: "苔绿" }, { key: "blue", label: "雾蓝" }
];

export const st = reactive({
  checked: false, available: false, error: "",
  source: null as StudySource | null, words: [] as ArticleWord[], sentences: [] as SentenceCard[], annotations: [] as Annotation[]
});
export class StudyUnavailable extends Error { constructor(msg = "学习接口暂不可用") { super(msg); } }
const need = () => { if (!st.available || !st.source) throw new StudyUnavailable(st.error || undefined); return st.source; };
const q = (s: StudySource) => ({ packId: s.packId, unitId: s.unitId, partId: s.partId });

export async function loadArticle(unitId: string, partId?: string) {
  st.checked = false; st.error = ""; st.words = []; st.sentences = []; st.annotations = []; st.source = null;
  try {
    const r = await api.get<{ source: StudySource; words: ArticleWord[]; sentences: SentenceCard[]; annotations: Annotation[] } | null>("/local/vocab/article", { unitId, partId });
    if (!r || !r.source) { st.available = false; st.error = "本地服务还没有精读学习接口（请更新应用）"; return; }
    st.available = true; st.source = r.source;
    st.words = r.words || []; st.sentences = r.sentences || []; st.annotations = r.annotations || [];
  } catch (e) {
    st.available = false; st.error = e instanceof ApiError ? e.message : "学习数据读取失败";
  } finally { st.checked = true; }
}

// ---------------------------------------------------------------- 单词（本篇标记 + 生词本）
export async function markWord(text: string, entry: Entry | null) {
  const source = need();
  const wordId = entry?.id;
  const r = await api.put<{ word: ArticleWord; review: Card }>("/local/vocab/article-words", {
    source, text, ...(wordId ? { wordId } : {}), ...(entry?.senses[0]?.zh ? { translation: entry.senses[0].zh } : {}), ...(wordId ? { book: currentBook()?.packId || "" } : {})
  });
  st.words = [...st.words.filter((w) => w.wordId !== r.word.wordId), r.word];
  // 后端已写入生词本与卡片；同步到内存里的词库状态，免得之后词库页整体回写时把它冲掉
  if (!vs.stars[r.word.wordId]) vs.stars[r.word.wordId] = { at: new Date().toISOString(), word: text, source: { unitId: source.unitId, title: undefined, text: undefined } };
  if (r.review && !vs.cards[r.word.wordId]) vs.cards[r.word.wordId] = r.review;
  return r.word;
}
export async function unmarkWord(wordId: string) {
  const source = need();
  await api.del(`/local/vocab/article-words/${encodeURIComponent(wordId)}?${new URLSearchParams(Object.entries(q(source)).filter(([, v]) => v) as [string, string][])}`);
  st.words = st.words.filter((w) => w.wordId !== wordId);
}

// ---------------------------------------------------------------- 句库
export async function addSentence(sentenceIndex: number, text: string, translation: string | null, words: { text: string; translation?: string | null; wordId?: string | null; start: number; end: number }[]) {
  const source = need();
  const r = await api.post<{ card: SentenceCard; created: boolean }>("/local/vocab/sentences", {
    source: { ...source, sentenceIndex }, text, ...(translation ? { translation } : {}), words: words.map((w) => ({ text: w.text, start: w.start, end: w.end, ...(w.translation ? { translation: w.translation } : {}), ...(w.wordId ? { wordId: w.wordId } : {}) }))
  });
  st.sentences = [...st.sentences.filter((c) => c.id !== r.card.id), r.card].sort((a, b) => a.source.sentenceIndex - b.source.sentenceIndex);
  return r;
}
export async function removeSentence(id: string) {
  need();
  await api.del(`/local/vocab/sentences/${encodeURIComponent(id)}`);
  st.sentences = st.sentences.filter((c) => c.id !== id);
}
export const cardOf = (si: number) => st.sentences.find((c) => c.source.sentenceIndex === si) || null;

// ---------------------------------------------------------------- 标注
export async function addAnno(si: number, s: number, e: number, text: string, type: AnnoType, color?: HlColor, note?: string) {
  const source = need();
  const r = await api.post<{ annotation: Annotation }>("/local/vocab/annotations", {
    source, type, ...(type === "highlight" ? { color: color || "yellow" } : {}), ...(note ? { note } : {}), sentenceIndex: si, range: { start: s, end: e, text, area: "text" }
  });
  st.annotations = [...st.annotations, r.annotation];
  return r.annotation;
}
export async function updateNote(id: string, note: string) {
  need();
  const r = await api.put<{ annotation: Annotation }>(`/local/vocab/annotations/${encodeURIComponent(id)}`, { note });
  st.annotations = st.annotations.map((a) => (a.id === id ? r.annotation : a));
}
export async function removeAnnos(ids: string[]) {
  need();
  for (const id of ids) await api.del(`/local/vocab/annotations/${encodeURIComponent(id)}`);
  const set = new Set(ids); st.annotations = st.annotations.filter((a) => !set.has(a.id));
}
/** 句内 [s,e) 与之重叠的标注（只认按句存的；解析页按全文偏移存的不在精读页显示） */
export const annosIn = (si: number, s: number, e: number, type?: AnnoType) =>
  st.annotations.filter((a) => a.sentenceIndex === si && a.range.start < e && a.range.end > s && (!type || a.type === type));
