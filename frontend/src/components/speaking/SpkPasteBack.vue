<script setup lang="ts">
// 贴回练习记录 → AI 打分：用户把在 ChatGPT 里练的整段问答记录粘贴回来，先在本地整理成「问题 / 我的回答」，
// 再用应用内的口语 AI 评分通道（/ai/grade/speaking，计入口语额度 1 次）按四项标准打分；只评用户自己的回答，
// 不看 ChatGPT 的点评和它给的分。发音按文本推断，仅供参考。分数格都能手改，保存进本机口语记录（source = app-ai-transcript）。
// 后备：AI 用不了（未登录、额度用完、离线、服务不可用）时，如果文本里有 ChatGPT 自己给的分，允许直接用它（source = chatgpt-self-reported）。
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import Modal from "@/components/ui/Modal.vue";
import Icon from "@/components/ui/Icon.vue";
import { toast } from "@/lib/overlay";
import { fmtBand } from "@/lib/band";
import { ai, aiErrorText, aiState, needsLogin, openAccessCode, refreshAi } from "@/lib/ai";
import { checkBand, CRIT_EN, CRIT_ZH, CRITS, overallOf, parseFeedback, saveChatGptFeedback, type BackCtx, type Crit, type Field, type SpkRec } from "@/lib/speakback";
import { draftSessionState } from "@/lib/drafts";
import { speakingSession } from "@/lib/speakingSession";
import { feedbackText, fromGrade, gradeRequest, organize, type AiResult } from "@/lib/speaktranscript";

const props = defineProps<{ ctx: BackCtx }>();
const emit = defineEmits<{ close: []; saved: [rec: SpkRec] }>();
const FIELDS: Field[] = [...CRITS, "overall"];
type Mode = "paste" | "ai" | "self";
const s = reactive({ text: "", mode: "paste" as Mode, grading: false, saving: false, err: "", errLogin: false, showPairs: false, showRewrite: false });
const result = ref<AiResult | null>(null);
const sent = ref({ transcript: "", truncated: false });
let tok = 0; let closed = false;
onBeforeUnmount(() => { closed = true; tok++; });
refreshAi();

watch(
  () => [speakingSession.epoch, draftSessionState.stale] as const,
  () => {
    tok++;
    s.text = "";
    s.mode = "paste";
    s.grading = false;
    s.saving = false;
    s.err = "";
    s.errLogin = false;
    result.value = null;
    for (const f of FIELDS) cell[f] = { v: "", from: "" };
    if (!closed) { closed = true; emit("close"); }
  },
  { flush: "sync" }
);

const org = computed(() => organize(s.text));
const words = computed(() => (s.text.match(/[A-Za-z]+/g) || []).length);
const selfParsed = computed(() => parseFeedback(s.text));
const selfFound = computed(() => CRITS.filter((c) => selfParsed.value.scores[c] != null).length + (selfParsed.value.overall != null ? 1 : 0));
// 文本改了：之前的打分结果作废，回到粘贴步骤
watch(() => s.text, () => { if (s.mode !== "paste") { s.mode = "paste"; result.value = null; } s.err = ""; s.errLogin = false; tok++; s.grading = false; });

const cell = reactive(Object.fromEntries(FIELDS.map((f) => [f, { v: "", from: "" as "" | "auto" | "user" }])) as Record<Field, { v: string; from: "" | "auto" | "user" }>);
function fill(scores: Record<Crit, number | null>, overall: number | null) {
  for (const f of FIELDS) { const v = f === "overall" ? overall : scores[f as Crit]; cell[f] = { v: v == null ? "" : fmtBand(v), from: v == null ? "" : "auto" }; }
  // 总分留空 = 按四项算（四项改了总分跟着变）
  if (s.mode === "ai") cell.overall = { v: "", from: "" };
}
const val = (f: Field) => (cell[f].v.trim() === "" ? null : checkBand(cell[f].v));
const bad = (f: Field) => cell[f].v.trim() !== "" && val(f) == null;
const four = computed(() => Object.fromEntries(CRITS.map((c) => [c, val(c)])) as Record<Crit, number | null>);
const calc = computed(() => overallOf(four.value));
const overall = computed(() => val("overall") ?? (cell.overall.v.trim() === "" ? calc.value : null));
const overallCalculated = computed(() => cell.overall.v.trim() === "" && calc.value != null);
const pEdited = computed(() => cell.p.from === "user");
function edit(f: Field, v: string) { cell[f] = { v, from: "user" }; }
function tidy(f: Field) { const v = val(f); if (v != null) cell[f].v = fmtBand(v); }

const area = ref<HTMLTextAreaElement | null>(null);
async function pasteClip() {
  try { const t = await navigator.clipboard.readText(); if (t.trim()) { s.text = t; return; } toast("剪贴板里没有文字", "info"); }
  catch { toast("没能读取剪贴板，请在框里按 Ctrl/⌘ + V 粘贴", "info"); }
  area.value?.focus();
}

const canGrade = computed(() => !s.grading && !draftSessionState.stale && words.value >= 15);
async function grade() {
  if (!canGrade.value) return;
  const my = ++tok;
  const myEpoch = speakingSession.epoch;
  s.grading = true; s.err = ""; s.errLogin = false;
  try {
    if (!aiState.checked) await refreshAi();
    if (closed || my !== tok || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    const req = gradeRequest(org.value, s.text, props.ctx.title);
    const g = await ai.gradeSpeaking({ question: req.question, transcript: req.transcript, mode: "transcript" });
    if (closed || my !== tok || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    sent.value = { transcript: req.transcript, truncated: req.truncated };
    result.value = fromGrade(g, req.transcript);
    s.mode = "ai"; fill(result.value.scores, null);
  } catch (e: any) {
    if (closed || my !== tok || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    // 下面紧接着会给「改用 ChatGPT 给的分」按钮时，这里不再重复同一句建议
    s.err = e?.code === "AI_QUOTA_EXCEEDED"
      ? selfFound.value >= 4 ? "今天的口语 AI 次数用完了，明天再打分。" : "今天的口语 AI 次数用完了，明天再打分。如果对话里有 ChatGPT 给的分数，可以先用它保存。"
      : aiErrorText(e, " AI 打分"); s.errLogin = needsLogin();
  } finally { if (my === tok && myEpoch === speakingSession.epoch) s.grading = false; }
}
function useSelf() {
  s.mode = "self"; result.value = null; s.err = "";
  const p = selfParsed.value; fill(p.scores, p.overall);
}

/** 还没点「AI 打分」就知道要登录：先说清楚，有 ChatGPT 自评分时直接给保存入口 */
const loginFirst = computed(() => s.mode === "paste" && !s.err && !s.grading && aiState.checked && needsLogin() && !!s.text.trim());
const canSave = computed(() => s.mode !== "paste" && !s.saving && !draftSessionState.stale && overall.value != null && overall.value > 0 && !FIELDS.some(bad));
async function save() {
  if (!canSave.value) return;
  const myEpoch = speakingSession.epoch;
  const mode = s.mode;
  s.saving = true; s.err = "";
  try {
    const r = result.value;
    const text = mode === "ai" && r ? feedbackText({ ...r, scores: four.value, overall: overall.value, pInferred: r.pInferred && !pEdited.value }, org.value) + "\n\n———— 贴回的对话原文 ————\n" + s.text : s.text;
    const extra = mode === "ai" && r ? {
      pronunciationInferred: r.pInferred && !pEdited.value, answers: org.value.recognized ? org.value.pairs.length : null,
      improvementChecklist: r.problems, examples: r.examples, limitations: r.limitations
    } : { selfReported: true };
    const rec = await saveChatGptFeedback(props.ctx, { scores: four.value, overall: overall.value!, text, source: mode === "ai" ? "app-ai-transcript" : "chatgpt-self-reported", extra });
    if (closed || myEpoch !== speakingSession.epoch || draftSessionState.stale) return;
    toast(`已保存${mode === "ai" ? " AI 打分" : " ChatGPT 自评分"} · 总分 ${fmtBand(rec.band)}`, "ok");
    emit("saved", rec); emit("close");
  } catch (e: any) {
    if (!closed && myEpoch === speakingSession.epoch) s.err = e?.message || "没有保存成功";
  }
  finally { if (myEpoch === speakingSession.epoch) s.saving = false; }
}
const FZH: Record<Field, string> = { ...CRIT_ZH, overall: "总分" };
const FEN: Record<Field, string> = { ...CRIT_EN, overall: "Overall" };
const orgLine = computed(() => {
  if (!s.text.trim()) return "";
  if (org.value.recognized) return `认出 ${org.value.pairs.length} 段你的回答（${org.value.format}）${org.value.skipped ? `，跳过 ${org.value.skipped} 段资料、点评或结束语` : ""}`;
  return words.value >= 15 ? "没认出问答格式，会把整段原样交给 AI，由它只挑你的回答来评" : "内容太短，贴入整段问答记录后再打分";
});
const clip = (t: string, n = 90) => (t.length > n ? t.slice(0, n - 1) + "…" : t);
</script>

<template>
  <Modal title="贴回练习记录 · AI 打分" :subtitle="ctx.title" :width="660" @close="emit('close')">
    <div class="spb">
      <div class="spb-paste">
        <div class="spb-paste-head">
          <label class="label" for="spb-text">把 ChatGPT 里这次练习的整段对话（考官问题和你的回答）复制，粘贴到这里</label>
          <button class="btn ghost sm" type="button" @click="pasteClip"><Icon name="note" size="sm" />从剪贴板粘贴</button>
        </div>
        <textarea id="spb-text" ref="area" v-model="s.text" class="textarea spb-text" :rows="s.mode === 'paste' ? 9 : 3" lang="en" placeholder="例如：&#10;ChatGPT said:&#10;Let's talk about your hometown. Where is it?&#10;You said:&#10;I come from a small city in the south of China…" />
        <p v-if="orgLine" class="spb-status" :class="{ 'spb-status-ok': org.recognized }" aria-live="polite">
          <Icon :name="org.recognized ? 'check' : 'info'" size="xs" />{{ orgLine }}
          <a v-if="org.recognized" class="link spb-peek" @click="s.showPairs = !s.showPairs">{{ s.showPairs ? "收起" : "看看" }}</a>
        </p>
        <ol v-if="s.showPairs && org.recognized" class="spb-pairs">
          <li v-for="(p, i) in org.pairs" :key="i"><span class="spb-pq">{{ clip(p.q, 110) }}</span><span class="spb-pa" lang="en">{{ clip(p.a, 140) }}</span></li>
        </ol>
        <p v-if="s.mode === 'paste'" class="spb-hint muted">只评你自己的回答，ChatGPT 的点评和它给的分都不看。转写文本无法判断发音，发音分按文本推断，仅供参考。每次打分计入口语 AI 额度 1 次。</p>
      </div>

      <div v-if="s.grading" class="spb-busy" aria-live="polite"><span class="spb-spin" aria-hidden="true" />AI 正在按雅思口语四项标准打分…整套 10 题大约要半分钟到一分钟</div>
      <div v-if="loginFirst" class="spb-fail spb-note">
        <p><Icon name="user" size="sm" />AI 打分需要先登录。<a class="link spb-login" @click="openAccessCode">去登录</a></p>
        <p v-if="selfFound >= 4" class="muted">不登录也行：文本里有 ChatGPT 自己给的分数，可以直接用它保存（标为「ChatGPT 自评」）。<button class="btn sm soft" @click="useSelf">改用 ChatGPT 给的分</button></p>
      </div>
      <div v-if="s.err" class="spb-fail" role="alert">
        <p><Icon name="info" size="sm" />{{ s.err }}<a v-if="s.errLogin" class="link spb-login" @click="openAccessCode">去登录</a></p>
        <p v-if="s.mode === 'paste' && selfFound >= 4" class="muted">文本里有 ChatGPT 自己给的分数，可以先用它保存（标为「ChatGPT 自评」），之后再来打分。<button class="btn sm soft" @click="useSelf">改用 ChatGPT 给的分</button></p>
        <p v-else class="muted">也可以稍后再试；贴进来的内容不会自动保存。</p>
      </div>

      <template v-if="s.mode !== 'paste'">
        <div class="spb-src"><span class="spb-badge" :class="`spb-badge-${s.mode}`">{{ s.mode === "ai" ? "AI 打分" : "ChatGPT 自评" }}</span>{{ s.mode === "ai" ? "应用内 AI 按雅思口语四项标准评你的回答，分数可改" : "直接用 ChatGPT 给的分，分数可改" }}</div>
        <div class="spb-cells" role="group" aria-label="四项分和总分">
          <label v-for="f in FIELDS" :key="f" class="spb-cell" :class="{ 'spb-cell-total': f === 'overall', 'spb-cell-bad': bad(f), 'spb-cell-auto': cell[f].from === 'auto' && f !== 'overall', 'spb-cell-guess': f === 'p' && s.mode === 'ai' && result?.pInferred && !pEdited }">
            <span class="spb-cell-k"><b>{{ FEN[f] }}</b>{{ FZH[f] }}</span>
            <input class="spb-cell-in num" inputmode="decimal" :value="cell[f].v" :placeholder="f === 'overall' && calc != null ? fmtBand(calc) : '—'" :aria-label="`${FZH[f]}分数`" :aria-invalid="bad(f)" maxlength="4" @input="edit(f, ($event.target as HTMLInputElement).value)" @blur="tidy(f)" />
            <span class="spb-cell-note">
              <template v-if="bad(f)">0–9，0.5 一档</template>
              <template v-else-if="f === 'overall' && overallCalculated">按四项算</template>
              <template v-else-if="f === 'p' && s.mode === 'ai' && result?.pInferred && !pEdited">按文本推断</template>
              <template v-else-if="cell[f].from === 'auto'">{{ s.mode === "ai" ? "AI" : "ChatGPT" }}</template>
              <template v-else-if="cell[f].from === 'user'">手动</template>
              <template v-else>未给出</template>
            </span>
          </label>
        </div>

        <div v-if="s.mode === 'ai' && result" class="spb-fb">
          <section v-if="result.strengths.length" class="spb-sec spb-sec-good">
            <h4><Icon name="check" size="xs" />优点</h4>
            <ul><li v-for="(x, i) in result.strengths" :key="i">{{ x }}</li></ul>
          </section>
          <section v-if="result.problems.length" class="spb-sec">
            <h4><Icon name="info" size="xs" />主要问题</h4>
            <ol><li v-for="(x, i) in result.problems" :key="i">{{ x }}</li></ol>
          </section>
          <section v-if="result.examples.length" class="spb-sec">
            <h4><Icon name="pen" size="xs" />改写示范</h4>
            <div v-for="(e, i) in result.examples" :key="i" class="spb-ex">
              <p class="spb-ex-old" lang="en">{{ e.quote }}</p>
              <p class="spb-ex-new" lang="en">{{ e.better }}</p>
              <p v-if="e.why" class="spb-ex-why muted">{{ e.why }}</p>
            </div>
          </section>
          <section v-if="result.rewrite" class="spb-sec">
            <a class="link" @click="s.showRewrite = !s.showRewrite">{{ s.showRewrite ? "收起" : result.rewriteKind === "examples" ? "看更多改写示范" : "看整段改写" }}</a>
            <pre v-if="s.showRewrite" class="spb-rewrite selectable" lang="en">{{ result.rewrite }}</pre>
          </section>
          <p class="spb-hint muted">{{ result.limitations.join(" ") }}<template v-if="sent.truncated"> 内容超长，每段回答截取了前面一部分。</template></p>
        </div>
        <p v-else class="spb-hint muted">ChatGPT 的分不一定可靠；AI 能用时建议重新打分。</p>
      </template>
    </div>
    <template #footer>
      <button class="btn" @click="emit('close')">取消</button>
      <template v-if="s.mode === 'paste'">
        <button class="btn primary" :disabled="!canGrade" @click="grade"><Icon name="spark" size="sm" />{{ s.grading ? "打分中…" : "AI 打分" }}</button>
      </template>
      <template v-else>
        <button class="btn ghost" :disabled="s.grading" @click="grade"><Icon name="refresh" size="sm" />{{ s.mode === "ai" ? "重新打分" : "AI 打分" }}</button>
        <button class="btn primary" :disabled="!canSave" @click="save"><Icon name="check" size="sm" />{{ s.saving ? "保存中…" : overall != null ? `保存 · 总分 ${fmtBand(overall)}` : "保存" }}</button>
      </template>
    </template>
  </Modal>
</template>

<style>
.spb { display: flex; flex-direction: column; gap: 14px; }
.spb-paste { display: flex; flex-direction: column; gap: 8px; }
.spb-paste-head { display: flex; align-items: center; gap: 8px; }
.spb-paste-head .label { flex: 1; color: var(--c-text-2); }
.spb-text { min-height: 72px; max-height: 40vh; font-size: var(--fs-13); background: var(--c-surface-2, var(--n-0)); }
.spb-status { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: var(--fs-12); color: var(--c-warn-text); }
.spb-status-ok { color: var(--c-correct-text); }
.spb-peek { font-size: var(--fs-12); }
.spb-pairs { margin: 0; padding: 8px 10px 8px 30px; max-height: 200px; overflow: auto; border-radius: 12px; background: var(--c-surface-3); font-size: var(--fs-12); display: flex; flex-direction: column; gap: 6px; }
.spb-pairs li { display: flex; flex-direction: column; gap: 1px; }
.spb-pq { color: var(--c-text-2); }
.spb-pa { color: var(--c-text); }
.spb-busy { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-radius: 14px; background: var(--c-primary-soft); color: var(--c-primary-text); font-size: var(--fs-13); }
.spb-spin { width: 16px; height: 16px; flex: none; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: spb-spin .8s linear infinite; }
@keyframes spb-spin { to { transform: rotate(360deg); } }
.spb-fail { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-radius: 14px; background: var(--c-warn-soft, var(--c-surface-3)); font-size: var(--fs-13); }
.spb-fail p { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.spb-note { background: var(--c-surface-3); }
.spb-login { margin-left: 2px; }
.spb-src { display: flex; align-items: center; gap: 8px; font-size: var(--fs-12); color: var(--c-text-2); }
.spb-badge { font-size: var(--fs-11); font-weight: 600; padding: 2px 8px; border-radius: 999px; }
.spb-badge-ai { background: var(--c-correct-soft); color: var(--c-correct-text); }
.spb-badge-self { background: var(--c-primary-soft); color: var(--c-primary-text); }
.spb-cells { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(0, 1.2fr); gap: 8px; }
.spb-cell { display: flex; flex-direction: column; gap: 4px; padding: 10px 10px 8px; border-radius: 14px; border: 1px solid var(--c-border); background: var(--c-surface); transition: border-color var(--dur-fast), box-shadow var(--dur-fast); cursor: text; }
.spb-cell:focus-within { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); }
.spb-cell-auto { background: var(--c-correct-soft); border-color: transparent; }
.spb-cell-guess { background: var(--c-surface-3); border-style: dashed; border-color: var(--c-border); }
.spb-cell-total { background: var(--c-primary-soft); border-color: var(--c-primary-soft-2); }
.spb-cell-bad, .spb-cell-bad:focus-within { border-color: var(--c-wrong); box-shadow: 0 0 0 3px var(--c-wrong-soft); }
.spb-cell-k { display: flex; align-items: baseline; gap: 5px; font-size: var(--fs-11); color: var(--c-text-2); white-space: nowrap; overflow: hidden; }
.spb-cell-k b { font-size: var(--fs-12); font-weight: 600; color: var(--c-text); }
.spb-cell-in { width: 100%; border: 0; background: transparent; outline: none; padding: 0; font-family: var(--font-display); font-size: 26px; line-height: 1.15; color: var(--c-text); user-select: text; }
.spb-cell-total .spb-cell-in { color: var(--c-primary-text); }
.spb-cell-in::placeholder { color: var(--c-text-3); opacity: .7; }
.spb-cell-total .spb-cell-in::placeholder { color: var(--c-primary-text); opacity: 1; }
.spb-cell-note { font-size: var(--fs-11); color: var(--c-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.spb-cell-bad .spb-cell-note { color: var(--c-wrong-text); }
.spb-fb { display: flex; flex-direction: column; gap: 12px; }
.spb-sec h4 { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; font-size: var(--fs-13); font-weight: 600; }
.spb-sec ul, .spb-sec ol { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-13); line-height: 1.6; }
.spb-sec-good h4 { color: var(--c-correct-text); }
.spb-ex { padding: 8px 12px; border-radius: 12px; background: var(--c-surface-3); display: flex; flex-direction: column; gap: 3px; font-size: var(--fs-13); line-height: 1.55; }
.spb-ex + .spb-ex { margin-top: 6px; }
.spb-ex-old { color: var(--c-text-2); text-decoration: line-through; text-decoration-color: var(--c-wrong); text-decoration-thickness: 1px; }
.spb-ex-new { color: var(--c-correct-text); }
.spb-ex-why { font-size: var(--fs-12); }
.spb-rewrite { margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--font-ui); font-size: var(--fs-13); line-height: 1.65; max-height: 300px; overflow: auto; padding: 10px 12px; border-radius: 12px; background: var(--c-surface-3); }
.spb-hint { font-size: var(--fs-12); line-height: 1.55; }
.spb-err { font-size: var(--fs-13); color: var(--c-wrong-text); }
@media (max-width: 720px) {
  .spb-cells { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .spb-cell-total { grid-column: 1 / -1; }
  .spb-cell-in { font-size: 24px; }
  .spb-paste-head { flex-wrap: wrap; }
}
</style>
