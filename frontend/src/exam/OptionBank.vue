<script setup lang="ts">
import { computed } from "vue";
import Icon from "@/components/ui/Icon.vue";
import type { Group } from "@/lib/types";
import { groupOptions, optText, qNums, reusable, useCtx } from "./ctx";
import { startPointerDrag } from "./dnd";

const props = defineProps<{ group: Group; variant: "heading" | "letters" }>();
const ctx = useCtx();
const opts = computed(() => groupOptions(props.group));
const used = computed(() => new Set(qNums(props.group).map((q) => ctx.answers[q]).filter(Boolean)));
const disabled = (n: string) => !reusable(props.group) && used.value.has(n);
const horizontal = computed(() => String(props.group.optionLayoutHorizontal) === "true" || props.group.optionLayoutHorizontal === true);

function down(e: PointerEvent, n: string, text: string) {
  if (ctx.mode === "review" || ctx.locked || disabled(n)) return;
  e.preventDefault();
  startPointerDrag(e, e.currentTarget as HTMLElement, { groupId: props.group.id, optionNum: n, text }, {
    onDrop: (p, toQ) => { if (toQ) { ctx.dropOption(props.group, toQ, p.optionNum); ctx.picked = null; } },
    onClick: (p) => {
      // 点选：先点选项，再点空位
      ctx.picked = ctx.picked && ctx.picked.optionNum === p.optionNum && ctx.picked.groupId === p.groupId ? null : { groupId: p.groupId, optionNum: p.optionNum, text: p.text };
      if (ctx.picked && ctx.current && qNums(props.group).includes(ctx.current) && !ctx.answers[ctx.current]) { ctx.dropOption(props.group, ctx.current, p.optionNum); ctx.picked = null; }
    }
  });
}
</script>
<template>
  <div class="bank" :class="[variant, { horizontal }]" :data-bank="group.id">
    <div v-if="variant === 'heading'" class="label bank-label">{{ group.title2 || group.title1 || "List of Headings" }}</div>
    <div class="bank-grid">
      <div v-for="o in opts" :key="o.optionNum" class="ob-chip" :class="{ used: disabled(o.optionNum), picked: ctx.picked?.groupId === group.id && ctx.picked?.optionNum === o.optionNum, ro: ctx.mode === 'review' }"
        :data-opt="o.optionNum" @pointerdown="down($event, o.optionNum, optText(o))">
        <Icon v-if="variant === 'heading' && ctx.mode === 'exam'" name="grip" size="xs" class="grip" />
        <em>{{ o.optionNum }}</em><span>{{ optText(o) }}</span>
      </div>
    </div>
    <p v-if="ctx.mode === 'exam' && !ctx.locked" class="bank-hint">拖到空位，或先点选项再点空位{{ variant === "heading" ? "（空位在左侧原文段落前）" : "" }}</p>
  </div>
</template>
