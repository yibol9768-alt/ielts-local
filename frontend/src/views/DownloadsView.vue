<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive } from "vue";
import { useRoute } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import { api } from "@/lib/api";
import { bytes, shortDate } from "@/lib/format";
import { lib, loadLibrary, loadPacks } from "@/lib/library";
import { confirmDialog, toast } from "@/lib/overlay";
import { refreshAi } from "@/lib/ai";
import { loadVocab, vs } from "@/lib/vocab/store";

const bridge = window.trainer?.bank;
const route = useRoute();
const s = reactive({
  loading: true, ok: false, offline: false, error: "", packs: [] as BankPack[], jobs: {} as Record<string, BankJob>, cat: String(route.query.cat || "全部"), source: "", hasCode: false, code: "", showCode: false, codeBusy: false, codeErr: "", codeOpen: false
});
async function refresh() {
  s.loading = true;
  await loadPacks().catch(() => null);
  if (!bridge) { s.loading = false; s.ok = false; s.error = "当前环境不能连接题库服务（需要在应用里打开）"; return; }
  try {
    const cfg = await bridge.getConfig(); s.source = cfg.sourceUrl; s.hasCode = !!cfg.accessCode;
    const r = await bridge.catalog();
    s.ok = r.ok; s.offline = !!r.offline; s.error = explainErr(r.error, r.code); s.packs = r.packs || [];
    for (const j of r.jobs || []) s.jobs[j.id] = j;
  } catch (e: any) { s.ok = false; s.error = e?.message || "连不上题库服务"; }
  finally { s.loading = false; }
}
let off: (() => void) | undefined;
onMounted(() => {
  refresh();
  off = bridge?.onProgress(async (j) => {
    if (j.state === "cancelled") { delete s.jobs[j.id]; return; }
    s.jobs[j.id] = j;
    if (j.state === "done") {
      toast(`「${j.name}」已安装，可以开始练习了`, "ok");
      delete s.jobs[j.id];
      await loadPacks(); loadLibrary(true); if (vs.loaded) loadVocab(true);
    } else if (j.state === "error") toast(`「${j.name}」下载失败：${j.error}`, "error");
  });
});
onBeforeUnmount(() => off?.());

const installed = (id: string) => lib.packs.find((p) => p.packId === id);
type Row = { pack: BankPack; state: "locked" | "none" | "job" | "installed" | "update"; job?: BankJob };
const rows = computed<Row[]>(() => s.packs.filter((p) => s.cat === "全部" || p.category === s.cat).map((p) => {
  const job = s.jobs[p.id];
  const inst = installed(p.id);
  if (job && job.state !== "done") return { pack: p, state: "job", job };
  if (p.locked) return { pack: p, state: "locked" };
  if (inst) return { pack: p, state: String(inst.version) === String(p.version) ? "installed" : "update" };
  return { pack: p, state: "none" };
}));
const cats = computed(() => ["全部", ...new Set(s.packs.map((p) => p.category || "其他"))]);
const localOnly = computed(() => lib.packs.filter((p) => !s.packs.some((x) => x.id === p.packId)));
// 题库下载的包，安装来源是下载用的临时文件（xxx.ieltspack.part），不给用户看文件名
const sourceOf = (f?: string) => (!f ? "本机文件" : /\.ieltspack\.part$/i.test(f) ? "从题库下载，已安装" : `本机文件 ${f}`);
const updates = computed(() => rows.value.filter((r) => r.state === "update").length);

function explainErr(e?: string, code?: string | null) {
  if (!e && !code) return "";
  if (code === "ACCESS_CODE_INVALID" || /403/.test(e || "")) return "访问码不正确";
  if (code === "RATE_LIMITED" || /429/.test(e || "")) return "访问码尝试次数太多，请几分钟后再试";
  return e || "题库服务出错了";
}
const badCode = computed(() => !s.ok && /访问码/.test(s.error));
async function saveCode(clear = false) {
  if (!bridge) return;
  s.codeBusy = true; s.codeErr = "";
  // 先用新码试连目录（不写配置），通过后才替换；失败时原来的访问码和已解锁的题包、AI 都保持不变
  const keep = s.hasCode && !badCode.value ? "，原来的访问码保持不变" : "";
  try {
    if (!clear) {
      const r = await bridge.catalog({ accessCode: s.code.trim() });
      if (!r.ok) { s.codeErr = (r.offline ? "连不上题库服务，没能验证" : explainErr(r.error, r.code)) + keep + "。"; return; }
      if (!(r.packs || []).some((p) => p.access === "code" && !p.locked)) { s.codeErr = `访问码没有解锁任何题包，请核对${keep}。`; return; }
    }
    await bridge.setConfig({ accessCode: clear ? "" : s.code.trim() });
    await refresh();
  } catch (e: any) { s.codeErr = e?.message || "没有保存成功"; return; }
  finally { s.codeBusy = false; }
  s.codeOpen = false; s.code = "";
  refreshAi();
  toast(clear ? "已清除访问码" : `访问码有效，已解锁 ${s.packs.filter((p) => p.access === "code").length} 个题包`, "ok");
}
async function download(p: BankPack) {
  const r = await bridge!.download(JSON.parse(JSON.stringify(p)));
  if (!r.ok) toast(r.error || "无法开始下载", "error");
  else if (r.job) s.jobs[p.id] = r.job;
}
async function toggle(packId: string, enabled: boolean) {
  try { await api.put(`/local/packs/${encodeURIComponent(packId)}`, { enabled }); await loadPacks(); loadLibrary(true); toast(enabled ? "已启用" : "已停用，题目暂时不会出现在题库里", "ok"); }
  catch (e: any) { toast(e.message, "error"); }
}
async function remove(packId: string, name: string) {
  if (!(await confirmDialog({ title: `删除「${name}」？`, body: "题包文件会从本机删除，做题记录和笔记保留。之后可以在下载中心重新下载。", ok: "删除", danger: true }))) return;
  try { await api.del(`/local/packs/${encodeURIComponent(packId)}`); await loadPacks(); loadLibrary(true); toast("已删除", "ok"); }
  catch (e: any) { toast(e.message, "error"); }
}
const pctOf = (j: BankJob) => (j.total ? Math.min(100, (j.received / j.total) * 100) : 0);
const stateText: Record<string, string> = { queued: "准备中…", verifying: "正在校验 SHA-256…", installing: "正在安装…", paused: "已暂停", error: "出错了" };
const catIcon = (c?: string) => (c === "听力" ? "head" : c === "写作" ? "pen" : c === "口语" ? "mic" : c === "词表" ? "words" : "book");
// 本机题包的内容量：阅读听力按篇，写作按题，口语按话题，词书按词；没有媒体文件时不显示“0 B”（纯展示）
const contentOf = (c: Record<string, number> = {}) => [
  c.speakingTopics ? `${c.speakingTopics} 个话题` : c.units ? `${c.units} 篇` : "",
  c.writingUnits ? `${c.writingUnits} 道写作题` : "", c.vocabularyWords ? `${c.vocabularyWords} 词` : ""
].filter(Boolean);
const localMeta = (p: { counts?: Record<string, number>; mediaBytes?: number; importedFrom?: string }) => [...contentOf(p.counts), p.mediaBytes ? bytes(p.mediaBytes) : "", sourceOf(p.importedFrom)].filter(Boolean).join(" · ");
// 本机题包没有分类字段，按名称前缀（“听力 · …”）挑图标；纯展示
const nameIcon = (n = "") => (/^听力/.test(n) ? "head" : /^写作/.test(n) ? "pen" : /^口语/.test(n) ? "mic" : /词/.test(n.split("·")[0]) ? "words" : /^(阅读|入门)/.test(n) ? "book" : "box");
</script>

<template>
  <div class="dl">
    <div class="toolbar drag"><h1 class="serif">下载中心</h1><span class="grow" />
      <button class="btn sm" :disabled="s.loading" @click="refresh"><Icon name="refresh" size="sm" />刷新</button>
    </div>
    <div class="dl-scroll">
      <div class="dl-inner">
        <div class="dl-hero">
          <div class="grow">
            <h2 class="serif">题库下载</h2>
            <p class="muted-2">软件和题库分开。每个题包单独下载，用到哪个下哪个；下载完成后自动校验、安装，之后断网也能练。</p>
          </div>
          <div class="src-chip" :class="{ ok: s.ok, bad: !s.ok && !s.loading }">
            <Icon :name="s.ok ? 'cloud' : 'offline'" size="sm" />
            <span v-if="s.loading">正在连接…</span>
            <span v-else-if="s.ok">已连接题库服务<template v-if="s.hasCode"> · 已填访问码 <button class="linkish" @click="s.codeOpen = true">更换</button></template></span>
            <span v-else>{{ s.error || "无法连接" }}</span>
            <RouterLink to="/settings?section=source" class="src-set">设置</RouterLink>
          </div>
        </div>

        <div v-if="bridge && !s.loading && (!s.hasCode || s.codeOpen || badCode)" class="card code-card" :class="{ bad: badCode }">
          <span class="code-ic"><Icon name="key" /></span>
          <div class="grow">
            <b>{{ badCode ? "访问码不正确" : s.hasCode ? "更换访问码" : "有访问码？" }}</b>
            <p class="muted-2">{{ badCode ? "已保存的访问码无法通过验证，请重新填写；清除后可以先下载公开题包。" : "填写后可以下载完整题库（阅读、听力、写作）。没有也能下载公开题包：入门模考、口语和单词书。" }}</p>
            <div class="row gap-2 code-in">
              <label class="input grow"><Icon name="key" size="sm" /><input v-model="s.code" :type="s.showCode ? 'text' : 'password'" placeholder="输入访问码" spellcheck="false" autocomplete="off" @keydown.enter="s.code.trim() && saveCode()" /><button class="btn ghost sm show-code" type="button" :title="s.showCode ? '隐藏访问码' : '显示访问码'" @click="s.showCode = !s.showCode"><Icon :name="s.showCode ? 'eye-off' : 'eye'" size="sm" />{{ s.showCode ? "隐藏" : "显示" }}</button></label>
              <button class="btn primary" :disabled="!s.code.trim() || s.codeBusy" @click="saveCode()">{{ s.codeBusy ? "验证中…" : "验证并保存" }}</button>
              <button v-if="badCode" class="btn" @click="saveCode(true)">清除访问码</button>
              <button v-else-if="s.codeOpen" class="btn ghost" @click="s.codeOpen = false">取消</button>
            </div>
            <p v-if="s.codeErr" class="err-t code-msg">{{ s.codeErr }}</p>
          </div>
        </div>

        <div v-if="s.packs.length" class="row gap-3 dl-filter">
          <div class="seg"><button v-for="c in cats" :key="c" :class="{ on: s.cat === c }" @click="s.cat = c">{{ c }}</button></div>
          <span v-if="updates" class="tag primary">{{ updates }} 个题包有更新</span>
        </div>

        <div v-if="s.loading && !s.packs.length" class="card dl-list">
          <div v-for="i in 3" :key="i" class="dl-row"><div class="pack-ic skel" /><div><div class="skel" style="height: 14px; width: 40%" /><div class="skel" style="height: 11px; width: 70%; margin-top: 8px" /></div><span /></div>
        </div>
        <EmptyState v-else-if="!s.ok && !badCode" icon="offline" title="暂时连不上题库服务"
          :body="`${s.offline ? '可能没有联网，或服务地址不对。' : s.error + '。'}已安装的题包不受影响，照常可以练习。`">
          <button class="btn" @click="refresh"><Icon name="refresh" size="sm" />重试</button>
          <RouterLink to="/settings?section=source" class="btn primary">检查题库源设置</RouterLink>
        </EmptyState>
        <div v-else-if="s.ok" class="card dl-list">
          <div v-for="r in rows" :key="r.pack.id" class="dl-row">
            <div class="pack-ic"><Icon :name="catIcon(r.pack.category)" /></div>
            <div class="dl-meta">
              <div class="row gap-2"><b>{{ r.pack.name }}</b><span class="tag">v{{ r.pack.version }}</span><span v-if="r.pack.access === 'code'" class="tag outline" title="需要访问码才能下载"><Icon name="key" size="xs" />访问码</span></div>
              <p v-if="r.pack.description" class="desc">{{ r.pack.description }}</p>
              <p class="meta num">{{ r.pack.category || "题包" }}<template v-if="r.pack.unitCount"> · {{ r.pack.unitCount }} 篇</template> · {{ bytes(r.pack.sizeBytes) }}<template v-if="r.pack.updatedAt"> · 更新于 {{ shortDate(r.pack.updatedAt) }}</template></p>
              <div v-if="r.state === 'job' && r.job" class="job">
                <div class="bar" :class="{ ok: r.job.state === 'verifying' || r.job.state === 'installing' }"><i :style="{ width: pctOf(r.job) + '%' }" /></div>
                <div class="row job-line num">
                  <span v-if="r.job.state === 'downloading'">{{ bytes(r.job.received) }} / {{ bytes(r.job.total) }} · {{ pctOf(r.job).toFixed(0) }}%<template v-if="r.job.speed"> · {{ bytes(r.job.speed) }}/s</template></span>
                  <span v-else :class="{ err: r.job.state === 'error' }">{{ r.job.state === "error" ? r.job.error : stateText[r.job.state] }}<template v-if="r.job.state === 'paused'"> · 已下载 {{ bytes(r.job.received) }}</template></span>
                </div>
              </div>
            </div>
            <div class="dl-act">
              <template v-if="r.state === 'none'"><button class="btn primary sm" :title="`只下载「${r.pack.name}」`" @click="download(r.pack)"><Icon name="download" size="sm" />下载<span class="btn-size num">{{ bytes(r.pack.sizeBytes) }}</span></button></template>
              <template v-else-if="r.state === 'locked'"><RouterLink to="/settings?section=source" class="btn sm"><Icon name="lock" size="sm" />需要访问码</RouterLink></template>
              <template v-else-if="r.state === 'update'"><button class="btn primary sm" :title="`只更新「${r.pack.name}」`" @click="download(r.pack)"><Icon name="download" size="sm" />更新到 v{{ r.pack.version }}<span class="btn-size num">{{ bytes(r.pack.sizeBytes) }}</span></button></template>
              <template v-else-if="r.state === 'job' && r.job">
                <button v-if="r.job.state === 'downloading'" class="btn sm" @click="bridge!.pause(r.pack.id)"><Icon name="pause" size="xs" />暂停</button>
                <button v-else-if="r.job.state === 'paused' || r.job.state === 'error'" class="btn primary sm" @click="download(r.pack)"><Icon name="play" size="xs" />{{ r.job.state === "error" ? "重试" : "继续" }}</button>
                <button v-if="['downloading', 'paused', 'error'].includes(r.job.state)" class="btn ghost sm icon" title="取消并删除临时文件" @click="bridge!.cancel(r.pack.id)"><Icon name="x" size="sm" /></button>
              </template>
              <template v-else-if="r.state === 'installed'">
                <span class="installed"><Icon name="check" size="sm" />已安装</span>
                <button class="switch" :class="{ on: installed(r.pack.id)?.enabled }" :title="installed(r.pack.id)?.enabled ? '停用' : '启用'" @click="toggle(r.pack.id, !installed(r.pack.id)?.enabled)" />
                <button class="btn ghost sm icon" title="删除" @click="remove(r.pack.id, r.pack.name)"><Icon name="trash" size="sm" /></button>
              </template>
            </div>
          </div>
          <p v-if="!rows.length" class="no-rows">这个分类下还没有题包。</p>
        </div>

        <template v-if="localOnly.length">
          <h3 class="dl-sub">{{ s.ok ? "本机导入的题包" : "已安装的题包" }}<small v-if="!s.ok" class="muted"> · 暂时连不上题库服务，无法检查更新</small></h3>
          <div class="card dl-list">
            <div v-for="p in localOnly" :key="p.packId" class="dl-row">
              <div class="pack-ic"><Icon :name="nameIcon(p.name)" /></div>
              <div class="dl-meta"><div class="row gap-2"><b>{{ p.name }}</b><span class="tag">v{{ p.version }}</span></div><p class="meta num">{{ localMeta(p) }}</p></div>
              <div class="dl-act"><button class="switch" :class="{ on: p.enabled }" :title="p.enabled ? '停用' : '启用'" @click="toggle(p.packId, !p.enabled)" /><button class="btn ghost sm icon" title="删除" @click="remove(p.packId, p.name)"><Icon name="trash" size="sm" /></button></div>
            </div>
          </div>
        </template>
        <p class="dl-foot muted">每个题包下载后都会逐个文件核对 SHA-256，校验不通过不会安装，也不会影响已有内容。手动“从文件导入”在 设置 → 题包 → 高级。</p>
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
.src-chip { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 4px 0 12px; border-radius: var(--r-md); background: var(--c-surface-3); font-size: var(--fs-12); color: var(--c-text-2); white-space: nowrap; flex: none; }
.src-chip.ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.src-chip.bad { background: var(--c-warn-soft); color: var(--c-warn-text); }
.src-set { padding: 3px 8px; border-radius: 7px; color: inherit; font-weight: 600; margin-left: 2px; border-left: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 0 7px 7px 0; transition: background var(--dur-fast); }
.src-set:hover { background: var(--c-hover); }
.dl-filter { margin-bottom: 14px; }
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
.installed { display: inline-flex; align-items: center; gap: 4px; color: var(--c-correct-text); font-size: var(--fs-12); font-weight: 500; margin-right: 4px; }
.dl-sub { font-family: var(--font-display); font-weight: 500; font-size: 18px; margin: 32px 0 12px; }
.dl-sub small { font-family: var(--font-ui); font-size: var(--fs-12); font-weight: 400; }
.dl-foot { font-size: var(--fs-12); margin-top: 22px; line-height: 1.7; }
.code-card { display: flex; gap: 14px; padding: 18px 20px; margin-bottom: 16px; background: linear-gradient(135deg, var(--c-primary-soft), var(--c-surface) 60%); border-color: var(--c-primary-soft-2); }
.code-card.bad { background: var(--c-wrong-soft); border-color: transparent; }
.code-card b { font-size: var(--fs-14); font-weight: 600; }
.code-card .muted-2 { font-size: var(--fs-13); margin-top: 2px; line-height: 1.6; }
.code-ic { width: 38px; height: 38px; border-radius: 12px; background: var(--c-surface); color: var(--c-primary); display: grid; place-items: center; flex: none; box-shadow: var(--sh-2); border: 1px solid var(--c-border); }
.code-in { margin-top: 12px; max-width: 560px; }
.code-in .input input { font-family: var(--font-mono); letter-spacing: .03em; }
.code-in .input .show-code { height: 26px; padding: 0 8px; margin-right: -6px; color: var(--c-text-3); font-weight: 400; }
.code-msg { margin-top: 8px; font-size: var(--fs-13); }
.linkish { border: 0; background: none; color: var(--c-primary-text); padding: 0 2px; font-size: inherit; font-weight: 500; }
.linkish:hover { text-decoration: underline; }
.dl-list .no-rows { padding: 28px 18px; text-align: center; color: var(--c-text-3); font-size: var(--fs-13); }
</style>
