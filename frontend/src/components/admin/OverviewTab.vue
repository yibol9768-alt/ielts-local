<script setup lang="ts">
// 运维管理台 · 概览 Tab（KPI 卡片 + 近 7 日 AI 用量柱图 + 方案分布 + 系统健康）
import { computed, onMounted, reactive, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { adminApi, formatUptime, type AdminOverview } from "@/lib/adminApi";
import { formatCny, formatDateCn, planDisplayName } from "@/lib/commercial";

const props = defineProps<{ refreshKey: number }>();
const emit = defineEmits<{
  forbidden: [];
  pendingCount: [count: number];
  openOrders: [];
}>();

const s = reactive({
  loading: false,
  error: "",
  data: null as AdminOverview | null
});

const pendingOrdersCount = computed(() => {
  const o = s.data?.orders;
  if (!o) return 0;
  if (typeof o.pendingCount === "number" && Number.isFinite(o.pendingCount)) {
    return Math.max(0, Math.floor(o.pendingCount));
  }
  const byMap = Number(o.byStatus?.pending);
  return Number.isFinite(byMap) && byMap > 0 ? Math.floor(byMap) : 0;
});

async function load() {
  s.loading = true;
  s.error = "";
  try {
    const res = await adminApi.overview();
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      s.error = res.error;
      return;
    }
    s.data = res.data;
    emit("pendingCount", pendingOrdersCount.value);
  } finally {
    s.loading = false;
  }
}

const paidUsers = computed(() => {
  const p = s.data?.plans;
  if (!p) return 0;
  return (Number(p.pro) || 0) + (Number(p.pro_plus) || 0) + (Number(p.enterprise) || 0);
});

const planEntries = computed(() => {
  const p = s.data?.plans || {};
  const keys = ["free", "trial", "pro", "pro_plus", "enterprise"];
  const total = Math.max(1, keys.reduce((acc, k) => acc + (Number(p[k]) || 0), 0));
  return keys.map((k) => {
    const count = Number(p[k]) || 0;
    return { key: k, label: planDisplayName(k), count, pct: Math.round((count / total) * 100) };
  });
});

const dayBars = computed(() => {
  const days = s.data?.aiUsageLast7Days?.byDay || [];
  const max = Math.max(1, ...days.map((d) => Number(d.total) || 0));
  return days.map((d) => ({
    ...d,
    shortDay: String(d.day || "").slice(5),
    heightPct: Math.max(4, Math.round(((Number(d.total) || 0) / max) * 100))
  }));
});

onMounted(() => { void load(); });
watch(() => props.refreshKey, () => { void load(); });
</script>

<template>
  <div class="adm-ov" data-admin-overview>
    <div v-if="s.error" class="adm-alert adm-alert-bad" role="alert">
      <Icon name="info" size="sm" /><span>{{ s.error }}</span>
      <button class="btn ghost sm" type="button" @click="load">重试</button>
    </div>

    <div v-else-if="s.loading && !s.data" class="adm-kpi-grid">
      <div v-for="i in 6" :key="i" class="adm-skel skel" />
    </div>

    <template v-else-if="s.data">
      <section class="adm-kpi-grid" aria-label="核心运营指标">
        <article class="card adm-kpi">
          <span class="label">总注册用户</span>
          <strong class="adm-kpi-num num">{{ s.data.users.total }}</strong>
          <p class="adm-kpi-sub num">活跃 {{ s.data.users.active }} · 封禁 {{ s.data.users.banned }} · 管理员 {{ s.data.users.admins }}</p>
        </article>
        <article class="card adm-kpi">
          <span class="label">新增注册（今日 / 7日）</span>
          <strong class="adm-kpi-num num">+{{ s.data.users.registeredToday }} <small>/ +{{ s.data.users.registeredLast7Days }}</small></strong>
          <p class="adm-kpi-sub num">当前活跃设备会话：{{ s.data.sessions.active }}</p>
        </article>
        <article class="card adm-kpi">
          <span class="label">付费方案在册</span>
          <strong class="adm-kpi-num num">{{ paidUsers }}</strong>
          <p class="adm-kpi-sub num">体验 {{ s.data.plans.trial || 0 }} · Pro {{ s.data.plans.pro || 0 }} · Pro+ {{ s.data.plans.pro_plus || 0 }} · 机构 {{ s.data.plans.enterprise || 0 }}</p>
        </article>
        <article class="card adm-kpi">
          <span class="label">近 7 日 AI 调用总量</span>
          <strong class="adm-kpi-num num">{{ s.data.aiUsageLast7Days.total }}</strong>
          <p class="adm-kpi-sub num">
            写 {{ s.data.aiUsageLast7Days.byFeature.writing }} · 聊 {{ s.data.aiUsageLast7Days.byFeature.chat }} · 口 {{ s.data.aiUsageLast7Days.byFeature.speaking }} · 图 {{ s.data.aiUsageLast7Days.byFeature.photo }}
          </p>
        </article>
        <article class="card adm-kpi" data-admin-overview-orders>
          <div class="adm-kpi-head">
            <span class="label">订单与履约额</span>
            <button
              v-if="pendingOrdersCount > 0"
              type="button"
              class="tag primary adm-pending-pill num"
              data-admin-overview-pending
              @click="emit('openOrders')"
            >
              待确认 {{ pendingOrdersCount }} 单
            </button>
          </div>
          <strong class="adm-kpi-num num">{{ s.data.orders.total }} <small>单</small></strong>
          <p class="adm-kpi-sub num">
            已履约 {{ formatCny(s.data.orders.fulfilledAmountFen || 0) }} · 近 7 日 {{ s.data.orders.last7Days || 0 }} 单<template v-if="pendingOrdersCount > 0"> · 待确认 {{ pendingOrdersCount }} 单</template>
          </p>
        </article>
        <article class="card adm-kpi">
          <span class="label">待处理反馈工单</span>
          <strong class="adm-kpi-num num" :class="{ 'adm-warn-num': s.data.feedback.unresolved > 0 }">{{ s.data.feedback.unresolved }}</strong>
          <p class="adm-kpi-sub num">待处理 {{ s.data.feedback.open }} · 处理中 {{ s.data.feedback.inProgress }} · 累计 {{ s.data.feedback.total }}</p>
        </article>
      </section>

      <div class="adm-two-col">
        <!-- 近 7 日 AI 用量趋势 -->
        <section class="card adm-panel">
          <header class="adm-panel-head">
            <h3 class="adm-h3 serif">近 7 日 AI 调用趋势</h3>
            <span class="label num">合计 {{ s.data.aiUsageLast7Days.total }} 次</span>
          </header>
          <div class="adm-bars" role="img" aria-label="近 7 日 AI 调用量柱状图">
            <div
              v-for="d in dayBars"
              :key="d.day"
              class="adm-bar-col"
              :title="`${d.day}：共 ${d.total} 次（写 ${d.writing} / 聊 ${d.chat} / 口 ${d.speaking} / 图 ${d.photo}）`"
            >
              <span class="adm-bar-val num">{{ d.total }}</span>
              <div class="adm-bar-track">
                <i class="adm-bar-fill" :style="{ height: `${d.heightPct}%` }" />
              </div>
              <span class="adm-bar-day num">{{ d.shortDay }}</span>
            </div>
          </div>
        </section>

        <!-- 套餐分布 -->
        <section class="card adm-panel">
          <header class="adm-panel-head">
            <h3 class="adm-h3 serif">用户 AI 方案分布</h3>
            <span v-if="s.data.credits || s.data.aiCredits" class="label num">流通算力 {{ s.data.credits?.totalRemaining ?? s.data.aiCredits?.totalBalance ?? 0 }} 点</span>
          </header>
          <div class="adm-plan-bars">
            <div v-for="p in planEntries" :key="p.key" class="adm-plan-row">
              <div class="adm-plan-meta">
                <span>{{ p.label }}</span>
                <b class="num">{{ p.count }} 人（{{ p.pct }}%）</b>
              </div>
              <div class="bar" :class="{ ok: p.key === 'pro' || p.key === 'pro_plus' }">
                <i :style="{ width: `${p.pct}%` }" />
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- 系统健康状态 -->
      <section class="card adm-panel adm-health">
        <header class="adm-panel-head">
          <h3 class="adm-h3 serif">系统运行与安全开关</h3>
          <span class="label num">服务器时间 {{ formatDateCn(s.data.system.serverTime, true) }}</span>
        </header>
        <div class="adm-health-tags">
          <span class="tag" :class="s.data.system.dbIntegrity === 'ok' ? 'ok' : 'bad'">
            SQLite 完整性：{{ s.data.system.dbIntegrity === 'ok' ? '正常' : '异常' }}
          </span>
          <span class="tag num">Schema v{{ s.data.system.schemaVersion }}</span>
          <span class="tag num">运行时长：{{ formatUptime(s.data.system.uptimeSeconds) }}</span>
          <span class="tag" :class="s.data.system.commercialQuotaEnforced ? 'primary' : ''">
            商业免费额度：{{ s.data.system.commercialQuotaEnforced ? '已启用' : '兼容模式' }}
          </span>
          <span class="tag" :class="s.data.system.newUserTrialEnabled ? 'ok' : ''">
            新用户自动体验：{{ s.data.system.newUserTrialEnabled ? '开启' : '关闭' }}
          </span>
          <span class="tag" :class="s.data.system.billingSandboxEnabled ? 'warn' : ''">
            支付沙箱：{{ s.data.system.billingSandboxEnabled ? '验收开启' : '生产关闭' }}
          </span>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.adm-ov {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.adm-alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: var(--r-md);
  font-size: var(--fs-12);
}
.adm-alert-bad {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.adm-kpi-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.adm-skel {
  height: 104px;
  border-radius: var(--r-xl);
}
.adm-kpi {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.adm-kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.adm-pending-pill {
  border: 0;
  cursor: pointer;
  transition: filter var(--dur-fast) var(--ease);
}
.adm-pending-pill:hover {
  filter: brightness(0.96);
}
.adm-kpi-num {
  font-size: 26px;
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  line-height: 1.2;
}
.adm-kpi-num small {
  font-size: var(--fs-14);
  font-weight: var(--fw-regular);
  color: var(--c-text-3);
}
.adm-warn-num {
  color: var(--c-warn-text);
}
.adm-kpi-sub {
  font-size: var(--fs-12);
  color: var(--c-text-3);
  line-height: 1.45;
}
.adm-two-col {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
  gap: 14px;
}
.adm-panel {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.adm-panel-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-h3 {
  font-size: var(--fs-15);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
}
.adm-bars {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
  align-items: end;
  height: 164px;
  padding-top: 8px;
}
.adm-bar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  height: 100%;
  min-width: 0;
}
.adm-bar-val {
  font-size: var(--fs-11);
  color: var(--c-text-2);
}
.adm-bar-track {
  flex: 1;
  width: 100%;
  max-width: 34px;
  border-radius: var(--r-sm);
  background: var(--c-surface-3);
  display: flex;
  align-items: flex-end;
  overflow: hidden;
}
.adm-bar-fill {
  display: block;
  width: 100%;
  border-radius: var(--r-sm);
  background: var(--c-primary-fill);
  transition: height var(--dur-slow) var(--ease);
}
.adm-bar-day {
  font-size: var(--fs-11);
  color: var(--c-text-3);
}
.adm-plan-bars {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.adm-plan-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.adm-plan-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
}
.adm-plan-meta b {
  color: var(--c-text);
  font-weight: var(--fw-medium);
}
.adm-health-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
@media (max-width: 720px) {
  .adm-kpi-grid,
  .adm-two-col {
    grid-template-columns: minmax(0, 1fr);
  }
  .adm-panel,
  .adm-kpi {
    padding: 14px;
  }
}
</style>
