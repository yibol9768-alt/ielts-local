// 用两个本机 HTTP 源测试实际 IPC 下载链路。仅替换 Electron 和题包导入入口。
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// 换源超时调短，测试里模拟“GitHub 连上了但不回应 / 下到一半卡住”。必须在导入 trainerBridge 之前设置。
process.env.TRAINER_PACK_CONNECT_TIMEOUT_MS = "1000";
process.env.TRAINER_PACK_STALL_TIMEOUT_MS = "1000";

const body = Buffer.from("IELTS pack download fixture");
const sha256 = createHash("sha256").update(body).digest("hex");
const accessCode = randomBytes(16).toString("hex");
const resumeAt = 7;
const resumeRange = `bytes=${resumeAt}-`;
const fallbackTo = "，正在改从题库站下载";
const handlers = new Map();
const installed = [];
const installedRegistry = new Map();
const events = new EventEmitter();
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-bank-download-"));
const configFile = path.join(userData, "trainer-bank.json");
const app = Object.assign(new EventEmitter(), { getPath: () => userData, getVersion: () => "0.2.4" });
let checkInstalledPackUpdates;
let upgradeRead;

before(async () => {
  const originalCipher = randomBytes(12);
  const originalConfig = JSON.stringify({ sourceUrl: "http://127.0.0.1", accessCodeCipher: "safeStorage:v1:" + originalCipher.toString("base64") });
  fs.writeFileSync(configFile, originalConfig);
  const encryptedValues = new Map([[originalCipher.toString("hex"), accessCode]]);
  let windowShown = false;
  let keychainDenied = false;
  const electron = {
    app,
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send(channel, job) {
      if (channel === "trainer:bank-bundle-progress") events.emit("bundle", job);
      if (channel !== "trainer:bank-progress") return;
      events.emit("progress", job);
      if (["done", "error"].includes(job.state)) events.emit("finished", job);
    } } }] },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString(value) {
        const cipher = randomBytes(12);
        encryptedValues.set(cipher.toString("hex"), value);
        return cipher;
      },
      decryptString(cipher) {
        // Chromium macOS 在本进程缓存首次钥匙串失败，窗口显示后也不会自动恢复。
        if (!windowShown) keychainDenied = true;
        if (keychainDenied) throw new Error("Keychain authorization denied");
        return encryptedValues.get(cipher.toString("hex"));
      }
    },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} } }
  };
  const mockKey = Symbol.for("trainer-bank-download.test");
  globalThis[mockKey] = {
    electron,
    importPack(file) {
      installed.push(fs.readFileSync(file));
      const [, packId, version] = /^(.+)-(\d+)\.ieltspack\.part$/.exec(path.basename(file));
      installedRegistry.set(packId, { packId, version, dirExists: true });
    },
    getLocalBackend: () => ({ packs: { list: () => [...installedRegistry.values()] } }),
  };
  const electronUrl = new URL("./electron-mock.mjs", import.meta.url).href;
  const backendUrl = new URL("../localBackend.js", import.meta.url).href;
  const sources = new Map([
    [electronUrl, `export const { app, ipcMain, BrowserWindow, safeStorage, session } = globalThis[Symbol.for("trainer-bank-download.test")].electron;`],
    [backendUrl, `export const { importPack: importPackFromMenu, getLocalBackend } = globalThis[Symbol.for("trainer-bank-download.test")];
export function readSpeakingTopics() {}
export function rememberPickedPack() {}`]
  ]);
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "electron") return { url: electronUrl, format: "module", shortCircuit: true };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (sources.has(url)) return { source: sources.get(url), format: "module", shortCircuit: true };
      return nextLoad(url, context);
    }
  });
  try {
    const { registerTrainerBridge, checkInstalledPackUpdates: check } = await import("../trainerBridge.js");
    checkInstalledPackUpdates = check;
    const firstPaint = Promise.withResolvers();
    registerTrainerBridge(undefined, { windowReady: firstPaint.promise });
    const config = ipc("bank-get-config");
    windowShown = true;
    firstPaint.resolve();
    upgradeRead = { config: await config, unchanged: fs.readFileSync(configFile, "utf8") === originalConfig };
  } finally {
    hook.deregister();
    delete globalThis[mockKey];
  }
});

after(() => {
  app.emit("will-quit");
  fs.rmSync(userData, { recursive: true, force: true });
});

function ipc(name, value) { return handlers.get(`trainer:${name}`)(null, value); }

test("覆盖升级等窗口显示后才访问钥匙串，同一份旧密文读得回原访问码", () => {
  assert.equal(upgradeRead.config.accessCode, accessCode);
  assert.ok(upgradeRead.unchanged);
});
function pack(id, extra = {}) { return { id, version: "1", sizeBytes: body.length, sha256, ...extra }; }
function packRoute(p) { return `/v1/packs/${p.id}/${p.version}.ieltspack`; }
function directRoute(p) { return `${packRoute(p)}?direct=1`; } // GitHub 失败后的回退请求
function partFile(p) { return path.join(userData, "downloads", `${p.id}-${p.version}.ieltspack.part`); }
function seed(p, bytes = body.subarray(0, resumeAt)) {
  fs.mkdirSync(path.dirname(partFile(p)), { recursive: true });
  fs.writeFileSync(partFile(p), bytes);
}

async function serve(t, routes) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const code = req.headers["x-access-code"];
    const auth = code === undefined ? "absent" : code === accessCode ? "expected" : "unexpected";
    requests.push({ url: req.url, range: req.headers.range, auth });
    const route = routes[req.url];
    if (route) route(req, res);
    else res.writeHead(404).end();
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

async function serveBank(t, routes) {
  const bank = await serve(t, routes);
  assert.equal((await ipc("bank-set-config", { sourceUrl: bank.url })).ok, true);
  return bank;
}

function full(_req, res) { res.writeHead(200, { "Content-Length": body.length }).end(body); }
function partial(_req, res) {
  res.writeHead(206, { "Content-Range": `bytes ${resumeAt}-${body.length - 1}/${body.length}` })
    .end(body.subarray(resumeAt));
}
function alreadyComplete(_req, res) { res.writeHead(416, { "Content-Range": `bytes */${body.length}` }).end(); }
function redirect(to) { return (_req, res) => res.writeHead(302, { Location: to }).end(); }
function catalog(...packs) { return (_req, res) => res.end(JSON.stringify({ packs })); }

async function download(p) {
  installed.length = 0;
  const progress = [];
  const record = (job) => progress.push(job);
  events.on("progress", record);
  const finished = once(events, "finished", { signal: AbortSignal.timeout(5000) });
  try {
    assert.equal(ipc("bank-download", p).ok, true);
    const [job] = await finished;
    assert.equal(job.id, p.id);
    if (job.state === "done") {
      assert.deepEqual(installed, [body]);
      assert.equal(fs.existsSync(partFile(p)), false);
    } else {
      assert.equal(installed.length, 0);
    }
    return { job, progress };
  } finally {
    events.off("progress", record);
    finished.catch(() => {});
  }
}

test("旧密文不变，updater IPC 仍可用", async () => {
  const raw = JSON.parse(fs.readFileSync(configFile, "utf8"));
  assert.equal("accessCode" in raw, false);
  assert.equal(typeof raw.accessCodeCipher, "string");
  assert.equal((await ipc("bank-get-config")).accessCode, accessCode);
  assert.equal(ipc("update-state").current, "0.2.4");
});

test("未镜像题包通过题库站 200 下载", async (t) => {
  const p = pack("bank-full");
  const bank = await serveBank(t, { [packRoute(p)]: full });
  assert.equal((await download(p)).job.state, "done");
  assert.deepEqual(bank.requests, [{ url: packRoute(p), range: undefined, auth: "expected" }]);
});

test("题库站同源跳转保留访问码，跨端口 302 到镜像 200 后删除访问码", async (t) => {
  const p = pack("redirect-full");
  const mirror = await serve(t, { "/asset": full });
  const bank = await serveBank(t, { [packRoute(p)]: redirect("/release"), "/release": redirect(`${mirror.url}/asset`) });
  assert.equal((await download(p)).job.state, "done");
  assert.deepEqual(bank.requests.map((r) => r.auth), ["expected", "expected"]);
  assert.deepEqual(mirror.requests, [{ url: "/asset", range: undefined, auth: "absent" }]);
});

test("题库站跨端口 302 到镜像 206 时保留 Range", async (t) => {
  const p = pack("redirect-resume");
  seed(p);
  const mirror = await serve(t, { "/asset": partial });
  const bank = await serveBank(t, { [packRoute(p)]: redirect(`${mirror.url}/asset`) });
  assert.equal((await download(p)).job.state, "done");
  assert.deepEqual(bank.requests, [{ url: packRoute(p), range: resumeRange, auth: "expected" }]);
  assert.deepEqual(mirror.requests, [{ url: "/asset", range: resumeRange, auth: "absent" }]);
});

test("目录保留 downloadUrl，恢复暂停任务时优先直连镜像续传", async (t) => {
  const mirror = await serve(t, { "/asset": partial });
  const p = pack("mirror-resume", { downloadUrl: `${mirror.url}/asset` });
  seed(p);
  const bank = await serveBank(t, { "/v1/catalog": catalog(p) });
  const result = await ipc("bank-catalog");
  assert.equal(result.ok, true);
  assert.equal(result.jobs.find((j) => j.id === p.id)?.state, "paused");
  assert.equal(result.packs[0].downloadUrl, p.downloadUrl);
  assert.equal((await download(result.packs[0])).job.state, "done");
  assert.deepEqual(bank.requests.map((r) => r.url), ["/v1/catalog"]);
  assert.deepEqual(mirror.requests, [{ url: "/asset", range: resumeRange, auth: "absent" }]);
});

for (const [status, route] of [[206, partial], [200, full]]) {
  test(`未镜像断点请求返回 ${status} 时仍得到完整题包`, async (t) => {
    const p = pack(`bank-resume-${status}`);
    seed(p);
    const bank = await serveBank(t, { [packRoute(p)]: route });
    assert.equal((await download(p)).job.state, "done");
    assert.deepEqual(bank.requests.map((r) => r.range), [resumeRange]);
  });
}

test("镜像 503 时只回退一次，题库站直连续传断点并发出换源进度消息", async (t) => {
  const mirror = await serve(t, { "/asset": (_req, res) => res.writeHead(503).end() });
  const p = pack("mirror-fallback", { downloadUrl: `${mirror.url}/asset` });
  seed(p);
  const bank = await serveBank(t, { [directRoute(p)]: partial });
  const { job, progress } = await download(p);
  assert.equal(job.state, "done");
  assert.ok(progress.some((j) => j.state === "downloading" && j.message === `GitHub返回 HTTP 503${fallbackTo}`));
  assert.deepEqual(mirror.requests, [{ url: "/asset", range: resumeRange, auth: "absent" }]);
  assert.deepEqual(bank.requests, [{ url: directRoute(p), range: resumeRange, auth: "expected" }]);
});

test("镜像连接断开且题库站也返回 503 时停止重试", async (t) => {
  const mirror = await serve(t, { "/asset": (req) => req.socket.destroy() });
  const p = pack("mirror-network-fallback", { downloadUrl: `${mirror.url}/asset` });
  const bank = await serveBank(t, { [directRoute(p)]: (_req, res) => res.writeHead(503).end() });
  const { job, progress } = await download(p);
  assert.equal(job.status, 503);
  assert.equal(job.code, "ALL_SOURCES_FAILED");
  assert.equal(job.error, "题包下载失败：连不上GitHub；题库站返回 HTTP 503。两个下载源都没能完成，请检查网络后重试");
  assert.ok(progress.some((j) => j.message === `连不上GitHub${fallbackTo}`));
  assert.equal(bank.requests.length, 1);
});

test("镜像 404 也回退到题库站直连", async (t) => {
  const mirror = await serve(t, {});
  const p = pack("mirror-not-found", { downloadUrl: `${mirror.url}/asset` });
  const bank = await serveBank(t, { [directRoute(p)]: full });
  const { job, progress } = await download(p);
  assert.equal(job.state, "done");
  assert.ok(progress.some((j) => j.message === `GitHub返回 HTTP 404${fallbackTo}`));
  assert.deepEqual(bank.requests, [{ url: directRoute(p), range: undefined, auth: "expected" }]);
});

// ---------------------------------------------------------------- GitHub → 题库站回退（0.2.5）
async function closedUrl() {
  const s = http.createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const url = `http://127.0.0.1:${s.address().port}`;
  await new Promise((r) => s.close(r));
  return url;
}
const wrong = Buffer.from(body.map((b) => b ^ 0x5a));

test("GitHub 不可达（连接被拒）→ 回退题库站直连成功，访问码只发题库站", async (t) => {
  const p = pack("gh-refused", { downloadUrl: `${await closedUrl()}/asset` });
  const bank = await serveBank(t, { [directRoute(p)]: full });
  const { job, progress } = await download(p);
  assert.equal(job.state, "done");
  assert.ok(progress.some((j) => j.message === `连不上GitHub${fallbackTo}`));
  assert.deepEqual(bank.requests, [{ url: directRoute(p), range: undefined, auth: "expected" }]);
});

test("GitHub 连接挂住不回应 → 连接超时后回退题库站", async (t) => {
  const mirror = await serve(t, { "/asset": () => {} }); // 收到请求但永远不回
  const p = pack("gh-hang", { downloadUrl: `${mirror.url}/asset` });
  const bank = await serveBank(t, { [directRoute(p)]: full });
  const { job, progress } = await download(p);
  assert.equal(job.state, "done");
  assert.ok(progress.some((j) => j.message === `GitHub连接超时（1 秒没有响应）${fallbackTo}`));
  assert.equal(bank.requests.length, 1);
});

test("GitHub 下到一半停滞 → 停滞超时后题库站从断点续传", async (t) => {
  const mirror = await serve(t, { "/asset": (_req, res) => { res.writeHead(200, { "Content-Length": body.length }); res.write(body.subarray(0, resumeAt)); } });
  const p = pack("gh-stall", { downloadUrl: `${mirror.url}/asset` });
  const bank = await serveBank(t, { [directRoute(p)]: partial });
  const { job, progress } = await download(p);
  assert.equal(job.state, "done");
  assert.ok(progress.some((j) => j.message === `GitHub下载停滞（1 秒没有收到数据）${fallbackTo}`));
  assert.deepEqual(bank.requests, [{ url: directRoute(p), range: resumeRange, auth: "expected" }]);
});

test("GitHub 文件校验不符 → 删除后题库站从头下载", async (t) => {
  const mirror = await serve(t, { "/asset": (_req, res) => res.writeHead(200, { "Content-Length": wrong.length }).end(wrong) });
  const p = pack("gh-bad-sha", { downloadUrl: `${mirror.url}/asset` });
  const bank = await serveBank(t, { [directRoute(p)]: full });
  const { job, progress } = await download(p);
  assert.equal(job.state, "done");
  assert.ok(progress.some((j) => j.state === "verifying"));
  assert.ok(progress.some((j) => j.message === `GitHub下载的文件校验不一致${fallbackTo}`));
  assert.deepEqual(bank.requests, [{ url: directRoute(p), range: undefined, auth: "expected" }]);
});

test("GitHub 留下坏的半截文件 → 题库站续传后校验不符，自动从头重下一次", async (t) => {
  const mirror = await serve(t, { "/asset": (req) => req.socket.destroy() });
  const p = pack("gh-bad-partial", { downloadUrl: `${mirror.url}/asset` });
  seed(p, wrong.subarray(0, resumeAt)); // 之前从 GitHub 下的半截是坏的
  const bank = await serveBank(t, { [directRoute(p)]: (req, res) => (req.headers.range ? partial(req, res) : full(req, res)) });
  const { job } = await download(p);
  assert.equal(job.state, "done");
  assert.deepEqual(bank.requests.map((r) => r.range), [resumeRange, undefined]);
});

test("两边都校验不符 → 中文错误说明两个源的原因，不留断点文件", async (t) => {
  const bad = (_req, res) => res.writeHead(200, { "Content-Length": wrong.length }).end(wrong);
  const mirror = await serve(t, { "/asset": bad });
  const p = pack("both-bad-sha", { downloadUrl: `${mirror.url}/asset` });
  await serveBank(t, { [directRoute(p)]: bad });
  const { job } = await download(p);
  assert.equal(job.state, "error");
  assert.equal(job.code, "ALL_SOURCES_FAILED");
  assert.equal(job.error, "题包下载失败：GitHub下载的文件校验不一致；题库站下载的文件校验不一致。两个下载源都没能完成，请检查网络后重试");
  assert.equal(fs.existsSync(partFile(p)), false);
});

test("GitHub 不可达且题库站也连不上 → 中文错误", async (t) => {
  const p = pack("both-down", { downloadUrl: `${await closedUrl()}/asset` });
  assert.equal((await ipc("bank-set-config", { sourceUrl: await closedUrl() })).ok, true);
  const { job } = await download(p);
  assert.equal(job.code, "ALL_SOURCES_FAILED");
  assert.equal(job.error, "题包下载失败：连不上GitHub；连不上题库站。两个下载源都没能完成，请检查网络后重试");
});

test("在 GitHub 下载中暂停：不回退、不请求题库站", async (t) => {
  const mirror = await serve(t, { "/asset": (_req, res) => { res.writeHead(200, { "Content-Length": body.length }); res.write(body.subarray(0, resumeAt)); } });
  const p = pack("gh-pause", { downloadUrl: `${mirror.url}/asset` });
  const bank = await serveBank(t, { [directRoute(p)]: full });
  const paused = new Promise((resolve) => { const f = (j) => { if (j.id === p.id && j.state === "paused") { events.off("progress", f); resolve(j); } }; events.on("progress", f); });
  assert.equal(ipc("bank-download", p).ok, true);
  await new Promise((r) => setTimeout(r, 200));
  ipc("bank-pause", p.id);
  const job = await paused;
  assert.equal(job.state, "paused");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(bank.requests.length, 0);
  ipc("bank-cancel", p.id);
});

test("416 声明本地已完整后仍须通过 SHA-256 才能安装", async (t) => {
  const complete = pack("range-complete", { sizeBytes: body.length + 1 });
  const corrupted = pack("range-corrupted", { sizeBytes: body.length + 1 });
  seed(complete, body);
  seed(corrupted, Buffer.alloc(body.length));
  const mirror = await serve(t, { "/asset": alreadyComplete });
  const bank = await serveBank(t, {
    [packRoute(complete)]: alreadyComplete,
    [packRoute(corrupted)]: redirect(`${mirror.url}/asset`)
  });
  assert.equal((await download(complete)).job.state, "done");
  assert.equal((await download(corrupted)).job.code, "CHECKSUM_MISMATCH");
  assert.equal(fs.existsSync(partFile(corrupted)), false);
  assert.deepEqual(bank.requests.map((r) => r.range), Array(2).fill(`bytes=${body.length}-`));
  assert.deepEqual(mirror.requests, [{ url: "/asset", range: `bytes=${body.length}-`, auth: "absent" }]);
});

test("206 起点错误时拒绝追加，保留原断点", async (t) => {
  const p = pack("invalid-range");
  seed(p);
  await serveBank(t, { [packRoute(p)]: (_req, res) => {
    res.writeHead(206, { "Content-Range": `bytes 0-${resumeAt - 1}/${body.length}` }).end(body.subarray(0, resumeAt));
  } });
  assert.equal((await download(p)).job.code, "INVALID_RANGE");
  assert.deepEqual(fs.readFileSync(partFile(p)), body.subarray(0, resumeAt));
});

test("第 20 次跳转可以到达题包，第 21 次跳转被拦截", async (t) => {
  const p = pack("limit-success");
  const loop = pack("limit-loop");
  const routes = { [packRoute(p)]: redirect("/hop/1"), [packRoute(loop)]: redirect(packRoute(loop)), "/hop/20": full };
  for (let n = 1; n < 20; n++) routes[`/hop/${n}`] = redirect(`/hop/${n + 1}`);
  const bank = await serveBank(t, routes);
  assert.equal((await download(p)).job.state, "done");
  assert.equal((await download(loop)).job.code, "NETWORK");
  assert.equal(bank.requests.filter((r) => r.url === packRoute(loop)).length, 21);
});

test("目录缺 SHA-256 时，即使有镜像也在 HTTP 下载前拒绝", async (t) => {
  const mirror = await serve(t, { "/asset": full });
  const p = pack("missing-checksum", { sha256: undefined, downloadUrl: `${mirror.url}/asset` });
  const bank = await serveBank(t, { "/v1/catalog": catalog(p) });
  const result = await ipc("bank-catalog");
  assert.equal(result.ok, true);
  assert.equal(ipc("bank-download", result.packs[0]).code, "CHECKSUM_REQUIRED");
  assert.equal(mirror.requests.length, 0);
  assert.deepEqual(bank.requests.map((r) => r.url), ["/v1/catalog"]);
});

function bundleCatalog(packs, groups) {
  const ids = ["starter", "plus", "full"];
  const bundles = ids.map((id, i) => ({ id, includes: ids[i - 1] ?? null, packIds: groups[i] }));
  return (_req, res) => res.end(JSON.stringify({ packs, bundles }));
}

function waitForProgress(event, predicate) {
  return new Promise((resolve, reject) => {
    const record = (status) => {
      if (!predicate(status)) return;
      events.off(event, record);
      clearTimeout(timer);
      resolve(status);
    };
    const timer = setTimeout(() => {
      events.off(event, record);
      reject(new Error(`未收到预期的 ${event} 事件`));
    }, 5000);
    events.on(event, record);
  });
}

test("安装累加档位时跳过本地新版、续传旧包、顺序下载新增包并汇总进度", async (t) => {
  const current = pack("tier-current");
  const outdated = pack("tier-outdated", { version: "2" });
  const missing = pack("tier-missing");
  const higher = pack("tier-higher");
  installedRegistry.set(current.id, { packId: current.id, version: "2", dirExists: true });
  installedRegistry.set(outdated.id, { packId: outdated.id, version: "1", dirExists: true });
  seed(outdated);
  const bank = await serveBank(t, {
    "/v1/catalog": bundleCatalog([current, outdated, missing, higher], [[current.id, outdated.id], [missing.id], [higher.id]]),
    [packRoute(outdated)]: partial,
    [packRoute(missing)]: full,
  });
  const initial = await ipc("bank-bundle-status");
  assert.equal(initial.ok, true);
  assert.deepEqual(initial.bundles[1], {
    id: "plus", state: "paused", installedPacks: 1, totalPacks: 3,
    received: body.length + resumeAt, total: 3 * body.length, speed: 0, error: null,
  });
  const done = waitForProgress("bundle", (status) => status.id === "plus" && status.state === "done");
  const results = await Promise.all([ipc("bank-install-bundle", "plus"), ipc("bank-install-bundle", "plus")]);
  assert.ok(results.every(({ ok }) => ok));
  const completed = await done;
  assert.equal(completed.installedPacks, 3);
  assert.equal(completed.received, completed.total);
  assert.deepEqual(bank.requests.filter(({ url }) => url !== "/v1/catalog").map(({ url, range }) => [url, range]), [
    [packRoute(outdated), resumeRange],
    [packRoute(missing), undefined],
  ]);
  assert.equal((await ipc("bank-install-bundle", "plus")).bundle.state, "done");
  assert.equal((await ipc("bank-bundle-status")).bundles[2].state, "idle");
  assert.equal((await ipc("bank-install-bundle", "other")).code, "INVALID_BUNDLE");
});

test("后台检查只更新确实已装且版本落后的包，旧版目录也支持，失败时保留旧包", async (t) => {
  const update = pack("auto-update", { version: "3" });
  const broken = pack("auto-broken", { version: "2" });
  const missing = pack("auto-missing", { version: "2" });
  const deletedDir = pack("auto-deleted-dir", { version: "2" });
  const newer = pack("auto-newer", { version: "1" });
  for (const [p, version, dirExists] of [[update, "1", true], [broken, "1", true], [deletedDir, "1", false], [newer, "2", true]]) {
    installedRegistry.set(p.id, { packId: p.id, version, dirExists });
  }
  seed(update);
  const bank = await serveBank(t, {
    "/v1/catalog": catalog(update, broken, missing, deletedDir, newer),
    [packRoute(update)]: partial,
    [packRoute(broken)]: (_req, res) => res.writeHead(503).end(),
  });
  const done = waitForProgress("progress", (job) => job.id === update.id && job.state === "done");
  const failed = waitForProgress("progress", (job) => job.id === broken.id && job.state === "error");
  await checkInstalledPackUpdates();
  await done;
  assert.equal((await failed).status, 503);
  assert.equal(installedRegistry.get(update.id).version, "3");
  assert.equal(installedRegistry.get(broken.id).version, "1");
  assert.deepEqual(bank.requests.map(({ url, range }) => [url, range]), [
    ["/v1/catalog", undefined],
    [packRoute(update), resumeRange],
    [packRoute(broken), undefined],
  ]);
});
