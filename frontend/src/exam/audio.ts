// 听力播放：直接用 <audio> 流式播放本地后端 /media（支持 Range），不预载整段到内存
import { reactive } from "vue";

/** player.seek() 在 audio 上同步派发的事件名 */
export const SEEK_EVENT = "trainer:seek";

export type ClipKind = "intro" | "main" | "endcheck" | "outro";
export interface Clip {
  url: string;
  partIdx: number;
  kind: ClipKind;
  label: string;
  partId?: string;
  partNum?: number;
}

export interface ResumeMediaRef {
  idx?: number;
  time?: number;
  kind?: ClipKind;
  partId?: string;
  partNum?: number;
  done?: boolean;
}

export interface ResumeResolution {
  action: "clip" | "done" | "none";
  idx: number;
  time: number;
  degraded: boolean;
  reason: "exact" | "legacy_idx" | "legacy_part" | "guidance_removed" | "part_fallback" | "all_done" | "no_audio";
}

function parsePartNum(v?: string | number | null): number | undefined {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/\D/g, ""));
    if (Number.isInteger(n) && n > 0) return n;
  }
  return undefined;
}

function findPartOrder(
  parts: { id?: string; partNum?: string }[] | undefined,
  partId: string | undefined,
  partNum: number | undefined,
  fallbackPartIdx: number
): number {
  if (parts && parts.length) {
    if (partId) {
      const byId = parts.findIndex((p) => p.id === partId);
      if (byId >= 0) return byId;
    }
    if (partNum) {
      const byNum = parts.findIndex((p, i) => (parsePartNum(p.partNum) ?? i + 1) === partNum);
      if (byNum >= 0) return byNum;
    }
    if (fallbackPartIdx >= 0 && fallbackPartIdx < parts.length) return fallbackPartIdx;
    return -1;
  }
  return fallbackPartIdx >= 0 ? fallbackPartIdx : -1;
}

/**
 * 基于非敏感稳定 Part 标识与音轨角色解析草稿续播目标：
 * - 优先精确匹配 (kind + partId / partNum)，抵抗 guidance-audios 增删或请求失败导致的序号偏移；
 * - 正式模考（auto）已播完（done）或结束引导音被删时直接落到 all_done，绝不重放；
 * - 检查提示音（endcheck）被删时前进至下一 Part 开头（或 all_done），避免重放已听完的主录音；
 * - 兼容仅有 { idx, time } 的旧草稿：若 idx 越界或与草稿 partIdx 冲突，安全降级到对应 Part 主音轨。
 */
export function resolveResumeTarget(
  plan: Clip[],
  media: ResumeMediaRef | undefined | null,
  opts: { auto: boolean; draftPartIdx?: number; parts?: { id?: string; partNum?: string }[] }
): ResumeResolution {
  const safeTime = typeof media?.time === "number" && Number.isFinite(media.time) && media.time > 0 ? media.time : 0;
  const rawIdx = typeof media?.idx === "number" && Number.isInteger(media.idx) ? media.idx : -1;
  const validDraftPartIdx =
    typeof opts.draftPartIdx === "number" &&
    Number.isInteger(opts.draftPartIdx) &&
    opts.draftPartIdx >= 0 &&
    (!opts.parts?.length || opts.draftPartIdx < opts.parts.length)
      ? opts.draftPartIdx
      : -1;

  if (opts.auto && media?.done === true) {
    return { action: "done", idx: plan.length ? plan.length - 1 : -1, time: 0, degraded: false, reason: "all_done" };
  }

  if (!plan.length) {
    return { action: "none", idx: -1, time: 0, degraded: Boolean(media), reason: "no_audio" };
  }

  if (!media) {
    if (!opts.auto && validDraftPartIdx >= 0) {
      const fb = plan.findIndex((c) => c.partIdx === validDraftPartIdx);
      if (fb >= 0) return { action: "clip", idx: fb, time: 0, degraded: false, reason: "part_fallback" };
    }
    return { action: "none", idx: -1, time: 0, degraded: false, reason: "no_audio" };
  }

  const kind = media.kind;
  const partId = typeof media.partId === "string" && media.partId.trim() ? media.partId.trim() : undefined;
  const partNum = parsePartNum(media.partNum);

  if (kind === "intro") {
    const i = plan.findIndex((c) => c.kind === "intro");
    if (i >= 0) return { action: "clip", idx: i, time: safeTime, degraded: false, reason: "exact" };
    return { action: "clip", idx: 0, time: 0, degraded: true, reason: "guidance_removed" };
  }

  if (kind === "outro") {
    const i = plan.findIndex((c) => c.kind === "outro");
    if (i >= 0) return { action: "clip", idx: i, time: safeTime, degraded: false, reason: "exact" };
    if (opts.auto) return { action: "done", idx: plan.length - 1, time: 0, degraded: true, reason: "all_done" };
    return { action: "clip", idx: plan.length - 1, time: 0, degraded: true, reason: "guidance_removed" };
  }

  if (kind === "main") {
    let i = -1;
    if (partId) i = plan.findIndex((c) => c.kind === "main" && c.partId === partId);
    if (i < 0 && partNum) i = plan.findIndex((c) => c.kind === "main" && c.partNum === partNum);
    if (i < 0 && !partId && !partNum && validDraftPartIdx >= 0) {
      i = plan.findIndex((c) => c.kind === "main" && c.partIdx === validDraftPartIdx);
    }
    if (i >= 0) return { action: "clip", idx: i, time: safeTime, degraded: false, reason: "exact" };

    if (!opts.auto) return { action: "none", idx: -1, time: 0, degraded: true, reason: "no_audio" };
    const pi = findPartOrder(opts.parts, partId, partNum, validDraftPartIdx);
    if (pi >= 0) {
      const next = plan.findIndex((c) => c.partIdx > pi);
      if (next >= 0) return { action: "clip", idx: next, time: 0, degraded: true, reason: "part_fallback" };
      return { action: "done", idx: plan.length - 1, time: 0, degraded: true, reason: "all_done" };
    }
    const fb = validDraftPartIdx >= 0 ? plan.findIndex((c) => c.kind === "main" && c.partIdx === validDraftPartIdx) : -1;
    return { action: "clip", idx: fb >= 0 ? fb : 0, time: 0, degraded: true, reason: "part_fallback" };
  }

  if (kind === "endcheck") {
    let i = -1;
    if (partId) i = plan.findIndex((c) => c.kind === "endcheck" && c.partId === partId);
    if (i < 0 && partNum) i = plan.findIndex((c) => c.kind === "endcheck" && c.partNum === partNum);
    if (i < 0 && !partId && !partNum && validDraftPartIdx >= 0) {
      i = plan.findIndex((c) => c.kind === "endcheck" && c.partIdx === validDraftPartIdx);
    }
    if (i >= 0) return { action: "clip", idx: i, time: safeTime, degraded: false, reason: "exact" };

    const pi = findPartOrder(opts.parts, partId, partNum, validDraftPartIdx);
    if (pi >= 0) {
      const next = plan.findIndex((c) => c.partIdx > pi);
      if (next >= 0) return { action: "clip", idx: next, time: 0, degraded: true, reason: "guidance_removed" };
      const outro = plan.findIndex((c) => c.kind === "outro");
      if (outro >= 0) return { action: "clip", idx: outro, time: 0, degraded: true, reason: "guidance_removed" };
      if (opts.auto) return { action: "done", idx: plan.length - 1, time: 0, degraded: true, reason: "all_done" };
      return { action: "none", idx: -1, time: 0, degraded: true, reason: "no_audio" };
    }
    return opts.auto
      ? { action: "clip", idx: 0, time: 0, degraded: true, reason: "guidance_removed" }
      : { action: "none", idx: -1, time: 0, degraded: true, reason: "no_audio" };
  }

  // 旧草稿（仅有 { idx, time }，无 kind / partId）
  if (rawIdx >= 0 && rawIdx < plan.length) {
    const c = plan[rawIdx];
    if (validDraftPartIdx < 0 || c.partIdx === validDraftPartIdx) {
      return { action: "clip", idx: rawIdx, time: safeTime, degraded: false, reason: "legacy_idx" };
    }
    const byPart = plan.findIndex((x) => x.kind === "main" && x.partIdx === validDraftPartIdx);
    if (byPart >= 0) return { action: "clip", idx: byPart, time: safeTime, degraded: true, reason: "legacy_part" };
    if (!opts.auto) return { action: "none", idx: -1, time: 0, degraded: true, reason: "no_audio" };
    return { action: "clip", idx: rawIdx, time: safeTime, degraded: true, reason: "legacy_idx" };
  }

  if (validDraftPartIdx >= 0) {
    const byPart = plan.findIndex((x) => x.kind === "main" && x.partIdx === validDraftPartIdx);
    if (byPart >= 0) return { action: "clip", idx: byPart, time: safeTime, degraded: true, reason: "legacy_part" };
  }
  if (!opts.auto) return { action: "none", idx: -1, time: 0, degraded: true, reason: "no_audio" };
  return { action: "clip", idx: plan.length - 1, time: 0, degraded: true, reason: "part_fallback" };
}

export function createPlayer(opts: { onClip?: (c: Clip, i: number) => void; onAllDone?: () => void; onError?: (c: Clip) => void } = {}) {
  const audio = new Audio();
  audio.preload = "metadata";
  const st = reactive({ playing: false, time: 0, duration: 0, rate: 1, idx: -1, error: "", auto: false, allDone: false, plan: [] as Clip[], buffering: false });
  const cur = () => st.plan[st.idx];
  // 销毁后清音源会触发 timeupdate 把进度归零；之后草稿还要读 st.time（续播位置），所以销毁后不再回写
  let gone = false;
  // 代次令牌 + 待执行的 metadata 回调：切段、重试或销毁时立即取消旧段未落地的 play()/seek，避免串播、误覆盖进度或假报错
  let loadGen = 0;
  let cancelPending: (() => void) | null = null;
  let pendingSeek: number | null = null;
  function clearPending() {
    pendingSeek = null;
    if (cancelPending) {
      const fn = cancelPending;
      cancelPending = null;
      fn();
    }
  }
  function applyRate() {
    audio.defaultPlaybackRate = st.rate;
    audio.playbackRate = st.rate;
  }
  function onMetaReady(gen: number, fn: () => void) {
    if (cancelPending) {
      const prev = cancelPending;
      cancelPending = null;
      prev();
    }
    const go = () => {
      cancelPending = null;
      if (gone || gen !== loadGen) return;
      fn();
    };
    cancelPending = () => audio.removeEventListener("loadedmetadata", go);
    audio.addEventListener("loadedmetadata", go, { once: true });
  }
  function playWithGuard(gen: number, reportErr: boolean) {
    const p = audio.play();
    if (!p || typeof p.catch !== "function") return;
    p.catch((err: any) => {
      if (gone || gen !== loadGen) return;
      if (err?.name === "AbortError") return;
      if (reportErr && !st.error) st.error = "无法播放这段音频";
    });
  }
  audio.addEventListener("timeupdate", () => { if (!gone && pendingSeek === null) st.time = audio.currentTime; });
  audio.addEventListener("loadedmetadata", () => { if (gone) return; st.duration = Number.isFinite(audio.duration) ? audio.duration : 0; applyRate(); });
  audio.addEventListener("durationchange", () => { if (gone) return; st.duration = Number.isFinite(audio.duration) ? audio.duration : 0; });
  audio.addEventListener("play", () => { if (gone) return; st.playing = true; applyRate(); });
  audio.addEventListener("pause", () => { if (gone) return; st.playing = false; });
  audio.addEventListener("waiting", () => { if (gone) return; st.buffering = true; });
  audio.addEventListener("playing", () => { if (gone) return; st.buffering = false; st.error = ""; });
  audio.addEventListener("ended", () => {
    if (gone) return;
    st.playing = false;
    if (st.auto) {
      if (st.idx < st.plan.length - 1) load(st.idx + 1, true);
      else { st.allDone = true; opts.onAllDone?.(); }
    }
  });
  audio.addEventListener("error", () => {
    if (gone) return;
    const c = cur(); if (!c) return;
    st.playing = false; st.buffering = false;
    st.error = `${c.label}播放失败`;
    opts.onError?.(c);
  });
  function load(i: number, autoplay = false) {
    const c = st.plan[i]; if (!c) return;
    const changed = st.idx !== i;
    const needsReload = changed || !audio.src || Boolean(audio.error);
    st.idx = i; st.error = ""; st.allDone = false;
    if (needsReload) {
      loadGen += 1;
      clearPending();
      if (!audio.paused) audio.pause();
      st.playing = false; st.buffering = false;
      audio.src = c.url; st.time = 0; st.duration = 0; applyRate();
      if (changed) opts.onClip?.(c, i);
      if (audio.error || (!changed && audio.readyState === 0)) audio.load();
    }
    if (autoplay) playWithGuard(loadGen, false);
  }
  function clear() {
    loadGen += 1;
    clearPending();
    audio.pause();
    st.idx = -1; st.playing = false; st.buffering = false; st.time = 0; st.duration = 0; st.error = "";
    audio.removeAttribute("src");
    audio.load();
  }
  function markAllDone(i?: number) {
    loadGen += 1;
    clearPending();
    audio.pause();
    st.playing = false;
    st.buffering = false;
    st.error = "";
    st.allDone = true;
    st.idx = typeof i === "number" && i >= 0 && i < st.plan.length ? i : (st.plan.length ? st.plan.length - 1 : -1);
    st.time = 0;
    st.duration = 0;
    audio.removeAttribute("src");
    audio.load();
  }
  return {
    st, audio,
    setPlan(plan: Clip[], auto: boolean) {
      loadGen += 1;
      clearPending();
      st.plan = plan; st.auto = auto; st.idx = -1; st.allDone = false; st.error = ""; st.time = 0; st.duration = 0;
    },
    load,
    clear,
    markAllDone,
    resolveResume(media: ResumeMediaRef | undefined | null, rOpts: { draftPartIdx?: number; parts?: { id?: string; partNum?: string }[] } = {}) {
      return resolveResumeTarget(st.plan, media, { auto: st.auto, ...rOpts });
    },
    play() {
      if (st.auto && st.allDone) return;
      if (st.idx < 0 && st.plan.length) load(0);
      if (st.idx < 0) return;
      // 音源已经报错（如文件缺失）：play() 的拒绝原因不说明问题，保留 error 事件给出的具体段名
      playWithGuard(loadGen, true);
    },
    pause() { audio.pause(); },
    toggle() {
      if (st.auto && st.allDone) return;
      if (audio.paused) this.play(); else audio.pause();
    },
    /** 用户跳转（拖/点进度条、键盘）。同步发 SEEK_EVENT：原文组件据此退出单句复读的当前句——浏览器自己的 seeking 事件是异步的，会被逐帧复读检查抢先拉回原句 */
    seek(t: number) { if (!Number.isFinite(t)) return; clearPending(); audio.currentTime = Math.max(0, Math.min(t, st.duration || t)); st.time = audio.currentTime; audio.dispatchEvent(new Event(SEEK_EVENT)); },
    /** 恢复草稿：载入第 i 段并停在 t 秒（不自动播放）。元数据没到之前设 currentTime 不可靠，等 loadedmetadata 再跳 */
    resume(i: number, t: number) {
      if (i < 0 || i >= st.plan.length) return;
      const safeT = Number.isFinite(t) && t > 0 ? t : 0;
      load(i);
      const gen = loadGen;
      const go = () => {
        pendingSeek = null;
        const d = Number.isFinite(audio.duration) ? audio.duration : 0;
        audio.currentTime = Math.max(0, d ? Math.min(safeT, Math.max(0, d - 0.5)) : safeT);
        st.time = audio.currentTime;
      };
      if (audio.readyState >= 1) go();
      else {
        pendingSeek = safeT;
        st.time = safeT;
        onMetaReady(gen, go);
      }
    },
    setRate(r: number) { st.rate = r; applyRate(); },
    restart() {
      if (st.auto && st.allDone) return;
      const i = st.idx < 0 ? 0 : st.idx;
      const c = st.plan[i]; if (!c) return;
      st.allDone = false;
      const hadErr = Boolean(st.error || audio.error || audio.readyState === 0);
      if (hadErr) {
        loadGen += 1;
        clearPending();
        const gen = loadGen;
        st.idx = i; st.error = ""; st.time = 0; st.duration = 0; st.buffering = false;
        audio.src = c.url; applyRate();
        onMetaReady(gen, () => { audio.currentTime = 0; st.time = 0; playWithGuard(gen, false); });
        audio.load();
        return;
      }
      audio.currentTime = 0; st.time = 0;
      load(i, true);
    },
    /** 加载失败后重试当前段：重新取音源，停在失败前的位置（自动播放时接着放） */
    retry() {
      if (st.auto && st.allDone) return;
      const c = cur(); if (!c) return;
      const t = pendingSeek !== null ? pendingSeek : st.time;
      const playAfter = st.auto;
      loadGen += 1;
      clearPending();
      const gen = loadGen;
      st.error = ""; st.allDone = false; st.buffering = false;
      pendingSeek = t > 0 ? t : null;
      st.time = t;
      audio.src = c.url; applyRate();
      onMetaReady(gen, () => {
        pendingSeek = null;
        const d = Number.isFinite(audio.duration) ? audio.duration : 0;
        if (t > 0) { audio.currentTime = d ? Math.min(t, Math.max(0, d - 0.1)) : t; st.time = audio.currentTime; }
        if (playAfter) playWithGuard(gen, false);
      });
      audio.load();
    },
    destroy() { gone = true; loadGen += 1; clearPending(); audio.pause(); audio.removeAttribute("src"); audio.load(); }
  };
}
export type Player = ReturnType<typeof createPlayer>;
