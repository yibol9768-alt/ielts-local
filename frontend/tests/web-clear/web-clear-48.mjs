#!/usr/bin/env node
/**
 * 48-web-clear 真实临时 webapi SQLite + 双独立无头 Chromium 上下文双端联测脚本
 *
 * 复用只读 ../web-resume/fixtures.mjs（纯合成题包 + 自签 HTTPS 反代 + 真实 candidate/webapi/server.mjs + 隔离 SQLite）：
 * - E1: 双端联测 — Device 1 过时修订号清稿（真实 UI 退出->放弃本次作答）遇真实 409，绝不覆盖 Device 2 较新草稿，校验 SQLite + web_conflicts + 请求计数
 * - E2: 双端联测 — Device 2 真实交卷清稿后，Device 1（本机时钟落后服务端 60s，未见过删除标记）离线复练后联网重开：绝不删除本地新稿、不误报已同步、不静默覆写远端、展示重试按钮；点击真实「重试同步」后落库并转为已同步
 * - E3: 双端联测 — Device 1 正常交卷清稿后，Device 2（本机时钟超前服务端 120s）持有已同步旧稿重开：凭已同步回执与修订号因果删除本机旧稿、0 PUT 绝不复活
 * - E4: 双端联测 — Device 1（本机时钟落后服务端 60s）先观测远端删除标记，再断网离线复练，重连重开后凭修订号因果自动补传落库并转为已同步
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

const TMP_BASE = process.env.TMPDIR || join(WORK_ROOT, "t48");
const HOME_BASE = join(TMP_BASE, "home");
const CACHE_BASE = join(HOME_BASE, ".cache");
const EVIDENCE_DIR = process.env.WEB_CLEAR_EVIDENCE_DIR || join(WORK_ROOT, "jobs/48-web-clear/evidence/chromium");

process.env.TMPDIR = TMP_BASE;
process.env.HOME = HOME_BASE;
process.env.XDG_CACHE_HOME = CACHE_BASE;

mkdirSync(TMP_BASE, { recursive: true, mode: 0o700 });
mkdirSync(HOME_BASE, { recursive: true, mode: 0o700 });
mkdirSync(CACHE_BASE, { recursive: true, mode: 0o700 });
mkdirSync(EVIDENCE_DIR, { recursive: true });

const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");
const RUN_ID = `wc48-${Date.now()}-${process.pid}`;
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

function inspectUserConflicts(stateDir, userId) {
  const dbPath = join(stateDir, "learn", `${String(userId)}.sqlite`);
  if (!existsSync(dbPath)) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT id, category, record_key, incoming, existing FROM web_conflicts ORDER BY created_at, id").all()
      .map((r) => ({
        id: r.id,
        category: r.category,
        recordKey: r.record_key,
        incoming: JSON.parse(r.incoming),
        existing: r.existing ? JSON.parse(r.existing) : null
      }));
  } finally {
    db.close();
  }
}

function makeClockSkewInitScript(offsetMs) {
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
  if (window.__wc48Installed) return;
  window.__wc48Installed = true;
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
          meta = { baseRevision: j.baseRevision, isDelete: j.data === null, answers: j.data?.answers ?? null, savedAt: j.data?.savedAt ?? null };
        } catch { /* ignore */ }
      }
      return origFetch(input, init).then(
        (res) => {
          console.debug("__WC48_TRACE__" + JSON.stringify({ method, path, status: res.status, ...meta }));
          return res;
        },
        (err) => {
          console.debug("__WC48_TRACE__" + JSON.stringify({ method, path, error: String(err?.message || err), ...meta }));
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
    if (t.startsWith("__WC48_TRACE__")) {
      try { collector.push({ dev: label, ...JSON.parse(t.slice("__WC48_TRACE__".length)) }); } catch { /* ignore */ }
    }
  });
}

async function loginViaUi(page, origin, { phone, password }) {
  await page.goto(`${origin}/web/#/login`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[name="phone"]', { timeout: 15000 });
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

async function readSnap(page, unitId) {
  return page.evaluate((uid) => {
    const statusText = document.querySelector(".ex-save-status")?.textContent?.trim() || "";
    const retryVisible = Boolean(document.querySelector("button.ex-retry-sync"));
    const setupVisible = Boolean([...document.querySelectorAll("button.btn.primary")].find((b) => (b.textContent || "").includes("开始考试")));
    const inputs = {};
    document.querySelectorAll("input.blank-input[data-q]").forEach((inp) => { inputs[inp.dataset.q] = inp.value; });
    let localDraft = null;
    try { localDraft = JSON.parse(localStorage.getItem(`trainer.exam.v1:${uid}`) || "null"); } catch { /* ignore */ }
    let synced = null;
    try { synced = JSON.parse(localStorage.getItem("trainer.draft.synced.v1") || "null"); } catch { /* ignore */ }
    return {
      hash: location.hash,
      statusText,
      retryVisible,
      setupVisible,
      inputs,
      lsOwner: localStorage.getItem("trainer.draft.owner.v1"),
      lsRev: localStorage.getItem(`trainer.web.rev:exam-draft:${uid}`),
      localDraft,
      synced
    };
  }, unitId);
}

async function main() {
  const chromiumExecutable = findChromiumExecutable();
  if (!chromiumExecutable || !existsSync(PLAYWRIGHT_ENTRY)) {
    console.error("Missing Chromium or Playwright.");
    process.exit(2);
  }
  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));

  const distWebDir = join(TMP_BASE, "dist-web");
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

  async function withDualDeviceStack(caseId, { dev1ClockOffsetMs = 0, dev2ClockOffsetMs = 0 } = {}, fn) {
    const stateDir = join(TMP_BASE, `wc${++caseSeq}`);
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
        { phone: ACCOUNT_A.phone, password: ACCOUNT_A.password, deviceId: `dev-a-${caseId}`, deviceName: "WC48 A" },
        "127.0.0.0/8"
      );
      const userAId = String(regA.body.user.id);

      const launchOpts = {
        executablePath: chromiumExecutable,
        headless: true,
        ignoreHTTPSErrors: true,
        serviceWorkers: "block",
        viewport: { width: 1280, height: 800 },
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

      ctx1 = await chromium.launchPersistentContext(prof1, launchOpts);
      ctx2 = await chromium.launchPersistentContext(prof2, launchOpts);
      if (dev1ClockOffsetMs) await ctx1.addInitScript(makeClockSkewInitScript(dev1ClockOffsetMs), dev1ClockOffsetMs);
      if (dev2ClockOffsetMs) await ctx2.addInitScript(makeClockSkewInitScript(dev2ClockOffsetMs), dev2ClockOffsetMs);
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

  // E1: Dual-device stale clear 409 preserves Device 2's newer draft in real SQLite
  await runCase(
    "E1_dual_device_stale_clear_409_preserves_dev2",
    "双端 Chromium + 真实 SQLite：Device 1 过时修订号放弃清稿遇 409 拒绝覆写 Device 2 较新草稿",
    {},
    async ({ origin, stateDir, ctx1, ctx2, userAId }) => {
      const trace = [];
      const dev1 = ctx1.pages()[0] || (await ctx1.newPage());
      const dev2 = ctx2.pages()[0] || (await ctx2.newPage());
      attachTrace(dev1, "dev1", trace);
      attachTrace(dev2, "dev2", trace);

      await loginViaUi(dev1, origin, ACCOUNT_A);
      await openReadingExam(dev1, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev1, "1", "SHARED_V1");
      await waitForCondition(
        async () => {
          const sn = await readSnap(dev1, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return sn.statusText === "已存本机 · 已同步" && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "SHARED_V1";
        },
        { label: "E1 dev1 v1 synced" }
      );
      const revAfterV1 = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.revision;

      // Device 2 opens the same exam, pulls SHARED_V1, and edits Q2 -> syncs to rev+1
      await loginViaUi(dev2, origin, ACCOUNT_A);
      await openReadingExam(dev2, origin, READING_UNIT_ID, { start: false });
      await setBlankInput(dev2, "2", "DEV2_NEWER_CHROMIUM");
      await waitForCondition(
        async () => {
          const sn = await readSnap(dev2, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return sn.statusText === "已存本机 · 已同步" && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "DEV2_NEWER_CHROMIUM";
        },
        { label: "E1 dev2 v2 synced" }
      );
      const revAfterV2 = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.revision;

      // Device 1 (still at revAfterV1) clicks real UI 退出 -> 放弃本次作答 (calls clearDraft -> PUT data:null with stale baseRevision!)
      trace.length = 0;
      await dev1.click("button.exit-btn");
      const discardBtn = dev1.locator("button.btn.danger", { hasText: "放弃本次作答" });
      await discardBtn.waitFor({ state: "visible", timeout: 10000 });
      await discardBtn.click();
      await sleep(1000);

      const dbAfter = inspectUserDb(stateDir, userAId);
      const conflicts = inspectUserConflicts(stateDir, userAId);
      const dev1DeletePuts = trace.filter((e) => e.dev === "dev1" && e.method === "PUT" && e.isDelete === true);
      const serverDraft = dbAfter.examDrafts[READING_UNIT_ID];

      return {
        checks: [
          { name: "dev2_advanced_server_revision", pass: revAfterV2 > revAfterV1, detail: { revAfterV1, revAfterV2 } },
          { name: "dev1_sent_exactly_one_409_delete_and_stopped", pass: dev1DeletePuts.length === 1 && dev1DeletePuts[0].status === 409, detail: dev1DeletePuts },
          { name: "server_sqlite_preserved_dev2_newer_draft", pass: serverDraft?.revision === revAfterV2 && serverDraft?.data?.answers?.["2"] === "DEV2_NEWER_CHROMIUM", detail: serverDraft },
          { name: "server_web_conflicts_recorded_rejected_clear", pass: conflicts.some((c) => c.category === "exam-draft" && c.recordKey === READING_UNIT_ID && c.incoming?.data === null), detail: conflicts }
        ],
        summary: { revAfterV1, revAfterV2, serverRevAfter: serverDraft?.revision, serverQ2After: serverDraft?.data?.answers?.["2"], dev1DeletePuts: dev1DeletePuts.length, conflictsCount: conflicts.length },
        trace
      };
    }
  );

  // E2: Device 2 submits & clears; Device 1 (-60s clock, never saw tombstone) offline re-practices -> reconnect -> preserved & conflict/retry -> explicit retry syncs
  await runCase(
    "E2_dual_device_clock_skew_60s_offline_repractice_and_retry",
    "双端 Chromium + 真实 SQLite：Device 1 时钟落后 60s 未见删除标记离线复练 -> 联网重开不误删且暴露重试 -> 点击重试落库",
    { dev1ClockOffsetMs: -60_000, dev2ClockOffsetMs: 0 },
    async ({ origin, proxy, stateDir, ctx1, ctx2, userAId }) => {
      const trace = [];
      const dev1 = ctx1.pages()[0] || (await ctx1.newPage());
      const dev2 = ctx2.pages()[0] || (await ctx2.newPage());
      attachTrace(dev1, "dev1", trace);
      attachTrace(dev2, "dev2", trace);

      // Device 2 does exam and submits cleanly -> server SQLite has data:null with real server wall clock (+60s ahead of dev1!)
      await loginViaUi(dev2, origin, ACCOUNT_A);
      await openReadingExam(dev2, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev2, "1", "1924");
      await waitForCondition(async () => (await readSnap(dev2, READING_UNIT_ID)).statusText === "已存本机 · 已同步", { label: "E2 dev2 initial sync" });

      await dev2.click("button.finish");
      const submitConfirm = dev2.locator("button.btn.primary", { hasText: /^提交$/ });
      await submitConfirm.waitFor({ state: "visible", timeout: 10000 });
      await submitConfirm.click();
      await waitForCondition(
        async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data === null,
        { timeoutMs: 12000, label: "E2 dev2 submit cleared server draft" }
      );
      const revTombstone = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.revision;

      // Device 1 logs in while online (never opened Reading 91001, so prevRev=0!), then drops /v1/learning/records/
      await loginViaUi(dev1, origin, ACCOUNT_A);
      proxy.controls.interceptor = (info) => {
        if (info.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)) return { action: "drop" };
        return null;
      };
      await openReadingExam(dev1, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev1, "1", "OFFLINE_FRESH_60S");
      await sleep(700); // local saved with client clock -60s

      // Reconnect and reload Device 1 -> pullRecord hits real webapi returning tombstone (updatedAt ~ +60s ahead of dev1 clock!)
      proxy.controls.interceptor = null;
      trace.length = 0;
      await dev1.reload({ waitUntil: "domcontentloaded" });
      await dev1.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });
      await sleep(1500);

      const snapAfterPull = await readSnap(dev1, READING_UNIT_ID);
      const dbAfterPull = inspectUserDb(stateDir, userAId);

      // Now click real UI 「重试同步」 -> explicit retry uploads OFFLINE_FRESH_60S to real SQLite
      const retryBtn = dev1.locator("button.ex-retry-sync");
      const retryWasVisible = await retryBtn.isVisible().catch(() => false);
      if (retryWasVisible) await retryBtn.click();

      await waitForCondition(
        async () => {
          const sn = await readSnap(dev1, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return sn.statusText === "已存本机 · 已同步" && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "OFFLINE_FRESH_60S";
        },
        { timeoutMs: 12000, label: "E2 dev1 explicit retry synced" }
      ).catch(() => null);

      const snapFinal = await readSnap(dev1, READING_UNIT_ID);
      const dbFinal = inspectUserDb(stateDir, userAId);
      return {
        checks: [
          { name: "offline_fresh_preserved_after_pull_with_60s_skew", pass: snapAfterPull.inputs["1"] === "OFFLINE_FRESH_60S" && snapAfterPull.localDraft?.answers?.["1"] === "OFFLINE_FRESH_60S", detail: snapAfterPull },
          { name: "pull_did_not_misreport_synced_and_exposed_retry_without_overwriting_server", pass: !snapAfterPull.statusText.includes("已同步") && snapAfterPull.statusText.includes("联网后同步") && retryWasVisible && dbAfterPull.examDrafts[READING_UNIT_ID]?.data === null && dbAfterPull.examDrafts[READING_UNIT_ID]?.revision === revTombstone, detail: { status: snapAfterPull.statusText, retryWasVisible, serverAfterPull: dbAfterPull.examDrafts[READING_UNIT_ID] } },
          { name: "explicit_retry_button_synced_fresh_draft_to_sqlite", pass: snapFinal.statusText === "已存本机 · 已同步" && dbFinal.examDrafts[READING_UNIT_ID]?.revision === revTombstone + 1 && dbFinal.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "OFFLINE_FRESH_60S", detail: { finalStatus: snapFinal.statusText, serverFinal: dbFinal.examDrafts[READING_UNIT_ID] } }
        ],
        summary: { revTombstone, statusAfterPull: snapAfterPull.statusText, retryWasVisible, finalStatus: snapFinal.statusText, finalRev: dbFinal.examDrafts[READING_UNIT_ID]?.revision },
        trace
      };
    }
  );

  // E3: Normal submit clear on Device 1 -> Device 2 (+120s clock ahead!) with synced old draft deletes cleanly without resurrecting
  await runCase(
    "E3_dual_device_clock_ahead_120s_synced_draft_receives_delete",
    "双端 Chromium + 真实 SQLite：Device 1 正常交卷清稿，时钟超前 120s 的 Device 2 持有已同步旧稿重开直接清理、0 PUT 绝不复活",
    { dev1ClockOffsetMs: 0, dev2ClockOffsetMs: 120_000 },
    async ({ origin, stateDir, ctx1, ctx2, userAId }) => {
      const trace = [];
      const dev1 = ctx1.pages()[0] || (await ctx1.newPage());
      const dev2 = ctx2.pages()[0] || (await ctx2.newPage());
      attachTrace(dev1, "dev1", trace);
      attachTrace(dev2, "dev2", trace);

      await loginViaUi(dev2, origin, ACCOUNT_A);
      await openReadingExam(dev2, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev2, "1", "AHEAD_SYNCED_OLD");
      await waitForCondition(
        async () => (await readSnap(dev2, READING_UNIT_ID)).statusText === "已存本机 · 已同步" && inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "AHEAD_SYNCED_OLD",
        { label: "E3 dev2 synced old draft" }
      );

      // Device 1 opens, loads AHEAD_SYNCED_OLD, and submits cleanly
      await loginViaUi(dev1, origin, ACCOUNT_A);
      await openReadingExam(dev1, origin, READING_UNIT_ID, { start: false });
      await dev1.click("button.finish");
      const submitConfirm = dev1.locator("button.btn.primary", { hasText: /^提交$/ });
      await submitConfirm.waitFor({ state: "visible", timeout: 10000 });
      await submitConfirm.click();
      await waitForCondition(
        async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data === null,
        { timeoutMs: 12000, label: "E3 dev1 submit cleared" }
      );
      const revAfterSubmit = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.revision;

      // Device 2 (+120s ahead!) reloads -> must delete synced old draft, 0 PUTs, server remains null!
      trace.length = 0;
      await dev2.reload({ waitUntil: "domcontentloaded" });
      await dev2.waitForSelector(".exam", { timeout: 15000 });
      await sleep(1500);

      const snapDev2 = await readSnap(dev2, READING_UNIT_ID);
      const dbAfter = inspectUserDb(stateDir, userAId);
      const dev2Puts = trace.filter((e) => e.dev === "dev2" && e.method === "PUT");
      return {
        checks: [
          { name: "dev2_cleared_local_synced_draft_despite_120s_ahead_clock", pass: snapDev2.localDraft === null && snapDev2.setupVisible === true, detail: snapDev2 },
          { name: "dev2_sent_zero_resurrection_puts", pass: dev2Puts.length === 0, detail: dev2Puts },
          { name: "server_sqlite_remained_cleared_at_same_revision", pass: dbAfter.examDrafts[READING_UNIT_ID]?.data === null && dbAfter.examDrafts[READING_UNIT_ID]?.revision === revAfterSubmit, detail: dbAfter.examDrafts[READING_UNIT_ID] }
        ],
        summary: { revAfterSubmit, dev2LocalNull: snapDev2.localDraft === null, dev2PutCount: dev2Puts.length, serverStillNull: dbAfter.examDrafts[READING_UNIT_ID]?.data === null },
        trace
      };
    }
  );

  // E4: Device 1 (-60s clock) observes tombstone online, goes offline to re-practice, reconnects -> causally auto-syncs!
  await runCase(
    "E4_dual_device_observed_tombstone_then_offline_skew_auto_sync",
    "双端 Chromium + 真实 SQLite：Device 1（时钟落后 60s）先观测远端删除标记，再离线复练，重连后因果自动补传落库",
    { dev1ClockOffsetMs: -60_000, dev2ClockOffsetMs: 0 },
    async ({ origin, proxy, stateDir, ctx1, ctx2, userAId }) => {
      const trace = [];
      const dev1 = ctx1.pages()[0] || (await ctx1.newPage());
      const dev2 = ctx2.pages()[0] || (await ctx2.newPage());
      attachTrace(dev1, "dev1", trace);
      attachTrace(dev2, "dev2", trace);

      // Device 2 creates and submits -> tombstone on server
      await loginViaUi(dev2, origin, ACCOUNT_A);
      await openReadingExam(dev2, origin, READING_UNIT_ID, { start: true });
      await setBlankInput(dev2, "1", "1924");
      await waitForCondition(async () => (await readSnap(dev2, READING_UNIT_ID)).statusText === "已存本机 · 已同步", { label: "E4 dev2 sync" });
      await dev2.click("button.finish");
      const submitConfirm = dev2.locator("button.btn.primary", { hasText: /^提交$/ });
      await submitConfirm.waitFor({ state: "visible", timeout: 10000 });
      await submitConfirm.click();
      await waitForCondition(async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data === null, { label: "E4 tombstone" });
      const revTomb = inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.revision;

      // Device 1 (-60s clock) opens exam online so it observes tombstone revTomb!
      await loginViaUi(dev1, origin, ACCOUNT_A);
      await dev1.goto(`${origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "domcontentloaded" });
      await dev1.waitForSelector(".exam", { timeout: 15000 });
      await waitForCondition(async () => Number((await readSnap(dev1, READING_UNIT_ID)).lsRev) === revTomb, { label: "E4 dev1 observed tombstone rev" });

      // Go offline and start fresh re-practice with -60s clock
      proxy.controls.interceptor = (info) => {
        if (info.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)) return { action: "drop" };
        return null;
      };
      const startBtn = dev1.locator("button.btn.primary", { hasText: "开始考试" });
      await startBtn.waitFor({ state: "visible", timeout: 10000 });
      const untimedBtn = dev1.locator("button.ts-card", { hasText: "不计时" });
      if (await untimedBtn.isVisible().catch(() => false)) await untimedBtn.click();
      await startBtn.click();
      await dev1.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });
      await setBlankInput(dev1, "1", "AFTER_TOMB_AUTO_SYNC");
      await sleep(700);

      // Reconnect and reload -> causally proven after revTomb -> auto-syncs without needing manual retry!
      proxy.controls.interceptor = null;
      await dev1.reload({ waitUntil: "domcontentloaded" });
      await dev1.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });

      await waitForCondition(
        async () => {
          const sn = await readSnap(dev1, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return sn.statusText === "已存本机 · 已同步" && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "AFTER_TOMB_AUTO_SYNC";
        },
        { timeoutMs: 12000, label: "E4 auto-sync after observed tombstone" }
      ).catch(() => null);

      const snapFinal = await readSnap(dev1, READING_UNIT_ID);
      const dbFinal = inspectUserDb(stateDir, userAId);
      return {
        checks: [
          { name: "auto_synced_after_observed_tombstone_despite_60s_skew", pass: snapFinal.statusText === "已存本机 · 已同步" && snapFinal.inputs["1"] === "AFTER_TOMB_AUTO_SYNC" && dbFinal.examDrafts[READING_UNIT_ID]?.revision === revTomb + 1 && dbFinal.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "AFTER_TOMB_AUTO_SYNC", detail: { snapFinal, server: dbFinal.examDrafts[READING_UNIT_ID], revTomb } }
        ],
        summary: { revTomb, finalRev: dbFinal.examDrafts[READING_UNIT_ID]?.revision, finalStatus: snapFinal.statusText, serverQ1: dbFinal.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] },
        trace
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

  console.log(`\n=== 48-web-clear Dual-Device Chromium Loopback Summary: ${passed}/${results.length} PASS, ${failed} FAIL ===`);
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
