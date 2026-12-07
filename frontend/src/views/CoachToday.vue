<script setup lang="ts">
// 「今天」：默认首页。没设定过显示开局向导；有计划时显示督学消息、进度、打卡、今日任务和本周小结。
import { computed, onBeforeUnmount, onMounted, reactive, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import Icon from "@/components/ui/Icon.vue";
import CoachBar from "@/components/coach/CoachBar.vue";
import TaskRow from "@/components/coach/TaskRow.vue";
import SetupWizard from "@/components/coach/SetupWizard.vue";
import AdjustDialog from "@/components/coach/AdjustDialog.vue";
import DiagnosticRun from "@/components/coach/DiagnosticRun.vue";
import PracticeDialog from "@/components/coach/PracticeDialog.vue";
import { addDays, coach, cs, diagState, type Analysis, type Finding, dayKey, dayStatus, daysBetween, examDay, loadCoach, mdZh, paceText, parseDay, refreshToday, setPlan, taskWeight, WEEK_ZH, weekdayZh, type Plan } from "@/lib/coach";
import { aiState, openAccessCode, plainAi, refreshAi } from "@/lib/ai";
import { examPacks, isVocabPack, lib, loadPacks } from "@/lib/library";
import { shortDate } from "@/lib/format";

const m = reactive({ text: "", streaming: false, loading: false, err: "", at: "", stale: false, refreshing: false });
const ui = reactive({ adjust: false, diag: !!diagState().plan || diagState().awaiting === "start", practice: null as Finding | null });
const an = reactive({ a: null as Analysis | null });
async function loadFocus() { try { an.a = await coach.profileAnalysis(); } catch { an.a = null; } }
/** 读当天点评。today().stale 表示旧点评已因进度变化失效：先撤掉旧文字，再按最新进度重新生成 */
let againAfter = false; // 生成途中 today 又变 stale：这一段写完后再重写一次
async function loadMessage(force = false) {
  if (!cs.today) return;
  if (m.loading) { if (cs.today.stale) againAfter = true; return; }
  const fresh = cs.today.message;
  if (fresh && !force && !cs.today.stale) { m.text = fresh.text; m.at = fresh.generatedAt; m.stale = !!fresh.stale; m.err = ""; return; }
  m.refreshing = !force && (!!cs.today.stale || !!m.text);
  if (m.refreshing) { m.text = ""; m.at = ""; }
  m.loading = true; m.err = ""; m.stale = false; againAfter = false; let got = "";
  const base = cs.today;
  try {
    const r = await coach.dailyMessage({ force }, (t) => { if (!m.streaming) { m.streaming = true; m.text = ""; } got += t; m.text = got; });
    m.text = r.text; m.at = r.generatedAt; m.stale = !!r.stale;
    if (cs.today === base) { cs.today.message = r; cs.today.stale = false; } else if (cs.today && !cs.today.stale) cs.today.message = r;
  } catch (e: any) { m.err = e?.message || "督学消息没有生成"; if (cs.today?.stale) m.stale = true; }
  finally { m.loading = false; m.streaming = false; m.refreshing = false; }
  if (againAfter || (cs.today !== base && cs.today?.stale)) { againAfter = false; m.stale = false; loadMessage(); }
}
// 回到页面或点「刷新」后 today() 换了新对象：点评失效就自动重写；后端已有更新的点评就直接换上
watch(() => cs.today, (t) => {
  if (!t) return;
  if (m.loading) { if (t.stale) againAfter = true; return; }
  if (t.stale) loadMessage();
  else if (t.message && t.message.generatedAt !== m.at) { m.text = t.message.text; m.at = t.message.generatedAt; m.stale = !!t.message.stale; m.err = ""; }
});
const route = useRoute(); const router = useRouter();
async function init() {
  // 全新用户（从 "/" 进来、还没装任何题包）先走题库页的首次引导：填访问码 → 一键下载推荐题包
  if (route.redirectedFrom?.path === "/") {
    const packs = await loadPacks().catch(() => null);
    if (packs && !packs.some((p) => !isVocabPack(p))) { router.replace("/library"); return; }
  }
  await loadCoach(true);
  refreshAi();
  if (cs.plan) { loadMessage(); loadFocus(); }
}
const onFocus = () => { if (cs.plan) refreshToday(); };
onMounted(() => { init(); window.addEventListener("focus", onFocus); });
onBeforeUnmount(() => window.removeEventListener("focus", onFocus));
async function onGenerated(p: Plan) { ui.diag = false; await setPlan(p); m.text = ""; loadMessage(); loadFocus(); }

const t = computed(() => cs.today);
const pace = computed(() => cs.today?.pace || null);
const tasks = computed(() => t.value?.tasks || []);
const doneN = computed(() => tasks.value.filter((x) => x.status === "done").length);
const totalMin = computed(() => tasks.value.reduce((a, x) => a + x.minutes, 0));
const ratio = computed(() => (totalMin.value ? tasks.value.reduce((a, x) => a + x.minutes * taskWeight(x), 0) / totalMin.value : 0));
const exam = computed(() => examDay(cs.profile, cs.plan));
const daysLeft = computed(() => (exam.value ? daysBetween(dayKey(), exam.value) : null));
const phase = computed(() => cs.plan?.strategy.phases.find((p) => p.from <= dayKey() && dayKey() <= p.to));
const dayNo = computed(() => (cs.plan ? daysBetween(cs.plan.startDate, dayKey()) + 1 : 0));
const today = new Date();
const title = `${today.getMonth() + 1} 月 ${today.getDate()} 日，${weekdayZh(dayKey())}`;
const greet = (() => { const h = today.getHours(); return h < 6 ? "夜深了" : h < 11 ? "早上好" : h < 14 ? "中午好" : h < 18 ? "下午好" : "晚上好"; })();

// 本周（周一开始）
const week = computed(() => {
  cs.stamp;
  const k = dayKey(); const mon = addDays(k, -((parseDay(k).getDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const map = new Map((cs.plan?.days || []).map((d) => [d.date, d.date === k && t.value ? t.value.tasks : d.tasks]));
  const cols = days.map((d) => { const ts = map.get(d) || []; const plan = ts.reduce((a, x) => a + x.minutes, 0); const done = ts.reduce((a, x) => a + x.minutes * taskWeight(x), 0); return { d, wd: WEEK_ZH[parseDay(d).getDay()], plan, done, st: d > k ? (ts.length ? "future" : "rest") : dayStatus(ts), n: ts.length, ok: ts.filter((x) => x.status === "done").length, today: d === k }; });
  const max = Math.max(30, ...cols.map((c) => c.plan));
  return { cols, max, tasks: cols.reduce((a, c) => a + c.n, 0), ok: cols.reduce((a, c) => a + c.ok, 0), plan: cols.reduce((a, c) => a + c.plan, 0), done: Math.round(cols.reduce((a, c) => a + c.done, 0)) };
});
const last7 = computed(() => { cs.stamp; const map = new Map((cs.plan?.days || []).map((d) => [d.date, d.tasks])); return Array.from({ length: 7 }, (_, i) => { const d = addDays(dayKey(), i - 6); const ts = d === dayKey() && t.value ? t.value.tasks : map.get(d) || []; return { d, wd: i === 6 ? "今" : WEEK_ZH[parseDay(d).getDay()], st: dayStatus(ts), today: i === 6 }; }); });
const h = (m: number) => (m >= 60 ? `${Math.round(m / 6) / 10} 小时` : `${Math.round(m)} 分钟`);
const behindALot = computed(() => (t.value?.pace.status === "behind" && t.value.pace.deltaDays >= 3));
const focus = computed<Finding[]>(() => {
  const wf = (cs.today as any)?.weeklyFocus as { questionType: string; labelZh: string }[] | undefined;
  if (wf?.length) return wf.slice(0, 3).map((x) => { const w = an.a?.weaknesses.find((y) => y.questionType === x.questionType); return w || { key: x.questionType, labelZh: x.labelZh, questionType: x.questionType, channel: x.questionType.split(":")[0], evidenceZh: "计划本周多排这类题" }; });
  return (an.a?.weaknesses || []).slice(0, 2);
});
const noPacks = computed(() => lib.loaded && !examPacks().length);
</script>

<template>
  <div class="coach">
    <CoachBar :hide-tabs="!cs.plan">
      <span v-if="cs.plan" class="date">{{ mdZh(dayKey()) }}</span>
    </CoachBar>
    <div class="co-scroll">
      <div v-if="!cs.loaded" class="co-inner"><div class="skel" style="height: 40px; width: 280px; margin-bottom: 22px" /><div class="td-grid"><div class="td-main"><div class="skel" style="height: 170px; border-radius: 18px" /><div class="skel" style="height: 300px; border-radius: 18px" /></div><div class="td-side"><div class="skel" style="height: 160px; border-radius: 18px" /></div></div></div>

      <DiagnosticRun v-else-if="!cs.plan && ui.diag && cs.profile" mode="start" back="today" @planned="onGenerated" @finished="() => null" />
      <SetupWizard v-else-if="!cs.plan" :initial="cs.profile" @done="onGenerated" @diagnose="ui.diag = true" />

      <div v-else class="co-inner">
        <div v-if="noPacks" class="banner warn"><Icon name="info" size="sm" /><span class="grow">还没装题包，任务里的阅读、听力、写作暂时没有具体题目。</span><RouterLink to="/library" class="btn sm">去装题包</RouterLink></div>
        <div v-if="behindALot" class="banner"><Icon name="spark" size="sm" /><span class="grow">已经落后 {{ t?.pace.deltaDays || 0 }} 天了。不用硬追，可以让我按你现在的节奏把剩下的计划重排一下。</span><button class="btn sm" @click="ui.adjust = true">调整计划</button></div>

        <div class="td-hero">
          <div class="grow">
            <h2>{{ greet }}，今天是 {{ title }}</h2>
            <div class="sub">
              <span v-if="daysLeft != null">{{ cs.profile?.examDate ? (daysLeft > 0 ? `距考试还有 ${daysLeft} 天` : daysLeft === 0 ? "今天考试，加油" : "考试日已过") : daysLeft > 0 ? `距计划结束还有 ${daysLeft} 天` : daysLeft === 0 ? "今天是计划最后一天" : "计划已结束" }}</span><i v-if="phase" />
              <span v-if="phase">{{ phase.name }}</span><i />
              <span>计划第 {{ dayNo }} 天</span>
            </div>
          </div>
          <span v-if="pace" class="pace-pill" :class="pace.status"><i class="dot" />{{ paceText(pace) }}</span>
        </div>

        <div class="td-grid">
          <div class="td-main">
            <!-- 督学消息 -->
            <section class="card msg-card">
              <div class="msg-head">
                <span class="coach-av"><Icon name="chat" /></span>
                <div class="grow"><b>今日督学</b><span>{{ m.at ? `${shortDate(m.at)} 写给你` : m.refreshing ? "进度有变化，正在按最新进度重写…" : m.loading ? "正在写…" : "" }}</span></div>
                <button class="btn ghost sm" :disabled="m.loading" title="重新生成今天的点评" @click="loadMessage(true)"><Icon name="refresh" size="sm" />{{ m.loading ? "生成中" : "换一段" }}</button>
              </div>
              <div v-if="m.loading && !m.text" class="msg-skel"><div class="skel" style="width: 96%" /><div class="skel" style="width: 88%" /><div class="skel" style="width: 64%" /></div>
              <p v-else-if="m.text" class="msg-body selectable">{{ plainAi(m.text) }}<span v-if="m.streaming" class="cursor" /></p>
              <p v-else-if="m.err" class="err-t">{{ m.err }} <a class="link" @click="loadMessage(true)">重试</a></p>
              <button v-if="m.stale && !m.loading" class="msg-stale" @click="loadMessage()"><Icon name="refresh" size="sm" />进度已变化，点此更新点评</button>
              <div class="msg-foot">
                <template v-if="aiState.checked && !aiState.configured && ['needs_code', 'invalid_code'].includes(aiState.status)"><Icon name="key" size="sm" /><span>这是规则生成的简评。<a class="link" @click="openAccessCode">填访问码启用 AI 教练</a>，会按你的正确率和快慢写具体建议。</span></template>
                <template v-else><span class="grow">有想法或遇到困难，直接跟教练说。</span><RouterLink to="/coach" class="btn sm"><Icon name="chat" size="sm" />和教练聊聊</RouterLink></template>
              </div>
            </section>

            <!-- 本周重点攻克（来自强弱项诊断） -->
            <section v-if="focus.length" class="card focus-card">
              <span class="kind-ic k-mock"><Icon name="target" /></span>
              <div class="grow">
                <div class="row gap-2"><h3>本周重点攻克</h3><span class="grow" /><RouterLink to="/diagnosis" class="btn ghost sm">看强弱项<Icon name="chev-r" size="xs" /></RouterLink></div>
                <div class="chips"><button v-for="w in focus" :key="w.key" class="fc-item" @click="ui.practice = w"><b>{{ w.labelZh }}</b><span v-if="w.acc != null">{{ Math.round(w.acc * 100) }}%</span><span class="link" style="color: var(--c-primary)">去专项练习 ›</span></button></div>
                <p v-if="an.a?.update.due" class="set-note" style="margin-top: 8px">上次诊断后又做了 {{ an.a.update.setsSince }} 套，<RouterLink to="/diagnosis">更新一下诊断</RouterLink>。</p>
              </div>
            </section>
            <section v-else-if="an.a && !an.a.questions" class="card focus-card">
              <span class="kind-ic k-mock"><Icon name="target" /></span>
              <div class="grow"><h3>还不知道你的强弱项</h3><p class="set-note" style="margin-top: 4px">做一套听力和一套阅读的诊断，计划会按你的弱题型多排专项练习。</p></div>
              <RouterLink to="/diagnosis" class="btn sm">去诊断</RouterLink>
            </section>

            <!-- 今日任务 -->
            <section class="card tasks-card">
              <div class="card-head">
                <svg class="ring" :class="{ full: ratio >= 0.999 }" viewBox="0 0 44 44"><circle class="bg" cx="22" cy="22" r="18" /><circle class="fg" cx="22" cy="22" r="18" :stroke-dasharray="113.1" :stroke-dashoffset="113.1 * (1 - ratio)" /><text x="22" y="22">{{ Math.round(ratio * 100) }}%</text></svg>
                <div class="grow"><h3>今天的任务</h3><div class="meta">{{ tasks.length ? `${doneN}/${tasks.length} 项完成 · 共约 ${h(totalMin)}` : "休息日" }}</div></div>
                <button class="btn ghost sm" @click="refreshToday"><Icon name="refresh" size="sm" />刷新</button>
              </div>
              <div v-if="tasks.length && doneN === tasks.length" class="all-done"><Icon name="check" size="sm" />今天的任务全部完成，打卡成功。想多练可以去题库挑几篇，或者早点休息。</div>
              <TaskRow v-for="x in tasks" :key="x.id" :task="x" />
              <div v-if="!tasks.length" class="tasks-empty"><h4>今天休息</h4><p>按计划今天不安排练习。想保持手感，可以背几个单词。</p><div class="row gap-2" style="justify-content: center; margin-top: 14px"><RouterLink to="/vocab" class="btn sm">背单词</RouterLink></div></div>
              <p v-if="tasks.length" class="set-note" style="padding: 4px 20px 6px">点任务直接开始；做完后按练习记录自动打勾。</p>
            </section>
          </div>

          <aside class="td-side">
            <section v-if="t" class="card side-card">
              <div class="label"><Icon name="target" size="sm" />进度</div>
              <div class="pace-big" :class="pace?.status">{{ paceText(pace) }}</div>
              <div class="pace-bars">
                <div class="pb"><span>按计划</span><div class="bar avg"><i :style="{ width: Math.min(100, t.pace.expectedPct) + '%' }" /></div><b class="num">{{ Math.round(t.pace.expectedPct) }}%</b></div>
                <div class="pb"><span>实际完成</span><div class="bar" :class="{ ok: pace?.status !== 'behind' }"><i :style="{ width: Math.min(100, t.pace.actualPct) + '%' }" /></div><b class="num">{{ Math.round(t.pace.actualPct) }}%</b></div>
              </div>
              <p class="pace-note">{{ t.pace.status === "behind" ? "差的部分不用一天补完，每天多做一点，或者让教练帮你重排。" : t.pace.status === "ahead" ? "节奏很好。多出来的时间可以用来复盘错题。" : "照这个节奏走，考前能按时练完。" }}</p>
            </section>
            <section v-if="t" class="card side-card">
              <div class="label"><Icon name="flag" size="sm" />连续打卡</div>
              <div class="streak-row"><b class="num">{{ t.streak }}</b><span class="muted">天</span></div>
              <div class="week-dots"><div v-for="d in last7" :key="d.d" :class="{ today: d.today }"><i :class="d.st" /><span>{{ d.wd }}</span></div></div>
            </section>
            <section class="card side-card">
              <div class="label"><Icon name="chart" size="sm" />本周小结</div>
              <div class="wk-chart">
                <div v-for="c in week.cols" :key="c.d" class="wk-col" :class="{ today: c.today }" :title="`${c.d}：计划 ${c.plan} 分钟，完成约 ${Math.round(c.done)} 分钟`">
                  <div class="wk-bar" :style="{ height: (c.plan / week.max) * 72 + 'px' }"><i :style="{ height: c.plan ? (c.done / c.plan) * 100 + '%' : '0' }" /></div><span>{{ c.wd }}</span>
                </div>
              </div>
              <div class="wk-stats"><div><b class="num">{{ week.ok }}/{{ week.tasks }}</b><span>任务完成</span></div><div><b class="num">{{ h(week.done) }}</b><span>已学 / 计划 {{ h(week.plan) }}</span></div></div>
            </section>
            <section v-if="daysLeft != null && daysLeft >= 0" class="card side-card">
              <div class="label"><Icon name="clock" size="sm" />{{ cs.profile?.examDate ? "考试倒计时" : "距计划结束" }}</div>
              <div class="count-big"><b class="num">{{ daysLeft }}</b><span class="muted">天</span></div>
              <div class="count-sub">{{ exam ? mdZh(exam) : "" }}{{ cs.profile?.examDate ? "考试" : "计划结束" }} · 目标 {{ cs.profile?.targetBand.overall?.toFixed(1) }}</div>
            </section>
          </aside>
        </div>
      </div>
    </div>
    <PracticeDialog v-if="ui.practice" :finding="ui.practice" back="today" @close="ui.practice = null" />
    <AdjustDialog v-if="ui.adjust" :reason="behindALot ? '落后了，帮我按现在的节奏把进度追回来' : ''" @close="ui.adjust = false" />
  </div>
</template>
