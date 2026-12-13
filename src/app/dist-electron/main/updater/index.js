// localapp: 应用内更新的 Electron 接线：检查 → 下载 → 安装，IPC 与进度事件都在这里注册。
// 逻辑本体在 update.js（检查）、updater/download.js（下载/校验）、updater/install.js（安装），
// 这个文件只负责把 electron 的能力（userData 路径、窗口广播、shell、退出）接上去。
import fs from "node:fs";
import path from "node:path";
import { UpdateChecker, isAllowedDownloadUrl } from "../update.js";
import { UpdateDownloader, sha256File } from "./download.js";
import { installUpdate } from "./install.js";
import { BackendUpdater } from "../backend/updater.js";
import { isTrainerUiPage } from "./hotui-runtime.js";
import { registerHotUi } from "./hotui-runtime.js";

export function registerUpdater({
  app, ipcMain, shell, getBankConfig = () => ({}),
  broadcast = () => {}, log = (...args) => console.info(...args), platform = process.platform, backend
}) {
  const userData = app.getPath("userData");
  const resultFile = path.join(userData, "updates", "installer-result.json");
  let installOutcome = null;
  try {
    installOutcome = JSON.parse(fs.readFileSync(resultFile, "utf8")).code;
    fs.rmSync(resultFile, { force: true });
  } catch {}
  const officialBank = "https://ielts.deepresearcharena.com";
  const testOrigin = localTestOrigin(app);
  const fullBank = () => {
    if (!backend) return getBankConfig();
    const cfg = getBankConfig();
    const sourceUrl = testOrigin || officialBank;
    return { sourceUrl, accessCode: cfg.sourceUrl?.replace(/\/+$/, "") === sourceUrl ? cfg.accessCode : null };
  };
  let installPending = null;
  let downloadPending = null;
  let manualInstall = null;
  let fallback = null;
  const checker = new UpdateChecker({
    file: path.join(userData, "update-check.json"),
    currentVersion: app.getVersion(),
    platform,
    getBankConfig: fullBank,
    githubApi: testOrigin ? null : undefined,
    log
  });
  const downloader = new UpdateDownloader({
    // Start a new cache when the fixed publisher sources take effect.
    dir: backend ? path.join(userData, "updates", "shell") : path.join(userData, "updates"),
    platform,
    currentVersion: app.getVersion(),
    getCheckResult: () => fallback ?? checker.state().last,
    getBankConfig: fullBank,
    log,
    emit: () => broadcast("trainer:update-progress", state())
  });

  // 检查结果（enabled/current/lastCheckAt/last）+ 下载状态（phase/version/progress/error/file）。
  function state() {
    const { enabled, last, lastCheckAt, lastAttemptAt } = checker.read();
    const lastUiCheckAt = hotUi.state().lastCheckAt;
    const backendState = backendUpdater?.state() ?? null;
    const downloadState = downloader.state();
    const installError = installOutcome && installOutcome !== "OK" ? {
      code: installOutcome, message: installOutcome === "WINDOWS_INSTALL_BLOCKED"
        ? "Windows 阻止了未签名安装包，请检查 SmartScreen 或系统策略后重试。"
        : "Windows 安装或重启未完成，请重试。"
    } : null;
    return {
      enabled, current: checker.currentVersion, last,
      ...downloadState, error: downloadState.error ?? installError,
      canRetry: Boolean(downloadState.error || installError) && downloadState.phase !== "installing",
      installOutcome, manualInstall, backend: backendState,
      lastCheckAt: Math.max(lastAttemptAt ?? lastCheckAt ?? 0, lastUiCheckAt ?? 0, backendState?.lastCheckAt ?? 0) || null
    };
  }

  // 界面热更新：和全量更新共用“自动检查”开关与题库源；用户点“检查更新”时两者一起查。
  const hotUi = registerHotUi({ app, ipcMain, getBankConfig, broadcast, isEnabled: () => checker.state().enabled });

  const backendUpdater = backend && new BackendUpdater({
    store: backend.store, getActive: backend.active, getBankConfig: testOrigin ? fullBank : getBankConfig,
    github: testOrigin ? null : undefined, isEnabled: () => checker.state().enabled,
    emit: (next) => broadcast("trainer:backend-update", next)
  });
  const trustedFrame = (event) => !backend || (event?.senderFrame?.parent === null && isTrainerUiPage(event.senderFrame.url));
  const trusted = (fn) => (event, ...args) => {
    if (!trustedFrame(event)) throw new Error("更新操作只能从应用界面发起");
    return fn(event, ...args);
  };
  if (backendUpdater) {
    ipcMain.handle("trainer:backend-state", trusted(() => backendUpdater.state()));
    ipcMain.handle("trainer:backend-check", trusted((_event, options) => backendUpdater.check({ force: options?.force === true })));
    let relaunching = false;
    ipcMain.handle("trainer:backend-apply", trusted(() => {
      if (!backendUpdater.state().staged || relaunching || installPending) return { ok: false, code: "NOT_READY", state: backendUpdater.state() };
      relaunching = true;
      app.relaunch();
      setTimeout(() => app.quit(), 100);
      return { ok: true, state: backendUpdater.state() };
    }));
    const check = () => backendUpdater.check().catch(() => {});
    const startup = setTimeout(check, 12_000);
    const periodic = setInterval(check, 60 * 60 * 1000);
    startup.unref();
    periodic.unref();
    app.once("will-quit", () => { clearTimeout(startup); clearInterval(periodic); });
  } else {
    // 没有独立后台（开发运行或旧式启动）时也要应答，否则界面每次读状态都会在日志里报“没有处理函数”。
    ipcMain.handle("trainer:backend-state", trusted(() => null));
    ipcMain.handle("trainer:backend-check", trusted(() => null));
    ipcMain.handle("trainer:backend-apply", trusted(() => ({ ok: false, code: "UNSUPPORTED", state: null })));
  }
 
  ipcMain.handle("trainer:update-check", async (_event, options) => {
    const force = options?.force === true;
    const pending = checker.check({ force });
    if (force) {
      hotUi.check({ force: true }).catch(() => {});
      backendUpdater?.check({ force: true }).catch(() => {});
    }
    downloader.markChecking();
    const result = await pending;
    downloader.syncFromCheck(result);
    return state();
  });
  ipcMain.handle("trainer:update-state", () => state());
  ipcMain.handle("trainer:update-set-enabled", (_event, enabled) => {
    checker.setEnabled(enabled !== false);
    if (enabled === false && downloader.state().phase === "available") downloader.syncFromCheck({ ok: false });
    return state();
  });
  ipcMain.handle("trainer:update-open-download", async (_event, target) => {
    // 只认上次检查结果里的下载页或 GitHub 官方域名，渲染层不能借这个接口打开任意地址。
    const last = checker.state().last;
    const candidate = typeof target === "string" && target.trim() ? target.trim() : last?.downloadUrl;
    const bank = getBankConfig().sourceUrl;
    if (!candidate || !isAllowedDownloadUrl(candidate, { extraHosts: bank ? [bank] : [] })) return false;
    try { await shell.openExternal(candidate); return true; } catch { return false; }
  });
  function download() {
    if (downloadPending) return downloadPending;
    downloadPending = (async () => {
      let result = await downloader.download();
      const last = checker.state().last;
      if (result.phase === "error" && last?.source === "github" && result.error?.code !== "SHA256_MISMATCH") {
        // Only switch to the bank when it advertises the version the user selected.
        fallback = await checker.bankResult().catch(() => null);
        if (fallback?.hasUpdate && fallback.latest === last.latest) result = await downloader.download();
      }
      return state();
    })().catch((error) => { downloader.fail(error); return state(); })
      .finally(() => { downloadPending = null; fallback = null; });
    return downloadPending;
  }
  ipcMain.handle("trainer:update-download", trusted(download));
  ipcMain.handle("trainer:update-cancel-download", trusted(() => {
    downloader.cancel();
    return state();
  }));
  function install() {
    if (installPending) return installPending;
    installPending = performInstall().finally(() => { installPending = null; });
    return installPending;
  }
  async function performInstall() {
    const current = downloader.state();
    if (current.phase !== "ready" || !downloader.file) {
      return { ok: false, code: "NOT_READY", message: "更新还没有下载完成", state: state() };
    }
    // 安装前再校验一次：下载完成到点“安装”之间文件被改动过就不执行。
    const got = await sha256File(downloader.file).catch(() => null);
    if (!downloader.sha256 || got !== downloader.sha256) {
      try { fs.rmSync(downloader.file, { force: true }); } catch {}
      downloader.file = null;
      downloader.sha256 = null;
      const failure = Object.assign(new Error("安装包校验失败（SHA-256 不一致），请重新下载"), { code: "SHA256_MISMATCH" });
      downloader.fail(failure, "available");
      return { ok: false, code: "SHA256_MISMATCH", message: failure.message, state: state() };
    }
    if ((platform === "darwin" || platform === "win32") && !app.isPackaged) {
      return { ok: false, code: "UPDATE_UNSUPPORTED", message: "开发模式不支持应用内安装", state: state() };
    }
    installOutcome = null;
    manualInstall = null;
    downloader.markInstalling();
    let result;
    try {
      result = await installUpdate({
        platform, file: downloader.file, args: process.argv.slice(1), resultFile,
        scheduleRelaunch: (options) => app.relaunch(options),
        openPath: (file) => shell.openPath(file)
      });
    } catch (error) {
      downloader.fail(error);
      return { ok: false, code: error?.code ?? "INSTALL_FAILED", message: error?.message ?? "安装失败", state: state() };
    }
    if (!result.ok) {
      const failure = Object.assign(new Error(result.message), result.code ? { code: result.code } : {}, result.fallback ? { fallback: result.fallback } : {});
      downloader.fail(failure);
      return { ...result, state: state() };
    }
    if (result.relaunch) {
      setTimeout(() => app.quit(), 400);
    } else {
      manualInstall = result.message;
      downloader.markReady();
    }
    return { ...result, state: state() };
  }
  ipcMain.handle("trainer:update-install", trusted(install));
  ipcMain.handle("trainer:update-download-and-install", trusted(async () => {
    if (downloader.state().phase !== "ready") await download();
    return install();
  }));

  return { checker, downloader, state, hotUi };
}

function localTestOrigin(app) {
  if (!/-dev(?:[.+-]|$)/.test(app.getVersion())) return null;
  const value = app.commandLine?.getSwitchValue("trainer-update-test-source");
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) && url.href === url.origin + "/") return url.origin;
  } catch {}
  return null;
}
