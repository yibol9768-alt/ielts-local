<script setup lang="ts">
// 绑定旧访问码（S9-01～S9-11）：把 0.2.x 的访问码并入当前账号，额度改按账号计算。
import { reactive } from "vue";
import Modal from "../ui/Modal.vue";
import Icon from "../ui/Icon.vue";
import { authState, bindLegacy } from "@/lib/auth";
import { refreshAi } from "@/lib/ai";
import { toast } from "@/lib/overlay";
// 本机保存过旧码（legacy.has）：默认一键绑定，主进程直接用保存的码；手输作为后备
const s = reactive({ code: "", show: false, busy: false, err: "", done: false, manual: !authState.legacy.has });
function close() { if (!s.busy) authState.bind = false; }
async function save() {
  if (s.manual && !s.code.trim()) { s.err = "请输入访问码。"; return; }
  s.busy = true; s.err = "";
  const r = await bindLegacy(s.manual ? s.code : "");
  s.busy = false;
  if (r.ok) { toast("旧访问码已绑定，以后用账号登录就行。", "ok"); s.done = true; s.code = ""; refreshAi(); return; }
  if (r.field === "toast") { toast(r.text, "error"); return; }
  // 保存的旧码不可用或不存在：转手输
  if (!s.manual && r.code !== "ACCESS_CODE_RETIRED") { s.manual = true; s.err = r.code === "BAD_ACCESS_CODE" ? "本机保存的访问码没能绑定，请手动输入。" : r.text; return; }
  s.err = r.text;
}
</script>
<template>
  <Modal title="绑定旧访问码" subtitle="绑定后，这台电脑的访问码并入当前账号，AI 额度按账号计算（每天写作 5 篇、对话 50 条、口语 20 次、看图 10 次）。" :width="460" :closable="!s.busy" @close="close">
    <div v-if="s.done" class="acct-copy"><p><Icon name="check" size="sm" /> 以后换电脑或重装，登录账号就能继续用 AI，不用再找访问码。</p></div>
    <div v-else-if="!s.manual" class="acct-copy bind-auto">
      <p><Icon name="key" size="sm" /> 这台电脑上保存着旧访问码，点「一键绑定」即可，不用再输入。</p>
      <p v-if="s.err" class="auth-err" role="alert"><Icon name="info" size="xs" />{{ s.err }}</p>
      <button class="btn ghost sm" type="button" :disabled="s.busy" @click="s.manual = true; s.err = ''">改为手动输入访问码</button>
    </div>
    <form v-else class="bind-dlg auth-fields" novalidate @submit.prevent="save">
      <label class="auth-f">
        <span class="input" :class="{ bad: s.err }"><Icon name="key" size="sm" /><input v-model="s.code" :type="s.show ? 'text' : 'password'" class="mono" spellcheck="false" autocomplete="off" placeholder="输入访问码，例如 XXXX-XXXX" aria-label="访问码" @input="s.err = ''" /><button class="btn ghost sm icon" type="button" :aria-label="s.show ? '隐藏访问码' : '显示访问码'" @click="s.show = !s.show"><Icon :name="s.show ? 'eye-off' : 'eye'" size="sm" /></button></span>
        <span v-if="s.err" class="auth-err" role="alert"><Icon name="info" size="xs" />{{ s.err }}</span>
      </label>
    </form>
    <template #footer>
      <template v-if="s.done"><button class="btn primary" @click="close">知道了</button></template>
      <template v-else>
        <button class="btn" :disabled="s.busy" @click="close">取消</button>
        <button v-if="s.manual" class="btn primary" :disabled="s.busy || !s.code.trim()" @click="save">{{ s.busy ? "正在绑定…" : "绑定" }}</button>
        <button v-else class="btn primary" :disabled="s.busy" @click="save">{{ s.busy ? "正在绑定…" : "一键绑定" }}</button>
      </template>
    </template>
  </Modal>
</template>
