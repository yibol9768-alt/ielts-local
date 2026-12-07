<script setup lang="ts">
// 入门诊断 / 更新诊断：列出要做的整套（听力 P1–4、阅读 P1–3，可选写作 Task 2、口语一组），
// 按练习记录自动打勾；必做的完成后出诊断结果，再按诊断生成（或调整）计划。
import { computed, onBeforeUnmount, onMounted, reactive } from "vue";
import { useRouter } from "vue-router";
import Icon from "../ui/Icon.vue";
import { CH_LABEL, coach, cs, diagnosisFromBackend, diagProgress, diagState, findingWeakAreas, KIND, saveDiagState, setPlan, type Analysis, type DiagPlan, type DiagStep, type Plan, type Task } from "@/lib/coach";
import { openTask } from "@/lib/coach/nav";
import { aiState } from "@/lib/ai";
import { toast } from "@/lib/overlay";

const props = defineProps<{ mode: "start" | "update"; back: "today" | "diagnosis" }>();
const emit = defineEmits<{ planned: [plan: Plan]; finished: [a: Analysis]; cancel: [] }>();
const router = useRouter();
const s = reactive({ plan: null as DiagPlan | null, steps: [] as DiagStep[], loading: true, busy: "", analysis: null as Analysis | null, stage: "" });
async function init() {
  s.loading = true;
  // 上次已出结果、还没按它排计划（中途去看了完整分析等）：直接回到结果和“按诊断结果生成计划”
  if (diagState().awaiting === props.mode) {
    try { s.analysis = await coach.profileAnalysis(); s.loading = false; return; }
    catch { saveDiagState({ awaiting: null }); }
  }
  try {
    // 只读取当前诊断会话：进行中的接着做；已完成但还没看结果的直接出结果；
    // 没有会话、或上一轮已完成且看过结果（这里是“更新诊断”）时才新开一轮
    const cur = await coach.startDiagnostic({ readOnly: true });
    const last = diagState().lastAt;
    const resumable = !!cur?.steps?.length && (cur.status !== "done" || !last || (!!cur.completedAt && cur.completedAt > last));
    s.plan = resumable ? cur : await coach.startDiagnostic({});
  } catch (e: any) { toast(e?.message || "诊断没有打开", "error"); s.loading = false; return; }
  if (diagnosisFromBackend) { s.steps = s.plan!.steps || []; saveDiagState({ plan: s.plan }); }
  else s.steps = await diagProgress(s.plan!).catch(() => s.plan!.steps);
  s.loading = false;
}
// 回到页面时刷新完成情况：主进程版只读当前会话，不会另起一轮
const onFocus = () => {
  if (!s.plan || s.analysis) return;
  if (diagnosisFromBackend) coach.startDiagnostic({ readOnly: true }).then((d) => { if (d?.steps) s.steps = d.steps; }).catch(() => null);
  else diagProgress(s.plan).then((x) => (s.steps = x)).catch(() => null);
};
onMounted(() => { init().then(onFocus); window.addEventListener("focus", onFocus); });
onBeforeUnmount(() => window.removeEventListener("focus", onFocus));
const required = computed(() => s.steps.filter((x) => !x.optional));
const ready = computed(() => required.value.length > 0 && required.value.every((x) => x.done));
const doneN = computed(() => s.steps.filter((x) => x.done).length);
const total = computed(() => s.steps.reduce((a, x) => a + (x.optional && !x.done ? 0 : x.minutes), 0));
function asTask(st: DiagStep): Task { return { id: `diag-${st.key}`, kind: st.target.compose ? "mock" : st.kind, titleZh: st.titleZh, minutes: st.minutes, target: st.target, status: st.done ? "done" : "todo" }; }
async function go(st: DiagStep) { s.busy = st.key; try { await openTask(router, asTask(st), props.back); } finally { s.busy = ""; } }
async function result() {
  s.busy = "result";
  try { s.analysis = await coach.profileAnalysis(); saveDiagState({ lastAt: new Date().toISOString(), plan: null, awaiting: props.mode === "start" ? "start" : null }); emit("finished", s.analysis); }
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
  s.busy = "plan"; s.stage = "按目标和时间制定计划…";
  const off = coach.onPlanProgress((t) => (s.stage = t));
  try { const plan = await coach.generatePlan({ useAi: aiState.configured }); emit("planned", plan); } catch (e: any) { toast(e?.message || "生成失败", "error"); }
  finally { off(); s.busy = ""; }
}
const k = (st: DiagStep) => KIND[st.kind];
const blankSkills = computed(() => (s.analysis?.bands || []).filter((b) => b.band == null && b.blankAttempts).map((b) => CH_LABEL[b.skill]).join("、"));
const bandTxt = (b: number | null) => (b == null ? "—" : b.toFixed(1));
</script>

<template>
  <div class="dg">
    <div v-if="s.busy === 'plan'" class="card gen">
      <div class="gen-orb"><span><Icon name="spark" /></span></div>
      <h3>{{ mode === "update" ? "按新诊断调整计划" : "按诊断结果生成学习计划" }}</h3>
      <div class="gen-stages"><div class="gen-stage cur"><span class="spin" />{{ s.stage }}</div></div>
    </div>

    <section v-else-if="s.analysis" class="card dg-card">
      <div class="dg-head"><span class="coach-av"><Icon name="target" /></span><div><h3>诊断结果</h3><p>基于刚做的 {{ s.analysis.attempts }} 次练习、{{ s.analysis.questions }} 道有答案的题。完整分析在「强弱项」页。</p></div></div>
      <div class="dg-bands">
        <div v-for="b in s.analysis.bands" :key="b.skill"><span>{{ CH_LABEL[b.skill] }}</span><b class="serif num">{{ bandTxt(b.band) }}</b><em v-if="b.low != null && b.high != null && b.low !== b.high">{{ bandTxt(b.low) }}–{{ bandTxt(b.high) }}</em></div>
      </div>
      <div class="dg-cols">
        <div><div class="label">强项</div><p v-for="x in s.analysis.strengths" :key="x.key" class="dg-f ok"><Icon name="check" size="sm" />{{ x.labelZh }}<span>{{ Math.round((x.acc || 0) * 100) }}%</span></p><p v-if="!s.analysis.strengths.length" class="muted">样本还少，暂时看不出</p></div>
        <div><div class="label">需要处理</div><p v-for="x in s.analysis.weaknesses" :key="x.key" class="dg-f bad"><Icon name="flag" size="sm" />{{ x.labelZh }}<span v-if="x.acc != null">{{ Math.round(x.acc * 100) }}%</span></p><p v-if="!s.analysis.weaknesses.length" class="muted">没有明显弱项</p></div>
      </div>
      <p v-if="blankSkills" class="set-note blank-warn">{{ blankSkills }}交的是空卷（没有作答），不计入估分和弱项，诊断证据不足。建议重做一套再出结果。</p>
      <p class="set-note">弱项会写进计划的薄弱项，每天的任务里多排这些题型。</p>
      <div class="wz-foot"><RouterLink to="/diagnosis" class="btn">看完整分析</RouterLink><span class="grow" /><button class="btn primary lg" @click="makePlan"><Icon name="spark" size="sm" />{{ mode === "update" ? "按新诊断调整计划" : "按诊断结果生成计划" }}</button></div>
    </section>

    <section v-else class="card dg-card">
      <div class="dg-head">
        <span class="coach-av"><Icon name="target" /></span>
        <div class="grow"><h3>{{ mode === "update" ? "更新诊断" : "先做一次诊断" }}</h3><p>{{ mode === "update" ? "再做一套听力和阅读，看看这段时间哪里进步了、哪里还要补。" : "做一套听力和一套阅读（约 1.5 小时，可以分几次做完），我按真实的对错和用时判断你哪里强、哪里弱，再排计划。" }}</p></div>
      </div>
      <div v-if="s.loading" class="msg-skel" style="padding: 10px 22px"><div class="skel" style="height: 52px" /><div class="skel" style="height: 52px" /></div>
      <template v-else>
        <div class="dg-steps">
          <div v-for="(st, i) in s.steps" :key="st.key" class="dg-step" :class="[{ done: st.done }, k(st)?.cls]">
            <span class="dg-no">{{ st.done ? "✓" : i + 1 }}</span>
            <span class="kind-ic"><Icon :name="k(st)?.icon || 'book'" /></span>
            <div class="grow"><b>{{ st.titleZh }}<span v-if="st.optional" class="tag">可选</span></b><span>约 {{ st.minutes }} 分钟 · {{ st.kind === "writing" ? "交卷后点 AI 改卷才计入写作估分" : st.kind === "speaking" ? "随机一套 Part 1–3，AI 评分后计入" : st.kind === "listening" ? "开始前建议选「自动播放」：音频连续播放、按考试时长计时；交卷后自动计入" : "开始前建议选按考试时长计时（60 分钟）；交卷后自动计入" }}<template v-if="st.blankAt && !st.done"> · <b class="blank-warn">上次交的是空卷（没作答），没有计入诊断，请重做</b></template></span></div>
            <span v-if="st.done" class="tag ok">已完成</span>
            <button v-else class="btn sm" :class="{ primary: !st.optional }" :disabled="!!s.busy" @click="go(st)">{{ s.busy === st.key ? "打开中…" : "开始" }}</button>
          </div>
          <p v-if="!s.steps.length" class="muted" style="padding: 10px 22px">还没有装阅读、听力题包，做不了诊断。可以先跳过，装好题包后在「强弱项」页再诊断。</p>
        </div>
        <div class="wz-foot" style="padding: 0 22px 20px">
          <button class="btn ghost" :disabled="!!s.busy" @click="skip">{{ mode === "update" ? "以后再说" : "跳过诊断，直接生成计划" }}</button>
          <span class="grow">{{ doneN }}/{{ s.steps.length }} 项 · 约 {{ total }} 分钟</span>
          <button class="btn primary lg" :disabled="!ready || !!s.busy" :title="ready ? '' : '先完成听力和阅读两套'" @click="result"><Icon name="chart" size="sm" />{{ s.busy === "result" ? "分析中…" : "出诊断结果" }}</button>
        </div>
      </template>
    </section>
  </div>
</template>

<style>
.dg { max-width: 860px; margin: 0 auto; padding: 28px 32px 48px; }
.dg-card { overflow: hidden; }
.dg-head { display: flex; gap: 14px; align-items: flex-start; padding: 22px 22px 8px; }
.dg-head .coach-av { width: 40px; height: 40px; }
.dg-head h3 { font-family: var(--font-display); font-weight: 500; font-size: 23px; }
.dg-head p { color: var(--c-text-2); margin-top: 4px; line-height: 1.7; }
.dg-steps { padding: 8px 0 6px; }
.dg-step { display: flex; align-items: center; gap: 12px; padding: 12px 22px; }
.dg-step + .dg-step { border-top: 1px solid var(--c-divider); }
.dg-step b { display: flex; align-items: center; gap: 8px; font-weight: 500; font-size: var(--fs-14); }
.dg-step .grow > span { display: block; font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; }
.dg-no { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 600; background: var(--c-surface-3); color: var(--c-text-2); flex: none; }
.blank-warn { display: inline; color: var(--c-wrong-text); font-weight: 500; font-size: inherit; }
.dg-step.done .dg-no { background: var(--c-correct-fill); color: #fff; }
.dg-step.done b { color: var(--c-text-2); }
.dg-bands { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; padding: 10px 22px 4px; }
.dg-bands div { background: var(--c-bg); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; }
.dg-bands span { font-size: var(--fs-12); color: var(--c-text-3); }
.dg-bands b { font-size: 30px; font-weight: 500; line-height: 1.2; }
.dg-bands em { font-style: normal; font-size: var(--fs-11); color: var(--c-text-3); }
.dg-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; padding: 16px 22px 6px; }
.dg-f { display: flex; align-items: center; gap: 8px; padding: 6px 0; font-size: var(--fs-13); }
.dg-f span { margin-left: auto; font-variant-numeric: tabular-nums; color: var(--c-text-3); }
.dg-f.ok .ic { color: var(--c-correct); } .dg-f.bad .ic { color: var(--c-wrong); }
.dg-card > .set-note { padding: 0 22px; }
.dg-card > .wz-foot { padding: 14px 22px 20px; }
</style>
