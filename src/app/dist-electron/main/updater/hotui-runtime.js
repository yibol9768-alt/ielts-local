// localapp: 界面热更新的 Electron 接线。
//   resolveUiIndex(内置 index.html) —— 创建窗口时调用，选出本次启动要加载的界面（热更新版或内置）
//   watchUiWindow(win)              —— 试运行版本的看门狗：渲染进程崩溃 / 加载失败 / 首屏超时 → 记坏版本、回退并重载
//   uiPageUrls / isTrainerUiPage    —— 本地后端令牌、麦克风权限的页面白名单（热更新界面在 userData/ui/<版本>/ 下）
//   registerHotUi(...)              —— IPC：trainer:ui-state / ui-check / ui-ignore / ui-clear-ignored / ui-apply / ui-ready，事件 trainer:ui-update
// 逻辑本体在 hotui.js（纯 Node，可单测）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { UiStore, HotUiUpdater, READY_TIMEOUT_MS, GITHUB_UI_BASE, normalizeUiVersion } from "./hotui.js";

const require = createRequire(import.meta.url);
const READY_PROBE = "(() => { const a = document.getElementById('app'); return !!a && a.childElementCount > 0; })()";

let ctx = null;
const pageListeners = new Set();
const windows = new Set();

function electron() { return require("electron"); }
function log(...args) { try { console.info(...args); } catch {} }

function init(app) {
  if (ctx) return ctx;
  app ??= electron().app;
  ctx = {
    app,
    store: new UiStore({ root: path.join(app.getPath("userData"), "ui"), log }),
    bundledIndex: null,
    bundledVersion: null,
    active: null,
    updater: null,
    broadcast: () => {}
  };
  return ctx;
}

// 内置界面的版本：ui/ui-version.json 的 version，没有就用外壳版本（全量更新时界面和外壳一起发）。
function bundledVersionOf(bundledIndex, app) {
  try {
    const v = normalizeUiVersion(JSON.parse(fs.readFileSync(path.join(path.dirname(bundledIndex), "ui-version.json"), "utf8"))?.version);
    if (v) return v;
  } catch {}
  return app.getVersion().split(/[-+]/)[0];
}

function disabled() { return process.env.TRAINER_UI_HOT === "0"; }

function readyTimeout(app) {
  const n = Number(process.env.TRAINER_UI_READY_TIMEOUT_MS);
  return !app.isPackaged && Number.isFinite(n) && n >= 1000 ? n : READY_TIMEOUT_MS;
}

function relaunchResolve() {
  const c = init();
  c.active = disabled()
    ? { index: c.bundledIndex, version: c.bundledVersion, source: "bundled", trial: false, rolledBack: null }
    : c.store.resolveLaunch({ bundledIndex: c.bundledIndex, bundledVersion: c.bundledVersion, shellVersion: c.app.getVersion() });
  notifyPages();
  return c.active;
}

/** 创建窗口时调用：返回本次要加载的 index.html。同一次启动内多次调用返回同一个结果。 */
export function resolveUiIndex(bundledIndex) {
  const c = init();
  if (c.active) return c.active.index;
  c.bundledIndex = bundledIndex;
  c.bundledVersion = bundledVersionOf(bundledIndex, c.app);
  if (c.updater) c.updater.bundledVersion = c.bundledVersion;
  const active = relaunchResolve();
  log(`[hot-ui] 本次界面：${active.source} ${active.version}${active.trial ? "（试运行）" : ""}${active.rolledBack ? `；已回退坏版本 ${active.rolledBack.version}` : ""}`);
  return active.index;
}

export function activeUi() { return ctx?.active ?? null; }

/** 允许加载的界面入口（file:// URL）：内置 + 已装的热更新版本 + 当前在用的。 */
export function uiPageUrls(bundledIndex) {
  const c = init();
  const list = [bundledIndex ?? c.bundledIndex, ...c.store.installedIndexes(), c.active?.index].filter(Boolean);
  return [...new Set(list.map((p) => pathToFileURL(p).href))];
}
export function onUiPages(callback) { pageListeners.add(callback); }
function notifyPages() {
  if (!ctx?.bundledIndex) return;
  const urls = uiPageUrls();
  for (const f of pageListeners) { try { f(urls); } catch {} }
}

/** 页面是不是本应用的界面：内置 ui/index.html，或 userData/ui/<版本>/index.html。 */
export function isTrainerUiPage(value) {
  let url;
  try { url = new URL(String(value ?? "")); } catch { return false; }
  if (url.protocol !== "file:" || !ctx) return false;
  let file;
  try { file = path.resolve(fileURLToPath(`file://${url.host}${url.pathname}`)); } catch { return false; }
  // Windows 路径不区分大小写（盘符可能是 c: 或 C:）
  const same = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  const root = path.resolve(ctx.store.root);
  if (same(path.dirname(path.dirname(file)), root) && path.basename(file) === "index.html" &&
      normalizeUiVersion(path.basename(path.dirname(file)))) return true;
  return !!ctx.bundledIndex && same(file, path.resolve(ctx.bundledIndex));
}

function currentHash(win) {
  try { return new URL(win.webContents.getURL()).hash.replace(/^#/, ""); } catch { return ""; }
}

function loadActive(win) {
  const c = init();
  const hash = currentHash(win);
  win.webContents.loadFile(c.active.index, hash ? { hash } : undefined).catch((error) => log(`[hot-ui] 加载界面失败：${error?.message ?? error}`));
  armWatchdog(win);
}

// 试运行看门狗：只在当前界面是“未确认的热更新版本”时生效。
function armWatchdog(win) {
  const c = init();
  const active = c.active;
  if (!active || active.source !== "hot" || !active.trial || win.isDestroyed()) return;
  const wc = win.webContents;
  const version = active.version;
  const timeoutMs = readyTimeout(c.app);
  let done = false;
  let probe = null;
  const cleanup = () => {
    clearTimeout(timer); clearInterval(probe);
    wc.removeListener("render-process-gone", onGone);
    wc.removeListener("did-fail-load", onFailLoad);
    wc.removeListener("did-finish-load", onFinish);
    c.readyHooks?.delete(onReady);
  };
  const fail = (reason) => {
    if (done || c.active?.version !== version) return;
    done = true; cleanup();
    c.store.markFailed(version, reason);
    const next = relaunchResolve();
    c.active = { ...next, rolledBack: { version, reason } };
    log(`[hot-ui] 界面 ${version} ${reason}，已回退到 ${next.source} ${next.version}`);
    c.broadcast();
    if (!win.isDestroyed()) {
      // 崩溃后的 webContents 需要重新加载；稍等一下，避开同一事件循环里的销毁。
      setTimeout(() => { if (!win.isDestroyed()) loadActive(win); }, 200);
    }
  };
  const onReady = () => {
    if (done) return;
    done = true; cleanup();
    c.store.markReady(version);
    if (c.active?.version === version) c.active = { ...c.active, trial: false };
    log(`[hot-ui] 界面 ${version} 已就绪，确认为可用版本`);
    c.broadcast();
  };
  const onGone = (_e, details) => fail(`渲染进程崩溃（${details?.reason ?? "unknown"}）`);
  const onFailLoad = (_e, code, desc, _url, isMainFrame) => { if (isMainFrame && code !== -3) fail(`页面加载失败（${code} ${desc}）`); };
  const onFinish = () => {
    clearInterval(probe);
    probe = setInterval(() => {
      if (done || wc.isDestroyed()) { clearInterval(probe); return; }
      wc.executeJavaScript(READY_PROBE, true).then((ok) => { if (ok) onReady(); }).catch(() => {});
    }, 300);
  };
  const timer = setTimeout(() => fail(`首屏 ${Math.round(timeoutMs / 1000)} 秒内没有就绪`), timeoutMs);
  wc.on("render-process-gone", onGone);
  wc.on("did-fail-load", onFailLoad);
  wc.on("did-finish-load", onFinish);
  (c.readyHooks ??= new Set()).add(onReady);
}

/** 主窗口创建后调用（loadFile 之后）。 */
export function watchUiWindow(win) {
  init();
  windows.add(win);
  win.on("closed", () => windows.delete(win));
  armWatchdog(win);
}

// “立即生效”：切到已下载的版本并重载所有窗口（保留当前路由）。
function apply() {
  const c = init();
  const stored = c.store.read();
  if (!c.bundledIndex) return { ok: false, code: "UI_NOT_READY", message: "窗口还没创建" };
  if (!stored.current || stored.current === c.active?.version) return { ok: false, code: "UI_NOTHING_TO_APPLY", message: "没有待生效的界面更新" };
  const next = relaunchResolve();
  if (next.version !== stored.current) {
    c.broadcast();
    return { ok: false, code: "UI_UNUSABLE", message: "这个界面更新不能使用（文件损坏或需要先升级外壳）" };
  }
  setTimeout(() => { for (const w of windows) if (!w.isDestroyed()) loadActive(w); }, 150); // 先让 IPC 回包
  return { ok: true, version: next.version };
}

export function registerHotUi({ app, ipcMain, getBankConfig = () => ({}), isEnabled = () => true, broadcast = () => {}, autoCheck = true }) {
  const c = init(app);
  const devBase = !app.isPackaged ? process.env.TRAINER_UI_GITHUB_BASE : undefined; // 只在开发模式可改，测试用
  c.updater = new HotUiUpdater({
    store: c.store,
    shellVersion: app.getVersion(),
    bundledVersion: c.bundledVersion ?? app.getVersion(),
    getActive: () => c.active ?? { version: c.bundledVersion ?? app.getVersion(), source: "bundled" },
    getBankConfig, isEnabled, log,
    githubBase: devBase === "off" ? null : devBase || GITHUB_UI_BASE,
    emit: (state) => { notifyPages(); broadcast("trainer:ui-update", state); }
  });
  c.broadcast = () => broadcast("trainer:ui-update", state());
  const state = () => {
    const s = c.updater.state();
    if (c.bundledVersion) s.bundledVersion = c.bundledVersion;
    return s;
  };

  const check = async (options) => {
    if (!disabled()) await c.updater.check({ force: options?.force === true });
    return state();
  };
  ipcMain.handle("trainer:ui-state", () => state());
  ipcMain.handle("trainer:ui-check", (_e, options) => check(options));
  ipcMain.handle("trainer:ui-ignore", (_e, version) => c.updater.ignore(version));
  ipcMain.handle("trainer:ui-clear-ignored", () => c.updater.clearIgnored());
  ipcMain.handle("trainer:ui-apply", () => ({ ...apply(), state: state() }));
  ipcMain.handle("trainer:ui-ready", (event) => {
    const win = electron().BrowserWindow.fromWebContents(event.sender);
    if (!win || !windows.has(win) || event.senderFrame !== event.sender.mainFrame) return false;
    for (const f of [...(c.readyHooks ?? [])]) f();
    return true;
  });

  if (autoCheck && !disabled()) {
    // 启动后稍等再查（不抢首屏），之后每小时看一次（hotui.js 内部 6 小时节流，且遵守“自动检查”开关）。
    const kick = () => c.updater.check().catch(() => {});
    setTimeout(kick, 8000).unref?.();
    setInterval(kick, 60 * 60 * 1000).unref?.();
  }
  return { state, check, apply };
}
