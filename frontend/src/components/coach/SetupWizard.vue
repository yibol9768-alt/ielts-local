<script setup lang="ts">
// 修改目标（PM-SPEC §1.3 末、§2.8）：复用首次使用的 ① 目标、② 时间和水平两组控件，外加“更多设置”（薄弱项、提醒、制定方式）。
// 对外接口不变：props initial / editing，emits done / cancel（diagnose 保留声明，兼容旧的嵌入方式，不再触发）。
import { computed, reactive } from "vue";
import Icon from "../ui/Icon.vue";
import TimeField from "../ui/TimeField.vue";
import GoalStep from "../welcome/GoalStep.vue";
import TimeStep from "../welcome/TimeStep.vue";
import GenerateStep from "../welcome/GenerateStep.vue";
import { WEAK_AREAS, type Plan, type Profile } from "@/lib/coach";
import { aiState } from "@/lib/ai";
import { formFromProfile } from "@/lib/firstrun";

const props = defineProps<{ initial?: Profile | null; editing?: boolean }>();
const emit = defineEmits<{ done: [plan: Plan]; cancel: []; diagnose: [] }>();
const form = reactive(formFromProfile(props.initial));
const s = reactive({ more: false, gen: false });

/** 薄弱项按科目分组（听力 3 / 阅读 4 / 写作 2 / 口语 2 / 通用 2） */
const WEAK_GROUPS = computed(() => {
  const g: [string, string[]][] = [["听力", []], ["阅读", []], ["写作", []], ["口语", []], ["通用", []]];
  for (const w of WEAK_AREAS) (g.find(([k]) => w.startsWith(k))?.[1] ?? g[4][1]).push(w);
  return g.filter(([, xs]) => xs.length);
});
const short = (w: string) => w.replace(/^(听力|阅读|写作|口语)\s*/, "") || w;
function toggleWeak(w: string) { const i = form.weak.indexOf(w); if (i >= 0) form.weak.splice(i, 1); else form.weak.push(w); }
const moreSummary = computed(() => [form.weak.length ? `薄弱项 ${form.weak.length} 个` : "没有手动加薄弱项", form.remind ? `每天 ${form.time} 提醒` : "不提醒", form.method === "rule" ? "标准方案" : "自动选择制定方式"].join(" · "));
</script>

<template>
  <div class="su">
    <div class="su-head">
      <div class="su-av"><Icon name="target" /></div>
      <h2 class="serif">{{ editing ? "修改目标" : "定一份属于你的备考计划" }}</h2>
      <p>{{ editing ? "改完后从今天起重新排计划，已经完成的练习记录都保留。" : "回答几个问题，我按你的时间把每天要做的题排好，照着做就行。" }}</p>
    </div>

    <section v-if="s.gen" class="card su-card">
      <GenerateStep :form="form" editing @done="(p) => emit('done', p)" @back="s.gen = false" />
    </section>

    <section v-else class="card su-card">
      <GoalStep :form="form" compact />
      <div class="su-div" />
      <TimeStep :form="form" compact />
      <div class="su-div" />

      <button type="button" class="su-more" :aria-expanded="s.more" @click="s.more = !s.more">
        <Icon :name="s.more ? 'chev-d' : 'chev-r'" size="sm" /><b>更多设置</b><span class="grow muted ellipsis">{{ moreSummary }}</span>
      </button>
      <div v-if="s.more" class="su-more-body">
        <div class="su-blk">
          <div class="label ws-label">想多练的地方（可选）</div>
          <p class="ws-note">练习和诊断会自动找出薄弱项；这里可以手动再加几个，被选中的题型会多排练习。</p>
          <div class="su-weak">
            <div v-for="[g, xs] in WEAK_GROUPS" :key="g" class="su-wg">
              <span class="su-wg-t">{{ g }}</span>
              <label v-for="w in xs" :key="w" class="su-ck"><input type="checkbox" :checked="form.weak.includes(w)" @change="toggleWeak(w)" /><span class="su-box"><Icon name="check" size="xs" /></span>{{ short(w) }}</label>
            </div>
          </div>
        </div>
        <div class="su-blk">
          <div class="ws-switch">
            <div class="grow"><b>每日提醒</b><p class="ws-note">应用打开时到点发系统通知；当天任务做完就不打扰。</p></div>
            <TimeField v-if="form.remind" v-model="form.time" label="提醒时间" />
            <button type="button" class="switch" :class="{ on: form.remind }" role="switch" :aria-checked="form.remind" aria-label="每日提醒" @click="form.remind = !form.remind" />
          </div>
        </div>
        <div class="su-blk">
          <div class="label ws-label">怎么定计划</div>
          <div class="seg" role="radiogroup" aria-label="怎么定计划">
            <button type="button" role="radio" :aria-checked="form.method === 'auto'" :class="{ on: form.method === 'auto' }" @click="form.method = 'auto'">自动</button>
            <button type="button" role="radio" :aria-checked="form.method === 'rule'" :class="{ on: form.method === 'rule' }" @click="form.method = 'rule'">标准方案</button>
          </div>
          <p class="ws-note" style="margin-top: 8px">{{ form.method === "rule" ? "按固定的阶段比例和各科差距分配时间，离线也能用。" : aiState.configured ? "AI 可用，这次由 AI 教练制定。" : "AI 教练现在不可用（需要登录），这次按标准方案制定。" }}</p>
        </div>
      </div>

      <footer class="ws-foot">
        <button v-if="editing" class="btn" type="button" @click="emit('cancel')">取消</button>
        <span class="grow" />
        <button class="btn primary lg" type="button" :disabled="!form.days.length" @click="s.gen = true"><Icon name="spark" size="sm" />{{ editing ? "保存并重新排计划" : "生成学习计划" }}</button>
      </footer>
    </section>
  </div>
</template>
