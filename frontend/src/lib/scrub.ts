// 音频进度条的拖动与键盘跳转（听力考试条、解析页播放条、小号音频条共用）。
// 进度条放在窗口顶栏（-webkit-app-region: drag）里时必须带 no-drag，否则 Mac 上鼠标按下被窗口拖动吃掉，点和拖都没反应。

/** clientX 落在进度条上的比例，夹到 [0, 1] */
export function fracAt(clientX: number, rect: { left: number; width: number }) {
  if (!(rect.width > 0)) return 0;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}

/**
 * 按下即跳到按下位置，拖动中持续跳，松开/取消结束。用 pointer capture，拖出进度条甚至窗口外也跟手。
 * 返回结束函数（测试与组件卸载用）；不是左键、或没有可用时长时返回 null。
 */
export function startScrub(e: PointerEvent, el: HTMLElement, onFrac: (f: number) => void): (() => void) | null {
  if (e.button !== 0) return null;
  e.preventDefault(); // 不让拖动顺带选中文字
  el.focus?.({ preventScroll: true }); // 之后可直接用左右键微调
  const rect = el.getBoundingClientRect();
  onFrac(fracAt(e.clientX, rect));
  try { el.setPointerCapture?.(e.pointerId); } catch { /* 合成事件没有活动指针 */ }
  const move = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) onFrac(fracAt(ev.clientX, rect)); };
  const end = (ev?: PointerEvent) => {
    if (ev && ev.pointerId !== e.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    try { el.releasePointerCapture?.(e.pointerId); } catch { /* 已释放 */ }
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  return () => end();
}

/** 进度条获得焦点时的按键：←/→ 5 秒，Shift+←/→ 15 秒，PageUp/PageDown 30 秒，Home/End 到头尾。返回目标秒数；不处理的键返回 null */
export function scrubKeyTarget(key: string, shift: boolean, t: number, d: number): number | null {
  if (!(d > 0)) return null;
  const step = shift ? 15 : 5;
  const map: Record<string, number> = { ArrowLeft: t - step, ArrowDown: t - step, ArrowRight: t + step, ArrowUp: t + step, PageDown: t - 30, PageUp: t + 30, Home: 0, End: d };
  if (!(key in map)) return null;
  return Math.max(0, Math.min(d, map[key]));
}

/** 进度条 keydown 处理：处理了就 preventDefault + stopPropagation（不触发页面上的 ↑↓ 切句等快捷键） */
export function onScrubKey(e: KeyboardEvent, t: number, d: number, seek: (sec: number) => void) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const to = scrubKeyTarget(e.key, e.shiftKey, t, d);
  if (to == null) return;
  e.preventDefault(); e.stopPropagation();
  seek(to);
}
