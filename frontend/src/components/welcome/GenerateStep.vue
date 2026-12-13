<script setup lang="ts">
// ⑤ 生成计划：等首次使用里开始下载的题包装好（可「不等了，先进入」）→ 自动生成计划（AI 可用就用 AI 教练，否则规则模板）→ 0.5 秒后交给上层进入「今天」。
// 「修改目标」也用它（没有下载时直接生成）。
import { computed, onBeforeUnmount, onMounted, reactive, watch } from "vue";
import Icon from "../ui/Icon.vue";
import { gb } from "@/lib/bundles";
import { lib, loadPacks } from "@/lib/library";
import { coach, cs, type Plan } from "@/lib/coach";
import { aiState, refreshAi } from "@/lib/ai";
import { profileFromForm, type GoalForm } from "@/lib/firstrun";
import { catIcon, catOf } from "@/lib/recommend";

const props = defineProps<{ form: GoalForm; packs?: BankPack[]; jobs?: Record<string, BankJob>; started?: string[]; editing?: boolean }>();
const emit = defineEmits<{ done: [plan: Plan]; enter: []; back: [] }>();
const s = reactive({ phase: "wait" as "wait" | "gen" | "err", stages: [] as string[], err: "", ai: false });

const installed = (id: string) => lib.packs.some((p) => p.packId === id);
const started = computed(() => props.started || []);
const settled = (id: string) => installed(id) || !props.jobs?.[id] || ["done", "error", "cancelled"].includes(props.jobs[id].state);
const pending = computed(() => started.value.filter((id) => !settled(id)));
const prog = computed(() => {
  let rec = 0, tot = 0, done = 0;
  for (const id of started.value) {
    const j = props.jobs?.[id]; const p = props.packs?.find((x) => x.id === id); const size = j?.total || p?.sizeBytes || 0; tot += size;
    if (installed(id) || j?.state === "done") { done++; rec += size; } else rec += j?.received || 0;
  }
  return { rec, tot, done, n: started.value.length, pct: tot ? Math.min(100, (rec / tot) * 100) : 0 };
});
const nameOf = (id: string) => props.packs?.find((p) => p.id === id)?.name || id;
const iconOf = (id: string) => { const p = props.packs?.find((x) => x.id === id); return catIcon(p ? catOf(p) : ""); };
function jobText(id: string) {
  if (installed(id)) return "已装好";
  const j = props.jobs?.[id]; if (!j) return "已停止";
  if (j.state === "downloading") return `${(j.total ? (j.received / j.total) * 100 : 0).toFixed(0)}%`;
  return ({ queued: "排队中", verifying: "校验中", installing: "安装中", done: "已装好", paused: "已暂停", error: "出错，可在「题包」页重试", cancelled: "已取消" } as Record<string, string>)[j.state] || j.state;
}

let off: (() => void) | undefined;
onBeforeUnmount(() => off?.());
async function generate() {
  if (s.phase === "gen") return;
  s.phase = "gen"; s.err = ""; s.stages = [];
  try {
    await Promise.all([refreshAi(), loadPacks().catch(() => null)]);
    s.ai = props.form.method === "auto" && aiState.configured;
    const profile = profileFromForm(props.form);
    await coach.saveProfile(profile); cs.profile = profile;
    off = coach.onPlanProgress((t) => { if (t && s.stages[s.stages.length - 1] !== t) s.stages.push(t); });
    if (!s.stages.length) s.stages.push(s.ai ? "AI 教练正在制定阶段策略…" : "按目标和时间制定阶段策略…");
    const plan = await coach.generatePlan({ useAi: s.ai });
    s.stages.push("完成");
    await new Promise((r) => setTimeout(r, 500));
    emit("done", plan);
  } catch (e: any) { s.err = e?.message || "生成失败"; s.phase = "err"; }
  finally { off?.(); off = undefined; }
}
onMounted(() => { if (!pending.value.length) generate(); });
watch(() => pending.value.length, (n) => { if (!n && s.phase === "wait") generate(); });
</script>

<template>
  <div class="ws gen-ws">
    <!-- 等下载 -->
    <template v-if="s.phase === 'wait'">
      <header class="ws-head">
        <h1 class="serif">正在装题包</h1>
        <p>装好后自动生成你的学习计划。下载在后台进行，也可以先进入。</p>
      </header>
      <section class="ws-sec">
        <div class="su-progress"><div class="bar" :class="{ ok: prog.done === prog.n }"><i :style="{ width: prog.pct + '%' }" /></div><span class="num">{{ prog.done }} / {{ prog.n }} 个 · {{ gb(prog.rec) }} / {{ gb(prog.tot) }}</span></div>
        <div class="su-jobs">
          <div v-for="id in started" :key="id" class="su-job"><Icon :name="iconOf(id)" size="sm" /><span class="grow ellipsis">{{ nameOf(id) }}</span><span class="num" :class="{ ok: jobText(id) === '已装好', err: /出错/.test(jobText(id)) }">{{ jobText(id) }}</span></div>
        </div>
      </section>
      <footer class="ws-foot">
        <button class="btn ghost" type="button" @click="emit('back')"><Icon name="chev-l" size="sm" />上一步</button>
        <span class="grow" />
        <button class="btn primary lg" type="button" @click="generate">不等了，先进入<Icon name="chev-r" size="sm" /></button>
      </footer>
    </template>

    <!-- 生成中 -->
    <div v-else-if="s.phase === 'gen'" class="su-gen" role="status" aria-live="polite">
      <div class="su-orb"><span><Icon name="spark" /></span></div>
      <h2 class="serif">正在生成你的学习计划</h2>
      <p class="muted">{{ s.ai ? "AI 教练定阶段和侧重，程序把它展开到每一天并挑好题目。" : "按标准方案定阶段和侧重，再把它展开到每一天并挑好题目。" }}</p>
      <div class="su-stages">
        <div v-for="(t, i) in s.stages" :key="i" class="su-stage" :class="{ cur: i === s.stages.length - 1 && t !== '完成' }">
          <span v-if="i === s.stages.length - 1 && t !== '完成'" class="su-spin" /><Icon v-else name="check" size="sm" />{{ t === "完成" ? "计划已生成" : t }}
        </div>
      </div>
      <p v-if="pending.length" class="su-bg-note"><Icon name="download" size="sm" />还有 {{ pending.length }} 个题包在后台下载，装好后会补上具体题目。</p>
    </div>

    <!-- 失败 -->
    <div v-else class="su-gen">
      <div class="su-fail"><Icon name="info" size="lg" /></div>
      <h2 class="serif">计划没有生成成功</h2>
      <p class="muted">{{ s.err }}</p>
      <div class="row gap-2" style="margin-top: 18px">
        <button v-if="!editing" class="btn" type="button" @click="emit('enter')">先进入，稍后再生成</button>
        <button v-else class="btn" type="button" @click="emit('back')">返回修改</button>
        <button class="btn primary" type="button" @click="generate"><Icon name="refresh" size="sm" />重试</button>
      </div>
    </div>
  </div>
</template>
