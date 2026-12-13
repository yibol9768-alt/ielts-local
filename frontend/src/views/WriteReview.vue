<script setup lang="ts">
// 写作复盘：题目、作文（AI 批注高亮）、AI 改卷（分项分、逐句批注、改写范文、提分清单）、同题历次对比
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import ZoomImage from "@/exam/ZoomImage.vue";
import { api } from "@/lib/api";
import { bandLine, BAND_NOTE, critText, fmtBand, rangeText } from "@/lib/band";
import { ai, aiErrorText, aiState, needsLogin, noteAiError, openAccessCode, refreshAi, type Grade } from "@/lib/ai";
import AiGate from "@/components/AiGate.vue";
import QuotaChips from "@/components/account/QuotaChips.vue";
import { authState } from "@/lib/auth";
import { cloudSync } from "@/lib/cloudSync";
import { currentDraftOwner, draftSessionState, reconcileDraftOwner } from "@/lib/drafts";
import { dateTime, fmtDuration } from "@/lib/format";
import { addHistory, chartText, countWords, getGrade, hasRef, history, images, isWritingOwnershipError, promptText, readHistoryStrict, saveGrade, setBand, taskOf, type WPart, type WRecord } from "@/lib/writing";
import WritingReference from "@/components/WritingReference.vue";
import { reveal } from "@/lib/scroll";
import { backTarget, rememberOrigin } from "@/exam/back";
import { coach } from "@/lib/coach";
import { toast } from "@/lib/overlay";
import { friendlyError } from "@/lib/errors";
import { cleanLimits } from "@/lib/aiLimits";
import RecordReviewMark from "@/components/coach/RecordReviewMark.vue";
import BandRadarMini from "@/components/writing/BandRadarMini.vue";
import EssayDiffCompare from "@/components/writing/EssayDiffCompare.vue";
import {
  buildAttemptTrend,
  buildReportFilename,
  buildWritingMarkdownReport,
  downloadMarkdownFile
} from "@/lib/writingDiff";

defineOptions({ beforeRouteEnter: rememberOrigin });

const route = useRoute(); const router = useRouter();
const id = String(route.params.attemptId);
// 返回哪里：今天 / 计划 / 写作（按来源，见 exam/back.ts）
const back = backTarget(route, "writing");
const todayLeft = ref<number | null>(null);
if (back.key === "today") coach.today().then((t) => { todayLeft.value = (t?.tasks || []).filter((x) => x.status !== "done").length; }).catch(() => null);
const s = reactive({ loading: true, error: "", unit: null as any, unitId: "", part: null as WPart | null, text: "", elapsed: 0, at: "", grade: null as Grade | null, grading: false, gErr: "", saveErr: "", histSyncErr: "", histSyncing: false, sel: -1, hist: [] as WRecord[], tab: "grade" as "grade" | "ref", quota: null as null | { feature?: string; used?: number; limit?: number; resetAt?: string } });

function readTargetBand(p?: { targetBand?: { writing?: number | null; overall?: number | null } } | null): number | null {
  const v = p?.targetBand?.writing ?? p?.targetBand?.overall;
  return v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
}
const targetBand = ref<number | null>(null);
const exportOpen = ref(false);
const exportWrap = ref<HTMLElement | null>(null);

let gradeSeq = 0;
let sessionEpoch = 0;
let unmounted = false;
let sessionOwner = currentDraftOwner();
let lastSwitchSeq = cloudSync.accountSwitchSeq;

function isSessionValid(myEpoch: number, myOwner: string | null, mySwitchSeq: number): boolean {
  if (unmounted || myEpoch !== sessionEpoch || draftSessionState.stale) return false;
  if (cloudSync.accountSwitchSeq !== mySwitchSeq) return false;
  const nowOwner = currentDraftOwner();
  if (myOwner !== nowOwner) return false;
  const rec = reconcileDraftOwner();
  if (!rec.allowed || rec.switched) return false;
  if (myOwner?.startsWith("acct:") && rec.owner !== myOwner) return false;
  return true;
}

watch(
  () => [authState.status, authState.user?.id ?? "", authState.user?.phone ?? "", cloudSync.accountSwitchSeq, draftSessionState.stale] as const,
  ([_st, _uid, _phone, switchSeq, stale]) => {
    const nextOwner = currentDraftOwner();
    const seqChanged = switchSeq !== lastSwitchSeq;
    lastSwitchSeq = switchSeq;
    if (stale || seqChanged || nextOwner !== sessionOwner) {
      sessionOwner = nextOwner;
      sessionEpoch += 1;
      gradeSeq += 1;
      s.grading = false;
      s.gErr = "";
      s.saveErr = "";
      s.histSyncErr = "";
      targetBand.value = null;
      exportOpen.value = false;
    }
  },
  { flush: "sync" }
);

function onDocClick(ev: MouseEvent) {
  if (!exportOpen.value) return;
  const el = exportWrap.value;
  if (el && ev.target instanceof Node && !el.contains(ev.target)) {
    exportOpen.value = false;
  }
}
function onDocKey(ev: KeyboardEvent) {
  if (exportOpen.value && ev.key === "Escape") {
    exportOpen.value = false;
  }
}

onBeforeUnmount(() => {
  unmounted = true;
  sessionEpoch += 1;
  gradeSeq += 1;
  if (typeof document !== "undefined") {
    document.removeEventListener("mousedown", onDocClick);
    document.removeEventListener("keydown", onDocKey);
  }
});

function buildHistoryRecord(band?: number | null): WRecord | null {
  const uid = s.unitId || s.unit?.id || s.hist[0]?.unitId || "";
  if (!uid) return null;
  return {
    attemptId: id,
    unitId: String(uid),
    title: String(s.unit?.titleZh || s.unit?.title || ""),
    task: task.value,
    words: countWords(s.text),
    at: s.at || new Date().toISOString(),
    elapsed: s.elapsed,
    ...(band != null ? { band } : {})
  };
}

async function retryHistorySync() {
  if (s.histSyncing) return;
  const rec = buildHistoryRecord(s.grade?.overallBand ?? null);
  if (!rec) return;
  const myEpoch = sessionEpoch;
  const myOwner = currentDraftOwner();
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
  s.histSyncing = true;
  try {
    await addHistory(rec);
    if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
    s.histSyncErr = "";
    const latest = await readHistoryStrict().catch(() => null);
    if (latest && isSessionValid(myEpoch, myOwner, mySwitchSeq)) {
      s.hist = latest.filter((h) => h.unitId === rec.unitId);
    }
    toast("已补存到写作记录列表", "ok");
  } catch (e: any) {
    if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
    s.histSyncErr = isWritingOwnershipError(e)
      ? "当前账号状态已变化，暂未能写入记录列表，请确认账号或刷新后重试。"
      : `暂时未能写入记录列表（${friendlyError(e, "请稍后重试")}）。`;
  } finally {
    if (!unmounted && myEpoch === sessionEpoch) s.histSyncing = false;
  }
}

onMounted(async () => {
  if (typeof document !== "undefined") {
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onDocKey);
  }
  refreshAi();
  const myEpoch = sessionEpoch;
  const myOwner = currentDraftOwner();
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  if (targetBand.value == null && typeof (coach as any)?.getProfile === "function") {
    Promise.resolve((coach as any).getProfile()).then((p) => {
      if (isSessionValid(myEpoch, myOwner, mySwitchSeq)) {
        targetBand.value = readTargetBand(p?.profile !== undefined ? p.profile : p);
      }
    }).catch(() => null);
  }
  try {
    const r = await api.get<any>(`/practice/v1/units/writing/attempts/${id}/review`);
    if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
    s.unit = r.unit;
    s.unitId = String(r.attempt?.unitId || r.unit?.id || "");
    s.part = r.parts?.find((p: WPart) => p.id === r.attempt?.partId) || r.parts?.[0] || null;
    s.text = r.answerText || ""; s.elapsed = r.attempt?.elapsedSeconds || 0; s.at = r.attempt?.submittedAt || "";
    s.grade = await getGrade(id);
    if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
    try {
      const allHist = await readHistoryStrict();
      if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
      s.hist = allHist.filter((h) => h.unitId === s.unitId);
      // 恢复路径：若本次作文已成功提交（能正常打开复盘），但此前 writing-history 保存失败或被拒导致列表缺失，则在同账号下安全补存
      if (!allHist.some((h) => h.attemptId === id)) {
        const rec = buildHistoryRecord(s.grade?.overallBand ?? null);
        if (rec) {
          try {
            await addHistory(rec);
            if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
            const refreshed = await readHistoryStrict().catch(() => null);
            if (refreshed && isSessionValid(myEpoch, myOwner, mySwitchSeq)) {
              s.hist = refreshed.filter((h) => h.unitId === s.unitId);
            }
          } catch (histErr: any) {
            if (isSessionValid(myEpoch, myOwner, mySwitchSeq)) {
              s.histSyncErr = isWritingOwnershipError(histErr)
                ? "这篇作文已提交保存，但账号状态变化导致未写入记录列表。"
                : "这篇作文已提交保存，但暂时未能写入记录列表。";
            }
          }
        }
      }
    } catch {
      if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
      s.hist = (await history()).filter((h) => h.unitId === s.unitId);
    }
  } catch (e: any) {
    if (!unmounted && myEpoch === sessionEpoch) s.error = friendlyError(e, "暂时无法打开这篇写作复盘，请稍后重试。");
  }
  if (!unmounted && myEpoch === sessionEpoch) s.loading = false;
});
const task = computed(() => taskOf(s.part || undefined));
// 改卷状态：AI 一返回结果就结束“改卷中”，保存结果和历次分数在后面做，不再拖住按钮；
// 重新改卷时旧结果留着，顶部横条说明正在重改；失败时横条给出原因和「重试」，按钮恢复可点。
const needCode = () => needsLogin();
async function grade() {
  if (!s.part || s.grading) return;
  const myEpoch = sessionEpoch;
  const myOwner = currentDraftOwner();
  const mySwitchSeq = cloudSync.accountSwitchSeq;
  if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
  // 结果和错误都显示在「AI 改卷」页签里；从「参考范文」页签点顶栏按钮时先切回来，免得失败了什么也看不到
  s.tab = "grade";
  // 没登录（或旧外壳没填 / 填错访问码）：不发请求，直接说明并弹出登录窗口（R1 4.4：以前约 3.5 秒后按钮变「重试改卷」、没有任何提示）
  if (aiState.status !== "ready") await refreshAi().catch(() => null);
  if (!isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
  if (needCode()) {
    s.gErr = aiState.status === "needs_code" ? "还没有填访问码，填好后就能 AI 改卷" : aiState.status === "invalid_code" ? "访问码不正确或已失效，重新填写后就能 AI 改卷" : aiErrorText({ code: aiState.status === "legacy_retired" ? "AI_LEGACY_RETIRED" : "AI_LOGIN_REQUIRED" });
    openAccessCode(); return;
  }
  const my = ++gradeSeq;
  s.grading = true; s.gErr = ""; s.saveErr = ""; s.quota = null;
  let g: Grade | null = null;
  try {
    const imgs = images(s.part); const chart = task.value === "task1" ? chartText(s.part) : "";
    g = await ai.gradeWriting({ task: task.value, question: promptText(s.part), answerText: s.text, ...(chart ? { chartDescription: chart } : imgs.length ? { chartDescription: "（题目附图，图表数据见题干；如有需要请按考生描述判断）" } : {}) });
  } catch (e: any) {
    if (my === gradeSeq && isSessionValid(myEpoch, myOwner, mySwitchSeq)) {
      s.gErr = aiErrorText(e, " AI 改卷");
      noteAiError(e); // 登录/访问码类错误同步到全局状态（各条调用路径都一样），下面才能判断要不要弹登录窗口
      // 额度用完（S8）：内联提示块，不弹窗、不 toast；作文已自动存在本机
      if (e?.code === "AI_QUOTA_EXCEEDED") s.quota = { feature: "writing", ...(e?.data || {}) };
      else if (needCode()) openAccessCode(); else toast(`AI 改卷没有成功：${s.gErr}`, "error");
    }
  }
  finally { if (my === gradeSeq && !unmounted && myEpoch === sessionEpoch) s.grading = false; }
  if (!g || my !== gradeSeq || !isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
  s.grade = g; s.sel = -1;
  try {
    await saveGrade(id, g);
    if (my !== gradeSeq || !isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
    const fallbackRec = buildHistoryRecord(g.overallBand);
    await setBand(id, g.overallBand, fallbackRec ?? undefined);
    if (my !== gradeSeq || !isSessionValid(myEpoch, myOwner, mySwitchSeq)) return;
    s.histSyncErr = "";
    const uid = s.unitId || s.unit?.id || s.hist[0]?.unitId;
    s.hist = (await history()).filter((h) => h.unitId === uid);
  } catch (e: any) {
    if (my === gradeSeq && isSessionValid(myEpoch, myOwner, mySwitchSeq)) {
      s.saveErr = isWritingOwnershipError(e)
        ? "当前账号状态已变化，本次改卷结果未写入本机记录，请确认账号或刷新后重试。"
        : `这次改卷结果没能保存到本机（${friendlyError(e, "请稍后重试")}），关掉页面后需要重新改卷。`;
    }
  }
}
const LABELS: Record<string, string> = { taskAchievement: "任务完成", taskResponse: "任务回应", coherenceAndCohesion: "连贯与衔接", lexicalResource: "词汇丰富度", grammaticalRangeAndAccuracy: "语法多样性与准确性" };
const TYPES: Record<string, string> = { grammar: "语法", vocabulary: "用词", lexical: "用词", logic: "逻辑", coherence: "衔接", spelling: "拼写", task: "切题", punctuation: "标点" };
// 作文切成片段：批注区间高亮。批注可以重叠（整句批注里再套用词批注），按所有起止点切段，
// 每段记下覆盖它的全部批注；点击时选最具体（最短）的那条，再点同一处在重叠的批注之间轮换。
const segs = computed(() => {
  const t = s.text; const anns = (s.grade?.annotations || []).map((a, i) => ({ ...a, i })).filter((a) => a.end > a.start && a.start >= 0 && a.end <= t.length);
  const cuts = [...new Set([0, t.length, ...anns.flatMap((a) => [a.start, a.end])])].sort((a, b) => a - b);
  const out: { text: string; anns: number[]; type?: string }[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a0 = cuts[k], a1 = cuts[k + 1];
    const cover = anns.filter((a) => a.start <= a0 && a.end >= a1).sort((x, y) => (x.end - x.start) - (y.end - y.start));
    const prev = out[out.length - 1];
    if (prev && !cover.length && !prev.anns.length) { prev.text += t.slice(a0, a1); continue; }
    out.push({ text: t.slice(a0, a1), anns: cover.map((a) => a.i), type: cover[0]?.type });
  }
  return out;
});
function clickSeg(list: number[]) { const k = list.indexOf(s.sel); pick(list[k >= 0 ? (k + 1) % list.length : 0]); }
function pick(i: number) { s.sel = i; reveal(document.getElementById(`ann-${i}`), { block: "nearest", behavior: "smooth", margin: 8 }); reveal(document.querySelector(`.essay-view [data-ann~="${i}"]`), { block: "center", behavior: "smooth" }); }
const words = computed(() => countWords(s.text));
const attemptTrend = computed(() => buildAttemptTrend(s.hist, id));

function buildCurrentMarkdown(): string {
  return buildWritingMarkdownReport({
    title: String(s.unit?.titleZh || s.unit?.title || "写作复盘"),
    task: task.value,
    submittedAt: s.at,
    elapsedSeconds: s.elapsed,
    prompt: s.part ? promptText(s.part) : "",
    essay: s.text,
    grade: s.grade,
    targetBand: targetBand.value,
    history: s.hist,
    attemptId: id
  });
}

function exportMarkdown() {
  exportOpen.value = false;
  const title = String(s.unit?.titleZh || s.unit?.title || "写作复盘");
  const md = buildCurrentMarkdown();
  const filename = buildReportFilename(title, task.value, s.at);
  const ok = downloadMarkdownFile(filename, md);
  if (ok) toast("已导出 Markdown 批改报告", "ok");
  else toast("当前环境不支持文件下载，请使用复制报告", "info");
}

async function copyMarkdown() {
  exportOpen.value = false;
  const md = buildCurrentMarkdown();
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(md);
      toast("已复制 Markdown 复盘档案", "ok");
      return;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = md;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    toast(ok ? "已复制 Markdown 复盘档案" : "复制失败，请稍后重试", ok ? "ok" : "error");
  } catch {
    toast("复制失败，请稍后重试", "error");
  }
}

function printReport() {
  exportOpen.value = false;
  if (typeof window !== "undefined" && typeof window.print === "function") {
    window.print();
  }
}

function fmtDelta(d: number | null): string {
  if (d == null) return "";
  if (Math.abs(d) < 0.001) return "持平";
  return d > 0 ? `+${d.toFixed(1)}` : d.toFixed(1);
}
</script>

<template>
  <div class="review wreview">
    <header class="rv-bar drag">
      <button class="exit-btn" :title="back.text" @click="router.push(back.to)"><Icon name="arrow-l" size="sm" />{{ back.text }}</button>
      <h1 class="serif ellipsis">{{ s.unit?.titleZh || s.unit?.title || "写作复盘" }}</h1>
      <span class="tag outline">{{ task === "task1" ? "Task 1" : "Task 2" }}</span>
      <div class="score-strip"><span class="row gap-1 muted-2"><Icon name="clock" size="sm" />用时 {{ fmtDuration(s.elapsed) }}</span><span class="muted-2 num">{{ words }} 词</span><span class="muted num">{{ dateTime(s.at) }}</span></div>
      <span class="grow" />
      <RecordReviewMark v-if="!s.loading && !s.error" :ids="[id]" what="这篇作文" />
      <div v-if="!s.loading && !s.error" ref="exportWrap" class="wr-export-wrap no-drag">
        <button
          type="button"
          class="btn sm wr-export-btn"
          aria-haspopup="menu"
          :aria-expanded="exportOpen"
          data-wr-export-trigger
          @click="exportOpen = !exportOpen"
        >
          <Icon name="download" size="sm" />导出报告<Icon name="chev-d" size="xs" />
        </button>
        <div v-if="exportOpen" class="pop menu wr-export-menu" role="menu" aria-label="导出批改报告">
          <div class="menu-label">复盘档案导出</div>
          <button type="button" class="menu-item" role="menuitem" data-wr-export="md" @click="exportMarkdown">
            <Icon name="download" size="sm" />
            <span>导出 Markdown 档案 (.md)</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" data-wr-export="copy-md" @click="copyMarkdown">
            <Icon name="text" size="sm" />
            <span>复制 Markdown 完整报告</span>
          </button>
          <div class="menu-sep" />
          <button type="button" class="menu-item" role="menuitem" data-wr-export="print" @click="printReport">
            <Icon name="book" size="sm" />
            <span>打印 / 另存为 PDF</span>
          </button>
        </div>
      </div>
      <button v-if="s.unit" class="btn sm" @click="router.push({ path: `/write/${s.unit.id}`, query: { fresh: '1', from: back.from } })"><Icon name="refresh" size="sm" />再写一次</button>
      <button class="btn primary sm g-btn" :disabled="s.grading || !s.text.trim()" @click="grade"><Icon :name="s.gErr && !s.grading ? 'refresh' : 'spark'" size="sm" />{{ s.grading ? "AI 改卷中…" : s.gErr && !s.grade ? "重试改卷" : s.grade ? "重新改卷" : "AI 改卷" }}</button>
    </header>
    <div v-if="!s.loading && !s.error" class="wr-print-head" aria-hidden="true">
      <h1 class="serif">{{ s.unit?.titleZh || s.unit?.title || "雅思写作复盘报告" }}</h1>
      <p class="num">
        {{ task === "task1" ? "Task 1 · 小作文" : "Task 2 · 大作文" }} · {{ words }} 词 · 用时 {{ fmtDuration(s.elapsed) }} · {{ dateTime(s.at) }}
        <template v-if="s.grade"> · {{ bandLine(s.grade) }}</template>
      </p>
    </div>
    <div v-if="todayLeft != null" class="today-band">
      <Icon name="check" size="sm" /><span>这是「今天」计划里的练习</span><span class="grow" />
      <button class="btn sm" @click="router.push(back.to)">回到今天（{{ todayLeft ? `还剩 ${todayLeft} 项` : "今天的任务都完成了" }}）<Icon name="chev-r" size="xs" /></button>
    </div>
    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 36%; height: 26px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="打不开这篇作文" :body="s.error"><button class="btn primary" @click="router.push(back.to)">{{ back.text }}</button></EmptyState>
    <div v-else class="rv-body">
      <section class="rv-passage w-left">
        <div class="rv-scroll selectable">
          <div v-if="s.part" class="w-q"><div class="label">题目</div><p v-for="(p, i) in promptText(s.part).split(/\n\n/)" :key="i">{{ p }}</p><ZoomImage v-for="src in images(s.part)" :key="src" :src="src" class="w-img" /></div>
          <div class="label">我的作文</div>
          <div class="essay-view"><template v-for="(g, i) in segs" :key="i"><mark v-if="g.anns.length" :data-ann="g.anns.join(' ')" class="ann" :class="[`k-${g.type}`, { on: g.anns.includes(s.sel), multi: g.anns.length > 1 }]" tabindex="0" role="button" :aria-pressed="g.anns.includes(s.sel)" :aria-label="g.anns.length > 1 ? `批注片段（共 ${g.anns.length} 条，按回车切换）` : '查看此处批注'" :title="g.anns.length > 1 ? `这里有 ${g.anns.length} 条批注，再点一次切换` : undefined" @click="clickSeg(g.anns)" @keydown.enter.prevent="clickSeg(g.anns)" @keydown.space.prevent="clickSeg(g.anns)">{{ g.text }}</mark><template v-else>{{ g.text }}</template></template></div>
        </div>
      </section>
      <section class="rv-q w-right">
        <div class="cards">
          <div v-if="s.histSyncErr" class="g-note err"><Icon name="info" size="sm" /><span class="grow">{{ s.histSyncErr }}</span><button class="btn sm" :disabled="s.histSyncing" @click="retryHistorySync">{{ s.histSyncing ? "补存中…" : "补存到记录列表" }}</button></div>
          <div v-if="hasRef(s.part)" class="seg wr-tabs"><button :class="{ on: s.tab === 'grade' }" @click="s.tab = 'grade'"><Icon name="spark" size="sm" />AI 改卷<em v-if="s.grade">约 {{ fmtBand(s.grade.overallBand) }}</em></button><button :class="{ on: s.tab === 'ref' }" @click="s.tab = 'ref'"><Icon name="book" size="sm" />参考范文</button></div>
          <WritingReference v-if="s.tab === 'ref' && s.part?.reference" :data="s.part.reference" :task="task" essays-open :source="`写作 · ${s.unit?.titleZh || s.unit?.title}`" />
          <template v-else>
          <div v-if="!s.grade" class="card g-empty">
            <div class="ai-empty-ic"><Icon name="spark" size="lg" /></div>
            <h3 class="serif">AI 改卷</h3>
            <p>按雅思写作四项评分标准给出分项分与总分、逐句批注、保持原意升一档的改写范文和提分清单。</p>
            <p v-if="s.grading" class="row gap-2 muted"><span class="typing"><i /><i /><i /></span>正在批改，通常需要 20–60 秒</p>
            <AiGate v-else-if="s.quota" compact :quota="s.quota" />
            <p v-else-if="s.gErr" class="err-t">{{ s.gErr }}<button v-if="needsLogin()" type="button" class="link" @click="openAccessCode"> · {{ authState.supported ? "登录" : "填访问码" }}</button></p>
            <QuotaChips v-if="authState.quota && !s.grading && !s.quota && authState.status === 'signedIn'" class="g-quota" :quota="authState.quota" size="sm" />
            <button v-if="!s.grading && !s.quota" class="btn primary" :disabled="!s.text.trim()" @click="grade"><Icon :name="s.gErr ? 'refresh' : 'spark'" size="sm" />{{ s.gErr ? "重试" : "开始 AI 改卷" }}</button>
            <p class="disc">AI 评分仅供参考</p>
            <button v-if="hasRef(s.part)" class="btn ghost sm" @click="s.tab = 'ref'"><Icon name="book" size="sm" />先看参考范文</button>
          </div>
          <template v-else>
            <div v-if="s.grading" class="g-note busy"><span class="typing"><i /><i /><i /></span><span class="grow">正在重新改卷，通常需要 20–60 秒。完成前先显示上一次的结果。</span></div>
            <div v-else-if="s.gErr" class="g-note err"><Icon name="info" size="sm" /><span class="grow">重新改卷没有成功：{{ s.gErr.replace(/[。.]$/, "") }}。下面仍是上一次的结果。</span><button v-if="needsLogin()" type="button" class="link" @click="openAccessCode">{{ authState.supported ? "登录" : "填访问码" }}</button><button v-if="!s.quota" class="btn sm" @click="grade"><Icon name="refresh" size="sm" />重试</button></div>
            <div v-if="s.saveErr" class="g-note err"><Icon name="info" size="sm" /><span class="grow">{{ s.saveErr }}</span></div>
            <div class="card g-band">
              <div class="band-big"><span class="bb-k">估分</span><b class="serif num">{{ fmtBand(s.grade.overallBand) }}</b><span v-if="rangeText(s.grade)" class="bb-r num">{{ rangeText(s.grade) }}</span></div>
              <div class="crits">
                <div v-for="(v, k) in s.grade.scores" :key="k" class="crit fuzzy"><span>{{ LABELS[k] || k }}</span><div class="bar"><i :style="{ width: ((v ?? 0) / 9) * 100 + '%' }" /></div><b class="num">{{ critText(v) }}</b></div>
              </div>
            </div>
            <p class="band-note"><Icon name="info" size="xs" />{{ bandLine(s.grade) }}。{{ BAND_NOTE }}。</p>
            <BandRadarMini
              :scores="s.grade.scores"
              :task="task"
              :overall-band="s.grade.overallBand"
              :target-band="targetBand"
              :criterion-feedback="s.grade.criterionFeedback"
            />
            <div v-if="s.grade.criterionFeedback && Object.keys(s.grade.criterionFeedback).length" class="card g-sec"><div class="label">四项讲评</div>
              <div v-for="(f, k) in s.grade.criterionFeedback" :key="k" class="cf-row"><b>{{ LABELS[k] || k }}<span class="muted num">{{ critText(f.band) }}</span></b><p>{{ f.comment }}</p><p v-if="f.nextBandAction" class="sugg-t">下一步：{{ f.nextBandAction }}</p></div>
            </div>
            <div class="card g-sec"><div class="label">逐句批注 · {{ s.grade.annotations.length }} 处</div>
              <button v-for="(a, i) in s.grade.annotations" :id="`ann-${i}`" :key="i" class="ann-row" :class="{ on: s.sel === i }" @click="pick(i)">
                <span class="tag" :class="`k-${a.type}`">{{ TYPES[a.type] || a.type }}</span>
                <div><p class="q-src">“{{ s.text.slice(a.start, a.end) }}”</p><p>{{ a.comment }}</p><p v-if="a.suggestion" class="sugg-t">建议：{{ a.suggestion }}</p></div>
              </button>
            </div>
            <div class="card g-sec"><div class="label">提分清单</div><ol class="check"><li v-for="(c, i) in s.grade.improvementChecklist" :key="i">{{ c }}</li></ol></div>
            <EssayDiffCompare
              v-if="s.grade.rewrite"
              :original="s.text"
              :rewrite="s.grade.rewrite"
              :reference-expressions="s.part?.reference?.expressions"
              :band-from="s.grade.overallBand"
            />
            <div v-if="s.hist.length >= 2" class="card g-sec wr-trend-card" data-wr-trend>
              <div class="wr-trend-head">
                <div class="label">同题历次进步 · {{ attemptTrend.totalAttempts }} 次作答</div>
                <span
                  v-if="attemptTrend.overallDelta != null"
                  class="tag num"
                  :class="attemptTrend.overallDelta > 0 ? 'ok' : attemptTrend.overallDelta < 0 ? 'warn' : 'outline'"
                >
                  较首次 {{ fmtDelta(attemptTrend.overallDelta) }} 分
                </span>
              </div>
              <div class="wr-trend-strip" role="list" aria-label="同题得分趋势">
                <button
                  v-for="pt in attemptTrend.points"
                  :key="pt.attemptId"
                  type="button"
                  role="listitem"
                  class="wr-trend-node"
                  :class="{ on: pt.isCurrent }"
                  @click="router.replace({ path: `/write/review/${pt.attemptId}`, query: { from: back.from } })"
                >
                  <span class="wr-tn-idx num">第 {{ pt.index }} 次</span>
                  <div class="wr-tn-bar-wrap">
                    <i class="wr-tn-bar" :style="{ width: pt.band != null ? `${Math.max(16, (pt.band / 9) * 100)}%` : '12%' }" :class="{ ungraded: pt.band == null }" />
                  </div>
                  <b class="wr-tn-band num">{{ pt.band != null ? `约 ${fmtBand(pt.band)}` : "未改" }}</b>
                  <span
                    v-if="pt.bandDelta != null"
                    class="wr-tn-delta num"
                    :class="{ up: pt.bandDelta > 0, down: pt.bandDelta < 0 }"
                  >
                    {{ fmtDelta(pt.bandDelta) }}
                  </span>
                </button>
              </div>
              <div class="wr-trend-list">
                <button
                  v-for="pt in [...attemptTrend.points].reverse()"
                  :key="`row-${pt.attemptId}`"
                  type="button"
                  class="hist-row3 wr-hist-row"
                  :class="{ on: pt.isCurrent }"
                  @click="router.replace({ path: `/write/review/${pt.attemptId}`, query: { from: back.from } })"
                >
                  <span class="wr-hr-tag num">#{{ pt.index }}</span>
                  <span class="num">{{ dateTime(pt.at) }}</span>
                  <span class="muted num">{{ pt.words }} 词</span>
                  <span class="muted num wr-hr-time">{{ fmtDuration(pt.elapsed) }}</span>
                  <span class="grow" />
                  <span
                    v-if="pt.bandDelta != null"
                    class="wr-tn-delta num"
                    :class="{ up: pt.bandDelta > 0, down: pt.bandDelta < 0 }"
                  >
                    {{ fmtDelta(pt.bandDelta) }}
                  </span>
                  <b class="num">{{ pt.band != null ? `约 ${fmtBand(pt.band)}` : "未改" }}</b>
                </button>
              </div>
            </div>
            <p class="disc">{{ s.grade.disclaimer || "AI 评分仅供参考" }}<template v-for="l in cleanLimits(s.grade.limitations)" :key="l"> · {{ l }}</template></p>
          </template>
          <div v-if="!s.grade && s.hist.length >= 2" class="card g-sec wr-trend-card" data-wr-trend>
            <div class="wr-trend-head">
              <div class="label">同题历次进步 · {{ attemptTrend.totalAttempts }} 次作答</div>
              <span
                v-if="attemptTrend.overallDelta != null"
                class="tag num"
                :class="attemptTrend.overallDelta > 0 ? 'ok' : attemptTrend.overallDelta < 0 ? 'warn' : 'outline'"
              >
                较首次 {{ fmtDelta(attemptTrend.overallDelta) }} 分
              </span>
            </div>
            <div class="wr-trend-list">
              <button
                v-for="pt in [...attemptTrend.points].reverse()"
                :key="`ug-${pt.attemptId}`"
                type="button"
                class="hist-row3 wr-hist-row"
                :class="{ on: pt.isCurrent }"
                @click="router.replace({ path: `/write/review/${pt.attemptId}`, query: { from: back.from } })"
              >
                <span class="wr-hr-tag num">#{{ pt.index }}</span>
                <span class="num">{{ dateTime(pt.at) }}</span>
                <span class="muted num">{{ pt.words }} 词</span>
                <span class="muted num wr-hr-time">{{ fmtDuration(pt.elapsed) }}</span>
                <span class="grow" />
                <span
                  v-if="pt.bandDelta != null"
                  class="wr-tn-delta num"
                  :class="{ up: pt.bandDelta > 0, down: pt.bandDelta < 0 }"
                >
                  {{ fmtDelta(pt.bandDelta) }}
                </span>
                <b class="num">{{ pt.band != null ? `约 ${fmtBand(pt.band)}` : "未改" }}</b>
              </button>
            </div>
          </div>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
button.link {
  display: inline;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--c-primary-text);
  cursor: pointer;
}

button.link:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.wr-export-wrap {
  position: relative;
  flex: none;
}

.wr-export-btn {
  gap: 5px;
}

.wr-export-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  min-width: 224px;
  z-index: 80;
}

.wr-print-head {
  display: none;
}

.wr-trend-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wr-trend-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.wr-trend-head .label {
  margin-bottom: 0 !important;
}

.wr-trend-strip {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--c-surface-2);
  border: 1px solid var(--c-divider);
}

.wr-trend-node {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) 54px 44px;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  text-align: left;
  font-size: var(--fs-12);
  transition: background var(--dur-fast) var(--ease);
}

.wr-trend-node:hover {
  background: var(--c-hover);
}

.wr-trend-node.on {
  background: var(--c-surface);
  box-shadow: inset 0 0 0 1px var(--c-primary-soft-2);
}

.wr-tn-idx {
  color: var(--c-text-3);
  font-weight: var(--fw-medium);
}

.wr-tn-bar-wrap {
  height: 7px;
  border-radius: var(--r-full);
  background: var(--c-hover);
  overflow: hidden;
}

.wr-tn-bar {
  display: block;
  height: 100%;
  border-radius: var(--r-full);
  background: var(--c-primary);
}

.wr-tn-bar.ungraded {
  background: var(--c-ungraded);
}

.wr-tn-band {
  text-align: right;
  color: var(--c-text);
  font-weight: var(--fw-semibold);
}

.wr-tn-delta {
  text-align: right;
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  color: var(--c-text-3);
  white-space: nowrap;
}

.wr-tn-delta.up {
  color: var(--c-correct-text);
}

.wr-tn-delta.down {
  color: var(--c-wrong-text);
}

.wr-trend-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.wr-hist-row {
  flex-wrap: wrap;
  row-gap: 4px;
}

.wr-hr-tag {
  font-size: var(--fs-11);
  font-weight: var(--fw-semibold);
  color: var(--c-primary-text);
  min-width: 22px;
}

@media (max-width: 720px) {
  .wr-export-wrap {
    order: 2;
  }

  .wr-export-menu {
    right: 0;
    left: auto;
    max-width: calc(100vw - 24px);
  }
}

@media (max-width: 480px) {
  .wr-trend-node {
    grid-template-columns: 46px minmax(0, 1fr) 48px 38px;
    gap: 6px;
  }

  .wr-hr-time {
    display: none;
  }
}

@media print {
  :global(html),
  :global(body),
  :global(#app) {
    height: auto !important;
    overflow: visible !important;
    background: #ffffff !important;
  }

  :global(.sidebar),
  :global(.tabbar),
  :global(.fake-lights),
  :global(.toasts),
  :global(.rv-bar),
  :global(.today-band),
  :global(.wr-tabs),
  :global(.g-note),
  :global(.wr-export-wrap) {
    display: none !important;
  }

  .wreview {
    height: auto !important;
    overflow: visible !important;
    background: #ffffff !important;
  }

  .wr-print-head {
    display: block !important;
    padding: 0 0 14px;
    margin-bottom: 16px;
    border-bottom: 1.5px solid #d9d4c8;
  }

  .wr-print-head h1 {
    font-size: 22px;
    margin-bottom: 6px;
    color: #1f1e1d;
  }

  .wr-print-head p {
    font-size: 12.5px;
    color: #53524e;
  }

  :global(.wreview .rv-body) {
    display: block !important;
    overflow: visible !important;
  }

  :global(.wreview .w-left),
  :global(.wreview .w-right) {
    width: 100% !important;
    min-width: 0 !important;
    flex: none !important;
    background: transparent !important;
  }

  :global(.wreview .rv-scroll),
  :global(.wreview .cards) {
    overflow: visible !important;
    max-height: none !important;
    padding: 0 !important;
  }

  :global(.wreview .card) {
    box-shadow: none !important;
    margin-bottom: 14px;
    border-color: #d9d4c8 !important;
  }

  :global(.wreview .g-band),
  :global(.wreview .ann-row),
  :global(.wreview .cf-row) {
    break-inside: avoid;
  }
}
</style>
