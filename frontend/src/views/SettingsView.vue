<script setup lang="ts">
// 设置（qa-1208 重做）：首屏一屏看完，只放普通考生会用的四组——账号、学习偏好、题库、关于与帮助。
// 很少用但要保留的（账号安全、自动更新、写作参考开关、旧版本数据、诊断信息、题包下载地址）在「更多设置」二级页（?page=more）。
// 外壳/后台/界面版本、数据目录、运行环境等技术信息不在界面上出现，只进「复制诊断信息」。
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import Icon from "@/components/ui/Icon.vue";
import BrandMark from "@/components/ui/BrandMark.vue";
import { lib, loadPacks } from "@/lib/library";
import { prefs, TEXT_SCALES } from "@/lib/prefs";
import { toast } from "@/lib/overlay";
import { openExternalUrl, openFeedbackDrawer } from "@/lib/appShell";
import AiStatusRow from "@/components/AiStatusRow.vue";
import { authState, maskPhone, openAuth, refreshAccount } from "@/lib/auth";
import { cloudSync, currentSyncText, refreshSyncStatus, syncNow } from "@/lib/cloudSync";
import { aiState, refreshAi } from "@/lib/ai";
import AccountPanel from "@/components/account/AccountPanel.vue";
import QuotaChips from "@/components/account/QuotaChips.vue";
import LegacyDataRow from "@/components/settings/LegacyDataRow.vue";
import WebDataPanel from "@/components/settings/WebDataPanel.vue";
import DesktopDataPanel from "@/components/settings/DesktopDataPanel.vue";
import { IS_WEB } from "@/web/session";
import { reveal } from "@/lib/scroll";
import { aboutView, applyBackendUpdate, applyUiUpdate, beUpd, checkAll, checkUpdate, diagnosticText, downloadFull, fullActionLabel, initBackendUpdate, initUiUpdate, layers, loadVersions, openDownloadPage, openUpdateDialog, partial, retryBackend, retryUi, rolledBackNote, uiUpd, upd as appUpd } from "@/lib/updater";
import { SUPPORT_CONTACT } from "@/lib/support";
import { writeClipboard } from "@/lib/speakpack";
import { resolveBundles, tierStatus } from "@/lib/bundles";

const route = useRoute();
const router = useRouter();
// 二级页「更多设置」；旧深链：?section=advanced / source（题包下载地址）也进二级页
const more = computed(() => route.query.page === "more" || route.query.section === "advanced" || route.query.section === "source");
// 旧深链 ?section=ai → 账号；update → 关于；其余按分组 id 滚过去
const sectionId = (k: string) => ({ ai: "account", update: "about", data: "data", advanced: "advanced", source: "advanced" } as Record<string, string>)[k] || k;
function go(k: string) { nextTick(() => reveal(document.getElementById(`set-${sectionId(k)}`), { block: "start", behavior: "smooth", margin: 20 })); }
watch(() => route.query.section, (v) => v && go(String(v)));
function openMore() { router.push({ path: "/settings", query: { page: "more" } }); }
function backMain() { router.push("/settings"); }
const signed = computed(() => authState.status === "signedIn" || authState.status === "offline");
const aiTrouble = computed(() => signed.value && ["unavailable", "rate_limited"].includes(aiState.status));
const syncText = computed(() => currentSyncText());
async function doSyncNow() {
  const ok = await syncNow();
  if (ok) toast("学习进度已同步", "ok");
  else if (cloudSync.state === "offline") toast("网络恢复后会自动同步", "info");
}
onMounted(() => {
  if (authState.supported) {
    refreshAccount().then(() => refreshSyncStatus()).catch(() => null);
  }
});
const info = reactive({ version: "", electron: "", userData: "", platform: "" });
// 高级：题包目录地址（0.3.0 从「AI 与题包来源」挪到「关于」下面；访问码块已移除，旧码迁移在「账号」里）
const src = reactive({ sourceUrl: "", savedUrl: "", testing: false, saving: false, result: "", ok: false, err: "" });
const adv = ref(route.query.section === "advanced" || route.query.section === "source");
watch(() => route.query.section, (v) => { if (v === "advanced" || v === "source") adv.value = true; });
const appVersion = __APP_VERSION__;
// 关于里显示应用版本（安装包版本，trainer.info().version）；前端 package.json 的版本不随发布更新，只在没有桥接时兜底
const shellVersion = computed(() => info.version || appVersion);
const upd = reactive({ supported: false, enabled: true, checking: false, last: null as any, lastCheckAt: 0, help: false });
const updBridge = () => (window.trainer as any)?.update;
async function loadConfig() {
  const cfg: any = await window.trainer!.bank.getConfig();
  src.sourceUrl = src.savedUrl = String(cfg?.sourceUrl || "");
}
onMounted(async () => {
  if (route.query.section === "packs") { router.replace("/downloads"); return; }
  const packsReady = loadPacks().catch(() => null);
  if (window.trainer) {
    Object.assign(info, await window.trainer.info());
    await loadConfig();
    const u = updBridge();
    if (u?.state) { upd.supported = true; try { const st = await u.state(); upd.enabled = st?.enabled !== false; upd.last = st?.last ?? null; upd.lastCheckAt = Number(new Date(st?.lastCheckAt ?? 0)) || 0; } catch { /* */ } }
    await Promise.all([initUiUpdate(), initBackendUpdate(), loadVersions().catch(() => null)]);
    if (!IS_WEB) loadBankSummary();
  }
  if (route.query.section) { await packsReady; go(String(route.query.section)); }
});

const urlChanged = computed(() => src.sourceUrl.trim() !== src.savedUrl.trim());
async function save() {
  if (!window.trainer || !urlChanged.value) return;
  src.saving = true; src.err = "";
  try {
    // bank-set-config 被拒时返回 {ok:false, code, error}（如题包目录地址不是 https），不能当成已保存
    const r: any = await window.trainer.bank.setConfig({ sourceUrl: src.sourceUrl.trim() });
    if (r && r.ok === false) { src.err = r.error || "没有保存成功"; toast(`没有保存：${src.err}`, "error", { ms: 6000 }); return; }
    await loadConfig(); toast("已保存", "ok");
  } catch (e: any) { src.err = e?.message || "没有保存成功"; toast(`没有保存：${src.err}`, "error"); return; }
  finally { src.saving = false; }
  await testSource();
}
async function testSource() {
  if (!window.trainer) return;
  src.testing = true; src.result = "";
  const t0 = performance.now();
  let r: Awaited<ReturnType<NonNullable<typeof window.trainer>["bank"]["catalog"]>>;
  try { r = await window.trainer.bank.catalog({ sourceUrl: src.sourceUrl }); }
  catch (e: any) { src.ok = false; src.result = e?.message || "连接失败"; return; }
  finally { src.testing = false; }
  src.ok = r.ok;
  const where = r.sourceUrl ? `${r.sourceUrl} · ` : "";
  src.result = where + (r.ok ? `题包目录正常 · ${r.packs?.length ?? 0} 个题包 · ${Math.round(performance.now() - t0)} ms` : r.error || "连接失败");
}
async function setAutoUpdate(v: boolean) {
  const u = updBridge(); if (!u) return;
  try { const st = await u.setEnabled(v); upd.enabled = st?.enabled ?? v; } catch (e: any) { toast(e?.message || "没有保存", "error"); }
}
// 「检查更新」：同时查安装包和界面（lib/updater.checkAll）
async function checkNow() {
  upd.checking = true;
  try { const r = await checkAll(); upd.last = r.last ?? upd.last; upd.lastCheckAt = r.lastCheckAt; }
  catch (e: any) { upd.last = { ok: false, error: e?.message || "暂时无法检查更新" }; }
  finally { upd.checking = false; }
}
// 有新版本：打开和侧栏同一个「更新」弹窗（支持的系统里应用内下载安装，不支持时弹窗里给下载页）
async function openUpdate() {
  if (appUpd.phase === "idle" || appUpd.phase === "checking") await checkUpdate(true);
  if (appUpd.phase !== "idle" && appUpd.phase !== "checking") { openUpdateDialog(); return; }
  if (!(await openDownloadPage())) toast("没能打开下载页，请稍后再试，或联系客服获取新版本。", "info");
}
// 新更新机制（外壳给了 update.backend 或三层版本）：小包按钮叫「立即重启」；旧外壳保留原来的「立即生效」和说法
const newMech = computed(() => beUpd.supported || layers.has);
const rbNote = computed(() => rolledBackNote());
// 整包一行：检查到新版本，或主进程已有下载/安装状态（重启后接上的）
const fullBusy = computed(() => ["downloading", "verifying", "installing"].includes(appUpd.phase));
async function fullGo() {
  // 新外壳：可用/断点 → 直接开始（Windows 下载并安装、Mac 下载新版），同时打开弹窗看进度；其他状态只打开弹窗
  if (appUpd.dai && (appUpd.phase === "available" || partial())) { openUpdateDialog(); downloadFull().catch(() => null); return; }
  if (appUpd.dai) { openUpdateDialog(); return; }
  await openUpdate();
}
const updSupported = computed(() => upd.supported || uiUpd.supported);
const about = computed(() => aboutView(upd.last, upd.checking));
const aboutTone = computed(() => (["full", "small-ready", "needs-shell"].includes(about.value.kind) ? "new" : ["check-failed", "small-error"].includes(about.value.kind) ? "warn" : about.value.kind === "latest" ? "ok" : ""));
const aboutAct = computed(() => ["full", "small-ready", "small-busy", "small-error", "needs-shell", "check-failed"].includes(about.value.kind) && !!about.value.detail);
// 小更新：后台和界面哪层下好了都是“重启生效”；后台在就重启整个应用（界面会一起换上）
async function applySmall() { const r = beUpd.staged ? await applyBackendUpdate() : await applyUiUpdate(); if (!r.ok) toast(r.message || "没能重启，请手动关掉应用再打开", "error"); }
async function retrySmall() { await Promise.all([beUpd.error ? retryBackend() : null, uiUpd.error ? retryUi() : null]); }
// 题库一句话：按档位说“装了哪一档、是不是最新”；连不上题库服务就只说装了几个
const bank = reactive({ packs: [] as BankPack[], bundles: [] as BankBundleInfo[], ok: false });
const packLine = computed(() => {
  const n = lib.packs.length;
  if (!n) return "还没有下载题包。去「题包」页选一个档位下载，装好后断网也能练。";
  if (!bank.ok || !bank.packs.length) return `已下载 ${n} 个题包，断网也能练。下载、更新和删除都在「题包」页。`;
  const installed = Object.fromEntries(lib.packs.map((p) => [p.packId, String(p.version)]));
  const sum = tierStatus(resolveBundles(bank.bundles, bank.packs), bank.packs, installed);
  const old = bank.packs.filter((p) => installed[p.id] != null && installed[p.id] !== String(p.version)).length;
  return `${sum.label.replace(/^已装\s+/, "已装")}${old ? `，有 ${old} 个题包可以更新` : "，都是最新的"}。下载、更新和删除都在「题包」页。`;
});
async function loadBankSummary() {
  try { const r = await window.trainer?.bank?.catalog?.(); if (r?.ok) { bank.packs = r.packs || []; bank.bundles = r.bundles || []; bank.ok = true; } } catch { /* 离线：只说装了几个 */ }
}
async function copyDiag() {
  const text = diagnosticText({ info, packs: { total: lib.packs.length, enabled: lib.packs.filter((p) => p.enabled).length }, sourceUrl: src.savedUrl, last: upd.last });
  const ok = await writeClipboard(text);
  toast(ok ? "诊断信息已复制，可以直接粘贴发给客服。" : "没能复制，请重试。", ok ? "ok" : "error");
}
const GITHUB_REPO_URL = "https://github.com/yibol9768-alt/ielts-local";
function openGithubRepo() {
  openExternalUrl(GITHUB_REPO_URL);
}
const themes = [
  { key: "system", label: "跟随系统" }, { key: "light", label: "浅色" }, { key: "dark", label: "深色" }
] as const;
</script>

<template>
  <div class="settings">
    <div class="set-main">
      <div class="set-top drag" />
      <!-- ============ 首屏 ============ -->
      <div v-if="!more" class="set-grid">
        <h2 class="set-h serif">设置</h2>

        <!-- 账号：一行说清登录状态和今天的 AI 额度 -->
        <section id="set-account" class="card set-card">
          <div v-if="!authState.supported" class="set-row">
            <span class="set-ic"><Icon name="key" /></span>
            <div class="grow"><b>AI 访问码</b><p>当前版本用访问码开启 AI；更新到新版本后可以用手机号登录。</p></div>
            <button class="btn sm" @click="openAuth('login')">填写访问码</button>
          </div>
          <div v-else-if="!signed" class="set-row">
            <span class="set-ic"><Icon name="user" /></span>
            <div class="grow"><b>{{ authState.status === "expired" ? "登录已失效" : "还没有登录" }}</b><p>{{ authState.status === "expired" ? "重新登录后继续用 AI，练习记录都还在。" : "登录后可用 AI 讲题、改作文和口语评分；练习不需要登录。" }}</p></div>
            <button class="btn primary sm" @click="openAuth('login')">{{ authState.status === "expired" ? "重新登录" : "登录 / 注册" }}</button>
          </div>
          <div v-else class="set-row">
            <span class="set-ic"><Icon name="user" /></span>
            <div class="grow min0">
              <b class="num">{{ maskPhone(authState.user?.phone) }}</b>
              <p v-if="authState.status === 'offline'">暂时连不上服务器，练习不受影响。</p>
              <p v-else-if="aiTrouble">AI 暂时不可用，稍后再试。<button class="acct-link" type="button" @click="refreshAi">重试</button></p>
              <div v-else-if="authState.quota" class="set-quota"><span class="set-quota-l">今日 AI</span><QuotaChips :quota="authState.quota" size="sm" :stale="authState.quotaStale" /></div>
            </div>
            <button class="btn ghost sm" @click="openMore">账号管理<Icon name="chev-r" size="sm" /></button>
          </div>
          <div v-if="authState.supported && cloudSync.supported" class="set-row set-sub set-sync">
            <span class="set-ic" :class="{ 'set-sync-ok': signed && cloudSync.state === 'synced' }"><Icon :name="signed && cloudSync.state === 'synced' ? 'check' : 'refresh'" size="sm" /></span>
            <div class="grow min0">
              <p class="set-sync-t">{{ syncText }}</p>
            </div>
            <button v-if="signed" class="btn ghost sm" type="button" :disabled="cloudSync.syncing" @click="doSyncNow">{{ cloudSync.syncing ? "同步中…" : "立即同步" }}</button>
          </div>
          <RouterLink to="/membership" class="set-row set-sub set-link">
            <span class="set-ic"><Icon name="spark" size="sm" /></span>
            <div class="grow min0"><b>AI 算力与兑换中心</b><p>基础刷题、模考与同步永久免费；查看今日 AI 额度、算力余额与兑换码激活。</p></div>
            <span class="sv-go">查看<Icon name="chev-r" size="sm" /></span>
          </RouterLink>
        </section>

        <!-- 学习偏好 -->
        <section id="set-appearance" class="card set-card">
          <div class="set-pref"><span class="set-pl">外观</span><div class="seg"><button v-for="t in themes" :key="t.key" :class="{ on: prefs.theme === t.key }" @click="prefs.theme = t.key">{{ t.label }}</button></div></div>
          <div class="set-pref"><span class="set-pl">做题字号</span><div class="seg"><button v-for="t in TEXT_SCALES" :key="t.key" :class="{ on: prefs.textScale === t.key }" @click="prefs.textScale = t.key">{{ t.label }}</button></div></div>
          <div class="set-pref"><span class="set-pl">原文字体</span><div class="seg"><button :class="{ on: prefs.readFont === 'serif' }" @click="prefs.readFont = 'serif'">纸质试卷风格</button><button :class="{ on: prefs.readFont === 'sans' }" @click="prefs.readFont = 'sans'">机考风格</button></div></div>
        </section>

        <!-- 题库：装了哪一档、是不是最新 -->
        <section v-if="!IS_WEB" id="set-packs" class="card set-card">
          <RouterLink to="/downloads" class="set-row set-link">
            <span class="set-ic"><Icon name="box" /></span>
            <div class="grow"><b>题包</b><p>{{ packLine }}</p></div>
            <span class="sv-go">管理<Icon name="chev-r" size="sm" /></span>
          </RouterLink>
        </section>

        <!-- 关于与帮助 -->
        <section id="set-about" class="card set-card">
          <div class="set-row">
            <div class="grow min0 set-about-brand">
              <BrandMark size="md" wordmark />
              <div class="set-about-meta">
                <span class="set-about-ver num">v{{ shellVersion }}</span>
                <span v-if="about.status" class="ab-status" :class="aboutTone">{{ about.status }}</span>
              </div>
              <p v-if="aboutAct" :class="{ 'upd-err-t': about.kind === 'small-error' || appUpd.phase === 'error' }">{{ about.detail }}</p>
              <div v-if="(about.kind === 'full' && appUpd.dai && (fullBusy || partial())) || about.kind === 'small-busy'" class="upd-mini" role="progressbar" :aria-valuenow="Math.round(about.percent)" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: about.percent + '%' }" /></div>
              <p v-if="rbNote" class="upd-soft">新版本启动时出了问题，已自动换回上一版，应用照常可用。</p>
            </div>
            <template v-if="about.kind === 'full'">
              <button v-if="!appUpd.dai" class="btn primary sm" @click="openUpdate">更新到 {{ appUpd.latest || upd.last?.latest }}</button>
              <button v-else-if="fullBusy" class="btn sm" @click="openUpdateDialog">查看</button>
              <button v-else-if="appUpd.phase === 'error'" class="btn sm" @click="openUpdateDialog">查看原因</button>
              <button v-else class="btn primary sm" @click="fullGo">{{ fullActionLabel() }}</button>
            </template>
            <button v-else-if="about.kind === 'small-ready'" class="btn primary sm" :disabled="beUpd.applying || uiUpd.applying" @click="applySmall">{{ beUpd.applying || uiUpd.applying ? "重启中…" : "立即重启" }}</button>
            <button v-else-if="about.kind === 'small-error' && about.canRetry" class="btn sm" @click="retrySmall">重试</button>
            <button v-else-if="updSupported" class="btn sm" :disabled="upd.checking" @click="checkNow"><Icon name="refresh" size="sm" />{{ upd.checking ? "检查中…" : "检查更新" }}</button>
          </div>
          <button type="button" class="set-row set-sub set-link set-action-row" @click="openFeedbackDrawer()">
            <span class="set-ic"><Icon name="help" size="sm" /></span>
            <div class="grow min0"><b>反馈问题 / 提交建议</b><p>提交使用问题、题库勘误或功能建议，可在工单中追踪回复。</p></div>
            <span class="sv-go">反馈<Icon name="chev-r" size="sm" /></span>
          </button>
          <a :href="GITHUB_REPO_URL" target="_blank" rel="noopener noreferrer" class="set-row set-sub set-link" @click.prevent="openGithubRepo">
            <span class="set-ic"><Icon name="flag" size="sm" /></span>
            <div class="grow min0"><b>开源仓库 · GitHub</b><p>去 GitHub 点颗 Star 支持开源维护</p></div>
            <span class="sv-go">GitHub<Icon name="chev-r" size="sm" /></span>
          </a>
          <div class="set-row set-sub">
            <span class="set-ic"><Icon name="chat" /></span>
            <div class="grow min0"><b>联系客服</b><p class="set-copyable">{{ SUPPORT_CONTACT }}</p></div>
          </div>
        </section>

        <button class="card set-card set-row set-link set-more" type="button" @click="openMore">
          <span class="set-ic"><Icon name="gear" /></span>
          <div class="grow"><b>更多设置</b><p>{{ IS_WEB ? "账号安全、学习数据导入导出、诊断信息" : "账号安全、写作参考、导出学习档案、自动更新" }}</p></div>
          <Icon name="chev-r" size="sm" />
        </button>
      </div>

      <!-- ============ 更多设置 ============ -->
      <div v-else class="set-grid">
        <div class="set-back-row"><button class="btn ghost sm" type="button" @click="backMain"><Icon name="chev-l" size="sm" />设置</button><h2 class="set-h serif">更多设置</h2></div>

        <section id="set-account" class="card set-card">
          <header class="set-ch"><h3>账号与安全</h3></header>
          <AccountPanel />
          <div v-if="!authState.supported || signed" class="sv-ai"><AiStatusRow /></div>
        </section>

        <section v-if="!IS_WEB" class="card set-card">
          <header class="set-ch"><h3>做题</h3></header>
          <div class="set-pref"><div class="grow"><span class="set-pl">做题时隐藏写作范文</span><p class="sv-note">打开后，写作做题时看不到范文和提纲，交卷后再看。</p></div><button class="switch" :class="{ on: prefs.hideWritingRef }" role="switch" :aria-checked="prefs.hideWritingRef" aria-label="做题时隐藏写作范文" @click="prefs.hideWritingRef = !prefs.hideWritingRef" /></div>
        </section>

        <WebDataPanel v-if="IS_WEB" id="set-data" />
        <DesktopDataPanel v-else />

        <section id="set-update" class="card set-card">
          <header class="set-ch"><h3>应用</h3></header>
          <div v-if="updSupported" class="set-pref">
            <div class="grow"><span class="set-pl">自动更新</span><p class="sv-note">{{ newMech ? "有新版本时自动下载，重启应用后生效。" : "有新版本时侧栏会提示。" }}</p></div>
            <button class="switch" :class="{ on: upd.enabled }" role="switch" :aria-checked="upd.enabled" aria-label="自动更新" :disabled="!upd.supported" @click="setAutoUpdate(!upd.enabled)" />
          </div>
          <div class="sv-form set-legacy"><LegacyDataRow /></div>
          <div class="set-pref">
            <div class="grow"><span class="set-pl">诊断信息</span><p class="sv-note">客服需要时复制给他们，不含密码和作答内容。</p></div>
            <button class="btn sm" type="button" @click="copyDiag">复制诊断信息</button>
          </div>
        </section>

        <!-- 题包下载地址：只在客服指导下用（?section=advanced 进来，或改过地址），平时不显示 -->
        <section v-if="adv || urlChanged" id="set-advanced" class="card set-card">
          <header class="set-ch"><h3>题包下载地址</h3><p>一般不用改，改错了会下载不了题包。请在客服指导下修改。</p></header>
          <div class="sv-form">
            <label class="sv-f"><span>地址</span><div class="input"><input v-model="src.sourceUrl" class="sv-mono" spellcheck="false" placeholder="https://…" /></div></label>
            <div class="sv-f"><span /><div class="row gap-2"><button class="btn sm" :disabled="src.testing" @click="testSource">{{ src.testing ? "测试中…" : "测试连接" }}</button><button class="btn primary sm" :disabled="!urlChanged || src.saving" @click="save">{{ src.saving ? "保存中…" : "保存" }}</button></div></div>
          </div>
          <div v-if="src.err" class="sv-status bad" role="alert"><Icon name="info" size="sm" />没有保存：{{ src.err }}</div>
          <div v-else-if="src.result" class="sv-status" :class="{ bad: !src.ok }"><Icon :name="src.ok ? 'check' : 'info'" size="sm" />{{ src.result }}</div>
        </section>
      </div>
    </div>
  </div>
</template>

<style>
.settings { flex: 1; min-height: 0; display: flex; }
.set-main { flex: 1; min-width: 0; overflow: auto; background: var(--c-bg); }
.set-top { height: 24px; position: sticky; top: 0; z-index: 1; }
.set-grid { max-width: 680px; margin: 0 auto; padding: 0 32px 48px; display: flex; flex-direction: column; gap: 14px; }
.set-h { font-size: var(--fs-20, 20px); font-weight: 500; margin: 4px 0 2px; }
.set-back-row { display: flex; align-items: center; gap: 10px; margin-left: -8px; }
.set-back-row .set-h { margin: 0; }
.set-card { overflow: hidden; scroll-margin-top: 20px; }
.set-ch { padding: 14px 18px 10px; border-bottom: 1px solid var(--c-divider); }
.set-ch h3 { font-family: var(--font-display); font-size: var(--fs-15); font-weight: 600; }
.set-ch p { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; }
.set-row { display: flex; align-items: center; gap: 12px; padding: 14px 18px; font-size: var(--fs-13); }
.set-row b { font-weight: 600; display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.set-row p { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; line-height: 1.5; }
.set-row .min0 { min-width: 0; }
.set-sub { border-top: 1px solid var(--c-divider); }
.set-link { color: inherit; transition: background var(--dur-fast); }
.set-link:hover { background: var(--c-hover); }
.set-action-row { width: 100%; border: 0; background: transparent; text-align: left; }
.set-about-brand { display: flex; flex-direction: column; gap: 6px; }
.set-about-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.set-about-ver { font-size: var(--fs-12); color: var(--c-text-3); }
button.set-more { width: 100%; text-align: left; border: 1px solid var(--c-border); color: var(--c-text-2); }
.set-ic { width: 30px; height: 30px; border-radius: 9px; background: var(--c-surface-3); display: grid; place-items: center; color: var(--c-text-2); flex: none; }
.logo-ic { background: var(--c-primary-fill); color: var(--c-on-primary); font-family: var(--font-display); font-weight: 600; font-size: 16px; }
.set-quota { display: flex; align-items: center; gap: 8px; margin-top: 4px; flex-wrap: wrap; }
.set-quota-l { font-size: var(--fs-12); color: var(--c-text-3); }
.set-sync { padding-top: 10px; padding-bottom: 10px; }
.set-sync-t { margin-top: 0 !important; font-size: var(--fs-13) !important; color: var(--c-text-2) !important; }
.set-sync-ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.set-pref { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 11px 18px; font-size: var(--fs-13); }
.set-pref + .set-pref, .set-legacy + .set-pref, .set-pref + .set-legacy:not(:empty) { border-top: 1px solid var(--c-divider); }
.set-pl { color: var(--c-text); }
.set-copyable { user-select: text; }
.sv-note { font-size: var(--fs-12); color: var(--c-text-3); margin-top: 2px; line-height: 1.5; }
.sv-form { padding: 6px 18px 14px; }
.set-legacy { padding-top: 0; padding-bottom: 0; }
.set-legacy:empty { display: none; }
.sv-f { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 12px; align-items: center; padding: 7px 0; font-size: var(--fs-13); }
.sv-f + .sv-f { border-top: 1px solid var(--c-divider); }
.sv-f > span:first-child { color: var(--c-text-2); }
.sv-f .input { height: 34px; }
.sv-saved { display: inline-flex; align-items: center; gap: 5px; color: var(--c-correct-text); font-weight: 500; }
.sv-mono { font-family: var(--font-mono); font-size: 12.5px; }
.sv-status { display: flex; align-items: center; gap: 8px; padding: 10px 18px; background: var(--c-correct-soft); color: var(--c-correct-text); font-size: var(--fs-12); }
.sv-status.bad { background: var(--c-warn-soft); color: var(--c-warn-text); }
.sv-ai { border-top: 1px solid var(--c-divider); }
.sv-go { display: inline-flex; align-items: center; gap: 2px; font-size: var(--fs-12); color: var(--c-primary-text); font-weight: 500; white-space: nowrap; }
.ab-status { font-size: var(--fs-12); font-weight: 400; padding: 1px 8px; border-radius: 999px; background: var(--c-surface-3); color: var(--c-text-2); white-space: nowrap; }
.ab-status.ok { background: var(--c-correct-soft); color: var(--c-correct-text); }
.ab-status.new { background: var(--c-surface-3); color: var(--c-primary-text); font-weight: 500; }
.ab-status.warn { background: var(--c-warn-soft); color: var(--c-warn-text); }
.upd-err-t { color: var(--c-warn-text) !important; }
.upd-soft { color: var(--c-text-2) !important; }
.upd-mini { height: 4px; border-radius: 2px; background: var(--c-surface-3); overflow: hidden; margin-top: 6px; }
.upd-mini i { display: block; height: 100%; background: var(--c-primary); border-radius: 2px; transition: width var(--dur) linear; }
/* 手机竖屏（≤720px）：单列，按钮换行 */
@media (max-width: 720px) {
  .set-top { height: 36px; }
  .set-grid { padding: 0 12px 40px; gap: 12px; }
  .set-row { flex-wrap: wrap; padding: 12px 14px; }
  .set-pref { flex-wrap: wrap; padding: 10px 14px; gap: 8px; }
  .set-pref .seg { max-width: 100%; overflow-x: auto; }
  .sv-form { padding: 4px 14px 12px; }
  .sv-f { grid-template-columns: minmax(0, 1fr); gap: 4px; padding: 8px 0; }
  .sv-f .input { height: 40px; }
  .sv-status { flex-wrap: wrap; padding: 10px 14px; }
}
</style>
