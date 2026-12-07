<script setup lang="ts">
// 全局「填访问码」弹窗：AI 引导、设置页「AI 助手」都从这里填。保存后用题库目录校验，再刷新 AI 状态。
import { reactive } from "vue";
import Modal from "./ui/Modal.vue";
import Icon from "./ui/Icon.vue";
import { aiState, refreshAi } from "@/lib/ai";
import { loadLibrary } from "@/lib/library";
import { toast } from "@/lib/overlay";

const bridge = window.trainer?.bank;
const s = reactive({ code: "", show: false, busy: false, err: "" });
function close() { aiState.codeDialog = false; s.code = ""; s.err = ""; }
async function save() {
  const code = s.code.trim();
  if (!code) { s.err = "请输入访问码"; return; }
  if (!bridge) { s.err = "当前环境不能保存访问码（需要在应用里打开）"; return; }
  s.busy = true; s.err = "";
  try {
    const prev = (await bridge.getConfig()).accessCode;
    await bridge.setConfig({ accessCode: code });
    const r = await bridge.catalog();
    const bad = !r.ok && ((r as any).code === "ACCESS_CODE_INVALID" || /403/.test(r.error || ""));
    if (bad || (r.ok && !(r.packs || []).some((p) => p.access === "code" && !p.locked))) {
      await bridge.setConfig({ accessCode: prev || "" });
      s.err = "访问码不正确，请核对后再试（注意大小写和连字符）。"; return;
    }
    if (!r.ok && /429/.test(r.error || "")) { await bridge.setConfig({ accessCode: prev || "" }); s.err = "尝试次数太多，请过几分钟再试。"; return; }
    await refreshAi();
    loadLibrary(true);
    toast(aiState.status === "ready" ? "访问码有效，AI 助手已启用" : r.ok ? "访问码已保存" : "访问码已保存，暂时连不上服务，联网后自动启用 AI", aiState.status === "ready" ? "ok" : "info");
    close();
  } catch (e: any) { s.err = `没有保存成功：${e?.message || e}`; }
  finally { s.busy = false; }
}
</script>
<template>
  <Modal v-if="aiState.codeDialog" title="填访问码，启用 AI 助手" subtitle="访问码同时解锁全部题库和内置 AI：讲题、改作文、口语评分与陪练、学习教练。" :width="460" :closable="!s.busy" @close="close">
    <form class="acm" @submit.prevent="save">
      <div class="input" :class="{ bad: s.err }"><Icon name="key" size="sm" /><input v-model="s.code" :type="s.show ? 'text' : 'password'" class="mono" spellcheck="false" autocomplete="off" placeholder="例如 XXXX-XXXX" autofocus /><button class="btn ghost sm" type="button" @click="s.show = !s.show"><Icon :name="s.show ? 'eye-off' : 'eye'" size="sm" />{{ s.show ? "隐藏" : "显示" }}</button></div>
      <p v-if="s.err" class="acm-err"><Icon name="info" size="sm" />{{ s.err }}</p>
      <p class="acm-note">没有访问码也能离线练习已装的题目；AI 功能需要访问码。</p>
    </form>
    <template #footer>
      <button class="btn" @click="close">取消</button>
      <button class="btn primary" :disabled="s.busy || !s.code.trim()" @click="save">{{ s.busy ? "验证中…" : "保存并启用" }}</button>
    </template>
  </Modal>
</template>
<style>
.acm { display: flex; flex-direction: column; gap: 10px; padding-bottom: 4px; }
.acm .input { height: 40px; }
.acm .input.bad { border-color: var(--c-wrong); }
.acm-err { display: flex; align-items: center; gap: 6px; color: var(--c-wrong-text); font-size: var(--fs-12); }
.acm-note { font-size: var(--fs-12); color: var(--c-text-3); line-height: 1.6; }
</style>
