#!/usr/bin/env node
/**
 * 50-vocab-study 真实无头 Chromium（--disable-gpu）键盘与窄屏（390x844 触控）回环 E2E 回归脚本
 *
 * 特点：
 * - 独立构建到 TMPDIR/dist-web-50（绝不覆盖共享 dist）
 * - 真实 webapi/server.mjs 回环服务 + 46 合成 6 词词书 + 临时合成账号 + 分账号 SQLite 对照
 * - 严格拦截外网请求（仅允许 loopback/data/blob），禁 GPU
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
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");
const TMP_ROOT = process.env.TMPDIR || resolve(WORK_ROOT, "t50");
const RUN_DIR = join(TMP_ROOT, `e2e-${Date.now()}-${process.pid}`);
const DIST_DIR = join(TMP_ROOT, "dist-web-50");
const HOME_DIR = join(TMP_ROOT, "home-50");
const CACHE_DIR = join(HOME_DIR, ".cache");
const EVIDENCE_FILE = process.env.VOCAB50_E2E_EVIDENCE || join(WORK_ROOT, "jobs/50-vocab-study/evidence/after/browser-e2e.json");

process.env.TMPDIR = TMP_ROOT;
process.env.HOME = HOME_DIR;
process.env.XDG_CACHE_HOME = CACHE_DIR;

for (const d of [TMP_ROOT, RUN_DIR, HOME_DIR, CACHE_DIR, dirname(EVIDENCE_FILE)]) {
  mkdirSync(d, { recursive: true, mode: 0o700 });
}

const { buildWebapiSynthVocabPack, SYNTH_BOOK_ID } = await import(resolve(FRONTEND_DIR, "tests/vocab-review/synth-vocab-book.mjs"));
const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));
const { chromium } = await import(resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs"));

async function findFreeStagingPort() {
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
  throw new Error("No free staging port in 39100-39899");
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
  const marker = join(DIST_DIR, ".built-50");
  if (existsSync(join(DIST_DIR, "index.html")) && existsSync(marker) && process.env.VOCAB50_REBUILD !== "1") {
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
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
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
  if (!existsSync(file)) return { exists: false, cards: [], logs: [], kv: { settings: null, checkins: null, stars: null } };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const cards = db.prepare("SELECT id, data FROM vocab_cards ORDER BY id").all().map((r) => ({ id: r.id, card: JSON.parse(r.data) }));
    const logs = db.prepare("SELECT seq, entry_id, book, at, kind, mode, rating, correct, ms FROM vocab_log ORDER BY seq").all().map((r) => ({
      seq: Number(r.seq), id: r.entry_id, book: r.book, at: r.at, kind: r.kind, mode: r.mode,
      rating: r.rating, correct: r.correct == null ? null : Boolean(r.correct), ms: r.ms
    }));
    const kv = {};
    for (const k of ["vocab:settings", "vocab:checkins", "vocab:stars"]) {
      const row = db.prepare("SELECT v FROM kv WHERE k=?").get(k);
      kv[k.slice("vocab:".length)] = row ? JSON.parse(row.v) : null;
    }
    return { exists: true, cards, logs, kv };
  } finally {
    db.close();
  }
}

function dayKeyLocal(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function waitForFn(fn, timeoutMs = 6000, stepMs = 40, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const results = [];
async function runCase(id, title, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ id, title, pass: true, ms: Date.now() - t0, detail });
    console.log(`PASS [${id}] ${title} (${Date.now() - t0}ms)`);
  } catch (err) {
    results.push({ id, title, pass: false, ms: Date.now() - t0, error: err?.message || String(err) });
    console.error(`FAIL [${id}] ${title}: ${err?.message || err}`);
  }
}

let apiServer = null;
let proxy = null;
let browser = null;

try {
  const rebuilt = ensureWebBuild();
  const { mediaRoot, refs } = await buildWebapiSynthVocabPack(join(RUN_DIR, "pack-build"));
  const apiPort = await findFreeStagingPort();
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

  let userSeq = 0;
  async function registerAndLoginBrowser({ viewport, hasTouch = false, seed }) {
    userSeq += 1;
    const phone = `1990005000${userSeq}`;
    const password = `Vocab50User!${userSeq}`;
    const reg = await apiJson(apiBase, "/v1/auth/register", {
      method: "POST",
      headers: { "X-Auth-Mode": "bearer" },
      body: { phone, password, confirmPassword: password, deviceId: `dev-50-${userSeq}`, deviceName: "HeadlessVocab50" }
    });
    assert.equal(reg.status, 201, `register failed: ${JSON.stringify(reg)}`);
    const userId = reg.data.user.id;
    const token = reg.data.accessToken;

    if (seed?.settings) {
      assert.equal((await apiJson(apiBase, "/local/vocab/kv/settings", { method: "PUT", token, body: { value: seed.settings } })).status, 200);
    }
    if (seed?.checkins !== undefined) {
      assert.equal((await apiJson(apiBase, "/local/vocab/kv/checkins", { method: "PUT", token, body: { value: seed.checkins } })).status, 200);
    }
    if (seed?.cards?.length) {
      assert.equal((await apiJson(apiBase, "/local/vocab/cards", { method: "PUT", token, body: { cards: seed.cards } })).status, 200);
    }
    if (seed?.logs?.length) {
      assert.equal((await apiJson(apiBase, "/local/vocab/log", { method: "POST", token, body: { events: seed.logs } })).status, 200);
    }

    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport,
      hasTouch
    });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(proxy.origin) || url.startsWith("data:") || url.startsWith("blob:")) {
        return route.continue().catch(() => {});
      }
      return route.abort("blockedbyclient").catch(() => {});
    });
    await context.addInitScript(() => {
      try {
        localStorage.setItem("trainer.web.nosw", "1");
        localStorage.setItem("trainer.debug", "1");
      } catch {}
    });

    const page = await context.newPage();
    const apiWrites = [];
    page.on("request", (req) => {
      const m = req.method();
      const u = req.url();
      if (m !== "GET" && u.includes("/vocab/")) {
        apiWrites.push({ method: m, path: new URL(u).pathname });
      }
    });

    // 通过应用内真实登录入口建立 Cookie + authState 会话
    await page.goto(`${proxy.origin}/web/#/login`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.trainer?.account?.login), { timeout: 10000 });
    const loginRes = await page.evaluate(async ({ p, pw }) => {
      return window.trainer.account.login({ phone: p, password: pw });
    }, { p: phone, pw: password });
    assert.equal(loginRes?.ok, true, `browser login failed: ${JSON.stringify(loginRes)}`);

    return { context, page, userId, apiWrites };
  }

  // ------------------------------------------------------------------ BE-01
  await runCase("BE-01", "真实 Chromium 窄屏 390x844 触控：同帧连击「斩」不误斩下一词、不误挡合法下一题、无横向溢出且重开一致", async () => {
    const { context, page, userId } = await registerAndLoginBrowser({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      seed: {
        settings: { book: SYNTH_BOOK_ID, newPerDay: 4, reviewCap: 200, accent: "en-GB", autoPlay: false },
        checkins: []
      }
    });
    try {
      await page.goto(`${proxy.origin}/web/#/vocab/study?mode=new`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("button.opt4", { timeout: 8000 });

      const vq1 = await page.evaluate(() => window.__vq?.());
      assert.equal(vq1?.kind, "q");
      const w1 = vq1.word;

      // 触控点击正确选项
      await page.locator("button.opt4").nth(vq1.ok).tap();
      await page.waitForSelector("button.rate.kill", { timeout: 6000 });

      // 验证窄屏布局无横向溢出且 2×2 评分按钮可见
      const layout = await page.evaluate(() => {
        const bar = document.querySelector(".rate-bar");
        const killRect = document.querySelector("button.rate.kill")?.getBoundingClientRect();
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
          rateBarDisplay: bar ? getComputedStyle(bar).display : "",
          killVisible: Boolean(killRect && killRect.width > 40 && killRect.height >= 44)
        };
      });
      assert.equal(layout.overflowX, false, `unexpected narrow-screen overflow: ${JSON.stringify(layout)}`);
      assert.equal(layout.killVisible, true);

      // 同帧双连击「斩」+ 混点「认识」（真实浏览器内同帧触发）
      await page.evaluate(() => {
        const killBtn = document.querySelector("button.rate.kill");
        const r3Btn = document.querySelector("button.rate.r3");
        killBtn?.click();
        killBtn?.click();
        r3Btn?.click();
      });

      await page.waitForSelector("button.opt4", { timeout: 6000 });
      const vq2 = await page.evaluate(() => window.__vq?.());
      assert.equal(vq2?.kind, "q");
      assert.notEqual(vq2?.word, w1);
      assert.equal(vq2?.answered, false);
      const w2 = vq2.word;

      // 立即合法触控作答第 2 词并自评「认识」（验证不误挡合法下一题）
      await page.locator("button.opt4").nth(vq2.ok).tap();
      await page.waitForSelector("button.rate.r3", { timeout: 6000 });
      const vq2Card = await page.evaluate(() => window.__vq?.());
      assert.equal(vq2Card?.word, w2);
      await page.locator("button.rate.r3").tap();
      await page.waitForSelector("button.opt4", { timeout: 6000 });

      // 第 3 词未看详情卡时点击退出并确认
      await page.locator("button.exit-btn").tap();
      const confirmBtn = page.locator("button", { hasText: /^退出$/ }).last();
      await confirmBtn.waitFor({ state: "visible", timeout: 4000 });
      await confirmBtn.tap();
      await page.waitForURL(/#\/vocab(\?|$)/, { timeout: 6000 });

      // 等待写入 SQLite
      await waitForFn(() => {
        const db = readWebUserDb(stateDir, userId);
        return db.logs.filter((l) => l.kind === "kill").length === 1 && db.logs.filter((l) => l.kind === "new").length === 1;
      }, 6000, 50, "BE-01 SQLite kill+new");

      // 刷新重开页面对照 UI 与 SQLite（等待 loadVocab 完成，避免读到加载前默认值 0 / 20）
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => {
        const b = document.querySelector(".vh-nums > div b")?.textContent?.trim() || "";
        return !document.querySelector(".skel") && b.endsWith("/ 4");
      }, { timeout: 8000 });
      const reopenUi = await page.evaluate(() => {
        const nums = [...document.querySelectorAll(".vh-nums > div")];
        return {
          learnedRaw: nums[0]?.querySelector("b")?.textContent?.trim() || "",
          reviewLeftRaw: nums[1]?.querySelector("b")?.textContent?.trim() || ""
        };
      });
      const db = readWebUserDb(stateDir, userId);
      const killedIds = db.cards.filter((c) => c.card.mastered).map((c) => c.id);
      const learnedIds = db.cards.filter((c) => !c.card.mastered).map((c) => c.id);
      assert.deepEqual(killedIds, [`v46-${w1}`]);
      assert.deepEqual(learnedIds, [`v46-${w2}`]);
      assert.equal(reopenUi.learnedRaw, "2 / 4");

      return { layout, killedIds, learnedIds, reopenUi };
    } finally {
      await context.close();
    }
  });

  // ------------------------------------------------------------------ BE-02
  await runCase("BE-02", "真实 Chromium 键盘路径：首次复习 meaning 答错焦点回车看详情不跳卡 -> 补考 -> 完成最后任务打卡、离页不重复且重开一致", async () => {
    const todayIso = new Date().toISOString();
    const { context, page, userId, apiWrites } = await registerAndLoginBrowser({
      viewport: { width: 1280, height: 800 },
      hasTouch: false,
      seed: {
        settings: { book: SYNTH_BOOK_ID, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false },
        checkins: [],
        cards: [
          makeDueCard("v46-almond", SYNTH_BOOK_ID, { reps: 1 }),
          ...["v46-beacon", "v46-canyon", "v46-drizzle", "v46-ember", "v46-falcon"].map((id) =>
            makeDueCard(id, SYNTH_BOOK_ID, { reps: 2, due: new Date(Date.now() + 5 * 86400_000).toISOString() })
          )
        ],
        logs: [{ id: "v46-beacon", book: SYNTH_BOOK_ID, at: todayIso, kind: "new", mode: "group", rating: 3, correct: null, ms: null }]
      }
    });
    try {
      await page.goto(`${proxy.origin}/web/#/vocab/study?mode=review`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("button.opt4", { timeout: 8000 });
      apiWrites.length = 0;

      const vq1 = await page.evaluate(() => window.__vq?.());
      assert.equal(vq1?.t, "meaning");
      const wrongDigit = String(((vq1.ok + 1) % 4) + 1);

      // 键盘数字键答错
      await page.keyboard.press(wrongDigit);
      const detailBtn = page.locator("button", { hasText: "看详情" });
      await detailBtn.waitFor({ state: "visible", timeout: 4000 });

      // 真实浏览器聚焦「看详情」按钮后按 Enter：验证不会因 onKey + 原生 click 双触发跳过详情卡！
      await detailBtn.focus();
      await page.keyboard.press("Enter");
      await page.waitForSelector(".vs-card", { timeout: 4000 });
      const cardState = await page.evaluate(() => ({
        vq: window.__vq?.(),
        cardText: document.querySelector(".vs-card")?.textContent || "",
        hasKill: Boolean(document.querySelector("button.rate.kill"))
      }));
      assert.equal(cardState.vq?.kind, "card");
      assert.ok(cardState.cardText.toLowerCase().includes("almond"));
      assert.equal(cardState.hasKill, false);

      // 聚焦「继续」按钮按 Enter 进入末尾补考题
      const contBtn = page.locator("button", { hasText: "继续" });
      await contBtn.focus();
      await page.keyboard.press("Enter");
      await page.waitForSelector(".q-type .tag.warn", { timeout: 4000 });
      const retryTag = await page.locator(".q-type .tag.warn").textContent();
      assert.equal(retryTag?.trim(), "再考一次");

      // 键盘数字键答对补考 -> finish 页展示「今日已打卡」
      const vqRetry = await page.evaluate(() => window.__vq?.());
      await page.keyboard.press(String(vqRetry.ok + 1));
      await page.waitForSelector(".end-head", { timeout: 5000 });
      const finishText = (await page.locator(".end-head").textContent()) || "";
      assert.ok(finishText.includes("今日已打卡"), `expected checkin text, got: ${finishText}`);

      // 等待落库
      const todayK = dayKeyLocal();
      await waitForFn(() => {
        const db = readWebUserDb(stateDir, userId);
        return db.logs.filter((l) => l.kind === "review").length === 1
          && db.logs.filter((l) => l.kind === "test").length === 1
          && Array.isArray(db.kv.checkins) && db.kv.checkins.includes(todayK);
      }, 6000, 50, "BE-02 SQLite checkin + review + test");

      const checkinWritesBeforeLeave = apiWrites.filter((w) => w.method === "PUT" && w.path.endsWith("/vocab/kv/checkins")).length;
      assert.equal(checkinWritesBeforeLeave, 1);

      // 按 Escape 离开 finish 页回首页，验证离页不重复打卡
      await page.keyboard.press("Escape");
      await page.waitForURL(/#\/vocab(\?|$)/, { timeout: 6000 });
      await page.waitForTimeout(250);
      const checkinWritesAfterLeave = apiWrites.filter((w) => w.method === "PUT" && w.path.endsWith("/vocab/kv/checkins")).length;
      assert.equal(checkinWritesAfterLeave, 1);

      // 刷新重开页面对照首页 UI 与 SQLite
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => Boolean(document.querySelector(".vh-done-tag")), { timeout: 8000 });
      const reopenUi = await page.evaluate(() => {
        const nums = [...document.querySelectorAll(".vh-nums > div")];
        return {
          reviewLeft: Number(nums[1]?.querySelector("b")?.textContent?.trim() || "-1"),
          checkedInBadge: Boolean(document.querySelector(".vh-done-tag"))
        };
      });
      const db = readWebUserDb(stateDir, userId);
      const almond = db.cards.find((c) => c.id === "v46-almond")?.card;
      assert.equal(reopenUi.reviewLeft, 0);
      assert.equal(reopenUi.checkedInBadge, true);
      assert.equal(almond?.reps, 2);
      assert.equal(almond?.lapses, 1);
      assert.equal(db.logs.filter((l) => l.kind === "review").length, 1);
      assert.equal(db.logs.filter((l) => l.kind === "test").length, 1);
      assert.deepEqual(db.kv.checkins, [todayK]);

      return { finishText: finishText.trim(), checkinWritesBeforeLeave, checkinWritesAfterLeave, reopenUi, almondReps: almond.reps };
    } finally {
      await context.close();
    }
  });

  // ------------------------------------------------------------------ BE-03
  await runCase("BE-03", "真实 Chromium 未达标不误报：仍有未学新词时完成全部复习不打卡、不发 checkins 请求且重开一致", async () => {
    const { context, page, userId, apiWrites } = await registerAndLoginBrowser({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      seed: {
        settings: { book: SYNTH_BOOK_ID, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false },
        checkins: [],
        cards: [makeDueCard("v46-almond", SYNTH_BOOK_ID, { reps: 1 })]
      }
    });
    try {
      await page.goto(`${proxy.origin}/web/#/vocab/study?mode=review`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("button.opt4", { timeout: 8000 });
      apiWrites.length = 0;

      const vq = await page.evaluate(() => window.__vq?.());
      await page.locator("button.opt4").nth(vq.ok).tap();
      await page.waitForSelector(".end-head", { timeout: 5000 });
      const finishText = (await page.locator(".end-head").textContent()) || "";
      assert.equal(finishText.includes("今日已打卡"), false, `unexpected checkin text: ${finishText}`);

      await waitForFn(() => readWebUserDb(stateDir, userId).logs.filter((l) => l.kind === "review").length === 1, 6000, 50, "BE-03 review log");
      const checkinWrites = apiWrites.filter((w) => w.method === "PUT" && w.path.endsWith("/vocab/kv/checkins")).length;
      assert.equal(checkinWrites, 0);

      await page.goto(`${proxy.origin}/web/#/vocab`, { waitUntil: "domcontentloaded" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => {
        const nums = [...document.querySelectorAll(".vh-nums > div")];
        return nums.length >= 2 && nums[1].querySelector("b")?.textContent?.trim() === "0";
      }, { timeout: 8000 });
      const reopenUi = await page.evaluate(() => {
        const nums = [...document.querySelectorAll(".vh-nums > div")];
        return {
          reviewLeft: Number(nums[1]?.querySelector("b")?.textContent?.trim() || "-1"),
          checkedInBadge: Boolean(document.querySelector(".vh-done-tag"))
        };
      });
      const db = readWebUserDb(stateDir, userId);
      assert.equal(reopenUi.reviewLeft, 0);
      assert.equal(reopenUi.checkedInBadge, false);
      assert.deepEqual(db.kv.checkins, []);

      return { finishText: finishText.trim(), checkinWrites, reopenUi };
    } finally {
      await context.close();
    }
  });

  const summary = {
    ranAt: new Date().toISOString(),
    rebuilt,
    distDir: DIST_DIR,
    passed: results.filter((r) => r.pass).length,
    total: results.length,
    results
  };
  writeFileSync(EVIDENCE_FILE, JSON.stringify(summary, null, 2) + "\n");
  console.log(`\nSummary: ${summary.passed}/${summary.total} passed -> ${EVIDENCE_FILE}`);
  process.exitCode = summary.passed === summary.total ? 0 : 1;
} finally {
  try { await browser?.close(); } catch {}
  try { await apiServer?.close(); } catch {}
  try { await proxy?.close(); } catch {}
  try { rmSync(RUN_DIR, { recursive: true, force: true }); } catch {}
}
