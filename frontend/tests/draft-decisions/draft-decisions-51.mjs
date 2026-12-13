#!/usr/bin/env node
/**
 * 51-draft-decisions 真实临时 webapi SQLite + 双独立无头 Chromium（含 375×812 窄屏与键盘验证）
 *
 * 复用只读 ../web-resume/fixtures.mjs：
 * - C51-1: 窄屏 375×812 双端联测 — remote-clear-vs-unsynced-local 明确提示与无溢出，online/切后台/保存退出均 0 PUT，
 *          设置页展示 1 份冲突并直达对应草稿，Escape 关闭放弃确认，确认放弃 0 PUT 且完整保留 Device 2 后续更新 rev+1
 * - C51-2: 窄屏 375×812 双端联测 — stale-clear-remote-updated 遇 409 后前往设置页看到 1 份冲突并直达对应草稿，
 *          明确提示对方新稿仍在且不被 TimerSetup 遮挡，点击「拉取云端最新草稿」恢复对方新稿并清零冲突
 * - C51-3: 窄屏 375×812 本地清稿失败 — 交卷成功但本机副本未清（明确区分交卷成功与未清、禁重复提交、恢复后重试清理跳解析、SQLite 仅 1 次交卷），
 *          以及 LibraryView 重新开始清稿失败时留在题库页不进入 fresh=1
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  ACCOUNT_A,
  READING_UNIT_ID,
  buildSyntheticPack,
  createLoopbackCert,
  ensureIsolatedWebBuild,
  findFreeStagingPort,
  inspectUserDb,
  startHttpsProxy
} from "../web-resume/fixtures.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");

const TMP_BASE = process.env.TMPDIR || join(WORK_ROOT, "t51");
const HOME_BASE = join(TMP_BASE, "home");
const CACHE_BASE = join(HOME_BASE, ".cache");
const EVIDENCE_DIR = process.env.DRAFT_DECISIONS_EVIDENCE_DIR || join(WORK_ROOT, "jobs/51-draft-decisions/evidence/chromium-51");

process.env.TMPDIR = TMP_BASE;
process.env.HOME = HOME_BASE;
process.env.XDG_CACHE_HOME = CACHE_BASE;

mkdirSync(TMP_BASE, { recursive: true, mode: 0o700 });
mkdirSync(HOME_BASE, { recursive: true, mode: 0o700 });
mkdirSync(CACHE_BASE, { recursive: true, mode: 0o700 });
mkdirSync(EVIDENCE_DIR, { recursive: true });

const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");
const RUN_ID = `dd51-${Date.now()}-${process.pid}`;
const RUN_ROOT = join(TMP_BASE, RUN_ID);
mkdirSync(RUN_ROOT, { recursive: true, mode: 0o700 });

const activeCleanups = new Set();
let cleaningUp = false;

async function runAllCleanups() {
  if (cleaningUp) return;
  cleaningUp = true;
  for (const fn of [...activeCleanups].reverse()) {
    try { await fn(); } catch { /* ignore */ }
    activeCleanups.delete(fn);
  }
  try { rmSync(RUN_ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, async () => {
    await runAllCleanups();
    process.exit(2);
  });
}

function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/home/liuyibo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForCondition(fn, { timeoutMs = 12000, intervalMs = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await sleep(intervalMs);
  }
  throw new Error(`Timeout waiting for ${label} (${timeoutMs}ms), last=${JSON.stringify(lastVal)}`);
}

function countUserAttempts(stateDir, userId) {
  const dbPath = join(stateDir, "learn", `${String(userId)}.sqlite`);
  if (!existsSync(dbPath)) return 0;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM attempts").get();
    return Number(row?.n || 0);
  } finally {
    db.close();
  }
}

function makeClockSkewInitScript() {
  return (delta) => {
    if (!delta) return;
    const OrigDate = window.Date;
    const origNow = OrigDate.now.bind(OrigDate);
    function SkewedDate(...args) {
      if (new.target) {
        if (args.length === 0) return new OrigDate(origNow() + delta);
        return new OrigDate(...args);
      }
      return new OrigDate(origNow() + delta).toString();
    }
    SkewedDate.prototype = OrigDate.prototype;
    Object.setPrototypeOf(SkewedDate, OrigDate);
    SkewedDate.now = () => origNow() + delta;
    SkewedDate.parse = OrigDate.parse.bind(OrigDate);
    SkewedDate.UTC = OrigDate.UTC.bind(OrigDate);
    window.Date = SkewedDate;
  };
}

const FETCH_OBSERVER_INIT_SCRIPT = () => {
  if (window.__dd51Installed) return;
  window.__dd51Installed = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const urlStr = typeof input === "string" ? input : input?.url || "";
    if (urlStr.includes("/web/api/v1/learning/records/")) {
      let path = urlStr;
      try { path = new URL(urlStr, location.origin).pathname; } catch { /* ignore */ }
      const method = String(init?.method || (typeof input !== "string" && input?.method) || "GET").toUpperCase();
      let meta = {};
      if (typeof init?.body === "string") {
        try {
          const j = JSON.parse(init.body);
          meta = { baseRevision: j.baseRevision, isDelete: j.data === null, answers: j.data?.answers ?? null };
        } catch { /* ignore */ }
      }
      return origFetch(input, init).then(
        (res) => {
          console.debug("__DD51_TRACE__" + JSON.stringify({ method, path, status: res.status, ...meta }));
          return res;
        },
        (err) => {
          console.debug("__DD51_TRACE__" + JSON.stringify({ method, path, error: String(err?.message || err), ...meta }));
          throw err;
        }
      );
    }
    return origFetch(input, init);
  };
};

function attachTrace(page, label, collector) {
  page.on("console", (msg) => {
    const t = msg.text();
    if (t.startsWith("__DD51_TRACE__")) {
      try { collector.push({ dev: label, ...JSON.parse(t.slice("__DD51_TRACE__".length)) }); } catch { /* ignore */ }
    }
  });
}

async function loginViaUi(page, origin, { phone, password }) {
  await page.goto(`${origin}/web/#/login`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForSelector('input[name="phone"]', { timeout: 20000 });
  } catch (err) {
    const info = await page.evaluate(() => ({ href: location.href, text: (document.body?.innerText || "").slice(0, 200) })).catch(() => ({}));
    throw new Error(`loginViaUi timeout: ${JSON.stringify(info)} :: ${err?.message || err}`);
  }
  await page.fill('input[name="phone"]', phone);
  await page.fill('input[name="password"]', password);
  await page.click('button.wl-go[type="submit"]');
  await waitForCondition(
    async () => {
      const h = await page.evaluate(() => location.hash);
      return h && !h.startsWith("#/login");
    },
    { timeoutMs: 12000, label: `login ${phone}` }
  );
}

async function openReadingExam(page, origin, unitId, { start = true } = {}) {
  await page.goto(`${origin}/web/#/exam/${unitId}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".exam", { timeout: 15000 });
  if (start) {
    const startBtn = page.locator("button.btn.primary", { hasText: "开始考试" });
    await startBtn.waitFor({ state: "visible", timeout: 15000 });
    const untimedBtn = page.locator("button.ts-card", { hasText: "不计时" });
    if (await untimedBtn.isVisible().catch(() => false)) await untimedBtn.click();
    await startBtn.click();
    await startBtn.waitFor({ state: "hidden", timeout: 10000 });
  }
  await page.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });
}

async function setBlankInput(page, qNum, value) {
  const loc = page.locator(`input.blank-input[data-q="${qNum}"]`);
  await loc.waitFor({ state: "visible", timeout: 10000 });
  await loc.fill(value);
}

async function checkLayout(page, selector) {
  return page.evaluate((sel) => {
    const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const el = sel ? document.querySelector(sel) : null;
    const rect = el ? el.getBoundingClientRect() : null;
    return {
      vw: window.innerWidth,
      docOverflow,
      visible: Boolean(rect && rect.width > 0 && rect.height > 0),
      elRightOverflow: rect ? Math.round(rect.right - window.innerWidth) : 0
    };
  }, selector);
}

async function main() {
  const chromiumExecutable = findChromiumExecutable();
  if (!chromiumExecutable || !existsSync(PLAYWRIGHT_ENTRY)) {
    console.error("Missing Chromium or Playwright.");
    process.exit(2);
  }
  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));

  const distWebDir = join(TMP_BASE, "dist-web-51");
  const buildInfo = ensureIsolatedWebBuild(FRONTEND_DIR, distWebDir, {
    TMPDIR: TMP_BASE,
    HOME: HOME_BASE,
    XDG_CACHE_HOME: CACHE_BASE,
    WEB_RESUME_REBUILD: "1"
  });
  const packInfo = await buildSyntheticPack(CANDIDATE_DIR, RUN_ROOT);
  const tls = createLoopbackCert(join(RUN_ROOT, "tls"));

  const useNewHeadless = chromiumExecutable.endsWith("/chrome");
  let caseSeq = 0;

  async function withDualDeviceStack(caseId, { dev1ClockOffsetMs = 0, dev2ClockOffsetMs = 0, dev1Viewport = { width: 375, height: 812 } } = {}, fn) {
    const stateDir = join(TMP_BASE, `dd${++caseSeq}`);
    const caseRoot = join(RUN_ROOT, caseId);
    const accountsDir = join(caseRoot, "accounts");
    const prof1 = join(caseRoot, "dev1-profile");
    const prof2 = join(caseRoot, "dev2-profile");
    rmSync(stateDir, { recursive: true, force: true });
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    mkdirSync(accountsDir, { recursive: true, mode: 0o700 });
    mkdirSync(prof1, { recursive: true, mode: 0o700 });
    mkdirSync(prof2, { recursive: true, mode: 0o700 });

    const runStartMs = Date.now();
    const webApiPort = await findFreeStagingPort();
    let webapi = null;
    let proxy = null;
    let ctx1 = null;
    let ctx2 = null;

    const cleanup = async () => {
      if (ctx1) { const c = ctx1; ctx1 = null; await c.close().catch(() => {}); }
      if (ctx2) { const c = ctx2; ctx2 = null; await c.close().catch(() => {}); }
      if (proxy) { const p = proxy; proxy = null; await p.close().catch(() => {}); }
      if (webapi) { const w = webapi; webapi = null; await w.close().catch(() => {}); }
      try { rmSync(stateDir, { recursive: true, force: true }); } catch { /* ignore */ }
    };
    activeCleanups.add(cleanup);

    try {
      let accountsRef = null;
      proxy = await startHttpsProxy({
        tls,
        targetPort: webApiPort,
        resolveCookieUser: (token) => {
          if (!accountsRef || !token) return null;
          try { return String(accountsRef.verifyAccessToken(token).user.id); } catch { return "expired"; }
        },
        getRunStartMs: () => runStartMs
      });
      webapi = await startWebApi({
        stateDir,
        accountsDir,
        mediaRoot: packInfo.mediaRoot,
        packs: packInfo.refs,
        port: webApiPort,
        origin: proxy.origin,
        basePath: "/web",
        staticRoot: distWebDir,
        env: { ...process.env, BANK_REGISTER_IP_DAY: "50", BANK_REGISTER_DEVICE_DAY: "50" }
      });
      accountsRef = webapi.accounts;

      const regA = await webapi.accounts.register(
        { phone: ACCOUNT_A.phone, password: ACCOUNT_A.password, deviceId: `dev-51-${caseId}`, deviceName: "DD51 A" },
        "127.0.0.0/8"
      );
      const userAId = String(regA.body.user.id);

      const baseLaunch = {
        executablePath: chromiumExecutable,
        headless: true,
        ignoreHTTPSErrors: true,
        serviceWorkers: "block",
        args: [
          ...(useNewHeadless ? ["--headless=new"] : []),
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--ignore-certificate-errors",
          "--autoplay-policy=no-user-gesture-required",
          "--disable-background-timer-throttling",
          "--disable-renderer-backgrounding"
        ],
        env: { ...process.env, TMPDIR: TMP_BASE, HOME: HOME_BASE, XDG_CACHE_HOME: CACHE_BASE }
      };

      ctx1 = await chromium.launchPersistentContext(prof1, { ...baseLaunch, viewport: dev1Viewport });
      ctx2 = await chromium.launchPersistentContext(prof2, { ...baseLaunch, viewport: { width: 1280, height: 800 } });
      if (dev1ClockOffsetMs) await ctx1.addInitScript(makeClockSkewInitScript(), dev1ClockOffsetMs);
      if (dev2ClockOffsetMs) await ctx2.addInitScript(makeClockSkewInitScript(), dev2ClockOffsetMs);
      await ctx1.addInitScript(FETCH_OBSERVER_INIT_SCRIPT);
      await ctx2.addInitScript(FETCH_OBSERVER_INIT_SCRIPT);

      return await fn({ origin: proxy.origin, proxy, stateDir, ctx1, ctx2, userAId });
    } finally {
      await cleanup();
      activeCleanups.delete(cleanup);
    }
  }

  const results = [];
  const traces = {};

  async function runCase(id, title, opts, runner) {
    const t0 = Date.now();
    try {
      const out = await withDualDeviceStack(id, opts, runner);
      const passed = out.checks.every((c) => c.pass);
      results.push({ id, title, status: passed ? "PASS" : "FAIL", durationMs: Date.now() - t0, checks: out.checks, summary: out.summary });
      if (out.trace) traces[id] = out.trace;
    } catch (err) {
      results.push({ id, title, status: "ERROR", durationMs: Date.now() - t0, checks: [], summary: { error: String(err?.stack || err?.message || err) } });
    }
  }

  // C51-1: Narrow screen 375x812 remote-clear-vs-unsynced-local -> no implicit selection -> Settings -> Escape -> Discard preserves Device 2's newer rev+1!
  await runCase(
    "C51_1_narrow_remote_clear_conflict_discard_preserves_dev2_subsequent",
    "375×812 窄屏双端 SQLite：冲突不隐式代选，设置页直达，Escape 取消，确认放弃 0 PUT 且不误删 Device 2 后续新稿",
    { dev1ClockOffsetMs: -60_000, dev2ClockOffsetMs: 0, dev1Viewport: { width: 375, height: 812 } },
    async ({ origin, proxy, stateDir, ctx1, ctx2, userAId }) => {
      const trace = [];
      const dev1 = ctx1.pages()[0] || (await ctx1.newPage());
      const dev2 = ctx2.pages()[0] || (await ctx2.newPage());
      attachTrace(dev1, "dev1", trace);
      attachTrace(dev2, "dev2", trace);

      // Device 2 completes and submits -> tombstone rev=2 on server
      await loginViaUi(dev2, origin, ACCOUNT_A);
      await openReadingExam(dev2, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev2, "1", "1924");
      await waitForCondition(async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "1924", { label: "C51-1 dev2 sync" });
      await dev2.click("button.finish");
      const subBtn = dev2.locator("button.btn.primary", { hasText: /^提交$/ });
      await subBtn.waitFor({ state: "visible", timeout: 10000 });
      await subBtn.click();
      await waitForCondition(async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data === null, { label: "C51-1 dev2 submit cleared" });
      const revTomb = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.revision;

      // Device 1 (-60s, 375x812) logs in, drops records, enters & writes local unsynced draft
      await loginViaUi(dev1, origin, ACCOUNT_A);
      proxy.controls.interceptor = (info) => (info.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`) ? { action: "drop" } : null);
      await openReadingExam(dev1, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev1, "1", "LOCAL_CONFLICT_51");
      await sleep(700);

      // Reconnect & reload -> triggers remote-clear-vs-unsynced-local
      proxy.controls.interceptor = null;
      await dev1.reload({ waitUntil: "domcontentloaded" });
      await dev1.waitForSelector(".dcb-wrap", { timeout: 15000 });
      await sleep(800);

      const bannerLayout = await checkLayout(dev1, ".dcb-wrap");
      await dev1.screenshot({ path: join(EVIDENCE_DIR, "c51-1-exam-conflict-375.png") });

      // Implicit events (online, visibilitychange hidden, pagehide, exit save-and-leave) MUST send 0 PUTs
      trace.length = 0;
      await dev1.evaluate(() => {
        window.dispatchEvent(new Event("online"));
        window.dispatchEvent(new Event("pagehide"));
      });
      await sleep(600);
      await dev1.click("button.exit-btn");
      const saveLeaveBtn = dev1.locator("button.btn.primary", { hasText: "保存并" });
      await saveLeaveBtn.waitFor({ state: "visible", timeout: 10000 });
      await saveLeaveBtn.click();
      await sleep(800);
      const putsAfterImplicit = trace.filter((e) => e.dev === "dev1" && e.method === "PUT");
      const serverStillNullAfterImplicit = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data === null;

      // Navigate to Settings -> More Settings (/settings?page=more) on 375x812 -> verify 1 conflict shown & jump back to draft
      await dev1.goto(`${origin}/web/#/settings?page=more`, { waitUntil: "domcontentloaded" });
      await dev1.waitForSelector(".wd-conflicts", { timeout: 15000 });
      const settingsLayout = await checkLayout(dev1, ".wd-conflicts");
      const settingsText = await dev1.locator(".wd-conflicts").textContent();
      await dev1.screenshot({ path: join(EVIDENCE_DIR, "c51-1-settings-conflicts-375.png") });

      await dev1.locator(".wd-conflict-item button", { hasText: "前往处理" }).click();
      await dev1.waitForSelector(".dcb-wrap", { timeout: 15000 });
      const hashAfterJump = await dev1.evaluate(() => location.hash);

      // Meanwhile, Device 2 starts fresh and saves a SUBSEQUENT newer draft revTomb+1!
      await openReadingExam(dev2, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev2, "1", "DEV2_SUBSEQUENT_V3");
      await waitForCondition(
        async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "DEV2_SUBSEQUENT_V3",
        { label: "C51-1 dev2 subsequent draft synced" }
      );
      const revDev2Sub = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.revision;

      // On Device 1: click Discard -> press Escape -> verify NOT deleted -> click Discard -> Confirm!
      trace.length = 0;
      await dev1.locator(".dcb-wrap button", { hasText: "放弃本机草稿" }).click();
      await dev1.waitForSelector('.modal h3:has-text("放弃本机草稿？")', { timeout: 10000 });
      await dev1.keyboard.press("Escape");
      await sleep(300);
      const keptAfterEsc = await dev1.evaluate((uid) => Boolean(localStorage.getItem(`trainer.exam.v1:${uid}`)), READING_UNIT_ID);

      await dev1.locator(".dcb-wrap button", { hasText: "放弃本机草稿" }).click();
      const confirmDiscardBtn = dev1.locator("button.btn.danger", { hasText: "确认放弃本机草稿" });
      await confirmDiscardBtn.waitFor({ state: "visible", timeout: 10000 });
      await confirmDiscardBtn.click();
      await sleep(800);

      const dev1PutsOnDiscard = trace.filter((e) => e.dev === "dev1" && e.method === "PUT");
      const dev1LocalAfterDiscard = await dev1.evaluate((uid) => localStorage.getItem(`trainer.exam.v1:${uid}`), READING_UNIT_ID);
      const serverAfter = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID];

      return {
        checks: [
          { name: "narrow_banner_visible_no_overflow", pass: bannerLayout.visible && bannerLayout.docOverflow <= 2 && bannerLayout.elRightOverflow <= 2, detail: bannerLayout },
          { name: "implicit_online_hide_exit_sent_zero_puts", pass: putsAfterImplicit.length === 0 && serverStillNullAfterImplicit, detail: { putsAfterImplicit, serverStillNullAfterImplicit } },
          { name: "settings_showed_1_conflict_no_overflow_and_navigated_to_draft", pass: Boolean(settingsText?.includes("1 份")) && settingsLayout.docOverflow <= 2 && hashAfterJump.includes(`/exam/${READING_UNIT_ID}`), detail: { settingsText, settingsLayout, hashAfterJump } },
          { name: "keyboard_escape_cancelled_discard_safely", pass: keptAfterEsc === true, detail: { keptAfterEsc } },
          { name: "confirmed_discard_removed_local_sent_0_puts_and_preserved_dev2_subsequent_draft", pass: dev1LocalAfterDiscard === null && dev1PutsOnDiscard.length === 0 && serverAfter?.revision === revDev2Sub && serverAfter?.data?.answers?.["1"] === "DEV2_SUBSEQUENT_V3", detail: { dev1LocalAfterDiscard, dev1PutsOnDiscard, revTomb, revDev2Sub, serverAfter } }
        ],
        summary: { bannerLayout, settingsLayout, putsAfterImplicit: putsAfterImplicit.length, dev1PutsOnDiscard: dev1PutsOnDiscard.length, serverQ1: serverAfter?.data?.answers?.["1"] },
        trace
      };
    }
  );

  // C51-2: Narrow screen 375x812 stale-clear-remote-updated -> Settings -> Navigate -> Pull remote latest draft
  await runCase(
    "C51_2_narrow_stale_clear_settings_to_pull_remote",
    "375×812 窄屏双端 SQLite：过时清稿 409 后从设置页直达草稿，明确对方新稿仍在并拉取恢复",
    { dev1Viewport: { width: 375, height: 812 } },
    async ({ origin, stateDir, ctx1, ctx2, userAId }) => {
      const trace = [];
      const dev1 = ctx1.pages()[0] || (await ctx1.newPage());
      const dev2 = ctx2.pages()[0] || (await ctx2.newPage());
      attachTrace(dev1, "dev1", trace);
      attachTrace(dev2, "dev2", trace);

      await loginViaUi(dev1, origin, ACCOUNT_A);
      await openReadingExam(dev1, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev1, "1", "SHARED_V1");
      await waitForCondition(async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "SHARED_V1", { label: "C51-2 dev1 v1" });

      await loginViaUi(dev2, origin, ACCOUNT_A);
      await openReadingExam(dev2, origin, READING_UNIT_ID, { start: false });
      await setBlankInput(dev2, "2", "DEV2_NEWER_51");
      await waitForCondition(async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "DEV2_NEWER_51", { label: "C51-2 dev2 v2" });

      // Device 1 discards with stale baseRevision -> 409 -> stale-clear-remote-updated
      await dev1.click("button.exit-btn");
      const discardBtn = dev1.locator("button.btn.danger", { hasText: "放弃本次作答" });
      await discardBtn.waitFor({ state: "visible", timeout: 10000 });
      await discardBtn.click();
      await sleep(1000);

      // Go to Settings -> More Settings (even after reload!) -> verify persisted stale-clear conflict is visible
      await dev1.goto(`${origin}/web/#/settings?page=more`, { waitUntil: "domcontentloaded" });
      await dev1.reload({ waitUntil: "domcontentloaded" });
      await dev1.waitForSelector(".wd-conflicts", { timeout: 15000 });
      const settingsText = await dev1.locator(".wd-conflicts").textContent();
      await dev1.locator(".wd-conflict-item button", { hasText: "前往处理" }).click();

      await dev1.waitForSelector(".dcb-wrap", { timeout: 15000 });
      const bannerText = await dev1.locator(".dcb-wrap").textContent();
      const bannerLayout = await checkLayout(dev1, ".dcb-wrap");
      const timerModalVisible = await dev1.locator("button.btn.primary", { hasText: "开始考试" }).isVisible().catch(() => false);
      await dev1.screenshot({ path: join(EVIDENCE_DIR, "c51-2-stale-clear-pull-375.png") });

      // Click pull button -> restores DEV2_NEWER_51 and resolves conflict
      await dev1.locator(".dcb-wrap button", { hasText: "拉取云端最新草稿" }).click();
      await waitForCondition(
        async () => {
          const val = await dev1.locator('input.blank-input[data-q="2"]').inputValue().catch(() => "");
          const st = await dev1.locator(".ex-save-status").textContent().catch(() => "");
          return val === "DEV2_NEWER_51" && st?.includes("已同步");
        },
        { label: "C51-2 pulled remote newer draft" }
      );
      const pulledQ2 = await dev1.locator('input.blank-input[data-q="2"]').inputValue();
      const bannerGone = !(await dev1.locator(".dcb-wrap").isVisible().catch(() => false));

      return {
        checks: [
          { name: "settings_persisted_stale_clear_after_reload", pass: Boolean(settingsText?.includes("1 份") && settingsText?.includes("对方新稿仍在")), detail: { settingsText } },
          { name: "exam_showed_stale_clear_not_obscured_by_timer_setup", pass: Boolean(bannerText?.includes("对方新稿仍在")) && !timerModalVisible && bannerLayout.docOverflow <= 2, detail: { bannerText, timerModalVisible, bannerLayout } },
          { name: "pull_button_restored_dev2_draft_and_cleared_conflict", pass: pulledQ2 === "DEV2_NEWER_51" && bannerGone, detail: { pulledQ2, bannerGone } }
        ],
        summary: { pulledQ2, bannerGone, bannerLayout },
        trace
      };
    }
  );

  // C51-3: Narrow screen 375x812 post-submit clear failure + LibraryView restart clear failure
  await runCase(
    "C51_3_narrow_post_submit_and_library_clear_failure",
    "375×812 窄屏真实 SQLite：交卷成功但本机副本未清（不重复提交+重试清理）与题库重开清稿失败不进 fresh",
    { dev1Viewport: { width: 375, height: 812 } },
    async ({ origin, stateDir, ctx1, userAId }) => {
      const dev1 = ctx1.pages()[0] || (await ctx1.newPage());
      await loginViaUi(dev1, origin, ACCOUNT_A);
      await openReadingExam(dev1, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev1, "1", "1924");
      await sleep(700);

      // Inject localStorage.removeItem failure for this exam draft
      await dev1.evaluate((uid) => {
        const orig = Storage.prototype.removeItem;
        window.__origRemove51 = orig;
        window.__blockRemove51 = true;
        Storage.prototype.removeItem = function (k) {
          if (window.__blockRemove51 && k === `trainer.exam.v1:${uid}`) throw new Error("EIO_51");
          return orig.call(this, k);
        };
      }, READING_UNIT_ID);

      // Submit exam -> server records 1 attempt, local clear fails -> stays on exam showing clear distinction
      await dev1.click("button.finish");
      const subBtn = dev1.locator("button.btn.primary", { hasText: /^提交$/ });
      await subBtn.waitFor({ state: "visible", timeout: 10000 });
      await subBtn.click();
      await dev1.waitForSelector('.ex-notice:has-text("交卷已成功")', { timeout: 15000 });

      const noticeText = await dev1.locator(".ex-notice").first().textContent();
      const noticeLayout = await checkLayout(dev1, ".ex-notice");
      const finishDisabled = await dev1.locator("button.finish").isDisabled();
      const attemptsAfterSubmit = countUserAttempts(stateDir, userAId);
      await dev1.screenshot({ path: join(EVIDENCE_DIR, "c51-3-post-submit-clear-fail-375.png") });

      // Recover removeItem and click retry cleanup -> clears local draft, navigates to review, still 1 attempt!
      await dev1.evaluate(() => { window.__blockRemove51 = false; });
      await dev1.locator(".ex-notice button", { hasText: "重试清理本机副本" }).click();
      await waitForCondition(async () => (await dev1.evaluate(() => location.hash)).startsWith("#/review/"), { label: "C51-3 navigated to review" });
      const localAfterRetry = await dev1.evaluate((uid) => localStorage.getItem(`trainer.exam.v1:${uid}`), READING_UNIT_ID);
      const attemptsFinal = countUserAttempts(stateDir, userAId);

      // Also test LibraryView restart clear failure: seed local draft, block removeItem, try restart -> stays on /library
      await dev1.goto(`${origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "domcontentloaded" });
      await openReadingExam(dev1, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev1, "1", "KEEP_ON_LIB_FAIL");
      await sleep(700);
      await dev1.goto(`${origin}/web/#/library`, { waitUntil: "domcontentloaded" });
      await dev1.waitForSelector(".unit", { timeout: 15000 });
      await dev1.evaluate((uid) => {
        const orig = window.__origRemove51 || Storage.prototype.removeItem;
        window.__blockRemove51 = true;
        Storage.prototype.removeItem = function (k) {
          if (window.__blockRemove51 && k === `trainer.exam.v1:${uid}`) throw new Error("EIO_LIB_51");
          return orig.call(this, k);
        };
      }, READING_UNIT_ID);

      await dev1.locator(".unit").first().click();
      await dev1.locator("button", { hasText: "重新开始" }).first().click();
      const confirmRestart = dev1.locator("button.btn.danger", { hasText: "重新开始" });
      await confirmRestart.waitFor({ state: "visible", timeout: 10000 });
      await confirmRestart.click();
      await dev1.waitForSelector(".lib-clear-err-banner", { timeout: 10000 });
      const libHash = await dev1.evaluate(() => location.hash);
      const libBannerLayout = await checkLayout(dev1, ".lib-clear-err-banner");
      const libDraftPreserved = await dev1.evaluate((uid) => {
        const raw = localStorage.getItem(`trainer.exam.v1:${uid}`);
        return raw ? JSON.parse(raw)?.answers?.["1"] : null;
      }, READING_UNIT_ID);
      await dev1.screenshot({ path: join(EVIDENCE_DIR, "c51-3-library-clear-fail-375.png") });

      return {
        checks: [
          { name: "post_submit_distinguished_success_and_clear_fail_no_duplicate_submit", pass: Boolean(noticeText?.includes("交卷已成功") && noticeText?.includes("本机草稿副本未能清除")) && finishDisabled && attemptsAfterSubmit === 1 && noticeLayout.docOverflow <= 2, detail: { noticeText, finishDisabled, attemptsAfterSubmit, noticeLayout } },
          { name: "post_submit_retry_cleaned_and_navigated_without_resubmit", pass: localAfterRetry === null && attemptsFinal === 1, detail: { localAfterRetry, attemptsFinal } },
          { name: "library_restart_clear_fail_stayed_on_library_and_kept_draft", pass: libHash.startsWith("#/library") && libDraftPreserved === "KEEP_ON_LIB_FAIL" && libBannerLayout.docOverflow <= 2, detail: { libHash, libDraftPreserved, libBannerLayout } }
        ],
        summary: { attemptsAfterSubmit, attemptsFinal, libHash, libDraftPreserved, noticeLayout, libBannerLayout }
      };
    }
  );

  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status !== "PASS").length;
  const report = {
    generatedAt: new Date().toISOString(),
    chromiumExecutable,
    buildInfo,
    totals: { total: results.length, passed, failed },
    results
  };
  writeFileSync(join(EVIDENCE_DIR, "results.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(EVIDENCE_DIR, "traces.json"), JSON.stringify(traces, null, 2));

  console.log(`\n=== 51-draft-decisions Dual-Device Narrow Chromium Summary: ${passed}/${results.length} PASS, ${failed} FAIL ===`);
  for (const r of results) {
    console.log(`- [${r.status}] ${r.id} (${r.durationMs}ms): ${r.title}`);
    for (const c of r.checks || []) {
      if (!c.pass) console.log(`    FAIL check: ${c.name} -> ${JSON.stringify(c.detail).slice(0, 320)}`);
    }
    if (r.status === "ERROR") console.log(`    ERROR: ${r.summary?.error?.slice(0, 320)}`);
  }

  await runAllCleanups();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await runAllCleanups();
  process.exit(2);
});
