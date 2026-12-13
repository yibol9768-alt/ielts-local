<script setup lang="ts">
// 设置页「账号」分区主体（LOGIN-UI-SPEC S4、S5 + C19 商业化与多设备升级）。
// 手机号默认掩码，「显示完整」10 秒后自动收回；不提供复制按钮；完整保留未同步草稿保护与账号注销二次确认。
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { routerKey } from "vue-router";
import Icon from "../ui/Icon.vue";
import Modal from "../ui/Modal.vue";
import QuotaChips from "./QuotaChips.vue";
import LegacyBindCard from "./LegacyBindCard.vue";
import LogoutDraftModal from "./LogoutDraftModal.vue";
import DevicesPanel from "./DevicesPanel.vue";
import ProfileEditModal from "./ProfileEditModal.vue";
import { authState, canDeleteAccount, deleteAccount, logout, logoutAll, maskPhone, openAuth, openBind, openPassword, refreshAccount } from "@/lib/auth";
import { aiCreditsOf, commercialState, daysRemaining, extractUserProfile, formatDateCn, isCommercialSupported, loadEntitlement, loadProfile, planDisplayName } from "@/lib/commercial";
import { inspectUnsyncedDrafts, type UnsyncedDraftReport } from "@/lib/drafts";
import { boosted, resetLine } from "@/lib/quota";
import { confirmDialog, toast } from "@/lib/overlay";
import { friendlyError } from "@/lib/errors";
import { refreshAi } from "@/lib/ai";
import { IS_WEB } from "@/web/session";

const router = inject(routerKey, null);
const signed = computed(() => authState.status === "signedIn" || authState.status === "offline");
const offline = computed(() => authState.status === "offline");
const commercialReady = computed(() => isCommercialSupported());

// 旧外壳（没有账号桥）：只显示访问码是否已保存，填写走登录弹窗里的访问码退路
const legacyShell = reactive({ hasCode: false });
const showDevices = ref(false);
const profileModalOpen = ref(false);

function hydrateCommercial() {
  if (authState.status !== "signedIn" || !isCommercialSupported()) return;
  void loadEntitlement().catch(() => null);
  void loadProfile().catch(() => null);
}

onMounted(async () => {
  if (authState.supported) {
    refreshAccount();
    hydrateCommercial();
    return;
  }
  try { const c: any = await window.trainer?.bank.getConfig(); legacyShell.hasCode = !!(c?.hasAccessCode ?? c?.accessCode); } catch { /* 无桥 */ }
});

watch(
  [() => authState.status, () => authState.user?.id ?? null],
  () => {
    if (authState.status === "signedIn") hydrateCommercial();
    else {
      showDevices.value = false;
      profileModalOpen.value = false;
    }
  }
);

const reveal = ref(false);
let t: ReturnType<typeof setTimeout> | undefined;
function showFull() { reveal.value = true; clearTimeout(t); t = setTimeout(() => { reveal.value = false; }, 10000); }
onBeforeUnmount(() => clearTimeout(t));
const phoneText = computed(() => (reveal.value ? authState.user?.phone || "" : maskPhone(authState.user?.phone)));
const legacyRow = computed(() => {
  const L = authState.legacy;
  if (L.bound || authState.user?.legacyCodeBound) return { text: "已绑定 · 旧访问码已并入这个账号", bind: false };
  if (!L.has) return null;
  if (L.retired) return { text: "过渡期已结束，旧访问码不再可用", bind: false };
  return { text: "未绑定 · 过渡期内旧访问码仍可用", bind: true };
});
const devices = computed(() => {
  const fromSessions = commercialState.sessions.length;
  const fromUser = Number(authState.user?.activeSessions) || 1;
  return Math.max(1, fromSessions || fromUser);
});

const currentPlanName = computed(() => {
  const ent = commercialState.entitlement;
  const u: any = authState.user;
  return planDisplayName(ent?.plan || u?.plan, ent?.planName || u?.planName);
});
const currentPlanId = computed(() => commercialState.entitlement?.plan || (authState.user as any)?.plan || "free");
const currentExpiresAt = computed(() => commercialState.entitlement?.planExpiresAt || (authState.user as any)?.planExpiresAt || null);
const currentGrace = computed(() => Boolean(commercialState.entitlement?.inGracePeriod));
const currentCredits = computed(() => aiCreditsOf(commercialState.entitlement));
const planSubline = computed(() => {
  if (currentGrace.value) {
    return `宽限期至 ${formatDateCn(commercialState.entitlement?.graceUntil)} · 基础刷题与记录永久保留`;
  }
  if (currentExpiresAt.value) {
    const left = daysRemaining(currentExpiresAt.value);
    return `有效期至 ${formatDateCn(currentExpiresAt.value)}${left !== null ? `（剩 ${left} 天）` : ""}`;
  }
  return "基础练习永久免费 · 仅使用 AI 时消耗额度";
});

const profileSummary = computed(() => {
  const p = extractUserProfile();
  const parts: string[] = [];
  if (p.nickname) parts.push(p.nickname);
  if (p.targetBand != null) parts.push(`目标 ${Number(p.targetBand).toFixed(1)}`);
  if (p.examDate) parts.push(`考期 ${p.examDate}`);
  return parts.length ? parts.join(" · ") : "未设置昵称与目标考期";
});

function navigateTo(path: string) {
  if (router) {
    void router.push(path);
    return;
  }
  if (typeof window !== "undefined") {
    window.location.hash = `#${path}`;
  }
}

const emptyReport = (): UnsyncedDraftReport => ({ items: [], writingCount: 0, examCount: 0, totalCount: 0, storageError: false });
const draftGuard = reactive({
  open: false,
  action: "logout" as "logout" | "logoutAll" | "delete",
  busy: false,
  report: emptyReport()
});

async function performLogout() {
  await logout();
  toast(authState.legacy.has && !authState.legacy.retired ? "已退出登录。旧访问码仍可在过渡期内使用。" : "已退出登录。", "ok");
  refreshAi();
}

async function performLogoutAll() {
  try {
    const r = await logoutAll();
    if (r.ok) { toast("已在所有设备上退出登录。", "ok"); refreshAi(); }
    else toast(friendlyError(r.text, "暂时无法在所有设备退出，请稍后重试。"), "error");
  } catch (e: unknown) {
    toast(friendlyError(e, "暂时无法在所有设备退出，请检查网络后重试。"), "error");
  }
}

function openDeleteModal() {
  del.open = true; del.err = ""; del.ack = false; del.pw = "";
}

async function doLogout() {
  const report = inspectUnsyncedDrafts();
  if (report.totalCount > 0 || report.storageError) {
    draftGuard.action = "logout";
    draftGuard.report = report;
    draftGuard.open = true;
    return;
  }
  const body = IS_WEB
    ? `退出后需重新登录。已同步的练习记录和草稿保留在账号里，退出后会清除本机缓存。${offline.value ? "离线时「退出登录」仍可用（清本地登录），但不会通知服务器。" : ""}`
    : `退出后 AI 需要重新登录才能用。已同步的记录和本机历史保留，本机未交卷草稿会按账号隔离清理。${offline.value ? "离线时「退出登录」仍可用（清本地登录），但不会通知服务器。" : ""}`;
  const ok = await confirmDialog({ title: "退出登录？", body, ok: "退出登录", cancel: "取消" });
  if (!ok) return;
  await performLogout();
}
async function doLogoutAll() {
  const report = inspectUnsyncedDrafts();
  if (report.totalCount > 0 || report.storageError) {
    draftGuard.action = "logoutAll";
    draftGuard.report = report;
    draftGuard.open = true;
    return;
  }
  const ok = await confirmDialog({ title: "在所有设备上退出？", body: "其他设备上的登录会立即失效，需要重新输入手机号和密码。这台设备也会退出并清理本机未交卷草稿。", ok: "全部退出", cancel: "取消", danger: true });
  if (!ok) return;
  await performLogoutAll();
}
function startDelete() {
  const report = inspectUnsyncedDrafts();
  if (report.totalCount > 0 || report.storageError) {
    draftGuard.action = "delete";
    draftGuard.report = report;
    draftGuard.open = true;
    return;
  }
  openDeleteModal();
}
async function onDraftGuardConfirm() {
  const act = draftGuard.action;
  if (act === "delete") {
    draftGuard.open = false;
    openDeleteModal();
    return;
  }
  draftGuard.busy = true;
  try {
    if (act === "logoutAll") await performLogoutAll();
    else await performLogout();
    draftGuard.open = false;
  } finally {
    draftGuard.busy = false;
  }
}
// 注销账号：需要输入密码
// 二次确认：先勾选“我已了解”，再输入密码
const del = reactive({ open: false, pw: "", busy: false, err: "", ack: false });
async function doDelete() {
  if (!del.ack) { del.err = "请先勾选确认。"; return; }
  if (!del.pw) { del.err = "请输入密码。"; return; }
  del.busy = true; del.err = "";
  try {
    const r = await deleteAccount(del.pw);
    if (r.ok) { del.open = false; del.pw = ""; del.ack = false; toast(IS_WEB ? "账号和账号里的学习记录已删除。" : "账号已注销。本机的学习记录还在。", "ok"); refreshAi(); return; }
    del.err = r.code === "WRONG_PASSWORD" ? "密码不对。" : friendlyError(r.text, "暂时无法注销账号，请稍后重试。");
  } catch (e: unknown) {
    del.err = friendlyError(e, "暂时无法注销账号，请检查网络后重试。");
  } finally {
    del.busy = false;
  }
}
// 主进程给的是技术说法（“系统安全存储/钥匙串不可用”），这里换成普通用户看得懂的话
const storeNote = computed(() => (/安全存储|钥匙串|keychain|safeStorage/i.test(authState.storageWarning)
  ? "当前设备没法用系统自带的密码保管功能，登录信息改存在本机文件里（只有你的系统账户能读）。如果是公用设备，用完记得退出登录。"
  : authState.storageWarning));
</script>

<template>
  <div class="acct">
    <!-- 主进程 storageWarning：系统安全存储不可用，记住登录降级为本机文件 -->
    <div v-if="authState.supported && authState.storageWarning" class="acct-banner acct-store" role="status"><Icon name="info" size="sm" /><span>{{ storeNote }}</span></div>
    <!-- 旧外壳：还不支持账号 -->
    <div v-if="!authState.supported" class="sv-form">
      <div class="sv-f"><span>访问码</span>
        <div class="row gap-2"><span v-if="legacyShell.hasCode" class="sv-saved"><Icon name="check" size="sm" />已保存</span><span v-else class="muted">还没有填写</span><span class="grow" /><button class="btn sm" @click="openAuth('login')">{{ legacyShell.hasCode ? "更换" : "填写访问码" }}</button></div>
      </div>
      <p class="sv-note acct-pad">当前版本还不支持账号登录。更新到新版本后可以用手机号登录。</p>
    </div>

    <!-- 未登录 / 登录已失效 -->
    <template v-else-if="!signed">
      <LegacyBindCard />
      <div class="acct-empty">
        <span class="acct-avatar"><Icon name="user" /></span>
        <div class="grow">
          <b>{{ authState.status === "expired" ? "登录已失效" : "还没有登录" }}</b>
          <p>{{ authState.status === "expired" ? "请重新登录后继续使用 AI。你在当前设备上的练习记录、作答和笔记都还在。" : "登录后可用 AI 教练、改卷和口语评分。题库和练习永久免费，不需要付费。" }}</p>
        </div>
        <button class="btn primary sm" @click="openAuth('login')">{{ authState.status === "expired" ? "重新登录" : "登录 / 注册" }}</button>
      </div>
      <div v-if="authState.status === 'expired' && authState.quota" class="sv-form">
        <div class="sv-f"><span>今日额度</span><div><QuotaChips :quota="authState.quota" stale /><span class="acct-sub">上次的额度 · 已过期</span></div></div>
      </div>
    </template>

    <!-- 已登录 -->
    <template v-else>
      <LegacyBindCard />
      <div v-if="offline" class="sv-status bad acct-offline" role="status"><Icon name="offline" size="sm" />暂时连不上服务器，额度可能不是最新的。练习不受影响。</div>
      <div class="sv-form">
        <div class="sv-f"><span>手机号</span>
          <div class="row gap-2 acctp-wrap-row">
            <span class="num acct-phone">{{ phoneText }}</span>
            <span v-if="authState.user?.role === 'admin'" class="tag acct-admin">管理员</span>
            <span v-if="authState.mock" class="tag">模拟账号</span>
            <span class="grow" />
            <button v-if="authState.user?.role === 'admin'" class="btn ghost sm acctp-touch" type="button" @click="navigateTo('/admin')">运维管理台</button>
            <button v-if="!reveal" class="btn ghost sm acctp-touch" type="button" @click="showFull">显示完整</button>
          </div>
        </div>

        <div class="sv-f acctp-align-top"><span>AI 算力方案</span>
          <div class="acctp-plan-box">
            <div class="acctp-plan-row">
              <div class="acctp-plan-meta">
                <span class="tag" :class="currentPlanId !== 'free' ? 'primary' : ''">{{ currentPlanName }}</span>
                <span v-if="currentCredits > 0" class="tag ok num">算力包 {{ currentCredits }} 点</span>
                <span v-else class="tag">0 点加油包</span>
              </div>
              <button class="btn soft sm acctp-touch" type="button" data-acct-membership @click="navigateTo('/membership')">
                <Icon name="spark" size="xs" />AI 算力与兑换中心
              </button>
            </div>
            <span class="acct-sub acctp-plan-sub">{{ planSubline }}</span>
          </div>
        </div>

        <div class="sv-f"><span>备考资料</span>
          <div class="row gap-2 acctp-wrap-row">
            <span class="grow acctp-prof-text">{{ profileSummary }}</span>
            <button class="btn sm acctp-touch" type="button" :disabled="offline || !commercialReady" data-acct-edit-profile @click="profileModalOpen = true">编辑资料</button>
          </div>
        </div>

        <div class="sv-f acct-quota"><span>今日额度</span>
          <div>
            <QuotaChips :quota="authState.quota" :stale="authState.quotaStale" />
            <span class="acct-sub">{{ resetLine(authState.quota) }}</span>
            <span v-if="boosted(authState.quota)" class="acct-sub ok">活动期间额度已上调。</span>
          </div>
        </div>

        <div v-if="legacyRow" class="sv-f"><span>旧访问码</span>
          <div class="row gap-2"><span class="grow" :class="{ muted: !legacyRow.bind }">{{ legacyRow.text }}</span><button v-if="legacyRow.bind" class="btn sm acctp-touch" @click="openBind">绑定旧访问码</button></div>
        </div>

        <div class="sv-f acctp-align-top"><span>已登录设备</span>
          <div class="acctp-dev-col">
            <div class="row gap-2 acctp-wrap-row">
              <span class="grow">已登录 {{ devices }} 台设备（含当前设备）</span>
              <button
                class="btn ghost sm acctp-touch"
                type="button"
                :aria-expanded="showDevices"
                data-acct-manage-devices
                @click="showDevices = !showDevices"
              >
                {{ showDevices ? "收起设备" : "管理设备" }}
                <Icon :name="showDevices ? 'chev-u' : 'chev-d'" size="xs" />
              </button>
            </div>
            <DevicesPanel v-if="showDevices" />
          </div>
        </div>

        <div class="sv-f"><span /><div class="row gap-2 acct-actions">
          <button class="btn sm acctp-touch" :disabled="offline" @click="openPassword">改密码</button>
          <button class="btn sm acctp-touch" @click="doLogout">退出登录</button>
          <button class="btn ghost sm acctp-touch" :disabled="offline" @click="doLogoutAll">退出所有设备</button>
        </div></div>
      </div>
      <div v-if="canDeleteAccount()" class="acct-foot"><button class="acct-danger" :disabled="offline" @click="startDelete">注销账号</button></div>
    </template>

    <ProfileEditModal :open="profileModalOpen" @close="profileModalOpen = false" />

    <LogoutDraftModal
      :open="draftGuard.open"
      :action="draftGuard.action"
      :report="draftGuard.report"
      :offline="offline"
      :busy="draftGuard.busy"
      @update:report="(r) => { draftGuard.report = r; }"
      @close="draftGuard.open = false"
      @confirm="onDraftGuardConfirm"
    />

    <Modal v-if="del.open" title="注销账号？" :subtitle="IS_WEB ? '账号、AI 额度记录和网页版保存在账号里的练习记录、错题、计划都会删除，手机号可以重新注册。删除前可以在「学习数据」里导出一份。注销后不能撤销。' : '只删除这个账号：登录信息和 AI 额度记录会清空，手机号可以重新注册。当前设备上的练习记录、错题和计划都不会删除。注销后不能撤销。'" :width="440" :closable="!del.busy" @close="del.open = false">
      <form class="auth-fields" novalidate @submit.prevent="doDelete">
        <label class="auth-check"><input v-model="del.ack" type="checkbox" @change="del.err = ''" />我已了解，账号注销后不能恢复</label>
        <label class="auth-f"><span class="auth-l">输入密码确认</span><span class="input" :class="{ bad: del.err }"><input v-model="del.pw" type="password" autocomplete="current-password" placeholder="当前密码" @input="del.err = ''" /></span><span v-if="del.err" class="auth-err"><Icon name="info" size="xs" />{{ del.err }}</span></label>
      </form>
      <template #footer><button class="btn" :disabled="del.busy" @click="del.open = false">取消</button><button class="btn danger solid" :disabled="del.busy || !del.ack || !del.pw" @click="doDelete">{{ del.busy ? "正在注销…" : "确认注销" }}</button></template>
    </Modal>
  </div>
</template>

<style scoped>
.acctp-align-top {
  align-items: start;
}
.acctp-align-top > span:first-child {
  padding-top: 4px;
}
.acctp-wrap-row {
  flex-wrap: wrap;
}
.acctp-plan-box {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.acctp-plan-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.acctp-plan-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.acctp-plan-sub {
  margin-top: 2px;
}
.acctp-prof-text {
  color: var(--c-text-2);
  font-size: var(--fs-13);
  word-break: break-word;
}
.acctp-dev-col {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
@media (max-width: 720px) {
  .acctp-touch {
    min-height: 44px;
  }
  .acctp-plan-row > .btn {
    width: 100%;
    justify-content: center;
  }
}
</style>
