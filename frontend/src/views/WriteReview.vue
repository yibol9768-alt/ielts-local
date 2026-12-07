<script setup lang="ts">
// 写作复盘：题目、作文（AI 批注高亮）、AI 改卷（分项分、逐句批注、改写范文、提分清单）、同题历次对比
import { computed, onMounted, reactive } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import ZoomImage from "@/exam/ZoomImage.vue";
import { api } from "@/lib/api";
import { ai, aiState, refreshAi, usageText, type Grade } from "@/lib/ai";
import { clock, dateTime } from "@/lib/format";
import { countWords, getGrade, history, images, promptText, saveGrade, setBand, taskOf, type WPart, type WRecord } from "@/lib/writing";

const route = useRoute(); const router = useRouter();
const id = String(route.params.attemptId);
const s = reactive({ loading: true, error: "", unit: null as any, part: null as WPart | null, text: "", elapsed: 0, at: "", grade: null as Grade | null, grading: false, gErr: "", sel: -1, hist: [] as WRecord[] });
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
async function grade() {
  if (!s.part) return;
  s.grading = true; s.gErr = "";
  try {
    const imgs = images(s.part);
    const g = await ai.gradeWriting({ task: task.value, question: promptText(s.part), answerText: s.text, ...(imgs.length ? { chartDescription: "（题目附图，图表数据见题干；如有需要请按考生描述判断）" } : {}) });
    s.grade = g; await saveGrade(id, g); await setBand(id, g.overallBand);
    s.hist = (await history()).filter((h) => h.unitId === s.unit?.id || h.unitId === s.hist[0]?.unitId);
  } catch (e: any) { s.gErr = e.code === "AI_NOT_CONFIGURED" ? "还没有配置 AI 接口" : e.message; }
  s.grading = false;
}
const LABELS: Record<string, string> = { taskAchievement: "任务完成", taskResponse: "任务回应", coherenceAndCohesion: "连贯与衔接", lexicalResource: "词汇丰富度", grammaticalRangeAndAccuracy: "语法多样性与准确性" };
const TYPES: Record<string, string> = { grammar: "语法", vocabulary: "用词", lexical: "用词", logic: "逻辑", coherence: "衔接", spelling: "拼写", task: "切题", punctuation: "标点" };
// 作文切成片段：批注区间高亮
const segs = computed(() => {
  const t = s.text; const anns = (s.grade?.annotations || []).map((a, i) => ({ ...a, i })).filter((a) => a.end > a.start && a.start >= 0 && a.end <= t.length).sort((a, b) => a.start - b.start);
  const out: { text: string; ann?: number; type?: string }[] = []; let pos = 0;
  for (const a of anns) { if (a.start < pos) continue; if (a.start > pos) out.push({ text: t.slice(pos, a.start) }); out.push({ text: t.slice(a.start, a.end), ann: a.i, type: a.type }); pos = a.end; }
  out.push({ text: t.slice(pos) });
  return out;
});
function pick(i: number) { s.sel = i; document.getElementById(`ann-${i}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); document.querySelector(`.essay-view [data-ann="${i}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }); }
const words = computed(() => countWords(s.text));
</script>

<template>
  <div class="review wreview">
    <header class="rv-bar drag">
      <button class="btn ghost sm icon" title="返回写作" @click="router.push('/writing')"><Icon name="chev-l" /></button>
      <h1 class="serif ellipsis">{{ s.unit?.titleZh || s.unit?.title || "写作复盘" }}</h1>
      <span class="tag outline">{{ task === "task1" ? "Task 1" : "Task 2" }}</span>
      <div class="score-strip"><span class="row gap-1 muted-2"><Icon name="clock" size="sm" />用时 {{ clock(s.elapsed) }}</span><span class="muted-2 num">{{ words }} 词</span><span class="muted num">{{ dateTime(s.at) }}</span></div>
      <span class="grow" />
      <button v-if="s.unit" class="btn sm" @click="router.push(`/write/${s.unit.id}?fresh=1`)"><Icon name="refresh" size="sm" />再写一次</button>
      <button class="btn primary sm" :disabled="s.grading || !s.text.trim()" @click="grade"><Icon name="spark" size="sm" />{{ s.grading ? "AI 改卷中…" : s.grade ? "重新改卷" : "AI 改卷" }}</button>
    </header>
    <div v-if="s.loading" class="exam-loading"><div class="skel" style="width: 36%; height: 26px" /></div>
    <EmptyState v-else-if="s.error" icon="info" title="打不开这篇作文" :body="s.error" />
    <div v-else class="rv-body">
      <section class="rv-passage w-left">
        <div class="rv-scroll selectable">
          <div v-if="s.part" class="w-q"><div class="label">题目</div><p v-for="(p, i) in promptText(s.part).split(/\n\n/)" :key="i">{{ p }}</p><ZoomImage v-for="src in images(s.part)" :key="src" :src="src" class="w-img" /></div>
          <div class="label">我的作文</div>
          <div class="essay-view"><template v-for="(g, i) in segs" :key="i"><mark v-if="g.ann != null" :data-ann="g.ann" class="ann" :class="[g.type, { on: s.sel === g.ann }]" @click="pick(g.ann)">{{ g.text }}</mark><template v-else>{{ g.text }}</template></template></div>
        </div>
      </section>
      <section class="rv-q w-right">
        <div class="cards">
          <div v-if="!s.grade" class="card g-empty">
            <div class="ai-empty-ic"><Icon name="spark" size="lg" /></div>
            <h3 class="serif">AI 改卷</h3>
            <p>按雅思写作四项评分标准给出分项分与总分、逐句批注、保持原意升一档的改写范文和提分清单。</p>
            <p v-if="s.grading" class="row gap-2 muted"><span class="typing"><i /><i /><i /></span>正在批改，通常需要 20–60 秒</p>
            <p v-else-if="s.gErr" class="err-t">{{ s.gErr }}<RouterLink v-if="!aiState.configured" to="/settings?section=ai"> · 去设置</RouterLink></p>
            <button v-else class="btn primary" :disabled="!s.text.trim()" @click="grade"><Icon name="spark" size="sm" />开始 AI 改卷</button>
            <p class="disc">AI 评分仅供参考</p>
          </div>
          <template v-else>
            <div class="card g-band">
              <div class="band-big"><b class="serif num">{{ s.grade.overallBand }}</b><span>总分（估）</span></div>
              <div class="crits">
                <div v-for="(v, k) in s.grade.scores" :key="k" class="crit"><span>{{ LABELS[k] || k }}</span><div class="bar"><i :style="{ width: ((v ?? 0) / 9) * 100 + '%' }" /></div><b class="num">{{ v ?? "—" }}</b></div>
              </div>
            </div>
            <div class="card g-sec"><div class="label">逐句批注 · {{ s.grade.annotations.length }} 处</div>
              <button v-for="(a, i) in s.grade.annotations" :id="`ann-${i}`" :key="i" class="ann-row" :class="{ on: s.sel === i }" @click="pick(i)">
                <span class="tag" :class="a.type">{{ TYPES[a.type] || a.type }}</span>
                <div><p class="q-src">“{{ s.text.slice(a.start, a.end) }}”</p><p>{{ a.comment }}</p><p v-if="a.suggestion" class="sugg-t">建议：{{ a.suggestion }}</p></div>
              </button>
            </div>
            <div class="card g-sec"><div class="label">提分清单</div><ol class="check"><li v-for="(c, i) in s.grade.improvementChecklist" :key="i">{{ c }}</li></ol></div>
            <div class="card g-sec"><div class="label">改写范文（保持原意，升一档）</div><div class="rewrite selectable">{{ s.grade.rewrite }}</div></div>
            <div v-if="s.hist.length > 1" class="card g-sec"><div class="label">同题历次</div>
              <button v-for="h in s.hist" :key="h.attemptId" class="hist-row3" :class="{ on: h.attemptId === id }" @click="router.push(`/write/review/${h.attemptId}`)"><span class="num">{{ dateTime(h.at) }}</span><span class="muted num">{{ h.words }} 词</span><span class="grow" /><b class="num">{{ h.band ?? "未改" }}</b></button>
            </div>
            <p class="disc">{{ s.grade.disclaimer || "AI 评分仅供参考" }}<template v-for="l in s.grade.limitations" :key="l"> · {{ l }}</template><template v-if="s.grade.usage"> · {{ usageText(s.grade.usage) }}</template></p>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>
