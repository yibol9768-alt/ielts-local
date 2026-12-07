<script setup lang="ts">
// 写作复盘：题目、作文（AI 批注高亮）、AI 改卷（分项分、逐句批注、改写范文、提分清单）、同题历次对比
import { computed, onMounted, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import ZoomImage from "@/exam/ZoomImage.vue";
import { api } from "@/lib/api";
import { bandLine, BAND_NOTE, critText, fmtBand, rangeText } from "@/lib/band";
import { ai, aiErrorText, aiState, openAccessCode, refreshAi, usageText, type Grade } from "@/lib/ai";
import { clock, dateTime } from "@/lib/format";
import { chartText, countWords, getGrade, hasRef, history, images, promptText, saveGrade, setBand, taskOf, type WPart, type WRecord } from "@/lib/writing";
import WritingReference from "@/components/WritingReference.vue";
import { reveal } from "@/lib/scroll";

const route = useRoute(); const router = useRouter();
const id = String(route.params.attemptId);
const s = reactive({ loading: true, error: "", unit: null as any, part: null as WPart | null, text: "", elapsed: 0, at: "", grade: null as Grade | null, grading: false, gErr: "", saveErr: "", sel: -1, hist: [] as WRecord[], tab: "grade" as "grade" | "ref" });
onMounted(async () => {
  refreshAi();
  try {
    const r = await api.get<any>(`/practice/v1/units/writing/attempts/${id}/review`);
    s.unit = r.unit; s.part = r.parts?.find((p: WPart) => p.id === r.attempt?.partId) || r.parts?.[0] || null;
    s.text = r.answerText || ""; s.elapsed = r.attempt?.elapsedSeconds || 0; s.at = r.attempt?.submittedAt || "";
    s.grade = await getGrade(id);
    s.hist = (await history()).filter((h) => h.unitId === r.attempt?.unitId);
  } catch (e: any) { s.error = e.message; }
  s.loading = false;
});
const task = computed(() => taskOf(s.part || undefined));
// 改卷状态：AI 一返回结果就结束“改卷中”，保存结果和历次分数在后面做，不再拖住按钮；
// 重新改卷时旧结果留着，顶部横条说明正在重改；失败时横条给出原因和「重试」，按钮恢复可点。
let gradeSeq = 0;
async function grade() {
  if (!s.part || s.grading) return;
  const my = ++gradeSeq;
  s.grading = true; s.gErr = ""; s.saveErr = "";
  let g: Grade | null = null;
  try {
    const imgs = images(s.part); const chart = task.value === "task1" ? chartText(s.part) : "";
    g = await ai.gradeWriting({ task: task.value, question: promptText(s.part), answerText: s.text, ...(chart ? { chartDescription: chart } : imgs.length ? { chartDescription: "（题目附图，图表数据见题干；如有需要请按考生描述判断）" } : {}) });
  } catch (e: any) { if (my === gradeSeq) s.gErr = aiErrorText(e, " AI 改卷"); }
  finally { if (my === gradeSeq) s.grading = false; }
  if (!g || my !== gradeSeq) return;
  s.grade = g; s.sel = -1;
  try {
    await saveGrade(id, g); await setBand(id, g.overallBand);
    const uid = s.unit?.id || s.hist[0]?.unitId;
    s.hist = (await history()).filter((h) => h.unitId === uid);
  } catch (e: any) { s.saveErr = `这次改卷结果没能保存到本机（${e?.message || e}），关掉页面后需要重新改卷。`; }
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
</script>

<template>
  <div class="review wreview">
    <header class="rv-bar drag">
      <button class="btn ghost sm icon" title="返回写作" @click="router.push(route.query.from === 'today' || route.query.from === 'diagnosis' ? `/${route.query.from}` : route.query.from === 'history' ? '/writing?view=history' : '/writing')"><Icon name="chev-l" /></button>
      <h1 class="serif ellipsis">{{ s.unit?.titleZh || s.unit?.title || "写作复盘" }}</h1>
      <span class="tag outline">{{ task === "task1" ? "Task 1" : "Task 2" }}</span>
      <div class="score-strip"><span class="row gap-1 muted-2"><Icon name="clock" size="sm" />用时 {{ clock(s.elapsed) }}</span><span class="muted-2 num">{{ words }} 词</span><span class="muted num">{{ dateTime(s.at) }}</span></div>
      <span class="grow" />
      <button v-if="s.unit" class="btn sm" @click="router.push(`/write/${s.unit.id}?fresh=1`)"><Icon name="refresh" size="sm" />再写一次</button>
      <button class="btn primary sm g-btn" :disabled="s.grading || !s.text.trim()" @click="grade"><Icon :name="s.gErr && !s.grading ? 'refresh' : 'spark'" size="sm" />{{ s.grading ? "AI 改卷中…" : s.gErr && !s.grade ? "重试改卷" : s.grade ? "重新改卷" : "AI 改卷" }}</button>
    </header>
    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 36%; height: 26px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="打不开这篇作文" :body="s.error" />
    <div v-else class="rv-body">
      <section class="rv-passage w-left">
        <div class="rv-scroll selectable">
          <div v-if="s.part" class="w-q"><div class="label">题目</div><p v-for="(p, i) in promptText(s.part).split(/\n\n/)" :key="i">{{ p }}</p><ZoomImage v-for="src in images(s.part)" :key="src" :src="src" class="w-img" /></div>
          <div class="label">我的作文</div>
          <div class="essay-view"><template v-for="(g, i) in segs" :key="i"><mark v-if="g.anns.length" :data-ann="g.anns.join(' ')" class="ann" :class="[`k-${g.type}`, { on: g.anns.includes(s.sel), multi: g.anns.length > 1 }]" :title="g.anns.length > 1 ? `这里有 ${g.anns.length} 条批注，再点一次切换` : undefined" @click="clickSeg(g.anns)">{{ g.text }}</mark><template v-else>{{ g.text }}</template></template></div>
        </div>
      </section>
      <section class="rv-q w-right">
        <div class="cards">
          <div v-if="hasRef(s.part)" class="seg wr-tabs"><button :class="{ on: s.tab === 'grade' }" @click="s.tab = 'grade'"><Icon name="spark" size="sm" />AI 改卷<em v-if="s.grade">约 {{ fmtBand(s.grade.overallBand) }}</em></button><button :class="{ on: s.tab === 'ref' }" @click="s.tab = 'ref'"><Icon name="book" size="sm" />参考范文</button></div>
          <WritingReference v-if="s.tab === 'ref' && s.part?.reference" :data="s.part.reference" :task="task" essays-open :source="`写作 · ${s.unit?.titleZh || s.unit?.title}`" />
          <template v-else>
          <div v-if="!s.grade" class="card g-empty">
            <div class="ai-empty-ic"><Icon name="spark" size="lg" /></div>
            <h3 class="serif">AI 改卷</h3>
            <p>按雅思写作四项评分标准给出分项分与总分、逐句批注、保持原意升一档的改写范文和提分清单。</p>
            <p v-if="s.grading" class="row gap-2 muted"><span class="typing"><i /><i /><i /></span>正在批改，通常需要 20–60 秒</p>
            <p v-else-if="s.gErr" class="err-t">{{ s.gErr }}<a v-if="['needs_code', 'invalid_code'].includes(aiState.status)" class="link" @click="openAccessCode"> · 填访问码</a></p>
            <button v-if="!s.grading" class="btn primary" :disabled="!s.text.trim()" @click="grade"><Icon :name="s.gErr ? 'refresh' : 'spark'" size="sm" />{{ s.gErr ? "重试" : "开始 AI 改卷" }}</button>
            <p class="disc">AI 评分仅供参考</p>
            <button v-if="hasRef(s.part)" class="btn ghost sm" @click="s.tab = 'ref'"><Icon name="book" size="sm" />先看参考范文</button>
          </div>
          <template v-else>
            <div v-if="s.grading" class="g-note busy"><span class="typing"><i /><i /><i /></span><span class="grow">正在重新改卷，通常需要 20–60 秒。完成前先显示上一次的结果。</span></div>
            <div v-else-if="s.gErr" class="g-note err"><Icon name="info" size="sm" /><span class="grow">重新改卷没有成功：{{ s.gErr }}。下面仍是上一次的结果。</span><a v-if="['needs_code', 'invalid_code'].includes(aiState.status)" class="link" @click="openAccessCode">填访问码</a><button class="btn sm" @click="grade"><Icon name="refresh" size="sm" />重试</button></div>
            <div v-if="s.saveErr" class="g-note err"><Icon name="info" size="sm" /><span class="grow">{{ s.saveErr }}</span></div>
            <div class="card g-band">
              <div class="band-big"><span class="bb-k">估分</span><b class="serif num">{{ fmtBand(s.grade.overallBand) }}</b><span v-if="rangeText(s.grade)" class="bb-r num">{{ rangeText(s.grade) }}</span></div>
              <div class="crits">
                <div v-for="(v, k) in s.grade.scores" :key="k" class="crit fuzzy"><span>{{ LABELS[k] || k }}</span><div class="bar"><i :style="{ width: ((v ?? 0) / 9) * 100 + '%' }" /></div><b class="num">{{ critText(v) }}</b></div>
              </div>
            </div>
            <p class="band-note"><Icon name="info" size="xs" />{{ bandLine(s.grade) }}。{{ BAND_NOTE }}。</p>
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
            <div class="card g-sec"><div class="label">改写范文（保持原意，升一档）</div><div class="rewrite selectable">{{ s.grade.rewrite }}</div></div>
            <div v-if="s.hist.length > 1" class="card g-sec"><div class="label">同题历次</div>
              <button v-for="h in s.hist" :key="h.attemptId" class="hist-row3" :class="{ on: h.attemptId === id }" @click="router.push({ path: `/write/review/${h.attemptId}`, query: route.query.from ? { from: String(route.query.from) } : {} })"><span class="num">{{ dateTime(h.at) }}</span><span class="muted num">{{ h.words }} 词</span><span class="grow" /><b class="num">{{ h.band != null ? `约 ${fmtBand(h.band)}` : "未改" }}</b></button>
            </div>
            <p class="disc">{{ s.grade.disclaimer || "AI 评分仅供参考" }}<template v-for="l in s.grade.limitations" :key="l"> · {{ l }}</template><template v-if="s.grade.usage"> · {{ usageText(s.grade.usage) }}</template></p>
          </template>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>
