<script setup lang="ts">
// 题包：唯一的题包管理处。上面三档一键下载（入门版 ⊂ 进阶版 ⊂ 完整版，docs/BUNDLES.md）；单包下载、启停、删除、从文件导入收在底部「高级」里
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api } from "@/lib/api";
import { bytes, shortDate } from "@/lib/format";
import { catIcon, catRank, importPackFile, lib, loadLibrary, loadPacks, normCat, PACK_CATS, packCat, type PackEntry } from "@/lib/library";
import { confirmDialog, toast } from "@/lib/overlay";
import { loadVocab, vs } from "@/lib/vocab/store";
import { reveal } from "@/lib/scroll";
import TierCards from "@/components/bundles/TierCards.vue";
import { gb, resolveBundles, tierProgress, tierStatus, type BankBundle, type Installed, type TierInfo, type TierProgress } from "@/lib/bundles";

const bridge = window.trainer?.bank;
const route = useRoute();
// ?cat=阅读,听力 可以同时预筛多个分类（阅读·听力页的“装更多题包”）；旧链接 ?cat=词表 → 单词书
const catsOf = (q: unknown) => { const v = String(q || "").split(",").map((x) => normCat(x.trim())).filter((x) => x && x !== "全部"); return v.length ? v : ["全部"]; };
const s = reactive({
  loading: true, ok: false, offline: false, error: "", packs: [] as BankPack[], jobs: {} as Record<string, BankJob>, cats: catsOf(route.query.cat)
});
watch(() => route.query.cat, (v) => { s.cats = catsOf(v); });
const importing = ref(false);
const advOpen = ref(route.query.import === "1");
// 「高级：查看全部题包」默认收起；从阅读·听力页带 ?cat= 进来（找某一类单包）时展开
const allOpen = ref(!!route.query.cat || route.query.all === "1");
const bundleDefs = ref<BankBundle[] | null>(null);
const bstat = reactive<Record<string, BankBundleStatus>>({});
/** 这次由档位按钮发起的单包下载：完成时不逐个弹提示，整档装好再说一声 */
const runIds = reactive<Record<string, string>>({});
async function refresh() {
  s.loading = true;
  await loadPacks().catch(() => null);
  if (!bridge) { s.loading = false; s.ok = false; s.error = "当前环境读不到题包目录（需要在应用里打开）"; return; }
  try {
    const r = await bridge.catalog();
    s.ok = r.ok; s.offline = !!r.offline; s.error = explainErr(r.error, r.code); s.packs = r.packs || [];
    bundleDefs.value = resolveBundles(r.bundles, s.packs);
    for (const j of r.jobs || []) s.jobs[j.id] = j;
  } catch (e: any) { s.ok = false; s.error = e?.message || "读不到题包目录"; }
  finally { s.loading = false; }
  if (bridge?.bundleStatus) { try { const b = await bridge.bundleStatus(); if (b.ok) for (const x of b.bundles) bstat[x.id] = x; } catch { /* 旧主进程 */ } }
}
let off: (() => void) | undefined;
let offB: (() => void) | undefined;
onMounted(async () => {
  const ready = refresh();
  off = bridge?.onProgress(async (j) => {
    if (j.state === "cancelled") { delete s.jobs[j.id]; return; }
    s.jobs[j.id] = j;
    if (j.state === "done") {
      const run = runIds[j.id];
      if (!run) toast(`「${j.name}」已安装，可以开始练习了`, "ok");
      delete s.jobs[j.id]; delete runIds[j.id];
      await loadPacks(); loadLibrary(true); if (vs.loaded) loadVocab(true);
      if (run && !Object.values(runIds).includes(run) && !bstat[run]) toast(`「${tierName(run)}」已装好，可以开始练习了`, "ok");
    } else if (j.state === "error" && !runIds[j.id]) toast(`「${j.name}」下载失败：${j.error}`, "error");
  });
  offB = bridge?.onBundleProgress?.(async (b) => {
    const prev = bstat[b.id]?.state;
    bstat[b.id] = b;
    if (b.state === "done" && prev && prev !== "done") { toast(`「${tierName(b.id)}」已装好，可以开始练习了`, "ok"); await loadPacks(); loadLibrary(true); if (vs.loaded) loadVocab(true); }
    else if (b.state === "error" && prev !== "error") toast(`「${tierName(b.id)}」下载出错：${b.error || "未知原因"}`, "error");
  });
  if (advOpen.value) { await ready; await nextTick(); reveal(document.getElementById("dl-import"), { block: "start", behavior: "smooth", margin: 20 }); }
});
onBeforeUnmount(() => { off?.(); offB?.(); });

const installed = (id: string) => lib.packs.find((p) => p.packId === id);
type Row = { pack: BankPack; cat: string; state: "locked" | "none" | "job" | "installed" | "update"; job?: BankJob };
const allRows = computed<Row[]>(() => s.packs.map((p, i) => ({ p, i })).sort((a, b) => catRank(packCat(a.p)) - catRank(packCat(b.p)) || a.i - b.i).map(({ p }) => {
  const job = s.jobs[p.id];
  const inst = installed(p.id);
  const cat = packCat(p);
  if (job && job.state !== "done") return { pack: p, cat, state: "job", job };
  if (p.locked) return { pack: p, cat, state: "locked" };
  if (inst) return { pack: p, cat, state: String(inst.version) === String(p.version) ? "installed" : "update" };
  return { pack: p, cat, state: "none" };
}));
const showAll = computed(() => s.cats.includes("全部"));
const rows = computed(() => allRows.value.filter((r) => showAll.value || s.cats.includes(r.cat)));
// 分组显示（全部或多选时按类加小标题）
const groups = computed(() => {
  const g: { cat: string; rows: Row[] }[] = [];
  for (const r of rows.value) { const last = g[g.length - 1]; if (last?.cat === r.cat) last.rows.push(r); else g.push({ cat: r.cat, rows: [r] }); }
  return g;
});
const cats = computed(() => ["全部", ...PACK_CATS.filter((c) => allRows.value.some((r) => r.cat === c)), ...(allRows.value.some((r) => r.cat === "其他") ? ["其他"] : [])]);
const catCount = (c: string) => (c === "全部" ? allRows.value.length : allRows.value.filter((r) => r.cat === c).length);
const localOnly = computed(() => lib.packs.filter((p) => !s.packs.some((x) => x.id === p.packId)).sort((a, b) => catRank(packCat(a)) - catRank(packCat(b))));
// 题库下载的包，安装来源是下载用的临时文件（xxx.ieltspack.part），不给用户看文件名
const sourceOf = (f?: string) => (!f ? "本机文件" : /\.ieltspack\.part$/i.test(f) ? "下载安装" : `本机文件 ${f}`);
const updates = computed(() => allRows.value.filter((r) => r.state === "update").length);
// 本机占用：主进程给 installedBytes（解压后实际大小）；旧版主进程只有 mediaBytes
const sizeOf = (p?: PackEntry) => (p ? (Number.isFinite(p.installedBytes) ? Number(p.installedBytes) : p.mediaBytes || 0) : 0);
const totalSize = computed(() => lib.packs.reduce((a, p) => a + sizeOf(p), 0));

// 题包已全部公开，目录和下载都不需要登录；AI 需要登录（设置 → 账号）
function explainErr(e?: string, code?: string | null) {
  if (!e && !code) return "";
  if (code === "RATE_LIMITED" || /429/.test(e || "")) return "请求太频繁，请几分钟后再试";
  return e || "题包目录出错了";
}
async function download(p: BankPack) {
  const r = await bridge!.download(JSON.parse(JSON.stringify(p)));
  if (!r.ok) toast(r.error || "无法开始下载", "error");
  else if (r.job) s.jobs[p.id] = r.job;
}
async function toggle(packId: string, enabled: boolean) {
  try { await api.put(`/local/packs/${encodeURIComponent(packId)}`, { enabled }); await loadPacks(); loadLibrary(true); if (vs.loaded) loadVocab(true); toast(enabled ? "已启用" : "已停用，里面的题目暂时不会出现", "ok"); }
  catch (e: any) { toast(e.message, "error"); }
}
async function remove(packId: string, name: string) {
  if (!(await confirmDialog({ title: `删除「${name}」？`, body: "题包文件会从本机删除，做题记录和笔记保留。之后可以在这里重新下载。", ok: "删除", danger: true }))) return;
  try { await api.del(`/local/packs/${encodeURIComponent(packId)}`); await loadPacks(); loadLibrary(true); if (vs.loaded) loadVocab(true); toast("已删除", "ok"); }
  catch (e: any) { toast(e.message, "error"); }
}
async function importFile() {
  importing.value = true;
  try { const r = await importPackFile(); if (r) toast(`已导入「${r.name}」${r.units ? `（${r.units} 篇）` : ""}`, "ok"); }
  catch (e: any) { toast(e.message, "error", { ms: 8000 }); }
  finally { importing.value = false; }
}
const pctOf = (j: BankJob) => (j.total ? Math.min(100, (j.received / j.total) * 100) : 0);
const stateText: Record<string, string> = { queued: "准备中…", verifying: "正在检查文件…", installing: "正在安装…", paused: "已暂停", error: "出错了" };
// 本机题包的内容量：阅读听力按篇，写作按题，口语按话题，词书按词（纯展示）
const contentOf = (c: Record<string, number> = {}) => [
  c.speakingTopics ? `${c.speakingTopics} 个话题` : c.units ? `${c.units} 篇` : "",
  c.writingUnits ? `${c.writingUnits} 道写作题` : "", (c.vocabEntries ?? c.vocabularyWords) ? `${c.vocabEntries ?? c.vocabularyWords} 词` : ""
].filter(Boolean);
const localMeta = (p: PackEntry) => [...contentOf(p.counts), sizeOf(p) ? bytes(sizeOf(p)) : "", sourceOf(p.importedFrom)].filter(Boolean).join(" · ");
// 目录行的内容量：按分类选量词（目录里词书的 unitCount 是 0，不显示）
function unitText(r: Row) {
  const n = r.pack.unitCount || 0; if (!n) return "";
  const c = r.cat;
  if (c === "写作") return `${n} 题`;
  if (c === "口语") return /part\s*2|题卡/i.test(r.pack.id + r.pack.name) ? `${n} 张题卡` : `${n} 个话题`;
  if (c === "听力词表") return `${n} 段`;
  if (c === "单词书") return `${n} 词`;
  return `${n} 篇`;
}
const pickCat = (c: string) => { s.cats = [c]; };

// ---------------------------------------------------------------- 三档
const installedMap = computed<Installed>(() => Object.fromEntries(lib.packs.map((p) => [p.packId, String(p.version)])));
const tiers = computed(() => (bundleDefs.value && s.packs.length ? tierStatus(bundleDefs.value, s.packs, installedMap.value) : null));
const tierName = (id: string) => bundleDefs.value?.find((b) => b.id === id)?.name || id;
const tierProg = computed<Record<string, TierProgress>>(() => Object.fromEntries((tiers.value?.tiers || []).map((t) => [t.bundle.id, tierProgress(t, installedMap.value, s.jobs, bstat[t.bundle.id])])));
const tierBusy = ref(false);
async function getTier(t: TierInfo) {
  if (!bridge) return;
  tierBusy.value = true;
  try {
    if (bridge.installBundle) {
      const r = await bridge.installBundle(t.bundle.id);
      if (!r.ok) { toast(r.error || "无法开始下载", "error"); return; }
      if (r.bundle) bstat[t.bundle.id] = r.bundle;
    } else {
      // 旧主进程：逐包下载累计清单里缺的和落后版本的
      for (const p of [...t.missing, ...t.outdated]) { if (s.jobs[p.id] && !["error", "paused"].includes(s.jobs[p.id].state)) continue; runIds[p.id] = t.bundle.id; await download(p); }
    }
    toast(`开始下载「${t.bundle.name}」，需要 ${gb(t.needBytes)}`, "ok");
  } finally { tierBusy.value = false; }
}
</script>

<template>
  <div class="dl">
    <div class="toolbar drag"><h1 class="serif">题包</h1><span class="grow" />
      <button class="btn sm" :disabled="s.loading" @click="refresh"><Icon name="refresh" size="sm" />刷新</button>
    </div>
    <div class="dl-scroll">
      <div class="dl-inner">
        <div class="dl-hero">
          <div class="grow">
            <h2 class="serif">题包</h2>
            <p class="muted-2">选一档一键下载，高一档包含低一档的全部内容，升级只补差额。装到本机后断网也能练，单个题包的修订会自动更新。</p>
            <p v-if="lib.packs.length" class="dl-sum num"><b v-if="tiers" class="dl-tierlabel">{{ tiers.label }}</b><template v-if="tiers"> · 本机 </template><template v-else>已装 </template>{{ lib.packs.length }} 个题包<template v-if="totalSize"> · 共 {{ bytes(totalSize) }}</template><template v-if="lib.packs.some((p) => !p.enabled)"> · {{ lib.packs.filter((p) => !p.enabled).length }} 个已停用</template></p>
          </div>
          <div class="src-chip" :class="{ ok: s.ok, bad: !s.ok && !s.loading }">
            <Icon :name="s.ok ? 'cloud' : 'offline'" size="sm" />
            <span v-if="s.loading">正在连接…</span>
            <span v-else-if="s.ok">题包目录已连接</span>
            <span v-else>{{ s.error || "无法连接" }}</span>
          </div>
        </div>

        <section v-if="s.ok && tiers" class="dl-tiers">
          <TierCards :sum="tiers" :progress="tierProg" :disabled="tierBusy || !bridge" @get="getTier" />
          <p v-if="tiers.partial" class="dl-tiernote"><Icon name="info" size="xs" />{{ tiers.partial.bundle.name }}已装一部分，「补齐」只下还缺的 {{ tiers.partial.missing.length }} 个题包。</p>
        </section>

        <section v-if="s.ok && s.packs.length" class="dl-all">
          <button class="dl-adv-toggle dl-all-toggle" :aria-expanded="allOpen" @click="allOpen = !allOpen"><Icon :name="allOpen ? 'chev-d' : 'chev-r'" size="sm" />高级：查看全部题包<span class="num">（{{ s.packs.length }} 个）</span><span v-if="updates" class="tag primary">{{ updates }} 个有更新</span></button>
          <p v-if="allOpen" class="dl-all-note muted-2">一般不用管这里。想单独下载、停用或删除某个题包时再用。</p>
        </section>

        <div v-if="s.packs.length && allOpen" class="row gap-3 dl-filter">
          <div class="seg dl-cats"><button v-for="c in cats" :key="c" :class="{ on: s.cats.includes(c) }" @click="pickCat(c)">{{ c }}<em class="num">{{ catCount(c) }}</em></button></div>
        </div>

        <div v-if="s.loading && !s.packs.length" class="card dl-list">
          <div v-for="i in 3" :key="i" class="dl-row"><div class="pack-ic skel" /><div><div class="skel" style="height: 14px; width: 40%" /><div class="skel" style="height: 11px; width: 70%; margin-top: 8px" /></div><span /></div>
        </div>
        <EmptyState v-else-if="!s.ok" icon="offline" title="读不到题包目录，已装的题包照常能用"
          :body="`${s.offline ? '可能没有联网。' : s.error + '。'}联网后再来这里下载新的题包；一直连不上请联系客服。`">
          <button class="btn primary" @click="refresh"><Icon name="refresh" size="sm" />重试</button>
        </EmptyState>
        <template v-else-if="s.ok && allOpen">
          <div v-for="g in groups" :key="g.cat" class="dl-group">
            <h3 v-if="groups.length > 1" class="dl-gh"><Icon :name="catIcon(g.cat)" size="sm" />{{ g.cat }}<span class="muted num">{{ g.rows.length }}</span></h3>
            <div class="card dl-list">
              <div v-for="r in g.rows" :key="r.pack.id" class="dl-row" :data-pack="r.pack.id">
                <div class="pack-ic"><Icon :name="catIcon(r.cat)" /></div>
                <div class="dl-meta">
                  <div class="row gap-2"><b>{{ r.pack.name }}</b><span class="tag">v{{ r.pack.version }}</span></div>
                  <p v-if="r.pack.description" class="desc">{{ r.pack.description }}</p>
                  <p class="meta num">{{ r.cat }}<template v-if="unitText(r)"> · {{ unitText(r) }}</template> · {{ bytes(r.pack.sizeBytes) }}<template v-if="r.pack.updatedAt"> · 更新于 {{ shortDate(r.pack.updatedAt) }}</template><template v-if="installed(r.pack.id) && !installed(r.pack.id)?.enabled"> · 已停用</template></p>
                  <div v-if="r.state === 'job' && r.job" class="job">
                    <div class="bar" :class="{ ok: r.job.state === 'verifying' || r.job.state === 'installing' }"><i :style="{ width: pctOf(r.job) + '%' }" /></div>
                    <div class="row job-line num">
                      <span v-if="r.job.state === 'downloading'">{{ bytes(r.job.received) }} / {{ bytes(r.job.total) }} · {{ pctOf(r.job).toFixed(0) }}%<template v-if="r.job.speed"> · {{ bytes(r.job.speed) }}/s</template></span>
                      <span v-else :class="{ err: r.job.state === 'error' }">{{ r.job.state === "error" ? r.job.error : stateText[r.job.state] }}<template v-if="r.job.state === 'paused'"> · 已下载 {{ bytes(r.job.received) }}</template></span>
                    </div>
                  </div>
                </div>
                <div class="dl-act">
                  <!-- 普通下载用描边按钮，只有“有更新”用主色，满屏不再都是实心按钮 -->
                  <template v-if="r.state === 'none'"><button class="btn sm dl-get" :title="`只下载「${r.pack.name}」`" @click="download(r.pack)"><Icon name="download" size="sm" />下载<span class="btn-size num">{{ bytes(r.pack.sizeBytes) }}</span></button></template>
                  <template v-else-if="r.state === 'locked'"><button class="btn sm" disabled title="这个题包还没有发布"><Icon name="lock" size="sm" />暂不可下载</button></template>
                  <template v-else-if="r.state === 'update'"><button class="btn primary sm" :title="`只更新「${r.pack.name}」`" @click="download(r.pack)"><Icon name="download" size="sm" />更新到 v{{ r.pack.version }}<span class="btn-size num">{{ bytes(r.pack.sizeBytes) }}</span></button></template>
                  <template v-else-if="r.state === 'job' && r.job">
                    <button v-if="r.job.state === 'downloading'" class="btn sm" @click="bridge!.pause(r.pack.id)"><Icon name="pause" size="xs" />暂停</button>
                    <button v-else-if="r.job.state === 'paused' || r.job.state === 'error'" class="btn primary sm" @click="download(r.pack)"><Icon name="play" size="xs" />{{ r.job.state === "error" ? "重试" : "继续" }}</button>
                    <button v-if="['downloading', 'paused', 'error'].includes(r.job.state)" type="button" class="btn ghost sm icon" :aria-label="`取消下载「${r.pack.name}」`" title="取消并删除临时文件" @click="bridge!.cancel(r.pack.id)"><Icon name="x" size="sm" /></button>
                  </template>
                  <template v-else-if="r.state === 'installed'">
                    <span class="dl-installed"><Icon name="check" size="sm" />已安装</span>
                    <button type="button" class="switch" :class="{ on: installed(r.pack.id)?.enabled }" role="switch" :aria-label="`${installed(r.pack.id)?.enabled ? '停用' : '启用'}题包「${r.pack.name}」`" :aria-checked="!!installed(r.pack.id)?.enabled" :title="installed(r.pack.id)?.enabled ? '停用' : '启用'" @click="toggle(r.pack.id, !installed(r.pack.id)?.enabled)" />
                    <button type="button" class="btn ghost sm icon" :aria-label="`删除题包「${r.pack.name}」`" title="删除" @click="remove(r.pack.id, r.pack.name)"><Icon name="trash" size="sm" /></button>
                  </template>
                </div>
              </div>
            </div>
          </div>
          <p v-if="!rows.length" class="card dl-none">这个分类下还没有题包。</p>
        </template>

        <template v-if="localOnly.length && (allOpen || !s.ok)">
          <h3 class="dl-sub">{{ s.ok ? "其他已装的题包" : "已安装的题包" }}<small v-if="!s.ok" class="muted"> · 暂时读不到题包目录，无法检查更新</small></h3>
          <div class="card dl-list">
            <div v-for="p in localOnly" :key="p.packId" class="dl-row" :data-pack="p.packId">
              <div class="pack-ic"><Icon :name="catIcon(packCat(p))" /></div>
              <div class="dl-meta"><div class="row gap-2"><b>{{ p.name }}</b><span class="tag">v{{ p.version }}</span></div><p class="meta num">{{ localMeta(p) }}<template v-if="!p.enabled"> · 已停用</template></p></div>
              <div class="dl-act"><button type="button" class="switch" :class="{ on: p.enabled }" role="switch" :aria-label="`${p.enabled ? '停用' : '启用'}题包「${p.name}」`" :aria-checked="p.enabled" :title="p.enabled ? '停用' : '启用'" @click="toggle(p.packId, !p.enabled)" /><button type="button" class="btn ghost sm icon" :aria-label="`删除题包「${p.name}」`" title="删除" @click="remove(p.packId, p.name)"><Icon name="trash" size="sm" /></button></div>
            </div>
          </div>
        </template>

        <section id="dl-import" class="dl-import">
          <button class="dl-adv-toggle" :aria-expanded="advOpen" @click="advOpen = !advOpen"><Icon :name="advOpen ? 'chev-d' : 'chev-r'" size="sm" />高级：从文件导入</button>
          <div v-if="advOpen" class="dl-adv-body">
            <p class="muted-2">从本机的 .ieltspack 文件导入（例如别人发给你的题包）。导入前会逐个文件校验，失败不会留下残余。</p>
            <button class="btn sm" :disabled="importing || !bridge" @click="importFile"><Icon name="upload" size="sm" />{{ importing ? "正在校验并导入…" : "从文件导入…" }}</button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style>
.dl { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.dl .toolbar { padding-left: 28px; }
.dl .toolbar h1 { margin-left: 0; }
.dl-scroll { flex: 1; overflow: auto; }
.dl-inner { max-width: 960px; margin: 0 auto; padding: 30px 36px 60px; }
.dl-hero { display: flex; align-items: flex-end; gap: 20px; margin-bottom: 24px; }
.dl-hero .muted-2 { line-height: 1.6; }
.dl-hero h2 { font-size: 30px; font-weight: 500; margin-bottom: 6px; }
.dl-sum { margin-top: 6px; font-size: var(--fs-12); color: var(--c-text-3); }
.src-chip { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 4px 0 12px; border-radius: var(--r-md); background: var(--c-surface-3); font-size: var(--fs-12); color: var(--c-text-2); white-space: nowrap; flex: none; }
.src-chip.ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.src-chip.bad { background: var(--c-warn-soft); color: var(--c-warn-text); }
.src-set { padding: 3px 8px; border-radius: 7px; color: inherit; font-weight: 600; margin-left: 2px; border-left: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 0 7px 7px 0; transition: background var(--dur-fast); }
.src-set:hover { background: var(--c-hover); }
.dl-filter { margin-bottom: 6px; flex-wrap: wrap; }
.dl-cats { flex-wrap: wrap; }
.dl-cats button em { font-style: normal; color: var(--c-text-3); margin-left: 5px; font-size: var(--fs-11); }
.dl-group { margin-top: 14px; }
.dl-gh { display: flex; align-items: center; gap: 6px; font-size: var(--fs-13); font-weight: 600; color: var(--c-text-2); margin: 18px 4px 8px; }
.dl-gh .ic { color: var(--c-text-3); }
.dl-gh .muted { font-weight: 400; font-size: var(--fs-12); }
.dl-list { overflow: hidden; }
.dl-row { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 14px; align-items: center; padding: 16px 18px; transition: background var(--dur-fast) var(--ease); }
.dl-row:hover { background: color-mix(in srgb, var(--c-hover) 60%, transparent); }
.dl-row + .dl-row { border-top: 1px solid var(--c-divider); }
.dl-meta b { font-size: var(--fs-14); font-weight: 600; }
.dl-meta .desc { font-size: var(--fs-13); color: var(--c-text-2); margin-top: 3px; line-height: 1.5; }
.dl-meta .meta { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 3px; }
.job { margin-top: 10px; max-width: 460px; }
.job-line { font-size: var(--fs-12); color: var(--c-text-2); margin-top: 6px; }
.job-line .err { color: var(--c-wrong-text); }
.dl-act { display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 150px; }
.dl-act .btn-size { font-weight: 400; opacity: .85; padding-left: 7px; margin-left: 1px; border-left: 1px solid color-mix(in srgb, currentColor 35%, transparent); }
.dl-installed { display: inline-flex; align-items: center; gap: 4px; color: var(--c-correct-text); font-size: var(--fs-12); font-weight: 500; margin-right: 4px; }
.dl-sub { font-family: var(--font-display); font-weight: 500; font-size: 18px; margin: 32px 0 12px; }
.dl-sub small { font-family: var(--font-ui); font-size: var(--fs-12); font-weight: 400; }
.dl-none { margin-top: 14px; padding: 28px 18px; text-align: center; color: var(--c-text-3); font-size: var(--fs-13); }
.dl-import { margin-top: 8px; }
.dl-tierlabel { color: var(--c-text-2); font-weight: 600; }
.dl-tiers { margin-top: 4px; }
.dl-tiernote { display: flex; align-items: center; gap: 5px; margin-top: 10px; font-size: var(--fs-12); color: var(--c-text-3); line-height: 1.6; }
.dl-tiernote .ic { flex: none; margin-top: 2px; color: var(--c-text-3); }
.dl-all { margin-top: 20px; }
.dl-all-toggle .num { color: var(--c-text-3); }
.dl-all-toggle .tag { margin-left: 8px; }
.dl-all-note { font-size: var(--fs-12); margin: 4px 0 0; }
.dl-adv-toggle { display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--c-text-3); font-size: var(--fs-12); padding: 4px 6px; margin-left: -6px; border-radius: 6px; transition: background var(--dur-fast), color var(--dur-fast); }
.dl-adv-toggle:hover { background: var(--c-hover); color: var(--c-text-2); }
.dl-adv-body { padding: 8px 0 2px; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; font-size: var(--fs-12); line-height: 1.6; }
/* 手机竖屏（≤720px）：标题区上下排；每个题包两行（图标 + 名称说明 / 状态与按钮） */
@media (max-width: 720px) {
  .dl .toolbar { padding-left: 14px; }
  .dl .toolbar .btn { min-height: 44px; }
  .dl-inner { padding: 16px 12px 40px; }
  .dl-hero { flex-direction: column; align-items: stretch; gap: 12px; margin-bottom: 16px; }
  .dl-hero h2 { font-size: 24px; }
  .src-chip { height: auto; min-height: 44px; flex-wrap: wrap; padding: 4px 4px 4px 12px; }
  .src-set { min-height: 44px; display: inline-flex; align-items: center; }
  .dl-cats { flex-wrap: nowrap; }
  .dl-cats button { min-height: 44px; }
  .dl-row { grid-template-columns: 40px minmax(0, 1fr); gap: 10px 12px; padding: 14px 12px; }
  .dl-act { grid-column: 1 / -1; min-width: 0; flex-wrap: wrap; justify-content: flex-end; }
  .dl-act .btn { min-height: 44px; }
  .dl-adv-toggle { min-height: 44px; }
}
</style>
