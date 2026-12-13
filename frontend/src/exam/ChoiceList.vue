<script setup lang="ts">
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Group, Question } from "@/lib/types";
import { isWrong, optText, qNums, useCtx, verdictClass } from "./ctx";

const props = defineProps<{ group: Group; multi?: boolean }>();
const ctx = useCtx();
const judgment = computed(() => /judgment/.test(props.group.questionSubtype || ""));
const horizontal = computed(() => judgment.value || String(props.group.optionLayoutHorizontal) === "true");

// ---- 单选
function pick(q: Question, n: string) { if (ctx.mode === "review" || ctx.locked) return; ctx.setAnswer(String(q.qNumber), ctx.answers[q.qNumber] === n ? "" : n); ctx.setCurrent(String(q.qNumber)); }
function optClass(q: Question, n: string) {
  const chosen = (ctx.answers[q.qNumber] || "") === n;
  if (ctx.mode !== "review") return { on: chosen };
  const r = ctx.results[q.qNumber];
  const right = r?.rightAnswer ? r.rightAnswer.split("|").map((x) => x.trim().toUpperCase()) : [];
  const isRight = right.includes(n.toUpperCase()) || (right.length && optText(q.options?.find((o) => o.optionNum === n)).toUpperCase() === right[0]);
  return { on: chosen, ok: chosen && r?.state === "1", bad: chosen && isWrong(r), should: !chosen && ctx.showAnswers && isWrong(r) && isRight };
}

// ---- 多选：同组多题共用题干与选项，按选择顺序填入各题
const nums = computed(() => qNums(props.group));
const lead = computed(() => props.group.questions[0]);
const chosen = computed(() => nums.value.map((n) => ctx.answers[n]).filter(Boolean));
const mkey = computed(() => `${nums.value[0]}-${nums.value[nums.value.length - 1]}`);
function toggleMulti(n: string) {
  if (ctx.mode === "review" || ctx.locked) return;
  let list = [...chosen.value];
  if (list.includes(n)) list = list.filter((x) => x !== n);
  else if (list.length < nums.value.length) list.push(n);
  else return;
  nums.value.forEach((q, i) => ctx.setAnswer(q, list[i] || ""));
  ctx.setCurrent(nums.value[0]);
}
function multiClass(n: string) {
  const on = chosen.value.includes(n);
  if (ctx.mode !== "review") return { on, off: !on && chosen.value.length >= nums.value.length };
  const rights = new Set(nums.value.flatMap((q) => String(ctx.results[q]?.rightAnswer || "").split("|")).map((x) => x.trim()).filter(Boolean));
  const graded = nums.value.some((q) => ctx.results[q]?.state != null);
  return { on, ok: on && graded && rights.has(n), bad: on && graded && !rights.has(n), should: !on && ctx.showAnswers && rights.has(n) };
}
</script>
<template>
  <div v-if="!multi" class="choices">
    <div v-for="q in group.questions" :id="`q-${q.qNumber}`" :key="q.id" class="cq" :class="[{ cur: ctx.current === String(q.qNumber), flagged: ctx.bookmarks[q.qNumber] }, ctx.mode === 'review' ? verdictClass(ctx.results[q.qNumber]) : '']">
      <div class="cq-head">
        <button v-if="ctx.mode === 'review'" type="button" class="qn qjump" data-anno-skip :aria-label="`第 ${q.qNumber} 题，跳到解析`" :title="`第 ${q.qNumber} 题，跳到解析`" @click.stop="ctx.jumpTo?.(String(q.qNumber))">{{ q.qNumber }}</button><span v-else class="qn" data-anno-skip>{{ q.qNumber }}</span>
        <div class="cq-text" :data-anno-root="`q:${q.id}`" data-anno-area="question" :data-anno-part="group.id">{{ q.question }}</div>
        <button v-if="ctx.mode === 'exam'" class="flag-btn" :class="{ on: ctx.bookmarks[q.qNumber] }" :title="ctx.bookmarks[q.qNumber] ? '取消标记' : '标记本题'" data-anno-skip @click="ctx.toggleBookmark(String(q.qNumber))"><Icon name="flag" size="sm" /></button>
      </div>
      <div class="opts" :class="{ horizontal }" role="radiogroup">
        <button v-for="o in q.options || []" :key="o.optionNum" class="opt" :class="optClass(q, o.optionNum)" role="radio" :aria-checked="ctx.answers[q.qNumber] === o.optionNum" @click="pick(q, o.optionNum)">
          <span class="radio" /><b v-if="!judgment">{{ o.optionNum }}</b><span class="ot">{{ optText(o) }}</span>
        </button>
      </div>
    </div>
  </div>
  <div v-else :id="`q-${nums[0]}`" class="cq multi" :class="{ cur: nums.includes(ctx.current || ''), flagged: ctx.bookmarks[mkey] }">
    <div class="cq-head">
      <button v-if="ctx.mode === 'review'" type="button" class="qn range qjump" data-anno-skip :aria-label="`第 ${nums[0]}–${nums[nums.length - 1]} 题，跳到解析`" :title="`第 ${nums[0]}–${nums[nums.length - 1]} 题，跳到解析`" @click.stop="ctx.jumpTo?.(nums[0])">{{ nums[0] }}–{{ nums[nums.length - 1] }}</button><span v-else class="qn range" data-anno-skip>{{ nums[0] }}–{{ nums[nums.length - 1] }}</span>
      <div class="cq-text" :data-anno-root="`q:${lead?.id}`" data-anno-area="question" :data-anno-part="group.id">{{ lead?.question }}</div>
      <button v-if="ctx.mode === 'exam'" class="flag-btn" :class="{ on: ctx.bookmarks[mkey] }" :title="ctx.bookmarks[mkey] ? '取消标记' : '标记本题'" data-anno-skip @click="ctx.toggleBookmark(mkey)"><Icon name="flag" size="sm" /></button>
    </div>
    <div class="opts">
      <button v-for="o in lead?.options || []" :key="o.optionNum" class="opt check" :class="multiClass(o.optionNum)" role="checkbox" :aria-checked="chosen.includes(o.optionNum)" @click="toggleMulti(o.optionNum)">
        <span class="box"><Icon name="check" size="xs" /></span><b>{{ o.optionNum }}</b><span class="ot">{{ optText(o) }}</span>
      </button>
    </div>
    <p class="multi-hint muted">已选 {{ chosen.length }} / {{ nums.length }}<template v-if="ctx.mode === 'exam'">（按选择顺序依次填入第 {{ nums.join("、") }} 题）</template></p>
  </div>
</template>
