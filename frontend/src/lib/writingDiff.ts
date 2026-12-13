// 写作 AI 批改复盘核心算法与导出工具（零外部依赖，纯 TypeScript）
// 包含：标准 LCS 词级/多段落 Diff、升档指标与高频提分表达提取、四项评分短板诊断、
// 同题进步趋势统计、写作目录统计摘要、Markdown 完整复盘档案导出器。
import type { Grade } from "./ai";
import { bandLine, BAND_NOTE, critText, fmtBand } from "./band";
import { dateTime, fmtDuration } from "./format";
import type { WRecord } from "./writing";

// 纯词数统计（与 lib/writing.ts countWords 口径完全一致，避免引入 browser/api 依赖）
const WORD_COUNT_RE = /[£$€¥]?[\p{L}\p{M}\p{N}]+(?:(?:[’'-]|(?<=\p{N})[.,](?=\p{N}))[\p{L}\p{M}\p{N}]+)*/gu;
function countWordsLocal(t: string): number {
  return (String(t || "").match(WORD_COUNT_RE) || []).length;
}

export type DiffOp = "eq" | "del" | "ins";

export interface DiffSegment {
  op: DiffOp;
  text: string;
}

export interface DiffParagraph {
  index: number;
  originalText: string;
  rewriteText: string;
  inline: DiffSegment[];
  original: DiffSegment[];
  rewrite: DiffSegment[];
  changed: boolean;
  restructured: boolean;
  changeRatio: number;
}

export interface UpgradeExpression {
  to: string;
  from?: string;
  kind: "phrase" | "word";
}

export interface EssayDiffStats {
  origWords: number;
  rewWords: number;
  wordDelta: number;
  addedAcademicWords: number;
  addedAcademicList: string[];
  restructuredParagraphs: number;
  totalParagraphs: number;
  changeRatio: number;
}

export interface EssayDiffResult {
  paragraphs: DiffParagraph[];
  stats: EssayDiffStats;
  upgrades: UpgradeExpression[];
}

export interface CriterionAxis {
  key: string;
  shortCode: "TA" | "TR" | "CC" | "LR" | "GRA";
  label: string;
  shortLabel: string;
  band: number | null;
  comment: string;
  nextBandAction: string;
}

export interface CriteriaProfile {
  axes: CriterionAxis[];
  weakest: CriterionAxis | null;
  strongest: CriterionAxis | null;
  allEqual: boolean;
  averageBand: number | null;
  targetBand: number | null;
  weakestGap: number | null;
  weakestAction: string;
}

export interface AttemptTrendPoint {
  attemptId: string;
  index: number;
  at: string;
  words: number;
  elapsed: number;
  band: number | null;
  bandDelta: number | null;
  wordDelta: number | null;
  isCurrent: boolean;
}

export interface AttemptTrendSummary {
  points: AttemptTrendPoint[];
  totalAttempts: number;
  gradedAttempts: number;
  firstBand: number | null;
  latestBand: number | null;
  bestBand: number | null;
  overallDelta: number | null;
}

export interface WritingSummaryStats {
  totalCount: number;
  gradedCount: number;
  task1Count: number;
  task1GradedCount: number;
  task1Avg: number | null;
  task2Count: number;
  task2GradedCount: number;
  task2Avg: number | null;
  latestBand: number | null;
  bestBand: number | null;
  targetBand: number | null;
  gapFromBest: number | null;
  gapFromLatest: number | null;
  reachedTarget: boolean;
}

export interface WritingReportInput {
  title: string;
  task: "task1" | "task2";
  submittedAt?: string;
  elapsedSeconds?: number;
  prompt: string;
  essay: string;
  grade?: Grade | null;
  targetBand?: number | null;
  history?: WRecord[];
  attemptId?: string;
}

// ---------- 常见基础功能词（排除在“新增学术替换词”之外） ----------
const BASIC_STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "else", "when", "while", "where", "who", "whom", "whose",
  "which", "that", "this", "these", "those", "is", "am", "are", "was", "were", "be", "been", "being", "have",
  "has", "had", "do", "does", "did", "will", "would", "shall", "should", "can", "could", "may", "might", "must",
  "to", "of", "in", "on", "at", "by", "for", "with", "from", "into", "onto", "over", "under", "about", "after",
  "before", "between", "through", "during", "without", "within", "against", "among", "around", "across", "along",
  "as", "than", "like", "so", "such", "very", "too", "also", "just", "only", "even", "still", "more", "most",
  "less", "least", "much", "many", "some", "any", "all", "both", "each", "every", "other", "another", "same",
  "not", "no", "nor", "never", "always", "often", "sometimes", "usually", "here", "there", "now", "today",
  "people", "person", "things", "thing", "make", "makes", "made", "making", "take", "takes", "took", "taken",
  "give", "gives", "gave", "given", "get", "gets", "got", "good", "better", "best", "bad", "worse", "worst",
  "big", "small", "great", "new", "old", "high", "low", "long", "short", "first", "second", "third", "last",
  "next", "way", "ways", "time", "times", "year", "years", "work", "works", "working", "think", "thinks",
  "know", "knows", "want", "wants", "need", "needs", "use", "uses", "used", "using", "help", "helps", "because",
  "since", "although", "though", "however", "therefore", "their", "them", "they", "we", "our", "ours", "you",
  "your", "yours", "he", "him", "his", "she", "her", "hers", "it", "its", "my", "mine", "myself", "themselves",
  "ourselves", "itself", "being", "having", "doing", "going", "become", "becomes", "became", "around", "really",
  "actually", "probably", "maybe", "almost", "enough", "already", "together", "different", "important", "problem",
  "problems", "society", "country", "countries", "government", "governments", "world", "money", "children",
  "students", "school", "schools", "number", "numbers", "percent", "percentage", "figure", "figures", "chart",
  "graph", "table"
]);

// 虽短但属于雅思写作典型学术/高分替换词或精准连接词
const HIGH_VALUE_SHORT_WORDS = new Set([
  "albeit", "hence", "thus", "amid", "curb", "spur", "stem", "boom", "soar", "peak", "surge", "vast", "vital",
  "stark", "acute", "shift", "yield", "foster", "hinder", "erode", "entail", "exert", "merit", "pose", "cite",
  "loom", "rift", "tilt", "civic", "urban", "rural", "macro", "micro", "trend", "pace", "gap", "core", "key",
  "scope", "scale", "span", "rate", "share", "drop", "rise", "dip", "halt", "ease", "fuel", "curb", "spur",
  "reap", "bear", "cope", "bias", "norm", "tier", "edge", "bold", "keen", "apt", "raw", "net"
]);

// 常见雅思高分连接词 / 学术短语模式（用于优先提炼高频提分表达）
const DISCOURSE_PHRASE_RE = /\b(in contrast|by contrast|on the other hand|on the contrary|nevertheless|nonetheless|consequently|furthermore|moreover|notably|conversely|correspondingly|subsequently|simultaneously|predominantly|substantially|significantly|considerably|dramatically|marginally|steadily|gradually|in addition|as a result|as a consequence|to a large extent|to a certain extent|from a [\w-]+ perspective|in terms of|with respect to|in light of|owing to|due to|attributed to|plays? a (?:pivotal|crucial|vital|paramount) role|mitigate|alleviate|exacerbate|underscore|substantiate|proliferate|detrimental|indispensable|unprecedented|comprehensive|sustainable|equitable|ubiquitous)\b/i;

const WORD_TOKEN_RE = /^[£$€¥]?[\p{L}\p{M}\p{N}]+(?:[’'-][\p{L}\p{M}\p{N}]+)*$/u;
const SPLIT_TOKEN_RE = /(\s+|[£$€¥]?[\p{L}\p{M}\p{N}]+(?:[’'-][\p{L}\p{M}\p{N}]+)*|[^\s\p{L}\p{M}\p{N}]+)/gu;

interface AtomToken {
  text: string;
  preSpace: string;
  isWord: boolean;
  norm: string;
}

interface TokenizedParagraph {
  tokens: AtomToken[];
  trailingSpace: string;
}

function normalizeNewlines(s: string): string {
  return String(s || "").replace(/\r\n?/g, "\n");
}

/** 拆成非空自然段（兼容双换行或单换行分段） */
export function splitParagraphs(text: string): string[] {
  const norm = normalizeNewlines(text).trim();
  if (!norm) return [];
  const doubleSplit = norm.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);
  if (doubleSplit.length > 1) return doubleSplit;
  return norm.split(/\n+/).map((p) => p.trim()).filter(Boolean);
}

function tokenizeParagraph(text: string): TokenizedParagraph {
  const tokens: AtomToken[] = [];
  let pendingSpace = "";
  const matches = text.match(SPLIT_TOKEN_RE) || [];
  for (const part of matches) {
    if (/^\s+$/.test(part)) {
      pendingSpace += part;
      continue;
    }
    const isWord = WORD_TOKEN_RE.test(part);
    tokens.push({
      text: part,
      preSpace: pendingSpace,
      isWord,
      norm: part
    });
    pendingSpace = "";
  }
  return { tokens, trailingSpace: pendingSpace };
}

function mergeSegments(segs: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const s of segs) {
    if (!s.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.op === s.op) prev.text += s.text;
    else out.push({ op: s.op, text: s.text });
  }
  return out;
}

interface AlignedOp {
  op: DiffOp;
  aIdx?: number;
  bIdx?: number;
}

/** 标准 LCS 算法（先裁剪公共前后缀，使用一维 Uint32Array 保证低内存与稳定性能） */
function lcsTokenOps(a: AtomToken[], b: AtomToken[]): AlignedOp[] {
  let start = 0;
  let endA = a.length;
  let endB = b.length;

  while (start < endA && start < endB && a[start].norm === b[start].norm) {
    start++;
  }
  while (endA > start && endB > start && a[endA - 1].norm === b[endB - 1].norm) {
    endA--;
    endB--;
  }

  const prefix: AlignedOp[] = [];
  for (let i = 0; i < start; i++) prefix.push({ op: "eq", aIdx: i, bIdx: i });

  const suffix: AlignedOp[] = [];
  for (let i = endA, j = endB; i < a.length; i++, j++) {
    suffix.push({ op: "eq", aIdx: i, bIdx: j });
  }

  const m = endA - start;
  const n = endB - start;
  if (m === 0 && n === 0) return prefix.concat(suffix);
  if (m === 0) {
    const mid: AlignedOp[] = [];
    for (let j = start; j < endB; j++) mid.push({ op: "ins", bIdx: j });
    return prefix.concat(mid, suffix);
  }
  if (n === 0) {
    const mid: AlignedOp[] = [];
    for (let i = start; i < endA; i++) mid.push({ op: "del", aIdx: i });
    return prefix.concat(mid, suffix);
  }

  // 超大文本保护：如果剪枝后规模超过 250,000 单元，退回按句切分的粗粒度对齐，绝不阻塞主线程
  if (m * n > 250_000) {
    const mid: AlignedOp[] = [];
    for (let i = start; i < endA; i++) mid.push({ op: "del", aIdx: i });
    for (let j = start; j < endB; j++) mid.push({ op: "ins", bIdx: j });
    return prefix.concat(mid, suffix);
  }

  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    const rowOff = i * stride;
    const nextOff = (i + 1) * stride;
    const ai = a[start + i].norm;
    for (let j = n - 1; j >= 0; j--) {
      if (ai === b[start + j].norm) {
        dp[rowOff + j] = dp[nextOff + j + 1] + 1;
      } else {
        const down = dp[nextOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const mid: AlignedOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[start + i].norm === b[start + j].norm) {
      mid.push({ op: "eq", aIdx: start + i, bIdx: start + j });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      mid.push({ op: "del", aIdx: start + i });
      i++;
    } else {
      mid.push({ op: "ins", bIdx: start + j });
      j++;
    }
  }
  while (i < m) {
    mid.push({ op: "del", aIdx: start + i });
    i++;
  }
  while (j < n) {
    mid.push({ op: "ins", bIdx: start + j });
    j++;
  }

  return prefix.concat(mid, suffix);
}

/** 词级 Diff 单段对照，保证左右双栏无损还原原文本与改写文本 */
export function diffParagraphPair(originalText: string, rewriteText: string, index = 0): DiffParagraph {
  const ta = tokenizeParagraph(originalText);
  const tb = tokenizeParagraph(rewriteText);
  const ops = lcsTokenOps(ta.tokens, tb.tokens);

  const inline: DiffSegment[] = [];
  const original: DiffSegment[] = [];
  const rewrite: DiffSegment[] = [];

  let eqCount = 0;
  let delCount = 0;
  let insCount = 0;

  for (const step of ops) {
    if (step.op === "eq") {
      const aTok = ta.tokens[step.aIdx!];
      const bTok = tb.tokens[step.bIdx!];
      eqCount++;
      original.push({ op: "eq", text: aTok.preSpace + aTok.text });
      rewrite.push({ op: "eq", text: bTok.preSpace + bTok.text });
      inline.push({ op: "eq", text: bTok.preSpace + bTok.text });
    } else if (step.op === "del") {
      const aTok = ta.tokens[step.aIdx!];
      delCount++;
      original.push({ op: "del", text: aTok.preSpace + aTok.text });
      // 行内视图：把前置空格留作普通间隔，只高亮删去的词/标点本身，避免整段红底黏连
      if (aTok.preSpace) inline.push({ op: "eq", text: aTok.preSpace });
      inline.push({ op: "del", text: aTok.text });
    } else {
      const bTok = tb.tokens[step.bIdx!];
      insCount++;
      rewrite.push({ op: "ins", text: bTok.preSpace + bTok.text });
      if (bTok.preSpace) inline.push({ op: "eq", text: bTok.preSpace });
      inline.push({ op: "ins", text: bTok.text });
    }
  }

  if (ta.trailingSpace) original.push({ op: "eq", text: ta.trailingSpace });
  if (tb.trailingSpace) {
    rewrite.push({ op: "eq", text: tb.trailingSpace });
    inline.push({ op: "eq", text: tb.trailingSpace });
  }

  const totalTokens = eqCount + delCount + insCount;
  const changedTokens = delCount + insCount;
  const changeRatio = totalTokens > 0 ? Math.round((changedTokens / totalTokens) * 100) : 0;
  const changed = changedTokens > 0;
  // 判定“句子结构改写段”：段落整体改动率 >= 20% 且同时存在删改，或段落为全新增补/重构
  const restructured =
    (!originalText.trim() && Boolean(rewriteText.trim())) ||
    (delCount > 0 && insCount > 0 && changeRatio >= 20) ||
    changeRatio >= 35;

  return {
    index,
    originalText,
    rewriteText,
    inline: mergeSegments(inline),
    original: mergeSegments(original),
    rewrite: mergeSegments(rewrite),
    changed,
    restructured,
    changeRatio
  };
}

function paragraphWordSet(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z]{2,}/g) || [];
  return new Set(words);
}

function paragraphSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const w of a) if (b.has(w)) hit++;
  return hit / (a.size + b.size - hit);
}

/** 多段落对齐：段数相同直接 1:1；段数不同用序列 DP 按词集合相似度对齐 */
export function alignParagraphs(origParas: string[], rewParas: string[]): Array<{ original: string; rewrite: string }> {
  const m = origParas.length;
  const n = rewParas.length;
  if (m === 0 && n === 0) return [];
  if (m === n) return origParas.map((original, i) => ({ original, rewrite: rewParas[i] }));
  if (m === 0) return rewParas.map((rewrite) => ({ original: "", rewrite }));
  if (n === 0) return origParas.map((original) => ({ original, rewrite: "" }));

  const setsA = origParas.map(paragraphWordSet);
  const setsB = rewParas.map(paragraphWordSet);

  // Needleman-Wunsch 风格对齐：配对得分 = similarity + 0.05，缺口罚分 = 0.08
  const GAP_PENALTY = 0.08;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  const trace: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0)); // 1=diag, 2=up(del), 3=left(ins)

  for (let i = 1; i <= m; i++) {
    dp[i][0] = -i * GAP_PENALTY;
    trace[i][0] = 2;
  }
  for (let j = 1; j <= n; j++) {
    dp[0][j] = -j * GAP_PENALTY;
    trace[0][j] = 3;
  }

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const sim = paragraphSimilarity(setsA[i - 1], setsB[j - 1]);
      const diag = dp[i - 1][j - 1] + (sim >= 0.05 ? sim + 0.06 : -0.15);
      const up = dp[i - 1][j] - GAP_PENALTY;
      const left = dp[i][j - 1] - GAP_PENALTY;
      if (diag >= up && diag >= left) {
        dp[i][j] = diag;
        trace[i][j] = 1;
      } else if (up >= left) {
        dp[i][j] = up;
        trace[i][j] = 2;
      } else {
        dp[i][j] = left;
        trace[i][j] = 3;
      }
    }
  }

  const pairs: Array<{ original: string; rewrite: string }> = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    const dir = trace[i][j];
    if (i > 0 && j > 0 && dir === 1) {
      pairs.push({ original: origParas[i - 1], rewrite: rewParas[j - 1] });
      i--;
      j--;
    } else if (i > 0 && (j === 0 || dir === 2)) {
      pairs.push({ original: origParas[i - 1], rewrite: "" });
      i--;
    } else {
      pairs.push({ original: "", rewrite: rewParas[j - 1] });
      j--;
    }
  }
  return pairs.reverse();
}

function isAcademicWord(raw: string): boolean {
  const clean = raw.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, "");
  if (!clean || !/^[a-z]+(?:-[a-z]+)*$/.test(clean)) return false;
  if (BASIC_STOP_WORDS.has(clean)) return false;
  if (HIGH_VALUE_SHORT_WORDS.has(clean)) return true;
  return clean.length >= 6;
}

function cleanPhraseText(raw: string): string {
  return raw
    .replace(/^[\s,.;:!?'"()[\]—–-]+|[\s,.;:!?'"()[\]—–-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 提炼升档改写中的高价值提分表达（优先提取“原表达 → 升档表达”和学术短语/连接词） */
function extractUpgrades(paragraphs: DiffParagraph[], origWordSet: Set<string>, academicList: string[]): UpgradeExpression[] {
  const seen = new Set<string>();
  const out: UpgradeExpression[] = [];

  const pushUnique = (item: UpgradeExpression) => {
    const key = item.to.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  for (const p of paragraphs) {
    const segs = p.inline;
    for (let i = 0; i < segs.length; i++) {
      const cur = segs[i];
      if (cur.op !== "ins") continue;
      const toClean = cleanPhraseText(cur.text);
      if (!toClean) continue;
      const toWords = toClean.split(/\s+/).filter(Boolean);
      if (toWords.length === 0 || toWords.length > 7) continue;

      // 查看紧邻前一段（或跳过纯空白的 eq 段）是否是对应的删除段
      let fromClean = "";
      const prev1 = segs[i - 1];
      const prev2 = segs[i - 2];
      const delCand = prev1?.op === "del" ? prev1 : prev1?.op === "eq" && /^\s+$/.test(prev1.text) && prev2?.op === "del" ? prev2 : null;
      if (delCand) {
        const fc = cleanPhraseText(delCand.text);
        const fcWords = fc.split(/\s+/).filter(Boolean);
        if (fc && fcWords.length <= 6 && fc.toLowerCase() !== toClean.toLowerCase()) {
          fromClean = fc;
        }
      }

      const hasDiscourse = DISCOURSE_PHRASE_RE.test(toClean);
      const hasNewAcademic = toWords.some((w) => isAcademicWord(w) && !origWordSet.has(w.toLowerCase()));

      if (hasDiscourse || (toWords.length >= 2 && hasNewAcademic)) {
        pushUnique({ to: toClean, ...(fromClean ? { from: fromClean } : {}), kind: "phrase" });
      } else if (toWords.length === 1 && hasNewAcademic && fromClean) {
        pushUnique({ to: toClean, from: fromClean, kind: "word" });
      }
      if (out.length >= 14) break;
    }
    if (out.length >= 14) break;
  }

  // 若短语不足 8 条，用新增高阶学术词补齐
  for (const w of academicList) {
    if (out.length >= 14) break;
    pushUnique({ to: w, kind: "word" });
  }

  return out;
}

/** 计算整篇原文 vs 升档改写范文的完整 Diff、变化指标与高频提分表达 */
export function computeEssayDiff(original: string, rewrite: string): EssayDiffResult {
  const origParas = splitParagraphs(original);
  const rewParas = splitParagraphs(rewrite);
  const aligned = alignParagraphs(origParas, rewParas);
  const paragraphs = aligned.map((pair, idx) => diffParagraphPair(pair.original, pair.rewrite, idx));

  const origWords = countWordsLocal(original);
  const rewWords = countWordsLocal(rewrite);
  const wordDelta = rewWords - origWords;

  const origWordSet = new Set((original.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) || []));
  const academicSeen = new Set<string>();
  const addedAcademicList: string[] = [];

  let totalSegWords = 0;
  let changedSegWords = 0;

  for (const p of paragraphs) {
    for (const seg of p.inline) {
      const words = seg.text.match(/[a-zA-Z]+(?:-[a-zA-Z]+)*/g) || [];
      totalSegWords += words.length;
      if (seg.op !== "eq") changedSegWords += words.length;
      if (seg.op === "ins") {
        for (const w of words) {
          const low = w.toLowerCase();
          if (origWordSet.has(low) || academicSeen.has(low)) continue;
          if (isAcademicWord(w)) {
            academicSeen.add(low);
            addedAcademicList.push(low);
          }
        }
      }
    }
  }

  const restructuredParagraphs = paragraphs.filter((p) => p.restructured).length;
  const changeRatio = totalSegWords > 0 ? Math.min(100, Math.round((changedSegWords / totalSegWords) * 100)) : 0;
  const upgrades = extractUpgrades(paragraphs, origWordSet, addedAcademicList);

  return {
    paragraphs,
    stats: {
      origWords,
      rewWords,
      wordDelta,
      addedAcademicWords: addedAcademicList.length,
      addedAcademicList,
      restructuredParagraphs,
      totalParagraphs: paragraphs.length,
      changeRatio
    },
    upgrades
  };
}

/** 生成“一键复制高频提分表达”的纯文本清单 */
export function formatExpressionsForCopy(
  upgrades: UpgradeExpression[],
  refExpressions?: { en: string; zh?: string }[]
): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const u of upgrades) {
    const key = u.to.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(u.from ? `- ${u.from} → ${u.to}` : `- ${u.to}`);
  }
  for (const rx of refExpressions || []) {
    if (lines.length >= 20) break;
    const en = String(rx.en || "").trim();
    if (!en || seen.has(en.toLowerCase())) continue;
    seen.add(en.toLowerCase());
    lines.push(rx.zh ? `- ${en}（${rx.zh}）` : `- ${en}`);
  }
  return lines.join("\n");
}

// ---------- 官方四项标准标准化与短板诊断 ----------
const DEFAULT_NEXT_ACTION: Record<CriterionAxis["shortCode"], string> = {
  TA: "先在开头段后写清总览（Overview），正文只挑关键极值与对比趋势，避免逐项报流水账。",
  TR: "审清题干每个子问题，主体段首句亮明分论点，并用具体例子或因果链把论证展开到位。",
  CC: "控制每段只讲一个核心观点，用指代和逻辑过渡替代生硬的 Firstly/Secondly 机械衔接。",
  LR: "把高频笼统词（good/bad/very/many）替换为准确学术搭配，注意词性搭配与拼写准确。",
  GRA: "有意识混合使用定语/状语从句、非谓语与倒装结构，交卷前重点检查主谓一致、时态和冠词。"
};

function readScore(scores: Record<string, number | null> | undefined, keys: string[]): number | null {
  if (!scores) return null;
  for (const k of keys) {
    const v = scores[k];
    if (v != null && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

function readFeedback(
  fb: Grade["criterionFeedback"] | undefined,
  keys: string[]
): { comment: string; nextBandAction: string } {
  if (!fb) return { comment: "", nextBandAction: "" };
  for (const k of keys) {
    const row = fb[k];
    if (row) {
      return {
        comment: String(row.comment || "").trim(),
        nextBandAction: String(row.nextBandAction || "").trim()
      };
    }
  }
  return { comment: "", nextBandAction: "" };
}

export function buildCriteriaProfile(
  scores: Record<string, number | null> | undefined,
  task: "task1" | "task2",
  criterionFeedback?: Grade["criterionFeedback"],
  targetBand?: number | null
): CriteriaProfile {
  const isT1 = task === "task1";
  const taskKeys = isT1 ? ["taskAchievement", "taskResponse"] : ["taskResponse", "taskAchievement"];
  const taskFb = readFeedback(criterionFeedback, taskKeys);
  const ccFb = readFeedback(criterionFeedback, ["coherenceAndCohesion"]);
  const lrFb = readFeedback(criterionFeedback, ["lexicalResource"]);
  const graFb = readFeedback(criterionFeedback, ["grammaticalRangeAndAccuracy"]);

  const axes: CriterionAxis[] = [
    {
      key: isT1 ? "taskAchievement" : "taskResponse",
      shortCode: isT1 ? "TA" : "TR",
      label: isT1 ? "任务完成" : "任务回应",
      shortLabel: isT1 ? "任务完成" : "任务回应",
      band: readScore(scores, taskKeys),
      comment: taskFb.comment,
      nextBandAction: taskFb.nextBandAction
    },
    {
      key: "coherenceAndCohesion",
      shortCode: "CC",
      label: "连贯与衔接",
      shortLabel: "连贯衔接",
      band: readScore(scores, ["coherenceAndCohesion"]),
      comment: ccFb.comment,
      nextBandAction: ccFb.nextBandAction
    },
    {
      key: "lexicalResource",
      shortCode: "LR",
      label: "词汇多样性",
      shortLabel: "词汇丰富",
      band: readScore(scores, ["lexicalResource"]),
      comment: lrFb.comment,
      nextBandAction: lrFb.nextBandAction
    },
    {
      key: "grammaticalRangeAndAccuracy",
      shortCode: "GRA",
      label: "语法多样性与准确性",
      shortLabel: "语法准确",
      band: readScore(scores, ["grammaticalRangeAndAccuracy"]),
      comment: graFb.comment,
      nextBandAction: graFb.nextBandAction
    }
  ];

  const valid = axes.filter((a) => a.band != null) as Array<CriterionAxis & { band: number }>;
  const target = targetBand != null && Number.isFinite(Number(targetBand)) && Number(targetBand) > 0
    ? Number(targetBand)
    : null;

  if (!valid.length) {
    return {
      axes,
      weakest: null,
      strongest: null,
      allEqual: false,
      averageBand: null,
      targetBand: target,
      weakestGap: null,
      weakestAction: ""
    };
  }

  let minBand = valid[0].band;
  let maxBand = valid[0].band;
  for (const a of valid) {
    if (a.band < minBand) minBand = a.band;
    if (a.band > maxBand) maxBand = a.band;
  }

  const tiedMin = valid.filter((a) => a.band === minBand);
  // 若并列最低，优先选择带具体 nextBandAction 的维度
  const weakest = tiedMin.find((a) => a.nextBandAction) || tiedMin[0];
  const strongest = valid.find((a) => a.band === maxBand) || valid[0];
  const allEqual = valid.length > 1 && Math.abs(maxBand - minBand) < 0.001;
  const avg = Number((valid.reduce((s, a) => s + a.band, 0) / valid.length).toFixed(2));
  const weakestGap = target != null ? Number((target - weakest.band).toFixed(1)) : null;
  const weakestAction = weakest.nextBandAction || DEFAULT_NEXT_ACTION[weakest.shortCode];

  return {
    axes,
    weakest,
    strongest,
    allEqual,
    averageBand: avg,
    targetBand: target,
    weakestGap,
    weakestAction
  };
}

// ---------- 同题历次进步趋势 ----------
function timeMs(at?: string): number {
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? t : 0;
}

export function buildAttemptTrend(hist: WRecord[], currentAttemptId?: string): AttemptTrendSummary {
  const asc = [...hist].sort((a, b) => timeMs(a.at) - timeMs(b.at));
  const points: AttemptTrendPoint[] = [];
  let prevGradedBand: number | null = null;
  let prevWords: number | null = null;

  for (let i = 0; i < asc.length; i++) {
    const h = asc[i];
    const band = h.band != null && Number.isFinite(Number(h.band)) ? Number(h.band) : null;
    const bandDelta = band != null && prevGradedBand != null ? Number((band - prevGradedBand).toFixed(1)) : null;
    const wordDelta = prevWords != null ? h.words - prevWords : null;
    if (band != null) prevGradedBand = band;
    prevWords = h.words;
    points.push({
      attemptId: h.attemptId,
      index: i + 1,
      at: h.at,
      words: h.words,
      elapsed: h.elapsed,
      band,
      bandDelta,
      wordDelta,
      isCurrent: Boolean(currentAttemptId && h.attemptId === currentAttemptId)
    });
  }

  const graded = points.filter((p) => p.band != null) as Array<AttemptTrendPoint & { band: number }>;
  const firstBand = graded.length ? graded[0].band : null;
  const latestBand = graded.length ? graded[graded.length - 1].band : null;
  const bestBand = graded.length ? Math.max(...graded.map((p) => p.band)) : null;
  const overallDelta = graded.length >= 2 ? Number((latestBand! - firstBand!).toFixed(1)) : null;

  return {
    points,
    totalAttempts: points.length,
    gradedAttempts: graded.length,
    firstBand,
    latestBand,
    bestBand,
    overallDelta
  };
}

// ---------- 写作列表页商业统计摘要 ----------
export function computeWritingSummary(hist: WRecord[], targetBand?: number | null): WritingSummaryStats {
  const validTarget = targetBand != null && Number.isFinite(Number(targetBand)) && Number(targetBand) > 0
    ? Number(targetBand)
    : null;

  let task1Count = 0;
  let task2Count = 0;
  const t1Bands: number[] = [];
  const t2Bands: number[] = [];
  const allGraded: Array<{ band: number; at: number }> = [];

  for (const h of hist) {
    const band = h.band != null && Number.isFinite(Number(h.band)) ? Number(h.band) : null;
    if (h.task === "task1") {
      task1Count++;
      if (band != null) t1Bands.push(band);
    } else {
      task2Count++;
      if (band != null) t2Bands.push(band);
    }
    if (band != null) allGraded.push({ band, at: timeMs(h.at) });
  }

  allGraded.sort((a, b) => b.at - a.at);
  const avg = (arr: number[]) => (arr.length ? Number((arr.reduce((s, x) => s + x, 0) / arr.length).toFixed(1)) : null);
  const latestBand = allGraded.length ? allGraded[0].band : null;
  const bestBand = allGraded.length ? Math.max(...allGraded.map((x) => x.band)) : null;
  const gapFromBest = validTarget != null && bestBand != null ? Number((validTarget - bestBand).toFixed(1)) : null;
  const gapFromLatest = validTarget != null && latestBand != null ? Number((validTarget - latestBand).toFixed(1)) : null;

  return {
    totalCount: hist.length,
    gradedCount: allGraded.length,
    task1Count,
    task1GradedCount: t1Bands.length,
    task1Avg: avg(t1Bands),
    task2Count,
    task2GradedCount: t2Bands.length,
    task2Avg: avg(t2Bands),
    latestBand,
    bestBand,
    targetBand: validTarget,
    gapFromBest,
    gapFromLatest,
    reachedTarget: validTarget != null && bestBand != null && bestBand >= validTarget
  };
}

// ---------- Markdown 完整复盘档案导出 ----------
const ANN_TYPE_ZH: Record<string, string> = {
  grammar: "语法",
  vocabulary: "用词",
  lexical: "用词",
  logic: "逻辑",
  coherence: "衔接",
  spelling: "拼写",
  task: "切题",
  punctuation: "标点"
};

export function buildReportFilename(title: string, task: "task1" | "task2", submittedAt?: string): string {
  const safeTitle = String(title || "writing-review")
    .replace(/[\\/:*?"<>|\r\n]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "writing-review";
  const datePart = (() => {
    const ms = submittedAt ? Date.parse(submittedAt) : NaN;
    const d = Number.isFinite(ms) ? new Date(ms) : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  })();
  return `IELTS-${task === "task1" ? "Task1" : "Task2"}-${safeTitle}-${datePart}.md`;
}

function renderInlineMarkdownDiff(segs: DiffSegment[]): string {
  return segs
    .map((seg) => {
      if (seg.op === "eq") return seg.text;
      if (seg.op === "del") return `~~${seg.text}~~`;
      return `**${seg.text}**`;
    })
    .join("");
}

export function buildWritingMarkdownReport(input: WritingReportInput): string {
  const taskLabel = input.task === "task1" ? "Task 1 · 小作文" : "Task 2 · 大作文";
  const words = countWordsLocal(input.essay || "");
  const lines: string[] = [];

  lines.push(`# 雅思写作复盘报告：${input.title || "写作复盘"}`);
  lines.push("");
  lines.push(`- **题型**：${taskLabel}`);
  if (input.submittedAt) lines.push(`- **作答时间**：${dateTime(input.submittedAt)}`);
  if (input.elapsedSeconds != null) lines.push(`- **作答用时**：${fmtDuration(input.elapsedSeconds)}`);
  lines.push(`- **作文字数**：${words} 词`);
  if (input.grade) {
    lines.push(`- **AI 估分**：${bandLine(input.grade)}`);
  } else {
    lines.push(`- **AI 估分**：暂未批改`);
  }
  if (input.targetBand != null && Number.isFinite(input.targetBand)) {
    lines.push(`- **目标分数**：${fmtBand(input.targetBand)}`);
  }
  lines.push("");

  // 题目
  lines.push("## 题目");
  lines.push("");
  lines.push(input.prompt?.trim() ? input.prompt.trim() : "（无题干内容）");
  lines.push("");

  // 官方四项标准
  if (input.grade) {
    const profile = buildCriteriaProfile(input.grade.scores, input.task, input.grade.criterionFeedback, input.targetBand);
    lines.push("## 官方四项评分标准");
    lines.push("");
    lines.push("| 评分维度 | 代码 | 估分 | 讲评与提分建议 |");
    lines.push("| --- | :---: | :---: | --- |");
    for (const ax of profile.axes) {
      const isWeak = profile.weakest?.key === ax.key && !profile.allEqual;
      const nameCell = isWeak ? `**${ax.label}（短板）**` : ax.label;
      const fbParts: string[] = [];
      if (ax.comment) fbParts.push(ax.comment.replace(/\|/g, "｜").replace(/\n+/g, " "));
      if (ax.nextBandAction) fbParts.push(`下一步：${ax.nextBandAction.replace(/\|/g, "｜").replace(/\n+/g, " ")}`);
      lines.push(`| ${nameCell} | ${ax.shortCode} | ${critText(ax.band)} | ${fbParts.join(" ") || "—"} |`);
    }
    lines.push("");
    if (profile.weakest) {
      lines.push(`> **短板聚焦**：${profile.weakest.label}（${profile.weakest.shortCode}，${critText(profile.weakest.band)}）—— ${profile.weakestAction}`);
      lines.push("");
    }
  }

  // 原文
  lines.push("## 我的作文");
  lines.push("");
  lines.push(input.essay?.trim() ? input.essay.trim() : "（空）");
  lines.push("");

  // 逐句批注
  if (input.grade?.annotations?.length) {
    lines.push(`## 逐句批注（${input.grade.annotations.length} 处）`);
    lines.push("");
    input.grade.annotations.forEach((a, idx) => {
      const excerpt = input.essay.slice(a.start, a.end).replace(/\s+/g, " ").trim();
      const typeZh = ANN_TYPE_ZH[a.type] || a.type;
      lines.push(`${idx + 1}. **[${typeZh}]** ${excerpt ? `“${excerpt}”` : ""}`);
      if (a.comment) lines.push(`   - 分析：${a.comment}`);
      if (a.suggestion) lines.push(`   - 建议：${a.suggestion}`);
    });
    lines.push("");
  }

  // 升档改写对照
  if (input.grade?.rewrite?.trim()) {
    const diff = computeEssayDiff(input.essay || "", input.grade.rewrite);
    const deltaSign = diff.stats.wordDelta > 0 ? `+${diff.stats.wordDelta}` : `${diff.stats.wordDelta}`;
    lines.push("## 升档改写对照（保持原意，升一档）");
    lines.push("");
    lines.push(
      `- 词数变化：${diff.stats.origWords} → ${diff.stats.rewWords} 词（${deltaSign}）` +
      ` · 新增学术替换词：+${diff.stats.addedAcademicWords} 个` +
      ` · 句子结构改写：${diff.stats.restructuredParagraphs} / ${diff.stats.totalParagraphs} 段`
    );
    lines.push("");
    if (diff.upgrades.length) {
      lines.push("### 高频提分表达");
      lines.push("");
      lines.push(formatExpressionsForCopy(diff.upgrades));
      lines.push("");
    }
    lines.push("### 逐段改写高亮（~~删除~~ / **新增**）");
    lines.push("");
    for (const p of diff.paragraphs) {
      lines.push(`> **第 ${p.index + 1} 段**：${renderInlineMarkdownDiff(p.inline)}`);
      lines.push("");
    }
    lines.push("### 纯净升档范文");
    lines.push("");
    lines.push(input.grade.rewrite.trim());
    lines.push("");
  }

  // 提分清单
  if (input.grade?.improvementChecklist?.length) {
    lines.push("## 提分清单");
    lines.push("");
    input.grade.improvementChecklist.forEach((item, idx) => {
      lines.push(`${idx + 1}. ${item}`);
    });
    lines.push("");
  }

  // 同题历次进步记录
  if (input.history && input.history.length >= 2) {
    const trend = buildAttemptTrend(input.history, input.attemptId);
    lines.push("## 同题历次进步记录");
    lines.push("");
    lines.push("| 次数 | 时间 | 字数 | 用时 | 估分 | 较上次变化 |");
    lines.push("| :---: | --- | :---: | :---: | :---: | :---: |");
    for (const pt of trend.points) {
      const deltaStr = pt.bandDelta == null
        ? "—"
        : pt.bandDelta > 0
          ? `+${pt.bandDelta.toFixed(1)}`
          : pt.bandDelta.toFixed(1);
      const curTag = pt.isCurrent ? "（本次）" : "";
      lines.push(`| 第 ${pt.index} 次${curTag} | ${dateTime(pt.at)} | ${pt.words} 词 | ${fmtDuration(pt.elapsed)} | ${pt.band != null ? `约 ${fmtBand(pt.band)}` : "未改"} | ${deltaStr} |`);
    }
    lines.push("");
  }

  lines.push("---");
  lines.push(`*${input.grade?.disclaimer || "AI 评分仅供参考"} · ${BAND_NOTE}*`);
  return lines.join("\n");
}

/** 触发浏览器下载 Markdown 文件（在无 DOM 或测试环境中安全返回 false） */
export function downloadMarkdownFile(filename: string, content: string): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return false;
  }
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
