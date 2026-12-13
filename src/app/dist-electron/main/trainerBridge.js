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
import { getBankConfigStore, packChecksum, validateSourceUrl } from "./bankConfigStore.js";
import { registerUpdater } from "./updater/index.js";
import { registerCoachBridge } from "./coach/bridge.js";
import { bankSource } from "./ai/bank-config.js";
import { probeAi } from "./ai/probe.js"; // trainer.ai.probe：保存前用给定访问码试 AI
import { packsDiskSpace, showPacksFolder } from "./packFolder.js"; // 题包页：磁盘剩余空间、在文件夹中显示
import { registerMicrophoneAccess } from "./microphone.js";
import { getAccountApi } from "./account/api.js";
import { changeProfileChoice } from "./profile.js";
import { activeUi, isTrainerUiPage } from "./updater/hotui-runtime.js";
import { buildLearningArchive, defaultArchiveName, writeArchiveFile } from "./learningExport.js";

const require = createRequire(import.meta.url);
const electron = (() => { try { const m = require("electron"); return typeof m === "object" && m ? m : {}; } catch { return {}; } })();
const { app, ipcMain, dialog, BrowserWindow, nativeTheme, Notification, session, shell, systemPreferences } = electron;

export const NEW_UI = process.env.XXGG_UI !== "legacy";
// 截图/预览用：在非 Mac 上也按 Mac 外观绘制（前端画占位红绿灯）
const FAKE_MAC = process.env.TRAINER_FAKE_MAC === "1";
const BG = { light: "#F5F4ED", dark: "#262624" };

export function newUiWindowOptions() {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    backgroundColor: dark ? BG.dark : BG.light,
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 20, y: 20 } } : {})
  };
}
export function newUiIndexHtml(base) { return path.join(base, "..", "..", "ui", "index.html"); }

// 题库源配置：访问码由 bankConfigStore 用 safeStorage 加密落盘（旧明文在启动时迁移）。
function readCfg() { return getBankConfigStore().read(); }
function broadcast(ch, payload) { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(ch, payload); }

// ---------------------------------------------------------------- 下载
const jobs = new Map(); // packId -> job
let activeJob = null;
let currentCatalog = null;
let catalogRequest = null;
let remoteBackend;
const BUNDLE_IDS = ["starter", "plus", "full"];
const BANK_UPDATE_INTERVAL_MS = 30 * 60_000;
const PACK_ID = PACK_ID_RE; // 与安装时的 packId 白名单一致
const DOWNLOAD_MARGIN = 64 * 1024; // 下载大小上限 = 目录 sizeBytes + 余量
// 连不上 GitHub 时常见的是 TCP 挂住而不是立刻报错：收到响应头和下载中途停滞都要有时限，超时就换源。
const PACK_CONNECT_TIMEOUT_MS = Number(process.env.TRAINER_PACK_CONNECT_TIMEOUT_MS) || 20_000;
const PACK_STALL_TIMEOUT_MS = Number(process.env.TRAINER_PACK_STALL_TIMEOUT_MS) || 30_000;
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
function packDownloadUrl(value, base) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value, base);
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
  if (!currentCatalog?.bundlePacks.size) return;
  const catalog = currentCatalog;
  installedPackVersions().then((installed) => {
    if (catalog !== currentCatalog) return;
    for (const [id, packs] of catalog.bundlePacks) {
      if (packs.some((pack) => pack.id === j.id)) broadcast("trainer:bank-bundle-progress", bundleProgress(id, packs, installed));
    }
  }).catch(() => {});
}
function baseUrl(override) {
  const checked = validateSourceUrl(String(override ?? getBankConfigStore().readSource() ?? ""));
  if (!checked.ok) throw new BankError(checked.code, checked.error);
  return checked.url;
}
async function bankFetch(url, options) {
  try {
    // 目录请求拒绝重定向；题包请求由 fetchPack 逐跳处理。
    return await fetch(url, { redirect: "error", ...options });
  } catch {
    throw new BankError("NETWORK", "无法连接题库服务");
  }
}

async function readBankCatalog(url, timeoutMs = 8000) {
  // 目录公开，访问码仅用于 AI。
  const response = await bankFetch(`${url}/v1/catalog`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw await httpFailure(response);
  const catalog = await response.json().catch((error) => {
    if (error instanceof SyntaxError) throw new BankError("INVALID_CATALOG", "题库目录格式无效", response.status);
    throw error;
  });
  if (!Array.isArray(catalog?.packs)) throw new BankError("INVALID_CATALOG", "题库目录格式无效", response.status);
  return { packs: catalog.packs.filter(validPack), bundles: Array.isArray(catalog.bundles) ? catalog.bundles : [] };
}

function expandBundles({ bundles, packs }) {
  const byId = new Map(packs.map((pack) => [pack.id, pack]));
  const expanded = new Map();
  let previous = null;
  for (const id of BUNDLE_IDS) {
    const bundle = bundles.find((item) => item?.id === id);
    if (bundle?.includes !== previous || !Array.isArray(bundle.packIds) || !bundle.packIds.every((packId) => byId.has(packId))) break;
    const cumulative = new Set([...(expanded.get(previous) ?? []), ...bundle.packIds.map((packId) => byId.get(packId))]);
    expanded.set(id, [...cumulative]);
    previous = id;
  }
  return expanded;
}

function refreshBankCatalog(url) {
  if (catalogRequest?.url === url) return catalogRequest.result;
  const request = { url };
  request.result = readBankCatalog(url).then((data) => {
    const catalog = { ...data, url, bundlePacks: expandBundles(data) };
    if (baseUrl() === url && catalogRequest === request) {
      currentCatalog = catalog;
      // 重启后从已有 .part 恢复暂停状态，继续安装会使用原断点。
      for (const pack of catalog.packs) {
        if (jobs.has(pack.id)) continue;
        const job = createJob(pack);
        if (!job.received) continue;
        job.state = "paused";
        job.restored = true;
        jobs.set(job.id, job);
      }
    }
    return catalog;
  }).finally(() => {
    if (catalogRequest === request) catalogRequest = null;
  });
  catalogRequest = request;
  return request.result;
}

async function installedPackVersions() {
  if (remoteBackend) return new Map(await remoteBackend.call("pack-versions"));
  const installed = getLocalBackend()?.packs.list() ?? [];
  return new Map(installed.filter((pack) => pack.dirExists).map((pack) => [pack.packId, Number(pack.version) || 0]));
}

function bundleProgress(id, packs, installed) {
  let total = 0, received = 0, speed = 0, installedPacks = 0, error = null;
  const states = new Set();
  for (const pack of packs) {
    const size = Number(pack.sizeBytes) || 0;
    total += size;
    if (installed.has(pack.id) && installed.get(pack.id) >= Number(pack.version)) {
      installedPacks++;
      received += size;
      continue;
    }
    const job = jobs.get(pack.id);
    if (!job || job.version !== String(pack.version)) continue;
    states.add(job.state);
    received += Math.min(size, job.received);
    if (job.state === "downloading") speed += job.speed || 0;
    error ??= job.error?.message ?? null;
  }
  const state = installedPacks === packs.length ? "done"
    : ["installing", "verifying", "downloading", "queued", "error", "paused"].find((phase) => states.has(phase)) ?? "idle";
  return { id, state, installedPacks, totalPacks: packs.length, received, total, speed: Math.round(speed), error };
}

let coachCatalog;
async function coachDownloadPacks() {
  const url = baseUrl();
  if (coachCatalog?.url === url && coachCatalog.until > Date.now()) return coachCatalog.request;
  const cached = { url, until: Infinity };
  cached.request = readBankCatalog(url, 2500).then(({ packs }) => {
    cached.until = Date.now() + 5 * 60_000;
    return packs;
  }, () => {
    cached.until = Date.now() + 30_000;
    return null;
  });
  coachCatalog = cached;
  return cached.request;
}
function headers(override) { const c = override == null ? readCfg().accessCode : String(override).trim(); return c ? { "X-Access-Code": c } : {}; }
function partPath(id, version) { return path.join(app.getPath("userData"), "downloads", `${id}-${version}.ieltspack.part`); }

function createJob(pack) {
  const version = String(pack.version);
  const total = Number(pack.sizeBytes) || 0;
  const received = fs.statSync(partPath(pack.id, version), { throwIfNoEntry: false })?.size ?? 0;
  return {
    id: pack.id, version, sha256: packChecksum(pack), total, declared: total, received,
    name: pack.name || pack.id, state: "queued",
  };
}

function enqueuePack(pack, bankUrl, { mode = "manual" } = {}) {
  if (!validPack(pack)) throw new BankError("INVALID_PACK", "题包 ID 或版本无效");
  const checksum = packChecksum(pack);
  if (!checksum) throw new BankError("CHECKSUM_REQUIRED", "题库目录缺少 SHA-256，已拒绝下载安装");
  const existing = jobs.get(pack.id);
  if (existing) {
    const matches = existing.version === String(pack.version);
    if ((mode === "manual" || Number(existing.version) >= Number(pack.version)) &&
        ["queued", "downloading", "verifying", "installing"].includes(existing.state)) {
      if (existing.state === "queued" && existing.mode === "auto" && mode !== "auto") existing.mode = mode;
      return existing;
    }
    if (mode === "auto" && matches && existing.state === "paused" && !existing.restored) return existing;
    if (!matches && existing !== activeJob) fs.rmSync(partPath(existing.id, existing.version), { force: true });
  }
  const job = createJob(pack);
  job.mode = mode;
  job.bankUrl = bankUrl;
  job.downloadUrl = packDownloadUrl(pack.downloadUrl);
  jobs.set(job.id, job);
  emit(job, true);
  return job;
}

async function drainBankQueue() {
  if (activeJob) return;
  const job = [...jobs.values()].find((entry) => entry.state === "queued");
  if (!job) return;
  activeJob = job;
  try {
    const installed = job.mode === "manual" ? null : await installedPackVersions();
    if (installed && ((job.mode === "auto" && !installed.has(job.id)) ||
        (installed.has(job.id) && installed.get(job.id) >= Number(job.version)))) {
      jobs.delete(job.id);
      job.state = "cancelled";
      emit(job, true);
      return;
    }
    await runJob(job, job.downloadUrl, job.bankUrl);
  } catch (error) {
    job.state = "error";
    job.error = bankFailure(error, "DOWNLOAD_FAILED");
    emit(job, true);
  } finally {
    if (job.cancelled) {
      try { fs.rmSync(partPath(job.id, job.version), { force: true }); }
      catch (error) { console.warn("[bank] 清理已取消的题包失败：", error.code ?? error.message); }
    }
    activeJob = null;
    void drainBankQueue();
  }
}

export async function checkInstalledPackUpdates() {
  try {
    if (!NEW_UI || !(await installedPackVersions()).size) return;
    const url = baseUrl();
    const { packs } = await refreshBankCatalog(url);
    if (baseUrl() !== url) return;
    const installed = await installedPackVersions();
    for (const pack of packs) {
      if (!installed.has(pack.id) || installed.get(pack.id) >= Number(pack.version)) continue;
      if (!packChecksum(pack)) continue;
      enqueuePack(pack, url, { mode: "auto" });
    }
  } catch (error) {
    // 网络不可用时保留已装题包，定时检查会重试。
    if (error.code !== "NETWORK") console.warn("[bank] 检查题包更新失败：", error.code ?? error.message);
  } finally {
    void drainBankQueue();
  }
}

export function startBankUpdates() {
  if (!NEW_UI) return;
  void checkInstalledPackUpdates();
  const interval = setInterval(checkInstalledPackUpdates, BANK_UPDATE_INTERVAL_MS);
  interval.unref();
  app.once("will-quit", () => clearInterval(interval));
}

async function fetchPack(url, options) {
  // 跨源后只删除访问码，后续跳转继续携带 Range。
  const requestHeaders = new Headers(options.headers);
  for (let redirects = 0; redirects <= 20; redirects++) {
    const response = await bankFetch(url, { ...options, headers: requestHeaders, redirect: "manual" });
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || location === null) return response;
    await response.body?.cancel();
    if (redirects === 20) break;
    const next = packDownloadUrl(location, url);
    if (!next) throw new BankError("INVALID_REDIRECT", "题包下载重定向地址无效");
    if (new URL(next).origin !== new URL(url).origin) requestHeaders.delete("X-Access-Code");
    url = next;
  }
  throw new BankError("NETWORK", "题包下载重定向次数过多");
}

async function downloadPack(j, file, url, requestHeaders = {}) {
  // 本次请求自己的超时控制；用户暂停/取消仍由 j.abort 触发，两者合并给 fetch 和写盘管道。
  const timeout = new AbortController();
  const signal = AbortSignal.any([j.abort.signal, timeout.signal]);
  let timer = null;
  const arm = (ms, message) => { clearTimeout(timer); timer = setTimeout(() => timeout.abort(new BankError("TIMEOUT", message)), ms); };
  try {
    return await downloadPackOnce(j, file, url, requestHeaders, signal, arm);
  } catch (e) {
    if (timeout.signal.aborted && !j.abort.signal.aborted) throw timeout.signal.reason;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadPackOnce(j, file, url, requestHeaders, signal, arm) {
  let have = fs.existsSync(file) ? fs.statSync(file).size : 0;
  if (j.total && have > j.total) { fs.rmSync(file, { force: true }); have = 0; }
  j.received = have; emit(j, true);
  if (j.total && have === j.total) return;

  if (have > 0) requestHeaders.Range = `bytes=${have}-`;
  arm(PACK_CONNECT_TIMEOUT_MS, `连接超时（${Math.round(PACK_CONNECT_TIMEOUT_MS / 1000)} 秒没有响应）`);
  const r = await fetchPack(url, { headers: requestHeaders, signal });
  const stall = () => arm(PACK_STALL_TIMEOUT_MS, `下载停滞（${Math.round(PACK_STALL_TIMEOUT_MS / 1000)} 秒没有收到数据）`);
  stall();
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
      stall();
      if (j.received > j.limit) return callback(new BankError("TOO_LARGE", "题包大小超过目录声明，已停止下载"));
      const t = Date.now();
      if (t - lastT >= 400) { j.speed = ((j.received - lastB) * 1000) / (t - lastT); lastT = t; lastB = j.received; }
      emit(j);
      callback(null, chunk);
    }
  });
  await pipeline(r.body, progress, fs.createWriteStream(file, { flags: have > 0 ? "a" : "w" }), { signal });
}

// direct=1：GitHub 失败后的回退请求，要求题库站直接发本地文件，不再 302 回 GitHub（旧版题库站会忽略这个参数）。
function downloadFromBank(j, file, url = baseUrl(), { direct = false } = {}) {
  const route = `${url}/v1/packs/${encodeURIComponent(j.id)}/${encodeURIComponent(j.version)}.ieltspack`;
  return downloadPack(j, file, direct ? `${route}?direct=1` : route, headers());
}

// 换源提示和最终错误里用的一句话原因。
function describeFailure(failure, source) {
  if (failure.code === "NETWORK") return `连不上${source}`;
  if (failure.code === "TIMEOUT") return `${source}${failure.message}`;
  if (failure.code === "CHECKSUM_MISMATCH") return `${source}下载的文件校验不一致`;
  if (failure.code === "TOO_LARGE") return `${source}返回的文件比目录声明的大`;
  if (failure.status) return `${source}返回 HTTP ${failure.status}`;
  return `${source}：${failure.message}`;
}

async function fileSha256(file) {
  const h = crypto.createHash("sha256");
  await new Promise((res, rej) => fs.createReadStream(file).on("data", (b) => h.update(b)).on("end", res).on("error", rej));
  return h.digest("hex");
}

// 下载一个源并校验 sha256：不一致时删除文件，结果记在 j.sha256Ok（由调用方决定重下还是报错）。
async function downloadAndVerify(j, file, run) {
  j.sha256Ok = null;
  await run();
  j.state = "verifying"; j.speed = 0; emit(j, true);
  j.sha256Ok = (await fileSha256(file)) === j.sha256;
  j.abort.signal.throwIfAborted();
  if (!j.sha256Ok) fs.rmSync(file, { force: true });
}

async function runJob(j, downloadUrl, bankUrl) {
  const file = partPath(j.id, j.version);
  j.state = "downloading"; j.error = null; j.message = null; j.abort = new AbortController();
  j.limit = (j.declared > 0 ? j.declared : 0) + DOWNLOAD_MARGIN;
  try {
    // L3：目录没给 sha256 就不下载、不安装（sha 只能防传输损坏，但至少不能缺）。
    const checksum = packChecksum(j);
    if (!checksum) throw new BankError("CHECKSUM_REQUIRED", "题库目录缺少 SHA-256，已拒绝下载安装");
    j.sha256 = checksum;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!(j.declared > 0)) throw new BankError("INVALID_PACK", "题库目录没有给出题包大小，无法安全下载");
    // 下载源：目录给了 GitHub 镜像就先走 GitHub，任何失败（网络、超时、非 2xx、大小或校验不符）都回退题库站直连；
    // 断点文件保留给下一个源续传（校验不符/超大/续传位置不对时删掉重下）。
    const sources = [];
    if (downloadUrl) sources.push({ name: "GitHub", run: () => downloadPack(j, file, downloadUrl) });
    if (bankUrl) sources.push({ name: "题库站", run: () => downloadFromBank(j, file, bankUrl, { direct: !!downloadUrl }) });
    if (!sources.length) throw new BankError("NO_SOURCE", "没有可用的下载源，请先在设置里填写题库地址");
    const failures = [];
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      try {
        const resumedFromOther = i > 0 && fs.existsSync(file) && fs.statSync(file).size > 0;
        await downloadAndVerify(j, file, source.run);
        if (j.sha256Ok === false && resumedFromOther) {
          // 续传的是上一个源留下的半截文件：可能是那半截坏了，从头再从这个源下一次。
          j.state = "downloading"; j.received = 0; j.message = `${j.message ?? ""}（断点文件校验不一致，正在重新下载）`.trim(); emit(j, true);
          await downloadAndVerify(j, file, source.run);
        }
        if (j.sha256Ok === false) throw new BankError("CHECKSUM_MISMATCH", "文件校验失败（SHA-256 不一致），已删除，请重新下载");
        break;
      } catch (e) {
        if (j.cancelled || j.abort.signal.aborted) throw e;
        const failure = bankFailure(e, "DOWNLOAD_FAILED");
        failures.push({ source: source.name, failure });
        const last = i === sources.length - 1;
        if (last) {
          if (failures.length === 1) throw failure;
          const reasons = failures.map((f) => describeFailure(f.failure, f.source)).join("；");
          throw new BankError("ALL_SOURCES_FAILED", `题包下载失败：${reasons}。两个下载源都没能完成，请检查网络后重试`, failure.status ?? null);
        }
        if (["CHECKSUM_MISMATCH", "TOO_LARGE", "INVALID_RANGE"].includes(failure.code)) fs.rmSync(file, { force: true });
        j.state = "downloading"; j.speed = 0; j.total = j.declared;
        j.received = fs.existsSync(file) ? fs.statSync(file).size : 0;
        j.message = `${describeFailure(failure, source.name)}，正在改从${sources[i + 1].name}下载`;
        emit(j, true);
      }
    }
    j.state = "installing"; emit(j, true);
    await (remoteBackend ? remoteBackend.call("import-pack", [file]) : importPackFromMenu(file));
    fs.rmSync(file, { force: true });
    j.state = "done"; emit(j, true);
    if (jobs.get(j.id) === j) jobs.delete(j.id);
  } catch (e) {
    if (j.cancelled) return; // 已取消：取消事件已经发过
    if (j.abort.signal.aborted) { j.state = "paused"; j.speed = 0; emit(j, true); return; }
    j.error = bankFailure(e, j.state === "installing" ? "INSTALL_FAILED" : "DOWNLOAD_FAILED");
    if (j.error.code === "TOO_LARGE") fs.rmSync(partPath(j.id, j.version), { force: true });
    j.state = "error"; j.speed = 0;
    emit(j, true);
  }
}

function layerVersion(version) {
  const base = version.split(/[-+]/)[0];
  return base.split(".").length === 3 ? `${base}.0` : base;
}

const COMMERCIAL_TIMEOUT_MS = 12_000;
const COMMERCIAL_LOGIN_ERRORS = new Set(["TOKEN_INVALID", "TOKEN_EXPIRED", "LOGIN_REQUIRED", "ACCOUNT_DISABLED"]);
const ADMIN_ROUTE_WHITELIST = [
  { re: /^overview$/, methods: ["GET"] },
  { re: /^users$/, methods: ["GET"] },
  { re: /^users\/\d{1,18}\/plan$/, methods: ["POST"] },
  { re: /^users\/\d{1,18}\/status$/, methods: ["POST"] },
  { re: /^users\/\d{1,18}\/credits$/, methods: ["POST"] },
  { re: /^orders$/, methods: ["GET"] },
  { re: /^orders\/[A-Za-z0-9_-]{4,64}\/(fulfill|reject)$/, methods: ["POST"] },
  { re: /^cdkeys$/, methods: ["GET", "POST"] },
  { re: /^cdkeys\/\d{1,18}\/revoke$/, methods: ["POST"] },
  { re: /^feedback$/, methods: ["GET"] },
  { re: /^feedback\/\d{1,18}$/, methods: ["PATCH"] },
  { re: /^audit$/, methods: ["GET"] }
];
const commercialCache = new Map(); // accountId -> { entitlement?, profile? }

function updateCommercialCache(accountId, patch) {
  if (!accountId) return;
  const key = String(accountId);
  const prev = commercialCache.get(key) || {};
  commercialCache.set(key, { ...prev, ...patch });
}

export function validateAdminSubPath(method, subPath) {
  const upper = String(method ?? "").trim().toUpperCase();
  if (!["GET", "POST", "PATCH"].includes(upper)) {
    return { ok: false, status: 405, code: "METHOD_NOT_ALLOWED", error: "不支持的管理接口请求方法。" };
  }
  if (typeof subPath !== "string" || !subPath.trim() || subPath.length > 1024) {
    return { ok: false, status: 400, code: "INVALID_ADMIN_PATH", error: "管理接口路径无效。" };
  }
  const raw = subPath.trim();
  if (/[\x00-\x1f\x7f#\\]/.test(raw) || raw.includes("://") || raw.startsWith("//") ||
      raw.includes("..") || /%2e|%2f|%5c/i.test(raw)) {
    return { ok: false, status: 400, code: "INVALID_ADMIN_PATH", error: "管理接口路径包含非法字符。" };
  }
  const qIdx = raw.indexOf("?");
  const rawPath = (qIdx >= 0 ? raw.slice(0, qIdx) : raw).replace(/^\/+/, "");
  const rawQuery = qIdx >= 0 ? raw.slice(qIdx + 1) : "";
  if (!rawPath || rawPath.endsWith("/") || rawPath.includes("//") || rawQuery.includes("?")) {
    return { ok: false, status: 400, code: "INVALID_ADMIN_PATH", error: "管理接口路径格式无效。" };
  }
  const rule = ADMIN_ROUTE_WHITELIST.find((r) => r.re.test(rawPath));
  if (!rule) {
    return { ok: false, status: 400, code: "INVALID_ADMIN_PATH", error: "管理接口路径不在允许范围内。" };
  }
  if (!rule.methods.includes(upper)) {
    return { ok: false, status: 405, code: "METHOD_NOT_ALLOWED", error: "该管理接口不支持此请求方法。" };
  }
  let cleanQuery = "";
  if (rawQuery) {
    const sp = new URLSearchParams(rawQuery);
    cleanQuery = sp.toString();
    if (cleanQuery.length > 1024) {
      return { ok: false, status: 400, code: "INVALID_QUERY", error: "查询参数过长。" };
    }
  }
  return { ok: true, method: upper, path: `/v1/admin/${rawPath}${cleanQuery ? "?" + cleanQuery : ""}` };
}

function buildSafeQuery(query, allowedKeys) {
  if (!query || typeof query !== "object" || Array.isArray(query)) return "";
  const sp = new URLSearchParams();
  for (const key of allowedKeys) {
    const val = query[key];
    if (val === undefined || val === null || val === "") continue;
    sp.set(key, String(val).slice(0, 128));
  }
  const str = sp.toString();
  return str ? `?${str}` : "";
}

function plainObject(val) {
  return val && typeof val === "object" && !Array.isArray(val) ? val : {};
}

export function createCommercialBridge({
  getAccount = () => getAccountApi(),
  fetchImpl = (...args) => fetch(...args),
  cache = commercialCache,
  timeoutMs = COMMERCIAL_TIMEOUT_MS
} = {}) {
  const setCached = (accountId, patch) => {
    if (!accountId) return;
    const key = String(accountId);
    cache.set(key, { ...(cache.get(key) || {}), ...patch });
  };

  async function sendAuthorized({ method, path: routePath, body, extraHeaders = {} }) {
    const account = getAccount?.();
    if (!account) {
      return { ok: false, status: 503, code: "ACCOUNT_UNAVAILABLE", error: "账号服务暂不可用。" };
    }
    account.configure?.();
    const session = account.session;
    if (!session || !session.source) {
      return { ok: false, status: 401, code: "LOGIN_REQUIRED", error: "请先登录。" };
    }
    const accountId = session?.user?.id != null ? String(session.user.id) : null;

    const doFetch = async (token) => {
      const headers = {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...extraHeaders
      };
      let payload;
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const response = await fetchImpl(`${session.source}${routePath}`, {
        method,
        headers,
        body: payload,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs)
      });
      let data = null;
      try { data = await response.json(); } catch {}
      return { response, data };
    };

    try {
      let token = await account.accessFor(session);
      let { response, data } = await doFetch(token);
      if (response.status === 401 && data?.error === "TOKEN_EXPIRED" && typeof account.retryAccess === "function") {
        token = await account.retryAccess(session, token);
        ({ response, data } = await doFetch(token));
      }
      if (response.ok) {
        return {
          ok: true,
          status: response.status,
          data,
          ...(data && typeof data === "object" && !Array.isArray(data) ? data : {}),
          _accountId: accountId
        };
      }
      const code = String(data?.error || data?.code || `HTTP_${response.status}`);
      if (COMMERCIAL_LOGIN_ERRORS.has(code)) account.expire?.(session, code);
      const retryRaw = data?.retryAfterSeconds ?? response.headers?.get?.("retry-after");
      const retryAfterSeconds = /^\d+$/.test(String(retryRaw ?? "")) ? Number(retryRaw) : undefined;
      const error = String(data?.message || data?.msg || "请求失败，请稍后重试。");
      return {
        ok: false,
        status: response.status,
        code,
        error,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        ...(data && typeof data === "object" ? { data } : {})
      };
    } catch (err) {
      if (err?.code && COMMERCIAL_LOGIN_ERRORS.has(err.code)) {
        account.expire?.(session, err.code);
        return { ok: false, status: 401, code: err.code, error: err.message || "登录已失效，请重新登录。" };
      }
      if (err?.code === "NETWORK" || !err?.code || err?.name === "TimeoutError" || err?.name === "AbortError") {
        account.connectionLost?.();
        return { ok: false, status: 0, code: "NETWORK", error: "连不上服务器，请检查网络后重试。" };
      }
      return { ok: false, status: 500, code: String(err.code), error: err.message || "请求失败，请稍后重试。" };
    }
  }

  function stripInternal(res) {
    if (!res || typeof res !== "object") return res;
    const { _accountId: _ignored, ...clean } = res;
    return clean;
  }

  return {
    async entitlement() {
      const res = await sendAuthorized({ method: "GET", path: "/v1/auth/entitlement" });
      if (res.ok && res.data && typeof res.data === "object") {
        setCached(res._accountId, { entitlement: res.data });
      }
      return stripInternal(res);
    },
    async redeem(input) {
      const raw = typeof input === "string" ? input : input?.code;
      const code = typeof raw === "string" ? raw.trim() : "";
      if (!code || code.length > 128) {
        return { ok: false, status: 400, code: "INVALID_CODE", error: "请输入有效的兑换码。" };
      }
      const res = await sendAuthorized({ method: "POST", path: "/v1/auth/redeem", body: { code } });
      if (res.ok) {
        if (res.data?.entitlement) setCached(res._accountId, { entitlement: res.data.entitlement });
        const account = getAccount?.();
        if (account?.session) void account.loadMe?.(account.session)?.catch?.(() => {});
      }
      return stripInternal(res);
    },
    async orders(query) {
      const qs = buildSafeQuery(query, ["limit", "offset", "page"]);
      return stripInternal(await sendAuthorized({ method: "GET", path: `/v1/auth/orders${qs}` }));
    },
    async createOrder(input) {
      const obj = plainObject(input);
      const { idempotencyKey, ...rest } = obj;
      const extraHeaders = typeof idempotencyKey === "string" && idempotencyKey.trim()
        ? { "Idempotency-Key": idempotencyKey.trim().slice(0, 128) }
        : {};
      return stripInternal(await sendAuthorized({ method: "POST", path: "/v1/billing/orders", body: rest, extraHeaders }));
    },
    async cancelOrder(orderNo) {
      const no = String(typeof orderNo === "object" && orderNo !== null ? orderNo.orderNo : orderNo ?? "").trim();
      if (!/^[A-Za-z0-9_-]{4,64}$/.test(no)) {
        return { ok: false, status: 400, code: "INVALID_ORDER_NO", error: "订单号无效。" };
      }
      return stripInternal(await sendAuthorized({ method: "POST", path: `/v1/billing/orders/${encodeURIComponent(no)}/cancel`, body: {} }));
    },
    async sessions() {
      return stripInternal(await sendAuthorized({ method: "GET", path: "/v1/auth/sessions" }));
    },
    async revokeSession(id) {
      const sid = String(typeof id === "object" && id !== null ? id.id : id ?? "").trim();
      if (!/^\d{1,18}$/.test(sid)) {
        return { ok: false, status: 400, code: "INVALID_SESSION_ID", error: "会话 ID 无效。" };
      }
      const res = await sendAuthorized({ method: "DELETE", path: `/v1/auth/sessions/${sid}` });
      if (res.ok && res.data?.isCurrent === true) {
        getAccount?.()?.clearLocal?.();
      }
      return stripInternal(res);
    },
    async getProfile() {
      const res = await sendAuthorized({ method: "GET", path: "/v1/auth/profile" });
      if (res.ok && res.data && typeof res.data === "object") {
        setCached(res._accountId, { profile: res.data.profile ?? res.data });
      }
      return stripInternal(res);
    },
    async updateProfile(patch) {
      const res = await sendAuthorized({ method: "PATCH", path: "/v1/auth/profile", body: plainObject(patch) });
      if (res.ok && res.data && typeof res.data === "object") {
        setCached(res._accountId, { profile: res.data.profile ?? res.data });
      }
      return stripInternal(res);
    },
    async checkoutPreview(input) {
      const obj = plainObject(input);
      const { idempotencyKey, ...rest } = obj;
      const extraHeaders = typeof idempotencyKey === "string" && idempotencyKey.trim()
        ? { "Idempotency-Key": idempotencyKey.trim().slice(0, 128) }
        : {};
      const res = await sendAuthorized({ method: "POST", path: "/v1/billing/checkout-preview", body: rest, extraHeaders });
      if (res.ok && res.data?.entitlement) {
        setCached(res._accountId, { entitlement: res.data.entitlement });
      }
      return stripInternal(res);
    },
    async listFeedback(query) {
      const qs = buildSafeQuery(query, ["limit", "offset", "page", "status", "category"]);
      return stripInternal(await sendAuthorized({ method: "GET", path: `/v1/support/feedback${qs}` }));
    },
    async submitFeedback(body) {
      return stripInternal(await sendAuthorized({ method: "POST", path: "/v1/support/feedback", body: plainObject(body) }));
    },
    async adminRequest(methodOrInput, maybeSubPath, maybeBody) {
      const isObj = methodOrInput && typeof methodOrInput === "object" && !Array.isArray(methodOrInput);
      const method = isObj ? methodOrInput.method : methodOrInput;
      const subPath = isObj ? methodOrInput.subPath : maybeSubPath;
      const body = isObj ? methodOrInput.body : maybeBody;
      const checked = validateAdminSubPath(method, subPath);
      if (!checked.ok) return checked;
      return stripInternal(await sendAuthorized({
        method: checked.method,
        path: checked.path,
        body: checked.method === "GET" ? undefined : plainObject(body)
      }));
    },
    async referral() {
      return stripInternal(await sendAuthorized({ method: "GET", path: "/v1/auth/referral" }));
    },
    async claimReferral(input) {
      const raw = typeof input === "string" ? input : input?.code;
      const code = typeof raw === "string" ? raw.trim() : "";
      if (!code || code.length > 128) {
        return { ok: false, status: 400, code: "INVALID_CODE", error: "请输入有效的邀请码。" };
      }
      return stripInternal(await sendAuthorized({ method: "POST", path: "/v1/auth/referral/claim", body: { code } }));
    }
  };
}

let notifyCoach;
export function makeBackendServices() {
  const sessions = new WeakMap();
  let nextSession = 0;
  const handle = (session) => {
    if (!session) return null;
    if (!sessions.has(session)) sessions.set(session, ++nextSession);
    return sessions.get(session);
  };
  const getSession = (id) => {
    const session = getAccountApi().session;
    return id != null && handle(session) === id ? session : null;
  };
  return {
    "bank-config": () => {
      const { sourceUrl, accessCode, accessCodeUnreadable } = readCfg();
      return { sourceUrl, accessCode, accessCodeUnreadable };
    },
    "ai-credentials": async () => {
      const { sourceUrl, accessCode } = readCfg();
      const { session, ...credentials } = await getAccountApi().aiCredentials({ source: bankSource(sourceUrl), accessCode });
      // The utility process needs the short-lived access token, not a persisted refresh token.
      return {
        ...credentials,
        session: handle(session),
        accountId: session?.user?.id != null ? String(session.user.id) : null
      };
    },
    "ai-session": () => {
      const api = getAccountApi();
      const session = api?.session ?? null;
      const snap = api?.snapshot?.() ?? {};
      const accountId = session?.user?.id != null ? String(session.user.id) : null;
      const cached = accountId ? commercialCache.get(accountId) : null;
      return {
        session: handle(session),
        accountId,
        status: snap.status || (session ? "signedIn" : "guest"),
        user: session?.user ? {
          id: session.user.id,
          phone: session.user.phone,
          email: session.user.email ?? null,
          role: session.user.role ?? "user",
          nickname: cached?.profile?.nickname ?? session.user.nickname ?? null,
          plan: cached?.entitlement?.plan ?? session.user.plan ?? "free",
          isVip: cached?.entitlement
            ? (cached.entitlement.tier ?? cached.entitlement.plan) !== "free"
            : Boolean(session.user.isVip)
        } : null,
        entitlement: cached?.entitlement ?? null,
        profile: cached?.profile ?? null
      };
    },
    "ai-retry-access": (id, token) => {
      const session = getSession(id);
      if (!session) throw Object.assign(new Error("登录已过期"), { code: "TOKEN_EXPIRED" });
      return getAccountApi().retryAccess(session, token);
    },
    "ai-observe": (credentials, info, code) => {
      if (!credentials || typeof credentials !== "object") return;
      const session = getSession(credentials.session);
      if (credentials.session != null && !session) return;
      getAccountApi().observeAi({ ...credentials, session }, info, code);
    },
    "coach-catalog": coachDownloadPacks,
    "coach-notify": (count) => Number.isSafeInteger(count) && count > 0 && (notifyCoach?.(count) ?? false)
  };
}

export function registerTrainerBridge(profile, { windowReady, backend } = {}) {
  if (!NEW_UI) return;
  remoteBackend = backend;
  notifyCoach = registerCoachBridge({ app, ipcMain, BrowserWindow, Notification }, getLocalBackend, coachDownloadPacks, backend);
  registerMicrophoneAccess({ ipcMain, session, shell, systemPreferences });
  const store = getBankConfigStore();
  const account = getAccountApi();
  let credentialsStarted = false;
  const startCredentials = () => {
    const migration = store.migrate();
    if (migration.migrated) console.info("[bank-config] 旧版明文访问码已迁移为 safeStorage 密文");
    credentialsStarted = true;
    account.configure();
    if (account.snapshot().signedIn) void account.start();
  };
  // macOS 的同步钥匙串授权会阻塞主进程。先显示窗口，再进行可能弹窗的读取。
  let lastBackendAuth = "";
  account.onChange((state) => {
    broadcast("trainer:account-on-change", state);
    const session = account.session;
    const currentId = session?.user?.id != null ? String(session.user.id) : null;
    if (!currentId) commercialCache.clear();
    else {
      for (const key of commercialCache.keys()) if (key !== currentId) commercialCache.delete(key);
    }
    if (!backend) return;
    const payload = {
      signedIn: Boolean(session),
      status: state?.status || (session ? "signedIn" : "guest"),
      accountId: currentId
    };
    const key = `${payload.signedIn}:${payload.status}:${payload.accountId ?? ""}`;
    if (key === lastBackendAuth) return;
    lastBackendAuth = key;
    try { void backend.call("sync-auth-change", [payload])?.catch(() => {}); } catch {}
  });
  const commercial = createCommercialBridge({ getAccount: () => account, cache: commercialCache });
  const credentialsReady = windowReady?.then(startCredentials);
  if (!credentialsReady) startCredentials();
  ipcMain.handle("trainer:account-state", async () => {
    await credentialsReady;
    return account.state();
  });
  ipcMain.handle("trainer:account-register", (_e, input) => account.register(input));
  ipcMain.handle("trainer:account-login", (_e, input) => account.login(input));
  ipcMain.handle("trainer:account-logout", () => account.logout());
  ipcMain.handle("trainer:account-logout-all", () => account.logoutAll());
  ipcMain.handle("trainer:account-delete", (_e, input) => account.deleteAccount(input));
  ipcMain.handle("trainer:account-change-password", (_e, input) => account.changePassword(input));
  ipcMain.handle("trainer:account-me", () => account.me());
  ipcMain.handle("trainer:account-quota", () => account.quotaState());
  ipcMain.handle("trainer:account-bind-legacy", (_e, input) => account.bindLegacy(input));
  // 商业化接口透传桥（透明代理 Bearer Token 请求 bankserver）
  ipcMain.handle("trainer:commercial-entitlement", async () => { await credentialsReady; return commercial.entitlement(); });
  ipcMain.handle("trainer:commercial-redeem", async (_e, code) => { await credentialsReady; return commercial.redeem(code); });
  ipcMain.handle("trainer:commercial-orders", async (_e, query) => { await credentialsReady; return commercial.orders(query); });
  ipcMain.handle("trainer:commercial-create-order", async (_e, input) => { await credentialsReady; return commercial.createOrder(input); });
  ipcMain.handle("trainer:commercial-cancel-order", async (_e, orderNo) => { await credentialsReady; return commercial.cancelOrder(orderNo); });
  ipcMain.handle("trainer:commercial-sessions", async () => { await credentialsReady; return commercial.sessions(); });
  ipcMain.handle("trainer:commercial-revoke-session", async (_e, id) => { await credentialsReady; return commercial.revokeSession(id); });
  ipcMain.handle("trainer:commercial-get-profile", async () => { await credentialsReady; return commercial.getProfile(); });
  ipcMain.handle("trainer:commercial-update-profile", async (_e, patch) => { await credentialsReady; return commercial.updateProfile(patch); });
  ipcMain.handle("trainer:commercial-checkout-preview", async (_e, body) => { await credentialsReady; return commercial.checkoutPreview(body); });
  ipcMain.handle("trainer:commercial-list-feedback", async (_e, query) => { await credentialsReady; return commercial.listFeedback(query); });
  ipcMain.handle("trainer:commercial-submit-feedback", async (_e, body) => { await credentialsReady; return commercial.submitFeedback(body); });
  ipcMain.handle("trainer:commercial-admin-request", async (_e, input) => { await credentialsReady; return commercial.adminRequest(input); });
  ipcMain.handle("trainer:commercial-referral", async () => { await credentialsReady; return commercial.referral(); });
  ipcMain.handle("trainer:commercial-claim-referral", async (_e, code) => { await credentialsReady; return commercial.claimReferral(code); });
  const isProfilePage = (event) => event?.senderFrame?.parent === null && isTrainerUiPage(event.senderFrame.url);
  ipcMain.handle("trainer:info", (event) => ({
    version: app.getVersion(),
    shellVersion: app.getVersion(),
    backendVersion: backend?.active().version ?? `${app.getVersion().split(/[-+]/)[0]}.0`,
    uiVersion: layerVersion(activeUi()?.version ?? app.getVersion()),
    platform: FAKE_MAC ? "darwin" : process.platform, fakeMac: FAKE_MAC, electron: process.versions.electron,
    userData: app.getPath("userData"), legacyData: isProfilePage(event) ? profile?.legacyData ?? null : null
  }));
  let restartingForProfile = false;
  const unavailable = { ok: false, code: "PROFILE_UNAVAILABLE", error: "没有可切换的学习档案。" };
  ipcMain.handle("trainer:dismiss-legacy-data-notice", (event) => {
    if (!isProfilePage(event) || restartingForProfile) return unavailable;
    const result = changeProfileChoice(profile);
    return result.ok ? { ok: true } : result;
  });
  ipcMain.handle("trainer:switch-data-profile", (event, active) => {
    if (!isProfilePage(event) || restartingForProfile || !["legacy", "current"].includes(active)) return unavailable;
    const result = changeProfileChoice(profile, active);
    if (!result.ok) return result;
    if (result.restart) {
      restartingForProfile = true;
      app.relaunch();
      setTimeout(() => app.quit(), 100);
    }
    return { ok: true };
  });
  ipcMain.handle("trainer:speaking-topics", () => backend ? backend.call("speaking-topics") : readSpeakingTopics());

  // 检查/下载/安装更新：GitHub Releases 优先、题库站备份；下载带进度/续传/取消，校验 sha256 后可应用内安装。
  registerUpdater({
    app, ipcMain, shell, broadcast, backend,
    getBankConfig: () => credentialsStarted ? readCfg() : { sourceUrl: store.readSource() }
  });

  ipcMain.handle("trainer:set-theme", (_e, source) => {
    nativeTheme.themeSource = ["light", "dark", "system"].includes(source) ? source : "system";
    const dark = nativeTheme.shouldUseDarkColors;
    for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(dark ? BG.dark : BG.light);
    return { dark };
  });
  ipcMain.handle("trainer:pick-pack-file", async (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(w ?? undefined, { title: "从文件导入题包", buttonLabel: "导入", properties: ["openFile"], filters: [{ name: "雅思训练题包 (.ieltspack)", extensions: ["ieltspack"] }] });
    const file = r.canceled ? null : r.filePaths[0] || null;
    if (file) {
      if (backend) await backend.call("remember-pack", [file]);
      else rememberPickedPack(file);
    }
    return file;
  });
  // 设置 → 导出学习档案：选保存位置 → 在线备份快照 → 写 JSON。renderer 是页面里允许导出的 localStorage 键值（主进程再按白名单过滤）
  let exporting = false;
  ipcMain.handle("trainer:learning-export", async (e, renderer) => {
    if (!isProfilePage(e)) return { ok: false, code: "FORBIDDEN", error: "无法导出" };
    if (exporting) return { ok: false, code: "BUSY", error: "正在导出，请稍候" };
    exporting = true;
    try {
      // 验收用：TRAINER_TEST_SAVE_DIR 指定目录时不弹保存框
      let file = process.env.TRAINER_TEST_SAVE_DIR ? path.join(process.env.TRAINER_TEST_SAVE_DIR, defaultArchiveName()) : null;
      if (!file) {
        const w = BrowserWindow.fromWebContents(e.sender);
        const r = await dialog.showSaveDialog(w ?? undefined, { title: "导出学习档案", buttonLabel: "导出", defaultPath: path.join(app.getPath("downloads"), defaultArchiveName()), filters: [{ name: "学习档案", extensions: ["json"] }] });
        if (r.canceled || !r.filePath) return { ok: false, code: "CANCELLED" };
        file = r.filePath;
      }
      const data = await buildLearningArchive(app.getPath("userData"), { renderer: renderer && typeof renderer === "object" ? renderer : null });
      await writeArchiveFile(file, data);
      const { counts } = JSON.parse(data.toString("utf8")).manifest;
      return { ok: true, file, bytes: data.length, counts };
    } catch (err) {
      console.warn("[learning-export]", err?.code || "", err?.message);
      return { ok: false, code: err?.code || "EXPORT_FAILED", error: err?.code ? err.message : `导出失败：${err?.message || err}` };
    } finally { exporting = false; }
  });
  ipcMain.handle("trainer:show-file", (e, file) => { if (isProfilePage(e) && typeof file === "string" && path.isAbsolute(file)) shell.showItemInFolder(file); });
  ipcMain.handle("trainer:bank-get-config", async () => {
    await credentialsReady;
    return readCfg();
  });
  ipcMain.handle("trainer:bank-set-config", async (_e, c) => {
    // L2：保存前校验地址。非本机地址必须 https，否则拒绝保存并返回结构化错误。
    try {
      await credentialsReady;
      const saved = store.write(c || {});
      if (currentCatalog?.url !== saved.sourceUrl) currentCatalog = null;
      account.configure();
      return { ok: true, ...saved };
    } catch (error) {
      return { ok: false, code: error?.code || "CONFIG_WRITE_FAILED", error: error?.message || "题库设置没有保存" };
    }
  });
  // probe = { sourceUrl?, accessCode? }：只用这组未保存的地址/访问码试连，不写配置（先验证再保存、测试表单里的地址）
  ipcMain.handle("trainer:bank-catalog", async (_e, probe) => {
    const isProbe = !!probe && typeof probe === "object";
    let testedUrl = null;
    try {
      testedUrl = baseUrl(isProbe ? probe.sourceUrl : undefined);
      const { packs, bundles } = await (isProbe ? readBankCatalog(testedUrl) : refreshBankCatalog(testedUrl));
      return { ok: true, packs, bundles, sourceUrl: testedUrl, jobs: [...jobs.values()].map(publicJob) };
    } catch (e) {
      const error = bankFailure(e, "CATALOG_FAILED");
      return { ok: false, offline: error.code === "NETWORK", sourceUrl: testedUrl, ...errorFields(error), jobs: [...jobs.values()].map(publicJob) };
    }
  });
  // trainer.ai.probe(accessCode)：用给定访问码查 AI 状态，不写配置（见 ai/API.md）
  ipcMain.handle("trainer:ai-probe", (_e, input) => probeAi(input));
  // 题包页：题包目录（userData/packs）所在磁盘的剩余空间；在系统文件管理器里显示题包根目录或某个已装题包（见 ai/API.md「题包目录」）
  ipcMain.handle("trainer:disk-free", () => packsDiskSpace(path.join(app.getPath("userData"), "packs")));
  ipcMain.handle("trainer:show-packs-folder", (_e, packId) => showPacksFolder(path.join(app.getPath("userData"), "packs"), packId, { shell }));
  ipcMain.handle("trainer:bank-jobs", () => [...jobs.values()].map(publicJob));
  ipcMain.handle("trainer:bank-bundle-status", async () => {
    try {
      const url = baseUrl();
      const catalog = currentCatalog?.url === url ? currentCatalog : await refreshBankCatalog(url);
      const installed = await installedPackVersions();
      const bundles = [...catalog.bundlePacks].map(([id, packs]) => bundleProgress(id, packs, installed));
      return { ok: true, bundles };
    } catch (error) {
      return { ok: false, ...errorFields(bankFailure(error, "CATALOG_FAILED")) };
    }
  });
  ipcMain.handle("trainer:bank-install-bundle", async (_e, id) => {
    try {
      if (!BUNDLE_IDS.includes(id)) throw new BankError("INVALID_BUNDLE", "题库档位无效");
      const url = baseUrl();
      const { bundlePacks } = await refreshBankCatalog(url);
      if (baseUrl() !== url) throw new BankError("SOURCE_CHANGED", "题库地址已更改，请重试");
      const packs = bundlePacks.get(id);
      if (!packs) throw new BankError("BUNDLE_UNAVAILABLE", "当前题库目录没有提供该档位");
      const installed = await installedPackVersions();
      const needed = packs.filter((pack) => !installed.has(pack.id) || installed.get(pack.id) < Number(pack.version));
      for (const pack of needed) {
        if (!packChecksum(pack)) throw new BankError("CHECKSUM_REQUIRED", `题包 ${pack.id} 缺少 SHA-256，已拒绝下载安装`);
        if (!Number.isSafeInteger(pack.sizeBytes) || pack.sizeBytes <= 0) throw new BankError("INVALID_PACK", `题包 ${pack.id} 的大小无效`);
      }
      for (const pack of needed) enqueuePack(pack, url, { mode: "bundle" });
      return { ok: true, bundle: bundleProgress(id, packs, installed) };
    } catch (error) {
      return { ok: false, ...errorFields(bankFailure(error, "BUNDLE_INSTALL_FAILED")) };
    } finally {
      void drainBankQueue();
    }
  });
  ipcMain.handle("trainer:bank-download", (_e, p) => {
    try {
      // 题库站总是作为备用源（GitHub 失败时直连回退）；只有在没有镜像时题库地址无效才直接报错。
      let bankUrl = null;
      try { bankUrl = baseUrl(); } catch (e) { if (!packDownloadUrl(p?.downloadUrl)) throw e; }
      const j = enqueuePack(p, bankUrl);
      void drainBankQueue();
      return { ok: true, job: publicJob(j) };
    } catch (e) {
      return { ok: false, ...errorFields(bankFailure(e, "DOWNLOAD_FAILED")) };
    }
  });
  ipcMain.handle("trainer:bank-pause", (_e, id) => {
    const j = jobs.get(id);
    if (j?.state === "downloading") j.abort.abort();
    if (j?.state === "queued") {
      j.state = "paused";
      emit(j, true);
    }
    return true;
  });
  ipcMain.handle("trainer:bank-cancel", (_e, id) => {
    const j = jobs.get(id);
    if (!j) return true;
    if (j.state === "installing") return false;
    j.cancelled = true;
    j.abort?.abort();
    if (j !== activeJob) fs.rmSync(partPath(j.id, j.version), { force: true });
    jobs.delete(id);
    j.state = "cancelled";
    emit(j, true);
    return true;
  });
}
