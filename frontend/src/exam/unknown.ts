// 划词「不会」：一键把选中的词（或 ≤6 个词的短语）加入单词本（生词本），做题页与解析页共用。
// 复用单词库的 toggleStar：已装词书里查得到就关联词条（会进复习队列），查不到也照样加入。
import { isStarred, loadVocab, lookupWord, toggleStar, vs } from "@/lib/vocab/store";
import { markWord, st, unmarkWord } from "@/intensive/study";

export interface UnknownSource { title?: string; unitId?: string; text?: string }

function entryOf(word: string) { return word.includes(" ") ? null : lookupWord(word); }

/** 加入单词本。返回 "added"（新加入）或 "exists"（本来就在） */
// 学习接口可用时（st.available，页面已 loadArticle 本篇）另记一条“本篇生词”，精读页和统计里能看到；
// 先走 toggleStar：单词本里的来源带上标题和所在句子（后端看到词已在单词本里就不覆盖来源）。
export async function addUnknown(word: string, source: UnknownSource): Promise<"added" | "exists"> {
  await loadVocab().catch(() => null);
  const e = entryOf(word);
  const existed = isStarred(e, word);
  if (!existed) toggleStar(word, e, source);
  if (st.available && st.source && !st.words.some((w) => w.text.toLowerCase() === word.toLowerCase())) await markWord(word, e).catch(() => null);
  return existed ? "exists" : "added";
}

/** 旧版解析页只把「不会」记在本地（localStorage）：学习接口可用后补记成“本篇生词”，精读页也能看到。返回补记了几个 */
export async function syncUnknown(words: string[]): Promise<number> {
  if (!st.available || !st.source) return 0;
  await loadVocab().catch(() => null);
  let n = 0;
  for (const w of words) if (w && !st.words.some((x) => x.text.toLowerCase() === w.toLowerCase())) { await markWord(w, entryOf(w)).then(() => n++).catch(() => null); }
  return n;
}

/** 取消“不会”：只移出从这一篇加入的那条（别处加入的保留）。返回是否移出了单词本 */
export async function removeUnknown(word: string, unitId?: string): Promise<boolean> {
  await loadVocab().catch(() => null);
  const e = entryOf(word);
  const key = e?.id || `w:${word.toLowerCase()}`;
  const aw = st.available ? st.words.find((w) => w.text.toLowerCase() === word.toLowerCase()) : null;
  if (aw) await unmarkWord(aw.wordId).catch(() => null);
  const star = vs.stars[key];
  if (!star || (unitId && star.source?.unitId && star.source.unitId !== unitId)) return false;
  toggleStar(word, e);
  return true;
}

/** 单词本里筛出这些词的地址（单词本 · 生词本，words= 逗号分隔） */
export function unknownWordsLink(words: string[], unit?: string) {
  return { path: "/vocab/words", query: { tab: "star", words: words.join(","), ...(unit ? { unit } : {}) } };
}
