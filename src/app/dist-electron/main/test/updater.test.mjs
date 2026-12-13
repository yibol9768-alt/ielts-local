// localapp: 应用内更新（下载/校验/安装）的单元测试。
// 直接跑：node --test dist-electron/main/test/updater.test.mjs
// 不依赖 Electron；GitHub 用 fetch 桩，题库源用本地 HTTP 假服务器，安装步骤用替身。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  GITHUB_DOWNLOAD_HOSTS, UpdateDownloader, assetSpec, isAllowedAssetUrl, isExpectedAssetName, parseSha256File
} from "../updater/download.js";
import { installUpdate, windowsHelperScript } from "../updater/install.js";
import { registerUpdater } from "../updater/index.js";

// ---------------------------------------------------------------- 小工具
function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `updater-${tag}-`));
}

test("更新 IPC 统一给出外壳或界面最近一次实际检查时间，失败也记时", async (t) => {
  const root = tmpDir("bridge");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handlers = new Map();
  const broadcasts = [];
  const attempted = [];
  let now = 10_000_000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    attempted.push(String(url));
    return new Response("fixture unavailable", { status: 503 });
  });
  const previousHot = process.env.TRAINER_UI_HOT;
  process.env.TRAINER_UI_HOT = "0";
  try {
    registerUpdater({
      app: { getPath: () => root, getVersion: () => "0.2.4", isPackaged: true },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      shell: {}, getBankConfig: () => ({ sourceUrl: "http://127.0.0.1:39999" }),
      broadcast: (channel, state) => broadcasts.push({ channel, state }), log: () => {}
    });
  } finally {
    if (previousHot === undefined) delete process.env.TRAINER_UI_HOT;
    else process.env.TRAINER_UI_HOT = previousHot;
  }
  const call = (name, options) => handlers.get(`trainer:${name}`)(null, options);
  assert.equal(call("update-state").lastCheckAt, null);
  const shellOnly = await call("update-check");
  assert.equal(shellOnly.last, null);
  assert.equal(shellOnly.lastCheckAt, now);
  assert.equal(call("ui-state").lastCheckAt, null);
  assert.equal(broadcasts.find(({ state }) => state.phase === "checking").state.lastCheckAt, now);

  now += 1;
  const uiOnly = await call("ui-check", { force: true });
  assert.equal(uiOnly.phase, "error");
  assert.equal(uiOnly.lastCheckAt, now);
  assert.equal(call("update-state").lastCheckAt, now);
  assert.equal(broadcasts.find(({ channel, state }) => channel === "trainer:ui-update" && state.phase === "checking").state.lastCheckAt, now);

  const count = attempted.length;
  now += 1;
  await call("update-check");
  await call("ui-check");
  assert.equal(attempted.length, count);
  assert.equal(call("update-state").lastCheckAt, now - 1);
});

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function checkResult(patch = {}) {
  return {
    ok: true, current: "0.2.3", latest: "0.2.4", hasUpdate: true, source: "bank",
    assetName: "IELTS-Trainer-0.2.4-mac-universal.dmg", sizeBytes: null,
    assetUrl: null, sha256Url: null, sha256: null, ...patch
  };
}

// 本地假服务器：记录请求（含 Range 头），支持分块慢速发送，方便测进度与取消。
function fakeServer(routes) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    const route = routes[req.url];
    if (!route) { res.writeHead(404, { "Content-Type": "application/json" }); res.end("{}"); return; }
    Promise.resolve(route(req, res)).catch(() => { try { res.destroy(); } catch {} });
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      resolve({
        base: `http://127.0.0.1:${server.address().port}`, requests,
        close() {
          for (const socket of sockets) socket.destroy();
          return new Promise((done) => server.close(done));
        }
      });
    });
  });
}

function sendBody(res, body, { chunk = 0, delay = 0 } = {}) {
  res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": body.length });
  if (!chunk) { res.end(body); return Promise.resolve(); }
  let offset = 0;
  return new Promise((done) => {
    const timer = setInterval(() => {
      if (res.destroyed) { clearInterval(timer); done(); return; }
      const part = body.subarray(offset, offset + chunk);
      offset += part.length;
      if (!part.length) { clearInterval(timer); res.end(); done(); return; }
      res.write(part);
    }, delay);
  });
}

function rangeRoute(body, options = {}) {
  return (req, res) => {
    const range = /^bytes=(\d+)-$/.exec(String(req.headers.range ?? ""));
    if (!range) return sendBody(res, body, options);
    const start = Number(range[1]);
    if (start >= body.length) {
      res.writeHead(416, { "Content-Range": `bytes */${body.length}` });
      res.end();
      return;
    }
    const slice = body.subarray(start);
    res.writeHead(206, {
      "Content-Type": "application/octet-stream", "Content-Length": slice.length,
      "Content-Range": `bytes ${start}-${body.length - 1}/${body.length}`
    });
    res.end(slice);
  };
}

function downloaderFor(dir, check, patch = {}) {
  return new UpdateDownloader({
    dir, platform: "darwin", currentVersion: "0.2.3",
    getCheckResult: () => check, getBankConfig: () => ({}), ...patch
  });
}

// ---------------------------------------------------------------- 纯函数
test("assetSpec / isExpectedAssetName：只认本平台、本版本的安装包名", () => {
  assert.deepEqual(assetSpec("darwin"), { suffix: "-mac-universal.dmg" });
  assert.deepEqual(assetSpec("win32"), { suffix: "-win-x64-setup.exe" });
  assert.equal(assetSpec("linux"), null);

  assert.equal(isExpectedAssetName("IELTS-Trainer-0.2.4-mac-universal.dmg", "darwin", "0.2.4"), true);
  assert.equal(isExpectedAssetName("IELTS-Trainer-v0.2.4-mac-universal.dmg", "darwin", "0.2.4"), false);
  assert.equal(isExpectedAssetName("IELTS-Trainer-0.2.3-mac-universal.dmg", "darwin", "0.2.4"), false);
  assert.equal(isExpectedAssetName("IELTS-Trainer-0.2.4-win-x64-setup.exe", "win32", "0.2.4"), true);
  assert.equal(isExpectedAssetName("IELTS-Trainer-0.2.4-win-x64-setup.exe", "darwin", "0.2.4"), false);
  assert.equal(isExpectedAssetName("../../IELTS-Trainer-0.2.4-mac-universal.dmg", "darwin", "0.2.4"), false);
  assert.equal(isExpectedAssetName("evil-0.2.4-mac-universal.dmg", "darwin", "0.2.4"), true); // 名字模式对，但下载源仍受限
  assert.equal(isExpectedAssetName("", "darwin", "0.2.4"), false);
  assert.equal(isExpectedAssetName("a".repeat(200) + "-mac-universal.dmg", "darwin", "0.2.4"), false);
});

test("isAllowedAssetUrl：只放行 GitHub 与当前题库源", () => {
  for (const host of GITHUB_DOWNLOAD_HOSTS) {
    assert.equal(isAllowedAssetUrl(`https://${host}/a/b.dmg`), true, host);
    assert.equal(isAllowedAssetUrl(`http://${host}/a/b.dmg`), false, host);
  }
  assert.equal(isAllowedAssetUrl("https://evil.example.com/a.dmg"), false);
  assert.equal(isAllowedAssetUrl("https://github.com.evil.example/a.dmg"), false);
  assert.equal(isAllowedAssetUrl("https://user:pw@github.com/a.dmg"), false);
  assert.equal(isAllowedAssetUrl("file:///tmp/a.dmg"), false);
  assert.equal(isAllowedAssetUrl("https://github.com/a.dmg#x"), false);
  assert.equal(isAllowedAssetUrl("http://127.0.0.1:8080/v1/app/a.dmg", { bankSourceUrl: "http://127.0.0.1:8080" }), true);
  assert.equal(isAllowedAssetUrl("http://127.0.0.1:9090/v1/app/a.dmg", { bankSourceUrl: "http://127.0.0.1:8080" }), false);
  assert.equal(isAllowedAssetUrl("https://bank.example.com/v1/app/a.dmg", { bankSourceUrl: "https://bank.example.com/" }), true);
  assert.equal(isAllowedAssetUrl("http://bank.example.com/v1/app/a.dmg", { bankSourceUrl: "http://bank.example.com" }), false);
});

test("parseSha256File：容忍 sha256sum 输出与纯 hash", () => {
  const hash = "a".repeat(64);
  assert.equal(parseSha256File(`${hash}  file.dmg\n`), hash);
  assert.equal(parseSha256File(`${hash.toUpperCase()}\n`), hash);
  assert.equal(parseSha256File("not a hash"), null);
  assert.equal(parseSha256File(""), null);
});

// ---------------------------------------------------------------- 下载
test("下载 + 校验 + 状态机：下载完成进入 ready 并写下载记录", async () => {
  const body = crypto.randomBytes(300 * 1024);
  const server = await fakeServer({ "/v1/app/IELTS-Trainer-0.2.4-mac-universal.dmg": rangeRoute(body) });
  const dir = tmpDir("ok");
  const events = [];
  const check = checkResult({ source: "bank", sha256: sha256(body), sizeBytes: body.length });
  const dl = downloaderFor(dir, check, { getBankConfig: () => ({ sourceUrl: server.base }), emit: (s) => events.push(s) });

  assert.equal(dl.state().phase, "idle");
  dl.markChecking();
  assert.equal(dl.state().phase, "checking");
  dl.syncFromCheck(check);
  assert.equal(dl.state().phase, "available");
  assert.equal(dl.state().version, "0.2.4");

  const state = await dl.download();
  assert.equal(state.phase, "ready");
  assert.equal(state.progress, null);
  const file = path.join(dir, "IELTS-Trainer-0.2.4-mac-universal.dmg");
  assert.equal(fs.readFileSync(file).length, body.length);
  assert.equal(sha256(fs.readFileSync(file)), sha256(body));
  assert.equal(fs.existsSync(`${file}.part`), false);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "download.json"), "utf8"));
  assert.equal(meta.version, "0.2.4");
  assert.equal(meta.sha256, sha256(body));
  // 进度事件：phase 依次经过 downloading，且有非零 received
  assert.ok(events.some((e) => e.phase === "downloading"));
  assert.ok(events.some((e) => e.phase === "downloading" && e.progress && e.progress.received > 0));
  // 重启后从 download.json 恢复 ready
  const again = downloaderFor(dir, check, { getBankConfig: () => ({ sourceUrl: server.base }) });
  assert.equal(again.state().phase, "ready");
  assert.equal(again.state().version, "0.2.4");
  await server.close();
});

test("断点续传：已下载一半时用 Range 只取剩余字节", async () => {
  const body = crypto.randomBytes(200 * 1024);
  const server = await fakeServer({ "/v1/app/IELTS-Trainer-0.2.4-mac-universal.dmg": rangeRoute(body) });
  const dir = tmpDir("resume");
  const name = "IELTS-Trainer-0.2.4-mac-universal.dmg";
  fs.writeFileSync(path.join(dir, `${name}.part`), body.subarray(0, 80 * 1024));
  const dl = downloaderFor(dir, checkResult({ sha256: sha256(body), sizeBytes: body.length }), {
    getBankConfig: () => ({ sourceUrl: server.base })
  });
  const state = await dl.download();
  assert.equal(state.phase, "ready");
  const req = server.requests.at(-1);
  assert.equal(req.headers.range, `bytes=${80 * 1024}-`);
  assert.equal(sha256(fs.readFileSync(path.join(dir, name))), sha256(body));
  await server.close();
});

test("取消：保留 .part，状态回到 available，之后可继续下载", async () => {
  const body = crypto.randomBytes(240 * 1024);
  const server = await fakeServer({
    "/v1/app/IELTS-Trainer-0.2.4-mac-universal.dmg": (req, res) => rangeRoute(body, { chunk: 8 * 1024, delay: 20 })(req, res)
  });
  const dir = tmpDir("cancel");
  const name = "IELTS-Trainer-0.2.4-mac-universal.dmg";
  const dl = downloaderFor(dir, checkResult({ sha256: sha256(body), sizeBytes: body.length }), {
    getBankConfig: () => ({ sourceUrl: server.base })
  });
  const pending = dl.download();
  let guard = 0;
  const partial = path.join(dir, `${name}.part`);
  while (!(fs.statSync(partial, { throwIfNoEntry: false })?.size > 0) && guard++ < 200) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(dl.state().phase, "downloading");
  dl.cancel();
  const cancelled = await pending;
  assert.equal(cancelled.phase, "available");
  assert.ok(cancelled.progress && cancelled.progress.received > 0, "取消后保留已下载进度");
  const partSize = fs.statSync(path.join(dir, `${name}.part`)).size;
  assert.ok(partSize > 0 && partSize < body.length, `part=${partSize}`);
  // 继续下载：续传到完整文件并通过校验
  const state = await dl.download();
  assert.equal(state.phase, "ready");
  assert.equal(sha256(fs.readFileSync(path.join(dir, name))), sha256(body));
  await server.close();
});

test("SHA-256 不符：拒绝并删除文件，状态 error", async () => {
  const body = crypto.randomBytes(64 * 1024);
  const server = await fakeServer({ "/v1/app/IELTS-Trainer-0.2.4-mac-universal.dmg": rangeRoute(body) });
  const dir = tmpDir("sha");
  const dl = downloaderFor(dir, checkResult({ sha256: "b".repeat(64), sizeBytes: body.length }), {
    getBankConfig: () => ({ sourceUrl: server.base })
  });
  const state = await dl.download();
  assert.equal(state.phase, "error");
  assert.equal(state.error.code, "SHA256_MISMATCH");
  assert.equal(fs.existsSync(path.join(dir, "IELTS-Trainer-0.2.4-mac-universal.dmg.part")), false);
  assert.equal(fs.existsSync(path.join(dir, "IELTS-Trainer-0.2.4-mac-universal.dmg")), false);
  await server.close();
});

test("来源白名单：题库源之外的直链一个请求都不发", async () => {
  const dir = tmpDir("host");
  let fetched = 0;
  const dl = downloaderFor(dir, checkResult({ source: "github", assetUrl: "https://evil.example.com/a.dmg", sha256Url: "https://evil.example.com/a.dmg.sha256" }), {
    fetchImpl: async () => { fetched += 1; throw new Error("不应发请求"); }
  });
  const state = await dl.download();
  assert.equal(state.phase, "error");
  assert.equal(state.error.code, "BAD_ASSET_URL");
  assert.equal(fetched, 0);
});

test("文件名模式：不符合平台命名直接拒绝", async () => {
  const dir = tmpDir("name");
  const dl = downloaderFor(dir, checkResult({ assetName: "installer.dmg", sha256: "c".repeat(64) }), {
    getBankConfig: () => ({ sourceUrl: "http://127.0.0.1:1" }),
    fetchImpl: async () => { throw new Error("不应发请求"); }
  });
  const state = await dl.download();
  assert.equal(state.phase, "error");
  assert.equal(state.error.code, "BAD_ASSET_NAME");
});

test("GitHub：下载 .sha256 资产再校验安装包", async () => {
  const body = crypto.randomBytes(70 * 1024);
  const hash = sha256(body);
  const assetUrl = "https://github.com/yibol9768-alt/ielts-local/releases/download/v0.2.4/IELTS-Trainer-0.2.4-mac-universal.dmg";
  const shaUrl = `${assetUrl}.sha256`;
  const seen = [];
  const fetchImpl = async (url, options = {}) => {
    seen.push({ url, headers: options.headers ?? {} });
    if (url === shaUrl) return new Response(`${hash}  IELTS-Trainer-0.2.4-mac-universal.dmg\n`, { status: 200 });
    if (url === assetUrl) return new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
    return new Response("no", { status: 404 });
  };
  const dir = tmpDir("gh");
  const dl = downloaderFor(dir, checkResult({ source: "github", assetUrl, sha256Url: shaUrl, sizeBytes: body.length }), { fetchImpl });
  const state = await dl.download();
  assert.equal(state.phase, "ready");
  assert.equal(sha256(fs.readFileSync(path.join(dir, "IELTS-Trainer-0.2.4-mac-universal.dmg"))), hash);
  // GitHub 请求不带访问码
  assert.ok(seen.every((r) => !("X-Access-Code" in r.headers) && !("x-access-code" in r.headers)));
});

test("GitHub：没有 .sha256 时拒绝下载（SHA256_REQUIRED）", async () => {
  const dir = tmpDir("nosha");
  const assetUrl = "https://github.com/a/b/IELTS-Trainer-0.2.4-mac-universal.dmg";
  const dl = downloaderFor(dir, checkResult({ source: "github", assetUrl, sha256Url: null }), {
    fetchImpl: async () => { throw new Error("不应发请求"); }
  });
  const state = await dl.download();
  assert.equal(state.phase, "error");
  assert.equal(state.error.code, "SHA256_REQUIRED");
});

test("访问码只发给题库源，不发给 GitHub", async () => {
  const body = crypto.randomBytes(16 * 1024);
  const server = await fakeServer({ "/v1/app/IELTS-Trainer-0.2.4-mac-universal.dmg": rangeRoute(body) });
  const dir = tmpDir("code");
  const dl = downloaderFor(dir, checkResult({ sha256: sha256(body), sizeBytes: body.length }), {
    getBankConfig: () => ({ sourceUrl: server.base, accessCode: "TEST-CODE" })
  });
  await dl.download();
  assert.equal(server.requests.at(-1).headers["x-access-code"], "TEST-CODE");
  await server.close();
});

test("Linux：下载返回 UPDATE_UNSUPPORTED，不产生文件", async () => {
  const dir = tmpDir("linux");
  const dl = new UpdateDownloader({
    dir, platform: "linux", currentVersion: "0.2.3",
    getCheckResult: () => checkResult({ source: "github", assetName: "IELTS-Trainer-0.2.4-mac-universal.dmg" }),
    getBankConfig: () => ({}), fetchImpl: async () => { throw new Error("不应发请求"); }
  });
  const state = await dl.download();
  assert.equal(state.phase, "error");
  assert.equal(state.error.code, "UPDATE_UNSUPPORTED");
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("状态机：没有更新信息时下载直接报错，不联网", async () => {
  const dir = tmpDir("noinfo");
  const dl = downloaderFor(dir, null, { fetchImpl: async () => { throw new Error("不应发请求"); } });
  const state = await dl.download();
  assert.equal(state.phase, "error");
  assert.equal(state.error.code, "NO_UPDATE_INFO");
});

// ---------------------------------------------------------------- 安装
test("安装：Linux 返回 UPDATE_UNSUPPORTED", async (t) => {
  const dir = tmpDir("inst-linux");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fixture.dmg");
  fs.writeFileSync(file, "x");
  assert.equal((await installUpdate({ platform: "linux", file })).code, "UPDATE_UNSUPPORTED");
});

test("安装：Windows 退出时启动系统助手，静默安装后重启应用", async (t) => {
  const dir = tmpDir("inst-win");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "setup.exe");
  const resultFile = path.join(dir, "installer-result.json");
  fs.writeFileSync(file, "x");
  const invocations = [];
  const result = await installUpdate({
    platform: "win32", file, execPath: "C:\\App\\IELTS Trainer.exe", args: ['--user-data-dir=C:\\Profile X'],
    resultFile, env: { SystemRoot: "D:\\Windows" },
    scheduleRelaunch: (options) => invocations.push(options)
  });
  assert.equal(result.relaunch, true);
  const [invocation] = invocations;
  assert.match(invocation.execPath, /^D:\\Windows\\System32/);
  assert.deepEqual(JSON.parse(fs.readFileSync(resultFile, "utf8")), { code: "WINDOWS_INSTALL_INTERRUPTED" });
  const script = Buffer.from(invocation.args.at(-1), "base64").toString("utf16le");
  assert.match(script, /Start-Process .* -ArgumentList '\/S'/);
  assert.match(script, /\$setup.ExitCode -ne 0/);
  assert.ok(script.includes('"--user-data-dir=C:\\Profile X"'));
  assert.ok(script.indexOf("$setup.ExitCode") < script.indexOf("Process]::Start"));
});

test("安装：Windows 路径中的引号由 PowerShell 安全处理", () => {
  const script = windowsHelperScript({
    installer: "C:\\A'B & C\\setup.exe", appExe: "C:\\App\\Trainer.exe", resultFile: "C:\\result"
  });
  assert.ok(script.includes("'C:\\A''B & C\\setup.exe'"));
});

test("安装：macOS 打开已校验 DMG，并返回手动复制说明", async (t) => {
  const dir = tmpDir("inst-mac");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fixture.dmg");
  fs.writeFileSync(file, "fixture");
  const opened = [];
  const result = await installUpdate({ platform: "darwin", file, openPath: async (dmg) => { opened.push(dmg); return ""; } });
  assert.deepEqual(opened, [file]);
  assert.equal(result.action, "manual-dmg");
  assert.equal(result.relaunch, false);
  assert.match(result.message, /拖入/);
  await assert.rejects(installUpdate({ platform: "darwin", file, openPath: async () => "cannot open" }),
    (error) => error.code === "DMG_OPEN_FAILED" && error.fallback === "manual-dmg");
});
