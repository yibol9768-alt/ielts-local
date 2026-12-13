#!/usr/bin/env node
/**
 * C02 真实无头 Chromium（--disable-gpu）端到端验收与截图采集脚本：
 * - 复用独立构建产物 jobs/C02-vocab-commit/dist-web（绝不覆盖共享 dist）
 * - 真实 webapi/server.mjs 回环 + 合成 6 词词书 + 分账号 SQLite
 * - 验证：VocabHome 驾驶舱与保存指示、VocabStudy 快捷键与离线重开恢复、VocabWords 商业级导出（CSV BOM + Markdown）
 * - 输出截图与 JSON 证据到 jobs/C02-vocab-commit/evidence/
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");
const JOB_DIR = join(WORK_ROOT, "jobs/C02-vocab-commit");
const TMP_ROOT = process.env.TMPDIR || join(JOB_DIR, "tmp");
const RUN_DIR = join(TMP_ROOT, `c02-e2e-${Date.now()}-${process.pid}`);
const DIST_DIR = join(JOB_DIR, "dist-web");
const EVIDENCE_DIR = join(JOB_DIR, "evidence");
const HOME_DIR = join(TMP_ROOT, "home-c02");
const CACHE_DIR = join(HOME_DIR, ".cache");

process.env.TMPDIR = TMP_ROOT;
process.env.HOME = HOME_DIR;
process.env.XDG_CACHE_HOME = CACHE_DIR;

for (const d of [TMP_ROOT, RUN_DIR, EVIDENCE_DIR, HOME_DIR, CACHE_DIR]) {
  mkdirSync(d, { recursive: true, mode: 0o700 });
}

if (!existsSync(join(DIST_DIR, "index.html"))) {
  throw new Error(`Missing built dist-web at ${DIST_DIR}. Run vite build --mode web --outDir ${DIST_DIR} first.`);
}

const { buildWebapiSynthVocabPack, SYNTH_BOOK_ID } = await import(resolve(FRONTEND_DIR, "tests/vocab-review/synth-vocab-book.mjs"));
const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));
const { chromium } = await import(resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs"));

async function findFreePort() {
  for (let i = 0; i < 150; i++) {
    const port = 39100 + Math.floor(Math.random() * 800);
    const ok = await new Promise((r) => {
      const s = net.createServer();
      s.once("error", () => r(false));
      s.once("listening", () => s.close(() => r(true)));
      s.listen(port, "127.0.0.1");
    });
    if (ok) return port;
  }
  throw new Error("No free port in 39100-39899");
}

function createLoopbackCert(tlsDir) {
  mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
  const keyPath = join(tlsDir, "key.pem");
  const certPath = join(tlsDir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath, "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"
  ], { stdio: "pipe" });
  return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

async function startHttpsProxy(upstreamPort, tls) {
  const server = https.createServer(tls, (req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const headers = { ...req.headers, host: `127.0.0.1:${server.address().port}` };
      const up = http.request({ host: "127.0.0.1", port: upstreamPort, method: req.method, path: req.url, headers }, (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      });
      up.on("error", () => {
        if (!res.headersSent) { res.writeHead(502); res.end("bad gateway"); }
      });
      if (body.length) up.write(body);
      up.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    port,
    origin: `https://127.0.0.1:${port}`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); })
  };
}

function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/home/liuyibo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

async function apiJson(origin, reqPath, { method = "GET", token, body, headers = {} } = {}) {
  const isWrite = method !== "GET";
  const res = await fetch(`${origin}${reqPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(isWrite && !headers["Idempotency-Key"] ? { "Idempotency-Key": randomUUID() } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

function makeDueCard(id, book, overrides = {}) {
  const past = new Date(Date.now() - 2 * 86400_000).toISOString();
  const due = new Date(Date.now() - 3600_000).toISOString();
  return {
    id, book, s: 3.173, d: 5.0, reps: 1, lapses: 0, state: 2,
    due, last: past, wrong: 0, addedAt: past, learnedAt: past,
    ...overrides
  };
}

function readWebUserDb(stateDir, userId) {
  const file = join(stateDir, "learn", `${String(userId)}.sqlite`);
  if (!existsSync(file)) return { cards: [], logs: [] };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const cards = db.prepare("SELECT id, data FROM vocab_cards ORDER BY id").all().map((r) => ({ id: r.id, card: JSON.parse(r.data) }));
    const logs = db.prepare("SELECT entry_id id, kind, at FROM vocab_log ORDER BY seq").all();
    return { cards, logs };
  } finally {
    db.close();
  }
}

async function waitForFn(fn, timeoutMs = 6000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error("waitForFn timed out");
}

let apiServer = null;
let proxy = null;
let browser = null;

try {
  const { mediaRoot, refs } = await buildWebapiSynthVocabPack(join(RUN_DIR, "pack-build"));
  const apiPort = await findFreePort();
  const tls = createLoopbackCert(join(RUN_DIR, "tls"));
  proxy = await startHttpsProxy(apiPort, tls);

  const stateDir = join(RUN_DIR, "state");
  apiServer = await startWebApi({
    stateDir,
    mediaRoot,
    packs: refs,
    port: apiPort,
    origin: proxy.origin,
    basePath: "/web",
    staticRoot: DIST_DIR
  });
  const apiBase = `http://127.0.0.1:${apiPort}/web/api`;

  const phone = "19900062999";
  const password = "VocabC02User!1";
  const reg = await apiJson(apiBase, "/v1/auth/register", {
    method: "POST",
    headers: { "X-Auth-Mode": "bearer" },
    body: { phone, password, confirmPassword: password, deviceId: "dev-c02-e2e", deviceName: "HeadlessC02" }
  });
  assert.equal(reg.status, 201);
  const userId = reg.data.user.id;
  const token = reg.data.accessToken;

  await apiJson(apiBase, "/local/vocab/kv/settings", {
    method: "PUT", token,
    body: { value: { book: SYNTH_BOOK_ID, newPerDay: 4, reviewCap: 200, accent: "en-GB", autoPlay: false } }
  });
  await apiJson(apiBase, "/local/vocab/cards", {
    method: "PUT", token,
    body: {
      cards: [
        makeDueCard("v46-almond", SYNTH_BOOK_ID, { reps: 1, wrong: 2 }),
        makeDueCard("v46-beacon", SYNTH_BOOK_ID, { reps: 1 }),
        makeDueCard("v46-canyon", SYNTH_BOOK_ID, { reps: 5, s: 30, due: new Date(Date.now() + 10 * 86400_000).toISOString() })
      ]
    }
  });
  await apiJson(apiBase, "/local/vocab/kv/stars", {
    method: "PUT", token,
    body: { value: { "v46-almond": { at: new Date().toISOString(), word: "almond", source: { title: "C18 T1 P1", text: "Almonds grow well in warm climates." } } } }
  });

  const chromiumExecutable = findChromiumExecutable();
  const useNewHeadless = Boolean(chromiumExecutable && chromiumExecutable.endsWith("/chrome"));
  browser = await chromium.launch({
    ...(chromiumExecutable ? { executablePath: chromiumExecutable } : {}),
    headless: true,
    args: [...(useNewHeadless ? ["--headless=new"] : []), "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"]
  });

  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  let blockCommit = false;
  const commitRequests = [];
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (!(url.startsWith(proxy.origin) || url.startsWith("data:") || url.startsWith("blob:"))) {
      return route.abort("blockedbyclient").catch(() => {});
    }
    if (url.includes("/local/vocab/commit")) {
      commitRequests.push({ method: route.request().method(), url });
      if (blockCommit) return route.abort("internetdisconnected").catch(() => {});
    }
    return route.continue().catch(() => {});
  });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("trainer.web.nosw", "1");
      localStorage.setItem("trainer.debug", "1");
    } catch {}
  });

  const page = await context.newPage();
  await page.goto(`${proxy.origin}/web/#/login`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.trainer?.account?.login), { timeout: 10000 });
  const loginRes = await page.evaluate(async ({ p, pw }) => window.trainer.account.login({ phone: p, password: pw }), { p: phone, pw: password });
  assert.equal(loginRes?.ok, true);

  // 1) VocabStudy: 原子提交 + 快捷键提示 + 断网暂存 + 重开自动恢复
  await page.goto(`${proxy.origin}/web/#/vocab/study?mode=review`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("button.opt4", { timeout: 8000 });

  // 正常作答第 1 词 -> 原子提交落盘 -> 顶部出现「已保存」
  const vq1 = await page.evaluate(() => window.__vq?.());
  await page.keyboard.press(String(vq1.ok + 1));
  await page.waitForSelector(".vs-save-ind.saved", { timeout: 5000 });
  await page.screenshot({ path: join(EVIDENCE_DIR, "vocab-study-shortcuts.png") });

  // 等自动切到第 2 词后模拟断网作答 -> 显示「离线暂存」 -> 刷新页面 -> 恢复网络自动重放
  await page.waitForFunction((prevWord) => window.__vq?.()?.kind === "q" && window.__vq?.()?.word !== prevWord && !window.__vq?.()?.answered, vq1.word, { timeout: 4000 });
  blockCommit = true;
  const vq2 = await page.evaluate(() => window.__vq?.());
  await page.keyboard.press(String(vq2.ok + 1));
  await page.waitForSelector(".vs-save-ind.offline", { timeout: 8000 });
  const offlineText = (await page.locator(".vs-save-ind.offline").textContent())?.trim();
  assert.ok(offlineText?.includes("离线暂存"), `expected offline pill, got ${offlineText}`);

  // 恢复网络并导航回 VocabHome，模拟重开刷新 -> 自动重放离线队列 -> SQLite 有 2 条 review
  blockCommit = false;
  await page.goto(`${proxy.origin}/web/#/vocab`, { waitUntil: "domcontentloaded" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForFn(() => readWebUserDb(stateDir, userId).logs.filter((l) => l.kind === "review").length === 2, 8000, 50);
  await page.waitForSelector(".vh-master", { timeout: 8000 });
  await page.waitForSelector(".vh-blitz-btn", { timeout: 8000 });
  const homeMasterText = (await page.locator(".vh-master").textContent())?.trim();
  const blitzVisible = await page.locator(".vh-blitz-btn").isVisible();
  assert.ok(homeMasterText?.includes("已掌握"), `expected mastery block, got ${homeMasterText}`);
  assert.equal(blitzVisible, true);
  await page.screenshot({ path: join(EVIDENCE_DIR, "vocab-home-cockpit.png") });

  // 2) VocabWords: 导出菜单截图 + 真实下载 CSV & Markdown
  await page.goto(`${proxy.origin}/web/#/vocab/words?tab=wrong`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("button.vw-export-btn", { timeout: 8000 });
  await page.locator("button.vw-export-btn").click();
  await page.waitForSelector(".vw-export-menu", { timeout: 4000 });
  await page.screenshot({ path: join(EVIDENCE_DIR, "vocab-words-export.png") });

  const [csvDl] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("button.vw-export-opt").nth(0).click()
  ]);
  const csvPath = await csvDl.path();
  const csvContent = readFileSync(csvPath, "utf8");
  assert.ok(csvContent.startsWith("\uFEFF"), "CSV must start with UTF-8 BOM");
  assert.ok(csvContent.includes("almond"), "CSV must include almond");

  await page.locator("button.vw-export-btn").click();
  const [mdDl] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("button.vw-export-opt").nth(2).click()
  ]);
  const mdPath = await mdDl.path();
  const mdContent = readFileSync(mdPath, "utf8");
  assert.ok(mdContent.includes("# 雅思词汇学习讲义"), "Markdown must include handout title");
  assert.ok(mdContent.includes("almond"), "Markdown must include almond");

  const dbFinal = readWebUserDb(stateDir, userId);
  const summary = {
    ranAt: new Date().toISOString(),
    pass: true,
    atomicCommitRequests: commitRequests.length,
    offlineIndicatorText: offlineText,
    homeMasterText,
    blitzVisible,
    csvFilename: csvDl.suggestedFilename(),
    mdFilename: mdDl.suggestedFilename(),
    finalReviewLogs: dbFinal.logs.filter((l) => l.kind === "review").length,
    screenshots: [
      join(EVIDENCE_DIR, "vocab-home-cockpit.png"),
      join(EVIDENCE_DIR, "vocab-study-shortcuts.png"),
      join(EVIDENCE_DIR, "vocab-words-export.png")
    ]
  };
  writeFileSync(join(EVIDENCE_DIR, "browser-e2e-c02.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log("PASS C02 browser E2E:", JSON.stringify(summary, null, 2));
  await context.close();
} finally {
  try { await browser?.close(); } catch {}
  try { await apiServer?.close(); } catch {}
  try { await proxy?.close(); } catch {}
  try { rmSync(RUN_DIR, { recursive: true, force: true }); } catch {}
}
