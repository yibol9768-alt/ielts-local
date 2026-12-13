<script setup lang="ts">
// 四类额度小条（S7）：「写作 3/5」= 剩余/上限；剩余 0 用 warn 色，不隐藏
import { computed } from "vue";
// 管理员四项上限相同（如都是 1000）：合并成「每项每日 1000 次」+ 各项剩余数（lib/quota.uniformLimit）
import { authState } from "@/lib/auth";
import { mergedChips, mergedQuotaText, quotaChips } from "@/lib/quota";
const props = withDefaults(defineProps<{ quota: TrainerQuota | null; size?: "sm" | "md"; stale?: boolean }>(), { size: "md", stale: false });
const merged = computed(() => mergedQuotaText(props.quota, authState.user?.role));
const chips = computed(() => mergedChips(props.quota, authState.user?.role) || quotaChips(props.quota));
</script>
<template>
  <span class="quota-chips" :class="[size, { stale }]">
    <span v-if="merged" class="quota-chip quota-merged" title="四项上限相同，下面是各项今天剩余次数"><b>{{ merged }}</b><span class="quota-k">· 剩余</span></span>
    <span v-for="c in chips" :key="c.key" class="quota-chip" :class="{ zero: c.empty }" :title="c.title"><span class="quota-k">{{ c.short }}</span><b class="num">{{ c.text }}</b></span>
  </span>
</template>
