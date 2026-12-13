<script setup lang="ts">
// 入门诊断 / 计划首日诊断（四科都不确定，mode "first"）/ 更新诊断：列出要做的整套（听力 P1–4、阅读 P1–3，可选写作 Task 2、口语一组），
// 按练习记录自动打勾；必做的完成后出诊断结果，再按诊断生成（或调整）计划。
import { stripVersion } from "@/lib/coach/title";
import { computed, onBeforeUnmount, onMounted, reactive } from "vue";
import { useRouter } from "vue-router";
import Icon from "../ui/Icon.vue";
import { CH_LABEL, coach, cs, diagnosisFromBackend, diagnosticAvailability, diagProgress, diagState, findingWeakAreas, KIND, saveDiagState, setPlan, type Analysis, type DiagPlan, type DiagStep, type Plan, type Task } from "@/lib/coach";
import { openTask } from "@/lib/coach/nav";
import { allUnits, lib } from "@/lib/library";
import { aiState } from "@/lib/ai";
import { toast } from "@/lib/overlay";
import { fmtBand, fmtMinutes, fmtRatio } from "@/lib/format";
import { IS_WEB } from "@/web/session";

const props = defineProps<{ mode: "start" | "first" | "update"; back: "today" | "stats" | "diagnosis" }>();
const emit = defineEmits<{ planned: [plan: Plan]; finished: [a: Analysis]; cancel: [] }>();
const router = useRouter();
const isWeb = computed(() => IS_WEB || Boolean((window.trainer as any)?.web));
const s = reactive({
  plan: null as DiagPlan | null,
  steps: [] as DiagStep[],
  loading: true,
  busy: "",
  error: "",
  offline: false,
  analysis: null as Analysis | null,
  stage: ""
});

function isOfflineError(e: any): boolean {
  const code = String(e?.code || "");
  const msg = String(e?.message || e?.error || "");
  return code === "NETWORK" || (typeof navigator !== "undefined" && navigator.onLine === false) || /连不上|离线|network|offline|failed to fetch|load failed/i.test(msg);
}

let initInflight: Promise<void> | null = null;
async function init() {
  if (initInflight) return initInflight;
  const task = (async () => {
    s.loading = true;
    s.error = "";
    s.offline = false;
    // 上次已出结果、还没按它排计划（中途去看了完整分析等）：直接回到结果和“按诊断结果生成计划”
    if (diagState().awaiting === props.mode) {
      try { s.analysis = await coach.profileAnalysis(); s.loading = false; return; }
      catch { saveDiagState({ awaiting: null }); }
    }
    try {
      // 只读取当前诊断会话：进行中的接着做；已完成但还没看结果的直接出结果；
      // 缺题且尚无已完成步骤时重新探测，确保新装/新上线题包立即生效
      const cur = await coach.startDiagnostic({ readOnly: true });
      const last = diagState().lastAt;
      const hasDoneStep = !!cur?.steps?.some((x) => x.done);
      const resumable =
        !!cur?.steps?.length &&
        (cur.status !== "needs_materials" || hasDoneStep) &&
        (cur.status !== "done" || !last || (!!cur.completedAt && cur.completedAt > last));
      s.plan = resumable ? cur : await coach.startDiagnostic({});
    } catch (e: any) {
      s.plan = null;
      s.steps = [];
      s.offline = isOfflineError(e);
      s.error = e?.message || (s.offline ? (isWeb.value ? "暂时连不上服务器，请检查网络后重试。" : "暂时连不上服务，请稍后重试。") : "诊断暂时加载失败，请稍后重试。");
      s.loading = false;
      return;
    }
    if (diagnosisFromBackend) {
      s.steps = s.plan!.steps || [];
      if (s.steps.length) saveDiagState({ plan: s.plan, planMode: props.mode });
    } else {
      s.steps = await diagProgress(s.plan!).catch(() => s.plan!.steps);
    }
    s.loading = false;
  })().finally(() => {
    if (initInflight === task) initInflight = null;
  });
  initInflight = task;
  return task;
}

// 回到页面时刷新完成情况：缺题且未作答时重探可用题包，进行中则只读当前会话
const onFocus = () => {
  if (s.loading || s.analysis || s.error || !s.plan) return;
  if (s.plan.status === "needs_materials" && !s.steps.some((x) => x.done)) {
    void init();
    return;
  }
  if (diagnosisFromBackend) {
    coach.startDiagnostic({ readOnly: true }).then((d) => { if (d?.steps) { s.plan = d; s.steps = d.steps; } }).catch(() => null);
  } else {
    diagProgress(s.plan).then((x) => (s.steps = x)).catch(() => null);
  }
};
onMounted(() => { void init(); window.addEventListener("focus", onFocus); });
onBeforeUnmount(() => window.removeEventListener("focus", onFocus));

const required = computed(() => s.steps.filter((x) => !x.optional));
const ready = computed(() => required.value.length > 0 && required.value.every((x) => x.done));
const doneN = computed(() => s.steps.filter((x) => x.done).length);
const total = computed(() => s.steps.reduce((a, x) => a + (x.optional && !x.done ? 0 : x.minutes), 0));

const avail = computed(() => {
  lib.stamp;
  return diagnosticAvailability(s.plan ? { steps: s.steps, missing: s.plan.missing } : null, lib.loaded ? allUnits() : undefined);
});
const fmtParts = (parts: number[]) => (parts.length ? `Part ${parts.join("、")}` : "");
const guidance = computed<null | { tone: "info" | "warn"; text: string; desktopCat?: string; webLibraryLabel?: string }>(() => {
  if (s.error || !s.plan) return null;
  const a = avail.value;
  if (a.canRunFull) return null;

  const readyZh = a.readySkills.map((ch) => CH_LABEL[ch]).join("、");
  const partialZh = a.partialSkills.map((ch) => CH_LABEL[ch]).join("、");
  const absentZh = a.absentSkills.map((ch) => CH_LABEL[ch]).join("、");

  // 有一科可做整套诊断，另一科暂缺或不足一整套
  if (a.canRunAnyCore) {
    const miss = a.missingSkills[0] === "listening" ? a.listening : a.reading;
    const missName = CH_LABEL[miss.channel];
    const missDetail = miss.state === "partial"
      ? `${missName}暂不足一整套${miss.missingParts.length ? `（缺 ${fmtParts(miss.missingParts)}）` : ""}`
      : `${missName}暂缺`;
    if (isWeb.value) {
      return {
        tone: "info",
        text: miss.state === "partial"
          ? `当前在线题库${missDetail}，可先完成${readyZh}诊断，也可去「阅读 · 听力」练习现有${missName}篇目。`
          : `当前在线题库${missDetail}，可先完成${readyZh}诊断；${missName}上线后可再补做完整诊断。`
      };
    }
    return {
      tone: "info",
      text: miss.state === "partial"
        ? `本机${missDetail}，可先完成${readyZh}诊断；去「题包」页补装${missName}题包后可补齐整套。`
        : `本机还缺${missName}题包，可先完成${readyZh}诊断；装好${missName}题包后回到这里即可补齐。`,
      desktopCat: missName
    };
  }

  // 两科都暂不足整套，但至少有一科已有可练篇目（不要误报双科都缺失）
  if (a.partialSkills.length > 0) {
    const partDetails = a.partialSkills.map((ch) => {
      const st = ch === "listening" ? a.listening : a.reading;
      return `${CH_LABEL[ch]}已有部分题目（暂不足一整套${st.missingParts.length ? `，缺 ${fmtParts(st.missingParts)}` : ""}）`;
    }).join("，");
    const absentPart = absentZh ? `，${absentZh}暂缺` : "";
    const libLabel = a.partialSkills.length === 1 ? `去练现有${partialZh}` : "去练现有题目";
    if (isWeb.value) {
      return {
        tone: "info",
        text: `当前在线题库${partDetails}${absentPart}，暂时凑不齐整套诊断。可以先练现有${partialZh}题目，题库补齐后再在「报告」页做诊断。`,
        webLibraryLabel: libLabel
      };
    }
    return {
      tone: "info",
      text: `本机${partDetails}${absentPart}，暂时凑不齐整套诊断。可以先练现有${partialZh}题目，或去「题包」页补装题包后再回来诊断。`
    };
  }

  // 真正既无阅读也无听力
  if (isWeb.value) {
    return {
      tone: "warn",
      text: "当前在线题库暂时没有阅读和听力题目，无法开始诊断。题库上线后点击刷新即可开始，也可以先跳过，以后在「报告」页再诊断。"
    };
  }
  return {
    tone: "warn",
    text: "本机还没有安装阅读、听力题包，暂时无法开始诊断。去「题包」页装好题包后回到这里就能开始，也可以先跳过，以后在「报告」页再诊断。"
  };
});
const resultHint = computed(() => {
  if (ready.value) return "";
  if (avail.value.canRunFull) return "先完成听力和阅读两套";
  if (avail.value.readySkills.length === 1) return `先完成当前的${CH_LABEL[avail.value.readySkills[0]]}诊断`;
  return "先完成必做诊断项目";
});
const errorState = computed(() => {
  if (!s.error) return null;
  if (s.offline) {
    return {
      icon: "offline",
      title: isWeb.value ? "暂时连不上服务器" : "暂时连不上服务",
      body: s.error
    };
  }
  return {
    icon: "info",
    title: "诊断暂时加载失败",
    body: s.error
  };
});
function asTask(st: DiagStep): Task { return { id: `diag-${st.key}`, kind: st.target.compose ? "mock" : st.kind, titleZh: st.titleZh, minutes: st.minutes, target: st.target, status: st.done ? "done" : "todo" }; }
async function go(st: DiagStep) { s.busy = st.key; try { await openTask(router, asTask(st), props.back); } finally { s.busy = ""; } }
async function result() {
  s.busy = "result";
  try { s.analysis = await coach.profileAnalysis(); saveDiagState({ lastAt: new Date().toISOString(), plan: null, awaiting: props.mode === "update" ? null : props.mode }); emit("finished", s.analysis); }
  catch (e: any) { toast(e?.message || "诊断没有算出来", "error"); }
  s.busy = "";
}
async function makePlan() {
  s.busy = "plan"; s.stage = "按诊断结果制定计划…";
  const off = coach.onPlanProgress((t) => (s.stage = t));
  try {
    if (s.analysis && cs.profile) {
      const weak = [...new Set([...findingWeakAreas(s.analysis), ...(cs.profile.weakAreas || [])])];
      const cur = Object.fromEntries(s.analysis.bands.filter((b) => b.band != null).map((b) => [b.skill, b.band]));
      const p = { ...cs.profile, weakAreas: weak, currentBand: Object.keys(cur).length ? { ...(cs.profile.currentBand || {}), ...cur, overall: s.analysis.overall.band } : cs.profile.currentBand };
      await coach.saveProfile(p); cs.profile = p;
    }
    if (props.mode === "update" && cs.plan) {
      const plan = await coach.adjustPlan({ reasonZh: `按最新诊断加强弱项：${s.analysis?.weaknesses.map((w) => w.labelZh).join("、") || "保持现有安排"}` });
      saveDiagState({ awaiting: null });
      await setPlan(plan); emit("planned", plan); toast("已按新诊断调整计划", "ok");
    } else {
      const plan = await coach.generatePlan({ useAi: aiState.configured });
      saveDiagState({ awaiting: null });
      emit("planned", plan);
    }
  } catch (e: any) { toast(`没有成功：${e?.message || e}`, "error"); }
  finally { off(); s.busy = ""; }
}
async function skip() {
  saveDiagState({ plan: null, awaiting: null });
  if (props.mode === "update") { emit("cancel"); return; }
  // 首日诊断：计划已经有了，只是不把诊断放在今天最上面；以后在「报告」页随时可以诊断
  if (props.mode === "first") { saveDiagState({ firstSkipped: true }); emit("cancel"); return; }
  s.busy = "plan"; s.stage = "按目标和时间制定计划…";
  const off = coach.onPlanProgress((t) => (s.stage = t));
  try { const plan = await coach.generatePlan({ useAi: aiState.configured }); emit("planned", plan); } catch (e: any) { toast(e?.message || "生成失败", "error"); }
  finally { off(); s.busy = ""; }
}
const k = (st: DiagStep) => KIND[st.kind];
const blankSkills = computed(() => (s.analysis?.bands || []).filter((b) => b.band == null && b.blankAttempts).map((b) => CH_LABEL[b.skill]).join("、"));
const bandTxt = (b: number | null) => fmtBand(b);
</script>

<template>
  <div class="dg">
    <div v-if="s.busy === 'plan'" class="card gen">
      <div class="gen-orb"><span><Icon name="spark" /></span></div>
      <h3>{{ mode === "update" ? "按新诊断调整计划" : mode === "first" ? "按诊断结果重排学习计划" : "按诊断结果生成学习计划" }}</h3>
      <div class="gen-stages"><div class="gen-stage cur"><span class="spin" />{{ s.stage }}</div></div>
    </div>

    <section v-else-if="s.analysis" class="card dg-card">
      <div class="dg-head"><span class="coach-av"><Icon name="target" /></span><div><h3>诊断结果</h3><p>基于刚做的 {{ s.analysis.attempts }} 次练习、{{ s.analysis.questions }} 道有答案的题。完整分析在「强弱项」页。</p></div></div>
      <div class="dg-bands">
        <div v-for="b in s.analysis.bands" :key="b.skill"><span>{{ CH_LABEL[b.skill] }}</span><b class="serif num">{{ bandTxt(b.band) }}</b><em v-if="b.low != null && b.high != null && b.low !== b.high">{{ bandTxt(b.low) }}–{{ bandTxt(b.high) }}</em></div>
      </div>
      <div class="dg-cols">
        <div><div class="label">强项</div><p v-for="x in s.analysis.strengths" :key="x.key" class="dg-f ok"><Icon name="check" size="sm" />{{ x.labelZh }}<span>{{ fmtRatio(x.acc || 0) }}</span></p><p v-if="!s.analysis.strengths.length" class="muted">样本还少，暂时看不出</p></div>
        <div><div class="label">需要处理</div><p v-for="x in s.analysis.weaknesses" :key="x.key" class="dg-f bad"><Icon name="flag" size="sm" />{{ x.labelZh }}<span v-if="x.acc != null">{{ fmtRatio(x.acc) }}</span></p><p v-if="!s.analysis.weaknesses.length" class="muted">没有明显弱项</p></div>
      </div>
      <p v-if="blankSkills" class="co-note blank-warn">{{ blankSkills }}交的是空卷（没有作答），不计入估分和弱项，诊断证据不足。建议重做一套再出结果。</p>
      <p class="co-note">弱项会写进计划的薄弱项，每天的任务里多排这些题型。</p>
      <div class="wz-foot"><RouterLink to="/stats?tab=ability" class="btn">看完整分析</RouterLink><span class="grow" /><button class="btn primary lg" @click="makePlan"><Icon name="spark" size="sm" />{{ mode === "update" ? "按新诊断调整计划" : mode === "first" ? "按诊断结果重排计划" : "按诊断结果生成计划" }}</button></div>
    </section>

    <section v-else class="card dg-card">
      <div class="dg-head">
        <span class="coach-av"><Icon name="target" /></span>
        <div class="grow"><h3>{{ mode === "update" ? "更新诊断" : mode === "first" ? "今天先做诊断" : "先做一次诊断" }}</h3><p>{{ mode === "update" ? "再做一套听力和阅读，看看这段时间哪里进步了、哪里还要补。" : mode === "first" ? "你四科都选了「不确定」，所以第一天先做一套听力和一套阅读（约 1.5 小时，可以分几次做完）。做完我按真实的对错和用时估分、找弱项，再重排后面的计划；下面的日常任务等诊断做完再练也行。" : "做一套听力和一套阅读（约 1.5 小时，可以分几次做完），我按真实的对错和用时判断你哪里强、哪里弱，再排计划。" }}</p></div>
      </div>
      <div v-if="s.loading" class="msg-skel" style="padding: 10px 22px"><div class="skel" style="height: 52px" /><div class="skel" style="height: 52px" /></div>
      <template v-else-if="errorState">
        <div class="dg-err" role="alert">
          <div class="dg-err-head"><Icon :name="errorState.icon" size="sm" /><b>{{ errorState.title }}</b></div>
          <p>{{ errorState.body }}</p>
        </div>
        <div class="wz-foot dg-foot">
          <button class="btn ghost" type="button" :disabled="!!s.busy" @click="skip">{{ mode === "update" ? "以后再说" : mode === "first" ? "先不诊断，按现有计划练" : "跳过诊断，直接生成计划" }}</button>
          <span class="grow" />
          <button class="btn primary lg" type="button" :disabled="s.loading || !!s.busy" @click="init"><Icon name="refresh" size="sm" />重试</button>
        </div>
      </template>
      <template v-else>
        <div class="dg-steps">
          <div v-for="(st, i) in s.steps" :key="st.key" class="dg-step" :class="[{ done: st.done }, k(st)?.cls]">
            <span class="dg-no">{{ st.done ? "✓" : i + 1 }}</span>
            <span class="kind-ic"><Icon :name="k(st)?.icon || 'book'" /></span>
            <div class="grow"><b>{{ stripVersion(st.titleZh) }}<span v-if="st.optional" class="tag">可选</span></b><span>约 {{ fmtMinutes(st.minutes) }} · {{ st.kind === "writing" ? "交卷后点 AI 改卷才计入写作估分" : st.kind === "speaking" ? "随机一套 Part 1–3，AI 评分后计入" : st.kind === "listening" ? "开始前建议选「自动播放」：音频连续播放、按考试时长计时；交卷后自动计入" : "开始前建议选按考试时长计时（60 分钟）；交卷后自动计入" }}<template v-if="st.blankAt && !st.done"> · <b class="blank-warn">上次交的是空卷（没作答），没有计入诊断，请重做</b></template></span></div>
            <span v-if="st.done" class="tag ok">已完成</span>
            <button v-else class="btn sm" :class="{ primary: !st.optional }" :disabled="!!s.busy" @click="go(st)">{{ s.busy === st.key ? "打开中…" : "开始" }}</button>
          </div>
          <div v-if="guidance" class="dg-notice" :class="guidance.tone" role="status">
            <Icon name="info" size="sm" />
            <p class="grow">{{ guidance.text }}</p>
            <RouterLink v-if="!isWeb && guidance.desktopCat" :to="`/downloads?cat=${encodeURIComponent(guidance.desktopCat)}`" class="btn sm">去装{{ guidance.desktopCat }}题包</RouterLink>
          </div>
        </div>
        <div class="wz-foot dg-foot">
          <button class="btn ghost" type="button" :disabled="!!s.busy" @click="skip">{{ mode === "update" ? "以后再说" : mode === "first" ? "先不诊断，按现有计划练" : "跳过诊断，直接生成计划" }}</button>
          <span class="grow"><template v-if="s.steps.length">{{ doneN }}/{{ s.steps.length }} 项 · 约 {{ fmtMinutes(total) }}</template></span>
          <template v-if="required.length">
            <button class="btn primary lg" type="button" :disabled="!ready || !!s.busy" :title="resultHint" @click="result"><Icon name="chart" size="sm" />{{ s.busy === "result" ? "分析中…" : "出诊断结果" }}</button>
          </template>
          <template v-else-if="isWeb">
            <RouterLink v-if="guidance?.webLibraryLabel" to="/library" class="btn primary lg"><Icon name="book" size="sm" />{{ guidance.webLibraryLabel }}</RouterLink>
            <button v-else class="btn primary lg" type="button" :disabled="s.loading || !!s.busy" @click="init"><Icon name="refresh" size="sm" />刷新检查</button>
          </template>
          <RouterLink v-else to="/downloads" class="btn primary lg"><Icon name="download" size="sm" />去装题包</RouterLink>
        </div>
      </template>
    </section>
  </div>
</template>

<style>
.dg { max-width: 860px; margin: 0 auto; padding: 28px 32px 48px; }
.dg-card { overflow: hidden; }
.dg-head { display: flex; gap: 14px; align-items: flex-start; padding: 22px 22px 8px; }
.dg-head .coach-av { width: 40px; height: 40px; flex: none; }
.dg-head h3 { font-family: var(--font-display); font-weight: 500; font-size: 23px; }
.dg-head p { color: var(--c-text-2); margin-top: 4px; line-height: 1.7; }
.dg-steps { padding: 8px 0 6px; }
.dg-step { display: flex; align-items: center; gap: 12px; padding: 12px 22px; }
.dg-step + .dg-step { border-top: 1px solid var(--c-divider); }
.dg-step b { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 500; font-size: var(--fs-14); }
.dg-step .grow > span { display: block; font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; }
.dg-no { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 600; background: var(--c-surface-3); color: var(--c-text-2); flex: none; }
.blank-warn { display: inline; color: var(--c-wrong-text); font-weight: 500; font-size: inherit; }
.dg-step.done .dg-no { background: var(--c-correct-fill); color: #fff; }
.dg-step.done b { color: var(--c-text-2); }
.dg-notice { display: flex; align-items: flex-start; gap: 10px; flex-wrap: wrap; margin: 8px 22px 6px; padding: 11px 14px; border-radius: 12px; background: var(--c-bg); border: 1px solid var(--c-divider); font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.6; }
.dg-notice.warn { background: var(--c-warn-soft); border-color: transparent; color: var(--c-warn-text); }
.dg-notice .ic { flex: none; margin-top: 3px; color: var(--c-text-3); }
.dg-notice.warn .ic { color: var(--c-warn-text); }
.dg-notice p { margin: 0; min-width: 0; }
.dg-err { margin: 10px 22px 8px; padding: 14px 16px; border-radius: 12px; background: var(--c-wrong-soft); color: var(--c-wrong-text); font-size: var(--fs-13); line-height: 1.6; }
.dg-err-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
.dg-err p { margin: 0; color: var(--c-text-2); }
.dg-bands { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; padding: 10px 22px 4px; }
.dg-bands div { background: var(--c-bg); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; }
.dg-bands span { font-size: var(--fs-12); color: var(--c-text-3); }
.dg-bands b { font-size: 30px; font-weight: 500; line-height: 1.2; }
.dg-bands em { font-style: normal; font-size: var(--fs-11); color: var(--c-text-3); }
.dg-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; padding: 16px 22px 6px; }
.dg-f { display: flex; align-items: center; gap: 8px; padding: 6px 0; font-size: var(--fs-13); }
.dg-f span { margin-left: auto; font-variant-numeric: tabular-nums; color: var(--c-text-3); }
.dg-f.ok .ic { color: var(--c-correct); } .dg-f.bad .ic { color: var(--c-wrong); }
.dg-card > .co-note { padding: 0 22px; }
.dg-card > .wz-foot { padding: 14px 22px 20px; flex-wrap: wrap; }
.dg-foot { padding: 6px 22px 20px; flex-wrap: wrap; }
@media (max-width: 720px) {
  .dg { padding: 16px 12px 32px; }
  .dg-head { padding: 16px 14px 6px; gap: 10px; }
  .dg-step { padding: 10px 14px; flex-wrap: wrap; gap: 8px 10px; }
  .dg-notice, .dg-err { margin-left: 14px; margin-right: 14px; }
  .dg-card > .co-note { padding: 0 14px; }
  .dg-card > .wz-foot, .dg-foot { padding: 10px 14px 16px; gap: 8px; }
  .dg-foot > .btn, .dg-foot > a.btn { max-width: 100%; }
  .dg-bands { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 10px 14px 4px; }
  .dg-cols { grid-template-columns: minmax(0, 1fr); padding: 12px 14px 6px; }
}
</style>
