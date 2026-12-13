// 根层永不滚动：html / body / #app / 外层布局（侧栏、主区、各页根节点）锁死在窗口里，
// 所有“定位到某处”只滚最近的内容容器。不要直接用 el.scrollIntoView() 或不带 preventScroll 的 el.focus()：
// 它们会顺着祖先链把 overflow:hidden 的外层布局甚至整个文档也滚走（Mac 0.2.0 上顶栏被顶出窗口就是这样来的）。
const SCROLLABLE = /(auto|scroll|overlay)/;

/** 最近的可滚动内容容器（overflow-y 为 auto/scroll 且确实有内容可滚）；到 body 为止 */
export function scrollParent(el: Element | null | undefined): HTMLElement | null {
  for (let p = el?.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (SCROLLABLE.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return null;
}

type Block = "nearest" | "center" | "start";
/** 只滚内容容器，把 el 带到可见处。margin：离容器上下边缘至少留多少像素 */
export function reveal(el: Element | null | undefined, opts: { block?: Block; behavior?: ScrollBehavior; margin?: number } = {}) {
  if (!el) return;
  const box = scrollParent(el);
  if (!box) return;
  const { block = "nearest", behavior = "auto", margin = 0 } = opts;
  const r = el.getBoundingClientRect(); const b = box.getBoundingClientRect();
  const top = b.top + box.clientTop; const h = box.clientHeight;
  let d = 0;
  if (block === "start") d = r.top - top - margin;
  else if (block === "center") d = r.top + r.height / 2 - (top + h / 2);
  else if (r.top < top + margin) d = r.top - top - margin;
  else if (r.bottom > top + h - margin) d = Math.min(r.bottom - (top + h - margin), r.top - top - margin);
  if (Math.abs(d) >= 1) {
    const next = Math.max(0, box.scrollTop + d);
    if (typeof box.scrollTo === "function") box.scrollTo({ top: next, behavior });
    else box.scrollTop = next;
  }
}

/** 聚焦但不让浏览器自己滚祖先链；需要时只滚内容容器到可见 */
export function focusIn(el: Element | null | undefined, opts: { select?: boolean; reveal?: Block | false } = {}) {
  const e = el as HTMLElement | null | undefined;
  if (!e?.focus) return;
  e.focus({ preventScroll: true });
  if (opts.select && "select" in e) (e as HTMLInputElement).select();
  if (opts.reveal !== false) reveal(e, { block: opts.reveal || "nearest", margin: 12 });
}

const LAYOUT = "#app, #app > *, .app, .app-main, .app-main > *, .sidebar";
function resetRoot() {
  const se = document.scrollingElement as HTMLElement | null;
  if (se && (se.scrollTop || se.scrollLeft)) { se.scrollTop = 0; se.scrollLeft = 0; }
  if (document.body.scrollTop) document.body.scrollTop = 0;
  for (const el of document.querySelectorAll<HTMLElement>(LAYOUT)) {
    if (!(el.scrollTop || el.scrollLeft)) continue;
    if (SCROLLABLE.test(getComputedStyle(el).overflowY)) continue;
    el.scrollTop = 0;
    el.scrollLeft = 0;
  }
}
/** 切页后把普通内容滚动容器拉回顶部（标了 data-preserve-scroll 的容器如题库列表保持原样） */
export function resetPageScroll(root: ParentNode | null = document.querySelector(".app-main")) {
  resetRoot();
  if (!root) return;
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    if (!(el.scrollTop || el.scrollLeft)) continue;
    if (el.hasAttribute("data-preserve-scroll")) continue;
    if (SCROLLABLE.test(getComputedStyle(el).overflowY)) {
      el.scrollTop = 0;
      el.scrollLeft = 0;
    }
  }
}
/** 兜底：万一还有代码（或浏览器）把根文档、外层布局滚了，立刻拉回原位 */
export function installRootScrollGuard() {
  window.addEventListener("scroll", resetRoot, { passive: true });
  document.addEventListener("scroll", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement) || !(t.scrollTop || t.scrollLeft) || !t.matches(LAYOUT)) return;
    if (SCROLLABLE.test(getComputedStyle(t).overflowY)) return; // 本身就是内容滚动区（个别页面根节点）
    t.scrollTop = 0; t.scrollLeft = 0;
  }, { capture: true, passive: true });
  resetRoot();
}
export { resetRoot };
