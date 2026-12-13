<script setup lang="ts">
// 阅读原文：段落/句子；段落标题题的拖放行投影到段落前；解析页可标答案句、逐句/逐段翻译
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Article, Group, Part, Question } from "@/lib/types";
import { cleanHtml } from "@/lib/html";
import { firstAnswer, groupOptions, isWrong, optText, useCtx, verdictClass } from "./ctx";
import { startPointerDrag } from "./dnd";

const props = defineProps<{
  part: Part; article: Article | null;
  answerMarks?: Record<number, { q: string; cls: string }[]>; // 句号 → 题号标签（解析页）
  zhMode?: "off" | "sentence" | "para"; zh?: Record<number, string>; activeSi?: number[];
}>();
const emit = defineEmits<{ sentence: [si: number] }>();
const ctx = useCtx();

const headingGroup = computed<Group | undefined>(() => props.part.groups.find((g) => ctx.isProjected(g)));
const headingByPara = computed(() => {
  const m: Record<number, Question[]> = {};
  for (const q of headingGroup.value?.questions || []) {
    const i = Number(q.headingParagraphIndex);
    (m[i] ||= []).push(q);
  }
  return m;
});
const optMap = computed(() => new Map(groupOptions(headingGroup.value || ({ questions: [] } as unknown as Group)).map((o) => [o.optionNum, optText(o)])));
const title = computed(() => String(props.part.title || props.article?.title || "").trim());
const active = computed(() => new Set(props.activeSi || []));
const ans = computed(() => new Set(Object.keys(props.answerMarks || {}).map(Number)));

function slotDown(e: PointerEvent, q: Question) {
  const g = headingGroup.value!; const n = String(q.qNumber);
  if (ctx.mode === "review" || ctx.locked) return;
  if ((e.target as HTMLElement).closest(".flag-btn")) return;
  if ((e.target as HTMLElement).closest(".sx")) { e.preventDefault(); ctx.clearSlot(n); return; }
  ctx.setCurrent(n);
  const v = ctx.answers[n];
  if (!v) { if (ctx.picked?.groupId === g.id) { ctx.dropOption(g, n, ctx.picked.optionNum); ctx.picked = null; } return; }
  e.preventDefault();
  startPointerDrag(e, e.currentTarget as HTMLElement, { groupId: g.id, optionNum: v, text: optMap.value.get(v) || "", fromQ: n }, {
    onDrop: (p, toQ, overBank) => { if (toQ && toQ !== n) ctx.dropOption(g, toQ, p.optionNum, n); else if (!toQ && overBank) ctx.clearSlot(n); },
    onClick: () => { if (ctx.picked?.groupId === g.id) { ctx.dropOption(g, n, ctx.picked.optionNum); ctx.picked = null; } }
  });
}
function paraZh(p: Article["paragraphs"][number]) { return p.sentences.map((s) => props.zh?.[s.index]).filter(Boolean).join(""); }
</script>

<template>
  <div class="passage-inner" :data-anno-root="`p:${part.id}:text`" data-anno-area="text" :data-anno-part="part.id">
    <h1 v-if="title" class="p-title">{{ title }}</h1>
    <p v-if="part.subtitle" class="p-sub">{{ part.subtitle }}</p>
    <template v-if="article">
      <template v-for="(p, i) in article.paragraphs" :key="i">
        <div v-for="q in headingByPara[i + 1] || []" :id="`q-${q.qNumber}`" :key="q.id" class="drop" data-anno-skip
          :data-drop-q="q.qNumber" :data-group="headingGroup!.id"
          :class="[{ filled: !!ctx.answers[q.qNumber], cur: ctx.current === String(q.qNumber), flagged: ctx.bookmarks[q.qNumber] }, ctx.mode === 'review' ? verdictClass(ctx.results[q.qNumber]) : '']"
          @pointerdown="slotDown($event, q)">
          <button v-if="ctx.mode === 'review'" type="button" class="dq qjump" :aria-label="`第 ${q.qNumber} 题，跳到解析`" :title="`第 ${q.qNumber} 题，跳到解析`" @click.stop="ctx.jumpTo?.(String(q.qNumber))">{{ q.qNumber }}</button>
          <span v-else class="dq">{{ q.qNumber }}</span>
          <template v-if="ctx.answers[q.qNumber]"><em>{{ ctx.answers[q.qNumber] }}</em><span class="dt">{{ optMap.get(ctx.answers[q.qNumber]) }}</span></template>
          <span v-else class="dph">{{ ctx.mode === "exam" ? "把标题拖到这里" : "未作答" }}</span>
          <span v-if="ctx.mode === 'review' && ctx.showAnswers && isWrong(ctx.results[q.qNumber])" class="dra">正确：{{ firstAnswer(ctx.results[q.qNumber]?.rightAnswer) }} {{ optMap.get(firstAnswer(ctx.results[q.qNumber]?.rightAnswer)) }}</span>
          <span class="grow" />
          <button v-if="ctx.mode === 'exam' && ctx.answers[q.qNumber]" class="sx" aria-label="清除"><Icon name="x" size="xs" /></button>
          <button v-if="ctx.mode === 'exam'" class="flag-btn" :class="{ on: ctx.bookmarks[q.qNumber] }" :title="ctx.bookmarks[q.qNumber] ? '取消标记' : '标记本题'" @click.stop="ctx.toggleBookmark(String(q.qNumber))"><Icon name="flag" size="sm" /></button>
        </div>
        <p class="para" :data-pi="i">
          <span v-if="p.label" class="pl" data-anno-skip>{{ p.label }}</span>
          <template v-for="s in p.sentences" :key="s.index">
            <button v-for="m in answerMarks?.[s.index] || []" :key="m.q" type="button" class="qref qjump" :class="m.cls" data-anno-skip :aria-label="`第 ${m.q} 题，跳到解析`" :title="`第 ${m.q} 题，跳到解析`" @click.stop="ctx.jumpTo?.(m.q)">{{ m.q }}</button>
            <span class="s" :data-si="s.index" :class="{ ans: ans.has(s.index), active: active.has(s.index) }" @click="emit('sentence', s.index)">{{ s.text + " " }}</span>
            <span v-if="zhMode === 'sentence' && zh?.[s.index]" class="zh" data-anno-skip>{{ zh[s.index] }}</span>
          </template>
        </p>
        <p v-if="zhMode === 'para' && paraZh(p)" class="zh para-zh" data-anno-skip>{{ paraZh(p) }}</p>
      </template>
    </template>
    <div v-else class="article-html" v-html="cleanHtml(part.article)" />
  </div>
</template>
