import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-bank-test-"));
const handlers = new Map();
const installed = new Map();
const events = new EventEmitter();
const progress = [];
const requests = [];
const app = Object.assign(new EventEmitter(), { getPath: () => profile });
const fixtureCode = "local-test-only";
const payload = Buffer.from("fixture: the complete pack");
const servers = [];
let packs = [];
let bank, mirror, assets;

async function serve(name) {
  const routes = new Map();
  const server = http.createServer((req, res) => {
    requests.push({ source: name, url: req.url, range: req.headers.range, hasAccessCode: req.headers["x-access-code"] != null });
    const route = routes.get(req.url);
    if (route) route(req, res);
    else res.writeHead(404).end();
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { routes, origin: `http://127.0.0.1:${server.address().port}` };
}

before(async () => {
  [bank, mirror, assets] = await Promise.all([serve("bank"), serve("mirror"), serve("assets")]);
  bank.routes.set("/v1/catalog", (_req, res) => res.writeHead(200).end(JSON.stringify({ packs })));
  globalThis.trainerBankTest = {
    electron: {
      app,
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
      BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send(channel, job) {
        if (channel !== "trainer:bank-progress") return;
        progress.push(job);
        if (["done", "error", "paused"].includes(job.state)) events.emit(job.id, job);
      } } }] },
      session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} } }
    },
    install: (file) => installed.set(path.basename(file), fs.readFileSync(file))
  };
  const stubs = new Map([
    ["electron", { url: new URL("./test-electron.cjs", import.meta.url).href, format: "commonjs", source: "module.exports = globalThis.trainerBankTest.electron;" }],
    ["./localBackend.js", { url: new URL("./test-local-backend.mjs", import.meta.url).href, format: "module", source: `
      export const getLocalBackend = () => null;
      export const importPackFromMenu = (file) => globalThis.trainerBankTest.install(file);
      export const readSpeakingTopics = () => [];
      export const rememberPickedPack = () => {};
    ` }]
  ]);
  const sources = new Map([...stubs.values()].map((stub) => [stub.url, stub]));
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      return stubs.has(specifier) ? { url: stubs.get(specifier).url, shortCircuit: true } : nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const stub = sources.get(url);
      return stub ? { format: stub.format, source: stub.source, shortCircuit: true } : nextLoad(url, context);
    }
  });
  try {
    const { registerTrainerBridge } = await import("../src/app/dist-electron/main/trainerBridge.js");
    registerTrainerBridge();
  } finally {
    hooks.deregister();
  }
  ipc("set-config", { sourceUrl: bank.origin, accessCode: fixtureCode });
});

after(async () => {
  app.emit("will-quit");
  await Promise.all(servers.map((server) => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  })));
  delete globalThis.trainerBankTest;
  fs.rmSync(profile, { recursive: true, force: true });
});

function ipc(channel, value) { return handlers.get(`trainer:bank-${channel}`)(null, value); }
function packFixture(id, { direct = true, sizeBytes = payload.length, partial } = {}) {
  const legacyPath = `/v1/packs/${id}/1.ieltspack`;
  const releasePath = `/releases/download/packs-test/${id}-1.ieltspack`;
  const assetPath = `/assets/${id}-1.ieltspack`;
  const file = `${id}-1.ieltspack.part`;
  const pack = { id, version: "1", name: id, sizeBytes, sha256: createHash("sha256").update(payload).digest("hex") };
  if (direct) pack.downloadUrl = mirror.origin + releasePath;
  if (partial) {
    fs.mkdirSync(path.join(profile, "downloads"), { recursive: true });
    fs.writeFileSync(path.join(profile, "downloads", file), payload.subarray(0, partial));
  }
  packs = [pack];
  requests.length = 0;
  progress.length = 0;
  return { pack, legacyPath, releasePath, assetPath, file };
}

async function download(fixture) {
  const catalog = await ipc("catalog");
  assert.equal(catalog.ok, true);
  assert.deepEqual(catalog.packs, [fixture.pack]);
  const finished = once(events, fixture.pack.id, { signal: AbortSignal.timeout(4000) });
  assert.equal(ipc("download", catalog.packs[0]).ok, true);
  const [result] = await finished;
  if (result.state === "done") {
    assert.deepEqual(installed.get(fixture.file), payload);
    assert.equal(fs.existsSync(path.join(profile, "downloads", fixture.file)), false);
  }
  return result;
}

function packRequests() { return requests.filter(({ url }) => url !== "/v1/catalog"); }
function expectRequest(source, url, range, hasAccessCode = false) { return { source, url, range, hasAccessCode }; }
function fullPack(_req, res) { res.writeHead(200, { "Content-Length": payload.length }).end(payload); }
function resumePack(offset) {
  return (_req, res) => res.writeHead(206, {
    "Content-Range": `bytes ${offset}-${payload.length - 1}/${payload.length}`,
    "Content-Length": payload.length - offset
  }).end(payload.subarray(offset));
}

test("catalog downloadUrl sends pack bytes directly through the GitHub mirror", async () => {
  const fixture = packFixture("direct");
  mirror.routes.set(fixture.releasePath, fullPack);
  assert.equal((await download(fixture)).state, "done");
  assert.deepEqual(packRequests(), [expectRequest("mirror", fixture.releasePath)]);
});

test("a catalog entry without downloadUrl still uses the authenticated bank endpoint", async () => {
  const fixture = packFixture("legacy", { direct: false });
  bank.routes.set(fixture.legacyPath, fullPack);
  assert.equal((await download(fixture)).state, "done");
  assert.deepEqual(packRequests(), [expectRequest("bank", fixture.legacyPath, undefined, true)]);
});

test("Range survives the mirror's cross-origin redirect and 206 appends to the partial file", async () => {
  const fixture = packFixture("resume", { partial: 8 });
  mirror.routes.set(fixture.releasePath, (_req, res) => res.writeHead(302, { Location: assets.origin + fixture.assetPath }).end());
  assets.routes.set(fixture.assetPath, resumePack(8));
  assert.equal((await download(fixture)).state, "done");
  assert.deepEqual(packRequests(), [expectRequest("mirror", fixture.releasePath, "bytes=8-"), expectRequest("assets", fixture.assetPath, "bytes=8-")]);
});

test("a matching 416 verifies the complete partial file", async () => {
  const fixture = packFixture("complete", { sizeBytes: payload.length + 1, partial: payload.length });
  mirror.routes.set(fixture.releasePath, (_req, res) => res.writeHead(416, { "Content-Range": `bytes */${payload.length}` }).end());
  const result = await download(fixture);
  assert.equal(result.state, "done");
  assert.equal(result.total, payload.length);
  assert.deepEqual(packRequests(), [expectRequest("mirror", fixture.releasePath, `bytes=${payload.length}-`)]);
});

test("a nonmatching 416 keeps the partial file and reports an error", async () => {
  const fixture = packFixture("range-error", { partial: 8 });
  mirror.routes.set(fixture.releasePath, (_req, res) => res.writeHead(416, { "Content-Range": "bytes */4" }).end());
  const result = await download(fixture);
  assert.equal(result.state, "error");
  assert.equal(result.status, 416);
  assert.deepEqual(fs.readFileSync(path.join(profile, "downloads", fixture.file)), payload.subarray(0, 8));
  assert.deepEqual(packRequests(), [expectRequest("mirror", fixture.releasePath, "bytes=8-")]);
});

test("a mirror 503 retries once on the bank and reports fallback progress", async () => {
  const fixture = packFixture("http-fallback", { partial: 8 });
  mirror.routes.set(fixture.releasePath, (_req, res) => res.writeHead(503).end());
  bank.routes.set(fixture.legacyPath, resumePack(8));
  assert.equal((await download(fixture)).state, "done");
  assert.deepEqual(packRequests(), [expectRequest("mirror", fixture.releasePath, "bytes=8-"), expectRequest("bank", fixture.legacyPath, "bytes=8-", true)]);
  assert.ok(progress.some((job) => job.state === "downloading" && job.received === 8 && /备用源/.test(job.message)));
});

test("a mirror connection failure falls back and a second failure ends the job", async () => {
  const fixture = packFixture("connection-fallback");
  mirror.routes.set(fixture.releasePath, (req) => req.socket.destroy());
  bank.routes.set(fixture.legacyPath, (_req, res) => res.writeHead(502).end());
  const result = await download(fixture);
  assert.equal(result.state, "error");
  assert.equal(result.status, 502);
  assert.equal(packRequests()[0]?.source, "mirror");
  assert.deepEqual(packRequests().filter(({ source }) => source === "bank"), [expectRequest("bank", fixture.legacyPath, undefined, true)]);
  assert.ok(progress.some((job) => /备用源/.test(job.message)));
});

test("a dropped mirror response resumes from the bytes already written to disk", async () => {
  const fixture = packFixture("stream-fallback");
  const partialFile = path.join(profile, "downloads", fixture.file);
  mirror.routes.set(fixture.releasePath, (_req, res) => {
    res.writeHead(200, { "Content-Length": payload.length }).write(payload.subarray(0, 8));
    const timer = setInterval(() => {
      if (fs.statSync(partialFile, { throwIfNoEntry: false })?.size === 8) res.destroy();
    }, 5);
    res.once("close", () => clearInterval(timer));
  });
  bank.routes.set(fixture.legacyPath, resumePack(8));
  assert.equal((await download(fixture)).state, "done");
  assert.deepEqual(packRequests(), [expectRequest("mirror", fixture.releasePath), expectRequest("bank", fixture.legacyPath, "bytes=8-", true)]);
});

test("an authenticated bank redirect keeps Range and drops the access code on the asset host", async () => {
  const fixture = packFixture("legacy-redirect", { direct: false, partial: 8 });
  bank.routes.set(fixture.legacyPath, (_req, res) => res.writeHead(302, { Location: assets.origin + fixture.assetPath }).end());
  assets.routes.set(fixture.assetPath, resumePack(8));
  assert.equal((await download(fixture)).state, "done");
  assert.deepEqual(packRequests(), [expectRequest("bank", fixture.legacyPath, "bytes=8-", true), expectRequest("assets", fixture.assetPath, "bytes=8-")]);
});

test("a mirror 404 fails without retrying on the bank", async () => {
  const fixture = packFixture("missing");
  const result = await download(fixture);
  assert.equal(result.state, "error");
  assert.equal(result.status, 404);
  assert.deepEqual(packRequests(), [expectRequest("mirror", fixture.releasePath)]);
});
