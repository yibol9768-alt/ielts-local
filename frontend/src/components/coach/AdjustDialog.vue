<script setup lang="ts">
// 调整计划：写原因（或带入教练的建议）→ 预览今天起两周的变化 → 确认。只重排今天及以后，已完成的保留。
import { computed, onMounted, reactive } from "vue";
import Modal from "../ui/Modal.vue";
import InlinePanel from "./InlinePanel.vue";
import Icon from "../ui/Icon.vue";
import { coach, cs, dayKey, KIND, mdShort, setPlan, weekdayZh, type Plan, type Proposal } from "@/lib/coach";
import { toast } from "@/lib/overlay";
import { fmtHours, fmtMinutes, fmtNum } from "@/lib/format";

// inline：嵌在「问教练」抽屉里（不弹窗），其余流程完全一样
const props = defineProps<{ proposal?: Proposal | null; reason?: string; inline?: boolean }>();
const emit = defineEmits<{ close: []; applied: [plan: Plan] }>();
const s = reactive({ stage: "input" as "input" | "preview" | "done", reason: props.reason || (props.proposal ? `${props.proposal.summaryZh}（${props.proposal.reasonZh}）` : ""), busy: false, err: "", before: null as Plan | null, after: null as Plan | null });
const QUICK = ["这周比较忙，每天减到一半左右", "想加强写作，多排几篇", "落后了，帮我把进度追回来", "想多练口语", "最近有空，可以加量"];
const canPreview = typeof coach.previewAdjust === "function";
onMounted(() => { if (props.proposal) preview(); });

async function preview() {
  if (!s.reason.trim()) return;
  s.err = ""; s.before = cs.plan ? JSON.parse(JSON.stringify(cs.plan)) : null;
  if (!canPreview) { s.stage = "preview"; return; }
  s.busy = true;
  try { s.after = await coach.previewAdjust!({ reasonZh: s.reason.trim() }); s.stage = "preview"; }
  catch (e: any) { s.err = e?.message || "预览失败"; }
  s.busy = false;
}
async function apply() {
  s.busy = true; s.err = "";
  try {
    if (!s.before) s.before = cs.plan ? JSON.parse(JSON.stringify(cs.plan)) : null;
    const plan = await coach.adjustPlan({ reasonZh: s.reason.trim() });
    await setPlan(plan); s.after = plan; s.stage = "done";
    toast("计划已调整，今天起的任务已重排", "ok");
    emit("applied", plan);
  } catch (e: any) { s.err = e?.message || "调整失败"; }
  s.busy = false;
}

type DayView = { date: string; min: number; kinds: Record<string, number>; subjects: Record<string, number>; note?: string; adjusted?: boolean };
function view(p: Plan | null, from: string, n: number): DayView[] {
  const out: DayView[] = [];
  for (const d of p?.days || []) {
    if (d.date < from || out.length >= n) continue;
    const kinds: Record<string, number> = {};
    // subjects：按科目计数（错题复盘算它所属的科目），和主进程“减时长不增任务”的口径一致
    const subjects: Record<string, number> = {};
    for (const t of d.tasks) {
      kinds[t.kind] = (kinds[t.kind] || 0) + 1;
      const sub = t.kind === "review" ? (t.target as any)?.channel || t.kind : t.kind;
      subjects[sub] = (subjects[sub] || 0) + 1;
    }
    out.push({ date: d.date, min: d.tasks.reduce((a, t) => a + t.minutes, 0), kinds, subjects, note: d.overBudgetZh, adjusted: d.adjusted });
  }
  return out;
}
const diff = computed(() => {
  if (!s.before || !s.after) return null;
  const from = dayKey();
  const a = view(s.before, from, 14), b = view(s.after, from, 14);
  const byDate = new Map(b.map((x) => [x.date, x]));
  const rows = a.map((x) => ({ date: x.date, a: x, b: byDate.get(x.date) || { date: x.date, min: 0, kinds: {}, subjects: {} } }));
  const sum = (v: DayView[], k?: string) => v.reduce((acc, x) => acc + (k ? x.subjects[k] || 0 : x.min), 0);
  const changed = rows.filter((r) => r.a.min !== r.b.min || JSON.stringify(r.a.kinds) !== JSON.stringify(r.b.kinds));
  return {
    minA: sum(a), minB: sum(b),
    tiles: (["writing", "speaking", "reading", "listening"] as const).map((k) => ({ k, zh: KIND[k].zh, a: sum(a, k), b: sum(b, k) })).filter((t) => t.a !== t.b).slice(0, 2),
    rows: changed.slice(0, 10), changed: changed.length
  };
});
// 适用范围与约束：哪几天按新时长排、范围外不变、已完成任务导致的超额
const scope = computed(() => {
  const a = s.after?.adjustment; if (!a) return "";
  const range = a.end ? (a.start === a.end ? `${mdShort(a.start)} ${weekdayZh(a.start)}` : `${mdShort(a.start)} ${weekdayZh(a.start)} – ${mdShort(a.end)} ${weekdayZh(a.end)}`) : `${mdShort(a.start)} ${weekdayZh(a.start)} 起`;
  const paused = (a.pausedSkills || []).map((k) => KIND[k]?.zh || k).join("、");
  const what = [a.minutes != null ? `每个学习日 ${fmtMinutes(a.minutes)}` : "", paused ? `暂停${paused}` : "", a.boost.length ? `加强${a.boost.map((k) => KIND[k]?.zh || k).join("、")}` : ""].filter(Boolean).join("，") || "按新要求重排";
  return `适用范围：${range}，${what}。${a.end || a.start > dayKey() ? "范围外的日子保持不变。" : ""}`;
});
// 暂停某科的说明：时长没减 → 它的时间按比例分给其他科目（其他科目任务可能变多）；时长减了 → 各科任务数都不会增加
const pauseNote = computed(() => {
  const a = s.after?.adjustment; const paused = (a?.pausedSkills || []).map((k) => KIND[k]?.zh || k).join("、");
  if (!a || !paused) return "";
  if ((s.after?.days || []).some((d) => d.pausedTransfer)) return `暂停${paused}期间每天时长不变，${paused}的时间按当前阶段的比例分给其他科目，所以其他科目的任务会比原来多。`;
  return a.minutes != null ? `暂停${paused}期间每天时长也减少了，${paused}的时间不转给其他科目，各科任务数都不会比原来多。` : "";
});
const overNotes = computed(() => (s.after?.days || []).filter((d) => d.overBudgetZh && d.date >= dayKey()).map((d) => `${mdShort(d.date)} ${weekdayZh(d.date)}：${d.overBudgetZh}`));
const kindsText = (k: Record<string, number>) => Object.entries(k).map(([kind, n]) => ({ kind, n, zh: KIND[kind]?.zh || kind, cls: KIND[kind]?.cls || "" }));
const h = (m: number) => fmtHours(m);
</script>

<template>
  <component :is="inline ? InlinePanel : Modal" :title="s.stage === 'done' ? '计划已调整' : '调整计划'" :subtitle="s.stage === 'done' ? '下面是今天起两周的变化。' : '只重排今天及以后的任务，已经完成的保留。'" :width="620" :closable="!(s.busy && s.stage === 'preview')" @close="emit('close')">
    <div class="adj">
      <template v-if="s.stage === 'input'">
        <div v-if="proposal" class="proposal" style="margin: 0 0 12px"><div class="label"><Icon name="spark" size="sm" />教练的建议</div><b>{{ proposal.summaryZh }}</b><p>{{ proposal.reasonZh }}</p></div>
        <textarea v-model="s.reason" class="textarea" rows="3" placeholder="说说想怎么调，比如：下周出差每天只有 40 分钟；想多练写作 Task 2" />
        <div class="co-chips"><button v-for="q in QUICK" :key="q" class="co-chip" :class="{ on: s.reason === q }" @click="s.reason = q">{{ q }}</button></div>
      </template>
      <template v-else>
        <div v-if="proposal && s.stage === 'preview'" class="proposal" style="margin: 0 0 14px"><div class="label"><Icon name="spark" size="sm" />教练的建议</div><b>{{ proposal.summaryZh }}</b><p>{{ proposal.reasonZh }}</p></div>
        <p v-else-if="s.stage === 'preview'" class="confirm-body" style="margin-bottom: 12px">按“{{ s.reason }}”调整。</p>
        <p v-if="scope" class="adj-note adj-scope">{{ scope }}</p>
        <p v-if="pauseNote" class="adj-note adj-pause"><Icon name="info" size="sm" />{{ pauseNote }}</p>
        <p v-for="n in overNotes" :key="n" class="adj-note adj-over"><Icon name="info" size="sm" />{{ n }}</p>
        <template v-if="diff">
          <div class="diff-sum">
            <div><span>今天起两周总时长</span><b><em v-if="diff.minA !== diff.minB">{{ h(diff.minA) }}</em><i class="now">{{ h(diff.minB) }}</i></b></div>
            <div v-for="t in diff.tiles" :key="t.k"><span>{{ t.zh }}任务</span><b><em>{{ t.a }}</em><i class="now">{{ t.b }} 项</i></b></div>
            <div v-if="diff.tiles.length < 2"><span>有变化的日子</span><b><i class="now">{{ diff.changed }} 天</i></b></div>
          </div>
          <div v-if="diff.rows.length" class="diff-days">
            <div class="diff-day head"><span>日期</span><span>原来</span><span>调整后</span></div>
            <div v-for="r in diff.rows" :key="r.date" class="diff-day changed">
              <span>{{ mdShort(r.date) }} {{ weekdayZh(r.date) }}</span>
              <span class="k"><span class="muted num">{{ fmtNum(r.a.min, 0) }}′</span><i v-for="x in kindsText(r.a.kinds)" :key="x.kind" :class="x.cls">{{ x.zh }}{{ x.n > 1 ? "×" + x.n : "" }}</i></span>
              <span class="k" :title="r.b.note || ''"><b class="num">{{ fmtNum(r.b.min, 0) }}′</b><em v-if="r.b.note" class="over-mark">超出</em><i v-for="x in kindsText(r.b.kinds)" :key="x.kind" :class="x.cls">{{ x.zh }}{{ x.n > 1 ? "×" + x.n : "" }}</i></span>
            </div>
          </div>
          <p v-else class="adj-note">两周内的安排没有变化，调整体现在更后面的日子。</p>
        </template>
        <p v-else class="adj-note">确认后从今天起重新安排任务（已完成的保留），调整完会显示具体变化。</p>
      </template>
      <p v-if="s.err" class="err-t" style="margin-top: 10px">{{ s.err }}</p>
    </div>
    <template #footer>
      <template v-if="s.stage === 'input'"><button class="btn" @click="emit('close')">取消</button><button class="btn primary" :disabled="!s.reason.trim() || s.busy" @click="preview">{{ s.busy ? "计算中…" : "预览变化" }}</button></template>
      <template v-else-if="s.stage === 'preview'"><button class="btn" @click="s.stage = 'input'; s.after = null">返回修改</button><button class="btn primary" :disabled="s.busy" @click="apply">{{ s.busy ? "调整中…" : "确认调整" }}</button></template>
      <button v-else class="btn primary" @click="emit('close')">好的</button>
    </template>
  </component>
</template>
