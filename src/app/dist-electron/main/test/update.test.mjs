// localapp: 检查新版本（M7）的单元测试。
// 直接跑：node --test dist-electron/main/test/update.test.mjs
// 不依赖 Electron；GitHub 与题库站都用本地假服务器（http），不访问外网。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CHECK_INTERVAL_MS, FAILURE_BACKOFF_MS, GITHUB_RELEASE_PAGE, UpdateChecker, compareVersions,
  isAllowedDownloadUrl, normalizeVersion, parseBankManifest, parseGithubRelease, pickAsset, pickLatestRelease
} from "../update.js";

const DAY = CHECK_INTERVAL_MS;
const NOW = Date.parse("2026-12-07T12:00:00Z");

// 本地假服务器：routes 是 { "路径": (req,res) => ... }；记录每个请求的路径与请求头。
function fakeServer(routes) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    const route = routes[req.url];
    if (!route) { res.writeHead(404, { "Content-Type": "application/json" }); res.end("{}"); return; }
    route(req, res);
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      server.unref(); // 断言失败时也不会把测试进程挂住
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base, requests,
        json(body, status = 200, headers = {}) {
          return (_req, res) => {
            res.writeHead(status, { "Content-Type": "application/json", ...headers });
            res.end(JSON.stringify(body));
          };
        },
        close() {
          for (const socket of sockets) socket.destroy();
          return new Promise((done) => server.close(done));
        }
      });
    });
  });
}

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "update-check-"));
  return { dir, file: path.join(dir, "update-check.json") };
}

function githubRelease({ tag = "v0.2.4", body = "## 本版修复\n- 修复 A", html = "https://github.com/yibol9768-alt/ielts-local/releases/tag/v0.2.4", assets } = {}) {
  return {
    tag_name: tag, name: "雅思训练", draft: false, prerelease: false, html_url: html,
    body, published_at: "2026-12-07T11:58:36Z",
    assets: assets ?? [
      { name: `IELTS-Trainer-${tag.replace(/^v/, "")}-mac-universal.dmg`, size: 248500236, browser_download_url: `https://github.com/yibol9768-alt/ielts-local/releases/download/${tag}/IELTS-Trainer-mac-universal.dmg` },
      { name: `IELTS-Trainer-${tag.replace(/^v/, "")}-mac-universal.dmg.sha256`, size: 104, browser_download_url: "https://github.com/yibol9768-alt/ielts-local/releases/download/x/x.dmg.sha256" },
      { name: `IELTS-Trainer-${tag.replace(/^v/, "")}-win-x64-setup.exe`, size: 151080499, browser_download_url: `https://github.com/yibol9768-alt/ielts-local/releases/download/${tag}/IELTS-Trainer-setup.exe` }
    ]
  };
}

test("版本号归一化：去掉 v、拒绝不认识的格式", () => {
  assert.equal(normalizeVersion("v0.2.3"), "0.2.3");
  assert.equal(normalizeVersion("  V0.2.3 "), "0.2.3");
  assert.equal(normalizeVersion("0.2.3"), "0.2.3");
  assert.equal(normalizeVersion("1.2.3-beta.1"), "1.2.3-beta.1");
  for (const bad of ["", "0.2", "abc", "v", "0.2.3.4", "1.2.3-alpha beta", null, undefined, 3]) {
    assert.equal(normalizeVersion(bad), null, String(bad));
  }
});

test("版本比较：数字段逐段比较，正式版高于预发布版", () => {
  assert.equal(compareVersions("0.2.3", "0.2.3"), 0);
  assert.equal(compareVersions("0.2.4", "0.2.3"), 1);
  assert.equal(compareVersions("0.2.3", "0.3.0"), -1);
  assert.equal(compareVersions("v1.0.0", "0.99.99"), 1);
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1, "按数字比，不按字符串比");
  assert.equal(compareVersions("1.0.0", "1.0.0-beta.1"), 1);
  assert.equal(compareVersions("1.0.0-beta.1", "1.0.0"), -1);
  assert.equal(compareVersions("bad", "0.2.3"), 0, "无法解析时返回 0，不抛异常");
});

test("按平台挑安装包：mac 选 dmg、win 选 exe，跳过 sha256/blockmap", () => {
  const assets = githubRelease().assets;
  const mac = pickAsset(assets, "darwin");
  assert.match(mac.name, /mac-universal\.dmg$/);
  assert.match(mac.url, /^https:\/\/github\.com\//);
  const win = pickAsset(assets, "win32");
  assert.match(win.name, /win-x64-setup\.exe$/);
  assert.equal(pickAsset([{ name: "x.dmg.blockmap", size: 1, browser_download_url: "https://github.com/a" }], "darwin"), null);
  assert.equal(pickAsset([], "darwin"), null);
  assert.equal(pickAsset(null, "darwin"), null);
  // 同一后缀多份时取体积大的（universal 包）
  const many = [
    { name: "a-x64.dmg", size: 100, browser_download_url: "https://github.com/a-x64.dmg" },
    { name: "a-universal.dmg", size: 200, browser_download_url: "https://github.com/a-universal.dmg" }
  ];
  assert.equal(pickAsset(many, "darwin").name, "a-universal.dmg");
  assert.equal(pickAsset([
    { name: "a-arm64.dmg", size: 999, browser_download_url: "https://github.com/a-arm64.dmg" },
    { name: "a-universal.dmg", size: 200, browser_download_url: "https://github.com/a-universal.dmg" }
  ], "darwin").name, "a-universal.dmg", "universal 优先于更大但只覆盖单架构的包");
});

test("GitHub 响应 → 统一结果（有更新）", () => {
  const result = parseGithubRelease(githubRelease(), { current: "0.2.3", platform: "darwin" });
  assert.equal(result.ok, true);
  assert.equal(result.source, "github");
  assert.equal(result.current, "0.2.3");
  assert.equal(result.latest, "0.2.4");
  assert.equal(result.hasUpdate, true);
  assert.equal(result.notes, "## 本版修复\n- 修复 A");
  assert.match(result.downloadUrl, /mac-universal\.dmg$/);
  assert.equal(result.assetName, "IELTS-Trainer-0.2.4-mac-universal.dmg");
  assert.equal(result.publishedAt, "2026-12-07T11:58:36.000Z");
  assert.equal(result.releaseUrl, "https://github.com/yibol9768-alt/ielts-local/releases/tag/v0.2.4");
  assert.equal(result.cached, false);
  assert.equal(result.error, null);
});

test("GitHub 响应 → 已是最新 / 本地更新（不回退）", () => {
  const same = parseGithubRelease(githubRelease({ tag: "v0.2.3" }), { current: "0.2.3", platform: "darwin" });
  assert.equal(same.hasUpdate, false);
  const older = parseGithubRelease(githubRelease({ tag: "v0.2.2" }), { current: "0.2.3", platform: "darwin" });
  assert.equal(older.hasUpdate, false, "服务端版本更旧时不能提示更新");
});

test("GitHub 响应不合法时返回 null（交给备份源）", () => {
  assert.equal(parseGithubRelease(null, { current: "0.2.3" }), null);
  assert.equal(parseGithubRelease({ tag_name: "nightly" }, { current: "0.2.3" }), null);
  assert.equal(parseGithubRelease({ ...githubRelease(), draft: true }, { current: "0.2.3" }), null);
  assert.equal(parseGithubRelease(githubRelease({ html: "http://github.com/x" }), { current: "0.2.3" }), null, "下载页必须是 https");
});

test("发布说明过长时截断，空说明为 null", () => {
  const long = parseGithubRelease(githubRelease({ body: "字".repeat(5000) }), { current: "0.2.3", platform: "darwin" });
  assert.ok(long.notes.length < 5000);
  assert.match(long.notes, /完整内容见下载页）$/);
  const empty = parseGithubRelease(githubRelease({ body: "   " }), { current: "0.2.3", platform: "darwin" });
  assert.equal(empty.notes, null);
});

test("题库站清单 → 统一结果，下载页指向 Releases", () => {
  const result = parseBankManifest({ version: "0.2.5", file: "IELTS-Trainer-0.2.5-mac-universal.dmg" }, { current: "0.2.3", platform: "darwin" });
  assert.equal(result.ok, true);
  assert.equal(result.source, "bank");
  assert.equal(result.latest, "0.2.5");
  assert.equal(result.hasUpdate, true);
  assert.equal(result.notes, null);
  assert.equal(result.downloadUrl, GITHUB_RELEASE_PAGE);
  assert.equal(result.assetName, "IELTS-Trainer-0.2.5-mac-universal.dmg");
  assert.equal(result.publishedAt, null);
  assert.equal(parseBankManifest({}, { current: "0.2.3" }), null);
  assert.equal(parseBankManifest({ version: "x" }, { current: "0.2.3" }), null);
});

test("只允许打开 GitHub 与题库源的 https 下载页", () => {
  assert.equal(isAllowedDownloadUrl("https://github.com/yibol9768-alt/ielts-local/releases/latest"), true);
  assert.equal(isAllowedDownloadUrl("https://objects.githubusercontent.com/x/y"), true);
  assert.equal(isAllowedDownloadUrl("http://github.com/x"), false);
  assert.equal(isAllowedDownloadUrl("https://evil.example.com/x"), false);
  assert.equal(isAllowedDownloadUrl("file:///etc/passwd"), false);
  assert.equal(isAllowedDownloadUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedDownloadUrl(""), false);
  assert.equal(isAllowedDownloadUrl("https://ielts.deepresearcharena.com/v1/app/latest.json", { extraHosts: ["https://ielts.deepresearcharena.com"] }), true);
  assert.equal(isAllowedDownloadUrl("https://ielts.deepresearcharena.com/x"), false, "没传题库源时不放行");
});

test("检查流程：GitHub 有结果时不请求题库站，结果落盘并缓存", async () => {
  const server = await fakeServer({
    "/gh": (_req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(githubRelease())); }
  });
  const { dir, file: cache } = tempFile();
  const updater = new UpdateChecker({
    file: cache, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`,
    getBankConfig: () => ({ sourceUrl: server.base, accessCode: "CODE" })
  });
  const first = await updater.check({ now: NOW });
  assert.equal(first.ok, true);
  assert.equal(first.source, "github");
  assert.equal(first.hasUpdate, true);
  assert.equal(first.cached, false);
  assert.equal(first.checkedAt, NOW);
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].url, "/gh");
  assert.match(server.requests[0].headers["user-agent"], /ielts-trainer/);
  assert.match(server.requests[0].headers.accept, /application\/vnd\.github\+json/);

  // 24 小时内再查：走缓存，不发请求
  const second = await updater.check({ now: NOW + 60 * 60 * 1000 });
  assert.equal(second.cached, true);
  assert.equal(second.hasUpdate, true);
  assert.equal(server.requests.length, 1);

  // force：忽略缓存
  const forced = await updater.check({ force: true, now: NOW + 60 * 60 * 1000 });
  assert.equal(forced.cached, false);
  assert.equal(server.requests.length, 2);

  // 距上次成功检查（NOW+1h）超过 24 小时：自动重新检查
  await updater.check({ now: NOW + 2 * DAY });
  assert.equal(server.requests.length, 3);

  // 落盘内容与权限
  const raw = JSON.parse(fs.readFileSync(cache, "utf8"));
  assert.equal(raw.enabled, true);
  assert.equal(raw.last.latest, "0.2.4");
  if (process.platform !== "win32") assert.equal(fs.statSync(cache).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(cache)), ["update-check.json"], "原子写不留临时文件");
  await server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("GitHub 失败时用题库站清单备份（带上访问码）", async () => {
  const server = await fakeServer({
    "/gh": (_req, res) => { res.writeHead(500, { "Content-Type": "application/json" }); res.end("{}"); },
    "/v1/app/latest.json": (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "0.2.5", file: "IELTS-Trainer-0.2.5-mac-universal.dmg", sha256: "a".repeat(64), sizeBytes: 1 }));
    }
  });
  const { dir, file } = tempFile();
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`,
    getBankConfig: () => ({ sourceUrl: server.base, accessCode: "SECRET-CODE" })
  });
  const result = await updater.check({ now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.source, "bank");
  assert.equal(result.latest, "0.2.5");
  assert.equal(result.hasUpdate, true);
  assert.deepEqual(server.requests.map((r) => r.url), ["/gh", "/v1/app/latest.json"]);
  assert.equal(server.requests[1].headers["x-access-code"], "SECRET-CODE");
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("Windows 平台用 latest-win-x64.json 作备份", async () => {
  const server = await fakeServer({
    "/gh": (_req, res) => { res.writeHead(404); res.end("{}"); },
    "/v1/app/latest-win-x64.json": (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: "0.2.6", file: "IELTS-Trainer-0.2.6-win-x64-setup.exe" }));
    }
  });
  const { dir, file } = tempFile();
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "win32", githubApi: `${server.base}/gh`,
    getBankConfig: () => ({ sourceUrl: server.base, accessCode: "" })
  });
  const result = await updater.check({ now: NOW });
  assert.equal(result.latest, "0.2.6");
  assert.deepEqual(server.requests.map((r) => r.url), ["/gh", "/v1/app/latest-win-x64.json"]);
  assert.equal(server.requests[1].headers["x-access-code"], undefined, "没有访问码时不发空请求头");
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("两个源都失败：静默返回 ok:false，10 分钟内不重复请求，之后重试", async () => {
  const server = await fakeServer({
    "/gh": (_req, res) => { res.writeHead(503); res.end("{}"); },
    "/v1/app/latest.json": (_req, res) => { res.writeHead(500); res.end("{}"); }
  });
  const { dir, file } = tempFile();
  const logs = [];
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`,
    getBankConfig: () => ({ sourceUrl: server.base }), log: (line) => logs.push(line)
  });
  const failed = await updater.check({ now: NOW });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /无法检查更新/);
  assert.equal(failed.hasUpdate, false);
  assert.equal(failed.downloadUrl, null);
  assert.equal(server.requests.length, 2);
  assert.ok(logs.some((line) => line.includes("[update]")));
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.lastCheckAt, null, "失败不写入成功时间，下次可以早点重试");
  assert.equal(raw.lastAttemptAt, NOW);

  // 退避期内的普通调用不发请求
  const backedOff = await updater.check({ now: NOW + 60 * 1000 });
  assert.equal(backedOff.ok, false);
  assert.equal(server.requests.length, 2);
  // force 立即重试
  await updater.check({ force: true, now: NOW + 60 * 1000 });
  assert.equal(server.requests.length, 4);
  // 退避期（从上次尝试 NOW+1min 起算）过去后自动重试
  await updater.check({ now: NOW + 2 * FAILURE_BACKOFF_MS });
  assert.equal(server.requests.length, 6);
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("没有题库源时只问 GitHub，失败也不向空地址发请求", async () => {
  const server = await fakeServer({ "/gh": (_req, res) => { res.writeHead(500); res.end("{}"); } });
  const { dir, file } = tempFile();
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`,
    getBankConfig: () => ({ sourceUrl: "" })
  });
  const result = await updater.check({ now: NOW });
  assert.equal(result.ok, false);
  assert.deepEqual(server.requests.map((r) => r.url), ["/gh"]);
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("超时视为失败（5 秒上限可注入，静默）", async () => {
  const server = await fakeServer({ "/gh": () => { /* 永不响应 */ } });
  const { dir, file } = tempFile();
  const started = Date.now();
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`,
    timeoutMs: 300, getBankConfig: () => ({})
  });
  const result = await updater.check({ now: NOW });
  assert.equal(result.ok, false);
  assert.ok(Date.now() - started < 3000, "不能一直挂着");
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("用户关闭检查更新后不联网，重新开启恢复", async () => {
  const server = await fakeServer({ "/gh": (_req, res) => { res.writeHead(200); res.end(JSON.stringify(githubRelease())); } });
  const { dir, file } = tempFile();
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`, getBankConfig: () => ({})
  });
  assert.equal(updater.state().enabled, true, "默认开启");
  assert.equal(updater.setEnabled(false).enabled, false);
  const skipped = await updater.check({ force: true, now: NOW });
  assert.equal(skipped.disabled, true);
  assert.equal(skipped.ok, false);
  assert.equal(server.requests.length, 0, "关闭后一个请求都不发");

  updater.setEnabled(true);
  const result = await updater.check({ now: NOW });
  assert.equal(result.ok, true);
  assert.equal(server.requests.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("并发调用只发一次请求", async () => {
  let hits = 0;
  const server = await fakeServer({
    "/gh": (_req, res) => {
      hits += 1;
      setTimeout(() => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(githubRelease())); }, 100);
    }
  });
  const { dir, file } = tempFile();
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`, getBankConfig: () => ({})
  });
  const [a, b, c] = await Promise.all([updater.check({ now: NOW }), updater.check({ now: NOW }), updater.check({ force: true, now: NOW })]);
  assert.equal(hits, 1);
  for (const result of [a, b, c]) assert.equal(result.latest, "0.2.4");
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("缓存文件损坏时按默认值处理，仍能检查", async () => {
  const server = await fakeServer({ "/gh": (_req, res) => { res.writeHead(200); res.end(JSON.stringify(githubRelease())); } });
  const { dir, file } = tempFile();
  fs.writeFileSync(file, "{ not json");
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.3", platform: "darwin", githubApi: `${server.base}/gh`, getBankConfig: () => ({})
  });
  assert.deepEqual(updater.state(), { enabled: true, current: "0.2.3", lastCheckAt: null, last: null });
  const result = await updater.check({ now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.latest, "0.2.4");
  fs.rmSync(dir, { recursive: true, force: true });
  await server.close();
});

test("Linux 没有正式安装包：给 Releases 页面而不是乱猜后缀", () => {
  const result = parseGithubRelease(githubRelease(), { current: "0.2.3", platform: "linux" });
  assert.equal(result.hasUpdate, true);
  assert.equal(result.downloadUrl, "https://github.com/yibol9768-alt/ielts-local/releases/tag/v0.2.4");
  assert.equal(result.assetName, null);
});

test("GitHub 资产链接不是 https 时退回发布页", () => {
  const result = parseGithubRelease(githubRelease({
    assets: [{ name: "a.dmg", size: 1, browser_download_url: "http://evil.example.com/a.dmg" }]
  }), { current: "0.2.3", platform: "darwin" });
  assert.equal(result.downloadUrl, "https://github.com/yibol9768-alt/ielts-local/releases/tag/v0.2.4");
});

test("升级到 0.2.4 后，旧缓存里的 hasUpdate 按当前版本重算为 false", async () => {
  const { dir, file } = tempFile();
  const now = Date.now();
  const previous = parseGithubRelease(githubRelease(), { current: "0.2.3", platform: "darwin" });
  fs.writeFileSync(file, JSON.stringify({ enabled: true, lastCheckAt: now, lastAttemptAt: now, last: previous }));
  const updater = new UpdateChecker({
    file, currentVersion: "0.2.4", platform: "darwin",
    githubApi: "http://127.0.0.1:1/never", getBankConfig: () => ({})
  });
  assert.equal(updater.state().last.latest, "0.2.4");
  assert.equal(updater.state().last.hasUpdate, false);
  const cached = await updater.check({ now });
  assert.equal(cached.cached, true);
  assert.equal(cached.hasUpdate, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("发布列表里混有题包发布时，仍挑出版本号最新的应用发布", () => {
  const packRelease = {
    tag_name: "packs-2026-12-07", name: "题库", draft: false, prerelease: false,
    html_url: "https://github.com/yibol9768-alt/ielts-local/releases/tag/packs-2026-12-07",
    body: "packs", published_at: "2026-12-07T13:00:00Z",
    assets: [{ name: "reading-dec-high-4.ieltspack", size: 10, browser_download_url: "https://github.com/x/y/reading.ieltspack" }]
  };
  const older = githubRelease({ tag: "v0.2.3" });
  const newer = githubRelease({ tag: "v0.2.4" });
  const picked = pickLatestRelease([packRelease, newer, older], { current: "0.2.3", platform: "darwin" });
  assert.equal(picked.latest, "0.2.4");
  assert.equal(picked.assetName, "IELTS-Trainer-0.2.4-mac-universal.dmg");
  // 全是题包发布时返回 null，交给题库备份源
  assert.equal(pickLatestRelease([packRelease], { current: "0.2.3", platform: "darwin" }), null);
});

test("同一版本有多份发布时，优先带当前平台安装包的那份", () => {
  const withoutAsset = githubRelease({ tag: "v0.2.4", assets: [] });
  const withAsset = githubRelease({ tag: "v0.2.4" });
  const picked = pickLatestRelease([withoutAsset, withAsset], { current: "0.2.3", platform: "darwin" });
  assert.equal(picked.latest, "0.2.4");
  assert.equal(picked.assetName, "IELTS-Trainer-0.2.4-mac-universal.dmg");
});
