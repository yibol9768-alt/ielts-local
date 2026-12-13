<script setup lang="ts">
// 口语首页：主角是“复制给 ChatGPT 语音练习的资料包”。
// 三步说明 + 选项 → 三种练法（整套模考 / 单个 Part 1 话题 / 单张 Part 2&3 题卡）→ 题库列表（每行直接复制、下载，可多选组合）。
// 应用内录音、转写、AI 评分降为次要，折叠在页面底部和话题详情页里。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import SpkSteps from "@/components/speaking/SpkSteps.vue";
import SpkPackOpts from "@/components/speaking/SpkPackOpts.vue";
import SpkCopied from "@/components/speaking/SpkCopied.vue";
import SpkPasteBack from "@/components/speaking/SpkPasteBack.vue";
import SpkGptHistory from "@/components/speaking/SpkGptHistory.vue";
import { buildPrompt, copyPack, downloadPack, fromSet, fromSetRun, fromTopic, fromTopics, lastPack, packKeys, packOpts, packWords, randomMockTopics, type PackCtx, type PackSrc } from "@/lib/speakpack";
import { appRecords, chatGptRecs } from "@/lib/speakback";
import { loadSpeakingRecords, type SpeakingRecord } from "@/lib/speakingRecords";
import { cloudSync } from "@/lib/cloudSync";
import { draftSessionState } from "@/lib/drafts";
import { isSpeakingOwnershipError, speakingSession } from "@/lib/speakingSession";
import SpkAnswerHistory from "@/components/speaking/SpkAnswerHistory.vue";
import { fmtBand } from "@/lib/band";
import { toast } from "@/lib/overlay";
import { loadSpeaking, setQueue, spk, tagZh, topicProgress, topicQs, type SSet, type Topic } from "@/lib/speaking";
import { friendlyError } from "@/lib/errors";
import { focusIn, reveal } from "@/lib/scroll";

const route = useRoute(); const router = useRouter();
type Tab = "p1" | "p2";
const s = reactive({
  tab: (route.query.tab === "p2" ? "p2" : "p1") as Tab, q: "", tag: "",
  sel: [] as string[], mock: [] as string[], copiedKey: "", inapp: route.query.inapp === "1",
  hist: [] as SpeakingRecord[], histLoading: false, histErr: "", histCanRetry: false, back: false
});
const gptHist = computed(() => chatGptRecs(s.hist));
const appHist = computed(() => appRecords(s.hist));
let histSeq = 0;
let unmounted = false;
async function loadHist() {
  const mySeq = ++histSeq;
  const myEpoch = speakingSession.epoch;
  if (draftSessionState.stale) {
    s.hist = [];
    s.histLoading = false;
    s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
    s.histCanRetry = false;
    return;
  }
  s.histLoading = true;
  s.histErr = "";
  s.histCanRetry = false;
  try {
    const res = await loadSpeakingRecords();
    if (unmounted || mySeq !== histSeq || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    s.hist = Array.isArray(res?.history) ? res.history : [];
    s.histErr = "";
    s.histCanRetry = false;
  } catch (e: any) {
    if (unmounted || mySeq !== histSeq || myEpoch !== speakingSession.epoch) return;
    if (draftSessionState.stale) {
      s.hist = [];
      s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
      s.histCanRetry = false;
      return;
    }
    s.histErr = isSpeakingOwnershipError(e)
      ? "当前账号状态正在切换或已变更，请稍后重试。"
      : friendlyError(e, "暂时无法读取口语练习记录，请重试。");
    s.histCanRetry = true;
  } finally {
    if (!unmounted && mySeq === histSeq && myEpoch === speakingSession.epoch) s.histLoading = false;
  }
}
watch(
  () => [speakingSession.epoch, draftSessionState.stale] as const,
  () => {
    histSeq++;
    s.hist = [];
    s.back = false;
    s.histErr = "";
    s.histCanRetry = false;
    lastPack.at = 0;
    if (unmounted) return;
    if (draftSessionState.stale) {
      s.histErr = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
      return;
    }
    void loadSpeaking(true);
    void loadHist();
  },
  { flush: "sync" }
);
watch(
  () => cloudSync.dataVersion,
  () => {
    if (unmounted || draftSessionState.stale) return;
    void loadSpeaking(true);
    void loadHist();
  }
);
const searchEl = ref<HTMLInputElement | null>(null);
const scrollEl = ref<HTMLElement | null>(null);
const listEl = ref<HTMLElement | null>(null);
const gptHistEl = ref<HTMLElement | null>(null);
const appHistEl = ref<HTMLElement | null>(null);
async function scrollToHistory() {
  await nextTick();
  const target = gptHistEl.value || appHistEl.value;
  if (!target) return;
  // appHistEl 在话题列表下方：先一次性渲染完剩余行再定位，避免 fillRest 随后把目标顶走
  if (target === appHistEl.value && shownCount.value < list.value.length) {
    flushList();
    await nextTick();
  }
  reveal(target, { block: "start", margin: 12 });
}
onMounted(async () => {
  if (scrollEl.value) scrollEl.value.scrollTop = 0;
  await loadSpeaking(true);
  await loadHist();
  rerollMock();
  // 今天 / 计划里做完的口语任务没有本次记录时跳到这里：滚到练习记录；其余入口（含 ?tab=mock / ?inapp=1）保持在顶部
  if (route.query.focus === "history") await scrollToHistory();
  else { await nextTick(); if (scrollEl.value) scrollEl.value.scrollTop = 0; }
});
const byId = (id: string) => spk.topics.find((t) => t.id === id);
const p1All = computed(() => spk.topics.filter((t) => t.part === 1));
const p2All = computed(() => spk.topics.filter((t) => t.part === 2));

/* ---- 个人口语练习统计摘要 & 全真模考入口 ---- */
const p1PracticedCount = computed(() => p1All.value.filter((t) => topicProgress(t).done > 0).length);
const p2PracticedCount = computed(() => p2All.value.filter((t) => topicProgress(t).done > 0).length);
const practicedTopicsCount = computed(() => p1PracticedCount.value + p2PracticedCount.value);
const p1CoverPct = computed(() => (p1All.value.length ? Math.round((p1PracticedCount.value / p1All.value.length) * 100) : 0));
const p2CoverPct = computed(() => (p2All.value.length ? Math.round((p2PracticedCount.value / p2All.value.length) * 100) : 0));
const gradedBands = computed(() => s.hist
  .map((r) => (r.band != null && Number.isFinite(Number(r.band)) ? Number(r.band) : null))
  .filter((b): b is number => b != null && b > 0));
const recentAvgBand = computed(() => {
  const recent = gradedBands.value.slice(0, 10);
  if (!recent.length) return null;
  const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
  return Math.round(mean * 2 + 1e-9) / 2;
});
const canStartSimMock = computed(() => p2All.value.length > 0 || spk.sets.length > 0);
function startSimMock() {
  if (p2All.value.length > 0) {
    void router.push({ path: "/speaking/practice", query: { mock: "random", mode: "sim" } });
  } else if (spk.sets.length > 0) {
    void router.push({ path: "/speaking/practice", query: { set: spk.sets[0].setId, part: "0", mode: "sim" } });
  }
}
let selfTabNav = 0;
function setTab(t: Tab) {
  s.tab = t; s.tag = "";
  const token = ++selfTabNav;
  void router.replace({ query: { ...route.query, tab: t, focus: undefined } }).finally(() => nextTick(() => { if (selfTabNav === token) selfTabNav = 0; }));
}
watch(() => route.query, (q) => {
  if (selfTabNav) return;
  s.tab = q.tab === "p2" ? "p2" : "p1";
  s.inapp = q.inapp === "1";
  if (q.focus === "history") void scrollToHistory();
  else if (scrollEl.value) scrollEl.value.scrollTop = 0;
});
const partTopics = computed(() => (s.tab === "p2" ? p2All.value : p1All.value));
const tags = computed(() => { const m = new Map<string, number>(); for (const t of partTopics.value) for (const g of t.tags || []) m.set(g, (m.get(g) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]); });
const hit = (t: Topic, q: string) => !q || [t.title, t.titleZh, t.cueCard?.prompt, t.cueCard?.promptZh, ...(t.tags || []).map(tagZh), ...(t.questions || []).map((x) => x.text + " " + (x.textZh || "")), ...(t.part3 || []).map((x) => x.text + " " + (x.textZh || ""))].join(" ").toLowerCase().includes(q);
const qn = computed(() => s.q.trim().toLowerCase());
const list = computed(() => partTopics.value.filter((t) => (!s.tag || (t.tags || []).includes(s.tag)) && hit(t, qn.value)));
/** 搜索时两个页签各自命中多少（页签上显示命中数；当前页签没有时提示切过去） */
const hits = computed(() => ({ p1: p1All.value.filter((t) => hit(t, qn.value)).length, p2: p2All.value.filter((t) => hit(t, qn.value)).length }));
const otherTab = computed<Tab>(() => (s.tab === "p1" ? "p2" : "p1"));
const preview = (t: Topic) => (t.part === 2 ? t.cueCard?.prompt : (t.questions || [])[0]?.text);
const qCount = (t: Topic) => (t.part === 2 ? `题卡 + ${(t.part3 || []).length} 道讨论题` : `${(t.questions || []).length} 题`);

/* ---- 复制 / 下载 ---- */
const toastOk = (src: PackSrc) => toast(`已复制「${src.titleZh || src.title}」，去 ChatGPT 粘贴吧`, "ok", { ms: 3500 });
/** 资料对应的题 key 和话题（贴回 ChatGPT 反馈时记练过、归到话题历史）：按资料里的题目文字从取题的话题 / 套题里找 */
function ctxOf(src: PackSrc, from: { topics?: Topic[]; set?: SSet; part0?: boolean } = {}): PackCtx {
  const ts = from.topics || [];
  const cands = [...ts.flatMap(topicQs), ...(from.set ? (from.part0 ? setQueue(from.set, 0) : [1, 2, 3].flatMap((p) => setQueue(from.set!, p as 1 | 2 | 3))) : [])];
  return { keys: packKeys(src, cands), topicId: ts.length === 1 ? ts[0].id : undefined, topicIds: ts.length > 1 ? ts.map((t) => t.id) : undefined };
}
const ctxs = new WeakMap<PackSrc, PackCtx>();
const withCtx = (src: PackSrc, from: Parameters<typeof ctxOf>[1]) => (ctxs.set(src, ctxOf(src, from)), src);
async function copy(src: PackSrc, key: string) {
  const ok = await copyPack(src, ctxs.get(src));
  if (ok) { s.copiedKey = key; toastOk(src); } else toast("没能写入剪贴板，请在预览全文里手动复制", "error");
}
function download(src: PackSrc) { downloadPack(src, ctxs.get(src)); toast("资料已生成为 .md 文件", "ok"); }
const topicSrc = (t: Topic) => withCtx(fromTopic(t), { topics: [t] });
const setSrc = (st: SSet) => withCtx(fromSetRun(st), { set: st, part0: true });
const rowCopy = (t: Topic) => copy(topicSrc(t), t.id);
const copiedNow = (key: string) => lastPack.ok && lastPack.action === "copy" && s.copiedKey === key;

/* ---- 整套模考 ---- */
const mockTopics = computed(() => s.mock.map(byId).filter((t): t is Topic => !!t));
const starterSet = computed(() => spk.sets[0] || null);
function rerollMock() { s.mock = randomMockTopics().map((t) => t.id); }
const mockSrc = computed<PackSrc | null>(() => (mockTopics.value.length ? withCtx(fromTopics(mockTopics.value), { topics: mockTopics.value }) : starterSet.value ? withCtx(fromSet(starterSet.value), { set: starterSet.value }) : null));
const mockWords = computed(() => (mockSrc.value ? packWords(buildPrompt(mockSrc.value, packOpts)) : 0));
function pickRandom(part: 1 | 2) { const a = part === 1 ? p1All.value : p2All.value; return a[Math.floor(Math.random() * a.length)]; }
async function copyRandom(part: 1 | 2) { const t = pickRandom(part); if (t) await copy(topicSrc(t), t.id); }
async function goList(t: Tab) { setTab(t); await nextTick(); reveal(listEl.value, { behavior: "smooth", block: "start", margin: 12 }); }
function onSearchInput() { if (s.q) reveal(listEl.value, { block: "start", margin: 12 }); }
function customMock() { s.sel = [...s.mock]; goList("p1"); toast("已把当前这套放进“已选”，在列表里增减话题和题卡", "info", { ms: 3500 }); }

/* ---- 多选组合 ---- */
const selTopics = computed(() => s.sel.map(byId).filter((t): t is Topic => !!t));
const selInfo = computed(() => { const a = selTopics.value.filter((t) => t.part === 1).length, b = selTopics.value.length - a; return { a, b, mock: a >= 1 && b === 1 }; });
const selSrc = computed(() => (selTopics.value.length ? withCtx(fromTopics(selTopics.value), { topics: selTopics.value }) : null));
const selWords = computed(() => (selSrc.value ? packWords(buildPrompt(selSrc.value, packOpts)) : 0));
function toggleSel(t: Topic, e?: Event) { e?.stopPropagation(); const i = s.sel.indexOf(t.id); if (i >= 0) s.sel.splice(i, 1); else s.sel.push(t.id); }

function open(t: Topic) { router.push(`/speaking/t/${encodeURIComponent(t.id)}`); }
/** 鼠标点行内文字也进详情（键盘和读屏走标题链接与「详情」按钮）；点到链接本身时交给链接 */
function rowClick(t: Topic, e: MouseEvent) { if (!(e.target as HTMLElement).closest("a, button")) open(t); }
function onKey(e: KeyboardEvent) {
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
  if (e.key === "/") {
    e.preventDefault();
    focusIn(searchEl.value, { reveal: false });
  }
}
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
const fmt = (n: number) => n.toLocaleString("en-US");

// 列表有 60–140 行：先渲染前 24 行，剩下的分片补（把一次 40–90ms 的长任务切成几段 10ms 左右）
const SHOW_STEP = 40, SHOW_FIRST = 24;
const shownCount = ref(SHOW_FIRST);
const shownList = computed(() => list.value.slice(0, shownCount.value));
let fillTimer: ReturnType<typeof setTimeout> | null = null;
function flushList() {
  if (fillTimer) { clearTimeout(fillTimer); fillTimer = null; }
  shownCount.value = list.value.length;
}
function fillRest() {
  if (fillTimer) clearTimeout(fillTimer);
  fillTimer = null;
  const step = () => {
    if (shownCount.value >= list.value.length) { fillTimer = null; return; }
    shownCount.value = Math.min(list.value.length, shownCount.value + SHOW_STEP);
    fillTimer = setTimeout(step, 16);
  };
  fillTimer = setTimeout(step, 24);
}
watch(() => [s.tab, s.tag, s.q], () => { shownCount.value = SHOW_FIRST; fillRest(); });
watch(() => list.value.length, (n) => { if (shownCount.value < n) fillRest(); });
onMounted(fillRest);
onBeforeUnmount(() => { unmounted = true; histSeq++; if (fillTimer) clearTimeout(fillTimer); });
</script>

<template>
  <div class="spk">
    <div class="toolbar drag">
      <h1 class="serif">口语</h1>
      <span class="spk-sub muted">应用内全真考官计时模拟与话题精练，按需也可导出资料外接 ChatGPT 语音练习</span>
      <label v-if="spk.topics.length" class="input search"><Icon name="search" size="sm" /><input ref="searchEl" v-model="s.q" type="search" aria-label="搜索口语话题或题目" placeholder="搜索话题或题目" @input="onSearchInput" /><button v-if="s.q" type="button" class="spk-clear" aria-label="清除搜索" @click="s.q = ''"><Icon name="x" size="xs" /></button><span v-else class="kbd" aria-hidden="true">/</span></label>
    </div>

    <div ref="scrollEl" class="spk-scroll">
      <div v-if="spk.loading && !spk.loaded" class="spk-inner"><div class="skel" style="height: 150px; border-radius: 18px" /><div class="spk-modes"><div v-for="i in 3" :key="i" class="skel" style="height: 200px; border-radius: 18px" /></div></div>

      <EmptyState v-else-if="spk.loaded && !spk.topics.length && !spk.sets.length" icon="mic" title="还没有口语题" body="口语题库是免费的公开题包：Part 1 话题和 Part 2&3 题卡。装好后，一键把题目复制成资料，粘贴到 ChatGPT 用语音模式和“考官”练。">
        <RouterLink to="/downloads?cat=口语" class="btn primary lg"><Icon name="download" />去装口语题包</RouterLink>
      </EmptyState>

      <div v-else class="spk-inner">
        <!-- 全真考官模考入口 + 个人练习统计摘要 -->
        <section class="spk-panel spk-sim-hero" aria-label="全真考官模拟与个人口语进度">
          <div class="spk-sim-hero-top">
            <div class="spk-sim-hero-txt">
              <div class="spk-hrow">
                <span class="spk-tag spk-tag-primary"><Icon name="clock" size="xs" />全真考官计时模拟</span>
                <span class="spk-tag">Part 1–3 完整节奏</span>
              </div>
              <h2 class="serif">模拟真实雅思考场，实时掌控作答节奏</h2>
              <p class="muted-2">Part 1（15–30s 提示）、Part 2（1 分钟电子草稿板 + 2 分钟达标线）、Part 3（30–60s 讨论），练习后自动生成四维评分复盘卡并支持导出 Markdown 备考手册。</p>
            </div>
            <div class="spk-sim-hero-acts">
              <button type="button" class="btn primary lg spk-sim-cta" :disabled="!canStartSimMock" @click="startSimMock">
                <Icon name="play" size="sm" />开始全真 Part 1–3 随机模考（考官计时模式）
              </button>
            </div>
          </div>

          <div class="spk-stat-grid" aria-label="个人口语练习统计摘要">
            <div class="spk-stat-card">
              <span class="spk-stat-k">已练话题</span>
              <b class="spk-stat-v serif num">{{ practicedTopicsCount }}<small> / {{ spk.topics.length }}</small></b>
              <span class="spk-stat-sub">覆盖全部 Part 1 &amp; 2 题库</span>
            </div>
            <div class="spk-stat-card">
              <span class="spk-stat-k">最近均分</span>
              <b class="spk-stat-v serif num">{{ recentAvgBand != null ? fmtBand(recentAvgBand) : "—" }}</b>
              <span class="spk-stat-sub">{{ gradedBands.length ? `基于近 ${Math.min(gradedBands.length, 10)} 次评分` : "完成 AI 或 ChatGPT 评分后显示" }}</span>
            </div>
            <div class="spk-stat-card">
              <div class="spk-stat-row">
                <span class="spk-stat-k">Part 1 覆盖进度</span>
                <span class="spk-stat-pct num">{{ p1CoverPct }}%</span>
              </div>
              <b class="spk-stat-v serif num">{{ p1PracticedCount }}<small> / {{ p1All.length }}</small></b>
              <div class="spk-stat-bar" aria-hidden="true"><i :style="{ width: `${p1CoverPct}%` }" /></div>
            </div>
            <div class="spk-stat-card">
              <div class="spk-stat-row">
                <span class="spk-stat-k">Part 2 &amp; 3 覆盖进度</span>
                <span class="spk-stat-pct num">{{ p2CoverPct }}%</span>
              </div>
              <b class="spk-stat-v serif num">{{ p2PracticedCount }}<small> / {{ p2All.length }}</small></b>
              <div class="spk-stat-bar" aria-hidden="true"><i :style="{ width: `${p2CoverPct}%` }" /></div>
            </div>
          </div>
        </section>

        <SpkCopied @saved="loadHist" />

        <!-- 次要工具条（默认折叠）：复制资料给 ChatGPT 当考官 -->
        <details class="spk-panel spk-ext-bar">
          <summary class="spk-ext-sum">
            <Icon name="chat" size="sm" />
            <b>外接 ChatGPT 语音工具条</b>
            <span class="muted">按需复制整套或单题资料包给 ChatGPT 语音对练，练完可贴回打分</span>
            <Icon name="chev-d" size="sm" class="spk-inapp-chev" />
          </summary>
          <div class="spk-ext-body">
            <section class="spk-howto">
              <div class="spk-howto-head">
                <div class="grow">
                  <h2 class="serif">复制一份资料，交给 ChatGPT 当考官</h2>
                  <p class="muted-2">资料里写好了考官规则、题目、给考官看的示范要点和结束后的打分格式。粘贴到 ChatGPT App，开语音就能按真实考试节奏练。</p>
                </div>
              </div>
              <SpkSteps />
              <SpkPackOpts />
            </section>

            <!-- 三种外接练法 -->
            <div class="spk-modes">
              <section class="spk-panel spk-mode spk-mode-main">
                <div class="spk-mode-top"><span class="spk-mode-ic"><Icon name="flag" /></span><span class="spk-tag">约 12–14 分钟</span></div>
                <h3 class="serif">整套模考</h3>
                <p class="spk-mode-desc">Part 1 两三个话题 + 一张 Part 2 题卡 + 对应的 Part 3，和真实考试一样的顺序。</p>
                <ul v-if="mockTopics.length" class="spk-mock-list">
                  <li v-for="t in mockTopics" :key="t.id"><span class="spk-pill" :class="{ 'spk-pill-p2': t.part === 2 }">{{ t.part === 2 ? "P2·3" : "P1" }}</span><span class="ellipsis">{{ t.titleZh || t.title }}</span></li>
                </ul>
                <p v-else-if="starterSet" class="spk-mode-desc">{{ starterSet.packName }} · 整套口语</p>
                <div class="spk-mode-acts">
                  <button type="button" class="btn" :disabled="!mockSrc" @click="mockSrc && copy(mockSrc, 'mock')"><Icon :name="copiedNow('mock') ? 'check' : 'chat'" size="sm" />{{ copiedNow("mock") ? "已复制" : "复制整套" }}</button>
                  <button type="button" class="btn ghost" :disabled="!mockSrc" @click="mockSrc && download(mockSrc)"><Icon name="download" size="sm" />下载 .md</button>
                  <span class="grow" />
                  <button v-if="mockTopics.length" type="button" class="btn ghost sm" title="随机换一套" aria-label="随机换一套模考题目" @click="rerollMock(); s.copiedKey = ''"><Icon name="refresh" size="sm" />换一套</button>
                </div>
                <p class="spk-mode-foot muted">约 {{ fmt(mockWords) }} 词 · <button v-if="mockTopics.length" type="button" class="spk-text-btn" @click="customMock">自己挑话题组合</button></p>
                <div v-if="spk.sets.length" class="spk-mode-sets">
                  <span class="muted">固定套题（和应用内整套模考同样的题）：</span>
                  <button v-for="st in spk.sets" :key="st.setId" type="button" class="btn ghost sm" @click="copy(setSrc(st), `set:${st.setId}`)"><Icon :name="copiedNow(`set:${st.setId}`) ? 'check' : 'chat'" size="sm" />{{ copiedNow(`set:${st.setId}`) ? "已复制" : `复制「${st.packName}」` }}</button>
                </div>
              </section>

              <section class="spk-panel spk-mode">
                <div class="spk-mode-top"><span class="spk-mode-ic"><Icon name="chat" /></span><span class="spk-tag">{{ p1All.length }} 个话题</span></div>
                <h3 class="serif">单个 Part 1 话题</h3>
                <p class="spk-mode-desc">日常话题，每个 4–6 题，5 分钟左右。适合每天热身、专练某个话题。</p>
                <div class="spk-mode-acts">
                  <button type="button" class="btn" :disabled="!p1All.length" @click="goList('p1')"><Icon name="list" size="sm" />挑一个话题</button>
                  <button type="button" class="btn ghost" :disabled="!p1All.length" @click="copyRandom(1)"><Icon name="refresh" size="sm" />随机复制一个</button>
                </div>
              </section>

              <section class="spk-panel spk-mode">
                <div class="spk-mode-top"><span class="spk-mode-ic"><Icon name="note" /></span><span class="spk-tag">{{ p2All.length }} 张题卡</span></div>
                <h3 class="serif">单张 Part 2 &amp; 3 题卡</h3>
                <p class="spk-mode-desc">1 分钟准备、2 分钟陈述，再接 4–6 道 Part 3 讨论题，8 分钟左右。</p>
                <div class="spk-mode-acts">
                  <button type="button" class="btn" :disabled="!p2All.length" @click="goList('p2')"><Icon name="list" size="sm" />挑一张题卡</button>
                  <button type="button" class="btn ghost" :disabled="!p2All.length" @click="copyRandom(2)"><Icon name="refresh" size="sm" />随机复制一张</button>
                </div>
              </section>
            </div>
          </div>
        </details>

        <!-- 贴回的 ChatGPT 练习记录（AI 打分 / ChatGPT 自评；整套模考、话题、组合都在这里） -->
        <section v-if="gptHist.length" ref="gptHistEl" class="spk-panel spk-gpt-hist">
          <div class="spk-gpt-hist-head">
            <div class="grow"><b>ChatGPT 练习记录</b><p class="muted">{{ gptHist.length }} 次 · 最近总分 {{ fmtBand(gptHist[0].band) }} · 算进分数走势和计划估分</p></div>
            <button class="btn sm" @click="s.back = true"><Icon name="history" size="sm" />贴回打分</button>
          </div>
          <SpkGptHistory :recs="gptHist" :max="3" />
        </section>
        <SpkPasteBack v-if="s.back" :ctx="{ title: lastPack.ok && lastPack.title ? lastPack.title : '口语练习', kind: lastPack.src?.kind, ...(lastPack.ok ? lastPack.ctx || {} : {}) }" @close="s.back = false" @saved="loadHist" />

        <!-- 题库列表 -->
        <section v-if="spk.topics.length" ref="listEl" class="spk-lib">
          <div class="spk-lib-head">
            <div class="seg spk-tabs">
              <button :class="{ on: s.tab === 'p1' }" @click="setTab('p1')">Part 1 话题<em>{{ qn ? hits.p1 : p1All.length }}</em></button>
              <button :class="{ on: s.tab === 'p2' }" @click="setTab('p2')">Part 2 &amp; 3 题卡<em>{{ qn ? hits.p2 : p2All.length }}</em></button>
            </div>
            <span class="muted spk-lib-hint">勾选多个可组合成一份资料（比如两三个 Part 1 + 一张题卡 = 一整套）</span>
          </div>
          <div class="spk-chips">
            <button class="spk-chip" :class="{ 'spk-chip-on': !s.tag }" @click="s.tag = ''">全部</button>
            <button v-for="[t, n] in tags" :key="t" class="spk-chip" :class="{ 'spk-chip-on': s.tag === t }" @click="s.tag = s.tag === t ? '' : t">{{ tagZh(t) }}<em>{{ n }}</em></button>
          </div>
          <div v-if="list.length" class="spk-rows">
            <article v-for="t in shownList" :key="t.id" class="spk-row" :class="{ 'spk-row-sel': s.sel.includes(t.id) }" :aria-label="`${t.title} ${t.titleZh || ''}`">
              <button class="spk-chk" :class="{ 'spk-chk-on': s.sel.includes(t.id) }" role="checkbox" :aria-checked="s.sel.includes(t.id)" :aria-label="`选中 ${t.title}`" @click="toggleSel(t, $event)"><Icon v-if="s.sel.includes(t.id)" name="check" size="xs" /></button>
              <div class="spk-row-main" @click="rowClick(t, $event)">
                <div class="spk-row-title"><RouterLink class="serif spk-row-link" lang="en" :to="`/speaking/t/${encodeURIComponent(t.id)}`" :title="`查看「${t.titleZh || t.title}」的题目、示范回答和音频`">{{ t.title }}</RouterLink><span class="spk-row-zh">{{ t.titleZh }}</span><span v-for="g in (t.tags || []).slice(0, 2)" :key="g" class="spk-row-tag">{{ tagZh(g) }}</span></div>
                <p class="spk-row-prev" lang="en">{{ preview(t) }}</p>
              </div>
              <span class="spk-row-n muted num">{{ qCount(t) }}<template v-if="topicProgress(t).done"> · 已练 {{ topicProgress(t).done }}</template></span>
              <div class="spk-row-acts">
                <button type="button" class="btn ghost sm spk-row-quiet" :title="`下载「${t.titleZh || t.title}」的 .md 资料`" :aria-label="`下载「${t.titleZh || t.title}」的 .md 资料`" @click="download(topicSrc(t))"><Icon name="download" size="sm" />.md</button>
                <button type="button" class="btn ghost sm spk-row-copy" :class="{ 'spk-row-copied': copiedNow(t.id) }" :aria-label="`${copiedNow(t.id) ? '已复制' : '复制'}「${t.titleZh || t.title}」的练习资料`" @click="rowCopy(t)"><Icon :name="copiedNow(t.id) ? 'check' : 'chat'" size="sm" />{{ copiedNow(t.id) ? "已复制" : "复制" }}</button>
                <button type="button" class="btn ghost sm icon" title="进入话题练习与示范回答" :aria-label="`查看「${t.titleZh || t.title}」详情`" @click="open(t)"><Icon name="chev-r" size="sm" /></button>
              </div>
            </article>
          </div>
          <EmptyState v-else icon="search" title="没有符合条件的话题" :body="qn && hits[otherTab] ? `「${s.q.trim()}」在${otherTab === 'p1' ? ' Part 1 话题' : ' Part 2 & 3 题卡'}里有 ${hits[otherTab]} 个结果。` : '换个关键词，或者清除筛选。'">
            <button v-if="qn && hits[otherTab]" class="btn primary" @click="setTab(otherTab)">去{{ otherTab === "p1" ? " Part 1 话题" : " Part 2 & 3 题卡" }}看看</button>
            <button class="btn" @click="s.q = ''; s.tag = ''">清除筛选</button>
          </EmptyState>
        </section>

        <!-- 次要：应用内录音练 -->
        <details class="spk-panel spk-inapp" :open="s.inapp" @toggle="s.inapp = ($event.target as HTMLDetailsElement).open">
          <summary><Icon name="mic" size="sm" /><b>在应用里自己录音练</b><span class="muted">考官朗读、录音、转写和 AI 评分（需要登录）</span><Icon name="chev-d" size="sm" class="spk-inapp-chev" /></summary>
          <div class="spk-inapp-body">
            <p class="muted-2">不用 ChatGPT 也能练：应用播放考官提问，你录音作答，再看示范回答。单个话题从详情页进入（列表里点话题名）。</p>
            <div class="spk-inapp-acts">
              <button v-if="p2All.length" class="btn" @click="router.push({ path: '/speaking/practice', query: { mock: 'random' } })"><Icon name="play" size="sm" />随机一套，在应用里练</button>
              <template v-for="st in spk.sets" :key="st.setId">
                <button class="btn" @click="router.push({ path: '/speaking/practice', query: { set: st.setId, part: '0' } })"><Icon name="play" size="sm" />{{ st.packName }} · 整套</button>
                <button class="btn ghost" :title="`把「${st.packName} · 整套」复制给 ChatGPT`" @click="copy(setSrc(st), `set:${st.setId}`)"><Icon :name="copiedNow(`set:${st.setId}`) ? 'check' : 'chat'" size="sm" />{{ copiedNow(`set:${st.setId}`) ? "已复制" : "复制给 ChatGPT" }}</button>
              </template>
            </div>
          </div>
        </details>
        <section ref="appHistEl" class="spk-panel spk-inapp-body">
          <h2 class="serif">应用内练习记录</h2>
          <p v-if="s.histErr" class="err-t" role="alert">{{ s.histErr }}<button v-if="s.histCanRetry" type="button" class="btn sm" style="margin-left: 8px" @click="loadSpeaking(true); loadHist()">重试</button></p>
          <SpkAnswerHistory v-if="appHist.length" :records="appHist" />
          <p v-else-if="!s.histErr" class="muted">还没有应用内口语作答。</p>
        </section>
      </div>
    </div>

    <!-- 多选组合条 -->
    <Transition name="fade">
      <div v-if="s.sel.length" class="spk-selbar" role="region" aria-label="已选组合">
        <div class="grow">
          <b>已选 {{ selInfo.a ? `Part 1 话题 ${selInfo.a} 个` : "" }}{{ selInfo.a && selInfo.b ? " + " : "" }}{{ selInfo.b ? `题卡 ${selInfo.b} 张` : "" }}</b>
          <span class="muted">{{ selInfo.mock ? "正好是一整套模考" : selInfo.b > 1 ? "会依次练多张题卡" : "" }}{{ selInfo.mock || selInfo.b > 1 ? " · " : "" }}约 {{ fmt(selWords) }} 词</span>
        </div>
        <button class="btn ghost sm" @click="s.sel = []">清空</button>
        <button class="btn sm" @click="selSrc && download(selSrc)"><Icon name="download" size="sm" />下载 .md</button>
        <button class="btn primary sm" @click="selSrc && copy(selSrc, 'sel')"><Icon :name="copiedNow('sel') ? 'check' : 'chat'" size="sm" />{{ copiedNow("sel") ? "已复制" : "复制组合" }}</button>
      </div>
    </Transition>
  </div>
</template>

<style>
/* 整套模考卡里的固定套题复制（与应用内整套模考同样取题） */
.spk-mode-sets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding-top: 10px; border-top: 1px solid var(--c-divider); font-size: var(--fs-12); }
.spk-text-btn { border: 0; background: transparent; padding: 0; font: inherit; color: var(--c-primary-text); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
</style>
