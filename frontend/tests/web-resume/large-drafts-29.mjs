#!/usr/bin/env node
/**
 * 29-large-drafts 真实无头 Chromium 本地回环验收脚本
 *
 * 复用只读 fixtures.mjs（纯合成听读题包 + 自签 HTTPS 反代 + 真实 webapi/server.mjs + 隔离 SQLite 核验），
 * 专门实证较大草稿（普通短稿、中英文与 emoji、听读多批注、~56/60/64 KiB 边界与超限、多笔在途）在：
 * - 真实关闭（tab.close({ runBeforeUnload: true })）与模拟 pagehide / visibilitychange:hidden
 * - 离线重开（验证本机全文不丢不截断、不凭时间经过误报已同步、明确提示重试）
 * - 重新联网自动补传（online）与显式「重试同步」补传
 * - 迟到旧回执与跨账号隔离（A/B 双库零串号）
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  LISTENING_UNIT_ID,
  READING_UNIT_ID,
  buildSyntheticPack,
  createLoopbackCert,
  ensureIsolatedWebBuild,
  findFreeStagingPort,
  inspectUserDb,
  startHttpsProxy
} from "./fixtures.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");

const TMP_BASE = process.env.TMPDIR || join(WORK_ROOT, "t29");
const HOME_BASE = join(TMP_BASE, "home");
const CACHE_BASE = join(HOME_BASE, ".cache");
const EVIDENCE_DIR = process.env.LARGE_DRAFTS_EVIDENCE_DIR || join(WORK_ROOT, "jobs/29-large-drafts/evidence/chromium");

process.env.TMPDIR = TMP_BASE;
process.env.HOME = HOME_BASE;
process.env.XDG_CACHE_HOME = CACHE_BASE;

mkdirSync(TMP_BASE, { recursive: true, mode: 0o700 });
mkdirSync(HOME_BASE, { recursive: true, mode: 0o700 });
mkdirSync(CACHE_BASE, { recursive: true, mode: 0o700 });
mkdirSync(EVIDENCE_DIR, { recursive: true });

const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");
const RUN_ID = `ld29-${Date.now()}-${process.pid}`;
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

function makeSyntheticAnnotations(count, tag = "CJK") {
  return Array.from({ length: count }, (_, i) => ({
    id: `ld29-${tag}-${i + 1}`,
    type: "note",
    partId: "94001",
    color: "yellow",
    noteContent: `【${tag}${i + 1}】雅思阅读听力大草稿中文批注混合测试🚀📚✍️环保建材木拱结构同义替换定位词分析记录内容加强汉字占比避免字符数超限而字节超限`,
    createdAt: "2026-12-12T12:00:00.000Z",
    rangeInfo: {
      start: i * 5,
      end: i * 5 + 12,
      text: `原文摘录${i + 1}中文标记✨`,
      area: "text",
      rootScope: "94001:text"
    }
  }));
}

const PASSIVE_OBSERVER_INIT_SCRIPT = () => {
  if (window.__ld29Installed) return;
  window.__ld29Installed = true;
  const t0 = performance.now();
  const encoder = new TextEncoder();
  const emit = (entry) => {
    try {
      console.debug("__LD29_TRACE__" + JSON.stringify({ ...entry, tMs: Math.round((performance.now() - t0) * 10) / 10, ts: Date.now() }));
    } catch { /* ignore */ }
  };

  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const urlStr = typeof input === "string" ? input : input?.url || "";
    if (urlStr.includes("/web/api/")) {
      let path = urlStr;
      try { path = new URL(urlStr, location.origin).pathname; } catch { /* ignore */ }
      const method = String(init?.method || (typeof input !== "string" && input?.method) || "GET").toUpperCase();
      const keepalive = Boolean(init?.keepalive);
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      const bodyChars = bodyStr.length;
      const bodyUtf8Bytes = bodyStr ? encoder.encode(bodyStr).byteLength : 0;
      let bodyMeta = {};
      if (bodyStr && path.includes("/v1/learning/records/")) {
        try {
          const j = JSON.parse(bodyStr);
          bodyMeta = {
            baseRevision: j.baseRevision,
            savedAt: j.data?.savedAt ?? null,
            answers: j.data?.answers ?? null,
            annoCount: Array.isArray(j.data?.annotations) ? j.data.annotations.length : null
          };
        } catch { /* ignore */ }
      }
      emit({ kind: "fetch_start", method, path, keepalive, bodyChars, bodyUtf8Bytes, ...bodyMeta });
      return origFetch(input, init).then(
        (res) => {
          emit({ kind: "fetch_end", method, path, keepalive, bodyChars, bodyUtf8Bytes, status: res.status });
          return res;
        },
        (err) => {
          emit({ kind: "fetch_err", method, path, keepalive, bodyChars, bodyUtf8Bytes, error: String(err?.name || err?.message || err) });
          throw err;
        }
      );
    }
    return origFetch(input, init);
  };
};

function attachTrace(page, label, collector) {
  page.on("console", (msg) => {
    const text = msg.text();
    if (text.startsWith("__LD29_TRACE__")) {
      try { collector.push({ tab: label, ...JSON.parse(text.slice("__LD29_TRACE__".length)) }); } catch { /* ignore */ }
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

async function openExamAndStart(page, origin, unitId, { channel = "reading", alreadyStarted = false } = {}) {
  await page.goto(`${origin}/web/#/exam/${unitId}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".exam", { timeout: 15000 });
  if (!alreadyStarted) {
    const startBtn = page.locator("button.btn.primary", { hasText: "开始考试" });
    await startBtn.waitFor({ state: "visible", timeout: 15000 });
    if (channel === "reading") {
      const untimedBtn = page.locator("button.ts-card", { hasText: "不计时" });
      if (await untimedBtn.isVisible().catch(() => false)) await untimedBtn.click();
    }
    await startBtn.click();
    await startBtn.waitFor({ state: "hidden", timeout: 10000 });
  }
  await page.waitForSelector(channel === "listening" ? ".listen-body input.blank-input" : ".exam-body input.blank-input", { timeout: 15000 });
}

async function setBlankInput(page, qNum, value) {
  const loc = page.locator(`input.blank-input[data-q="${qNum}"]`);
  await loc.waitFor({ state: "visible", timeout: 10000 });
  await loc.fill(value);
}

async function readSnap(page, unitId) {
  return page.evaluate((uid) => {
    const statusText = document.querySelector(".ex-save-status")?.textContent?.trim() || "";
    const retryBtn = document.querySelector("button.ex-retry-sync");
    const staleVisible = Boolean(document.querySelector(".ex-stale"));
    const inputs = {};
    document.querySelectorAll("input.blank-input[data-q]").forEach((inp) => { inputs[inp.dataset.q] = inp.value; });
    let localDraft = null;
    try { localDraft = JSON.parse(localStorage.getItem(`trainer.exam.v1:${uid}`) || "null"); } catch { /* ignore */ }
    let syncedReceipts = null;
    try { syncedReceipts = JSON.parse(localStorage.getItem("trainer.draft.synced.v1") || "null"); } catch { /* ignore */ }
    return {
      statusText,
      retryVisible: Boolean(retryBtn),
      staleVisible,
      inputs,
      lsOwner: localStorage.getItem("trainer.draft.owner.v1"),
      localDraftMeta: localDraft ? {
        savedAt: localDraft.savedAt,
        answers: localDraft.answers,
        annoCount: Array.isArray(localDraft.annotations) ? localDraft.annotations.length : 0,
        lastAnnoNote: Array.isArray(localDraft.annotations) && localDraft.annotations.length
          ? localDraft.annotations[localDraft.annotations.length - 1]?.noteContent
          : null,
        media: localDraft.media ?? null
      } : null,
      syncedReceipts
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
    XDG_CACHE_HOME: CACHE_BASE
  });
  const packInfo = await buildSyntheticPack(CANDIDATE_DIR, RUN_ROOT);
  const tls = createLoopbackCert(join(RUN_ROOT, "tls"));

  let caseSeq = 0;
  async function withStack(caseId, fn) {
    const stateDir = join(TMP_BASE, `ld${++caseSeq}`);
    const caseRoot = join(RUN_ROOT, caseId);
    const accountsDir = join(caseRoot, "accounts");
    const profileDir = join(caseRoot, "chrome-profile");
    rmSync(stateDir, { recursive: true, force: true });
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    mkdirSync(accountsDir, { recursive: true, mode: 0o700 });
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });

    const runStartMs = Date.now();
    const webApiPort = await findFreeStagingPort();
    let webapi = null;
    let proxy = null;
    let context = null;

    const cleanup = async () => {
      if (context) { const c = context; context = null; await c.close().catch(() => {}); }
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
        { phone: ACCOUNT_A.phone, password: ACCOUNT_A.password, deviceId: `dev-a-${caseId}`, deviceName: "LD29 A" },
        "127.0.0.0/8"
      );
      const regB = await webapi.accounts.register(
        { phone: ACCOUNT_B.phone, password: ACCOUNT_B.password, deviceId: `dev-b-${caseId}`, deviceName: "LD29 B" },
        "127.0.0.0/8"
      );
      const userAId = String(regA.body.user.id);
      const userBId = String(regB.body.user.id);

      const useNewHeadless = chromiumExecutable.endsWith("/chrome");
      context = await chromium.launchPersistentContext(profileDir, {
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
      });
      await context.addInitScript(PASSIVE_OBSERVER_INIT_SCRIPT);

      return await fn({ origin: proxy.origin, proxy, webapi, stateDir, context, userAId, userBId });
    } finally {
      await cleanup();
      activeCleanups.delete(cleanup);
    }
  }

  const results = [];
  const traces = {};

  async function runCase(id, title, runner) {
    const t0 = Date.now();
    try {
      const out = await withStack(id, runner);
      const passed = out.checks.every((c) => c.pass);
      results.push({ id, title, status: passed ? "PASS" : "FAIL", durationMs: Date.now() - t0, checks: out.checks, summary: out.summary });
      if (out.trace) traces[id] = out.trace;
    } catch (err) {
      results.push({ id, title, status: "ERROR", durationMs: Date.now() - t0, checks: [], summary: { error: String(err?.stack || err?.message || err) } });
    }
  }

  // C1: Normal short draft real close compatibility
  await runCase("C1_short_draft_real_close_compat", "普通短稿 <400ms 真实关页保持单包 keepalive:true 兼容", async ({ origin, stateDir, context, userAId }) => {
    const trace = [];
    const anchor = context.pages()[0] || (await context.newPage());
    await anchor.goto("about:blank");
    const tab1 = await context.newPage();
    attachTrace(tab1, "tab1", trace);

    await loginViaUi(tab1, origin, ACCOUNT_A);
    await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
    await setBlankInput(tab1, "1", "short-seed");
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C1 initial sync" });

    trace.length = 0;
    await setBlankInput(tab1, "2", "short-close-final");
    await tab1.close({ runBeforeUnload: true });
    await sleep(900);

    const dbBefore = inspectUserDb(stateDir, userAId);
    const putStart = trace.find((e) => e.kind === "fetch_start" && e.method === "PUT" && e.answers?.["2"] === "short-close-final");
    const putErrs = trace.filter((e) => e.kind === "fetch_err" && e.method === "PUT");
    return {
      checks: [
        { name: "short_draft_uses_keepalive_true", pass: Boolean(putStart && putStart.keepalive === true && putStart.bodyUtf8Bytes < 2000), detail: putStart || null },
        { name: "short_draft_zero_fetch_errors", pass: putErrs.length === 0, detail: putErrs },
        { name: "short_draft_confirmed_in_sqlite_on_real_close", pass: dbBefore.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "short-close-final", detail: dbBefore.examDrafts[READING_UNIT_ID]?.data?.answers ?? null }
      ],
      summary: { bodyUtf8Bytes: putStart?.bodyUtf8Bytes ?? null, keepalive: putStart?.keepalive ?? null, serverQ2: dbBefore.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] ?? null },
      trace
    };
  });

  // C2: Chinese + English + Emoji + many annotations (~72 KiB UTF-8, <60000 UTF-16 chars)
  // Tests BOTH simulated visibilitychange:hidden (real Chromium 64 KiB keepalive limit!) AND real close -> offline reopen -> explicit retry
  await runCase("C2_cjk_emoji_over64k_hide_close_offline_retry", "中英文+emoji+多批注大草稿（字符<60000但UTF-8>64 KiB）：模拟隐藏不撞keepalive拒绝 + 真实断网关闭/离线重开/显式重试补传", async ({ origin, proxy, stateDir, context, userAId }) => {
    const trace = [];
    const anchor = context.pages()[0] || (await context.newPage());
    await anchor.goto("about:blank");
    const tab1 = await context.newPage();
    attachTrace(tab1, "tab1", trace);

    await loginViaUi(tab1, origin, ACCOUNT_A);
    await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
    await setBlankInput(tab1, "1", "big-seed");
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C2 seed sync" });

    // Inject 180 Chinese+emoji annotations (~47k UTF-16 chars < 60000, ~71 KiB UTF-8 > 65536!) then reload ExamView so Vue loads all 180 annotations
    const bigAnnos = makeSyntheticAnnotations(180, "READ");
    const payloadStats = await tab1.evaluate(({ uid, annos }) => {
      const k = `trainer.exam.v1:${uid}`;
      const d = JSON.parse(localStorage.getItem(k));
      d.annotations = annos;
      d.savedAt = Date.now() + 50;
      localStorage.setItem(k, JSON.stringify(d));
      const wire = JSON.stringify({ baseRevision: 1, data: d });
      return { chars: wire.length, utf8Bytes: new TextEncoder().encode(wire).byteLength };
    }, { uid: READING_UNIT_ID, annos: bigAnnos });

    await tab1.reload({ waitUntil: "domcontentloaded" });
    await tab1.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C2 big draft initial sync" });

    // Part A: Simulated visibilitychange:hidden (<400ms after input) -> MUST NOT trigger Chromium's 64 KiB keepalive TypeError rejection!
    trace.length = 0;
    await setBlankInput(tab1, "2", "big-hide-cjk-🚀");
    await tab1.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitForCondition(
      async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "big-hide-cjk-🚀",
      { timeoutMs: 10000, label: "C2a hide PUT persisted" }
    );
    const hidePuts = trace.filter((e) => e.kind === "fetch_start" && e.method === "PUT" && e.answers?.["2"] === "big-hide-cjk-🚀");
    const hideKeepaliveErrs = trace.filter((e) => e.kind === "fetch_err" && e.keepalive === true);

    // Restore visibility for Part B
    await tab1.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    });

    // Part B: Drop network on /v1/learning/records/ -> input Q3 <400ms -> REAL tab.close -> OFFLINE reopen -> wait 3.5s -> reconnect & click 重试同步
    proxy.controls.interceptor = (info) => {
      if (info.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)) return { action: "drop" };
      return null;
    };
    await setBlankInput(tab1, "3", "big-close-offline-✍️");
    await tab1.close({ runBeforeUnload: true });
    await sleep(600);

    const dbAfterOfflineClose = inspectUserDb(stateDir, userAId);

    // Reopen while STILL OFFLINE (draft GET/PUT still dropped by proxy)
    const tab2 = await context.newPage();
    attachTrace(tab2, "tab2", trace);
    await openExamAndStart(tab2, origin, READING_UNIT_ID, { channel: "reading", alreadyStarted: true });
    await sleep(3600); // >3s wait to prove elapsed time NEVER misreports 已同步
    const snapOfflineReopen = await readSnap(tab2, READING_UNIT_ID);

    // Restore network and click explicit 重试同步 button
    proxy.controls.interceptor = null;
    const retryBtn = tab2.locator("button.ex-retry-sync");
    const retryWasVisible = await retryBtn.isVisible().catch(() => false);
    if (retryWasVisible) await retryBtn.click();

    await waitForCondition(
      async () => {
        const sn = await readSnap(tab2, READING_UNIT_ID);
        const db = inspectUserDb(stateDir, userAId);
        return sn.statusText.includes("已同步") && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] === "big-close-offline-✍️";
      },
      { timeoutMs: 10000, label: "C2b retry sync confirmed" }
    ).catch(() => null);

    const snapFinal = await readSnap(tab2, READING_UNIT_ID);
    const dbFinal = inspectUserDb(stateDir, userAId);
    const lastNoteExpected = bigAnnos[bigAnnos.length - 1].noteContent;

    return {
      checks: [
        { name: "payload_utf16_under_60k_but_utf8_over_64k", pass: payloadStats.chars < 60000 && payloadStats.utf8Bytes > 65536, detail: payloadStats },
        { name: "hide_does_not_attempt_doomed_keepalive_over_64k", pass: hidePuts.length > 0 && hidePuts.every((p) => p.keepalive === false) && hideKeepaliveErrs.length === 0, detail: { hidePuts, hideKeepaliveErrs } },
        { name: "real_offline_close_did_not_reach_server_yet", pass: dbAfterOfflineClose.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] !== "big-close-offline-✍️", detail: dbAfterOfflineClose.examDrafts[READING_UNIT_ID]?.data?.answers ?? null },
        { name: "offline_reopen_preserves_full_untruncated_draft_and_accurate_unsynced_status_with_retry", pass: snapOfflineReopen.inputs["3"] === "big-close-offline-✍️" && snapOfflineReopen.localDraftMeta?.annoCount === 180 && snapOfflineReopen.localDraftMeta?.lastAnnoNote === lastNoteExpected && !snapOfflineReopen.statusText.includes("已同步") && snapOfflineReopen.statusText.includes("联网后同步") && retryWasVisible, detail: { snapOfflineReopen, retryWasVisible } },
        { name: "explicit_retry_delivers_full_untruncated_draft_and_confirms_synced", pass: snapFinal.statusText === "已存本机 · 已同步" && dbFinal.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] === "big-close-offline-✍️" && dbFinal.examDrafts[READING_UNIT_ID]?.data?.annotations?.length === 180 && dbFinal.examDrafts[READING_UNIT_ID]?.data?.annotations?.[179]?.noteContent === lastNoteExpected, detail: { finalStatus: snapFinal.statusText, serverAnnos: dbFinal.examDrafts[READING_UNIT_ID]?.data?.annotations?.length ?? null, serverQ3: dbFinal.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] ?? null } }
      ],
      summary: { payloadStats, hideKeepaliveErrs: hideKeepaliveErrs.length, offlineStatus: snapOfflineReopen.statusText, retryWasVisible, finalStatus: snapFinal.statusText },
      trace: trace.slice(-60)
    };
  });

  // C3: ~55 KiB UTF-8 boundary keepalive works + two concurrent ~36 KiB in-flight drafts share 64 KiB Chromium budget
  await runCase("C3_boundary_and_multi_inflight_budget", "55 KiB UTF-8 单包 keepalive 兼容 + 双笔 36 KiB 在途共享 64 KiB 预算不触发 Chromium 拒收", async ({ origin, proxy, stateDir, context, userAId }) => {
    const trace = [];
    const tab1 = context.pages()[0] || (await context.newPage());
    attachTrace(tab1, "tab1", trace);

    await loginViaUi(tab1, origin, ACCOUNT_A);
    await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
    await setBlankInput(tab1, "1", "b-seed");
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C3 seed" });

    // Seed ~54 KiB UTF-8 annotations -> should still use keepalive:true cleanly
    const annos54k = makeSyntheticAnnotations(135, "B54");
    const stats54 = await tab1.evaluate(({ uid, annos }) => {
      const k = `trainer.exam.v1:${uid}`;
      const d = JSON.parse(localStorage.getItem(k));
      d.annotations = annos;
      d.savedAt = Date.now() + 50;
      localStorage.setItem(k, JSON.stringify(d));
      const wire = JSON.stringify({ baseRevision: 1, data: d });
      return { chars: wire.length, utf8Bytes: new TextEncoder().encode(wire).byteLength };
    }, { uid: READING_UNIT_ID, annos: annos54k });
    await tab1.reload({ waitUntil: "domcontentloaded" });
    await tab1.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C3 54k sync" });

    trace.length = 0;
    await setBlankInput(tab1, "2", "under-60k-ka");
    await tab1.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitForCondition(async () => inspectUserDb(stateDir, userAId).examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "under-60k-ka", { label: "C3 54k ka persisted" });
    const put54 = trace.find((e) => e.kind === "fetch_start" && e.method === "PUT" && e.answers?.["2"] === "under-60k-ka");

    // Multi in-flight: seed ~36 KiB UTF-8 annotations; delay PUT 1200ms; fire keepalive #1 (36 KiB) and while in-flight fire #2 (36 KiB)
    const annos36k = makeSyntheticAnnotations(92, "M36");
    const stats36 = await tab1.evaluate(({ uid, annos }) => {
      const k = `trainer.exam.v1:${uid}`;
      const d = JSON.parse(localStorage.getItem(k));
      d.annotations = annos;
      d.savedAt = Date.now() + 50;
      localStorage.setItem(k, JSON.stringify(d));
      const wire = JSON.stringify({ baseRevision: 2, data: d });
      return { chars: wire.length, utf8Bytes: new TextEncoder().encode(wire).byteLength };
    }, { uid: READING_UNIT_ID, annos: annos36k });
    await tab1.reload({ waitUntil: "domcontentloaded" });
    await tab1.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C3 36k sync" });

    trace.length = 0;
    proxy.controls.interceptor = (info) => {
      if (info.method === "PUT" && info.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)) {
        return { action: "delay", ms: 1200 };
      }
      return null;
    };
    await setBlankInput(tab1, "1", "inflight-1");
    await tab1.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await sleep(120);
    await setBlankInput(tab1, "3", "inflight-2");
    await tab1.evaluate(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await waitForCondition(
      async () => {
        const db = inspectUserDb(stateDir, userAId);
        return db.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] === "inflight-2";
      },
      { timeoutMs: 12000, label: "C3 multi in-flight settled" }
    );
    proxy.controls.interceptor = null;

    const multiKaErrs = trace.filter((e) => e.kind === "fetch_err" && e.keepalive === true);
    const multiPuts = trace.filter((e) => e.kind === "fetch_start" && e.method === "PUT");
    const firstPut = multiPuts.find((p) => p.answers?.["1"] === "inflight-1");
    const secondPut = multiPuts.find((p) => p.answers?.["3"] === "inflight-2");
    return {
      checks: [
        { name: "single_54k_utf8_uses_keepalive_true", pass: Boolean(stats54.utf8Bytes > 45000 && stats54.utf8Bytes < 60000 && put54?.keepalive === true), detail: { stats54, put54 } },
        { name: "two_36k_inflight_zero_chromium_keepalive_errors", pass: stats36.utf8Bytes > 33000 && stats36.utf8Bytes < 45000 && multiKaErrs.length === 0, detail: { stats36, multiKaErrs } },
        { name: "second_overlapping_36k_spills_safely_and_reaches_sqlite", pass: Boolean(firstPut?.keepalive === true && secondPut?.keepalive === false), detail: { firstPut, secondPut } }
      ],
      summary: { stats54, stats36, multiKaErrs: multiKaErrs.length, firstKa: firstPut?.keepalive ?? null, secondKa: secondPut?.keepalive ?? null },
      trace: trace.slice(-40)
    };
  });

  // C4: Listening with audio position + 210 annotations (>72 KiB UTF-8) offline close -> offline reopen -> auto online sync
  await runCase("C4_listening_big_offline_close_auto_online", "听力多批注大草稿（含音频进度）断网真实关页 -> 离线重开 -> 联网 online 事件自动补传", async ({ origin, proxy, stateDir, context, userAId }) => {
    const trace = [];
    const anchor = context.pages()[0] || (await context.newPage());
    await anchor.goto("about:blank");
    const tab1 = await context.newPage();
    attachTrace(tab1, "tab1", trace);

    await loginViaUi(tab1, origin, ACCOUNT_A);
    await tab1.evaluate(() => localStorage.setItem("trainer.debug", "1"));
    await openExamAndStart(tab1, origin, LISTENING_UNIT_ID, { channel: "listening" });
    await waitForCondition(async () => tab1.evaluate(() => Boolean(window.__trainerPlayer && window.__trainerPlayer.st.duration >= 10)), { label: "C4 audio metadata" });
    await tab1.evaluate(() => window.__trainerPlayer.seek(5.2));
    await setBlankInput(tab1, "1", "gate-9");
    await waitForCondition(async () => (await readSnap(tab1, LISTENING_UNIT_ID)).statusText.includes("已同步"), { label: "C4 initial sync" });

    const listenAnnos = makeSyntheticAnnotations(180, "LST");
    await tab1.evaluate(({ uid, annos }) => {
      const k = `trainer.exam.v1:${uid}`;
      const d = JSON.parse(localStorage.getItem(k));
      d.annotations = annos;
      d.savedAt = Date.now() + 50;
      localStorage.setItem(k, JSON.stringify(d));
    }, { uid: LISTENING_UNIT_ID, annos: listenAnnos });
    await tab1.reload({ waitUntil: "domcontentloaded" });
    await tab1.waitForSelector(".listen-body input.blank-input", { timeout: 15000 });
    await waitForCondition(async () => (await readSnap(tab1, LISTENING_UNIT_ID)).statusText.includes("已同步"), { label: "C4 big sync" });

    proxy.controls.interceptor = (info) => {
      if (info.path.includes(`/v1/learning/records/exam-draft/${LISTENING_UNIT_ID}`)) return { action: "drop" };
      return null;
    };
    await setBlankInput(tab1, "2", "raincoat-big-🎧");
    await tab1.close({ runBeforeUnload: true });
    await sleep(500);

    // Reopen while STILL offline
    const tab2 = await context.newPage();
    attachTrace(tab2, "tab2", trace);
    await openExamAndStart(tab2, origin, LISTENING_UNIT_ID, { channel: "listening", alreadyStarted: true });
    await sleep(1000);
    const snapOffline = await readSnap(tab2, LISTENING_UNIT_ID);
    const audioPos = await tab2.evaluate(() => window.__trainerPlayer?.st?.time ?? null);

    // Restore network and fire window 'online' event (NO extra typing, NO button click)
    proxy.controls.interceptor = null;
    await tab2.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitForCondition(
      async () => {
        const sn = await readSnap(tab2, LISTENING_UNIT_ID);
        const db = inspectUserDb(stateDir, userAId);
        return sn.statusText === "已存本机 · 已同步" && db.examDrafts[LISTENING_UNIT_ID]?.data?.answers?.["2"] === "raincoat-big-🎧";
      },
      { timeoutMs: 10000, label: "C4 auto online sync" }
    ).catch(() => null);

    const snapAfterOnline = await readSnap(tab2, LISTENING_UNIT_ID);
    const dbFinal = inspectUserDb(stateDir, userAId);
    return {
      checks: [
        { name: "listening_offline_reopen_keeps_audio_answers_annotations_and_unsynced_status", pass: snapOffline.inputs["2"] === "raincoat-big-🎧" && snapOffline.localDraftMeta?.annoCount === 180 && Number(audioPos) >= 4.5 && !snapOffline.statusText.includes("已同步") && snapOffline.statusText.includes("联网后同步"), detail: { snapOffline, audioPos } },
        { name: "online_event_auto_syncs_full_listening_big_draft", pass: snapAfterOnline.statusText === "已存本机 · 已同步" && dbFinal.examDrafts[LISTENING_UNIT_ID]?.data?.answers?.["2"] === "raincoat-big-🎧" && dbFinal.examDrafts[LISTENING_UNIT_ID]?.data?.annotations?.length === 180, detail: { status: snapAfterOnline.statusText, serverAnnos: dbFinal.examDrafts[LISTENING_UNIT_ID]?.data?.annotations?.length ?? null, serverQ2: dbFinal.examDrafts[LISTENING_UNIT_ID]?.data?.answers?.["2"] ?? null } }
      ],
      summary: { audioPos, offlineStatus: snapOffline.statusText, finalStatus: snapAfterOnline.statusText },
      trace: trace.slice(-40)
    };
  });

  // C5: Large draft stale receipt + two-tab account isolation (A -> B)
  await runCase("C5_large_draft_stale_receipt_and_account_isolation", "大草稿迟到旧回执不误报已同步 + 双标签切号 A->B 严格隔离（SQLite 与本机零泄漏）", async ({ origin, proxy, stateDir, context, userAId, userBId }) => {
    const trace = [];
    const tab1 = context.pages()[0] || (await context.newPage());
    attachTrace(tab1, "tab1", trace);

    await loginViaUi(tab1, origin, ACCOUNT_A);
    await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
    await setBlankInput(tab1, "1", "A-big-base");
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C5 A seed" });

    const bigAAnnos = makeSyntheticAnnotations(180, "SECRET_A");
    await tab1.evaluate(({ uid, annos }) => {
      const k = `trainer.exam.v1:${uid}`;
      const d = JSON.parse(localStorage.getItem(k));
      d.annotations = annos;
      d.savedAt = Date.now() + 50;
      localStorage.setItem(k, JSON.stringify(d));
    }, { uid: READING_UNIT_ID, annos: bigAAnnos });
    await tab1.reload({ waitUntil: "domcontentloaded" });
    await tab1.waitForSelector(".exam-body input.blank-input", { timeout: 15000 });
    await waitForCondition(async () => (await readSnap(tab1, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C5 A big synced" });

    // Delay PUT for v1 so while v1 is in-flight, user edits v2 and Tab 2 switches to B
    let v1PutSeen = false;
    proxy.controls.interceptor = (info) => {
      if (info.method === "PUT" && info.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`) && info.payloadMeta?.answers?.["2"] === "A-v1-slow") {
        v1PutSeen = true;
        return { action: "delay", ms: 1600 };
      }
      return null;
    };
    await setBlankInput(tab1, "2", "A-v1-slow");
    await waitForCondition(() => v1PutSeen, { timeoutMs: 8000, label: "C5 v1 slow PUT started" });
    // Edit v2 locally while v1 is still in flight
    await setBlankInput(tab1, "2", "A-v2-newer");
    await sleep(450); // local saved v2, debounce 2.5s not yet fired

    // Wait for v1 slow response to land, BEFORE v2's 2.5s debounce fires
    await sleep(1400);
    const snapMid = await readSnap(tab1, READING_UNIT_ID);
    const staleDidNotMisreport = !snapMid.statusText.includes("已同步") && snapMid.localDraftMeta?.answers?.["2"] === "A-v2-newer";

    // Now Tab 2 logs in directly as Account B -> Tab 1 becomes stale & closes
    proxy.controls.interceptor = null;
    const tab2 = await context.newPage();
    attachTrace(tab2, "tab2", trace);
    await loginViaUi(tab2, origin, ACCOUNT_B);
    await openExamAndStart(tab2, origin, READING_UNIT_ID, { channel: "reading" });
    await setBlankInput(tab2, "1", "B-clean-only");
    await waitForCondition(async () => (await readSnap(tab2, READING_UNIT_ID)).statusText.includes("已同步"), { label: "C5 B synced" });

    const snapTab1 = await readSnap(tab1, READING_UNIT_ID);
    await tab1.close({ runBeforeUnload: true });
    await sleep(500);

    const snapTab2 = await readSnap(tab2, READING_UNIT_ID);
    const dbB = inspectUserDb(stateDir, userBId);
    const dbBJson = JSON.stringify(dbB);
    return {
      checks: [
        { name: "late_v1_response_does_not_misreport_v2_synced_or_overwrite_local", pass: staleDidNotMisreport, detail: snapMid },
        { name: "tab1_blocked_stale_on_account_switch", pass: snapTab1.staleVisible === true, detail: { staleVisible: snapTab1.staleVisible } },
        { name: "account_B_local_and_sqlite_zero_leak_from_A_large_draft", pass: snapTab2.lsOwner === `acct:${userBId}` && snapTab2.localDraftMeta?.annoCount === 0 && !dbBJson.includes("SECRET_A") && !dbBJson.includes("A-v2-newer") && dbB.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "B-clean-only", detail: { lsOwner: snapTab2.lsOwner, tab2Annos: snapTab2.localDraftMeta?.annoCount, dbBAnswers: dbB.examDrafts[READING_UNIT_ID]?.data?.answers ?? null } }
      ],
      summary: { staleDidNotMisreport, tab1Stale: snapTab1.staleVisible, dbBLeaked: dbBJson.includes("SECRET_A") },
      trace: trace.slice(-40)
    };
  });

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

  console.log(`\n=== 29-large-drafts Chromium Loopback Summary: ${passed}/${results.length} PASS, ${failed} FAIL ===`);
  for (const r of results) {
    console.log(`- [${r.status}] ${r.id} (${r.durationMs}ms): ${r.title}`);
    for (const c of r.checks || []) {
      if (!c.pass) console.log(`    FAIL check: ${c.name} -> ${JSON.stringify(c.detail).slice(0, 260)}`);
    }
    if (r.status === "ERROR") console.log(`    ERROR: ${r.summary?.error?.slice(0, 300)}`);
  }

  await runAllCleanups();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await runAllCleanups();
  process.exit(2);
});
