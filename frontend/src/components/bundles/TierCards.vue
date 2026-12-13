<script setup lang="ts">
// 题库三档卡片（题包页 mode="action"：每张卡自带按钮；首次向导 mode="pick"：单选，外面的按钮负责下载）。
// 精简版：桌面每档有档名、描述、体积与动作；网页版题目在服务器上，不展示 0 MB、「已安装」或无效下载按钮。
import { computed } from "vue";
import Icon from "../ui/Icon.vue";
import { bytes } from "@/lib/format";
import { gb, tierAction, tierLine, type TierInfo, type TierProgress, type TierSummary } from "@/lib/bundles";
import { IS_WEB } from "@/web/session";

const props = withDefaults(defineProps<{ sum: TierSummary; progress?: Record<string, TierProgress>; mode?: "action" | "pick"; picked?: string; recommend?: string; disabled?: boolean; web?: boolean }>(), { mode: "action", progress: () => ({}), picked: "", recommend: "starter", disabled: false, web: undefined });
const emit = defineEmits<{ get: [t: TierInfo]; pick: [id: string] }>();

const isWeb = computed(() => props.web ?? (IS_WEB || Boolean((window.trainer as any)?.web)));
const prog = (t: TierInfo) => props.progress[t.bundle.id];
const busy = (t: TierInfo) => { const p = prog(t); return !!p && p.state !== "idle"; };
const act = (t: TierInfo) => tierAction(props.sum, t);
const isCurrent = (t: TierInfo) => !isWeb.value && props.sum.level === t.index;
const STATE: Record<string, string> = { queued: "排队中", verifying: "正在校验", installing: "正在安装", paused: "已暂停", error: "出错了" };
function progText(p: TierProgress) {
  const n = `${p.done}/${p.count} 个`;
  if (p.state === "downloading") return `${p.pct.toFixed(0)}% · ${n}${p.speed ? ` · ${bytes(p.speed)}/s` : ""}`;
  if (p.state === "error") return p.error || "下载出错";
  return `${STATE[p.state] || p.state} · ${n}`;
}
const pickText = (t: TierInfo) => {
  if (isWeb.value) return t.packs.length ? "在线可用" : "暂未开放";
  const a = act(t);
  return a === "installed" ? "已安装" : a === "update" ? `更新 ${gb(t.needBytes)}` : t.needBytes < t.totalBytes ? `还需 ${gb(t.needBytes)}` : "";
};
const sizeText = (t: TierInfo) => (!isWeb.value && t.totalBytes > 0 ? gb(t.totalBytes) : "");
// 按钮一行：动作 + 要下载的量
const BTN: Record<string, string> = { download: "下载", upgrade: "升级", fill: "补齐", update: "更新" };
</script>

<template>
  <div class="tc-grid" :class="[mode, { web: isWeb }]" :role="mode === 'pick' ? 'radiogroup' : 'list'" :aria-label="mode === 'pick' ? '选择题库档位' : '题库档位'">
    <article
      v-for="t in sum.tiers" :key="t.bundle.id" class="tc-card card" :role="mode === 'pick' ? 'radio' : 'listitem'" :data-tier="t.bundle.id"
      :class="{ cur: isCurrent(t), on: mode === 'pick' && picked === t.bundle.id, done: isWeb ? t.packs.length > 0 : act(t) === 'installed' }"
      :tabindex="mode === 'pick' ? 0 : undefined" :aria-checked="mode === 'pick' ? picked === t.bundle.id : undefined"
      @click="mode === 'pick' && emit('pick', t.bundle.id)" @keydown.enter.space.prevent="mode === 'pick' && emit('pick', t.bundle.id)"
    >
      <header class="tc-head">
        <h3 class="serif">{{ t.bundle.name }}</h3>
        <span v-if="t.bundle.id === recommend" class="tc-badge">推荐</span>
        <span v-if="mode === 'pick'" class="tc-radio" aria-hidden="true"><Icon v-if="picked === t.bundle.id" name="check" size="xs" /></span>
      </header>
      <p class="tc-sum">{{ mode === "pick" ? tierLine(t, sum.tiers[t.index - 1]) || t.bundle.summary : t.bundle.summary || "" }}</p>
      <p v-if="!isWeb" class="tc-size num">{{ sizeText(t) }}</p>
      <div class="tc-act">
        <template v-if="mode === 'pick'">
          <span v-if="pickText(t)" class="tc-pick num" :class="{ ok: isWeb ? t.packs.length > 0 : act(t) === 'installed' }"><Icon v-if="isWeb ? t.packs.length > 0 : act(t) === 'installed'" name="check" size="xs" />{{ pickText(t) }}</span>
        </template>
        <template v-else-if="isWeb">
          <span v-if="t.packs.length" class="tc-ok"><Icon name="check" size="sm" />在线可用</span>
          <span v-else class="tc-pick">暂未开放</span>
        </template>
        <template v-else-if="busy(t)">
          <div class="tc-prog">
            <div class="bar" :class="{ ok: prog(t)!.state === 'installing' || prog(t)!.state === 'verifying' }"><i :style="{ width: prog(t)!.pct + '%' }" /></div>
            <div class="tc-prog-line num"><span :class="{ err: prog(t)!.state === 'error' }">{{ progText(prog(t)!) }}</span>
              <button v-if="prog(t)!.state === 'paused' || prog(t)!.state === 'error'" type="button" class="btn sm" :disabled="disabled" @click="emit('get', t)"><Icon :name="prog(t)!.state === 'error' ? 'refresh' : 'play'" size="xs" />{{ prog(t)!.state === "error" ? "重试" : "继续" }}</button>
            </div>
          </div>
        </template>
        <span v-else-if="act(t) === 'installed'" class="tc-ok"><Icon name="check" size="sm" />已安装</span>
        <button v-else-if="act(t) === 'unavailable'" type="button" class="btn" disabled><Icon name="lock" size="sm" />暂不可下载</button>
        <button v-else type="button" class="btn tc-btn" :class="{ primary: act(t) !== 'upgrade' || t.index === sum.level + 1 }" :disabled="disabled" @click="emit('get', t)">
          <Icon :name="act(t) === 'update' ? 'refresh' : 'download'" size="sm" />
          {{ BTN[act(t)] || "下载" }} <span class="num">{{ gb(t.needBytes) }}</span>
        </button>
      </div>
    </article>
  </div>
</template>

<style>
/* 三列子网格：桌面每张卡占 4 行（档名 / 描述 / 体积 / 按钮），网页版无体积占 3 行，共用行高（旧内核退回 flex 列） */
.tc-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: repeat(4, auto); column-gap: 12px; row-gap: 0; }
.tc-grid.web { grid-template-rows: repeat(3, auto); }
.tc-card { grid-row: span 4; display: grid; grid-template-rows: subgrid; row-gap: 6px; padding: 14px 16px; position: relative; transition: border-color var(--dur-fast), box-shadow var(--dur-fast); }
.tc-grid.web .tc-card { grid-row: span 3; }
@supports not (grid-template-rows: subgrid) { .tc-card { display: flex; flex-direction: column; gap: 6px; } .tc-act { margin-top: auto; } }
.tc-card.cur { border-color: color-mix(in srgb, var(--c-correct-text) 45%, var(--c-divider)); }
.tc-grid.pick .tc-card { cursor: pointer; }
.tc-grid.pick .tc-card:hover { border-color: color-mix(in srgb, var(--c-primary) 35%, var(--c-divider)); }
.tc-grid.pick .tc-card.on { border-color: var(--c-primary); box-shadow: 0 0 0 1px var(--c-primary) inset; }
.tc-card:focus-visible { outline: 2px solid var(--c-primary); outline-offset: 2px; }
.tc-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.tc-head h3 { font-size: 17px; font-weight: 500; margin: 0; }
.tc-badge { font-size: var(--fs-11); font-weight: 600; padding: 1px 7px; border-radius: 999px; background: var(--c-primary-soft); color: var(--c-primary-text); }
.tc-radio { margin-left: auto; width: 18px; height: 18px; border-radius: 50%; border: 1.5px solid var(--c-text-3); display: inline-grid; place-items: center; flex: none; }
.tc-card.on .tc-radio { border-color: var(--c-primary-fill); background: var(--c-primary-fill); color: var(--c-on-primary); }
.tc-sum { font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.55; margin: 0; }
.tc-size { margin: 0; font-size: var(--fs-12); color: var(--c-text-3); }
.tc-act { display: flex; align-items: center; min-height: 32px; margin-top: 4px; }
.tc-btn { width: 100%; justify-content: center; }
/* 首次向导主按钮里的体积（PackStep 用） */
.tc-bsize { font-weight: 400; opacity: .85; padding-left: 7px; margin-left: 2px; border-left: 1px solid color-mix(in srgb, currentColor 35%, transparent); }
.tc-ok { display: inline-flex; align-items: center; min-height: 32px; gap: 5px; color: var(--c-correct-text); font-size: var(--fs-13); font-weight: 500; }
.tc-pick { font-size: var(--fs-12); color: var(--c-text-3); display: inline-flex; align-items: center; min-height: 28px; gap: 4px; }
.tc-pick.ok { color: var(--c-correct-text); }
.tc-grid.pick .tc-act { min-height: 0; margin-top: 0; }
.tc-prog { width: 100%; }
.tc-prog-line { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: var(--fs-12); color: var(--c-text-2); min-height: 24px; }
.tc-prog-line .err { color: var(--c-wrong-text); }
/* 手机竖屏：单列，每张卡自己一套行 */
@media (max-width: 720px) {
  .tc-grid { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; row-gap: 10px; }
  .tc-card { grid-row: auto; display: flex; flex-direction: column; gap: 6px; padding: 14px; }
  .tc-btn, .tc-act .btn { min-height: 44px; }
}
</style>
