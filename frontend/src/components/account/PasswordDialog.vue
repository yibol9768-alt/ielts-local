<script setup lang="ts">
// 改密码（S6-01～S6-09）：改完后其他设备需要重新登录，这台电脑保持登录。
import { reactive } from "vue";
import Modal from "../ui/Modal.vue";
import Icon from "../ui/Icon.vue";
import { authState, changePassword } from "@/lib/auth";
import { toast } from "@/lib/overlay";
const f = reactive({ cur: "", next: "", next2: "", show: false, busy: false });
const err = reactive({ cur: "", next: "", next2: "", form: "" });
function close() { if (!f.busy) authState.password = false; }
async function save() {
  err.cur = err.next = err.next2 = err.form = "";
  if (!f.cur) { err.cur = "请输入密码。"; return; }
  if (!f.next) { err.next = "请输入密码。"; return; }
  if (f.next !== f.next2) { err.next2 = "两次输入的新密码不一样。"; return; }
  if (f.next === f.cur) { err.next = "新密码和当前密码一样，换一个吧。"; return; }
  f.busy = true;
  const r = await changePassword(f.cur, f.next);
  f.busy = false;
  if (r.ok) { toast("密码已修改，其他设备已退出登录。", "ok"); authState.password = false; return; }
  if (r.field === "toast") { toast(r.text, "error"); return; }
  if (r.field === "current") err.cur = r.text; else if (r.field === "password") err.next = r.text; else err.form = r.text;
}
</script>
<template>
  <Modal title="修改密码" subtitle="改完后，其他设备需要重新登录，这台电脑保持登录。" :width="440" :closable="!f.busy" @close="close">
    <form class="pwd-dlg auth-fields" novalidate @submit.prevent="save">
      <p v-if="err.form" class="auth-form-err" role="alert"><Icon name="info" size="sm" /><span class="grow">{{ err.form }}</span></p>
      <label class="auth-f"><span class="auth-l">当前密码</span><span class="input" :class="{ bad: err.cur }"><input v-model="f.cur" name="cur" :type="f.show ? 'text' : 'password'" autocomplete="current-password" placeholder="当前密码" /></span><span v-if="err.cur" class="auth-err"><Icon name="info" size="xs" />{{ err.cur }}</span></label>
      <label class="auth-f"><span class="auth-l">新密码</span><span class="input" :class="{ bad: err.next }"><input v-model="f.next" name="new" :type="f.show ? 'text' : 'password'" autocomplete="new-password" placeholder="新密码（至少 8 位，不能全是数字）" /></span><span v-if="err.next" class="auth-err"><Icon name="info" size="xs" />{{ err.next }}</span></label>
      <label class="auth-f"><span class="auth-l">确认新密码</span><span class="input" :class="{ bad: err.next2 }"><input v-model="f.next2" name="new2" :type="f.show ? 'text' : 'password'" autocomplete="new-password" placeholder="再输入一次新密码" /></span><span v-if="err.next2" class="auth-err"><Icon name="info" size="xs" />{{ err.next2 }}</span></label>
      <label class="auth-check"><input v-model="f.show" type="checkbox" />显示密码</label>
      <button type="submit" hidden />
    </form>
    <template #footer>
      <button class="btn" :disabled="f.busy" @click="close">取消</button>
      <button class="btn primary" :disabled="f.busy" @click="save">{{ f.busy ? "正在保存…" : "保存新密码" }}</button>
    </template>
  </Modal>
</template>
