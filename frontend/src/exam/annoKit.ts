// 做题页 / 解析页共用的划词标注：选区状态、各种标注的开关、「不会」（单词 → 生词本，整句 → 句库）。
// 存储由页面决定：做题页存草稿 / 交卷快照（原有接口）；解析页的高亮等走文章标注接口（与精读页共用，见 intensive/study.ts）。
import type { Annotation } from "@/lib/types";
import { currentSelection, rangeOffsets, sentenceAt, sentencesIn, vocabPhrase, type SelInfo } from "./annotate";
import { HL_COLORS, type HlColor } from "@/intensive/study";

export { HL_COLORS, type HlColor };
export type MarkType = Annotation["type"];
/** 页面上的一条标注（偏移都是相对 data-anno-root 的全文偏移） */
export interface VMark {
  id: string; type: MarkType; color?: string | null; note?: string; partId: string;
  scope: string; start: number; end: number; text: string; area?: "text" | "question";
  ukKind?: "word" | "sentence"; si?: number; readonly?: boolean;
}
export interface SentHit { si: number; text: string; start: number; end: number }
export interface SelCtx {
  x: number; y: number; top?: number; bottom?: number; below: boolean; info: SelInfo | null;
  /** 可加入单词本的词或短语（1–6 个词） */ phrase: string | null;
  /** 可查词的单个词 */ word: string | null;
  /** 选区碰到的原文句子（只在原文里有） */ sents: SentHit[];
  /** 选区主要是整句（而不是句中的几个词） */ sentFocus: boolean;
  /** 所在句子，作为单词本里的例句 */ context: string;
}

export interface ViewportBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 读取当前可见视口边界（优先 visualViewport，兼容移动端软键盘/缩放偏移） */
export function viewportBounds(): ViewportBounds {
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  if (vv && vv.width > 0 && vv.height > 0) {
    return { left: vv.offsetLeft || 0, top: vv.offsetTop || 0, width: vv.width, height: vv.height };
  }
  const w = typeof window !== "undefined" ? window.innerWidth : 1024;
  const h = typeof window !== "undefined" ? window.innerHeight : 768;
  return { left: 0, top: 0, width: w, height: h };
}

/** 按真实渲染宽高与视口边界夹紧选区浮层（AnnoMenu），上方空间不足时自动翻转到选区下方 */
export function clampAnnoMenuPos(
  anchor: { x: number; y: number; top?: number; bottom?: number; below?: boolean },
  size: { width: number; height: number },
  vp: ViewportBounds = viewportBounds(),
  margin = 8,
  gap = 8
): { left: number; top: number; below: boolean } {
  const minLeft = vp.left + margin;
  const maxLeft = Math.max(minLeft, vp.left + vp.width - margin - size.width);
  const idealLeft = anchor.x - size.width / 2;
  const left = Math.round(Math.min(Math.max(idealLeft, minLeft), maxLeft));

  const minTop = vp.top + margin;
  const maxTop = Math.max(minTop, vp.top + vp.height - margin - size.height);
  const anchorTop = anchor.top ?? anchor.y;
  const anchorBottom = anchor.bottom ?? anchor.y;
  const spaceAbove = anchorTop - minTop;
  const spaceBelow = (vp.top + vp.height - margin) - anchorBottom;

  let below = Boolean(anchor.below);
  const needed = size.height + gap;
  if (!below && spaceAbove < needed && spaceBelow > spaceAbove) {
    below = true;
  } else if (below && spaceBelow < needed && spaceAbove >= needed) {
    below = false;
  }

  const rawTop = below ? anchorBottom + gap : anchorTop - gap - size.height;
  const top = Math.round(Math.min(Math.max(rawTop, minTop), maxTop));
  return { left, top, below };
}

/** 按真实渲染宽高与视口边界夹紧批注/标注详情浮层（MarkPop），避免水平与底部裁切 */
export function clampPopoverPos(
  anchor: { x: number; y: number; top?: number; bottom?: number },
  size: { width: number; height: number },
  vp: ViewportBounds = viewportBounds(),
  margin = 8,
  gap = 10
): { left: number; top: number } {
  const minLeft = vp.left + margin;
  const maxLeft = Math.max(minLeft, vp.left + vp.width - margin - size.width);
  const left = Math.round(Math.min(Math.max(anchor.x, minLeft), maxLeft));

  const minTop = vp.top + margin;
  const maxTop = Math.max(minTop, vp.top + vp.height - margin - size.height);
  const anchorTop = anchor.top ?? anchor.y;
  const anchorBottom = anchor.bottom ?? anchor.y;
  const belowTop = anchorBottom + gap;
  let rawTop = belowTop;
  if (belowTop + size.height > vp.top + vp.height - margin) {
    const aboveTop = anchorTop - gap - size.height;
    if (aboveTop >= minTop) rawTop = aboveTop;
  }
  const top = Math.round(Math.min(Math.max(rawTop, minTop), maxTop));
  return { left, top };
}

const LABEL: Record<string, string> = { highlight: "高亮", underline: "下划线", wavy: "波浪线", note: "批注" };
export const markLabel = (m: VMark) => (m.type === "unknown" ? (m.ukKind === "sentence" ? "难句" : "不会的词") : m.type === "highlight" ? `${HL_COLORS.find((c) => c.key === m.color)?.label || "黄"}色高亮` : LABEL[m.type] || "标注");
export const overlaps = (m: VMark, scope: string, s: number, e: number) => m.scope === scope && m.start < e && m.end > s;

/** 读取当前选区（scopeSel 之外的选区不算）。原文之外的听力原文没有 data-anno-root，只给查词 / 加生词 */
export function readSelection(scopeSel: string, contextOf?: (el: Element) => string): SelCtx | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const anchor = range.commonAncestorContainer.nodeType === 1 ? (range.commonAncestorContainer as Element) : range.commonAncestorContainer.parentElement;
  if (!anchor?.closest(scopeSel) || anchor.closest(".anno-menu, .mark-pop, input, textarea, select, [contenteditable]")) return null;
  const info = currentSelection();
  const raw = info?.text ?? sel.toString();
  if (!raw.trim()) return null;
  const phrase = vocabPhrase(raw);
  const one = raw.trim();
  const word = /^[A-Za-z][A-Za-z'’-]{1,30}$/.test(one) ? one : null;
  const sents = info && info.area === "text" ? sentencesIn(info).map(({ si, text, start, end }) => ({ si, text, start, end })) : [];
  const covered = sents.length ? Math.min(info!.end, sents[0].end) - Math.max(info!.start, sents[0].start) : 0;
  const sentFocus = sents.length > 1 || (sents.length === 1 && covered >= 0.6 * (sents[0].end - sents[0].start));
  let context = "";
  if (info) context = sentenceContext(info);
  else if (contextOf) context = contextOf(anchor);
  const r = info?.rect || range.getBoundingClientRect();
  const below = r.top < 150;
  return { x: r.left + r.width / 2, y: below ? r.bottom : r.top, top: r.top, bottom: r.bottom, below, info, phrase, word, sents, sentFocus, context };
}
function sentenceContext(info: SelInfo) {
  const s = sentencesIn(info)[0];
  return s ? s.text : sentenceAt(info.root, info.start, info.end);
}

/** 选区上已经有哪些标注（决定按钮是“开”还是“关”） */
export function selFlags(marks: VMark[], sel: SelCtx | null) {
  const i = sel?.info;
  const ov = i ? marks.filter((m) => overlaps(m, i.scope, i.start, i.end)) : [];
  const hl = ov.find((m) => m.type === "highlight");
  const sentUk = !!sel?.sents.length && sel.sents.every((x) => marks.some((m) => m.type === "unknown" && m.ukKind === "sentence" && m.si === x.si && (!i || m.scope === i.scope)));
  return {
    hl: (hl ? hl.color || "yellow" : null) as HlColor | null,
    ul: ov.some((m) => m.type === "underline"), wavy: ov.some((m) => m.type === "wavy"),
    note: ov.find((m) => m.type === "note") || null,
    any: ov.some((m) => m.type !== "unknown"),
    wordUk: ov.find((m) => m.type === "unknown" && m.ukKind !== "sentence") || null,
    sentUk, styled: ov.filter((m) => m.type !== "unknown")
  };
}
export type SelFlags = ReturnType<typeof selFlags>;

/** 点在标注上：取这个位置上所有层的标注（高亮 + 下划线 + 不会 可以叠在一起） */
export function marksAtPoint(target: Element, marks: VMark[]): VMark[] {
  const ids: string[] = [];
  const ic = target.closest<HTMLElement>(".anno-note-ic");
  if (ic?.dataset.anno) ids.push(ic.dataset.anno);
  for (let m = target.closest<HTMLElement>("mark.anno"); m; m = m.parentElement?.closest<HTMLElement>("mark.anno") || null) if (m.dataset.anno && !ids.includes(m.dataset.anno)) ids.push(m.dataset.anno);
  return ids.map((id) => marks.find((x) => x.id === id)).filter((x): x is VMark => !!x);
}

/** 原文里某一句在根内的偏移（整句「不会」画底色用） */
export function sentenceRange(root: Element, si: number): { start: number; end: number; text: string } | null {
  const el = root.querySelector<HTMLElement>(`span.s[data-si="${si}"]`); if (!el) return null;
  const r = document.createRange(); r.selectNodeContents(el);
  const off = rangeOffsets(root, r); if (!off) return null;
  const text = el.textContent || "";
  return { start: off.start, end: off.start + text.trimEnd().length, text: text.trim() };
}

export function toAnno(m: VMark): Annotation {
  return { type: m.type, id: m.id, partId: m.partId, noteContent: m.note || "", color: m.color || undefined, ukKind: m.ukKind, si: m.si,
    rangeInfo: { start: m.start, end: m.end, text: m.text, area: m.area || "text", rootScope: m.scope } } as Annotation;
}
export function fromAnno(a: Annotation): VMark {
  return { id: a.id, type: a.type, color: a.color, note: a.noteContent, partId: a.partId, scope: a.rangeInfo.rootScope, start: a.rangeInfo.start, end: a.rangeInfo.end,
    text: a.rangeInfo.text, area: a.rangeInfo.area as "text" | "question", ukKind: a.type === "unknown" ? a.ukKind || "word" : undefined, si: a.si };
}
