<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api, mediaUrl } from "@/lib/api";
import { parseArticle } from "@/lib/article";
import { clock } from "@/lib/format";
import { clearDraft, readDraft, writeDraft, type TimerState } from "@/lib/drafts";
import { findUnit, loadLibrary } from "@/lib/library";
import { prefs, TEXT_SCALES } from "@/lib/prefs";
import { toast } from "@/lib/overlay";
import { htmlText } from "@/lib/html";
import type { Annotation, Article, Exam, Group } from "@/lib/types";
import { CTX, navItems, qNums, reusable, type ExamCtx } from "@/exam/ctx";
import QuestionGroup from "@/exam/QuestionGroup.vue";
import Passage from "@/exam/Passage.vue";
import TimerSetup from "@/exam/TimerSetup.vue";
import LookupPop from "@/vocab/LookupPop.vue";
import { applyMarks, currentSelection, newAnnoId, type SelInfo } from "@/exam/annotate";
import { createPlayer, type Clip } from "@/exam/audio";
import { focusIn, reveal } from "@/lib/scroll";

const route = useRoute();
const router = useRouter();
const compId = route.query.composition ? String(route.query.composition) : "";
const unitId = compId ? `composition-${compId}` : String(route.params.unitId);

const s = reactive({
  loading: true, error: "", exam: null as Exam | null, articles: [] as (Article | null)[],
  partIdx: 0, title: "", annotations: [] as Annotation[], timer: null as TimerState | null,
  setup: false, timeUp: false, submitAsk: false, exitAsk: false, submitting: false, allPlayed: false,
  notesOpen: false, noteFocus: "" as string, split: 0.5, now: Date.now(), flash: false, scaleMenu: false, moreMenu: false,
  sel: null as null | { x: number; y: number; info: SelInfo }, clearPop: null as null | { x: number; y: number; id: string },
  lookup: null as null | { word: string; x: number; y: number }
});
const ctx = reactive<ExamCtx>({
  mode: "exam", channel: "reading", answers: {}, bookmarks: {}, current: null, picked: null, locked: false, results: {}, showAnswers: false,
  setAnswer(q, v) { ctx.answers[q] = v; },
  toggleBookmark(key) { if (ctx.bookmarks[key]) delete ctx.bookmarks[key]; else ctx.bookmarks[key] = true; },
  setCurrent(q, o) { ctx.current = q; if (o?.scroll) scrollToQ(q); },
  dropOption(group, toQ, optionNum, fromQ) {
    const prev = ctx.answers[toQ] || "";
    if (fromQ && fromQ !== toQ) { ctx.answers[toQ] = optionNum; ctx.answers[fromQ] = prev; } // 空位之间拖动 = 交换
    else {
      if (!reusable(group)) for (const n of qNums(group)) if (n !== toQ && ctx.answers[n] === optionNum) ctx.answers[n] = ""; // 不可重复：从别处移过来
      ctx.answers[toQ] = optionNum;
    }
    ctx.current = toQ;
  },
  clearSlot(q) { ctx.answers[q] = ""; },
  isProjected(g: Group) {
    if (g.type !== "matching" || g.questionSubtype !== "reading_heading") return false;
    const pi = s.exam?.parts.findIndex((p) => p.groups.includes(g)) ?? -1;
    const art = s.articles[pi];
    return !!art && g.questions.every((q) => { const i = Number(q.headingParagraphIndex); return i >= 1 && i <= art.paragraphs.length; });
  },
  partOf(g: Group) { return s.exam?.parts.find((p) => p.groups.includes(g)); }
});
provide(CTX, ctx);

const listening = computed(() => ctx.channel === "listening");
const parts = computed(() => s.exam?.parts || []);
const part = computed(() => parts.value[s.partIdx]);
const article = computed(() => s.articles[s.partIdx] || null);
const items = computed(() => parts.value.map((p, pi) => p.groups.flatMap((g) => navItems(g).map((it) => ({ ...it, pi, group: g })))));
const flat = computed(() => items.value.flat());
const answered = (it: { nums: string[] }) => it.nums.every((n) => String(ctx.answers[n] ?? "").trim());
// 按题号计数（多选题“24–25”算 2 题），和题目总数一致
const qTotal = computed(() => flat.value.reduce((a, it) => a + it.nums.length, 0));
const answeredCount = computed(() => flat.value.reduce((a, it) => a + it.nums.filter((n) => String(ctx.answers[n] ?? "").trim()).length, 0));
const flagCount = computed(() => flat.value.filter((it) => ctx.bookmarks[it.key]).length);
const curItem = computed(() => flat.value.find((it) => it.nums.includes(ctx.current || "")) || null);
const noteCount = computed(() => s.annotations.filter((a) => a.type === "note").length);
const albumId = computed(() => String(route.query.albumId || findUnit(unitId)?.albumId || ""));

// ---------------------------------------------------------------- 载入
onMounted(async () => {
  window.addEventListener("keydown", onKey);
  document.addEventListener("mousedown", onDocDown);
  try {
    loadLibrary().catch(() => null);
    const ex = await api.get<Exam>(compId ? `/practice/v1/mixed-practice/compositions/${compId}/exam` : `/practice/v1/units/${unitId}/exam`);
    if (!ex?.parts?.length) throw new Error("题目数据还没有准备好");
    s.exam = ex; ctx.channel = ex.channel === "listening" || ex.channel === "1" ? "listening" : "reading";
    s.articles = ex.parts.map(parseArticle);
    s.title = String(ex.title || findUnit(unitId)?.title || ex.parts[0]?.title || "").trim();
    if (route.query.fresh) clearDraft(unitId);
    const d = readDraft(unitId);
    if (d) {
      Object.assign(ctx.answers, d.answers || {}); Object.assign(ctx.bookmarks, d.bookmarks || {});
      s.annotations = d.annotations || []; s.partIdx = Math.min(d.partIdx || 0, ex.parts.length - 1); ctx.current = d.currentQ; s.split = d.split || 0.5;
      if (d.timer) {
        // 离开期间不计时：把这段时间算作暂停
        const t = { ...d.timer };
        if (t.pausedAt == null) t.pausedMs += Math.max(0, Date.now() - (d.savedAt || Date.now()));
        else { t.pausedMs += Date.now() - t.pausedAt; t.pausedAt = null; }
        s.timer = t;
        toast(`已恢复上次的作答（${Object.values(ctx.answers).filter((v) => String(v).trim()).length} 题）`, "ok");
        if (listening.value) preparePlayer(t.mode === "auto_audio");
      }
    }
    if (!s.timer) s.setup = true;
    if (!ctx.current) ctx.current = flat.value[0]?.nums[0] || null;
    // 专项练习/错题定位：?questionId= 或 ?q=题号 → 切到对应 Part 并定位
    const want = route.query.questionId ? String(route.query.questionId) : "", wantQ = route.query.q ? String(route.query.q) : "";
    if (want || wantQ) ex.parts.forEach((p, pi) => p.groups.forEach((g) => g.questions.forEach((q) => {
      if ((want && String(q.id) === want) || (!want && String(q.qNumber) === wantQ)) { s.partIdx = pi; ctx.current = String(q.qNumber); focusQ = String(q.qNumber); }
    })));
  } catch (e: any) {
    s.error = e?.message || "题目加载失败";
  } finally { s.loading = false; }
  await nextTick(); paintMarks();
  if (focusQ && !s.setup) { scrollToQ(focusQ, true); toast(`已定位到第 ${focusQ} 题`, "ok"); focusQ = ""; }
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDocDown);
  clearInterval(tick); player?.destroy(); saveNow();
});

// ---------------------------------------------------------------- 自动保存
let saveT = 0;
let done = false; // 已交卷/已放弃：不再写回草稿
function saveNow() {
  if (!s.exam || done) return;
  writeDraft({ v: 1, unitId, channel: ctx.channel, title: s.title, answers: { ...ctx.answers }, bookmarks: { ...ctx.bookmarks }, annotations: s.annotations,
    partIdx: s.partIdx, currentQ: ctx.current, timer: s.timer, savedAt: Date.now(), split: s.split });
}
watch(() => [ctx.answers, ctx.bookmarks, s.annotations, s.partIdx, ctx.current, s.timer, s.split], () => {
  if (!s.exam || done) return; clearTimeout(saveT); saveT = window.setTimeout(saveNow, 400);
}, { deep: true });

// ---------------------------------------------------------------- 计时
const defaultMinutes = computed(() => (parts.value.length > 1 ? 60 : 20));
let tick = 0;
function startTimer(mode: TimerState["mode"], minutes: number) {
  s.timer = { mode, durationMin: minutes, startedAt: Date.now(), pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false };
  s.setup = false;
  if (listening.value) { preparePlayer(mode === "auto_audio"); if (mode === "auto_audio") player!.load(0, true); }
}
const elapsed = computed(() => { const t = s.timer; if (!t) return 0; const pausedNow = t.pausedAt ? s.now - t.pausedAt : 0; return Math.max(0, (s.now - t.startedAt - t.pausedMs - pausedNow) / 1000); });
const remaining = computed(() => (s.timer?.mode === "timed" ? s.timer.durationMin * 60 - elapsed.value : null));
const paused = computed(() => !!s.timer?.pausedAt);
watch(paused, (p) => { ctx.locked = p; });
let lastRemain: number | null = null;
tick = window.setInterval(() => {
  s.now = Date.now();
  const r = remaining.value;
  if (r != null && !paused.value) {
    for (const m of [30, 15, 5, 1]) if (lastRemain != null && lastRemain > m * 60 && r <= m * 60) { s.flash = true; setTimeout(() => (s.flash = false), 10000); toast(`还剩 ${m} 分钟`); }
    if (lastRemain != null && lastRemain > 0 && r <= 0 && !s.timer!.overtime) s.timeUp = true;
    lastRemain = r;
  }
}, 1000);
const pauseBtn = ref<HTMLButtonElement | null>(null);
function pause() {
  if (!s.timer || s.timer.pausedAt) return;
  s.timer.pausedAt = Date.now(); s.timer.pauseCount++;
  player?.pause(); window.getSelection()?.removeAllRanges(); s.sel = null;
  // 锁屏期间只能操作锁屏控件：关掉已开的菜单/弹窗，焦点移到“点击继续”
  s.submitAsk = false; s.exitAsk = false; s.scaleMenu = false; s.moreMenu = false; s.notesOpen = false; s.clearPop = null; s.lookup = null;
  (document.activeElement as HTMLElement | null)?.blur?.();
  nextTick(() => pauseBtn.value?.focus());
}
function resume() {
  if (!s.timer?.pausedAt) return;
  s.timer.pausedMs += Date.now() - s.timer.pausedAt; s.timer.pausedAt = null;
  if (player && player.st.auto && player.st.idx >= 0) player.play();
}
const canReopenSetup = computed(() => s.timer?.mode === "untimed" && answeredCount.value === 0);

// ---------------------------------------------------------------- 听力播放
let player: ReturnType<typeof createPlayer> | null = null;
const playerReady = ref(0);
const pst = computed(() => (playerReady.value, player?.st));
const guidance = ref<{ intro?: string; outro?: string; endcheck: Record<number, string> }>({ endcheck: {} });
const audioParts = computed(() => parts.value.map((p, i) => ({ i, url: mediaUrl(p.audioUrl) })).filter((x) => x.url));
const autoAvailable = computed(() => audioParts.value.length > 0 && audioParts.value.length === parts.value.length);
const autoReason = computed(() => (audioParts.value.length ? "有的 Part 没有音频，不能自动连续播放" : "这一套题的录音不在题包里"));
async function loadGuidance() {
  try {
    const g = await api.get<{ clips?: { slotType: string; slotKey?: string; partNumber?: number; audioUrl: string; enabled?: boolean }[] } | null>("/practice/v1/listening/guidance-audios");
    for (const c of g?.clips || []) {
      if (c.enabled === false) continue;
      if (c.slotType === "unit_intro") guidance.value.intro = mediaUrl(c.audioUrl) || undefined;
      else if (c.slotType === "unit_outro") guidance.value.outro = mediaUrl(c.audioUrl) || undefined;
      else if (c.slotType === "part_end_check" && c.partNumber) guidance.value.endcheck[c.partNumber] = mediaUrl(c.audioUrl) || "";
    }
  } catch { /* 没有引导音频就不用 */ }
}
function preparePlayer(auto: boolean) {
  if (player) player.destroy();
  player = createPlayer({
    onClip: (c) => { if (c.partIdx >= 0 && c.partIdx !== s.partIdx && player?.st.auto) switchPart(c.partIdx, true); },
    onAllDone: () => { s.allPlayed = true; },
    onError: (c) => { if (player?.st.auto) toast(`${c.label}播放失败，自动播放已停止。`, "error", { action: { label: "重新开始播放", run: () => player?.restart() } }); }
  });
  const plan: Clip[] = [];
  const mixed = parts.value.length === 4;
  if (auto && mixed && guidance.value.intro) plan.push({ url: guidance.value.intro, partIdx: 0, kind: "intro", label: "开场引导音频" });
  parts.value.forEach((p, i) => {
    const u = mediaUrl(p.audioUrl); if (!u) return;
    plan.push({ url: u, partIdx: i, kind: "main", label: `${p.label || p.partNum || `Part ${i + 1}`} 录音` });
    const n = Number(String(p.partNum || "").replace(/\D/g, "")) || i + 1;
    if (auto && p.partEndCheckAudioEnabled && guidance.value.endcheck[n]) plan.push({ url: guidance.value.endcheck[n], partIdx: i, kind: "endcheck", label: `${p.label} 检查提示音` });
  });
  if (auto && mixed && guidance.value.outro) plan.push({ url: guidance.value.outro, partIdx: parts.value.length - 1, kind: "outro", label: "结束引导音频" });
  player.setPlan(plan, auto);
  if (!auto) { const i = plan.findIndex((c) => c.partIdx === s.partIdx); if (i >= 0) player.load(i); }
  playerReady.value++;
  try { if (localStorage.getItem("trainer.debug") === "1") (window as any).__trainerPlayer = player; } catch { /* 验收用调试钩子 */ }
}
watch(() => s.exam, (e) => { if (e && listening.value) loadGuidance(); });
function playToggle() { if (!player || ctx.locked) return; if (player.st.auto) { if (!player.st.playing && player.st.idx < 0) player.load(0, true); else if (!player.st.playing) player.play(); return; } player.toggle(); }
function scrub(e: PointerEvent) {
  if (!player || player.st.auto || !player.st.duration) return;
  const bar = e.currentTarget as HTMLElement; const r = bar.getBoundingClientRect();
  const set = (x: number) => player!.seek(((x - r.left) / r.width) * player!.st.duration);
  set(e.clientX);
  const mv = (ev: PointerEvent) => set(ev.clientX);
  const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
const rates = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];

// ---------------------------------------------------------------- Part 与题号
function switchPart(i: number, fromPlayer = false) {
  if (i === s.partIdx || i < 0 || i >= parts.value.length) return;
  s.partIdx = i; s.sel = null;
  // 当前题不在新 Part 里：改为新 Part 的第一题，题号条和上一题/下一题从这里继续
  if (curItem.value?.pi !== i && items.value[i]?.length) ctx.current = items.value[i][0].nums[0];
  if (player && !player.st.auto && !fromPlayer) { const ci = player.st.plan.findIndex((c) => c.partIdx === i); if (ci >= 0) { player.pause(); player.load(ci); } }
  nextTick(() => { paintMarks(); document.querySelector(".questions")?.scrollTo({ top: 0 }); document.querySelector(".passage")?.scrollTo({ top: 0 }); });
}
function goItem(it: { nums: string[]; pi: number }) {
  if (player?.st.auto && it.pi !== s.partIdx) { /* 自动播放时可以浏览其他 Part 的题 */ }
  switchPart(it.pi);
  ctx.current = it.nums[0];
  nextTick(() => scrollToQ(it.nums[0], true));
}
let focusQ = "";
watch(() => s.setup, (v) => { if (!v && focusQ) nextTick(() => { scrollToQ(focusQ, true); toast(`已定位到第 ${focusQ} 题`, "ok"); focusQ = ""; }); });
function scrollToQ(q: string, focus = false) {
  const el = document.getElementById(`q-${q}`);
  if (!el) return;
  reveal(el, { block: "center", behavior: "smooth" });
  el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse");
  if (focus) { const inp = el.querySelector("input"); (inp as HTMLInputElement | null)?.focus({ preventScroll: true }); }
}
function step(d: number) {
  const i = curItem.value ? flat.value.indexOf(curItem.value) : -1;
  const n = flat.value[Math.max(0, Math.min(flat.value.length - 1, i + d))];
  if (n) goItem(n);
}

// ---------------------------------------------------------------- 分栏
const bodyEl = ref<HTMLElement | null>(null);
const splitDisabled = ref(false);
function splitDown(e: PointerEvent) {
  const box = bodyEl.value!.getBoundingClientRect();
  if (box.width < 280 + 400 + 9) return;
  e.preventDefault(); document.body.classList.add("col-resizing");
  const mv = (ev: PointerEvent) => { const x = Math.min(Math.max(ev.clientX - box.left, 280), box.width - 400 - 9); s.split = x / box.width; };
  const up = () => { document.body.classList.remove("col-resizing"); window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
}
function measure() { const w = bodyEl.value?.getBoundingClientRect().width || 9999; splitDisabled.value = w < 689; }
onMounted(() => { window.addEventListener("resize", measure); setTimeout(measure, 50); });
onBeforeUnmount(() => window.removeEventListener("resize", measure));
const leftStyle = computed(() => {
  const w = bodyEl.value?.getBoundingClientRect().width || 1200;
  const left = Math.min(Math.max(s.split * w, 280), Math.max(280, w - 409));
  return { flex: `0 0 ${left}px` };
});

// ---------------------------------------------------------------- 高亮与笔记
function paintMarks() {
  document.querySelectorAll<HTMLElement>(".exam [data-anno-root]").forEach((root) => {
    applyMarks(root, s.annotations.filter((a) => a.rangeInfo.rootScope === root.dataset.annoRoot));
  });
}
watch(() => s.annotations.map((a) => a.id + a.type).join(), () => nextTick(paintMarks));
function onMouseUp(e: MouseEvent) {
  if (ctx.locked || e.button !== 0) return;
  setTimeout(() => {
    const info = currentSelection();
    if (info) s.sel = { x: info.rect.left + info.rect.width / 2, y: info.rect.top, info };
  }, 0);
}
function onContext(e: MouseEvent) {
  const info = currentSelection();
  if (!info || ctx.locked) return;
  e.preventDefault();
  s.sel = { x: e.clientX, y: e.clientY - 8, info };
}
function addAnno(type: "highlight" | "note") {
  const i = s.sel?.info; if (!i || !part.value) return;
  const an: Annotation = { type, id: newAnnoId(), partId: part.value.id, noteContent: "", createdAt: new Date().toISOString(),
    rangeInfo: { start: i.start, end: i.end, text: i.text, area: i.area, rootScope: i.scope } };
  s.annotations.push(an);
  window.getSelection()?.removeAllRanges(); s.sel = null;
  if (type === "note") { s.notesOpen = true; s.noteFocus = an.id; nextTick(() => focusNote(an.id)); }
}
function onBodyClick(e: MouseEvent) {
  const m = (e.target as HTMLElement).closest("mark.anno") as HTMLElement | null;
  if (!m || window.getSelection()?.toString()) return;
  const an = s.annotations.find((a) => a.id === m.dataset.anno);
  if (!an) return;
  if (an.type === "note") { s.notesOpen = true; s.noteFocus = an.id; nextTick(() => focusNote(an.id)); }
  else s.clearPop = { x: e.clientX, y: e.clientY, id: an.id };
}
function removeAnno(id: string) { s.annotations = s.annotations.filter((a) => a.id !== id); s.clearPop = null; }
function focusNote(id: string) { const el = document.getElementById(`note-${id}`); reveal(el, { block: "nearest", margin: 8 }); focusIn(el?.querySelector("textarea"), { reveal: false }); }
function onDocDown(e: MouseEvent) {
  const t = e.target as HTMLElement;
  if (!t.closest(".selmenu")) s.sel = null;
  if (!t.closest(".clearpop")) s.clearPop = null;
  if (!t.closest(".scale-wrap")) s.scaleMenu = false;
  if (!t.closest(".more-wrap")) s.moreMenu = false;
}
const partLabel = (pid: string) => { const i = parts.value.findIndex((p) => p.id === pid); return parts.value[i]?.label || parts.value[i]?.partNum || `Part ${i + 1}`; };

// ---------------------------------------------------------------- 键盘
function onKey(e: KeyboardEvent) {
  const inField = (e.target as HTMLElement)?.closest?.("input, textarea, [contenteditable]");
  if (e.key === "Escape") { s.sel = null; s.clearPop = null; ctx.picked = null; s.scaleMenu = false; }
  if (inField || e.metaKey || e.ctrlKey || e.altKey || ctx.locked || s.setup) return;
  if (e.key.toLowerCase() === "r" && curItem.value) { e.preventDefault(); ctx.toggleBookmark(curItem.value.key); }
}

// ---------------------------------------------------------------- 交卷
function buildPayload() {
  const t = s.timer;
  return {
    unitId, channel: ctx.channel,
    timer: t ? { mode: t.mode, startedAt: new Date(t.startedAt).toISOString(), startedAtAdjusted: false, ...(t.mode === "timed" ? { durationMinutes: t.durationMin } : {}) } : null,
    pauseCount: t?.pauseCount ?? 0, pausedSeconds: t ? Math.round(t.pausedMs / 1000) : 0,
    parts: parts.value.map((p) => ({
      id: p.id,
      groups: p.groups.map((g) => {
        const nums = qNums(g);
        const mkey = g.type === "multiple-choice" && nums.length > 1 ? `${nums[0]}-${nums[nums.length - 1]}` : null;
        const qs = g.questions?.length ? g.questions.map((q) => ({ id: q.id, qNumber: String(q.qNumber) })) : nums.map((n, i) => ({ id: g.questionIds?.[i] || "", qNumber: n }));
        return { id: g.id, type: g.type, questions: qs.map((q) => ({ ...q, userAnswer: String(ctx.answers[q.qNumber] ?? "").trim(), bookmarked: !!(ctx.bookmarks[q.qNumber] || (mkey && ctx.bookmarks[mkey])) })) };
      })
    })),
    annotationSnapshot: { annotations: s.annotations.map((a) => ({ type: a.type, id: a.id, partId: a.partId, noteContent: a.noteContent || "", rangeInfo: a.rangeInfo })) }
  };
}
function askSubmit() { if (paused.value || s.submitting) return; s.submitAsk = true; }
async function submit() {
  if (s.submitting || paused.value) return;
  s.submitting = true; s.submitAsk = false; s.timeUp = false; s.allPlayed = false;
  saveNow();
  try {
    const r = compId
      ? await api.post<{ resultId: string; status: string }>(`/practice/v1/mixed-practice/compositions/${compId}/attempts`, { ...buildPayload(), compositionId: compId }, 30000)
      : await api.post<{ resultId: string }>("/practice/v1/attempts", buildPayload(), 30000);
    if (!r?.resultId) throw new Error("没有拿到结果编号");
    done = true; clearDraft(unitId); player?.destroy();
    router.replace({ name: "review", params: { resultId: r.resultId }, query: { fresh: "1", albumId: albumId.value, ...(compId ? { composition: compId } : {}), ...(route.query.from ? { from: String(route.query.from) } : {}) } });
  } catch (e: any) {
    s.submitting = false;
    toast(`提交没有成功：${e?.message || e}。答案都还在，可以再试一次。`, "error", { ms: 8000, action: { label: "重新提交", run: submit } });
  }
}
function exit(discard: boolean) {
  if (discard) { done = true; clearDraft(unitId); } else saveNow();
  player?.destroy();
  if (route.query.from === "today" || route.query.from === "diagnosis") router.push(`/${route.query.from}`);
  else router.push({ name: "library", query: albumId.value ? { albumId: albumId.value } : {} });
}
const unanswered = computed(() => qTotal.value - answeredCount.value);
const subtitle = computed(() => (compId ? `组卷练习 · ${parts.value.length} 篇` : `${s.title} · 单篇练习`));
const timerText = computed(() => {
  const t = s.timer; if (!t) return "";
  if (t.mode === "timed") { const r = remaining.value!; return r >= 0 ? clock(r) : `+${clock(-r)}`; }
  return clock(elapsed.value);
});
const overtime = computed(() => (remaining.value ?? 1) < 0);
const partDesc = computed(() => htmlText(part.value?.partDescription || part.value?.description || ""));
</script>

<template>
  <div class="exam" :class="[ctx.channel, { locked: ctx.locked }]">
    <!-- 顶栏 -->
    <header class="exam-bar drag" :inert="paused">
      <div class="who">
        <b>{{ listening ? "Listening" : "Reading" }}</b>
        <span class="ellipsis">{{ subtitle }}</span>
      </div>
      <div class="center">
        <template v-if="!listening && s.timer">
          <div class="timer" :class="{ flash: s.flash, over: overtime, untimed: s.timer.mode === 'untimed' }">
            <Icon name="clock" size="sm" />
            <b class="num">{{ timerText }}</b>
            <span class="tl-label">{{ s.timer.mode === "untimed" ? "不计时 · 已用" : overtime ? "超时" : "剩余" }}</span>
            <button class="pause" title="暂停" @click="pause"><Icon name="pause" size="xs" /></button>
          </div>
          <button v-if="canReopenSetup" class="btn ghost sm" @click="s.setup = true">计时器</button>
        </template>
        <template v-if="listening && pst">
          <div :key="playerReady" class="player" :class="{ auto: pst.auto }">
            <button class="pp" :aria-label="pst.playing ? '暂停' : '播放'" :disabled="pst.auto && pst.playing" @click="playToggle"><Icon :name="pst.playing ? 'pause' : 'play'" size="sm" /></button>
            <span class="num pt">{{ clock(pst.time) }}</span>
            <div class="scrub" :class="{ off: pst.auto }" @pointerdown="scrub"><i :style="{ width: (pst.duration ? (pst.time / pst.duration) * 100 : 0) + '%' }" /></div>
            <span class="num pt muted">{{ clock(pst.duration) }}</span>
            <select class="rate" :value="pst.rate" aria-label="倍速" @change="player!.setRate(Number(($event.target as HTMLSelectElement).value))">
              <option v-for="r in rates" :key="r" :value="r">{{ r.toFixed(1) }}x</option>
            </select>
          </div>
        </template>
      </div>
      <div class="right">
        <template v-if="listening && s.timer">
          <span class="mode-label"><i class="dot" />{{ s.timer.mode === "auto_audio" ? "自动播放" : "手动播放" }}</span>
          <button v-if="s.timer.mode === 'auto_audio'" class="bar-btn" title="暂停（页面会锁定）" @click="pause"><Icon name="pause" size="sm" />暂停</button>
        </template>
        <div class="scale-wrap">
          <button class="bar-btn" :class="{ on: s.scaleMenu }" title="字号" @click="s.scaleMenu = !s.scaleMenu"><Icon name="aa" />字号</button>
          <Transition name="pop">
            <div v-if="s.scaleMenu" class="pop menu right-menu">
              <button v-for="t in TEXT_SCALES" :key="t.key" class="menu-item" :class="{ on: prefs.textScale === t.key }" @click="prefs.textScale = t.key; s.scaleMenu = false">{{ t.label }}<Icon name="check" size="sm" class="check" /></button>
            </div>
          </Transition>
        </div>
        <button class="bar-btn" :class="{ on: s.notesOpen }" @click="s.notesOpen = !s.notesOpen"><Icon name="note" />笔记<span v-if="noteCount" class="count num">{{ noteCount }}</span></button>
        <div class="more-wrap">
          <button class="bar-btn icon" aria-label="更多" @click="s.moreMenu = !s.moreMenu"><Icon name="more" /></button>
          <Transition name="pop">
            <div v-if="s.moreMenu" class="pop menu right-menu">
              <button class="menu-item" @click="s.moreMenu = false; s.exitAsk = true"><Icon name="arrow-l" size="sm" />退出练习…</button>
            </div>
          </Transition>
        </div>
      </div>
    </header>

    <!-- Part 说明 -->
    <div v-if="part" class="part-band" :inert="paused">
      <b>{{ part.label || part.partNum || "Part 1" }}</b>
      <span class="grow ellipsis">{{ partDesc }}</span>
      <div v-if="parts.length > 1" class="seg sm">
        <button v-for="(p, i) in parts" :key="p.id" :class="{ on: i === s.partIdx }" @click="switchPart(i)">{{ p.label || p.partNum || `Part ${i + 1}` }}</button>
      </div>
    </div>

    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 40%; height: 28px" /><div class="skel" style="width: 80%; height: 14px" /><div class="skel" style="width: 76%; height: 14px" /><div class="skel" style="width: 70%; height: 14px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="这一篇暂时打不开" :body="`${s.error}。请返回题库换一篇，或检查题包是否完整。`">
      <button class="btn primary" @click="exit(false)">返回题库</button>
    </EmptyState>

    <!-- 阅读：左原文 / 右题目 -->
    <div v-else-if="!listening && part" ref="bodyEl" :inert="paused" class="exam-body" @mouseup="onMouseUp" @contextmenu="onContext" @click="onBodyClick">
      <div class="passage selectable" :style="leftStyle">
        <Passage :key="part.id" :part="part" :article="article" />
      </div>
      <div class="splitter" :class="{ off: splitDisabled }" title="拖动调整宽度，双击复位" @pointerdown="splitDown" @dblclick="s.split = 0.5" />
      <div class="questions selectable">
        <QuestionGroup v-for="g in part.groups" :key="g.id" :group="g" :part="part" />
      </div>
      <aside v-if="s.notesOpen" class="notes-drawer">
        <header><b class="serif">笔记</b><span class="muted num">{{ noteCount }}</span><span class="grow" /><button class="btn ghost sm icon" aria-label="关闭" @click="s.notesOpen = false"><Icon name="x" /></button></header>
        <div class="notes-list">
          <p v-if="!noteCount" class="notes-empty">选中原文或题目里的文字，点“笔记”就能记下想法。</p>
          <div v-for="a in s.annotations.filter((x) => x.type === 'note')" :id="`note-${a.id}`" :key="a.id" class="note-item" :class="{ focus: s.noteFocus === a.id }">
            <div class="row gap-2"><span class="tag note">{{ partLabel(a.partId) }}</span><span class="grow" /><button class="btn ghost sm" @click="removeAnno(a.id)"><Icon name="trash" size="sm" />删除</button></div>
            <p class="quote">{{ a.rangeInfo.text }}</p>
            <textarea v-model="a.noteContent" class="textarea" rows="3" placeholder="记录想法…" @focus="s.noteFocus = a.id" />
          </div>
        </div>
      </aside>
    </div>

    <!-- 听力：单栏 -->
    <div v-else-if="part" ref="bodyEl" :inert="paused" class="listen-body" @mouseup="onMouseUp" @contextmenu="onContext" @click="onBodyClick">
      <div class="listen-col selectable">
        <QuestionGroup v-for="g in part.groups" :key="g.id" :group="g" :part="part" />
      </div>
      <aside v-if="s.notesOpen" class="notes-drawer">
        <header><b class="serif">笔记</b><span class="muted num">{{ noteCount }}</span><span class="grow" /><button class="btn ghost sm icon" aria-label="关闭" @click="s.notesOpen = false"><Icon name="x" /></button></header>
        <div class="notes-list">
          <p v-if="!noteCount" class="notes-empty">选中题目里的文字，点“笔记”就能记下想法。</p>
          <div v-for="a in s.annotations.filter((x) => x.type === 'note')" :id="`note-${a.id}`" :key="a.id" class="note-item" :class="{ focus: s.noteFocus === a.id }">
            <div class="row gap-2"><span class="tag note">{{ partLabel(a.partId) }}</span><span class="grow" /><button class="btn ghost sm" @click="removeAnno(a.id)"><Icon name="trash" size="sm" />删除</button></div>
            <p class="quote">{{ a.rangeInfo.text }}</p>
            <textarea v-model="a.noteContent" class="textarea" rows="3" placeholder="记录想法…" @focus="s.noteFocus = a.id" />
          </div>
        </div>
      </aside>
    </div>

    <!-- 底栏：题号条 -->
    <footer v-if="s.exam" class="exam-nav" :inert="paused">
      <div class="qnav">
        <template v-for="(list, pi) in items" :key="pi">
          <template v-if="pi === s.partIdx">
            <span class="pt">{{ parts[pi].label || parts[pi].partNum || `Part ${pi + 1}` }}</span>
            <button v-for="it in list" :key="it.key" class="qb num" :class="{ ans: answered(it), cur: curItem?.key === it.key, flg: ctx.bookmarks[it.key], wide: it.nums.length > 1 }" @click="goItem(it)">{{ it.label }}</button>
          </template>
          <button v-else class="part-pill" @click="goItem(list[0])"><b>{{ parts[pi].label || `Part ${pi + 1}` }}</b><span class="num">{{ list.filter(answered).length }} / {{ list.length }}</span></button>
        </template>
        <span class="nav-sum muted">已答 {{ answeredCount }} / {{ qTotal }}<template v-if="flagCount"> · 标记复查 {{ flagCount }}</template></span>
      </div>
      <div class="right">
        <button class="btn ghost flag-cur" :class="{ on: curItem && ctx.bookmarks[curItem.key] }" :disabled="!curItem" @click="curItem && ctx.toggleBookmark(curItem.key)"><Icon name="flag" size="sm" />{{ curItem && ctx.bookmarks[curItem.key] ? "取消标记" : "标记复查" }}<span class="kbd">R</span></button>
        <button class="arrow" aria-label="上一题" @click="step(-1)"><Icon name="chev-l" /></button>
        <button class="arrow" aria-label="下一题" @click="step(1)"><Icon name="chev-r" /></button>
        <button class="btn primary lg finish" :disabled="s.submitting" @click="askSubmit">{{ s.submitting ? "提交中…" : "交卷" }}</button>
      </div>
    </footer>

    <!-- 选区菜单 -->
    <div v-if="s.sel" class="pop selmenu" :style="{ left: s.sel.x + 'px', top: s.sel.y + 'px' }">
      <button @mousedown.prevent @click="addAnno('highlight')"><Icon name="marker" size="sm" />高亮</button>
      <button @mousedown.prevent @click="addAnno('note')"><Icon name="note" size="sm" />笔记</button>
      <button v-if="/^[A-Za-z][A-Za-z'-]{1,30}$/.test(s.sel.info.text.trim())" @mousedown.prevent @click="s.lookup = { word: s.sel!.info.text.trim(), x: s.sel!.x, y: s.sel!.y + 24 }; s.sel = null"><Icon name="search" size="sm" />查词</button>
    </div>
    <LookupPop v-if="s.lookup" :word="s.lookup.word" :x="s.lookup.x" :y="s.lookup.y" :source="{ title: s.title, unitId }" @close="s.lookup = null" />
    <div v-if="s.clearPop" class="pop clearpop" :style="{ left: s.clearPop.x + 'px', top: s.clearPop.y + 10 + 'px' }">
      <button class="menu-item" @click="removeAnno(s.clearPop.id)"><Icon name="x" size="sm" />清除高亮</button>
    </div>

    <!-- 暂停锁屏 -->
    <Transition name="fade">
      <div v-if="paused" class="pause-lock" role="dialog" aria-modal="true" aria-label="已暂停" @click="resume">
        <div class="pause-card">
          <div class="pause-ic"><Icon name="pause" size="lg" /></div>
          <h3 class="serif">已暂停</h3>
          <p>{{ s.timer?.mode === "auto_audio" ? "录音已暂停，页面暂时锁定" : "计时已暂停，页面暂时锁定" }}</p>
          <button ref="pauseBtn" class="btn primary lg" @click.stop="resume"><Icon name="play" size="sm" />点击继续</button>
        </div>
      </div>
    </Transition>

    <TimerSetup v-if="s.setup && s.exam" :channel="ctx.channel" :session="parts.length > 1 ? 'mixed' : 'single'" :default-minutes="defaultMinutes"
      :auto-available="autoAvailable" :auto-reason="autoReason" :initial="s.timer ? { mode: s.timer.mode, minutes: s.timer.durationMin } : undefined"
      @start="startTimer" @back="exit(false)" @close="s.timer ? (s.setup = false) : exit(false)" />

    <Modal v-if="s.timeUp" title="时间到" :width="420" :closable="false">
      <p class="confirm-body">本次计时已经结束。你可以现在提交当前答案，或继续超时答题（超出的时间会单独显示）。</p>
      <template #footer>
        <button class="btn" @click="s.timeUp = false; s.timer && (s.timer.overtime = true)">继续超时答题</button>
        <button class="btn primary" @click="submit">提交</button>
      </template>
    </Modal>
    <Modal v-if="s.allPlayed" title="录音已全部播完" :width="420" @close="s.allPlayed = false">
      <p class="confirm-body">录音已按顺序播放完毕。你可以现在提交本次作答，或继续检查后再提交。</p>
      <template #footer>
        <button class="btn" @click="s.allPlayed = false">继续答题</button>
        <button class="btn primary" @click="submit">立即提交</button>
      </template>
    </Modal>
    <Modal v-if="s.submitAsk" :title="parts.length > 1 ? '提交整套？' : '提交本篇？'" :width="440" @close="s.submitAsk = false">
      <p class="confirm-body"><template v-if="parts.length > 1">将一次提交全部 {{ parts.length }} 个 Part（共 {{ qTotal }} 题），提交后进入整套解析。</template><template v-else>提交后将进入结果页。</template><template v-if="unanswered">还有 <b>{{ unanswered }}</b> 题没有作答。</template><template v-if="flagCount">另有 {{ flagCount }} 题标记了复查。</template></p>
      <template #footer>
        <button class="btn" @click="s.submitAsk = false">取消</button>
        <button class="btn primary" @click="submit">提交</button>
      </template>
    </Modal>
    <Modal v-if="s.exitAsk" title="退出练习？" :width="440" @close="s.exitAsk = false">
      <p class="confirm-body">作答进度已自动保存在本机，下次从题库点“继续做题”就能接着做。也可以放弃这次作答。</p>
      <template #footer>
        <button class="btn danger" @click="exit(true)">放弃本次作答</button>
        <span class="grow" />
        <button class="btn" @click="s.exitAsk = false">取消</button>
        <button class="btn primary" @click="exit(false)">保存并退出</button>
      </template>
    </Modal>
  </div>
</template>
