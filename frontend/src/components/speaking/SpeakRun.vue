<script setup lang="ts">
// 口语练习引擎（话题练习和整套模考共用）：考官音频播报题目 → 录音作答（或文字作答）→ 转写
// → 看示范回答 / AI 评分 / AI 陪练。Part 2 题卡：准备 1 分钟（可记要点）+ 作答 2 分钟自动停止。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import AiGate from "@/components/AiGate.vue";
import AiChat from "@/components/AiChat.vue";
import SampleAnswer from "./SampleAnswer.vue";
import MiniAudio from "@/components/MiniAudio.vue";
import { bandLine, BAND_NOTE, critText, fmtBand, rangeText } from "@/lib/band";
import { ai, aiErrorText, aiState, isCapMissing, openAccessCode, refreshAi, type Grade } from "@/lib/ai";
import { kvGet, kvSet } from "@/lib/kv";
import { speak, stopSpeech } from "@/lib/vocab/speech";
import { cueLines, markPracticed, type RunQ } from "@/lib/speaking";
import { isMac, openMicSettings, requestMicAccess } from "@/lib/mic";

const props = defineProps<{ queue: RunQ[]; title: string; start?: number }>();
const emit = defineEmits<{ exit: [] }>();
interface Rec { at: string; part: number; question: string; transcript: string; band?: number | null; grade?: Grade | null }
const s = reactive({
  i: props.start || 0, phase: "ask" as "ask" | "prep" | "rec" | "review", notes: "", speaking: false,
  rec: { on: false, sec: 0, err: "", waiting: false, warn: "" }, perm: "" as "" | "denied" | "restricted", my: { url: "", sec: 0, kb: 0 }, cmp: "mine" as "mine" | "sample", tr: { sec: 0 }, transcript: "", transcribing: false, grading: false, grade: null as Grade | null, gErr: "",
  timer: 0, prepWait: false, level: [] as number[], tab: "sample" as "sample" | "grade" | "coach", showZh: false, done: false
});
const q = computed(() => props.queue[s.i]);
const isCue = computed(() => !!q.value?.cue);
let media: MediaRecorder | null = null; let chunks: Blob[] = []; let stream: MediaStream | null = null; let tickT = 0; let analyser: AnalyserNode | null = null; let raf = 0; let actx: AudioContext | null = null;
onMounted(() => { refreshAi(); enter(); window.addEventListener("keydown", onKey); });
onBeforeUnmount(() => { stopAll(); stopSpeech(); window.removeEventListener("keydown", onKey); dropMine(); });
function dropMine() { if (s.my.url) URL.revokeObjectURL(s.my.url); s.my = { url: "", sec: 0, kb: 0 }; s.cmp = "mine"; }

let runTok = 0; // 每进一题 +1：进行中的转写、评分、朗读结果只认自己那一题
// 同一轮练习里各题的文字草稿和评分（切到别的题再回来时恢复；「重答」才清空）
const drafts = new Map<string, { transcript: string; grade: Grade | null }>();
function saveDraft() { const k = q.value?.key; if (!k) return; if (s.transcript.trim() || s.grade) drafts.set(k, { transcript: s.transcript, grade: s.grade }); else drafts.delete(k); }
function enter(fresh = false) {
  runTok++; s.transcribing = false; s.grading = false; s.speaking = false;
  if (fresh && q.value) drafts.delete(q.value.key);
  const d = q.value ? drafts.get(q.value.key) : undefined;
  stopAll(); dropMine(); s.perm = ""; s.transcript = d?.transcript || ""; s.grade = d?.grade || null; s.gErr = ""; s.rec = { on: false, sec: 0, err: "", waiting: false, warn: "" }; s.notes = ""; s.tab = "sample"; s.showZh = false; s.level = [];
  if (d) { s.phase = "review"; s.tab = d.grade ? "grade" : "sample"; return; }
  if (isCue.value) {
    // 准备 1 分钟从考官读完题卡后才开始计时（读题期间显示「考官正在读题」）
    s.phase = "prep"; s.timer = 60; s.prepWait = true;
    const my = runTok;
    const begin = () => {
      if (my !== runTok || s.phase !== "prep" || !s.prepWait) return;
      // 读题期间又点了「再听一遍」：等这次播完再开始计时
      if (s.speaking) { const off = watch(() => s.speaking, (v) => { if (!v) { off(); begin(); } }); return; }
      s.prepWait = false; countdown(() => startRec());
    };
    say("Now, I'm going to give you a topic, and I'd like you to talk about it for one to two minutes. You have one minute to think about what you are going to say.", null)
      .then(() => (my === runTok && s.phase === "prep" && !s.speaking && q.value?.audio ? say(q.value.text, q.value.audio) : undefined))
      .catch(() => null).finally(begin);
  } else { s.phase = "ask"; sayQ(); }
}
/** 不等考官读完，直接开始 1 分钟准备 */
function startPrepNow() { if (s.phase !== "prep" || !s.prepWait) return; sayTok++; stopSpeech(); s.speaking = false; s.prepWait = false; countdown(() => startRec()); }
let sayTok = 0;
async function say(text: string, url: string | null | undefined) { const my = ++sayTok; s.speaking = true; try { await speak(text, { url, accent: "en-GB" }); } finally { if (my === sayTok) s.speaking = false; } }
function sayQ() { if (q.value) say(q.value.text, q.value.audio); }
function countdown(then: () => void) { clearInterval(tickT); tickT = window.setInterval(() => { s.timer--; if (s.timer <= 0) { clearInterval(tickT); then(); } }, 1000); }
function skipPrep() { clearInterval(tickT); s.prepWait = false; startRec(); }
// 录音：先拿到麦克风并确认有真实信号（macOS 首次授权弹窗没点“允许”时，流里全是数字静音），
// 再启动 MediaRecorder，等 onstart 后才开始计时。Part 2 的 1 分钟准备计时不受影响。
let recToken = 0;
async function startRec() {
  if (s.rec.on || s.rec.waiting) return;
  stopSpeech(); s.speaking = false; s.rec.err = ""; s.rec.warn = ""; s.rec.waiting = true; s.phase = "rec"; clearInterval(tickT);
  const my = ++recToken;
  // 先向主进程要系统授权：macOS 未决定时这里会弹系统授权框并等用户选择；已拒绝则显示引导卡，不再盲目开麦
  s.perm = "";
  const acc = await requestMicAccess();
  if (my !== recToken) return;
  if (acc && !acc.granted && (acc.status === "denied" || acc.status === "restricted")) {
    s.rec.waiting = false; s.perm = acc.status; s.phase = isCue.value ? "rec" : "ask"; return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (my !== recToken) { stream.getTracks().forEach((t) => t.stop()); return; }
    actx = new AudioContext(); const src = actx.createMediaStreamSource(stream); analyser = actx.createAnalyser(); analyser.fftSize = 256; src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount); const td = new Float32Array(analyser.fftSize);
    const loop = () => { if (!analyser) return; analyser.getByteFrequencyData(data); const v = data.reduce((a, b) => a + b, 0) / data.length / 255; s.level = [...s.level.slice(-47), v]; raf = requestAnimationFrame(loop); }; loop();
    // 等待真实信号（最多 15 秒；2 秒后提示去系统弹窗点允许）
    const t0 = Date.now(); let heard = false;
    while (my === recToken && Date.now() - t0 < 15000) {
      analyser.getFloatTimeDomainData(td);
      if (td.some((x) => Math.abs(x) > 1e-5)) { heard = true; break; }
      if (Date.now() - t0 > 2000) s.rec.warn = "等待麦克风权限：如果出现系统弹窗，请点「允许」。";
      await new Promise((r) => setTimeout(r, 120));
    }
    if (my !== recToken) return;
    s.rec.warn = heard ? "" : "没有收到麦克风的声音：请在 系统设置 → 隐私与安全性 → 麦克风 里允许「雅思训练」，或检查输入设备。";
    chunks = []; media = new MediaRecorder(stream);
    media.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    media.onstop = onStopped;
    await new Promise<void>((res) => { media!.onstart = () => res(); media!.start(250); });
    if (my !== recToken) return;
    s.rec.waiting = false; s.rec.on = true; s.rec.sec = 0;
    s.timer = isCue.value ? 120 : 0;
    tickT = window.setInterval(() => { s.rec.sec++; if (isCue.value) { s.timer--; if (s.timer <= 0) stopRec(); } }, 1000);
  } catch (e: any) {
    if (my !== recToken) return;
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
function stopRec() { clearInterval(tickT); if (media && media.state !== "inactive") media.stop(); s.rec.on = false; }
function stopAll() { recToken++; clearInterval(tickT); cancelAnimationFrame(raf); analyser = null; s.rec.waiting = false; try { if (media && media.state !== "inactive") { media.onstop = null; media.stop(); } } catch { /* */ } stream?.getTracks().forEach((t) => t.stop()); actx?.close().catch(() => null); actx = null; s.rec.on = false; }
function toReview() { stopSpeech(); s.speaking = false; clearInterval(tickT); s.phase = "review"; }
async function onStopped() {
  cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop());
  const sec = s.rec.sec;
  toReview();
  const blob = new Blob(chunks, { type: chunks[0]?.type || "audio/webm" });
  if (!chunks.length || blob.size < 2048 || sec < 1) { s.gErr = "这次没有录到声音（录音太短或麦克风没有信号）。可以点「重答」再录一次，或直接输入回答文字。"; return; }
  dropMine(); s.my = { url: URL.createObjectURL(blob), sec, kb: Math.round(blob.size / 1024) };
  if (!aiState.configured) { s.gErr = "填访问码即可自动转写录音和 AI 评分。现在可以回放自己的录音、直接输入回答文字，或先看示范回答。"; return; }
  if (!aiState.caps.transcribe) { s.gErr = "录音转写暂时不可用（服务端还不支持）。可以回放录音后直接输入回答文字，AI 评分照常可用。"; return; }
  s.transcribing = true; s.tr.sec = 0;
  const my = runTok; const key = q.value.key;
  const t = window.setInterval(() => s.tr.sec++, 1000);
  try { const text = (await ai.transcribe(blob)).text; if (my !== runTok) return; s.transcript = text; markPracticed(key); if (!s.transcript.trim()) s.gErr = "没有识别出文字：可能声音太小。可以回放听一下，或直接输入回答。"; }
  catch (e: any) { if (my !== runTok) return; s.gErr = isCapMissing(e) ? "录音转写暂时不可用（服务端还不支持）。可以回放录音后直接输入回答文字，AI 评分照常可用。" : e?.code === "AI_MEDIA_UNREADABLE" ? "服务器没能识别这段录音（可能太短或没有声音）。可以回放听一下，或直接输入回答文字。" : `转写没有成功：${aiErrorText(e, "录音转写")}。可以直接输入回答文字。`; }
  finally { clearInterval(t); if (my === runTok) s.transcribing = false; }
}
async function grade() {
  if (!q.value || !s.transcript.trim()) return;
  if (s.grading) return;
  s.grading = true; s.gErr = ""; s.tab = "grade";
  const my = runTok; const cur = q.value; const transcript = s.transcript;
  try {
    const g = await ai.gradeSpeaking({ question: `Part ${cur.part}: ${cur.cue ? qFull.value.replace(/\n/g, " ") : cur.text}`, transcript });
    markPracticed(cur.key, g.overallBand);
    if (my === runTok) s.grade = g;
    const hist = await kvGet<Rec[]>("speaking-history", []);
    hist.unshift({ at: new Date().toISOString(), part: cur.part, question: cur.text, transcript, band: g.overallBand, grade: g });
    kvSet("speaking-history", hist.slice(0, 200)).catch(() => null);
  } catch (e: any) { if (my === runTok) s.gErr = aiErrorText(e, " AI 评分"); }
  finally { if (my === runTok) s.grading = false; }
}
function next() {
  // 只有真正作答过（有录音、有回答文字或已评分）才算练过；只看示范或跳过不打勾
  if (s.transcript.trim() || s.my.url || s.grade) markPracticed(q.value.key, s.grade?.overallBand);
  saveDraft(); stopAll(); stopSpeech();
  if (s.i < props.queue.length - 1) { s.i++; enter(); } else { s.done = true; }
}
function finish() { if (!s.done && q.value && (s.transcript.trim() || s.my.url || s.grade)) markPracticed(q.value.key, s.grade?.overallBand); stopAll(); stopSpeech(); emit("exit"); }
function prev() { if (s.i > 0) { saveDraft(); s.done = false; s.i--; enter(); } }
function onKey(e: KeyboardEvent) {
  if (s.done) return;
  const t = e.target as HTMLElement; if (/INPUT|TEXTAREA/.test(t.tagName)) return;
  if (e.key === " " && (s.phase === "ask" || s.phase === "rec")) { e.preventDefault(); s.rec.on ? stopRec() : startRec(); }
}
const LABELS: Record<string, string> = { fluencyAndCoherence: "流利与连贯", lexicalResource: "词汇", grammaticalRangeAndAccuracy: "语法", pronunciation: "发音" };
const mmss = (n: number) => `${Math.floor(Math.max(0, n) / 60)}:${String(Math.max(0, n) % 60).padStart(2, "0")}`;
const segs = computed(() => {
  const t = s.transcript; const anns = (s.grade?.annotations || []).filter((a) => a.end > a.start && a.end <= t.length).sort((a, b) => a.start - b.start);
  const out: { text: string; c?: string }[] = []; let pos = 0;
  for (const a of anns) { if (a.start < pos) continue; out.push({ text: t.slice(pos, a.start) }, { text: t.slice(a.start, a.end), c: `${a.comment}${a.suggestion ? " → " + a.suggestion : ""}` }); pos = a.end; }
  out.push({ text: t.slice(pos) }); return out;
});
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
const ringPct = computed(() => (isCue.value ? (s.phase === "prep" ? s.timer / 60 : s.timer / 120) : 0));
const fileEl = ref<HTMLTextAreaElement | null>(null);
function focusAnswer() { nextTick(() => fileEl.value?.focus()); }
</script>

<template>
  <div class="spk-run">
    <div class="run-head">
      <div class="grow"><div class="run-count num">第 {{ s.i + 1 }} <span>/ {{ queue.length }} 题</span></div></div>
      <button class="btn ghost sm" :disabled="s.i === 0" @click="prev"><Icon name="chev-l" size="sm" />上一题</button>
      <button class="btn sm" @click="finish">结束练习</button>
    </div>
    <div class="stepper2"><span v-for="(x, i) in queue" :key="x.key" :class="{ done: i < s.i, on: i === s.i }" :title="`Part ${x.part}`" /></div>

    <div v-if="s.done" class="card run-done">
      <div class="end-ic"><Icon name="check" size="xl" /></div>
      <h2 class="serif">这一轮练完了</h2>
      <p class="muted-2">共 {{ queue.length }} 题。练过的题会在题库里打勾，可以随时回来再练。</p>
      <div class="row gap-2"><button class="btn lg" @click="drafts.clear(); s.done = false; s.i = 0; enter()">从头再练</button><button class="btn primary lg" @click="emit('exit')">返回题库</button></div>
    </div>

    <template v-else-if="q">
      <!-- 考官 -->
      <div class="examiner">
        <div class="avatar" :class="{ talking: s.speaking }"><Icon name="head" /></div>
        <div class="ex-body">
          <div class="row gap-2 ex-meta"><span class="tag">Part {{ q.part }}</span><span class="muted">{{ q.topic }}</span></div>
          <div v-if="q.cue" class="cue">
            <h3 class="serif">{{ q.cue.prompt }}</h3>
            <p v-if="s.showZh && q.cue.promptZh" class="q-zh-line">{{ q.cue.promptZh }}</p>
            <p class="cue-say">{{ cueLines(q.cue).say }}</p>
            <ul><li v-for="(b, i) in cueLines(q.cue).items" :key="b">{{ b }}<span v-if="s.showZh && cueLines(q.cue).zh[i]" class="cue-zh">{{ cueLines(q.cue).zh[i] }}</span></li></ul>
          </div>
          <p v-else class="q-say serif selectable">{{ q.text }}</p>
          <p v-if="s.showZh && q.textZh" class="q-zh-line">{{ q.textZh }}</p>
          <div class="row gap-2">
            <button class="btn ghost sm" :class="{ playing: s.speaking }" @click="sayQ"><Icon name="vol" size="sm" />{{ s.speaking ? "考官正在提问…" : "再听一遍" }}</button>
            <button v-if="q.textZh || q.cue?.promptZh || q.cue?.bulletsZh?.length" class="btn ghost sm" @click="s.showZh = !s.showZh"><Icon name="translate" size="sm" />{{ s.showZh ? "隐藏中文" : "看中文" }}</button>
          </div>
        </div>
      </div>

      <!-- Part 2 准备 -->
      <div v-if="s.phase === 'prep'" class="card prep">
        <div class="ring3" :style="{ '--p': ringPct }"><div><b class="num serif">{{ mmss(s.timer) }}</b><span>{{ s.prepWait ? "读完题再计时" : "准备时间" }}</span></div></div>
        <button v-if="s.prepWait" class="btn ghost sm" @click="startPrepNow">不等了，现在开始准备</button>
        <textarea v-model="s.notes" class="textarea" rows="5" placeholder="在这里记几个关键词（不计分），比如人物、时间、一个具体细节、你的感受" />
        <div class="row gap-2"><button class="btn" @click="toReview(); s.tab = 'sample'">直接看示范</button><button class="btn" @click="toReview(); focusAnswer()">文字作答</button><button class="btn primary" @click="skipPrep"><Icon name="mic" size="sm" />准备好了，开始作答</button></div>
      </div>

      <!-- 麦克风被系统拒绝：引导去系统设置 -->
      <div v-else-if="s.perm && (s.phase === 'ask' || s.phase === 'rec')" class="card mic-guide">
        <span class="mg-ic"><Icon name="mic" size="lg" /></span>
        <div class="grow">
          <h4>{{ s.perm === "restricted" ? "麦克风被系统限制了" : "需要打开麦克风权限" }}</h4>
          <p v-if="s.perm === 'restricted'">这台 Mac 的麦克风被家长控制或设备管理策略限制，「雅思训练」没法录音。可以请管理员放开，或者先用文字作答。</p>
          <template v-else>
            <p>「雅思训练」现在没有使用麦克风的权限。按下面打开后再回来录音：</p>
            <ol class="mg-steps"><li>打开 <b>系统设置</b></li><li>进入 <b>隐私与安全性 → 麦克风</b></li><li>找到 <b>「雅思训练」</b>，把开关打开</li></ol>
            <p class="muted">打开后点「再试一次」。如果还是录不了，退出并重新打开「雅思训练」。</p>
          </template>
          <div class="row gap-2 mg-btns">
            <button v-if="s.perm === 'denied'" class="btn primary sm" @click="openMicSettings()"><Icon name="gear" size="sm" />打开系统设置</button>
            <button class="btn sm" @click="s.perm = ''; startRec()"><Icon name="refresh" size="sm" />再试一次</button>
            <button class="btn ghost sm" @click="s.perm = ''; toReview()">先用文字作答</button>
          </div>
        </div>
      </div>

      <!-- 录音 -->
      <div v-else-if="s.phase === 'ask' || s.phase === 'rec'" class="recorder" :class="{ on: s.rec.on }">
        <button class="rec" :class="{ on: s.rec.on, waiting: s.rec.waiting }" :title="s.rec.on ? '停止（空格）' : s.rec.waiting ? '取消' : '开始录音（空格）'" @click="s.rec.on ? stopRec() : s.rec.waiting ? cancelWaiting() : startRec()"><span v-if="s.rec.waiting" class="spin" /><Icon v-else :name="s.rec.on ? 'stop' : 'mic'" size="lg" /></button>
        <div class="wave"><i v-for="(v, i) in (s.level.length ? s.level : Array(48).fill(0.03))" :key="i" :style="{ height: 4 + v * 70 + 'px' }" :class="{ on: s.rec.on }" /></div>
        <div class="rec-side">
          <span class="num rec-t">{{ s.rec.on ? (isCue ? `还剩 ${mmss(s.timer)}` : mmss(s.rec.sec)) : s.rec.waiting ? (isMac ? "正在打开麦克风…如出现系统弹窗请点「允许」" : "正在打开麦克风…还没开始计时") : "点麦克风或按空格开始作答" }}</span>
          <span v-if="s.rec.warn" class="rec-warn"><Icon name="info" size="xs" />{{ s.rec.warn }}</span>
          <div v-if="!s.rec.on && !s.rec.waiting" class="row gap-1"><button class="btn ghost sm" @click="toReview(); focusAnswer()">文字作答</button><button class="btn ghost sm" @click="toReview(); s.tab = 'sample'">先看示范</button></div>
        </div>
      </div>

      <!-- 作答与反馈 -->
      <template v-else>
        <div class="card answer">
          <p v-if="s.rec.err" class="warn-t"><Icon name="info" size="sm" />{{ s.rec.err }}</p>
          <div class="row gap-2"><div class="label grow">你的回答{{ s.grade ? "" : "（可修改）" }}</div><button class="btn ghost sm" @click="enter(true)"><Icon name="refresh" size="sm" />重答</button></div>
          <div v-if="s.my.url" class="my-rec">
            <div v-if="q.sample?.audio || q.sample?.text" class="seg sm"><button :class="{ on: s.cmp === 'mine' }" @click="s.cmp = 'mine'"><Icon name="mic" size="xs" />我的录音</button><button :class="{ on: s.cmp === 'sample' }" @click="s.cmp = 'sample'"><Icon name="vol" size="xs" />示范回答</button></div>
            <MiniAudio :key="s.cmp" class="wide" :src="s.cmp === 'mine' ? s.my.url : q.sample?.audio || null" :text="s.cmp === 'sample' ? q.sample?.text : ''" :duration="s.cmp === 'mine' ? s.my.sec : undefined" :label="s.cmp === 'mine' ? '回放我的录音' : '示范回答'" />
            <span class="muted my-meta">{{ s.cmp === "mine" ? `${mmss(s.my.sec)} · ${s.my.kb} KB · 只保存在本次练习` : q.sample?.band ? `示范约 ${q.sample.band} 分` : "" }}</span>
          </div>
          <div v-if="s.transcribing" class="tr-wait">
            <div class="tr-bar"><i /></div>
            <div class="row gap-2"><span class="typing"><i /><i /><i /></span><span>{{ s.tr.sec < 2 ? `正在上传录音（${s.my.kb} KB）…` : `服务器正在识别你的回答… ${s.tr.sec} 秒` }}</span></div>
            <div class="skel" style="height: 14px; width: 92%" /><div class="skel" style="height: 14px; width: 74%" />
            <span class="muted" style="font-size: var(--fs-12)">通常 5–20 秒；识别完会填在这里，可以修改后再评分。</span>
          </div>
          <div v-else-if="s.grade" class="transcript serif selectable"><template v-for="(g, i) in segs" :key="i"><mark v-if="g.c" class="tmark" :title="g.c">{{ g.text }}</mark><template v-else>{{ g.text }}</template></template></div>
          <textarea v-else ref="fileEl" v-model="s.transcript" class="textarea ans-text" rows="4" placeholder="录音转写会显示在这里；没有麦克风也可以直接输入英文回答" />
          <p v-if="s.gErr" class="err-t">{{ s.gErr }}<a v-if="aiState.checked && ['needs_code', 'invalid_code'].includes(aiState.status)" class="link" @click="openAccessCode"> · 填访问码</a></p>
        </div>

        <div class="fb-tabs seg">
          <button :class="{ on: s.tab === 'sample' }" @click="s.tab = 'sample'"><Icon name="book" size="sm" />示范回答</button>
          <button :class="{ on: s.tab === 'grade' }" @click="s.tab = 'grade'"><Icon name="chart" size="sm" />AI 评分<em v-if="s.grade">约 {{ fmtBand(s.grade.overallBand) }}</em></button>
          <button :class="{ on: s.tab === 'coach' }" @click="s.tab = 'coach'"><Icon name="chat" size="sm" />AI 陪练</button>
        </div>

        <div v-if="s.tab === 'sample'" class="card fb-card">
          <SampleAnswer v-if="q.sample" :sample="q.sample" :source="`口语 · ${q.topic}`" />
          <div v-else class="fb-empty"><Icon name="info" size="sm" />这道题没有示范回答。可以切到“AI 陪练”，让 AI 帮你想思路、改写回答。</div>
        </div>
        <div v-else-if="s.tab === 'grade'" class="card fb-card">
          <div v-if="s.grade">
            <div class="g-band sg">
              <div class="band-big"><span class="bb-k">估分</span><b class="serif num">{{ fmtBand(s.grade.overallBand) }}</b><span v-if="rangeText(s.grade)" class="bb-r num">{{ rangeText(s.grade) }}</span></div>
              <div class="crits"><div v-for="(v, k) in s.grade.scores" :key="k" class="crit fuzzy"><span>{{ LABELS[k] || k }}</span><div class="bar"><i :style="{ width: ((v ?? 0) / 9) * 100 + '%' }" /></div><b class="num" :title="v == null && k === 'pronunciation' ? '发音要听录音才能判断，只凭文字不评' : undefined">{{ v == null && k === "pronunciation" ? "不评" : critText(v) }}</b></div></div>
            </div>
            <div class="label">怎样说得更好</div><ol class="check"><li v-for="(c, i) in s.grade.improvementChecklist" :key="i">{{ c }}</li></ol>
            <div class="label" style="margin-top: 12px">改写示范</div><p class="rewrite selectable">{{ s.grade.rewrite }}</p>
            <p class="band-note"><Icon name="info" size="xs" />{{ bandLine(s.grade) }}。{{ BAND_NOTE }}。</p>
            <p class="disc">{{ s.grade.disclaimer || "AI 评分仅供参考" }}<template v-for="l in s.grade.limitations" :key="l"> · {{ l }}</template></p>
          </div>
          <div v-else class="g-empty">
            <div class="ai-empty-ic"><Icon name="spark" size="lg" /></div>
            <h3 class="serif">AI 评分</h3>
            <p>根据回答文字给流利与连贯、词汇、语法三项打分，标出问题片段并给出改写示范。发音要听录音才能判断，只凭文字不评，总分按可评的三项估算，仅供参考。</p>
            <AiGate v-if="aiState.checked && !aiState.configured" compact feature=" AI 评分" />
            <p v-else-if="s.grading" class="row gap-2 muted"><span class="typing"><i /><i /><i /></span>正在评分…</p>
            <button v-else class="btn primary" :disabled="!s.transcript.trim()" @click="grade"><Icon name="spark" size="sm" />{{ s.transcript.trim() ? "开始评分" : "先录音或输入回答" }}</button>
          </div>
        </div>
        <div v-else class="card fb-card coach"><AiChat :key="q.key" :scope="`speaking:${q.key}`" :context="coachCtx" :actions="coachActions" compact placeholder="可以让 AI 改写你的回答、像考官一样追问，或者在你卡住时给思路。" /></div>

        <div class="row gap-2 run-foot">
          <span class="grow" />
          <button class="btn primary lg" @click="next">{{ s.i < queue.length - 1 ? "下一题" : "完成" }}<Icon name="chev-r" size="sm" /></button>
        </div>
      </template>
    </template>
  </div>
</template>

<style>
.spk-run { max-width: 860px; margin: 0 auto; padding: 22px 32px 60px; display: flex; flex-direction: column; gap: 20px; }
.run-head { display: flex; align-items: center; gap: 8px; }
.run-count { font-family: var(--font-display); font-size: 22px; }
.run-count span { font-size: 15px; color: var(--c-text-3); }
.stepper2 { display: flex; gap: 4px; }
.stepper2 span { flex: 1; height: 4px; border-radius: 2px; background: var(--c-surface-3); transition: background var(--dur); }
.stepper2 span.done { background: var(--c-correct); } .stepper2 span.on { background: var(--c-primary); }
.examiner { display: flex; gap: 16px; animation: spk-in var(--dur-slow) var(--ease); }
@keyframes spk-in { from { opacity: 0; transform: translateY(6px); } }
.examiner .avatar { width: 44px; height: 44px; border-radius: 50%; background: var(--c-surface-3); color: var(--c-text-2); display: grid; place-items: center; flex: none; transition: box-shadow var(--dur); }
.examiner .avatar.talking { box-shadow: 0 0 0 4px var(--c-primary-soft); color: var(--c-primary); animation: pulse-talk 1.2s infinite; }
@keyframes pulse-talk { 50% { box-shadow: 0 0 0 8px var(--c-primary-soft); } }
.ex-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
.ex-meta .muted { font-size: var(--fs-12); }
.q-say { font-size: 26px; line-height: 1.45; font-weight: 400; }
.q-zh-line { color: var(--c-text-2); font-size: var(--fs-14); }
.btn.playing { color: var(--c-primary); }
.cue { border: 1px solid var(--c-border); border-radius: var(--r-xl); background: var(--c-surface); padding: 20px 24px; font-family: var(--font-read); width: 100%; box-shadow: var(--sh-2); }
.cue h3 { font-size: 22px; font-weight: 500; line-height: 1.4; }
.cue-say { margin: 10px 0 4px; color: var(--c-text-2); font-size: 15.5px; }
.cue ul { margin: 0; padding-left: 22px; font-size: 16.5px; line-height: 1.75; }
.cue-zh { display: block; font-family: var(--font-ui); font-size: var(--fs-13); color: var(--c-text-3); line-height: 1.5; margin-bottom: 4px; }
.prep { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 24px; }
.ring3 { --p: 1; width: 132px; height: 132px; border-radius: 50%; display: grid; place-items: center; background: conic-gradient(var(--c-primary) calc(var(--p) * 360deg), var(--c-surface-3) 0); }
.ring3 > div { width: 116px; height: 116px; border-radius: 50%; background: var(--c-surface); display: flex; flex-direction: column; align-items: center; justify-content: center; }
.ring3 b { font-size: 34px; font-weight: 500; line-height: 1.1; }
.ring3 span { font-size: var(--fs-12); color: var(--c-text-3); }
.recorder { display: flex; align-items: center; gap: 18px; background: var(--n-0); border: 1px solid var(--c-border); border-radius: 28px; padding: 16px 20px; box-shadow: 0 2px 12px rgba(60,45,30,.06); transition: border-color var(--dur); }
.recorder.on { border-color: var(--c-wrong-soft); }
.rec { width: 60px; height: 60px; border-radius: 50%; border: 0; display: grid; place-items: center; background: var(--c-primary); color: #fff; box-shadow: 0 0 0 6px var(--c-primary-soft); flex: none; transition: transform var(--dur-fast); }
.rec:hover { transform: scale(1.04); }
.rec.on { background: var(--c-wrong); animation: pulse-rec 1.4s infinite; }
@keyframes pulse-rec { 50% { box-shadow: 0 0 0 11px var(--c-wrong-soft); } }
.wave { flex: 1; min-width: 0; display: flex; align-items: center; gap: 3px; height: 70px; overflow: hidden; }
.wave i { flex: 1; max-width: 4px; min-width: 2px; border-radius: 2px; background: var(--c-text-4); transition: height 80ms; }
.wave i.on { background: var(--c-primary); }
.rec-side { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; flex: none; }
.rec-t { font-size: var(--fs-13); color: var(--c-text-2); }
.rec-warn { display: flex; gap: 5px; align-items: center; font-size: var(--fs-12); color: var(--c-warn); max-width: 300px; text-align: right; line-height: 1.5; }
.rec.waiting { background: var(--c-surface-3); color: var(--c-text-2); box-shadow: 0 0 0 6px var(--c-hover); }
.rec .spin { width: 22px; height: 22px; border-radius: 50%; border: 2.5px solid var(--c-primary-soft-2); border-top-color: var(--c-primary); animation: spin .8s linear infinite; }
.my-rec { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border-radius: 14px; background: var(--c-bg); }
.my-rec .seg button { display: inline-flex; align-items: center; gap: 5px; }
.my-rec .mini-audio.wide { flex: 1; min-width: 240px; }
.my-rec .mini-audio.wide .ma-track { flex: 1; width: auto; height: 5px; }
.my-meta { font-size: var(--fs-12); }
.tr-wait { display: flex; flex-direction: column; gap: 10px; padding: 6px 0 2px; color: var(--c-text-2); font-size: var(--fs-13); }
.tr-bar { height: 3px; border-radius: 2px; background: var(--c-surface-3); overflow: hidden; position: relative; }
.tr-bar i { position: absolute; top: 0; bottom: 0; width: 35%; background: var(--c-primary); border-radius: 2px; animation: tr-move 1.3s var(--ease-in-out) infinite; }
@keyframes tr-move { from { left: -35%; } to { left: 100%; } }
.answer { padding: 18px 20px; display: flex; flex-direction: column; gap: 10px; }
.answer .label { margin: 0; }
.answer .transcript { font-size: 17px; line-height: 1.8; }
.ans-text { font-family: var(--font-read); font-size: 16px; }
.tmark { background: var(--c-warn-soft); border-bottom: 2px solid var(--c-warn); color: inherit; cursor: help; }
.fb-tabs { align-self: flex-start; }
.fb-tabs button { display: inline-flex; align-items: center; gap: 6px; padding: 5px 14px; }
.fb-tabs em { font-style: normal; color: var(--c-primary); font-weight: 600; }
.fb-card { padding: 20px 22px; }
.fb-card.coach { padding: 0; height: 460px; display: flex; flex-direction: column; overflow: hidden; }
.fb-empty { display: flex; gap: 8px; align-items: center; color: var(--c-text-2); }
.g-band.sg { padding: 0 0 14px; }
.run-foot { margin-top: 2px; }
.run-done { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; padding: 40px 24px; }
.run-done .end-ic { width: 60px; height: 60px; border-radius: 50%; background: var(--c-correct-soft); color: var(--c-correct); display: grid; place-items: center; }
.run-done h2 { font-size: 28px; font-weight: 500; }
.run-done .row { margin-top: 10px; }
@media (max-width: 1100px) { .spk-run { padding: 18px 22px 48px; } .q-say { font-size: 22px; } }
</style>
