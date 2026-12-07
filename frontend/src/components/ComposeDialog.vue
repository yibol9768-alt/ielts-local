<script setup lang="ts">
// 组卷：随机组卷（阅读 P1–P3 / 听力 P1–P4，只拼未做，难度）与自主组卷（每个 Part 自己挑一篇）
import { computed, reactive } from "vue";
import { useRouter } from "vue-router";
import Modal from "./ui/Modal.vue";
import Icon from "./ui/Icon.vue";
import { api, ApiError } from "@/lib/api";
import { allUnits } from "@/lib/library";
import { pct } from "@/lib/format";

const emit = defineEmits<{ close: [] }>();
const router = useRouter();
interface Slot { slot: string; unitId: string; albumId: string; partId: string; title: string; titleZh?: string; avgAccuracy?: number | null }
const s = reactive({ mode: "random" as "random" | "manual", channel: "reading" as "reading" | "listening", onlyUndone: true, difficulty: "random", busy: false, err: "", comp: null as null | { compositionId: string; slots: Slot[]; warningCode?: string | null }, picks: {} as Record<string, string> });
const slots = computed(() => (s.channel === "reading" ? ["P1", "P2", "P3"] : ["P1", "P2", "P3", "P4"]));
// 同一篇可能同时出现在多个专辑里（不同月份的题包收了同一篇）：按单元 ID 只列一次
const cands = (slot: string) => { const seen = new Set<string>(); return allUnits().filter((u) => u.channel === s.channel && String((u as any).mixedSlot || "").toUpperCase() === slot && !seen.has(String(u.id)) && !!seen.add(String(u.id))); };
const errMsg = (e: unknown) => {
  if (!(e instanceof ApiError && /NOT_ENOUGH/.test(String(e.message)))) return (e as Error).message;
  const have = new Set(((e.data as any)?.availableSlots || []).map((x: unknown) => String(x).toUpperCase()));
  const miss = slots.value.filter((x) => !have.has(x)).map((x) => x.replace("P", "Part "));
  const what = s.channel === "listening" ? "听力" : "阅读";
  return miss.length && miss.length < slots.value.length
    ? `本地题库里没有${what} ${miss.join("、")} 的篇目，凑不齐一整套。请在题库里安装包含 ${miss.join("、")} 的${what}题包。`
    : `本地题库里还没有可用的${what}篇目，凑不齐一整套。请先在题库里安装${what}题包。`;
};
async function compose(exclude = false) {
  s.busy = true; s.err = "";
  try {
    s.comp = await api.post("/practice/v1/mixed-practice/compose", { channel: s.channel, onlyUndone: s.onlyUndone, difficulty: s.difficulty, seed: Date.now(), ...(exclude && s.comp ? { excludePartIds: s.comp.slots.map((x) => x.partId) } : {}) });
  } catch (e) { s.err = errMsg(e); }
  s.busy = false;
}
async function manual() {
  s.busy = true; s.err = "";
  try {
    const selections = slots.value.map((sl) => { const u = allUnits().find((x) => x.id === s.picks[sl]); return u ? { albumId: u.albumId, unitId: u.id, partId: u.partId } : null; }).filter(Boolean);
    s.comp = await api.post("/practice/v1/mixed-practice/manual-compositions", { channel: s.channel, selections });
  } catch (e) { s.err = errMsg(e); }
  s.busy = false;
}
function resetComposition() {
  s.comp = null;
  s.err = "";
}
function selectChannel(channel: typeof s.channel) {
  if (s.channel !== channel) s.picks = {};
  s.channel = channel;
  resetComposition();
}
function start() { if (!s.comp) return; emit("close"); router.push({ name: "exam", params: { unitId: "c" }, query: { composition: s.comp.compositionId } }); }
const manualReady = computed(() => slots.value.every((sl) => s.picks[sl]));
</script>

<template>
  <Modal title="组卷做题" subtitle="把几篇拼成一整套，按考试时长练；交卷后有整套解析。" :width="620" @close="emit('close')">
    <div class="cmp">
      <div class="row gap-3">
        <div class="seg"><button :class="{ on: s.mode === 'random' }" :disabled="s.busy" @click="s.mode = 'random'; resetComposition()">随机组卷</button><button :class="{ on: s.mode === 'manual' }" :disabled="s.busy" @click="s.mode = 'manual'; resetComposition()">自主组卷</button></div>
        <span class="grow" />
        <div class="seg"><button :class="{ on: s.channel === 'reading' }" :disabled="s.busy" @click="selectChannel('reading')">阅读 P1–P3</button><button :class="{ on: s.channel === 'listening' }" :disabled="s.busy" @click="selectChannel('listening')">听力 P1–P4</button></div>
      </div>
      <template v-if="s.mode === 'random' && !s.comp">
        <div class="cmp-opts">
          <div class="cmp-row"><span>只拼没做过的</span><button class="switch" role="switch" :aria-checked="s.onlyUndone" aria-label="只拼没做过的" :class="{ on: s.onlyUndone }" @click="s.onlyUndone = !s.onlyUndone" /></div>
          <div class="cmp-row"><span>难度<small class="muted">按全站平均正确率分三档</small></span><div class="seg sm"><button v-for="d in [['random', '随机'], ['easy', '简单'], ['medium', '中等'], ['hard', '难']]" :key="d[0]" :class="{ on: s.difficulty === d[0] }" @click="s.difficulty = d[0]">{{ d[1] }}</button></div></div>
        </div>
      </template>
      <div v-if="s.mode === 'manual' && !s.comp" class="cmp-opts">
        <div v-for="sl in slots" :key="sl" class="cmp-row">
          <span class="tag cmp-tag">{{ sl.replace("P", "Part ") }}</span>
          <select :value="s.picks[sl] ?? ''" class="cmp-sel" @change="s.picks[sl] = ($event.target as HTMLSelectElement).value"><option value="">选一篇（{{ cands(sl).length }} 篇可选）</option><option v-for="u in cands(sl)" :key="u.id" :value="u.id">{{ u.title }}{{ u.titleZh ? " · " + u.titleZh : "" }}</option></select>
        </div>
      </div>
      <div v-if="s.comp" class="cmp-list">
        <div class="label">本套题目</div>
        <div v-for="x in s.comp.slots" :key="x.partId" class="cmp-item"><span class="tag">{{ x.slot.replace("P", "Part ") }}</span><div class="grow"><b class="serif">{{ x.title }}</b><span class="muted">{{ x.titleZh }}</span></div><span class="muted num">平均 {{ pct(x.avgAccuracy) }}</span></div>
        <p v-if="s.comp.warningCode" class="muted cmp-note">没做过的不够，有的篇目是做过的。</p>
      </div>
      <p v-if="s.err" class="err-t">{{ s.err }}</p>
    </div>
    <template #footer>
      <template v-if="s.comp">
        <button v-if="s.mode === 'random'" class="btn" :disabled="s.busy" @click="compose(true)"><Icon name="refresh" size="sm" />重新组合</button>
        <button class="btn" :disabled="s.busy" @click="resetComposition">调整</button>
        <button class="btn primary" :disabled="s.busy" @click="start">开始做题<Icon name="chev-r" size="sm" /></button>
      </template>
      <button v-else-if="s.mode === 'random'" class="btn primary" :disabled="s.busy" @click="compose()">{{ s.busy ? "组卷中…" : "开始组卷" }}</button>
      <button v-else class="btn primary" :disabled="s.busy || !manualReady" @click="manual">确定这套</button>
    </template>
  </Modal>
</template>

<style>
.cmp { display: flex; flex-direction: column; gap: 16px; padding-bottom: 4px; }
/* 选项分组成一块（同设置页的列表），行之间细分隔线 */
.cmp-opts { border: 1px solid var(--c-border); border-radius: var(--r-lg); background: var(--c-surface-2); padding: 0 14px; }
.cmp-row { display: flex; align-items: center; gap: 12px; justify-content: space-between; min-height: 52px; font-size: var(--fs-13); }
.cmp-row + .cmp-row { border-top: 1px solid var(--c-divider); }
.cmp-row small { display: block; font-size: var(--fs-12); line-height: 1.4; }
.cmp-sel { flex: 1 1 0; min-width: 0; width: 0; max-width: 100%; text-overflow: ellipsis; height: 34px; border-radius: var(--r-md); border: 1px solid var(--c-border-strong); background: var(--n-0) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23908C84' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E") no-repeat right 11px center; padding: 0 32px 0 11px; font-size: var(--fs-13); appearance: none; transition: border-color var(--dur-fast), box-shadow var(--dur-fast); }
.cmp-sel:hover { border-color: var(--n-400); }
.cmp-sel:focus-visible { outline: none; border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); }
.cmp-tag { flex: none; min-width: 52px; justify-content: center; }
.cmp-note { font-size: var(--fs-12); }
.cmp-list { display: flex; flex-direction: column; gap: 6px; }
.cmp-list .label { margin: 0 0 2px 2px; }
.cmp-item { display: flex; align-items: center; gap: 14px; padding: 11px 14px; border-radius: var(--r-lg); background: var(--c-surface-2); border: 1px solid var(--c-border); }
.cmp-item .grow { min-width: 0; }
.cmp-item b { display: block; font-size: 16px; font-weight: 500; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cmp-item .muted { font-size: var(--fs-12); }
.cmp-item > .num { flex: none; }
</style>
