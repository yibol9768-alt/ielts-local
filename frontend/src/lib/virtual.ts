// 长列表窗口化（虚拟滚动）：只渲染视口附近的行，用上下两个占位块撑住总高度。
// 行高先按 estimate 估，仅对新挂载行按需测量，并通过 ResizeObserver 响应单行展开/收起，彻底消除 onUpdated 全量同步回流。
//
// 两个要点（都是为了让滚动帧不重建 DOM、不触发 Forced Synchronous Layout）：
// 1) 滚动回调里只读 scrollTop，算一下可见区间，只有区间真的变了才更新响应式 range；
// 2) block 默认 24（overscan 默认 8），兼顾低 DOM 常驻数与平滑换块；
// 3) 移除 onUpdated 全量同步 getBoundingClientRect()，仅在列表长度或索引窗口变化时 rAF 测量未量过的新行，
//    动态变高的行由 ResizeObserver 异步上报 borderBoxSize/contentRect，避免搜索输入、悬停、菜单切换触发整表回流。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type Ref } from "vue";

export interface VirtualOpts {
  /** 行数 */
  count: () => number;
  /** 没量过时的行高估计（px） */
  estimate: number;
  /** 真正的滚动容器 */
  scroller: Ref<HTMLElement | null>;
  /** 列表在滚动容器内容里的起点元素（题库页是 .unit-table；行直接从容器顶部开始时不用给） */
  offsetEl?: Ref<HTMLElement | null>;
  /** 视口外多渲染几行，默认 8 */
  overscan?: number;
  /** 行上的索引属性名，默认 data-vrow */
  attr?: string;
  /** 分块窗口化：按 block 行对齐渲染区间，默认 24；传 0 为精确窗口 */
  block?: number;
}

export function useVirtualRows(o: VirtualOpts) {
  const attr = o.attr || "data-vrow";
  const overscan = o.overscan ?? 8;
  const block = o.block === undefined ? 24 : Math.max(0, o.block);
  const heights = new Map<number, number>();
  const observedRows = new Set<HTMLElement>();
  // 没量过的行用 baseH：先用 estimate，量到一批行之后用它们的中位数校准，
  // 否则上千行的词书会累计出上千像素的高度误差（滚不到真正的底部）。
  const baseH = ref(o.estimate);
  const scrollTop = ref(0);   // 只用于算区间，不参与渲染
  const viewH = ref(0);
  const listTop = ref(0);
  const ver = ref(0);         // 行高实测后 +1，让 offsets 重算
  const initialEnd = block > 1 ? block : 24;
  const range = ref({ start: 0, end: initialEnd }); // 首帧先渲染一块，量完视口高度再收敛

  const h = (i: number) => heights.get(i) ?? baseH.value;
  const count = computed(() => Math.max(0, o.count()));
  const offsets = computed(() => {
    ver.value;
    const n = count.value;
    const off = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) off[i + 1] = off[i] + h(i);
    return off;
  });
  const totalHeight = computed(() => offsets.value[count.value]);
  const topPad = computed(() => (count.value ? offsets.value[range.value.start] : 0));
  const bottomPad = computed(() => (count.value ? offsets.value[count.value] - offsets.value[range.value.end] : 0));

  function calc(): { start: number; end: number } {
    const n = count.value;
    if (!n) return { start: 0, end: 0 };
    if (!viewH.value) return { start: 0, end: Math.min(n, initialEnd) };
    const off = offsets.value;
    const top = Math.max(0, scrollTop.value - listTop.value);
    const bottom = top + viewH.value;
    let lo = 0, hi = n;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (off[mid + 1] <= top) lo = mid + 1; else hi = mid; }
    let start = Math.max(0, lo - overscan);
    let end = lo;
    while (end < n && off[end] < bottom) end++;
    end = Math.min(n, end + overscan);
    if (block > 1) {
      start = Math.floor(start / block) * block;
      end = Math.min(n, Math.ceil(end / block) * block);
    }
    return { start, end };
  }
  /** 只有区间真的变了才写 range，避免滚动时整表重渲染 */
  function sync() {
    const next = calc();
    const cur = range.value;
    if (next.start !== cur.start || next.end !== cur.end) range.value = next;
  }

  function read() {
    const el = o.scroller.value;
    if (!el) return;
    scrollTop.value = el.scrollTop;
    viewH.value = el.clientHeight;
    const off = o.offsetEl?.value;
    listTop.value = off ? off.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0;
  }

  function commitHeightChanges(changed: boolean) {
    if (!changed) return;
    const el = o.scroller.value;
    const oldOffsets = offsets.value;
    const anchor = range.value.start;
    const oldAnchorOffset = oldOffsets[anchor] ?? 0;
    const wasBottom = el ? el.scrollTop + el.clientHeight >= el.scrollHeight - 2 : false;
    if (heights.size >= 8) {
      const vals = [...heights.values()].sort((a, b) => a - b);
      const med = vals[Math.floor(vals.length / 2)];
      if (Math.abs(med - baseH.value) > 0.25) baseH.value = Math.round(med * 100) / 100;
    }
    ver.value++;
    if (el) {
      const newOffsets = offsets.value;
      if (wasBottom) el.scrollTop = el.scrollHeight;
      else {
        const delta = (newOffsets[anchor] ?? 0) - oldAnchorOffset;
        if (Math.abs(delta) >= 1) el.scrollTop += delta;
      }
      scrollTop.value = el.scrollTop;
    }
    sync();
  }

  let rowRo: ResizeObserver | null = null;
  function attachRowObserver(row: HTMLElement) {
    if (!rowRo || observedRows.has(row)) return;
    observedRows.add(row);
    rowRo.observe(row);
  }
  function clearObservedRows() {
    if (rowRo) {
      for (const el of observedRows) rowRo.unobserve(el);
    }
    observedRows.clear();
  }

  function measure(forceAll = false) {
    const el = o.scroller.value;
    if (!el) return;
    // 清理已脱树的旧观察引用
    if (rowRo && observedRows.size) {
      for (const node of [...observedRows]) {
        if (!node.isConnected) {
          rowRo.unobserve(node);
          observedRows.delete(node);
        }
      }
    }
    let changed = false;
    el.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((row) => {
      attachRowObserver(row);
      const i = Number(row.getAttribute(attr));
      if (!Number.isFinite(i)) return;
      // 已实测过的行由 ResizeObserver 负责增量更新，不再在普通更新里重复 getBoundingClientRect()
      if (!forceAll && heights.has(i)) return;
      const hh = row.getBoundingClientRect().height;
      if (!(hh > 0)) return;
      if (Math.abs((heights.get(i) ?? baseH.value) - hh) > 0.5) {
        heights.set(i, hh);
        changed = true;
      }
    });
    commitHeightChanges(changed);
  }

  let raf = 0;
  let pendingForce = false;
  function scheduleMeasure(forceAll = false) {
    if (forceAll) pendingForce = true;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const force = pendingForce;
      pendingForce = false;
      read();
      sync();
      measure(force);
    });
  }

  /** 滚动：只读 scrollTop（不读布局），区间没变就什么都不做 */
  function onScroll() {
    const el = o.scroller.value;
    if (!el) return;
    scrollTop.value = el.scrollTop;
    sync();
  }

  /** 列表内容/顺序变了（换专辑、换筛选、换页签）：丢掉实测行高，回到估计值 */
  function reset() {
    heights.clear();
    clearObservedRows();
    baseH.value = o.estimate;
    ver.value++;
    sync();
    scheduleMeasure(true);
  }

  function slice<T>(arr: T[]) {
    const { start, end } = range.value;
    return { rows: arr.slice(start, end), start };
  }

  // 仅在列表总长度或索引窗口实际变化时按需安排 rAF 测量，取代 onUpdated 全量同步回流
  watch(
    () => [count.value, range.value.start, range.value.end] as const,
    ([nextCount], prev) => {
      if (!prev || nextCount !== prev[0]) sync();
      scheduleMeasure(false);
    },
    { flush: "post" }
  );

  let ro: ResizeObserver | null = null;
  onMounted(async () => {
    await nextTick();
    if (typeof ResizeObserver !== "undefined") {
      rowRo = new ResizeObserver((entries) => {
        let changed = false;
        for (const entry of entries) {
          const row = entry.target as HTMLElement;
          if (!row.isConnected) {
            rowRo?.unobserve(row);
            observedRows.delete(row);
            continue;
          }
          const i = Number(row.getAttribute(attr));
          const hh = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
          if (!Number.isFinite(i) || !(hh > 0)) continue;
          if (Math.abs((heights.get(i) ?? baseH.value) - hh) > 0.5) {
            heights.set(i, hh);
            changed = true;
          }
        }
        commitHeightChanges(changed);
      });
    }
    read();
    sync();
    measure(true);
    const el = o.scroller.value;
    if (el && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => scheduleMeasure(false));
      ro.observe(el);
    }
  });
  onBeforeUnmount(() => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    ro?.disconnect();
    ro = null;
    rowRo?.disconnect();
    rowRo = null;
    observedRows.clear();
  });

  // 用 reactive 包一层：模板里直接写 vt.topPad / vt.slice(list).start，不用到处 .value
  return reactive({ range, topPad, bottomPad, totalHeight, onScroll, reset, slice, refresh: () => { read(); sync(); measure(true); } });
}
