<script setup lang="ts">
// 口语练习引擎（话题练习和整套模考共用）：考官音频播报题目 → 录音作答（或文字作答）→ 转写
// → 看示范回答 / AI 评分 / AI 陪练。Part 2 题卡：准备 1 分钟（可记要点）+ 作答 2 分钟自动停止。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import AiGate from "@/components/AiGate.vue";
import AiChat from "@/components/AiChat.vue";
import SampleAnswer from "./SampleAnswer.vue";
import ExaminerTimerHud from "./ExaminerTimerHud.vue";
import SpeakingRubricCard from "./SpeakingRubricCard.vue";
import MiniAudio from "@/components/MiniAudio.vue";
import { fmtBand } from "@/lib/band";
import { ai, aiErrorText, aiState, isCapMissing, needsLogin, openAccessCode, refreshAi, type Grade } from "@/lib/ai";
import { onBeforeRouteLeave } from "vue-router";
import { saveSpeakingRecord } from "@/lib/speakingRecords";
import { draftSessionState } from "@/lib/drafts";
import { isSpeakingOwnershipError, speakingSession } from "@/lib/speakingSession";
import { speak, stopSpeech } from "@/lib/vocab/speech";
import { applySpeakingRecord, cueLines, type RunQ } from "@/lib/speaking";
import { isMac, openMicSettings, requestMicAccess } from "@/lib/mic";
import SpkSteps from "./SpkSteps.vue";
import SpkPackOpts from "./SpkPackOpts.vue";
import SpkCopied from "./SpkCopied.vue";
import { buildPrompt, copyPack, fromQueue, lastPack, packOpts, packWords } from "@/lib/speakpack";
import { toast } from "@/lib/overlay";

const props = withDefaults(defineProps<{ queue: RunQ[]; title: string; start?: number; simMode?: boolean; hideModeSwitch?: boolean }>(), {
  simMode: false,
  hideModeSwitch: false
});
const emit = defineEmits<{ exit: []; "update:simMode": [val: boolean] }>();
const localSimMode = ref(!!props.simMode);
watch(() => props.simMode, (v) => { localSimMode.value = !!v; });
function setSimMode(v: boolean) {
  localSimMode.value = v;
  emit("update:simMode", v);
}
interface Answer {
  id: string;
  question: RunQ;
  sessionEpoch: number;
  audio?: { blob: Blob; seconds: number };
  uploaded?: boolean;
  savedText?: string;
  pending: Promise<void>;
}
const s = reactive({
  i: props.start || 0, phase: "ask" as "ask" | "prep" | "rec" | "review", notes: "", cuePoints: ["", "", ""] as [string, string, string], speaking: false,
  rec: { on: false, sec: 0, err: "", waiting: false, warn: "" }, perm: "" as "" | "denied" | "restricted", my: { url: "", sec: 0, kb: 0 }, cmp: "mine" as "mine" | "sample", tr: { sec: 0 }, transcript: "", transcribing: false, grading: false, grade: null as Grade | null, gErr: "", quota: null as null | { feature?: string; used?: number; limit?: number; resetAt?: string },
  saving: false, saveErr: "", timer: 0, prepWait: false, level: [] as number[], audioLevel: 0, audioSupported: true, simNotice: "", tab: "sample" as "sample" | "grade" | "coach", showZh: false, done: false, ann: null as number | null
});
const q = computed(() => props.queue[s.i]);
const isCue = computed(() => !!q.value?.cue);
let media: MediaRecorder | null = null; let chunks: Blob[] = []; let stream: MediaStream | null = null; let tickT = 0; let analyser: AnalyserNode | null = null; let mediaSource: MediaStreamAudioSourceNode | null = null; let raf = 0; let actx: AudioContext | null = null;
let unmounted = false;
onMounted(() => { refreshAi(); enter(); window.addEventListener("keydown", onKey); });
onBeforeUnmount(() => { unmounted = true; runTok++; stopAll(); stopSpeech(); window.removeEventListener("keydown", onKey); dropMine(); if (gptMine.value) lastPack.at = 0; });
function dropMine() { if (s.my.url) URL.revokeObjectURL(s.my.url); s.my = { url: "", sec: 0, kb: 0 }; s.cmp = "mine"; }

// 录音格式：iPhone Safari 只稳定支持 MP4/AAC，桌面 Chromium 用 WebM/Opus；都不支持时交给浏览器默认
function recorderOptions(): MediaRecorderOptions | undefined {
  const MR: any = typeof MediaRecorder !== "undefined" ? MediaRecorder : null;
  if (!MR?.isTypeSupported) return undefined;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && (navigator as any).maxTouchPoints > 1);
  const order = ios ? ["audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/webm"] : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  const mimeType = order.find((t) => { try { return MR.isTypeSupported(t); } catch { return false; } });
  return mimeType ? { mimeType } : undefined;
}
let answer: Answer | undefined;
let runTok = 0; // 每进一题或切换账号 +1：进行中的转写、评分、朗读结果只认自己那一题和同一账号会话
// 同一轮练习里各题的文字草稿、Part 2 电子笔记和评分（切到别的题再回来时恢复；「重答」或切号立即清空）
const drafts = new Map<string, { transcript: string; grade: Grade | null; answer: Answer }>();
const cueNotesDrafts = new Map<string, { sessionEpoch: number; points: [string, string, string]; free: string }>();
const hasCueNotes = computed(() => s.cuePoints.some((p) => p.trim()) || !!s.notes.trim());
function saveCueNotesDraft() {
  const cur = q.value;
  if (!cur || !isSessionAlive(speakingSession.epoch)) return;
  cueNotesDrafts.set(cur.key, {
    sessionEpoch: speakingSession.epoch,
    points: [s.cuePoints[0], s.cuePoints[1], s.cuePoints[2]],
    free: s.notes
  });
}
function isSessionAlive(epoch: number) {
  return !unmounted && !draftSessionState.stale && speakingSession.epoch === epoch;
}
function saveDraft() {
  saveCueNotesDraft();
  if (answer && isSessionAlive(answer.sessionEpoch) && (s.transcript.trim() || answer.audio)) {
    drafts.set(answer.question.key, { transcript: s.transcript, grade: s.grade, answer });
  }
}
function resetForAccountSwitch() {
  runTok++; sayTok++;
  stopAll(); stopSpeech(); dropMine();
  drafts.clear();
  cueNotesDrafts.clear();
  answer = undefined;
  s.speaking = false; s.transcribing = false; s.grading = false; s.saving = false;
  s.transcript = ""; s.grade = null; s.gErr = ""; s.quota = null; s.saveErr = "";
  s.notes = ""; s.cuePoints = ["", "", ""]; s.simNotice = ""; s.showZh = false; s.level = []; s.audioLevel = 0; s.ann = null; s.done = false;
  if (gptMine.value) lastPack.at = 0;
  if (draftSessionState.stale) {
    s.saveErr = "当前账号已在其他标签页退出或切换，已停止本次口语练习。请刷新页面后继续。";
    return;
  }
  enter(true);
}
watch(
  () => [speakingSession.epoch, draftSessionState.stale] as const,
  () => { if (!unmounted) resetForAccountSwitch(); },
  { flush: "sync" }
);
function enter(fresh = false) {
  runTok++; s.transcribing = false; s.grading = false; s.speaking = false;
  const curEpoch = speakingSession.epoch;
  if (fresh && q.value) { drafts.delete(q.value.key); cueNotesDrafts.delete(q.value.key); }
  const rawDraft = q.value ? drafts.get(q.value.key) : undefined;
  const d = rawDraft && rawDraft.answer.sessionEpoch === curEpoch ? rawDraft : undefined;
  const rawCueNotes = q.value ? cueNotesDrafts.get(q.value.key) : undefined;
  const cn = rawCueNotes && rawCueNotes.sessionEpoch === curEpoch ? rawCueNotes : undefined;
  const current = q.value;
  answer = d?.answer ?? (current && { id: crypto.randomUUID(), question: current, sessionEpoch: curEpoch, pending: Promise.resolve() });
  stopAll(); dropMine(); s.perm = ""; s.transcript = d?.transcript || d?.answer.savedText || ""; s.grade = d?.grade || null; s.gErr = ""; s.quota = null; s.saveErr = ""; s.rec = { on: false, sec: 0, err: "", waiting: false, warn: "" }; s.notes = cn?.free || ""; s.cuePoints = cn ? [cn.points[0], cn.points[1], cn.points[2]] : ["", "", ""]; s.simNotice = ""; s.tab = "sample"; s.showZh = false; s.level = []; s.audioLevel = 0; s.ann = null;
  if (answer?.audio) showRecording(answer.audio);
  if (d) { s.phase = "review"; s.tab = d.grade ? "grade" : "sample"; return; }
  if (isCue.value) {
    // 准备 1 分钟从考官读完题卡后才开始计时（读题期间显示「考官正在读题」）
    s.phase = "prep"; s.timer = 60; s.prepWait = true;
    const my = runTok;
    const begin = () => {
      if (my !== runTok || !isSessionAlive(curEpoch) || s.phase !== "prep" || !s.prepWait) return;
      // 读题期间又点了「再听一遍」：等这次播完再开始计时
      if (s.speaking) { const off = watch(() => s.speaking, (v) => { if (!v) { off(); begin(); } }); return; }
      s.prepWait = false; countdown(() => onPrepTimeout());
    };
    say("Now, I'm going to give you a topic, and I'd like you to talk about it for one to two minutes. You have one minute to think about what you are going to say.", null)
      .then(() => (my === runTok && isSessionAlive(curEpoch) && s.phase === "prep" && !s.speaking && q.value?.audio ? say(q.value.text, q.value.audio) : undefined))
      .catch(() => null).finally(begin);
  } else { s.phase = "ask"; sayQ(); }
}
function onPrepTimeout() {
  saveCueNotesDraft();
  s.simNotice = "1 分钟准备时间到，现在开始 2 分钟连续陈述。";
  void startRec();
}
/** 不等考官读完，直接开始 1 分钟准备 */
function startPrepNow() { if (s.phase !== "prep" || !s.prepWait) return; sayTok++; stopSpeech(); s.speaking = false; s.prepWait = false; countdown(() => onPrepTimeout()); }
let sayTok = 0;
async function say(text: string, url: string | null | undefined) { const my = ++sayTok; s.speaking = true; try { await speak(text, { url, accent: "en-GB" }); } finally { if (my === sayTok) s.speaking = false; } }
function sayQ() { if (q.value) say(q.value.text, q.value.audio); }
function countdown(then: () => void) { clearInterval(tickT); tickT = window.setInterval(() => { s.timer--; if (s.timer <= 0) { clearInterval(tickT); then(); } }, 1000); }
function skipPrep() { clearInterval(tickT); s.prepWait = false; saveCueNotesDraft(); startRec(); }
// 录音：先拿到麦克风并确认有真实信号（macOS 首次授权弹窗没点“允许”时，流里全是数字静音），
// 再启动 MediaRecorder，等 onstart 后才开始计时。Part 2 的 1 分钟准备计时不受影响。
let recToken = 0;
let hasSignal = false;
let stopping: Promise<void> | undefined;
async function startRec() {
  if (s.rec.on || s.rec.waiting || stopping || s.saving || draftSessionState.stale) return;
  stopSpeech(); s.speaking = false; s.rec.err = ""; s.rec.warn = ""; s.rec.waiting = true; s.phase = "rec"; clearInterval(tickT);
  const my = ++recToken;
  const myEpoch = speakingSession.epoch;
  // 先向主进程要系统授权：macOS 未决定时这里会弹系统授权框并等用户选择；已拒绝则显示引导卡，不再盲目开麦
  s.perm = "";
  const acc = await requestMicAccess();
  if (my !== recToken || !isSessionAlive(myEpoch)) return;
  if (acc && !acc.granted && (acc.status === "denied" || acc.status === "restricted")) {
    s.rec.waiting = false; s.perm = acc.status; s.phase = isCue.value ? "rec" : "ask"; return;
  }
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(new Error("device not found"), { name: "NotFoundError" });
    }
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (my !== recToken || !isSessionAlive(myEpoch)) { stream.getTracks().forEach((t) => t.stop()); stream = null; return; }
    // Web Audio 实时电平分析：浏览器不支持 AudioContext / AnalyserNode 时静默降级，不中断录音
    const AudioCtx = typeof window !== "undefined" ? ((window as any).AudioContext || (window as any).webkitAudioContext) : null;
    s.audioSupported = false;
    s.audioLevel = 0;
    if (AudioCtx) {
      try {
        actx = new AudioCtx();
        mediaSource = actx!.createMediaStreamSource(stream);
        analyser = actx!.createAnalyser();
        analyser.fftSize = 256;
        try { analyser.smoothingTimeConstant = 0.78; } catch { /* 某些测试 mock 为只读属性 */ }
        mediaSource.connect(analyser);
        s.audioSupported = true;
      } catch {
        try { actx?.close().catch(() => null); } catch { /* */ }
        actx = null; analyser = null; mediaSource = null;
        s.audioSupported = false;
      }
    }
    if (analyser) {
      const data = new Uint8Array(analyser.frequencyBinCount); const td = new Float32Array(analyser.fftSize);
      hasSignal = false;
      const loop = () => {
        if (!analyser) return;
        analyser.getFloatTimeDomainData(td);
        hasSignal ||= td.some((x) => Math.abs(x) > 1e-5);
        analyser.getByteFrequencyData(data);
        const v = data.reduce((a, b) => a + b, 0) / data.length / 255;
        s.audioLevel = v;
        s.level = [...s.level.slice(-47), v];
        raf = requestAnimationFrame(loop);
      };
      loop();
      // 等待真实信号（最多 15 秒；2 秒后提示去系统弹窗点允许）
      const t0 = Date.now(); let heard = false;
      while (my === recToken && isSessionAlive(myEpoch) && Date.now() - t0 < 15000) {
        analyser.getFloatTimeDomainData(td);
        if (td.some((x) => Math.abs(x) > 1e-5)) { heard = true; break; }
        if (Date.now() - t0 > 2000) s.rec.warn = "等待麦克风权限：如果出现系统弹窗，请点「允许」。";
        await new Promise((r) => setTimeout(r, 120));
      }
      if (my !== recToken || !isSessionAlive(myEpoch)) return;
      s.rec.warn = heard ? "" : "没有收到麦克风的声音：请在 系统设置 → 隐私与安全性 → 麦克风 里允许「雅思训练」，或检查输入设备。";
    } else {
      hasSignal = true;
      s.rec.warn = "";
    }
    chunks = []; media = new MediaRecorder(stream, recorderOptions());
    media.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    await new Promise<void>((res) => { media!.onstart = () => res(); media!.start(250); });
    if (my !== recToken || !isSessionAlive(myEpoch)) { stopAll(); return; }
    s.rec.waiting = false; s.rec.on = true; s.rec.sec = 0;
    s.timer = isCue.value ? 120 : 0;
    tickT = window.setInterval(() => {
      s.rec.sec++;
      if (isCue.value) {
        s.timer--;
        if (s.timer <= 0) {
          s.simNotice = "考官温和收尾：Thank you, that's two minutes. 已完成 2 分钟连续陈述。";
          stopRec();
        }
      }
    }, 1000);
  } catch (e: any) {
    if (my !== recToken || !isSessionAlive(myEpoch)) return;
    s.rec.waiting = false;
    const denied = /NotAllowed|Permission|denied/i.test(String(e?.name || e?.message || e));
    if (denied && isMac) { s.perm = "denied"; s.phase = isCue.value ? "rec" : "ask"; stopAll(); return; }
    const name = String(e?.name || ""); const msg = String(e?.message || e || "");
    const noDevice = /NotFound|DevicesNotFound|OverConstrained/i.test(name) || /device not found|no.*device|not found/i.test(msg);
    const busy = /NotReadable|TrackStart|AbortError/i.test(name) || /could not start|in use/i.test(msg);
    s.rec.err = denied ? "没有麦克风权限：在 系统设置 → 隐私与安全性 → 麦克风 里允许「雅思训练」后再试。现在可以直接在下面输入你的回答。"
      : noDevice ? "没有检测到麦克风：请连接麦克风或耳机后点「重答」再录。现在可以直接在下面输入你的回答。"
      : busy ? "麦克风被其他程序占用或无法启动：关掉占用麦克风的程序后点「重答」再录。现在可以直接在下面输入你的回答。"
      : "麦克风暂时用不了，可以直接在下面输入你的回答。";
    stopAll(); toReview();
  }
}
function cancelWaiting() { recToken++; stopAll(); s.rec.waiting = false; s.rec.warn = ""; s.phase = isCue.value ? "rec" : "ask"; }
function stopRec() {
  clearInterval(tickT);
  if (stopping) return stopping;
  const recorder = media;
  if (!recorder || recorder.state === "inactive") return;
  s.rec.on = false;
  stopping = new Promise<void>((resolve) => {
    recorder.onstop = () => { void onStopped().finally(resolve); };
    recorder.stop();
  }).finally(() => { stopping = undefined; });
  return stopping;
}
function releaseAudioNodes() {
  cancelAnimationFrame(raf);
  try { (mediaSource as any)?.disconnect?.(); } catch { /* */ }
  try { (analyser as any)?.disconnect?.(); } catch { /* */ }
  mediaSource = null;
  analyser = null;
  s.audioLevel = 0;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  actx?.close().catch(() => null);
  actx = null;
}
function stopAll() {
  recToken++;
  clearInterval(tickT);
  s.rec.waiting = false;
  try { if (media && media.state !== "inactive") { media.onstop = null; media.stop(); } } catch { /* */ }
  releaseAudioNodes();
  s.rec.on = false;
}
function toReview() { stopSpeech(); s.speaking = false; clearInterval(tickT); s.phase = "review"; }
function showRecording({ blob, seconds }: NonNullable<Answer["audio"]>) {
  dropMine();
  s.my = { url: URL.createObjectURL(blob), sec: seconds, kb: Math.round(blob.size / 1024) };
}
function store(current: Answer, text: string, grade?: Grade) {
  const pending = current.pending.catch(() => null).then(async () => {
    if (!isSessionAlive(current.sessionEpoch)) return;
    const audio = current.uploaded ? undefined : current.audio?.blob;
    if ((!text.trim() && !current.audio) || (!audio && !grade && current.savedText === text)) return;
    // A slow grade belongs to the exact answer text originally sent to AI.
    if (grade && current.savedText !== text) return;
    const saved = await saveSpeakingRecord(current.id, current.question, text, audio, grade);
    if (!isSessionAlive(current.sessionEpoch)) return;
    current.savedText = text;
    if (audio) current.uploaded = true;
    if (saved) applySpeakingRecord(current.question.key, saved);
  });
  current.pending = pending;
  return pending;
}
async function onStopped() {
  releaseAudioNodes();
  const current = answer;
  if (!current || !isSessionAlive(current.sessionEpoch)) return;
  const seconds = s.rec.sec;
  toReview();
  const blob = new Blob(chunks, { type: (chunks[0]?.type || media?.mimeType || "audio/webm").split(";")[0] });
  if (!hasSignal || blob.size < 2048 || seconds < 1) {
    s.gErr = "这次没有录到声音（录音太短或麦克风没有信号）。可以点「重答」再录一次，或直接输入回答文字。";
    return;
  }
  current.audio = { blob, seconds };
  showRecording(current.audio);
  const my = runTok;
  try { await store(current, s.transcript); }
  catch (e) {
    if (my === runTok && isSessionAlive(current.sessionEpoch)) {
      s.saveErr = isSpeakingOwnershipError(e) ? "当前账号状态已变更，未保存录音。" : "没有保存录音，请重试。";
    }
    return;
  }
  if (my === runTok && isSessionAlive(current.sessionEpoch) && !s.saving) void transcribe(current, blob, my);
}
async function transcribe(current: Answer, blob: Blob, my: number) {
  const myEpoch = current.sessionEpoch;
  if (!isSessionAlive(myEpoch)) return;
  // 只有确实没登录才说「登录后…」；离线、服务暂时不可用时照样试一次，失败按真实原因提示，并可「重新转写」
  if (!aiState.configured && aiState.checked && needsLogin()) { s.gErr = "登录后可自动转写录音和 AI 评分。你也可以回放录音或直接输入回答。"; return; }
  if (aiState.configured && !aiState.caps.transcribe) { s.gErr = "录音转写暂时不可用。可以回放录音后直接输入回答文字。"; return; }
  s.transcribing = true; s.tr.sec = 0; s.gErr = "";
  const t = window.setInterval(() => s.tr.sec++, 1000);
  try {
    const text = (await ai.transcribe(blob)).text;
    if (!isSessionAlive(myEpoch)) return;
    if (my !== runTok) {
      if (text.trim() && current.savedText === "") await store(current, text).catch(() => null);
      return;
    }
    s.transcript = text;
    if (text.trim()) {
      try { await store(current, text); }
      catch (e) {
        if (my === runTok && isSessionAlive(myEpoch)) {
          s.saveErr = isSpeakingOwnershipError(e) ? "当前账号状态已变更，未保存转写。" : "没有保存转写，请重试。";
        }
      }
    } else s.gErr = "没有识别出文字。可以回放录音或直接输入回答。";
  } catch (e: any) {
    if (my === runTok && isSessionAlive(myEpoch)) s.gErr = isCapMissing(e) ? "录音转写暂时不可用。可以回放录音或直接输入回答文字。"
      : e?.code === "AI_MEDIA_UNREADABLE" ? "服务器没能识别这段录音。可以回放录音或直接输入回答。"
      : `转写没有成功：${aiErrorText(e, "录音转写")}。可以直接输入回答文字。`;
  } finally { clearInterval(t); if (my === runTok && isSessionAlive(myEpoch)) s.transcribing = false; }
}
/** 录音还在、还没有文字时（断网、服务暂时不可用后）可以不重录、直接再转写一次 */
const canRetranscribe = computed(() => !s.transcribing && !s.grade && !s.transcript.trim() && !!s.my.url && !!answer?.audio && (!aiState.checked || !needsLogin()));
async function retranscribe() {
  const current = answer;
  if (!current?.audio || s.transcribing || !isSessionAlive(current.sessionEpoch)) return;
  const my = runTok;
  await refreshAi().catch(() => null);
  if (my !== runTok || !isSessionAlive(current.sessionEpoch)) return;
  void transcribe(current, current.audio.blob, my);
}
async function saveCurrent() {
  if (s.saving) return false;
  if (s.done || !answer) return true;
  if (!isSessionAlive(answer.sessionEpoch)) {
    stopAll(); stopSpeech();
    return true;
  }
  const current = answer;
  s.saving = true; s.saveErr = "";
  try {
    await stopRec();
    if (!isSessionAlive(current.sessionEpoch)) return true;
    await store(current, s.transcript);
    if (!isSessionAlive(current.sessionEpoch)) return true;
    s.saveErr = "";
    saveDraft();
    return true;
  } catch (e) {
    if (!isSessionAlive(current.sessionEpoch)) return true;
    s.saveErr = isSpeakingOwnershipError(e) ? "当前账号状态已变更，未保存本题作答。" : "没有保存本题作答，请重试。";
    return false;
  } finally { s.saving = false; }
}
onBeforeRouteLeave(() => saveCurrent());

async function grade() {
  const current = answer;
  if (!current || !s.transcript.trim() || s.grading || s.saving || !isSessionAlive(current.sessionEpoch)) return;
  const { question, sessionEpoch: myEpoch } = current;
  const my = runTok;
  const transcript = s.transcript;
  const prompt = `Part ${question.part}: ${question.cue ? qFull.value.replace(/\n/g, " ") : question.text}`;
  if (!(await saveCurrent())) return;
  if (my !== runTok || !isSessionAlive(myEpoch)) return;
  s.grading = true; s.gErr = ""; s.quota = null; s.ann = null; s.tab = "grade";
  try {
    const g = await ai.gradeSpeaking({ question: prompt, transcript });
    if (!isSessionAlive(myEpoch)) return;
    await store(current, transcript, g);
    if (my === runTok && isSessionAlive(myEpoch) && s.transcript === transcript) s.grade = g;
  } catch (e: any) {
    if (my !== runTok || !isSessionAlive(myEpoch)) return;
    // 额度用完：在「AI 评分」卡片里显示额度块（和写作改卷一致），不在作答框下再写一遍
    if (e?.code === "AI_QUOTA_EXCEEDED") s.quota = { feature: "speaking", ...(e?.data || {}) };
    else s.gErr = aiErrorText(e, " AI 评分");
  }
  finally { if (my === runTok && isSessionAlive(myEpoch)) s.grading = false; }
}
async function next() {
  if (!(await saveCurrent())) return;
  stopAll(); stopSpeech();
  if (s.i < props.queue.length - 1) { s.i++; enter(); } else { s.done = true; }
}
function finish() { emit("exit"); }
async function prev() {
  if (s.i > 0 && await saveCurrent()) { s.done = false; s.i--; enter(); }
}
async function retry() { if (await saveCurrent()) enter(true); }
function isInteractiveTarget(el: EventTarget | null) {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  return !!el.closest("input, textarea, select, button, a, summary, [contenteditable='true'], [role='button'], [role='slider'], [role='tab']");
}
function onKey(e: KeyboardEvent) {
  if (s.done || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "Escape" && s.rec.waiting) { e.preventDefault(); cancelWaiting(); return; }
  if (e.repeat || isInteractiveTarget(e.target)) return;
  if (e.key === " " && !s.perm && !s.rec.waiting && (s.phase === "ask" || s.phase === "rec")) { e.preventDefault(); s.rec.on ? stopRec() : startRec(); }
}
const TABS = ["sample", "grade", "coach"] as const;
const tabEls = ref<HTMLButtonElement[]>([]);
function onTabKey(e: KeyboardEvent) {
  const idx = TABS.indexOf(s.tab);
  let nextIdx = -1;
  if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
  else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
  else if (e.key === "Home") nextIdx = 0;
  else if (e.key === "End") nextIdx = TABS.length - 1;
  if (nextIdx < 0) return;
  e.preventDefault();
  s.tab = TABS[nextIdx];
  nextTick(() => tabEls.value[nextIdx]?.focus());
}
const mmss = (n: number) => `${Math.floor(Math.max(0, n) / 60)}:${String(Math.max(0, n) % 60).padStart(2, "0")}`;
interface AnnDetail { idx: number; quote: string; comment: string; suggestion?: string; title: string }
const parsedAnns = computed(() => {
  const t = s.transcript;
  const anns = (s.grade?.annotations || []).filter((a) => a.end > a.start && a.end <= t.length).sort((a, b) => a.start - b.start);
  const segs: { text: string; c?: string; idx?: number }[] = [];
  const items: AnnDetail[] = [];
  let pos = 0;
  for (const a of anns) {
    if (a.start < pos) continue;
    const quote = t.slice(a.start, a.end);
    const title = `${a.comment}${a.suggestion ? " → " + a.suggestion : ""}`;
    const idx = items.length;
    items.push({ idx, quote, comment: a.comment, suggestion: a.suggestion, title });
    if (a.start > pos) segs.push({ text: t.slice(pos, a.start) });
    segs.push({ text: quote, c: title, idx });
    pos = a.end;
  }
  if (pos < t.length || !segs.length) segs.push({ text: t.slice(pos) });
  return { segs, items };
});
const segs = computed(() => parsedAnns.value.segs);
const annItems = computed(() => parsedAnns.value.items);
const activeAnn = computed(() => (s.ann != null ? annItems.value[s.ann] || null : null));
function toggleAnn(idx?: number) {
  if (idx == null) return;
  s.ann = s.ann === idx ? null : idx;
}
function stepAnn(delta: number) {
  const n = annItems.value.length;
  if (!n) return;
  s.ann = s.ann == null ? 0 : (s.ann + delta + n) % n;
}
const qFull = computed(() => (q.value?.cue ? [q.value.cue.prompt, cueLines(q.value.cue).say, ...cueLines(q.value.cue).items].join("\n") : q.value?.text || ""));
const coachCtx = computed(() => [
  "你是一位友好、专业的雅思口语考官兼陪练。用中文讲解，英文示例保持地道口语。回答简洁，多给可以直接说出口的英文句子。",
  `当前题目（Part ${q.value?.part}）：${qFull.value}`,
  s.transcript.trim() ? `考生的回答（转写）：${s.transcript.trim()}` : "考生还没有作答。",
  q.value?.sample ? `参考示范回答（约 ${q.value.sample.band || 7} 分）：${q.value.sample.text}` : ""
].filter(Boolean).join("\n\n"));
const coachActions = computed(() => {
  const mk = (label: string, content: string) => ({ label, path: "/chat", prompt: label, body: { messages: [{ role: "user", content }], scope: `speaking:${q.value?.key}`, system: coachCtx.value } });
  return [
    mk("帮我把回答改得更自然", "请在保留我原意和个人细节的前提下，把我的回答改写得更自然、更像母语者，并列出 3 处最值得学的改动。"),
    mk("给我一个追问", "像真实考官那样，就这道题再追问我一个问题，只说问题本身（英文），再用一句中文提示我可以从什么角度回答。"),
    mk("我卡住了，给点思路", "我不知道怎么回答这题。请给我 2–3 个可以说的角度，每个角度给一句英文开头。")
  ];
});
// 复制给 ChatGPT：把本次作答页的全部题目（顺序、题数与作答页一致）打成一份资料。只写剪贴板，不动录音、计时和当前题。
const pack = computed(() => fromQueue(props.queue, props.title));
const isMockRun = computed(() => pack.value.kind === "mock");
const packSummary = computed(() => {
  const c = (p: number) => props.queue.filter((x) => x.part === p).length;
  const segs = [c(1) && `Part 1 ×${c(1)}`, c(2) && `Part 2 ${props.queue.some((x) => x.part === 2 && !x.cue) ? "题卡 + 追问" : "题卡"}`, c(3) && `Part 3 ×${c(3)}`].filter(Boolean);
  return `${isMockRun.value ? "整套" : "全部"} ${props.queue.length} 题：${segs.join(" · ")} · 含考官规则、计时和四项打分 · 约 ${packWords(buildPrompt(pack.value, packOpts)).toLocaleString("en-US")} 词`;
});
const gptAt = ref(0); const gptOpen = ref(false);
const gptMine = computed(() => gptAt.value > 0 && lastPack.at === gptAt.value);
const gptCopied = computed(() => gptMine.value && lastPack.ok && lastPack.action === "copy");
async function copyRun() {
  const tids = [...new Set(props.queue.map((x) => x.topicId).filter((x): x is string => !!x))];
  // 贴回 ChatGPT 反馈时：这一轮的题都记为练过；只有一个话题时记录归到那个话题
  const ok = await copyPack(pack.value, { keys: props.queue.map((x) => x.key), topicId: tids.length === 1 ? tids[0] : undefined, topicIds: tids.length > 1 ? tids : undefined }); gptAt.value = lastPack.at;
  toast(ok ? `已复制${isMockRun.value ? "整套" : ""} ${props.queue.length} 题，去 ChatGPT 粘贴后开语音` : "没能写入剪贴板，请在预览全文里手动复制", ok ? "ok" : "error", { ms: 3500 });
}
const ringPct = computed(() => (isCue.value ? (s.phase === "prep" ? s.timer / 60 : s.timer / 120) : 0));
const fileEl = ref<HTMLTextAreaElement | null>(null);
function focusAnswer() { nextTick(() => fileEl.value?.focus()); }
</script>

<template>
  <div class="spk-run">
    <div class="spk-run-head">
      <div class="grow"><div class="spk-run-count num">第 {{ s.i + 1 }} <span>/ {{ queue.length }} 题</span></div></div>
      <button type="button" class="btn ghost sm" :disabled="s.i === 0" @click="prev"><Icon name="chev-l" size="sm" />上一题</button>
      <button type="button" class="btn sm" @click="finish">结束练习</button>
    </div>
    <div class="spk-stepper2"><span v-for="(x, i) in queue" :key="x.key" :class="{ done: i < s.i, on: i === s.i }" :title="`Part ${x.part}`" /></div>

    <!-- 复制给 ChatGPT：整套（或本话题）全部题目，开始作答前就能看到 -->
    <section class="spk-gpt" aria-label="复制给 ChatGPT 语音练习">
      <div class="spk-gpt-head">
        <span class="spk-gpt-ic"><Icon name="chat" /></span>
        <div class="spk-gpt-txt"><b>{{ isMockRun ? "把这一整套交给 ChatGPT 当考官" : "把这些题交给 ChatGPT 当考官" }}</b><p>{{ packSummary }}</p></div>
        <button type="button" class="btn ghost sm" :aria-expanded="gptOpen" @click="gptOpen = !gptOpen"><Icon :name="gptOpen ? 'chev-u' : 'info'" size="sm" />用法与选项</button>
        <button type="button" class="btn sm spk-gpt-copy" :class="gptCopied ? 'soft' : 'primary'" @click="copyRun"><Icon :name="gptCopied ? 'check' : 'chat'" size="sm" />{{ gptCopied ? "已复制" : isMockRun ? "复制整套给 ChatGPT" : "复制给 ChatGPT" }}</button>
      </div>
      <div v-if="gptOpen" class="spk-gpt-more"><SpkSteps compact /><SpkPackOpts /></div>
    </section>
    <SpkCopied v-if="gptMine" />

    <p v-if="s.saveErr" class="err-t" role="alert">{{ s.saveErr }}</p>

    <div v-if="s.done" class="spk-panel spk-run-done">
      <div class="spk-end-ic"><Icon name="check" size="xl" /></div>
      <h2 class="serif">这一轮练完了</h2>
      <p class="muted-2">共 {{ queue.length }} 题。练过的题会在题库里打勾，可以随时回来再练。</p>
      <div class="spk-hrow"><button type="button" class="btn lg" @click="drafts.clear(); s.done = false; s.i = 0; enter()">从头再练</button><button type="button" class="btn primary lg" @click="emit('exit')">返回题库</button></div>
    </div>

    <template v-else-if="q">
      <!-- 考官实时阶段计时 HUD -->
      <ExaminerTimerHud
        :part="q.part"
        :phase="s.phase"
        :sim-mode="localSimMode"
        :recording="s.rec.on"
        :waiting="s.rec.waiting"
        :elapsed-sec="s.rec.sec"
        :remaining-sec="s.timer"
        :prep-wait="s.prepWait"
        :levels="s.level"
        :audio-level="s.audioLevel"
        :audio-supported="s.audioSupported"
        :transcript="s.transcript"
        :recorded-sec="s.my.sec || s.rec.sec"
        :show-toggle="!hideModeSwitch"
        @toggle-mode="setSimMode"
      />
      <p v-if="s.simNotice" class="spksim-notice" role="status" aria-live="polite">
        <Icon name="clock" size="xs" /><span>{{ s.simNotice }}</span>
      </p>

      <!-- 考官 -->
      <div class="spk-examiner">
        <div class="spk-avatar" :class="{ talking: s.speaking }"><Icon name="head" /></div>
        <div class="spk-ex-body">
          <div class="spk-hrow spk-ex-meta"><span class="spk-tag">Part {{ q.part }}</span><span class="muted">{{ q.topic }}</span></div>
          <div v-if="q.cue" class="spk-cue selectable">
            <h3 class="serif" lang="en">{{ q.cue.prompt }}</h3>
            <p v-if="s.showZh && q.cue.promptZh" class="spk-q-zh-line" lang="zh-CN">{{ q.cue.promptZh }}</p>
            <p class="spk-run-cue-say" lang="en">{{ cueLines(q.cue).say }}</p>
            <ul lang="en"><li v-for="(b, i) in cueLines(q.cue).items" :key="`${i}-${b}`">{{ b }}<span v-if="s.showZh && cueLines(q.cue).zh[i]" class="spk-run-cue-zh" lang="zh-CN">{{ cueLines(q.cue).zh[i] }}</span></li></ul>
          </div>
          <p v-else class="spk-q-say serif selectable" lang="en">{{ q.text }}</p>
          <p v-if="s.showZh && q.textZh" class="spk-q-zh-line" lang="zh-CN">{{ q.textZh }}</p>
          <div class="spk-hrow">
            <button type="button" class="btn ghost sm" :class="{ 'spk-playing': s.speaking }" @click="sayQ"><Icon name="vol" size="sm" />{{ s.speaking ? "考官正在提问…" : "再听一遍" }}</button>
            <button v-if="q.textZh || q.cue?.promptZh || q.cue?.bulletsZh?.length" type="button" class="btn ghost sm" :aria-pressed="s.showZh" @click="s.showZh = !s.showZh"><Icon name="translate" size="sm" />{{ s.showZh ? "隐藏中文" : "看中文" }}</button>
          </div>
        </div>
      </div>

      <!-- Part 2 准备 -->
      <div v-if="s.phase === 'prep'" class="spk-panel spk-prep">
        <div class="spk-prep-timer">
          <div class="spk-ring3" :class="{ wait: s.prepWait }" :style="{ '--p': ringPct }"><div><b class="num serif">{{ mmss(s.timer) }}</b><span>{{ s.prepWait ? "读完题再计时" : "准备时间" }}</span></div></div>
          <button v-if="s.prepWait" type="button" class="btn ghost sm" @click="startPrepNow">不等了，现在开始准备</button>
        </div>
        <div class="spk-prep-notes">
          <div class="label">电子草稿板（cue-notes · 3 个核心要点，作答时自动保留，不计分）</div>
          <div class="spksim-cue-grid" role="group" aria-label="Part 2 电子草稿板三要点">
            <label class="spksim-cue-field">
              <span class="spksim-cue-k">要点 1</span>
              <input v-model="s.cuePoints[0]" type="text" class="input spksim-cue-in" placeholder="背景 / 人物 / 地点关键词" @input="saveCueNotesDraft" />
            </label>
            <label class="spksim-cue-field">
              <span class="spksim-cue-k">要点 2</span>
              <input v-model="s.cuePoints[1]" type="text" class="input spksim-cue-in" placeholder="具体经过 / 细节例证" @input="saveCueNotesDraft" />
            </label>
            <label class="spksim-cue-field">
              <span class="spksim-cue-k">要点 3</span>
              <input v-model="s.cuePoints[2]" type="text" class="input spksim-cue-in" placeholder="个人感受 / 影响与收尾" @input="saveCueNotesDraft" />
            </label>
          </div>
          <textarea v-model="s.notes" class="textarea" rows="3" aria-label="Part 2 要点笔记" placeholder="补充自由关键词或地道短语（可选）" @input="saveCueNotesDraft" />
          <div class="spk-hrow spk-prep-acts"><button type="button" class="btn ghost" @click="toReview(); s.tab = 'sample'">直接看示范</button><button type="button" class="btn ghost" @click="toReview(); focusAnswer()">文字作答</button><span class="grow" /><button type="button" class="btn primary" @click="skipPrep"><Icon name="mic" size="sm" />准备好了，开始作答</button></div>
        </div>
      </div>

      <!-- 麦克风被系统拒绝：引导去系统设置 -->
      <div v-else-if="s.perm && (s.phase === 'ask' || s.phase === 'rec')" class="spk-panel spk-mic-guide">
        <span class="spk-mg-ic"><Icon name="mic" size="lg" /></span>
        <div class="grow">
          <h4>{{ s.perm === "restricted" ? "麦克风被系统限制了" : "需要打开麦克风权限" }}</h4>
          <p v-if="s.perm === 'restricted'">这台 Mac 的麦克风被家长控制或设备管理策略限制，「雅思训练」没法录音。可以请管理员放开，或者先用文字作答。</p>
          <template v-else>
            <p>「雅思训练」现在没有使用麦克风的权限。按下面打开后再回来录音：</p>
            <ol class="spk-mg-steps"><li>打开 <b>系统设置</b></li><li>进入 <b>隐私与安全性 → 麦克风</b></li><li>找到 <b>「雅思训练」</b>，把开关打开</li></ol>
            <p class="muted">打开后点「再试一次」。如果还是录不了，退出并重新打开「雅思训练」。</p>
          </template>
          <div class="spk-hrow spk-mg-btns">
            <button v-if="s.perm === 'denied'" type="button" class="btn primary sm" @click="openMicSettings()"><Icon name="gear" size="sm" />打开系统设置</button>
            <button type="button" class="btn sm" @click="s.perm = ''; startRec()"><Icon name="refresh" size="sm" />再试一次</button>
            <button type="button" class="btn ghost sm" @click="s.perm = ''; toReview()">先用文字作答</button>
          </div>
        </div>
      </div>

      <!-- 录音 -->
      <template v-else-if="s.phase === 'ask' || s.phase === 'rec'">
        <aside v-if="isCue && hasCueNotes" class="spksim-rec-notes" aria-label="你的 Part 2 草稿要点">
          <div class="spksim-rec-notes-head"><Icon name="note" size="xs" /><b>你的考场草稿（作答参考）</b></div>
          <ul v-if="s.cuePoints.some((p) => p.trim())" class="spksim-rec-notes-list">
            <li v-for="(pt, idx) in s.cuePoints" v-show="pt.trim()" :key="idx"><span>要点 {{ idx + 1 }}：</span>{{ pt }}</li>
          </ul>
          <p v-if="s.notes.trim()" class="spksim-rec-notes-free">{{ s.notes }}</p>
        </aside>
        <div class="spk-recorder" :class="{ on: s.rec.on }">
          <button type="button" class="spk-rec" :class="{ on: s.rec.on, waiting: s.rec.waiting }" :title="s.rec.on ? '停止（空格）' : s.rec.waiting ? '取消（Esc）' : '开始录音（空格）'" :aria-label="s.rec.on ? '停止录音' : s.rec.waiting ? '取消录音' : '开始录音'" @click="s.rec.on ? stopRec() : s.rec.waiting ? cancelWaiting() : startRec()"><span v-if="s.rec.waiting" class="spin" /><Icon v-else :name="s.rec.on ? 'stop' : 'mic'" size="lg" /></button>
          <div class="spk-wave" aria-hidden="true"><i v-for="(v, i) in (s.level.length ? s.level : Array(48).fill(0.03))" :key="i" :style="{ height: 4 + v * 70 + 'px' }" :class="{ on: s.rec.on }" /></div>
          <div class="spk-rec-side">
            <span class="num spk-rec-t" role="status" aria-live="polite">{{ s.rec.on ? (isCue ? `还剩 ${mmss(s.timer)}` : mmss(s.rec.sec)) : s.rec.waiting ? (isMac ? "正在打开麦克风…如出现系统弹窗请点「允许」" : "正在打开麦克风…还没开始计时") : "点麦克风或按空格开始作答" }}</span>
            <span v-if="s.rec.warn" class="spk-rec-warn" role="alert"><Icon name="info" size="xs" />{{ s.rec.warn }}</span>
            <div v-if="!s.rec.on && !s.rec.waiting" class="spk-hrow spk-hrow-1"><button type="button" class="btn ghost sm" @click="toReview(); focusAnswer()">文字作答</button><button type="button" class="btn ghost sm" @click="toReview(); s.tab = 'sample'">先看示范</button></div>
          </div>
        </div>
      </template>

      <!-- 作答与反馈 -->
      <template v-else>
        <div class="spk-panel spk-answer">
          <p v-if="s.rec.err" class="spk-warn-t" role="alert"><Icon name="info" size="sm" />{{ s.rec.err }}</p>
          <div class="spk-hrow"><div class="label grow">你的回答{{ s.grade ? "" : "（可修改）" }}</div><button type="button" class="btn ghost sm" @click="retry"><Icon name="refresh" size="sm" />重答</button></div>
          <div v-if="s.my.url" class="spk-my-rec">
            <div v-if="q.sample?.audio || q.sample?.text" class="seg sm"><button type="button" :class="{ on: s.cmp === 'mine' }" :aria-pressed="s.cmp === 'mine'" @click="s.cmp = 'mine'"><Icon name="mic" size="xs" />我的录音</button><button type="button" :class="{ on: s.cmp === 'sample' }" :aria-pressed="s.cmp === 'sample'" @click="s.cmp = 'sample'"><Icon name="vol" size="xs" />示范回答</button></div>
            <MiniAudio :key="s.cmp" class="wide" :src="s.cmp === 'mine' ? s.my.url : q.sample?.audio || null" :text="s.cmp === 'sample' ? q.sample?.text : ''" :duration="s.cmp === 'mine' ? s.my.sec : undefined" :label="s.cmp === 'mine' ? '回放我的录音' : '示范回答'" />
            <span class="muted spk-my-meta">{{ s.cmp === "mine" ? `${mmss(s.my.sec)} · ${s.my.kb} KB` : q.sample?.band ? `示范约 ${q.sample.band} 分` : "" }}</span>
          </div>
          <div v-if="s.transcribing" class="spk-tr-wait" role="status" aria-live="polite">
            <div class="spk-tr-bar"><i /></div>
            <div class="spk-hrow"><span class="typing"><i /><i /><i /></span><span>{{ s.tr.sec < 2 ? `正在上传录音（${s.my.kb} KB）…` : `服务器正在识别你的回答… ${s.tr.sec} 秒` }}</span></div>
            <div class="skel" style="height: 14px; width: 92%" /><div class="skel" style="height: 14px; width: 74%" />
            <span class="muted" style="font-size: var(--fs-12)">通常 5–20 秒；识别完会填在这里，可以修改后再评分。</span>
          </div>
          <template v-else-if="s.grade">
            <div class="transcript serif selectable" lang="en"><template v-for="(g, i) in segs" :key="i"><mark v-if="g.c" class="spk-tmark" :class="{ active: s.ann === g.idx }" tabindex="0" role="button" :aria-pressed="s.ann === g.idx" :title="g.c" @click="toggleAnn(g.idx)" @keydown.enter.prevent="toggleAnn(g.idx)" @keydown.space.prevent="toggleAnn(g.idx)">{{ g.text }}</mark><template v-else>{{ g.text }}</template></template></div>
            <div v-if="annItems.length" class="spk-ann-box" role="region" aria-label="表达批注">
              <div v-if="activeAnn" class="spk-ann-detail">
                <div class="spk-ann-head">
                  <span class="spk-ann-idx num">批注 {{ activeAnn.idx + 1 }} / {{ annItems.length }}</span>
                  <span class="spk-ann-quote selectable" lang="en">{{ activeAnn.quote }}</span>
                  <span class="grow" />
                  <div v-if="annItems.length > 1" class="spk-ann-nav">
                    <button type="button" class="btn ghost sm" aria-label="上一条批注" @click="stepAnn(-1)"><Icon name="chev-l" size="xs" /></button>
                    <button type="button" class="btn ghost sm" aria-label="下一条批注" @click="stepAnn(1)"><Icon name="chev-r" size="xs" /></button>
                  </div>
                  <button type="button" class="btn ghost sm" @click="s.ann = null">收起</button>
                </div>
                <p class="spk-ann-comment">{{ activeAnn.comment }}</p>
                <p v-if="activeAnn.suggestion" class="spk-ann-sugg selectable" lang="en"><span>建议改写：</span>{{ activeAnn.suggestion }}</p>
              </div>
              <div v-else class="spk-ann-hint">
                <span>共 {{ annItems.length }} 处表达批注，点击或聚焦标黄片段按回车可看修改建议</span>
                <button type="button" class="btn ghost sm" @click="s.ann = 0">查看第 1 处</button>
              </div>
            </div>
          </template>
          <textarea v-else ref="fileEl" v-model="s.transcript" class="textarea spk-ans-text" rows="4" aria-label="你的口语回答文字" placeholder="录音转写会显示在这里；没有麦克风也可以直接输入英文回答" />
          <p v-if="s.gErr" class="err-t" role="alert">{{ s.gErr }}<button v-if="aiState.checked && needsLogin()" type="button" class="link spk-inline-link" @click="openAccessCode"> · {{ aiState.status === "needs_code" || aiState.status === "invalid_code" ? "填访问码" : "登录" }}</button><button v-else-if="canRetranscribe" type="button" class="link spk-inline-link" @click="retranscribe"> · 重新转写</button></p>
        </div>

        <div class="spk-fb-tabs seg" role="tablist" aria-label="作答反馈方式" @keydown="onTabKey">
          <button :ref="(el) => { if (el) tabEls[0] = el as HTMLButtonElement; }" type="button" role="tab" :aria-selected="s.tab === 'sample'" :tabindex="s.tab === 'sample' ? 0 : -1" :class="{ on: s.tab === 'sample' }" @click="s.tab = 'sample'"><Icon name="book" size="sm" />示范回答</button>
          <button :ref="(el) => { if (el) tabEls[1] = el as HTMLButtonElement; }" type="button" role="tab" :aria-selected="s.tab === 'grade'" :tabindex="s.tab === 'grade' ? 0 : -1" :class="{ on: s.tab === 'grade' }" @click="s.tab = 'grade'"><Icon name="chart" size="sm" />AI 评分<em v-if="s.grade">约 {{ fmtBand(s.grade.overallBand) }}</em></button>
          <button :ref="(el) => { if (el) tabEls[2] = el as HTMLButtonElement; }" type="button" role="tab" :aria-selected="s.tab === 'coach'" :tabindex="s.tab === 'coach' ? 0 : -1" :class="{ on: s.tab === 'coach' }" @click="s.tab = 'coach'"><Icon name="chat" size="sm" />AI 陪练</button>
        </div>

        <div v-if="s.tab === 'sample'" class="spk-panel spk-fb-card" role="tabpanel">
          <SampleAnswer v-if="q.sample" :sample="q.sample" :source="`口语 · ${q.topic}`" />
          <div v-else class="spk-fb-empty"><Icon name="info" size="sm" />这道题没有示范回答。可以切到“AI 陪练”，让 AI 帮你想思路、改写回答。</div>
        </div>
        <div v-else-if="s.tab === 'grade'" class="spk-panel spk-fb-card" role="tabpanel">
          <SpeakingRubricCard
            v-if="s.grade"
            compact
            :title="`${q.topic} · Part ${q.part}`"
            :part="q.part"
            :question="qFull"
            :transcript="s.transcript"
            :grade="s.grade"
          />
          <div v-else class="g-empty">
            <div class="ai-empty-ic"><Icon name="spark" size="lg" /></div>
            <h3 class="serif">AI 评分</h3>
            <p>根据回答文字给流利与连贯、词汇、语法三项打分，标出问题片段并给出改写示范。发音要听录音才能判断，只凭文字不评，总分按可评的三项估算，仅供参考。</p>
            <AiGate v-if="s.quota" compact :quota="s.quota" />
            <AiGate v-else-if="aiState.checked && !aiState.configured" compact feature=" AI 评分" />
            <p v-else-if="s.grading" class="spk-hrow muted" role="status" aria-live="polite"><span class="typing"><i /><i /><i /></span>正在评分…</p>
            <button v-else type="button" class="btn primary" :disabled="!s.transcript.trim()" @click="grade"><Icon name="spark" size="sm" />{{ s.transcript.trim() ? "开始评分" : "先录音或输入回答" }}</button>
          </div>
        </div>
        <div v-else class="spk-panel spk-fb-card coach" role="tabpanel"><AiChat :key="q.key" :scope="`speaking:${q.key}`" :context="coachCtx" :actions="coachActions" compact placeholder="可以让 AI 改写你的回答、像考官一样追问，或者在你卡住时给思路。" /></div>

        <div class="spk-hrow spk-run-foot">
          <span class="grow" />
          <button type="button" class="btn primary lg" :disabled="s.saving" @click="next">{{ s.i < queue.length - 1 ? "下一题" : "完成" }}<Icon name="chev-r" size="sm" /></button>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.spk-run { max-width: 860px; margin: 0 auto; padding: 22px 32px 60px; display: flex; flex-direction: column; gap: 20px; }
.spk-run-head { display: flex; align-items: center; gap: 8px; }
.spk-run-count { font-family: var(--font-display); font-size: 22px; }
.spk-run-count span { font-size: 15px; color: var(--c-text-3); }
.spk-stepper2 { display: flex; gap: 4px; }
.spk-stepper2 span { flex: 1; height: 4px; border-radius: 2px; background: var(--c-surface-3); transition: background var(--dur); }
.spk-stepper2 span.done { background: var(--c-correct); } .spk-stepper2 span.on { background: var(--c-primary); }
.spk-examiner { display: flex; gap: 16px; animation: spk-in var(--dur-slow) var(--ease); }
@keyframes spk-in { from { opacity: 0; transform: translateY(6px); } }
.spk-examiner .spk-avatar { width: 44px; height: 44px; border-radius: 50%; background: var(--c-surface-3); color: var(--c-text-2); display: grid; place-items: center; flex: none; transition: box-shadow var(--dur); }
.spk-examiner .spk-avatar.talking { box-shadow: 0 0 0 4px var(--c-primary-soft); color: var(--c-primary-text); animation: spk-pulse-talk 1.2s infinite; }
@keyframes spk-pulse-talk { 50% { box-shadow: 0 0 0 8px var(--c-primary-soft); } }
.spk-ex-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
.spk-ex-meta { flex-wrap: wrap; }
.spk-ex-meta .muted { font-size: var(--fs-12); }
.spk-q-say { font-size: 26px; line-height: 1.45; font-weight: 400; overflow-wrap: anywhere; }
.spk-q-zh-line { color: var(--c-text-2); font-size: var(--fs-14); line-height: 1.6; overflow-wrap: anywhere; }
.btn.spk-playing { color: var(--c-primary-text); }
.spk-cue { border: 1px solid var(--c-border); border-radius: var(--r-xl); background: var(--c-surface); padding: 20px 24px; font-family: var(--font-read); width: 100%; box-shadow: var(--sh-2); }
.spk-cue h3 { font-size: 22px; font-weight: 500; line-height: 1.4; overflow-wrap: anywhere; }
.spk-run-cue-say { margin: 10px 0 4px; color: var(--c-text-2); font-size: 15.5px; }
.spk-cue ul { margin: 0; padding-left: 22px; font-size: 16.5px; line-height: 1.75; }
.spk-cue li { overflow-wrap: anywhere; }
.spk-cue li + li { margin-top: 4px; }
.spk-run-cue-zh { display: block; font-family: var(--font-ui); font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.55; margin-top: 2px; margin-bottom: 4px; overflow-wrap: anywhere; }
/* Part 2 准备：左计时、右笔记，1280×720 下不用滚动就能看到「开始作答」 */
.spk-prep { display: flex; align-items: stretch; gap: 28px; padding: 22px 24px; }
.spk-prep-timer { flex: none; width: 150px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
.spk-prep-timer .btn { white-space: normal; height: auto; min-height: 28px; padding: 4px 8px; line-height: 1.4; text-align: center; }
.spk-prep-notes { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.spk-prep-notes .label { margin: 0; }
.spk-prep-notes .textarea { flex: 1; min-height: 104px; resize: none; font-size: var(--fs-14); }
.spk-prep-acts { margin-top: 4px; }
.spk-ring3 { --p: 1; width: 124px; height: 124px; border-radius: 50%; display: grid; place-items: center; background: conic-gradient(var(--c-primary) calc(var(--p) * 360deg), var(--c-surface-3) 0); transition: background var(--dur) var(--ease); }
.spk-ring3.wait { background: conic-gradient(color-mix(in srgb, var(--c-primary) 45%, var(--c-surface-3)) calc(var(--p) * 360deg), var(--c-surface-3) 0); }
.spk-ring3 > div { width: 110px; height: 110px; border-radius: 50%; background: var(--c-surface); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; }
.spk-ring3 b { font-size: 32px; font-weight: 500; line-height: 1.1; }
.spk-ring3 span { font-size: var(--fs-11); color: var(--c-text-2); }
.spk-recorder { display: flex; align-items: center; gap: 18px; background: var(--n-0); border: 1px solid var(--c-border); border-radius: 28px; padding: 16px 20px; box-shadow: 0 2px 12px rgba(60,45,30,.06); transition: border-color var(--dur); }
.spk-recorder.on { border-color: var(--c-wrong-soft); }
.spk-rec { width: 60px; height: 60px; border-radius: 50%; border: 0; display: grid; place-items: center; background: var(--c-primary-fill); color: var(--c-on-primary); box-shadow: 0 0 0 6px var(--c-primary-soft); flex: none; transition: transform var(--dur-fast); }
.spk-rec:hover { transform: scale(1.04); }
.spk-rec.on { background: var(--c-wrong); animation: spk-pulse-rec 1.4s infinite; }
@keyframes spk-pulse-rec { 50% { box-shadow: 0 0 0 11px var(--c-wrong-soft); } }
/* 波形铺满录音条中段（原来每根最宽 4px，只占左半边） */
.spk-wave { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: 3px; height: 70px; overflow: hidden; padding: 0 4px; }
.spk-wave i { flex: 1 1 0; max-width: 6px; min-width: 2px; max-height: 100%; border-radius: 3px; background: var(--c-border-strong); transition: height 80ms linear, background var(--dur-fast); }
.spk-wave i.on { background: var(--c-primary); }
.spk-rec-side { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; flex: none; }
.spk-rec-t { font-size: var(--fs-13); color: var(--c-text-2); }
.spk-recorder.on .spk-rec-t { font-size: 18px; font-family: var(--font-display); color: var(--c-text); }
.spk-rec-warn { display: flex; gap: 5px; align-items: flex-start; font-size: var(--fs-12); color: var(--c-warn-text); max-width: 300px; text-align: right; line-height: 1.5; }
.spk-rec.waiting { background: var(--c-surface-3); color: var(--c-text-2); box-shadow: 0 0 0 6px var(--c-hover); }
.spk-rec .spin { width: 22px; height: 22px; border-radius: 50%; border: 2.5px solid var(--c-primary-soft-2); border-top-color: var(--c-primary); animation: spk-spin .8s linear infinite; }
@keyframes spk-spin { to { transform: rotate(360deg); } }
.spk-my-rec { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border-radius: 14px; background: var(--c-bg); }
.spk-my-rec .seg button { display: inline-flex; align-items: center; gap: 5px; }
.spk-my-rec .mini-audio.wide { flex: 1; min-width: 240px; }
.spk-my-rec .mini-audio.wide :deep(.ma-track) { flex: 1; width: auto; }
.spk-my-rec .mini-audio.wide :deep(.ma-track::before), .spk-my-rec .mini-audio.wide :deep(.ma-track i) { height: 5px; }
.spk-my-meta { font-size: var(--fs-12); }
.spk-tr-wait { display: flex; flex-direction: column; gap: 10px; padding: 6px 0 2px; color: var(--c-text-2); font-size: var(--fs-13); }
.spk-tr-bar { height: 3px; border-radius: 2px; background: var(--c-surface-3); overflow: hidden; position: relative; }
.spk-tr-bar i { position: absolute; top: 0; bottom: 0; width: 35%; background: var(--c-primary); border-radius: 2px; animation: spk-tr-move 1.3s var(--ease-in-out) infinite; }
@keyframes spk-tr-move { from { left: -35%; } to { left: 100%; } }
.spk-answer { padding: 16px 20px 20px; display: flex; flex-direction: column; gap: 10px; }
.spk-answer > .spk-hrow:first-of-type .label { color: var(--c-text-2); }
.spk-answer .label { margin: 0; }
.spk-answer .transcript { font-size: calc(17px * var(--text-scale)); line-height: 1.85; white-space: pre-wrap; overflow-wrap: anywhere; }
.spk-ans-text { font-family: var(--font-read); font-size: 16px; line-height: 1.7; min-height: 104px; }
.spk-tmark { background: var(--c-warn-soft); border-bottom: 2px solid var(--c-warn); border-radius: 3px; padding: 1px 2px; color: inherit; cursor: pointer; transition: background var(--dur-fast), box-shadow var(--dur-fast); }
.spk-tmark:hover, .spk-tmark.active { background: var(--c-hl); }
.spk-tmark:focus-visible { outline: 2px solid var(--c-primary); outline-offset: 2px; }
.spk-ann-box { border-radius: var(--r-md); background: var(--c-surface-2); border: 1px solid var(--c-divider); padding: 10px 12px; font-size: var(--fs-13); line-height: 1.65; }
.spk-ann-hint { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; color: var(--c-text-2); font-size: var(--fs-12); }
.spk-ann-detail { display: flex; flex-direction: column; gap: 6px; }
.spk-ann-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.spk-ann-idx { font-size: var(--fs-12); font-weight: var(--fw-semibold); color: var(--c-warn-text); background: var(--c-warn-soft); padding: 1px 7px; border-radius: 6px; }
.spk-ann-quote { font-family: var(--font-read); font-style: italic; color: var(--c-text); overflow-wrap: anywhere; }
.spk-ann-nav { display: inline-flex; align-items: center; gap: 2px; }
.spk-ann-comment { color: var(--c-text-2); overflow-wrap: anywhere; }
.spk-ann-sugg { color: var(--c-correct-text); font-family: var(--font-read); overflow-wrap: anywhere; }
.spk-ann-sugg span { font-family: var(--font-ui); font-weight: var(--fw-medium); }
.spk-inline-link { border: 0; background: transparent; padding: 0; font: inherit; color: var(--c-primary-text); cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
.spk-fb-tabs { align-self: flex-start; }
.spk-fb-tabs button { display: inline-flex; align-items: center; gap: 6px; padding: 5px 14px; }
.spk-fb-tabs em { font-style: normal; color: var(--c-primary-text); font-weight: 600; }
.spk-fb-card { padding: 20px 22px; animation: spk-fb-in var(--dur) var(--ease); }
@keyframes spk-fb-in { from { opacity: 0; } }
.spk-fb-card.coach { padding: 0; height: min(460px, 65dvh); min-height: 320px; display: flex; flex-direction: column; overflow: hidden; }
.spk-fb-empty { display: flex; gap: 8px; align-items: center; color: var(--c-text-2); line-height: 1.6; }
.g-band.spk-sg { padding: 0 0 16px; margin-bottom: 14px; border-bottom: 1px solid var(--c-divider); }
.spk-fb-card .label { color: var(--c-text-2); font-weight: var(--fw-semibold); margin-bottom: 6px; }
.spk-fb-card .rewrite { margin-bottom: 12px; overflow-wrap: anywhere; }
.spk-run-foot { margin-top: 2px; }
.spk-run-done { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; padding: 40px 24px; }
.spk-run-done .spk-end-ic { width: 60px; height: 60px; border-radius: 50%; background: var(--c-correct-soft); color: var(--c-correct); display: grid; place-items: center; }
.spk-run-done h2 { font-size: 28px; font-weight: 500; }
.spk-run-done .spk-hrow { margin-top: 10px; }
.spk-warn-t { display: flex; align-items: flex-start; gap: 6px; color: var(--c-warn-text); font-size: var(--fs-13); line-height: 1.6; margin-top: 8px; flex-wrap: wrap; }
.spk-mic-guide { display: flex; gap: 16px; align-items: flex-start; padding: 20px 22px; border: 1px solid var(--c-warn); }
.spk-mic-guide .spk-mg-ic { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--c-surface-3); color: var(--c-warn-text); flex: none; }
.spk-mic-guide h4 { font-size: var(--fs-16, 16px); font-weight: 600; margin-bottom: 4px; }
.spk-mic-guide p { color: var(--c-text-2); line-height: 1.7; font-size: var(--fs-13); }
.spk-mic-guide .spk-mg-steps { margin: 6px 0 8px; padding-left: 20px; line-height: 1.9; font-size: var(--fs-13); }
.spk-mic-guide .spk-mg-btns { margin-top: 12px; flex-wrap: wrap; }
/* ai.css 给 .fb-card 的有序清单样式（改名后在这里接上） */
.spk-fb-card ol.spk-check { margin: 0; padding-left: 20px; font-size: var(--fs-13); line-height: 1.75; overflow-wrap: anywhere; }
.spk-fb-card ol.spk-check li + li { margin-top: 6px; }
.spk-fb-card ol.spk-check li::marker { color: var(--c-text-3); font-variant-numeric: tabular-nums; }
/* 复制给 ChatGPT 横条 */
.spk-gpt { border-radius: 18px; background: var(--c-primary-soft); padding: 12px 14px 12px 16px; display: flex; flex-direction: column; gap: 12px; }
.spk-gpt-head { display: flex; align-items: center; gap: 12px; }
.spk-gpt-ic { width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; flex: none; background: var(--c-primary-fill); color: var(--c-on-primary); }
.spk-gpt-txt { flex: 1; min-width: 0; }
.spk-gpt-txt b { display: block; font-size: var(--fs-14); font-weight: 600; color: var(--c-text); }
.spk-gpt-txt p { font-size: var(--fs-12); color: var(--c-text-2); margin-top: 2px; line-height: 1.5; }
.spk-gpt-head .btn { flex: none; }
.spk-gpt-more { display: flex; flex-direction: column; gap: 12px; padding-top: 10px; border-top: 1px solid var(--c-primary-soft-2); }
.spksim-notice { display: flex; align-items: center; gap: 6px; padding: 8px 12px; border-radius: var(--r-md); background: var(--c-primary-soft); color: var(--c-primary-text); font-size: var(--fs-12); font-weight: var(--fw-medium); margin: -8px 0 0; }
.spksim-cue-grid { display: flex; flex-direction: column; gap: 6px; }
.spksim-cue-field { display: flex; align-items: center; gap: 8px; }
.spksim-cue-k { flex: none; min-width: 46px; font-size: var(--fs-12); font-weight: var(--fw-semibold); color: var(--c-primary-text); }
.spksim-cue-in { flex: 1; min-width: 0; height: 34px; font-size: var(--fs-13); }
.spksim-rec-notes { border-radius: var(--r-lg); border: 1px dashed var(--c-border-strong); background: var(--c-surface-2); padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
.spksim-rec-notes-head { display: flex; align-items: center; gap: 6px; font-size: var(--fs-12); color: var(--c-primary-text); }
.spksim-rec-notes-list { margin: 0; padding-left: 18px; font-size: var(--fs-13); line-height: 1.65; color: var(--c-text); }
.spksim-rec-notes-list span { color: var(--c-text-2); font-weight: var(--fw-medium); }
.spksim-rec-notes-free { margin: 0; font-size: var(--fs-12); color: var(--c-text-2); line-height: 1.55; white-space: pre-wrap; }
@media (max-width: 1100px) { .spk-run { padding: 18px 22px 48px; } .spk-q-say { font-size: 22px; } }
/* 手机竖屏（≤720px）：动作行允许换行，长题卡与准备/录音区自适应单列 */
@media (max-width: 720px) {
  .spk-run { padding: 14px 14px calc(40px + env(safe-area-inset-bottom)); gap: 14px; }
  .spk-run-head { flex-wrap: wrap; }
  .spk-examiner { flex-direction: column; gap: 10px; }
  .spk-examiner .spk-avatar { width: 34px; height: 34px; }
  .spk-q-say { font-size: 19px; }
  .spk-cue { padding: 16px 14px; }
  .spk-cue h3 { font-size: 19px; }
  .spk-cue ul { padding-left: 18px; font-size: 15.5px; }
  .spk-prep { flex-direction: column; gap: 16px; padding: 16px 14px; }
  .spk-prep-timer { width: 100%; flex-direction: row; flex-wrap: wrap; justify-content: center; gap: 12px; }
  .spk-ring3 { width: 96px; height: 96px; }
  .spk-ring3 > div { width: 84px; height: 84px; }
  .spk-ring3 b { font-size: 24px; }
  .spk-prep-acts > .grow { display: none; }
  .spk-run .spk-hrow { flex-wrap: wrap; }
  .spk-prep-acts > .btn { flex: 1 1 auto; }
  .spk-prep-timer .btn { min-height: 40px; }
  .spk-mic-guide { flex-direction: column; gap: 10px; padding: 16px 14px; }
  .spk-recorder { flex-wrap: wrap; gap: 12px; padding: 14px 16px; border-radius: 20px; }
  .spk-wave { flex: 1 1 calc(100% - 76px); height: 48px; }
  .spk-rec-side { flex: 1 0 100%; align-items: stretch; text-align: left; }
  .spk-rec-warn { max-width: none; text-align: left; }
  .spk-answer { padding: 14px; }
  .spk-my-rec .mini-audio.wide { min-width: 0; flex: 1 0 100%; }
  .spk-fb-tabs { align-self: stretch; max-width: 100%; overflow-x: auto; }
  .spk-fb-tabs button { flex: 1 0 auto; min-height: 40px; padding: 6px 10px; }
  .spk-fb-card { padding: 16px 14px; }
  /* 录音条在手机上放不下第三个按钮：复制入口用上方横条那个 */
  .spk-gpt { padding: 12px; }
  .spk-gpt-head { flex-wrap: wrap; gap: 10px; }
  .spk-gpt-txt { flex: 1 1 calc(100% - 46px); }
  .spk-gpt-head .btn { flex: 1 1 auto; }
  .spk-gpt-head .spk-gpt-copy { flex: 2 1 auto; }
}
@media (max-width: 480px) {
  .spk-wave { gap: 2px; padding: 0 2px; }
  .spk-wave i { min-width: 1px; }
  .spk-fb-tabs button { flex: 1 1 auto; min-width: 0; padding: 6px 6px; gap: 3px; justify-content: center; white-space: normal; flex-wrap: wrap; row-gap: 1px; line-height: 1.25; }
  .spk-fb-tabs em { margin-left: 2px; }
}
</style>
