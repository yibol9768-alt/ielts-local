<script setup lang="ts">
// 运维管理台 · 订单与核销 Tab（状态筛选、单号/脱敏手机检索、确认收款一键发货、关闭待支付订单）
import { computed, onMounted, reactive, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import {
  fulfillAdminOrder,
  listAdminOrders,
  rejectAdminOrder,
  type AdminOrderRow
} from "@/lib/adminApi";
import {
  copyTextSafe,
  formatCny,
  formatDateCn,
  isCreditsOrder,
  orderCreditsOf,
  orderNoteOf,
  orderStatusLabel,
  planDisplayName,
  providerLabel
} from "@/lib/commercial";
import { toast } from "@/lib/overlay";

const props = defineProps<{ refreshKey: number }>();
const emit = defineEmits<{
  forbidden: [];
  pendingCount: [count: number];
}>();

type StatusFilter = "" | "pending" | "fulfilled" | "expired";

const STATUS_TABS: { key: StatusFilter; label: string }[] = [
  { key: "", label: "全部" },
  { key: "pending", label: "待支付" },
  { key: "fulfilled", label: "已完成" },
  { key: "expired", label: "已关闭" }
];

const filters = reactive({
  status: "" as StatusFilter,
  q: "",
  limit: 50,
  offset: 0
});

const state = reactive({
  loading: false,
  error: "",
  items: [] as AdminOrderRow[],
  total: 0,
  pendingCount: 0
});

const currentPage = computed(() => Math.floor(filters.offset / filters.limit) + 1);
const totalPages = computed(() => Math.max(1, Math.ceil(state.total / filters.limit)));

function phoneOf(row: AdminOrderRow): string {
  return (row.userPhoneMasked || row.phoneMasked || "").trim() || "—";
}

function nicknameOf(row: AdminOrderRow): string {
  return (row.userNickname || row.nickname || "").trim();
}

function cycleLabel(cycle?: string | null): string {
  switch (cycle) {
    case "monthly": return "30 天月卡";
    case "bimonthly": return "60 天双月卡";
    case "quarterly": return "90 天季卡";
    case "yearly": return "365 天年席";
    default: return "";
  }
}

function itemDetailText(row: AdminOrderRow): string {
  if (isCreditsOrder(row)) {
    const credits = orderCreditsOf(row);
    return credits > 0 ? `${credits} 点加油包` : (row.planName || "AI 算力加油包");
  }
  const name = planDisplayName(row.plan, row.planName);
  const days = Math.max(0, Math.floor(Number(row.durationDays) || 0));
  return days > 0 ? `${name} · ${days} 天` : name;
}

function itemSubText(row: AdminOrderRow): string {
  if (isCreditsOrder(row)) return "永不过期 AI 算力";
  const c = cycleLabel(row.cycle ?? ((row.metadata as Record<string, unknown> | null)?.cycle as string | null));
  return c || "周期畅享套餐";
}

function adminRemarkOf(row: AdminOrderRow): string {
  const m = row.metadata as Record<string, unknown> | null | undefined;
  const note = row.fulfillNote ?? row.adminNote ?? m?.fulfillNote ?? m?.adminNote;
  if (typeof note === "string" && note.trim()) return `核销：${note.trim()}`;
  const reason = row.rejectReason ?? m?.rejectReason ?? m?.cancelReason ?? m?.reason;
  if (typeof reason === "string" && reason.trim()) return `关闭：${reason.trim()}`;
  return "";
}

async function copyOrderNo(orderNo: string) {
  const ok = await copyTextSafe(orderNo);
  toast(ok ? `已复制单号：${orderNo}` : "复制失败，请手动选中复制", ok ? "ok" : "error");
}

async function load(resetPage = false) {
  if (resetPage) filters.offset = 0;
  state.loading = true;
  state.error = "";
  try {
    const res = await listAdminOrders({
      status: filters.status,
      q: filters.q,
      limit: filters.limit,
      offset: filters.offset
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      state.error = res.error;
      return;
    }
    state.items = res.data.items;
    state.total = res.data.total;
    state.pendingCount = res.data.pendingCount;
    emit("pendingCount", res.data.pendingCount);
  } finally {
    state.loading = false;
  }
}

function setStatusFilter(next: StatusFilter) {
  if (filters.status === next) return;
  filters.status = next;
  void load(true);
}

function prevPage() {
  if (filters.offset <= 0 || state.loading) return;
  filters.offset = Math.max(0, filters.offset - filters.limit);
  void load(false);
}

function nextPage() {
  if (currentPage.value >= totalPages.value || state.loading) return;
  filters.offset += filters.limit;
  void load(false);
}

// ------------------------------------------------------------ 确认收款并发货弹窗
const fulfillModal = reactive({
  open: false,
  order: null as AdminOrderRow | null,
  note: "",
  busy: false,
  error: ""
});

function openFulfillModal(row: AdminOrderRow) {
  fulfillModal.open = true;
  fulfillModal.order = row;
  fulfillModal.note = "";
  fulfillModal.busy = false;
  fulfillModal.error = "";
}

async function submitFulfill() {
  if (!fulfillModal.order || fulfillModal.busy) return;
  const target = fulfillModal.order;
  fulfillModal.busy = true;
  fulfillModal.error = "";
  try {
    const res = await fulfillAdminOrder(target.orderNo, fulfillModal.note.trim() || undefined);
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      fulfillModal.error = res.error;
      return;
    }
    fulfillModal.open = false;
    fulfillModal.order = null;
    toast(`订单 ${target.orderNo} 已确认收款并发货（${itemDetailText(target)}已实时到账）`, "ok");
    void load(false);
  } finally {
    fulfillModal.busy = false;
  }
}

// ------------------------------------------------------------ 关闭待支付订单弹窗
const rejectModal = reactive({
  open: false,
  order: null as AdminOrderRow | null,
  reason: "",
  busy: false,
  error: ""
});

function openRejectModal(row: AdminOrderRow) {
  rejectModal.open = true;
  rejectModal.order = row;
  rejectModal.reason = "";
  rejectModal.busy = false;
  rejectModal.error = "";
}

async function submitReject() {
  if (!rejectModal.order || rejectModal.busy) return;
  const target = rejectModal.order;
  rejectModal.busy = true;
  rejectModal.error = "";
  try {
    const res = await rejectAdminOrder(target.orderNo, rejectModal.reason.trim() || undefined);
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      rejectModal.error = res.error;
      return;
    }
    rejectModal.open = false;
    rejectModal.order = null;
    toast(`订单 ${target.orderNo} 已关闭`, "ok");
    void load(false);
  } finally {
    rejectModal.busy = false;
  }
}

onMounted(() => { void load(true); });
watch(() => props.refreshKey, () => { void load(false); });
</script>

<template>
  <div class="admo-root" data-admin-orders>
    <!-- 顶部状态筛选 + 单号/手机号检索 + 刷新 -->
    <form class="card admo-toolbar" @submit.prevent="load(true)">
      <div class="seg sm admo-status-seg" role="tablist" aria-label="订单状态筛选">
        <button
          v-for="tab in STATUS_TABS"
          :key="tab.key || 'all'"
          type="button"
          role="tab"
          :aria-selected="filters.status === tab.key"
          :class="{ on: filters.status === tab.key }"
          :data-admin-orders-status="tab.key || 'all'"
          @click="setStatusFilter(tab.key)"
        >
          {{ tab.label }}<em v-if="tab.key === 'pending' && state.pendingCount > 0" class="admo-seg-count">{{ state.pendingCount }}</em>
        </button>
      </div>

      <div class="input admo-search">
        <Icon name="search" size="sm" />
        <input
          v-model="filters.q"
          type="search"
          placeholder="搜索订单号（ORD-…）或脱敏手机号"
          aria-label="搜索订单号或脱敏手机号"
          data-admin-orders-search
        />
      </div>

      <div class="admo-toolbar-acts">
        <button class="btn primary sm admo-touch" type="submit" :disabled="state.loading">查询</button>
        <button class="btn sm admo-touch" type="button" :disabled="state.loading" data-admin-orders-refresh @click="load(false)">
          <Icon name="refresh" size="xs" />刷新
        </button>
      </div>
    </form>

    <div v-if="state.error" class="admo-alert admo-alert-bad" role="alert">
      <Icon name="info" size="sm" /><span>{{ state.error }}</span>
      <button class="btn ghost sm" type="button" @click="load(false)">重试</button>
    </div>

    <!-- 订单核销表 -->
    <div class="card admo-card">
      <div class="admo-card-head">
        <div class="admo-head-meta">
          <span class="label num">共 {{ state.total }} 笔订单</span>
          <span v-if="state.pendingCount > 0" class="tag primary num" data-admin-orders-pending-summary>
            待确认收款 {{ state.pendingCount }} 单
          </span>
        </div>
        <span class="label num">第 {{ currentPage }} / {{ totalPages }} 页</span>
      </div>

      <div v-if="state.loading && !state.items.length" class="admo-pad">
        <div class="admo-skel skel" />
        <div class="admo-skel skel" />
        <div class="admo-skel skel" />
      </div>

      <p v-else-if="!state.items.length" class="admo-empty">
        {{ filters.status === "pending" ? "当前没有待支付订单，所有待核销单据已处理完毕。" : "没有符合筛选条件的订单记录。" }}
      </p>

      <div v-else class="admo-scroll">
        <table class="admo-table">
          <thead>
            <tr>
              <th>订单号</th>
              <th>用户</th>
              <th>商品详情</th>
              <th>金额</th>
              <th>买家备注</th>
              <th>创建时间</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in state.items" :key="row.orderNo || row.id" :data-admin-order-no="row.orderNo">
              <td>
                <div class="admo-order-no-row">
                  <button
                    type="button"
                    class="admo-mono-btn selectable"
                    title="点击复制订单号"
                    @click="copyOrderNo(row.orderNo)"
                  >
                    {{ row.orderNo }}
                  </button>
                </div>
                <span class="admo-sub">{{ providerLabel(row.provider) }}</span>
              </td>
              <td>
                <b class="num">{{ phoneOf(row) }}</b>
                <span class="admo-sub num">UID #{{ row.userId }}<template v-if="nicknameOf(row)"> · {{ nicknameOf(row) }}</template></span>
              </td>
              <td>
                <b class="admo-item-title">{{ itemDetailText(row) }}</b>
                <span class="admo-sub">{{ itemSubText(row) }}</span>
              </td>
              <td class="num admo-amount">{{ row.formattedAmount || formatCny(row.amountFen) }}</td>
              <td>
                <span class="admo-note selectable">{{ orderNoteOf(row) || "—" }}</span>
                <span v-if="adminRemarkOf(row)" class="admo-sub admo-remark">{{ adminRemarkOf(row) }}</span>
              </td>
              <td class="num admo-muted">{{ formatDateCn(row.createdAt, true) }}</td>
              <td>
                <span
                  class="tag"
                  :class="orderStatusLabel(row.status).tone === 'neutral' ? '' : orderStatusLabel(row.status).tone"
                  data-admin-order-status
                >
                  {{ orderStatusLabel(row.status).text }}
                </span>
              </td>
              <td>
                <div v-if="row.status === 'pending'" class="admo-acts">
                  <button
                    class="btn primary sm admo-touch"
                    type="button"
                    :data-admin-order-fulfill="row.orderNo"
                    @click="openFulfillModal(row)"
                  >
                    确认收款并发货
                  </button>
                  <button
                    class="btn ghost danger sm admo-touch"
                    type="button"
                    :data-admin-order-reject="row.orderNo"
                    @click="openRejectModal(row)"
                  >
                    关闭订单
                  </button>
                </div>
                <span v-else class="admo-sub num">
                  {{ row.fulfilledAt ? `已于 ${formatDateCn(row.fulfilledAt, true)} 发货` : "—" }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="totalPages > 1" class="admo-pager">
        <button class="btn sm admo-touch" type="button" :disabled="filters.offset <= 0 || state.loading" @click="prevPage">上一页</button>
        <span class="label num">{{ currentPage }} / {{ totalPages }}</span>
        <button class="btn sm admo-touch" type="button" :disabled="currentPage >= totalPages || state.loading" @click="nextPage">下一页</button>
      </div>
    </div>

    <!-- 确认收款并发货二次确认弹窗 -->
    <Modal
      v-if="fulfillModal.open && fulfillModal.order"
      title="确认收款并发货"
      :subtitle="`订单号：${fulfillModal.order.orderNo}（确认后算力点数或畅享卡将实时生效并写入安全审计日志）`"
      :width="470"
      :closable="!fulfillModal.busy"
      @close="fulfillModal.open = false"
    >
      <form class="admo-form" data-admin-fulfill-modal @submit.prevent="submitFulfill">
        <div class="admo-summary">
          <div class="admo-summary-row">
            <span>订单号</span>
            <code class="admo-mono selectable">{{ fulfillModal.order.orderNo }}</code>
          </div>
          <div class="admo-summary-row">
            <span>买家账号</span>
            <b class="num">{{ phoneOf(fulfillModal.order) }}（UID #{{ fulfillModal.order.userId }}）</b>
          </div>
          <div class="admo-summary-row">
            <span>发货内容</span>
            <b>{{ itemDetailText(fulfillModal.order) }}</b>
          </div>
          <div class="admo-summary-row">
            <span>应收金额</span>
            <strong class="admo-summary-amt num">{{ fulfillModal.order.formattedAmount || formatCny(fulfillModal.order.amountFen) }}</strong>
          </div>
          <div v-if="orderNoteOf(fulfillModal.order)" class="admo-summary-row">
            <span>买家备注</span>
            <span>{{ orderNoteOf(fulfillModal.order) }}</span>
          </div>
        </div>

        <label class="admo-field">
          <span>核销备注（选填，写入订单与审计日志）</span>
          <div class="input">
            <input
              v-model="fulfillModal.note"
              type="text"
              maxlength="160"
              placeholder="例如：微信转账已核实 / 支付宝尾号 3812"
              :disabled="fulfillModal.busy"
              data-admin-fulfill-note
            />
          </div>
        </label>

        <div v-if="fulfillModal.error" class="admo-alert admo-alert-bad" role="alert">
          <Icon name="info" size="sm" /><span>{{ fulfillModal.error }}</span>
        </div>
      </form>

      <template #footer>
        <button class="btn admo-touch" type="button" :disabled="fulfillModal.busy" @click="fulfillModal.open = false">取消</button>
        <button
          class="btn primary admo-touch"
          type="button"
          :disabled="fulfillModal.busy"
          data-admin-fulfill-confirm
          @click="submitFulfill"
        >
          {{ fulfillModal.busy ? "发货处理中…" : "确认收款并立即发货" }}
        </button>
      </template>
    </Modal>

    <!-- 关闭订单确认弹窗 -->
    <Modal
      v-if="rejectModal.open && rejectModal.order"
      title="关闭待支付订单？"
      :subtitle="`订单号：${rejectModal.order.orderNo}（关闭后不可再发货，操作将写入不可变审计日志）`"
      :width="440"
      :closable="!rejectModal.busy"
      @close="rejectModal.open = false"
    >
      <form class="admo-form" data-admin-reject-modal @submit.prevent="submitReject">
        <div class="admo-summary">
          <div class="admo-summary-row">
            <span>买家账号</span>
            <b class="num">{{ phoneOf(rejectModal.order) }}（UID #{{ rejectModal.order.userId }}）</b>
          </div>
          <div class="admo-summary-row">
            <span>商品详情</span>
            <b>{{ itemDetailText(rejectModal.order) }}</b>
          </div>
          <div class="admo-summary-row">
            <span>订单金额</span>
            <b class="num">{{ rejectModal.order.formattedAmount || formatCny(rejectModal.order.amountFen) }}</b>
          </div>
        </div>

        <label class="admo-field">
          <span>关闭原因（选填）</span>
          <div class="input">
            <input
              v-model="rejectModal.reason"
              type="text"
              maxlength="160"
              placeholder="例如：超时未付款 / 买家重复下单"
              :disabled="rejectModal.busy"
              data-admin-reject-reason
            />
          </div>
        </label>

        <div v-if="rejectModal.error" class="admo-alert admo-alert-bad" role="alert">
          <Icon name="info" size="sm" /><span>{{ rejectModal.error }}</span>
        </div>
      </form>

      <template #footer>
        <button class="btn admo-touch" type="button" :disabled="rejectModal.busy" @click="rejectModal.open = false">取消</button>
        <button
          class="btn danger solid admo-touch"
          type="button"
          :disabled="rejectModal.busy"
          data-admin-reject-confirm
          @click="submitReject"
        >
          {{ rejectModal.busy ? "关闭中…" : "确认关闭订单" }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.admo-root {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.admo-toolbar {
  padding: 12px 14px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.admo-status-seg {
  flex: none;
}
.admo-seg-count {
  color: var(--c-primary-text) !important;
  font-weight: var(--fw-semibold);
}
.admo-search {
  flex: 1 1 220px;
  min-width: 0;
  height: 36px;
}
.admo-toolbar-acts {
  display: flex;
  align-items: center;
  gap: 8px;
}
.admo-alert {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  font-size: var(--fs-12);
}
.admo-alert-bad {
  background: var(--c-wrong-soft);
  color: var(--c-wrong-text);
}
.admo-card {
  overflow: hidden;
}
.admo-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--c-divider);
}
.admo-head-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.admo-pad {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.admo-skel {
  height: 44px;
}
.admo-empty {
  padding: 32px 16px;
  text-align: center;
  font-size: var(--fs-13);
  color: var(--c-text-3);
}
.admo-scroll {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
.admo-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-12);
  min-width: 820px;
}
.admo-table th,
.admo-table td {
  text-align: left;
  padding: 11px 12px;
  border-bottom: 1px solid var(--c-divider);
  vertical-align: middle;
}
.admo-table th {
  color: var(--c-text-3);
  font-weight: var(--fw-medium);
  white-space: nowrap;
}
.admo-table tbody tr:hover td {
  background: var(--c-hover);
}
.admo-table tbody tr:last-child td {
  border-bottom: 0;
}
.admo-order-no-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.admo-mono-btn {
  border: 0;
  padding: 0;
  background: transparent;
  font-family: var(--font-mono);
  font-size: var(--fs-12);
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  letter-spacing: 0.02em;
  text-align: left;
  white-space: nowrap;
}
.admo-mono-btn:hover {
  color: var(--c-primary-text);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.admo-mono {
  font-family: var(--font-mono);
  font-size: var(--fs-12);
  font-weight: var(--fw-semibold);
  color: var(--c-primary-text);
  letter-spacing: 0.03em;
}
.admo-item-title {
  color: var(--c-text);
  font-weight: var(--fw-medium);
}
.admo-amount {
  font-weight: var(--fw-semibold);
  color: var(--c-text);
  white-space: nowrap;
}
.admo-note {
  display: block;
  color: var(--c-text-2);
  max-width: 200px;
  word-break: break-word;
}
.admo-remark {
  max-width: 200px;
  word-break: break-word;
}
.admo-sub {
  display: block;
  margin-top: 2px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}
.admo-muted {
  color: var(--c-text-3);
  white-space: nowrap;
}
.admo-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.admo-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 16px;
}
.admo-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.admo-summary {
  padding: 12px 14px;
  border-radius: var(--r-lg);
  background: var(--c-surface-2);
  border: 1px solid var(--c-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.admo-summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--fs-13);
  color: var(--c-text-2);
}
.admo-summary-row b {
  color: var(--c-text);
  font-weight: var(--fw-medium);
}
.admo-summary-amt {
  font-size: 18px;
  font-weight: var(--fw-semibold);
  color: var(--c-primary-text);
}
.admo-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
}
@media (max-width: 720px) {
  .admo-status-seg {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .admo-status-seg button {
    min-height: 40px;
    padding: 4px 6px;
  }
  .admo-search,
  .admo-touch {
    min-height: 44px;
  }
  .admo-toolbar-acts {
    width: 100%;
  }
  .admo-toolbar-acts .btn {
    flex: 1;
  }
}
</style>
