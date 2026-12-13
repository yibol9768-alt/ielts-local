<script setup lang="ts">
// 全局「登录 / 注册」弹窗（LOGIN-UI-SPEC S3），替换 0.2.x 的 AccessCodeModal。所有 AI 引导都从 openAuth() 进。
// 同时挂载账号相关的全局弹窗：忘记密码（S6）、改密码（S6）、绑定旧访问码（S9）、账号被停用（S10-02）。
// 旧外壳（没有 window.trainer.account）热更新到新界面时，这里退回“填访问码”（与 0.2.5 相同的先验证后保存），不冒充已登录。
import { reactive, ref } from "vue";
import Modal from "./ui/Modal.vue";
import Icon from "./ui/Icon.vue";
import AuthTabs from "./account/AuthTabs.vue";
import ForgotPasswordDialog from "./account/ForgotPasswordDialog.vue";
import PasswordDialog from "./account/PasswordDialog.vue";
import BindLegacyDialog from "./account/BindLegacyDialog.vue";
import { authState, closeAuth, openBind, shouldPromptBind, type AuthMode } from "@/lib/auth";
import { LOGIN_QUOTA_LINE } from "@/lib/quota";
import { SUPPORT_CONTACT } from "@/lib/support";
import { aiState, refreshAi } from "@/lib/ai";
import { loadLibrary } from "@/lib/library";
import { toast } from "@/lib/overlay";
import { verifyAndSaveCode } from "@/lib/firstrun";

const busy = ref(false);
function close() { if (!busy.value) closeAuth(); }
async function done(kind: AuthMode) {
  closeAuth();
  await refreshAi();
  // S3：原地关闭，由用户再点一次动作（不自动重放付费类动作）
  if (kind === "login") toast("已登录，可以继续使用 AI。", "ok");
  if (shouldPromptBind()) openBind();
}
// ---- 旧外壳：填访问码
const c = reactive({ code: "", show: false, busy: false, err: "" });
async function saveCode() {
  if (!c.code.trim()) { c.err = "请输入访问码"; return; }
  c.busy = true; c.err = "";
  try {
    const r = await verifyAndSaveCode(c.code);
    if (!r.ok) { c.err = r.error; return; }
    await refreshAi(); loadLibrary(true);
    toast(aiState.status === "ready" ? "访问码有效，AI 助手已启用" : "访问码已保存", aiState.status === "ready" ? "ok" : "info");
    c.code = ""; closeAuth();
  } catch (e: any) { c.err = `没有保存成功：${e?.message || e}`; }
  finally { c.busy = false; }
}
</script>
<template>
  <template v-if="authState.dialog.open">
    <Modal v-if="authState.supported" :title="authState.dialog.reason === 'expired' ? '登录已失效' : '登录后使用 AI'"
      :subtitle="authState.dialog.reason === 'expired' ? '请重新登录后继续使用 AI。你在这台电脑上的练习记录、作答和笔记都还在。' : 'AI 讲题、改作文、口语评分和教练聊天需要登录。题库下载和离线练习不用登录。'"
      :width="460" :closable="!busy" @close="close">
      <div class="auth-dlg">
        <AuthTabs v-model:mode="authState.dialog.mode" compact autofocus :phone="authState.dialog.phone" @busy="busy = $event" @success="done" />
        <p class="auth-quota-line">{{ LOGIN_QUOTA_LINE }}</p>
        <p class="auth-privacy">登录只用于 AI。只有你点了 AI 功能，相关的作答才会发出去生成这一次的结果，不做其他用途；平时练习都留在这台电脑上。</p>
      </div>
      <template #footer><button class="btn" :disabled="busy" @click="close">以后再说</button></template>
    </Modal>
    <Modal v-else title="填访问码，启用 AI 助手" subtitle="当前版本还不支持账号登录。更新到新版本后可以用手机号登录；现在仍可用访问码。" :width="460" :closable="!c.busy" @close="close">
      <form class="acm" @submit.prevent="saveCode">
        <div class="input" :class="{ bad: c.err }"><Icon name="key" size="sm" /><input v-model="c.code" :type="c.show ? 'text' : 'password'" class="mono" spellcheck="false" autocomplete="off" placeholder="例如 XXXX-XXXX" /><button class="btn ghost sm" type="button" @click="c.show = !c.show"><Icon :name="c.show ? 'eye-off' : 'eye'" size="sm" />{{ c.show ? "隐藏" : "显示" }}</button></div>
        <p v-if="c.err" class="acm-err"><Icon name="info" size="sm" />{{ c.err }}</p>
      </form>
      <template #footer>
        <button class="btn" @click="close">取消</button>
        <button class="btn primary" :disabled="c.busy || !c.code.trim()" @click="saveCode">{{ c.busy ? "验证中…" : "保存并启用" }}</button>
      </template>
    </Modal>
  </template>
  <ForgotPasswordDialog v-if="authState.forgot" />
  <PasswordDialog v-if="authState.password" />
  <BindLegacyDialog v-if="authState.bind" />
  <Modal v-if="authState.disabled" title="账号已停用" :width="420" @close="authState.disabled = false">
    <p class="auth-modal-p">该账号已被停用。如有疑问，请联系人工客服。</p>
    <p class="auth-modal-p">{{ SUPPORT_CONTACT }}</p>
    <template #footer><button class="btn primary" @click="authState.disabled = false">知道了</button></template>
  </Modal>
</template>
<style>
.acm { display: flex; flex-direction: column; gap: 10px; padding-bottom: 4px; }
.acm .input { height: 40px; }
.acm .input.bad { border-color: var(--c-wrong); }
.acm-err { display: flex; align-items: center; gap: 6px; color: var(--c-wrong-text); font-size: var(--fs-12); }
</style>
