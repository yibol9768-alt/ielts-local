<script setup lang="ts">
// 教练聊天：常驻对话，带目标、计划和近 7 天数据；回复里有调整建议时显示「应用调整」→ 预览 → 确认。
// 两种用法：/coach 全屏页（深链用），以及侧栏「问教练」抽屉（drawer=true，不显示顶栏，上下文只保留目标/倒计时/今天进度）。
import { computed, nextTick, onMounted, reactive, ref } from "vue";
import Icon from "@/components/ui/Icon.vue";
import AiGate from "@/components/AiGate.vue";
import CoachBar from "@/components/coach/CoachBar.vue";
import AdjustDialog from "@/components/coach/AdjustDialog.vue";
import { coach, cs, daysBetween, dayKey, examDay, isAiMissing, loadCoach, paceText, type ChatMsg, type Proposal } from "@/lib/coach";
import { aiErrorText, aiState, md, noteAiError, refreshAi } from "@/lib/ai";
import { confirmDialog } from "@/lib/overlay";
import { IS_WEB } from "@/web/session";

const props = defineProps<{ drawer?: boolean }>();

type M = ChatMsg & { error?: string; streaming?: boolean };
const s = reactive({ msgs: [] as M[], input: "", busy: false, loaded: false, adjust: null as Proposal | null, more: false });
const box = ref<HTMLElement | null>(null);
const down = () => nextTick(() => box.value?.scrollTo({ top: box.value.scrollHeight }));
onMounted(async () => {
  await Promise.all([loadCoach(), refreshAi()]);
  // 历史到达前用户可能已经发出新消息（网页版历史要走网络）：接在历史后面，不能被历史覆盖
  // （历史里若已含这条刚发的消息，从那里截断，避免重复）
  try {
    const h = await coach.chat.history(); const first = s.msgs[0];
    const cut = first ? h.findIndex((m, i) => i >= h.length - 2 && m.role === "user" && m.content === first.content) : -1;
    s.msgs = [...(cut >= 0 ? h.slice(0, cut) : h), ...s.msgs];
  } catch { /* 没有历史就从空开始 */ }
  s.loaded = true; down();
});
const ctx = computed(() => {
  const out: string[] = [];
  if (cs.profile) out.push(`目标 ${cs.profile.targetBand.overall.toFixed(1)}`);
  const ex = examDay(cs.profile, cs.plan); if (ex) { const n = daysBetween(dayKey(), ex); if (n >= 0) out.push(cs.profile?.examDate ? `距考试 ${n} 天` : `距计划结束 ${n} 天`); }
  if (cs.today) {
    if (!props.drawer) { out.push(paceText(cs.today.pace)); out.push(`连续打卡 ${cs.today.streak} 天`); }
    const t = cs.today.tasks; if (t.length) out.push(`今天 ${t.filter((x) => x.status === "done").length}/${t.length} 项`);
  }
  return out;
});
const QUICK = ["今天状态不好，怎么安排比较好？", "这周比较忙，帮我减量", "解释一下我现在的计划", "我想加强写作", "我的听力为什么一直上不去？"];
const quick = computed(() => (s.more ? QUICK : QUICK.slice(0, 3)));
let lastText = "";
async function send(text?: string) {
  const t = (text ?? s.input).trim(); if (!t || s.busy) return;
  if (!text) s.input = "";
  lastText = t;
  s.msgs.push({ role: "user", content: t });
  const msg = reactive<M>({ role: "assistant", content: "", streaming: true });
  s.msgs.push(msg); s.busy = true; down();
  try {
    const r = await coach.chat.send(t, (c) => { msg.content += c; if (box.value && box.value.scrollHeight - box.value.scrollTop - box.value.clientHeight < 100) down(); });
    msg.content = r.text || msg.content; msg.proposal = r.proposal;
  } catch (e: any) {
    noteAiError(e);
    msg.error = isAiMissing(e) || e?.code === "NETWORK" ? aiErrorText(e, " AI 教练") : e?.message || "没有回复";
  } finally { msg.streaming = false; s.busy = false; down(); }
}
function retry() { if (s.busy || !lastText) return; s.msgs.splice(-2, 2); send(lastText); }
async function clear() { if (!(await confirmDialog({ title: "清空和教练的对话？", body: "只清空聊天记录，学习计划和练习记录不受影响。", ok: "清空", danger: true }))) return; await coach.chat.clear().catch(() => null); s.msgs = []; }
function key(e: KeyboardEvent) { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }
function applied(m: M) { m.applied = true; }
const showGate = computed(() => aiState.checked && !aiState.configured && aiState.status !== "rate_limited");
</script>

<template>
  <div class="coach" :class="{ 'cc-drawer': drawer }">
    <CoachBar v-if="!drawer" title="问教练"><button v-if="s.msgs.length" class="btn ghost sm" @click="clear"><Icon name="trash" size="sm" />清空对话</button></CoachBar>
    <div class="cc">
      <div v-if="ctx.length" class="cc-ctx"><span class="tag outline"><Icon name="info" size="xs" />教练能看到</span><span v-for="c in ctx" :key="c" class="tag">{{ c }}</span><template v-if="drawer && s.msgs.length"><span class="grow" /><button class="btn ghost sm" title="清空对话" @click="clear"><Icon name="trash" size="sm" /></button></template></div>
      <template v-if="showGate">
        <AiGate feature=" AI 教练"><RouterLink to="/today" class="btn sm">看今天的任务</RouterLink></AiGate>
        <div class="cc-rule"><Icon name="list" size="sm" />学习计划、每日任务、自动打勾和快慢判断都不需要 AI，照常可用；登录后可以和教练聊天、按聊天调整计划。</div>
      </template>
      <template v-else>
        <div ref="box" class="cc-msgs selectable">
          <div v-if="s.loaded && !s.msgs.length" class="cc-welcome">
            <div class="coach-av"><Icon name="chat" /></div>
            <h3>我是你的备考教练</h3>
            <p>{{ cs.plan ? "我知道你的目标、计划和最近 7 天的练习情况。学习上的问题、计划要不要改、今天不想学了，都可以跟我说。" : "先定好目标和计划，我就能根据你的进度给建议。" }}</p>
          </div>
          <template v-for="(m, i) in s.msgs" :key="i">
            <div v-if="m.role === 'user'" class="cc-msg cc-me">{{ m.content }}</div>
            <div v-else class="cc-msg cc-ai">
              <span class="coach-av"><Icon name="chat" /></span>
              <div class="grow" style="min-width: 0">
                <div v-if="m.content" class="md" v-html="md(m.content)" />
                <div v-else-if="!m.error" class="typing"><i /><i /><i /></div>
                <p v-if="m.error" class="cc-err"><Icon name="info" size="sm" />{{ m.error }}<button v-if="i === s.msgs.length - 1" class="btn ghost sm" @click="retry">重试</button></p>
                <div v-if="m.proposal && !m.streaming" class="proposal">
                  <div class="label"><Icon name="repeat" size="sm" />建议调整计划</div>
                  <b>{{ m.proposal.summaryZh }}</b><p>{{ m.proposal.reasonZh }}</p>
                  <div class="row gap-2"><button v-if="!m.applied" class="btn primary sm" @click="s.adjust = m.proposal"><Icon name="check" size="sm" />应用调整</button><span v-else class="tag ok"><Icon name="check" size="xs" />已应用</span><span class="muted" style="font-size: var(--fs-11)">只重排今天及以后，先预览再确认</span></div>
                </div>
              </div>
            </div>
          </template>
        </div>
        <div v-if="!s.busy && s.msgs.length < 2" class="sugg"><button v-for="q in quick" :key="q" :disabled="!cs.plan" @click="send(q)">{{ q }}</button><button v-if="!s.more" class="more" @click="s.more = true">更多</button></div>
        <div class="composer">
          <textarea v-model="s.input" rows="2" placeholder="跟教练说点什么，回车发送，Shift+回车换行" @keydown="key" />
          <div class="row"><span class="fine muted" style="font-size: var(--fs-11)">AI 建议仅供参考 · {{ IS_WEB ? "对话保存在账号里" : "对话保存在本机" }}</span>
            <button v-if="s.busy" class="send stop" title="正在回复" disabled><Icon name="stop" size="sm" /></button>
            <button v-else class="send" :disabled="!s.input.trim()" title="发送" @click="send()"><Icon name="send" size="sm" /></button></div>
        </div>
      </template>
    </div>
    <AdjustDialog v-if="s.adjust" :proposal="s.adjust" @close="s.adjust = null" @applied="applied(s.msgs.find((m) => m.proposal === s.adjust)!)" />
  </div>
</template>
