#!/usr/bin/env node
/**
 * 47-coach-calendar 真实无头 Chromium + 隔离 Web 构建 + 双真实时区回环 webapi E2E 实测脚本
 *
 * 特点：
 * - 不修改父进程全局 TZ；每个回环 webapi 在独立子进程以真实 OS TZ 启动（UTC / Asia/Shanghai / America/New_York）
 * - Playwright Chromium 上下文以真实 timezoneId（Asia/Tokyo / America/Los_Angeles / UTC）与服务端共享同一绝对 UTC 时刻 T
 * - 核对 /today 与 /plan 同一份计划的日期、星期、剩余天数、状态、可点性与实际点击跳转任务 ID
 * - 覆盖浏览器领先、浏览器落后、同区对照、前台跨午夜、唤醒、断网/陈旧缓存/复网、交错返回、跨月跨年与夏令时（23h/25h）
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, fork, spawnSync } from "node:child_process";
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
const JOB_DIR = resolve(WORK_ROOT, "jobs/47-coach-calendar");
const TMP_ROOT = process.env.TMPDIR || resolve(WORK_ROOT, "t47");
const RUN_DIR = join(TMP_ROOT, `r${process.pid % 10000}`);
const DIST_DIR = join(TMP_ROOT, "dist-web-47");
const HOME_DIR = join(TMP_ROOT, "home-47");
const CACHE_DIR = join(HOME_DIR, ".cache");
const EVIDENCE_FILE = process.env.COACH_CALENDAR_EVIDENCE_FILE || join(JOB_DIR, "evidence/e2e-results.json");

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
const { chromium } = await import(resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs"));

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
  const marker = join(DIST_DIR, ".built-47");
  if (existsSync(join(DIST_DIR, "index.html")) && existsSync(marker) && process.env.COACH_CALENDAR_REBUILD !== "1") {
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
  const packsJsonFile = join(rootDir, "packs-refs.json");
  writeFileSync(packsJsonFile, JSON.stringify(refs), "utf8");
  return { mediaRoot, packsJsonFile };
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

let srvSeq = 0;
async function startTzWebServer({ serverTz, initialIso, mediaRoot, packsJsonFile, tls, label }) {
  const apiPort = await findFreeStagingPort();
  const proxy = await startHttpsProxy(apiPort, tls);
  const stateDir = join(RUN_DIR, `s${++srvSeq}`);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });

  const cfg = {
    stateDir,
    mediaRoot,
    packsJsonFile,
    port: apiPort,
    origin: proxy.origin,
    basePath: "/web",
    staticRoot: DIST_DIR,
    initialEpochMs: Date.parse(initialIso)
  };
  const child = fork(resolve(__dirname, "server-worker.mjs"), [], {
    env: {
      ...process.env,
      TZ: serverTz,
      TMPDIR: TMP_ROOT,
      WORKER_CFG: JSON.stringify(cfg)
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"]
  });

  let stderrBuf = "";
  child.stderr?.on("data", (d) => { stderrBuf += String(d); });

  const readyMsg = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`server-worker(${serverTz}) timeout; stderr=${stderrBuf}`)), 15_000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      rej(new Error(`server-worker(${serverTz}) exited ${code}; stderr=${stderrBuf}`));
    });
    child.on("message", function onMsg(m) {
      if (m?.type === "ready") {
        clearTimeout(timer);
        child.off("message", onMsg);
        res(m);
      }
    });
  });

  let msgId = 0;
  const setEpochMs = (epochMs) => new Promise((res, rej) => {
    const id = ++msgId;
    const timer = setTimeout(() => rej(new Error(`setEpochMs timeout`)), 5000);
    const onMsg = (m) => {
      if (m?.type === "ack" && m.id === id) {
        clearTimeout(timer);
        child.off("message", onMsg);
        res(m);
      }
    };
    child.on("message", onMsg);
    child.send({ type: "setEpochMs", id, epochMs });
  });

  const close = async () => {
    if (child.exitCode === null && !child.killed) {
      const id = ++msgId;
      await new Promise((res) => {
        const timer = setTimeout(() => { try { child.kill("SIGTERM"); } catch {} res(); }, 3000);
        child.once("exit", () => { clearTimeout(timer); res(); });
        try { child.send({ type: "close", id }); } catch { clearTimeout(timer); res(); }
      });
    }
    await proxy.close();
  };

  return {
    apiBase: `http://127.0.0.1:${apiPort}/web/api`,
    origin: proxy.origin,
    serverTz: readyMsg.tz,
    setEpochMs,
    close
  };
}

function makeVirtualClockInitScript(initialIso) {
  return `(() => {
    const RealDate = window.Date;
    const KEY = "__t47_clock_offset_ms";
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

async function readTodayUi(page) {
  return page.evaluate(() => {
    const dateBadge = document.querySelector(".date")?.textContent?.trim() || "";
    const heroTitle = document.querySelector(".td-hero h2")?.textContent?.trim() || "";
    const heroSub = document.querySelector(".td-hero .sub")?.textContent?.trim() || "";
    const cardHeading = document.querySelector(".tasks-card .card-head h3")?.textContent?.trim() || "";
    const cardMeta = document.querySelector(".tasks-card .card-head .meta")?.textContent?.trim() || "";
    const alertText = document.querySelector('[role="alert"]')?.textContent?.trim() || "";
    const statusText = document.querySelector('[role="status"]')?.textContent?.trim() || "";
    const allDone = document.querySelector(".all-done")?.textContent?.trim() || "";
    const speakingTasks = [...document.querySelectorAll(".tasks-card .task.k-speak")].map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
      readonly: el.classList.contains("ro"),
      action: el.querySelector(".t-go")?.textContent?.trim() || ""
    }));
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const browserLocalDay = (() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    })();
    return {
      hash: location.hash,
      browserTz,
      browserLocalDay,
      dateBadge,
      heroTitle,
      heroSub,
      cardHeading,
      cardMeta,
      alertText,
      statusText,
      allDone,
      speakingTasks
    };
  });
}

async function readPlanUi(page) {
  return page.evaluate(() => {
    const daysLeft = document.querySelector(".pl-tiles .pl-tile .num")?.textContent?.trim() || "";
    const calLabel = document.querySelector(".pl-cal-label")?.textContent?.trim() || "";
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
    const statusText = document.querySelector('[role="status"]')?.textContent?.trim() || "";
    const curPhases = [...document.querySelectorAll(".phase.cur h4")].map((el) => el.textContent?.trim() || "");
    const backBtn = [...document.querySelectorAll("button.pl-today-btn")].map((b) => b.textContent?.trim() || "")[0] || "";
    const overflowX = document.documentElement.scrollWidth > window.innerWidth + 2;
    const speakingTasks = [...document.querySelectorAll(".day-panel .task.k-speak")].map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
      readonly: el.classList.contains("ro"),
      action: el.querySelector(".t-go")?.textContent?.trim() || ""
    }));
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      hash: location.hash,
      browserTz,
      daysLeft,
      calLabel,
      todayCells,
      selCells,
      dayTitle,
      dayMeta,
      futureNote,
      alertText,
      statusText,
      curPhases,
      backBtn,
      overflowX,
      speakingTasks
    };
  });
}

async function waitFor(fn, pred, timeoutMs = 6000, label = "condition") {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, 80));
  }
  const err = new Error(`Timed out waiting for ${label}; last UI=${JSON.stringify(last)}`);
  err.lastUi = last;
  throw err;
}

function extractTaskTargetFromHash(hash) {
  const decoded = decodeURIComponent(hash || "");
  const mTopic = /\/speaking\/t\/([^?]+)/.exec(decoded);
  if (mTopic) return { kind: "topic", id: mTopic[1] };
  const mSet = /[?&]set=([^&]+)/.exec(decoded);
  if (mSet) return { kind: "set", id: mSet[1] };
  const mRev = /\/speaking\/review/.test(decoded);
  if (mRev) {
    const mTask = /[?&]task=([^&]+)/.exec(decoded);
    const mDay = /[?&]day=([^&]+)/.exec(decoded);
    return { kind: "review", id: mTask?.[1] || "", day: mDay?.[1] || "" };
  }
  return { kind: "other", id: decoded };
}

function expectedTargetId(task) {
  return task?.target?.speakingSetId ?? task?.target?.speakingTopicId ?? "";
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

let browser = null;
const servers = [];

try {
  const rebuilt = ensureWebBuild();
  const { mediaRoot, packsJsonFile } = await buildSyntheticSpeakingWebPacks(RUN_DIR);
  const tls = createLoopbackCert(join(RUN_DIR, "tls"));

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

  async function freshToken(srv, acc) {
    const r = await apiJson(srv.apiBase, "/v1/auth/login", {
      method: "POST",
      headers: { "X-Auth-Mode": "bearer" },
      body: { phone: acc.phone, password: acc.password, deviceId: `dev-${acc.phone}`, deviceName: "DualTzE2E" }
    });
    assert.equal(r.status, 200, `freshToken login failed: ${JSON.stringify(r)}`);
    acc.token = r.data.accessToken;
    return acc.token;
  }

  async function setupAccount(srv, phone, prepWeeks = 2) {
    const reg = await apiJson(srv.apiBase, "/v1/auth/register", {
      method: "POST",
      headers: { "X-Auth-Mode": "bearer" },
      body: { phone, password: "Calendar47User!", confirmPassword: "Calendar47User!", deviceId: `dev-${phone}`, deviceName: "DualTzE2E" }
    });
    assert.equal(reg.status, 201, `register failed: ${JSON.stringify(reg)}`);
    const token = reg.data.accessToken;
    assert.equal((await apiJson(srv.apiBase, "/v1/coach/profile", {
      method: "PUT",
      token,
      body: { targetBand: { overall: 7 }, currentBand: { overall: 6, listening: 6, reading: 6, writing: 6, speaking: 6 }, prepWeeks, dailyMinutes: 18, studyDays: [0, 1, 2, 3, 4, 5, 6] }
    })).status, 200);
    assert.equal((await apiJson(srv.apiBase, "/v1/coach/generate-plan", {
      method: "POST",
      token,
      body: { useAi: false }
    })).status, 200);
    return { token, phone, password: "Calendar47User!" };
  }

  async function openTzContext(srv, { browserTz, initialIso, phone, password, startRoute = "/today", viewport = { width: 390, height: 844 } }) {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      timezoneId: browserTz,
      viewport
    });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(srv.origin) || url.startsWith("data:") || url.startsWith("blob:")) {
        return route.continue().catch(() => {});
      }
      return route.abort("blockedbyclient").catch(() => {});
    });
    await context.addInitScript(makeVirtualClockInitScript(initialIso));
    await context.addInitScript(() => {
      try { localStorage.setItem("trainer.web.nosw", "1"); } catch {}
    });
    const page = await context.newPage();
    await page.goto(`${srv.origin}/web/#/login`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.trainer?.account?.login), { timeout: 8000 });
    const loginRes = await page.evaluate(async ({ p, pw }) => window.trainer.account.login({ phone: p, password: pw }), { p: phone, pw: password });
    assert.equal(loginRes?.ok, true, `login failed: ${JSON.stringify(loginRes)}`);
    await page.goto(`${srv.origin}/web/#${startRoute}`, { waitUntil: "domcontentloaded" });
    return { context, page };
  }

  async function setSameInstant(srv, page, iso) {
    await srv.setEpochMs(Date.parse(iso));
    await page.evaluate((t) => window.__setVirtualNow(t), iso);
  }

  // ------------------------------------------------------------------
  // 服务端 1：TZ=UTC（从 2026-12-20T12:00:00Z 生成计划）
  // ------------------------------------------------------------------
  const srvUtc = await startTzWebServer({
    serverTz: "UTC",
    initialIso: "2026-12-20T12:00:00.000Z",
    mediaRoot,
    packsJsonFile,
    tls,
    label: "utc"
  });
  servers.push(srvUtc);
  const accUtc = await setupAccount(srvUtc, "19900047001", 2);

  await runCase("CC-1", "浏览器领先服务端 1 天（同一时刻 2026-12-24T16:00Z：Tokyo 12/25 vs UTC 12/24）：两页日期/星期/剩余天数/点击任务 ID 一致，不称昨天为今天且不卡待同步，前台到服务午夜自动切到 12/25", async () => {
    const t0 = "2026-12-24T16:00:00.000Z"; // Tokyo: 2026-12-25 01:00 周五; UTC: 2026-12-24 16:00 周四
    await srvUtc.setEpochMs(Date.parse(t0));
    const tok0 = await freshToken(srvUtc, accUtc);
    const backendD24 = (await apiJson(srvUtc.apiBase, "/v1/coach/today", { token: tok0 })).data.data;
    assert.equal(backendD24.date, "2026-12-24");
    assert.equal(backendD24.calendar?.date, "2026-12-24");
    assert.equal(backendD24.calendar?.nextDayAt, "2026-12-25T00:00:00.000Z");
    const spkD24 = backendD24.tasks.find((t) => t.kind === "speaking");
    const spkD24Id = expectedTargetId(spkD24);
    assert.ok(spkD24Id);

    const { context, page } = await openTzContext(srvUtc, {
      browserTz: "Asia/Tokyo",
      initialIso: t0,
      phone: accUtc.phone,
      password: accUtc.password,
      startRoute: "/today"
    });
    try {
      const todayUi = await waitFor(() => readTodayUi(page), (u) => u.speakingTasks.length === 1 && u.cardHeading.length > 0, 8000, "CC-1 /today load");
      // 保留本机问候与本机日期显示（Tokyo 01:00 = 夜深了，12 月 25 日）
      assert.equal(todayUi.browserLocalDay, "2026-12-25");
      assert.match(todayUi.heroTitle, /夜深了.*12 月 25 日/);
      // 不称 12 月 24 日任务为「今天的任务」，显示明确计划日与简短提示，且无错误告警
      assert.ok(todayUi.cardHeading.includes("12 月 24 日"), `expected explicit plan date in heading, got: ${todayUi.cardHeading}`);
      assert.ok(!todayUi.cardHeading.includes("今天"), `must not call 12/24 tasks today, got: ${todayUi.cardHeading}`);
      assert.match(todayUi.cardMeta, /12 月 24 日.*周四/);
      assert.match(todayUi.heroSub, /还有 9 天/);
      assert.equal(todayUi.alertText, "");
      assert.match(todayUi.statusText, /12 月 24 日/);
      assert.equal(todayUi.speakingTasks[0].status, "todo");
      assert.equal(todayUi.speakingTasks[0].readonly, false);

      // 触发 visibilitychange 唤醒：绝不进入 isDayStale 待同步空列表
      await page.evaluate(() => window.__setVisibility("visible"));
      await new Promise((r) => setTimeout(r, 350));
      const todayAfterWake = await readTodayUi(page);
      assert.equal(todayAfterWake.alertText, "");
      assert.equal(todayAfterWake.speakingTasks.length, 1);

      // 点击 /today 口语任务并核对实际任务 ID
      await page.locator(".tasks-card .task.k-speak").first().click();
      await page.waitForFunction(() => location.hash.includes("/speaking/"), { timeout: 5000 });
      const todayClick = extractTaskTargetFromHash(await page.evaluate(() => location.hash));
      assert.equal(todayClick.id, spkD24Id);

      // 切到 /plan 核对一致性
      await page.goto(`${srvUtc.origin}/web/#/plan`, { waitUntil: "domcontentloaded" });
      const planUi = await waitFor(
        () => readPlanUi(page),
        (u) => u.todayCells[0]?.num === "24" && u.speakingTasks.length === 1,
        8000,
        "CC-1 /plan sync to active plan day 12/24"
      );
      assert.equal(planUi.daysLeft, "9 天");
      assert.equal(planUi.selCells[0]?.num, "24");
      assert.ok(planUi.dayTitle.includes("12 月 24 日"), `plan dayTitle should show 12/24, got: ${planUi.dayTitle}`);
      assert.ok(!planUi.dayTitle.startsWith("今天"), `plan dayTitle must not be 今天, got: ${planUi.dayTitle}`);
      assert.match(planUi.dayMeta, /周四/);
      assert.equal(planUi.alertText, "");
      assert.match(planUi.statusText, /12 月 24 日/);
      assert.equal(planUi.speakingTasks[0].title, todayUi.speakingTasks[0].title);
      assert.equal(planUi.speakingTasks[0].status, "todo");
      assert.equal(planUi.speakingTasks[0].readonly, false);
      assert.equal(planUi.overflowX, false);

      // 点击 /plan 上 12/24 口语任务：目标 ID 与 /today 完全一致
      await page.locator(".day-panel .task.k-speak").first().click();
      await page.waitForFunction(() => location.hash.includes("/speaking/"), { timeout: 5000 });
      const planClick = extractTaskTargetFromHash(await page.evaluate(() => location.hash));
      assert.equal(planClick.id, todayClick.id);

      // 回到 /plan，验证主动点选未来日期 12/25 为只读，再回到当前计划日
      await page.goto(`${srvUtc.origin}/web/#/plan`, { waitUntil: "domcontentloaded" });
      await waitFor(() => readPlanUi(page), (u) => u.todayCells[0]?.num === "24", 6000, "CC-1 return /plan");
      await page.locator('button.cal-d[title^="12 月 25 日"]').click();
      const fut25 = await waitFor(() => readPlanUi(page), (u) => u.selCells[0]?.num === "25" && u.futureNote.includes("还没到这一天"), 4000, "CC-1 select future 12/25");
      assert.equal(fut25.speakingTasks[0]?.readonly, true);
      await page.locator("button.pl-today-btn").click();
      await waitFor(() => readPlanUi(page), (u) => u.selCells[0]?.num === "24", 4000, "CC-1 back to plan day 24");

      // 前台停留跨过真实服务午夜：2026-12-24T23:59:57Z -> 2026-12-25T00:00:01Z（Tokyo 08:59:57 -> 09:00:01，本机未跨午夜！）
      await setSameInstant(srvUtc, page, "2026-12-24T23:59:57.000Z");
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitFor(() => readPlanUi(page), (u) => u.todayCells[0]?.num === "24", 6000, "CC-1 pre-midnight 23:59:57Z");

      const rolledPlan = await waitFor(
        () => readPlanUi(page),
        (u) => u.todayCells[0]?.num === "25" && u.selCells[0]?.num === "25" && u.dayTitle === "今天" && u.daysLeft === "8 天" && u.statusText === "",
        8000,
        "CC-1 foreground server midnight rollover to 12/25"
      );
      const tok25 = await freshToken(srvUtc, accUtc);
      const backendD25 = (await apiJson(srvUtc.apiBase, "/v1/coach/today", { token: tok25 })).data.data;
      assert.equal(backendD25.date, "2026-12-25");
      const spkD25Id = expectedTargetId(backendD25.tasks.find((t) => t.kind === "speaking"));
      assert.notEqual(spkD25Id, spkD24Id);

      await page.locator(".day-panel .task.k-speak").first().click();
      await page.waitForFunction(() => location.hash.includes("/speaking/"), { timeout: 5000 });
      const rolledClick = extractTaskTargetFromHash(await page.evaluate(() => location.hash));
      assert.equal(rolledClick.id, spkD25Id);
      return { spkD24Id, spkD25Id, todayClick, planClick, rolledClick, rolledDayTitle: rolledPlan.dayTitle };
    } finally {
      await context.close();
    }
  });

  // ------------------------------------------------------------------
  // 服务端 2：TZ=Asia/Shanghai（从 2026-12-26T02:00:00Z 生成计划 -> startDate=2026-12-26）
  // ------------------------------------------------------------------
  const srvSh = await startTzWebServer({
    serverTz: "Asia/Shanghai",
    initialIso: "2026-12-26T02:00:00.000Z", // Shanghai 10:00 (2026-12-26); LA 18:00 (2026-12-25)
    mediaRoot,
    packsJsonFile,
    tls,
    label: "shanghai"
  });
  servers.push(srvSh);
  const accSh = await setupAccount(srvSh, "19900047002", 2);

  await runCase("CC-2", "浏览器落后服务端 1 天（同一时刻 2026-12-26T04:00Z：LA 12/25 20:00 vs Shanghai 12/26 12:00）：/plan 首日即可点且与 /today 一致，不报不在计划范围内或未来只读", async () => {
    const t0 = "2026-12-26T04:00:00.000Z";
    await srvSh.setEpochMs(Date.parse(t0));
    const tokSh = await freshToken(srvSh, accSh);
    const backendD26 = (await apiJson(srvSh.apiBase, "/v1/coach/today", { token: tokSh })).data.data;
    assert.equal(backendD26.date, "2026-12-26");
    const spkD26Id = expectedTargetId(backendD26.tasks.find((t) => t.kind === "speaking"));

    const { context, page } = await openTzContext(srvSh, {
      browserTz: "America/Los_Angeles",
      initialIso: t0,
      phone: accSh.phone,
      password: accSh.password,
      startRoute: "/plan"
    });
    try {
      const planUi = await waitFor(
        () => readPlanUi(page),
        (u) => u.todayCells[0]?.num === "26" && u.selCells[0]?.num === "26" && u.speakingTasks.length === 1,
        8000,
        "CC-2 /plan opens directly on active plan day 12/26"
      );
      assert.equal(planUi.daysLeft, "13 天");
      assert.ok(planUi.dayTitle.includes("12 月 26 日"));
      assert.ok(!planUi.dayTitle.startsWith("今天"));
      assert.match(planUi.dayMeta, /周六/);
      assert.equal(planUi.futureNote, "");
      assert.equal(planUi.speakingTasks[0].readonly, false);
      assert.match(planUi.speakingTasks[0].action, /开始/);
      assert.match(planUi.statusText, /12 月 26 日/);

      await page.locator(".day-panel .task.k-speak").first().click();
      await page.waitForFunction(() => location.hash.includes("/speaking/"), { timeout: 5000 });
      const planClick = extractTaskTargetFromHash(await page.evaluate(() => location.hash));
      assert.equal(planClick.id, spkD26Id);

      // 对照 /today：本机保持晚上好 12 月 25 日，计划任务显示 12 月 26 日周六且点击目标一致
      await page.goto(`${srvSh.origin}/web/#/today`, { waitUntil: "domcontentloaded" });
      const todayUi = await waitFor(() => readTodayUi(page), (u) => u.speakingTasks.length === 1, 8000, "CC-2 /today");
      assert.match(todayUi.heroTitle, /晚上好.*12 月 25 日/);
      assert.ok(todayUi.cardHeading.includes("12 月 26 日"));
      assert.match(todayUi.cardMeta, /12 月 26 日.*周六/);
      assert.match(todayUi.heroSub, /还有 13 天/);
      assert.equal(todayUi.speakingTasks[0].title, planUi.speakingTasks[0].title);

      await page.locator(".tasks-card .task.k-speak").first().click();
      await page.waitForFunction(() => location.hash.includes("/speaking/"), { timeout: 5000 });
      const todayClick = extractTaskTargetFromHash(await page.evaluate(() => location.hash));
      assert.equal(todayClick.id, planClick.id);
      return { spkD26Id, planClick, todayClick, heroTitle: todayUi.heroTitle };
    } finally {
      await context.close();
    }
  });

  await runCase("CC-3", "正常同区对照（Browser UTC vs Server UTC）：零跨区提示，保留原生「今天」与「今天的任务」语义", async () => {
    const t0 = "2026-12-25T10:00:00.000Z";
    await srvUtc.setEpochMs(Date.parse(t0));
    const { context, page } = await openTzContext(srvUtc, {
      browserTz: "UTC",
      initialIso: t0,
      phone: accUtc.phone,
      password: accUtc.password,
      startRoute: "/today"
    });
    try {
      const todayUi = await waitFor(() => readTodayUi(page), (u) => u.speakingTasks.length === 1, 8000, "CC-3 /today same-tz");
      assert.equal(todayUi.statusText, "");
      assert.equal(todayUi.alertText, "");
      assert.equal(todayUi.cardHeading, "今天的任务");
      assert.equal(todayUi.dateBadge, "12 月 25 日");

      await page.goto(`${srvUtc.origin}/web/#/plan`, { waitUntil: "domcontentloaded" });
      const planUi = await waitFor(() => readPlanUi(page), (u) => u.todayCells[0]?.num === "25" && u.speakingTasks.length === 1, 8000, "CC-3 /plan same-tz");
      assert.equal(planUi.statusText, "");
      assert.equal(planUi.alertText, "");
      assert.equal(planUi.dayTitle, "今天");
      assert.match(planUi.dayMeta, /12 月 25 日/);
      assert.equal(planUi.speakingTasks[0].title, todayUi.speakingTasks[0].title);
      return { todayUi: { dateBadge: todayUi.dateBadge, cardHeading: todayUi.cardHeading }, planUi: { dayTitle: planUi.dayTitle, dayMeta: planUi.dayMeta } };
    } finally {
      await context.close();
    }
  });

  await runCase("CC-4", "跨时区断网跨计划午夜 + 注入陈旧 HTTP 200 快照（绝不信任旧日缓存）+ 复网自动恢复次日新题", async () => {
    // Browser Tokyo vs Server UTC：在 2026-12-25T23:55Z（Tokyo 12/26 08:55，UTC 12/25 23:55）完成 12/25 口语
    const tPre = "2026-12-25T23:55:00.000Z";
    await srvUtc.setEpochMs(Date.parse(tPre));
    const tokPre = await freshToken(srvUtc, accUtc);
    const d25Resp = (await apiJson(srvUtc.apiBase, "/v1/coach/today", { token: tokPre })).data;
    const d25Spk = d25Resp.data.tasks.find((t) => t.kind === "speaking");
    const d25Keys = d25Spk.target.speakingQuestions.map((q) => q.key);
    assert.equal((await apiJson(srvUtc.apiBase, "/local/speaking/feedback", {
      method: "POST",
      token: tokPre,
      body: {
        record: {
          at: "2026-12-25T23:50:00.000Z", part: 0, question: d25Spk.titleZh, transcript: "", band: 6.5, source: "chatgpt",
          feedback: "SCORES: FC 6.5 | LR 6.5 | GRA 6.5 | P 6.5 | Overall 6.5",
          scope: { taskId: d25Spk.id, topicId: d25Spk.target.speakingTopicId, keys: d25Keys }
        },
        practicedKeys: d25Keys
      }
    })).status, 200);
    // 保存一份 12/25 已完成时的真实服务端响应作为稍后注入的“陈旧快照”
    const stale25Body = (await apiJson(srvUtc.apiBase, "/v1/coach/today", { token: tokPre })).data;
    assert.equal(stale25Body.data.date, "2026-12-25");
    assert.equal(stale25Body.data.tasks.find((t) => t.kind === "speaking")?.status, "done");

    const { context, page } = await openTzContext(srvUtc, {
      browserTz: "Asia/Tokyo",
      initialIso: tPre,
      phone: accUtc.phone,
      password: accUtc.password,
      startRoute: "/today"
    });
    let mode = "live";
    await page.route("**/web/api/**", (route) => {
      if (mode === "offline") return route.abort("internetdisconnected");
      if (mode === "stale-cache" && route.request().url().includes("/v1/coach/today")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(stale25Body)
        });
      }
      return route.fallback();
    });
    try {
      await waitFor(() => readTodayUi(page), (u) => u.speakingTasks[0]?.status === "done" && u.cardHeading.includes("12 月 25 日"), 8000, "CC-4 12/25 done on /today");

      // 断网跨过 UTC 午夜到 2026-12-26T00:10Z（Tokyo 12/26 09:10）
      mode = "offline";
      await page.evaluate(() => window.__setVisibility("hidden"));
      await setSameInstant(srvUtc, page, "2026-12-26T00:10:00.000Z");
      await page.evaluate(() => window.__setVisibility("visible"));

      const offlineToday = await waitFor(
        () => readTodayUi(page),
        (u) => u.speakingTasks.length === 0 && u.allDone === "" && u.alertText.includes("12 月 26 日"),
        6000,
        "CC-4 offline stale guard on /today"
      );

      // 模拟陈旧缓存返回 HTTP 200 的 12/25 已完成快照（其 nextDayAt=2026-12-26T00:00Z <= 当前 00:10Z）：绝不可信！
      mode = "stale-cache";
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await new Promise((r) => setTimeout(r, 450));
      const staleCacheToday = await readTodayUi(page);
      assert.equal(staleCacheToday.speakingTasks.length, 0, `stale cached 12/25 snapshot must NOT be rendered: ${JSON.stringify(staleCacheToday)}`);
      assert.equal(staleCacheToday.allDone, "");
      assert.ok(staleCacheToday.alertText.length > 0, "stale cached response must show stale alert");

      // 恢复真实网络：自动拉取 12/26 新题
      mode = "live";
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      const recoveredToday = await waitFor(
        () => readTodayUi(page),
        (u) => u.alertText === "" && u.speakingTasks.length === 1 && u.speakingTasks[0].status === "todo" && u.cardHeading === "今天的任务",
        6000,
        "CC-4 online auto-recovery to 12/26"
      );
      const tok26 = await freshToken(srvUtc, accUtc);
      const d26Backend = (await apiJson(srvUtc.apiBase, "/v1/coach/today", { token: tok26 })).data.data;
      const d26SpkId = expectedTargetId(d26Backend.tasks.find((t) => t.kind === "speaking"));
      await page.locator(".tasks-card .task.k-speak").first().click();
      await page.waitForFunction(() => location.hash.includes("/speaking/"), { timeout: 5000 });
      const recoveredClick = extractTaskTargetFromHash(await page.evaluate(() => location.hash));
      assert.equal(recoveredClick.id, d26SpkId);
      return { offlineAlert: offlineToday.alertText, staleCacheRejected: true, recoveredClick };
    } finally {
      await page.unroute("**/web/api/**");
      await context.close();
    }
  });

  await runCase("CC-5", "跨时区交错返回（Browser LA vs Server Shanghai）：慢的 12/26 响应晚于 12/27 到达时绝不覆写 12/27 状态", async () => {
    const tPre = "2026-12-26T15:55:00.000Z"; // LA 12/26 07:55, Shanghai 12/26 23:55
    await srvSh.setEpochMs(Date.parse(tPre));
    const { context, page } = await openTzContext(srvSh, {
      browserTz: "America/Los_Angeles",
      initialIso: tPre,
      phone: accSh.phone,
      password: accSh.password,
      startRoute: "/plan"
    });
    let releaseSlow26 = null;
    let holdOnce = true;
    await page.route("**/web/api/v1/coach/today", async (route) => {
      if (holdOnce) {
        holdOnce = false;
        const resp = await route.fetch();
        const body = await resp.body();
        await new Promise((r) => { releaseSlow26 = r; });
        return route.fulfill({ status: resp.status(), headers: resp.headers(), body }).catch(() => {});
      }
      return route.fallback().catch(() => {});
    });
    try {
      // 等待首次 mount 完成后，先发一次慢的 12/26 刷新
      // 注意：因为 route 已挂起首次请求，我们先把 holdOnce 留给 mount 后的 focus
      // 修正：放行当前挂起再重设
      await new Promise((r) => setTimeout(r, 250));
      releaseSlow26?.();
      await waitFor(() => readPlanUi(page), (u) => u.todayCells[0]?.num === "26" && u.speakingTasks.length === 1, 8000, "CC-5 12/26 ready");

      releaseSlow26 = null;
      holdOnce = true;
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await new Promise((r) => setTimeout(r, 250));
      assert.ok(releaseSlow26, "slow 12/26 request should be captured");

      // 跨过 Shanghai 午夜到 2026-12-26T16:05Z（LA 仍 12/26 08:05，Shanghai 已 12/27 00:05！）
      await setSameInstant(srvSh, page, "2026-12-26T16:05:00.000Z");
      await page.evaluate(() => window.__setVisibility("visible"));

      const d27Before = await waitFor(
        () => readPlanUi(page),
        (u) => u.todayCells[0]?.num === "27" && u.selCells[0]?.num === "27" && u.speakingTasks.length === 1,
        6000,
        "CC-5 12/27 fast response"
      );
      const d27Title = d27Before.speakingTasks[0].title;

      // 释放迟到的 12/26 响应
      releaseSlow26();
      await new Promise((r) => setTimeout(r, 450));

      const d27After = await readPlanUi(page);
      assert.equal(d27After.todayCells[0]?.num, "27");
      assert.equal(d27After.selCells[0]?.num, "27");
      assert.equal(d27After.speakingTasks[0]?.title, d27Title);
      return { d27Title, preservedAfterLateOldResponse: true };
    } finally {
      releaseSlow26?.();
      await page.unroute("**/web/api/v1/coach/today");
      await context.close();
    }
  });

  await runCase("CC-6", "跨月跨年（12/31 -> 01/01）与真实夏令时春跳 23h（NY 2026-03-08）及秋回 25h（NY 2026-11-01）前台精确切换", async () => {
    // 6a: 跨月跨年（Tokyo 2027-01-01 08:59:57 vs UTC 2026-12-31 23:59:57 -> UTC 2027-01-01 00:00:01）
    const tYearPre = "2026-12-31T23:59:57.000Z";
    await srvUtc.setEpochMs(Date.parse(tYearPre));
    const ctxYear = await openTzContext(srvUtc, {
      browserTz: "Asia/Tokyo",
      initialIso: tYearPre,
      phone: accUtc.phone,
      password: accUtc.password,
      startRoute: "/plan"
    });
    let yearRolled;
    try {
      await waitFor(() => readPlanUi(ctxYear.page), (u) => u.todayCells[0]?.num === "31" && u.dayTitle.includes("12 月 31 日"), 8000, "CC-6a Dec 31 pre-midnight");
      // 展开整月验证 2026 年 12 月 -> 2027 年 1 月自动切月
      await ctxYear.page.locator(".pl-cal-toggle").click();
      await waitFor(() => readPlanUi(ctxYear.page), (u) => u.calLabel === "2026 年 12 月", 3000, "CC-6a open month Dec 2026");
      yearRolled = await waitFor(
        () => readPlanUi(ctxYear.page),
        (u) => u.calLabel === "2027 年 1 月" && u.todayCells[0]?.num === "1" && u.selCells[0]?.num === "1" && u.dayTitle === "今天",
        8000,
        "CC-6a cross-year foreground rollover to 2027-01-01"
      );
    } finally {
      await ctxYear.context.close();
    }

    // 6b: 夏令时春跳（23h 日）：Server TZ=America/New_York，2026-03-08 02:00->03:00，当日午夜边界是 2026-03-09T04:00:00.000Z（而非 05:00Z）
    const srvNy = await startTzWebServer({
      serverTz: "America/New_York",
      initialIso: "2026-03-08T12:00:00.000Z",
      mediaRoot,
      packsJsonFile,
      tls,
      label: "ny-dst"
    });
    servers.push(srvNy);
    const accNy = await setupAccount(srvNy, "19900047003", 2);

    const tSpringPre = "2026-03-09T03:59:57.000Z"; // NY: 2026-03-08 23:59:57 EDT; Tokyo: 2026-03-09 12:59:57
    await srvNy.setEpochMs(Date.parse(tSpringPre));
    const ctxSpring = await openTzContext(srvNy, {
      browserTz: "Asia/Tokyo",
      initialIso: tSpringPre,
      phone: accNy.phone,
      password: accNy.password,
      startRoute: "/today"
    });
    let springRolled;
    try {
      const springBefore = await waitFor(
        () => readTodayUi(ctxSpring.page),
        (u) => u.cardHeading.includes("3 月 8 日") && u.speakingTasks.length === 1,
        8000,
        "CC-6b DST spring-forward pre-midnight (NY 3/8 23:59:57 EDT)"
      );
      assert.match(springBefore.heroTitle, /3 月 9 日/);
      springRolled = await waitFor(
        () => readTodayUi(ctxSpring.page),
        (u) => u.cardHeading === "今天的任务" && u.dateBadge === "3 月 9 日" && u.statusText === "",
        8000,
        "CC-6b DST spring-forward exact 04:00Z rollover to 3/9"
      );
    } finally {
      await ctxSpring.context.close();
    }

    // 6c: 夏令时秋回（25h 日）：Server TZ=America/New_York，2026-11-01 02:00->01:00，当日午夜边界是 2026-11-02T05:00:00.000Z（在 04:00Z 时绝不能提前切换！）
    const srvNyFall = await startTzWebServer({
      serverTz: "America/New_York",
      initialIso: "2026-11-01T12:00:00.000Z",
      mediaRoot,
      packsJsonFile,
      tls,
      label: "ny-dst-fall"
    });
    servers.push(srvNyFall);
    const accNyFall = await setupAccount(srvNyFall, "19900047004", 2);

    // 2026-11-02T04:05:00Z：在 EDT 下本已是午夜后，但因秋回 25h 日，NY EST 仍为 2026-11-01 23:05！
    const tFallHold = "2026-11-02T04:05:00.000Z";
    await srvNyFall.setEpochMs(Date.parse(tFallHold));
    const ctxFall = await openTzContext(srvNyFall, {
      browserTz: "Asia/Tokyo",
      initialIso: tFallHold,
      phone: accNyFall.phone,
      password: accNyFall.password,
      startRoute: "/today"
    });
    let fallBefore, fallRolled;
    try {
      fallBefore = await waitFor(
        () => readTodayUi(ctxFall.page),
        (u) => u.cardHeading.includes("11 月 1 日") && u.speakingTasks.length === 1 && u.alertText === "",
        8000,
        "CC-6c DST fall-back 04:05Z must stay on 11/1"
      );
      // 推进至 2026-11-02T04:59:57Z -> 05:00:01Z：前台在真正 25h 边界切换到 11/2
      await setSameInstant(srvNyFall, ctxFall.page, "2026-11-02T04:59:57.000Z");
      await ctxFall.page.reload({ waitUntil: "domcontentloaded" });
      await waitFor(() => readTodayUi(ctxFall.page), (u) => u.cardHeading.includes("11 月 1 日"), 8000, "CC-6c DST fall-back 04:59:57Z");
      fallRolled = await waitFor(
        () => readTodayUi(ctxFall.page),
        (u) => u.cardHeading === "今天的任务" && u.dateBadge === "11 月 2 日" && u.statusText === "",
        8000,
        "CC-6c DST fall-back exact 05:00Z rollover to 11/2"
      );
    } finally {
      await ctxFall.context.close();
    }

    return {
      crossYearCalLabel: yearRolled.calLabel,
      springRolledDate: springRolled.dateBadge,
      fallHeldAt0405Z: fallBefore.cardHeading,
      fallRolledDate: fallRolled.dateBadge
    };
  });

  const summary = {
    runAt: new Date().toISOString(),
    rebuilt,
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    results
  };
  writeFileSync(EVIDENCE_FILE, JSON.stringify(summary, null, 2) + "\n", "utf8");
  console.log(`COACH CALENDAR E2E SUMMARY: ${summary.passed}/${summary.total} passed (evidence: ${EVIDENCE_FILE})`);
  if (summary.failed > 0) process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  for (const s of servers) await s.close().catch(() => {});
  rmSync(RUN_DIR, { recursive: true, force: true });
}
