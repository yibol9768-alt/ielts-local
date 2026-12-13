#!/usr/bin/env node
/**
 * 40-speaking-rollover 真实无头浏览器 E2E 回归脚本（可重复一键运行）
 *
 * 使用：
 * - 真实候选 Vue 网页构建（独立隔离 --outDir，不覆盖共享 dist）
 * - 真实候选 webapi/server.mjs 回环服务 + 自签 HTTPS 代理（可控服务端时钟 serverNowMs）
 * - 38 合成多日口语题包生成器（完全原创合成数据，不接触真实题库）
 * - 真实无头 Chromium（--disable-gpu，禁外网）+ 临时合成账号
 *
 * 用法：
 *   TMPDIR=/data/agent-large/ielts-20261212/t40 \
 *   SPEAKING_ROLLOVER_REBUILD=1 \
 *   SPEAKING_ROLLOVER_EVIDENCE_FILE=/data/agent-large/ielts-20261212/jobs/40-speaking-rollover/evidence/before-e2e.json \
 *   node /data/agent-large/ielts-20261212/candidate/frontend/tests/speaking-rollover/run.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");
const JOB_DIR = resolve(WORK_ROOT, "jobs/40-speaking-rollover");
const TMP_ROOT = process.env.TMPDIR || resolve(WORK_ROOT, "t40");
const RUN_DIR = join(TMP_ROOT, `e2e-${Date.now()}-${process.pid}`);
const DIST_DIR = join(TMP_ROOT, "dist-web-40");
const HOME_DIR = join(TMP_ROOT, "home-40");
const CACHE_DIR = join(HOME_DIR, ".cache");
const EVIDENCE_FILE = process.env.SPEAKING_ROLLOVER_EVIDENCE_FILE || join(JOB_DIR, "evidence/e2e-results.json");

process.env.TMPDIR = TMP_ROOT;
process.env.HOME = HOME_DIR;
process.env.XDG_CACHE_HOME = CACHE_DIR;

for (const d of [TMP_ROOT, RUN_DIR, HOME_DIR, CACHE_DIR, dirname(EVIDENCE_FILE)]) {
  mkdirSync(d, { recursive: true, mode: 0o700 });
}

const { buildSyntheticSpeakingPacks } = await import(resolve(FRONTEND_DIR, "tests/speaking-pack/generate-synthetic-packs.mjs"));
const { ZipWriter } = await import(resolve(CANDIDATE_DIR, "localapp/app/dist-electron/main/pack/zip.js"));
const { splitPacks } = await import(resolve(CANDIDATE_DIR, "webapi/split-pack.mjs"));
const { sha256 } = await import(resolve(CANDIDATE_DIR, "webapi/media.mjs"));
const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));
const { chromium } = await import(resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs"));

const localIso = (day, time = "09:00:00") => new Date(`${day}T${time}`).toISOString();
const localMs = (day, time = "09:00:00") => Date.parse(localIso(day, time));

async function findFreeStagingPort() {
  for (let i = 0; i < 150; i++) {
    const port = 39000 + Math.floor(Math.random() * 999);
    const probe = net.createServer();
    probe.listen(port, "127.0.0.1");
    try {
      await once(probe, "listening");
    } catch (err) {
      if (err && err.code === "EADDRINUSE") continue;
      throw err;
    }
    await new Promise((r) => probe.close(r));
    return port;
  }
  throw new Error("No free staging port in 39000-39999");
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

function ensureWebBuild() {
  const marker = join(DIST_DIR, ".built-40");
  if (existsSync(join(DIST_DIR, "index.html")) && existsSync(marker) && process.env.SPEAKING_ROLLOVER_REBUILD !== "1") {
    return false;
  }
  mkdirSync(DIST_DIR, { recursive: true });
  const res = spawnSync(
    process.execPath,
    [resolve(FRONTEND_DIR, "node_modules/vite/bin/vite.js"), "build", "--mode", "web", "--outDir", DIST_DIR],
    {
      cwd: FRONTEND_DIR,
      env: { ...process.env, VITE_WEB: "1", TMPDIR: TMP_ROOT },
      encoding: "utf8",
      timeout: 120_000
    }
  );
  if (res.status !== 0) {
    throw new Error(`vite web build failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
  writeFileSync(marker, `${new Date().toISOString()}\n`, "utf8");
  return true;
}

async function buildPack(file, packId, name, entries) {
  const writer = new ZipWriter(file);
  await writer.open();
  const files = {};
  for (const [rel, val] of Object.entries(entries)) {
    const bytes = Buffer.from(JSON.stringify(val));
    files[rel] = { size: bytes.length, sha256: sha256(bytes) };
    await writer.add(rel, bytes, { compress: true });
  }
  await writer.add("manifest.json", JSON.stringify({
    format: "ieltspack", schemaVersion: 1, packId, version: "1", name, counts: { units: Object.keys(entries).length }, files
  }));
  await writer.close();
}

async function buildSyntheticSpeakingWebPacks(rootDir) {
  const { part1Topics, part23Topics } = buildSyntheticSpeakingPacks();
  const starterFile = join(rootDir, "starter-mock-1.ieltspack");
  const p1File = join(rootDir, "speaking-part1.ieltspack");
  const p23File = join(rootDir, "speaking-part2-3.ieltspack");

  await buildPack(starterFile, "starter-mock-1", "合成入门模考 · 第 1 套", {
    "content/speaking/set-1.json": {
      part1: [{ topic: "Daily commute", topicZh: "日常通勤", questions: ["How do you usually commute?", "Do you enjoy your daily journey?"] }],
      part2: { topic: "Describe a small park near your home", topicZh: "描述你家附近的小公园", bullets: ["You should say:", "where it is", "how often you go there"], followUp: "Do you prefer visiting parks in the morning?" },
      part3: [{ theme: "Green spaces", themeZh: "城市绿地", questions: ["Why are neighbourhood parks valuable?"] }]
    }
  });
  await buildPack(p1File, "speaking-part1", "合成口语 · Part 1", {
    "content/speaking/topics.json": { topics: part1Topics }
  });
  await buildPack(p23File, "speaking-part2-3", "合成口语 · Part 2-3", {
    "content/speaking/topics.json": { topics: part23Topics }
  });

  const mediaRoot = join(rootDir, "media");
  const refs = await splitPacks([{ file: starterFile }, { file: p1File }, { file: p23File }], mediaRoot);
  return { mediaRoot, refs };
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

function makeVirtualClockInitScript(initialIso) {
  return `(() => {
    const RealDate = window.Date;
    const KEY = "__t40_clock_offset_ms";
    let offsetMs;
    try {
      const saved = sessionStorage.getItem(KEY);
      offsetMs = saved != null && Number.isFinite(Number(saved))
        ? Number(saved)
        : (RealDate.parse(${JSON.stringify(initialIso)}) - RealDate.now());
      sessionStorage.setItem(KEY, String(offsetMs));
    } catch {
      offsetMs = RealDate.parse(${JSON.stringify(initialIso)}) - RealDate.now();
    }
    function FakeDate(...args) {
      if (!(this instanceof FakeDate)) return new RealDate(RealDate.now() + offsetMs).toString();
      if (args.length === 0) return new RealDate(RealDate.now() + offsetMs);
      return new RealDate(...args);
    }
    FakeDate.now = () => RealDate.now() + offsetMs;
    FakeDate.parse = RealDate.parse.bind(RealDate);
    FakeDate.UTC = RealDate.UTC.bind(RealDate);
    FakeDate.prototype = RealDate.prototype;
    Object.setPrototypeOf(FakeDate, RealDate);
    window.Date = FakeDate;
    window.__setVirtualNow = (iso) => {
      offsetMs = RealDate.parse(iso) - RealDate.now();
      try { sessionStorage.setItem(KEY, String(offsetMs)); } catch {}
    };
    window.__getVirtualNowIso = () => new RealDate(RealDate.now() + offsetMs).toISOString();
    let vis = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => vis
    });
    window.__setVisibility = (next) => {
      vis = next;
      document.dispatchEvent(new Event("visibilitychange"));
    };
  })();`;
}

async function apiJson(origin, path, { method = "GET", token, body, headers = {} } = {}) {
  const isWrite = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(isWrite && !headers["Idempotency-Key"] ? { "Idempotency-Key": randomUUID() } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function readTodayUi(page) {
  return page.evaluate(() => {
    const dateBadge = document.querySelector(".date")?.textContent?.trim() || "";
    const heroTitle = document.querySelector(".td-hero h2")?.textContent?.trim() || "";
    const heroSub = document.querySelector(".td-hero .sub")?.textContent?.trim() || "";
    const meta = document.querySelector(".tasks-card .meta")?.textContent?.trim() || "";
    const alertText = document.querySelector('[role="alert"]')?.textContent?.trim() || "";
    const allDone = Boolean(document.querySelector(".all-done"));
    const msgBody = document.querySelector(".msg-body")?.textContent?.trim() || "";
    const speakingTasks = [...document.querySelectorAll(".task.k-speak")].map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
      action: el.querySelector(".t-go")?.textContent?.trim() || ""
    }));
    return { hash: location.hash, dateBadge, heroTitle, heroSub, meta, alertText, allDone, msgBody, speakingTasks };
  });
}

async function waitForUi(page, pred, timeoutMs = 4000, label = "condition") {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await readTodayUi(page);
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, 80));
  }
  const err = new Error(`Timed out waiting for ${label}; last UI=${JSON.stringify(last)}`);
  err.lastUi = last;
  throw err;
}

const results = [];
async function runCase(id, title, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ id, title, pass: true, ms: Date.now() - started, detail });
    console.log(`PASS [${id}] ${title} (${Date.now() - started}ms)`);
  } catch (err) {
    results.push({
      id, title, pass: false, ms: Date.now() - started,
      error: err?.message || String(err),
      lastUi: err?.lastUi || null
    });
    console.error(`FAIL [${id}] ${title}: ${err?.message || err}`);
  }
}

let apiServer = null;
let proxy = null;
let browser = null;

try {
  const rebuilt = ensureWebBuild();
  const { mediaRoot, refs } = await buildSyntheticSpeakingWebPacks(RUN_DIR);
  const apiPort = await findFreeStagingPort();
  const tls = createLoopbackCert(join(RUN_DIR, "tls"));
  proxy = await startHttpsProxy(apiPort, tls);

  let serverOffsetMs = localMs("2026-12-20", "23:52:00") - Date.now();
  const stateDir = join(RUN_DIR, "state");
  apiServer = await startWebApi({
    stateDir,
    mediaRoot,
    packs: refs,
    port: apiPort,
    origin: proxy.origin,
    basePath: "/web",
    staticRoot: DIST_DIR,
    clock: () => Date.now() + serverOffsetMs
  });
  const apiBase = `http://127.0.0.1:${apiPort}/web/api`;

  // 临时合成账号 A：多日口语题库
  const regA = await apiJson(apiBase, "/v1/auth/register", {
    method: "POST",
    headers: { "X-Auth-Mode": "bearer" },
    body: { phone: "19900040001", password: "Rollover40User!", confirmPassword: "Rollover40User!", deviceId: "dev-40-a", deviceName: "HeadlessE2E" }
  });
  assert.equal(regA.status, 201);
  let tokenA = regA.data.accessToken;
  async function freshTokenA() {
    const r = await apiJson(apiBase, "/v1/auth/login", {
      method: "POST",
      headers: { "X-Auth-Mode": "bearer" },
      body: { phone: "19900040001", password: "Rollover40User!", deviceId: "dev-40-a", deviceName: "HeadlessE2E" }
    });
    assert.equal(r.status, 200, `re-login tokenA failed: ${JSON.stringify(r.data)}`);
    tokenA = r.data.accessToken;
    return tokenA;
  }

  const profRes = await apiJson(apiBase, "/v1/coach/profile", {
    method: "PUT",
    token: tokenA,
    body: { targetBand: { overall: 7 }, currentBand: { overall: 6 }, prepWeeks: 2, dailyMinutes: 18, studyDays: [0, 1, 2, 3, 4, 5, 6] }
  });
  assert.equal(profRes.status, 200);
  const planRes = await apiJson(apiBase, "/v1/coach/generate-plan", {
    method: "POST",
    token: tokenA,
    body: { useAi: false }
  });
  assert.equal(planRes.status, 200);

function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/home/liuyibo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

  const chromiumExecutable = findChromiumExecutable();
  const useNewHeadless = Boolean(chromiumExecutable && chromiumExecutable.endsWith("/chrome"));
  browser = await chromium.launch({
    ...(chromiumExecutable ? { executablePath: chromiumExecutable } : {}),
    headless: true,
    args: [
      ...(useNewHeadless ? ["--headless=new"] : []),
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage"
    ]
  });

  async function openLoggedInContext(initialIso, phone, password) {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 }
    });
    // 禁止任何外网请求
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(proxy.origin) || url.startsWith("data:") || url.startsWith("blob:")) {
        return route.continue().catch(() => {});
      }
      return route.abort("blockedbyclient").catch(() => {});
    });
    await context.addInitScript(makeVirtualClockInitScript(initialIso));
    await context.addInitScript(() => {
      try { localStorage.setItem("trainer.web.nosw", "1"); } catch {}
    });
    const page = await context.newPage();
    await page.goto(`${proxy.origin}/web/#/login`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.trainer?.account?.login), { timeout: 8000 });
    const loginRes = await page.evaluate(async ({ p, pw }) => {
      return window.trainer.account.login({ phone: p, password: pw });
    }, { p: phone, pw: password });
    assert.equal(loginRes?.ok, true, `browser login must succeed: ${JSON.stringify(loginRes)}`);
    await page.goto(`${proxy.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
    return { context, page };
  }

  const setBothClocks = async (page, day, time = "09:00:00") => {
    const iso = localIso(day, time);
    serverOffsetMs = Date.parse(iso) - Date.now();
    await page.evaluate((t) => window.__setVirtualNow(t), iso);
  };

  let { context, page } = await openLoggedInContext(localIso("2026-12-20", "23:52:00"), "19900040001", "Rollover40User!");

  // 等待第 1 天页面加载完成
  const d1Today = (await apiJson(apiBase, "/v1/coach/today", { token: tokenA })).data.data;
  const d1Spk = d1Today.tasks.find((t) => t.kind === "speaking");
  assert.ok(d1Spk, "Day 1 must have speaking task");
  const d1TopicId = d1Spk.target.speakingSetId ?? d1Spk.target.speakingTopicId;

  await waitForUi(page, (u) => u.dateBadge.includes("12 月 20 日") && u.speakingTasks.length === 1, 8000, "Day 1 initial render");

  // 用真实 webapi 贴回反馈完成第 1 天口语
  const d1Keys = d1Spk.target.speakingQuestions.map((q) => q.key);
  const fbRes = await apiJson(apiBase, "/local/speaking/feedback", {
    method: "POST",
    token: tokenA,
    body: {
      record: {
        at: localIso("2026-12-20", "23:54:00"),
        part: 0,
        question: d1Spk.titleZh,
        transcript: "",
        band: 6.5,
        source: "chatgpt",
        feedback: "SCORES: FC 6.5 | LR 6.5 | GRA 6.5 | P 6.5 | Overall 6.5",
        scope: { taskId: d1Spk.id, topicId: d1Spk.target.speakingSetId ? undefined : d1Spk.target.speakingTopicId, keys: d1Keys }
      },
      practicedKeys: d1Keys
    }
  });
  assert.equal(fbRes.status, 200);
  await setBothClocks(page, "2026-12-20", "23:55:00");

  // 同日刷新，验证第 1 天已完成且点击去向为 /speaking/review
  await page.reload({ waitUntil: "domcontentloaded" });
  const d1DoneUi = await waitForUi(page, (u) => u.speakingTasks.length === 1 && u.speakingTasks[0].status === "done", 8000, "Day 1 done state");

  await runCase("E2E-1", "第 1 天贴回完成后点击任务进入旧题复盘页，同日不提前推进", async () => {
    assert.equal(d1DoneUi.dateBadge, "12 月 20 日");
    assert.match(d1DoneUi.heroSub, /计划第 1 天/);
    assert.match(d1DoneUi.speakingTasks[0].action, /复盘/);
    await page.locator(".task.k-speak").first().click();
    await page.waitForFunction(() => location.hash.includes("/speaking/review"), { timeout: 5000 });
    const reviewHash = await page.evaluate(() => location.hash);
    assert.match(reviewHash, /\/speaking\/review/);
    assert.match(reviewHash, /day=2026-12-20/);
    // 回到今日页，仍为第 1 天已完成
    await page.goto(`${proxy.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
    const backUi = await waitForUi(page, (u) => u.dateBadge.includes("12 月 20 日") && u.speakingTasks[0]?.status === "done", 6000, "same day return");
    return { reviewHash, backUi };
  });

  await runCase("E2E-2", "手机切后台过午夜（23:55 -> 00:05，会话未过期）仅触发 visibilitychange 唤醒（无 focus / 无刷新），自动切到第 2 天新口语且点击进入新练习", async () => {
    await page.evaluate(() => window.__setVisibility("hidden"));
    await setBothClocks(page, "2026-12-21", "00:05:00");
    await page.evaluate(() => window.__setVisibility("visible"));

    const tok = await freshTokenA();
    const d2Backend = (await apiJson(apiBase, "/v1/coach/today", { token: tok })).data.data;
    const d2Spk = d2Backend.tasks.find((t) => t.kind === "speaking" && !t.target?.reviewRecordId);
    assert.ok(d2Spk);
    const d2TopicId = d2Spk.target.speakingSetId ?? d2Spk.target.speakingTopicId;
    assert.notEqual(d2TopicId, d1TopicId);

    const ui = await waitForUi(
      page,
      (u) =>
        u.dateBadge.includes("12 月 21 日") &&
        u.heroTitle.includes("12 月 21 日") &&
        u.heroSub.includes("距计划结束还有 12 天") &&
        u.heroSub.includes("计划第 2 天") &&
        u.speakingTasks[0]?.status === "todo",
      4500,
      "Day 2 visibilitychange rollover"
    );
    assert.match(ui.speakingTasks[0].action, /开始/);
    assert.ok(!ui.msgBody.includes("今天是计划第 1 天"), `daily message still stuck on Day 1: ${ui.msgBody}`);

    await page.locator(".task.k-speak").first().click();
    await page.waitForFunction(() => location.hash.includes("/speaking/t/") || location.hash.includes("/speaking/practice"), { timeout: 5000 });
    const practiceHash = await page.evaluate(() => location.hash);
    assert.ok(!practiceHash.includes("/speaking/review"), `should open new practice, got ${practiceHash}`);
    assert.ok(practiceHash.includes(encodeURIComponent(d2TopicId)) || practiceHash.includes(d2TopicId), `destination ${practiceHash} should match ${d2TopicId}`);
    return { d1TopicId, d2TopicId, ui, practiceHash };
  });

  await runCase("E2E-3", "标签页保持前台自动跨午夜（第 2 天 23:59:57 -> 第 3 天 00:00:01，无 focus/visibilitychange/reload）", async () => {
    await setBothClocks(page, "2026-12-21", "23:59:57");
    await page.goto(`${proxy.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
    // 若跨 24h 导致会话需刷新，等待或回到今日页（不再连续 goto+reload 截断 refresh token 轮换）
    await waitForUi(page, (u) => u.dateBadge.includes("12 月 21 日") && u.heroTitle.includes("12 月 21 日") && u.speakingTasks.length === 1, 8000, "Day 2 23:59:57 ready");

    // 什么事件都不触发，等待真实时钟自然跨过 00:00:00 进入第 3 天（服务端和浏览器同频推进）
    const ui = await waitForUi(
      page,
      (u) =>
        u.dateBadge.includes("12 月 22 日") &&
        u.heroTitle.includes("12 月 22 日") &&
        u.heroSub.includes("计划第 3 天") &&
        u.speakingTasks[0]?.status === "todo",
      7000,
      "Day 3 foreground midnight rollover"
    );
    const tok = await freshTokenA();
    const d3Backend = (await apiJson(apiBase, "/v1/coach/today", { token: tok })).data.data;
    const d3Spk = d3Backend.tasks.find((t) => t.kind === "speaking");
    assert.equal(d3Backend.date, "2026-12-22");
    return { ui, d3TopicId: d3Spk?.target?.speakingTopicId ?? d3Spk?.target?.speakingSetId };
  });

  await runCase("E2E-4", "次日断网唤醒不误显旧日已完成任务并提示离线告警，联网恢复后自动拉取第 4 天新口语", async () => {
    await setBothClocks(page, "2026-12-22", "20:00:00");
    const tok = await freshTokenA();
    // 先把第 3 天口语做完
    const d3Backend = (await apiJson(apiBase, "/v1/coach/today", { token: tok })).data.data;
    const d3Spk = d3Backend.tasks.find((t) => t.kind === "speaking");
    const d3Keys = d3Spk.target.speakingQuestions.map((q) => q.key);
    await apiJson(apiBase, "/local/speaking/feedback", {
      method: "POST",
      token: tok,
      body: {
        record: {
          at: localIso("2026-12-22", "20:00:00"), part: 0, question: d3Spk.titleZh, transcript: "", band: 7.0,
          source: "chatgpt", feedback: "SCORES: FC 7 | LR 7 | GRA 7 | P 7 | Overall 7",
          scope: { taskId: d3Spk.id, topicId: d3Spk.target.speakingTopicId, keys: d3Keys }
        },
        practicedKeys: d3Keys
      }
    });
    await setBothClocks(page, "2026-12-22", "20:05:00");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForUi(page, (u) => u.dateBadge.includes("12 月 22 日") && u.speakingTasks[0]?.status === "done", 6000, "Day 3 done");

    // 断网拦截 /v1/coach/* 并跨日到第 4 天
    let blockCoach = true;
    await page.route("**/web/api/v1/coach/**", (route) => {
      if (blockCoach) return route.abort("internetdisconnected");
      return route.fallback();
    });
    try {
      await page.evaluate(() => window.__setVisibility("hidden"));
      await setBothClocks(page, "2026-12-23", "09:10:00");
      await page.evaluate(() => window.__setVisibility("visible"));

      const offlineUi = await waitForUi(
        page,
        (u) => u.dateBadge.includes("12 月 23 日") && u.alertText.length > 0 && u.speakingTasks.length === 0 && !u.allDone,
        4500,
        "Day 4 offline stale guard"
      );

      // 恢复网络并触发 online 事件
      blockCoach = false;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      const onlineUi = await waitForUi(
        page,
        (u) => u.dateBadge.includes("12 月 23 日") && u.alertText === "" && u.speakingTasks.length === 1 && u.speakingTasks[0].status === "todo",
        5000,
        "Day 4 online auto-recovery"
      );
      return { offlineUi, onlineUi };
    } finally {
      await page.unroute("**/web/api/v1/coach/**");
    }
  });

  await runCase("E2E-5", "慢的旧日 /v1/coach/today 响应晚于新日响应返回时，绝不把第 5 天页面覆写回第 4 天", async () => {
    await setBothClocks(page, "2026-12-23", "20:00:00");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForUi(page, (u) => u.dateBadge.includes("12 月 23 日") && u.speakingTasks.length === 1, 6000, "Day 4 ready");

    let releaseSlowDay4 = null;
    let holdFirstToday = true;
    await page.route("**/web/api/v1/coach/today", async (route) => {
      if (holdFirstToday) {
        holdFirstToday = false;
        const resp = await route.fetch();
        const body = await resp.body();
        await new Promise((r) => { releaseSlowDay4 = r; });
        return route.fulfill({ status: resp.status(), headers: resp.headers(), body });
      }
      return route.fallback();
    });

    try {
      // 在第 4 天触发一次慢刷新（focus）
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await new Promise((r) => setTimeout(r, 300));

      // 跨到第 5 天并唤醒（focus + visibilitychange），快速拿到第 5 天
      await setBothClocks(page, "2026-12-24", "09:00:00");
      await page.evaluate(() => { window.__setVisibility("visible"); window.dispatchEvent(new Event("focus")); });
      const d5Before = await waitForUi(
        page,
        (u) => u.dateBadge.includes("12 月 24 日") && u.heroSub.includes("计划第 5 天") && u.speakingTasks.length === 1,
        4500,
        "Day 5 fast response"
      );
      const d5Title = d5Before.speakingTasks[0].title;

      // 释放迟到的第 4 天响应
      assert.ok(releaseSlowDay4, "slow Day 4 request should have been captured");
      releaseSlowDay4();
      await new Promise((r) => setTimeout(r, 500));

      const d5After = await readTodayUi(page);
      assert.equal(d5After.dateBadge, "12 月 24 日");
      assert.match(d5After.heroTitle, /12 月 24 日/);
      assert.match(d5After.heroSub, /计划第 5 天/);
      assert.equal(d5After.speakingTasks[0]?.title, d5Title);
      assert.ok(!d5After.msgBody.includes("Handwritten notes"), `Day 5 message must not stay stuck on Day 4 topic: ${d5After.msgBody}`);
      return { d5Before, d5After };
    } finally {
      releaseSlowDay4?.();
      await page.unroute("**/web/api/v1/coach/today");
    }
  });

  await runCase("E2E-6", "跨月跨年（2026-12-31 -> 2027-01-01）唤醒后自动显示 1 月 1 日与对应计划第 13 天新口语", async () => {
    await setBothClocks(page, "2026-12-31", "23:55:00");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForUi(page, (u) => u.dateBadge.includes("12 月 31 日") && u.heroSub.includes("计划第 12 天"), 6000, "Dec 31 render");

    await page.evaluate(() => window.__setVisibility("hidden"));
    await setBothClocks(page, "2027-01-01", "00:05:00");
    await page.evaluate(() => window.__setVisibility("visible"));

    const janUi = await waitForUi(
      page,
      (u) =>
        u.dateBadge.includes("1 月 1 日") &&
        u.heroTitle.includes("1 月 1 日") &&
        u.heroSub.includes("距计划结束还有 1 天") &&
        u.heroSub.includes("计划第 13 天") &&
        u.speakingTasks.length === 1 &&
        u.speakingTasks[0].status === "todo" &&
        !u.msgBody.includes("公共图书馆"),
      4500,
      "Jan 1 cross-year rollover"
    );
    return { janUi };
  });

  await context.close();

  const summary = {
    runAt: new Date().toISOString(),
    rebuilt,
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    results
  };
  writeFileSync(EVIDENCE_FILE, JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.log(`E2E SUMMARY: ${summary.passed}/${summary.total} passed (evidence: ${EVIDENCE_FILE})`);
  if (summary.failed > 0) process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await proxy?.close().catch(() => {});
  await apiServer?.close().catch(() => {});
  rmSync(RUN_DIR, { recursive: true, force: true });
}
