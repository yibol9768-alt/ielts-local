// 本地练习服务端口：首选端口被占用（上次没退干净的残留进程等）时自动换空闲端口，并把实际端口交给页面。
// 直接跑：node --test localapp/app/dist-electron/main/test/localport.test.mjs （只用 node 内置模块）
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import test, { after } from "node:test";
import { DEFAULT_LOCAL_PORT, listenWithFallback, portFromArgv, PORT_ARG, preferredLocalPort } from "../localPort.js";
import { checkLocalRequest, localAccessHeaders, registerRendererAccess, setLocalPort } from "../localAccess.js";

const HOST = "127.0.0.1";
const close = (s) => new Promise((r) => s.close(() => r()));
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, HOST, r)); const p = s.address().port; await close(s); return p; }
function get(port) {
  return new Promise((resolve, reject) => http.get({ host: HOST, port, path: "/" }, (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => resolve(b)); }).on("error", reject));
}

test("首选端口：默认 28080，XXGG_LOCAL_PORT 合法时用它", () => {
  assert.equal(DEFAULT_LOCAL_PORT, 28080);
  assert.equal(preferredLocalPort({}), 28080);
  assert.equal(preferredLocalPort({ XXGG_LOCAL_PORT: "31000" }), 31000);
  for (const bad of ["", "abc", "0", "70000", "-1", "1.5"]) assert.equal(preferredLocalPort({ XXGG_LOCAL_PORT: bad }), 28080, bad);
});

test("端口空闲：就用首选端口", async () => {
  const port = await freePort();
  const server = http.createServer((_, res) => res.end("ok"));
  const logs = [];
  assert.equal(await listenWithFallback(server, HOST, port, { log: (m) => logs.push(m) }), port);
  assert.equal(await get(port), "ok");
  assert.deepEqual(logs, []);
  await close(server);
});

test("端口被占用（模拟残留进程）：自动换成空闲端口，服务可用，并记一条日志", async () => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, HOST, r));
  const busy = blocker.address().port;
  const server = http.createServer((_, res) => res.end("fresh"));
  const base = { error: server.listenerCount("error"), listening: server.listenerCount("listening") };
  const logs = [];
  const port = await listenWithFallback(server, HOST, busy, { log: (m) => logs.push(m) });
  after(() => Promise.all([close(server), close(blocker)]));
  assert.notEqual(port, busy);
  assert.equal(server.address().port, port);
  assert.equal(await get(port), "fresh");
  assert.match(logs.join("\n"), new RegExp(`port ${busy} unavailable \\(EADDRINUSE\\)`));
  // 失败那次挂上的监听都已摘掉，不会在之后的错误上重复触发
  assert.equal(server.listenerCount("error"), base.error);
  assert.equal(server.listenerCount("listening"), base.listening);
});

test("不是端口占用的错误照常抛出（不会静默换端口）", async () => {
  // 假服务器：listen 时报 EMFILE（文件句柄用完），应原样抛出，不再试别的端口
  const calls = [];
  const server = new EventEmitter();
  server.listen = (p) => { calls.push(p); queueMicrotask(() => server.emit("error", Object.assign(new Error("too many files"), { code: "EMFILE" }))); };
  await assert.rejects(listenWithFallback(server, HOST, 28080), (e) => e.code === "EMFILE");
  assert.deepEqual(calls, [28080]);
});

test("实际端口经命令行参数交给 preload，两边的格式一致", () => {
  assert.equal(portFromArgv(["electron", ".", `${PORT_ARG}41234`]), 41234);
  assert.equal(portFromArgv(["electron", "."]), null);
  assert.equal(portFromArgv([`${PORT_ARG}abc`]), null);
  const preload = fs.readFileSync(new URL("../../preload/index.cjs", import.meta.url), "utf8");
  const m = /\/\^--xxgg-local-port=\(\\d\{1,5\}\)\$\//.exec(preload);
  assert.ok(m, "preload 要按 --xxgg-local-port= 解析实际端口");
  assert.equal(PORT_ARG, "--xxgg-local-port=");
  for (const entry of ["../release.js", "../index.js"]) {
    const src = fs.readFileSync(new URL(entry, import.meta.url), "utf8");
    assert.match(src, /additionalArguments: \[`\$\{(?:PORT_ARG|localappPortArg)\}\$\{(?:LOCAL_PORT|localappPort|backendPort)\}`\]/, `${entry} 建窗口时要把实际端口传给 preload`);
  }
});

test("页面授权先按首选端口注册，换端口后按实际端口重挂，Host 校验也跟着变", () => {
  const filters = [];
  const session = { webRequest: { onBeforeSendHeaders: (f, fn) => filters.push({ urls: f.urls, fn }) } };
  registerRendererAccess(session, "http://127.0.0.1:28080", ["file:///app/ui/index.html"]);
  assert.deepEqual(filters.at(-1).urls, ["http://127.0.0.1:28080/*"]);
  setLocalPort(41234);
  assert.deepEqual(filters.at(-1).urls, ["http://127.0.0.1:41234/*"]);
  // 新过滤器照样只给本应用页面加令牌
  let out; filters.at(-1).fn({ requestHeaders: {}, webContents: { getURL: () => "file:///app/ui/index.html" } }, (r) => (out = r.requestHeaders));
  assert.deepEqual(Object.values(out), Object.values(localAccessHeaders()));
  const req = (host) => ({ method: "GET", headers: { host, ...Object.fromEntries(Object.entries(localAccessHeaders()).map(([k, v]) => [k.toLowerCase(), v])) } });
  assert.equal(checkLocalRequest(req("127.0.0.1:41234")).ok, true);
  assert.equal(checkLocalRequest(req("127.0.0.1:28080")).ok, false);
  // 之后热更新界面再注册页面时沿用实际端口，不会退回 28080
  registerRendererAccess(session, "http://127.0.0.1:28080", ["file:///app/ui2/index.html"]);
  assert.deepEqual(filters.at(-1).urls, ["http://127.0.0.1:41234/*"]);
});
