// 应用内更新（前端状态机）。主进程接口见 localapp/app/dist-electron/main/ai/API.md「检查新版本与应用内更新」
// 与 main/updater/API.md（错误码）：
//   window.trainer.update.{check, state, setEnabled, openDownload, download, cancel, install, onProgress}
//   state() / onProgress 载荷：{ phase, version, progress:{received,total,percent,speed}|null, error:{code,message}|null, file, sha256, last, current, ... }
//   phase：idle | checking | available | downloading | ready | installing | error（没有单独的“校验中”，校验在 downloading 末尾完成）
// 不支持应用内更新时只给“去下载页”：接口缺 download/install、主进程平台是 Linux、或检查结果里没有本平台安装包（assetName 为空）。
// 模拟：localStorage["trainer.update.mock"] = "1"（成功）| "fail"（下载中途失败）| "sha"（校验不符）| "perm"（mac 无写权限）| "linux"
//   只用于界面验收截图；不设这个开关时永远走真实接口。
import { reactive, ref } from "vue";

export type Phase = "idle" | "checking" | "available" | "downloading" | "verifying" | "ready" | "installing" | "error";
export const upd = reactive({
  phase: "idle" as Phase,
  current: "", latest: "", notes: "", sizeBytes: 0, publishedAt: "",
  received: 0, total: 0, speed: 0,
  error: "", code: "",
  inApp: false, // 能否应用内下载安装
  dialog: false, dismissed: false, mock: "",
  /** 主进程平台 win32 / darwin / linux（决定整包按钮和说明） */
  platform: "",
  /** 外壳有 downloadAndInstall（新更新机制）：Windows「下载并安装」、Mac「下载新版」→ 自动打开安装包；旧外壳为 false，走原来的弹窗流程 */
  dai: false,
  /** Mac 已打开安装包后的拖放说明（主进程 manualInstall / install() 的 message）；有值就持续显示 */
  manualInstall: "",
  /** 这次下载开始时已有的字节（断点续传时 > 0，进度里显示“从 N% 接着下”） */
  resumedFrom: 0
});

const KEY_DISMISS = "trainer.update.dismissed";
const mockMode = import.meta.env.DEV ? (() => { try { return localStorage.getItem("trainer.update.mock") || ""; } catch { return ""; } })() : "";
/** 主进程平台：preload 的 trainer.platform（process.platform）；拿不到时看 UA。仅开发模拟模式按模拟值 */
function platform(): string {
  if (import.meta.env.DEV && mockMode) return mockMode === "linux" ? "linux" : "darwin";
  const p = (window as any).trainer?.platform;
  if (typeof p === "string" && p) return p;
  const ua = navigator.userAgent;
  return /Windows/.test(ua) ? "win32" : /Mac OS X|Macintosh/.test(ua) ? "darwin" : /Linux/.test(ua) ? "linux" : "";
}

// ------------------------------------------------------------ 开发模拟实现（仅 DEV 构建包含，生产构建 tree-shake 清除）
function makeDevMock() {
  let timer: ReturnType<typeof setInterval> | undefined; let got = 0; const total = 96.4 * 1024 * 1024;
  let phase = "idle"; let error: any = null; let failed = false;
  const subs = new Set<(p: any) => void>();
  const snap = () => ({ phase, version: "0.2.5", progress: got ? { received: got, total, percent: (got / total) * 100, speed: phase === "downloading" ? 3.4 * 1024 * 1024 : 0 } : null, error });
  const emit = () => { const s = snap(); subs.forEach((f) => f(s)); return s; };
  let done: ((s: any) => void) | undefined;
  return {
    async check() { await new Promise((r) => setTimeout(r, 300)); phase = "available"; return { ok: true, current: "0.2.4", latest: "0.2.5", hasUpdate: true, assetName: "IELTS-Trainer-0.2.5-mac-universal.dmg", sizeBytes: total, publishedAt: "2026-12-07T12:00:00Z", notes: "## 0.2.5 更新要点\n- 首次使用改成先定目标，再按目标推荐题包\n- 侧栏整理：今天 / 计划 / 报告，问教练改成抽屉\n- 所有数值选择改用滑动条\n- 修复：进过单词页后「今天」的进度环变形\n- 应用内一键更新" }; },
    download() {
      clearInterval(timer); phase = "downloading"; error = null; if (got >= total) got = 0; emit();
      return new Promise((resolve) => {
        done = resolve;
        timer = setInterval(() => {
          got = Math.min(total, got + total / 28);
          if (mockMode === "fail" && !failed && got > total * 0.42) { failed = true; clearInterval(timer); phase = "error"; error = { code: "DOWNLOAD_FAILED", message: "网络中断，下载没有完成" }; resolve(emit()); return; }
          if (got >= total) {
            clearInterval(timer);
            if (mockMode === "sha") { got = 0; phase = "error"; error = { code: "SHA256_MISMATCH", message: "安装包校验不一致，文件已删除" }; }
            else phase = "ready";
            resolve(emit()); return;
          }
          emit();
        }, 220);
      });
    },
    async cancel() { clearInterval(timer); phase = "available"; const s = emit(); done?.(s); return s; },
    async install() {
      await new Promise((r) => setTimeout(r, 900));
      if (mockMode === "perm") return { ok: false, code: "UPDATE_NEEDS_PERMISSION", message: "没有权限替换“应用程序”里的旧版本", platform: "darwin" };
      return { ok: false, code: "UPDATE_MOCK", message: "（模拟）真实环境这里会退出并自动重新打开新版本" };
    },
    async state() { return snap(); },
    onProgress(f: (p: any) => void) { subs.add(f); return () => subs.delete(f); },
    async openDownload() { return true; }
  };
}

const api = (): any => {
  if (import.meta.env.DEV && mockMode) {
    return (window as any).__updMock || ((window as any).__updMock = makeDevMock());
  }
  return (window.trainer as any)?.update;
};

// ------------------------------------------------------------ 事件归一
const num = (...xs: unknown[]) => { for (const x of xs) { const n = Number(x); if (x != null && Number.isFinite(n)) return n; } return NaN; };
function onEvent(p: any) {
  if (!p || typeof p !== "object") return;
  const pr = p.progress && typeof p.progress === "object" ? p.progress : {};
  const got = num(pr.received, p.received, p.downloaded, p.transferred);
  const tot = num(pr.total, p.total, p.totalBytes);
  const sp = num(pr.speed, p.speed, p.bytesPerSecond);
  if (!Number.isNaN(got)) upd.received = got;
  if (!Number.isNaN(tot) && tot > 0) upd.total = tot;
  if (!Number.isNaN(sp)) upd.speed = sp;
  let ph = String(p.phase || "");
  if (typeof p.manualInstall === "string" && p.manualInstall) upd.manualInstall = p.manualInstall;
  // error 是“最近一次失败”，phase 已回到 available/downloading 时不算当前出错
  if (ph === "error") { fail(p); return; }
  // 主进程没有单独的“校验中”：下载到 100% 后仍是 downloading，这段时间在算 SHA-256
  if (ph === "downloading" && upd.total > 0 && upd.received >= upd.total) ph = "verifying";
  if (["downloading", "verifying", "ready", "installing", "available"].includes(ph)) {
    upd.phase = ph as Phase;
    if (ph !== "downloading") upd.speed = 0;
  }
}
/** 上次整包安装的结果（新外壳在重启后从 installOutcome 读到）：失败时进入可重试的错误状态 */
function applyInstallOutcome(st: any) {
  const o = st && typeof st === "object" ? String(st.installOutcome || "") : "";
  if (!o || o === "OK") return;
  fail({ code: o, message: st.error?.code === o ? st.error.message : "" });
}
function fail(r: any) {
  const e = r?.error && typeof r.error === "object" ? r.error : null;
  upd.phase = "error";
  upd.code = String(r?.code || e?.code || "UPDATE_ERROR");
  upd.error = String(r?.message || e?.message || (typeof r?.error === "string" ? r.error : "") || "更新没有完成");
}

let off: (() => void) | undefined;
function listen() {
  if (off) return;
  const a = api();
  if (typeof a?.onProgress === "function") { const o = a.onProgress(onEvent); off = typeof o === "function" ? o : () => {}; }
}

// ------------------------------------------------------------ 对外
let lastCheck: any = null; // 最近一次 check() 的结果（设置页「检查更新」用）
let checked = false; // 每次启动只查一次（侧栏随页面重挂载时不重复查；主进程本身也缓存 24 小时）
export async function checkUpdate(force = false) {
  if (checked && !force) return; checked = true;
  const a = api();
  if (typeof a?.check !== "function") return;
  upd.mock = import.meta.env.DEV ? mockMode : "";
  try {
    const raw = await a.check(force ? { force: true } : undefined);
    if (raw && typeof raw === "object" && raw.enabled === false) return; // 用户关了自动检查：.last 仍是上次结果，不提示
    // 文档写 check() 返回结果对象；实测主进程返回 state() 形状（结果在 .last 里）——两种都认
    const r = raw && typeof raw === "object" && !("latest" in raw) && raw.last && typeof raw.last === "object" ? raw.last : raw;
    lastCheck = r;
    if (!r?.ok || !r.hasUpdate || !r.latest) return;
    upd.current = String(r.current || ""); upd.latest = String(r.latest); upd.notes = String(r.notes || "");
    upd.sizeBytes = Number(r.sizeBytes || r.size || 0); upd.publishedAt = String(r.publishedAt || "");
    upd.platform = platform();
    upd.inApp = typeof a.download === "function" && typeof a.install === "function" && upd.platform !== "linux" && !!r.assetName;
    upd.dai = upd.inApp && typeof a.downloadAndInstall === "function" && (upd.platform === "win32" || upd.platform === "darwin");
    let d = ""; try { d = localStorage.getItem(KEY_DISMISS) || ""; } catch { /* 无存储 */ }
    upd.dismissed = d === upd.latest;
    // 主进程可能已在下载 / 已下载好（上次没装，重启后由 download.json 恢复 ready）/ 取消过（保留进度）：接上它的状态
    if (upd.inApp) {
      listen();
      try {
        const st = await a.state?.();
        if (st?.phase && st.phase !== "idle" && st.phase !== "checking") onEvent(st);
        if (upd.dai) { if (typeof st?.manualInstall === "string" && st.manualInstall) upd.manualInstall = st.manualInstall; applyInstallOutcome(st); }
      } catch { /* 忽略 */ }
    }
    if (upd.phase === "idle" || upd.phase === "checking") upd.phase = "available";
  } catch (e: any) { lastCheck = { ok: false, error: e?.message || "暂时无法检查更新" }; /* 断网等：静默 */ }
}
export function dismissBar() { upd.dismissed = true; try { localStorage.setItem(KEY_DISMISS, upd.latest); } catch { /* 忽略 */ } }
export function openUpdateDialog() { upd.dialog = true; }

/** 开始或继续下载（主进程支持断点续传：取消后再调用从断点接着下） */
export async function startDownload() {
  const a = api(); if (!upd.inApp) return;
  listen();
  upd.error = ""; upd.code = ""; upd.speed = 0; upd.total = upd.total || upd.sizeBytes; upd.phase = "downloading";
  upd.resumedFrom = upd.received > 0 && upd.received < upd.total ? upd.received : 0;
  try {
    // download() 在下完（或取消、出错）时才返回最新 state()，过程中的进度走 onProgress
    const r = await a.download();
    if (r && r.ok === false) { fail(r); return; }
    if (r && typeof r === "object" && r.phase) onEvent(r);
    else { const st = await a.state?.().catch(() => null); if (st) onEvent(st); }
  } catch (e: any) { fail(e); }
}
export async function cancelDownload() {
  try { const st = await api()?.cancel?.(); if (st && typeof st === "object") onEvent(st); } catch { /* 忽略 */ }
  upd.phase = "available"; upd.speed = 0; // 已下载的部分保留（received 不清零），下次接着下
}
export async function installNow() {
  upd.phase = "installing"; upd.error = ""; upd.code = "";
  try {
    const r = await api().install();
    if (r && r.ok === false) { fail(r); return; }
    afterInstall(r);
    // Windows 成功时主进程会退出应用并重启新版本，这里不用再做什么
  } catch (e: any) { fail(e); }
}
/** 安装动作的返回：Mac 打开了安装包（manual-dmg，应用不退出）→ 回到“已下好”并持续显示拖放说明 */
function afterInstall(r: any) {
  if (r && typeof r === "object" && (r.action === "manual-dmg" || r.relaunch === false)) {
    upd.manualInstall = String(r.message || r.state?.manualInstall || "已打开磁盘映像。");
    upd.phase = "ready";
  }
}
/** 新更新机制的整包一步：Windows「下载并安装」只下载（下好后点「安装并重启」）；Mac「下载新版」下载 → 校验 → 自动打开安装包 */
export async function downloadFull() {
  const a = api(); if (!upd.inApp) return;
  if (!upd.dai || upd.platform !== "darwin") { await startDownload(); return; }
  listen();
  upd.error = ""; upd.code = ""; upd.speed = 0; upd.total = upd.total || upd.sizeBytes; upd.manualInstall = "";
  upd.resumedFrom = upd.received > 0 && upd.received < upd.total ? upd.received : 0;
  if (upd.phase !== "ready") upd.phase = "downloading";
  try {
    const r = await a.downloadAndInstall();
    if (r && r.ok === false) { fail(r.state?.error && !r.code ? r.state : r); return; }
    afterInstall(r);
    if (upd.phase !== "ready") { const st = r?.state ?? await a.state?.().catch(() => null); if (st) onEvent(st); }
  } catch (e: any) { fail(e); }
}
/** Windows 安装被拦/中断后的「重试」：主进程 downloadAndInstall 会在需要时重新下载，再安装并重启 */
export async function retryInstallFull() {
  const a = api(); if (typeof a?.downloadAndInstall !== "function") { await startDownload(); return; }
  listen(); upd.error = ""; upd.code = ""; upd.phase = "installing";
  try { const r = await a.downloadAndInstall(); if (r && r.ok === false) { fail(r); return; } afterInstall(r); } catch (e: any) { fail(e); }
}
/** 错误状态的「重试」该做什么 */
export function retryFull() {
  if (import.meta.env.DEV && upd.code === "UPDATE_MOCK") return installNow();
  if (upd.dai && /^WINDOWS_INSTALL_/.test(upd.code)) return retryInstallFull();
  return downloadFull();
}
/** Mac：拖放说明里的「重新打开安装包」 */
export async function reopenImage() { if (upd.phase === "ready") await installNow(); }
/** 整包的一句话（设置页和侧栏共用）；没有整包更新时返回 "" */
export function fullUpdateText(): string {
  if (upd.phase === "downloading") return `正在下载新版本 ${upd.total ? Math.floor((upd.received / upd.total) * 100) : 0}%`;
  if (upd.phase === "verifying") return "正在校验新版本…";
  if (upd.phase === "installing") return upd.platform === "darwin" ? "正在打开安装包…" : "正在安装…";
  if (upd.phase === "ready" && upd.manualInstall) return "退出雅思训练，把新版拖到“应用程序”替换";
  if (upd.phase === "ready") return `新版本 ${upd.latest} 已下好 · 需要安装`;
  if (upd.phase === "error") return "更新没有完成";
  if (partial()) return `新版本 ${upd.latest} 已下载 ${Math.floor((upd.received / upd.total) * 100)}%，可接着下`;
  if (upd.phase === "available") return `新版本 ${upd.latest} · 需要安装`;
  return "";
}
/** 整包主按钮的文字（按平台；旧外壳保持原来的说法） */
export function fullActionLabel(): string {
  if (!upd.inApp) return "去下载页";
  if (upd.phase === "ready") return upd.manualInstall ? "重新打开安装包" : "安装并重启";
  if (partial()) return "继续下载";
  if (upd.dai && upd.platform === "win32") return "下载并安装";
  if (upd.dai && upd.platform === "darwin") return "下载新版";
  return "立即更新";
}
export async function openDownloadPage(): Promise<boolean> {
  try { return !!(await api()?.openDownload?.()); } catch { return false; }
}

// ------------------------------------------------------------ 展示
export const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(n >= 100 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
/** 已下载了一部分（取消过）：显示“继续下载 · 已下载 N%” */
export const partial = () => upd.phase === "available" && upd.received > 0 && upd.total > 0 && upd.received < upd.total;
/** 重试不会有用的错误：不显示「重试」，只给“去下载页手动安装” */
const NO_RETRY = new Set(["UPDATE_UNSUPPORTED", "UPDATE_NEEDS_PERMISSION", "SIGNATURE_INVALID", "BAD_ASSET_NAME", "BAD_ASSET_URL", "BAD_ASSET_SOURCE", "NO_BANK_SOURCE", "TOO_LARGE", "DMG_INVALID", "WINDOWS_RELAUNCH_FAILED"]);
export const canRetry = (code: string) => !NO_RETRY.has(code);
export function errorText(code: string, msg: string) {
  switch (code) {
    case "UPDATE_UNSUPPORTED": return "这个系统暂不支持应用内更新，请去下载页下载新版本。";
    case "UPDATE_NEEDS_PERMISSION": return "没有权限替换当前安装的应用（可能装在需要管理员权限的位置）。可以去下载页下载安装包，打开后手动拖入“应用程序”。";
    case "SHA256_MISMATCH": case "UPDATE_SHA_MISMATCH": case "SIZE_MISMATCH": return "下载的安装包校验不一致，已丢弃，没有安装。可以重试，或去下载页手动下载。";
    case "SHA256_REQUIRED": case "SHA256_FETCH_FAILED": case "SHA256_INVALID": return "没能拿到安装包的校验值，为了安全没有下载。可以稍后重试，或去下载页手动下载。";
    case "DOWNLOAD_FAILED": case "HTTP_ERROR": case "TOO_MANY_REDIRECTS": case "UPDATE_DOWNLOAD_FAILED": return `下载没有完成：${msg || "网络中断"}。重试会从断开的地方接着下。`;
    case "UPDATE_FILE_MISSING": case "NOT_READY": return "安装包不见了或还没下完，需要重新下载。";
    case "NO_UPDATE_INFO": case "NO_UPDATE": return "还没有拿到新版本信息，请稍后重试。";
    case "BUSY": return "正在安装，请稍等。";
    case "WINDOWS_INSTALL_BLOCKED": return "Windows 拦下了安装（安装包暂未签名）。如果出现“Windows 已保护你的电脑”，点「更多信息」→「仍要运行」，或在系统安全设置里放行后重试。";
    case "WINDOWS_INSTALL_INTERRUPTED": return "安装中途被打断，旧版本保持不变，可以重试。";
    case "WINDOWS_RELAUNCH_FAILED": return "新版本已安装，但没能自动打开，请手动打开雅思训练。";
    case "SIGNATURE_INVALID": case "DMG_INVALID": return "安装包签名或内容校验没有通过，没有安装。请去下载页手动下载。";
    case "DMG_MOUNT_FAILED": case "INSTALL_FAILED": case "RELAUNCH_FAILED": return `安装没有完成：${msg || "替换旧版本时出错"}。旧版本保持不变，可以重试或去下载页手动安装。`;
    case "BAD_ASSET_NAME": case "BAD_ASSET_URL": case "BAD_ASSET_SOURCE": case "NO_BANK_SOURCE": case "TOO_LARGE": return "这次发布的安装包信息不完整，没有下载。请去下载页手动下载。";
    default: return msg || "更新没有完成，请重试或去下载页手动安装。";
  }
}
/** 更新说明是 Markdown 原文：只取纯文本行（去掉 #、列表符号），不渲染 HTML */
export function noteLines(md: string, max = 12): { text: string; head: boolean }[] {
  return md.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, max)
    .map((l) => ({ head: /^#{1,6}\s/.test(l), text: l.replace(/^#{1,6}\s*/, "").replace(/^[-*+]\s+/, "").replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") }));
}

// ------------------------------------------------------------ 界面热更新（window.trainer.update.ui，main/updater/API.md「界面热更新」）
// state() / onChange 载荷：{ phase: idle|checking|downloading|ready|latest|needs-shell|error|disabled, active:{version,source,trial},
//   bundledVersion, shellVersion, staged, latest:{version,minShell,...}|null, progress, error, rolledBack, lastCheckAt }
export const uiUpd = reactive({
  supported: false, phase: "", active: "", source: "", staged: "", latest: "", minShell: "",
  percent: 0, error: "", rolledBack: "", lastCheckAt: 0, applying: false, canRetry: true,
  /** 用户点过「忽略这一版」的版本（主进程记住）；sidebar = 侧栏该提示的版本（已排除忽略的），旧外壳没有该字段时为 null */
  ignored: "", sidebar: null as string | null, canIgnore: false
});
const uiApi = (): any => (window.trainer as any)?.update?.ui;
const ts = (v: unknown) => { const n = typeof v === "number" ? v : Date.parse(String(v || "")); return Number.isFinite(n) ? n : 0; };
export function setUiState(st: any) {
  if (!st || typeof st !== "object") return;
  uiUpd.phase = String(st.phase || "");
  uiUpd.active = String(st.active?.version || ""); uiUpd.source = String(st.active?.source || "");
  uiUpd.staged = String(st.staged || "");
  uiUpd.latest = String(st.latest?.version || ""); uiUpd.minShell = String(st.latest?.minShell || "");
  uiUpd.percent = Math.max(0, Math.min(100, Number(st.progress?.percent) || 0));
  uiUpd.error = st.phase === "error" ? String(st.error?.message || "界面更新没有完成") : "";
  uiUpd.canRetry = st.canRetry !== false;
  uiUpd.rolledBack = rbVersion(st.rolledBack ?? st.active?.rolledBack);
  uiUpd.lastCheckAt = ts(st.lastCheckAt) || uiUpd.lastCheckAt;
  uiUpd.ignored = String(st.ignoredVersion || "");
  uiUpd.sidebar = "sidebarVersion" in st ? String(st.sidebarVersion || "") : null;
}
/** 侧栏是否提示这个待生效的界面版本：主进程给了 sidebarVersion 就用它（已排除忽略的版本） */
export function uiSidebarVersion(): string { return uiUpd.sidebar === null ? uiUpd.staged : uiUpd.sidebar; }
/** 「忽略这一版」：主进程记住版本号，侧栏不再提示，有更新的版本时再提示 */
export async function ignoreUiVersion(version = uiUpd.staged): Promise<{ ok: boolean; message?: string }> {
  const u = uiApi(); if (typeof u?.ignore !== "function" || !version) return { ok: false, message: "当前版本不支持忽略" };
  try { const r = await u.ignore(version); if (r?.state) setUiState(r.state); return r?.ok ? { ok: true } : { ok: false, message: r?.message || "没能忽略这一版" }; }
  catch (e: any) { return { ok: false, message: e?.message || "没能忽略这一版" }; }
}
/** 取消忽略，重新提示 */
export async function clearUiIgnored(): Promise<void> {
  const u = uiApi(); if (typeof u?.clearIgnored !== "function") return;
  try { const r = await u.clearIgnored(); if (r?.state) setUiState(r.state); } catch { /* */ }
}
let uiOff: (() => void) | undefined;
/** 读一次界面热更新状态并订阅变化（侧栏和设置页共用；重复调用只订阅一次） */
export async function initUiUpdate() {
  const u = uiApi(); if (!u?.state) return;
  uiUpd.supported = true; uiUpd.canIgnore = typeof u.ignore === "function";
  try { setUiState(await u.state()); } catch { /* 旧外壳 */ }
  // 界面切换/回退后版本号会变：收到事件顺便重读三层版本
  if (!uiOff && typeof u.onChange === "function") { const o = u.onChange((st: any) => { setUiState(st); loadVersions().catch(() => null); }); uiOff = typeof o === "function" ? o : () => {}; }
}
/** 立即生效：主进程原子切换后重载所有窗口（保留当前路由） */
export async function applyUiUpdate(): Promise<{ ok: boolean; message?: string }> {
  const u = uiApi(); if (!u?.apply) return { ok: false, message: "当前版本不支持界面更新" };
  uiUpd.applying = true;
  try { const r = await u.apply(); if (r?.state) setUiState(r.state); return r?.ok ? { ok: true } : { ok: false, message: r?.message || "没能切换界面" }; }
  catch (e: any) { return { ok: false, message: e?.message || "没能切换界面" }; }
  finally { uiUpd.applying = false; }
}
/** 界面更新的一句话状态（侧栏提示条、设置页共用）；没有要说的返回 "" */
export function uiUpdateText(): string {
  if (uiUpd.staged) return `界面更新 ${uiUpd.staged} 已下载，重启后生效`;
  if (uiUpd.phase === "downloading") return `正在下载界面更新${uiUpd.latest ? ` ${uiUpd.latest}` : ""}${uiUpd.percent ? ` ${Math.floor(uiUpd.percent)}%` : "…"}`;
  if (uiUpd.phase === "needs-shell" && uiUpd.latest) return `界面更新 ${uiUpd.latest} 需要先升级到 ${uiUpd.minShell || "新版本"}`;
  if (uiUpd.rolledBack) return "新版本启动出错，已自动换回上一版";
  if (uiUpd.error) return `界面更新没有完成：${uiUpd.error}`;
  return "";
}
/** 「检查更新」：同时检查安装包更新和界面更新（强制，不受 6 小时节流）。返回安装包检查结果（state() 形状里的 .last） */
export async function checkAll(): Promise<{ last: any; lastCheckAt: number }> {
  const a = (window.trainer as any)?.update;
  const u = uiApi();
  const b = beApi();
  // 安装包：走 checkUpdate(true)（只调一次 check，侧栏提示条也跟着更新）；界面：ui.check({force}) 绕过 6 小时节流；
  // 后台：backend.check({force})（主进程 update.check 也会触发它，并发检查共用同一次操作）
  await Promise.all([
    checkUpdate(true).catch(() => null),
    typeof u?.check === "function" ? u.check({ force: true }).then(setUiState).catch(() => null) : Promise.resolve(null),
    typeof b?.check === "function" ? b.check({ force: true }).then(setBackendState).catch(() => null) : Promise.resolve(null)
  ]);
  try { if (u?.state) setUiState(await u.state()); } catch { /* */ }
  try { if (b?.state) setBackendState(await b.state()); } catch { /* */ }
  await loadVersions().catch(() => null);
  let st: any = null;
  try { st = await a?.state?.(); } catch { /* */ }
  const last = st?.last ?? lastCheck;
  return { last, lastCheckAt: ts(st?.lastCheckAt) || ts(last?.checkedAt) || Date.now() };
}

// ------------------------------------------------------------ 三层版本（trainer.info() 的 shellVersion / backendVersion / uiVersion，docs/UPDATE-BRIDGE.md）
export const layers = reactive({ shell: "", backend: "", ui: "", /** 外壳给了后台/界面版本（新更新机制）；旧外壳为 false，设置页按原来两行显示 */ has: false });
export async function loadVersions() {
  const i: any = await window.trainer?.info?.();
  if (!i || typeof i !== "object") return;
  layers.shell = String(i.shellVersion || i.version || "");
  layers.backend = String(i.backendVersion || "");
  layers.ui = String(i.uiVersion || "");
  layers.has = !!(layers.backend || layers.ui);
}
/** 「外壳 x.y.z · 后台 x.y.z.n · 界面 x.y.z.n」（缺哪层就不写哪层） */
export function versionLine(): string {
  return [["外壳", layers.shell], ["后台", layers.backend], ["界面", layers.ui]].filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(" · ");
}

// ------------------------------------------------------------ 后台小包（window.trainer.update.backend）
// state() / onChange：{ phase: idle|checking|disabled|latest|downloading|ready|needs-shell|skipped-bad|error,
//   active:{version,source,rolledBack}, staged, latest:{version,minShell,...}|null, progress, error, canRetry, bad, lastCheckAt }
export const beUpd = reactive({
  supported: false, phase: "", active: "", source: "", staged: "", latest: "", minShell: "",
  percent: 0, error: "", canRetry: false, rolledBack: "", bad: [] as string[], lastCheckAt: 0, applying: false
});
const beApi = (): any => (window.trainer as any)?.update?.backend;
/** rolledBack 可能是版本号字符串，也可能是 { version, reason } */
function rbVersion(v: any): string { return !v ? "" : typeof v === "string" ? v : String(v.version || ""); }
const pctOf = (p: any) => {
  if (!p || typeof p !== "object") return 0;
  const n = Number(p.percent);
  if (p.percent != null && Number.isFinite(n)) return Math.max(0, Math.min(100, n));
  const r = Number(p.received), t = Number(p.total);
  return t > 0 && Number.isFinite(r) ? Math.max(0, Math.min(100, (r / t) * 100)) : 0;
};
export function setBackendState(st: any) {
  if (!st || typeof st !== "object") return;
  beUpd.phase = String(st.phase || "");
  beUpd.active = String(st.active?.version || ""); beUpd.source = String(st.active?.source || "");
  beUpd.staged = String(st.staged || "");
  beUpd.latest = String(st.latest?.version || ""); beUpd.minShell = String(st.latest?.minShell || "");
  beUpd.percent = pctOf(st.progress);
  beUpd.error = st.phase === "error" ? String(st.error?.message || "后台更新没有完成") : "";
  beUpd.canRetry = st.phase === "error" && st.canRetry !== false;
  beUpd.rolledBack = rbVersion(st.active?.rolledBack ?? st.rolledBack);
  beUpd.bad = Array.isArray(st.bad) ? st.bad.map(String) : [];
  beUpd.lastCheckAt = ts(st.lastCheckAt) || beUpd.lastCheckAt;
}
let beOff: (() => void) | undefined;
/** 读一次后台更新状态并订阅（旧外壳没有 update.backend 时什么都不做） */
export async function initBackendUpdate() {
  const b = beApi(); if (typeof b?.state !== "function") return;
  let st: any;
  try { st = await b.state(); } catch { /* */ }
  // 主进程没有独立后台时 state() 返回 null：按不支持后台小包处理
  if (st === null) { beUpd.supported = false; return; }
  beUpd.supported = true;
  setBackendState(st);
  if (!beOff && typeof b.onChange === "function") { const o = b.onChange(setBackendState); beOff = typeof o === "function" ? o : () => {}; }
}
/** 立即重启（主进程 relaunch，下次启动用新后台） */
export async function applyBackendUpdate(): Promise<{ ok: boolean; message?: string }> {
  const b = beApi(); if (typeof b?.apply !== "function") return { ok: false, message: "当前版本不支持后台更新" };
  beUpd.applying = true;
  try {
    const r = await b.apply(); if (r?.state) setBackendState(r.state);
    if (r?.ok) return { ok: true };
    beUpd.applying = false;
    return { ok: false, message: r?.code === "NOT_READY" ? "更新还没准备好，请稍后再试" : r?.message || "没能重启" };
  } catch (e: any) { beUpd.applying = false; return { ok: false, message: e?.message || "没能重启" }; }
}
/** 后台小包下载失败后的「重试」 */
export async function retryBackend() {
  const b = beApi(); if (typeof b?.check !== "function") return;
  try { setBackendState(await b.check({ force: true })); } catch { /* */ }
}
/** 界面小包失败后的「重试」 */
export async function retryUi() {
  const u = uiApi(); if (typeof u?.check !== "function") return;
  try { setUiState(await u.check({ force: true })); } catch { /* */ }
}

// ------------------------------------------------------------ 小包一句话（后台 / 界面共用）
export type SmallKind = "" | "downloading" | "verifying" | "ready" | "needs-shell" | "error";
export interface SmallView { kind: SmallKind; version: string; percent: number; text: string; canRetry: boolean }
export function smallView(layer: "backend" | "ui"): SmallView {
  const s = layer === "backend" ? beUpd : uiUpd;
  const name = layer === "backend" ? "后台更新" : "界面更新";
  const v = s.staged || s.latest;
  const out = (kind: SmallKind, text: string, canRetry = false): SmallView => ({ kind, version: v, percent: Math.floor(s.percent), text, canRetry });
  if (s.staged) return out("ready", `${name} ${s.staged} 已准备好，重启后生效`);
  if (s.phase === "downloading") return s.percent >= 100 ? out("verifying", `${name}${v ? ` ${v}` : ""} 校验中…`) : out("downloading", `${name}${v ? ` ${v}` : ""} 下载中 ${Math.floor(s.percent)}%`);
  if (s.phase === "needs-shell" && s.latest) return out("needs-shell", `${name} ${s.latest} 需要先安装新版本${s.minShell ? ` ${s.minShell}` : ""}`);
  if (s.error) return out("error", `${name}没有完成：${s.error}`, s.canRetry);
  return out("", "");
}
/** 自动回退后的温和提示（后台或界面任一层回退过） */
export function rolledBackNote(): string {
  return beUpd.rolledBack || uiUpd.rolledBack ? "新版本启动出错，已自动换回上一版" : "";
}
/** 已准备好、重启即可生效的小更新版本（侧栏用；排除用户忽略过的） */
const KEY_BE_DISMISS = "trainer.update.backend.dismissed";
export function smallReadyVersion(): string {
  let d = ""; try { d = localStorage.getItem(KEY_BE_DISMISS) || ""; } catch { /* */ }
  const be = beUpd.staged && beUpd.staged !== d ? beUpd.staged : "";
  return be || uiSidebarVersion();
}
/** 侧栏「忽略这一版」（小更新）：后台版本记在本机，界面版本交给主进程 */
export async function ignoreSmall() {
  if (beUpd.staged) { try { localStorage.setItem(KEY_BE_DISMISS, beUpd.staged); } catch { /* */ } beStamp.value++; }
  const v = uiSidebarVersion();
  if (v) await ignoreUiVersion(v).catch(() => null);
}
/** 让依赖 localStorage 的计算属性在忽略后刷新 */
export const beStamp = ref(0);

// ------------------------------------------------------------ 侧栏更新条（一句话，按更新类型）
export interface SideBar { text: string; closable: boolean; kind: "full" | "small"; icon: "download" | "check" }
export function sidebarBar(uiDismissed = ""): SideBar | null {
  void beStamp.value;
  const full = (text: string, closable: boolean, icon: SideBar["icon"] = "download"): SideBar => ({ text, closable, kind: "full", icon });
  if (upd.phase === "downloading") return full(`正在下载新版本 ${upd.total ? Math.floor((upd.received / upd.total) * 100) : 0}%`, false);
  if (upd.phase === "verifying") return full("正在校验新版本…", false);
  if (upd.phase === "installing") return full(fullUpdateText(), false);
  if (upd.phase === "ready" && upd.manualInstall) return full("拖入“应用程序”替换", true, "check");
  if (upd.phase === "ready") return full(upd.dai ? "新版本已下好 · 需要安装" : `新版本 ${upd.latest} 已下好 · 安装`, false, "check");
  if (upd.phase === "error") return full("更新没有完成 · 查看", true);
  if (partial() && !upd.dismissed) return full(`已下载 ${Math.floor((upd.received / upd.total) * 100)}% · 继续更新`, true);
  if (upd.phase === "available" && !upd.dismissed) return full(upd.dai ? `新版本 ${upd.latest} · 需要安装` : `有新版本 ${upd.latest} · 更新`, true);
  // 小更新已在后台下好：提示一下，点开设置页「关于」（那里有「立即重启」），不在侧栏直接重启
  const sv = smallReadyVersion();
  if (sv && uiDismissed !== sv) return { text: beUpd.supported ? "小更新已下好 · 重启即可" : `界面更新 ${sv} 已下好 · 重启后生效`, closable: true, kind: "small", icon: "check" };
  return null;
}

// ------------------------------------------------------------ 关于页（普通用户版）
// 关于页只说用户关心的：现在的版本、是不是最新、有没有要点的按钮。外壳/后台/界面三层、目录、运行环境这些
// 不在界面上出现，只进「复制诊断信息」（diagnosticText）给客服。
export type AboutKind = "" | "checking" | "latest" | "full" | "small-ready" | "small-busy" | "small-error" | "needs-shell" | "check-failed" | "disabled";
export interface AboutView { kind: AboutKind; status: string; detail: string; percent: number; canRetry: boolean }
/** last = 主进程 update.state().last（安装包检查结果）；checking = 正在手动检查 */
export function aboutView(last: any, checking = false): AboutView {
  const v = (kind: AboutKind, status: string, detail = "", percent = 0, canRetry = false): AboutView => ({ kind, status, detail, percent, canRetry });
  if (checking) return v("checking", "正在检查…");
  const fullBusy = ["downloading", "verifying", "installing"].includes(upd.phase);
  if (last?.hasUpdate || fullBusy || (upd.latest && upd.phase !== "idle" && upd.phase !== "checking")) {
    return v("full", `有新版本 ${upd.latest || last?.latest || ""}`.trim(), fullUpdateText() || "新版本需要下载安装，安装后题包和练习记录都会保留。", upd.total ? Math.min(100, (upd.received / upd.total) * 100) : 0);
  }
  if (beUpd.staged || uiUpd.staged) return v("small-ready", "更新已下好", "重启应用就能用上新版本，练习记录不受影响。");
  const busy = [beUpd, uiUpd].find((s) => s.phase === "downloading");
  if (busy) return v("small-busy", "正在下载更新", busy.percent >= 100 ? "正在检查下载的文件…" : `已下载 ${Math.floor(busy.percent)}%，下好后重启即可，不用重装。`, busy.percent);
  if ((beUpd.phase === "needs-shell" && beUpd.latest) || (uiUpd.phase === "needs-shell" && uiUpd.latest)) return v("needs-shell", "有新版本", "这次更新需要下载安装新版本，侧栏会提示。");
  // 只是“检查”没连上（还不知道有没有新版本）：按检查失败说，不说成下载失败
  const dlErr = [beUpd, uiUpd].filter((s) => s.error && s.latest);
  if ((beUpd.error || uiUpd.error) && !dlErr.length) return v("check-failed", "暂时检查不了", "可能是网络不通，联网后点「检查更新」再试。");
  if (dlErr.length) return v("small-error", "更新没下载成功", "应用照常可用，稍后会自动再试，也可以现在重试。", 0, dlErr.every((s) => s.canRetry));
  if (last?.ok === false) return v("check-failed", "暂时检查不了", "可能是网络不通，联网后点「检查更新」再试。");
  if (last?.disabled) return v("disabled", "自动检查已关闭");
  return v("latest", last ? "已是最新版本" : "");
}
/** 「复制诊断信息」：给客服排查用的纯文本，界面上不展示。不含账号、访问码、令牌 */
export function diagnosticText(extra: { info?: any; packs?: { total: number; enabled: number }; sourceUrl?: string; last?: any; now?: Date } = {}): string {
  const i = extra.info || {};
  const lines = [
    "雅思训练诊断信息",
    `时间：${(extra.now || new Date()).toISOString()}`,
    `版本：${versionLine() || i.version || "—"}`,
    `平台：${i.platform || upd.platform || "—"}${i.fakeMac ? "（模拟 Mac）" : ""} · Electron ${i.electron || "—"}`,
    `数据目录：${i.userData || "—"}`,
    `题包：已装 ${extra.packs?.total ?? "—"} 个，启用 ${extra.packs?.enabled ?? "—"} 个`,
    `题包来源：${extra.sourceUrl || "默认"}`,
    `整包：${upd.phase}${upd.latest ? ` → ${upd.latest}` : ""}${upd.code ? ` [${upd.code}] ${upd.error}` : ""}${extra.last?.ok === false ? ` 检查失败：${extra.last.error || ""}` : ""}`,
    `后台：${beUpd.active || layers.backend || "—"}（${beUpd.source || "—"}）${beUpd.phase ? ` ${beUpd.phase}` : ""}${beUpd.staged ? ` 待生效 ${beUpd.staged}` : ""}${beUpd.error ? ` 错误：${beUpd.error}` : ""}${beUpd.rolledBack ? ` 已回退自 ${beUpd.rolledBack}` : ""}${beUpd.bad.length ? ` 跳过 ${beUpd.bad.join(",")}` : ""}`,
    `界面：${uiUpd.active || layers.ui || "—"}（${uiUpd.source || "—"}）${uiUpd.phase ? ` ${uiUpd.phase}` : ""}${uiUpd.staged ? ` 待生效 ${uiUpd.staged}` : ""}${uiUpd.error ? ` 错误：${uiUpd.error}` : ""}${uiUpd.rolledBack ? " 已回退" : ""}`,
    `系统：${typeof navigator !== "undefined" ? navigator.userAgent : "—"}`
  ];
  return lines.join("\n");
}
