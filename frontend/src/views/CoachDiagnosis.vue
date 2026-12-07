<script setup lang="ts">
// 强弱项：各科估分、强项/弱项（带证据与专项练习）、AI 诊断全文、题型正确率、错因分布、趋势、分 Part 与用时、写作口语分项
import { computed, onMounted, reactive } from "vue";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import CoachBar from "@/components/coach/CoachBar.vue";
import DiagnosticRun from "@/components/coach/DiagnosticRun.vue";
import PracticeDialog from "@/components/coach/PracticeDialog.vue";
import AdjustDialog from "@/components/coach/AdjustDialog.vue";
import { CH_LABEL, coach, cs, diagState, loadCoach, saveDiagState, type Analysis, type Finding, type TypeStat } from "@/lib/coach";
import { aiState, md, openAccessCode, refreshAi } from "@/lib/ai";
import { loadLibrary } from "@/lib/library";
import { shortDate } from "@/lib/format";

const s = reactive({ loading: true, a: null as Analysis | null, err: "", updating: !!diagState().plan, practice: null as Finding | null, justUpdated: false, adjust: false, filter: "all" as "all" | "listening" | "reading" });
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
onMounted(() => { loadCoach(); refreshAi(); loadLibrary().catch(() => null); if (!s.updating) load(); else s.loading = false; });
function finished(a: Analysis) { s.a = a; s.updating = false; s.justUpdated = true; r.text = ""; report(true); }

const a = computed(() => s.a);
const hasData = computed(() => !!a.value && (a.value.questions > 0 || a.value.bands.some((b) => b.band != null)));
const bandTxt = (b: number | null | undefined) => (b == null ? "—" : b.toFixed(1));
const tone = (t: TypeStat) => (t.lowSample ? "low" : t.acc >= 0.75 ? "ok" : t.acc < 0.55 ? "bad" : "mid");
const types = computed(() => (a.value?.types || []).filter((t) => s.filter === "all" || t.channel === s.filter));
const typeGroups = computed(() => (["listening", "reading"] as const).map((ch) => ({ ch, list: types.value.filter((t) => t.channel === ch).sort((x, y) => x.acc - y.acc) })).filter((g) => g.list.length));
const CAUSE_C = ["var(--c-wrong)", "var(--c-warn)", "var(--k-listen)", "var(--k-read)", "var(--k-speak)", "var(--n-400)", "var(--k-vocab)", "var(--k-mock)"];
const W = 260, H = 64;
function spark(points: { acc: number }[]) {
  if (points.length < 2) return "";
  return points.map((p, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * W).toFixed(1)},${(H - p.acc * H).toFixed(1)}`).join(" ");
}
const missingSkills = computed(() => (["listening", "reading", "writing", "speaking"] as const).filter((k) => !a.value?.bands.some((b) => b.skill === k && b.band != null)).map((k) => CH_LABEL[k]).join("、"));
/** 典型错题：直接用后端给的篇目标题（title，旧字段 titleZh 同值） */
const refTitle = (q: { title?: string; titleZh?: string }) => q.title || q.titleZh || "查看解析";
const fmtSec = (x: number | null) => (x == null ? "—" : x >= 60 ? `${Math.floor(x / 60)} 分 ${x % 60} 秒` : `${x} 秒`);
const practiceType = (t: TypeStat): Finding => ({ key: `${t.channel}:${t.key}`, labelZh: `${CH_LABEL[t.channel]} · ${t.labelZh}`, channel: t.channel, questionType: t.key, acc: t.acc, n: t.n, evidenceZh: `${t.n} 题，正确率 ${Math.round(t.acc * 100)}%` });
</script>

<template>
  <div class="coach">
    <CoachBar>
      <template v-if="!s.updating">
        <button class="btn sm" :disabled="s.loading" @click="load(true)"><Icon name="refresh" size="sm" />重新分析</button>
        <button class="btn sm primary" @click="s.updating = true"><Icon name="target" size="sm" />{{ hasData ? "更新诊断" : "开始诊断" }}</button>
      </template>
    </CoachBar>
    <div class="co-scroll">
      <DiagnosticRun v-if="s.updating" mode="update" back="diagnosis" @finished="finished" @planned="s.updating = false; load()" @cancel="s.updating = false; load()" />

      <div v-else-if="s.loading" class="co-inner"><div class="dx-bands"><div v-for="i in 5" :key="i" class="skel" style="height: 118px; border-radius: 18px" /></div><div class="skel" style="height: 220px; border-radius: 18px; margin-top: 18px" /></div>

      <EmptyState v-else-if="!hasData" icon="target" title="还没有足够的练习记录" body="做一套听力和一套阅读的整套诊断，就能看到各科估分、哪类题型强、哪类弱、主要错在哪里。">
        <button class="btn primary lg" @click="s.updating = true"><Icon name="target" size="sm" />开始诊断</button>
      </EmptyState>

      <div v-else-if="a" class="co-inner">
        <div v-if="s.justUpdated && cs.plan" class="banner"><Icon name="check" size="sm" /><span class="grow">诊断已更新{{ a.weaknesses.length ? `，弱项：${a.weaknesses.map((w) => w.labelZh).join("、")}` : "" }}。要不要按新诊断调整今天以后的计划？</span><button class="btn sm primary" @click="s.adjust = true">按新诊断调整计划</button></div>
        <div v-if="a.update.due" class="banner"><Icon name="info" size="sm" /><span class="grow">上次诊断后又做了 {{ a.update.setsSince }} 套，可以更新一下诊断，看看进步了多少。</span><button class="btn sm" @click="s.updating = true">更新诊断</button></div>
        <div class="dx-meta">基于最近 {{ a.attempts }} 次练习、{{ a.questions }} 道有答案的题<template v-if="a.update.lastAt"> · 上次诊断 {{ shortDate(a.update.lastAt) }}</template> · 分析于 {{ shortDate(a.generatedAt) }}</div>

        <!-- 估分 -->
        <div class="dx-bands">
          <div class="card dx-band overall" :class="{ nob: a.overall.band == null }"><span class="label">总分估计</span><b class="serif num">{{ bandTxt(a.overall.band) }}</b><em v-if="a.overall.low != null && a.overall.high != null && a.overall.low !== a.overall.high">{{ bandTxt(a.overall.low) }} – {{ bandTxt(a.overall.high) }}</em><p>{{ a.overall.band == null ? `${missingSkills ? `还缺${missingSkills}的估分，` : ""}四科都有估分后才算总分` : a.overall.partial ? `缺${missingSkills}数据，仅按已有科目平均` : "四科平均，按 0.5 取整" }}</p></div>
          <div v-for="b in a.bands" :key="b.skill" class="card dx-band" :class="{ nob: b.band == null }">
            <span class="label">{{ CH_LABEL[b.skill] }}</span><b class="serif num">{{ bandTxt(b.band) }}</b>
            <em v-if="b.low != null && b.high != null && b.low !== b.high">{{ bandTxt(b.low) }} – {{ bandTxt(b.high) }}</em>
            <p>{{ b.basisZh }}</p>
            <RouterLink v-if="b.band == null && b.skill === 'writing'" to="/writing" class="link">写一篇并 AI 改卷</RouterLink>
            <RouterLink v-else-if="b.band == null && b.skill === 'speaking'" to="/speaking" class="link">练一组口语</RouterLink>
          </div>
        </div>

        <!-- 强弱 -->
        <div class="dx-two">
          <section class="card dx-sw">
            <div class="card-head"><h3>强项</h3><span class="meta">正确率最高、题量够的题型</span></div>
            <div v-for="(x, i) in a.strengths" :key="x.key" class="dx-f ok"><span class="dx-rank">{{ i + 1 }}</span><div class="grow"><b>{{ x.labelZh }}</b><p>{{ x.evidenceZh }}</p></div><span class="dx-pct num">{{ x.acc != null ? Math.round(x.acc * 100) + "%" : "" }}</span></div>
            <p v-if="!a.strengths.length" class="dx-none">题量还不够，多做几套后会出现。</p>
          </section>
          <section class="card dx-sw">
            <div class="card-head"><h3>需要处理</h3><span class="meta">弱项会自动进计划，多排这类题</span></div>
            <div v-for="(x, i) in a.weaknesses" :key="x.key" class="dx-f bad">
              <span class="dx-rank">{{ i + 1 }}</span>
              <div class="grow"><b>{{ x.labelZh }}</b><p>{{ x.evidenceZh }}</p>
                <p v-if="x.refs?.length" class="dx-refs"><span class="dx-refs-l">典型错题</span><span class="dx-refs-list"><RouterLink v-for="q in x.refs" :key="q.resultId + q.qNumber" :to="{ name: 'review', params: { resultId: q.resultId }, query: { from: 'diagnosis', ...(q.questionId ? { questionId: q.questionId } : { q: q.qNumber }) } }"><span class="ref-t" :title="refTitle(q)">{{ refTitle(q) }}</span><span v-if="q.qNumber">第 {{ q.qNumber }} 题</span></RouterLink></span></p>
              </div>
              <button class="btn sm soft" @click="s.practice = x"><Icon name="target" size="sm" />去专项练习</button>
            </div>
            <p v-if="!a.weaknesses.length" class="dx-none">没有明显弱项，保持节奏。</p>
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
          <div v-else-if="r.text" class="dx-md md selectable" v-html="md(r.text)" />
          <p v-else-if="r.err" class="err-t">{{ r.err }} <a class="link" @click="report(true)">重试</a></p>
          <p v-if="r.source === 'rule' && !aiState.configured" class="set-note" style="margin-top: 10px"><Icon name="key" size="xs" /> <a class="link" @click="openAccessCode">填访问码启用 AI 诊断</a>，会分析弱项原因、给出具体练法和预计提分空间。</p>
        </section>

        <!-- 题型正确率 -->
        <section class="card pl-sec">
          <div class="card-head"><h3>题型正确率</h3><span class="meta">从低到高；少于 8 题标“样本少”</span><span class="grow" />
            <div class="seg sm"><button :class="{ on: s.filter === 'all' }" @click="s.filter = 'all'">全部</button><button :class="{ on: s.filter === 'listening' }" @click="s.filter = 'listening'">听力</button><button :class="{ on: s.filter === 'reading' }" @click="s.filter = 'reading'">阅读</button></div>
          </div>
          <div class="dx-types">
            <template v-for="g in typeGroups" :key="g.ch">
              <div class="dx-tg">{{ CH_LABEL[g.ch] }}</div>
              <div v-for="t in g.list" :key="t.channel + t.key" class="dx-trow" :class="tone(t)">
                <span class="dx-tl ellipsis">{{ t.labelZh }}</span>
                <div class="dx-tbar"><i :style="{ width: Math.max(2, t.acc * 100) + '%' }" /><span class="dx-mark" /></div>
                <b class="num">{{ Math.round(t.acc * 100) }}%</b>
                <span class="muted num dx-tn">{{ t.correct }}/{{ t.n }}<em v-if="t.lowSample">样本少</em></span>
                <button class="btn soft sm dx-go" title="练这类题" @click="s.practice = practiceType(t)">练</button>
              </div>
            </template>
            <div class="dx-legend"><span><i class="ok" />≥ 75%</span><span><i class="mid" />55–75%</span><span><i class="bad" />&lt; 55%</span><span><i class="low" />样本少</span><span><i class="mk" />70% 参考线（约 6.5 分）</span></div>
          </div>
        </section>

        <div class="dx-two">
          <section class="card pl-sec">
            <div class="card-head"><h3>错因分布</h3><span class="meta">{{ a.causes.reduce((x, c) => x + c.n, 0) }} 道错题，按答案自动归类</span></div>
            <div v-if="a.causes.length" class="dx-causes">
              <div class="dx-stack"><i v-for="(c, i) in a.causes" :key="c.key" :style="{ width: c.pct * 100 + '%', background: CAUSE_C[i % CAUSE_C.length] }" :title="`${c.labelZh} ${c.n}`" /></div>
              <div v-for="(c, i) in a.causes" :key="c.key" class="dx-crow"><i :style="{ background: CAUSE_C[i % CAUSE_C.length] }" /><b>{{ c.labelZh }}</b><span class="grow muted">{{ c.hintZh }}</span><span class="num">{{ c.n }} · {{ Math.round(c.pct * 100) }}%</span></div>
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
                <svg v-if="t.points.length >= 2" :viewBox="`-4 -4 ${W + 8} ${H + 8}`" class="dx-spark" :class="t.channel"><line x1="0" :y1="H * 0.3" :x2="W" :y2="H * 0.3" class="ref" /><path :d="spark(t.points)" /><circle v-for="(p, i) in t.points" :key="i" :cx="(i / (t.points.length - 1)) * W" :cy="H - p.acc * H" r="2.8"><title>{{ p.date }} {{ Math.round(p.acc * 100) }}%</title></circle></svg>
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
              <tbody><tr v-for="p in a.parts" :key="p.channel + p.part"><td>{{ CH_LABEL[p.channel] }}</td><td>{{ p.part }}</td><td><div class="row gap-2"><div class="bar" :class="{ ok: p.acc >= 0.75 }"><i :style="{ width: p.acc * 100 + '%' }" /></div><span class="num">{{ Math.round(p.acc * 100) }}%</span></div></td><td class="r num">{{ p.n }}</td></tr></tbody>
            </table>
            <div class="dx-timing"><div v-for="t in a.timing" :key="t.channel"><span>{{ CH_LABEL[t.channel] }}每题平均</span><b class="num">{{ fmtSec(t.secPerQ) }}</b><em v-if="t.channel === 'reading'">{{ t.overtime ? `${t.overtime}/${t.attempts} 次超时（每篇超过 20 分钟）` : "没有超时" }}</em><em v-else>{{ t.attempts }} 次练习</em></div></div>
          </section>
          <section class="card pl-sec">
            <div class="card-head"><h3>写作 · 口语分项</h3><span class="meta">来自 AI 改卷/评分的平均分</span></div>
            <div v-if="a.criteria.length" class="dx-crit">
              <template v-for="sk in (['writing', 'speaking'] as const)" :key="sk">
                <div v-if="a.criteria.some((c) => c.skill === sk)" class="dx-tg">{{ CH_LABEL[sk] }}</div>
                <div v-for="c in a.criteria.filter((x) => x.skill === sk)" :key="sk + c.key" class="crit"><span>{{ c.labelZh }}</span><div class="bar" :class="{ ok: c.avg >= 6.5 }"><i :style="{ width: (c.avg / 9) * 100 + '%' }" /></div><b class="num">{{ c.avg.toFixed(1) }}</b></div>
              </template>
            </div>
            <EmptyState v-else icon="pen" title="还没有 AI 评分" body="写一篇作文点 AI 改卷，或练一组口语让 AI 评分，这里会显示四项评分标准里哪一项最弱。" />
          </section>
        </div>
      </div>
    </div>
    <AdjustDialog v-if="s.adjust" :reason="`按最新诊断加强弱项：${a?.weaknesses.map((w) => w.labelZh).join('、')}`" @close="s.adjust = false" @applied="s.justUpdated = false" />
    <PracticeDialog v-if="s.practice" :finding="s.practice" @close="s.practice = null" />
  </div>
</template>
