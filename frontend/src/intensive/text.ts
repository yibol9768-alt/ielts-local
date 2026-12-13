// 精读页的文本工具：分词、按区间切片渲染、选区换算成句内字符偏移。
export interface Tok { s: number; e: number; t: string; low: string }

const WORD_RE = /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g;
export function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(WORD_RE)) out.push({ s: m.index!, e: m.index! + m[0].length, t: m[0], low: m[0].toLowerCase().replace(/’/g, "'") });
  return out;
}
export const isWordish = (w: string) => /^[A-Za-z][A-Za-z'’-]{0,40}$/.test(w);
/** 可加入单词本的短语：1–6 个英文词 */
export function vocabPhrase(raw: string): string | null {
  const w = raw.replace(/\s+/g, " ").trim().replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
  if (!w) return null;
  const parts = w.split(" ");
  return parts.length <= 6 && parts.every((p) => /^[A-Za-z][A-Za-z'’-]*$/.test(p)) ? w : null;
}

/** 一段文字上叠加的区间（标注、生词、搜索命中） */
export interface Span { s: number; e: number; cls: string; id?: string; word?: string }
export interface Piece { s: number; e: number; t: string; cls: string[]; ids: string[]; word?: string }
/** 按所有区间的边界把文字切片；每片带上覆盖它的类名。切片拼起来与原文完全一致（选区偏移依赖这一点） */
export function pieces(text: string, spans: Span[]): Piece[] {
  const cuts = new Set<number>([0, text.length]);
  for (const x of spans) { if (x.e > x.s) { cuts.add(Math.max(0, x.s)); cuts.add(Math.min(text.length, x.e)); } }
  const pts = [...cuts].sort((a, b) => a - b);
  const out: Piece[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const s = pts[i], e = pts[i + 1]; if (e <= s) continue;
    const cov = spans.filter((x) => x.s <= s && x.e >= e && x.e > x.s);
    out.push({ s, e, t: text.slice(s, e), cls: [...new Set(cov.map((x) => x.cls))], ids: cov.filter((x) => x.id).map((x) => x.id!), word: cov.find((x) => x.word)?.word });
  }
  return out;
}

/** 页面上一点（选区端点）→ 所在句号与句内偏移。句子文字放在 .ir-st[data-si] 里，里面只有原文 */
export function pointInSentence(node: Node, off: number): { si: number; o: number; el: HTMLElement } | null {
  const el = (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest?.(".ir-st") as HTMLElement | null;
  if (!el) return null;
  const r = document.createRange(); r.setStart(el, 0);
  try { r.setEnd(node, off); } catch { return null; }
  return { si: Number(el.dataset.si), o: r.toString().length, el };
}

/** 大小写不敏感地找出所有出现位置（整词优先：两侧不是字母） */
export function findAll(text: string, q: string, wholeWord = false): [number, number][] {
  const out: [number, number][] = []; if (!q) return out;
  const low = text.toLowerCase(), n = q.toLowerCase();
  let i = low.indexOf(n);
  while (i >= 0) {
    const okL = !wholeWord || i === 0 || !/[a-z]/i.test(text[i - 1]);
    const okR = !wholeWord || i + n.length >= text.length || !/[a-z]/i.test(text[i + n.length]);
    if (okL && okR) out.push([i, i + n.length]);
    i = low.indexOf(n, i + Math.max(1, n.length));
  }
  return out;
}

/** 原版逐句译文 → 按句显示；对不上（命中不到六成句子）时退化为整段译文（按 paragraphIndex 归段，没有段号就整篇一段） */
export function alignZh(sentIdx: number[], list: { sentenceIndex?: number | null; paragraphIndex?: number | null; zhText?: string | null }[]):
  { kind: "sentence"; zh: Record<number, string> } | { kind: "para"; paraZh: Record<number, string> } | { kind: "none" } {
  const rows = list.filter((x) => x?.zhText);
  if (!rows.length) return { kind: "none" };
  const zh: Record<number, string> = {};
  for (const x of rows) if (x.sentenceIndex != null) zh[Number(x.sentenceIndex)] = x.zhText!;
  if (sentIdx.filter((i) => zh[i]).length >= sentIdx.length * 0.6) return { kind: "sentence", zh };
  const paraZh: Record<number, string> = {};
  for (const x of rows) { const pi = Number.isFinite(Number(x.paragraphIndex)) && x.paragraphIndex != null ? Number(x.paragraphIndex) : 0; paraZh[pi] = (paraZh[pi] || "") + x.zhText; }
  return { kind: "para", paraZh };
}
