<script setup lang="ts">
// 背单词学习页：新词（每组 10 词：看词选义 → 详情卡自评/斩 → 听音选义 → 组内回测（选词、例句填空）→ 拼写关）与 FSRS 复习（题型轮换）
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { mediaUrl } from "@/lib/api";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import WordCard from "@/vocab/WordCard.vue";
import { confirmDialog } from "@/lib/overlay";
import { speak, stopSpeech } from "@/lib/vocab/speech";
import { clozeOf, makeQuestion, reviewType, type QType, type Question } from "@/lib/vocab/quiz";
import { toast } from "@/lib/overlay";
import { syncPlanQuota } from "@/lib/vocab/planQuota";
import { checkinIfDone, currentBook, dueCards, todayEvents, flush, flushOnUnload, kill, loadVocab, logEvent, newQueue, plan, rate, retryVocabSync, saveSettings, streak, vocabSaveState, vs, wrongIds, type Entry } from "@/lib/vocab/store";
import type { Rating } from "@/lib/vocab/fsrs";
import { focusIn } from "@/lib/scroll";
import { fmtMinutes } from "@/lib/format";

const route = useRoute();
const router = useRouter();
const mode = String(route.query.mode || "new") as "new" | "review" | "wrong" | "extra";
// 学习计划的背词任务：?book=词书包 ID &n=新学定额 &r=复习定额（按指定词书和定额，不受“每日新词数”设置影响）
const taskBook = route.query.book ? String(route.query.book) : "";
const quotaN = route.query.n != null ? Math.max(0, Number(route.query.n) || 0) : null;
const quotaR = route.query.r != null ? Math.max(0, Number(route.query.r) || 0) : null;
const bookId = () => (taskBook && vs.books.some((b) => b.packId === taskBook && b.enabled) ? taskBook : currentBook()?.packId);
const learnedTodayIn = (book?: string) => new Set(todayEvents().filter((e) => (e.kind === "new" || e.kind === "kill") && (!book || e.book === book)).map((e) => e.id)).size;
let quotaLeft = Infinity;
const newBudget = () => (mode === "extra" ? 10 : quotaN != null ? Math.min(10, quotaLeft) : Math.min(10, plan().newLeft));

type Step = { kind: "q"; t: QType; id: string; retry?: boolean } | { kind: "card"; id: string; rate: boolean } | { kind: "groupEnd" } | { kind: "finish" };
const s = reactive({
  loading: true, steps: [] as Step[], i: 0, group: [] as string[], groupNo: 1, done: 0,
  // errors：客观答错的题数；spellMiss：拼写错输后靠提示改对的次数；hinted：拼写用过提示（含主动点提示）
  stats: {} as Record<string, { errors: number; spellMiss?: number; hinted?: boolean; self?: 1 | 2 | 3; killed?: boolean }>,
  answered: null as null | { key: string; correct: boolean }, q: null as Question | null, t0: 0,
  spell: "", spellTries: 0, spellHints: 0, spellWrong: false, reveal: false,
  // 听音选义：showWord 本题已显示单词；noSound 最近一次发音没放出声音（没有音频设备、录音和系统语音都不可用）
  showWord: false, noSound: false,
  correct: 0, wrong: 0, startedAt: Date.now(), checkedIn: false, empty: ""
});
const NO_BOOK = "还没有安装词书";
const step = computed(() => s.steps[s.i]);
const entry = computed<Entry | undefined>(() => (step.value && "id" in step.value ? vs.byId[step.value.id] : undefined));
// 百词斩式配图：选义题里图 + 词；没有图时只显示词（排版不变）
const picUrl = ref<string | null>(null); const picReady = ref(false);
watch(entry, (e) => { picReady.value = false; picUrl.value = mediaUrl(e?.imageRef?.url); }, { immediate: true });
const accent = computed(() => vs.settings.accent);
const title = computed(() => (mode === "review" ? "复习" : mode === "wrong" ? "错词练习" : `新学 · 第 ${s.groupNo} 组`) + (taskBook ? ` · ${vs.books.find((b) => b.packId === taskBook)?.book.title || ""}` : "") + (quotaN != null && mode === "new" ? ` · 计划 ${quotaN} 词` : ""));
const shuffle = <T,>(a: T[]) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };

function buildNewGroup(list: Entry[]) {
  s.group = list.map((e) => e.id); groupSaved = false;
  for (const e of list) s.stats[e.id] = { errors: 0 };
  const st: Step[] = [];
  for (const e of list) st.push({ kind: "q", t: "meaning", id: e.id }, { kind: "card", id: e.id, rate: true });
  for (const e of shuffle(list)) st.push({ kind: "q", t: "listen", id: e.id });
  for (const e of shuffle(list)) { st.push({ kind: "q", t: "word", id: e.id }); if (clozeOf(e)) st.push({ kind: "q", t: "cloze", id: e.id }); }
  for (const e of shuffle(list)) st.push({ kind: "q", t: "spell", id: e.id });
  st.push({ kind: "groupEnd" });
  return st;
}
function nextNewGroup() {
  const n = newBudget();
  const list = n > 0 ? newQueue(n, bookId()) : [];
  if (!list.length) return false;
  quotaLeft -= list.length;
  s.steps = [...s.steps.slice(0, s.i + 1), ...buildNewGroup(list)];
  return true;
}
onMounted(async () => {
  window.addEventListener("keydown", onKey);
  window.addEventListener("beforeunload", onUnload);
  window.addEventListener("pagehide", onUnload);
  document.addEventListener("visibilitychange", onVisibilityChange);
  // 有学习计划时，每日量（以及打卡判定）以计划当天的单词任务为准
  await Promise.all([loadVocab(), syncPlanQuota()]);
  if (!currentBook()) { s.empty = NO_BOOK; s.loading = false; return; }
  if (taskBook && !vs.books.some((b) => b.packId === taskBook && b.enabled)) toast("计划指定的词书没有启用，先用当前词书", "info");
  if (mode === "new" || mode === "extra") {
    if (quotaN != null) quotaLeft = Math.max(0, quotaN - learnedTodayIn(bookId()));
    const n = newBudget();
    const list = n > 0 ? newQueue(n, bookId()) : [];
    if (!list.length) s.empty = mode === "extra" ? "这本词书的词都学过了" : quotaN != null ? `今天计划的 ${quotaN} 个新词已经学完` : "今天的新词已经学完";
    else { quotaLeft -= list.length; s.steps = buildNewGroup(list); }
  } else {
    const due = dueCards().filter((c) => !taskBook || !vs.books.some((b) => b.packId === taskBook) || c.book === taskBook);
    const ids = mode === "wrong" ? wrongIds().slice(0, 30) : due.slice(0, quotaR != null ? quotaR : plan().reviewLeft).map((c) => c.id);
    if (!ids.length) s.empty = mode === "wrong" ? "错词本是空的" : "今天没有要复习的词";
    else {
      for (const id of shuffle(ids)) { const c = vs.cards[id]; const e = vs.byId[id]; s.stats[id] = { errors: 0 }; s.steps.push({ kind: "q", t: reviewType(c?.reps || 1, !!clozeOf(e)), id }); }
      s.steps.push({ kind: "finish" });
    }
  }
  s.loading = false;
  enter();
});
let autoNextT = 0;
function clearAutoNext() { if (autoNextT) { clearTimeout(autoNextT); autoNextT = 0; } }
function onVisibilityChange() {
  if (document.visibilityState === "hidden") onUnload();
}
onBeforeRouteLeave(() => {
  clearAutoNext();
  stopSpeech();
  savePartial();
  void flush();
});
onBeforeUnmount(() => {
  clearAutoNext();
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("beforeunload", onUnload);
  window.removeEventListener("pagehide", onUnload);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  stopSpeech();
  savePartial();
  void flush();
});
// 直接关窗口/切后台/退出应用不会走组件卸载：先记下这一组已学的部分，再用 keepalive 立即写盘
function onUnload() { savePartial(true); flushOnUnload(); }
// 新学中途离开（退出按钮、Esc、侧栏换页都算）：把这一组已学的部分记下来
function savePartial(unloading = false) {
  if ((mode !== "new" && mode !== "extra") || groupSaved || !s.group.length || !seenInGroup().length) return;
  commitGroup(true, unloading); checkinIfDone();
}
// 验收用调试钩子（localStorage trainer.debug=1 时才有）：当前题型、词与正确选项序号
try { if (localStorage.getItem("trainer.debug") === "1") (window as any).__vq = () => ({ kind: step.value?.kind, t: (step.value as any)?.t, word: entry.value?.headword, ok: s.q?.options.findIndex((o) => o.correct), answered: !!s.answered }); } catch { /* */ }

const actedIdx = ref(-1);
function enter() {
  clearAutoNext();
  const st = step.value;
  s.answered = null; s.spell = ""; s.spellTries = 0; s.spellHints = 0; s.spellWrong = false; s.reveal = false; s.showWord = false; s.t0 = Date.now();
  if (!st) return;
  if ("id" in st && s.stats[st.id]?.killed) { s.i++; return enter(); }
  if (st.kind === "finish") { atFinish(); return; }
  s.q = st.kind === "q" && entry.value ? makeQuestion(st.t, entry.value) : null;
  if (st.kind === "q" && (st.t === "meaning" || st.t === "listen") && vs.settings.autoPlay) play();
  if (st.kind === "card" && vs.settings.autoPlay) play();
  if (st.kind === "q" && st.t === "spell") nextTick(() => focusIn(document.querySelector(".spell-input")));
}
function play(slow = false) {
  const e = entry.value; if (!e) return;
  speak(e.headword, { url: e.audio?.[accent.value]?.url || e.audio?.["en-GB"]?.url || null, accent: accent.value, slow }).then((ok) => { s.noSound = !ok; });
}

function judge(correct: boolean, key = "") {
  const st = step.value;
  if (!st || st.kind !== "q" || s.answered) return;
  s.answered = { key, correct };
  const id = st.id;
  // 拼写：错输后靠提示改对、或主动要过提示，算“提示后答对”，不计入首答正确
  const assisted = correct && st.t === "spell" && (s.spellTries > 0 || s.spellHints > 0);
  if (assisted) { s.stats[id].hinted = true; s.stats[id].spellMiss = (s.stats[id].spellMiss || 0) + s.spellTries; }
  if (correct && !assisted) s.correct++; else s.wrong++;
  if (!correct) s.stats[id].errors++;
  const ms = Date.now() - s.t0;
  const reviewing = mode === "review" || mode === "wrong";
  if (reviewing && !st.retry) {
    const g: Rating = !correct ? 1 : s.spellHints > 0 ? 2 : 3;
    rate(id, g, { kind: "review", mode: st.t, correct, ms, wrong: correct ? s.spellTries : 1 });
  } else logEvent({ id, book: vs.cards[id]?.book || currentBook()?.packId, kind: "test", mode: st.t, correct, ms });
  if (!correct && (reviewing || st.t !== "meaning")) {
    // 答错：先看详情卡，再在本组/本轮末尾补考一次（补考只一次）
    s.steps.splice(s.i + 1, 0, { kind: "card", id, rate: false });
    if (!st.retry) {
      const end = s.steps.findIndex((x, j) => j > s.i && (x.kind === "groupEnd" || x.kind === "finish"));
      s.steps.splice(end >= 0 ? end : s.steps.length, 0, { kind: "q", t: st.t, id, retry: true });
    }
  }
  if (correct) {
    clearAutoNext();
    autoNextT = window.setTimeout(() => { autoNextT = 0; if (s.answered?.correct && step.value === st) next(); }, st.t === "meaning" ? 650 : 750);
  }
}
function choose(o: { key: string; correct: boolean }) { if (s.answered) return; judge(o.correct, o.key); }
function next() {
  const st = step.value;
  if (!st || st.kind === "finish") return;
  if (st.kind === "q" && !s.answered) return;
  if (s.i < s.steps.length - 1) { s.i++; s.done++; }
  enter();
}
function nextFromWrong() {
  const st = step.value;
  if (!st || st.kind !== "q" || !s.answered || s.answered.correct || actedIdx.value === s.i) return;
  actedIdx.value = s.i;
  next();
}
function nextFromCorrect() {
  const st = step.value;
  if (!st || st.kind !== "q" || !s.answered || !s.answered.correct || actedIdx.value === s.i) return;
  actedIdx.value = s.i;
  clearAutoNext();
  next();
}
function nextFromCard() {
  const st = step.value;
  if (!st || st.kind !== "card" || st.rate || actedIdx.value === s.i) return;
  actedIdx.value = s.i;
  next();
}
function selfRate(r: 1 | 2 | 3) {
  const st = step.value;
  if (!st || st.kind !== "card" || !st.rate || actedIdx.value === s.i || s.stats[st.id]?.killed) return;
  actedIdx.value = s.i;
  if (s.stats[st.id]) s.stats[st.id].self = r;
  next();
}
function doKill() {
  const st = step.value;
  if (!st || st.kind !== "card" || !st.rate || actedIdx.value === s.i || s.stats[st.id]?.killed) return;
  actedIdx.value = s.i;
  kill(st.id);
  if (s.stats[st.id]) s.stats[st.id].killed = true;
  next();
}
function submitSpell() {
  const e = entry.value; if (!e || s.answered) return;
  const want = e.headword.trim().toLowerCase(), got = s.spell.trim().toLowerCase();
  if (!got) return;
  if (got === want) return judge(true);
  s.spellTries++; s.spellWrong = true;
  if (s.spellTries >= 3) { s.reveal = true; judge(false); return; }
  // 错一次：提示下一个字母
  s.spellHints = Math.min(want.length - 1, Math.max(s.spellHints + 1, commonPrefix(got, want) + 1));
  s.spell = e.headword.slice(0, s.spellHints);
  setTimeout(() => (s.spellWrong = false), 500);
}
const commonPrefix = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
function hint() { const e = entry.value; if (!e) return; s.spellHints = Math.min(e.headword.length - 1, s.spellHints + 1); s.spell = e.headword.slice(0, s.spellHints); focusIn(document.querySelector(".spell-input")); }

// 组结束：写入 FSRS。partial：中途退出时只记已经看过详情卡（自评过）的词，按目前的答题情况打分；
// 还没看到详情卡的词不算学过，下次照常出现。这样学一半退出不会把进度清零。
const groupRows = computed(() => s.group.map((id) => ({ id, e: vs.byId[id], st: s.stats[id] })));
let groupSaved = false;
const seenInGroup = () => s.group.filter((id) => s.stats[id]?.self != null && !s.stats[id]?.killed);
function commitGroup(partial = false, unloading = false) {
  groupSaved = true;
  for (const id of s.group) {
    const st = s.stats[id]; if (!st || st.killed) continue;
    if (partial && st.self == null) continue;
    let g: Rating = (st.self ?? 3) === 3 ? 3 : st.self === 2 ? 2 : 1;
    if (st.errors >= 2) g = 1; else if ((st.errors === 1 || st.spellMiss || st.hinted) && g > 2) g = 2;
    // 错词本按客观答错入账（含拼写错输），自评“不认识”单独标注
    rate(id, g, { kind: "new", mode: "group", wrong: st.errors + (st.spellMiss || 0), unsure: st.self === 1 });
  }
  if (!unloading) flush();
}
const committed = new Set<number>();
let finished = false;
watch(() => [s.i, step.value?.kind], () => {
  if (step.value?.kind === "groupEnd") atGroupEnd();
  else if (step.value?.kind === "finish") atFinish();
});
function atGroupEnd() { if (!committed.has(s.i)) { committed.add(s.i); commitGroup(); s.checkedIn = checkinIfDone(); } }
function atFinish() {
  if (finished || s.empty) return;
  finished = true;
  s.checkedIn = checkinIfDone() || s.checkedIn;
  flush();
}
function continueNext() {
  const st = step.value;
  if (!st || st.kind !== "groupEnd" || actedIdx.value === s.i) return;
  actedIdx.value = s.i;
  s.groupNo++;
  if (nextNewGroup()) next(); else finish();
}
function finish() { s.steps.push({ kind: "finish" }); s.i = s.steps.length - 1; atFinish(); }
const isEnd = computed(() => step.value?.kind === "groupEnd" || step.value?.kind === "finish");
// 进度只数题目和详情卡，不计组结算/完成页；到结算页时满格
const isStep = (x: Step) => x.kind !== "groupEnd" && x.kind !== "finish";
const total = computed(() => s.steps.filter(isStep).length);
const doneSteps = computed(() => s.steps.slice(0, s.i).filter(isStep).length);
const pct = computed(() => (total.value ? Math.min(100, (doneSteps.value / total.value) * 100) : 0));
function wordResult(st?: { errors: number; spellMiss?: number; hinted?: boolean; self?: number; killed?: boolean }) {
  if (!st) return "";
  if (st.killed) return "已斩";
  const main = st.errors ? `错 ${st.errors} 次` : st.spellMiss ? `拼错 ${st.spellMiss} 次，提示后答对` : st.hinted ? "提示后答对" : "全对";
  return st.self === 1 ? `${main} · 自评不认识` : main;
}
function setAccent(a: "en-GB" | "en-US") { vs.settings.accent = a; saveSettings(); }
const accuracy = computed(() => (s.correct + s.wrong ? Math.round((s.correct / (s.correct + s.wrong)) * 100) : 0));
const minutes = computed(() => Math.max(1, Math.round((Date.now() - s.startedAt) / 60000)));

const saveStatus = computed(() => {
  const st = vocabSaveState.status;
  const n = vocabSaveState.pendingCount;
  if (st === "offline" && n > 0) return { kind: "offline" as const, text: `离线暂存 ${n} 条，联网后自动同步`, retry: true };
  if (st === "error") return { kind: "error" as const, text: "保存失败 · 点击重试", retry: true };
  if (st === "saving" && n > 0) return { kind: "saving" as const, text: "保存中…", retry: false };
  if (st === "saved") return { kind: "saved" as const, text: "已保存", retry: false };
  return null;
});
async function onRetrySave() {
  await retryVocabSync();
  if (vocabSaveState.status === "saved") toast("已同步保存", "ok");
}

// 退出去向：从今天 / 计划 / 报告点进来就回那里，否则回单词首页
const BACK: Record<string, { to: string; text: string }> = {
  today: { to: "/today", text: "回到今天" }, plan: { to: "/plan", text: "回到计划" },
  stats: { to: "/stats", text: "回到报告" }, diagnosis: { to: "/diagnosis", text: "回到报告" }
};
const back = BACK[String(route.query.from || "")] || { to: "/vocab", text: "回到单词" };
async function exit() {
  if (!isEnd.value && s.i > 0 && mode !== "review" && mode !== "wrong") {
    const n = seenInGroup().length;
    const body = n ? `这一组还没学完。已经学过的 ${n} 个词会按目前的答题情况记入进度，剩下的词下次再学。` : "这一组刚开始，退出后这些词下次再学。";
    if (!(await confirmDialog({ title: "退出本组？", body, ok: "退出", cancel: "继续学" }))) return;
  }
  savePartial();
  void flush();
  router.push(back.to);
}
function onKey(e: KeyboardEvent) {
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  const typing = Boolean(target?.closest?.("input, textarea, select, [contenteditable='true']") || target?.isContentEditable);
  if (e.key === "Escape") { exit(); return; }
  const st = step.value; if (!st) return;
  if (typing) return;
  if (e.code === "Space") { e.preventDefault(); play(); return; }
  const isKillKey = e.key === "k" || e.key === "K";
  if (e.repeat && (e.key === "Enter" || /^[1-4]$/.test(e.key) || isKillKey)) { e.preventDefault(); return; }
  if (st.kind === "q" && s.q?.options.length && !s.answered && /^[1-4]$/.test(e.key)) { const o = s.q.options[Number(e.key) - 1]; if (o) choose(o); }
  else if (st.kind === "card" && st.rate && /^[1-3]$/.test(e.key)) selfRate((4 - Number(e.key)) as 1 | 2 | 3);
  else if (st.kind === "card" && st.rate && isKillKey) { e.preventDefault(); doKill(); }
  else if (e.key === "Enter") {
    if (st.kind === "card" && !st.rate) { e.preventDefault(); nextFromCard(); }
    else if (st.kind === "q" && s.answered && !s.answered.correct) { e.preventDefault(); nextFromWrong(); }
    else if (st.kind === "q" && s.answered && s.answered.correct) { e.preventDefault(); nextFromCorrect(); }
    else if (st.kind === "groupEnd") { e.preventDefault(); continueNext(); }
  }
}
const qLabel: Record<QType, string> = { meaning: "看词选义", listen: "听音选义", word: "看义选词", cloze: "例句填空", spell: "拼写" };
</script>

<template>
  <div class="vstudy">
    <header class="vs-bar drag">
      <div class="vs-bar-l"><button class="exit-btn" :title="`退出，${back.text}（Esc）`" @click="exit"><Icon name="arrow-l" size="sm" />退出</button>
      <b class="serif">{{ title }}</b></div>
      <div class="vs-prog"><div class="bar"><i :style="{ width: pct + '%' }" /></div></div>
      <div class="vs-bar-r">
        <button v-if="saveStatus && saveStatus.retry" class="vs-save-ind" :class="saveStatus.kind" type="button" :title="vocabSaveState.lastError || saveStatus.text" @click="onRetrySave">
          <Icon :name="saveStatus.kind === 'offline' ? 'offline' : 'refresh'" size="xs" /><span>{{ saveStatus.text }}</span>
        </button>
        <span v-else-if="saveStatus" class="vs-save-ind" :class="saveStatus.kind">
          <Icon v-if="saveStatus.kind === 'saved'" name="check" size="xs" /><span>{{ saveStatus.text }}</span>
        </span>
        <span class="muted num">{{ doneSteps }} / {{ total }}</span>
        <div class="seg sm" title="与学习设置里的发音偏好同步保存"><button :class="{ on: vs.settings.accent === 'en-GB' }" @click="setAccent('en-GB')">英音</button><button :class="{ on: vs.settings.accent === 'en-US' }" @click="setAccent('en-US')">美音</button></div>
      </div>
    </header>

    <main class="vs-main">
      <div v-if="s.loading" class="vs-col"><div class="skel" style="height: 60px; width: 40%; margin: 80px auto 20px" /><div class="skel" style="height: 220px" /></div>
      <EmptyState v-else-if="s.empty === NO_BOOK" icon="words" :title="NO_BOOK" body="先在单词首页下载一本词书，下载后离线可用。">
        <RouterLink to="/vocab" class="btn primary">去选词书</RouterLink>
      </EmptyState>
      <EmptyState v-else-if="s.empty" icon="check" :title="s.empty" body="可以去单词本看看，或者回到首页。">
        <RouterLink to="/vocab" class="btn primary">回到单词首页</RouterLink>
        <RouterLink v-if="mode === 'new'" :to="{ path: '/vocab/study', query: { mode: 'extra' } }" class="btn">再学一组</RouterLink>
      </EmptyState>

      <!-- 题目 -->
      <div v-else-if="step?.kind === 'q' && s.q && entry" class="vs-col q-col">
        <div class="q-type"><span class="tag">{{ qLabel[step.t] }}</span><span v-if="step.retry" class="tag warn">再考一次</span></div>
        <template v-if="step.t === 'meaning'">
          <div v-if="picUrl" class="q-pic" :class="{ show: picReady }"><img :src="picUrl" alt="" draggable="false" @load="picReady = true" @error="picUrl = null" /></div>
          <h1 class="q-word">{{ entry.headword }}</h1>
          <div class="q-pron"><span v-if="entry.phonetic">/{{ entry.phonetic }}/</span><button class="btn ghost sm icon" @click="play()"><Icon name="vol" size="sm" /></button></div>
        </template>
        <template v-else-if="step.t === 'listen'">
          <!-- 放不出声音（或用户点了「没声音？」）：这题改成看词选义，不让人卡在听不到的题上 -->
          <template v-if="s.showWord || s.noSound">
            <h1 class="q-word">{{ entry.headword }}</h1>
            <p class="q-hint">{{ s.noSound ? "没有放出声音，这题改成看词选义" : "看单词，选出意思" }}<button class="btn ghost sm" @click="play()"><Icon name="vol" size="sm" />再试发音</button></p>
          </template>
          <template v-else>
            <button class="listen-btn" title="再听一遍（空格）" aria-label="播放发音" @click="play()"><Icon name="vol" size="xl" /></button>
            <p class="q-hint">听发音，选出意思<button class="btn ghost sm" @click="play(true)">慢速</button><button class="btn ghost sm vs-nosound" @click="s.showWord = true">没声音？显示单词</button></p>
            <p v-if="s.answered" class="q-reveal serif">{{ entry.headword }}</p>
          </template>
        </template>
        <template v-else-if="step.t === 'word'">
          <p class="q-zh">{{ s.q.prompt }}</p>
        </template>
        <template v-else-if="step.t === 'cloze' && s.q.cloze">
          <p class="q-cloze">{{ s.q.cloze.before }}<span class="blank-w" :class="{ ok: s.answered?.correct, bad: s.answered && !s.answered.correct }">{{ s.answered ? s.q.cloze.answer : "______" }}</span>{{ s.q.cloze.after }}</p>
          <p class="q-cloze-zh">{{ s.q.cloze.zh }}</p>
        </template>
        <template v-else-if="step.t === 'spell'">
          <p class="q-zh">{{ s.q.prompt }}</p>
          <div class="q-pron"><button class="btn ghost sm" @click="play()"><Icon name="vol" size="sm" />听发音</button></div>
          <div class="spell" :class="{ shake: s.spellWrong }">
            <div class="spell-slots"><span v-for="(ch, i) in entry.headword" :key="i" :class="{ filled: i < s.spell.length, sp: ch === ' ', hint: i < s.spellHints }">{{ ch === " " ? "" : s.reveal ? ch : s.spell[i] || "" }}</span></div>
            <input v-model="s.spell" class="spell-input" :disabled="!!s.answered" spellcheck="false" autocomplete="off" autocapitalize="off" :maxlength="entry.headword.length + 4" placeholder="输入单词，回车提交" @keydown.enter.prevent="s.answered ? nextFromWrong() : submitSpell()" />
            <div class="row gap-2 spell-act">
              <button class="btn sm" :disabled="!!s.answered" @click="hint">提示一个字母</button>
              <span class="muted">{{ s.spellTries ? `错了 ${s.spellTries} 次${s.spellTries < 3 ? "，已提示前 " + s.spellHints + " 个字母" : ""}` : "错一次会提示下一个字母" }}</span>
              <span class="grow" />
              <button class="btn primary sm" :disabled="!!s.answered" @click="submitSpell">确定</button>
            </div>
          </div>
        </template>

        <div v-if="s.q.options.length" class="opts4" :class="{ words: step.t === 'word' || step.t === 'cloze' }">
          <button v-for="(o, k) in s.q.options" :key="o.key" class="opt4" :class="{ ok: s.answered && o.correct, bad: s.answered?.key === o.key && !o.correct, dim: s.answered && !o.correct && s.answered.key !== o.key }" :disabled="!!s.answered" @click="choose(o)">
            <span class="k num">{{ k + 1 }}</span><span class="t">{{ o.text }}</span>
            <Icon v-if="s.answered && o.correct" name="check" size="sm" class="mk" /><Icon v-else-if="s.answered?.key === o.key" name="x" size="sm" class="mk" />
          </button>
        </div>
        <div v-if="s.answered && !s.answered.correct" class="q-next">
          <p v-if="step.t === 'spell'" class="muted">正确拼写：<b class="serif ans-w">{{ entry.headword }}</b></p>
          <p v-else class="muted">答错了，正确答案已标出 · 按 Enter 看详情</p>
          <button class="btn primary lg" :disabled="actedIdx === s.i" @click="nextFromWrong">看详情<Icon name="chev-r" size="sm" /></button>
        </div>
        <p v-else-if="!s.answered" class="kb-hint muted">{{ step.t === "spell" ? "输入拼写 · Enter 提交 · Esc 退出" : "1–4 选项 · Space 播音 · Enter 下一词 · Esc 退出" }}</p>
      </div>

      <!-- 详情卡 -->
      <div v-else-if="step?.kind === 'card' && entry" class="vs-col card-col">
        <div class="card vs-card"><WordCard :entry="entry" /></div>
        <div class="rate-bar">
          <template v-if="step.rate">
            <button class="rate r3" :disabled="actedIdx === s.i" @click="selfRate(3)"><b>认识</b><span class="kbd">1</span></button>
            <button class="rate r2" :disabled="actedIdx === s.i" @click="selfRate(2)"><b>模糊</b><span class="kbd">2</span></button>
            <button class="rate r1" :disabled="actedIdx === s.i" @click="selfRate(1)"><b>不认识</b><span class="kbd">3</span></button>
            <span class="rate-sep" />
            <button class="rate kill" :disabled="actedIdx === s.i" title="已经熟了，以后不再出现（快捷键 K）" @click="doKill"><b>斩</b><span class="vs-kill-sub"><span class="kbd">K</span>太简单</span></button>
          </template>
          <button v-else class="btn primary lg" :disabled="actedIdx === s.i" @click="nextFromCard">继续<span class="kbd">Enter</span></button>
        </div>
        <p class="vs-card-kb muted">{{ step.rate ? "1 认识 · 2 模糊 · 3 不认识 · K 斩词 · Space 播音 · Esc 退出" : "Enter 继续 · Space 播音 · Esc 退出" }}</p>
      </div>

      <!-- 一组结束 / 全部完成 -->
      <div v-else-if="isEnd" class="vs-col end-col">
        <div class="end-head">
          <div class="end-ic"><Icon name="check" size="xl" /></div>
          <h2 class="serif">{{ step?.kind === "groupEnd" ? `第 ${s.groupNo} 组完成` : "本次学习完成" }}</h2>
          <p class="muted-2" title="首答正确率：每道题第一次就答对的比例，拼写靠提示改对不算首答正确">首答正确率 {{ accuracy }}% · 用时约 {{ fmtMinutes(minutes) }}<template v-if="s.checkedIn"> · <b class="checkin">今日已打卡，连续 {{ streak() }} 天</b></template></p>
        </div>
        <div v-if="step?.kind === 'groupEnd'" class="end-grid">
          <div v-for="r in groupRows" :key="r.id" class="end-w" :class="{ k: r.st?.killed, e: (r.st?.errors || 0) > 0, h: !r.st?.errors && (r.st?.spellMiss || r.st?.hinted) }">
            <b class="serif">{{ r.e?.headword }}</b><span>{{ wordResult(r.st) }}</span>
          </div>
        </div>
        <div class="row gap-2 end-act">
          <button class="btn lg" @click="router.push(back.to)">{{ back.text }}</button>
          <button v-if="step?.kind === 'groupEnd'" class="btn primary lg" @click="continueNext">{{ (quotaN != null ? quotaLeft > 0 : plan().newLeft > 0) || mode === "extra" ? "下一组" : "完成" }}<Icon name="chev-r" size="sm" /></button>
          <RouterLink v-else-if="plan().reviewLeft > 0" :to="{ path: '/vocab/study', query: { mode: 'review', t: Date.now() } }" class="btn primary lg">去复习 {{ plan().reviewLeft }} 词</RouterLink>
        </div>
      </div>
    </main>
  </div>
</template>

<style>
.vstudy { height: 100%; display: flex; flex-direction: column; background: var(--c-bg); }
.vs-bar { height: 58px; flex: none; display: grid; grid-template-columns: minmax(0, 1fr) minmax(160px, 520px) minmax(0, 1fr); align-items: center; gap: 20px; padding: 0 calc(16px + var(--lights-w)); border-bottom: 1px solid var(--c-divider); }
.vs-bar-l, .vs-bar-r { display: flex; align-items: center; gap: 10px; min-width: 0; }
.vs-bar-r { justify-content: flex-end; gap: 10px; }
.vs-bar-r .muted { font-size: var(--fs-12); }
.vs-save-ind { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; border: 1px solid transparent; font-size: var(--fs-11); line-height: 1; white-space: nowrap; background: var(--c-hover); color: var(--c-text-3); max-width: 210px; overflow: hidden; text-overflow: ellipsis; }
.vs-save-ind.saved { background: var(--c-correct-soft); color: var(--c-correct-text); }
.vs-save-ind.saving { background: var(--c-hover); color: var(--c-text-2); }
.vs-save-ind.offline { background: var(--c-warn-soft); color: var(--c-warn-text); border-color: color-mix(in srgb, var(--c-warn) 35%, transparent); cursor: pointer; }
.vs-save-ind.error { background: var(--c-wrong-soft); color: var(--c-wrong-text); border-color: color-mix(in srgb, var(--c-wrong) 35%, transparent); cursor: pointer; }
.vs-bar b { font-weight: 500; font-size: var(--fs-15); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vs-prog { width: 100%; }
.vs-prog .bar { height: 6px; }
.vs-main { flex: 1; overflow: auto; display: flex; justify-content: center; }
.vs-col { width: 680px; max-width: calc(100% - 48px); padding: 44px 0 60px; }
.q-col { display: flex; flex-direction: column; align-items: center; text-align: center; animation: vs-in var(--dur-slow) var(--ease); }
@keyframes vs-in { from { opacity: 0; transform: translateY(6px); } }
.q-type { display: flex; gap: 6px; margin-bottom: 26px; }
.q-pic { width: 160px; height: 160px; border-radius: 36px; background: var(--c-surface); border: 1px solid var(--c-border); box-shadow: var(--sh-2); display: grid; place-items: center; margin: -8px 0 24px; opacity: 0; transform: scale(.96); transition: opacity var(--dur-slow) var(--ease), transform var(--dur-slow) var(--ease); }
.q-pic.show { opacity: 1; transform: none; }
.q-pic img { width: 74%; height: 74%; object-fit: contain; }
.q-word { font-family: var(--font-display); font-weight: 500; font-size: 56px; line-height: 1.1; letter-spacing: -.01em; }
.q-pron { display: flex; align-items: center; gap: 6px; margin-top: 10px; color: var(--c-text-2); font-family: var(--font-read); font-size: 17px; }
.listen-btn { width: 112px; height: 112px; border-radius: 50%; border: 0; background: var(--c-primary-soft); color: var(--c-primary-text); display: grid; place-items: center; transition: transform var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease); }
.listen-btn:hover { background: var(--c-primary-soft-2); }
.listen-btn:hover { transform: scale(1.04); }
.listen-btn .ic { width: 40px; height: 40px; }
.q-hint { margin-top: 14px; color: var(--c-text-2); display: flex; align-items: center; gap: 6px; }
.q-reveal { margin-top: 8px; font-size: 26px; }
.q-zh { font-size: 26px; line-height: 1.5; font-weight: 500; max-width: 560px; }
.q-cloze { font-family: var(--font-read); font-size: 23px; line-height: 1.6; max-width: 620px; }
.q-cloze-zh { margin-top: 10px; color: var(--c-text-2); }
.blank-w { display: inline-block; min-width: 90px; border-bottom: 2px solid var(--c-text-3); margin: 0 4px; color: var(--c-text-3); }
.blank-w.ok { color: var(--c-correct-text); border-color: var(--c-correct); } .blank-w.bad { color: var(--c-wrong-text); border-color: var(--c-wrong); }
.opts4 { width: 100%; display: grid; grid-template-columns: 1fr; gap: 10px; margin-top: 38px; text-align: left; }
.opts4.words { grid-template-columns: 1fr 1fr; }
.opt4 { text-align: left; display: flex; align-items: center; gap: 14px; min-height: 58px; padding: 10px 18px; border-radius: 16px; border: 1.5px solid var(--c-border); background: var(--n-0); font-size: 17px; line-height: 1.5; transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease); cursor: default; }
.opts4.words .opt4 { font-family: var(--font-read); font-size: 20px; }
.opt4:hover:not(:disabled) { border-color: var(--n-300); transform: translateY(-1px); box-shadow: var(--sh-2); }
.opt4 .k { width: 26px; height: 26px; border-radius: 8px; background: var(--c-surface-3); display: grid; place-items: center; font-family: var(--font-ui); font-size: 13px; color: var(--c-text-2); flex: none; transition: background var(--dur-fast), color var(--dur-fast); }
.opt4 .t { flex: 1; }
.opt4 .mk { flex: none; }
.opt4.ok { border-color: var(--c-correct); background: var(--c-correct-soft); color: var(--c-correct-text); }
.opt4.ok .k { background: var(--c-correct-text); color: var(--c-surface); }
.opt4.bad { border-color: var(--c-wrong); background: var(--c-wrong-soft); color: var(--c-wrong-text); animation: shake .32s; }
.opt4.bad .k { background: var(--c-wrong-text); color: var(--c-surface); }
.opt4.dim { opacity: .55; }
.opt4:disabled { cursor: default; }
@keyframes shake { 25% { transform: translateX(-5px); } 75% { transform: translateX(5px); } }
.q-next { margin-top: 22px; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.ans-w { font-size: 22px; color: var(--c-text); }
.kb-hint { margin-top: 28px; font-size: var(--fs-12); letter-spacing: .02em; }
.spell { width: 100%; max-width: 520px; margin-top: 28px; }
.spell.shake { animation: shake .32s; }
.spell-slots { display: flex; justify-content: center; gap: 6px; flex-wrap: wrap; margin-bottom: 18px; }
.spell-slots span { width: 30px; height: 40px; border-bottom: 2px solid var(--n-300); font-family: var(--font-read); font-size: 26px; display: grid; place-items: center; }
.spell-slots span.filled { border-color: var(--c-text-2); }
.spell-slots span.hint { color: var(--c-primary-text); border-color: var(--c-primary); }
.spell-slots span.sp { border: 0; width: 14px; }
.spell-input { width: 100%; height: 48px; border-radius: 14px; border: 1.5px solid var(--c-border-strong); background: var(--n-0); font-family: var(--font-read); font-size: 22px; text-align: center; outline: none; user-select: text; cursor: text; transition: border-color var(--dur-fast), box-shadow var(--dur-fast); }
.spell-input:focus-visible { outline: none; }
.spell-input:focus { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); }
.spell-act { margin-top: 12px; font-size: var(--fs-12); }
.spell-act .muted { color: var(--c-text-3); }
.card-col { padding-top: 28px; }
.vs-card { padding: 26px 30px; }
.rate-bar { position: sticky; bottom: 0; display: flex; gap: 10px; justify-content: center; align-items: center; padding: 22px 0 14px; background: linear-gradient(color-mix(in srgb, var(--c-bg) 0%, transparent), var(--c-bg) 36%); }
.rate-sep { width: 1px; height: 32px; background: var(--c-divider); margin: 0 4px; }
.rate-bar .rate { min-width: 120px; height: 62px; border-radius: 16px; border: 1.5px solid var(--c-border); background: var(--n-0); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; box-shadow: var(--sh-2); touch-action: manipulation; transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease); }
.rate-bar .rate b { font-size: 16px; font-weight: 600; line-height: 1.2; }
.rate-bar .rate span { font-size: 11px; color: var(--c-text-3); }
.rate-bar .rate .kbd { line-height: 14px; }
.rate-bar .rate:hover { transform: translateY(-1px); }
.rate-bar .rate.r3:hover { border-color: var(--c-correct); background: var(--c-correct-soft); color: var(--c-correct-text); }
.rate-bar .rate.r2:hover { border-color: var(--c-warn); background: var(--c-warn-soft); color: var(--c-warn-text); }
.rate-bar .rate.r1:hover { border-color: var(--c-wrong); background: var(--c-wrong-soft); color: var(--c-wrong-text); }
.rate-bar .rate.kill { min-width: 92px; border-color: transparent; background: var(--c-primary-soft); color: var(--c-primary-text); box-shadow: none; }
.rate-bar .rate.kill:hover { background: var(--c-primary-soft-2); }
.rate-bar .rate.kill span { color: var(--c-primary-text); opacity: .8; }
.vs-kill-sub { display: inline-flex; align-items: center; gap: 4px; }
.vs-card-kb { text-align: center; font-size: var(--fs-12); margin-top: 2px; letter-spacing: .02em; }
.end-col { text-align: center; }
.end-head { display: flex; flex-direction: column; align-items: center; gap: 8px; margin-bottom: 26px; }
.end-ic { width: 64px; height: 64px; border-radius: 50%; background: var(--c-correct-soft); color: var(--c-correct); display: grid; place-items: center; }
.end-head h2 { font-size: 30px; font-weight: 500; }
.checkin { color: var(--c-primary-text); font-weight: 600; }
.end-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; text-align: left; }
.end-w { padding: 10px 14px; border-radius: 12px; background: var(--c-surface); border: 1px solid var(--c-border); display: flex; flex-direction: column; gap: 2px; }
.end-w b { font-size: 18px; font-weight: 500; }
.end-w span { font-size: var(--fs-12); color: var(--c-correct-text); }
.end-w.e span { color: var(--c-wrong-text); } .end-w.k span { color: var(--c-primary-text); } .end-w.h span { color: var(--c-warn-text); }
.end-act { justify-content: center; margin-top: 28px; }
/* 手机竖屏（≤720px）：顶栏两行（退出 + 计数 / 进度条），评分按钮 2×2 */
@media (max-width: 720px) {
  .vs-bar { height: auto; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "l r" "p p"; gap: 6px 10px; padding: 6px 10px 8px; }
  .vs-bar-l { grid-area: l; } .vs-bar-r { grid-area: r; gap: 8px; } .vs-prog { grid-area: p; }
  .vs-bar-r .muted { white-space: nowrap; }
  .vs-col { max-width: calc(100% - 28px); padding: 20px 0 40px; }
  .q-type { margin-bottom: 16px; flex-wrap: wrap; justify-content: center; }
  .q-pic { width: 120px; height: 120px; border-radius: 28px; }
  .q-word { font-size: 42px; overflow-wrap: anywhere; }
  .listen-btn { width: 96px; height: 96px; }
  .q-zh, .q-reveal { font-size: 22px; }
  .q-cloze { font-size: 19px; }
  .opts4 { margin-top: 24px; }
  .opts4.words { grid-template-columns: minmax(0, 1fr); }
  .opt4 { min-height: 52px; padding: 8px 14px; }
  .kb-hint, .vs-card-kb { display: none; }
  .vs-save-ind { max-width: 130px; }
  .card-col { padding-top: 14px; }
  .vs-card { padding: 18px 16px; }
  .rate-bar { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 14px 0 calc(10px + env(safe-area-inset-bottom)); }
  .rate-sep { display: none; }
  .rate-bar .rate, .rate-bar .rate.kill { min-width: 0; width: 100%; height: 56px; }
}
</style>
