<script setup lang="ts">
// 登录 / 注册两个 tab 共用的表单壳（LOGIN-UI-SPEC S1、S2）。向导第 ③ 步和全局登录弹窗都用它。
// 本地只校验“手机号 11 位、密码非空、两次一致”，密码强度以服务端 passwordProblem 为准（S2 交互）。
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import Icon from "../ui/Icon.vue";
import { authState, isPhone, login, normalizePhone, openForgot, register, type AuthMode, type ErrField } from "@/lib/auth";
import { toast } from "@/lib/overlay";
import { SUPPORT_CONTACT } from "@/lib/support";

const props = withDefaults(defineProps<{ mode?: AuthMode; compact?: boolean; phone?: string; loginLabel?: string; autofocus?: boolean }>(), { mode: "login", phone: "", autofocus: false });
const emit = defineEmits<{ "update:mode": [m: AuthMode]; success: [kind: AuthMode]; busy: [b: boolean] }>();
const tab = ref<AuthMode>(props.mode);
watch(() => props.mode, (m) => { tab.value = m; });
const f = reactive({ phone: props.phone ? normalizePhone(props.phone) : "", password: "", password2: "", remember: true, show: false });
const err = reactive<Record<string, string>>({ phone: "", password: "", password2: "", form: "" });
const s = reactive({ busy: false, goLogin: false, offline: false, cooldown: 0 });
const root = ref<HTMLElement | null>(null);
let timer: ReturnType<typeof setInterval> | undefined;
onBeforeUnmount(() => clearInterval(timer));

function clearErr() { err.phone = err.password = err.password2 = err.form = ""; s.goLogin = false; s.offline = false; }
function switchTo(m: AuthMode) { if (s.busy) return; tab.value = m; emit("update:mode", m); clearErr(); f.password = f.password2 = ""; focus(f.phone.length === 11 ? "password" : "phone"); }
function focus(name: string) { nextTick(() => root.value?.querySelector<HTMLInputElement>(`input[name=${name}]`)?.focus()); }
if (props.autofocus) focus(f.phone.length === 11 ? "password" : "phone");

// 手机号：只留数字，粘贴 +86 138 0013 8000 自动去前缀；输满 11 位跳到密码
function onPhone(e: Event) {
  const el = e.target as HTMLInputElement;
  const v = normalizePhone(el.value);
  const was = f.phone.length;
  f.phone = v; if (el.value !== v) el.value = v;
  if (err.phone) err.phone = "";
  if (v.length === 11 && was < 11) focus("password");
}
function startCooldown(sec: number) {
  clearInterval(timer); s.cooldown = Math.max(1, Math.round(sec));
  timer = setInterval(() => { s.cooldown -= 1; if (s.cooldown <= 0) { clearInterval(timer); s.cooldown = 0; } }, 1000);
}
const cdText = computed(() => { const m = Math.floor(s.cooldown / 60), x = s.cooldown % 60; return m ? `${m}:${String(x).padStart(2, "0")}` : `${x} 秒`; });
const place = (field: ErrField, text: string) => { if (field === "phone" || field === "password" || field === "password2") err[field] = text; else err.form = text; };

// 登录冷却只锁登录；切到注册照常可用
const locked = computed(() => tab.value === "login" && s.cooldown > 0);
async function submit() {
  if (s.busy || locked.value) return;
  clearErr();
  const reg = tab.value === "register";
  if (!isPhone(f.phone)) { err.phone = "请输入 11 位手机号。"; focus("phone"); return; }
  if (!f.password) { err.password = "请输入密码。"; focus("password"); return; }
  if (reg && f.password !== f.password2) { err.password2 = "两次输入的密码不一样。"; focus("password2"); return; }
  s.busy = true; emit("busy", true);
  const r = reg ? await register(f.phone, f.password) : await login(f.phone, f.password, f.remember);
  s.busy = false; emit("busy", false);
  if (r.ok) { f.password = f.password2 = ""; if (reg) toast("注册成功，已登录。", "ok"); emit("success", tab.value); return; }
  if (r.field === "modal") return; // 封号：AuthDialog 弹 S10-02
  if (r.field === "toast") { toast(r.text, "error"); return; }
  place(r.field, r.text);
  s.offline = !!r.offline;
  if (r.clearPassword) { f.password = ""; focus("password"); }
  if (r.field === "phone") focus("phone");
  if (r.field === "password") focus("password");
  if (r.cooldown) startCooldown(r.cooldown);
  if (r.goLogin) s.goLogin = true;
}
function goLogin() { switchTo("login"); }
const submitText = computed(() => {
  if (tab.value === "register") return s.busy ? "正在注册…" : "注册并登录";
  if (s.busy) return "正在登录…";
  if (s.cooldown) return `${cdText.value}后再试`;
  return props.loginLabel || "登录";
});
const legacyNote = computed(() => tab.value === "register" && authState.legacy.has && !authState.legacy.bound && !authState.legacy.retired);
</script>

<template>
  <form ref="root" class="auth-tabs" :class="{ compact }" novalidate @submit.prevent="submit">
    <div class="auth-tablist" role="tablist" aria-label="登录或注册">
      <button type="button" role="tab" :aria-selected="tab === 'login'" :class="{ on: tab === 'login' }" :disabled="s.busy" @click="switchTo('login')">登录</button>
      <button type="button" role="tab" :aria-selected="tab === 'register'" :class="{ on: tab === 'register' }" :disabled="s.busy" @click="switchTo('register')">注册</button>
    </div>
    <p v-if="err.form" class="auth-form-err" :class="{ off: s.offline }" role="alert">
      <Icon :name="s.offline ? 'offline' : 'info'" size="sm" /><span class="grow">{{ err.form }}</span>
      <button v-if="s.goLogin" class="btn sm" type="button" @click="goLogin">去登录</button>
    </p>
    <fieldset class="auth-fields" :disabled="s.busy">
      <label class="auth-f">
        <span class="auth-l">手机号</span>
        <span class="input" :class="{ bad: err.phone }"><input name="phone" :value="f.phone" type="tel" inputmode="numeric" autocomplete="username" placeholder="11 位手机号" maxlength="20" aria-label="手机号" @input="onPhone" /></span>
        <span v-if="err.phone" class="auth-err" role="alert"><Icon name="info" size="xs" />{{ err.phone }}</span>
      </label>
      <label class="auth-f">
        <span class="auth-l">密码</span>
        <span class="input" :class="{ bad: err.password }">
          <input v-model="f.password" name="password" :type="f.show ? 'text' : 'password'" :autocomplete="tab === 'register' ? 'new-password' : 'current-password'" :placeholder="tab === 'register' ? '设置密码（至少 8 位，不能全是数字）' : '输入密码'" aria-label="密码" @input="err.password = ''" />
          <button class="btn ghost sm icon auth-eye" type="button" :aria-label="f.show ? '隐藏密码' : '显示密码'" :title="f.show ? '隐藏密码' : '显示密码'" @click="f.show = !f.show"><Icon :name="f.show ? 'eye-off' : 'eye'" size="sm" /></button>
        </span>
        <span v-if="err.password" class="auth-err" role="alert"><Icon name="info" size="xs" />{{ err.password }}</span>
        <span v-else-if="tab === 'register'" class="auth-hint">密码 8 位以上，不能全是数字，也不能包含手机号。</span>
      </label>
      <label v-if="tab === 'register'" class="auth-f">
        <span class="auth-l">确认密码</span>
        <span class="input" :class="{ bad: err.password2 }"><input v-model="f.password2" name="password2" :type="f.show ? 'text' : 'password'" autocomplete="new-password" placeholder="再输入一次密码" aria-label="确认密码" @input="err.password2 = ''" /></span>
        <span v-if="err.password2" class="auth-err" role="alert"><Icon name="info" size="xs" />{{ err.password2 }}</span>
      </label>
      <div v-if="tab === 'login'" class="auth-row">
        <label class="auth-check" title="不记住的话，关掉应用就要重新登录。"><input v-model="f.remember" type="checkbox" />记住登录（30 天内不用重新登录）</label>
        <button class="acct-link auth-forgot" type="button" @click="openForgot">忘记密码？</button>
      </div>
    </fieldset>
    <button class="btn primary lg auth-submit" type="submit" :disabled="s.busy || locked">{{ submitText }}</button>
    <p v-if="tab === 'register'" class="auth-note">注册不需要验证码。请用常用手机号注册，忘记密码时可提供该号码给人工客服。<br />{{ SUPPORT_CONTACT }}</p>
    <p v-if="legacyNote" class="auth-note">注册成功后可以把原来的访问码绑定到这个账号，过渡期内额度不变。</p>
    <p v-if="tab === 'login'" class="auth-note">手机号只用作账号名，我们不会给你发短信。</p>
  </form>
</template>
