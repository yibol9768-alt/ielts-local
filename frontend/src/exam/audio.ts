// 听力播放：直接用 <audio> 流式播放本地后端 /media（支持 Range），不预载整段到内存
import { reactive } from "vue";

export interface Clip { url: string; partIdx: number; kind: "intro" | "main" | "endcheck" | "outro"; label: string }
export function createPlayer(opts: { onClip?: (c: Clip, i: number) => void; onAllDone?: () => void; onError?: (c: Clip) => void } = {}) {
  const audio = new Audio();
  audio.preload = "metadata";
  const st = reactive({ playing: false, time: 0, duration: 0, rate: 1, idx: -1, error: "", auto: false, plan: [] as Clip[], buffering: false });
  const cur = () => st.plan[st.idx];
  audio.addEventListener("timeupdate", () => { st.time = audio.currentTime; });
  audio.addEventListener("loadedmetadata", () => { st.duration = Number.isFinite(audio.duration) ? audio.duration : 0; });
  audio.addEventListener("durationchange", () => { st.duration = Number.isFinite(audio.duration) ? audio.duration : 0; });
  audio.addEventListener("play", () => { st.playing = true; });
  audio.addEventListener("pause", () => { st.playing = false; });
  audio.addEventListener("waiting", () => { st.buffering = true; });
  audio.addEventListener("playing", () => { st.buffering = false; st.error = ""; });
  audio.addEventListener("ended", () => {
    st.playing = false;
    if (st.auto) { if (st.idx < st.plan.length - 1) load(st.idx + 1, true); else opts.onAllDone?.(); }
  });
  audio.addEventListener("error", () => {
    const c = cur(); if (!c) return;
    st.playing = false; st.buffering = false;
    st.error = `${c.label}播放失败`;
    opts.onError?.(c);
  });
  function load(i: number, autoplay = false) {
    const c = st.plan[i]; if (!c) return;
    const changed = st.idx !== i;
    st.idx = i; st.error = "";
    if (changed || !audio.src) { audio.src = c.url; st.time = 0; st.duration = 0; audio.playbackRate = st.rate; opts.onClip?.(c, i); }
    if (autoplay) audio.play().catch(() => null);
  }
  return {
    st, audio,
    setPlan(plan: Clip[], auto: boolean) { st.plan = plan; st.auto = auto; st.idx = -1; },
    load,
    play() { if (st.idx < 0 && st.plan.length) load(0); audio.play().catch(() => { st.error = "无法播放这段音频"; }); },
    pause() { audio.pause(); },
    toggle() { if (audio.paused) this.play(); else audio.pause(); },
    seek(t: number) { if (Number.isFinite(t)) audio.currentTime = Math.max(0, Math.min(t, st.duration || t)); },
    setRate(r: number) { st.rate = r; audio.playbackRate = r; },
    restart() { const i = st.idx < 0 ? 0 : st.idx; audio.currentTime = 0; load(i, true); },
    destroy() { audio.pause(); audio.removeAttribute("src"); audio.load(); }
  };
}
export type Player = ReturnType<typeof createPlayer>;
