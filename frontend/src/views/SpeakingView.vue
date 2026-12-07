<script setup lang="ts">
// 口语陪练：考官提问（系统语音朗读）→ 录音 → 转写 → AI 按四项标准评分；Part 2 准备 1 分钟 + 作答 2 分钟
import { computed, onBeforeUnmount, onMounted, reactive } from "vue";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api } from "@/lib/api";
import { ai, aiState, refreshAi, type Grade } from "@/lib/ai";
import { kvGet, kvSet } from "@/lib/kv";
import { speak, stopSpeech } from "@/lib/vocab/speech";
import { dateTime } from "@/lib/format";

interface SSet { setId: string; packName: string; part1: { topic: string; topicZh: string; questions: string[] }[]; part2: { topic: string; topicZh: string; bullets: string[]; followUp?: string }; part3: { theme: string; themeZh: string; questions: string[] }[] }
interface Q { part: 1 | 2 | 3; text: string; topic: string }
interface Rec { at: string; part: number; question: string; transcript: string; band?: number | null; grade?: Grade | null }
const s = reactive({
  loading: true, sets: [] as SSet[], set: "" as string, mode: "home" as "home" | "run",
  queue: [] as Q[], i: 0, phase: "ask" as "ask" | "prep" | "rec" | "review", notes: "",
  rec: { on: false, sec: 0, err: "" }, transcript: "", transcribing: false, grading: false, grade: null as Grade | null, gErr: "",
  timer: 0, hist: [] as Rec[], level: [] as number[]
});
let media: MediaRecorder | null = null; let chunks: Blob[] = []; let stream: MediaStream | null = null; let tickT = 0; let analyser: AnalyserNode | null = null; let raf = 0;
onMounted(async () => {
  refreshAi();
  try { s.sets = (await api.get<{ sets: SSet[] }>("/local/speaking/sets")).sets || []; s.set = s.sets[0]?.setId || ""; } catch { /* */ }
  s.hist = await kvGet<Rec[]>("speaking-history", []);
  s.loading = false;
});
onBeforeUnmount(() => { stopAll(); stopSpeech(); });
const set = computed(() => s.sets.find((x) => x.setId === s.set));
const q = computed(() => s.queue[s.i]);
function begin(part: 0 | 1 | 2 | 3) {
  const st = set.value!; const qs: Q[] = [];
  if (part === 0 || part === 1) for (const t of st.part1.slice(0, part === 0 ? 2 : 3)) for (const x of t.questions.slice(0, part === 0 ? 2 : 4)) qs.push({ part: 1, text: x, topic: t.topicZh });
  if (part === 0 || part === 2) { qs.push({ part: 2, text: st.part2.topic, topic: st.part2.topicZh }); if (st.part2.followUp) qs.push({ part: 2, text: st.part2.followUp, topic: "Part 2 追问" }); }
  if (part === 0 || part === 3) for (const t of st.part3) for (const x of t.questions.slice(0, part === 0 ? 2 : 3)) qs.push({ part: 3, text: x, topic: t.themeZh });
  s.queue = qs; s.i = 0; s.mode = "run"; enter();
}
function isCue() { return q.value?.part === 2 && q.value.text === set.value?.part2.topic; }
function enter() {
  s.transcript = ""; s.grade = null; s.gErr = ""; s.rec = { on: false, sec: 0, err: "" }; s.notes = "";
  if (isCue()) { s.phase = "prep"; s.timer = 60; speak("Now, I'm going to give you a topic, and I'd like you to talk about it for one to two minutes. You have one minute to think about what you are going to say.", { accent: "en-GB" }); countdown(() => startRec()); }
  else { s.phase = "ask"; say(); }
}
function skipPrep() { clearInterval(tickT); startRec(); }
function say() { if (q.value) speak(q.value.text, { accent: "en-GB" }); }
function countdown(then: () => void) { clearInterval(tickT); tickT = window.setInterval(() => { s.timer--; if (s.timer <= 0) { clearInterval(tickT); then(); } }, 1000); }
async function startRec() {
  stopSpeech(); s.rec.err = "";
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    chunks = []; media = new MediaRecorder(stream);
    media.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    media.onstop = onStopped;
    media.start(); s.rec.on = true; s.rec.sec = 0; s.phase = "rec";
    const ac = new AudioContext(); const src = ac.createMediaStreamSource(stream); analyser = ac.createAnalyser(); analyser.fftSize = 256; src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const loop = () => { analyser!.getByteFrequencyData(data); const v = data.reduce((a, b) => a + b, 0) / data.length / 255; s.level = [...s.level.slice(-39), v]; raf = requestAnimationFrame(loop); }; loop();
    s.timer = isCue() ? 120 : 0;
    clearInterval(tickT); tickT = window.setInterval(() => { s.rec.sec++; if (isCue()) { s.timer--; if (s.timer <= 0) stopRec(); } }, 1000);
  } catch (e: any) { s.rec.err = "无法使用麦克风：" + (e?.message || e) + "。也可以在下面直接输入你的回答。"; s.phase = "review"; }
}
function stopRec() { clearInterval(tickT); if (media && media.state !== "inactive") media.stop(); s.rec.on = false; }
function stopAll() { clearInterval(tickT); cancelAnimationFrame(raf); try { if (media && media.state !== "inactive") media.stop(); } catch { /* */ } stream?.getTracks().forEach((t) => t.stop()); }
async function onStopped() {
  cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop());
  s.phase = "review";
  const blob = new Blob(chunks, { type: chunks[0]?.type || "audio/webm" });
  s.transcribing = true;
  try { s.transcript = (await ai.transcribe(blob)).text; } catch (e: any) { s.gErr = e.code === "AI_NOT_CONFIGURED" ? "还没有配置 AI 接口，无法转写。可以直接输入回答文字。" : `转写失败：${e.message}。可以直接输入回答文字。`; }
  s.transcribing = false;
}
async function grade() {
  if (!q.value || !s.transcript.trim()) return;
  s.grading = true; s.gErr = "";
  try {
    const g = await ai.gradeSpeaking({ question: `Part ${q.value.part}: ${q.value.text}`, transcript: s.transcript });
    s.grade = g;
    s.hist.unshift({ at: new Date().toISOString(), part: q.value.part, question: q.value.text, transcript: s.transcript, band: g.overallBand, grade: g });
    kvSet("speaking-history", s.hist.slice(0, 200));
  } catch (e: any) { s.gErr = e.code === "AI_NOT_CONFIGURED" ? "还没有配置 AI 接口" : e.message; }
  s.grading = false;
}
function next() { stopAll(); if (s.i < s.queue.length - 1) { s.i++; enter(); } else { s.mode = "home"; } }
const LABELS: Record<string, string> = { fluencyAndCoherence: "流利与连贯", lexicalResource: "词汇", grammaticalRangeAndAccuracy: "语法", pronunciation: "发音" };
const mmss = (n: number) => `${Math.floor(Math.max(0, n) / 60)}:${String(Math.max(0, n) % 60).padStart(2, "0")}`;
const segs = computed(() => {
  const t = s.transcript; const anns = (s.grade?.annotations || []).filter((a) => a.end > a.start && a.end <= t.length).sort((a, b) => a.start - b.start);
  const out: { text: string; c?: string }[] = []; let pos = 0;
  for (const a of anns) { if (a.start < pos) continue; out.push({ text: t.slice(pos, a.start) }, { text: t.slice(a.start, a.end), c: `${a.comment}${a.suggestion ? " → " + a.suggestion : ""}` }); pos = a.end; }
  out.push({ text: t.slice(pos) }); return out;
});
</script>

<template>
  <div class="spk">
    <div class="toolbar drag"><h1 class="serif">口语</h1><span class="grow" /><button v-if="s.mode === 'run'" class="btn sm no-drag" @click="stopAll(); s.mode = 'home'">结束练习</button></div>
    <div class="spk-scroll">
      <EmptyState v-if="!s.loading && !s.sets.length" icon="mic" title="还没有口语题" body="入门模考包里带一套口语 Part 1–3，在下载中心可以下载。">
        <RouterLink to="/downloads" class="btn primary lg"><Icon name="download" />去下载中心</RouterLink>
      </EmptyState>
      <div v-else-if="s.mode === 'home' && set" class="spk-inner">
        <section class="card spk-hero">
          <div class="grow"><div class="label">AI 口语陪练 · {{ set.packName }}</div><h2 class="serif">像考场一样练口语</h2>
            <p class="muted-2">考官用系统语音提问，你录音作答；AI 转写后按流利与连贯、词汇、语法、发音四项评分，并给出改写示范。<b>AI 评分仅供参考</b>，发音分只基于转写文本。</p>
            <p v-if="aiState.checked && !aiState.configured" class="warn-t"><Icon name="info" size="sm" />还没有配置 AI 接口，转写和评分不可用。<RouterLink to="/settings?section=ai">去设置</RouterLink></p></div>
          <button class="btn primary lg" @click="begin(0)"><Icon name="play" size="sm" />整套模考</button>
        </section>
        <div class="spk-parts">
          <button class="card spk-part" @click="begin(1)"><span class="tag">Part 1</span><b class="serif">日常话题</b><p>{{ set.part1.map((t) => t.topicZh).join(" · ") }}</p><span class="muted">{{ set.part1.reduce((a, t) => a + t.questions.length, 0) }} 题</span></button>
          <button class="card spk-part" @click="begin(2)"><span class="tag">Part 2</span><b class="serif">个人陈述</b><p>{{ set.part2.topicZh }}</p><span class="muted">准备 1 分钟 · 作答 2 分钟</span></button>
          <button class="card spk-part" @click="begin(3)"><span class="tag">Part 3</span><b class="serif">深入讨论</b><p>{{ set.part3.map((t) => t.themeZh).join(" · ") }}</p><span class="muted">{{ set.part3.reduce((a, t) => a + t.questions.length, 0) }} 题</span></button>
        </div>
        <section v-if="s.hist.length" class="card spk-hist"><div class="label">练习记录</div>
          <div v-for="(h, i) in s.hist.slice(0, 12)" :key="i" class="hist-row3"><span class="tag">Part {{ h.part }}</span><span class="grow ellipsis">{{ h.question }}</span><span class="muted num">{{ dateTime(h.at) }}</span><b class="num">{{ h.band ?? "—" }}</b></div>
        </section>
      </div>
      <div v-else-if="s.mode === 'run' && q" class="spk-run">
        <div class="stepper2"><span v-for="(_, i) in s.queue" :key="i" :class="{ done: i < s.i, on: i === s.i }" /></div>
        <div class="examiner"><div class="avatar">考</div>
          <div class="ex-body">
            <div class="label">Part {{ q.part }} · {{ q.topic }}</div>
            <div v-if="isCue() && set" class="cue"><h3 class="serif">{{ set.part2.topic }}</h3><ul><li v-for="b in set.part2.bullets.slice(1)" :key="b">{{ b }}</li></ul><p class="muted">{{ set.part2.bullets[0] }}</p></div>
            <p v-else class="q-say serif">{{ q.text }}</p>
            <button class="btn ghost sm" @click="say"><Icon name="vol" size="sm" />再听一遍</button>
          </div>
        </div>
        <div v-if="s.phase === 'prep'" class="card prep">
          <div class="ring2"><b class="num serif">{{ mmss(s.timer) }}</b><span>准备时间</span></div>
          <textarea v-model="s.notes" class="textarea" rows="5" placeholder="可以在这里记要点（不计分）" />
          <button class="btn primary" @click="skipPrep">准备好了，开始作答</button>
        </div>
        <div v-else-if="s.phase === 'ask' || s.phase === 'rec'" class="recorder">
          <button class="rec" :class="{ on: s.rec.on }" :title="s.rec.on ? '停止' : '开始录音'" @click="s.rec.on ? stopRec() : startRec()"><Icon :name="s.rec.on ? 'stop' : 'mic'" size="lg" /></button>
          <div class="wave"><i v-for="(v, i) in (s.level.length ? s.level : Array(40).fill(0.04))" :key="i" :style="{ height: 6 + v * 60 + 'px' }" :class="{ on: s.rec.on }" /></div>
          <span class="num rec-t">{{ s.rec.on ? (isCue() ? `剩 ${mmss(s.timer)}` : mmss(s.rec.sec)) : "点麦克风开始作答" }}</span>
          <button v-if="!s.rec.on" class="btn ghost sm" @click="s.phase = 'review'">改为文字作答</button>
        </div>
        <div v-else class="card answer">
          <p v-if="s.rec.err" class="warn-t">{{ s.rec.err }}</p>
          <div class="label">你的回答（转写，可修改）</div>
          <div v-if="s.transcribing" class="row gap-2 muted"><span class="typing"><i /><i /><i /></span>正在转写…</div>
          <div v-else-if="s.grade" class="transcript serif"><template v-for="(g, i) in segs" :key="i"><mark v-if="g.c" class="tmark" :title="g.c">{{ g.text }}</mark><template v-else>{{ g.text }}</template></template></div>
          <textarea v-else v-model="s.transcript" class="textarea" rows="5" placeholder="录音转写会显示在这里；没有麦克风也可以直接输入英文回答" />
          <p v-if="s.gErr" class="err-t">{{ s.gErr }}</p>
          <div v-if="s.grade" class="g-band sg">
            <div class="band-big"><b class="serif num">{{ s.grade.overallBand }}</b><span>本题估分</span></div>
            <div class="crits"><div v-for="(v, k) in s.grade.scores" :key="k" class="crit"><span>{{ LABELS[k] || k }}</span><div class="bar"><i :style="{ width: ((v ?? 0) / 9) * 100 + '%' }" /></div><b class="num">{{ v ?? "—" }}</b></div></div>
          </div>
          <template v-if="s.grade">
            <div class="label">怎样说得更好</div><ol class="check"><li v-for="(c, i) in s.grade.improvementChecklist" :key="i">{{ c }}</li></ol>
            <div class="label">改写示范</div><p class="rewrite">{{ s.grade.rewrite }}</p>
            <p class="disc">{{ s.grade.disclaimer || "AI 评分仅供参考" }}<template v-for="l in s.grade.limitations" :key="l"> · {{ l }}</template></p>
          </template>
          <div class="row gap-2 ans-act">
            <button class="btn" @click="enter()">重答</button><span class="grow" />
            <button v-if="!s.grade" class="btn primary" :disabled="s.grading || !s.transcript.trim()" @click="grade"><Icon name="spark" size="sm" />{{ s.grading ? "评分中…" : "AI 评分" }}</button>
            <button class="btn" :class="{ primary: !!s.grade }" @click="next">{{ s.i < s.queue.length - 1 ? "下一题" : "完成" }}<Icon name="chev-r" size="sm" /></button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
.spk { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.spk .toolbar { padding-left: 28px; } .spk .toolbar h1 { margin-left: 0; }
.spk-scroll { flex: 1; overflow: auto; }
.spk-scroll > .empty { margin-top: 10vh; }
.spk-inner { max-width: 1000px; margin: 0 auto; padding: 28px 36px 60px; display: flex; flex-direction: column; gap: 18px; }
.spk-hero { display: flex; align-items: center; gap: 24px; padding: 26px 30px; }
.spk-hero h2 { font-size: 30px; font-weight: 500; margin: 6px 0 10px; }
.spk-hero p { line-height: 1.7; }
.warn-t { display: flex; align-items: center; gap: 6px; color: var(--c-warn); font-size: var(--fs-13); margin-top: 8px; }
.spk-parts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
.spk-part { text-align: left; padding: 18px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; transition: border-color var(--dur-fast); }
.spk-part:hover { border-color: var(--c-border-strong); }
.spk-part b { font-size: 20px; font-weight: 500; }
.spk-part p { font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.6; flex: 1; }
.spk-part .muted { font-size: var(--fs-12); }
.spk-hist { padding: 14px 16px; }
.spk-run { max-width: 820px; margin: 0 auto; padding: 24px 32px 60px; display: flex; flex-direction: column; gap: 22px; }
.stepper2 { display: flex; gap: 4px; }
.stepper2 span { flex: 1; height: 4px; border-radius: 2px; background: var(--c-surface-3); }
.stepper2 span.done { background: var(--c-correct); } .stepper2 span.on { background: var(--c-primary); }
.examiner { display: flex; gap: 14px; }
.avatar { width: 40px; height: 40px; border-radius: 50%; background: var(--c-surface-3); color: var(--c-text-2); display: grid; place-items: center; font-weight: 600; flex: none; }
.ex-body { flex: 1; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.q-say { font-size: 24px; line-height: 1.5; }
.cue { border: 1px solid var(--c-border); border-radius: 18px; background: var(--c-surface); padding: 18px 22px; font-family: var(--font-read); width: 100%; }
.cue h3 { font-size: 21px; font-weight: 500; margin-bottom: 8px; }
.cue ul { margin: 0 0 6px; padding-left: 20px; font-size: 16.5px; line-height: 1.7; }
.prep { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 22px; }
.ring2 { display: flex; flex-direction: column; align-items: center; }
.ring2 b { font-size: 44px; font-weight: 500; }
.ring2 span { font-size: var(--fs-12); color: var(--c-text-3); }
.recorder { display: flex; align-items: center; gap: 16px; background: var(--n-0); border: 1px solid var(--c-border); border-radius: 24px; padding: 14px 18px; box-shadow: 0 2px 10px rgba(60,45,30,.06); }
.rec { width: 56px; height: 56px; border-radius: 50%; border: 0; display: grid; place-items: center; background: var(--c-primary); color: #fff; box-shadow: 0 0 0 6px var(--c-primary-soft); flex: none; }
.rec.on { background: var(--c-wrong); animation: pulse-rec 1.4s infinite; }
@keyframes pulse-rec { 50% { box-shadow: 0 0 0 10px var(--c-wrong-soft); } }
.wave { flex: 1; display: flex; align-items: center; gap: 3px; height: 60px; }
.wave i { flex: 1; max-width: 4px; border-radius: 2px; background: var(--c-text-4); transition: height 80ms; }
.wave i.on { background: var(--c-primary); }
.rec-t { font-size: var(--fs-13); color: var(--c-text-2); min-width: 100px; text-align: right; }
.answer { padding: 18px 20px; display: flex; flex-direction: column; gap: 10px; }
.answer .transcript { font-size: 17px; line-height: 1.8; }
.tmark { background: var(--c-warn-soft); border-bottom: 2px solid var(--c-warn); color: inherit; cursor: help; }
.g-band.sg { padding: 8px 0; }
.ans-act { margin-top: 6px; }
</style>
