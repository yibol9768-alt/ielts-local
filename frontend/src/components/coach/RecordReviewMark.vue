<script setup lang="ts">
// 口语复盘页、写作批改页的「标为已复盘 / 撤销」（主进程 review-main-followup：/local/coach/exam-reviews/{id}，
// 口语传 history[].id，写作传交卷 attemptId）。一页可能有几条口语记录，分别标记，合起来显示。
// 旧外壳没有这条接口、或接口还不认口语写作记录（返回找不到）时整块不显示，和阅读听力解析页一致。
import { computed, reactive, watch } from "vue";
import Icon from "../ui/Icon.vue";
import { canUndo } from "@/lib/mistakes";
import { markRecords, readRecordMarks, unmarkRecords } from "@/lib/coach/reviewmark";
import { refreshPlanAndToday } from "@/lib/coach";
import { toast } from "@/lib/overlay";
import { dateTime } from "@/lib/format";

const props = defineProps<{ ids: string[]; what?: string }>();
const st = reactive({ ids: [] as string[], supported: false, at: null as string | null, each: {} as Record<string, string | null>, busy: false });
let seq = 0;
async function load(ids: string[]) {
  const my = ++seq;
  st.ids = []; st.supported = false; st.at = null; st.each = {};
  if (!ids.length) return;
  const c = await readRecordMarks(ids);
  if (my !== seq) return;
  st.ids = ids; st.supported = c.supported; st.at = c.reviewedAt; st.each = c.each;
}
const key = computed(() => [...new Set(props.ids.filter(Boolean))]);
watch(() => key.value.join("\n"), () => load(key.value), { immediate: true });
const undoable = computed(() => st.ids.every((id) => canUndo(id)));
const label = computed(() => props.what || "这次练习");

async function mark() {
  if (st.busy) return;
  const ids = st.ids; st.busy = true;
  try {
    const at = await markRecords(ids, st.each);
    if (ids === st.ids) st.at = at;
    refreshPlanAndToday().catch(() => null);
    toast(`已标为复盘，${label.value}不会再排进复盘待办`, "ok");
  } catch { toast("复盘状态没有保存，可重试", "error"); load(ids); }
  finally { st.busy = false; }
}
async function undo() {
  if (st.busy) return;
  const ids = st.ids; st.busy = true;
  try {
    await unmarkRecords(ids, st.each);
    if (ids === st.ids) st.at = null;
    refreshPlanAndToday().catch(() => null);
    toast("已撤销复盘标记", "ok");
  } catch (e: any) { toast(e?.message === "当前版本不支持撤销" ? e.message : "撤销没有成功，可重试", "error"); load(ids); }
  finally { st.busy = false; }
}
</script>

<template>
  <span v-if="st.supported && st.ids.length" class="rrm" data-testid="record-review-mark">
    <span v-if="st.at" class="rrm-marked" :title="`${dateTime(st.at)} 标为已复盘`"><Icon name="check" size="sm" />已复盘<button v-if="undoable" class="link rrm-undo" :disabled="st.busy" @click="undo">{{ st.busy ? "撤销中…" : "撤销" }}</button></span>
    <button v-else class="btn sm rrm-btn" :disabled="st.busy" :title="`看完反馈后点一下：${label}不再排进复盘待办`" @click="mark"><Icon name="check" size="sm" />{{ st.busy ? "保存中…" : "标为已复盘" }}</button>
  </span>
</template>

<style scoped>
.rrm { display: inline-flex; align-items: center; flex: none; }
.rrm-marked { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-12); color: var(--c-correct-text); white-space: nowrap; padding: 0 4px; }
.rrm-undo { margin-left: 6px; font-size: var(--fs-12); color: var(--c-text-3); background: transparent; border: 0; padding: 0; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.rrm-undo:hover { color: var(--c-primary-text); }
.rrm-btn { flex: none; white-space: nowrap; }
</style>
