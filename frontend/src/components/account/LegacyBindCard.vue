<script setup lang="ts">
// 旧访问码迁移提示（S0-07、S9、B-01～B-03）：设置页内嵌 + AI 状态行的 banner 两用
import { computed } from "vue";
import Icon from "../ui/Icon.vue";
import { authState, openAuth, openBind } from "@/lib/auth";
import { daysLeft } from "@/lib/quota";
const props = defineProps<{ offline?: boolean }>();
const signed = computed(() => authState.status === "signedIn" || authState.status === "offline");
const until = computed(() => daysLeft(authState.legacy.until));
const v = computed(() => {
  const L = authState.legacy;
  if (!L.has || L.bound) return null;
  if (props.offline || authState.status === "offline") return { tone: "warn", text: "离线中，暂时无法确认访问码有效期。", act: "" };
  if (L.retired) return { tone: "bad", text: "旧访问码已停用，请登录后继续使用 AI。", act: signed.value ? "" : "login" };
  if (signed.value) return { tone: "warn", text: "你还有一个旧访问码。可以把它绑定到这个账号，过渡期内额度和以前一样。", act: "bind" };
  return { tone: "warn", text: until.value != null ? `访问码过渡期还剩 ${until.value} 天。登录后可以把访问码绑定到账号，额度不变。` : "访问码过渡期即将结束。登录后可以把访问码绑定到账号，额度不变。", act: "login" };
});
</script>
<template>
  <div v-if="v" class="acct-banner" :class="v.tone" role="status">
    <Icon :name="v.tone === 'bad' ? 'info' : 'key'" size="sm" />
    <span class="grow">{{ v.text }}</span>
    <button v-if="v.act === 'bind'" class="btn sm" @click="openBind">绑定旧访问码</button>
    <button v-else-if="v.act === 'login'" class="btn sm" @click="openAuth('login')">{{ authState.legacy.retired ? "登录" : "去登录" }}</button>
  </div>
</template>
