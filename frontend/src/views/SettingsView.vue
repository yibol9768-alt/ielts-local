<script setup lang="ts">
import { nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import { api } from "@/lib/api";
import { bytes, shortDate } from "@/lib/format";
import { lib, loadLibrary, loadPacks } from "@/lib/library";
import { prefs, TEXT_SCALES } from "@/lib/prefs";
import { confirmDialog, toast } from "@/lib/overlay";
import AiStatusRow from "@/components/AiStatusRow.vue";
import { refreshAi } from "@/lib/ai";
import { reveal } from "@/lib/scroll";

const route = useRoute();
const sections = [
  { key: "appearance", label: "外观", icon: "sun" },
  { key: "source", label: "题库源", icon: "cloud" },
  { key: "ai", label: "AI 助手", icon: "chat" },
  { key: "packs", label: "题包", icon: "box" }, // 题包列表长短不定，放在固定高度的卡片后面，深链定位到题库源/AI 时不受它加载快慢影响
  { key: "about", label: "关于雅思训练", icon: "info" }
];
const active = ref(String(route.query.section || "appearance"));
const main = ref<HTMLElement | null>(null);
function go(k: string) { active.value = k; nextTick(() => reveal(document.getElementById(`set-${k}`), { block: "start", behavior: "smooth", margin: 20 })); }
watch(() => route.query.section, (v) => v && go(String(v)));

const info = reactive({ version: "", electron: "", userData: "", platform: "" });
const src = reactive({ sourceUrl: "", accessCode: "", testing: false, result: "" as string, ok: false, showCode: false });
const adv = ref(false);
const appVersion = __APP_VERSION__;
const importing = ref(false);
onMounted(async () => {
  const packsReady = loadPacks().catch(() => null);
  if (window.trainer) {
    Object.assign(info, await window.trainer.info());
    Object.assign(src, await window.trainer.bank.getConfig());
  }
  // 题包列表决定页面总高度：等它加载完再定位，否则排在后面的“关于”会滚不到
  if (route.query.section) { await packsReady; go(String(route.query.section)); }
});
async function saveSource() {
  if (!window.trainer) return;
  const c = await window.trainer.bank.setConfig({ sourceUrl: src.sourceUrl, accessCode: src.accessCode });
  Object.assign(src, c); toast("题库源已保存", "ok");
  await testSource();
  refreshAi();
}
async function testSource() {
  if (!window.trainer) return;
  src.testing = true; src.result = "";
  const t0 = performance.now();
  let r: Awaited<ReturnType<NonNullable<typeof window.trainer>["bank"]["catalog"]>>;
  // 测的是表单里当前填写的地址和访问码（不必先保存），结果标明实际探测的地址
  try { r = await window.trainer.bank.catalog({ sourceUrl: src.sourceUrl, accessCode: src.accessCode }); }
  catch (e: any) { src.ok = false; src.result = e?.message || "连接失败"; return; }
  finally { src.testing = false; }
  src.ok = r.ok;
  const where = r.sourceUrl ? `${r.sourceUrl} · ` : "";
  src.result = where + (r.ok ? `连接正常 · ${r.packs?.length ?? 0} 个题包${r.packs?.some((p) => p.locked) ? `（${r.packs.filter((p) => p.locked).length} 个需要访问码）` : ""} · ${Math.round(performance.now() - t0)} ms` : r.code === "ACCESS_CODE_INVALID" ? "地址可以连上，但访问码不正确" : r.error || "连接失败");
}
async function toggle(packId: string, enabled: boolean) {
  try { await api.put(`/local/packs/${encodeURIComponent(packId)}`, { enabled }); await loadPacks(); loadLibrary(true); }
  catch (e: any) { toast(e.message, "error"); }
}
async function remove(packId: string, name: string) {
  if (!(await confirmDialog({ title: `删除「${name}」？`, body: "题包文件会从本机删除，做题记录和笔记保留。", ok: "删除", danger: true }))) return;
  try { await api.del(`/local/packs/${encodeURIComponent(packId)}`); await loadPacks(); loadLibrary(true); toast("已删除", "ok"); } catch (e: any) { toast(e.message, "error"); }
}
async function importFile() {
  const path = await window.trainer?.pickPackFile();
  if (!path) return;
  importing.value = true;
  try {
    const r = await api.post<{ pack: { name: string; counts?: { units?: number } } }>("/local/packs/import", { path }, 600000);
    toast(`已导入「${r.pack.name}」（${r.pack.counts?.units ?? 0} 篇）`, "ok");
    await loadPacks(); loadLibrary(true);
  } catch (e: any) { toast(e.message, "error", { ms: 8000 }); }
  finally { importing.value = false; }
}
// 题包图标与说明行（纯展示）：本机题包没有分类字段，按名称前缀挑图标；没有的计数不显示
const nameIcon = (n = "") => (/^听力/.test(n) ? "head" : /^写作/.test(n) ? "pen" : /^口语/.test(n) ? "mic" : /词/.test(n.split("·")[0]) ? "words" : /^(阅读|入门)/.test(n) ? "book" : "box");
// 本机题包的内容量：阅读听力按篇，写作按题，口语按话题，词书按词；没有媒体文件时不显示“0 B”（纯展示）
const contentOf = (c: Record<string, number> = {}) => [
  c.speakingTopics ? `${c.speakingTopics} 个话题` : c.units ? `${c.units} 篇` : "",
  c.writingUnits ? `${c.writingUnits} 道写作题` : "", c.vocabularyWords ? `${c.vocabularyWords} 词` : ""
].filter(Boolean);
const packMeta = (p: { counts?: Record<string, number>; mediaBytes?: number; installedAt?: string }) => [
  ...contentOf(p.counts), p.counts?.questions && !p.counts?.speakingTopics ? `${p.counts.questions} 题 · ${p.counts.answers ? "含答案" : "无答案"}` : "",
  p.mediaBytes ? bytes(p.mediaBytes) : "", p.installedAt ? `${shortDate(p.installedAt)} 安装` : ""
].filter(Boolean).join(" · ");
const themes = [
  { key: "system", label: "跟随系统" }, { key: "light", label: "浅色" }, { key: "dark", label: "深色" }
] as const;
</script>

<template>
  <div class="settings">
    <nav class="set-nav">
      <div class="set-nav-head drag"><h2 class="serif">设置</h2></div>
      <button v-for="sct in sections" :key="sct.key" class="nav-item" :class="{ on: active === sct.key }" @click="go(sct.key)"><Icon :name="sct.icon" /><span>{{ sct.label }}</span></button>
    </nav>
    <div ref="main" class="set-main">
      <div class="set-top drag" />
      <div class="set-grid">
        <!-- 外观 -->
        <section id="set-appearance" class="card set-card">
          <header><span class="set-ic"><Icon name="sun" /></span><div><h3>外观</h3><p>深色模式跟随系统或手动指定；做题页与解析页共用字号；写作参考是否在做题时可见。</p></div></header>
          <div class="set-body">
            <div class="label">主题</div>
            <div class="row gap-3">
              <button v-for="t in themes" :key="t.key" class="theme-sw" :class="[t.key, { on: prefs.theme === t.key }]" @click="prefs.theme = t.key"><div class="sw" /><span>{{ t.label }}</span></button>
            </div>
            <div class="set-row"><div class="label">做题字号</div><div class="seg"><button v-for="t in TEXT_SCALES" :key="t.key" :class="{ on: prefs.textScale === t.key }" @click="prefs.textScale = t.key">{{ t.label }}</button></div></div>
            <div class="set-row"><div class="label">原文字体</div><div class="seg"><button :class="{ on: prefs.readFont === 'serif' }" @click="prefs.readFont = 'serif'">衬线（像纸质真题）</button><button :class="{ on: prefs.readFont === 'sans' }" @click="prefs.readFont = 'sans'">无衬线（像机考）</button></div></div>
            <p class="font-preview" :class="prefs.readFont">The story of tea began in ancient China over 5,000 years ago.</p>
            <div class="set-row"><div class="grow"><div class="label">做题时隐藏写作参考</div><p class="set-note">打开后，写作做题页不显示范文与提纲入口，交卷后在复盘页再看。</p></div><button class="switch" :class="{ on: prefs.hideWritingRef }" role="switch" :aria-checked="prefs.hideWritingRef" @click="prefs.hideWritingRef = !prefs.hideWritingRef" /></div>
          </div>
        </section>

        <!-- 题库源 -->
        <section id="set-source" class="card set-card">
          <header><span class="set-ic"><Icon name="cloud" /></span><div><h3>题库源</h3><p>下载中心从这里获取题包目录。只读取题包，不上传任何个人数据。</p></div></header>
          <div class="form">
            <label class="f"><span>地址</span><div class="input"><input v-model="src.sourceUrl" class="mono" spellcheck="false" placeholder="https://…" /></div></label>
            <label class="f"><span>访问码</span><div class="input"><input v-model="src.accessCode" :type="src.showCode ? 'text' : 'password'" class="mono" spellcheck="false" placeholder="没有可以不填" /><button class="btn ghost sm icon" type="button" :title="src.showCode ? '隐藏访问码' : '显示访问码'" @click="src.showCode = !src.showCode"><Icon :name="src.showCode ? 'eye-off' : 'eye'" size="sm" /></button></div></label>
            <div class="f"><span /><div class="row gap-2"><button class="btn sm" :disabled="src.testing" @click="testSource">{{ src.testing ? "测试中…" : "测试连接" }}</button><button class="btn primary sm" @click="saveSource">保存</button></div></div>
          </div>
          <div v-if="src.result" class="status" :class="{ bad: !src.ok }"><Icon :name="src.ok ? 'check' : 'info'" size="sm" />{{ src.result }}</div>
        </section>

        <!-- AI 助手（内置 AI，凭访问码使用） -->
        <section id="set-ai" class="card set-card">
          <header><span class="set-ic"><Icon name="spark" /></span><div><h3>AI 助手</h3><p>内置 AI，填了访问码就能用：讲题、改作文、口语评分与陪练、单词助记、学习教练。</p></div></header>
          <AiStatusRow />
        </section>

        <!-- 题包 -->
        <section id="set-packs" class="card set-card">
          <header><span class="set-ic"><Icon name="box" /></span><div class="grow"><h3>题包</h3><p>已安装的题包；停用后题目暂时不出现在题库里。</p></div><RouterLink to="/downloads" class="btn sm"><Icon name="cloud" size="sm" />下载中心</RouterLink></header>
          <div v-for="p in lib.packs" :key="p.packId" class="pack">
            <div class="pack-ic"><Icon :name="nameIcon(p.name)" /></div>
            <div class="grow"><div class="row gap-2"><b>{{ p.name }}</b><span class="tag">v{{ p.version }}</span></div><div class="meta num">{{ packMeta(p) }}</div></div>
            <button class="switch" :class="{ on: p.enabled }" :title="p.enabled ? '停用' : '启用'" @click="toggle(p.packId, !p.enabled)" />
            <button class="btn ghost sm icon" title="删除" @click="remove(p.packId, p.name)"><Icon name="trash" size="sm" /></button>
          </div>
          <p v-if="!lib.packs.length" class="set-empty">还没有安装题包。<RouterLink to="/downloads" class="link">去下载中心</RouterLink></p>
          <div class="adv">
            <button class="adv-toggle" @click="adv = !adv"><Icon :name="adv ? 'chev-d' : 'chev-r'" size="sm" />高级</button>
            <div v-if="adv" class="adv-body">
              <p class="muted-2">从本机的 .ieltspack 文件导入（例如别人发给你的题包）。导入前会逐个文件校验，失败不会留下残余。</p>
              <button class="btn sm" :disabled="importing" @click="importFile"><Icon name="upload" size="sm" />{{ importing ? "正在校验并导入…" : "从文件导入…" }}</button>
            </div>
          </div>
        </section>

        <!-- 关于 -->
        <section id="set-about" class="card set-card about">
          <header><span class="set-ic logo-ic">雅</span><div><h3>雅思训练 <span class="muted ver">IELTS Trainer {{ appVersion }}</span></h3><p>本地断网的雅思练习工具。题目、作答、笔记全部保存在这台电脑上。</p></div></header>
          <div class="form">
            <div class="f"><span>数据目录</span><span class="mono ellipsis sel">{{ info.userData || "—" }}</span></div>
            <div class="f"><span>已装题包</span><span>{{ lib.packs.length }} 个（启用 {{ lib.packs.filter((p) => p.enabled).length }} 个）</span></div>
            <div class="f"><span>运行环境</span><span class="mono">Electron {{ info.electron || "—" }} · 外壳 {{ info.version || "—" }}</span></div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style>
.settings { flex: 1; min-height: 0; display: flex; }
.set-nav { width: 210px; flex: none; border-right: 1px solid var(--c-divider); background: var(--c-bg); padding: 0 10px 12px; display: flex; flex-direction: column; gap: 2px; }
.set-nav-head { height: var(--titlebar-h); display: flex; align-items: center; padding: 0 10px; margin: 0 -10px 6px; }
.set-nav-head h2 { font-size: var(--fs-15); font-weight: 500; padding-left: 10px; }
.set-nav .nav-item { border: 0; background: transparent; width: 100%; text-align: left; }
.set-nav .nav-item.on { color: var(--c-text); font-weight: var(--fw-medium); }
.set-nav .nav-item.on { background: var(--c-surface-3); }
.set-main { flex: 1; min-width: 0; overflow: auto; background: var(--c-bg); }
.set-top { height: 24px; position: sticky; top: 0; }
.set-grid { max-width: 760px; margin: 0 auto; padding: 4px 32px 56px; display: flex; flex-direction: column; gap: 18px; }
.set-card { overflow: hidden; scroll-margin-top: 20px; }
.set-card > header { display: flex; align-items: flex-start; gap: 12px; padding: 16px 18px 15px; border-bottom: 1px solid var(--c-divider); }
.set-card > header .btn { margin-top: 1px; }
.set-card > header h3 { font-family: var(--font-display); font-size: var(--fs-15); font-weight: 600; }
.set-card > header p { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; line-height: 1.55; }
.set-ic { width: 30px; height: 30px; border-radius: 9px; background: var(--c-surface-3); display: grid; place-items: center; color: var(--c-text-2); flex: none; }
.logo-ic { background: var(--c-primary-fill); color: var(--c-on-primary); font-family: var(--font-display); font-weight: 600; font-size: 16px; }
.set-body { padding: 14px 18px 18px; }
.set-body .label { margin-bottom: 8px; }
.set-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 16px; }
.set-row .label { margin: 0; }
.set-note { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; line-height: 1.5; }
.theme-sw { width: 92px; border-radius: 12px; border: 1px solid var(--c-border); padding: 5px 5px 6px; font-size: var(--fs-12); text-align: center; color: var(--c-text-2); background: var(--n-0); cursor: default; transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease), color var(--dur-fast); }
.theme-sw:hover { border-color: var(--c-border-strong); color: var(--c-text); }
.theme-sw .sw { height: 40px; border-radius: 7px; margin-bottom: 5px; border: 1px solid var(--c-border); }
.theme-sw.light .sw { background: #F5F4ED; } .theme-sw.dark .sw { background: #262624; }
.theme-sw.system .sw { background: linear-gradient(90deg, #F5F4ED 50%, #262624 50%); }
.theme-sw.on { border-color: var(--c-primary); box-shadow: 0 0 0 3px var(--c-focus); color: var(--c-text); font-weight: var(--fw-medium); }
.font-preview { margin-top: 14px; padding: 12px 16px; border-radius: 12px; background: var(--c-bg); border: 1px solid var(--c-divider); font-family: var(--font-read); font-size: 17px; line-height: 1.6; }
.pack { display: grid; grid-template-columns: 36px minmax(0, 1fr) auto auto; gap: 12px; align-items: center; padding: 12px 18px; }
.pack + .pack { border-top: 1px solid var(--c-divider); }
.pack .pack-ic { width: 36px; height: 36px; border-radius: 10px; }
.pack b { font-size: var(--fs-13); font-weight: 600; }
.pack .meta { font-size: var(--fs-12); color: var(--c-text-3); }
.set-empty { padding: 16px 18px; color: var(--c-text-3); }
.adv { border-top: 1px solid var(--c-divider); padding: 8px 12px 12px; }
.adv-toggle { display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--c-text-3); font-size: var(--fs-12); padding: 4px 6px; border-radius: 6px; transition: background var(--dur-fast), color var(--dur-fast); }
.adv-toggle:hover { background: var(--c-hover); color: var(--c-text-2); }
.adv-body { padding: 6px 6px 2px; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; font-size: var(--fs-12); line-height: 1.6; }
.form { padding: 6px 18px 14px; }
.f { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 12px; align-items: center; padding: 7px 0; font-size: var(--fs-13); }
.f + .f { border-top: 1px solid var(--c-divider); }
.f > span:first-child { color: var(--c-text-2); }
.f .input { height: 34px; }
.mono { font-family: var(--font-mono); font-size: 12.5px; }
.sel { user-select: text; }
.status { display: flex; align-items: center; gap: 8px; padding: 10px 18px; background: var(--c-correct-soft); color: var(--c-correct-text); font-size: var(--fs-12); }
.status.bad { background: var(--c-warn-soft); color: var(--c-warn-text); }
.status.muted-status { background: var(--c-bg); color: var(--c-text-3); }
.ai-form .input { opacity: .7; }
.about .ver { font-family: var(--font-ui); font-size: var(--fs-12); font-weight: 400; margin-left: 6px; }
</style>
