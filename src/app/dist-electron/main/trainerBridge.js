// localapp: 默认前端的主进程能力：题库下载中心、选择题包文件、主题和应用信息。
// 渲染进程只通过 preload 暴露的 window.trainer 调用；大文件下载全部在主进程完成，渲染进程只收进度事件。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { importPackFromMenu } from "./localBackend.js";

const require = createRequire(import.meta.url);
const { app, ipcMain, dialog, BrowserWindow, nativeTheme } = require("electron");

export const NEW_UI = process.env.XXGG_UI !== "legacy";
// 截图/预览用：在非 Mac 上也按 Mac 外观绘制（前端画占位红绿灯）
const FAKE_MAC = process.env.TRAINER_FAKE_MAC === "1";
const DEFAULT_BANK_URL = process.env.TRAINER_BANK_URL || "https://ielts.deepresearcharena.com"; // localapp: 默认公开题库源。
const BG = { light: "#F5F4ED", dark: "#262624" };

export function newUiWindowOptions() {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    backgroundColor: dark ? BG.dark : BG.light,
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 20, y: 20 } } : {})
  };
}
export function newUiIndexHtml(base) { return path.join(base, "..", "..", "ui", "index.html"); }

let cfgFile = null;
function readCfg() {
  try { return { sourceUrl: DEFAULT_BANK_URL, accessCode: "", ...JSON.parse(fs.readFileSync(cfgFile, "utf8")) }; }
  catch { return { sourceUrl: DEFAULT_BANK_URL, accessCode: "" }; }
}
function writeCfg(c) { fs.mkdirSync(path.dirname(cfgFile), { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify(c, null, 2)); }
function broadcast(ch, payload) { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(ch, payload); }

// ---------------------------------------------------------------- 下载
const jobs = new Map(); // packId -> job
function publicJob(j) {
  return { id: j.id, version: j.version, state: j.state, received: j.received, total: j.total, speed: Math.round(j.speed || 0), error: j.error || null, name: j.name };
}
function emit(j, force = false) {
  const now = Date.now();
  if (!force && now - (j.lastEmit || 0) < 150) return;
  j.lastEmit = now;
  broadcast("trainer:bank-progress", publicJob(j));
}
function baseUrl() { return String(readCfg().sourceUrl || "").replace(/\/+$/, ""); }
function headers() { const c = readCfg().accessCode; return c ? { "X-Access-Code": c } : {}; }
function partPath(id, version) { return path.join(app.getPath("userData"), "downloads", `${id}-${version}.ieltspack.part`); }

async function fileSha256(file) {
  const h = crypto.createHash("sha256");
  await new Promise((res, rej) => fs.createReadStream(file).on("data", (b) => h.update(b)).on("end", res).on("error", rej));
  return h.digest("hex");
}

async function runJob(j) {
  const file = partPath(j.id, j.version);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  j.state = "downloading"; j.error = null; j.abort = new AbortController();
  let have = fs.existsSync(file) ? fs.statSync(file).size : 0;
  if (j.total && have > j.total) { fs.rmSync(file, { force: true }); have = 0; }
  j.received = have; emit(j, true);
  try {
    if (!j.total || have < j.total) {
      const h = { ...headers() };
      if (have > 0) h.Range = `bytes=${have}-`;
      const r = await fetch(`${baseUrl()}/v1/packs/${encodeURIComponent(j.id)}/${encodeURIComponent(j.version)}.ieltspack`, { headers: h, signal: j.abort.signal });
      if (r.status === 403) throw new Error("需要访问码，或访问码不正确");
      if (r.status === 416) { /* 已下完 */ }
      else if (!r.ok) throw new Error(`题库服务返回 ${r.status}`);
      else {
        if (r.status === 200 && have > 0) { have = 0; j.received = 0; fs.truncateSync(file, 0); } // 服务端不支持续传：从头来
        const len = Number(r.headers.get("content-length") || 0);
        if (len) j.total = have + len;
        const out = fs.createWriteStream(file, { flags: have > 0 ? "a" : "w" });
        let lastT = Date.now(), lastB = j.received;
        try {
          for await (const chunk of r.body) {
            if (!out.write(chunk)) await new Promise((res) => out.once("drain", res));
            j.received += chunk.length;
            const t = Date.now();
            if (t - lastT >= 400) { j.speed = ((j.received - lastB) * 1000) / (t - lastT); lastT = t; lastB = j.received; }
            emit(j);
          }
        } finally { await new Promise((res) => out.end(res)); }
      }
    }
    j.state = "verifying"; j.speed = 0; emit(j, true);
    if (j.sha256) {
      const got = await fileSha256(file);
      if (got !== j.sha256) { fs.rmSync(file, { force: true }); throw new Error("文件校验失败（SHA-256 不一致），已删除，请重新下载"); }
    }
    j.state = "installing"; emit(j, true);
    await importPackFromMenu(file);
    fs.rmSync(file, { force: true });
    j.state = "done"; emit(j, true);
    jobs.delete(j.id);
  } catch (e) {
    if (j.cancelled) return; // 已取消：取消事件已经发过
    if (j.abort.signal.aborted) { j.state = "paused"; j.speed = 0; emit(j, true); return; }
    j.state = "error"; j.speed = 0;
    j.error = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network/i.test(String(e?.message || e) + String(e?.cause?.code || "")) ? "无法连接题库服务（已暂停，可稍后继续）" : String(e?.message || e);
    emit(j, true);
  }
}

export function registerTrainerBridge() {
  if (!NEW_UI) return;
  cfgFile = path.join(app.getPath("userData"), "trainer-bank.json");
  ipcMain.handle("trainer:info", () => ({
    version: app.getVersion(), platform: FAKE_MAC ? "darwin" : process.platform, fakeMac: FAKE_MAC, electron: process.versions.electron,
    userData: app.getPath("userData")
  }));
  ipcMain.handle("trainer:set-theme", (_e, source) => {
    nativeTheme.themeSource = ["light", "dark", "system"].includes(source) ? source : "system";
    const dark = nativeTheme.shouldUseDarkColors;
    for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(dark ? BG.dark : BG.light);
    return { dark };
  });
  ipcMain.handle("trainer:pick-pack-file", async (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(w ?? undefined, { title: "从文件导入题包", buttonLabel: "导入", properties: ["openFile"], filters: [{ name: "雅思题包", extensions: ["ieltspack"] }] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  ipcMain.handle("trainer:bank-get-config", () => readCfg());
  ipcMain.handle("trainer:bank-set-config", (_e, c) => { const n = { ...readCfg(), ...(c || {}) }; n.sourceUrl = String(n.sourceUrl || "").trim(); n.accessCode = String(n.accessCode || "").trim(); writeCfg(n); return n; });
  ipcMain.handle("trainer:bank-catalog", async () => {
    const url = baseUrl();
    if (!url) return { ok: false, error: "还没有设置题库源地址" };
    try {
      const r = await fetch(`${url}/v1/catalog`, { headers: headers(), signal: AbortSignal.timeout(8000) });
      if (!r.ok) return { ok: false, error: `题库服务返回 ${r.status}` };
      const j = await r.json();
      // 上次没下完的临时文件（应用重启后）显示为“已暂停”，继续时从断点续传
      for (const p of Array.isArray(j?.packs) ? j.packs : []) {
        const f = partPath(p.id, p.version);
        if (!jobs.has(p.id) && fs.existsSync(f)) jobs.set(p.id, { id: p.id, version: String(p.version), sha256: p.sha256 || null, total: Number(p.sizeBytes) || 0, received: fs.statSync(f).size, name: p.name, state: "paused" });
      }
      return { ok: true, packs: Array.isArray(j?.packs) ? j.packs : [], jobs: [...jobs.values()].map(publicJob) };
    } catch (e) {
      return { ok: false, offline: true, error: "无法连接题库服务", jobs: [...jobs.values()].map(publicJob) };
    }
  });
  ipcMain.handle("trainer:bank-jobs", () => [...jobs.values()].map(publicJob));
  ipcMain.handle("trainer:bank-download", (_e, p) => {
    if (!p?.id || !p?.version) return { ok: false, error: "缺少题包 id/版本" };
    let j = jobs.get(p.id);
    if (j && ["downloading", "verifying", "installing"].includes(j.state)) return { ok: true, job: publicJob(j) };
    if (!j || j.version !== String(p.version)) {
      if (j && j.version !== String(p.version)) fs.rmSync(partPath(j.id, j.version), { force: true });
      j = { id: p.id, version: String(p.version), sha256: p.sha256 || null, total: Number(p.sizeBytes) || 0, received: 0, name: p.name || p.id, state: "queued" };
      jobs.set(p.id, j);
    }
    runJob(j);
    return { ok: true, job: publicJob(j) };
  });
  ipcMain.handle("trainer:bank-pause", (_e, id) => { const j = jobs.get(id); if (j?.abort && j.state === "downloading") j.abort.abort(); return true; });
  ipcMain.handle("trainer:bank-cancel", (_e, id) => {
    const j = jobs.get(id);
    if (!j) return true;
    j.cancelled = true;
    if (j.abort && j.state === "downloading") j.abort.abort();
    setTimeout(() => fs.rmSync(partPath(j.id, j.version), { force: true }), 200);
    jobs.delete(id);
    broadcast("trainer:bank-progress", { ...publicJob(j), state: "cancelled" });
    return true;
  });
}
