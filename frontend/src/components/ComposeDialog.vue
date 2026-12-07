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
const cands = (slot: string) => allUnits().filter((u) => u.channel === s.channel && String((u as any).mixedSlot || "").toUpperCase() === slot);
const errMsg = (e: unknown) => (e instanceof ApiError && /NOT_ENOUGH/.test(String(e.message)) ? "本地题库里某个 Part 没有可用的篇目，凑不齐一整套。换个筛选条件或多装几个题包。" : (e as Error).message);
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
function start() { if (!s.comp) return; emit("close"); router.push({ name: "exam", params: { unitId: "c" }, query: { composition: s.comp.compositionId } }); }
const manualReady = computed(() => slots.value.every((sl) => s.picks[sl]));
</script>

<template>
  <Modal title="组卷做题" subtitle="把几篇拼成一整套，按考试时长练；交卷后有整套解析。" :width="620" @close="emit('close')">
    <div class="cmp">
      <div class="row gap-3">
        <div class="seg"><button :class="{ on: s.mode === 'random' }" @click="s.mode = 'random'; s.comp = null">随机组卷</button><button :class="{ on: s.mode === 'manual' }" @click="s.mode = 'manual'; s.comp = null">自主组卷</button></div>
        <span class="grow" />
        <div class="seg"><button :class="{ on: s.channel === 'reading' }" @click="s.channel = 'reading'; s.comp = null">阅读 P1–P3</button><button :class="{ on: s.channel === 'listening' }" @click="s.channel = 'listening'; s.comp = null">听力 P1–P4</button></div>
      </div>
      <template v-if="s.mode === 'random' && !s.comp">
        <div class="cmp-row"><span>只拼没做过的</span><button class="switch" :class="{ on: s.onlyUndone }" @click="s.onlyUndone = !s.onlyUndone" /></div>
        <div class="cmp-row"><span>难度</span><div class="seg sm"><button v-for="d in [['random', '随机'], ['easy', '简单'], ['medium', '中等'], ['hard', '难']]" :key="d[0]" :class="{ on: s.difficulty === d[0] }" @click="s.difficulty = d[0]">{{ d[1] }}</button></div></div>
        <p class="muted cmp-note">难度按全站平均正确率分三档。</p>
      </template>
      <template v-if="s.mode === 'manual' && !s.comp">
        <div v-for="sl in slots" :key="sl" class="cmp-row">
          <span class="tag">{{ sl.replace("P", "Part ") }}</span>
          <select v-model="s.picks[sl]" class="cmp-sel"><option value="">选一篇（{{ cands(sl).length }} 篇可选）</option><option v-for="u in cands(sl)" :key="u.id" :value="u.id">{{ u.title }}{{ u.titleZh ? " · " + u.titleZh : "" }}</option></select>
        </div>
      </template>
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
        <button class="btn" @click="s.comp = null">调整</button>
        <button class="btn primary" @click="start">开始做题<Icon name="chev-r" size="sm" /></button>
      </template>
      <button v-else-if="s.mode === 'random'" class="btn primary" :disabled="s.busy" @click="compose()">{{ s.busy ? "组卷中…" : "开始组卷" }}</button>
      <button v-else class="btn primary" :disabled="s.busy || !manualReady" @click="manual">确定这套</button>
    </template>
  </Modal>
</template>

<style>
.cmp { display: flex; flex-direction: column; gap: 14px; padding-bottom: 4px; }
.cmp-row { display: flex; align-items: center; gap: 12px; justify-content: space-between; font-size: var(--fs-13); }
.cmp-sel { flex: 1; height: 34px; border-radius: 10px; border: 1px solid var(--c-border-strong); background: var(--n-0); padding: 0 10px; font-size: var(--fs-13); }
.cmp-note { font-size: var(--fs-12); }
.cmp-list { display: flex; flex-direction: column; gap: 6px; }
.cmp-item { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 12px; background: var(--c-bg); }
.cmp-item b { display: block; font-size: 16px; font-weight: 500; }
.cmp-item .muted { font-size: var(--fs-12); }
</style>
