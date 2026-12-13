<script setup lang="ts">
// 忘记密码（S6-10～S6-16）：暂无短信/邮箱验证码，只给说明；不提供“输入手机号→发送验证码”的假入口，也不调用 /v1/auth/password/forgot。
import Modal from "../ui/Modal.vue";
import { authState, openAuth } from "@/lib/auth";
import { SUPPORT_CONTACT } from "@/lib/support";
function close() { authState.forgot = false; }
function toRegister() { close(); openAuth("register"); }
</script>
<template>
  <Modal title="忘记密码" :width="440" @close="close">
    <div class="acct-copy">
      <p>目前还没有接入短信或邮箱验证码，暂时没法自助找回密码。</p>
      <p>请用注册时的手机号联系人工客服，我们核对后会帮你重置密码。重置后旧密码立即失效，已经登录的设备需要重新登录。</p>
      <p class="acct-contact">{{ SUPPORT_CONTACT }}</p>
      <p class="acct-small">以后接上邮箱验证码后，这里会改成自助找回。</p>
    </div>
    <template #footer>
      <button v-if="!authState.user" class="btn ghost" @click="toRegister">还没有账号？去注册</button>
      <span class="grow" />
      <button class="btn primary" @click="close">知道了</button>
    </template>
  </Modal>
</template>
