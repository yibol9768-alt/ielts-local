<script setup lang="ts">
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Group, Question } from "@/lib/types";
import { isWrong, useCtx, verdictClass } from "./ctx";
import ZoomImage from "./ZoomImage.vue";
import { mediaUrl } from "@/lib/api";

const props = defineProps<{ group: Group }>();
const ctx = useCtx();
const cols = computed(() => {
  const s = new Set<string>();
  for (const q of props.group.questions) for (const o of q.options || []) s.add(o.optionNum);
  if (!s.size) for (const o of props.group.options || []) s.add(o.optionNum);
  return [...s];
});
const img = computed(() => mediaUrl(props.group.image || props.group.imageUrl));
function pick(q: Question, c: string) { if (ctx.mode === "review" || ctx.locked) return; ctx.setAnswer(String(q.qNumber), ctx.answers[q.qNumber] === c ? "" : c); ctx.setCurrent(String(q.qNumber)); }
function cell(q: Question, c: string) {
  const on = ctx.answers[q.qNumber] === c;
  if (ctx.mode !== "review") return { on };
  const r = ctx.results[q.qNumber];
  const right = String(r?.rightAnswer || "").split("|").map((x) => x.trim());
  return { on, ok: on && r?.state === "1", bad: on && isWrong(r), should: !on && ctx.showAnswers && isWrong(r) && right.includes(c) };
}
</script>
<template>
  <div class="mapq" :class="{ withimg: !!img }">
    <ZoomImage v-if="img" :src="img" class="map-img" />
    <div class="map-scroll">
      <table class="map-table">
        <thead><tr><th /><th v-for="c in cols" :key="c">{{ c }}</th><th v-if="ctx.mode === 'exam'" /></tr></thead>
        <tbody>
          <tr v-for="q in group.questions" :id="`q-${q.qNumber}`" :key="q.id" :class="[{ cur: ctx.current === String(q.qNumber), flagged: ctx.bookmarks[q.qNumber] }, ctx.mode === 'review' ? verdictClass(ctx.results[q.qNumber]) : '']">
            <td class="mq"><button v-if="ctx.mode === 'review'" type="button" class="qn qjump" data-anno-skip :aria-label="`第 ${q.qNumber} 题，跳到解析`" :title="`第 ${q.qNumber} 题，跳到解析`" @click.stop="ctx.jumpTo?.(String(q.qNumber))">{{ q.qNumber }}</button><span v-else class="qn" data-anno-skip>{{ q.qNumber }}</span><span :data-anno-root="`q:${q.id}`" data-anno-area="question" :data-anno-part="group.id">{{ q.question }}</span></td>
            <td v-for="c in cols" :key="c" class="mc"><button class="mradio" :class="cell(q, c)" :aria-label="`${q.qNumber} 选 ${c}`" @click="pick(q, c)"><i /></button></td>
            <td v-if="ctx.mode === 'exam'" class="mf"><button class="flag-btn" :class="{ on: ctx.bookmarks[q.qNumber] }" :title="ctx.bookmarks[q.qNumber] ? '取消标记' : '标记本题'" @click="ctx.toggleBookmark(String(q.qNumber))"><Icon name="flag" size="sm" /></button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
