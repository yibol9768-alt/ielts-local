<script setup lang="ts">
// 计划全貌：倒计时与总进度、策略摘要、阶段时间线、月历（完成/部分/未完成）、里程碑、每周统计；修改目标 / 重新生成 / 调整计划
import { computed, onMounted, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import CoachBar from "@/components/coach/CoachBar.vue";
import TaskRow from "@/components/coach/TaskRow.vue";
import SetupWizard from "@/components/coach/SetupWizard.vue";
import AdjustDialog from "@/components/coach/AdjustDialog.vue";
import { addDays, coach, cs, dayKey, diagState, dayStatus, daysBetween, examDay, FOCUS_KEYS, FOCUS_ZH, KIND, loadCoach, mdShort, mdZh, parseDay, setPlan, taskWeight, WEEK_ZH, weekdayZh, type Plan } from "@/lib/coach";
import { aiState, openAccessCode, refreshAi } from "@/lib/ai";
import { toast } from "@/lib/overlay";

const route = useRoute(); const router = useRouter();
const ui = reactive({ edit: route.query.edit === "1", adjust: false, regen: false, regenAi: true, regenBusy: false, regenStage: "", month: "", sel: dayKey() });
onMounted(async () => { await loadCoach(true); refreshAi(); const k = dayKey(); ui.month = k.slice(0, 7); });
const plan = computed(() => cs.plan);
const diagAwaiting = diagState().awaiting === "start";
const today = dayKey();
const exam = computed(() => examDay(cs.profile, plan.value));
const daysLeft = computed(() => (exam.value ? daysBetween(today, exam.value) : null));
const tasksOf = (d: string) => (d === today && cs.today ? cs.today.tasks : plan.value?.days.find((x) => x.date === d)?.tasks || []);
const overall = computed(() => {
  cs.stamp;
  const all = (plan.value?.days || []).flatMap((d) => tasksOf(d.date));
  const tot = all.reduce((a, t) => a + t.minutes, 0) || 1;
  return { pct: Math.round((all.reduce((a, t) => a + t.minutes * taskWeight(t), 0) / tot) * 100), done: all.filter((t) => t.status === "done").length, n: all.length };
});
const span = computed(() => (plan.value ? daysBetween(plan.value.startDate, plan.value.endDate) + 1 : 1));
const pos = (d: string) => (plan.value ? Math.max(0, Math.min(100, ((daysBetween(plan.value.startDate, d) + 0.5) / span.value) * 100)) : 0);
const phases = computed(() => (plan.value?.strategy.phases || []).map((p, i) => ({ ...p, i, w: daysBetween(p.from, p.to) + 1, past: p.to < today, cur: p.from <= today && today <= p.to })));
const kcls = (k: string) => (k === "vocab" ? "k-vocab" : KIND[k]?.cls || "");

// 月历
const months = computed(() => { if (!plan.value) return []; const out: string[] = []; let m = plan.value.startDate.slice(0, 7); const end = (exam.value || plan.value.endDate).slice(0, 7); while (m <= end && out.length < 24) { out.push(m); const d = parseDay(`${m}-01`); d.setMonth(d.getMonth() + 1); m = dayKey(d).slice(0, 7); } return out; });
const cal = computed(() => {
  cs.stamp;
  const m = ui.month || today.slice(0, 7); const first = parseDay(`${m}-01`);
  const lead = (first.getDay() + 6) % 7; const cells: { d: string; out: boolean; cls: string[]; n: number }[] = [];
  for (let i = 0; i < lead; i++) cells.push({ d: `x${i}`, out: true, cls: [], n: 0 });
  for (let d = new Date(first); d.getMonth() === first.getMonth(); d.setDate(d.getDate() + 1)) {
    const k = dayKey(d); const inPlan = !!plan.value && k >= plan.value.startDate && k <= plan.value.endDate; const ts = inPlan ? tasksOf(k) : [];
    const st = inPlan ? dayStatus(ts) : "";
    const cls = [inPlan ? "inplan" : "", st, k < today ? "past" : "", k === today ? "today" : "", k === exam.value ? "exam" : "", k === ui.sel ? "sel" : ""].filter(Boolean);
    if (k > today && st !== "rest") { const i = cls.indexOf("todo"); if (i >= 0) cls.splice(i, 1); }
    cells.push({ d: k, out: false, cls, n: ts.length });
  }
  return cells;
});
const mi = computed(() => months.value.indexOf(ui.month));
const monthZh = computed(() => { const [y, m] = (ui.month || today).split("-"); return `${y} 年 ${Number(m)} 月`; });
const selTasks = computed(() => tasksOf(ui.sel));
// 每周统计
const weeks = computed(() => {
  cs.stamp; if (!plan.value) return [];
  const start = addDays(plan.value.startDate, -((parseDay(plan.value.startDate).getDay() + 6) % 7));
  const out: { i: number; from: string; to: string; plan: number; done: number; n: number; ok: number; cur: boolean; future: boolean }[] = [];
  for (let w = start, i = 1; w <= plan.value.endDate; w = addDays(w, 7), i++) {
    const to = addDays(w, 6); const ts = plan.value.days.filter((d) => d.date >= w && d.date <= to).flatMap((d) => tasksOf(d.date));
    out.push({ i, from: w, to, plan: ts.reduce((a, t) => a + t.minutes, 0), done: Math.round(ts.reduce((a, t) => a + t.minutes * taskWeight(t), 0)), n: ts.length, ok: ts.filter((t) => t.status === "done").length, cur: w <= today && today <= to, future: w > today });
  }
  return out;
});
const h = (m: number) => (m >= 60 ? `${Math.round(m / 6) / 10} h` : `${m} 分钟`);

async function onEdited(p: Plan) { ui.edit = false; await setPlan(p); router.replace({ query: {} }); toast("目标已保存，计划已重新生成", "ok"); }
async function regen() {
  ui.regenBusy = true; ui.regenStage = "";
  const off = coach.onPlanProgress((t) => (ui.regenStage = t));
  try { const p = await coach.generatePlan({ useAi: ui.regenAi && aiState.configured }); await setPlan(p); ui.regen = false; toast("已重新生成计划", "ok"); }
  catch (e: any) { toast(`没有生成成功：${e?.message || e}`, "error"); }
  finally { off(); ui.regenBusy = false; }
}
</script>

<template>
  <div class="coach">
    <CoachBar>
      <template v-if="plan && !ui.edit">
        <button class="btn sm" @click="ui.edit = true"><Icon name="target" size="sm" />修改目标</button>
        <button class="btn sm" @click="ui.adjust = true"><Icon name="repeat" size="sm" />调整计划</button>
        <button class="btn sm" @click="ui.regen = true"><Icon name="refresh" size="sm" />重新生成</button>
      </template>
    </CoachBar>
    <div class="co-scroll">
      <SetupWizard v-if="ui.edit && cs.loaded" :initial="cs.profile" editing @done="onEdited" @cancel="ui.edit = false; router.replace({ query: {} })" />
      <EmptyState v-else-if="cs.loaded && !plan && diagAwaiting" icon="target" title="诊断结果已出，还没排计划" body="回到诊断结果，按诊断结果生成学习计划。"><RouterLink to="/today" class="btn primary">回到诊断结果</RouterLink></EmptyState>
      <EmptyState v-else-if="cs.loaded && !plan" icon="target" title="还没有学习计划" body="先回答几个问题，按你的考试时间和每天能学的时长排好计划。"><RouterLink to="/today" class="btn primary">开始设定</RouterLink></EmptyState>
      <div v-else-if="plan" class="co-inner">
        <div class="pl-tiles">
          <div class="card pl-tile"><span class="label">{{ cs.profile?.examDate ? "距考试" : "距计划结束" }}</span><b class="num">{{ daysLeft != null ? `${Math.max(0, daysLeft)} 天` : "—" }}</b><span class="muted">{{ exam ? `${mdZh(exam)} · ${weekdayZh(exam)}` : "" }}</span></div>
          <div class="card pl-tile"><span class="label">目标</span><b class="num">{{ cs.profile?.targetBand.overall?.toFixed(1) || "—" }}</b><span class="muted">{{ cs.profile?.currentBand?.overall ? `现在约 ${cs.profile.currentBand.overall.toFixed(1)}` : "当前水平按做题记录估计" }}</span></div>
          <div class="card pl-tile"><span class="label">计划周期</span><b class="num">{{ span }} 天</b><span class="muted">{{ mdShort(plan.startDate) }} – {{ mdShort(plan.endDate) }} · 每天 {{ cs.profile?.dailyMinutes || "—" }} 分钟</span></div>
          <div class="card pl-tile"><span class="label">总进度</span><b class="num">{{ overall.pct }}%</b><div class="bar"><i :style="{ width: overall.pct + '%' }" /></div><span class="muted">{{ overall.done }}/{{ overall.n }} 项任务</span></div>
        </div>

        <section class="card pl-summary">
          <span class="coach-av"><Icon name="chat" /></span>
          <div class="grow">
            <div class="row gap-2" style="margin-bottom: 6px"><span class="label" style="margin: 0">策略</span><span class="tag" :class="plan.strategy.source === 'ai' ? 'primary' : ''">{{ plan.strategy.source === "ai" ? "AI 教练制定" : plan.strategy.source === "rule" ? "规则模板" : "已生成" }}</span><span class="muted" style="font-size: var(--fs-11)">{{ mdZh(dayKey(new Date(plan.createdAt))) }}生成</span></div>
            <p class="selectable">{{ plan.strategy.summaryZh }}</p>
            <p v-if="plan.strategy.source === 'rule' && !aiState.configured" class="set-note" style="margin-top: 8px"><a class="link" @click="openAccessCode">填访问码启用 AI 教练</a>，可以按你的薄弱项重新制定策略。</p>
          </div>
        </section>

        <section class="card pl-sec">
          <div class="card-head"><h3>阶段</h3><span class="meta">{{ phases.length }} 个阶段，越往后越接近考试节奏</span></div>
          <div class="timeline">
            <div class="tl-track">
              <div v-for="p in phases" :key="p.id" class="tl-seg" :class="{ past: p.past, cur: p.cur }" :style="{ flex: p.w, '--i': p.i }" :title="`${p.name} ${p.from} – ${p.to}`">{{ p.name.replace("阶段", "") }}</div>
              <span v-if="today >= plan.startDate && today <= plan.endDate" class="tl-now" :style="{ left: pos(today) + '%' }" />
            </div>
            <div class="tl-ms"><i v-for="m in plan.strategy.milestones" :key="m.date + m.titleZh" :class="{ passed: m.date < today }" :style="{ left: pos(m.date) + '%' }" :title="`${mdZh(m.date)} ${m.titleZh}`" /></div>
          </div>
          <div class="phases">
            <div v-for="p in phases" :key="p.id" class="phase" :class="{ cur: p.cur }">
              <h4>{{ p.name }}<span v-if="p.cur" class="tag primary">进行中</span><span v-else-if="p.past" class="tag ok">已完成</span></h4>
              <div class="dates">{{ mdShort(p.from) }} – {{ mdShort(p.to) }} · {{ p.w }} 天</div>
              <p>{{ p.goalZh }}</p>
              <div class="focus-bar"><i v-for="k in FOCUS_KEYS" :key="k" :class="kcls(k)" :style="{ width: (p.focus[k] || 0) + '%' }" :title="`${FOCUS_ZH[k]} ${p.focus[k]}%`" /></div>
              <div class="focus-lg"><span v-for="k in FOCUS_KEYS" :key="k" :class="kcls(k)">{{ FOCUS_ZH[k] }} {{ p.focus[k] || 0 }}%</span></div>
            </div>
          </div>
        </section>

        <div class="pl-two">
          <section class="card pl-sec">
            <div class="card-head"><h3>日历</h3><span class="grow" />
              <div class="cal-nav"><button class="btn ghost sm icon" :disabled="mi <= 0" @click="ui.month = months[mi - 1]"><Icon name="chev-l" size="sm" /></button><b style="font-weight: 500; min-width: 92px; text-align: center">{{ monthZh }}</b><button class="btn ghost sm icon" :disabled="mi >= months.length - 1" @click="ui.month = months[mi + 1]"><Icon name="chev-r" size="sm" /></button></div>
            </div>
            <div class="cal">
              <div class="cal-grid">
                <div v-for="w in [1, 2, 3, 4, 5, 6, 0]" :key="w" class="cal-wd">{{ WEEK_ZH[w] }}</div>
                <button v-for="c in cal" :key="c.d" class="cal-d" :class="[...c.cls, { out: c.out }]" :disabled="c.out" @click="ui.sel = c.d">
                  <span class="num">{{ c.out ? "" : Number(c.d.slice(8)) }}</span>
                  <span v-if="c.n" class="mini"><i v-for="j in Math.min(c.n, 5)" :key="j" /></span>
                </button>
              </div>
              <div class="cal-legend"><span><i style="background: var(--c-primary)" />全部完成</span><span><i style="background: var(--c-primary-soft-2)" />完成一部分</span><span><i style="background: var(--c-wrong-soft)" />没完成</span><span><i style="background: var(--c-bg); border: 1px solid var(--c-border)" />待完成</span><span><i style="border: 1px dashed var(--c-border-strong)" />休息</span></div>
            </div>
          </section>
          <section class="card pl-sec day-panel">
            <div class="card-head"><h3>{{ ui.sel === today ? "今天" : mdZh(ui.sel) }}</h3><span class="meta">{{ weekdayZh(ui.sel) }}<template v-if="selTasks.length"> · {{ selTasks.length }} 项 · {{ selTasks.reduce((a, t) => a + t.minutes, 0) }} 分钟</template></span></div>
            <TaskRow v-for="x in selTasks" :key="x.id" :task="x" :readonly="ui.sel > today" />
            <p v-if="!selTasks.length" class="set-empty muted" style="padding: 10px 20px 14px">{{ plan && (ui.sel < plan.startDate || ui.sel > plan.endDate) ? "不在计划范围内" : "休息日" }}</p>
            <p v-else-if="ui.sel > today" class="set-note" style="padding: 6px 18px 4px">还没到这一天；想提前做可以去对应页面，做完会自动算进去。</p>
          </section>
        </div>

        <div class="pl-two">
          <section class="card pl-sec">
            <div class="card-head"><h3>每周统计</h3></div>
            <table class="wk-table">
              <thead><tr><th>周</th><th>日期</th><th>完成</th><th class="r">学习时长</th></tr></thead>
              <tbody>
                <tr v-for="w in weeks" :key="w.i" :class="{ cur: w.cur }"><td>第 {{ w.i }} 周<span v-if="w.cur" class="tag primary" style="margin-left: 6px">本周</span></td><td class="muted">{{ mdShort(w.from) }}–{{ mdShort(w.to) }}</td>
                  <td><div class="row gap-2"><div class="bar" :class="{ ok: w.n && w.ok === w.n }"><i :style="{ width: (w.n ? (w.ok / w.n) * 100 : 0) + '%' }" /></div><span class="num muted">{{ w.future ? `${w.n} 项` : `${w.ok}/${w.n}` }}</span></div></td>
                  <td class="r num">{{ w.future ? h(w.plan) : `${h(w.done)} / ${h(w.plan)}` }}</td></tr>
              </tbody>
            </table>
          </section>
          <section class="card pl-sec">
            <div class="card-head"><h3>里程碑</h3></div>
            <div class="ms-list">
              <div v-for="m in plan.strategy.milestones" :key="m.date + m.titleZh" class="ms" :class="{ passed: m.date < today }"><span class="d">{{ mdShort(m.date) }}</span><i class="pin" /><span class="t grow">{{ m.titleZh }}</span><span class="muted num" style="font-size: var(--fs-12)">{{ m.date < today ? "已过" : m.date === today ? "今天" : `还有 ${daysBetween(today, m.date)} 天` }}</span></div>
            </div>
          </section>
        </div>
      </div>
    </div>

    <AdjustDialog v-if="ui.adjust" @close="ui.adjust = false" />
    <Modal v-if="ui.regen" title="重新生成计划？" subtitle="按现在的目标从今天起重新排。已完成的练习记录不受影响。" :width="480" @close="!ui.regenBusy && (ui.regen = false)">
      <div class="opt-cards" style="margin-bottom: 6px">
        <button class="opt-card" :class="{ on: ui.regenAi && aiState.configured, disabled: !aiState.configured }" @click="aiState.configured ? (ui.regenAi = true) : openAccessCode()"><b><Icon name="spark" size="sm" />AI 教练制定</b><span>{{ aiState.configured ? "按目标、近期正确率和薄弱项定策略" : "填访问码启用 AI 教练" }}</span></button>
        <button class="opt-card" :class="{ on: !ui.regenAi || !aiState.configured }" @click="ui.regenAi = false"><b><Icon name="list" size="sm" />规则模板</b><span>离线可用，按固定比例分配</span></button>
      </div>
      <p v-if="ui.regenBusy" class="row gap-2 muted" style="margin-top: 10px"><span class="typing"><i /><i /><i /></span>{{ ui.regenStage || "正在生成…" }}</p>
      <template #footer><button class="btn" :disabled="ui.regenBusy" @click="ui.regen = false">取消</button><button class="btn primary" :disabled="ui.regenBusy" @click="regen">{{ ui.regenBusy ? "生成中…" : "重新生成" }}</button></template>
    </Modal>
  </div>
</template>
