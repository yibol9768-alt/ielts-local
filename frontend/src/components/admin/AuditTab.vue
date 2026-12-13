<script setup lang="ts">
// 运维管理台 · 不可变安全审计日志 Tab（筛选查看，无修改/删除能力）
import { computed, onMounted, reactive, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import { adminApi, type AdminAuditRow } from "@/lib/adminApi";
import { formatDateCn } from "@/lib/commercial";

const props = defineProps<{ refreshKey: number }>();
const emit = defineEmits<{ forbidden: [] }>();

const filters = reactive({
  action: "",
  actorType: "",
  outcome: "",
  actorId: "",
  since: "",
  until: "",
  page: 1,
  limit: 30
});

const state = reactive({
  loading: false,
  error: "",
  items: [] as AdminAuditRow[],
  total: 0
});

const expanded = reactive<Record<number, boolean>>({});
const totalPages = computed(() => Math.max(1, Math.ceil(state.total / filters.limit)));

async function load(resetPage = false) {
  if (resetPage) filters.page = 1;
  state.loading = true;
  state.error = "";
  try {
    const res = await adminApi.listAudit({
      action: filters.action,
      actorType: filters.actorType,
      outcome: filters.outcome,
      actorId: filters.actorId,
      since: filters.since ? new Date(`${filters.since}T00:00:00+08:00`).toISOString() : "",
      until: filters.until ? new Date(`${filters.until}T23:59:59+08:00`).toISOString() : "",
      page: filters.page,
      limit: filters.limit
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      state.error = res.error;
      return;
    }
    state.items = res.data.items || [];
    state.total = Number(res.data.total) || 0;
  } finally {
    state.loading = false;
  }
}

function outcomeTone(outcome: string) {
  if (outcome === "success") return "ok";
  if (outcome === "denied") return "bad";
  if (outcome === "failure") return "warn";
  return "";
}

function shortHash(h: string | null) {
  if (!h) return "—";
  return h.length > 12 ? `${h.slice(0, 12)}…` : h;
}

onMounted(() => { void load(true); });
watch(() => props.refreshKey, () => { void load(false); });
</script>

<template>
  <div class="adm-au" data-admin-audit>
    <div class="adm-immut-bar">
      <Icon name="lock" size="sm" />
      <span>安全审计日志由数据库触发器强制追加只读（不可修改或删除），所有敏感凭据与手机号均已自动脱敏。</span>
    </div>

    <form class="card adm-filter-bar" @submit.prevent="load(true)">
      <div class="input adm-act-input">
        <Icon name="search" size="sm" />
        <input v-model="filters.action" type="search" placeholder="按动作筛选，如 admin.plan_updated / cdkey.redeem" />
      </div>
      <select v-model="filters.actorType" class="adm-select" aria-label="按执行者类型筛选" @change="load(true)">
        <option value="">全部执行者</option>
        <option value="admin">admin</option>
        <option value="user">user</option>
        <option value="cli">cli</option>
        <option value="system">system</option>
      </select>
      <select v-model="filters.outcome" class="adm-select" aria-label="按结果筛选" @change="load(true)">
        <option value="">全部结果</option>
        <option value="success">success</option>
        <option value="failure">failure</option>
        <option value="denied">denied</option>
      </select>
      <div class="input adm-id-input">
        <input v-model="filters.actorId" type="text" placeholder="Actor ID" />
      </div>
      <div class="input adm-date-input">
        <input v-model="filters.since" type="date" aria-label="起始日期" />
      </div>
      <div class="input adm-date-input">
        <input v-model="filters.until" type="date" aria-label="截止日期" />
      </div>
      <button class="btn primary sm adm-touch" type="submit" :disabled="state.loading">筛选</button>
    </form>

    <div v-if="state.error" class="adm-alert adm-alert-bad" role="alert">{{ state.error }}</div>

    <div class="card adm-table-card">
      <div class="adm-table-head">
        <span class="label num">审计记录共 {{ state.total }} 条</span>
        <span class="label num">第 {{ filters.page }} / {{ totalPages }} 页</span>
      </div>
      <p v-if="!state.loading && !state.items.length" class="adm-empty">当前筛选条件下暂无审计日志。</p>
      <div v-else class="adm-table-scroll">
        <table class="adm-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>执行者</th>
              <th>动作（Action）</th>
              <th>目标对象</th>
              <th>结果</th>
              <th>IP 摘要</th>
              <th>详情</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="row in state.items" :key="row.id">
              <tr>
                <td class="num adm-nowrap">{{ formatDateCn(row.createdAt, true) }}</td>
                <td class="num adm-nowrap">{{ row.actorType }}{{ row.actorId != null ? ` #${row.actorId}` : "" }}</td>
                <td class="adm-mono adm-nowrap">{{ row.action }}</td>
                <td class="adm-nowrap">{{ row.targetType || "—" }}{{ row.targetId ? `:${row.targetId}` : "" }}</td>
                <td><span class="tag" :class="outcomeTone(row.outcome)">{{ row.outcome }}</span></td>
                <td class="adm-mono adm-muted">{{ shortHash(row.ipHash) }}</td>
                <td>
                  <button v-if="row.detail" type="button" class="btn ghost sm" @click="expanded[row.id] = !expanded[row.id]">
                    {{ expanded[row.id] ? "收起" : "查看" }}
                  </button>
                  <span v-else class="adm-muted">—</span>
                </td>
              </tr>
              <tr v-if="row.detail && expanded[row.id]" class="adm-detail-row">
                <td colspan="7">
                  <pre class="adm-detail-pre selectable">{{ JSON.stringify(row.detail, null, 2) }}</pre>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <div v-if="totalPages > 1" class="adm-pager">
        <button class="btn sm adm-touch" type="button" :disabled="filters.page <= 1 || state.loading" @click="filters.page--; load()">上一页</button>
        <span class="label num">{{ filters.page }} / {{ totalPages }}</span>
        <button class="btn sm adm-touch" type="button" :disabled="filters.page >= totalPages || state.loading" @click="filters.page++; load()">下一页</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.adm-au {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.adm-immut-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: var(--r-md);
  background: var(--c-note-soft);
  color: var(--c-note-text);
  font-size: var(--fs-12);
  line-height: 1.5;
}
.adm-filter-bar {
  padding: 12px 14px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-act-input {
  flex: 1 1 220px;
  min-width: 0;
  height: 36px;
}
.adm-id-input {
  width: 110px;
  height: 36px;
}
.adm-date-input {
  width: 144px;
  height: 36px;
}
.adm-select {
  height: 36px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--c-border-strong);
  background: var(--n-0);
  color: var(--c-text);
  font-size: var(--fs-13);
  transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.adm-select:hover {
  border-color: var(--n-400);
}
.adm-select:focus {
  border-color: var(--c-primary);
  box-shadow: 0 0 0 3px var(--c-focus);
}
.adm-select option {
  background: var(--c-surface);
  color: var(--c-text);
}
.adm-alert {
  padding: 10px 12px;
  border-radius: var(--r-md);
  font-size: var(--fs-12);
}
.adm-alert-bad {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.adm-table-card {
  overflow: hidden;
}
.adm-table-head {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--c-divider);
}
.adm-empty {
  padding: 24px 16px;
  text-align: center;
  font-size: var(--fs-13);
  color: var(--c-text-3);
}
.adm-table-scroll {
  width: 100%;
  overflow-x: auto;
}
.adm-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-12);
  min-width: 720px;
}
.adm-table th,
.adm-table td {
  text-align: left;
  padding: 9px 12px;
  border-bottom: 1px solid var(--c-divider);
  vertical-align: middle;
}
.adm-table th {
  color: var(--c-text-3);
  font-weight: var(--fw-medium);
  white-space: nowrap;
}
.adm-table tbody tr:hover td {
  background: var(--c-hover);
}
.adm-table tbody tr:last-child td {
  border-bottom: 0;
}
.adm-nowrap {
  white-space: nowrap;
}
.adm-mono {
  font-family: var(--font-mono);
}
.adm-muted {
  color: var(--c-text-3);
}
.adm-detail-row td {
  background: var(--c-surface-2);
}
.adm-detail-pre {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--c-surface);
  border: 1px solid var(--c-divider);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-2);
  overflow-x: auto;
}
.adm-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 16px;
}
@media (max-width: 720px) {
  .adm-act-input,
  .adm-id-input,
  .adm-date-input,
  .adm-select,
  .adm-touch {
    min-height: 44px;
  }
  .adm-id-input,
  .adm-date-input {
    flex: 1 1 140px;
    width: auto;
  }
}
</style>
