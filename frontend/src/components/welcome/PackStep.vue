<script setup lang="ts">
// ④ 选题库档位（docs/BUNDLES.md）：入门版 / 进阶版 / 完整版三选一，默认推荐入门版；高一档包含低一档，升级只补差额。
// 「下载 X 并继续」把该档还缺的和落后版本的包交给上层（新主进程整档入队，旧主进程逐包下）；已装够就直接「继续」。
// 单个题包不在这里挑，进入应用后在「题包」页底部「高级：查看全部题包」里。
import { computed, ref, watch } from "vue";
import Icon from "../ui/Icon.vue";
import TierCards from "../bundles/TierCards.vue";
import { lib } from "@/lib/library";
import { contentsOf, defaultTier, gb, resolveBundles, tierAction, tierStatus, type Installed } from "@/lib/bundles";
import type { GoalForm } from "@/lib/firstrun";
import { IS_WEB } from "@/web/session";

const props = defineProps<{ packs: BankPack[]; bundles?: BankBundleInfo[]; jobs: Record<string, BankJob>; started: string[]; offline: boolean; loading: boolean; busy?: boolean; error?: string; form: GoalForm | null }>();
const emit = defineEmits<{ download: [p: BankPack]; next: [toStart: BankPack[], tier?: string]; back: []; retry: [] }>();

const isWeb = computed(() => IS_WEB || Boolean((window.trainer as any)?.web));
const defs = computed(() => resolveBundles(props.bundles, props.packs));
// 首次向导里正在下的包也算“已装”（不会重复下）；网页版题目都在服务器上，直接展示当前在线题库内容
const installedMap = computed<Installed>(() => {
  const m: Installed = Object.fromEntries(lib.packs.map((p) => [p.packId, String(p.version)]));
  if (isWeb.value) {
    for (const p of props.packs) m[p.id] = String(p.version);
    return m;
  }
  for (const id of props.started) { const p = props.packs.find((x) => x.id === id); if (p && m[id] == null && props.jobs[id]?.state !== "error" && props.jobs[id]?.state !== "cancelled") m[id] = String(p.version); }
  return m;
});
const sum = computed(() => (props.packs.length ? tierStatus(defs.value, props.packs, installedMap.value) : null));
const webContents = computed(() => (isWeb.value ? contentsOf(props.packs) : []));
const webHasReading = computed(() => webContents.value.some((c) => c.key === "reading" || c.key === "mock"));
const webHasListening = computed(() => webContents.value.some((c) => c.key === "listening" || c.key === "mock"));
const webMissingNote = computed(() => {
  if (!isWeb.value || !props.packs.length) return "";
  if (webHasReading.value && webHasListening.value) return "";
  if (webHasReading.value) return "当前在线题库暂缺听力题目，不影响先开始阅读练习。";
  if (webHasListening.value) return "当前在线题库暂缺阅读题目，不影响先开始听力练习。";
  return webContents.value.length ? "当前在线题库暂缺阅读和听力题目，可先练习已上线的其他科目。" : "";
});
const webScopeSummary = computed(() => {
  if (!props.packs.length) return "";
  if (webHasReading.value && webHasListening.value) return "阅读、听力等在线题目已就绪，无需下载，点「继续」即可生成计划。";
  if (webHasReading.value) return "在线阅读题目已就绪，无需下载，点「继续」即可生成计划。";
  if (webHasListening.value) return "在线听力题目已就绪，无需下载，点「继续」即可生成计划。";
  return `当前服务器已提供 ${props.packs.length} 个在线题包，无需下载，点「继续」即可生成计划。`;
});
const pick = ref("");
// 默认：已装满某档就选那档（直接继续）；装了一部分就选那档（补齐）；什么都没装推荐入门版
watch(sum, (v) => { if (!v || (pick.value && v.tiers.some((t) => t.bundle.id === pick.value))) return; pick.value = v.level >= 0 ? v.tiers[v.level].bundle.id : v.partial?.bundle.id || defaultTier(defs.value); }, { immediate: true });
const tier = computed(() => sum.value?.tiers.find((t) => t.bundle.id === pick.value) || null);
const need = computed(() => (isWeb.value ? [] : tier.value ? [...tier.value.missing, ...tier.value.outdated] : []));
const primaryText = computed(() => {
  const t = tier.value; if (!t) return "继续";
  if (!need.value.length) return "继续";
  const a = sum.value ? tierAction(sum.value, t) : "download";
  return a === "fill" ? `补齐${t.bundle.name}并继续` : a === "update" ? `更新${t.bundle.name}并继续` : `下载${t.bundle.name}并继续`;
});
const emptyState = computed(() => {
  if (props.offline) {
    return isWeb.value
      ? { icon: "offline", title: "暂时连不上服务器", body: props.error || "请检查网络连接后点击重试。" }
      : { icon: "offline", title: "连不上题库服务", body: props.error || "已装的题包照常能用。联网后在「题包」页下载。" };
  }
  if (props.error) {
    return { icon: "info", title: "题库暂时加载失败", body: props.error };
  }
  return isWeb.value
    ? { icon: "book", title: "当前题库正在准备中", body: "网页版题目由服务器统一提供，无需手动下载。题库上线后点击重试即可开始练习。" }
    : { icon: "book", title: "暂时没有可下载的题包", body: "题库目录目前为空，请稍后重试；已装到本机的题包仍可正常练习。" };
});
function onRetry() { if (props.loading) return; emit("retry"); }
function go() { if (props.busy || (props.loading && !props.packs.length)) return; emit("next", need.value, need.value.length ? pick.value : undefined); }
function skip() { if (props.busy) return; emit("next", []); }
</script>

<template>
  <div class="ws ws-wide pk-tiers">
    <header class="ws-head">
      <h1 class="serif">选一个题库档位</h1>
      <p v-if="isWeb">网页版题目都在服务器上，无需下载或安装题包，确认当前在线题库内容后直接继续即可。</p>
      <p v-else>高一档包含低一档的全部内容。入门版够第一周用；以后在「题包」页一键升级，只补差额。装到本机后断网也能练。</p>
    </header>

    <div v-if="loading && !packs.length" class="pk-tier-skel"><div v-for="i in 3" :key="i" class="skel" /></div>

    <div v-else-if="offline || error || !packs.length" class="pk-box pk-empty" role="status">
      <Icon :name="emptyState.icon" size="lg" />
      <b>{{ emptyState.title }}</b>
      <p>{{ emptyState.body }}</p>
      <button class="btn" type="button" :disabled="loading" @click="onRetry"><Icon name="refresh" size="sm" />{{ loading ? "正在重试…" : "重试" }}</button>
    </div>

    <div v-else-if="isWeb" class="pk-tier-wrap">
      <section class="card pk-web-ready" aria-label="当前在线题库">
        <header class="pk-web-head">
          <span class="pk-web-ic"><Icon name="cloud" size="sm" /></span>
          <div class="grow">
            <h2 class="serif">在线题库已就绪</h2>
            <p class="pk-web-sub">{{ webScopeSummary }}</p>
          </div>
          <span class="tc-ok"><Icon name="check" size="xs" />在线可用</span>
        </header>
        <ul v-if="webContents.length" class="pk-web-chips">
          <li v-for="c in webContents" :key="c.key" class="pk-web-chip num">
            <span>{{ c.label }}</span>{{ " " }}<b>{{ c.n.toLocaleString("en-US") }} {{ c.unit }}</b>
          </li>
        </ul>
        <p v-if="webMissingNote" class="pk-web-note"><Icon name="info" size="xs" />{{ webMissingNote }}</p>
      </section>
      <p class="pk-tier-note num"><Icon name="info" size="xs" />当前服务器已提供 {{ packs.length }} 个在线题包，无需下载，点「继续」即可生成计划。</p>
    </div>

    <div v-else-if="sum" class="pk-tier-wrap">
      <TierCards :sum="sum" mode="pick" :picked="pick" :recommend="defaultTier(defs)" :web="false" @pick="(id) => (pick = id)" />
      <p v-if="sum.installedAny" class="pk-tier-note num"><Icon name="info" size="xs" />{{ sum.label }}，已有的不会重复下载。</p>
    </div>

    <footer class="ws-foot">
      <button class="btn ghost" type="button" :disabled="busy" @click="emit('back')"><Icon name="chev-l" size="sm" />上一步</button>
      <span class="grow" />
      <button v-if="need.length" class="btn ghost pk-skip" type="button" :disabled="busy" @click="skip">先不下载</button>
      <button class="btn primary lg pk-go" type="button" :disabled="(loading && !packs.length) || busy" @click="go"><Icon v-if="need.length" name="download" size="sm" />{{ primaryText }}<span v-if="need.length" class="tc-bsize num">{{ gb(tier!.needBytes) }}</span><Icon v-if="!need.length" name="chev-r" size="sm" /></button>
    </footer>
  </div>
</template>

<style>
.pk-tier-wrap { margin-top: 26px; }
.pk-tier-skel { margin-top: 26px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.pk-tier-skel .skel { height: 130px; border-radius: var(--r-lg); }
.pk-tier-note { display: flex; align-items: center; gap: 6px; justify-content: center; flex-wrap: wrap; margin-top: 12px; font-size: var(--fs-12); color: var(--c-text-3); text-align: center; }
.pk-web-ready { padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; border-color: color-mix(in srgb, var(--c-correct-text) 35%, var(--c-border)); }
.pk-web-head { display: flex; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.pk-web-ic { width: 34px; height: 34px; border-radius: 10px; background: var(--c-correct-soft); color: var(--c-correct-text); display: grid; place-items: center; flex: none; }
.pk-web-head h2 { font-size: 18px; font-weight: 500; margin: 0; }
.pk-web-sub { font-size: var(--fs-13); color: var(--c-text-2); line-height: 1.55; margin-top: 3px; }
.pk-web-chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.pk-web-chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 11px; border-radius: 10px; background: var(--c-bg); border: 1px solid var(--c-divider); font-size: var(--fs-13); color: var(--c-text-2); }
.pk-web-chip b { font-weight: 600; color: var(--c-text); }
.pk-web-note { display: flex; align-items: flex-start; gap: 6px; margin: 0; padding: 9px 12px; border-radius: 10px; background: var(--c-bg); font-size: var(--fs-12); color: var(--c-text-2); line-height: 1.55; }
.pk-web-note .ic { flex: none; margin-top: 2px; color: var(--c-text-3); }
@media (max-width: 720px) {
  .pk-tier-wrap, .pk-tier-skel { margin-top: 18px; }
  .pk-tier-skel { grid-template-columns: minmax(0, 1fr); }
  .pk-tier-skel .skel { height: 110px; }
  .pk-web-ready { padding: 14px; }
  .pk-tiers .ws-foot .pk-go { order: 3; flex: 1 0 100%; justify-content: center; }
}
</style>
