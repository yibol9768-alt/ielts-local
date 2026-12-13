<script setup lang="ts">
// 口语任务复盘：今天 / 计划里做完的口语任务点进来，看这次练习的记录——应用内逐题的转写、录音和 AI 评分，贴回的 ChatGPT 分数与反馈全文。
// 「再练一次」只是页尾的次要链接。地址 /speaking/review?task=<任务 id>&day=<YYYY-MM-DD>&from=today|plan
// 主进程给了实际记录（doneRef.recordIds / 复盘待办的 reviewRecordId）时带 &ids=a,b：按 history[].id 取这几条，不再按话题 + 日期猜。
// 有记录 ID 时页头显示「标为已复盘 / 撤销」（旧外壳没有接口时不显示）。
import { computed, onBeforeUnmount, onMounted, reactive, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import SpkGptHistory from "@/components/speaking/SpkGptHistory.vue";
import SpkAnswerHistory from "@/components/speaking/SpkAnswerHistory.vue";
import SpeakingRubricCard from "@/components/speaking/SpeakingRubricCard.vue";
import { cs, loadCoach, type Task } from "@/lib/coach";
import { openTask, stashedTask } from "@/lib/coach/nav";
import { matchSpeakingRecords } from "@/lib/coach/taskaction";
import { isPasted } from "@/lib/speakback";
import { loadSpeakingRecords, type SpeakingRecord } from "@/lib/speakingRecords";
import { cloudSync } from "@/lib/cloudSync";
import { draftSessionState } from "@/lib/drafts";
import { isSpeakingOwnershipError, speakingSession } from "@/lib/speakingSession";
import { loadSpeaking, setQueue, spk, topicQs } from "@/lib/speaking";
import { fmtBand } from "@/lib/band";
import { dayKey, mdZh } from "@/lib/coach/dates";
import RecordReviewMark from "@/components/coach/RecordReviewMark.vue";

const route = useRoute(); const router = useRouter();
const taskId = String(route.query.task || "");
const from = route.query.from === "plan" ? "plan" : "today";
const wantIds = String(route.query.ids || "").split(",").map((x) => x.trim()).filter(Boolean);
const s = reactive({ loading: true, err: "", canRetry: false, task: null as Task | null, day: (route.query.day ? String(route.query.day) : null) as string | null, recs: [] as SpeakingRecord[] });
let loadSeq = 0;
let unmounted = false;

async function findTask(): Promise<Task | null> {
  const st = stashedTask(taskId); if (st) { s.day = s.day || st.day; return st.task; }
  await loadCoach().catch(() => null);
  const inToday = cs.today?.tasks.find((t) => t.id === taskId); if (inToday) return inToday;
  for (const d of cs.plan?.days || []) { const t = d.tasks.find((x) => x.id === taskId); if (t) { s.day = s.day || d.date; return t; } }
  return null;
}

async function loadReview() {
  const mySeq = ++loadSeq;
  const myEpoch = speakingSession.epoch;
  if (draftSessionState.stale) {
    s.recs = [];
    s.task = null;
    s.loading = false;
    s.err = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
    s.canRetry = false;
    return;
  }
  s.loading = true;
  s.err = "";
  s.canRetry = false;
  try {
    const [t] = await Promise.all([findTask(), spk.loaded ? null : loadSpeaking().catch(() => null)]);
    if (unmounted || mySeq !== loadSeq || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    s.task = t;
    const hist = (await loadSpeakingRecords())?.history || [];
    if (unmounted || mySeq !== loadSeq || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    if (wantIds.length) {
      const byId = hist.filter((r) => r.id && wantIds.includes(String(r.id)));
      if (byId.length || !t) {
        s.recs = byId.sort((a, b) => String(b.at).localeCompare(String(a.at)));
        // 复盘待办打开的是以前的记录：日期按记录写，不按待办所在的今天
        const d = s.recs[0] ? new Date(s.recs[0].at) : null;
        if (d && !Number.isNaN(d.getTime())) s.day = dayKey(d);
        return;
      }
    }
    if (!t) return;
    const g = t.target || {};
    const st = g.speakingSetId ? spk.sets.find((x) => x.setId === String(g.speakingSetId)) : undefined;
    const tp = !st && g.speakingTopicId ? spk.topics.find((x) => x.id === String(g.speakingTopicId)) : undefined;
    const keys = st ? setQueue(st, 0).map((q) => q.key) : tp ? topicQs(tp).map((q) => q.key) : [];
    s.recs = matchSpeakingRecords(t, hist, { keys, day: s.day });
  } catch (e: any) {
    if (unmounted || mySeq !== loadSeq || myEpoch !== speakingSession.epoch) return;
    if (draftSessionState.stale) {
      s.recs = [];
      s.task = null;
      s.err = "当前账号已在其他标签页退出或切换，请刷新页面后查看。";
      s.canRetry = false;
      return;
    }
    s.err = isSpeakingOwnershipError(e)
      ? "当前账号状态正在切换或已变更，请稍后重试。"
      : (e?.message || "暂时无法读取口语复盘记录，请重试。");
    s.canRetry = true;
  } finally {
    if (!unmounted && mySeq === loadSeq && myEpoch === speakingSession.epoch) s.loading = false;
  }
}

watch(
  () => [speakingSession.epoch, draftSessionState.stale] as const,
  () => {
    loadSeq++;
    s.recs = [];
    s.task = null;
    s.err = "";
    s.canRetry = false;
    if (unmounted) return;
    void loadReview();
  },
  { flush: "sync" }
);
watch(
  () => cloudSync.dataVersion,
  () => {
    if (unmounted || draftSessionState.stale) return;
    void loadReview();
  }
);
onMounted(() => { void loadReview(); });
onBeforeUnmount(() => { unmounted = true; loadSeq++; });
const pasted = computed(() => s.recs.filter((r) => isPasted(r)));
const inApp = computed(() => s.recs.filter((r) => !isPasted(r)));
const graded = computed(() => inApp.value.filter((r) => r.band != null));
const avg = computed(() => (graded.value.length ? Math.round((graded.value.reduce((a, r) => a + Number(r.band), 0) / graded.value.length) * 2) / 2 : null));
const title = computed(() => s.task?.titleZh || "口语练习");
/** 页头标记用的记录 ID：只用这页实际显示的、带 id 的记录 */
const markIds = computed(() => s.recs.map((r) => String(r.id || "")).filter(Boolean));
const shown = computed(() => !!s.task || s.recs.length > 0);
const topicId = computed(() => { const g = s.task?.target || {}; return !g.speakingSetId && g.speakingTopicId ? String(g.speakingTopicId) : ""; });
function back() { router.push(`/${from}`); }
function again() { if (s.task) openTask(router, s.task, from); }
</script>

<template>
  <div class="spk spk-trv">
    <div class="toolbar drag">
      <button class="btn ghost sm icon" :title="from === 'plan' ? '返回计划' : '返回今天'" :aria-label="from === 'plan' ? '返回计划' : '返回今天'" @click="back"><Icon name="chev-l" /></button>
      <h1 class="serif ellipsis">口语复盘</h1>
      <span class="grow" />
      <RecordReviewMark v-if="!s.loading && markIds.length" :ids="markIds" what="这次口语" />
    </div>
    <div class="spk-scroll">
      <div v-if="s.loading" class="spk-trv-inner"><div class="skel" style="height: 120px; border-radius: 18px" /></div>
      <div v-else-if="s.err && !shown" class="spk-trv-inner">
        <div class="spk-panel">
          <p class="err-t" role="alert">{{ s.err }}</p>
          <div style="margin-top: 10px; display: flex; gap: 8px">
            <button v-if="s.canRetry" type="button" class="btn primary sm" @click="loadReview">重试</button>
            <button type="button" class="btn sm" @click="back">返回</button>
          </div>
        </div>
      </div>
      <EmptyState v-else-if="!shown" icon="info" title="找不到这项任务" body="计划可能已经重新生成。"><button class="btn primary" @click="back">返回</button></EmptyState>
      <div v-else class="spk-trv-inner">
        <p v-if="s.err" class="err-t" role="alert">{{ s.err }}<button v-if="s.canRetry" type="button" class="btn sm" style="margin-left: 8px" @click="loadReview">重试</button></p>
        <header class="spk-trv-hero">
          <span v-if="s.task?.status === 'done' || !s.task" class="spk-tag spk-tag-primary"><Icon name="check" size="xs" />已完成</span>
          <h2 class="serif">{{ title }}</h2>
          <p class="muted-2">{{ s.day ? `${mdZh(s.day)} · ` : "" }}{{ inApp.length ? `应用内答了 ${inApp.length} 题` : "" }}{{ inApp.length && pasted.length ? " · " : "" }}{{ pasted.length ? `贴回 ${pasted.length} 次反馈` : "" }}{{ !inApp.length && !pasted.length ? "这次没有留下作答记录" : "" }}</p>
          <div v-if="avg != null || pasted.length" class="spk-trv-stats">
            <span v-if="pasted.length"><em>ChatGPT 总分</em><b class="num">{{ fmtBand(pasted[0].band) }}</b></span>
            <span v-if="avg != null"><em>应用内平均</em><b class="num">约 {{ fmtBand(avg) }}</b></span>
          </div>
        </header>

        <SpeakingRubricCard
          v-if="s.recs.length"
          :title="title"
          :date-label="s.day ? mdZh(s.day) : ''"
          :records="s.recs"
        />

        <section v-if="pasted.length" class="spk-panel spk-gpt-hist">
          <div class="spk-gpt-hist-head"><div class="grow"><b>贴回的分数和反馈</b><p class="muted">点开看四项分和反馈全文</p></div></div>
          <SpkGptHistory :recs="pasted" :max="3" :show-title="false" />
        </section>

        <section v-if="inApp.length" class="spk-panel spk-gpt-hist">
          <div class="spk-gpt-hist-head"><div class="grow"><b>逐题作答</b><p class="muted">点开看转写、回放录音</p></div></div>
          <SpkAnswerHistory :records="inApp" :limit="20" />
        </section>

        <EmptyState v-if="!inApp.length && !pasted.length" icon="history" title="这次没有可看的记录" body="手动打勾的任务、只复制给 ChatGPT 没贴回的练习，应用里都没有作答记录。" />

        <footer class="spk-trv-foot">
          <RouterLink v-if="topicId" class="spk-trv-link" :to="{ path: `/speaking/t/${encodeURIComponent(topicId)}`, query: { from, focus: 'history' } }">这个话题的全部记录</RouterLink>
          <span class="grow" />
          <button v-if="s.task" class="btn ghost sm spk-trv-again" @click="again"><Icon name="refresh" size="sm" />再练一次</button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.spk-trv .toolbar { padding-left: 16px; gap: 8px; }
.spk-trv .toolbar h1 { font-size: var(--fs-15); margin-left: 2px; }
.spk-trv-inner { max-width: 900px; margin: 0 auto; padding: 24px 32px 64px; display: flex; flex-direction: column; gap: 14px; }
.spk-trv-hero h2 { font-size: 28px; font-weight: 500; margin: 10px 0 4px; line-height: 1.25; }
.spk-trv-hero .spk-tag { display: inline-flex; align-items: center; gap: 4px; }
.spk-trv-stats { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.spk-trv-stats span { display: inline-flex; align-items: baseline; gap: 8px; padding: 6px 12px; border-radius: 12px; background: var(--c-surface-3); }
.spk-trv-stats em { font-style: normal; font-size: var(--fs-12); color: var(--c-text-2); }
.spk-trv-stats b { font-family: var(--font-display); font-size: 22px; color: var(--c-primary-text); }
.spk-trv-foot { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 4px; }
.spk-trv-link { font-size: var(--fs-13); color: var(--c-primary-text); }
.spk-trv-again { color: var(--c-text-2); }
@media (max-width: 720px) {
  .spk-trv-inner { padding: 16px 16px 48px; }
  .spk-trv-hero h2 { font-size: 22px; }
}
@media print {
  .spk-trv .toolbar,
  .spk-trv-foot { display: none !important; }
  .spk-trv-inner { padding: 0; max-width: none; }
}
</style>
