<script setup lang="ts">
// 各科自评（PM-SPEC §2.5）：默认“不确定”（虚线轨道、没有滑块）；点轨道后出现滑块，4.0–9.0，步长 0.5；× 清回“不确定”。
import Slider from "./Slider.vue";
import Icon from "./Icon.vue";

defineProps<{ modelValue: number | null; label: string }>();
const emit = defineEmits<{ "update:modelValue": [v: number | null] }>();
</script>

<template>
  <Slider
    class="lv" :model-value="modelValue" :min="4" :max="9" :step="0.5" :big-step="1" size="sm" :label="label" nullable :null-start="6"
    :value-text="(v) => `${v.toFixed(1)} 分`" @update:model-value="(v) => emit('update:modelValue', v)"
  >
    <template #end="{ value }">
      <span class="lv-end">
        <template v-if="value != null"><b class="sl-val num">{{ value.toFixed(1) }}</b><button class="lv-x" type="button" :aria-label="`${label}改回不确定`" title="改回“不确定”" @click="emit('update:modelValue', null)"><Icon name="x" size="xs" /></button></template>
        <span v-else class="lv-unsure">不确定</span>
      </span>
    </template>
  </Slider>
</template>
