<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import Icon from "./ui/Icon.vue";
import markUrl from "@/assets/mark.svg";
import { allUnits, enabledPacks, examPacks, lib, loadLibrary } from "@/lib/library";
import { cs, loadCoach } from "@/lib/coach";
const route = useRoute();
const nav = computed(() => route.meta.nav as string);
const unitCount = computed(() => (lib.stamp, allUnits().length));
const active = ref(0);
const todayBadge = computed(() => { const t = cs.today?.tasks; return t?.length ? `${t.filter((x) => x.status === "done").length}/${t.length}` : ""; });
let off: (() => void) | undefined;
onMounted(() => {
  loadLibrary();
  if (route.name !== "today") loadCoach().catch(() => null);
  const jobs = new Map<string, string>();
  off = window.trainer?.bank.onProgress((j) => {
    if (["done", "cancelled"].includes(j.state)) jobs.delete(j.id); else jobs.set(j.id, j.state);
    active.value = [...jobs.values()].filter((s) => ["downloading", "verifying", "installing", "queued"].includes(s)).length;
  });
});
onBeforeUnmount(() => off?.());
const items = [
  { key: "writing", to: "/writing", icon: "pen", label: "写作" },
  { key: "speaking", to: "/speaking", icon: "mic", label: "口语" },
  { key: "vocab", to: "/vocab", icon: "words", label: "单词" },
  { key: "stats", to: "/stats", icon: "chart", label: "统计" }
];
</script>
<template>
  <aside class="sidebar">
    <div class="side-top drag" />
    <div class="brand drag">
      <img class="logo" :src="markUrl" alt="" draggable="false" />
      <div class="brand-name"><b>雅思训练</b><span>IELTS Trainer</span></div>
    </div>
    <nav class="nav">
      <RouterLink to="/today" class="nav-item" :class="{ on: nav === 'plan' }"><Icon name="target" /><span>学习计划</span><span v-if="todayBadge" class="cnt num">{{ todayBadge }}</span></RouterLink>
      <RouterLink to="/diagnosis" class="nav-item sub" :class="{ on: nav === 'diagnosis' }"><Icon name="chart" /><span>强弱项</span></RouterLink>
      <RouterLink to="/coach" class="nav-item sub" :class="{ on: nav === 'coach' }"><Icon name="chat" /><span>教练</span></RouterLink>
      <RouterLink to="/library" class="nav-item" :class="{ on: nav === 'library' }"><Icon name="book" /><span>题库</span><span v-if="unitCount" class="cnt num">{{ unitCount }}</span></RouterLink>
      <RouterLink to="/downloads" class="nav-item sub" :class="{ on: nav === 'downloads' }"><Icon name="cloud" /><span>下载中心</span><span v-if="active" class="cnt badge num">{{ active }}</span></RouterLink>
      <RouterLink v-for="it in items" :key="it.key" :to="it.to" class="nav-item" :class="{ on: nav === it.key }"><Icon :name="it.icon" /><span>{{ it.label }}</span></RouterLink>
    </nav>
    <div v-if="examPacks().length" class="side-sec">
      <div class="label">已启用题包</div>
      <div class="side-list">
        <RouterLink v-for="p in enabledPacks()" :key="p.packId" to="/settings?section=packs" class="pack-mini"><i class="dot" /><span class="ellipsis">{{ p.name }}</span></RouterLink>
        <div v-if="!enabledPacks().length" class="pack-mini muted">全部已停用</div>
      </div>
    </div>
    <div class="foot">
      <RouterLink to="/settings" class="nav-item" :class="{ on: nav === 'settings' }"><Icon name="gear" /><span>设置</span></RouterLink>
    </div>
  </aside>
</template>
<style>
/* 侧栏锁在窗口高度内：题包多时只有“已启用题包”列表自己滚，「设置」始终贴底，不会把整个窗口撑高 */
.sidebar { width: 224px; flex: none; min-height: 0; overflow: clip; background: var(--c-sidebar); border-right: 1px solid var(--c-divider); display: flex; flex-direction: column; padding: 0 12px 14px; }
.side-top { height: 44px; flex: none; margin: 0 -12px; }
.brand { display: flex; align-items: center; gap: 10px; padding: 4px 8px 18px; }
.logo { width: 30px; height: 28px; flex: none; object-fit: contain; }
.brand-name { line-height: 1.2; }
.brand-name b { display: block; font-family: var(--font-display); font-weight: 500; font-size: 17px; }
.brand-name span { font-size: var(--fs-11); color: var(--c-text-3); letter-spacing: .02em; }
.nav { display: flex; flex-direction: column; gap: 2px; }
.nav-item { display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 10px; border-radius: var(--r-md); color: var(--c-text-2); font-size: var(--fs-13); transition: background var(--dur-fast); cursor: default; }
.nav-item:hover { background: var(--c-hover); }
.nav-item .ic { color: var(--c-text-3); }
.nav-item.on { background: var(--c-surface-3); color: var(--c-text); font-weight: 500; }
.nav-item.on .ic { color: var(--c-text); }
.nav-item.sub { height: 32px; padding-left: 36px; font-size: var(--fs-12); }
.nav-item.sub .ic { width: 14px; height: 14px; }
.nav-item .cnt { margin-left: auto; font-size: var(--fs-11); color: var(--c-text-3); font-weight: 400; }
.nav-item .cnt.badge { min-width: 18px; height: 18px; border-radius: 9px; background: var(--c-primary-fill); color: #fff; display: grid; place-items: center; padding: 0 5px; }
.side-sec { margin-top: 26px; padding: 0 10px; min-height: 0; flex: 0 1 auto; display: flex; flex-direction: column; }
.side-sec .label { margin-bottom: 6px; flex: none; }
.side-list { min-height: 0; overflow-y: auto; margin: 0 -10px; padding: 0 10px; }
.pack-mini { display: flex; align-items: center; gap: 8px; font-size: var(--fs-12); color: var(--c-text-2); padding: 4px 0; cursor: default; }
.pack-mini:hover { color: var(--c-text); }
.pack-mini .dot { color: var(--c-correct); }
.sidebar .foot { margin-top: auto; flex: none; padding-top: 8px; }
.brand, .nav, .side-top { flex: none; }
</style>
