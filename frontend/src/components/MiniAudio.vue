<script setup lang="ts">
// 小号音频条：播放/暂停 + 进度 + 时长。没有音频地址时用系统语音朗读 text（离线）。
import { onBeforeUnmount, reactive, watch } from "vue";
import Icon from "./ui/Icon.vue";
import { speak, stopSpeech } from "@/lib/vocab/speech";
const props = defineProps<{ src?: string | null; text?: string; label?: string; accent?: "en-GB" | "en-US"; compact?: boolean; duration?: number }>();
const emit = defineEmits<{ ended: [] }>();
const s = reactive({ playing: false, t: 0, d: 0, err: false });
let a: HTMLAudioElement | null = null;
function ensure() {
  if (a || !props.src) return a;
  a = new Audio(props.src);
  a.ontimeupdate = () => { s.t = a!.currentTime; };
  // MediaRecorder 录的 WebM 没有时长头，duration 是 Infinity：用外部给的时长兜底
  a.onloadedmetadata = () => { s.d = Number.isFinite(a!.duration) && a!.duration > 0 ? a!.duration : props.duration || 0; };
  a.ondurationchange = () => { if (Number.isFinite(a!.duration) && a!.duration > 0) s.d = a!.duration; };
  a.onended = () => { s.playing = false; s.t = 0; emit("ended"); };
  a.onpause = () => { s.playing = false; };
  a.onplay = () => { s.playing = true; };
  a.onerror = () => { s.err = true; s.playing = false; };
  return a;
}
async function toggle() {
  const el = ensure();
  if (!el || s.err) { if (s.playing) { stopSpeech(); s.playing = false; return; } s.playing = true; await speak(props.text || "", { accent: props.accent || "en-GB" }); s.playing = false; emit("ended"); return; }
  if (s.playing) el.pause(); else { stopOthers(el); el.play().catch(() => { s.err = true; }); }
}
function seek(e: MouseEvent) { const el = ensure(); if (!el || !s.d) return; const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); el.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * s.d; }
// 同一时间只放一个
const all = ((window as any).__miniAudios ||= new Set<HTMLAudioElement>()) as Set<HTMLAudioElement>;
function stopOthers(me: HTMLAudioElement) { stopSpeech(); all.forEach((x) => x !== me && x.pause()); all.add(me); }
const mmss = (n: number) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
watch(() => props.src, () => { a?.pause(); a = null; s.t = 0; s.d = 0; s.err = false; s.playing = false; });
onBeforeUnmount(() => { a?.pause(); if (a) all.delete(a); if (s.playing) stopSpeech(); });
defineExpose({ play: () => { if (!s.playing) toggle(); }, stop: () => { a?.pause(); stopSpeech(); s.playing = false; } });
</script>
<template>
  <div class="mini-audio" :class="{ compact, on: s.playing }" :title="label || ''">
    <button class="ma-btn" :title="s.playing ? '暂停' : '播放'" @click="toggle"><Icon :name="s.playing ? 'pause' : 'play'" size="xs" /></button>
    <template v-if="src && !s.err && !compact">
      <div class="ma-track" @click="seek"><i :style="{ width: s.d ? (s.t / s.d) * 100 + '%' : '0' }" /></div>
      <span class="ma-t num">{{ s.d ? `${mmss(s.t)} / ${mmss(s.d)}` : duration ? `${mmss(s.t)} / ${mmss(duration)}` : label || "" }}</span>
    </template>
    <span v-else-if="label" class="ma-t">{{ label }}<template v-if="!src || s.err"> · 系统语音</template></span>
  </div>
</template>
<style>
.mini-audio { display: inline-flex; align-items: center; gap: 10px; height: 34px; padding: 0 12px 0 4px; border-radius: var(--r-full); background: var(--c-surface-3); color: var(--c-text-2); font-size: var(--fs-12); min-width: 0; }
.mini-audio.compact { padding-right: 10px; }
.ma-btn { width: 26px; height: 26px; border-radius: 50%; border: 0; background: var(--c-primary-fill); color: #fff; display: grid; place-items: center; flex: none; transition: transform var(--dur-fast); }
.ma-btn:hover { transform: scale(1.06); }
.ma-track { width: 120px; height: 4px; border-radius: 2px; background: var(--c-border-strong); overflow: hidden; cursor: pointer; }
.ma-track i { display: block; height: 100%; background: var(--c-primary); transition: width 120ms linear; }
.ma-t { white-space: nowrap; }
</style>
