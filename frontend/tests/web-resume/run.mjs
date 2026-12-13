#!/usr/bin/env node
/**
 * 12-web-resume 独立自动化回归（真实无头 Chromium + 真实候选 ExamView/drafts/web-records + 真实候选 webapi/server.mjs）
 *
 * 覆盖 09-exam-safety §5 与 06-draft-safety §5 网页听读恢复与双标签归属一致性：
 * - T1: 阅读末次输入 <400ms 切后台（visibilitychange），记录监听器顺序与 keepalive 时序
 * - T2: 阅读末次输入 <400ms 关页与重开（beforeunload/pagehide），区分本机可恢复与服务端已确认
 * - T3: 听力末次输入 <400ms + 音频位置关页重开（真实合成 WAV + 真实 webapi 媒体流）
 * - T4: 断网 / 同步失败状态区分（本机已保存 vs 服务端已确认）与联网后重载/重试恢复
 * - T5: 真实服务端 401 会话过期（草稿同步 401 + 交卷 401 + 同号重登恢复）
 * - T6: 同浏览器双标签 + 双合成账号：Tab 2 正常登出 A 并登录 B，复验 Tab 1 stale 阻断与双库隔离
 * - T7: 同浏览器双标签 + 双合成账号：Tab 2 直接 /#/login 换号 B（无先登出），复验队列中止与双库隔离
 * - T8: 同浏览器双标签 + 双合成账号：Tab 2 登录 B 已落 HttpOnly Cookie 但未同步 localStorage 的真实竞态窗口，
 *       Tab 1 触发保存/交卷直连真实 webapi，核验服务端是否将 A 的草稿/答卷写入 B 的 SQLite 学习库
 *
 * 退出码：0=全部通过，1=存在实证失败（红例），2=运行环境/初始化失败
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
const JOB_DIR = resolve(WORK_ROOT, "jobs/12-web-resume");

const TMP_BASE = process.env.TMPDIR || join(JOB_DIR, "tmp");
const HOME_BASE = process.env.HOME && process.env.HOME.startsWith(JOB_DIR) ? process.env.HOME : join(JOB_DIR, "home");
const CACHE_BASE =
  process.env.XDG_CACHE_HOME && process.env.XDG_CACHE_HOME.startsWith(JOB_DIR)
    ? process.env.XDG_CACHE_HOME
    : join(HOME_BASE, ".cache");
const EVIDENCE_DIR = process.env.WEB_RESUME_EVIDENCE_DIR || join(JOB_DIR, "evidence");

// Ensure os.tmpdir() inside startWebApi resolves into JOB_DIR/tmp
process.env.TMPDIR = TMP_BASE;
process.env.HOME = HOME_BASE;
process.env.XDG_CACHE_HOME = CACHE_BASE;

mkdirSync(TMP_BASE, { recursive: true, mode: 0o700 });
mkdirSync(HOME_BASE, { recursive: true, mode: 0o700 });
mkdirSync(CACHE_BASE, { recursive: true, mode: 0o700 });
mkdirSync(EVIDENCE_DIR, { recursive: true });

const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");
const RUN_ID = `run-${Date.now()}-${process.pid}`;
const RUN_ROOT = join(TMP_BASE, RUN_ID);
mkdirSync(RUN_ROOT, { recursive: true, mode: 0o700 });

const activeCleanups = new Set();
let cleaningUp = false;

async function runAllCleanups() {
  if (cleaningUp) return;
  cleaningUp = true;
  for (const fn of [...activeCleanups].reverse()) {
    try {
      await fn();
    } catch {
      /* best effort cleanup */
    }
    activeCleanups.delete(fn);
  }
  if (process.env.WEB_RESUME_KEEP_TMP !== "1") {
    try {
      rmSync(RUN_ROOT, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, async () => {
    await runAllCleanups();
    process.exit(2);
  });
}

function findChromiumExecutable() {
  // Prefer full Chromium (supports --headless=new real multi-tab visibilitychange + keepalive)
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
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForCondition(fn, { timeoutMs = 10000, intervalMs = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await sleep(intervalMs);
  }
  throw new Error(`Timeout waiting for ${label} (${timeoutMs}ms), last=${JSON.stringify(lastVal)}`);
}

/**
 * Passive browser-side observer script. Does NOT modify application behavior;
 * emits JSON telemetry lines over console.debug("__WR_TRACE__...") so Node captures
 * exact listener registration/execution order, localStorage writes, and fetch keepalive flags
 * even immediately prior to tab close.
 */
const PASSIVE_OBSERVER_INIT_SCRIPT = () => {
  if (window.__wrInstalled) return;
  window.__wrInstalled = true;
  const t0 = performance.now();
  const emit = (entry) => {
    try {
      const payload = { ...entry, tMs: Math.round((performance.now() - t0) * 10) / 10, ts: Date.now() };
      console.debug("__WR_TRACE__" + JSON.stringify(payload));
    } catch {
      /* ignore */
    }
  };

  let regSeq = 0;
  const trackedEvents = new Set(["visibilitychange", "pagehide", "beforeunload", "storage"]);
  const origAdd = EventTarget.prototype.addEventListener;
  const origRemove = EventTarget.prototype.removeEventListener;
  const wrapperMap = new WeakMap();

  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (trackedEvents.has(type) && typeof listener === "function") {
      const targetName = this === document ? "document" : this === window ? "window" : "other";
      const order = ++regSeq;
      let stackHint = "";
      try {
        const lines = String(new Error().stack || "").split("\n").slice(1, 4).map((l) => l.trim());
        stackHint = lines.join(" | ").slice(0, 180);
      } catch {
        /* ignore */
      }
      const fnName = listener.name || "(anon)";
      emit({ kind: "listener_reg", event: type, target: targetName, order, fnName, stackHint });

      const wrapped = function (...args) {
        const e = args[0];
        const extra =
          type === "visibilitychange"
            ? { visibilityState: document.visibilityState }
            : type === "storage" && e
            ? { key: e.key, newValue: e.newValue ? String(e.newValue).slice(0, 48) : null }
            : {};
        emit({ kind: "listener_fire", event: type, target: targetName, order, fnName, ...extra });
        return listener.apply(this, args);
      };
      let byType = wrapperMap.get(listener);
      if (!byType) {
        byType = new Map();
        wrapperMap.set(listener, byType);
      }
      byType.set(`${targetName}:${type}`, wrapped);
      return origAdd.call(this, type, wrapped, options);
    }
    return origAdd.call(this, type, listener, options);
  };

  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    if (trackedEvents.has(type) && typeof listener === "function") {
      const targetName = this === document ? "document" : this === window ? "window" : "other";
      const wrapped = wrapperMap.get(listener)?.get(`${targetName}:${type}`);
      if (wrapped) return origRemove.call(this, type, wrapped, options);
    }
    return origRemove.call(this, type, listener, options);
  };

  const origSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    if (this === window.localStorage && (k.startsWith("trainer.exam.v1:") || k.startsWith("trainer.draft.") || k.startsWith("trainer.web."))) {
      let meta = {};
      if (k.startsWith("trainer.exam.v1:")) {
        try {
          const parsed = JSON.parse(v);
          meta = { savedAt: parsed?.savedAt ?? null, answers: parsed?.answers ?? null, media: parsed?.media ?? null };
        } catch {
          /* ignore */
        }
      } else if (k === "trainer.draft.synced.v1") {
        try {
          meta = JSON.parse(v);
        } catch {
          /* ignore */
        }
      } else {
        meta = { value: String(v).slice(0, 64) };
      }
      emit({ kind: "ls_set", key: k, ...meta });
    }
    return origSetItem.call(this, k, v);
  };

  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const urlStr = typeof input === "string" ? input : input?.url || "";
    if (urlStr.includes("/web/api/")) {
      let path = urlStr;
      try {
        path = new URL(urlStr, location.origin).pathname;
      } catch {
        /* ignore */
      }
      const method = String(init?.method || (typeof input !== "string" && input?.method) || "GET").toUpperCase();
      const keepalive = Boolean(init?.keepalive);
      let idempotencyKey = null;
      if (init?.headers) {
        if (init.headers instanceof Headers) idempotencyKey = init.headers.get("Idempotency-Key");
        else if (Array.isArray(init.headers)) {
          const found = init.headers.find(([h]) => String(h).toLowerCase() === "idempotency-key");
          if (found) idempotencyKey = found[1];
        } else {
          for (const [hk, hv] of Object.entries(init.headers)) {
            if (hk.toLowerCase() === "idempotency-key") idempotencyKey = hv;
          }
        }
      }
      let bodyMeta = {};
      if (typeof init?.body === "string") {
        try {
          const j = JSON.parse(init.body);
          if (path.includes("/v1/learning/records/exam-draft/")) {
            bodyMeta = { baseRevision: j.baseRevision, savedAt: j.data?.savedAt ?? null, answers: j.data?.answers ?? null, isDelete: j.data === null };
          } else if (path.endsWith("/practice/v1/attempts")) {
            bodyMeta = { unitId: j.unitId, channel: j.channel };
          }
        } catch {
          /* ignore */
        }
      }
      emit({ kind: "fetch_start", method, path, keepalive, idempotencyKey, ...bodyMeta });
      return origFetch(input, init).then(
        (res) => {
          emit({ kind: "fetch_end", method, path, keepalive, idempotencyKey, status: res.status });
          return res;
        },
        (err) => {
          emit({ kind: "fetch_err", method, path, keepalive, idempotencyKey, error: String(err?.name || err?.message || err) });
          throw err;
        }
      );
    }
    return origFetch(input, init);
  };
};

function attachPageTrace(page, label, collector) {
  page.on("console", (msg) => {
    const text = msg.text();
    if (text.startsWith("__WR_TRACE__")) {
      try {
        const entry = JSON.parse(text.slice("__WR_TRACE__".length));
        collector.push({ tab: label, ...entry });
      } catch {
        /* ignore */
      }
    }
  });
}

async function loginViaUi(page, origin, { phone, password }, proxy) {
  await page.goto(`${origin}/web/#/login`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[name="phone"]', { timeout: 15000 });
  await page.fill('input[name="phone"]', phone);
  await page.fill('input[name="password"]', password);
  await page.click('button.wl-go[type="submit"]');
  try {
    await waitForCondition(
      async () => {
        const hash = await page.evaluate(() => location.hash);
        return hash && !hash.startsWith("#/login");
      },
      { timeoutMs: 12000, label: `login redirect for ${phone}` }
    );
  } catch (err) {
    const diag = await page.evaluate(() => ({
      hash: location.hash,
      errText: document.querySelector(".wl-err")?.textContent?.trim() || "",
      btnText: document.querySelector("button.wl-go")?.textContent?.trim() || "",
      btnDisabled: Boolean(document.querySelector("button.wl-go")?.disabled),
      lsUid: localStorage.getItem("trainer.web.uid"),
      lsSigned: localStorage.getItem("trainer.web.signedIn")
    }));
    throw new Error(`${err.message} | diag=${JSON.stringify(diag)} | api=${JSON.stringify((proxy?.apiEvents || []).slice(-6))}`);
  }
}

async function openExamAndStart(page, origin, unitId, { channel = "reading", alreadyStarted = false } = {}) {
  await page.goto(`${origin}/web/#/exam/${unitId}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".exam", { timeout: 15000 });
  if (!alreadyStarted) {
    // Wait for TimerSetup modal or exam-body/listen-body
    const startBtn = page.locator("button.btn.primary", { hasText: "开始考试" });
    await startBtn.waitFor({ state: "visible", timeout: 15000 });
    if (channel === "reading") {
      const untimedBtn = page.locator("button.ts-card", { hasText: "不计时" });
      if (await untimedBtn.isVisible().catch(() => false)) {
        await untimedBtn.click();
      }
    }
    await startBtn.click();
    await startBtn.waitFor({ state: "hidden", timeout: 10000 });
  }
  await page.waitForSelector(channel === "listening" ? ".listen-body input.blank-input" : ".exam-body input.blank-input", {
    timeout: 15000
  });
}

async function setBlankInput(page, qNum, value) {
  const loc = page.locator(`input.blank-input[data-q="${qNum}"]`);
  await loc.waitFor({ state: "visible", timeout: 10000 });
  await loc.fill(value);
}

async function readExamSnapshot(page, unitId) {
  return page.evaluate((uid) => {
    const statusEl = document.querySelector(".ex-save-status");
    const noticeEls = [...document.querySelectorAll(".ex-notice")].map((e) => e.textContent?.trim() || "");
    const staleEl = document.querySelector(".ex-stale");
    const inputs = {};
    document.querySelectorAll("input.blank-input[data-q]").forEach((inp) => {
      inputs[inp.dataset.q] = inp.value;
    });
    let localDraft = null;
    try {
      localDraft = JSON.parse(localStorage.getItem(`trainer.exam.v1:${uid}`) || "null");
    } catch {
      /* ignore */
    }
    let syncedReceipts = null;
    try {
      syncedReceipts = JSON.parse(localStorage.getItem("trainer.draft.synced.v1") || "null");
    } catch {
      /* ignore */
    }
    return {
      hash: location.hash,
      visibilityState: document.visibilityState,
      statusText: statusEl?.textContent?.trim() || "",
      notices: noticeEls,
      staleVisible: Boolean(staleEl),
      staleText: staleEl?.textContent?.trim() || "",
      examBodyVisible: Boolean(document.querySelector(".exam-body, .listen-body")),
      submitBtnVisible: Boolean(document.querySelector("button.finish")),
      inputs,
      lsOwner: localStorage.getItem("trainer.draft.owner.v1"),
      lsWebUid: localStorage.getItem("trainer.web.uid"),
      lsWebSignedIn: localStorage.getItem("trainer.web.signedIn"),
      localDraft,
      syncedReceipts
    };
  }, unitId);
}

async function main() {
  const chromiumExecutable = findChromiumExecutable();
  if (!chromiumExecutable) {
    console.error("Chromium executable not found locally.");
    process.exit(2);
  }
  if (!existsSync(PLAYWRIGHT_ENTRY)) {
    console.error(`Playwright module not found at ${PLAYWRIGHT_ENTRY}`);
    process.exit(2);
  }

  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));

  // Build isolated candidate web bundle into JOB_DIR/tmp/dist-web (never touches candidate/frontend/dist*)
  const distWebDir = join(TMP_BASE, "dist-web");
  const buildInfo = ensureIsolatedWebBuild(FRONTEND_DIR, distWebDir, {
    TMPDIR: TMP_BASE,
    HOME: HOME_BASE,
    XDG_CACHE_HOME: CACHE_BASE
  });

  // Build synthetic pack once per run inside RUN_ROOT
  const packInfo = await buildSyntheticPack(CANDIDATE_DIR, RUN_ROOT);
  const tls = createLoopbackCert(join(RUN_ROOT, "tls"));

  let caseCounter = 0;
  async function withIsolatedStack(caseId, fn) {
    const shortId = `s${++caseCounter}`;
    const caseRoot = join(RUN_ROOT, caseId);
    // Keep Unix socket path (stateDir/maintenance.sock) strictly under Linux 108-byte AF_UNIX sun_path limit
    const stateDir = join(TMP_BASE, shortId);
    const accountsDir = join(caseRoot, "accounts");
    const profileDir = join(caseRoot, "chrome-profile");
    rmSync(stateDir, { recursive: true, force: true });
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    mkdirSync(accountsDir, { recursive: true, mode: 0o700 });
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });

    let clockOffsetMs = 0;
    const clock = () => Date.now() + clockOffsetMs;
    const runStartMs = Date.now();
    const webApiPort = await findFreeStagingPort();

    let webapi = null;
    let proxy = null;
    let context = null;

    const cleanup = async () => {
      if (context) {
        const c = context;
        context = null;
        await c.close().catch(() => {});
      }
      if (proxy) {
        const p = proxy;
        proxy = null;
        await p.close().catch(() => {});
      }
      if (webapi) {
        const w = webapi;
        webapi = null;
        await w.close().catch(() => {});
      }
      if (process.env.WEB_RESUME_KEEP_TMP !== "1") {
        try {
          rmSync(stateDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    };
    activeCleanups.add(cleanup);

    try {
      // First start HTTPS proxy with placeholder resolver, then startWebApi with exact HTTPS origin
      let accountsRef = null;
      const resolveCookieUser = (token) => {
        if (!accountsRef || !token) return null;
        try {
          return String(accountsRef.verifyAccessToken(token).user.id);
        } catch {
          return "expired_or_invalid";
        }
      };

      proxy = await startHttpsProxy({
        tls,
        targetPort: webApiPort,
        resolveCookieUser,
        getRunStartMs: () => runStartMs
      });

      const webApiLogs = [];
      webapi = await startWebApi({
        stateDir,
        accountsDir,
        mediaRoot: packInfo.mediaRoot,
        packs: packInfo.refs,
        port: webApiPort,
        origin: proxy.origin,
        basePath: "/web",
        staticRoot: distWebDir,
        clock,
        env: {
          ...process.env,
          BANK_REGISTER_IP_DAY: "50",
          BANK_REGISTER_DEVICE_DAY: "50"
        },
        accessLog: (e) => webApiLogs.push(e)
      });
      accountsRef = webapi.accounts;

      // Pre-register synthetic accounts directly through the real accounts engine on isolated DB
      const regA = await webapi.accounts.register(
        { phone: ACCOUNT_A.phone, password: ACCOUNT_A.password, deviceId: `dev-a-${caseId}`, deviceName: "Synthetic Test A" },
        "127.0.0.0/8"
      );
      const regB = await webapi.accounts.register(
        { phone: ACCOUNT_B.phone, password: ACCOUNT_B.password, deviceId: `dev-b-${caseId}`, deviceName: "Synthetic Test B" },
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
        env: {
          ...process.env,
          TMPDIR: TMP_BASE,
          HOME: HOME_BASE,
          XDG_CACHE_HOME: CACHE_BASE
        }
      });
      await context.addInitScript(PASSIVE_OBSERVER_INIT_SCRIPT);

      return await fn({
        origin: proxy.origin,
        proxy,
        webapi,
        stateDir,
        context,
        userAId,
        userBId,
        webApiLogs,
        advanceClockMs(deltaMs) {
          clockOffsetMs += deltaMs;
        },
        resetClock() {
          clockOffsetMs = 0;
        }
      });
    } finally {
      await cleanup();
      activeCleanups.delete(cleanup);
    }
  }

  const results = [];
  const timelines = {};

  async function runCase(id, title, runner) {
    if (process.env.WEB_RESUME_ONLY && !id.startsWith(process.env.WEB_RESUME_ONLY)) return;
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    try {
      const out = await withIsolatedStack(id, runner);
      const passed = out.checks.every((c) => c.pass);
      results.push({
        id,
        title,
        status: passed ? "PASS" : "FAIL",
        durationMs: Date.now() - t0,
        startedAt,
        checks: out.checks,
        summary: out.summary,
        repro: out.repro || null,
        userImpact: passed ? null : out.userImpact || null
      });
      if (out.timeline) timelines[id] = out.timeline;
    } catch (err) {
      results.push({
        id,
        title,
        status: "ERROR",
        durationMs: Date.now() - t0,
        startedAt,
        checks: [],
        summary: { error: String(err?.stack || err?.message || err) },
        repro: null,
        userImpact: "Scenario execution threw an unexpected error."
      });
    }
  }

  // ============================================================================
  // T1: Reading <400ms background switch (visibilitychange) + keepalive timing
  // ============================================================================
  await runCase(
    "T1_reading_bg_under400_keepalive",
    "阅读末次输入 <400ms 切后台：本机落盘、监听顺序与 keepalive 时序",
    async ({ origin, proxy, stateDir, context, userAId }) => {
      const trace = [];
      const tab1 = context.pages()[0] || (await context.newPage());
      attachPageTrace(tab1, "tab1", trace);

      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab1, "1", "alpha-sync");

      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return snap.statusText.includes("已同步") && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "alpha-sync";
        },
        { timeoutMs: 10000, label: "T1 initial sync" }
      );

      // Headless Chromium has no OS compositor to mark tabs occluded on tab switch,
      // so we transition document.visibilityState to "hidden" and dispatch visibilitychange
      // to invoke all real registered listeners in exact browser registration order.
      // (Native Chromium beforeunload/pagehide/visibilitychange on tab close are also verified in T2/T3.)
      const regEvents = trace.filter((e) => e.kind === "listener_reg");
      trace.length = 0;
      proxy.clearEvents();
      const inputAt = Date.now();
      await setBlankInput(tab1, "2", "bg-under400");
      const afterInputMs = Date.now() - inputAt;

      await tab1.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const bgTriggeredAt = Date.now() - inputAt;
      await sleep(1500);

      const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
      const db = inspectUserDb(stateDir, userAId);
      const visListeners = trace.filter((e) => e.kind === "listener_fire" && e.event === "visibilitychange");
      const lsWrites = trace.filter((e) => e.kind === "ls_set" && e.key === `trainer.exam.v1:${READING_UNIT_ID}`);
      const draftFetches = trace.filter(
        (e) => e.kind === "fetch_start" && e.method === "PUT" && e.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)
      );
      const under400Fetch = draftFetches.find((f) => f.answers?.["2"] === "bg-under400");
      const proxyPut = proxy.apiEvents.find(
        (e) => e.method === "PUT" && e.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`) && e.answers?.["2"] === "bg-under400"
      );

      const checks = [
        {
          name: "visibilitychange_hidden_fired_under_400ms",
          pass: bgTriggeredAt < 400 && visListeners.some((e) => e.visibilityState === "hidden"),
          detail: {
            afterInputMs,
            bgTriggeredAt,
            visListenersCount: visListeners.length,
            listenerOrder: visListeners.map((v) => ({ order: v.order, fnName: v.fnName, tMs: v.tMs }))
          }
        },
        {
          name: "local_storage_immediately_saved_under400_edit",
          pass: snap.localDraft?.answers?.["2"] === "bg-under400",
          detail: { localQ2: snap.localDraft?.answers?.["2"] ?? null, lsWritesCount: lsWrites.length }
        },
        {
          name: "server_sqlite_received_under400_edit",
          pass: db.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "bg-under400",
          detail: { serverQ2: db.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] ?? null, proxyStatus: proxyPut?.status ?? null }
        },
        {
          name: "under400_background_put_uses_keepalive_true",
          pass: Boolean(under400Fetch && under400Fetch.keepalive === true),
          detail: {
            keepalive: under400Fetch ? under400Fetch.keepalive : null,
            listenerOrder: visListeners.map((v) => ({ order: v.order, fnName: v.fnName, tMs: v.tMs })),
            draftFetches: draftFetches.map((f) => ({ tMs: f.tMs, keepalive: f.keepalive, q2: f.answers?.["2"] ?? null }))
          }
        }
      ];

      return {
        checks,
        summary: {
          bgTriggeredMsAfterInput: bgTriggeredAt,
          localRecovered: snap.localDraft?.answers?.["2"] === "bg-under400",
          serverConfirmed: db.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "bg-under400",
          keepaliveUsedForUnder400Edit: under400Fetch ? under400Fetch.keepalive : null,
          statusText: snap.statusText
        },
        timeline: { listenerRegistrations: regEvents, browserTrace: trace, proxyEvents: proxy.apiEvents },
        repro: "登录阅读 91001 → 填 Q1 等待已同步 → 填 Q2='bg-under400' 后 <150ms 切换标签触发真实 visibilitychange:hidden",
        userImpact:
          "web/records.ts 在模块加载时早于 ExamView.vue 注册 visibilitychange，切后台时 records.ts 先触发但队列尚无 <400ms 新输入，随后 ExamView 调 flushRecords() 改走非 keepalive PUT；在移动端切后台即被系统冻结/强杀时，末次输入仅留本机未达云端。"
      };
    }
  );

  // ============================================================================
  // T2: Reading <400ms tab close & reopen (local recovery vs server confirmation)
  // ============================================================================
  await runCase(
    "T2_reading_close_under400_reopen",
    "阅读末次输入 <400ms 关页重开：区分本机可恢复与服务端已确认",
    async ({ origin, proxy, stateDir, context, userAId }) => {
      const trace = [];
      const anchorTab = context.pages()[0] || (await context.newPage());
      await anchorTab.goto("about:blank");

      const tab1 = await context.newPage();
      attachPageTrace(tab1, "tab1", trace);

      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab1, "1", "close-base");

      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return snap.statusText.includes("已同步") && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "close-base";
        },
        { timeoutMs: 10000, label: "T2 initial sync" }
      );

      const regEvents = trace.filter((e) => e.kind === "listener_reg");
      trace.length = 0;
      proxy.clearEvents();
      const inputAt = Date.now();
      await setBlankInput(tab1, "2", "close-under400");
      const closeStartMs = Date.now() - inputAt;

      // Close tab immediately (<400ms) with real beforeunload/pagehide
      await tab1.close({ runBeforeUnload: true });
      await sleep(1000);

      // Inspect server SQLite BEFORE reopening (proves whether close itself persisted to server!)
      const dbBeforeReopen = inspectUserDb(stateDir, userAId);
      const closeProxyPuts = proxy.apiEvents.filter(
        (e) => e.method === "PUT" && e.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)
      );
      const closeFetches = trace.filter(
        (e) => e.kind === "fetch_start" && e.method === "PUT" && e.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)
      );
      const under400CloseFetch = closeFetches.find((f) => f.answers?.["2"] === "close-under400");

      // Reopen exam in a new tab of the same browser profile
      const tab2 = await context.newPage();
      await openExamAndStart(tab2, origin, READING_UNIT_ID, { channel: "reading", alreadyStarted: true });
      const snapAfterReopen = await readExamSnapshot(tab2, READING_UNIT_ID);

      const checks = [
        {
          name: "closed_within_400ms_debounce",
          pass: closeStartMs < 400,
          detail: { closeStartMs }
        },
        {
          name: "local_reopen_recovers_under400_answer",
          pass: snapAfterReopen.inputs["1"] === "close-base" && snapAfterReopen.inputs["2"] === "close-under400",
          detail: { reopenInputs: snapAfterReopen.inputs, statusAfterReopen: snapAfterReopen.statusText }
        },
        {
          name: "server_sqlite_confirmed_under400_on_close_before_reopen",
          pass: dbBeforeReopen.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "close-under400",
          detail: {
            serverAnswersBeforeReopen: dbBeforeReopen.examDrafts[READING_UNIT_ID]?.data?.answers ?? null,
            closeProxyPuts: closeProxyPuts.map((p) => ({
              tMs: p.tMs,
              status: p.status,
              aborted: p.aborted,
              q2: p.answers?.["2"] ?? null
            }))
          }
        },
        {
          name: "close_put_uses_keepalive_true",
          pass: Boolean(under400CloseFetch && under400CloseFetch.keepalive === true),
          detail: {
            closeFetches: closeFetches.map((f) => ({ tMs: f.tMs, keepalive: f.keepalive, q2: f.answers?.["2"] ?? null })),
            lifecycleEvents: trace
              .filter((e) => e.kind === "listener_fire" && ["beforeunload", "pagehide", "visibilitychange"].includes(e.event))
              .map((e) => ({ event: e.event, order: e.order, fnName: e.fnName, tMs: e.tMs }))
          }
        }
      ];

      return {
        checks,
        summary: {
          closeStartMs,
          localReopenRecovered: snapAfterReopen.inputs["2"] === "close-under400",
          serverConfirmedBeforeReopen: dbBeforeReopen.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "close-under400",
          keepaliveUsedOnClose: under400CloseFetch ? under400CloseFetch.keepalive : null,
          statusAfterReopen: snapAfterReopen.statusText
        },
        timeline: { listenerRegistrations: regEvents, browserTrace: trace, proxyEvents: proxy.apiEvents },
        repro: "登录阅读 91001 → 填 Q1 等待已同步 → 填 Q2='close-under400' 后 <150ms 关闭标签页 → 检查服务端 SQLite 后新标签重开",
        userImpact:
          "关页瞬间 ExamView.onBeforeUnload 触发 saveNow({flushWeb:true})，将 <400ms 新输入以非 keepalive fetch 发出并清空 records.ts 队列；随后的 pagehide 无排队内容可走 keepalive，非 keepalive 请求在页面销毁时被浏览器中止，换设备或清存储重登会丢失末次输入。"
      };
    }
  );

  // ============================================================================
  // T3: Listening <400ms close & reopen (answers + audio position + server sync)
  // ============================================================================
  await runCase(
    "T3_listening_close_under400_reopen",
    "听力末次输入 <400ms + 音频进度关页重开：本地答案/音频位置与服务端确认",
    async ({ origin, proxy, stateDir, context, userAId }) => {
      const trace = [];
      const anchorTab = context.pages()[0] || (await context.newPage());
      await anchorTab.goto("about:blank");

      const tab1 = await context.newPage();
      attachPageTrace(tab1, "tab1", trace);

      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      // Enable trainer.debug so we can read real player duration/seek cleanly without mocking audio
      await tab1.evaluate(() => localStorage.setItem("trainer.debug", "1"));
      await openExamAndStart(tab1, origin, LISTENING_UNIT_ID, { channel: "listening" });

      // Wait for real WAV audio from webapi to load metadata & seek to 4.5s
      await waitForCondition(
        async () =>
          tab1.evaluate(() => {
            const p = window.__trainerPlayer;
            return p && p.st.duration >= 10;
          }),
        { timeoutMs: 10000, label: "T3 listening WAV metadata loaded" }
      );
      await tab1.evaluate(() => {
        window.__trainerPlayer.seek(4.5);
      });
      await setBlankInput(tab1, "1", "gate-7");

      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, LISTENING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return snap.statusText.includes("已同步") && db.examDrafts[LISTENING_UNIT_ID]?.data?.answers?.["1"] === "gate-7";
        },
        { timeoutMs: 10000, label: "T3 initial listening sync" }
      );

      const regEvents = trace.filter((e) => e.kind === "listener_reg");
      trace.length = 0;
      proxy.clearEvents();
      const inputAt = Date.now();
      await setBlankInput(tab1, "2", "jacket-under400");
      const closeStartMs = Date.now() - inputAt;

      await tab1.close({ runBeforeUnload: true });
      await sleep(1000);

      const dbBeforeReopen = inspectUserDb(stateDir, userAId);
      const closeFetches = trace.filter(
        (e) => e.kind === "fetch_start" && e.method === "PUT" && e.path.includes(`/v1/learning/records/exam-draft/${LISTENING_UNIT_ID}`)
      );
      const under400Fetch = closeFetches.find((f) => f.answers?.["2"] === "jacket-under400");

      const tab2 = await context.newPage();
      await openExamAndStart(tab2, origin, LISTENING_UNIT_ID, { channel: "listening", alreadyStarted: true });
      await sleep(300);
      const snapAfterReopen = await readExamSnapshot(tab2, LISTENING_UNIT_ID);
      const resumedAudio = await tab2.evaluate(() => ({
        time: window.__trainerPlayer?.st?.time ?? null,
        idx: window.__trainerPlayer?.st?.idx ?? null,
        playing: window.__trainerPlayer?.st?.playing ?? null
      }));

      const checks = [
        {
          name: "listening_closed_within_400ms",
          pass: closeStartMs < 400,
          detail: { closeStartMs }
        },
        {
          name: "listening_local_reopen_recovers_answers_and_audio_position",
          pass:
            snapAfterReopen.inputs["1"] === "gate-7" &&
            snapAfterReopen.inputs["2"] === "jacket-under400" &&
            Number(resumedAudio.time) >= 4.0 &&
            resumedAudio.playing === false,
          detail: { inputs: snapAfterReopen.inputs, resumedAudio, localMedia: snapAfterReopen.localDraft?.media ?? null }
        },
        {
          name: "listening_server_sqlite_confirmed_under400_on_close",
          pass: dbBeforeReopen.examDrafts[LISTENING_UNIT_ID]?.data?.answers?.["2"] === "jacket-under400",
          detail: {
            serverDraftBeforeReopen: dbBeforeReopen.examDrafts[LISTENING_UNIT_ID]?.data ?? null
          }
        },
        {
          name: "listening_close_put_uses_keepalive_true",
          pass: Boolean(under400Fetch && under400Fetch.keepalive === true),
          detail: { closeFetches: closeFetches.map((f) => ({ tMs: f.tMs, keepalive: f.keepalive, q2: f.answers?.["2"] ?? null })) }
        }
      ];

      return {
        checks,
        summary: {
          closeStartMs,
          localAnswersRecovered: snapAfterReopen.inputs["2"] === "jacket-under400",
          resumedAudioTime: resumedAudio.time,
          serverConfirmedBeforeReopen: dbBeforeReopen.examDrafts[LISTENING_UNIT_ID]?.data?.answers?.["2"] === "jacket-under400",
          keepaliveUsedOnClose: under400Fetch ? under400Fetch.keepalive : null
        },
        timeline: { listenerRegistrations: regEvents, browserTrace: trace, proxyEvents: proxy.apiEvents },
        repro: "登录听力 91002 → 播放进度定位至 4.5s、填 Q1 等已同步 → 填 Q2='jacket-under400' 后 <150ms 关页 → 检查服务端 SQLite 后重开",
        userImpact: "听力末次输入与音频进度在 <400ms 关页时本地可恢复，但云端 PUT 因非 keepalive 被关页中断，换端继续会丢最后一题。"
      };
    }
  );

  // ============================================================================
  // T4: Offline status distinction (local saved vs server confirmed) & recovery
  // ============================================================================
  await runCase(
    "T4_offline_distinction_and_retry",
    "断网与失败恢复：区分本机已保存、服务端已确认、联网重载与重试同步",
    async ({ origin, proxy, stateDir, context, userAId }) => {
      const trace = [];
      const tab1 = context.pages()[0] || (await context.newPage());
      attachPageTrace(tab1, "tab1", trace);

      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab1, "1", "online-seed");

      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return snap.statusText.includes("已同步") && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "online-seed";
        },
        { timeoutMs: 10000, label: "T4 initial online sync" }
      );

      // Inject network outage ONLY for draft sync PUT (real webapi stays up; localStorage works)
      proxy.clearEvents();
      proxy.controls.interceptor = (info) => {
        if (info.method === "PUT" && info.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)) {
          return { action: "drop" };
        }
        return null;
      };

      await setBlankInput(tab1, "2", "offline-edit-1");

      // Wait for 400ms local debounce + 2500ms sync debounce + 3 retries (0 + 600 + 1200ms) -> ~5.5s
      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          return snap.statusText.includes("联网后同步");
        },
        { timeoutMs: 12000, label: "T4 offline status transition to 联网后同步" }
      );

      const snapOffline = await readExamSnapshot(tab1, READING_UNIT_ID);
      const dbOffline = inspectUserDb(stateDir, userAId);
      const receiptOffline = Number(snapOffline.syncedReceipts?.items?.[`e:${READING_UNIT_ID}`] || 0);
      const localSavedAtOffline = Number(snapOffline.localDraft?.savedAt || 0);
      const offlinePutAttempts = proxy.apiEvents.filter(
        (e) => e.method === "PUT" && e.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)
      );

      // Restore network ONLY AFTER closing tab1 while still offline (true offline close -> come online -> reopen)
      const anchorTab = await context.newPage();
      await anchorTab.goto("about:blank");
      await tab1.close({ runBeforeUnload: true });
      await sleep(500);

      // Now restore network and reopen exam in a new tab WITHOUT typing anything new
      proxy.controls.interceptor = null;
      proxy.clearEvents();

      const tabReopen = await context.newPage();
      attachPageTrace(tabReopen, "tabReopen", trace);
      await openExamAndStart(tabReopen, origin, READING_UNIT_ID, { channel: "reading", alreadyStarted: true });
      await sleep(3500);
      const snapAfterOnlineReload = await readExamSnapshot(tabReopen, READING_UNIT_ID);
      const dbAfterOnlineReload = inspectUserDb(stateDir, userAId);

      // Sub-check T4b: Follow-up edit triggers retry and confirms server sync
      await setBlankInput(tabReopen, "3", "online-retry-ok");
      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tabReopen, READING_UNIT_ID);
          const db = inspectUserDb(stateDir, userAId);
          return snap.statusText.includes("已同步") && db.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] === "online-retry-ok";
        },
        { timeoutMs: 10000, label: "T4b online retry sync" }
      );
      const snapAfterRetry = await readExamSnapshot(tabReopen, READING_UNIT_ID);
      const dbAfterRetry = inspectUserDb(stateDir, userAId);
      const receiptAfterRetry = Number(snapAfterRetry.syncedReceipts?.items?.[`e:${READING_UNIT_ID}`] || 0);

      const checks = [
        {
          name: "offline_local_saved_and_ui_distinguishes_unsynced",
          pass:
            snapOffline.localDraft?.answers?.["2"] === "offline-edit-1" &&
            snapOffline.statusText === "已存本机 · 联网后同步" &&
            !snapOffline.statusText.includes("已同步") &&
            receiptOffline < localSavedAtOffline &&
            dbOffline.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === undefined,
          detail: {
            offlineStatusText: snapOffline.statusText,
            receiptOffline,
            localSavedAtOffline,
            serverQ2Offline: dbOffline.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] ?? null,
            offlineRetryCount: offlinePutAttempts.length
          }
        },
        {
          name: "reconnect_reload_auto_syncs_newer_local_draft_to_server",
          pass:
            snapAfterOnlineReload.inputs["2"] === "offline-edit-1" &&
            dbAfterOnlineReload.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "offline-edit-1" &&
            snapAfterOnlineReload.statusText === "已存本机 · 已同步",
          detail: {
            reloadedInputs: snapAfterOnlineReload.inputs,
            reloadedStatusText: snapAfterOnlineReload.statusText,
            serverQ2AfterReload: dbAfterOnlineReload.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] ?? null
          }
        },
        {
          name: "online_followup_edit_syncs_both_offline_and_new_answers",
          pass:
            snapAfterRetry.statusText === "已存本机 · 已同步" &&
            receiptAfterRetry >= Number(snapAfterRetry.localDraft?.savedAt || 0) &&
            dbAfterRetry.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "offline-edit-1" &&
            dbAfterRetry.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] === "online-retry-ok",
          detail: {
            finalStatusText: snapAfterRetry.statusText,
            receiptAfterRetry,
            finalLocalSavedAt: snapAfterRetry.localDraft?.savedAt ?? null,
            finalServerAnswers: dbAfterRetry.examDrafts[READING_UNIT_ID]?.data?.answers ?? null
          }
        }
      ];

      return {
        checks,
        summary: {
          offlineStatusText: snapOffline.statusText,
          offlineRetryCount: offlinePutAttempts.length,
          reloadStatusText: snapAfterOnlineReload.statusText,
          reloadServerHasOfflineEdit: dbAfterOnlineReload.examDrafts[READING_UNIT_ID]?.data?.answers?.["2"] === "offline-edit-1",
          retryStatusText: snapAfterRetry.statusText,
          retryServerSynced: dbAfterRetry.examDrafts[READING_UNIT_ID]?.data?.answers?.["3"] === "online-retry-ok"
        },
        timeline: { browserTrace: trace.slice(-80), proxyEvents: proxy.apiEvents },
        repro: "登录阅读 91001 → 填 Q1 已同步 → 断网填 Q2='offline-edit-1' 等重试失败（状态变为「已存本机 · 联网后同步」）→ 恢复网络后直接刷新重开页面（不再新输入）",
        userImpact:
          "离线状态区分本身准确（未谎报已同步），但若用户恢复网络后重开页面查看进度而不做新编辑，pullRecord 只拉取更新的云端版本而不会把更新的本机草稿自动补推上云，且界面无手动「立即重试同步」按钮。"
      };
    }
  );

  // ============================================================================
  // T5: Real 401 session expiry (draft sync 401 + submit 401 + same-account recovery)
  // ============================================================================
  await runCase(
    "T5_session_401_expiry_and_recovery",
    "真实 401 会话过期：草稿同步 401 提示、交卷 401 处理与同号重登恢复",
    async ({ origin, proxy, stateDir, context, userAId, advanceClockMs, resetClock }) => {
      const trace = [];
      const tab1 = context.pages()[0] || (await context.newPage());
      attachPageTrace(tab1, "tab1", trace);

      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab1, "1", "pre-401-ok");

      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          return snap.statusText.includes("已同步");
        },
        { timeoutMs: 10000, label: "T5 initial sync" }
      );

      // Advance server clock by 32 days -> both access token & refresh token expire legitimately on real webapi!
      advanceClockMs(32 * 24 * 3600 * 1000);
      proxy.clearEvents();

      // T5a: User enters a new answer while session is expired -> PUT hits real 401 -> refresh hits real 401
      await setBlankInput(tab1, "2", "during-401-draft");
      await waitForCondition(
        async () => proxy.apiEvents.some((e) => e.path === "/web/api/v1/auth/refresh" && e.status === 401),
        { timeoutMs: 10000, label: "T5a real 401 on draft PUT + refresh" }
      );
      await sleep(500);
      const snapAfterDraft401 = await readExamSnapshot(tab1, READING_UNIT_ID);

      // T5b: User clicks 交卷 -> 提交 -> POST /practice/v1/attempts hits real 401
      await tab1.click("button.finish");
      await tab1.locator("button.btn.primary", { hasText: "提交" }).click();
      await waitForCondition(
        async () => proxy.apiEvents.some((e) => e.path === "/web/api/practice/v1/attempts" && e.status === 401),
        { timeoutMs: 10000, label: "T5b real 401 on submit" }
      );
      await sleep(1000);
      const snapAfterSubmit401 = await readExamSnapshot(tab1, READING_UNIT_ID);

      // Check localStorage draft preservation after passive 401 (before re-login)
      const draftPreservedAfter401 = snapAfterSubmit401.localDraft?.answers?.["2"] === "during-401-draft";

      // Reset server clock and re-login as same Account A via real UI (handles either /#/login redirect or inline modal)
      resetClock();
      if (snapAfterSubmit401.hash.startsWith("#/login")) {
        await tab1.fill('input[name="phone"]', ACCOUNT_A.phone);
        await tab1.fill('input[name="password"]', ACCOUNT_A.password);
        await tab1.click('button.wl-go[type="submit"]');
      } else {
        await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
        await tab1.goto(`${origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "domcontentloaded" });
      }

      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          return snap.hash.startsWith(`#/exam/${READING_UNIT_ID}`) && snap.inputs["2"] === "during-401-draft";
        },
        { timeoutMs: 15000, label: "T5c same-account re-login draft recovery" }
      );
      const snapAfterRelogin = await readExamSnapshot(tab1, READING_UNIT_ID);

      // Submit successfully after re-login
      await tab1.click("button.finish");
      await tab1.locator("button.btn.primary", { hasText: "提交" }).click();
      await waitForCondition(
        async () => {
          const db = inspectUserDb(stateDir, userAId);
          return db.attempts.length >= 1;
        },
        { timeoutMs: 15000, label: "T5d submit succeeded after re-login" }
      );
      const dbFinalA = inspectUserDb(stateDir, userAId);

      const checks = [
        {
          name: "draft_sync_401_surfaces_expired_not_offline",
          pass: snapAfterDraft401.statusText.includes("登录已失效"),
          detail: {
            statusTextAfterDraft401: snapAfterDraft401.statusText,
            noticesAfterDraft401: snapAfterDraft401.notices,
            draftPutEvents: proxy.apiEvents
              .filter((e) => e.path.includes("exam-draft") || e.path.includes("/auth/refresh"))
              .map((e) => ({ method: e.method, path: e.path, status: e.status }))
          }
        },
        {
          name: "submit_401_keeps_examview_inline_expired_banner_without_forced_redirect",
          pass:
            snapAfterSubmit401.hash.startsWith(`#/exam/${READING_UNIT_ID}`) &&
            snapAfterSubmit401.notices.some((n) => n.includes("登录已失效")),
          detail: {
            hashAfterSubmit401: snapAfterSubmit401.hash,
            statusTextAfterSubmit401: snapAfterSubmit401.statusText,
            noticesAfterSubmit401: snapAfterSubmit401.notices
          }
        },
        {
          name: "passive_401_preserves_local_draft_and_same_account_relogin_submits",
          pass:
            draftPreservedAfter401 &&
            snapAfterRelogin.inputs["2"] === "during-401-draft" &&
            dbFinalA.attempts.some((a) => a.answers["1"] === "pre-401-ok" && a.answers["2"] === "during-401-draft"),
          detail: {
            draftPreservedAfter401,
            reloginInputs: snapAfterRelogin.inputs,
            finalAttemptsA: dbFinalA.attempts
          }
        }
      ];

      return {
        checks,
        summary: {
          statusAfterDraft401: snapAfterDraft401.statusText,
          hashAfterSubmit401: snapAfterSubmit401.hash,
          draftPreservedAfter401,
          sameAccountReloginRecoveredAndSubmitted: dbFinalA.attempts.some((a) => a.answers["2"] === "during-401-draft")
        },
        timeline: { proxyEvents: proxy.apiEvents },
        repro: "登录阅读 91001 → 服务端令牌过期（access+refresh 均 401）→ 输入 Q2 触发草稿同步 401，再点击交卷触发提交 401",
        userImpact:
          "1) 草稿同步遇 401 且刷新失败时，web/records.ts/session.ts 未派发 trainer-web-auth，状态栏误报「已存本机 · 联网后同步」而非「登录已失效」；2) 交卷遇 401 触发 expired 后，router.ts 的 onAuthChange 将非 signedIn 立即 router.replace('/login') 踢离做题页，使 ExamView 内联登录失效横幅与原位重登无法停留（所幸本机草稿未误删，同号重登后可恢复）。"
      };
    }
  );

  // ============================================================================
  // T6: Two real tabs, two accounts — Tab 2 logs out A & logs in B via UI
  // ============================================================================
  await runCase(
    "T6_two_tabs_logout_then_login_B",
    "双标签双账号（正常登出换号）：Tab 2 登出 A 并登录 B，复验 Tab 1 阻断与归属隔离",
    async ({ origin, proxy, stateDir, context, userAId, userBId }) => {
      const trace = [];
      const tab1 = context.pages()[0] || (await context.newPage());
      attachPageTrace(tab1, "tab1", trace);

      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab1, "1", "A-tab1-secret");
      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          const dbA = inspectUserDb(stateDir, userAId);
          return snap.statusText.includes("已同步") && dbA.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "A-tab1-secret";
        },
        { timeoutMs: 10000, label: "T6 Tab1 A synced" }
      );

      // Tab 2 in the SAME browser context logs out A via Settings (?page=more -> AccountPanel UI), then logs in as B
      const tab2 = await context.newPage();
      attachPageTrace(tab2, "tab2", trace);
      await tab2.goto(`${origin}/web/#/settings?page=more`, { waitUntil: "domcontentloaded" });
      const logoutBtn = tab2.locator("button", { hasText: "退出登录" }).first();
      await logoutBtn.waitFor({ state: "visible", timeout: 15000 });
      await logoutBtn.click();
      // Either LogoutDraftModal (if Tab 1's 2s tick wrote a newer unsynced savedAt) or confirmDialog appears
      const dialog = tab2.locator("[role='dialog']").last();
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      const ackBox = dialog.locator('input[type="checkbox"]');
      if (await ackBox.isVisible().catch(() => false)) {
        await ackBox.check();
        await dialog.locator("button", { hasText: "放弃草稿并退出" }).click();
      } else {
        await dialog.locator("button.btn.primary", { hasText: "退出登录" }).click();
      }
      await waitForCondition(async () => (await tab2.evaluate(() => location.hash)).startsWith("#/login"), {
        timeoutMs: 10000,
        label: "T6 Tab2 redirected to login after logout"
      });

      await loginViaUi(tab2, origin, ACCOUNT_B, proxy);
      await openExamAndStart(tab2, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab2, "1", "B-tab2-clean");
      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab2, READING_UNIT_ID);
          const dbB = inspectUserDb(stateDir, userBId);
          return snap.statusText.includes("已同步") && dbB.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "B-tab2-clean";
        },
        { timeoutMs: 10000, label: "T6 Tab2 B synced" }
      );

      // Now inspect Tab 1, trigger foreground/background and close Tab 1
      await tab1.bringToFront();
      await sleep(300);
      const snapTab1 = await readExamSnapshot(tab1, READING_UNIT_ID);
      await tab2.bringToFront();
      await sleep(200);
      await tab1.close({ runBeforeUnload: true });
      await sleep(600);

      const snapTab2After = await readExamSnapshot(tab2, READING_UNIT_ID);
      const dbA = inspectUserDb(stateDir, userAId);
      const dbB = inspectUserDb(stateDir, userBId);

      const checks = [
        {
          name: "tab1_detected_stale_and_hid_exam_and_submit",
          pass: snapTab1.staleVisible && !snapTab1.examBodyVisible && !snapTab1.submitBtnVisible,
          detail: {
            staleVisible: snapTab1.staleVisible,
            examBodyVisible: snapTab1.examBodyVisible,
            submitBtnVisible: snapTab1.submitBtnVisible,
            tab1Hash: snapTab1.hash
          }
        },
        {
          name: "localstorage_remains_exclusively_account_B",
          pass:
            snapTab2After.lsOwner === `acct:${userBId}` &&
            snapTab2After.localDraft?.answers?.["1"] === "B-tab2-clean" &&
            !JSON.stringify(snapTab2After.localDraft || {}).includes("A-tab1-secret"),
          detail: {
            lsOwner: snapTab2After.lsOwner,
            localAnswers: snapTab2After.localDraft?.answers ?? null
          }
        },
        {
          name: "server_sqlite_strictly_isolated_between_A_and_B",
          pass:
            dbA.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "A-tab1-secret" &&
            dbB.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "B-tab2-clean" &&
            !JSON.stringify(dbB).includes("A-tab1-secret") &&
            dbB.attempts.length === 0,
          detail: {
            dbADraft: dbA.examDrafts[READING_UNIT_ID]?.data?.answers ?? null,
            dbBDraft: dbB.examDrafts[READING_UNIT_ID]?.data?.answers ?? null,
            dbBAttempts: dbB.attempts
          }
        }
      ];

      return {
        checks,
        summary: {
          tab1StaleBlocked: snapTab1.staleVisible,
          tab1ExamHidden: !snapTab1.examBodyVisible,
          localOwner: snapTab2After.lsOwner,
          dbBIsolated: !JSON.stringify(dbB).includes("A-tab1-secret")
        },
        timeline: {
          storageEvents: trace.filter((e) => e.kind === "listener_fire" && e.event === "storage"),
          proxyEvents: proxy.apiEvents
        }
      };
    }
  );

  // ============================================================================
  // T7: Two real tabs, two accounts — Tab 2 logs into B directly via /#/login
  // ============================================================================
  await runCase(
    "T7_two_tabs_direct_login_B_no_logout",
    "双标签双账号（无登出直接换号）：Tab 2 直接 /#/login 登录 B，复验待传队列中止与隔离",
    async ({ origin, proxy, stateDir, context, userAId, userBId }) => {
      const trace = [];
      const tab1 = context.pages()[0] || (await context.newPage());
      attachPageTrace(tab1, "tab1", trace);

      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab1, "1", "A-direct-base");
      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          return snap.statusText.includes("已同步");
        },
        { timeoutMs: 10000, label: "T7 Tab1 A synced" }
      );

      // Prepare Tab 2 already on /#/login with Account B credentials filled
      const tab2 = await context.newPage();
      attachPageTrace(tab2, "tab2", trace);
      await tab2.goto(`${origin}/web/#/login`, { waitUntil: "domcontentloaded" });
      await tab2.fill('input[name="phone"]', ACCOUNT_B.phone);
      await tab2.fill('input[name="password"]', ACCOUNT_B.password);

      // Tab 1 writes a new local answer and waits 550ms so writeDraft queues a 2500ms web sync timer
      await tab1.bringToFront();
      await setBlankInput(tab1, "2", "A-queued-unsynced");
      await sleep(550);

      // Immediately switch to Tab 2 and submit B's login while Tab 1's 2500ms sync timer is still pending!
      proxy.clearEvents();
      await tab2.bringToFront();
      await tab2.click('button.wl-go[type="submit"]');
      await waitForCondition(async () => !(await tab2.evaluate(() => location.hash)).startsWith("#/login"), {
        timeoutMs: 15000,
        label: "T7 Tab2 direct login B"
      });

      // Wait past Tab 1's 2500ms timer to verify A's queued draft is NOT pushed to B!
      await sleep(3000);

      const snapTab1 = await readExamSnapshot(tab1, READING_UNIT_ID);
      await openExamAndStart(tab2, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab2, "1", "B-direct-clean");
      await waitForCondition(
        async () => {
          const dbB = inspectUserDb(stateDir, userBId);
          return dbB.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "B-direct-clean";
        },
        { timeoutMs: 10000, label: "T7 Tab2 B synced" }
      );

      const dbB = inspectUserDb(stateDir, userBId);
      const leakedPutToB = proxy.apiEvents.filter(
        (e) =>
          e.method === "PUT" &&
          e.path.includes("exam-draft") &&
          e.cookieUserId === userBId &&
          JSON.stringify(e.answers || {}).includes("A-queued-unsynced")
      );

      const checks = [
        {
          name: "tab1_stale_blocked_after_direct_login_B",
          pass: snapTab1.staleVisible && !snapTab1.examBodyVisible,
          detail: { staleVisible: snapTab1.staleVisible, examBodyVisible: snapTab1.examBodyVisible }
        },
        {
          name: "tab1_pending_queue_cancelled_zero_leak_to_B",
          pass:
            leakedPutToB.length === 0 &&
            !JSON.stringify(dbB).includes("A-queued-unsynced") &&
            !JSON.stringify(dbB).includes("A-direct-base") &&
            dbB.examDrafts[READING_UNIT_ID]?.data?.answers?.["1"] === "B-direct-clean",
          detail: {
            leakedPutToB,
            dbBDraft: dbB.examDrafts[READING_UNIT_ID]?.data?.answers ?? null
          }
        }
      ];

      return {
        checks,
        summary: {
          tab1StaleBlocked: snapTab1.staleVisible,
          leakedPutToBCount: leakedPutToB.length,
          dbBIsolated: !JSON.stringify(dbB).includes("A-queued-unsynced")
        },
        timeline: {
          storageEvents: trace.filter((e) => e.kind === "listener_fire" && e.event === "storage"),
          proxyEvents: proxy.apiEvents
        }
      };
    }
  );

  // ============================================================================
  // T8: Two real tabs, two accounts — Cookie-before-localStorage race window (09 §5 #4)
  // ============================================================================
  await runCase(
    "T8_two_tabs_cookie_race_server_ownership",
    "双标签 Cookie 先于 localStorage 竞态窗口：旧标签保存/交卷直连真实 Web API 服务端归属校验",
    async ({ origin, proxy, stateDir, context, userAId, userBId }) => {
      const trace = [];
      const tab1 = context.pages()[0] || (await context.newPage());
      attachPageTrace(tab1, "tab1", trace);

      // Tab 1 logs in as Account A and fills answers on Reading 91001
      await loginViaUi(tab1, origin, ACCOUNT_A, proxy);
      await openExamAndStart(tab1, origin, READING_UNIT_ID, { channel: "reading" });
      await setBlankInput(tab1, "1", "A-RACE-SUBMIT");
      await setBlankInput(tab1, "2", "A-RACE-INITIAL");
      await waitForCondition(
        async () => {
          const snap = await readExamSnapshot(tab1, READING_UNIT_ID);
          return snap.statusText.includes("已同步");
        },
        { timeoutMs: 10000, label: "T8 Tab1 A synced" }
      );

      // Tab 2 opens /web/#/login in the SAME browser context.
      // Reproduce the exact async window inside bridge.ts login():
      //   1. POST /web/api/v1/auth/login returns 200 + Set-Cookie(__Host-ielts-access = Account B)
      //   2. Browser's shared Cookie Jar is NOW Account B, BEFORE rememberUser() -> await clearData() -> localStorage.setItem('trainer.web.uid', B) notifies Tab 1!
      const tab2 = await context.newPage();
      attachPageTrace(tab2, "tab2", trace);
      await tab2.goto(`${origin}/web/#/login`, { waitUntil: "domcontentloaded" });

      proxy.clearEvents();
      const loginBRes = await tab2.evaluate(async (creds) => {
        const r = await fetch("/web/api/v1/auth/login", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phone: creds.phone,
            password: creds.password,
            deviceId: "race-window-device-b",
            deviceName: "Race Window Tab2"
          })
        });
        return { status: r.status, body: await r.json().catch(() => null) };
      }, ACCOUNT_B);

      if (loginBRes.status !== 200 || String(loginBRes.body?.user?.id) !== userBId) {
        throw new Error(`Unexpected loginBRes: ${JSON.stringify(loginBRes)}`);
      }

      // Verify Tab 1 cannot see the HttpOnly cookie change and is NOT stale yet
      await tab1.bringToFront();
      const snapTab1InRaceWindow = await readExamSnapshot(tab1, READING_UNIT_ID);

      // In this real window, Tab 1 edits Q2 and clicks 交卷 -> 提交 (which also triggers saveNow({flushWeb:true}) + POST /practice/v1/attempts!)
      await setBlankInput(tab1, "2", "A-RACE-LEAK-DRAFT");
      await tab1.click("button.finish");
      await tab1.locator("button.btn.primary", { hasText: "提交" }).click();

      // Wait for both the draft PUT and attempt POST to reach real webapi
      await waitForCondition(
        async () => proxy.apiEvents.some((e) => e.path === "/web/api/practice/v1/attempts" && e.status !== null),
        { timeoutMs: 10000, label: "T8 Tab1 submit reached real webapi" }
      );
      await sleep(800);

      const dbA = inspectUserDb(stateDir, userAId);
      const dbB = inspectUserDb(stateDir, userBId);

      const raceDraftPuts = proxy.apiEvents.filter(
        (e) => e.method === "PUT" && e.path.includes(`/v1/learning/records/exam-draft/${READING_UNIT_ID}`)
      );
      const raceAttemptPosts = proxy.apiEvents.filter((e) => e.method === "POST" && e.path === "/web/api/practice/v1/attempts");

      const leakedDraftInB = JSON.stringify(dbB.examDrafts).includes("A-RACE-LEAK-DRAFT") ||
        JSON.stringify(dbB.examDrafts).includes("A-RACE-SUBMIT");
      const leakedAttemptInB = dbB.attempts.some(
        (a) => a.answers["1"] === "A-RACE-SUBMIT" || a.answers["2"] === "A-RACE-LEAK-DRAFT"
      );

      const checks = [
        {
          name: "race_window_established_cookie_B_while_tab1_localstorage_still_A",
          pass:
            !snapTab1InRaceWindow.staleVisible &&
            snapTab1InRaceWindow.lsOwner === `acct:${userAId}` &&
            raceAttemptPosts.some((e) => e.cookieUserId === userBId),
          detail: {
            tab1StaleBeforeSubmit: snapTab1InRaceWindow.staleVisible,
            tab1LsOwner: snapTab1InRaceWindow.lsOwner,
            attemptCookieUserIds: raceAttemptPosts.map((e) => ({ status: e.status, cookieUserId: e.cookieUserId, answers: e.answers })),
            draftPutEvents: raceDraftPuts.map((e) => ({
              status: e.status,
              cookieUserId: e.cookieUserId,
              isDelete: e.isDelete,
              answers: e.answers
            }))
          }
        },
        {
          name: "server_rejects_cross_account_draft_and_attempt_writes_into_B",
          pass:
            !leakedDraftInB &&
            !leakedAttemptInB &&
            raceAttemptPosts.every((e) => e.status === 401 || e.status === 403 || e.status === 409),
          detail: {
            leakedDraftInB,
            leakedAttemptInB,
            dbBAttempts: dbB.attempts,
            dbBDrafts: dbB.examDrafts,
            dbAAttemptsCount: dbA.attempts.length,
            raceAttemptStatuses: raceAttemptPosts.map((e) => e.status)
          }
        }
      ];

      return {
        checks,
        summary: {
          userAId,
          userBId,
          tab1StaleInRaceWindow: snapTab1InRaceWindow.staleVisible,
          attemptHttpStatus: raceAttemptPosts[0]?.status ?? null,
          attemptCookieUserId: raceAttemptPosts[0]?.cookieUserId ?? null,
          leakedDraftIntoAccountBSqlite: leakedDraftInB,
          leakedAttemptIntoAccountBSqlite: leakedAttemptInB,
          accountBAttemptCount: dbB.attempts.length
        },
        timeline: { proxyEvents: proxy.apiEvents },
        repro:
          "同浏览器双标签：Tab 1 以账号 A 打开阅读 91001 并作答 → Tab 2 发起真实 POST /web/api/v1/auth/login 登录账号 B（HttpOnly Cookie 立即切为 B，在 rememberUser/clearData 写 localStorage 前的竞态窗口）→ Tab 1 保存并点击交卷",
        userImpact:
          "高危跨账号串号写入：前端无法读取 HttpOnly Cookie，且前端写入请求与真实 webapi 均无期望账号头/会话绑定校验；在 Cookie 已切换为 B 而 localStorage 尚未通知旧标签的窗口内，旧标签 A 的草稿保存与交卷 POST 直接被服务端返回 200 并写入账号 B 的 SQLite 学习库。"
      };
    }
  );

  // Clean up temp run artifacts & write concise evidence JSON
  await runAllCleanups();

  const passedCount = results.filter((r) => r.status === "PASS").length;
  const failedCount = results.filter((r) => r.status !== "PASS").length;
  const reportPayload = {
    suite: "12-web-resume",
    executedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      chromium: chromiumExecutable,
      isolatedWebBuild: buildInfo,
      candidateWebApi: "real startWebApi (loopback HTTPS proxy + isolated per-case SQLite)",
      mockedWebApi: false
    },
    totals: {
      total: results.length,
      passed: passedCount,
      failed: failedCount
    },
    cases: results
  };

  const resultsPath = join(EVIDENCE_DIR, "results.json");
  const timelinesPath = join(EVIDENCE_DIR, "timelines.json");
  writeFileSync(resultsPath, JSON.stringify(reportPayload, null, 2) + "\n", "utf8");
  writeFileSync(timelinesPath, JSON.stringify(timelines, null, 2) + "\n", "utf8");

  console.log(
    JSON.stringify(
      {
        suite: reportPayload.suite,
        executedAt: reportPayload.executedAt,
        totals: reportPayload.totals,
        evidence: { resultsPath, timelinesPath },
        cases: results.map((r) => ({
          id: r.id,
          status: r.status,
          durationMs: r.durationMs,
          failedChecks: r.checks.filter((c) => !c.pass).map((c) => c.name),
          summary: r.summary
        }))
      },
      null,
      2
    )
  );

  process.exit(failedCount > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await runAllCleanups();
  process.exit(2);
});
