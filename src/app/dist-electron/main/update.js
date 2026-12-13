// localapp: 检查新版本。
// 先问 GitHub Releases（api.github.com/.../releases/latest），失败再问题库站的 /v1/app/latest*.json 备份。
// 每天最多查一次（结果缓存在 userData/update-check.json），用户可以关闭；只打开浏览器下载页，不自动下载安装。
// 这个模块不直接 import electron，方便用 node 跑单元测试（fetch、题库配置、时间都由调用方注入）。
import fs from "node:fs";
import path from "node:path";

const DEFAULT_UPDATE_REPO = "yibol9768-alt/ielts-local";
const UPDATE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// 支持通过环境变量 TRAINER_UPDATE_REPO 覆盖发布仓库（格式 owner/repo），商业发布时可指向品牌组织仓库。
export function resolveUpdateRepo(env = process.env) {
  const custom = String(env?.TRAINER_UPDATE_REPO ?? "").trim();
  return UPDATE_REPO_RE.test(custom) ? custom : DEFAULT_UPDATE_REPO;
}
export const GITHUB_REPO = resolveUpdateRepo();
export const GITHUB_API_LATEST = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
// 仓库里还有题包发布（tag 非版本号），releases/latest 可能指向题包，
// 所以改为取发布列表再挑版本号最新的一份（只认能解析成 x.y.z 的 tag）。
export const GITHUB_API_RELEASES = `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=20`;
export const GITHUB_RELEASE_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 成功检查后 24 小时内不再请求
export const FAILURE_BACKOFF_MS = 10 * 60 * 1000; // 失败后 10 分钟内不重复请求
export const CHECK_TIMEOUT_MS = 5000;
const MAX_NOTES = 4000;
const VERSION_RE = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

// 平台 → 安装包后缀（Linux 没有正式安装包，只给 Releases 页面）。
const PLATFORM_EXTENSIONS = { darwin: [".dmg"], win32: [".exe"], linux: [".AppImage", ".deb"] };
// 题库站备份清单：Mac 与 Windows 各一份。
const BANK_MANIFEST = { darwin: "latest.json", win32: "latest-win-x64.json", linux: "latest.json" };

// "v0.2.3 " → "0.2.3"；不认识的格式返回 null。
export function normalizeVersion(value) {
  const text = String(value ?? "").trim().replace(/^v/i, "");
  return VERSION_RE.test(text) ? text : null;
}

function versionParts(value) {
  const match = VERSION_RE.exec(normalizeVersion(value) ?? "");
  if (!match) return null;
  return { nums: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? "" };
}

// a > b 返回 1，a < b 返回 -1，相同返回 0。无法解析时返回 0：调用方只把这里当“有没有更新”，
// latest 已经过 normalizeVersion 校验，current 来自 app.getVersion()。
export function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (left.nums[i] !== right.nums[i]) return left.nums[i] > right.nums[i] ? 1 : -1;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1; // 正式版比预发布版新
  if (!right.pre) return -1;
  return left.pre > right.pre ? 1 : -1;
}

// 平台对应的安装包：darwin 选 .dmg，win32 选 .exe；找不到返回 null。
// 同时找出同名的 .sha256 资产（GitHub Release 每个安装包都配一份），供应用内下载校验。
export function pickAsset(assets, platform = process.platform) {
  const extensions = PLATFORM_EXTENSIONS[platform] ?? [];
  if (!Array.isArray(assets) || !extensions.length) return null;
  const list = Array.isArray(assets) ? assets : [];
  const candidates = list.filter((asset) => {
    const name = String(asset?.name ?? "").toLowerCase();
    return extensions.some((ext) => name.endsWith(ext.toLowerCase())) &&
      !name.endsWith(".blockmap") && !name.endsWith(".sha256");
  });
  if (!candidates.length) return null;
  // 同名多份时优先 universal 包，再按体积取大的那份。
  candidates.sort((a, b) => {
    const universal = Number(/universal/i.test(String(b?.name))) - Number(/universal/i.test(String(a?.name)));
    return universal || Number(b?.size || 0) - Number(a?.size || 0);
  });
  const chosen = candidates[0];
  const name = String(chosen.name);
  const sha = list.find((asset) => String(asset?.name ?? "") === `${name}.sha256`);
  return {
    name,
    url: httpsUrl(chosen.browser_download_url),
    size: Number.isSafeInteger(Number(chosen.size)) && Number(chosen.size) > 0 ? Number(chosen.size) : null,
    sha256Url: sha ? httpsUrl(sha.browser_download_url) : null
  };
}

function httpsUrl(value) {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "https:" ? url.href : null;
  } catch { return null; }
}

function cleanNotes(value) {
  const text = String(value ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return null;
  return text.length > MAX_NOTES ? `${text.slice(0, MAX_NOTES)}\n…（发布说明较长，完整内容见下载页）` : text;
}

function emptyResult(current) {
  return {
    ok: false, current: normalizeVersion(current) ?? String(current ?? ""), latest: null, hasUpdate: false,
    notes: null, downloadUrl: null, publishedAt: null, source: null, checkedAt: null, cached: false, error: null,
    // 应用内更新用：安装包直链、同名 .sha256 资产、安装包大小（下载前的上限依据）。
    assetUrl: null, sha256Url: null, sha256: null, sizeBytes: null
  };
}

// GitHub Releases 响应 → 统一结果。tag 或 html_url 不合法时返回 null（交给备份源）。
export function parseGithubRelease(json, { current, platform = process.platform } = {}) {
  if (!json || typeof json !== "object" || json.draft === true) return null;
  const latest = normalizeVersion(json.tag_name);
  const page = httpsUrl(json.html_url);
  if (!latest || !page) return null;
  const asset = pickAsset(json.assets, platform);
  const result = emptyResult(current);
  return {
    ...result, ok: true, latest, hasUpdate: compareVersions(latest, result.current) > 0,
    notes: cleanNotes(json.body), downloadUrl: asset?.url || page, publishedAt: normalizeTime(json.published_at),
    source: "github", assetName: asset?.name ?? null, releaseUrl: page,
    assetUrl: asset?.url ?? null, sha256Url: asset?.sha256Url ?? null,
    // GitHub 的 .sha256 是单独资产，下载时才取，检查阶段不额外发请求。
    sha256: null,
    sizeBytes: asset?.size ?? null
  };
}

// 发布列表 → 最新版本。题库/题包发布（tag 不是版本号）会被 parseGithubRelease 过滤掉；
// 同一版本有多份发布时优先带当前平台安装包的那份。
export function pickLatestRelease(releases, { current, platform = process.platform } = {}) {
  const list = Array.isArray(releases) ? releases : [releases];
  const parsed = list
    .map((release) => parseGithubRelease(release, { current, platform }))
    .filter(Boolean);
  if (!parsed.length) return null;
  parsed.sort((a, b) => compareVersions(b.latest, a.latest) || Number(Boolean(b.assetName)) - Number(Boolean(a.assetName)));
  return parsed[0];
}

function normalizeTime(value) {
  const time = Date.parse(String(value ?? ""));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// 距今多久；没有记录返回 Infinity（当作“很久以前”），系统时间回拨导致负数时也不命中缓存。
function ageBetween(now, at) {
  return at == null ? Infinity : now - at;
}

// 题库站 /v1/app/latest*.json → 统一结果。清单里没有说明文字，下载页仍指向 GitHub Releases。
export function parseBankManifest(json, { current, platform = process.platform } = {}) {
  if (!json || typeof json !== "object") return null;
  const latest = normalizeVersion(json.version);
  if (!latest) return null;
  const result = emptyResult(current);
  return {
    ...result, ok: true, latest, hasUpdate: compareVersions(latest, result.current) > 0,
    notes: cleanNotes(json.notes), downloadUrl: httpsUrl(json.downloadUrl) || GITHUB_RELEASE_PAGE,
    publishedAt: normalizeTime(json.publishedAt), source: "bank", assetName: typeof json.file === "string" ? json.file : null,
    releaseUrl: GITHUB_RELEASE_PAGE,
    // 题库清单自带 sha256 / sizeBytes，下载时直接用它校验（清单没有就拒绝下载）。
    assetUrl: null, sha256Url: null,
    sha256: /^[0-9a-f]{64}$/i.test(String(json.sha256 ?? "")) ? String(json.sha256).toLowerCase() : null,
    sizeBytes: Number.isSafeInteger(Number(json.sizeBytes)) && Number(json.sizeBytes) > 0 ? Number(json.sizeBytes) : null
  };
}

// 只允许打开这些站点的下载页，避免渲染层借这个接口打开任意地址。
export function isAllowedDownloadUrl(value, { extraHosts = [] } = {}) {
  const url = httpsUrl(value);
  if (!url) return false;
  const host = new URL(url).hostname.toLowerCase();
  const allowed = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);
  for (const item of extraHosts) {
    try { allowed.add(new URL(String(item)).hostname.toLowerCase()); } catch {}
  }
  return allowed.has(host);
}

async function requestJson(url, { fetchImpl, timeoutMs, headers }) {
  const response = await fetchImpl(url, {
    // redirect: "error"：访问码不能跟着跨域重定向发到别的主机；GitHub 的 asset 链接不会走这里。
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeoutMs), headers
  });
  if (!response?.ok) throw new Error(`HTTP ${response?.status ?? "?"}`);
  return response.json();
}

export class UpdateChecker {
  constructor({
    file, currentVersion, platform = process.platform, fetchImpl = (...args) => fetch(...args),
    getBankConfig = () => ({}), timeoutMs = CHECK_TIMEOUT_MS, intervalMs = CHECK_INTERVAL_MS,
    failureBackoffMs = FAILURE_BACKOFF_MS, githubApi = `https://api.github.com/repos/${resolveUpdateRepo()}/releases?per_page=20`, log = () => {}
  }) {
    this.file = file;
    this.currentVersion = normalizeVersion(currentVersion) ?? String(currentVersion ?? "");
    this.platform = platform;
    this.fetchImpl = fetchImpl;
    this.getBankConfig = getBankConfig;
    this.timeoutMs = timeoutMs;
    this.intervalMs = intervalMs;
    this.failureBackoffMs = failureBackoffMs;
    this.githubApi = githubApi;

    this.log = log;
    this.pending = null;
  }

  // 落盘结构：{ enabled, lastCheckAt, lastAttemptAt, last }。读坏了按默认值处理，绝不抛异常。
  read() {
    let raw = {};
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (data && typeof data === "object" && !Array.isArray(data)) raw = data;
    } catch {}
    const last = raw.last && typeof raw.last === "object" && !Array.isArray(raw.last) ? raw.last : null;
    return {
      enabled: raw.enabled !== false,
      lastCheckAt: Number.isFinite(raw.lastCheckAt) ? raw.lastCheckAt : null,
      lastAttemptAt: Number.isFinite(raw.lastAttemptAt) ? raw.lastAttemptAt : null,
      // hasUpdate 按当前版本重算：应用升级后旧缓存不会继续提示“有新版本”。
      last: last && typeof last.latest === "string" ? {
        ...emptyResult(this.currentVersion), ...last,
        hasUpdate: compareVersions(last.latest, this.currentVersion) > 0, cached: false
      } : null
    };
  }

  #write(patch) {
    const state = { ...this.read(), ...patch };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
    return state;
  }

  // 给界面用：当前是否开启、上次检查时间、上次结果（不联网）。
  state() {
    const { enabled, lastCheckAt, last } = this.read();
    return { enabled, current: this.currentVersion, lastCheckAt, last };
  }

  setEnabled(enabled) {
    this.#write({ enabled: enabled !== false });
    return this.state();
  }

  // 检查更新：force 跳过每天一次的限制。网络失败静默返回 ok:false，不抛异常。
  async check({ force = false, now = Date.now() } = {}) {
    const state = this.read();
    if (!state.enabled) {
      return { ...emptyResult(this.currentVersion), ...(state.last ?? {}), hasUpdate: false, cached: true, disabled: true, ok: false };
    }
    if (this.pending) return this.pending; // 并发调用共用一次请求
    if (!force) {
      if (state.last && ageBetween(now, state.lastCheckAt) < this.intervalMs) return { ...state.last, cached: true };
      if (ageBetween(now, state.lastAttemptAt) < this.failureBackoffMs) {
        return { ...emptyResult(this.currentVersion), ...(state.last ?? {}), cached: true, error: state.last?.error ?? "稍后再试" };
      }
    }
    this.pending = this.#run(now).finally(() => { this.pending = null; });
    return this.pending;
  }

  async #run(now) {
    this.#write({ lastAttemptAt: now });
    const options = { current: this.currentVersion, platform: this.platform };
    const errors = [];
    try {
      const json = await this.#fetchGithub();
      const result = pickLatestRelease(json, options);
      if (!result) throw new Error("GitHub 发布里没有可用的版本号");
      return this.#finish(result, now);
    } catch (error) { errors.push(`github:${error?.message ?? error}`); }
    try {
      const json = await this.#fetchBank();
      const result = parseBankManifest(json, options);
      if (!result) throw new Error("题库站发布信息缺少版本号");
      return this.#finish(result, now);
    } catch (error) { errors.push(`bank:${error?.message ?? error}`); }
    this.log(`[update] 检查新版本失败：${errors.join("; ")}`);
    const state = this.read();
    return {
      ...emptyResult(this.currentVersion), ...(state.last ?? {}), cached: state.last != null,
      error: "暂时无法检查更新（网络不通）", ok: false, checkedAt: null
    };
  }

  #finish(result, now) {
    const state = { ...result, ok: true, error: null, checkedAt: now, cached: false };
    this.#write({ lastCheckAt: now, last: state });
    return state;
  }

  async bankResult() {
    const json = await this.#fetchBank();
    return parseBankManifest(json, { current: this.currentVersion, platform: this.platform });
  }

  #fetchGithub() {
    if (!this.githubApi) throw new Error("GitHub source disabled");
    return requestJson(this.githubApi, {
      fetchImpl: this.fetchImpl, timeoutMs: this.timeoutMs,
      headers: { Accept: "application/vnd.github+json", "User-Agent": "ielts-trainer-update-check" }
    });
  }

  // 备份源：题库站的发布清单。没配题库源直接失败（不向空地址发请求）；没配访问码也试一次，服务会返回 401。
  #fetchBank() {
    const config = this.getBankConfig() || {};
    const sourceUrl = String(config.sourceUrl ?? "").trim().replace(/\/+$/, "");
    const accessCode = String(config.accessCode ?? "").trim();
    if (!sourceUrl) throw new Error("没有题库源");
    const manifest = BANK_MANIFEST[this.platform] ?? "latest.json";
    return requestJson(`${sourceUrl}/v1/app/${manifest}`, {
      fetchImpl: this.fetchImpl, timeoutMs: this.timeoutMs,
      headers: accessCode ? { "X-Access-Code": accessCode } : {}
    });
  }
}
