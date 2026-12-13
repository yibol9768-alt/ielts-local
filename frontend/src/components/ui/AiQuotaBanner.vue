<script setup lang="ts">
// 克制 AI 额度提示条：仅在今日 AI 额度紧张或耗尽时优雅现身，绝不在额度充裕时打扰用户；
// 明确重申离线刷题永久免费，并提供兑换 AI 算力包或邀好友领 7 天算力的柔和入口。
import { computed, inject, ref } from "vue";
import { routerKey } from "vue-router";
import Icon from "./Icon.vue";
import { authState } from "@/lib/auth";
import { aiCreditsOf, commercialState, type FeatureKey } from "@/lib/commercial";
import { allUnlimited, FEATURES, isUnlimited, remainText } from "@/lib/quota";

const props = withDefaults(
  defineProps<{
    feature?: FeatureKey;
    quota?: TrainerQuota | null;
    aiCredits?: number | null;
    compact?: boolean;
    dismissible?: boolean;
  }>(),
  {
    feature: undefined,
    quota: undefined,
    aiCredits: undefined,
    compact: false,
    dismissible: true
  }
);

const emit = defineEmits<{ openMembership: []; dismiss: [] }>();
const router = inject(routerKey, null);
const dismissed = ref(false);

const activeQuota = computed(() => (props.quota !== undefined ? props.quota : authState.quota));
const credits = computed(() => {
  if (props.aiCredits !== undefined && props.aiCredits !== null) return Math.max(0, Math.floor(Number(props.aiCredits) || 0));
  return aiCreditsOf(commercialState.entitlement);
});

const status = computed<{
  level: "none" | "low" | "exhausted";
  featureLabel: string;
  unit: string;
  remaining: number;
  limit: number;
}>(() => {
  const q = activeQuota.value;
  if (!q || !q.features || authState.status === "guest") {
    return { level: "none", featureLabel: "AI", unit: "次", remaining: 0, limit: 0 };
  }
  if (allUnlimited(q)) {
    return { level: "none", featureLabel: "AI", unit: "次", remaining: 0, limit: 0 };
  }
  const list = props.feature ? FEATURES.filter((f) => f.key === props.feature) : FEATURES;
  let worst: { level: "none" | "low" | "exhausted"; featureLabel: string; unit: string; remaining: number; limit: number } = {
    level: "none",
    featureLabel: "AI",
    unit: "次",
    remaining: 0,
    limit: 0
  };
  for (const f of list) {
    const item = q.features?.[f.key];
    if (!item || isUnlimited(item)) continue;
    const limit = Number(item.limit) || 0;
    if (limit <= 0) continue;
    const remaining = Math.max(0, Number(item.remaining ?? limit - (item.used || 0)) || 0);
    if (remaining <= 0) {
      return { level: "exhausted", featureLabel: f.short, unit: f.unit, remaining: 0, limit };
    }
    const isLow = remaining === 1 || remaining / limit <= 0.2;
    if (isLow && worst.level === "none") {
      worst = { level: "low", featureLabel: f.short, unit: f.unit, remaining, limit };
    }
  }
  return worst;
});

const visible = computed(() => !dismissed.value && status.value.level !== "none");
const resetLeft = computed(() => remainText(activeQuota.value?.resetAt));

const headline = computed(() => {
  const s = status.value;
  if (s.level === "exhausted") {
    if (credits.value > 0) {
      return `今日免费${s.featureLabel} AI 额度已用完，将自动接续使用算力包（余 ${credits.value} 点）`;
    }
    return `今日${s.featureLabel} AI 额度已用完（约 ${resetLeft.value}后重置）`;
  }
  return `今日${s.featureLabel} AI 额度仅剩 ${s.remaining} ${s.unit}`;
});

const bodyText = computed(() => {
  if (status.value.level === "exhausted" && credits.value > 0) {
    return "离线刷题、精读、背单词与模考始终永久免费；仅 AI 批改与讲题消耗算力。";
  }
  return "离线刷题、精读与背单词完全不受影响；如需继续使用 AI，可兑换永不过期算力包或邀好友各领 7 天 AI 算力。";
});

function goMembership() {
  emit("openMembership");
  if (router) {
    void router.push("/membership");
  } else if (typeof window !== "undefined") {
    window.location.hash = "#/membership";
  }
}

function dismiss() {
  dismissed.value = true;
  emit("dismiss");
}
</script>

<template>
  <div
    v-if="visible"
    class="aiqb-bar"
    :class="[`aiqb-${status.level}`, { 'aiqb-compact': compact }]"
    role="status"
    data-ai-quota-banner
  >
    <span class="aiqb-ic"><Icon :name="status.level === 'exhausted' ? 'info' : 'spark'" size="sm" /></span>
    <div class="aiqb-copy">
      <b class="aiqb-title">{{ headline }}</b>
      <p class="aiqb-desc">{{ bodyText }}</p>
    </div>
    <div class="aiqb-actions">
      <button class="btn sm aiqb-cta" :class="status.level === 'exhausted' ? 'soft' : 'ghost'" type="button" @click="goMembership">
        {{ credits > 0 ? "算力中心" : "兑换算力 / 领 7 天" }}
      </button>
      <button
        v-if="dismissible"
        class="btn ghost sm icon aiqb-close"
        type="button"
        aria-label="收起提示"
        @click="dismiss"
      >
        <Icon name="x" size="xs" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.aiqb-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--c-border);
  background: var(--c-surface);
  box-shadow: var(--sh-1);
}
.aiqb-bar.aiqb-low {
  background: var(--c-surface);
  border-color: var(--c-border-strong);
}
.aiqb-bar.aiqb-exhausted {
  background: var(--c-warn-soft);
  border-color: color-mix(in srgb, var(--c-warn) 28%, transparent);
}
.aiqb-bar.aiqb-compact {
  padding: 9px 12px;
  gap: 10px;
}
.aiqb-ic {
  width: 28px;
  height: 28px;
  border-radius: var(--r-sm);
  background: var(--c-primary-soft);
  color: var(--c-primary-text);
  display: grid;
  place-items: center;
  flex: none;
}
.aiqb-exhausted .aiqb-ic {
  background: var(--c-surface);
  color: var(--c-warn-text);
}
.aiqb-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aiqb-title {
  font-size: var(--fs-13);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  line-height: 1.4;
}
.aiqb-exhausted .aiqb-title {
  color: var(--c-warn-text);
}
.aiqb-desc {
  margin: 0;
  font-size: var(--fs-12);
  color: var(--c-text-2);
  line-height: 1.5;
}
.aiqb-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
@media (max-width: 720px) {
  .aiqb-bar {
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .aiqb-actions {
    width: 100%;
    justify-content: space-between;
    padding-top: 4px;
  }
  .aiqb-cta {
    flex: 1;
    min-height: 44px;
  }
  .aiqb-close {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
