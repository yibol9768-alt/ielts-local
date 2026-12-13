<script setup lang="ts">
// 小号音频条：播放/暂停 + 进度 + 时长。没有音频地址时用系统语音朗读 text（离线）。
import { computed, onBeforeUnmount, reactive, watch } from "vue";
import Icon from "./ui/Icon.vue";
import { speak, stopSpeech } from "@/lib/vocab/speech";
import { onScrubKey, scrubKeyTarget, startScrub } from "@/lib/scrub";

type PendingSeek =
  | { kind: "frac"; value: number }
  | { kind: "sec"; value: number }
  | { kind: "keys"; baseFrac?: number; list: Array<{ key: string; shift: boolean }> };

const SCRUB_KEYS = new Set(["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp", "PageDown", "PageUp", "Home", "End"]);

const props = defineProps<{ src?: string | null; text?: string; label?: string; accent?: "en-GB" | "en-US"; compact?: boolean; duration?: number }>();
const emit = defineEmits<{ ended: [] }>();
const s = reactive({ playing: false, t: 0, d: 0, err: false });

// 同一时间只放一个
const all = ((window as any).__miniAudios ||= new Set<HTMLAudioElement>()) as Set<HTMLAudioElement>;
function stopAllAudio(except?: HTMLAudioElement) {
  all.forEach((x) => {
    if (x !== except) {
      try { x.pause(); } catch { /* ignore */ }
    }
  });
}
function stopOthers(me: HTMLAudioElement) { stopSpeech(); stopAllAudio(me); all.add(me); }

const validDuration = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const dur = computed(() => validDuration(s.d) || validDuration(props.duration));

let a: HTMLAudioElement | null = null;
let epoch = 0;
let speechToken = 0;
let unmounted = false;
let speaking = false;
let metaReady = false;
let pendingSeek: PendingSeek | null = null;
let stopActiveScrub: (() => void) | null = null;

function isCurrent(el: HTMLAudioElement, myEpoch: number) {
  return !unmounted && myEpoch === epoch && a === el;
}

function clearHandlers(el: HTMLAudioElement) {
  el.ontimeupdate = null;
  el.onloadedmetadata = null;
  el.ondurationchange = null;
  el.onended = null;
  el.onpause = null;
  el.onplay = null;
  el.onerror = null;
}

function dispose(stopTts = true) {
  epoch += 1;
  metaReady = false;
  pendingSeek = null;
  stopActiveScrub?.();
  stopActiveScrub = null;
  const prev = a;
  a = null;
  if (prev) {
    clearHandlers(prev);
    all.delete(prev);
    try { prev.pause(); } catch { /* ignore */ }
    try {
      if (typeof prev.removeAttribute === "function") prev.removeAttribute("src");
      if (typeof prev.load === "function") prev.load();
    } catch { /* ignore */ }
  }
  if (stopTts && speaking) {
    speechToken += 1;
    speaking = false;
    stopSpeech();
  }
}

function syncDuration(el: HTMLAudioElement): number {
  const d = validDuration(el.duration) || validDuration(props.duration);
  if (d > 0) s.d = d;
  return d;
}

function applySeek(el: HTMLAudioElement, target: number, d: number) {
  const clamped = Math.max(0, Math.min(d, target));
  try { el.currentTime = clamped; } catch { /* ignore */ }
  const actual = Number.isFinite(el.currentTime) ? el.currentTime : clamped;
  s.t = Math.max(0, Math.min(d, actual));
}

function applyPendingSeek(el: HTMLAudioElement, myEpoch: number) {
  if (!pendingSeek || !isCurrent(el, myEpoch) || s.err) return;
  const d = syncDuration(el);
  const req = pendingSeek;
  pendingSeek = null;
  if (!(d > 0)) return;
  if (req.kind === "frac") {
    applySeek(el, req.value * d, d);
  } else if (req.kind === "sec") {
    applySeek(el, req.value, d);
  } else {
    let cur = req.baseFrac != null ? req.baseFrac * d : s.t;
    for (const item of req.list) {
      const next = scrubKeyTarget(item.key, item.shift, cur, d);
      if (next != null) cur = next;
    }
    applySeek(el, cur, d);
  }
}

function ensure() {
  if (a || !props.src || unmounted) return a;
  const myEpoch = ++epoch;
  const el = new Audio();
  el.preload = "metadata";
  a = el;
  metaReady = false;
  el.ontimeupdate = () => {
    if (!isCurrent(el, myEpoch) || pendingSeek) return;
    const ct = el.currentTime;
    if (Number.isFinite(ct)) s.t = ct;
  };
  // MediaRecorder 录的 WebM 没有时长头，duration 是 Infinity：用外部给的时长兜底
  el.onloadedmetadata = () => {
    if (!isCurrent(el, myEpoch)) return;
    metaReady = true;
    syncDuration(el);
    applyPendingSeek(el, myEpoch);
  };
  el.ondurationchange = () => {
    if (!isCurrent(el, myEpoch)) return;
    const d = validDuration(el.duration);
    if (d > 0) {
      s.d = d;
      if (metaReady || el.readyState >= 1) {
        metaReady = true;
        applyPendingSeek(el, myEpoch);
      }
    }
  };
  el.onended = () => {
    if (!isCurrent(el, myEpoch)) return;
    s.playing = false;
    s.t = 0;
    emit("ended");
  };
  el.onpause = () => {
    if (!isCurrent(el, myEpoch)) return;
    s.playing = false;
  };
  el.onplay = () => {
    if (!isCurrent(el, myEpoch)) return;
    s.playing = true;
  };
  el.onerror = () => {
    if (!isCurrent(el, myEpoch)) return;
    s.err = true;
    s.playing = false;
    pendingSeek = null;
    all.delete(el);
  };
  el.src = props.src;
  return el;
}

async function toggle() {
  if (unmounted) return;
  const el = ensure();
  if (!el || s.err) {
    if (s.playing) {
      speechToken += 1;
      speaking = false;
      stopSpeech();
      s.playing = false;
      return;
    }
    stopAllAudio();
    const tok = ++speechToken;
    speaking = true;
    s.playing = true;
    await speak(props.text || "", { accent: props.accent || "en-GB" });
    if (unmounted || tok !== speechToken) return;
    speaking = false;
    s.playing = false;
    emit("ended");
    return;
  }
  if (s.playing) {
    el.pause();
  } else {
    const myEpoch = epoch;
    stopOthers(el);
    const p = el.play();
    if (p && typeof p.catch === "function") {
      p.catch((err: unknown) => {
        if (!isCurrent(el, myEpoch)) return;
        if ((err as { name?: string } | null)?.name === "AbortError") {
          s.playing = false;
          return;
        }
        s.err = true;
        s.playing = false;
        pendingSeek = null;
        all.delete(el);
      });
    }
  }
}

// 点或拖进度条都跳；拖动时立即更新显示（不等 timeupdate）；首次播放前按需加载元数据并在就绪后定位
function seekTo(sec: number) {
  const el = ensure();
  const d = dur.value;
  if (!el || s.err || !(d > 0)) return;
  if (metaReady || el.readyState >= 1) {
    metaReady = true;
    pendingSeek = null;
    applySeek(el, sec, d);
  } else {
    const clamped = Math.max(0, Math.min(d, sec));
    s.t = clamped;
    pendingSeek = { kind: "sec", value: clamped };
  }
}

function scrub(e: PointerEvent) {
  if (!props.src || s.err) return;
  const el = ensure();
  if (!el) return;
  stopActiveScrub?.();
  stopActiveScrub = startScrub(e, e.currentTarget as HTMLElement, (f) => {
    if (a !== el || s.err) return;
    const d = dur.value;
    if ((metaReady || el.readyState >= 1) && d > 0) {
      metaReady = true;
      pendingSeek = null;
      applySeek(el, f * d, d);
    } else {
      pendingSeek = { kind: "frac", value: f };
      if (d > 0) s.t = Math.max(0, Math.min(d, f * d));
    }
  });
}

function scrubKey(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey || !SCRUB_KEYS.has(e.key)) return;
  if (!props.src || s.err) return;
  const el = ensure();
  if (!el) return;
  const d = dur.value;
  if ((metaReady || el.readyState >= 1) && d > 0) {
    metaReady = true;
    pendingSeek = null;
    onScrubKey(e, s.t, d, seekTo);
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (d > 0) {
    const next = scrubKeyTarget(e.key, e.shiftKey, s.t, d);
    if (next != null) {
      s.t = next;
      pendingSeek = { kind: "sec", value: next };
    }
    return;
  }
  if (pendingSeek?.kind === "keys") {
    pendingSeek.list.push({ key: e.key, shift: e.shiftKey });
  } else if (pendingSeek?.kind === "frac") {
    pendingSeek = { kind: "keys", baseFrac: pendingSeek.value, list: [{ key: e.key, shift: e.shiftKey }] };
  } else {
    pendingSeek = { kind: "keys", list: [{ key: e.key, shift: e.shiftKey }] };
  }
}

const mmss = (n: number) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
const fullLabel = computed(() => (props.label ? (!props.src || s.err ? `${props.label} · 系统语音` : props.label) : ""));

watch(() => props.src, () => {
  dispose(true);
  s.t = 0;
  s.d = 0;
  s.err = false;
  s.playing = false;
});
onBeforeUnmount(() => {
  unmounted = true;
  dispose(true);
  s.playing = false;
});
defineExpose({
  play: () => { if (!s.playing) toggle(); },
  stop: () => {
    if (speaking) { speechToken += 1; speaking = false; stopSpeech(); }
    a?.pause();
    s.playing = false;
  }
});
</script>
<template>
  <div class="mini-audio" :class="{ compact, on: s.playing }" :title="fullLabel">
    <button type="button" class="ma-btn" :title="s.playing ? '暂停' : '播放'" :aria-label="s.playing ? '暂停' : '播放'" @click="toggle"><Icon :name="s.playing ? 'pause' : 'play'" size="xs" /></button>
    <template v-if="src && !s.err && !compact">
      <div class="ma-track no-drag" role="slider" aria-label="播放进度" tabindex="0" :aria-valuemin="0" :aria-valuemax="Math.round(dur)" :aria-valuenow="Math.round(s.t)" @pointerdown="scrub" @keydown="scrubKey"><i :style="{ width: dur ? (s.t / dur) * 100 + '%' : '0' }" /></div>
      <span class="ma-t num">{{ dur ? `${mmss(s.t)} / ${mmss(dur)}` : label || "" }}</span>
    </template>
    <span v-else-if="label" class="ma-t">{{ label }}<template v-if="!src || s.err"> · 系统语音</template></span>
  </div>
</template>
<style>
.mini-audio { display: inline-flex; align-items: center; gap: 10px; height: 34px; padding: 0 12px 0 4px; border-radius: var(--r-full); background: var(--c-surface-3); color: var(--c-text-2); font-size: var(--fs-12); min-width: 0; max-width: 100%; }
.mini-audio.compact { padding-right: 10px; }
.ma-btn { width: 26px; height: 26px; border-radius: 50%; border: 0; background: var(--c-primary-fill); color: var(--c-on-primary); display: grid; place-items: center; flex: none; transition: transform var(--dur-fast); }
.ma-btn:hover { transform: scale(1.06); }
/* 可点区域 16px 高（细条画在 ::before / i 上），拖动不选字 */
.ma-track { width: 120px; min-width: 48px; flex: 0 1 120px; height: 16px; position: relative; display: flex; align-items: center; cursor: pointer; touch-action: none; }
.ma-track::before { content: ""; position: absolute; left: 0; right: 0; height: 4px; border-radius: 2px; background: var(--n-500); }
.ma-track i { position: relative; display: block; height: 4px; border-radius: 2px; background: var(--c-primary); }
.ma-t { white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 720px) {
  .mini-audio { min-height: 40px; }
  .ma-btn { width: 32px; height: 32px; position: relative; }
  .ma-btn::before { content: ""; position: absolute; inset: -4px; }
}
</style>
