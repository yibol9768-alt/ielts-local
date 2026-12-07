<script setup lang="ts">
// 设置 → AI 接口：多套 OpenAI 兼容配置（第一条为默认）、测试连接、调用日志
import { onMounted, reactive, ref } from "vue";
import Icon from "./ui/Icon.vue";
import Modal from "./ui/Modal.vue";
import { ai, aiState, refreshAi, usageText, type AiConfig } from "@/lib/ai";
import { confirmDialog, toast } from "@/lib/overlay";
import { dateTime } from "@/lib/format";

const blank = (): Partial<AiConfig> & { apiKey: string } => ({ name: "", baseUrl: "", model: "", apiKey: "", visionModel: "", transcriptionModel: "", transcriptionUrl: "" });
const form = reactive({ open: false, id: "" as string, data: blank(), adv: false, saving: false, showKey: false });
const tests = reactive<Record<string, { busy?: boolean; ok?: boolean; text?: string }>>({});
const logs = ref<Awaited<ReturnType<typeof ai.logs>>["logs"]>([]);
const logOpen = ref(false);
onMounted(async () => { await refreshAi(); loadLogs(); });
async function loadLogs() { try { logs.value = (await ai.logs()).logs || []; } catch { logs.value = []; } }
function edit(c?: AiConfig) {
  form.id = c?.id || ""; form.data = c ? { ...blank(), ...c, apiKey: c.apiKey || "" } : blank(); form.open = true; form.adv = !!(c?.visionModel || c?.transcriptionModel || c?.transcriptionUrl); form.showKey = false;
  if (!c && !aiState.configs.length) Object.assign(form.data, { name: "我的接口" });
}
async function save() {
  const d = { ...form.data } as Record<string, unknown>;
  for (const k of ["visionModel", "transcriptionModel", "transcriptionUrl"]) if (!d[k]) delete d[k];
  if (!d.name || !d.baseUrl || !d.model) { toast("名称、Base URL、模型都要填", "error"); return; }
  form.saving = true;
  try {
    const c = form.id ? await ai.update(form.id, d) : await ai.create(d);
    form.data.apiKey = ""; form.open = false;
    await refreshAi(); toast("已保存，密钥加密存在系统钥匙串", "ok");
    test(c.id);
  } catch (e: any) { toast(e.code === "AI_KEY_STORAGE_UNAVAILABLE" ? "系统钥匙串不可用，请先解锁后再保存密钥" : e.message, "error", { ms: 7000 }); }
  finally { form.saving = false; }
}
async function test(id: string) {
  tests[id] = { busy: true };
  const t0 = performance.now();
  try { const r = await ai.test(id); tests[id] = { ok: true, text: `连接正常 · ${r.model} · ${Math.round(performance.now() - t0)} ms${r.usage ? " · " + usageText(r.usage) : ""}` }; }
  catch (e: any) { tests[id] = { ok: false, text: e.message }; }
  loadLogs();
}
async function del(c: AiConfig) {
  if (!(await confirmDialog({ title: `删除「${c.name}」？`, body: "已保存的对话会保留。", ok: "删除", danger: true }))) return;
  try { await ai.remove(c.id); await refreshAi(); } catch (e: any) { toast(e.message, "error"); }
}
async function clearLogs() { await ai.clearLogs().catch(() => null); loadLogs(); toast("调用日志已清除", "ok"); }
</script>

<template>
  <div class="ai-set">
    <div v-for="(c, i) in aiState.configs" :key="c.id" class="ai-conf">
      <div class="pack-ic"><Icon name="chat" /></div>
      <div class="grow">
        <div class="row gap-2"><b>{{ c.name }}</b><span v-if="i === 0" class="tag primary">默认</span></div>
        <div class="meta mono ellipsis">{{ c.model }} · {{ c.baseUrl }} · 密钥 {{ c.apiKey || "未填" }}</div>
        <div v-if="tests[c.id]?.text" class="ai-test" :class="{ bad: tests[c.id].ok === false }"><Icon :name="tests[c.id].ok ? 'check' : 'info'" size="xs" />{{ tests[c.id].text }}</div>
      </div>
      <button class="btn sm" :disabled="tests[c.id]?.busy" @click="test(c.id)">{{ tests[c.id]?.busy ? "测试中…" : "测试连接" }}</button>
      <button class="btn ghost sm icon" title="编辑" @click="edit(c)"><Icon name="pen" size="sm" /></button>
      <button class="btn ghost sm icon" title="删除" @click="del(c)"><Icon name="trash" size="sm" /></button>
    </div>
    <div class="ai-add-row">
      <button class="btn sm" @click="edit()"><Icon name="plus" size="sm" />{{ aiState.configs.length ? "再添加一套" : "添加 AI 接口" }}</button>
      <span class="muted">{{ aiState.configs.length ? "第一套为默认；讲题、改卷、口语都用它。" : "不填也能完全离线练习；填了之后可以讲题、改作文、口语陪练。" }}</span>
    </div>
    <div class="ai-log-row">
      <span>调用日志</span><span class="muted">本地 {{ logs.length }} 条 · 不含密钥与内容</span><span class="grow" />
      <button class="btn sm" @click="logOpen = true">查看</button><button class="btn sm" :disabled="!logs.length" @click="clearLogs">清除</button>
    </div>

    <Modal v-if="form.open" :title="form.id ? '编辑 AI 接口' : '添加 AI 接口'" subtitle="OpenAI 兼容接口。密钥只交给主进程加密保存，页面里看不到明文。" :width="540" @close="form.open = false">
      <div class="form ai-form2">
        <label class="f"><span>名称</span><div class="input"><input v-model="form.data.name" placeholder="例如：DeepSeek" /></div></label>
        <label class="f"><span>Base URL</span><div class="input"><input v-model="form.data.baseUrl" class="mono" spellcheck="false" placeholder="https://api.example.com/v1" /></div></label>
        <label class="f"><span>API Key</span><div class="input"><input v-model="form.data.apiKey" :type="form.showKey ? 'text' : 'password'" class="mono" spellcheck="false" :placeholder="form.id ? '不改就留着掩码' : '本机模型可不填'" /><button type="button" class="btn ghost sm icon" @click="form.showKey = !form.showKey"><Icon :name="form.showKey ? 'eye-off' : 'eye'" size="sm" /></button></div></label>
        <label class="f"><span>对话模型</span><div class="input"><input v-model="form.data.model" class="mono" spellcheck="false" placeholder="模型名" /></div></label>
        <button class="adv-toggle" type="button" @click="form.adv = !form.adv"><Icon :name="form.adv ? 'chev-d' : 'chev-r'" size="sm" />可选：图片识别与语音转写</button>
        <template v-if="form.adv">
          <label class="f"><span>视觉模型</span><div class="input"><input v-model="form.data.visionModel" class="mono" placeholder="识别手写稿；默认同对话模型" /></div></label>
          <label class="f"><span>转写模型</span><div class="input"><input v-model="form.data.transcriptionModel" class="mono" placeholder="默认 whisper-1" /></div></label>
          <label class="f"><span>转写地址</span><div class="input"><input v-model="form.data.transcriptionUrl" class="mono" placeholder="默认 Base URL/audio/transcriptions" /></div></label>
        </template>
      </div>
      <template #footer>
        <button class="btn" @click="form.open = false">取消</button>
        <button class="btn primary" :disabled="form.saving" @click="save">{{ form.saving ? "保存中…" : "保存并测试" }}</button>
      </template>
    </Modal>
    <Modal v-if="logOpen" title="AI 调用日志" subtitle="只记录时间、类型、耗时和用量" :width="620" @close="logOpen = false">
      <div class="logs">
        <div v-for="(l, i) in logs" :key="i" class="log-row"><span class="num">{{ dateTime(l.at) }}</span><span>{{ l.operation }}</span><span :class="l.status === 'ok' ? 'ok-c' : 'bad-c'">{{ l.status }}</span><span class="num muted">{{ (l.elapsedMs / 1000).toFixed(1) }} s</span><span class="muted">{{ usageText(l.usage) }}</span></div>
        <p v-if="!logs.length" class="muted">还没有调用记录。</p>
      </div>
    </Modal>
  </div>
</template>

<style>
.ai-conf { display: grid; grid-template-columns: 36px 1fr auto auto auto; gap: 10px; align-items: center; padding: 12px 18px; border-bottom: 1px solid var(--c-divider); }
.ai-conf .pack-ic { width: 36px; height: 36px; border-radius: 10px; }
.ai-conf b { font-size: var(--fs-13); font-weight: 600; }
.ai-conf .meta { font-size: var(--fs-11); color: var(--c-text-3); max-width: 300px; }
.ai-test { display: flex; gap: 5px; align-items: center; font-size: var(--fs-11); color: var(--c-correct-text); margin-top: 3px; }
.ai-test.bad { color: var(--c-wrong-text); }
.ai-add-row, .ai-log-row { display: flex; gap: 10px; align-items: center; padding: 12px 18px; font-size: var(--fs-12); }
.ai-log-row { border-top: 1px solid var(--c-divider); font-size: var(--fs-13); }
.ai-log-row .muted { font-size: var(--fs-12); }
.ai-form2 { padding: 0; }
.ai-form2 .adv-toggle { margin: 8px 0 2px -6px; }
.logs { max-height: 50vh; overflow: auto; font-size: var(--fs-12); }
.log-row { display: grid; grid-template-columns: 90px 1fr 50px 60px 1.2fr; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--c-divider); }
.ok-c { color: var(--c-correct-text); } .bad-c { color: var(--c-wrong-text); }
</style>
