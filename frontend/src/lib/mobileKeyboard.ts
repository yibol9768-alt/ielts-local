import { reveal } from "./scroll";

// 手机竖屏（≤720px）的软键盘处理；桌面版窗口最小 1024px，这里的逻辑不会生效。
// index.html 的 interactive-widget=resizes-content 让键盘弹出时布局视口变矮（各页的 flex 布局跟着收），
// 这里再做两件事：聚焦的输入框滚到可见处；键盘打开时给根元素打 data-kb，底部标签栏让位。
const isField = (el: Element | null): el is HTMLElement =>
  !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(checkbox|radio|range|button|submit|file)$/i.test((el as HTMLInputElement).type)) || (el as HTMLElement).isContentEditable);

export function installMobileKeyboard() {
  const mq = window.matchMedia("(max-width: 720px)");
  const root = document.documentElement;
  let full = window.innerHeight;
  const update = () => {
    if (!mq.matches) { delete root.dataset.kb; return; }
    const h = window.visualViewport?.height ?? window.innerHeight;
    if (!isField(document.activeElement)) full = Math.max(full, window.innerHeight);
    const open = isField(document.activeElement) && h < full * 0.8;
    if (!open) { delete root.dataset.kb; return; }
    root.dataset.kb = "1";
    // 视口变化后 100dvh 和各容器高度要等下一帧才更新，稍等再滚
    setTimeout(() => reveal(document.activeElement, { block: "nearest", margin: 16 }), 250);
  };
  window.addEventListener("resize", update);
  window.visualViewport?.addEventListener("resize", update);
  document.addEventListener("focusin", (e) => {
    if (!mq.matches || !isField(e.target as Element)) return;
    const el = e.target as HTMLElement;
    // 只滚内容容器，不动根层（见 lib/scroll.ts）
    setTimeout(() => { update(); reveal(el, { block: "nearest", margin: 16 }); }, 300);
  });
  document.addEventListener("focusout", () => setTimeout(update, 100));
}
