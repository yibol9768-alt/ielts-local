#!/usr/bin/env node
/**
 * 43-plan-rollover 真实无头 Chromium 窄屏（390x844）回环 E2E 回归脚本（可重复一键运行）
 *
 * 使用：
 * - 真实候选 Vue 网页构建（独立隔离 --outDir 在 TMPDIR/dist-web-43，不覆盖共享 dist）
 * - 真实候选 webapi/server.mjs 回环服务 + 自签 HTTPS 代理（可控服务端时钟 serverOffsetMs）
 * - 38 合成多日口语题包生成器（完全原创合成数据）
 * - 真实无头 Chromium（--disable-gpu，禁外网）+ 临时合成账号
 *
 * 用法：
 *   TMPDIR=/data/agent-large/ielts-20261212/t43 \
 *   PLAN_ROLLOVER_REBUILD=1 \
 *   PLAN_ROLLOVER_EVIDENCE_FILE=/data/agent-large/ielts-20261212/jobs/43-plan-rollover/evidence/before-e2e.json \
 *   node /data/agent-large/ielts-20261212/candidate/frontend/tests/plan-rollover/run.mjs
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
const JOB_DIR = resolve(WORK_ROOT, "jobs/43-plan-rollover");
const TMP_ROOT = process.env.TMPDIR || resolve(WORK_ROOT, "t43");
const RUN_DIR = join(TMP_ROOT, `e2e-${Date.now()}-${process.pid}`);
const DIST_DIR = join(TMP_ROOT, "dist-web-43");
const HOME_DIR = join(TMP_ROOT, "home-43");
const CACHE_DIR = join(HOME_DIR, ".cache");
const EVIDENCE_FILE = process.env.PLAN_ROLLOVER_EVIDENCE_FILE || join(JOB_DIR, "evidence/e2e-results.json");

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
  const marker = join(DIST_DIR, ".built-43");
  if (existsSync(join(DIST_DIR, "index.html")) && existsSync(marker) && process.env.PLAN_ROLLOVER_REBUILD !== "1") {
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
    const KEY = "__t43_clock_offset_ms";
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

async function apiJson(origin, reqPath, { method = "GET", token, body, headers = {} } = {}) {
  const isWrite = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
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
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function readPlanUi(page) {
  return page.evaluate(() => {
    const daysLeft = document.querySelector(".pl-tiles .pl-tile .num")?.textContent?.trim() || "";
    const calLabel = document.querySelector(".pl-cal-label")?.textContent?.trim() || "";
    const weekMode = Boolean(document.querySelector(".cal-grid.pl-week"));
    const todayCells = [...document.querySelectorAll(".cal-d.co-today")].map((el) => ({
      num: el.querySelector(".num")?.textContent?.trim() || "",
      title: el.getAttribute("title") || ""
    }));
    const selCells = [...document.querySelectorAll(".cal-d.cal-sel")].map((el) => ({
      num: el.querySelector(".num")?.textContent?.trim() || "",
      title: el.getAttribute("title") || ""
    }));
    const dayTitle = document.querySelector(".pl-day-head h3")?.textContent?.trim() || "";
    const dayMeta = document.querySelector(".pl-day-head .meta")?.textContent?.trim() || "";
    const futureNote = document.querySelector(".pl-day-note")?.textContent?.trim() || "";
    const alertText = document.querySelector('[role="alert"]')?.textContent?.trim() || "";
    const curPhases = [...document.querySelectorAll(".phase.cur h4")].map((el) => el.textContent?.trim() || "");
    const curWeeks = [...document.querySelectorAll(".wk-table tr.cur td:first-child")].map((el) => el.textContent?.trim() || "");
    const backToToday = [...document.querySelectorAll("button")].some((b) => /回到今天|返回今天/.test(b.textContent || ""));
    const overflowX = document.documentElement.scrollWidth > window.innerWidth + 2;
    const speakingTasks = [...document.querySelectorAll(".day-panel .task.k-speak")].map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
      readonly: el.classList.contains("ro"),
      action: el.querySelector(".t-go")?.textContent?.trim() || ""
    }));
    return {
      hash: location.hash,
      daysLeft,
      calLabel,
      weekMode,
      todayCells,
      selCells,
      dayTitle,
      dayMeta,
      futureNote,
      alertText,
      curPhases,
      curWeeks,
      backToToday,
      overflowX,
      speakingTasks
    };
  });
}

async function readTodayUi(page) {
  return page.evaluate(() => {
    const dateBadge = document.querySelector(".date")?.textContent?.trim() || "";
    const heroTitle = document.querySelector(".td-hero h2")?.textContent?.trim() || "";
    const heroSub = document.querySelector(".td-hero .sub")?.textContent?.trim() || "";
    const alertText = document.querySelector('[role="alert"]')?.textContent?.trim() || "";
    const speakingTasks = [...document.querySelectorAll(".tasks-card .task.k-speak")].map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
      action: el.querySelector(".t-go")?.textContent?.trim() || ""
    }));
    return { hash: location.hash, dateBadge, heroTitle, heroSub, alertText, speakingTasks };
  });
}

async function waitForPlan(page, pred, timeoutMs = 5000, label = "plan condition") {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await readPlanUi(page);
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, 80));
  }
  const err = new Error(`Timed out waiting for ${label}; last UI=${JSON.stringify(last)}`);
  err.lastUi = last;
  throw err;
}

async function waitForToday(page, pred, timeoutMs = 5000, label = "today condition") {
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

  const regA = await apiJson(apiBase, "/v1/auth/register", {
    method: "POST",
    headers: { "X-Auth-Mode": "bearer" },
    body: { phone: "19900043001", password: "Rollover43User!", confirmPassword: "Rollover43User!", deviceId: "dev-43-a", deviceName: "HeadlessPlanE2E" }
  });
  assert.equal(regA.status, 201);
  let tokenA = regA.data.accessToken;
  async function freshTokenA() {
    const r = await apiJson(apiBase, "/v1/auth/login", {
      method: "POST",
      headers: { "X-Auth-Mode": "bearer" },
      body: { phone: "19900043001", password: "Rollover43User!", deviceId: "dev-43-a", deviceName: "HeadlessPlanE2E" }
    });
    assert.equal(r.status, 200);
    tokenA = r.data.accessToken;
    return tokenA;
  }

  assert.equal((await apiJson(apiBase, "/v1/coach/profile", {
    method: "PUT",
    token: tokenA,
    body: { targetBand: { overall: 7 }, currentBand: { overall: 6 }, prepWeeks: 2, dailyMinutes: 18, studyDays: [0, 1, 2, 3, 4, 5, 6] }
  })).status, 200);
  assert.equal((await apiJson(apiBase, "/v1/coach/generate-plan", {
    method: "POST",
    token: tokenA,
    body: { useAi: false }
  })).status, 200);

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
    assert.equal(loginRes?.ok, true, `browser login failed: ${JSON.stringify(loginRes)}`);
    await page.goto(`${proxy.origin}/web/#/plan`, { waitUntil: "domcontentloaded" });
    return { context, page };
  }

  const setBothClocks = async (page, day, time = "09:00:00") => {
    const iso = localIso(day, time);
    serverOffsetMs = Date.parse(iso) - Date.now();
    await page.evaluate((t) => window.__setVirtualNow(t), iso);
  };

  const { context, page } = await openLoggedInContext(localIso("2026-12-20", "23:52:00"), "19900043001", "Rollover43User!");

  // 完成第 1 天口语
  const d1Today = (await apiJson(apiBase, "/v1/coach/today", { token: tokenA })).data.data;
  const d1Spk = d1Today.tasks.find((t) => t.kind === "speaking");
  assert.ok(d1Spk);
  const d1TopicId = d1Spk.target.speakingSetId ?? d1Spk.target.speakingTopicId;

  await waitForPlan(page, (u) => u.dayMeta.includes("12 月 20 日") && u.speakingTasks.length === 1, 8000, "Day 1 initial render");

  const d1Keys = d1Spk.target.speakingQuestions.map((q) => q.key);
  assert.equal((await apiJson(apiBase, "/local/speaking/feedback", {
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
  })).status, 200);

  await setBothClocks(page, "2026-12-20", "23:55:00");
  await page.reload({ waitUntil: "domcontentloaded" });
  const d1PlanUi = await waitForPlan(
    page,
    (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 20 日") && u.speakingTasks[0]?.status === "done",
    8000,
    "Day 1 plan done"
  );

  await runCase("PE2E-1", "第 1 天完成口语后 /plan 显示今日已完成、窄屏无横向溢出，点击进入旧题复盘", async () => {
    assert.equal(d1PlanUi.daysLeft, "13 天");
    assert.equal(d1PlanUi.todayCells[0]?.num, "20");
    assert.equal(d1PlanUi.weekMode, true);
    assert.equal(d1PlanUi.overflowX, false);
    assert.match(d1PlanUi.speakingTasks[0].action, /复盘/);
    await page.locator(".day-panel .task.k-speak").first().click();
    await page.waitForFunction(() => location.hash.includes("/speaking/review"), { timeout: 5000 });
    const reviewHash = await page.evaluate(() => location.hash);
    assert.match(reviewHash, /day=2026-12-20/);
    assert.match(reviewHash, /from=plan/);
    return { d1PlanUi, reviewHash };
  });

  await runCase("PE2E-2", "停留在 /plan 前台自然跨午夜（23:59:57 -> 00:00:01，跨周日到周一）自动切到第 2 天，与 /today 和实际点击去向一致", async () => {
    await setBothClocks(page, "2026-12-20", "23:59:57");
    await page.goto(`${proxy.origin}/web/#/plan`, { waitUntil: "domcontentloaded" });
    await waitForPlan(page, (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 20 日") && u.speakingTasks[0]?.status === "done", 8000, "Day 1 23:59:57 ready");

    // 不发任何事件，等待自然跨过 00:00:00
    const d2PlanUi = await waitForPlan(
      page,
      (u) =>
        u.todayCells[0]?.num === "21" &&
        u.selCells[0]?.num === "21" &&
        u.dayTitle === "今天" &&
        u.dayMeta.includes("12 月 21 日") &&
        u.daysLeft === "12 天" &&
        u.calLabel.includes("12 月 21 日") &&
        u.curWeeks[0]?.includes("第 2 周") &&
        u.speakingTasks[0]?.status === "todo" &&
        !u.speakingTasks[0]?.readonly,
      7000,
      "Day 2 foreground midnight rollover on /plan"
    );
    assert.match(d2PlanUi.speakingTasks[0].action, /开始/);
    assert.equal(d2PlanUi.overflowX, false);

    // 点击次日口语任务验证去向
    await page.locator(".day-panel .task.k-speak").first().click();
    await page.waitForFunction(() => location.hash.includes("/speaking/t/") || location.hash.includes("/speaking/practice"), { timeout: 5000 });
    const planClickHash = await page.evaluate(() => location.hash);
    assert.ok(!planClickHash.includes("/speaking/review"), `expected new speaking practice, got ${planClickHash}`);
    assert.ok(!planClickHash.includes(encodeURIComponent(d1TopicId)), `must not open Day 1 topic: ${planClickHash}`);
    assert.match(planClickHash, /from=plan/);

    // 切到 /today 对照一致性
    await page.goto(`${proxy.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
    const d2TodayUi = await waitForToday(page, (u) => u.dateBadge.includes("12 月 21 日") && u.speakingTasks.length === 1, 6000, "Day 2 /today verify");
    assert.equal(d2PlanUi.speakingTasks[0].title, d2TodayUi.speakingTasks[0].title);
    assert.equal(d2PlanUi.speakingTasks[0].status, d2TodayUi.speakingTasks[0].status);
    assert.equal(d2PlanUi.speakingTasks[0].action, d2TodayUi.speakingTasks[0].action);
    assert.ok(d2TodayUi.heroSub.includes("12 天"));
    return { d2PlanUi, d2TodayUi, planClickHash };
  });

  await runCase("PE2E-3", "手机后台跨午夜（仅 visibilitychange）：查看历史日期时不抢回今天，查看未来日期保持只读，点「回到今天」准确回今日", async () => {
    await setBothClocks(page, "2026-12-21", "23:55:00");
    await page.goto(`${proxy.origin}/web/#/plan`, { waitUntil: "domcontentloaded" });
    await waitForPlan(page, (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 21 日"), 8000, "Day 2 ready");

    // 展开整月并选中历史日期 12 月 20 日
    await page.locator(".pl-cal-toggle").click();
    await page.locator('button.cal-d[title^="12 月 20 日"]').click();
    const histSel = await waitForPlan(page, (u) => u.dayTitle === "12 月 20 日" && u.backToToday, 3000, "select Day 1 history");
    assert.equal(histSel.speakingTasks[0]?.status, "done");

    // 手机切后台跨午夜到第 3 天（2026-12-22），仅发 visibilitychange
    await page.evaluate(() => window.__setVisibility("hidden"));
    await setBothClocks(page, "2026-12-22", "00:05:00");
    await page.evaluate(() => window.__setVisibility("visible"));

    const afterWakeHist = await waitForPlan(
      page,
      (u) => u.todayCells[0]?.num === "22" && u.daysLeft === "11 天",
      5000,
      "Day 3 highlight while preserving history selection"
    );
    // 仍停留在用户选择的 12 月 20 日，不得抢回今天
    assert.equal(afterWakeHist.dayTitle, "12 月 20 日");
    assert.equal(afterWakeHist.selCells[0]?.num, "20");
    assert.equal(afterWakeHist.speakingTasks[0]?.status, "done");

    // 选中未来日期 12 月 24 日：确认只读语义且点击不跳转
    await page.locator('button.cal-d[title^="12 月 24 日"]').click();
    const futUi = await waitForPlan(page, (u) => u.dayTitle === "12 月 24 日" && u.futureNote.includes("还没到这一天"), 3000, "future day readonly");
    assert.equal(futUi.speakingTasks[0]?.readonly, true);
    const hashBefore = await page.evaluate(() => location.hash);
    await page.locator(".day-panel .task.k-speak").first().click();
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await page.evaluate(() => location.hash), hashBefore);

    // 点「回到今天」：跳回 12 月 22 日并可操作
    await page.locator("button", { hasText: /回到今天|返回今天/ }).first().click();
    const backToday = await waitForPlan(
      page,
      (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 22 日") && u.selCells[0]?.num === "22" && u.speakingTasks[0]?.status === "todo" && !u.speakingTasks[0]?.readonly,
      4000,
      "return to today"
    );
    assert.equal(backToday.overflowX, false);
    return { afterWakeHist, futUi, backToday };
  });

  await runCase("PE2E-4", "离线跨日不把昨天完成题当今天并展示离线告警，离线期间历史复盘仍可用，联网后自动恢复第 4 天新题", async () => {
    await setBothClocks(page, "2026-12-22", "19:55:00");
    const tok = await freshTokenA();
    const d3Backend = (await apiJson(apiBase, "/v1/coach/today", { token: tok })).data.data;
    const d3Spk = d3Backend.tasks.find((t) => t.kind === "speaking");
    const d3Keys = d3Spk.target.speakingQuestions.map((q) => q.key);
    assert.equal((await apiJson(apiBase, "/local/speaking/feedback", {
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
    })).status, 200);

    await setBothClocks(page, "2026-12-22", "20:05:00");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForPlan(page, (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 22 日") && u.speakingTasks[0]?.status === "done", 6000, "Day 3 done on /plan");

    let blockApi = true;
    await page.route("**/web/api/**", (route) => {
      if (blockApi) return route.abort("internetdisconnected");
      return route.fallback();
    });
    try {
      await page.evaluate(() => window.__setVisibility("hidden"));
      await setBothClocks(page, "2026-12-23", "09:10:00");
      await page.evaluate(() => window.__setVisibility("visible"));

      const offlineUi = await waitForPlan(
        page,
        (u) => u.todayCells[0]?.num === "23" && u.dayTitle === "今天" && u.dayMeta.includes("12 月 23 日") && u.alertText.length > 0 && u.speakingTasks.length === 0,
        5000,
        "Day 4 offline stale guard on /plan"
      );

      // 离线期间切到昨天（12 月 22 日）仍能看到昨天已完成复盘
      await page.locator('button.cal-d[title^="12 月 22 日"]').click();
      const offlineHist = await waitForPlan(page, (u) => u.dayTitle === "12 月 22 日" && u.speakingTasks[0]?.status === "done", 3000, "offline history review");

      // 回到今天并恢复网络
      await page.locator("button", { hasText: /回到今天|返回今天/ }).first().click();
      blockApi = false;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      const onlineUi = await waitForPlan(
        page,
        (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 23 日") && u.alertText === "" && u.speakingTasks.length === 1 && u.speakingTasks[0].status === "todo",
        5000,
        "Day 4 online auto-recovery on /plan"
      );
      return { offlineUi, offlineHist, onlineUi };
    } finally {
      await page.unroute("**/web/api/**");
    }
  });

  await runCase("PE2E-5", "慢旧响应（第 4 天）晚到不覆写第 5 天，且反复同时唤醒（visibility+pageshow+focus）去重不并发刷爆", async () => {
    await setBothClocks(page, "2026-12-23", "23:55:00");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForPlan(page, (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 23 日") && u.speakingTasks.length === 1, 6000, "Day 4 ready");

    let releaseSlowDay4 = null;
    let holdFirstToday = true;
    let d5TodayCount = 0;
    let countingD5 = false;
    await page.route("**/web/api/v1/coach/today", async (route) => {
      if (countingD5) d5TodayCount++;
      if (holdFirstToday) {
        holdFirstToday = false;
        const resp = await route.fetch();
        const body = await resp.body();
        await new Promise((r) => { releaseSlowDay4 = r; });
        return route.fulfill({ status: resp.status(), headers: resp.headers(), body }).catch(() => {});
      }
      return route.fallback().catch(() => {});
    });

    try {
      // 第 4 天发一次慢刷新
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await new Promise((r) => setTimeout(r, 300));

      // 跨到第 5 天（23:55 -> 00:05 会话未过期）并连发 visibilitychange + pageshow + focus
      countingD5 = true;
      await setBothClocks(page, "2026-12-24", "00:05:00");
      await page.evaluate(() => {
        window.__setVisibility("visible");
        window.dispatchEvent(new Event("pageshow"));
        window.dispatchEvent(new Event("focus"));
      });
      const d5Before = await waitForPlan(
        page,
        (u) => u.todayCells[0]?.num === "24" && u.dayTitle === "今天" && u.dayMeta.includes("12 月 24 日") && u.speakingTasks.length === 1,
        5000,
        "Day 5 fast response on /plan"
      );
      const d5Title = d5Before.speakingTasks[0].title;
      assert.equal(d5TodayCount, 1, `burst wakeup should coalesce to 1 /today call, got ${d5TodayCount}`);

      // 释放迟到的第 4 天响应
      assert.ok(releaseSlowDay4, "slow Day 4 response should be captured");
      releaseSlowDay4();
      await new Promise((r) => setTimeout(r, 450));

      const d5After = await readPlanUi(page);
      assert.equal(d5After.todayCells[0]?.num, "24");
      assert.equal(d5After.dayTitle, "今天");
      assert.equal(d5After.speakingTasks[0]?.title, d5Title);
      return { d5TodayCount, d5Before, d5After };
    } finally {
      releaseSlowDay4?.();
      await page.unroute("**/web/api/v1/coach/today");
    }
  });

  await runCase("PE2E-6", "跨月跨年（2026-12-31 -> 2027-01-01）整月模式下月历自动切 2027 年 1 月，且路由切换 /plan <-> /today 一致", async () => {
    await setBothClocks(page, "2026-12-31", "23:55:00");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForPlan(page, (u) => u.dayTitle === "今天" && u.dayMeta.includes("12 月 31 日"), 6000, "Dec 31 ready");

    // 展开整月
    await page.locator(".pl-cal-toggle").click();
    await waitForPlan(page, (u) => !u.weekMode && u.calLabel === "2026 年 12 月", 3000, "Dec 2026 month open");

    await page.evaluate(() => window.__setVisibility("hidden"));
    await setBothClocks(page, "2027-01-01", "00:05:00");
    await page.evaluate(() => window.__setVisibility("visible"));

    const janPlan = await waitForPlan(
      page,
      (u) =>
        u.calLabel === "2027 年 1 月" &&
        u.todayCells[0]?.num === "1" &&
        u.selCells[0]?.num === "1" &&
        u.dayTitle === "今天" &&
        u.dayMeta.includes("1 月 1 日") &&
        u.daysLeft === "1 天" &&
        u.speakingTasks.length === 1 &&
        u.speakingTasks[0].status === "todo",
      5000,
      "Jan 1 cross-year on /plan"
    );

    // 路由切换 /plan -> /today -> /plan 验证一致性
    await page.goto(`${proxy.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
    const janToday = await waitForToday(page, (u) => u.dateBadge.includes("1 月 1 日") && u.speakingTasks.length === 1, 6000, "Jan 1 /today");
    assert.equal(janPlan.speakingTasks[0].title, janToday.speakingTasks[0].title);
    assert.ok(janToday.heroSub.includes("1 天"));

    await page.goto(`${proxy.origin}/web/#/plan`, { waitUntil: "domcontentloaded" });
    const backPlan = await waitForPlan(page, (u) => u.todayCells[0]?.num === "1" && u.dayTitle === "今天", 6000, "Jan 1 return /plan");
    assert.equal(backPlan.speakingTasks[0]?.title, janToday.speakingTasks[0].title);
    return { janPlan, janToday, backPlan };
  });

  await runCase("PE2E-TZ", "只读对照：合成浏览器与服务端不同时区日期错位 1 天（不改时区协议，仅实测记录 /plan 与 /today 影响）", async () => {
    const openTzContext = async (browserIso, serverIso) => {
      serverOffsetMs = Date.parse(serverIso) - Date.now();
      return openLoggedInContext(browserIso, "19900043001", "Rollover43User!");
    };

    // 场景 A：浏览器在 2026-12-25 01:00，服务端仍在 2026-12-24 17:00
    const ctxA = await openTzContext(localIso("2026-12-25", "01:00:00"), localIso("2026-12-24", "17:00:00"));
    let tzAPlanInit, tzAPlanAfterWake, tzATodayInit, tzATodayAfterWake;
    try {
      await waitForPlan(ctxA.page, (u) => u.todayCells.length > 0, 8000, "TZ-A /plan mount");
      await new Promise((r) => setTimeout(r, 300));
      tzAPlanInit = await readPlanUi(ctxA.page);
      await ctxA.page.evaluate(() => window.__setVisibility("visible"));
      await new Promise((r) => setTimeout(r, 400));
      tzAPlanAfterWake = await readPlanUi(ctxA.page);

      await ctxA.page.goto(`${proxy.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
      await waitForToday(ctxA.page, (u) => u.dateBadge.length > 0, 8000, "TZ-A /today mount");
      await new Promise((r) => setTimeout(r, 300));
      tzATodayInit = await readTodayUi(ctxA.page);
      await ctxA.page.evaluate(() => window.__setVisibility("visible"));
      await new Promise((r) => setTimeout(r, 400));
      tzATodayAfterWake = await readTodayUi(ctxA.page);
    } finally {
      await ctxA.context.close();
    }

    // 场景 B：服务端在 2026-12-26 12:00，浏览器仍在 2026-12-25 20:00
    const ctxB = await openTzContext(localIso("2026-12-25", "20:00:00"), localIso("2026-12-26", "12:00:00"));
    let tzBPlanInit, tzBTodayInit;
    try {
      await waitForPlan(ctxB.page, (u) => u.todayCells.length > 0, 8000, "TZ-B /plan mount");
      await new Promise((r) => setTimeout(r, 300));
      tzBPlanInit = await readPlanUi(ctxB.page);

      await ctxB.page.goto(`${proxy.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
      await waitForToday(ctxB.page, (u) => u.dateBadge.length > 0, 8000, "TZ-B /today mount");
      await new Promise((r) => setTimeout(r, 300));
      tzBTodayInit = await readTodayUi(ctxB.page);
    } finally {
      await ctxB.context.close();
    }

    return {
      browserAheadOfServer: {
        browserDate: "2026-12-25",
        serverDate: "2026-12-24",
        planInit: tzAPlanInit,
        planAfterWake: tzAPlanAfterWake,
        todayInit: tzATodayInit,
        todayAfterWake: tzATodayAfterWake
      },
      serverAheadOfBrowser: {
        browserDate: "2026-12-25",
        serverDate: "2026-12-26",
        planInit: tzBPlanInit,
        todayInit: tzBTodayInit
      }
    };
  });

  await context.close();

  const summary = {
    runAt: new Date().toISOString(),
    rebuilt,
    viewport: { width: 390, height: 844 },
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    results
  };
  writeFileSync(EVIDENCE_FILE, JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.log(`PLAN E2E SUMMARY: ${summary.passed}/${summary.total} passed (evidence: ${EVIDENCE_FILE})`);
  if (summary.failed > 0) process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await proxy?.close().catch(() => {});
  await apiServer?.close().catch(() => {});
  rmSync(RUN_DIR, { recursive: true, force: true });
}
