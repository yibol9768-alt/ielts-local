<script setup lang="ts">
// 写作做题：左题目与题图，右作文；计时（T1 20 / T2 40，可调，到时进入超时计数）、字数、草稿自动保存、上传手写稿识别
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import ZoomImage from "@/exam/ZoomImage.vue";
import { api } from "@/lib/api";
import { clock } from "@/lib/format";
import { ai, aiErrorText, aiState, isCapMissing, openAccessCode, refreshAi } from "@/lib/ai";
import { toast } from "@/lib/overlay";
import { addHistory, countWords, getUnit, hasRef, images, promptText, taskOf, type WUnit } from "@/lib/writing";
import { prefs } from "@/lib/prefs";
import WritingReference from "@/components/WritingReference.vue";
import { focusIn } from "@/lib/scroll";

const route = useRoute(); const router = useRouter();
const unitId = String(route.params.unitId);
const KEY = `trainer.write.v1:${unitId}`;
const s = reactive({ loading: true, error: "", u: null as WUnit | null, text: "", started: 0, pausedMs: 0, pausedAt: null as number | null, minutes: 40, setup: true, now: Date.now(), submitAsk: false, submitting: false, ocr: { open: false, busy: false, text: "", err: "" }, split: 0.46, left: "prompt" as "prompt" | "ref" });
const showRef = computed(() => hasRef(part.value) && !prefs.hideWritingRef);
const part = computed(() => s.u?.parts?.[0]);
const task = computed(() => taskOf(part.value));
const words = computed(() => countWords(s.text));
const minWords = computed(() => (task.value === "task1" ? 150 : 250));
onMounted(async () => {
  refreshAi();
  try {
    s.u = await getUnit(unitId);
    s.minutes = task.value === "task1" ? 20 : 40;
    const d = JSON.parse(localStorage.getItem(KEY) || "null");
    if (d && !route.query.fresh) { s.text = d.text || ""; s.started = d.started; s.pausedMs = d.pausedMs || 0; s.minutes = d.minutes || s.minutes; s.setup = !d.started; if (d.started && d.savedAt) s.pausedMs += Date.now() - d.savedAt; }
  } catch (e: any) { s.error = e.message || "题目加载失败"; }
  s.loading = false;
});
const tick = window.setInterval(() => (s.now = Date.now()), 1000);
onBeforeUnmount(() => { clearInterval(tick); save(); });
let saveT = 0;
function save() { if (!s.u || done) return; localStorage.setItem(KEY, JSON.stringify({ text: s.text, started: s.started, pausedMs: s.pausedMs, minutes: s.minutes, savedAt: Date.now() })); }
watch(() => [s.text, s.started], () => { clearTimeout(saveT); saveT = window.setTimeout(save, 500); });
let done = false;
const elapsed = computed(() => (s.started ? Math.max(0, (s.now - s.started - s.pausedMs - (s.pausedAt ? s.now - s.pausedAt : 0)) / 1000) : 0));
const remain = computed(() => s.minutes * 60 - elapsed.value);
const paused = computed(() => s.pausedAt !== null);
const pauseBtn = ref<HTMLButtonElement | null>(null);
const resumeBtn = ref<HTMLButtonElement | null>(null);
const canSubmit = computed(() => !!part.value && !!s.started && !!s.text.trim() && !paused.value && !s.submitting);
function start() { s.started = Date.now(); s.setup = false; setTimeout(() => focusIn(document.querySelector(".essay"), { reveal: false }), 50); }
function pause() {
  if (paused.value || s.submitting) return;
  s.now = s.pausedAt = Date.now();
  s.submitAsk = false;
  nextTick(() => resumeBtn.value?.focus());
}
function resume() {
  if (s.pausedAt === null) return;
  s.now = Date.now();
  s.pausedMs += s.now - s.pausedAt;
  s.pausedAt = null;
  nextTick(() => pauseBtn.value?.focus());
}
function askSubmit() { if (canSubmit.value) s.submitAsk = true; }
async function submit() {
  if (!canSubmit.value) return;
  s.submitting = true; s.submitAsk = false;
  try {
    const p = part.value!;
    const r = await api.post<{ attemptId: string }>("/practice/v1/units/writing/attempts/submit", {
      unitId, part: { id: p.id, partId: p.id }, partId: p.id, answerText: s.text,
      timer: { mode: "timed", startedAt: new Date(s.started).toISOString(), startedAtAdjusted: false, durationMinutes: s.minutes }, pauseCount: 0, pausedSeconds: Math.round(s.pausedMs / 1000)
    });
    await addHistory({ attemptId: r.attemptId, unitId, title: s.u!.unit.titleZh || s.u!.unit.title, task: task.value, words: words.value, at: new Date().toISOString(), elapsed: Math.round(elapsed.value) });
    done = true; localStorage.removeItem(KEY);
    router.replace({ path: `/write/review/${r.attemptId}`, query: route.query.from ? { from: String(route.query.from) } : {} });
  } catch (e: any) { toast(`提交没有成功：${e.message}。作文还在，可以再试。`, "error"); }
  finally { s.submitting = false; }
}
// 手写稿：图片 → 识别 → 确认后放进作文框
const fileEl = ref<HTMLInputElement | null>(null);
async function onFile(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]; (e.target as HTMLInputElement).value = "";
  if (!f) return;
  s.ocr = { open: true, busy: true, text: "", err: "" };
  const box = s.ocr; // 这次识别只写回自己的弹窗状态
  if (aiState.checked && aiState.configured && !aiState.caps.vision) { box.busy = false; box.err = "拍照识别暂时不可用（服务端还不支持识别图片）。可以先把作文打进作文框，AI 改卷照常可用。"; return; }
  try { const t = (await ai.ocr(f)).text; if (s.ocr === box) box.text = t; } catch (err: any) { if (s.ocr === box) box.err = isCapMissing(err) ? "拍照识别暂时不可用（服务端还不支持识别图片）。可以先把作文打进作文框，AI 改卷照常可用。" : aiErrorText(err, "拍照识别"); }
  finally { box.busy = false; }
}
function useOcr() { s.text = s.text.trim() ? `${s.text.trim()}\n\n${s.ocr.text}` : s.ocr.text; s.ocr.open = false; if (!s.started) start(); }
function splitDown(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect(); e.preventDefault();
  const mv = (ev: PointerEvent) => { s.split = Math.min(0.7, Math.max(0.3, (ev.clientX - box.left) / box.width)); };
  const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
</script>

<template>
  <div class="exam write">
    <header class="exam-bar drag" :inert="paused">
      <div class="who"><b>Writing</b><span class="ellipsis">{{ s.u?.unit.titleZh || s.u?.unit.title }} · {{ task === "task1" ? "Task 1" : "Task 2" }}</span></div>
      <div class="center">
        <div v-if="s.started" class="timer" :class="{ over: remain < 0 }"><Icon name="clock" size="sm" /><b class="num">{{ remain >= 0 ? clock(remain) : "+" + clock(-remain) }}</b><span class="tl-label">{{ remain >= 0 ? "剩余" : "超时" }}</span><button ref="pauseBtn" class="pause" title="暂停" :disabled="s.submitting" @click="pause"><Icon name="pause" size="xs" /></button></div>
      </div>
      <div class="right">
        <input ref="fileEl" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFile" />
        <button v-if="showRef" class="bar-btn ref-toggle" :class="{ on: s.left === 'ref' }" title="提纲、范文与好用表达（建议写完再看）" @click="s.left = s.left === 'ref' ? 'prompt' : 'ref'"><Icon name="book" />参考</button>
        <button class="bar-btn" title="拍照或扫描的手写稿，识别后可修改" @click="fileEl?.click()"><Icon name="image" />上传手写稿</button>
        <button class="bar-btn" @click="router.push(route.query.from === 'today' || route.query.from === 'diagnosis' ? `/${route.query.from}` : '/writing')"><Icon name="arrow-l" />退出</button>
      </div>
    </header>
    <div v-if="part" class="part-band" :inert="paused"><b>{{ task === "task1" ? "Task 1" : "Task 2" }}</b><span class="grow">{{ part.description }}</span></div>
    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 40%; height: 26px" /><div class="skel" style="width: 80%; height: 14px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="这道题打不开" :body="s.error"><button class="btn primary" @click="router.push(route.query.from === 'today' || route.query.from === 'diagnosis' ? `/${route.query.from}` : '/writing')">返回写作</button></EmptyState>
    <div v-else-if="part" class="exam-body" :inert="paused">
      <div class="passage w-prompt" :style="{ flex: `0 0 ${s.split * 100}%` }">
        <div v-if="showRef" class="w-ltabs"><div class="seg sm"><button :class="{ on: s.left === 'prompt' }" @click="s.left = 'prompt'">题目</button><button :class="{ on: s.left === 'ref' }" @click="s.left = 'ref'">参考</button></div></div>
        <div v-if="s.left === 'ref' && showRef && part.reference" class="w-refpane">
          <p class="w-refnote"><Icon name="info" size="sm" />建议先独立写完，再对照参考；不想在做题时看到，可以在设置里隐藏。</p>
          <WritingReference :data="part.reference" :task="task" :source="`写作 · ${s.u?.unit.titleZh || s.u?.unit.title}`" />
        </div>
        <div v-else class="selectable">
          <h1 class="p-title">{{ s.u?.unit.title }}</h1>
          <p v-for="(p, i) in promptText(part).split(/\n\n/)" :key="i" class="para">{{ p }}</p>
          <ZoomImage v-for="src in images(part)" :key="src" :src="src" class="w-img" />
        </div>
      </div>
      <div class="splitter" @pointerdown="splitDown" />
      <div class="questions w-answer">
        <textarea v-model="s.text" class="essay" spellcheck="false" autocomplete="off" autocorrect="off" data-gramm="false" placeholder="在这里写作文…" @focus="!s.started && start()" />
        <div class="wc-bar"><span class="wc-n num" :class="{ low: words < minWords, ok: words >= minWords }"><Icon v-if="words >= minWords" name="check" size="xs" />Word count: <b>{{ words }}</b></span><span class="muted">至少 {{ minWords }} 词</span><span class="grow" /><span class="muted row gap-1"><Icon name="check" size="xs" />草稿自动保存在本机</span></div>
      </div>
    </div>
    <footer v-if="s.u" class="exam-nav" :inert="paused"><span class="grow" /><button class="btn primary lg finish" :disabled="!canSubmit" @click="askSubmit">{{ s.submitting ? "提交中…" : "交卷" }}</button></footer>

    <Modal v-if="s.setup && s.u" title="设定时间" :subtitle="`写作 · ${task === 'task1' ? 'Task 1' : 'Task 2'} · 进入考试前，先选择本次的计时时长。`" :width="460" @close="router.push(route.query.from === 'today' || route.query.from === 'diagnosis' ? `/${route.query.from}` : '/writing')">
      <div class="ts-min" style="margin-top: 4px"><span class="muted-2">时长</span><div class="stepper"><button class="btn sm icon" @click="s.minutes = Math.max(1, s.minutes - 1)"><Icon name="minus" size="sm" /></button><b class="num">{{ s.minutes }}</b><span class="muted">分钟</span><button class="btn sm icon" @click="s.minutes = Math.min(60, s.minutes + 1)"><Icon name="plus" size="sm" /></button></div><span class="muted ts-note">到时进入超时计数</span></div>
      <template #footer><button class="btn" @click="router.push(route.query.from === 'today' || route.query.from === 'diagnosis' ? `/${route.query.from}` : '/writing')">返回</button><button class="btn primary" @click="start">开始写作<Icon name="chev-r" size="sm" /></button></template>
    </Modal>
    <div v-if="paused" class="pause-lock" role="dialog" aria-modal="true" aria-label="已暂停" @click="resume">
      <div class="pause-card"><div class="pause-ic"><Icon name="pause" size="lg" /></div><h3 class="serif">已暂停</h3><p>计时已暂停，页面暂时锁定</p><button ref="resumeBtn" class="btn primary lg" @keydown.tab.prevent @click.stop="resume"><Icon name="play" size="sm" />点击继续</button></div>
    </div>
    <Modal v-if="s.submitAsk" title="提交作文？" :width="420" @close="s.submitAsk = false">
      <p class="confirm-body">提交后进入复盘页面，可以用 AI 改卷。<template v-if="words < minWords">现在只有 {{ words }} 词，少于建议的 {{ minWords }} 词。</template></p>
      <template #footer><button class="btn" @click="s.submitAsk = false">取消</button><button class="btn primary" @click="submit">提交</button></template>
    </Modal>
    <Modal v-if="s.ocr.open && !paused" title="识别手写稿" subtitle="请核对识别结果，改好后再放进作文框" :width="640" @close="s.ocr.open = false">
      <div v-if="s.ocr.busy" class="ocr-busy"><div class="typing"><i /><i /><i /></div><span class="muted">正在识别…</span></div>
      <p v-else-if="s.ocr.err" class="confirm-body">{{ s.ocr.err }} <a v-if="['needs_code', 'invalid_code'].includes(aiState.status)" class="link" @click="s.ocr.open = false; openAccessCode()">填访问码</a></p>
      <textarea v-else v-model="s.ocr.text" class="textarea ocr-text" rows="14" />
      <template #footer><button class="btn" @click="s.ocr.open = false">取消</button><button class="btn primary" :disabled="s.ocr.busy || !s.ocr.text.trim()" @click="useOcr">确认，放进作文框</button></template>
    </Modal>
  </div>
</template>

<style>
.write .w-prompt .para { font-size: calc(17px * var(--text-scale)); }
.write .w-prompt .p-title { margin-bottom: 14px; }
.w-img { display: block; margin: 8px 0 16px; }
.w-ltabs { position: sticky; top: -1px; z-index: 2; display: flex; justify-content: flex-start; padding: 0 0 14px; margin-bottom: 4px; background: linear-gradient(var(--c-exam-paper) 75%, transparent); }
.w-refnote { display: flex; gap: 6px; align-items: center; font-size: var(--fs-12); color: var(--c-text-2); margin-bottom: 12px; line-height: 1.5; }
.w-refnote .ic { color: var(--c-text-3); flex: none; }
.bar-btn.ref-toggle.on { color: var(--c-primary-text); background: var(--c-primary-soft); }
.w-answer { display: flex; flex-direction: column; padding: 20px 28px 14px; }
.essay { flex: 1; width: 100%; resize: none; border: 1px solid var(--c-border); border-radius: var(--r-xl); background: var(--n-0); padding: 20px 24px; font-family: var(--font-read); font-size: calc(17px * var(--text-scale)); line-height: 1.8; color: var(--c-text); outline: none; user-select: text; cursor: text; transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease); }
.essay::placeholder { color: var(--c-text-4); }
.essay:focus { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); }
.wc-bar { display: flex; gap: 12px; align-items: center; padding: 10px 6px 0; font-size: var(--fs-12); color: var(--c-text-3); }
.wc-bar .wc-n { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-13); color: var(--c-text-2); }
.wc-bar .wc-n b { font-weight: 600; min-width: 2ch; }
/* 不足字数：暖黄的深色版本（原 warn 色在浅底上对比度不足 4.5:1） */
.wc-bar .wc-n.low { color: var(--c-warn-text); }
.wc-bar .wc-n.ok { color: var(--c-correct-text); }
.ocr-busy { display: flex; align-items: center; gap: 12px; padding: 30px 0; justify-content: center; }
.ocr-text { font-family: var(--font-read); font-size: 15px; }
</style>
