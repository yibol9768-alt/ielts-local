<script setup lang="ts">
// ③ 登录或注册（LOGIN-UI-SPEC S0，替换 0.2.x 的「有访问码吗？」）：可跳过；跳过不清旧访问码。
// 已有有效旧码时顶部黄条（S0-07），登录按钮改为「登录并绑定」，登录后弹绑定窗口。
import { computed, reactive, ref, watch } from "vue";
import Icon from "../ui/Icon.vue";
import AuthTabs from "../account/AuthTabs.vue";
import LogoutDraftModal from "../account/LogoutDraftModal.vue";
import { authState, logout, maskPhone, openBind, type AuthMode } from "@/lib/auth";
import { inspectUnsyncedDrafts, type UnsyncedDraftReport } from "@/lib/drafts";
import { toast } from "@/lib/overlay";

const props = defineProps<{ offline: boolean }>();
const emit = defineEmits<{ ok: []; skip: []; back: []; retry: [] }>();
const mode = ref<AuthMode>("login");
const busy = ref(false);
const signed = computed(() => authState.status === "signedIn" || authState.status === "offline");
const legacyUnbound = computed(() => authState.legacy.has && !authState.legacy.bound && !authState.legacy.retired);
// 只在本屏提交过登录/注册后才自动前进（启动时账号状态晚到不算）
let submitted = false, advanced = false;
function onBusy(b: boolean) { busy.value = b; if (b) submitted = true; }
function onSuccess() {
  // S0：成功后自动 refreshAi（lib/ai 订阅了账号变化）并进入第 ④ 步，不额外弹 toast；有未绑定旧码先弹绑定
  if (advanced) return;
  advanced = true;
  if (legacyUnbound.value) openBind();
  emit("ok");
}
// 登录/注册成功时账号状态先变成已登录，表单（AuthTabs）随 v-if 卸载，它的 success 事件会被 Vue 丢掉；
// 所以以“提交后变成已登录”为准前进。退出登录后可以再来一次。
watch(signed, (v, was) => {
  if (!v) { advanced = false; return; }
  if (!was && submitted) onSuccess();
});
function skip() { toast("不登录也能做题。AI 功能需要登录后使用。", "info"); emit("skip"); }
const draftGuard = reactive({
  open: false,
  busy: false,
  report: { items: [], writingCount: 0, examCount: 0, totalCount: 0, storageError: false } as UnsyncedDraftReport
});
async function signOut() {
  const report = inspectUnsyncedDrafts();
  if (report.totalCount > 0 || report.storageError) {
    draftGuard.report = report;
    draftGuard.open = true;
    return;
  }
  await logout();
}
async function confirmSignOut() {
  draftGuard.busy = true;
  try {
    await logout();
    draftGuard.open = false;
  } finally {
    draftGuard.busy = false;
  }
}
</script>

<template>
  <div class="ws ws-auth">
    <header class="ws-head">
      <h1 class="serif">登录，解锁 AI 教练</h1>
      <p>题库全部免费，登录只用来开启 AI：定计划、改作文、口语评分和讲题。不登录也能下载和练习所有题目。</p>
    </header>

    <section class="ws-sec">
      <p v-if="legacyUnbound && !signed" class="acct-banner warn"><Icon name="key" size="sm" /><span class="grow">你还有一个旧访问码。登录后可以把它绑定到这个账号，过渡期内额度和以前一样。</span></p>
      <div v-if="signed" class="ws-auth-done">
        <Icon name="check" size="sm" /><span class="grow">已登录 {{ maskPhone(authState.user?.phone) }} · 今日 AI 可用</span>
        <button class="btn ghost sm" type="button" @click="signOut">退出登录</button>
      </div>
      <AuthTabs v-else-if="authState.supported" v-model:mode="mode" :login-label="legacyUnbound ? '登录并绑定' : undefined" @busy="onBusy" @success="onSuccess" />
      <p v-else class="ws-err"><Icon name="info" size="sm" />当前环境不能登录（需要在新版应用里打开）。可以先跳过，练习不受影响。</p>
      <p v-if="props.offline && !signed" class="ws-err" role="status"><Icon name="offline" size="sm" />连不上题库服务。可以先跳过，联网后在「题包」页下载。<button class="btn ghost sm" type="button" @click="emit('retry')">重试</button></p>
    </section>

    <footer class="ws-foot">
      <button class="btn ghost" type="button" :disabled="busy" @click="emit('back')"><Icon name="chev-l" size="sm" />上一步</button>
      <span class="grow" />
      <button v-if="!signed" class="btn ghost ws-skip" type="button" :disabled="busy" @click="skip">先跳过</button>
      <button v-else class="btn primary lg" type="button" @click="emit('ok')">去选题包<Icon name="chev-r" size="sm" /></button>
    </footer>
    <LogoutDraftModal
      :open="draftGuard.open"
      action="logout"
      :report="draftGuard.report"
      :offline="authState.status === 'offline' || props.offline"
      :busy="draftGuard.busy"
      @update:report="(r) => { draftGuard.report = r; }"
      @close="draftGuard.open = false"
      @confirm="confirmSignOut"
    />
  </div>
</template>
