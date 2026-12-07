// localapp: 默认前端的主进程能力：题库下载中心、选择题包文件、主题和应用信息。
// 渲染进程只通过 preload 暴露的 window.trainer 调用；大文件下载全部在主进程完成，渲染进程只收进度事件。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getLocalBackend, importPackFromMenu, readSpeakingTopics, rememberPickedPack } from "./localBackend.js";
import { PACK_ID_RE } from "./pack/format.js";
import { registerCoachBridge } from "./coach/bridge.js";
import { registerMicrophoneAccess } from "./microphone.js";

const require = createRequire(import.meta.url);
const { app, ipcMain, dialog, BrowserWindow, nativeTheme, Notification, session, shell, systemPreferences } = require("electron");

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
const PACK_ID = PACK_ID_RE; // 与安装时的 packId 白名单一致
const DOWNLOAD_MARGIN = 64 * 1024; // 下载大小上限 = 目录 sizeBytes + 余量
const PACK_VERSION = /^\d{1,9}$/;
class BankError extends Error {
  constructor(code, message, status = null, retryAfterSeconds = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
function errorFields(error) {
  return {
    error: error?.message ?? null, code: error?.code ?? null, status: error?.status ?? null,
    ...(error?.retryAfterSeconds == null ? {} : { retryAfterSeconds: error.retryAfterSeconds })
  };
}
function bankFailure(error, fallbackCode) {
  if (error instanceof BankError) return error;
  const cause = error?.cause?.code ?? error?.code ?? "";
  if (["AbortError", "TimeoutError"].includes(error?.name) ||
      /^(?:UND_ERR_|ECONN|ENET|EHOST|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)/.test(cause)) {
    return new BankError("NETWORK", "无法连接题库服务");
  }
  return new BankError(fallbackCode, error?.message || "题库操作失败");
}
async function httpFailure(response) {
  const { status } = response;
  if (status === 403) {
    const json = await response.json().catch(() => null);
    if (json?.error === "bad_access_code") return new BankError("ACCESS_CODE_INVALID", "访问码不正确", status);
    return new BankError("FORBIDDEN", "题库服务拒绝了请求", status);
  }
  await response.body?.cancel().catch(() => {});
  if (status === 401) return new BankError("ACCESS_CODE_REQUIRED", "需要访问码", status);
  if (status === 429) {
    const retry = response.headers.get("retry-after");
    const seconds = /^\d+$/.test(retry) ? Number(retry) : NaN;
    return new BankError("RATE_LIMITED", "访问码尝试次数过多，请稍后再试", status, Number.isSafeInteger(seconds) ? seconds : null);
  }
  if (status === 404) return new BankError("NOT_FOUND", "找不到题库资源", status);
  return new BankError("HTTP_ERROR", `题库服务返回 ${status}`, status);
}
function validPack(pack) {
  // 只过滤无效题包，保留目录提供的 downloadUrl 等元数据。
  return typeof pack?.id === "string" && PACK_ID.test(pack.id) && PACK_VERSION.test(String(pack.version));
}
function packDownloadUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}
function publicJob(j) {
  return {
    id: j.id, version: j.version, state: j.state, received: j.received, total: j.total, speed: Math.round(j.speed || 0), name: j.name,
    ...(j.state === "downloading" && j.message ? { message: j.message } : {}), ...errorFields(j.error)
  };
}
function emit(j, force = false) {
  const now = Date.now();
  if (!force && now - (j.lastEmit || 0) < 150) return;
  j.lastEmit = now;
  broadcast("trainer:bank-progress", publicJob(j));
}
function baseUrl(override) {
  const url = String(override ?? readCfg().sourceUrl ?? "").trim().replace(/\/+$/, "");
  if (!url) throw new BankError("SOURCE_NOT_CONFIGURED", "还没有设置题库源地址");
  try {
    if (["http:", "https:"].includes(new URL(url).protocol)) return url;
  } catch {}
  throw new BankError("INVALID_SOURCE_URL", "题库源地址必须使用 HTTP 或 HTTPS");
}
async function bankFetch(url, options) {
  try {
    return await fetch(url, options);
  } catch {
    throw new BankError("NETWORK", "无法连接题库服务");
  }
}
function headers(override) { const c = override == null ? readCfg().accessCode : String(override).trim(); return c ? { "X-Access-Code": c } : {}; }
function partPath(id, version) { return path.join(app.getPath("userData"), "downloads", `${id}-${version}.ieltspack.part`); }

async function fetchPack(url, options) {
  if (!options.headers["X-Access-Code"]) return bankFetch(url, options);
  // 题库可能 302 到镜像。只在题库的同源请求上保留访问码，Range 始终保留。
  for (let redirects = 0; redirects <= 20; redirects++) {
    const response = await bankFetch(url, { ...options, redirect: "manual" });
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || location === null) return response;
    await response.body?.cancel();
    const next = new URL(location, url);
    if (next.origin !== new URL(url).origin) delete options.headers["X-Access-Code"];
    url = next.href;
  }
  throw new BankError("NETWORK", "题包下载重定向次数过多");
}

async function downloadPack(j, file, url, requestHeaders = {}) {
  let have = fs.existsSync(file) ? fs.statSync(file).size : 0;
  if (j.total && have > j.total) { fs.rmSync(file, { force: true }); have = 0; }
  j.received = have; emit(j, true);
  if (j.total && have === j.total) return;

  if (have > 0) requestHeaders.Range = `bytes=${have}-`;
  const r = await fetchPack(url, { headers: requestHeaders, signal: j.abort.signal });
  const range = r.headers.get("content-range");
  if (r.status === 416 && have > 0 && range === `bytes */${have}`) {
    j.total = have;
    await r.body?.cancel();
    return;
  }
  if (!r.ok) throw await httpFailure(r);
  if (r.status === 206 && Number(/^bytes (\d+)-\d+\/(?:\d+|\*)$/.exec(range)?.[1]) !== have) {
    await r.body?.cancel();
    throw new BankError("INVALID_RANGE", "题包续传位置与本地文件不一致", r.status);
  }
  if (r.status === 200 && have > 0) { have = 0; j.received = 0; } // 服务端返回全包，从头写入。
  const len = Number(r.headers.get("content-length") || 0);
  if (len && have + len > j.limit) {
    await r.body?.cancel();
    throw new BankError("TOO_LARGE", "题包大小超过目录声明，已停止下载");
  }
  if (len) j.total = have + len;
  let lastT = Date.now(), lastB = j.received;
  const progress = new Transform({
    transform(chunk, _encoding, callback) {
      j.received += chunk.length;
      if (j.received > j.limit) return callback(new BankError("TOO_LARGE", "题包大小超过目录声明，已停止下载"));
      const t = Date.now();
      if (t - lastT >= 400) { j.speed = ((j.received - lastB) * 1000) / (t - lastT); lastT = t; lastB = j.received; }
      emit(j);
      callback(null, chunk);
    }
  });
  await pipeline(r.body, progress, fs.createWriteStream(file, { flags: have > 0 ? "a" : "w" }), { signal: j.abort.signal });
}

function downloadFromBank(j, file, url = baseUrl()) {
  return downloadPack(j, file, `${url}/v1/packs/${encodeURIComponent(j.id)}/${encodeURIComponent(j.version)}.ieltspack`, headers());
}

async function fileSha256(file) {
  const h = crypto.createHash("sha256");
  await new Promise((res, rej) => fs.createReadStream(file).on("data", (b) => h.update(b)).on("end", res).on("error", rej));
  return h.digest("hex");
}

async function runJob(j, downloadUrl, bankUrl) {
  const file = partPath(j.id, j.version);
  j.state = "downloading"; j.error = null; j.message = null; j.abort = new AbortController();
  j.limit = (j.declared > 0 ? j.declared : 0) + DOWNLOAD_MARGIN;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!(j.declared > 0)) throw new BankError("INVALID_PACK", "题库目录没有给出题包大小，无法安全下载");
    if (downloadUrl) {
      try {
        await downloadPack(j, file, downloadUrl);
      } catch (e) {
        const failure = bankFailure(e, "DOWNLOAD_FAILED");
        const retryable = failure.code === "NETWORK" || (failure.status >= 500 && failure.status < 600);
        if (j.abort.signal.aborted || !retryable) throw e;
        j.message = "镜像下载失败，正在使用备用源下载";
        j.speed = 0; j.total = j.declared;
        await downloadFromBank(j, file);
      }
    } else {
      await downloadFromBank(j, file, bankUrl);
    }
    j.state = "verifying"; j.speed = 0; emit(j, true);
    if (j.sha256) {
      const got = await fileSha256(file);
      if (got !== j.sha256) {
        fs.rmSync(file, { force: true });
        throw new BankError("CHECKSUM_MISMATCH", "文件校验失败（SHA-256 不一致），已删除，请重新下载");
      }
    }
    j.state = "installing"; emit(j, true);
    await importPackFromMenu(file);
    fs.rmSync(file, { force: true });
    j.state = "done"; emit(j, true);
    jobs.delete(j.id);
  } catch (e) {
    if (j.cancelled) return; // 已取消：取消事件已经发过
    if (j.abort.signal.aborted) { j.state = "paused"; j.speed = 0; emit(j, true); return; }
    j.error = bankFailure(e, j.state === "installing" ? "INSTALL_FAILED" : "DOWNLOAD_FAILED");
    if (j.error.code === "TOO_LARGE") fs.rmSync(partPath(j.id, j.version), { force: true });
    j.state = "error"; j.speed = 0;
    emit(j, true);
  }
}

export function registerTrainerBridge() {
  if (!NEW_UI) return;
  registerCoachBridge({ app, ipcMain, BrowserWindow, Notification }, getLocalBackend);
  registerMicrophoneAccess({ ipcMain, session, shell, systemPreferences });
  cfgFile = path.join(app.getPath("userData"), "trainer-bank.json");
  ipcMain.handle("trainer:info", () => ({
    version: app.getVersion(), platform: FAKE_MAC ? "darwin" : process.platform, fakeMac: FAKE_MAC, electron: process.versions.electron,
    userData: app.getPath("userData")
  }));
  ipcMain.handle("trainer:speaking-topics", () => readSpeakingTopics());
  ipcMain.handle("trainer:set-theme", (_e, source) => {
    nativeTheme.themeSource = ["light", "dark", "system"].includes(source) ? source : "system";
    const dark = nativeTheme.shouldUseDarkColors;
    for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(dark ? BG.dark : BG.light);
    return { dark };
  });
  ipcMain.handle("trainer:pick-pack-file", async (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(w ?? undefined, { title: "从文件导入题包", buttonLabel: "导入", properties: ["openFile"], filters: [{ name: "雅思题包", extensions: ["ieltspack"] }] });
    const file = r.canceled ? null : r.filePaths[0] || null;
    if (file) rememberPickedPack(file); // 本地后端的导入接口只接受这里选出的路径
    return file;
  });
  ipcMain.handle("trainer:bank-get-config", () => readCfg());
  ipcMain.handle("trainer:bank-set-config", (_e, c) => { const n = { ...readCfg(), ...(c || {}) }; n.sourceUrl = String(n.sourceUrl || "").trim(); n.accessCode = String(n.accessCode || "").trim(); writeCfg(n); return n; });
  // probe = { sourceUrl?, accessCode? }：只用这组未保存的地址/访问码试连，不写配置（先验证再保存、测试表单里的地址）
  ipcMain.handle("trainer:bank-catalog", async (_e, probe) => {
    const isProbe = !!probe && typeof probe === "object";
    let testedUrl = null;
    try {
      testedUrl = baseUrl(isProbe ? probe.sourceUrl : undefined);
      const r = await bankFetch(`${testedUrl}/v1/catalog`, { headers: headers(isProbe ? probe.accessCode : undefined), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw await httpFailure(r);
      const catalogue = await r.json().catch((error) => {
        if (error instanceof SyntaxError) throw new BankError("INVALID_CATALOG", "题库目录格式无效", r.status);
        throw error;
      });
      if (!Array.isArray(catalogue?.packs)) throw new BankError("INVALID_CATALOG", "题库目录格式无效", r.status);
      const packs = catalogue.packs.filter(validPack);
      // 上次没下完的临时文件（应用重启后）显示为“已暂停”，继续时从断点续传
      for (const p of isProbe ? [] : packs) {
        const f = partPath(p.id, p.version);
        if (!jobs.has(p.id) && fs.existsSync(f)) jobs.set(p.id, { id: p.id, version: String(p.version), sha256: p.sha256 || null, total: Number(p.sizeBytes) || 0, declared: Number(p.sizeBytes) || 0, received: fs.statSync(f).size, name: p.name, state: "paused" });
      }
      return { ok: true, packs, sourceUrl: testedUrl, jobs: [...jobs.values()].map(publicJob) };
    } catch (e) {
      const error = bankFailure(e, "CATALOG_FAILED");
      return { ok: false, offline: error.code === "NETWORK", sourceUrl: testedUrl, ...errorFields(error), jobs: [...jobs.values()].map(publicJob) };
    }
  });
  ipcMain.handle("trainer:bank-jobs", () => [...jobs.values()].map(publicJob));
  ipcMain.handle("trainer:bank-download", (_e, p) => {
    try {
      if (!validPack(p)) throw new BankError("INVALID_PACK", "题包 ID 或版本无效");
      let j = jobs.get(p.id);
      if (j && ["downloading", "verifying", "installing"].includes(j.state)) return { ok: true, job: publicJob(j) };
      const downloadUrl = packDownloadUrl(p.downloadUrl);
      const bankUrl = downloadUrl ? undefined : baseUrl();
      if (!j || j.version !== String(p.version)) {
        if (j) fs.rmSync(partPath(j.id, j.version), { force: true });
        j = { id: p.id, version: String(p.version), sha256: p.sha256 || null, total: Number(p.sizeBytes) || 0, declared: Number(p.sizeBytes) || 0, received: 0, name: p.name || p.id, state: "queued" };
        jobs.set(p.id, j);
      }
      runJob(j, downloadUrl, bankUrl);
      return { ok: true, job: publicJob(j) };
    } catch (e) {
      return { ok: false, ...errorFields(bankFailure(e, "DOWNLOAD_FAILED")) };
    }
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
