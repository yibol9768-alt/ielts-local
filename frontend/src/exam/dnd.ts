// 指针拖放（选项 → 空位、空位 ↔ 空位、空位 → 选项区清空）。不用 HTML5 原生拖放：更好控制样式与自动滚动。
export interface DragPayload { groupId: string; optionNum: string; text: string; fromQ?: string }
interface Handlers { onDrop(p: DragPayload, toQ: string | null, overBank: boolean): void; onClick?(p: DragPayload, el: HTMLElement): void }
let ghost: HTMLElement | null = null;
let raf = 0;
export function startPointerDrag(e: PointerEvent, src: HTMLElement, payload: DragPayload, h: Handlers) {
  if (e.button !== 0) return;
  const sx = e.clientX, sy = e.clientY;
  let dragging = false; let over: HTMLElement | null = null; let lastY = sy; let lastX = sx;
  const move = (ev: PointerEvent) => {
    lastX = ev.clientX; lastY = ev.clientY;
    if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
    if (!dragging) {
      dragging = true;
      document.body.classList.add("dragging");
      src.classList.add("lifted");
      ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      ghost.innerHTML = `<em></em><span></span>`;
      ghost.querySelector("em")!.textContent = payload.optionNum;
      ghost.querySelector("span")!.textContent = payload.text;
      document.body.appendChild(ghost);
      const tick = () => { autoScroll(lastX, lastY); raf = requestAnimationFrame(tick); };
      raf = requestAnimationFrame(tick);
    }
    ghost!.style.transform = `translate(${ev.clientX + 10}px, ${ev.clientY - 18}px) rotate(-1.2deg)`;
    const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
    const slot = el?.closest(`[data-drop-q][data-group="${payload.groupId}"]`) as HTMLElement | null;
    if (slot !== over) { over?.classList.remove("target"); over = slot; over?.classList.add("target"); }
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
    cancelAnimationFrame(raf);
    src.classList.remove("lifted");
    document.body.classList.remove("dragging");
    over?.classList.remove("target");
    ghost?.remove(); ghost = null;
    if (!dragging) { h.onClick?.(payload, src); return; }
    const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
    const slot = el?.closest(`[data-drop-q][data-group="${payload.groupId}"]`) as HTMLElement | null;
    const bank = !!el?.closest(`[data-bank="${payload.groupId}"]`);
    h.onDrop(payload, slot?.dataset.dropQ ?? null, bank);
  };
  window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
}
function autoScroll(x: number, y: number) {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  let sc: HTMLElement | null = el;
  while (sc && !(sc.scrollHeight > sc.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
  if (!sc) return;
  const r = sc.getBoundingClientRect(); const edge = 56;
  if (y < r.top + edge) sc.scrollTop -= Math.ceil((r.top + edge - y) / 6);
  else if (y > r.bottom - edge) sc.scrollTop += Math.ceil((y - (r.bottom - edge)) / 6);
}
