// 选区高亮/笔记：按“根元素内可见文字的字符偏移”记录（不含题号、输入框、拖放行等 data-anno-skip 部分），
// 回显时把对应文字包进 <mark>。只拆分、不合并文本节点（不调用 normalize），避免影响 Vue 的锚点。
import type { Annotation } from "@/lib/types";

const SKIP = "[data-anno-skip], [data-anno-ignore], input, textarea, button, select, .bq, .slot, .ra";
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
  root.querySelectorAll(".anno-note-ic").forEach((b) => b.remove());
  root.querySelectorAll("mark[data-anno]").forEach((m) => {
    const parent = m.parentNode!;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
  });
}
// 每种标注是一层：同层不重叠（先到先得），不同层可以叠（高亮 + 下划线 + 「不会」）
const LAYER: Record<Annotation["type"], string> = { highlight: "bg", note: "nt", underline: "ul", wavy: "wavy", unknown: "uk" };
const layerOf = (an: Annotation) => (an.type === "unknown" && an.ukKind === "sentence" ? "uks" : LAYER[an.type] || "bg");
function markClass(an: Annotation) {
  switch (an.type) {
    case "note": return "anno nt";
    case "underline": return "anno ul";
    case "wavy": return "anno wavy";
    case "unknown": return an.ukKind === "sentence" ? "anno uk uks" : "anno uk";
    default: return `anno hl c-${an.color || "yellow"}`;
  }
}
export function applyMarks(root: Element, anns: Annotation[]) {
  clearMarks(root);
  const sorted = [...anns].sort((x, y) => x.rangeInfo.start - y.rangeInfo.start || (y.rangeInfo.end - y.rangeInfo.start) - (x.rangeInfo.end - x.rangeInfo.start)); // 长的先包，短的叠在里面
  for (const an of sorted) {
    let acc = 0, last: HTMLElement | null = null;
    const { start, end } = an.rangeInfo;
    const layer = layerOf(an);
    for (const t of textNodes(root)) {
      const len = t.length, ts = acc, te = acc + len;
      acc = te;
      if (te <= start || ts >= end) continue;
      if (t.parentElement?.closest(`mark[data-layer="${layer}"]`)) continue;
      let node = t;
      const a = Math.max(0, start - ts), b = Math.min(len, end - ts);
      if (b < len) node.splitText(b);
      if (a > 0) node = node.splitText(a);
      const m = document.createElement("mark");
      m.dataset.anno = an.id; m.dataset.layer = layer; m.className = markClass(an);
      if (an.type === "unknown") m.title = an.ukKind === "sentence" ? "难句（已在句库），点一下可以取消" : "不会的词（已在单词本），点一下可以取消";
      node.parentNode!.insertBefore(m, node); m.appendChild(node);
      last = m;
    }
    // 批注：在标注末尾放一个小图标，点开看 / 编辑（按钮不算原文字符，见 SKIP）
    if (an.type === "note" && last) {
      const ic = document.createElement("button");
      ic.type = "button"; ic.className = "anno-note-ic"; ic.dataset.anno = an.id; ic.dataset.annoSkip = "";
      ic.setAttribute("aria-label", an.noteContent ? `查看批注：${an.noteContent.slice(0, 40)}` : "查看批注");
      ic.title = an.noteContent || "批注";
      ic.innerHTML = '<svg class="ic xs" aria-hidden="true"><use href="#i-note"/></svg>';
      last.after(ic);
    }
  }
}
/** 一个 Range 在根里的字符偏移 */
export function rangeOffsets(root: Element, r: Range): { start: number; end: number } | null {
  const s = offsetOf(root, r.startContainer, r.startOffset), e = offsetOf(root, r.endContainer, r.endOffset);
  return s == null || e == null || e <= s ? null : { start: s, end: e };
}
/** 选区碰到的原文句子（Passage 里的 span.s[data-si]），最多 3 句；每句给出根内偏移 */
export function sentencesIn(info: SelInfo): { si: number; el: HTMLElement; text: string; start: number; end: number }[] {
  const sel = window.getSelection(); if (!sel?.rangeCount) return [];
  const r = sel.getRangeAt(0);
  const hit: { si: number; el: HTMLElement; text: string; start: number; end: number; overlap: number }[] = [];
  for (const el of info.root.querySelectorAll<HTMLElement>("span.s[data-si]")) {
    if (!r.intersectsNode(el)) continue;
    const rr = document.createRange(); rr.selectNodeContents(el);
    const off = rangeOffsets(info.root, rr); if (!off) continue;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    const end = off.start + (el.textContent || "").trimEnd().length;
    hit.push({ si: Number(el.dataset.si), el, text, start: off.start, end, overlap: Math.min(end, info.end) - Math.max(off.start, info.start) });
  }
  // 跨句选区：首尾只擦到一两个字符的句子不算；只碰到一句时就是这一句
  const out = hit.length > 1 ? hit.filter((x) => x.overlap >= Math.min(8, x.text.length / 2)) : hit;
  return out.slice(0, 3).map(({ overlap: _o, ...x }) => x);
}
export function newAnnoId() { return `an-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }

/** 可以标“不会”的选区：1–6 个英文词（含连字符、撇号），不超过 60 个字符 */
export function vocabPhrase(t: string): string | null {
  const w = t.trim().replace(/\s+/g, " ").replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
  return w && w.length <= 60 && /^[A-Za-z][A-Za-z'’-]*(?: [A-Za-z][A-Za-z'’-]*){0,5}$/.test(w) ? w : null;
}
/** 选区所在的整句（作为单词本里的例句语境）；遇到句末标点或换了一个段落/标题（块元素）就停 */
export function sentenceAt(root: Element, start: number, end: number): string {
  let full = ""; const breaks = new Set<number>(); let prev: Element | null | undefined;
  for (const t of textNodes(root)) {
    const blk = t.parentElement?.closest("p, h1, h2, h3, h4, h5, h6, li, td, th, dd, dt, div") || null;
    if (full && blk !== prev) breaks.add(full.length);
    prev = blk; full += t.nodeValue;
  }
  const stop = /[.!?。！？\n]/;
  let a = start, b = end;
  while (a > 0 && !breaks.has(a) && !stop.test(full[a - 1])) a--;
  while (b < full.length && !breaks.has(b) && !stop.test(full[b])) b++;
  if (b < full.length && !breaks.has(b)) b++; // 带上句末标点
  return full.slice(a, b).replace(/\s+/g, " ").trim().slice(0, 400);
}
