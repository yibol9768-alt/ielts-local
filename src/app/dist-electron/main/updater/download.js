// localapp: 应用内更新的下载核心（纯 Node，不 import electron，便于用 node:test 直接跑）。
// 职责：把检查结果里的安装包下载到 userData/updates/，支持断点续传、进度、取消、sha256 校验。
// 安全约束（brief）：只从 GitHub 与当前题库源下载；安装包文件名必须符合平台模式；
// 必须有 sha256 且校验通过；访问码只发给题库源，绝不发往 GitHub。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { compareVersions } from "../update.js";

export const PHASES = ["idle", "checking", "available", "downloading", "ready", "installing", "error"];

// GitHub 下载域名白名单（直链与 CDN 重定向目标）。
export const GITHUB_DOWNLOAD_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

// 平台 → 安装包规格。Linux 不做应用内安装（只有 AppImage/deb，另行手动下载）。
const ASSET_SPECS = {
  darwin: { suffix: "-mac-universal.dmg" },
  win32: { suffix: "-win-x64-setup.exe" }
};
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const EMIT_INTERVAL_MS = 250;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

export class UpdaterError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "UpdaterError";
    this.code = code;
    Object.assign(this, extra);
  }
}

export function assetSpec(platform) {
  return ASSET_SPECS[platform] ?? null;
}

// 安装包文件名必须是 `<产品>-<版本>-mac-universal.dmg` / `...-win-x64-setup.exe`，
// 不含路径分隔符，且版本号与检查结果一致（防止把别的版本/别人上传的文件当更新装上去）。
export function isExpectedAssetName(name, platform, version = null) {
  const spec = assetSpec(platform);
  const text = String(name ?? "");
  if (!spec || !NAME_RE.test(text) || !text.endsWith(spec.suffix)) return false;
  if (!version) return true;
  return text.includes(`-${normalizeVersionText(version)}-`);
}

function normalizeVersionText(value) {
  return String(value ?? "").trim().replace(/^v/i, "");
}

// 允许的下载地址：GitHub 下载域名（https），或当前题库源自身的 origin（含 http 本机测试源）。
export function isAllowedAssetUrl(value, { bankSourceUrl = "" } = {}) {
  let url;
  try { url = new URL(String(value ?? "")); } catch { return false; }
  if (url.username || url.password || url.hash) return false;
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && GITHUB_DOWNLOAD_HOSTS.includes(host)) return true;
  const bank = originOf(bankSourceUrl);
  if (!bank) return false;
  return url.origin === bank && (url.protocol === "https:" || isLocalHost(host));
}

export function originOf(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    return url.origin === "null" ? null : url.origin;
  } catch { return null; }
}

function isLocalHost(host) {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

// `.sha256` 文件格式：`<64位hex>  <文件名>`（也容忍只有 hash）。
export function parseSha256File(text) {
  const match = /(^|[^0-9a-f])([0-9a-f]{64})(?![0-9a-f])/i.exec(String(text ?? ""));
  return match ? match[2].toLowerCase() : null;
}

export async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    fs.createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("end", resolve).on("error", reject);
  });
  return hash.digest("hex");
}

function publicError(error) {
  if (!error) return null;
  return { code: error.code ?? "UPDATE_FAILED", message: error.message ?? String(error), ...(error.fallback ? { fallback: error.fallback } : {}) };
}

export class UpdateDownloader {
  constructor({
    dir, platform = process.platform, currentVersion, getCheckResult, getBankConfig = () => ({}),
    fetchImpl = (...args) => fetch(...args), fsImpl = fs, log = () => {}, emit = () => {},
    timeoutMs = 15000, now = () => Date.now()
  }) {
    this.dir = dir;
    this.platform = platform;
    this.currentVersion = normalizeVersionText(currentVersion);
    this.getCheckResult = getCheckResult;
    this.getBankConfig = getBankConfig;
    this.fetchImpl = fetchImpl;
    this.fs = fsImpl;
    this.log = log;
    this.emitToRenderer = emit;
    this.timeoutMs = timeoutMs;
    this.now = now;

    this.status = { phase: "idle", version: null, error: null };
    this.progress = null;
    this.job = null; // 正在下载的任务
    this.file = null;
    this.sha256 = null;
    this.#hydrate();
  }

  // 上次已校验完成的安装包：重启后仍显示“可安装”。
  #hydrate() {
    try {
      const meta = JSON.parse(this.fs.readFileSync(this.metaFile, "utf8"));
      if (!meta || typeof meta !== "object") return;
      if (!isExpectedAssetName(meta.file, this.platform, meta.version) ||
        compareVersions(meta.version, this.currentVersion) <= 0 || !/^[a-f0-9]{64}$/.test(meta.sha256)) return;
      const file = path.join(this.dir, meta.file);
      if (!this.fs.existsSync(file) || !this.fs.lstatSync(file).isFile()) return;
      const size = this.fs.statSync(file).size;
      if (Number(meta.sizeBytes) > 0 && size !== Number(meta.sizeBytes)) return;
      this.file = file;
      this.sha256 = typeof meta.sha256 === "string" ? meta.sha256 : null;
      this.status = { phase: "ready", version: String(meta.version), error: null };
    } catch {}
  }

  get metaFile() { return path.join(this.dir, "download.json"); }

  state() {
    const downloader = this.job?.state ?? null;
    return {
      phase: this.status.phase,
      version: this.status.version,
      progress: this.#progressView(downloader),
      error: publicError(this.status.error),
      file: this.file ? path.basename(this.file) : null,
      sha256: this.sha256
    };
  }

  #progressView() {
    const p = this.progress;
    if (!p) return null;
    const percent = p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 1000) / 10) : null;
    return { received: p.received, total: p.total || null, percent, speed: Math.round(p.speed || 0) };
  }

  #set(patch, { emit = true } = {}) {
    this.status = { ...this.status, ...patch };
    if (emit) this.#emit();
    return this.state();
  }

  #emit() {
    try { this.emitToRenderer(this.state()); } catch {}
  }

  markChecking() {
    // 下载/安装中或已下载好等安装时，不让一次检查把可见状态冲掉。
    if (["downloading", "installing", "ready"].includes(this.status.phase)) return this.state();
    this.progress = null;
    return this.#set({ phase: "checking", error: null });
  }

  // 检查结果落地：有更新 → available，否则 idle。已下载好的 ready 不因为一次检查被清掉。
  syncFromCheck(result) {
    if (["downloading", "installing"].includes(this.status.phase)) return this.state();
    if (result?.ok && result.hasUpdate) {
      if (this.status.phase === "ready" && this.status.version === String(result.latest)) return this.state();
      return this.#set({ phase: "available", version: String(result.latest), error: null });
    }
    if (this.status.phase === "ready") return this.state();
    return this.#set({ phase: "idle", version: null, error: null });
  }

  markReady() { return this.#set({ phase: "ready", error: null }); }

  markInstalling() { return this.#set({ phase: "installing" }); }

  // 安装失败：回到 ready（文件还在）或 available。
  fail(error, fallbackPhase = this.file ? "ready" : "available") {
    return this.#set({ phase: fallbackPhase, error });
  }

  cancel() {
    const job = this.job;
    if (!job) return this.state();
    job.cancelled = true;
    job.abort.abort();
    return this.state();
  }

  // 解析下载来源：安装包名、直链、sha256、期望大小。
  #resolve() {
    const last = this.getCheckResult();
    if (!last?.ok) throw new UpdaterError("NO_UPDATE_INFO", "还没有检查到新版本，请先检查更新");
    if (!last.hasUpdate) throw new UpdaterError("NO_UPDATE", "当前已经是最新版本");
    const spec = assetSpec(this.platform);
    if (!spec) throw new UpdaterError("UPDATE_UNSUPPORTED", "当前系统不支持应用内更新，请到下载页手动安装");
    const version = normalizeVersionText(last.latest);
    if (compareVersions(version, this.currentVersion) <= 0) throw new UpdaterError("NO_UPDATE", "当前已经是最新版本");
    const name = String(last.assetName ?? "");
    if (!isExpectedAssetName(name, this.platform, version)) {
      throw new UpdaterError("BAD_ASSET_NAME", `安装包文件名不符合预期：${name || "(空)"}`);
    }
    const bankSourceUrl = String(this.getBankConfig()?.sourceUrl ?? "").trim();
    const bankOrigin = originOf(bankSourceUrl);
    let url;
    let sha256Url = null;
    let sha256 = typeof last.sha256 === "string" && /^[0-9a-f]{64}$/i.test(last.sha256) ? last.sha256.toLowerCase() : null;
    let sizeBytes = Number(last.sizeBytes) > 0 ? Number(last.sizeBytes) : null;
    if (last.source === "github") {
      url = last.assetUrl || last.downloadUrl;
      sha256Url = last.sha256Url;
    } else if (last.source === "bank") {
      if (!bankOrigin) throw new UpdaterError("NO_BANK_SOURCE", "没有配置题库源，无法从备份源下载");
      url = `${bankOrigin}/v1/app/${encodeURIComponent(name)}`;
    } else {
      throw new UpdaterError("BAD_ASSET_SOURCE", "未知的下载来源");
    }
    if (sizeBytes && (!Number.isSafeInteger(sizeBytes) || sizeBytes > MAX_INSTALLER_BYTES)) {
      throw new UpdaterError("TOO_LARGE", "安装包超过大小限制");
    }
    if (!url || !isAllowedAssetUrl(url, { bankSourceUrl })) throw new UpdaterError("BAD_ASSET_URL", "下载地址不在允许的来源内");
    if (sha256Url && !isAllowedAssetUrl(sha256Url, { bankSourceUrl })) sha256Url = null;
    return { version, name, url, sha256Url, sha256, sizeBytes, bankSourceUrl, bankOrigin };
  }

  async download() {
    if (this.status.phase === "downloading") return this.state();
    if (this.status.phase === "installing") return this.#set({ phase: "installing", error: new UpdaterError("BUSY", "正在安装，请稍候") });
    let meta;
    try {
      meta = this.#resolve();
    } catch (error) {
      const failure = error instanceof UpdaterError ? error : new UpdaterError("DOWNLOAD_FAILED", error?.message || "下载失败");
      return this.#set({ phase: "error", error: failure });
    }
    const job = { cancelled: false, abort: new AbortController(), state: { received: 0, total: meta.sizeBytes ?? 0, speed: 0 } };
    this.job = job;
    this.file = null;
    this.sha256 = null;
    this.progress = { received: 0, total: meta.sizeBytes ?? 0, speed: 0 };
    this.#set({ phase: "downloading", version: meta.version, error: null });
    try {
      await this.#run(meta, job);
    } catch (error) {
      if (job.cancelled) {
        this.#set({ phase: "available", error: null });
      } else {
        const failure = error instanceof UpdaterError ? error : new UpdaterError("DOWNLOAD_FAILED", error?.message || "下载失败");
        this.log(`[updater] 下载失败：${failure.code} ${failure.message}`);
        this.#set({ phase: "error", error: failure });
      }
    } finally {
      this.job = null;
      // 取消后保留进度快照，界面能显示「已下载 X%」并在下次继续；ready/error 不保留。
      if (this.status.phase !== "available") this.progress = null;
    }
    return this.state();
  }

  async #run(meta, job) {
    const partFile = path.join(this.dir, `${meta.name}.part`);
    const finalFile = path.join(this.dir, meta.name);
    this.fs.mkdirSync(this.dir, { recursive: true });
    // 校验值先取：sha 拿不到就不开始下载。
    const sha256 = meta.sha256 ?? (meta.sha256Url ? await this.#fetchSha256(meta.sha256Url, meta, job) : null);
    if (!sha256) throw new UpdaterError("SHA256_REQUIRED", "缺少安装包的 SHA-256，已拒绝下载");
    // 已存在且已校验的文件：直接 ready。
    if (this.fs.existsSync(finalFile)) {
      const got = await sha256File(finalFile);
      if (got === sha256) {
        this.#finish(meta, finalFile, sha256, this.fs.statSync(finalFile).size);
        return;
      }
      this.fs.rmSync(finalFile, { force: true });
    }
    let have = this.fs.existsSync(partFile) ? this.fs.statSync(partFile).size : 0;
    if (meta.sizeBytes && have > meta.sizeBytes) { this.fs.rmSync(partFile, { force: true }); have = 0; }
    job.state.received = have;
    job.state.total = meta.sizeBytes ?? 0;
    this.progress = { ...job.state };
    this.#emitThrottled(job, true);

    if (!meta.sizeBytes || have < meta.sizeBytes) {
      const headers = this.#headersFor(meta.url, meta);
      if (have > 0) headers.Range = `bytes=${have}-`;
      const { response } = await this.#fetch(meta.url, { headers, signal: job.abort.signal, meta });
      const complete = response.status === 416 && have > 0 &&
        String(response.headers.get("content-range") ?? "").trim() === `bytes */${have}`;
      if (complete) {
        job.state.total = have;
        await response.body?.cancel().catch(() => {});
      } else {
        if (!response.ok) throw new UpdaterError("HTTP_ERROR", `下载失败（HTTP ${response.status}）`, { status: response.status });
        const contentRange = response.headers.get("content-range");
        if (response.status === 206 && Number(/^bytes (\d+)-\d+\//.exec(contentRange)?.[1]) !== have) {
          await response.body?.cancel();
          this.fs.rmSync(partFile, { force: true });
          throw new UpdaterError("INVALID_RANGE", "续传位置不一致，请重新下载");
        }
        const rangeTotal = parseContentRangeTotal(contentRange);
        const length = Number(response.headers.get("content-length") || 0);
        if (response.status === 200 && have > 0) { have = 0; job.state.received = 0; } // 服务端不支持续传：从头写
        const total = rangeTotal || (length ? have + length : meta.sizeBytes || 0);
        if (meta.sizeBytes && total > meta.sizeBytes) throw new UpdaterError("TOO_LARGE", "安装包大小超过发布信息声明，已停止下载");
        job.state.total = total;
        await this.#streamToFile(response, partFile, have > 0, job, meta);
      }
    }
    const size = this.fs.statSync(partFile).size;
    if (meta.sizeBytes && size !== meta.sizeBytes) {
      throw new UpdaterError("SIZE_MISMATCH", `下载大小不正确（${size}/${meta.sizeBytes}），请重试`);
    }
    const got = await sha256File(partFile);
    if (got !== sha256) {
      this.fs.rmSync(partFile, { force: true });
      throw new UpdaterError("SHA256_MISMATCH", "安装包校验失败（SHA-256 不一致），已删除，请重新下载");
    }
    this.fs.renameSync(partFile, finalFile);
    this.#finish(meta, finalFile, sha256, size);
  }

  #finish(meta, finalFile, sha256, sizeBytes) {
    this.file = finalFile;
    this.sha256 = sha256;
    try {
      const tmp = `${this.metaFile}.tmp-${process.pid}`;
      this.fs.mkdirSync(this.dir, { recursive: true });
      this.fs.writeFileSync(tmp, JSON.stringify({
        version: meta.version, file: meta.name, sha256, sizeBytes, platform: this.platform,
        verifiedAt: new Date(this.now()).toISOString()
      }, null, 2) + "\n", { mode: 0o600 });
      this.fs.renameSync(tmp, this.metaFile);
    } catch (error) {
      this.log(`[updater] 无法写入下载记录：${error?.message ?? error}`);
    }
    this.#set({ phase: "ready", version: meta.version, error: null });
  }

  async #streamToFile(response, partFile, append, job, meta) {
    if (!response.body) throw new UpdaterError("DOWNLOAD_FAILED", "下载响应没有内容");
    let lastAt = this.now();
    let lastBytes = job.state.received;
    const progress = new Transform({
      transform: (value, _encoding, done) => {
        job.state.received += value.length;
        if (job.state.received > (meta.sizeBytes ?? MAX_INSTALLER_BYTES)) {
          return done(new UpdaterError("TOO_LARGE", "安装包大小超过发布信息声明，已停止下载"));
        }
        const now = this.now();
        if (now - lastAt >= 400) {
          job.state.speed = ((job.state.received - lastBytes) * 1000) / (now - lastAt);
          lastAt = now;
          lastBytes = job.state.received;
        }
        this.progress = { ...job.state };
        this.#emitThrottled(job);
        done(null, value);
      }
    });
    await pipeline(response.body, progress, this.fs.createWriteStream(partFile, { flags: append ? "a" : "w" }),
      { signal: job.abort.signal });
    job.state.speed = 0;
    this.progress = { ...job.state };
    this.#emitThrottled(job, true);
  }

  #emitThrottled(job, force = false) {
    const t = this.now();
    if (!force && t - (job.lastEmit || 0) < EMIT_INTERVAL_MS) return;
    job.lastEmit = t;
    this.#emit();
  }

  #headersFor(url, meta) {
    const headers = { "User-Agent": "ielts-trainer-updater", Accept: "*/*" };
    // 访问码只发给题库源自己的 origin，GitHub 与 CDN 一律不带。
    if (meta.bankOrigin && originOf(url) === meta.bankOrigin) {
      const code = String(this.getBankConfig()?.accessCode ?? "").trim();
      if (code) headers["X-Access-Code"] = code;
    }
    return headers;
  }

  // 手动跟重定向：每一跳都重新过白名单；离开题库源时不再带访问码。
  async #fetch(url, { headers, signal, meta }) {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!isAllowedAssetUrl(current, { bankSourceUrl: meta.bankSourceUrl })) {
        throw new UpdaterError("BAD_ASSET_URL", "下载地址跳转到了不允许的来源");
      }
      const nextHeaders = Object.fromEntries(Object.entries(headers ?? {}).filter(([key]) => key.toLowerCase() !== "x-access-code"));
      const requestHeaders = { ...nextHeaders, ...this.#headersFor(current, meta) };
      const response = await this.fetchImpl(current, { redirect: "manual", cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]), headers: requestHeaders });
      if (!REDIRECT_STATUS.has(response.status)) return { response, url: current };
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) throw new UpdaterError("HTTP_ERROR", "下载地址重定向缺少目标");
      current = new URL(location, current).href;
    }
    throw new UpdaterError("TOO_MANY_REDIRECTS", "下载地址重定向次数过多");
  }

  async #fetchSha256(sha256Url, meta, job) {
    const { response } = await this.#fetch(sha256Url, {
      headers: { "User-Agent": "ielts-trainer-updater" }, signal: job.abort.signal, meta
    });
    if (!response.ok) throw new UpdaterError("SHA256_FETCH_FAILED", `取校验文件失败（HTTP ${response.status}）`, { status: response.status });
    const text = await response.text();
    const hash = parseSha256File(text);
    if (!hash) throw new UpdaterError("SHA256_INVALID", "校验文件格式不正确，已拒绝下载");
    return hash;
  }
}

function parseContentRangeTotal(value) {
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(String(value ?? "").trim());
  return match ? Number(match[1]) : 0;
}
