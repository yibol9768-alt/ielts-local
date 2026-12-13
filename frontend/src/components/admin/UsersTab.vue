<script setup lang="ts">
// 运维管理台 · 用户管理 Tab（脱敏手机号搜索/筛选、授套餐、增减算力点数、封禁/解封防自改）
import { computed, onMounted, reactive, watch } from "vue";
import Icon from "@/components/ui/Icon.vue";
import Modal from "@/components/ui/Modal.vue";
import { authState } from "@/lib/auth";
import { adminApi, type AdminUserRow } from "@/lib/adminApi";
import { formatDateCn, planDisplayName, type PlanId } from "@/lib/commercial";
import { toast } from "@/lib/overlay";

const props = defineProps<{ refreshKey: number }>();
const emit = defineEmits<{ forbidden: [] }>();

const filters = reactive({
  q: "",
  plan: "",
  status: "",
  role: "",
  page: 1,
  limit: 20
});

const state = reactive({
  loading: false,
  error: "",
  items: [] as AdminUserRow[],
  total: 0
});

const totalPages = computed(() => Math.max(1, Math.ceil(state.total / filters.limit)));

async function load(resetPage = false) {
  if (resetPage) filters.page = 1;
  state.loading = true;
  state.error = "";
  try {
    const res = await adminApi.listUsers({
      q: filters.q,
      plan: filters.plan,
      status: filters.status,
      role: filters.role,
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

// ------------------------------------------------------------ 授套餐弹窗
const planModal = reactive({
  open: false,
  user: null as AdminUserRow | null,
  plan: "pro" as PlanId,
  mode: "auto" as "auto" | "set",
  durationDays: 30,
  reason: "客服人工开通",
  busy: false,
  error: ""
});

function openPlanModal(u: AdminUserRow) {
  planModal.open = true;
  planModal.user = u;
  planModal.plan = u.plan === "free" ? "pro" : u.plan;
  planModal.mode = "auto";
  planModal.durationDays = 30;
  planModal.reason = "运营人工授套餐";
  planModal.error = "";
}

async function submitPlan() {
  if (!planModal.user || planModal.busy) return;
  planModal.busy = true;
  planModal.error = "";
  try {
    const res = await adminApi.setUserPlan(planModal.user.id, {
      plan: planModal.plan,
      mode: planModal.mode,
      durationDays: planModal.plan === "free" ? 0 : Math.max(1, Math.floor(Number(planModal.durationDays) || 30)),
      reason: planModal.reason.trim() || "admin_console"
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      planModal.error = res.error;
      return;
    }
    toast(`已为用户 #${planModal.user.id} 更新方案为「${planDisplayName(planModal.plan)}」`, "ok");
    planModal.open = false;
    void load();
  } finally {
    planModal.busy = false;
  }
}

// ------------------------------------------------------------ 增减算力点数弹窗
const creditsModal = reactive({
  open: false,
  user: null as AdminUserRow | null,
  amount: 500,
  reason: "活动赠送算力包",
  busy: false,
  error: ""
});

function openCreditsModal(u: AdminUserRow) {
  creditsModal.open = true;
  creditsModal.user = u;
  creditsModal.amount = 500;
  creditsModal.reason = "运营人工增发算力";
  creditsModal.error = "";
}

async function submitCredits() {
  if (!creditsModal.user || creditsModal.busy) return;
  const amount = Math.trunc(Number(creditsModal.amount) || 0);
  if (amount === 0) {
    creditsModal.error = "请输入非 0 的算力点数（正数为增发，负数为扣减）。";
    return;
  }
  creditsModal.busy = true;
  creditsModal.error = "";
  try {
    const res = await adminApi.grantUserCredits(creditsModal.user.id, {
      amount,
      reason: creditsModal.reason.trim() || "admin_console"
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      creditsModal.error = res.unsupported ? "当前服务端版本暂未启用算力点数直充接口。" : res.error;
      return;
    }
    toast(`已为用户 #${creditsModal.user.id} ${amount > 0 ? `增发 +${amount}` : `扣减 ${amount}`} 点 AI 算力`, "ok");
    creditsModal.open = false;
    void load();
  } finally {
    creditsModal.busy = false;
  }
}

// ------------------------------------------------------------ 封禁 / 解封弹窗
const statusModal = reactive({
  open: false,
  user: null as AdminUserRow | null,
  nextStatus: "banned" as "active" | "banned",
  reason: "",
  busy: false,
  error: ""
});

function openStatusModal(u: AdminUserRow) {
  statusModal.open = true;
  statusModal.user = u;
  statusModal.nextStatus = u.status === "banned" ? "active" : "banned";
  statusModal.reason = u.status === "banned" ? "恢复正常使用" : "";
  statusModal.error = "";
}

async function submitStatus() {
  if (!statusModal.user || statusModal.busy) return;
  statusModal.busy = true;
  statusModal.error = "";
  try {
    const res = await adminApi.setUserStatus(statusModal.user.id, {
      status: statusModal.nextStatus,
      reason: statusModal.reason.trim() || "admin_console"
    });
    if (!res.ok) {
      if (res.forbidden) emit("forbidden");
      statusModal.error = res.error;
      return;
    }
    toast(
      statusModal.nextStatus === "banned"
        ? `已封禁用户 #${statusModal.user.id}（已下线 ${res.data.revokedSessions} 台设备）`
        : `已解封用户 #${statusModal.user.id}`,
      "ok"
    );
    statusModal.open = false;
    void load();
  } finally {
    statusModal.busy = false;
  }
}

const isSelf = (u: AdminUserRow) => authState.user?.id != null && Number(authState.user.id) === Number(u.id);
const creditsOf = (u: AdminUserRow) => {
  const v = u.aiCredits ?? u.creditBalance;
  return v != null && Number.isFinite(Number(v)) ? Number(v) : null;
};

onMounted(() => { void load(true); });
watch(() => props.refreshKey, () => { void load(false); });
</script>

<template>
  <div class="adm-sec" data-admin-users>
    <form class="card adm-filter-bar" @submit.prevent="load(true)">
      <div class="input adm-search-input">
        <Icon name="search" size="sm" />
        <input v-model="filters.q" type="search" placeholder="按用户 ID / 手机号片段 / 昵称搜索" />
      </div>
      <select v-model="filters.plan" class="adm-select" aria-label="按方案筛选" @change="load(true)">
        <option value="">全部方案</option>
        <option value="free">永久免费版</option>
        <option value="trial">7天体验版</option>
        <option value="pro">专业冲刺版</option>
        <option value="pro_plus">旗舰尊享版</option>
        <option value="enterprise">机构版</option>
      </select>
      <select v-model="filters.status" class="adm-select" aria-label="按状态筛选" @change="load(true)">
        <option value="">全部状态</option>
        <option value="active">正常</option>
        <option value="banned">已封禁</option>
        <option value="deleted">已注销</option>
      </select>
      <select v-model="filters.role" class="adm-select" aria-label="按角色筛选" @change="load(true)">
        <option value="">全部角色</option>
        <option value="user">普通用户</option>
        <option value="admin">管理员</option>
      </select>
      <button class="btn primary sm adm-touch" type="submit" :disabled="state.loading">查询</button>
    </form>

    <div v-if="state.error" class="adm-alert adm-alert-bad" role="alert">
      <Icon name="info" size="sm" /><span>{{ state.error }}</span>
    </div>

    <div class="card adm-table-card">
      <div class="adm-table-head">
        <span class="label num">共 {{ state.total }} 位用户（手机号全程脱敏展示）</span>
        <span class="label num">第 {{ filters.page }} / {{ totalPages }} 页</span>
      </div>

      <div v-if="state.loading && !state.items.length" class="adm-pad">
        <div class="adm-skel-row skel" />
        <div class="adm-skel-row skel" />
      </div>

      <p v-else-if="!state.items.length" class="adm-empty">没有符合筛选条件的用户。</p>

      <div v-else class="adm-table-scroll">
        <table class="adm-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>脱敏账号 / 昵称</th>
              <th>AI 方案与有效期</th>
              <th>算力点数</th>
              <th>状态</th>
              <th>会话 / 最近登录</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in state.items" :key="u.id" :data-admin-user-id="u.id">
              <td class="num">#{{ u.id }}</td>
              <td>
                <div class="adm-user-cell">
                  <b class="num">{{ u.phoneMasked }}</b>
                  <span v-if="u.role === 'admin'" class="tag primary">管理员</span>
                </div>
                <span class="adm-sub-cell">{{ u.nickname || "未设昵称" }}</span>
              </td>
              <td>
                <div class="adm-user-cell">
                  <span class="tag" :class="u.plan !== 'free' ? 'primary' : ''">{{ planDisplayName(u.plan, u.planName) }}</span>
                </div>
                <span class="adm-sub-cell num">{{ u.planExpiresAt ? `至 ${formatDateCn(u.planExpiresAt)}` : "永久免费" }}</span>
              </td>
              <td class="num">{{ creditsOf(u) !== null ? `${creditsOf(u)} 点` : "—" }}</td>
              <td>
                <span class="tag" :class="u.status === 'active' ? 'ok' : u.status === 'banned' ? 'bad' : ''">
                  {{ u.status === 'active' ? '正常' : u.status === 'banned' ? '已封禁' : '已注销' }}
                </span>
                <span v-if="u.statusReason" class="adm-sub-cell">{{ u.statusReason }}</span>
              </td>
              <td class="num">
                <div>{{ u.activeSessions }} 台活跃</div>
                <span class="adm-sub-cell">{{ formatDateCn(u.lastLoginAt, true) }}</span>
              </td>
              <td>
                <div class="adm-row-acts">
                  <button class="btn sm adm-touch" type="button" :disabled="u.status === 'deleted'" @click="openPlanModal(u)">授套餐</button>
                  <button class="btn sm adm-touch" type="button" :disabled="u.status === 'deleted'" @click="openCreditsModal(u)">增点数</button>
                  <button
                    class="btn ghost sm adm-touch"
                    :class="u.status === 'banned' ? '' : 'danger'"
                    type="button"
                    :disabled="u.status === 'deleted' || isSelf(u)"
                    :title="isSelf(u) ? '不能修改当前管理员自身状态' : ''"
                    @click="openStatusModal(u)"
                  >
                    {{ u.status === "banned" ? "解封" : "封禁" }}
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="totalPages > 1" class="adm-pager">
        <button class="btn sm adm-touch" type="button" :disabled="filters.page <= 1 || state.loading" @click="filters.page--; load()">上一页</button>
        <span class="label num">{{ filters.page }} / {{ totalPages }}</span>
        <button class="btn sm adm-touch" type="button" :disabled="filters.page >= totalPages || state.loading" @click="filters.page++; load()">下一页</button>
      </div>
    </div>

    <!-- 授套餐弹窗 -->
    <Modal v-if="planModal.open && planModal.user" :title="`调整 AI 方案 · #${planModal.user.id}`" :subtitle="`目标账号：${planModal.user.phoneMasked}（写入安全审计日志）`" :width="460" :closable="!planModal.busy" @close="planModal.open = false">
      <form class="adm-form" @submit.prevent="submitPlan">
        <label class="adm-f">
          <span>目标方案</span>
          <select v-model="planModal.plan" class="adm-select">
            <option value="free">永久免费版（撤销付费订阅）</option>
            <option value="trial">7 天体验版</option>
            <option value="pro">专业冲刺版（Pro）</option>
            <option value="pro_plus">旗舰尊享版（Pro+）</option>
            <option value="enterprise">机构 / 团队版</option>
          </select>
        </label>
        <div v-if="planModal.plan !== 'free'" class="adm-form-row">
          <label class="adm-f">
            <span>时长（天）</span>
            <div class="input"><input v-model.number="planModal.durationDays" type="number" min="1" max="3650" /></div>
          </label>
          <label class="adm-f">
            <span>生效模式</span>
            <select v-model="planModal.mode" class="adm-select">
              <option value="auto">智能顺延 / 升级折算</option>
              <option value="set">从当前时间重设</option>
            </select>
          </label>
        </div>
        <div v-if="planModal.plan !== 'free'" class="adm-quick-chips">
          <button v-for="d in [7, 30, 60, 90, 365]" :key="d" type="button" class="btn ghost sm" @click="planModal.durationDays = d">{{ d }} 天</button>
        </div>
        <label class="adm-f">
          <span>操作原因（进审计日志）</span>
          <div class="input"><input v-model="planModal.reason" type="text" maxlength="120" placeholder="例如：订单补发 / 活动赠予" /></div>
        </label>
        <div v-if="planModal.error" class="adm-alert adm-alert-bad" role="alert">{{ planModal.error }}</div>
      </form>
      <template #footer>
        <button class="btn adm-touch" type="button" :disabled="planModal.busy" @click="planModal.open = false">取消</button>
        <button class="btn primary adm-touch" type="button" :disabled="planModal.busy" @click="submitPlan">{{ planModal.busy ? "提交中…" : "确认调整" }}</button>
      </template>
    </Modal>

    <!-- 增减算力点数弹窗 -->
    <Modal v-if="creditsModal.open && creditsModal.user" :title="`调整 AI 算力点数 · #${creditsModal.user.id}`" :subtitle="`目标账号：${creditsModal.user.phoneMasked}（正数增发，负数扣减）`" :width="440" :closable="!creditsModal.busy" @close="creditsModal.open = false">
      <form class="adm-form" @submit.prevent="submitCredits">
        <label class="adm-f">
          <span>变动点数</span>
          <div class="input"><input v-model.number="creditsModal.amount" type="number" step="1" /></div>
        </label>
        <div class="adm-quick-chips">
          <button v-for="n in [100, 300, 500, 1500, 4000]" :key="n" type="button" class="btn ghost sm num" @click="creditsModal.amount = n">+{{ n }} 点</button>
        </div>
        <label class="adm-f">
          <span>操作原因（进审计日志）</span>
          <div class="input"><input v-model="creditsModal.reason" type="text" maxlength="120" /></div>
        </label>
        <div v-if="creditsModal.error" class="adm-alert adm-alert-bad" role="alert">{{ creditsModal.error }}</div>
      </form>
      <template #footer>
        <button class="btn adm-touch" type="button" :disabled="creditsModal.busy" @click="creditsModal.open = false">取消</button>
        <button class="btn primary adm-touch" type="button" :disabled="creditsModal.busy" @click="submitCredits">{{ creditsModal.busy ? "处理中…" : "确认调整点数" }}</button>
      </template>
    </Modal>

    <!-- 封禁/解封弹窗 -->
    <Modal v-if="statusModal.open && statusModal.user" :title="statusModal.nextStatus === 'banned' ? `封禁账号 #${statusModal.user.id}？` : `解封账号 #${statusModal.user.id}？`" :subtitle="statusModal.nextStatus === 'banned' ? '封禁后该账号全部设备会话将立即下线，不可继续登录或调用 AI。' : '解封后该账号可重新登录使用。'" :width="440" :closable="!statusModal.busy" @close="statusModal.open = false">
      <form class="adm-form" @submit.prevent="submitStatus">
        <label class="adm-f">
          <span>操作原因</span>
          <div class="input"><input v-model="statusModal.reason" type="text" maxlength="120" placeholder="填写封禁或解封说明" /></div>
        </label>
        <div v-if="statusModal.error" class="adm-alert adm-alert-bad" role="alert">{{ statusModal.error }}</div>
      </form>
      <template #footer>
        <button class="btn adm-touch" type="button" :disabled="statusModal.busy" @click="statusModal.open = false">取消</button>
        <button class="btn adm-touch" :class="statusModal.nextStatus === 'banned' ? 'danger solid' : 'primary'" type="button" :disabled="statusModal.busy" @click="submitStatus">
          {{ statusModal.busy ? "处理中…" : statusModal.nextStatus === "banned" ? "确认封禁" : "确认解封" }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.adm-sec {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.adm-filter-bar {
  padding: 12px 14px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.adm-search-input {
  flex: 1 1 220px;
  min-width: 0;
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
  display: flex;
  align-items: center;
  gap: 8px;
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
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--c-divider);
}
.adm-pad {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.adm-skel-row {
  height: 42px;
}
.adm-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: var(--fs-13);
  color: var(--c-text-3);
}
.adm-table-scroll {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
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
  padding: 10px 12px;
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
.adm-user-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.adm-sub-cell {
  display: block;
  margin-top: 2px;
  font-size: var(--fs-11);
  color: var(--c-text-3);
}
.adm-row-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.adm-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 16px;
}
.adm-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.adm-form-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.adm-f {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: var(--fs-12);
  color: var(--c-text-2);
}
.adm-quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
@media (max-width: 720px) {
  .adm-search-input,
  .adm-select,
  .adm-touch {
    min-height: 44px;
  }
  .adm-filter-bar > .adm-select,
  .adm-filter-bar > .btn {
    flex: 1 1 140px;
  }
  .adm-form-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
