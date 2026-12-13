// 界面热更新单元测试：版本比较、签名、下载安装、校验失败、minShell、崩溃/超时回滚、损坏回退。
// 全部用本机临时 HTTP 服务器和临时目录，不访问外网。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { ZipWriter } from "../pack/zip.js";
import {
  UiStore, HotUiUpdater, compareUiVersions, shellSatisfies, signManifest, verifyManifestSignature,
  validateManifest, UI_MANIFEST_KIND
} from "../updater/hotui.js";

const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const PRIV = privateKey.export({ type: "pkcs8", format: "pem" });
const KEYS = { test: publicKey.export({ type: "spki", format: "pem" }) };
const other = crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "hotui-test-")); }

async function makeZip(dir, version, { files = null, extra = {} } = {}) {
  const file = path.join(dir, `ui-${version}.zip`);
  const zw = new ZipWriter(file);
  await zw.open();
  const list = files ?? {
    "index.html": `<!doctype html><title>v${version}</title><div id="app"></div><script src="./assets/app.js"></script>`,
    "assets/app.js": `document.getElementById("app").textContent = "UI ${version}";`,
    ...extra
  };
  for (const [name, body] of Object.entries(list)) await zw.add(name, body);
  await zw.close();
  const buf = fs.readFileSync(file);
  return { file, buf, sha256: crypto.createHash("sha256").update(buf).digest("hex") };
}

function manifestFor(version, zip, { minShell = "0.2.4", key = PRIV, keyId = "test" } = {}) {
  return signManifest({ schema: 1, kind: UI_MANIFEST_KIND, version, file: `ui-${version}.zip`, sha256: zip.sha256, size: zip.buf.length, minShell, publishedAt: "2026-12-07T00:00:00.000Z" }, key, keyId);
}

// 假题库源：/v1/app/ui-manifest.json 与 /v1/app/ui-*.zip；routes 可在用例里改
async function server(routes) {
  const requests = [];
  const s = http.createServer((req, res) => {
    requests.push({ url: req.url, code: req.headers["x-access-code"] ?? null });
    const r = routes[decodeURIComponent(req.url)];
    if (!r) { res.writeHead(404); res.end(); return; }
    if (r.redirect) { res.writeHead(302, { Location: r.redirect }); res.end(); return; }
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    res.end(typeof r === "function" ? r() : r);
  });
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${s.address().port}`, requests, close: () => new Promise((r) => s.close(r)) };
}

function updater(root, base, opts = {}) {
  const store = new UiStore({ root });
  let active = { version: "0.2.4", source: "bundled" };
  const u = new HotUiUpdater({
    store, shellVersion: opts.shellVersion ?? "0.2.4", bundledVersion: "0.2.4",
    getActive: () => active, getBankConfig: () => ({ sourceUrl: base, accessCode: "CODE-1" }),
    publicKeys: KEYS, githubBase: opts.githubBase ?? null, fetchImpl: opts.fetchImpl, timeoutMs: 5000
  });
  return { store, u, setActive: (a) => { active = a; } };
}

test("版本比较：四段号、外壳满足", () => {
  assert.equal(compareUiVersions("0.2.4.1", "0.2.4"), 1);
  assert.equal(compareUiVersions("0.2.4", "0.2.4.0"), 0);
  assert.equal(compareUiVersions("0.2.5", "0.2.4.9"), 1);
  assert.equal(compareUiVersions("0.2.10", "0.2.9.99"), 1);
  assert.ok(shellSatisfies("0.2.4", "0.2.4"));
  assert.ok(shellSatisfies("0.2.4", "0.2.5"));
  assert.ok(!shellSatisfies("0.2.5", "0.2.4"));
  assert.ok(!shellSatisfies("bad", "0.2.4"));
});

test("签名：正确通过；改字段、换钥匙、未知 keyId 都拒绝", async () => {
  const dir = tmp();
  const zip = await makeZip(dir, "0.2.4.1");
  const m = manifestFor("0.2.4.1", zip);
  assert.ok(verifyManifestSignature(m, KEYS));
  assert.ok(!verifyManifestSignature({ ...m, sha256: "0".repeat(64) }, KEYS));
  assert.ok(!verifyManifestSignature({ ...m, minShell: "0.1.0" }, KEYS));
  assert.ok(!verifyManifestSignature(manifestFor("0.2.4.1", zip, { key: other }), KEYS));
  assert.ok(!verifyManifestSignature({ ...m, keyId: "nope" }, KEYS));
  assert.ok(!verifyManifestSignature({ ...m, keyId: "__proto__" }, KEYS));
  assert.throws(() => validateManifest({ ...m, file: "../x.zip" }), /文件名/);
  assert.throws(() => validateManifest({ ...m, size: 999e6 }), /大小/);
});

test("下载：题库源清单 → 下载 → sha256 → 解压 → current 指针；访问码只发题库源", async () => {
  const root = tmp();
  const zip = await makeZip(tmp(), "0.2.4.1");
  const srv = await server({ "/v1/app/ui-manifest.json": JSON.stringify(manifestFor("0.2.4.1", zip)), "/v1/app/ui-0.2.4.1.zip": zip.buf });
  try {
    const { u, store } = updater(root, srv.base);
    const st = await u.check({ force: true });
    assert.equal(st.phase, "ready");
    assert.equal(st.staged, "0.2.4.1");
    assert.equal(st.source, "bank");
    assert.equal(store.read().current, "0.2.4.1");
    assert.ok(store.verifyInstalled("0.2.4.1"));
    assert.equal(fs.readFileSync(path.join(root, "0.2.4.1", "assets/app.js"), "utf8"), 'document.getElementById("app").textContent = "UI 0.2.4.1";');
    assert.ok(srv.requests.every((r) => r.code === "CODE-1"));
    assert.ok(!fs.existsSync(path.join(root, ".download", "ui-0.2.4.1.zip")), "下载的 zip 用完即删");
    // 启动时选中它（试运行）
    const launch = store.resolveLaunch({ bundledIndex: "/app/ui/index.html", bundledVersion: "0.2.4", shellVersion: "0.2.4" });
    assert.equal(launch.source, "hot");
    assert.equal(launch.version, "0.2.4.1");
    assert.equal(launch.trial, true);
    assert.equal(launch.index, path.join(root, "0.2.4.1", "index.html"));
  } finally { await srv.close(); }
});

test("界面忽略项跨进程持久化，只隐藏指定版本的侧栏提示，清除后恢复", async (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { store, u } = updater(root, "http://localhost");
  const events = [];
  u.emit = (state) => events.push(state);
  store.write({ current: "0.2.4.1" });
  assert.equal(u.state().ignoredVersion, null);
  assert.equal(u.state().sidebarVersion, "0.2.4.1");
  assert.equal(u.ignore("0.2.4").code, "UI_VERSION_CHANGED");
  const ignored = u.ignore("0.2.4.1");
  assert.equal(ignored.ok, true);
  assert.equal(ignored.state.staged, "0.2.4.1");
  assert.equal(ignored.state.sidebarVersion, null);
  assert.deepEqual(events.at(-1), ignored.state);

  const reopened = updater(root, "http://localhost").u;
  assert.equal(reopened.state().ignoredVersion, "0.2.4.1");
  assert.equal(reopened.state().sidebarVersion, null);
  assert.equal(reopened.clearIgnored().state.sidebarVersion, "0.2.4.1");

  assert.equal(u.ignore("0.2.4.1").ok, true);
  const zip = await makeZip(root, "0.2.4.2");
  await store.installZip(zip.file, manifestFor("0.2.4.2", zip));
  assert.equal(u.state().sidebarVersion, "0.2.4.2");
  assert.equal(u.ignore("0.2.4.1").code, "UI_VERSION_CHANGED");
  assert.equal(u.state().ignoredVersion, "0.2.4.1");
});

test("GitHub 优先：重定向到 release-assets 的下载；GitHub 失败回退题库源", async () => {
  const root = tmp();
  const zip = await makeZip(tmp(), "0.2.4.2");
  const manifest = JSON.stringify(manifestFor("0.2.4.2", zip));
  const srv = await server({
    "/gh/ui-manifest.json": { redirect: "https://release-assets.githubusercontent.com/m" },
    "/ra/m": manifest,
    "/gh/ui-0.2.4.2.zip": { redirect: "https://release-assets.githubusercontent.com/z" },
    "/ra/z": zip.buf
  });
  // 把 GitHub 的 https 地址映射到本机服务器（白名单仍按原 URL 判断）
  const map = (url) => url.replace("https://github.com/o/r/releases/download/ui-latest/", `${srv.base}/gh/`).replace("https://release-assets.githubusercontent.com/", `${srv.base}/ra/`);
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, code: init.headers["X-Access-Code"] ?? null });
    const res = await fetch(map(url), init);
    if (res.status === 302) return new Response(null, { status: 302, headers: { location: res.headers.get("location") } });
    return res;
  };
  try {
    const { u } = updater(root, "https://bank.example.com", { githubBase: "https://github.com/o/r/releases/download/ui-latest/", fetchImpl });
    const st = await u.check({ force: true });
    assert.equal(st.phase, "ready");
    assert.equal(st.source, "github");
    assert.ok(seen.every((r) => r.code === null), "GitHub 与 CDN 不带访问码");
    assert.ok(seen.some((r) => r.url.startsWith("https://release-assets.githubusercontent.com/")));
  } finally { await srv.close(); }

  // GitHub 404 → 题库源
  const root2 = tmp();
  const zip3 = await makeZip(tmp(), "0.2.4.3");
  const bank = await server({ "/v1/app/ui-manifest.json": JSON.stringify(manifestFor("0.2.4.3", zip3)), "/v1/app/ui-0.2.4.3.zip": zip3.buf });
  try {
    const gh404 = async (url, init) => url.startsWith("https://github.com/") ? new Response("nf", { status: 404 }) : fetch(url, init);
    const { u } = updater(root2, bank.base, { githubBase: "https://github.com/o/r/releases/download/ui-latest/", fetchImpl: gh404 });
    const st = await u.check({ force: true });
    assert.equal(st.phase, "ready");
    assert.equal(st.source, "bank");
    assert.equal(st.staged, "0.2.4.3");
  } finally { await bank.close(); }
});

test("重定向到不在白名单的域名：拒绝", async () => {
  const root = tmp();
  const fetchImpl = async () => new Response(null, { status: 302, headers: { location: "https://evil.example.com/m" } });
  const { u, store } = updater(root, "", { githubBase: "https://github.com/o/r/releases/download/ui-latest/", fetchImpl });
  const st = await u.check({ force: true });
  assert.equal(st.phase, "error");
  assert.equal(store.read().current, null);
});

test("校验失败：zip 被替换 → UI_SHA256_MISMATCH，不安装、不切换", async () => {
  const root = tmp();
  const zip = await makeZip(tmp(), "0.2.4.1");
  const tampered = Buffer.from(zip.buf); tampered[tampered.length - 30] ^= 0xff;
  const srv = await server({ "/v1/app/ui-manifest.json": JSON.stringify(manifestFor("0.2.4.1", zip)), "/v1/app/ui-0.2.4.1.zip": tampered });
  try {
    const { u, store } = updater(root, srv.base);
    const st = await u.check({ force: true });
    assert.equal(st.phase, "error");
    assert.equal(st.error.code, "UI_SHA256_MISMATCH");
    assert.equal(store.read().current, null);
    assert.ok(!fs.existsSync(path.join(root, "0.2.4.1")));
    assert.ok(!fs.existsSync(path.join(root, ".download", "ui-0.2.4.1.zip")));
  } finally { await srv.close(); }
});

test("签名不对：不下载 zip", async () => {
  const root = tmp();
  const zip = await makeZip(tmp(), "0.2.4.1");
  const srv = await server({ "/v1/app/ui-manifest.json": JSON.stringify(manifestFor("0.2.4.1", zip, { key: other })), "/v1/app/ui-0.2.4.1.zip": zip.buf });
  try {
    const { u, store } = updater(root, srv.base);
    const st = await u.check({ force: true });
    assert.equal(st.error.code, "UI_SIGNATURE_INVALID");
    assert.ok(!srv.requests.some((r) => r.url.endsWith(".zip")));
    assert.equal(store.read().current, null);
  } finally { await srv.close(); }
});

test("minShell 高于当前外壳：needs-shell，不下载", async () => {
  const root = tmp();
  const zip = await makeZip(tmp(), "0.2.5.1");
  const srv = await server({ "/v1/app/ui-manifest.json": JSON.stringify(manifestFor("0.2.5.1", zip, { minShell: "0.2.5" })), "/v1/app/ui-0.2.5.1.zip": zip.buf });
  try {
    const { u, store } = updater(root, srv.base, { shellVersion: "0.2.4" });
    const st = await u.check({ force: true });
    assert.equal(st.phase, "needs-shell");
    assert.equal(st.latest.minShell, "0.2.5");
    assert.ok(!srv.requests.some((r) => r.url.endsWith(".zip")));
    assert.equal(store.read().current, null);
  } finally { await srv.close(); }
});

test("包里带保留文件名 .ui-meta.json：拒绝安装", async () => {
  const root = tmp();
  const zip = await makeZip(tmp(), "0.2.4.1", { extra: { ".ui-meta.json": "{}" } });
  const srv = await server({ "/v1/app/ui-manifest.json": JSON.stringify(manifestFor("0.2.4.1", zip)), "/v1/app/ui-0.2.4.1.zip": zip.buf });
  try {
    const { u, store } = updater(root, srv.base);
    const st = await u.check({ force: true });
    assert.equal(st.error.code, "UI_PACKAGE_INVALID");
    assert.equal(store.read().current, null);
  } finally { await srv.close(); }
});

async function installVersions(root, versions) {
  const store = new UiStore({ root });
  let active = null;
  for (const v of versions) {
    const zip = await makeZip(tmp(), v);
    await store.installZip(zip.file, manifestFor(v, zip), { activeVersion: active });
    active = v;
  }
  return store;
}
const LAUNCH = { bundledIndex: "/app/ui/index.html", bundledVersion: "0.2.4", shellVersion: "0.2.4" };

test("崩溃回滚：试运行中崩溃 → 记坏版本、回退上一版；坏版本不再安装", async () => {
  const root = tmp();
  const store = await installVersions(root, ["0.2.4.1"]);
  let l = store.resolveLaunch(LAUNCH);
  assert.equal(l.version, "0.2.4.1"); assert.equal(l.trial, true);
  store.markReady("0.2.4.1");
  assert.equal(store.resolveLaunch(LAUNCH).trial, false, "确认过的版本不再试运行");

  const zip2 = await makeZip(tmp(), "0.2.4.2");
  await store.installZip(zip2.file, manifestFor("0.2.4.2", zip2), { activeVersion: "0.2.4.1" });
  assert.deepEqual([store.read().current, store.read().previous], ["0.2.4.2", "0.2.4.1"]);
  l = store.resolveLaunch(LAUNCH);
  assert.equal(l.version, "0.2.4.2"); assert.equal(l.trial, true);
  // 看门狗：渲染进程崩溃
  store.markFailed("0.2.4.2", "渲染进程崩溃（crashed）");
  assert.ok(store.isBad("0.2.4.2"));
  l = store.resolveLaunch(LAUNCH);
  assert.equal(l.version, "0.2.4.1");
  assert.equal(l.source, "hot");
  assert.equal(l.trial, false);

  // 同一个坏版本再出现在清单里：不装
  const srv = await server({ "/v1/app/ui-manifest.json": JSON.stringify(manifestFor("0.2.4.2", zip2)), "/v1/app/ui-0.2.4.2.zip": zip2.buf });
  try {
    const u = new HotUiUpdater({ store, shellVersion: "0.2.4", bundledVersion: "0.2.4", getActive: () => ({ version: "0.2.4.1", source: "hot" }), getBankConfig: () => ({ sourceUrl: srv.base }), publicKeys: KEYS, githubBase: null });
    const st = await u.check({ force: true });
    assert.equal(st.phase, "latest");
    assert.ok(!srv.requests.some((r) => r.url.endsWith(".zip")));
    assert.deepEqual(st.bad, ["0.2.4.2"]);
  } finally { await srv.close(); }
});

test("首屏超时：上次启动没报告就绪 → 这次启动自动回退（无上一版时回退内置）", async () => {
  const root = tmp();
  const store = await installVersions(root, ["0.2.4.1"]);
  const first = store.resolveLaunch(LAUNCH);
  assert.equal(first.trial, true);
  // 模拟：没有 markReady 就退出/卡死，下次启动
  const second = store.resolveLaunch(LAUNCH);
  assert.equal(second.source, "bundled");
  assert.equal(second.index, "/app/ui/index.html");
  assert.equal(second.rolledBack.version, "0.2.4.1");
  assert.ok(store.isBad("0.2.4.1"));
  assert.equal(store.read().current, null);
});

test("文件损坏：回退内置并记坏；全量更新后内置更新则不再用旧热更新", async () => {
  const root = tmp();
  const store = await installVersions(root, ["0.2.4.1"]);
  fs.writeFileSync(path.join(root, "0.2.4.1", "assets/app.js"), "throw new Error('x')");
  const l = store.resolveLaunch(LAUNCH);
  assert.equal(l.source, "bundled");
  assert.ok(store.isBad("0.2.4.1"));

  const root2 = tmp();
  const store2 = await installVersions(root2, ["0.2.4.1"]);
  store2.markReady("0.2.4.1");
  const after = store2.resolveLaunch({ ...LAUNCH, bundledVersion: "0.2.5", shellVersion: "0.2.5" });
  assert.equal(after.source, "bundled");
  assert.ok(!store2.isBad("0.2.4.1"), "被全量更新超过不算坏版本");
  // 外壳降级到 minShell 以下：不用
  const store3 = await installVersions(tmp(), ["0.2.4.1"]);
  assert.equal(store3.resolveLaunch({ ...LAUNCH, bundledVersion: "0.2.3", shellVersion: "0.2.3" }).source, "bundled");
});

test("state.json 损坏或缺失：使用内置界面，不抛异常；只保留两个版本目录", async () => {
  const root = tmp();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "state.json"), "{not json");
  const store = new UiStore({ root });
  assert.equal(store.resolveLaunch(LAUNCH).source, "bundled");
  const s2 = await installVersions(tmp(), ["0.2.4.1", "0.2.4.2", "0.2.4.3"]);
  const dirs = fs.readdirSync(s2.root).filter((n) => /^\d/.test(n)).sort();
  assert.deepEqual(dirs, ["0.2.4.2", "0.2.4.3"]);
});

test("已是最新：清单版本不比当前新时 phase=latest，不下载", async () => {
  const root = tmp();
  const zip = await makeZip(tmp(), "0.2.4");
  const m = signManifest({ schema: 1, kind: UI_MANIFEST_KIND, version: "0.2.4", file: "ui-0.2.4.zip", sha256: zip.sha256, size: zip.buf.length, minShell: "0.2.4" }, PRIV, "test");
  const srv = await server({ "/v1/app/ui-manifest.json": JSON.stringify(m), "/v1/app/ui-0.2.4.zip": zip.buf });
  try {
    const { u } = updater(root, srv.base);
    const st = await u.check({ force: true });
    assert.equal(st.phase, "latest");
    assert.ok(!srv.requests.some((r) => r.url.endsWith(".zip")));
  } finally { await srv.close(); }
});

test("自动检查：关闭时不联网；6 小时内不重复", async () => {
  const root = tmp();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response("nf", { status: 404 }); };
  const store = new UiStore({ root });
  const u = new HotUiUpdater({ store, shellVersion: "0.2.4", bundledVersion: "0.2.4", getBankConfig: () => ({ sourceUrl: "http://127.0.0.1:9" }), publicKeys: KEYS, githubBase: null, fetchImpl, isEnabled: () => false });
  assert.equal((await u.check()).phase, "disabled");
  assert.equal(calls, 0);
  u.isEnabled = () => true;
  await u.check();
  assert.equal(calls, 1);
  await u.check();
  assert.equal(calls, 1, "6 小时内第二次自动检查不联网");
  await u.check({ force: true });
  assert.equal(calls, 2);
});
