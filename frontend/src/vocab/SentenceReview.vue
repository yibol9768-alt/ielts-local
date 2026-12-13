<script setup lang="ts">
// 难句复习：句库（精读页加入的句子卡）到期复习。接口见 repo-public/docs/ARTICLE-STUDY-API.md
//   GET /local/vocab/review-queue?type=sentence → 到期句子；POST /local/vocab/review → FSRS 回写（1 不认识 / 2 模糊 / 3 认识）
// 每句一题：有挖空就按复习次数轮换挖空位置填词；没有挖空就看中文回想英文原句。答完自评，评分立即保存。
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api, ApiError, mediaUrl } from "@/lib/api";
import { toast } from "@/lib/overlay";
import { speak, stopSpeech } from "@/lib/vocab/speech";

type Cloze = { start: number; end: number; prompt?: string; answer: string };
type SAudio = { type: "clip"; url: string; startSeconds: number; endSeconds: number } | { type: "tts"; text: string; lang?: string };
interface SCard {
  id: string; source: { packId?: string; unitId: string; partId?: string; sentenceIndex: number };
  text: string; translation: string | null; note?: string | null;
  words: { text: string; translation?: string | null; wordId?: string | null; start: number; end: number }[];
  prompts?: { cloze?: Cloze[]; dictation?: { answer: string; audio: SAudio | null }; translation?: { enToZh?: { prompt: string; answer: string }; zhToEn?: { prompt: string; answer: string } } | null };
}
interface Item { type: "sentence"; id: string; sentence: SCard; review?: { reps?: number } }

const props = defineProps<{ back: { to: string; text: string } }>();
const router = useRouter();
const s = reactive({ loading: true, error: "", items: [] as Item[], due: 0, i: 0, input: "", shown: false, correct: null as boolean | null, busy: false, counts: { 3: 0, 2: 0, 1: 0 } as Record<1 | 2 | 3, number> });
const cur = computed(() => s.items[s.i]);
const card = computed(() => cur.value?.sentence);
const done = computed(() => !s.loading && !s.error && s.items.length > 0 && s.i >= s.items.length);
const pct = computed(() => (s.items.length ? Math.round((Math.min(s.i, s.items.length) / s.items.length) * 100) : 0));
// 挖空：按复习次数轮换（每项是一次独立挖空）；偏移为 UTF-16，与 JS 字符串下标一致
const cloze = computed<Cloze | null>(() => {
  const list = (card.value?.prompts?.cloze || []).filter((c) => c && c.end > c.start && card.value && c.end <= card.value.text.length);
  return list.length ? list[(cur.value?.review?.reps || 0) % list.length] : null;
});
const parts = computed(() => {
  const t = card.value?.text || ""; const c = cloze.value;
  return c ? { before: t.slice(0, c.start), hole: t.slice(c.start, c.end), after: t.slice(c.end) } : null;
});
const zhPrompt = computed(() => card.value?.prompts?.translation?.zhToEn?.prompt || card.value?.translation || "");
const norm = (x: string) => x.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/^[\s"'.,;:!?()]+|[\s"'.,;:!?()]+$/g, "").replace(/\s+/g, " ");
const inputEl = ref<HTMLInputElement | null>(null);

async function load() {
  s.loading = true; s.error = "";
  try {
    const r = await api.get<{ items: Item[]; total: number }>("/local/vocab/review-queue", { type: "sentence", limit: 100 });
    s.items = (r.items || []).filter((x) => x.type === "sentence" && x.sentence?.text); s.due = r.total || s.items.length;
  } catch (e: any) { s.error = e?.message || "读不到句库"; }
  finally { s.loading = false; }
  focusInput();
}
function focusInput() { setTimeout(() => inputEl.value?.focus(), 30); }
function check(giveUp = false) {
  if (s.shown || !card.value) return;
  if (cloze.value) s.correct = !giveUp && !!s.input.trim() && norm(s.input) === norm(cloze.value.answer || parts.value?.hole || "");
  else s.correct = null; // 回想题：没有对错，只看自评
  s.shown = true;
}
async function rate(r: 1 | 2 | 3) {
  const it = cur.value; if (!it || !s.shown || s.busy) return;
  s.busy = true;
  try { await api.post("/local/vocab/review", { type: "sentence", id: it.id, rating: r, expectedReps: it.review?.reps ?? 0 }); }
  catch (e: any) {
    if (!(e instanceof ApiError && e.code === "409")) { toast(`没有记上：${e?.message || "保存失败"}`, "error"); s.busy = false; return; }
    toast("这句刚在别处复习过，已跳过", "info");
  }
  s.counts[r]++; stopAll();
  s.i++; s.input = ""; s.shown = false; s.correct = null; s.busy = false;
  focusInput();
}
// 原句发音：题包有录音片段就放片段，否则用系统语音
let audio: HTMLAudioElement | null = null;
function stopAll() { if (audio) { audio.pause(); audio = null; } stopSpeech(); }
function play() {
  const c = card.value; if (!c) return;
  stopAll();
  const a = c.prompts?.dictation?.audio;
  const url = a?.type === "clip" ? mediaUrl(a.url) : null;
  if (a?.type === "clip" && url) {
    const el = new Audio(url); audio = el;
    el.addEventListener("loadedmetadata", () => { el.currentTime = a.startSeconds || 0; el.play().catch(() => speak(c.text, { accent: "en-GB" })); }, { once: true });
    el.addEventListener("timeupdate", () => { if (a.endSeconds && el.currentTime >= a.endSeconds) el.pause(); });
    el.addEventListener("error", () => speak(c.text, { accent: "en-GB" }), { once: true });
    return;
  }
  speak(a?.type === "tts" ? a.text : c.text, { accent: "en-GB" });
}
const srcLink = (c?: SCard) => (c?.source?.unitId ? `/intensive/${encodeURIComponent(c.source.unitId)}?si=${c.source.sentenceIndex}` : "");
function exit() { stopAll(); router.push(props.back.to); }
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") { exit(); return; }
  const typing = (e.target as HTMLElement)?.closest?.("input, textarea");
  if (e.key === "Enter" && !s.shown) { e.preventDefault(); check(); return; }
  if (typing && !s.shown) return;
  if (s.shown && /^[1-3]$/.test(e.key)) { e.preventDefault(); rate((4 - Number(e.key)) as 1 | 2 | 3); return; }
  if (!typing && e.code === "Space") { e.preventDefault(); play(); }
}
onMounted(() => { window.addEventListener("keydown", onKey); load(); });
onBeforeUnmount(() => { window.removeEventListener("keydown", onKey); stopAll(); });
</script>

<template>
  <div class="sr">
    <header class="sr-bar drag">
      <div class="sr-bar-l"><button class="exit-btn" :title="`退出，${back.text}（Esc）`" @click="exit"><Icon name="arrow-l" size="sm" />退出</button><b class="serif">难句复习</b></div>
      <div class="sr-prog"><div class="bar"><i :style="{ width: pct + '%' }" /></div></div>
      <div class="sr-bar-r"><span v-if="s.items.length" class="muted num">{{ Math.min(s.i + (done ? 0 : 1), s.items.length) }} / {{ s.items.length }}</span></div>
    </header>

    <main class="sr-main">
      <div v-if="s.loading" class="sr-col"><div class="skel" style="height: 40px; width: 40%; margin: 60px auto 20px" /><div class="skel" style="height: 180px" /></div>
      <EmptyState v-else-if="s.error" icon="offline" title="读不到句库" :body="s.error">
        <button class="btn primary" @click="load">重试</button>
      </EmptyState>
      <EmptyState v-else-if="!s.items.length" icon="check" title="今天没有要复习的难句" body="在精读页把难句加入句库，到期后会出现在这里。">
        <RouterLink :to="back.to" class="btn primary">{{ back.text }}</RouterLink>
        <RouterLink to="/library" class="btn">去阅读 · 听力</RouterLink>
      </EmptyState>

      <div v-else-if="done" class="sr-col sr-end">
        <Icon name="check" size="xl" />
        <h2 class="serif">这一轮 {{ s.items.length }} 句复习完了</h2>
        <p class="muted">认识 {{ s.counts[3] }} · 模糊 {{ s.counts[2] }} · 不认识 {{ s.counts[1] }}<template v-if="s.due > s.items.length"> · 还有 {{ s.due - s.items.length }} 句到期</template></p>
        <div class="row gap-2">
          <button v-if="s.due > s.items.length" class="btn primary lg" @click="s.i = 0; s.counts = { 3: 0, 2: 0, 1: 0 }; load()">再来一轮</button>
          <RouterLink :to="back.to" class="btn lg">{{ back.text }}</RouterLink>
        </div>
      </div>

      <div v-else-if="card" class="sr-col">
        <div class="sr-type"><span class="tag">{{ cloze ? "句子填空" : "看中文想原句" }}</span><button class="btn ghost sm" title="听原句（空格）" @click="play"><Icon name="vol" size="sm" />听原句</button></div>

        <!-- 填空 -->
        <template v-if="parts">
          <p class="sr-sent serif">{{ parts.before }}<span v-if="!s.shown" class="sr-hole">{{ " ".repeat(Math.max(4, Math.min(14, parts.hole.length))) }}</span><mark v-else class="sr-ans" :class="{ ok: s.correct, bad: s.correct === false }">{{ parts.hole }}</mark>{{ parts.after }}</p>
          <p v-if="card.translation" class="sr-zh">{{ card.translation }}</p>
          <div v-if="!s.shown" class="sr-input-row">
            <input ref="inputEl" v-model="s.input" class="sr-input" aria-label="填空：填入缺少的词" placeholder="填入缺少的词，回车确认" spellcheck="false" autocomplete="off" />
            <button class="btn primary" :disabled="!s.input.trim()" @click="check()">确认</button>
            <button class="btn ghost" @click="check(true)">不会，看答案</button>
          </div>
          <p v-else class="sr-verdict" :class="{ ok: s.correct, bad: s.correct === false }">
            <Icon :name="s.correct ? 'check' : 'x'" size="sm" />{{ s.correct ? "填对了" : s.input.trim() ? `你填的是「${s.input.trim()}」，答案是「${cloze?.answer || parts.hole}」` : `答案是「${cloze?.answer || parts.hole}」` }}
          </p>
        </template>

        <!-- 回想 -->
        <template v-else>
          <p class="sr-zh sr-zh-big">{{ zhPrompt || "（这句没有译文）先在心里回想原句，再看答案。" }}</p>
          <p v-if="s.shown" class="sr-sent serif">{{ card.text }}</p>
          <div v-else class="sr-input-row"><button class="btn primary" @click="check()">看原句</button></div>
        </template>

        <template v-if="s.shown">
          <div v-if="card.words.length" class="sr-words">
            <span v-for="w in card.words" :key="w.start + w.text" class="sr-word"><b>{{ w.text }}</b><template v-if="w.translation"> {{ w.translation }}</template></span>
          </div>
          <p v-if="card.note" class="sr-note">笔记：{{ card.note }}</p>
          <RouterLink v-if="srcLink(card)" :to="srcLink(card)" class="sr-src">回原文<Icon name="chev-r" size="xs" /></RouterLink>
          <div class="sr-rate">
            <button class="btn lg" :class="{ primary: s.correct === true }" :disabled="s.busy" @click="rate(3)">认识<kbd>1</kbd></button>
            <button class="btn lg" :disabled="s.busy" @click="rate(2)">模糊<kbd>2</kbd></button>
            <button class="btn lg" :class="{ primary: s.correct === false }" :disabled="s.busy" @click="rate(1)">不认识<kbd>3</kbd></button>
          </div>
        </template>
      </div>
    </main>
  </div>
</template>

<style>
.sr { height: 100%; display: flex; flex-direction: column; background: var(--c-bg); }
.sr-bar { height: 58px; flex: none; display: grid; grid-template-columns: minmax(0, 1fr) minmax(160px, 520px) minmax(0, 1fr); align-items: center; gap: 20px; padding: 0 calc(16px + var(--lights-w)); border-bottom: 1px solid var(--c-divider); }
.sr-bar-l, .sr-bar-r { display: flex; align-items: center; gap: 10px; min-width: 0; }
.sr-bar-r { justify-content: flex-end; }
.sr-bar-r .muted { font-size: var(--fs-12); }
.sr-bar b { font-weight: 500; font-size: var(--fs-15); white-space: nowrap; }
.sr-prog { width: 100%; }
.sr-prog .bar { height: 6px; }
.sr-main { flex: 1; overflow: auto; display: flex; justify-content: center; }
.sr-col { width: 720px; max-width: calc(100% - 48px); padding: 44px 0 60px; }
.sr-type { display: flex; align-items: center; justify-content: space-between; margin-bottom: 22px; }
.sr-sent { font-size: 24px; line-height: 1.65; color: var(--c-text); user-select: text; }
.sr-hole { display: inline-block; min-width: 4em; border-bottom: 2px solid var(--c-primary); margin: 0 2px; line-height: 1.1; }
.sr-ans { background: var(--c-surface-3); color: inherit; padding: 0 3px; border-radius: 4px; }
.sr-ans.ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.sr-ans.bad { background: var(--c-wrong-soft); color: var(--c-wrong-text); }
.sr-zh { margin-top: 14px; font-size: var(--fs-15); line-height: 1.7; color: var(--c-text-2); }
.sr-zh-big { margin: 0 0 18px; font-size: 20px; color: var(--c-text); }
.sr-input-row { display: flex; align-items: center; gap: 10px; margin-top: 28px; flex-wrap: wrap; }
.sr-input { flex: 1; min-width: 220px; height: 44px; border-radius: 12px; border: 1.5px solid var(--c-border-strong); background: var(--n-0); padding: 0 14px; font-family: var(--font-read); font-size: 18px; color: var(--c-text); outline: none; user-select: text; cursor: text; }
.sr-input:focus { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-primary-soft); }
.sr-verdict { display: flex; align-items: center; gap: 6px; margin-top: 22px; font-size: var(--fs-14); }
.sr-verdict.ok { color: var(--c-correct-text); }
.sr-verdict.bad { color: var(--c-wrong-text); }
.sr-words { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 20px; }
.sr-word { padding: 5px 10px; border-radius: 8px; background: var(--c-surface-3); font-size: var(--fs-13); color: var(--c-text-2); }
.sr-word b { font-weight: 600; color: var(--c-text); margin-right: 2px; }
.sr-note { margin-top: 14px; font-size: var(--fs-13); color: var(--c-text-2); }
.sr-src { display: inline-flex; align-items: center; gap: 2px; margin-top: 14px; font-size: var(--fs-13); color: var(--c-primary-text); }
.sr-src:hover { text-decoration: underline; }
.sr-rate { display: flex; gap: 10px; margin-top: 30px; }
.sr-rate .btn { flex: 1; justify-content: center; }
.sr-rate kbd { margin-left: 8px; font-family: var(--font-ui); font-size: var(--fs-11); opacity: .6; }
.sr-end { display: flex; flex-direction: column; align-items: center; gap: 12px; text-align: center; padding-top: 90px; }
.sr-end .ic { color: var(--c-correct); }
</style>
