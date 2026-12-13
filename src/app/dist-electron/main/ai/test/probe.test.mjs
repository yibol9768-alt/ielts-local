// trainer.ai.probe(accessCode)：用给定访问码试 AI 状态，不读写已保存的访问码，结果里不带码本身。
// 直接跑：node --test localapp/app/dist-electron/main/ai/test/probe.test.mjs （本机假题库，只用 node 内置模块）
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test, { after, before } from "node:test";
import { AiUpstream } from "../upstream.js";
import { probeAi } from "../probe.js";

const GOOD = "probe-good-7c1d";
const SAVED = "saved-code-0a9e";
const seen = [];
let server, base, mode = "ok";
before(async () => {
  server = http.createServer((req, res) => {
    seen.push({ url: req.url, code: req.headers["x-access-code"] });
    if (mode === "hang") return; // 不回应，测超时
    if (req.url !== "/v1/ai/status") { res.writeHead(404); return res.end(); }
    if (req.headers["x-access-code"] !== GOOD) { res.writeHead(403, { "Content-Type": "application/json" }); return res.end('{"error":"forbidden"}'); }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ capabilities: { chat: mode !== "down", transcribe: true, vision: false } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); });

function upstream() {
  const config = Object.freeze({ sourceUrl: base, accessCode: SAVED });
  let reads = 0;
  const u = new AiUpstream(null, () => { reads++; return config; });
  return { u, config, reads: () => reads };
}

test("正确的码：ready，请求里带的是试的码而不是已保存的码", async () => {
  seen.length = 0; mode = "ok";
  const { u, config } = upstream();
  const r = await probeAi({ accessCode: `  ${GOOD} ` }, u);
  assert.deepEqual(r, { ok: true, status: "ready", capabilities: { chat: true, transcribe: true, vision: false } });
  assert.deepEqual(seen, [{ url: "/v1/ai/status", code: GOOD }]);
  assert.equal(config.accessCode, SAVED, "已保存的配置没有被改");
  assert.ok(!JSON.stringify(r).includes(GOOD), "结果里不带访问码");
});

test("码对但 AI 暂时不能用：ok 且 status=unavailable", async () => {
  mode = "down";
  assert.deepEqual(await probeAi({ accessCode: GOOD }, upstream().u), { ok: true, status: "unavailable", capabilities: { chat: false, transcribe: true, vision: false } });
});

test("错误的码：ACCESS_CODE_INVALID，不重试，错误信息不带码", async () => {
  seen.length = 0; mode = "ok";
  const r = await probeAi({ accessCode: "wrong-code-3b" }, upstream().u);
  assert.equal(r.ok, false);
  assert.equal(r.code, "ACCESS_CODE_INVALID");
  assert.equal(r.message, "题库访问码不正确");
  assert.equal(r.error, r.message, "error 与 message 相同（兼容早先按 error 读的调用方）");
  assert.ok(!JSON.stringify(r).includes("wrong-code-3b"));
  assert.equal(seen.length, 1);
});

test("空码、格式不对：不发请求直接报错", async () => {
  seen.length = 0;
  for (const accessCode of [undefined, "", "   ", 42]) assert.equal((await probeAi({ accessCode }, upstream().u)).code, "AI_NEEDS_ACCESS_CODE");
  assert.equal((await probeAi({ accessCode: "a\nb" }, upstream().u)).code, "ACCESS_CODE_INVALID");
  assert.equal((await probeAi({ accessCode: "x".repeat(201) }, upstream().u)).code, "ACCESS_CODE_INVALID");
  assert.equal(seen.length, 0);
});

test("题库不回应：按超时返回 AI_TIMEOUT", async () => {
  mode = "hang";
  const r = await probeAi({ accessCode: GOOD }, upstream().u, 300);
  assert.deepEqual(r, { ok: false, code: "AI_TIMEOUT", message: "连接内置 AI 超时，请稍后重试", error: "连接内置 AI 超时，请稍后重试" });
  mode = "ok";
});

test("不带覆盖码时 status() 仍用已保存的码", async () => {
  seen.length = 0; mode = "ok";
  await assert.rejects(upstream().u.status(), (e) => e.code === "ACCESS_CODE_INVALID");
  assert.equal(seen[0].code, SAVED);
});

test("preload 暴露 trainer.ai.probe，主进程注册了对应 IPC", () => {
  const preload = fs.readFileSync(new URL("../../../preload/index.cjs", import.meta.url), "utf8");
  assert.match(preload, /ai: \{ probe: \(accessCode\) => ipcRenderer\.invoke\("trainer:ai-probe", \{ accessCode \}\) \}/);
  const bridge = fs.readFileSync(new URL("../../trainerBridge.js", import.meta.url), "utf8");
  assert.match(bridge, /ipcMain\.handle\("trainer:ai-probe", \(_e, input\) => probeAi\(input\)\)/);
});
