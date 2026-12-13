<script setup lang="ts">
// 通用 AI 对话区（问 AI 讲题、整卷总结、单词助记/辨析）：流式输出、按 scope 续聊、停止、用量
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "./ui/Icon.vue";
import AiGate from "./AiGate.vue";
import { ai, aiErrorText, aiState, md, refreshAi, stream, type Usage } from "@/lib/ai";
import { IS_WEB } from "@/web/session";

interface Action { label: string; path: string; body: Record<string, unknown>; prompt?: string }
const props = defineProps<{ scope: string; context?: string; actions?: Action[]; placeholder?: string; compact?: boolean; autoAction?: Action | null }>();
const emit = defineEmits<{ sentence: [si: number]; meta: [m: any] }>();
const s = reactive({ convId: "" as string, msgs: [] as { role: string; content: string; usage?: Usage | null; error?: string }[], busy: false, input: "", loaded: false });
let ctl: AbortController | null = null;
const box = ref<HTMLElement | null>(null);
const scrollDown = () => nextTick(() => {
  const el = box.value;
  if (!el) return;
  if (typeof el.scrollTo === "function") el.scrollTo({ top: el.scrollHeight });
  else el.scrollTop = el.scrollHeight;
});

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
function renderMd(src: string) {
  return md(src)
    .replace(/<a class="sent-link"/g, '<a class="sent-link" role="button" tabindex="0"')
    .replace(/<table class="md-t"/g, '<table class="md-t" tabindex="0" aria-label="对比表格，可左右滚动"');
}
function onClick(e: MouseEvent) { const a = (e.target as HTMLElement).closest(".sent-link") as HTMLElement | null; if (a) emit("sentence", Number(a.dataset.si)); }
function onMsgKey(e: KeyboardEvent) {
  if (e.key !== "Enter" && e.key !== " ") return;
  const a = (e.target as HTMLElement | null)?.closest(".sent-link") as HTMLElement | null;
  if (!a) return;
  e.preventDefault();
  emit("sentence", Number(a.dataset.si));
}
function key(e: KeyboardEvent) {
  if (e.key === "Escape" && s.busy) { e.preventDefault(); ctl?.abort(); return; }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); }
}
defineExpose({ run, load });
</script>

<template>
  <div class="aichat" :class="{ compact }">
    <AiGate v-if="aiState.checked && !aiState.configured" />
    <template v-else>
      <div ref="box" class="chat-msgs selectable" role="log" aria-live="polite" aria-relevant="additions text" @click="onClick" @keydown="onMsgKey">
        <div v-if="s.loaded && !s.msgs.length" class="chat-hint">
          <p>{{ placeholder || "可以直接提问，或点下面的按钮。" }}</p>
        </div>
        <template v-for="(m, i) in s.msgs" :key="i">
          <div v-if="m.role === 'user'" class="msg me">{{ m.content }}</div>
          <div v-else class="msg ai">
            <div v-if="m.content" class="md" v-html="renderMd(m.content)" />
            <div v-else-if="!m.error" class="aichat-typing" role="status" aria-label="AI 正在回复"><i /><i /><i /></div>
            <p v-if="m.error" class="err" role="alert"><Icon name="info" size="sm" /><span>{{ m.error }}</span><button v-if="i === s.msgs.length - 1 && m.error !== '已停止'" type="button" class="btn ghost sm" @click="retry">重试</button></p>
          </div>
        </template>
      </div>
      <div v-if="actions?.length" class="sugg"><button v-for="a in actions" :key="a.label" type="button" :disabled="s.busy" @click="run(a)">{{ a.label }}</button></div>
      <div class="composer">
        <textarea v-model="s.input" rows="2" aria-label="向 AI 提问" :placeholder="s.convId ? '继续追问，回车发送，Shift+回车换行' : '提个问题，回车发送'" @keydown="key" />
        <div class="row"><span class="fine muted">AI 内容仅供参考 · {{ IS_WEB ? "对话记录已关联当前账号" : "对话记录保存在本机" }}</span>
          <button v-if="s.busy" type="button" class="send stop" title="停止（Esc）" aria-label="停止生成" @click="ctl?.abort()"><Icon name="stop" size="sm" /></button>
          <button v-else type="button" class="send" :disabled="!s.input.trim()" title="发送" aria-label="发送消息" @click="send"><Icon name="send" size="sm" /></button></div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.aichat { flex: 1; min-height: 0; display: flex; flex-direction: column; }
/* 用 :where() 保持 0 优先级，不覆盖 review.css 的 .ai-panel :is(.chat-msgs, .ac-msgs) 顶边距与遮罩 */
:where(.chat-msgs) { flex: 1; overflow: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; }
.chat-hint { color: var(--c-text-2); font-size: var(--fs-13); line-height: 1.7; text-align: center; padding: 28px 24px 12px; max-width: 34em; margin: auto auto 0; }
.aichat.compact .chat-hint { padding: 18px 16px 8px; }
.msg.me { align-self: flex-end; max-width: 86%; background: var(--c-surface-3); color: var(--c-text); border-radius: 18px 18px 6px 18px; padding: 9px 14px; font-size: var(--fs-13); line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.ai { font-family: var(--font-read); font-size: calc(15.5px * var(--text-scale)); line-height: 1.75; color: var(--c-text); min-width: 0; overflow-wrap: anywhere; }
.msg.ai .md :deep(p) { margin: 0 0 8px; }
.msg.ai .md :deep(p:last-child) { margin-bottom: 0; }
.msg.ai .md :deep(ol), .msg.ai .md :deep(ul) { margin: 0 0 8px; padding-left: 22px; }
.msg.ai .md :deep(li) { margin: 2px 0; }
.msg.ai .md :deep(h4) { font-family: var(--font-ui); font-size: var(--fs-13); font-weight: 600; margin: 10px 0 4px; }
.msg.ai .md :deep(code) { font-family: var(--font-mono); font-size: 12.5px; background: var(--c-surface-3); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; }
.msg.ai .md :deep(b) { font-weight: 600; }
.msg.ai .md :deep(.md-t) { display: block; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain; touch-action: pan-x pan-y; scrollbar-width: thin; border-collapse: collapse; margin: 6px 0 10px; font-family: var(--font-ui); font-size: calc(12.5px * var(--text-scale)); line-height: 1.5; }
.msg.ai .md :deep(.md-t:focus-visible) { outline: 2px solid var(--c-primary); outline-offset: 2px; border-radius: 4px; }
.msg.ai .md :deep(.md-t)::-webkit-scrollbar-thumb { background-color: var(--n-300); }
.msg.ai .md :deep(.md-t th), .msg.ai .md :deep(.md-t td) { border: 1px solid var(--c-border); padding: 5px 8px; text-align: left; vertical-align: top; }
.msg.ai .md :deep(.md-t th) { background: var(--c-surface-3); font-weight: 600; white-space: nowrap; overflow-wrap: normal; min-width: 6em; }
.msg.ai .md :deep(.md-t td) { min-width: 8em; max-width: 18em; overflow-wrap: anywhere; word-break: normal; }
.msg.ai .md :deep(.sent-link) { color: var(--c-primary-text); background: var(--c-primary-soft); border-radius: 5px; padding: 0 4px; cursor: pointer; font-family: var(--font-ui); font-size: 13px; }
.msg.ai .md :deep(.sent-link:focus-visible) { outline: 2px solid var(--c-primary); outline-offset: 2px; }
.msg-meta { font-family: var(--font-ui); font-size: var(--fs-11); color: var(--c-text-3); margin-top: 2px; }
.msg .err { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-family: var(--font-ui); font-size: var(--fs-12); line-height: 1.55; color: var(--c-wrong-text); }
.aichat-typing { display: flex; gap: 5px; padding: 8px 0; }
.aichat-typing i { width: 7px; height: 7px; border-radius: 50%; background: var(--c-text-4); animation: aichat-typing 1.2s infinite; }
.aichat-typing i:nth-child(2) { animation-delay: .15s; } .aichat-typing i:nth-child(3) { animation-delay: .3s; }
@keyframes aichat-typing { 30% { transform: translateY(-4px); background: var(--c-primary); } }
.sugg { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 16px 10px; }
.sugg button { min-height: 30px; height: auto; font-size: var(--fs-12); line-height: 1.4; padding: 4px 12px; border-radius: var(--r-full); border: 1px solid var(--c-border); background: var(--c-surface); color: var(--c-text-2); text-align: left; transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease); }
.sugg button:hover { border-color: var(--n-300); color: var(--c-text); background: var(--n-0); }
.sugg button:disabled { opacity: .5; }
.composer { margin: 0 16px 16px; border: 1px solid var(--c-border-strong); border-radius: 20px; background: var(--n-0); padding: 10px 10px 8px 16px; box-shadow: 0 2px 10px rgba(60,45,30,.06); transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease); }
.aichat.compact .composer { margin: 0 12px 12px; }
.aichat.compact .sugg { padding: 0 12px 8px; }
.composer:focus-within { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); }
.composer textarea::placeholder { color: var(--c-text-3); opacity: .85; }
.composer textarea { width: 100%; border: 0; background: transparent; resize: none; outline: none; font-size: var(--fs-13); line-height: 1.6; user-select: text; }
.composer .row { justify-content: space-between; gap: 8px; }
.fine { font-size: var(--fs-11); color: var(--c-text-3); min-width: 0; }
.send { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; background: var(--c-primary-fill); color: var(--c-on-primary); border: 0; opacity: 1; flex: none; transition: background var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease); }
.send:hover { background: var(--c-primary-fill-hover); }
.send:disabled { opacity: 1; background: var(--c-surface-3); color: var(--c-text-3); }
.send.stop { background: var(--c-text); color: var(--c-bg); }
@media (max-width: 720px) {
  :where(.chat-msgs) { padding: 12px; gap: 12px; }
  .msg.me { max-width: 92%; }
  .sugg { padding: 0 12px 8px; }
  .sugg button { min-height: 40px; padding: 8px 12px; }
  .composer { margin: 0 12px 12px; padding: 10px 10px 8px 12px; border-radius: 16px; }
  .send { width: 36px; height: 36px; position: relative; }
  .send::before { content: ""; position: absolute; inset: -4px; }
}
</style>
