// localapp: 界面热更新（纯 Node，不 import electron，方便单元测试）。
// 前端构建产物（localapp/app/ui）单独打成 ui-<版本>.zip + ui-manifest.json 发布；
// 客户端检查清单 → 校验 Ed25519 签名 → 下载 zip → 校验 sha256 → 解到 userData/ui/<版本>/ → 原子切换 state.json 指针。
// 窗口加载时优先用 state.json 里的 current，不存在/损坏/不兼容就回退安装包内置的 ui/。
// 新版本首次启动处于“试运行”：首屏在规定时间内报告就绪才算确认；崩溃或超时记为坏版本、回退上一版，以后不再安装。
// 后台与界面有独立的签名包和启动回退状态。
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { ZipReader } from "../pack/zip.js";
import { GITHUB_REPO, compareVersions, normalizeVersion } from "../update.js";
import { isAllowedAssetUrl, originOf } from "./download.js";
import { UI_PUBLIC_KEYS } from "./uiKey.js";

export const UI_RELEASE_TAG = "ui-latest"; // GitHub 上的滚动发布：每次热更新把 zip 和清单传到这个 tag
export const GITHUB_UI_BASE = `https://github.com/${GITHUB_REPO}/releases/download/${UI_RELEASE_TAG}/`;
export const UI_MANIFEST_NAME = "ui-manifest.json";
export const UI_MANIFEST_KIND = "ielts-trainer-ui";
export const MAX_UI_ZIP_BYTES = 50 * 1024 * 1024;
export const MAX_UI_UNPACKED_BYTES = 200 * 1024 * 1024;
export const MAX_UI_FILES = 5000;
export const READY_TIMEOUT_MS = 20_000;
export const UI_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 自动检查最多 6 小时一次（清单只有几百字节）
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const UI_VERSION_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:\.(\d{1,6}))?$/;
const META_FILE = ".ui-meta.json"; // 每个已装版本目录里的文件清单（安装时写入，启动时核对）

export class HotUiError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "HotUiError";
    this.code = code;
    Object.assign(this, extra);
  }
}

// ---------------------------------------------------------------- 版本
// 界面版本：x.y.z 或 x.y.z.n。外壳 0.2.4 上的界面小改动发 0.2.4.1、0.2.4.2…；
// 下一次全量更新（外壳 0.2.5，内置界面也是 0.2.5）自然比它们都新。
export function parseUiVersion(value) {
  const match = UI_VERSION_RE.exec(String(value ?? "").trim().replace(/^v/i, ""));
  return match ? [1, 2, 3, 4].map((i) => Number(match[i] ?? 0)) : null;
}
export function normalizeUiVersion(value) {
  const text = String(value ?? "").trim().replace(/^v/i, "");
  return UI_VERSION_RE.test(text) ? text : null;
}
export function compareUiVersions(a, b) {
  const left = parseUiVersion(a);
  const right = parseUiVersion(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 4; i += 1) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  return 0;
}
// 外壳版本（app.getVersion()，x.y.z）是否满足清单的 minShell。
export function shellSatisfies(minShell, shellVersion) {
  const need = normalizeVersion(minShell);
  const have = normalizeVersion(shellVersion);
  if (!need || !have) return false;
  return compareVersions(have, need) >= 0;
}
function maxVersion(...list) {
  return list.filter((v) => parseUiVersion(v)).sort((a, b) => compareUiVersions(b, a))[0] ?? null;
}

// ---------------------------------------------------------------- 清单与签名
// 签名覆盖除 signature/keyId 外的全部字段，按固定顺序拼成 JSON 数组（不依赖对象键顺序）。
export function manifestPayload(m) {
  return Buffer.from(JSON.stringify([
    "ielts-trainer-ui-manifest/v1", m.schema, m.kind, m.version, m.file, m.sha256, m.size, m.minShell,
    m.publishedAt ?? "", m.notes ?? ""
  ]), "utf8");
}
export function signManifest(manifest, privateKeyPem, keyId) {
  const body = { ...manifest };
  delete body.signature; delete body.keyId;
  const signature = crypto.sign(null, manifestPayload(body), crypto.createPrivateKey(privateKeyPem)).toString("base64");
  return { ...body, keyId, signature };
}
export function verifyManifestSignature(manifest, publicKeys = UI_PUBLIC_KEYS) {
  const pem = Object.hasOwn(publicKeys, String(manifest?.keyId ?? "")) ? publicKeys[manifest.keyId] : null;
  if (!pem || typeof manifest.signature !== "string" || manifest.signature.length > 200) return false;
  try {
    return crypto.verify(null, manifestPayload(manifest), crypto.createPublicKey(pem), Buffer.from(manifest.signature, "base64"));
  } catch { return false; }
}
// 校验字段格式（不含签名）；不合格抛 UI_MANIFEST_INVALID。
export function validateManifest(json) {
  const bad = (why) => { throw new HotUiError("UI_MANIFEST_INVALID", `界面更新清单无效：${why}`); };
  if (!json || typeof json !== "object" || Array.isArray(json)) bad("不是对象");
  if (json.schema !== 1) bad("schema 不是 1");
  if (json.kind !== UI_MANIFEST_KIND) bad("kind 不对");
  const version = normalizeUiVersion(json.version);
  if (!version || version !== json.version) bad("版本号格式不对");
  if (json.file !== `ui-${version}.zip`) bad("文件名必须是 ui-<版本>.zip");
  if (!/^[0-9a-f]{64}$/.test(String(json.sha256))) bad("sha256 格式不对");
  if (!Number.isSafeInteger(json.size) || json.size <= 0 || json.size > MAX_UI_ZIP_BYTES) bad("大小不对");
  if (!normalizeVersion(json.minShell) || normalizeVersion(json.minShell) !== json.minShell) bad("minShell 格式不对");
  if (json.notes != null && (typeof json.notes !== "string" || json.notes.length > 4000)) bad("notes 太长");
  if (json.publishedAt != null && typeof json.publishedAt !== "string") bad("publishedAt 不对");
  return json;
}

// ---------------------------------------------------------------- 本地存储：userData/ui/
// state.json：{ current, previous, trial:{version,at}|null, confirmed:[...], bad:[{version,reason,at}], ignoredVersion, lastCheckAt }
//   current  下次启动要用的热更新版本（null = 用安装包内置界面）
//   previous 回退目标（null = 内置界面）
//   trial    正在试运行（还没报告就绪）的版本；启动时发现它还在，说明上次没跑起来 → 记坏、回退
export class UiStore {
  constructor({ root, log = () => {}, now = () => Date.now() }) {
    this.root = root;
    this.log = log;
    this.now = now;
    this.statePath = path.join(root, "state.json");
  }

  read() {
    let raw = {};
    try {
      const data = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
      if (data && typeof data === "object" && !Array.isArray(data)) raw = data;
    } catch {}
    const v = (x) => normalizeUiVersion(x);
    return {
      current: v(raw.current),
      previous: v(raw.previous),
      trial: raw.trial && v(raw.trial.version) ? { version: raw.trial.version, at: Number(raw.trial.at) || 0 } : null,
      confirmed: Array.isArray(raw.confirmed) ? raw.confirmed.filter(v).slice(-20) : [],
      bad: Array.isArray(raw.bad) ? raw.bad.filter((b) => v(b?.version)).slice(-50) : [],
      ignoredVersion: v(raw.ignoredVersion),
      lastCheckAt: Number.isFinite(raw.lastCheckAt) ? raw.lastCheckAt : null
    };
  }

  // 原子写：先写临时文件再 rename，断电也只会看到旧的或新的完整 state.json。
  write(patch) {
    const next = { ...this.read(), ...patch };
    fs.mkdirSync(this.root, { recursive: true });
    const tmp = `${this.statePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.statePath);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
    return next;
  }

  versionDir(version) { return path.join(this.root, version); }
  indexOf(version) { return path.join(this.versionDir(version), "index.html"); }
  isBad(version) { return this.read().bad.some((b) => b.version === version); }

  // 核对已装版本：meta 存在、每个文件大小和 sha256 都对得上。返回 meta 或 null。
  verifyInstalled(version) {
    const dir = this.versionDir(version);
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, META_FILE), "utf8"));
      if (meta?.version !== version || !meta.files || typeof meta.files !== "object") return null;
      if (!Object.hasOwn(meta.files, "index.html")) return null;
      for (const [rel, info] of Object.entries(meta.files)) {
        const file = safeJoin(dir, rel);
        const buf = fs.readFileSync(file);
        if (buf.length !== info.size) return null;
        if (crypto.createHash("sha256").update(buf).digest("hex") !== info.sha256) return null;
      }
      return meta;
    } catch { return null; }
  }

  // 某个版本现在能不能用；不能用时返回原因代码。
  usable(version, { bundledVersion, shellVersion }) {
    if (!version) return "NONE";
    if (this.isBad(version)) return "BAD";
    if (compareUiVersions(version, bundledVersion) <= 0) return "NOT_NEWER"; // 全量更新后内置界面已经更新
    const meta = this.verifyInstalled(version);
    if (!meta) return "DAMAGED";
    if (!shellSatisfies(meta.minShell, shellVersion)) return "SHELL_TOO_OLD";
    return "OK";
  }

  markBad(version, reason) {
    const state = this.read();
    if (!state.bad.some((b) => b.version === version)) state.bad.push({ version, reason: String(reason).slice(0, 300), at: this.now() });
    return this.write({ bad: state.bad });
  }

  // 试运行失败（崩溃/超时/加载失败）：记坏版本，指针退回 previous（不可用就退回内置）。
  markFailed(version, reason) {
    this.log(`[hot-ui] 界面 ${version} 没能正常启动（${reason}），回退`);
    this.markBad(version, reason);
    const state = this.read();
    const patch = { trial: null };
    if (state.current === version) { patch.current = state.previous && state.previous !== version ? state.previous : null; patch.previous = null; }
    if (state.previous === version) patch.previous = null;
    this.write(patch);
    return { version, reason };
  }

  markReady(version) {
    const state = this.read();
    const confirmed = state.confirmed.includes(version) ? state.confirmed : [...state.confirmed, version];
    return this.write({ confirmed, trial: state.trial?.version === version ? null : state.trial });
  }

  // 启动时选界面。返回 { index, version, source:"hot"|"bundled", trial, rolledBack }。绝不抛异常。
  resolveLaunch({ bundledIndex, bundledVersion, shellVersion }) {
    const bundled = { index: bundledIndex, version: bundledVersion, source: "bundled", trial: false, rolledBack: null };
    try {
      let state = this.read();
      let rolledBack = null;
      if (state.trial && state.trial.version === state.current && !state.confirmed.includes(state.current)) {
        rolledBack = this.markFailed(state.current, "上次启动没有报告就绪（崩溃或超时）");
        state = this.read();
      }
      const candidates = [...new Set([state.current, state.previous].filter(Boolean))];
      for (const version of candidates) {
        const why = this.usable(version, { bundledVersion, shellVersion });
        if (why !== "OK") {
          this.log(`[hot-ui] 跳过界面 ${version}：${why}`);
          if (why === "DAMAGED") this.markBad(version, "文件缺失或被改动");
          continue;
        }
        const trial = !state.confirmed.includes(version);
        this.write({ current: version, previous: version === state.current ? state.previous : null, trial: trial ? { version, at: this.now() } : null });
        return { index: this.indexOf(version), version, source: "hot", trial, rolledBack };
      }
      if (state.current || state.previous || state.trial) this.write({ current: null, previous: null, trial: null });
      return { ...bundled, rolledBack };
    } catch (error) {
      this.log(`[hot-ui] 选择界面出错，使用内置界面：${error?.message ?? error}`);
      return bundled;
    }
  }

  // 解压校验过的 zip 到 <root>/<版本>/（先解到临时目录，写好 meta 再 rename），然后切换指针。
  async installZip(zipPath, manifest, { activeVersion = null } = {}) {
    const version = manifest.version;
    await fsp.mkdir(this.root, { recursive: true });
    const stage = path.join(this.root, `.stage-${version}-${crypto.randomBytes(4).toString("hex")}`);
    const reader = await new ZipReader(zipPath).open();
    try {
      const names = [...reader.entries.keys()];
      if (!names.length || names.length > MAX_UI_FILES) throw new HotUiError("UI_PACKAGE_INVALID", "界面包条目数量不对");
      if (!names.includes("index.html")) throw new HotUiError("UI_PACKAGE_INVALID", "界面包里没有 index.html");
      let total = 0;
      for (const e of reader.entries.values()) total += e.usize;
      if (total > MAX_UI_UNPACKED_BYTES) throw new HotUiError("UI_PACKAGE_INVALID", "界面包解压后过大");
      const files = {};
      for (const name of names) {
        if (name === META_FILE || name.startsWith(".stage-")) throw new HotUiError("UI_PACKAGE_INVALID", `界面包里有保留文件名 ${name}`);
        const { size, sha256 } = await reader.extractTo(name, safeJoin(stage, name));
        files[name] = { size, sha256 };
      }
      const meta = { version, minShell: manifest.minShell, sha256: manifest.sha256, installedAt: this.now(), files };
      await fsp.writeFile(path.join(stage, META_FILE), JSON.stringify(meta, null, 2));
      const dest = this.versionDir(version);
      await fsp.rm(dest, { recursive: true, force: true });
      await fsp.rename(stage, dest);
    } catch (error) {
      await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
      throw error instanceof HotUiError ? error : new HotUiError("UI_PACKAGE_INVALID", `界面包解压失败：${error?.message ?? error}`);
    } finally {
      await reader.close().catch(() => {});
    }
    // 切换：新版本成为 current；回退目标是正在用的版本（内置界面时为 null）。
    const state = this.read();
    const previous = activeVersion && activeVersion !== version && !state.bad.some((b) => b.version === activeVersion) ? activeVersion : null;
    this.write({ current: version, previous, trial: null });
    this.prune();
    return { version, index: this.indexOf(version) };
  }

  // 只保留 current / previous 两个版本目录，清掉旧版本和残留的临时目录。
  prune() {
    const { current, previous } = this.read();
    const keep = new Set([current, previous].filter(Boolean));
    let list = [];
    try { list = fs.readdirSync(this.root, { withFileTypes: true }); } catch { return; }
    for (const d of list) {
      if (!d.isDirectory() || keep.has(d.name)) continue;
      if (!normalizeUiVersion(d.name) && !d.name.startsWith(".stage-")) continue;
      try { fs.rmSync(path.join(this.root, d.name), { recursive: true, force: true }); } catch {}
    }
  }

  // 所有可能被窗口加载的界面入口（给本地后端/麦克风的页面白名单用）。
  installedIndexes() {
    const { current, previous } = this.read();
    return [current, previous].filter(Boolean).map((v) => this.indexOf(v));
  }
}

function safeJoin(dir, rel) {
  const name = String(rel).replace(/\\/g, "/");
  if (!name || name.startsWith("/") || name.split("/").some((p) => p === ".." || p === "" || p === ".")) {
    throw new HotUiError("UI_PACKAGE_INVALID", `非法路径 ${rel}`);
  }
  const full = path.resolve(dir, name);
  if (!full.startsWith(path.resolve(dir) + path.sep)) throw new HotUiError("UI_PACKAGE_INVALID", `非法路径 ${rel}`);
  return full;
}

// ---------------------------------------------------------------- 检查与下载
// phase：idle | checking | downloading | ready（已下载、等待生效）| latest（已是最新）| needs-shell（需要全量更新）| error | disabled
export class HotUiUpdater {
  constructor({
    store, shellVersion, bundledVersion, getActive = () => ({ version: bundledVersion, source: "bundled" }),
    fetchImpl = (...args) => fetch(...args), getBankConfig = () => ({}), isEnabled = () => true,
    publicKeys = UI_PUBLIC_KEYS, githubBase = GITHUB_UI_BASE, timeoutMs = 15_000,
    intervalMs = UI_CHECK_INTERVAL_MS, log = () => {}, emit = () => {}, now = () => Date.now()
  }) {
    Object.assign(this, { store, shellVersion, bundledVersion, getActive, fetchImpl, getBankConfig, isEnabled, publicKeys, githubBase, timeoutMs, intervalMs, log, emit, now });
    this.phase = "idle";
    this.latest = null; // 最近一次看到的清单（已验签）
    this.error = null;
    this.progress = null;
    this.source = null;
    this.pending = null;
  }

  state() {
    const active = this.getActive();
    const stored = this.store.read();
    const staged = stored.current && stored.current !== active.version ? stored.current : null;
    return {
      phase: this.phase,
      active: { version: active.version, source: active.source, trial: !!active.trial },
      bundledVersion: this.bundledVersion,
      shellVersion: this.shellVersion,
      staged, // 已下载校验、下次启动（或点“立即生效”）使用的版本
      ignoredVersion: stored.ignoredVersion,
      sidebarVersion: staged === stored.ignoredVersion ? null : staged,
      latest: this.latest ? { version: this.latest.version, minShell: this.latest.minShell, notes: this.latest.notes ?? null, size: this.latest.size, publishedAt: this.latest.publishedAt ?? null } : null,
      source: this.source,
      progress: this.progress,
      error: this.error,
      rolledBack: active.rolledBack ?? null,
      bad: stored.bad.map((b) => b.version),
      lastCheckAt: stored.lastCheckAt
    };
  }

  ignore(version) {
    const state = this.state();
    if (!state.staged || version !== state.staged) {
      return { ok: false, code: "UI_VERSION_CHANGED", message: "待生效的界面版本已变更。", state };
    }
    this.store.write({ ignoredVersion: version });
    this.#set(this.phase);
    return { ok: true, state: this.state() };
  }

  clearIgnored() {
    this.store.write({ ignoredVersion: null });
    this.#set(this.phase);
    return { ok: true, state: this.state() };
  }

  #set(phase, extra = {}) {
    this.phase = phase;
    Object.assign(this, extra);
    try { this.emit(this.state()); } catch {}
  }

  // 检查并（有新版本时）下载安装。force 跳过 6 小时限制和“自动检查已关闭”。不抛异常。
  check({ force = false } = {}) {
    if (this.pending) return this.pending;
    if (!force && !this.isEnabled()) { this.#set("disabled"); return Promise.resolve(this.state()); }
    if (!force) {
      const last = this.store.read().lastCheckAt;
      if (last != null && this.now() - last >= 0 && this.now() - last < this.intervalMs) return Promise.resolve(this.state());
    }
    this.pending = this.#run().finally(() => { this.pending = null; });
    return this.pending;
  }

  async #run() {
    this.store.write({ lastCheckAt: this.now() });
    this.#set("checking", { error: null, progress: null });
    const errors = [];
    for (const source of this.#sources()) {
      try {
        const manifest = await this.#fetchManifest(source);
        this.latest = manifest;
        this.source = source.name;
        const decision = this.#decide(manifest);
        if (decision !== "install") { this.#set(decision); return this.state(); }
        await this.#downloadAndInstall(source, manifest);
        this.#set("ready", { progress: null });
        return this.state();
      } catch (error) {
        errors.push(`${source.name}:${error?.code ?? ""} ${error?.message ?? error}`);
        // 签名/校验/兼容问题不换源重试：同一份清单换个地方下载结果一样，而且可能是被篡改。
        if (["UI_SIGNATURE_INVALID", "UI_SHA256_MISMATCH", "UI_PACKAGE_INVALID"].includes(error?.code)) {
          this.log(`[hot-ui] ${source.name} ${error.code}：${error.message}`);
          this.#set("error", { error: { code: error.code, message: error.message }, progress: null });
          return this.state();
        }
      }
    }
    this.log(`[hot-ui] 检查界面更新失败：${errors.join("; ")}`);
    this.#set("error", { error: { code: "UI_CHECK_FAILED", message: "暂时无法检查界面更新（网络不通）" }, progress: null });
    return this.state();
  }

  #sources() {
    const list = [];
    if (this.githubBase) list.push({ name: "github", manifestUrl: new URL(UI_MANIFEST_NAME, this.githubBase).href, fileUrl: (f) => new URL(f, this.githubBase).href });
    const bank = String(this.getBankConfig()?.sourceUrl ?? "").trim().replace(/\/+$/, "");
    if (bank && originOf(bank)) list.push({ name: "bank", bank, manifestUrl: `${bank}/v1/app/${UI_MANIFEST_NAME}`, fileUrl: (f) => `${bank}/v1/app/${encodeURIComponent(f)}` });
    return list;
  }

  #decide(manifest) {
    if (this.store.isBad(manifest.version)) return "latest"; // 记过坏的版本不再装
    const active = this.getActive().version;
    const stored = this.store.read();
    const have = maxVersion(active, this.bundledVersion, stored.current);
    if (compareUiVersions(manifest.version, have) <= 0) return stored.current && stored.current !== active ? "ready" : "latest";
    if (!shellSatisfies(manifest.minShell, this.shellVersion)) return "needs-shell";
    return "install";
  }

  async #fetchManifest(source) {
    const { response } = await this.#fetch(source.manifestUrl, source);
    if (!response.ok) throw new HotUiError("UI_HTTP_ERROR", `取清单失败（HTTP ${response.status}）`);
    const text = await readLimited(response, MAX_MANIFEST_BYTES, "UI_MANIFEST_INVALID");
    let json;
    try { json = JSON.parse(text.toString("utf8")); } catch { throw new HotUiError("UI_MANIFEST_INVALID", "界面更新清单不是 JSON"); }
    validateManifest(json);
    if (!verifyManifestSignature(json, this.publicKeys)) throw new HotUiError("UI_SIGNATURE_INVALID", "界面更新清单签名不对，已拒绝");
    return json;
  }

  async #downloadAndInstall(source, manifest) {
    const dir = path.join(this.store.root, ".download");
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, manifest.file);
    this.#set("downloading", { progress: { received: 0, total: manifest.size, percent: 0 } });
    try {
      const { response } = await this.#fetch(source.fileUrl(manifest.file), source);
      if (!response.ok || !response.body) throw new HotUiError("UI_HTTP_ERROR", `下载界面包失败（HTTP ${response.status}）`);
      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(file);
      let received = 0;
      let lastEmit = 0;
      try {
        for await (const chunk of response.body) {
          received += chunk.length;
          if (received > manifest.size) throw new HotUiError("UI_SHA256_MISMATCH", "界面包比清单声明的大，已中止");
          hash.update(chunk);
          if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
          if (this.now() - lastEmit > 200) { lastEmit = this.now(); this.#set("downloading", { progress: { received, total: manifest.size, percent: Math.round((received / manifest.size) * 1000) / 10 } }); }
        }
      } finally {
        await new Promise((resolve) => out.end(resolve));
      }
      if (received !== manifest.size || hash.digest("hex") !== manifest.sha256) {
        throw new HotUiError("UI_SHA256_MISMATCH", "界面包校验失败（SHA-256 或大小不一致），已删除");
      }
      this.#set("downloading", { progress: { received, total: manifest.size, percent: 100 } });
      await this.store.installZip(file, manifest, { activeVersion: this.getActive().source === "hot" ? this.getActive().version : null });
      this.log(`[hot-ui] 界面 ${manifest.version} 已下载校验（来源 ${source.name}），下次启动或点“立即生效”后使用`);
    } finally {
      await fsp.rm(file, { force: true }).catch(() => {});
    }
  }

  // 手动跟重定向，每一跳过白名单（GitHub 下载域名 / 当前题库源）；访问码只发给题库源。
  async #fetch(url, source) {
    let current = url;
    const bankSourceUrl = source.bank ?? String(this.getBankConfig()?.sourceUrl ?? "");
    const bankOrigin = originOf(bankSourceUrl);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!isAllowedAssetUrl(current, { bankSourceUrl })) throw new HotUiError("UI_BAD_URL", "界面更新地址不在允许的来源里");
      const headers = { "User-Agent": "ielts-trainer-ui-updater", Accept: "*/*" };
      if (bankOrigin && originOf(current) === bankOrigin) {
        const code = String(this.getBankConfig()?.accessCode ?? "").trim();
        if (code) headers["X-Access-Code"] = code;
      }
      const response = await this.fetchImpl(current, { redirect: "manual", cache: "no-store", headers, signal: AbortSignal.timeout(this.timeoutMs) });
      if (!REDIRECT_STATUS.has(response.status)) return { response, url: current };
      const location = response.headers.get("location");
      await response.body?.cancel?.().catch(() => {});
      if (!location) throw new HotUiError("UI_HTTP_ERROR", "重定向缺少目标");
      current = new URL(location, current).href;
    }
    throw new HotUiError("UI_HTTP_ERROR", "重定向次数过多");
  }
}

async function readLimited(response, limit, code) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new HotUiError(code, "响应过大");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
