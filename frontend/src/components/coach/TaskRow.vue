<script setup lang="ts">
// 一行任务。主标题用原题标题（英文，和打开后看到的一致），副行写「科目 · 分钟 · 中文名 · …」。
// 主按钮按状态：没做「开始」、做了一部分「继续」（口语从第一道没答的题接着练）、做完「复盘」（阅读听力 → 最近一次交卷的解析，
// 写作 → 最近一次批改，口语 → 这次练习的记录）。「再练一次」只作为复盘行里的小链接。单词、组卷模考做完仍是「再练一次」。
// 后端有 setTaskStatus 时，口语等应用拿不到记录的任务可以手动打勾。
import { computed, reactive, ref, watch } from "vue";
import { useRouter, type RouteLocationRaw } from "vue-router";
import Icon from "../ui/Icon.vue";
import { api } from "@/lib/api";
import { coach, KIND, needsMaterial, refreshToday, type Task } from "@/lib/coach";
import { openTask, openTaskMain, type Back } from "@/lib/coach/nav";
import {
  isOfflineNow,
  isWebMode,
  missingTaskRowCopy,
  resolveMissingTaskAction,
  resolveSpeakingCopyGuidance,
  type GuidanceAction,
  type MaterialGuidance,
  type MaterialSnapshot
} from "@/lib/coach/practiceNav";
import { ACTION_ZH, doneRefOk, reviewRecordOf, taskAction } from "@/lib/coach/taskaction";
import { taskStatusInput } from "@/lib/coach/manual";
import { allUnits, findUnit, lib, loadLibrary } from "@/lib/library";
import { stripVersion } from "@/lib/coach/title";
import { loadSpeaking, randomMock, setQueue, spk, topicQs } from "@/lib/speaking";
import { copyPack, fromQueue, fromSetRun, fromTopic, type PackCtx, type PackSrc } from "@/lib/speakpack";
import SpkPasteBack from "../speaking/SpkPasteBack.vue";
import type { BackCtx } from "@/lib/speakback";
import { toast } from "@/lib/overlay";
import { fmtMinutes } from "@/lib/format";

defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{ task: Task; readonly?: boolean; back?: Back; /** 任务所在日期（口语复盘按这一天找记录） */ day?: string | null }>(), { back: "today", day: null });
const router = useRouter();
const k = computed(() => KIND[props.task.kind] || KIND.review);
const busy = defineModel<boolean>("busy", { default: false });
const hasReviewRef = computed(() => !!reviewRecordOf(props.task) || doneRefOk(props.task.doneRef));
const missing = computed(() => !hasReviewRef.value && needsMaterial(props.task));

const probe = reactive({ speakingErr: "", writingErr: "", writingAvailable: null as boolean | null });
const copying = ref(false);
const notice = ref<MaterialGuidance | null>(null);
const noticeKind = ref<"task" | "gpt" | null>(null);
watch(() => props.task.id, () => {
  notice.value = null;
  noticeKind.value = null;
  probe.speakingErr = "";
  probe.writingErr = "";
  probe.writingAvailable = null;
});

function buildSnapshot(extra: Partial<MaterialSnapshot> = {}): MaterialSnapshot {
  void lib.stamp;
  return {
    isWeb: isWebMode(),
    online: !isOfflineNow(),
    libLoaded: lib.loaded,
    libError: lib.error,
    albums: lib.albums,
    units: allUnits(),
    speakingLoaded: spk.loaded,
    speakingTopicsCount: spk.topics.length,
    speakingSetsCount: spk.sets.length,
    speakingError: probe.speakingErr,
    writingAvailable: probe.writingAvailable,
    writingError: probe.writingErr,
    ...extra
  };
}

async function reloadSpeakingForced(): Promise<void> {
  // speaking.ts 在 lib.packs 非空且 loadedSig 未变时 loadSpeaking(true) 不会重拉题包，临时重置 spk.loaded 触发真实重拉
  spk.loaded = false;
  await loadSpeaking(true).catch(() => null);
}

async function probeSpeakingSets(): Promise<string> {
  if (isOfflineNow()) return "连不上服务器，请检查网络后重试";
  let setsErr = "";
  let bridgeErr = "";
  try {
    const r = await api.get<{ sets?: any[] }>("/local/speaking/sets");
    if (Array.isArray(r?.sets) && r.sets.length && !spk.topics.length && !spk.sets.length) {
      await reloadSpeakingForced();
    }
  } catch (e: any) {
    const msg = String(e?.message || "");
    const code = String(e?.code || "");
    if (!(!isWebMode() && spk.source === "bridge" && (/404/.test(code) || /404/.test(msg)))) {
      setsErr = msg || "口语题库暂时加载失败";
    }
  }
  const bridgeTopics = (window.trainer as any)?.speaking?.topics;
  if (isWebMode() && typeof bridgeTopics === "function" && !spk.topics.length) {
    try {
      const list = await bridgeTopics();
      if (Array.isArray(list) && list.length && !spk.topics.length) {
        await reloadSpeakingForced();
      }
    } catch (e: any) {
      bridgeErr = String(e?.message || "口语题库暂时加载失败");
    }
  }
  return setsErr || bridgeErr;
}

async function probeWriting(): Promise<void> {
  if (isOfflineNow()) {
    probe.writingErr = "连不上服务器，请检查网络后重试";
    return;
  }
  try {
    const { albums } = await import("@/lib/writing");
    const list = await albums();
    probe.writingAvailable = Array.isArray(list) && list.length > 0;
    probe.writingErr = "";
  } catch (e: any) {
    probe.writingErr = String(e?.message || "写作题库暂时加载失败");
  }
}

async function handleMissing(force: boolean) {
  const snap0 = buildSnapshot();
  if (!snap0.isWeb) {
    const res = resolveMissingTaskAction(props.task, snap0);
    await router.push(res.directTo || "/downloads");
    return;
  }
  busy.value = true;
  try {
    if (props.task.kind === "reading" || props.task.kind === "listening") {
      if (force || !lib.loaded || lib.error) await loadLibrary(true).catch(() => null);
      if (force) await refreshToday().catch(() => null);
    } else if (props.task.kind === "speaking") {
      probe.speakingErr = "";
      if (force || !spk.loaded || (!spk.topics.length && !spk.sets.length)) {
        await reloadSpeakingForced();
        if (!spk.topics.length && !spk.sets.length) {
          probe.speakingErr = await probeSpeakingSets();
          if (!probe.speakingErr && (force || !lib.loaded)) await loadLibrary(force).catch(() => null);
        }
      }
      if (force) await refreshToday().catch(() => null);
    } else if (props.task.kind === "writing") {
      probe.writingErr = "";
      await probeWriting();
      if (!probe.writingErr && !probe.writingAvailable && (force || !lib.loaded)) {
        await loadLibrary(force).catch(() => null);
      }
      if (force) await refreshToday().catch(() => null);
    }
    if (!missing.value) {
      notice.value = null;
      noticeKind.value = null;
      await openTaskMain(router, props.task, props.back, props.day, {
        snapshot: () => buildSnapshot(),
        onGuidance: (g2) => { notice.value = g2; noticeKind.value = "task"; }
      });
      return;
    }
    const res = resolveMissingTaskAction(props.task, buildSnapshot());
    if (res.directTo) {
      notice.value = null;
      noticeKind.value = null;
      await router.push(res.directTo);
      return;
    }
    if (res.guidance) {
      notice.value = res.guidance;
      noticeKind.value = "task";
    }
  } finally {
    busy.value = false;
  }
}

async function go() {
  if (props.readonly || busy.value) return;
  if (missing.value) { await handleMissing(false); return; }
  busy.value = true;
  notice.value = null;
  noticeKind.value = null;
  try {
    await openTaskMain(router, props.task, props.back, props.day, {
      snapshot: () => buildSnapshot(),
      onGuidance: (g2) => { notice.value = g2; noticeKind.value = "task"; }
    });
  } finally {
    busy.value = false;
  }
}
const action = computed(() => taskAction(props.task));
// 复盘行的次要入口：照原来的方式重新打开这项任务
async function redo() {
  if (props.readonly || busy.value) return;
  busy.value = true;
  notice.value = null;
  noticeKind.value = null;
  try {
    await openTask(router, props.task, props.back, {
      snapshot: () => buildSnapshot(),
      onGuidance: (g2) => { notice.value = g2; noticeKind.value = "task"; }
    });
  } finally {
    busy.value = false;
  }
}
// 只处理焦点在整行本身时的 Enter/空格；焦点在行内按钮（手动打勾）时交给按钮自己处理，不冒泡成“打开题目”
function key(e: KeyboardEvent) { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } }

// 原题信息：阅读/听力查本地题库，口语查已装口语包
const g = computed(() => props.task.target || {});
if (props.task.kind === "speaking" && !spk.loaded) loadSpeaking().catch(() => null);
const unit = computed(() => { lib.stamp; const id = g.value.unitId || g.value.unitIds?.[0]; return id ? findUnit(String(id)) : undefined; });
const topic = computed(() => (g.value.speakingTopicId ? spk.topics.find((x) => x.id === String(g.value.speakingTopicId)) : undefined));
const segs = computed(() => stripVersion(props.task.titleZh).split(" · ").map((x) => x.trim()).filter(Boolean));
const en = computed(() => {
  const t = stripVersion(unit.value?.title || topic.value?.title || "");
  return t && t !== segs.value[segs.value.length - 1] ? t : "";
});
const title = computed(() => en.value || stripVersion(props.task.titleZh));
const parts = computed(() => {
  const t = props.task; const tg = g.value;
  const out: string[] = [k.value.zh, fmtMinutes(t.minutes)];
  if (en.value) {
    // 原标题里除了中文篇名以外的前缀（重做 / 错题复盘并重做）；“专项 · 题型”由下面的专项字段写
    const pre = segs.value.slice(0, -1).filter((x) => x !== "专项" && x !== tg.questionTypeZh);
    out.push(...pre);
    const zh = stripVersion(unit.value?.titleZh || topic.value?.titleZh || segs.value[segs.value.length - 1]);
    if (zh && zh !== en.value) out.push(zh);
  }
  if (t.detailZh) out.push(t.detailZh);
  if (tg.questionTypeZh) out.push(`专项：${tg.questionTypeZh}`);
  if (t.kind === "vocab" && tg.reviewWords) out.push(`复习至多 ${tg.reviewWords} 个`);
  if (t.kind === "mock") out.push("计时整套，交卷看整套解析");
  return out;
});
const manual = computed(() => !!coach.setTaskStatus && !props.readonly && props.task.kind === "speaking");
const marking = ref(false);
async function mark() {
  if (!coach.setTaskStatus || marking.value) return;
  marking.value = true;
  try { await coach.setTaskStatus(taskStatusInput(props.task)); await refreshToday(); } catch (e: any) { toast(e?.message || "没有保存成功", "error"); } finally { marking.value = false; }
}
// 口语任务：不进作答页也能把这套 / 这个话题复制给 ChatGPT（整套与作答页同样取题，题数一致）
// 同时记下这份资料的题 key（贴回 ChatGPT 反馈时记练过），以及任务自己的题 key（让今天的任务按记录自动打勾）
const gptSrc = (): { src: PackSrc; ctx: PackCtx } | null => {
  const tg = g.value;
  const taskKeys = (Array.isArray(tg.speakingQuestions) ? tg.speakingQuestions : []).map((q: any) => String(q?.key || "")).filter(Boolean);
  const base = { taskId: props.task.id, taskKeys };
  if (tg.speakingSetId) { const st = spk.sets.find((x) => x.setId === String(tg.speakingSetId)); if (st) return { src: fromSetRun(st, 0), ctx: { ...base, keys: setQueue(st, 0).map((q) => q.key) } }; }
  if (topic.value) return { src: fromTopic(topic.value), ctx: { ...base, keys: topicQs(topic.value).map((q) => q.key), topicId: topic.value.id } };
  if (tg.speakingMock && spk.topics.some((x) => x.part === 2)) { const q = randomMock(); return { src: fromQueue(q, "随机模考 · Part 1–3"), ctx: { ...base, keys: q.map((x) => x.key) } }; }
  return null;
};
const showGpt = computed(() => props.task.kind === "speaking" && !props.readonly && !missing.value && !hasReviewRef.value);
const gptDone = ref(false);
async function copyGpt() {
  if (props.readonly || busy.value || copying.value) return;
  copying.value = true;
  notice.value = null;
  noticeKind.value = null;
  probe.speakingErr = "";
  try {
    if (!spk.loaded) await loadSpeaking().catch(() => null);
    let got = gptSrc();
    if (!got) {
      await reloadSpeakingForced();
      got = gptSrc();
    }
    if (!got) {
      const spkErr = await probeSpeakingSets();
      probe.speakingErr = spkErr;
      if (!spkErr) got = gptSrc();
    }
    if (!got) {
      if (isWebMode() && !probe.speakingErr && !spk.topics.length && !spk.sets.length && !lib.loaded) {
        await loadLibrary().catch(() => null);
      }
      const g2 = resolveSpeakingCopyGuidance(buildSnapshot({ speakingError: probe.speakingErr }), { error: probe.speakingErr });
      notice.value = g2;
      noticeKind.value = "gpt";
      toast(g2.body, g2.alert ? "error" : "info");
      return;
    }
    const { src, ctx } = got;
    const ok = await copyPack(src, ctx);
    gptDone.value = ok;
    if (ok) backCtx.value = { title: src.titleZh || src.title, kind: src.kind, ...ctx };
    toast(ok ? `已复制「${src.titleZh || src.title}」，在 ChatGPT App 粘贴发送后点语音按钮开始` : "没能写入剪贴板，可以进入口语页用「预览全文」手动复制", ok ? "ok" : "error", { ms: 4000 });
  } finally {
    copying.value = false;
  }
}

async function retryNotice() {
  if (props.readonly || busy.value || copying.value) return;
  if (noticeKind.value === "gpt") {
    await copyGpt();
    return;
  }
  if (missing.value) {
    await handleMissing(true);
    return;
  }
  busy.value = true;
  try {
    await loadLibrary(true).catch(() => null);
  } finally {
    busy.value = false;
  }
  await go();
}
function goNoticeRoute(to: RouteLocationRaw) {
  notice.value = null;
  noticeKind.value = null;
  router.push(to);
}
function dismissNotice() {
  notice.value = null;
  noticeKind.value = null;
}
function isDownloadLink(act: GuidanceAction): boolean {
  return typeof act.to === "string" && act.to.startsWith("/downloads");
}

// 复制之后：练完把 ChatGPT 的反馈贴回来（存进口语记录，并刷新今天任务的完成状态）
const backCtx = ref<BackCtx | null>(null);
const backOpen = ref(false);
async function onBackSaved() { await refreshToday().catch(() => null); }
const missingCopy = computed(() => missingTaskRowCopy(props.task, buildSnapshot()));
const goText = computed(() => (busy.value ? "打开中…" : missing.value ? missingCopy.value.goText : ACTION_ZH[action.value]));
</script>
<template>
  <div v-bind="$attrs" class="task" :class="[task.status, k.cls, { ro: readonly }]" :role="readonly ? undefined : 'button'" :tabindex="readonly ? undefined : 0" @click="go" @keydown="key">
    <span class="kind-ic"><Icon :name="k.icon" /></span>
    <span class="t-main">
      <span class="t-title ellipsis" :class="{ en: !!en }" :title="title">{{ title }}</span>
      <span class="t-sub">
        <template v-for="(p, i) in parts" :key="i"><span>{{ p }}</span><span v-if="i < parts.length - 1" aria-hidden="true">·</span></template>
        <template v-if="task.progress && task.progress.total && task.status !== 'done'"><span class="bar"><i :style="{ width: (task.progress.done / task.progress.total) * 100 + '%' }" /></span><span class="num">{{ task.progress.done }}/{{ task.progress.total }}</span></template>
        <span v-if="task.status === 'partial' && !task.progress" class="tag warn">做了一部分</span>
        <span v-if="missing" class="tag warn">{{ missingCopy.tag }}</span>
      </span>
    </span>
    <button v-if="showGpt" type="button" class="btn ghost sm t-gpt" :class="{ 't-gpt-done': gptDone }" :disabled="copying" :title="g.speakingSetId || g.speakingMock ? '把这一整套口语复制给 ChatGPT 语音练习' : '把这个话题复制给 ChatGPT 语音练习'" :aria-label="`${gptDone ? '已复制' : '复制'}「${task.titleZh}」给 ChatGPT`" @click.stop="copyGpt"><Icon :name="gptDone ? 'check' : 'chat'" size="sm" /><span class="t-gpt-l">{{ gptDone ? "已复制" : "复制给 ChatGPT" }}</span></button>
    <button v-if="showGpt && gptDone && backCtx" type="button" class="btn sm primary t-back" title="练完了？把整段 ChatGPT 对话贴回来，由应用的 AI 打分" aria-label="贴回练习记录，AI 打分" @click.stop="backOpen = true" @keydown.stop><Icon name="history" size="sm" /><span class="t-gpt-l">贴回打分</span></button>
    <button v-if="!readonly && action === 'review' && task.status === 'done' && task.kind !== 'review' && !missing" type="button" class="t-redo" :title="`重新做一遍「${task.titleZh}」`" :aria-label="`再练一次「${task.titleZh}」`" :disabled="busy" @click.stop="redo" @keydown.stop>再练一次</button>
    <span v-if="!readonly" class="t-go" :class="{ again: action === 'again' }" :data-action="action">{{ goText }}<Icon name="chev-r" size="xs" /></span>
    <button v-if="manual" type="button" class="t-check t-check-btn" :title="task.status === 'done' ? '取消完成' : '我练完了（手动打勾）'" :aria-label="task.status === 'done' ? '取消完成' : '我练完了'" :disabled="marking" @click.stop="mark"><Icon name="check" size="xs" /></button>
    <span v-else class="t-check" :title="task.status === 'done' ? '已完成（按练习记录自动打勾）' : task.status === 'partial' ? '完成了一部分' : '未完成'"><Icon name="check" size="xs" /></span>
    <SpkPasteBack v-if="backOpen && backCtx" :ctx="backCtx" @close="backOpen = false" @saved="onBackSaved" />
  </div>
  <div v-if="notice && !readonly" class="t-fb" :class="{ 't-fb-err': notice.alert }" :role="notice.alert ? 'alert' : 'status'">
    <div class="t-fb-copy">
      <b>{{ notice.title }}</b>
      <p>{{ notice.body }}</p>
    </div>
    <div class="t-fb-acts">
      <template v-for="(act, idx) in notice.actions" :key="idx">
        <button v-if="act.retry" type="button" class="btn sm" :class="{ primary: act.primary }" :disabled="busy || copying" @click="retryNotice"><Icon name="refresh" size="xs" />{{ busy || copying ? "检查中…" : act.label }}</button>
        <RouterLink v-else-if="act.to && isDownloadLink(act)" :to="act.to" class="btn sm" :class="{ primary: act.primary }">{{ act.label }}</RouterLink>
        <button v-else-if="act.to" type="button" class="btn sm" :class="{ primary: act.primary }" @click="goNoticeRoute(act.to)">{{ act.label }}</button>
      </template>
      <button type="button" class="btn ghost sm" @click="dismissNotice">收起</button>
    </div>
  </div>
</template>

<style>
/* 口语任务行的「复制给 ChatGPT」静默次操作：克制低调，不与「开始」抢焦 */
.task .t-gpt { flex: none; color: var(--c-text-3); border-color: transparent; background: transparent; font-weight: 400; padding: 0 8px; box-shadow: none; }
.task .t-gpt:hover { color: var(--c-text); background: var(--c-hover); border-color: transparent; }
.task .t-gpt.t-gpt-done { color: var(--c-correct-text); background: var(--c-correct-soft); border-color: transparent; }
.task .t-back { flex: none; }
/* 复盘行的次要入口「再练一次」：文字链接，比主按钮「复盘」弱 */
.task .t-redo { flex: none; border: 0; background: transparent; padding: 4px 6px; font: inherit; font-size: var(--fs-12); color: var(--c-text-3); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--c-border-strong); cursor: pointer; border-radius: 6px; white-space: nowrap; }
.task .t-redo:hover { color: var(--c-primary-text); background: var(--c-hover); }
/* 行内缺题/报错指引条（展开在任务行下方，不嵌套在 role=button 内，便于键盘 Tab 到达） */
.t-fb { margin: 0 16px 12px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--c-border); background: var(--c-surface-2); display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.t-fb.t-fb-err { border-color: var(--c-wrong-soft); background: var(--c-wrong-soft); }
.t-fb-copy { min-width: 0; }
.t-fb-copy b { display: block; font-size: var(--fs-13); font-weight: 600; color: var(--c-text); line-height: 1.4; }
.t-fb-copy p { margin-top: 4px; font-size: var(--fs-12); color: var(--c-text-2); line-height: 1.55; }
.t-fb-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
/* 行宽较窄（计划页右侧当天面板、窄窗口）：次要入口收起，标题至少一整行可读。按行宽判断，不按窗口宽度 */
.task { container: taskrow / inline-size; }
@container taskrow (max-width: 560px) {
  .task .t-gpt, .task .t-back { width: 32px; padding: 0; justify-content: center; }
  .task .t-gpt .t-gpt-l, .task .t-back .t-gpt-l { display: none; }
  .task .t-redo { display: none; }
  .task:has(.t-gpt) .t-title { white-space: normal; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
}
@media (max-width: 720px) {
  .task .t-gpt, .task .t-back { width: 40px; height: 40px; padding: 0; justify-content: center; }
  .task .t-gpt .t-gpt-l, .task .t-back .t-gpt-l { display: none; }
  /* 窄屏放不下第二个入口：「再练一次」改在复盘页里（解析页「再做一次」、口语复盘「再练一次」、写作复盘） */
  .task .t-redo { display: none; }
  /* 多了一个按钮，标题改为最多两行，不再截成「入门模考 · 第 1 套 · …」 */
  .task:has(.t-gpt) .t-title { white-space: normal; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .t-fb { margin: 0 12px 10px; padding: 10px 12px; }
}
</style>
