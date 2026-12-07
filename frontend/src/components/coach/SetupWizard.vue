<script setup lang="ts">
// 开局向导：目标 → 考试时间 → 当前水平 → 每天时间 → 薄弱项 → 提醒与生成。可随时点左侧步骤返回修改。
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import Icon from "../ui/Icon.vue";
import { addDays, coach, cs, dayKey, daysBetween, diagnosisFromBackend, mdZh, saveDiagState, SKILLS, WEAK_AREAS, WEEK_ZH, type Analysis, type Plan, type Profile } from "@/lib/coach";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
import { allUnits, examPacks, loadLibrary } from "@/lib/library";
import { toast } from "@/lib/overlay";

const props = defineProps<{ initial?: Profile | null; editing?: boolean }>();
const emit = defineEmits<{ done: [plan: Plan]; cancel: []; diagnose: [] }>();
const STEPS = ["目标分数", "考试时间", "当前水平", "每天时间", "薄弱项", "提醒与生成"];
const p0 = props.initial;
const s = reactive({
  step: 0, maxStep: props.editing ? 5 : 0,
  overall: p0?.targetBand.overall ?? 7, perSkill: !!(p0 && SKILLS.some((k) => p0.targetBand[k.key] != null)),
  target: { listening: p0?.targetBand.listening ?? null, reading: p0?.targetBand.reading ?? null, writing: p0?.targetBand.writing ?? null, speaking: p0?.targetBand.speaking ?? null } as Record<string, number | null>,
  hasDate: p0 ? !!p0.examDate : true, examDate: p0?.examDate || addDays(dayKey(), 56), weeks: p0?.prepWeeks || 8,
  levelMode: (!p0 ? "diag" : !p0.currentBand ? "unknown" : "self") as "diag" | "self" | "unknown",
  cur: { listening: p0?.currentBand?.listening ?? null, reading: p0?.currentBand?.reading ?? null, writing: p0?.currentBand?.writing ?? null, speaking: p0?.currentBand?.speaking ?? null } as Record<string, number | null>,
  minutes: p0?.dailyMinutes ?? 90, custom: "", days: p0?.studyDays ?? [1, 2, 3, 4, 5, 6],
  weak: [...(p0?.weakAreas || [])] as string[],
  remind: p0 ? !!p0.reminderTime : true, time: p0?.reminderTime || "20:00",
  useAi: true, generating: false, stages: [] as string[], err: ""
});
// “不清楚”分支的估分与诊断/强弱项同一口径：有主进程分析时直接用它（已排除空卷），没有时才按题库记录粗估
const an = ref<Analysis | null>(null);
onMounted(() => { refreshAi(); loadLibrary().catch(() => null); if (diagnosisFromBackend) coach.profileAnalysis().then((a) => (an.value = a)).catch(() => null); });
const BANDS = [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5];
const CUR = [4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8];
const MINS = [30, 45, 60, 90, 120, 180];
const fmt = (b: number) => b.toFixed(1);

// 用做题记录估计（阅读/听力正确率 → 分数段，按 40 题换算）
const L = [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [10, 4]];
const R = [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4]];
const est = computed(() => {
  const out: Record<string, { band: number; n: number; unit: string } | null> = {};
  if (an.value) {
    for (const ch of ["listening", "reading"]) { const b = an.value.bands.find((x) => x.skill === ch); out[ch] = b?.band != null ? { band: b.band, n: b.n, unit: "题" } : null; }
    return out;
  }
  for (const [ch, tb] of [["listening", L], ["reading", R]] as const) {
    const xs = allUnits().filter((u) => u.channel === ch && u.myAccuracy != null).map((u) => Number(u.myAccuracy) <= 1 ? Number(u.myAccuracy) * 100 : Number(u.myAccuracy));
    if (!xs.length) { out[ch] = null; continue; }
    const raw = (xs.reduce((a, b) => a + b, 0) / xs.length / 100) * 40;
    out[ch] = { band: (tb.find(([r]) => raw >= r)?.[1] ?? 3.5), n: xs.length, unit: "篇" };
  }
  return out;
});
const weeksLeft = computed(() => (s.hasDate ? Math.max(1, Math.round(daysBetween(dayKey(), s.examDate) / 7)) : s.weeks));
const weekly = computed(() => Math.round((s.minutes * s.days.length) / 6) / 10);
const minDate = addDays(dayKey(), 7);
const profile = computed<Profile>(() => ({
  targetBand: { overall: s.overall, ...(s.perSkill ? Object.fromEntries(Object.entries(s.target).filter(([, v]) => v != null)) : {}) },
  examDate: s.hasDate ? s.examDate : null, prepWeeks: s.hasDate ? null : s.weeks,
  currentBand: s.levelMode === "self" && Object.values(s.cur).some((v) => v != null) ? { ...Object.fromEntries(Object.entries(s.cur).filter(([, v]) => v != null)), overall: avgCur.value } : null,
  dailyMinutes: s.minutes, studyDays: [...s.days].sort(), weakAreas: [...s.weak], reminderTime: s.remind ? s.time : null
}));
const avgCur = computed(() => { const v = Object.values(s.cur).filter((x): x is number => x != null); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 2) / 2 : null; });
const valid = computed(() => [true, !s.hasDate || s.examDate >= minDate, true, s.days.length > 0 && s.minutes >= 15, true, true][s.step]);
function next() { if (!valid.value) return; s.step = Math.min(5, s.step + 1); s.maxStep = Math.max(s.maxStep, s.step); }
function toggle<T>(arr: T[], v: T) { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); }
function setCustom() { const n = Math.round(Number(s.custom)); if (n >= 15 && n <= 600) s.minutes = n; }

async function diagnose() {
  try {
    await coach.saveProfile(profile.value); cs.profile = profile.value;
    saveDiagState({ plan: await coach.startDiagnostic({}) });
    emit("diagnose");
  } catch (e: any) { toast(e?.message || "没有保存成功", "error"); }
}
let off: (() => void) | undefined;
onBeforeUnmount(() => off?.());
async function generate() {
  s.generating = true; s.err = ""; s.stages = [];
  off = coach.onPlanProgress((t) => { if (t && s.stages[s.stages.length - 1] !== t) s.stages.push(t); });
  try {
    await coach.saveProfile(profile.value); cs.profile = profile.value;
    if (!s.stages.length) s.stages.push(s.useAi && aiState.configured ? "AI 正在制定阶段策略…" : "按目标和时间制定阶段策略…");
    const plan = await coach.generatePlan({ useAi: s.useAi && aiState.configured });
    s.stages.push("完成");
    await new Promise((r) => setTimeout(r, 450));
    emit("done", plan);
  } catch (e: any) { s.err = e?.message || "生成失败"; toast(`生成计划没有成功：${s.err}`, "error"); s.generating = false; }
  finally { off?.(); off = undefined; }
}
const sumRows = computed(() => [
  ["目标", `总分 ${fmt(s.overall)}${s.perSkill ? "，" + SKILLS.filter((k) => s.target[k.key] != null).map((k) => `${k.zh} ${fmt(s.target[k.key]!)}`).join("、") : ""}`],
  ["时间", s.hasDate ? `${mdZh(s.examDate)} 考试，还有 ${daysBetween(dayKey(), s.examDate)} 天` : `还没定，按 ${s.weeks} 周准备`],
  ["当前水平", s.levelMode === "diag" ? "先做诊断（听力 + 阅读整套）" : s.levelMode === "unknown" ? "按做题记录估计" : SKILLS.map((k) => `${k.zh} ${s.cur[k.key] != null ? fmt(s.cur[k.key]!) : "—"}`).join("、")],
  ["每天", `${s.minutes} 分钟，每周${s.days.length === 7 ? "每天" : s.days.map((d) => WEEK_ZH[d]).join("、")}（约 ${weekly.value} 小时/周）`],
  ["薄弱项", s.weak.join("、") || "没有特别的"],
  ["提醒", s.remind ? `每天 ${s.time}（应用打开时）` : "不提醒"]
]);
</script>

<template>
  <div class="wz">
    <div class="wz-head">
      <div class="coach-av"><Icon name="target" /></div>
      <h2>{{ editing ? "修改目标" : "定一份属于你的备考计划" }}</h2>
      <p>{{ editing ? "改完后从今天起重新排计划，已经完成的练习记录都保留。" : "回答几个问题，我按你的时间把每天要做的题排好，照着做就行。" }}</p>
    </div>

    <div v-if="s.generating" class="card gen">
      <div class="gen-orb"><span><Icon name="spark" /></span></div>
      <h3>正在生成你的学习计划</h3>
      <p class="muted" style="margin-top: 6px">{{ s.useAi && aiState.configured ? "AI 定阶段和侧重，程序把它展开到每一天并挑好题目。" : "按规则模板定阶段和侧重，再把它展开到每一天并挑好题目。" }}</p>
      <div class="gen-stages">
        <div v-for="(t, i) in s.stages" :key="i" class="gen-stage" :class="{ cur: i === s.stages.length - 1 && t !== '完成' }">
          <span v-if="i === s.stages.length - 1 && t !== '完成'" class="spin" /><Icon v-else name="check" size="sm" />{{ t === "完成" ? "计划已生成" : t }}
        </div>
      </div>
    </div>

    <div v-else class="wz-body">
      <nav class="wz-steps">
        <button v-for="(t, i) in STEPS" :key="t" class="wz-step" :class="{ on: s.step === i, done: i < s.step || i <= s.maxStep && i !== s.step }" :disabled="i > s.maxStep" @click="s.step = i"><i>{{ i < s.step ? "✓" : i + 1 }}</i><span>{{ t }}</span></button>
      </nav>

      <section :key="s.step" class="card wz-card">
        <!-- 1 目标 -->
        <template v-if="s.step === 0">
          <h3>目标总分是多少？</h3><p class="hint">按你要申请的学校或签证要求选；不确定就选 6.5 或 7.0。</p>
          <div class="wz-sec"><div class="band-pick"><button v-for="b in BANDS" :key="b" :class="{ on: s.overall === b }" @click="s.overall = b">{{ fmt(b) }}</button></div></div>
          <div class="wz-sec"><div class="set-row" style="margin: 0"><div><b style="font-weight: 500">单科也有要求</b><p class="set-note">比如“单项不低于 6.5”或写作要求更高</p></div><button class="switch" :class="{ on: s.perSkill }" @click="s.perSkill = !s.perSkill" /></div>
            <div v-if="s.perSkill" class="skill-grid" style="margin-top: 14px">
              <div v-for="k in SKILLS" :key="k.key" class="skill-row"><span>{{ k.zh }}</span><div class="band-pick sm"><button v-for="b in [5.5, 6, 6.5, 7, 7.5, 8]" :key="b" :class="{ on: s.target[k.key] === b }" @click="s.target[k.key] = s.target[k.key] === b ? null : b">{{ fmt(b) }}</button></div></div>
            </div>
          </div>
        </template>
        <!-- 2 考试时间 -->
        <template v-else-if="s.step === 1">
          <h3>什么时候考试？</h3><p class="hint">计划会按剩下的时间分阶段：基础 → 强化 → 冲刺 → 模考。</p>
          <div class="wz-sec opt-cards">
            <button class="opt-card" :class="{ on: s.hasDate }" @click="s.hasDate = true"><b><Icon name="flag" size="sm" />已经定了考试日期</b><span>按考试日倒排，最后一周留给整套模考。</span></button>
            <button class="opt-card" :class="{ on: !s.hasDate }" @click="s.hasDate = false"><b><Icon name="clock" size="sm" />还没定</b><span>先按准备周数排，定了日期再来改。</span></button>
          </div>
          <div v-if="s.hasDate" class="wz-date"><input v-model="s.examDate" type="date" :min="minDate" /><span class="muted">{{ s.examDate >= minDate ? `还有 ${daysBetween(dayKey(), s.examDate)} 天（约 ${weeksLeft} 周）` : "至少留出一周准备时间" }}</span></div>
          <div v-else class="wz-sec"><div class="label">准备多久</div><div class="chips"><button v-for="w in [4, 6, 8, 12, 16, 24]" :key="w" class="chip" :class="{ on: s.weeks === w }" @click="s.weeks = w">{{ w }} 周</button></div></div>
        </template>
        <!-- 3 当前水平 -->
        <template v-else-if="s.step === 2">
          <h3>现在大概是什么水平？</h3><p class="hint">用来决定各科分多少时间。考过就填成绩，没考过凭感觉估。</p>
          <div class="wz-sec opt-cards three">
            <button class="opt-card" :class="{ on: s.levelMode === 'diag' }" @click="s.levelMode = 'diag'"><b><Icon name="target" size="sm" />先做诊断<span class="tag primary">推荐</span></b><span>设定完先做一套听力、一套阅读（可加写作、口语），按真实对错找出强弱项再排计划。</span></button>
            <button class="opt-card" :class="{ on: s.levelMode === 'self' }" @click="s.levelMode = 'self'"><b><Icon name="chart" size="sm" />自己估一下</b><span>每科选一个分数，不确定的可以空着。</span></button>
            <button class="opt-card" :class="{ on: s.levelMode === 'unknown' }" @click="s.levelMode = 'unknown'"><b><Icon name="history" size="sm" />不清楚</b><span>用已有的做题记录估计；记录少时按中等水平起步。</span></button>
          </div>
          <div v-if="s.levelMode === 'diag'" class="wz-est">诊断约 1.5 小时，可以分几次做完。做完自动出诊断报告：各科估分、题型正确率、错因，弱项会自动写进计划。</div>
          <div v-if="s.levelMode === 'self'" class="wz-sec skill-grid">
            <div v-for="k in SKILLS" :key="k.key" class="skill-row"><span>{{ k.zh }}</span><div class="band-pick sm"><button v-for="b in CUR" :key="b" :class="{ on: s.cur[k.key] === b }" @click="s.cur[k.key] = s.cur[k.key] === b ? null : b">{{ fmt(b) }}</button></div></div>
          </div>
          <div v-else-if="s.levelMode === 'unknown'" class="wz-est">
            <template v-if="est.listening || est.reading">按你的做题记录：<b v-if="est.listening">听力约 {{ fmt(est.listening.band) }}（{{ est.listening.n }} {{ est.listening.unit }}）</b><template v-if="est.listening && est.reading">，</template><b v-if="est.reading">阅读约 {{ fmt(est.reading.band) }}（{{ est.reading.n }} {{ est.reading.unit }}）</b>。写作和口语没有客观记录，先按中等水平安排，写作 AI 改卷和口语评分后会更准。</template>
            <template v-else>还没有做题记录。计划会按中等水平起步，头一周的练习结果会用来调整各科时间。</template>
          </div>
        </template>
        <!-- 4 时间 -->
        <template v-else-if="s.step === 3">
          <h3>每天能学多久？</h3><p class="hint">按真实情况选，宁可少一点、天天坚持。计划会让每天的任务时长对得上。</p>
          <div class="wz-sec"><div class="label">每个学习日</div>
            <div class="chips"><button v-for="m in MINS" :key="m" class="chip" :class="{ on: s.minutes === m }" @click="s.minutes = m; s.custom = ''">{{ m >= 60 ? `${m / 60} 小时` : `${m} 分钟` }}</button>
              <div class="input" style="height: 30px; width: 130px; border-radius: 16px"><input v-model="s.custom" inputmode="numeric" placeholder="自定义分钟" @change="setCustom" /></div></div>
          </div>
          <div class="wz-sec"><div class="label">每周哪几天学</div>
            <div class="days-pick"><button v-for="d in [1, 2, 3, 4, 5, 6, 0]" :key="d" :class="{ on: s.days.includes(d) }" @click="toggle(s.days, d)">{{ WEEK_ZH[d] }}</button></div>
            <p class="set-note" style="margin-top: 10px">{{ s.days.length ? `每周 ${s.days.length} 天，约 ${weekly} 小时；${weeksLeft} 周共约 ${Math.round(weekly * weeksLeft)} 小时。` : "至少选一天" }}</p>
          </div>
        </template>
        <!-- 5 薄弱项 -->
        <template v-else-if="s.step === 4">
          <h3>哪些地方最想补？</h3><p class="hint">可以多选，也可以都不选。被选中的题型会多排练习。</p>
          <div class="wz-sec chips"><button v-for="w in WEAK_AREAS" :key="w" class="chip" :class="{ on: s.weak.includes(w) }" @click="toggle(s.weak, w)">{{ w }}</button></div>
        </template>
        <!-- 6 提醒与生成 -->
        <template v-else>
          <h3>最后一步</h3><p class="hint">每天到点提醒你（应用打开时发系统通知；当天任务做完就不打扰）。</p>
          <div class="wz-sec"><div class="set-row" style="margin: 0"><b style="font-weight: 500">每日提醒</b><div class="row gap-3"><input v-if="s.remind" v-model="s.time" type="time" class="wz-time" style="height: 32px; border: 1px solid var(--c-border-strong); border-radius: 8px; background: var(--n-0); padding: 0 8px" /><button class="switch" :class="{ on: s.remind }" @click="s.remind = !s.remind" /></div></div></div>
          <div v-if="s.levelMode !== 'diag' || editing" class="wz-sec"><div class="label">怎么定计划</div>
            <div class="opt-cards">
              <button class="opt-card" :class="{ on: s.useAi && aiState.configured, disabled: !aiState.configured }" @click="aiState.configured ? (s.useAi = true) : openAccessCode()"><b><Icon name="spark" size="sm" />AI 教练制定<span v-if="aiState.configured" class="tag primary">推荐</span></b><span>{{ aiState.configured ? "AI 看你的目标、时间和薄弱项定阶段与侧重，之后每天给点评、能聊天调整。" : "填访问码启用 AI 教练：定阶段和侧重、每天点评、聊天调整计划。点这里填访问码。" }}</span></button>
              <button class="opt-card" :class="{ on: !s.useAi || !aiState.configured }" @click="s.useAi = false"><b><Icon name="list" size="sm" />规则模板</b><span>按固定的阶段比例和各科差距分配时间，离线也能用；之后填了访问码随时可以重新生成。</span></button>
            </div>
          </div>
          <div class="wz-sum"><template v-for="r in sumRows" :key="r[0]"><span>{{ r[0] }}</span><div>{{ r[1] }}</div></template></div>
          <p v-if="!examPacks().length" class="banner warn" style="margin: 14px 0 0"><Icon name="info" size="sm" />还没装题包：计划会先排好时间，装了题包后点“重新生成”就能换成具体题目。</p>
        </template>

        <div class="wz-foot">
          <button v-if="s.step > 0" class="btn" @click="s.step--"><Icon name="chev-l" size="sm" />上一步</button>
          <button v-else-if="editing" class="btn" @click="emit('cancel')">取消</button>
          <span class="grow">{{ s.step + 1 }} / {{ STEPS.length }}</span>
          <button v-if="s.step < 5" class="btn primary" :disabled="!valid" @click="next">下一步<Icon name="chev-r" size="sm" /></button>
          <button v-else-if="s.levelMode === 'diag' && !editing" class="btn primary lg" @click="diagnose"><Icon name="target" size="sm" />保存，开始诊断</button>
          <button v-else class="btn primary lg" @click="generate"><Icon name="spark" size="sm" />{{ editing ? "保存并重新排计划" : "生成学习计划" }}</button>
        </div>
      </section>
    </div>
  </div>
</template>
