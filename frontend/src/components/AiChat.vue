<script setup lang="ts">
// 通用 AI 对话区（问 AI 讲题、整卷总结、单词助记/辨析）：流式输出、按 scope 续聊、停止、用量
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "./ui/Icon.vue";
import AiGate from "./AiGate.vue";
import { ai, aiErrorText, aiState, md, refreshAi, stream, usageText, type Usage } from "@/lib/ai";

interface Action { label: string; path: string; body: Record<string, unknown>; prompt?: string }
const props = defineProps<{ scope: string; context?: string; actions?: Action[]; placeholder?: string; compact?: boolean; autoAction?: Action | null }>();
const emit = defineEmits<{ sentence: [si: number]; meta: [m: any] }>();
const s = reactive({ convId: "" as string, msgs: [] as { role: string; content: string; usage?: Usage | null; error?: string }[], busy: false, input: "", loaded: false });
let ctl: AbortController | null = null;
const box = ref<HTMLElement | null>(null);
const scrollDown = () => nextTick(() => box.value?.scrollTo({ top: box.value.scrollHeight }));

async function load() {
  ctl?.abort(); s.convId = ""; s.msgs = []; s.loaded = false;
  if (!aiState.checked) await refreshAi();
  if (!aiState.configured) { s.loaded = true; return; }
  try {
    const r = await ai.conversations(props.scope);
    const c = r.conversations?.[0];
    if (c) { const full = await ai.conversation(c.id); s.convId = c.id; s.msgs = full.messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.role === "user" && (m.content.length > 300 || /^\s*[{\[]|"questionId"|根据以下/.test(m.content)) ? "（附带的题目与作答资料）" : m.content })); }
  } catch { /* 没有历史 */ }
  s.loaded = true; scrollDown();
  if (!s.msgs.length && props.autoAction) run(props.autoAction);
}
onMounted(load);
watch(() => props.scope, load);
watch(() => aiState.configured, (v) => { if (v && !s.msgs.length) load(); });
onBeforeUnmount(() => ctl?.abort());

let last: [string, Record<string, unknown>, string] | null = null;
function retry() { if (!last || s.busy) return; s.msgs.splice(-2, 2); go(...last); }
async function go(path: string, body: Record<string, unknown>, userText: string) {
  if (s.busy) return;
  last = [path, body, userText];
  s.msgs.push({ role: "user", content: userText });
  const msg = reactive({ role: "assistant", content: "", usage: null as Usage | null, error: "" });
  s.msgs.push(msg); s.busy = true; scrollDown();
  ctl = new AbortController();
  try {
    const r = await stream(path, { ...body, ...(s.convId ? { conversationId: s.convId } : {}) }, {
      signal: ctl.signal,
      onMeta: (m) => { if (m?.conversationId) s.convId = m.conversationId; emit("meta", m); },
      onDelta: (t) => { msg.content += t; if (box.value && box.value.scrollHeight - box.value.scrollTop - box.value.clientHeight < 80) scrollDown(); }
    });
    msg.usage = r.done?.usage || null;
    if (r.done?.conversationId) s.convId = r.done.conversationId;
  } catch (e: any) {
    msg.error = aiErrorText(e);
  } finally { s.busy = false; ctl = null; scrollDown(); }
}
function run(a: Action) { go(a.path, a.body, a.prompt || a.label); }
function send() {
  const t = s.input.trim(); if (!t || s.busy) return; s.input = "";
  go("/chat", s.convId ? { messages: [{ role: "user", content: t }] } : { messages: [{ role: "user", content: t }], scope: props.scope, ...(props.context ? { system: props.context } : {}) }, t);
}
function onClick(e: MouseEvent) { const a = (e.target as HTMLElement).closest(".sent-link") as HTMLElement | null; if (a) emit("sentence", Number(a.dataset.si)); }
function key(e: KeyboardEvent) { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }
defineExpose({ run, load });
</script>

<template>
  <div class="aichat" :class="{ compact }">
    <AiGate v-if="aiState.checked && !aiState.configured" />
    <template v-else>
      <div ref="box" class="chat-msgs selectable" @click="onClick">
        <div v-if="s.loaded && !s.msgs.length" class="chat-hint">
          <p>{{ placeholder || "可以直接提问，或点下面的按钮。" }}</p>
        </div>
        <template v-for="(m, i) in s.msgs" :key="i">
          <div v-if="m.role === 'user'" class="msg me">{{ m.content }}</div>
          <div v-else class="msg ai">
            <div v-if="m.content" class="md" v-html="md(m.content)" />
            <div v-else-if="!m.error" class="typing"><i /><i /><i /></div>
            <p v-if="m.error" class="err"><Icon name="info" size="sm" />{{ m.error }}<button v-if="i === s.msgs.length - 1 && m.error !== '已停止'" class="btn ghost sm" @click="retry">重试</button></p>
            <div v-if="m.usage" class="msg-meta">{{ usageText(m.usage) }}</div>
          </div>
        </template>
      </div>
      <div v-if="actions?.length" class="sugg"><button v-for="a in actions" :key="a.label" :disabled="s.busy" @click="run(a)">{{ a.label }}</button></div>
      <div class="composer">
        <textarea v-model="s.input" rows="2" :placeholder="s.convId ? '继续追问，回车发送，Shift+回车换行' : '提个问题，回车发送'" @keydown="key" />
        <div class="row"><span class="fine muted">AI 内容仅供参考 · 对话记录保存在本机</span>
          <button v-if="s.busy" class="send stop" title="停止" @click="ctl?.abort()"><Icon name="stop" size="sm" /></button>
          <button v-else class="send" :disabled="!s.input.trim()" title="发送" @click="send"><Icon name="send" size="sm" /></button></div>
      </div>
    </template>
  </div>
</template>

<style>
.aichat { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.chat-msgs { flex: 1; overflow: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; }
.chat-hint { color: var(--c-text-2); font-size: var(--fs-13); line-height: 1.7; text-align: center; padding: 28px 24px 12px; max-width: 34em; margin: auto auto 0; }
.msg.me { align-self: flex-end; max-width: 86%; background: var(--c-surface-3); color: var(--c-text); border-radius: 18px 18px 6px 18px; padding: 9px 14px; font-size: var(--fs-13); line-height: 1.6; white-space: pre-wrap; }
.msg.ai { font-family: var(--font-read); font-size: 15.5px; line-height: 1.75; color: var(--c-text); }
.msg.ai .md p { margin: 0 0 8px; }
.msg.ai .md ol, .msg.ai .md ul { margin: 0 0 8px; padding-left: 22px; }
.msg.ai .md li { margin: 2px 0; }
.msg.ai .md h4 { font-family: var(--font-ui); font-size: var(--fs-13); font-weight: 600; margin: 10px 0 4px; }
.msg.ai .md code { font-family: var(--font-mono); font-size: 12.5px; background: var(--c-surface-3); padding: 1px 5px; border-radius: 4px; }
.msg.ai .md b { font-weight: 600; }
.msg.ai .md-t { border-collapse: collapse; margin: 6px 0 10px; font-family: var(--font-ui); font-size: 12.5px; line-height: 1.5; }
.msg.ai .md-t th, .msg.ai .md-t td { border: 1px solid var(--c-border); padding: 4px 8px; text-align: left; vertical-align: top; }
.msg.ai .md-t th { background: var(--c-surface-3); font-weight: 600; }
.sent-link { color: var(--c-primary-text); background: var(--c-primary-soft); border-radius: 5px; padding: 0 4px; cursor: pointer; font-family: var(--font-ui); font-size: 13px; }
.msg-meta { font-family: var(--font-ui); font-size: var(--fs-11); color: var(--c-text-3); margin-top: 2px; }
.msg .err { display: flex; gap: 6px; align-items: center; font-family: var(--font-ui); font-size: var(--fs-12); color: var(--c-wrong-text); }
.typing { display: flex; gap: 5px; padding: 8px 0; }
.typing i { width: 7px; height: 7px; border-radius: 50%; background: var(--c-text-4); animation: typing 1.2s infinite; }
.typing i:nth-child(2) { animation-delay: .15s; } .typing i:nth-child(3) { animation-delay: .3s; }
@keyframes typing { 30% { transform: translateY(-4px); background: var(--c-primary); } }
.aichat .sugg { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 16px 10px; }
.aichat .sugg button { height: 30px; font-size: var(--fs-12); padding: 0 12px; border-radius: var(--r-full); border: 1px solid var(--c-border); background: var(--c-surface); color: var(--c-text-2); transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease); }
.aichat .sugg button:hover { border-color: var(--n-300); color: var(--c-text); background: var(--n-0); }
.aichat .sugg button:disabled { opacity: .5; }
.aichat .composer { margin: 0 16px 16px; border: 1px solid var(--c-border-strong); border-radius: 20px; background: var(--n-0); padding: 10px 10px 8px 16px; box-shadow: 0 2px 10px rgba(60,45,30,.06); }
.aichat .composer { transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease); }
.aichat .composer:focus-within { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); }
.aichat .composer textarea::placeholder { color: var(--c-text-4); }
.aichat .composer textarea { width: 100%; border: 0; background: transparent; resize: none; outline: none; font-size: var(--fs-13); line-height: 1.6; user-select: text; }
.aichat .composer .row { justify-content: space-between; }
.aichat .fine { font-size: var(--fs-11); color: var(--c-text-3); }
.aichat .composer .row { gap: 8px; }
.aichat .send { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; background: var(--c-primary-fill); color: var(--c-on-primary); border: 0; opacity: 1; flex: none; transition: background var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease); }
.aichat .send:hover { background: var(--c-primary-fill-hover); }
.aichat .send:disabled { opacity: 1; background: var(--c-surface-3); color: var(--c-text-4); }
.aichat .send.stop { background: var(--c-text); }
.aichat .ai-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 20px 26px; gap: 8px; }
.aichat .ai-empty-ic { width: 46px; height: 46px; border-radius: 15px; background: var(--c-surface-3); color: var(--c-primary); display: grid; place-items: center; }
.aichat .ai-empty h4 { font-size: 18px; font-weight: 500; }
.aichat .ai-empty p { font-family: var(--font-read); font-size: 14.5px; line-height: 1.7; color: var(--c-text-2); margin-bottom: 6px; }
</style>
