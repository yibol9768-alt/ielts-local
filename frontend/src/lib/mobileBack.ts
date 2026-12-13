// 安卓返回键：Capacitor 壳（mobile/android 的 MainActivity）按返回时先调 window.__appBack()。
// 有弹层（「更多」、问教练抽屉、弹窗）就发一个 Esc 让最上层自己关，返回 true；
// 没有弹层时交给当前页面登记的处理（例如做题页弹「退出练习？」），处理了返回 true；
// 都没有返回 false，壳再做网页后退或退出。
// 桌面（Electron）没人调用它，不影响桌面行为。
const OVERLAYS = ".more-sheet, .cdw-scrim, .modal-scrim";

type BackHandler = () => boolean;
const handlers: BackHandler[] = [];

/** 页面登记返回键处理（后登记的先处理）；返回注销函数，页面卸载时调用。 */
export function onMobileBack(h: BackHandler): () => void {
  handlers.push(h);
  return () => { const i = handlers.lastIndexOf(h); if (i >= 0) handlers.splice(i, 1); };
}

export function handleMobileBack(): boolean {
  if (document.querySelector(OVERLAYS)) {
    const t = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    t.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return true;
  }
  for (let i = handlers.length - 1; i >= 0; i--) if (handlers[i]()) return true;
  return false;
}

export function installMobileBack() {
  (window as Window & { __appBack?: () => boolean }).__appBack = handleMobileBack;
}
