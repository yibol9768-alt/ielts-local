// 选区高亮/笔记：按“根元素内可见文字的字符偏移”记录（不含题号、输入框、拖放行等 data-anno-skip 部分），
// 回显时把对应文字包进 <mark>。只拆分、不合并文本节点（不调用 normalize），避免影响 Vue 的锚点。
import type { Annotation } from "@/lib/types";

const SKIP = "[data-anno-skip], input, textarea, button, select, .bq, .slot";
function textNodes(root: Element): Text[] {
  const out: Text[] = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const p = n.parentElement;
      if (!p || !n.nodeValue) return NodeFilter.FILTER_REJECT;
      if (p.closest(SKIP) && root.contains(p.closest(SKIP))) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n as Text);
  return out;
}
function offsetOf(root: Element, node: Node, off: number): number | null {
  // 把 (node, off) 换算成根内字符偏移；node 可能是元素
  let target: Node = node, tOff = off;
  if (node.nodeType !== Node.TEXT_NODE) {
    const kids = node.childNodes;
    if (off < kids.length) { target = kids[off]; tOff = 0; } else { target = node; tOff = -1; }
  }
  let acc = 0;
  for (const t of textNodes(root)) {
    if (t === target) return acc + Math.min(tOff < 0 ? t.length : tOff, t.length);
    if (target.nodeType !== Node.TEXT_NODE) {
      const pos = target.compareDocumentPosition(t);
      if (tOff >= 0 && (pos & Node.DOCUMENT_POSITION_FOLLOWING || pos & Node.DOCUMENT_POSITION_CONTAINED_BY)) return acc;
      if (tOff < 0 && !(pos & Node.DOCUMENT_POSITION_CONTAINED_BY) && pos & Node.DOCUMENT_POSITION_FOLLOWING) return acc;
    }
    acc += t.length;
  }
  return acc;
}
export interface SelInfo { root: HTMLElement; scope: string; area: "text" | "question"; partId: string; start: number; end: number; text: string; rect: DOMRect }
export function currentSelection(): SelInfo | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  const a = (r.startContainer.nodeType === 1 ? r.startContainer as Element : r.startContainer.parentElement)?.closest("[data-anno-root]") as HTMLElement | null;
  const b = (r.endContainer.nodeType === 1 ? r.endContainer as Element : r.endContainer.parentElement)?.closest("[data-anno-root]") as HTMLElement | null;
  if (!a || a !== b) return null;
  const s = offsetOf(a, r.startContainer, r.startOffset), e = offsetOf(a, r.endContainer, r.endOffset);
  if (s == null || e == null || e <= s) return null;
  const full = textNodes(a).map((t) => t.nodeValue).join("");
  const text = full.slice(s, e);
  if (!text.trim()) return null;
  return { root: a, scope: a.dataset.annoRoot!, area: (a.dataset.annoArea as "text" | "question") || "text", partId: a.dataset.annoPart || "", start: s, end: e, text, rect: r.getBoundingClientRect() };
}
export function clearMarks(root: Element) {
  root.querySelectorAll("mark[data-anno]").forEach((m) => {
    const parent = m.parentNode!;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
  });
}
export function applyMarks(root: Element, anns: Annotation[]) {
  clearMarks(root);
  const sorted = [...anns].sort((x, y) => x.rangeInfo.start - y.rangeInfo.start);
  for (const an of sorted) {
    let acc = 0;
    const { start, end } = an.rangeInfo;
    for (const t of textNodes(root)) {
      const len = t.length, ts = acc, te = acc + len;
      acc = te;
      if (te <= start || ts >= end) continue;
      if (t.parentElement?.closest("mark[data-anno]")) continue; // 已被别的批注包住的部分不重叠处理
      let node = t;
      const a = Math.max(0, start - ts), b = Math.min(len, end - ts);
      if (b < len) node.splitText(b);
      if (a > 0) node = node.splitText(a);
      const m = document.createElement("mark");
      m.dataset.anno = an.id; m.className = an.type === "note" ? "anno nt" : "anno hl";
      node.parentNode!.insertBefore(m, node); m.appendChild(node);
    }
  }
}
export function newAnnoId() { return `an-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }
