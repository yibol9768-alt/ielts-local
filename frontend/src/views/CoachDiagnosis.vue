<script setup lang="ts">
// 能力画像（原「强弱项」页，现作为「报告」的第一个页签嵌在 StatsView 里，embedded=true）：
// 各科估分、强项/弱项（带证据与专项练习）、AI 诊断全文、题型正确率、错因分布、趋势、分 Part 与用时、写作口语分项。
// 单独打开 /diagnosis 时转到 /stats?tab=ability（路由里没做重定向时由这里兜底）。
import { computed, onMounted, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import CoachBar from "@/components/coach/CoachBar.vue";
import DiagnosticRun from "@/components/coach/DiagnosticRun.vue";
import PracticeDialog from "@/components/coach/PracticeDialog.vue";
import WeakList from "@/components/coach/WeakList.vue";
import { isLowSample } from "@/lib/mistakes";
import { CH_LABEL, coach, cs, diagState, loadCoach, saveDiagState, type Analysis, type Finding, type TypeStat } from "@/lib/coach";
import { aiState, md, openAccessCode, refreshAi } from "@/lib/ai";
import { loadLibrary } from "@/lib/library";
import { fmtBand, fmtDuration, fmtRatio, shortDate, tidyNums } from "@/lib/format";
import { openCoach } from "@/lib/coach/drawer";

const props = defineProps<{ embedded?: boolean }>();
const route = useRoute(); const router = useRouter();
if (!props.embedded && route.name === "diagnosis") router.replace({ path: "/stats", query: { tab: "ability", ...(route.query.diag ? { diag: route.query.diag } : {}) } });

const s = reactive({ loading: true, a: null as Analysis | null, err: "", updating: !!diagState().plan && diagState().planMode !== "first", /* 今天页首日诊断开的会话不算“更新诊断” */ practice: null as Finding | null, justUpdated: false, filter: "all" as "all" | "listening" | "reading" });
const r = reactive({ text: "", at: "", source: "", loading: false, streaming: false, err: "" });
async function load(force = false) {
  s.loading = true; s.err = "";
  try { if (force) saveDiagState({}); s.a = await coach.profileAnalysis(); } catch (e: any) { s.err = e?.message || "分析失败"; }
  s.loading = false;
  if (s.a && (s.a.questions || s.a.bands.some((b) => b.band != null))) report(false);
}
let queued = false; // 生成中又要求强制重写（刚更新完诊断）：这一段结束后接着重写
async function report(force: boolean) {
  if (r.loading) { if (force) queued = true; return; }
  r.loading = true; r.err = ""; let got = "";
  try {
    const x = await coach.diagnosisReport({ force }, (t) => { if (!r.streaming) { r.streaming = true; r.text = ""; } got += t; r.text = got; });
    r.text = x.text; r.at = x.generatedAt; r.source = x.source;
  } catch (e: any) { r.err = e?.message || "诊断解读没有生成"; }
  finally { r.loading = false; r.streaming = false; }
  if (queued) { queued = false; report(true); }
}
// ?diag=1：从今天页 / 练习记录页的「开始诊断」进来，直接进入诊断流程
onMounted(() => {
  if (!props.embedded && route.name === "diagnosis") return;
  if (route.query.diag === "1") { s.updating = true; router.replace({ query: { ...route.query, diag: undefined } }); }
  loadCoach(); refreshAi(); loadLibrary().catch(() => null); if (!s.updating) load(); else s.loading = false;
});
function adjustByDiag() { s.justUpdated = false; openCoach({ adjust: true, reason: `按最新诊断加强弱项：${a.value?.weaknesses.map((w) => w.labelZh).join("、")}` }); }
function finished(a: Analysis) { s.a = a; s.updating = false; s.justUpdated = true; r.text = ""; report(true); }

const a = computed(() => s.a);
const hasData = computed(() => !!a.value && (a.value.questions > 0 || a.value.bands.some((b) => b.band != null)));
const bandTxt = (b: number | null | undefined) => fmtBand(b);
const tone = (t: TypeStat) => (isLowSample(t.n) ? "low" : t.acc >= 0.75 ? "ok" : t.acc < 0.55 ? "bad" : "mid");
const types = computed(() => (a.value?.types || []).filter((t) => s.filter === "all" || t.channel === s.filter));
const typeGroups = computed(() => (["listening", "reading"] as const).map((ch) => ({ ch, list: types.value.filter((t) => t.channel === ch).sort((x, y) => x.acc - y.acc) })).filter((g) => g.list.length));
const CAUSE_C = ["var(--c-wrong)", "var(--c-warn)", "var(--k-listen)", "var(--k-read)", "var(--k-speak)", "var(--n-400)", "var(--k-vocab)", "var(--k-mock)"];
const W = 260, H = 64;
function spark(points: { acc: number }[]) {
  if (points.length < 2) return "";
  return points.map((p, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * W).toFixed(1)},${(H - p.acc * H).toFixed(1)}`).join(" ");
}
const missingSkills = computed(() => (["listening", "reading", "writing", "speaking"] as const).filter((k) => !a.value?.bands.some((b) => b.skill === k && b.band != null)).map((k) => CH_LABEL[k]).join("、"));
const practiceType = (t: TypeStat): Finding => ({ key: `${t.channel}:${t.key}`, labelZh: `${CH_LABEL[t.channel]} · ${t.labelZh}`, channel: t.channel, questionType: t.key, acc: t.acc, n: t.n, evidenceZh: `${t.n} 题，正确率 ${fmtRatio(t.acc)}` });
</script>

<template>
  <div class="coach" :class="{ 'dx-embedded': embedded }">
    <CoachBar v-if="!embedded" title="能力画像">
      <template v-if="!s.updating && hasData">
        <button class="btn sm" :disabled="s.loading" @click="load(true)"><Icon name="refresh" size="sm" />重新分析</button>
        <button class="btn sm primary" @click="s.updating = true"><Icon name="target" size="sm" />更新诊断</button>
      </template>
    </CoachBar>
    <div class="co-scroll">
      <DiagnosticRun v-if="s.updating" mode="update" back="stats" @finished="finished" @planned="s.updating = false; load()" @cancel="s.updating = false; load()" />

      <div v-else-if="s.loading" class="co-inner"><div class="dx-bands"><div v-for="i in 5" :key="i" class="skel" style="height: 118px; border-radius: 18px" /></div><div class="skel" style="height: 220px; border-radius: 18px; margin-top: 18px" /></div>

      <EmptyState v-else-if="!hasData" icon="target" title="还没有能力画像" body="做一套听力和一套阅读，就能看到估分和强弱项。">
        <button class="btn primary lg" @click="s.updating = true"><Icon name="target" size="sm" />开始诊断</button>
      </EmptyState>

      <div v-else-if="a" class="co-inner">
        <div v-if="s.justUpdated && cs.plan" class="banner"><Icon name="check" size="sm" /><span class="grow">诊断已更新{{ a.weaknesses.length ? `，弱项：${a.weaknesses.map((w) => w.labelZh).join("、")}` : "" }}。要不要按新诊断调整今天以后的计划？</span><button class="btn sm primary" @click="adjustByDiag">按新诊断调整计划</button></div>
        <div v-if="a.update.due" class="banner"><Icon name="info" size="sm" /><span class="grow">上次诊断后又做了 {{ a.update.setsSince }} 套，可以更新一下诊断，看看进步了多少。</span><button class="btn sm" @click="s.updating = true">更新诊断</button></div>
        <div class="dx-meta"><span class="grow">基于最近 {{ a.attempts }} 次练习、{{ a.questions }} 道有答案的题<template v-if="a.update.lastAt"> · 上次诊断 {{ shortDate(a.update.lastAt) }}</template> · 分析于 {{ shortDate(a.generatedAt) }}</span><template v-if="embedded"><button class="btn ghost sm" :disabled="s.loading" @click="load(true)"><Icon name="refresh" size="sm" />重新分析</button><button class="btn sm" @click="s.updating = true"><Icon name="target" size="sm" />更新诊断</button></template></div>

        <!-- 估分 -->
        <div class="dx-bands">
          <div class="card dx-band overall" :class="{ nob: a.overall.band == null }"><span class="label">总分估计</span><b class="serif num">{{ bandTxt(a.overall.band) }}</b><em v-if="a.overall.low != null && a.overall.high != null && a.overall.low !== a.overall.high">{{ bandTxt(a.overall.low) }} – {{ bandTxt(a.overall.high) }}</em><p>{{ a.overall.band == null ? `${missingSkills ? `还缺${missingSkills}的估分，` : ""}四科都有估分后才算总分` : a.overall.partial ? `缺${missingSkills}数据，仅按已有科目平均` : "四科平均，按 0.5 取整" }}</p></div>
          <div v-for="b in a.bands" :key="b.skill" class="card dx-band" :class="{ nob: b.band == null }">
            <span class="label">{{ CH_LABEL[b.skill] }}</span><b class="serif num">{{ bandTxt(b.band) }}</b>
            <em v-if="b.low != null && b.high != null && b.low !== b.high">{{ bandTxt(b.low) }} – {{ bandTxt(b.high) }}</em>
            <p>{{ tidyNums(b.basisZh) }}</p>
            <RouterLink v-if="b.band == null && b.skill === 'writing'" to="/writing" class="link">写一篇并 AI 改卷</RouterLink>
            <RouterLink v-else-if="b.band == null && b.skill === 'speaking'" to="/speaking" class="link">练一组口语</RouterLink>
          </div>
        </div>

        <!-- 强弱：强项为空时改单列（U5） -->
        <div class="dx-two" :class="{ single: !a.strengths.length }">
          <section class="card dx-sw">
            <div class="card-head"><h3>强项</h3><span class="meta">正确率最高、题量够的题型</span></div>
            <div v-for="(x, i) in a.strengths" :key="x.key" class="dx-f ok"><span class="dx-rank">{{ i + 1 }}</span><div class="grow"><b>{{ x.labelZh }}</b><p>{{ tidyNums(x.evidenceZh) }}</p></div><span class="dx-pct num">{{ x.acc != null ? fmtRatio(x.acc) : "" }}</span></div>
            <p v-if="!a.strengths.length" class="dx-none">题量还不够，多做几套后会出现。</p>
          </section>
          <section class="card dx-sw">
            <div class="card-head"><h3>需要处理</h3><span class="meta">弱项会自动进计划，多排这类题</span><span class="grow" /><RouterLink class="link" to="/stats?tab=mistakes">错题本</RouterLink></div>
            <WeakList :list="a.weaknesses" :thin-types="Array.isArray(a.thinTypes) ? a.thinTypes : undefined" @practice="(f) => (s.practice = f)" />
          </section>
        </div>

        <!-- AI 诊断 -->
        <section class="card dx-report">
          <div class="msg-head">
            <span class="coach-av"><Icon name="chat" /></span>
            <div class="grow"><b>{{ r.source === "rule" ? "诊断解读（规则版）" : "AI 诊断解读" }}</b><span>{{ r.at ? `${shortDate(r.at)} 生成 · 数据变化后自动更新` : r.loading ? "正在分析…" : "" }}</span></div>
            <button class="btn ghost sm" :disabled="r.loading" @click="report(true)"><Icon name="refresh" size="sm" />{{ r.loading ? "生成中" : "重新解读" }}</button>
          </div>
          <div v-if="r.loading && !r.text" class="msg-skel"><div class="skel" style="width: 96%" /><div class="skel" style="width: 90%" /><div class="skel" style="width: 70%" /><div class="skel" style="width: 84%" /></div>
          <div v-else-if="r.text" class="dx-md md selectable" v-html="md(tidyNums(r.text))" />
          <p v-else-if="r.err" class="err-t">{{ r.err }} <button type="button" class="link" @click="report(true)">重试</button></p>
          <p v-if="r.source === 'rule' && !aiState.configured" class="co-note" style="margin-top: 10px"><Icon name="user" size="xs" /> <button type="button" class="link" @click="openAccessCode">登录后启用 AI 诊断</button>，会分析弱项原因、给出具体练法和预计提分空间。</p>
        </section>

        <!-- 题型正确率 -->
        <section class="card pl-sec">
          <div class="card-head"><h3>题型正确率</h3><span class="meta">从低到高；不足 5 题标“题少”</span><span class="grow" />
            <div class="seg sm"><button :class="{ on: s.filter === 'all' }" @click="s.filter = 'all'">全部</button><button :class="{ on: s.filter === 'listening' }" @click="s.filter = 'listening'">听力</button><button :class="{ on: s.filter === 'reading' }" @click="s.filter = 'reading'">阅读</button></div>
          </div>
          <div class="dx-types">
            <template v-for="g in typeGroups" :key="g.ch">
              <div class="dx-tg">{{ CH_LABEL[g.ch] }}</div>
              <div v-for="t in g.list" :key="t.channel + t.key" class="dx-trow" :class="tone(t)">
                <span class="dx-tl ellipsis">{{ t.labelZh }}</span>
                <div class="dx-tbar"><i :style="{ width: Math.max(2, t.acc * 100) + '%' }" /><span class="dx-mark" /></div>
                <b class="num">{{ fmtRatio(t.acc) }}</b>
                <span class="muted num dx-tn">{{ t.correct }}/{{ t.n }}<em v-if="isLowSample(t.n)">题少</em></span>
                <button class="btn soft sm dx-go" title="练这类题" @click="s.practice = practiceType(t)">练</button>
              </div>
            </template>
            <div class="dx-legend"><span><i class="ok" />≥ 75%</span><span><i class="mid" />55–75%</span><span><i class="bad" />&lt; 55%</span><span><i class="low" />题少（不到 5 题）</span><span><i class="mk" />70% 参考线（约 6.5 分）</span></div>
          </div>
        </section>

        <div class="dx-two">
          <section class="card pl-sec">
            <div class="card-head"><h3>错因分布</h3><span class="meta">{{ a.causes.reduce((x, c) => x + c.n, 0) }} 道错题，按答案自动归类</span></div>
            <div v-if="a.causes.length" class="dx-causes">
              <div class="dx-stack"><i v-for="(c, i) in a.causes" :key="c.key" :style="{ width: c.pct * 100 + '%', background: CAUSE_C[i % CAUSE_C.length] }" :title="`${c.labelZh} ${c.n}`" /></div>
              <div v-for="(c, i) in a.causes" :key="c.key" class="dx-crow"><i :style="{ background: CAUSE_C[i % CAUSE_C.length] }" /><b>{{ c.labelZh }}</b><span class="grow muted">{{ tidyNums(c.hintZh) }}</span><span class="num">{{ c.n }} · {{ fmtRatio(c.pct) }}</span></div>
            </div>
            <p v-else class="dx-none">还没有错题。</p>
          </section>
          <section class="card pl-sec">
            <div class="card-head"><h3>趋势</h3><span class="meta">近 7 天 vs 前 7 天的正确率</span></div>
            <div class="dx-trends">
              <div v-for="t in a.trends" :key="t.channel" class="dx-trend">
                <div class="row gap-2"><b>{{ CH_LABEL[t.channel] }}</b><span class="grow" />
                  <template v-if="t.recentAcc != null && t.prevAcc != null"><span class="num">{{ Math.round(t.prevAcc * 100) }}% → <b>{{ Math.round(t.recentAcc * 100) }}%</b></span><span class="tag" :class="t.recentAcc - t.prevAcc >= 0.03 ? 'ok' : t.recentAcc - t.prevAcc <= -0.03 ? 'bad' : ''">{{ t.recentAcc - t.prevAcc >= 0 ? "+" : "" }}{{ Math.round((t.recentAcc - t.prevAcc) * 100) }}</span></template>
                  <span v-else class="muted" style="font-size: var(--fs-12)">{{ t.recentAcc == null ? "近 7 天没有记录，暂时没法对比" : "前 7 天（第 8–14 天前）没有记录，暂时没法对比" }}</span></div>
                <svg v-if="t.points.length >= 2" :viewBox="`-4 -4 ${W + 8} ${H + 8}`" class="dx-spark" :class="t.channel"><line x1="0" :y1="H * 0.3" :x2="W" :y2="H * 0.3" class="ref" /><path :d="spark(t.points)" /><circle v-for="(p, i) in t.points" :key="i" :cx="(i / (t.points.length - 1)) * W" :cy="H - p.acc * H" r="2.8"><title>{{ p.date }} {{ fmtRatio(p.acc) }}</title></circle></svg>
                <p v-else class="muted" style="font-size: var(--fs-12); padding: 8px 0">多练几天就能看到走势。</p>
              </div>
            </div>
          </section>
        </div>

        <div class="dx-two">
          <section class="card pl-sec">
            <div class="card-head"><h3>分 Part 与用时</h3></div>
            <table class="wk-table">
              <thead><tr><th>科目</th><th>Part</th><th>正确率</th><th class="r">题量</th></tr></thead>
              <tbody><tr v-for="p in a.parts" :key="p.channel + p.part"><td>{{ CH_LABEL[p.channel] }}</td><td>{{ p.part }}</td><td><div class="row gap-2"><div class="bar" :class="{ ok: p.acc >= 0.75 }"><i :style="{ width: p.acc * 100 + '%' }" /></div><span class="num">{{ fmtRatio(p.acc) }}</span></div></td><td class="r num">{{ p.n }}</td></tr></tbody>
            </table>
            <div class="dx-timing"><div v-for="t in a.timing" :key="t.channel"><span>{{ CH_LABEL[t.channel] }}每题平均</span><b class="num">{{ fmtDuration(t.secPerQ) }}</b><em v-if="t.channel === 'reading'">{{ t.overtime ? `${t.overtime}/${t.attempts} 次超时（每篇超过 20 分钟）` : "没有超时" }}</em><em v-else>{{ t.attempts }} 次练习</em></div></div>
          </section>
          <section class="card pl-sec">
            <div class="card-head"><h3>写作 · 口语分项</h3><span class="meta">来自 AI 改卷/评分的平均分</span></div>
            <div v-if="a.criteria.length" class="dx-crit">
              <template v-for="sk in (['writing', 'speaking'] as const)" :key="sk">
                <div v-if="a.criteria.some((c) => c.skill === sk)" class="dx-tg">{{ CH_LABEL[sk] }}</div>
                <div v-for="c in a.criteria.filter((x) => x.skill === sk)" :key="sk + c.key" class="crit"><span>{{ c.labelZh }}</span><div class="bar" :class="{ ok: c.avg >= 6.5 }"><i :style="{ width: (c.avg / 9) * 100 + '%' }" /></div><b class="num">{{ fmtBand(c.avg) }}</b></div>
              </template>
            </div>
            <EmptyState v-else icon="pen" title="还没有 AI 评分" body="写一篇作文点 AI 改卷，或练一组口语让 AI 评分，这里会显示四项评分标准里哪一项最弱。" />
          </section>
        </div>
      </div>
    </div>
    <PracticeDialog v-if="s.practice" :finding="s.practice" back="stats" @close="s.practice = null" />
  </div>
</template>

<style scoped>
button.link { border: 0; background: transparent; padding: 0; color: var(--c-primary-text); font: inherit; cursor: pointer; display: inline; }
button.link:hover { text-decoration: underline; text-underline-offset: 3px; }
</style>
