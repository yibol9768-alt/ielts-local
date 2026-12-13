// 出题：看词选义、听音选义、看义选词、例句填空、拼写。v2 词书用包里的干扰项，v1 从同词书里按词性/形近挑。
import type { Entry, Sense } from "./store";
import { vs } from "./store";

export type QType = "meaning" | "listen" | "word" | "cloze" | "spell";
export interface Option { key: string; text: string; sub?: string; correct: boolean }
export interface Question { type: QType; entry: Entry; options: Option[]; prompt?: string; cloze?: { before: string; after: string; zh: string; answer: string } }

const POS_ZH: Record<string, string> = { n: "n.", v: "v.", adj: "adj.", adv: "adv.", prep: "prep.", conj: "conj.", pron: "pron.", det: "det.", num: "num.", aux: "aux.", modal: "modal", interj: "int.", phrase: "phr.", prop: "n.", abbr: "abbr.", part: "part." };
export const posLabel = (p?: string) => (p ? POS_ZH[p] || `${p}.` : "");
const shuffle = <T>(a: T[]) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
const firstZh = (zh: string) => zh.split(/[；;]/)[0].trim();

export function primarySenseIndex(e: Entry) { const i = e.senses.findIndex((s) => s.ieltsCommon); return i >= 0 ? i : 0; }
export function senseText(s?: Sense) { return s ? `${posLabel(s.partOfSpeech)} ${s.zh}`.trim() : ""; }
export function meaningLine(e: Entry, n = 2) { return e.senses.slice(0, n).map(senseText).join("　"); }

function pool(e: Entry): Entry[] {
  const book = vs.cards[e.id]?.book;
  return (book && vs.entries[book]) || Object.values(vs.entries).find((l) => l.includes(e)) || Object.values(vs.byId);
}
function meaningOptions(e: Entry): Option[] {
  const si = primarySenseIndex(e); const s = e.senses[si];
  const right = senseText(s);
  let wrong: string[] = [];
  const d = e.distractors?.find((x) => x.senseIndex === si);
  if (d && (d.meaningsZh?.length ?? 0) >= 3) wrong = d.meaningsZh.slice(0, 3).map((z) => `${posLabel(s.partOfSpeech)} ${z}`);
  else {
    const cands = shuffle(pool(e).filter((x) => x.id !== e.id && x.senses[0]));
    const same = cands.filter((x) => x.senses[0].partOfSpeech === s.partOfSpeech);
    const own = new Set(e.senses.map((x) => firstZh(x.zh)));
    // 过滤和推入用同一个义项（候选词的主义项），并显式排掉正确答案，避免出现两个一样的选项
    for (const x of [...same, ...cands]) {
      const xs = x.senses[primarySenseIndex(x)]; const t = senseText(xs);
      if (!own.has(firstZh(xs.zh)) && t !== right && !wrong.includes(t)) wrong.push(t);
      if (wrong.length >= 3) break;
    }
  }
  return shuffle([{ key: "ok", text: right, correct: true }, ...wrong.map((t, i) => ({ key: `x${i}`, text: t, correct: false }))]);
}
function editDistance(a: string, b: string) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}
function wordOptions(e: Entry): Option[] {
  const si = primarySenseIndex(e);
  let wrong = (e.distractors?.find((x) => x.senseIndex === si)?.lookalikes || []).filter((w) => w.toLowerCase() !== e.headword.toLowerCase()).slice(0, 3);
  if (wrong.length < 3) {
    const h = e.headword.toLowerCase();
    const cands = pool(e).filter((x) => x.id !== e.id && !/\s/.test(x.headword)).map((x) => ({ w: x.headword, d: editDistance(h, x.headword.toLowerCase()) + Math.random() * 0.5 })).sort((a, b) => a.d - b.d);
    for (const c of cands) { if (!wrong.includes(c.w)) wrong.push(c.w); if (wrong.length >= 3) break; }
  }
  return shuffle([{ key: "ok", text: e.headword, correct: true }, ...wrong.map((t, i) => ({ key: `x${i}`, text: t, correct: false }))]);
}
export function clozeOf(e: Entry) {
  for (const ex of e.examples || []) {
    const form = ex.matchedForm || e.headword;
    const re = new RegExp(`\\b${form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    const m = re.exec(ex.en);
    if (m) return { before: ex.en.slice(0, m.index), after: ex.en.slice(m.index + m[0].length), zh: ex.zh, answer: m[0] };
  }
  return null;
}
export function makeQuestion(type: QType, e: Entry): Question {
  if (type === "cloze") {
    const cz = clozeOf(e);
    if (!cz) return makeQuestion("word", e);
    const opts = wordOptions(e).map((o) => (o.correct ? { ...o, text: cz.answer } : o));
    return { type, entry: e, options: opts, cloze: cz };
  }
  if (type === "meaning" || type === "listen") return { type, entry: e, options: meaningOptions(e) };
  if (type === "word") return { type, entry: e, options: wordOptions(e), prompt: meaningLine(e, 2) };
  return { type: "spell", entry: e, options: [], prompt: meaningLine(e, 2) };
}
/** 复习题型轮换：越熟题越难 */
export function reviewType(reps: number, hasCloze: boolean): QType {
  const ladder: QType[] = ["meaning", "listen", "word", hasCloze ? "cloze" : "spell", "spell", hasCloze ? "cloze" : "listen"];
  return ladder[Math.min(ladder.length - 1, Math.max(0, reps - 1)) % ladder.length];
}
