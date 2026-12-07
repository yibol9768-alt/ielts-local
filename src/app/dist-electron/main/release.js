import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import electron from "electron";
import { registerAiRendererAccess } from "./ai/routes.js";
import { importPackFromMenu, LOCAL_ORIGIN, startLocalBackend } from "./localBackend.js";
import { migrateUserData } from "./profile.js";
import { newUiWindowOptions, registerTrainerBridge } from "./trainerBridge.js";

const { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session } = electron;
const appName = "雅思训练 / IELTS Trainer";
const appData = app.getPath("appData");
const defaultProfile = path.join(appData, "ielts-trainer");
const userDataOverride = app.commandLine.getSwitchValue("user-data-dir");
const profile = userDataOverride || migrateUserData(appData, defaultProfile) || defaultProfile;
app.setName(appName);
if (process.platform === "win32") app.setAppUserModelId("org.ieltstrainer.desktop");
fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);

const indexFile = path.join(app.getAppPath(), "ui", "index.html");
const indexUrl = pathToFileURL(indexFile);
const boundsFile = path.join(app.getPath("userData"), "main-window-bounds.json");
let mainWindow;

function savedSize() {
  const defaults = { width: 1280, height: 820 };
  try {
    const { width, height } = JSON.parse(fs.readFileSync(boundsFile, "utf8"));
    if (Number.isInteger(width) && Number.isInteger(height) && width >= 1024 && height >= 700) {
      return { width, height };
    }
  } catch {}
  return defaults;
}

function openWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    ...savedSize(), minWidth: 1024, minHeight: 700, title: appName,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default", ...newUiWindowOptions(),
    webPreferences: {
      preload: path.join(app.getAppPath(), "dist-electron", "preload", "index.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  mainWindow = win;
  win.on("page-title-updated", (event) => event.preventDefault());
  win.on("close", () => {
    try { fs.writeFileSync(boundsFile, JSON.stringify(win.getNormalBounds())); } catch {}
  });
  win.on("closed", () => { mainWindow = null; });
  win.webContents.on("will-navigate", (event, url) => {
    const target = new URL(url);
    if (target.protocol !== indexUrl.protocol || target.host !== indexUrl.host || target.pathname !== indexUrl.pathname) {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.loadFile(indexFile).catch(() => dialog.showErrorBox(appName, "无法打开练习界面。"));
}

async function importPack() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "导入题包", buttonLabel: "导入", properties: ["openFile"],
    filters: [{ name: "雅思题包", extensions: ["ieltspack"] }]
  });
  if (canceled || !filePaths.length || win.isDestroyed()) return;
  try {
    const pack = await importPackFromMenu(filePaths[0]);
    if (win.isDestroyed()) return;
    await dialog.showMessageBox(win, { type: "info", message: "题包已导入", detail: pack.name });
    if (!win.isDestroyed()) win.webContents.reload();
  } catch (error) {
    if (!win.isDestroyed()) await dialog.showMessageBox(win, {
      type: "error", message: "题包导入失败，没有安装", detail: String(error?.message || error)
    });
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  app.setAboutPanelOptions({ applicationName: appName, applicationVersion: app.getVersion() });
  registerTrainerBridge();
  ipcMain.handle("window:set-overlay-color", () => null);
  registerAiRendererAccess(session.defaultSession, LOCAL_ORIGIN, [indexUrl.href]);
  // 中文界面（在启动本地服务前设置，避免先出现 Electron 默认英文菜单）：系统默认角色菜单项（About、Services、Hide、Quit、Undo…）都给中文标签
  const mac = process.platform === "darwin";
  const sep = { type: "separator" };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: appName, submenu: [
      { role: "about", label: `关于${appName}` }, sep,
      ...(mac ? [{ role: "services", label: "服务" }, sep, { role: "hide", label: `隐藏${appName}` }, { role: "hideOthers", label: "隐藏其他" }, { role: "unhide", label: "全部显示" }, sep] : []),
      { role: "quit", label: `退出${appName}` }
    ] },
    { label: "文件", submenu: [
      { label: "导入题包…", accelerator: "CmdOrCtrl+O", click: importPack },
      { role: "reload", label: "重新加载" },
      { role: "close", label: "关闭窗口" }
    ] },
    { label: "编辑", submenu: [
      { role: "undo", label: "撤销" }, { role: "redo", label: "重做" }, sep,
      { role: "cut", label: "剪切" }, { role: "copy", label: "拷贝" }, { role: "paste", label: "粘贴" }, { role: "selectAll", label: "全选" }
    ] },
    { label: "显示", submenu: [{ role: "resetZoom", label: "实际大小" }, { role: "zoomIn", label: "放大" }, { role: "zoomOut", label: "缩小" }, sep, { role: "togglefullscreen", label: "切换全屏" }] },
    { label: "历史", submenu: [
      { label: "后退", accelerator: "CmdOrCtrl+[", click: () => mainWindow?.webContents.send("menu:command", "nav-back") },
      { label: "前进", accelerator: "CmdOrCtrl+]", click: () => mainWindow?.webContents.send("menu:command", "nav-forward") }
    ] },
    { role: "windowMenu", label: "窗口", submenu: [
      { role: "minimize", label: "最小化" }, ...(mac ? [{ role: "zoom", label: "缩放" }, sep, { role: "front", label: "前置全部窗口" }] : [{ role: "close", label: "关闭" }])
    ] }
  ]));
  const backend = await startLocalBackend({ app, safeStorage });
  if (!backend.ok) throw backend.error;
  openWindow();
  app.on("activate", openWindow);
  app.on("second-instance", openWindow);
}).catch(() => {
  dialog.showErrorBox(appName, "本地练习服务启动失败。请退出正在运行的实例后重试。");
  app.quit();
});
