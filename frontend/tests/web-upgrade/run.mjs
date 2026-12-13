#!/usr/bin/env node
/**
 * 39-web-upgrade 手机网页版双版本升级中断与恢复回归套件（真实 Service Worker + 真实无头 Chromium + 真实候选构建）
 *
 * 覆盖场景：
 * - S1: 冷启动与首次安装（正例：健康安装+断网重开+懒加载离线可用；反例：冷启动单资源 503 不激活残缺 SW，恢复后正常安装）
 * - S2: A→B 升级中入口 HTML 已更新但 B 入口脚本 503：旧标签不断答保留草稿、重开进入可用 A 版、恢复后切到 B 版
 * - S3: A→B 升级中 B 入口样式 503：重开保持可用带样式 A 版、恢复后切到带样式 B 版
 * - S4: A→B 升级中仅 B 懒加载练习分块 503 + 断网重开：重开进入 A 版且离线能打开练习页与草稿；恢复后切到 B 版且 B 懒加载离线可用
 * - S5: A→B 升级中途断网（HTML_B / SW_B 已下发后资产断网）+ 在线事件自动恢复切换 B 版
 * - S6: 新旧多标签共存 + 三版本 A→B→C 缓存上限验证（旧标签不被刷新且能懒加载 A 剩余分块；新标签进 B；升 C 后清掉 A 专属旧缓存）
 * - S7: 隐私/非缓存边界（不缓存 /web/api/*、答案与 /v1/media/*）、不清用户存储、作用域 /web/ 与 trainer.web.nosw=1 停用行为
 * - S8: 旧客户端（baseline 未修 sw.js）局限反例 + 既有用户平滑迁移至修复版后获得保护正例
 * - S9: 真实候选 vite build --mode web 双版本产物 + 真实 candidate/webapi/server.mjs 登录做题草稿升级中断与恢复
 *
 * 退出码：0=全部通过，1=存在失败项，2=运行环境初始化异常
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildRealDualCandidateReleases,
  buildSyntheticRelease,
  compileRealFreshJs,
  createShortLivedLoopbackCert,
  findChromiumExecutable,
  startRealCandidateDualServer,
  startSyntheticUpgradeServer
} from "./fixtures.mjs";
import {
  ACCOUNT_A,
  READING_UNIT_ID,
  buildSyntheticPack,
  findFreeStagingPort
} from "../web-resume/fixtures.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");
const BASELINE_DIR = resolve(WORK_ROOT, "baseline");
const JOB_DIR = resolve(WORK_ROOT, "jobs/39-web-upgrade");

const TMP_BASE = process.env.TMPDIR || resolve(WORK_ROOT, "t39");
const EVIDENCE_DIR = process.env.WEB_UPGRADE_EVIDENCE_DIR || join(JOB_DIR, "evidence");
const HOME_BASE = join(TMP_BASE, "home");
const CACHE_BASE = join(HOME_BASE, ".cache");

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

const CANDIDATE_SW = resolve(FRONTEND_DIR, "src/web/sw.js");
const CANDIDATE_FRESH = resolve(FRONTEND_DIR, "src/web/fresh.ts");
const BASELINE_SW = resolve(BASELINE_DIR, "frontend/src/web/sw.js");
const BASELINE_FRESH = resolve(BASELINE_DIR, "frontend/src/web/fresh.ts");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const activeCleanups = new Set();
let cleaningUp = false;
async function cleanupAll() {
  if (cleaningUp) return;
  cleaningUp = true;
  for (const fn of [...activeCleanups].reverse()) {
    try {
      await fn();
    } catch {
      /* ignore */
    }
    activeCleanups.delete(fn);
  }
  if (process.env.WEB_UPGRADE_KEEP_TMP !== "1") {
    try {
      rmSync(RUN_ROOT, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, async () => {
    await cleanupAll();
    process.exit(2);
  });
}

async function waitFor(fn, { timeoutMs = 12000, intervalMs = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`Timeout waiting for ${label} (${timeoutMs}ms), last=${JSON.stringify(last)}`);
}

async function launchIsolatedContext(chromium, chromiumPath, tls, name) {
  const profileDir = join(RUN_ROOT, `profile-${name}`);
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromiumPath,
    headless: true,
    ignoreHTTPSErrors: true,
    serviceWorkers: "allow",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    args: [
      "--headless=new",
      `--ignore-certificate-errors-spki-list=${tls.spkiSha256}`,
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage"
    ]
  });
  const anchor = ctx.pages()[0] || (await ctx.newPage());
  await anchor.goto("about:blank");
  const closer = async () => {
    try {
      await ctx.close();
    } catch {
      /* ignore */
    }
  };
  activeCleanups.add(closer);
  return { ctx, anchor, close: async () => { activeCleanups.delete(closer); await closer(); } };
}

async function inspectSwAndCaches(page) {
  return await page.evaluate(async () => {
    const sw = navigator.serviceWorker;
    const regs = sw ? await sw.getRegistrations() : [];
    const regInfo = regs.map((r) => ({
      scope: r.scope,
      active: r.active?.state || null,
      waiting: r.waiting?.state || null,
      installing: r.installing?.state || null
    }));
    const controller = sw?.controller ? sw.controller.scriptURL : null;
    let swVersion = null;
    if (sw?.controller) {
      swVersion = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(null), 2000);
        const onMsg = (ev) => {
          if (ev.data && typeof ev.data.version === "string") {
            clearTimeout(t);
            sw.removeEventListener("message", onMsg);
            resolve(ev.data.version);
          }
        };
        sw.addEventListener("message", onMsg);
        sw.controller.postMessage("version");
      });
    }
    const cacheNames = typeof caches !== "undefined" ? await caches.keys() : [];
    const cacheEntries = {};
    for (const name of cacheNames) {
      const c = await caches.open(name);
      const keys = await c.keys();
      cacheEntries[name] = keys.map((k) => new URL(k.url).pathname).sort();
    }
    return { controller, swVersion, regs: regInfo, cacheNames: cacheNames.sort(), cacheEntries };
  });
}

async function waitForActiveSwVersion(page, expectedVersion, timeoutMs = 12000) {
  return await waitFor(
    async () => {
      const info = await inspectSwAndCaches(page);
      const isActivated = info.regs.some((r) => r.active === "activated");
      return info.swVersion === expectedVersion && isActivated ? info : null;
    },
    { timeoutMs, intervalMs: 120, label: `SW version ${expectedVersion} (activated)` }
  );
}

async function triggerSwUpdate(page) {
  return await page.evaluate(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    const outcomes = [];
    for (const r of regs) {
      try {
        await r.update();
        outcomes.push({ scope: r.scope, ok: true });
      } catch (err) {
        outcomes.push({ scope: r.scope, ok: false, error: String(err?.message || err) });
      }
    }
    return outcomes;
  });
}

async function waitForSyntheticBoot(page, { timeoutMs = 5000 } = {}) {
  try {
    await page.waitForFunction(() => window.__bootReady === true, undefined, { timeout: timeoutMs });
    return await page.evaluate(() => ({
      booted: true,
      appVersion: window.__appVersion || null,
      appBuildHash: window.__appBuildHash || null,
      tabSessionId: window.__tabSessionId || null,
      borderTopColor: getComputedStyle(document.body).borderTopColor,
      loadedLazyExam: window.__loadedLazyExam || null,
      loadedLazyReview: window.__loadedLazyReview || null,
      lazyError: window.__lazyError || null,
      draftRaw: localStorage.getItem("trainer.draft.v1.acct:1:91001"),
      bodyText: (document.body.innerText || "").slice(0, 160)
    }));
  } catch (err) {
    const diag = await page.evaluate(() => ({
      booted: false,
      appVersion: window.__appVersion || null,
      borderTopColor: document.body ? getComputedStyle(document.body).borderTopColor : null,
      bodyText: document.body ? (document.body.innerText || "").slice(0, 160) : "",
      htmlSnippet: document.documentElement ? document.documentElement.outerHTML.slice(0, 300) : ""
    })).catch(() => ({ booted: false, evalFailed: true }));
    return { ...diag, waitError: String(err?.message || err) };
  }
}

async function closeOriginPages(ctx, anchor) {
  for (const p of ctx.pages()) {
    if (p !== anchor) {
      try {
        await p.close();
      } catch {
        /* ignore */
      }
    }
  }
  await sleep(150);
}

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function runScenario(name, fn) {
  const only = process.env.WEB_UPGRADE_ONLY;
  if (only && !only.split(",").some((p) => name.startsWith(p.trim()))) {
    return null;
  }
  const t0 = Date.now();
  try {
    const metrics = await fn();
    const durationMs = Date.now() - t0;
    console.log(`[PASS] ${name} (${durationMs}ms)`);
    return { name, status: "PASS", durationMs, metrics };
  } catch (err) {
    const durationMs = Date.now() - t0;
    console.error(`[FAIL] ${name} (${durationMs}ms): ${err?.message || err}`);
    return {
      name,
      status: "FAIL",
      durationMs,
      error: String(err?.message || err),
      stack: String(err?.stack || "").split("\n").slice(0, 6).join("\n")
    };
  }
}

async function main() {
  const chromiumPath = findChromiumExecutable();
  const pw = await import(PLAYWRIGHT_ENTRY);
  const chromium = pw.chromium;
  const tls = createShortLivedLoopbackCert(join(RUN_ROOT, "tls"));

  const freshJs = await compileRealFreshJs(FRONTEND_DIR, CANDIDATE_FRESH);
  const baselineFreshJs = await compileRealFreshJs(FRONTEND_DIR, BASELINE_FRESH);

  const relA = buildSyntheticRelease({ tag: "A", swSourcePath: CANDIDATE_SW, freshJs });
  const relB = buildSyntheticRelease({ tag: "B", swSourcePath: CANDIDATE_SW, freshJs });
  const relC = buildSyntheticRelease({ tag: "C", swSourcePath: CANDIDATE_SW, freshJs });
  const relLegacyA = buildSyntheticRelease({ tag: "LA", swSourcePath: BASELINE_SW, freshJs: baselineFreshJs });

  const results = [];

  // -------------------------------------------------------------------------
  // S1: Cold start & first install (negative 503 + positive offline launch)
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S1_cold_start_and_offline_launch", async () => {
      // S1a: Negative — cold start with a lazy asset returning 503 must NOT activate a broken SW
      const srvNeg = await startSyntheticUpgradeServer({ tls, initialRelease: relA });
      activeCleanups.add(() => srvNeg.close());
      srvNeg.setFaults(({ path }) => (path === relA.lazyExamPath ? { status: 503, body: "503 lazy fail" } : null));

      const profNeg = await launchIsolatedContext(chromium, chromiumPath, tls, "s1-neg");
      try {
        const p1 = await profNeg.ctx.newPage();
        await p1.goto(`${srvNeg.origin}/web/`, { waitUntil: "load" });
        const boot1 = await waitForSyntheticBoot(p1);
        // Wait for fresh.ts 200ms registration + install settlement (either activated or rejected)
        await waitFor(
          async () => {
            const seenSwFetch = srvNeg.requests.some((r) => r.path === "/web/sw.js");
            if (!seenSwFetch) return false;
            const info = await inspectSwAndCaches(p1);
            return info.regs.every((r) => !r.installing);
          },
          { timeoutMs: 8000, intervalMs: 100, label: "S1a SW install settle" }
        );
        await sleep(300);
        const swAfter503 = await inspectSwAndCaches(p1);

        // Now clear 503 and reload -> SW A must install cleanly
        srvNeg.setFaults(null);
        await p1.reload({ waitUntil: "load" });
        const swAfterRecover = await waitForActiveSwVersion(p1, relA.version);

        // Save draft & test offline reopen
        await p1.evaluate(async () => {
          localStorage.setItem("trainer.web.uid", "acct:1");
          await window.__openExam();
        });
        await p1.fill("#draft-input", "cold-draft-1");
        await sleep(100);

        // Go completely offline, close /web/ tab, reopen offline
        srvNeg.setOffline(true);
        await profNeg.ctx.setOffline(true);
        await closeOriginPages(profNeg.ctx, profNeg.anchor);

        const pOffline = await profNeg.ctx.newPage();
        await pOffline.goto(`${srvNeg.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const offlineBoot = await waitForSyntheticBoot(pOffline);
        const offlineInputVal = await pOffline.inputValue("#draft-input").catch(() => null);

        assert(boot1.booted === true, "Cold start page should boot");
        const coldShellKeys = swAfter503.cacheEntries["ielts-web-shell"] || [];
        assert(
          swAfter503.swVersion === null && swAfter503.regs.every((r) => !r.active) && coldShellKeys.length === 0,
          `Cold start with 503 asset must NOT activate broken SW or cache shell, got ${JSON.stringify(swAfter503)}`
        );
        assert(swAfterRecover.swVersion === relA.version, "Cold start recovery should activate SW A");
        assert(offlineBoot.booted === true && offlineBoot.appVersion === "A", `Offline reopen failed: ${JSON.stringify(offlineBoot)}`);
        assert(offlineBoot.borderTopColor === relA.accentColor, `Offline CSS missing: ${offlineBoot.borderTopColor}`);
        assert(offlineBoot.loadedLazyExam === "A" && !offlineBoot.lazyError, `Offline lazy chunk failed: ${JSON.stringify(offlineBoot)}`);
        assert(offlineInputVal === "cold-draft-1", `Offline draft mismatch: ${offlineInputVal}`);

        return {
          cold503SwActivated: Boolean(swAfter503.swVersion),
          cold503ShellCacheKeys: swAfter503.cacheEntries["ielts-web-shell"] || [],
          recoveredSwVersion: swAfterRecover.swVersion,
          offlineBootVersion: offlineBoot.appVersion,
          offlineLazyExam: offlineBoot.loadedLazyExam,
          offlineDraftValue: offlineInputVal
        };
      } finally {
        await profNeg.close();
        await srvNeg.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S2: A→B upgrade with B's ENTRY JS returning 503
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S2_upgrade_entry_js_503_reopen_and_recover", async () => {
      const srv = await startSyntheticUpgradeServer({ tls, initialRelease: relA });
      activeCleanups.add(() => srv.close());
      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "s2");
      try {
        const tab1 = await prof.ctx.newPage();
        await tab1.goto(`${srv.origin}/web/`, { waitUntil: "load" });
        await waitForSyntheticBoot(tab1);
        await waitForActiveSwVersion(tab1, relA.version);
        // Ensure A's assets are cached (legacy SW precaches after message)
        await sleep(300);

        await tab1.evaluate(async () => {
          localStorage.setItem("trainer.web.uid", "acct:1");
          await window.__openExam();
        });
        await tab1.fill("#draft-input", "ans-s2-before");
        const tab1SessionBefore = await tab1.evaluate(() => window.__tabSessionId);

        // Switch server A -> B, with ONLY B's entry JS returning 503
        srv.setRelease(relB);
        srv.setFaults(({ path }) => (path === relB.entryJsPath ? { status: 503, body: "503 entry js" } : null));

        // Trigger update check from Tab 1 + user opens Tab 2 (first visit during partial B outage)
        await triggerSwUpdate(tab1);
        await sleep(600);
        const tab2 = await prof.ctx.newPage();
        await tab2.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" }).catch(() => null);
        const tab2Boot = await waitForSyntheticBoot(tab2);
        await sleep(500);
        await tab2.close();

        // Now user reopens in Tab 3 (this hits the poisoned shell in the buggy SW!)
        const tab3 = await prof.ctx.newPage();
        await tab3.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" }).catch(() => null);
        const tab3Boot = await waitForSyntheticBoot(tab3);
        const tab3DraftBeforeEdit = await tab3.inputValue("#draft-input").catch(() => null);
        await tab3.close();

        // Tab 1 must NEVER have reloaded and can continue editing answers
        const tab1SessionDuring = await tab1.evaluate(() => window.__tabSessionId);
        await tab1.fill("#draft-input", "ans-s2-during");
        const swDuring503 = await inspectSwAndCaches(tab1);

        assert(tab1SessionDuring === tab1SessionBefore, "Tab 1 was unexpectedly reloaded during failed upgrade");
        assert(tab2Boot.booted && tab2Boot.appVersion === "A", `Tab 2 failed during entry JS 503: ${JSON.stringify(tab2Boot)}`);
        assert(tab3Boot.booted && tab3Boot.appVersion === "A", `Reopen (Tab 3) broken during entry JS 503: ${JSON.stringify(tab3Boot)}`);
        assert(tab3DraftBeforeEdit === "ans-s2-before", `Reopen draft mismatch: ${tab3DraftBeforeEdit}`);
        assert(swDuring503.swVersion === relA.version, `SW must stay on A during 503, got ${swDuring503.swVersion}`);

        // Recovery: clear 503 -> update -> SW activates B without reloading Tab 1 -> reopen boots B
        srv.setFaults(null);
        await triggerSwUpdate(tab1);
        const swAfterRecover = await waitForActiveSwVersion(tab1, relB.version);
        const tab1SessionAfterRecover = await tab1.evaluate(() => window.__tabSessionId);
        const tab1DraftAfterRecover = await tab1.inputValue("#draft-input");

        const tab4 = await prof.ctx.newPage();
        await tab4.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tab4Boot = await waitForSyntheticBoot(tab4);
        const tab4Draft = await tab4.inputValue("#draft-input");

        assert(tab1SessionAfterRecover === tab1SessionBefore, "Tab 1 must NOT be reloaded when B activates");
        assert(tab1DraftAfterRecover === "ans-s2-during", "Tab 1 draft lost after B activated");
        assert(swAfterRecover.swVersion === relB.version, "SW did not activate B after recovery");
        assert(tab4Boot.booted && tab4Boot.appVersion === "B", `Reopen after recovery did not boot B: ${JSON.stringify(tab4Boot)}`);
        assert(tab4Draft === "ans-s2-during", `Draft not preserved in B: ${tab4Draft}`);

        return {
          tab1PreservedUnreloaded: tab1SessionAfterRecover === tab1SessionBefore,
          tab2VersionDuring503: tab2Boot.appVersion,
          reopenVersionDuring503: tab3Boot.appVersion,
          swVersionDuring503: swDuring503.swVersion,
          swVersionAfterRecover: swAfterRecover.swVersion,
          reopenVersionAfterRecover: tab4Boot.appVersion,
          draftAfterRecover: tab4Draft
        };
      } finally {
        await prof.close();
        await srv.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S3: A→B upgrade with B's ENTRY CSS returning 503
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S3_upgrade_entry_css_503_reopen_and_recover", async () => {
      const srv = await startSyntheticUpgradeServer({ tls, initialRelease: relA });
      activeCleanups.add(() => srv.close());
      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "s3");
      try {
        const tab1 = await prof.ctx.newPage();
        await tab1.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        await waitForSyntheticBoot(tab1);
        await waitForActiveSwVersion(tab1, relA.version);
        await sleep(300);
        await tab1.fill("#draft-input", "ans-s3");
        const tab1Sid = await tab1.evaluate(() => window.__tabSessionId);

        srv.setRelease(relB);
        srv.setFaults(({ path }) => (path === relB.entryCssPath ? { status: 503, body: "503 css" } : null));

        await triggerSwUpdate(tab1);
        await sleep(500);

        const tab2 = await prof.ctx.newPage();
        await tab2.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        await waitForSyntheticBoot(tab2);
        await sleep(400);
        await tab2.close();

        const tab3 = await prof.ctx.newPage();
        await tab3.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tab3Boot = await waitForSyntheticBoot(tab3);
        const swDuring = await inspectSwAndCaches(tab3);
        await tab3.close();

        assert(tab3Boot.booted && tab3Boot.appVersion === "A", `CSS 503 broke reopen version: ${JSON.stringify(tab3Boot)}`);
        assert(tab3Boot.borderTopColor === relA.accentColor, `CSS 503 caused unstyled page: ${tab3Boot.borderTopColor}`);
        assert(swDuring.swVersion === relA.version, `SW switched prematurely on CSS 503: ${swDuring.swVersion}`);
        assert((await tab1.evaluate(() => window.__tabSessionId)) === tab1Sid, "Tab 1 reloaded during CSS 503");

        // Recover
        srv.setFaults(null);
        await triggerSwUpdate(tab1);
        await waitForActiveSwVersion(tab1, relB.version);

        const tab4 = await prof.ctx.newPage();
        await tab4.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tab4Boot = await waitForSyntheticBoot(tab4);
        const tab4Draft = await tab4.inputValue("#draft-input");

        assert(tab4Boot.booted && tab4Boot.appVersion === "B", `Recovery did not enter B: ${JSON.stringify(tab4Boot)}`);
        assert(tab4Boot.borderTopColor === relB.accentColor, `B CSS not applied after recovery: ${tab4Boot.borderTopColor}`);
        assert(tab4Draft === "ans-s3", `Draft mismatch: ${tab4Draft}`);

        return {
          reopenVersionDuringCss503: tab3Boot.appVersion,
          reopenColorDuringCss503: tab3Boot.borderTopColor,
          reopenVersionAfterRecover: tab4Boot.appVersion,
          reopenColorAfterRecover: tab4Boot.borderTopColor,
          draftAfterRecover: tab4Draft
        };
      } finally {
        await prof.close();
        await srv.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S4: A→B upgrade with ONLY B's LAZY CHUNK returning 503 + offline reopen
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S4_upgrade_lazy_chunk_503_and_offline_reopen", async () => {
      const srv = await startSyntheticUpgradeServer({ tls, initialRelease: relA });
      activeCleanups.add(() => srv.close());
      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "s4");
      try {
        const tab1 = await prof.ctx.newPage();
        await tab1.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        await waitForSyntheticBoot(tab1);
        await waitForActiveSwVersion(tab1, relA.version);
        await sleep(300);
        await tab1.fill("#draft-input", "ans-s4-lazy");

        // Switch to B, ONLY lazy ExamView-B.js returns 503
        srv.setRelease(relB);
        srv.setFaults(({ path }) => (path === relB.lazyExamPath ? { status: 503, body: "503 lazy" } : null));

        await triggerSwUpdate(tab1);
        await sleep(500);

        // User opens home page once while lazy chunk is 503
        const tabHome = await prof.ctx.newPage();
        await tabHome.goto(`${srv.origin}/web/`, { waitUntil: "load" });
        await waitForSyntheticBoot(tabHome);
        await sleep(500);

        // Now user goes offline, closes all /web/ tabs, and reopens directly into practice
        srv.setOffline(true);
        await prof.ctx.setOffline(true);
        await closeOriginPages(prof.ctx, prof.anchor);

        const tabOffline = await prof.ctx.newPage();
        await tabOffline.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const offBoot = await waitForSyntheticBoot(tabOffline);
        const offDraft = await tabOffline.inputValue("#draft-input").catch(() => null);
        const offSw = await inspectSwAndCaches(tabOffline);

        assert(offBoot.booted && offBoot.appVersion === "A", `Lazy 503 should keep working A, got: ${JSON.stringify(offBoot)}`);
        assert(offBoot.loadedLazyExam === "A" && !offBoot.lazyError, `Offline lazy practice chunk failed: ${JSON.stringify(offBoot)}`);
        assert(offDraft === "ans-s4-lazy", `Offline draft lost: ${offDraft}`);
        assert(offSw.swVersion === relA.version, `SW prematurely moved off A: ${offSw.swVersion}`);

        // Recover online & clear 503 -> SW activates B -> go offline again -> reopen B offline
        srv.setFaults(null);
        srv.setOffline(false);
        await prof.ctx.setOffline(false);
        await waitForActiveSwVersion(tabOffline, relB.version, 12000);

        srv.setOffline(true);
        await prof.ctx.setOffline(true);
        await closeOriginPages(prof.ctx, prof.anchor);

        const tabBOffline = await prof.ctx.newPage();
        await tabBOffline.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const bOffBoot = await waitForSyntheticBoot(tabBOffline);
        const bOffDraft = await tabBOffline.inputValue("#draft-input").catch(() => null);

        assert(bOffBoot.booted && bOffBoot.appVersion === "B", `B offline boot failed: ${JSON.stringify(bOffBoot)}`);
        assert(bOffBoot.loadedLazyExam === "B" && !bOffBoot.lazyError, `B lazy chunk not precached for offline: ${JSON.stringify(bOffBoot)}`);
        assert(bOffDraft === "ans-s4-lazy", `Draft lost in B offline: ${bOffDraft}`);

        return {
          offlineVersionDuringLazy503: offBoot.appVersion,
          offlineLazyExamDuring503: offBoot.loadedLazyExam,
          recoveredOfflineVersion: bOffBoot.appVersion,
          recoveredOfflineLazyExam: bOffBoot.loadedLazyExam,
          draftPreserved: bOffDraft
        };
      } finally {
        await prof.close();
        await srv.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S5: Mid-upgrade offline drop + automatic recovery on browser `online` event
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S5_upgrade_mid_offline_drop_and_online_recovery", async () => {
      const srv = await startSyntheticUpgradeServer({ tls, initialRelease: relA });
      activeCleanups.add(() => srv.close());
      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "s5");
      try {
        const tab1 = await prof.ctx.newPage();
        await tab1.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        await waitForSyntheticBoot(tab1);
        await waitForActiveSwVersion(tab1, relA.version);
        await sleep(300);
        await tab1.fill("#draft-input", "ans-s5-mid");
        const tab1Sid = await tab1.evaluate(() => window.__tabSessionId);

        // Switch to B: allow HTML_B and SW_B, drop network on ALL B assets
        srv.setRelease(relB);
        srv.setFaults(({ path }) => (path.startsWith("/web/assets/") ? { action: "drop" } : null));

        await triggerSwUpdate(tab1);
        await sleep(600);

        // Full offline now
        srv.setOffline(true);
        await prof.ctx.setOffline(true);

        const tab2 = await prof.ctx.newPage();
        await tab2.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tab2Boot = await waitForSyntheticBoot(tab2);
        const tab2Draft = await tab2.inputValue("#draft-input").catch(() => null);
        await tab2.close();

        assert(tab2Boot.booted && tab2Boot.appVersion === "A", `Offline reopen after mid-upgrade drop failed: ${JSON.stringify(tab2Boot)}`);
        assert(tab2Draft === "ans-s5-mid", `Draft mismatch offline: ${tab2Draft}`);

        // Restore network: browser fires `online` event on Tab 1 -> fresh.ts MUST auto-trigger SW update without manual reload!
        srv.setFaults(null);
        srv.setOffline(false);
        await prof.ctx.setOffline(false);

        const swAfterOnline = await waitForActiveSwVersion(tab1, relB.version, 12000);
        const tab1SidAfter = await tab1.evaluate(() => window.__tabSessionId);
        assert(tab1SidAfter === tab1Sid, "Tab 1 was reloaded on online recovery!");

        const tab3 = await prof.ctx.newPage();
        await tab3.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tab3Boot = await waitForSyntheticBoot(tab3);
        const tab3Draft = await tab3.inputValue("#draft-input");

        assert(swAfterOnline.swVersion === relB.version, "Online recovery did not activate B");
        assert(tab3Boot.booted && tab3Boot.appVersion === "B", `Tab 3 did not boot B: ${JSON.stringify(tab3Boot)}`);
        assert(tab3Draft === "ans-s5-mid", `Draft mismatch in B: ${tab3Draft}`);

        return {
          offlineReopenVersion: tab2Boot.appVersion,
          autoRecoveredSwVersion: swAfterOnline.swVersion,
          tab1PreservedUnreloaded: tab1SidAfter === tab1Sid,
          newTabVersionAfterRecovery: tab3Boot.appVersion,
          draftPreserved: tab3Draft
        };
      } finally {
        await prof.close();
        await srv.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S6: Multi-tab old+new coexistence + A→B→C bounded cache pruning
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S6_multitab_coexistence_and_bounded_cache_A_B_C", async () => {
      const srv = await startSyntheticUpgradeServer({ tls, initialRelease: relA });
      activeCleanups.add(() => srv.close());
      // Server deletes old release assets upon upgrade (strict CDN/deploy)
      srv.setServeLegacyAssets(false);
      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "s6");
      try {
        const tab1 = await prof.ctx.newPage();
        await tab1.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        await waitForSyntheticBoot(tab1);
        await waitForActiveSwVersion(tab1, relA.version);
        await sleep(300);
        await tab1.fill("#draft-input", "ans-s6-multi");
        const tab1Sid = await tab1.evaluate(() => window.__tabSessionId);

        // Upgrade A -> B (healthy; A's assets removed from server!)
        srv.setRelease(relB);
        await triggerSwUpdate(tab1);
        await waitForActiveSwVersion(tab1, relB.version);

        // Tab 1 must stay on A, NOT reload, and still be able to lazy-load A's UNVISITED ReviewView-A.js from cache!
        const tab1SidDuringB = await tab1.evaluate(() => window.__tabSessionId);
        await tab1.evaluate(async () => { await window.__openReview(); });
        const tab1ReviewState = await tab1.evaluate(() => ({
          appVersion: window.__appVersion,
          loadedLazyReview: window.__loadedLazyReview,
          lazyError: window.__lazyError
        }));

        // Meanwhile Tab 2 (opened while Tab 1 is still open) boots Version B cleanly
        const tab2 = await prof.ctx.newPage();
        await tab2.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tab2Boot = await waitForSyntheticBoot(tab2);
        const tab2Draft = await tab2.inputValue("#draft-input");

        assert(tab1SidDuringB === tab1Sid, "Old Tab 1 was reloaded when B activated");
        assert(
          tab1ReviewState.appVersion === "A" && tab1ReviewState.loadedLazyReview === "A" && !tab1ReviewState.lazyError,
          `Old Tab 1 failed to lazy-load A chunk after B activated: ${JSON.stringify(tab1ReviewState)}`
        );
        assert(tab2Boot.booted && tab2Boot.appVersion === "B" && tab2Boot.loadedLazyExam === "B", `New Tab 2 failed to boot B: ${JSON.stringify(tab2Boot)}`);
        assert(tab2Draft === "ans-s6-multi", `Draft mismatch in Tab 2: ${tab2Draft}`);

        // Now upgrade B -> C (healthy) and verify A's exclusive assets are PRUNED (bounded to <= 2 versions)
        srv.setRelease(relC);
        await triggerSwUpdate(tab2);
        const swC = await waitForActiveSwVersion(tab2, relC.version);

        const assetKeys = swC.cacheEntries["ielts-web-assets"] || [];
        const shellKeys = (swC.cacheEntries["ielts-web-shell"] || []).filter((p) => p === "/web/" || p.startsWith("/web/__shell/"));
        const aExclusiveRemaining = [relA.entryJsPath, relA.entryCssPath, relA.lazyExamPath, relA.lazyReviewPath].filter((u) =>
          assetKeys.includes(u)
        );
        const bAllPresent = relB.precache.every((u) => assetKeys.includes(u));
        const cAllPresent = relC.precache.every((u) => assetKeys.includes(u));

        assert(shellKeys.length === 1 && shellKeys[0] === `/web/__shell/${relC.version}`, `Shell cache not pruned to C only: ${JSON.stringify(shellKeys)}`);
        assert(aExclusiveRemaining.length === 0, `A exclusive assets leaked after B→C: ${JSON.stringify(aExclusiveRemaining)}`);
        assert(bAllPresent, `Previous version B assets were not retained during C: ${JSON.stringify(assetKeys)}`);
        assert(cAllPresent, `Current version C assets missing: ${JSON.stringify(assetKeys)}`);

        return {
          tab1PreservedUnreloaded: tab1SidDuringB === tab1Sid,
          tab1LoadedAReviewAfterB: tab1ReviewState.loadedLazyReview,
          tab2VersionDuringB: tab2Boot.appVersion,
          shellKeysAfterC: shellKeys,
          assetCountAfterC: assetKeys.length,
          aExclusiveRemainingAfterC: aExclusiveRemaining.length,
          bRetainedDuringC: bAllPresent,
          cComplete: cAllPresent
        };
      } finally {
        await prof.close();
        await srv.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S7: Privacy (no API/media cache), storage safety, scope, and nosw=1
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S7_privacy_no_api_media_cache_storage_safety_scope_and_nosw", async () => {
      const srv = await startSyntheticUpgradeServer({ tls, initialRelease: relA });
      activeCleanups.add(() => srv.close());
      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "s7");
      try {
        const p1 = await prof.ctx.newPage();
        await p1.goto(`${srv.origin}/web/#/exam/91001`, { waitUntil: "load" });
        await waitForSyntheticBoot(p1);
        await waitForActiveSwVersion(p1, relA.version);
        await sleep(300);

        // Seed user storage: localStorage draft, uid, ielts-web-data boot cache, IndexedDB marker
        await p1.evaluate(async () => {
          localStorage.setItem("trainer.web.uid", "acct:1");
          localStorage.setItem("trainer.draft.v1.acct:1:91001", JSON.stringify({ answers: { "1": "private-draft" }, savedAt: 12345 }));
          const dc = await caches.open("ielts-web-data");
          await dc.put("/web/__boot/today", new Response(JSON.stringify({ uid: "acct:1" }), { headers: { "Content-Type": "application/json" } }));
          await new Promise((resolve, reject) => {
            const req = indexedDB.open("user-marker-db", 1);
            req.onupgradeneeded = () => req.result.createObjectStore("s");
            req.onsuccess = () => {
              const tx = req.result.transaction("s", "readwrite");
              tx.objectStore("s").put("keep-me", "k1");
              tx.oncomplete = () => { req.result.close(); resolve(); };
              tx.onerror = () => reject(tx.error);
            };
            req.onerror = () => reject(req.error);
          });
          // Trigger API, answer, media, and out-of-scope GET requests
          await fetch("/web/api/v1/auth/me");
          await fetch("/web/api/v1/learning/records/exam-draft/91001");
          await fetch("/v1/media/synthetic.wav");
          await fetch("/outside/probe.txt");
        });

        // Upgrade A -> B
        srv.setRelease(relB);
        await triggerSwUpdate(p1);
        const swB = await waitForActiveSwVersion(p1, relB.version);

        // Check ZERO API / media / outside entries in ANY SW cache
        const allSwCachedUrls = [
          ...(swB.cacheEntries["ielts-web-shell"] || []),
          ...(swB.cacheEntries["ielts-web-assets"] || [])
        ];
        const forbiddenCached = allSwCachedUrls.filter(
          (u) => u.startsWith("/web/api/") || u.startsWith("/v1/media/") || u.startsWith("/outside/")
        );

        // Verify scope strictly /web/
        const scopes = swB.regs.map((r) => new URL(r.scope).pathname);
        assert(scopes.length === 1 && scopes[0] === "/web/", `Unexpected SW scope: ${JSON.stringify(scopes)}`);
        assert(forbiddenCached.length === 0, `Forbidden URLs cached by SW: ${JSON.stringify(forbiddenCached)}`);

        // Verify user storage untouched
        const storageAfterUpgrade = await p1.evaluate(async () => {
          const dc = await caches.open("ielts-web-data");
          const bootHit = Boolean(await dc.match("/web/__boot/today"));
          const idbVal = await new Promise((resolve) => {
            const req = indexedDB.open("user-marker-db", 1);
            req.onsuccess = () => {
              const tx = req.result.transaction("s", "readonly");
              const g = tx.objectStore("s").get("k1");
              g.onsuccess = () => { req.result.close(); resolve(g.result); };
            };
          });
          return {
            uid: localStorage.getItem("trainer.web.uid"),
            draft: localStorage.getItem("trainer.draft.v1.acct:1:91001"),
            bootHit,
            idbVal
          };
        });
        assert(storageAfterUpgrade.uid === "acct:1", "uid cleared");
        assert(storageAfterUpgrade.draft?.includes("private-draft"), "draft cleared");
        assert(storageAfterUpgrade.bootHit === true, "ielts-web-data cleared");
        assert(storageAfterUpgrade.idbVal === "keep-me", "IndexedDB cleared");

        // Test trainer.web.nosw=1: unregisters SW, preserves user storage, does NOT re-register
        await p1.evaluate(() => localStorage.setItem("trainer.web.nosw", "1"));
        await p1.reload({ waitUntil: "load" });
        await waitForSyntheticBoot(p1);
        await waitFor(
          async () => {
            const info = await inspectSwAndCaches(p1);
            return info.regs.length === 0 ? info : null;
          },
          { timeoutMs: 8000, label: "nosw unregister" }
        );
        // Reload again to confirm controller is null and storage still intact
        await p1.reload({ waitUntil: "load" });
        await waitForSyntheticBoot(p1);
        await sleep(500);
        const afterNosw = await inspectSwAndCaches(p1);
        const draftAfterNosw = await p1.evaluate(() => localStorage.getItem("trainer.draft.v1.acct:1:91001"));

        assert(afterNosw.regs.length === 0 && afterNosw.controller === null, `nosw failed to disable SW: ${JSON.stringify(afterNosw)}`);
        assert(draftAfterNosw?.includes("private-draft"), "nosw cleared user draft");

        return {
          scope: scopes[0],
          forbiddenCachedCount: forbiddenCached.length,
          userStoragePreserved: true,
          noswRegistrationsAfterReload: afterNosw.regs.length,
          noswControllerAfterReload: afterNosw.controller
        };
      } finally {
        await prof.close();
        await srv.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S8: Legacy (pre-fix) client limitation (negative) + existing-user migration (positive)
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S8_legacy_client_limitation_and_existing_user_migration", async () => {
      // S8a: Negative — Legacy (baseline) SW A active, server moves to Fixed B with entry JS 503.
      // Document the empirical limitation: Fixed B aborts install, but Legacy SW A's own SWR poisons /web/.
      const srvLim = await startSyntheticUpgradeServer({ tls, initialRelease: relLegacyA });
      activeCleanups.add(() => srvLim.close());
      const profLim = await launchIsolatedContext(chromium, chromiumPath, tls, "s8a-legacy-limitation");
      let legacyLimitationEvidence;
      try {
        const p1 = await profLim.ctx.newPage();
        await p1.goto(`${srvLim.origin}/web/`, { waitUntil: "load" });
        await waitForSyntheticBoot(p1);
        await waitForActiveSwVersion(p1, relLegacyA.version);
        await sleep(300);

        srvLim.setRelease(relB);
        srvLim.setFaults(({ path }) => (path === relB.entryJsPath ? { status: 503, body: "503 entry js" } : null));

        // First reopen triggers Legacy SW A's stale-while-revalidate shell() which overwrites /web/ with HTML_B
        const p2 = await profLim.ctx.newPage();
        await p2.goto(`${srvLim.origin}/web/`, { waitUntil: "load" });
        const p2Boot = await waitForSyntheticBoot(p2);
        await sleep(600);
        await p2.close();

        // Second reopen gets HTML_B from Legacy SW A's poisoned /web/ cache
        const p3 = await profLim.ctx.newPage();
        await p3.goto(`${srvLim.origin}/web/`, { waitUntil: "load" }).catch(() => null);
        const p3Boot = await waitForSyntheticBoot(p3, { timeoutMs: 3500 });
        const swLim = await inspectSwAndCaches(p3);
        legacyLimitationEvidence = {
          firstReopenVersion: p2Boot.appVersion,
          secondReopenBooted: p3Boot.booted,
          activeSwStillLegacy: swLim.swVersion === relLegacyA.version,
          fixedBRejectedInstall: swLim.swVersion !== relB.version
        };
      } finally {
        await profLim.close();
        await srvLim.close();
      }

      // S8b: Positive — Existing user on Legacy SW A upgrades cleanly to Fixed B (healthy),
      // keeping open Legacy A tab alive + lazy ReviewView-LA working, then Fixed B -> Fixed C with 503 is 100% protected!
      const srvMig = await startSyntheticUpgradeServer({ tls, initialRelease: relLegacyA });
      activeCleanups.add(() => srvMig.close());
      srvMig.setServeLegacyAssets(false);
      const profMig = await launchIsolatedContext(chromium, chromiumPath, tls, "s8b-migration");
      try {
        const tab1 = await profMig.ctx.newPage();
        await tab1.goto(`${srvMig.origin}/web/#/exam/91001`, { waitUntil: "load" });
        await waitForSyntheticBoot(tab1);
        await waitForActiveSwVersion(tab1, relLegacyA.version);
        await sleep(400); // allow legacy precache message to populate LA chunks
        await tab1.fill("#draft-input", "legacy-user-draft");
        const tab1Sid = await tab1.evaluate(() => window.__tabSessionId);

        // Healthy upgrade Legacy A -> Fixed B
        srvMig.setRelease(relB);
        await triggerSwUpdate(tab1);
        const swB = await waitForActiveSwVersion(tab1, relB.version);

        // Open Legacy A tab must NOT reload and must still lazy-load ReviewView-LA.js from retained legacy assets!
        const tab1SidAfterB = await tab1.evaluate(() => window.__tabSessionId);
        await tab1.evaluate(async () => { await window.__openReview(); });
        const tab1Rev = await tab1.evaluate(() => ({
          ver: window.__appVersion,
          review: window.__loadedLazyReview,
          err: window.__lazyError
        }));

        // Reopen enters Fixed B with draft intact
        const tabB = await profMig.ctx.newPage();
        await tabB.goto(`${srvMig.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tabBBoot = await waitForSyntheticBoot(tabB);
        const tabBDraft = await tabB.inputValue("#draft-input");

        // Now upgrade Fixed B -> Fixed C with C's entry JS returning 503 -> MUST BE PROTECTED!
        srvMig.setRelease(relC);
        srvMig.setFaults(({ path }) => (path === relC.entryJsPath ? { status: 503, body: "503 C js" } : null));
        await triggerSwUpdate(tabB);
        await sleep(500);

        const tabCAttempt = await profMig.ctx.newPage();
        await tabCAttempt.goto(`${srvMig.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tabCAttemptBoot = await waitForSyntheticBoot(tabCAttempt);
        await tabCAttempt.close();

        // Clear 503 -> upgrades to C
        srvMig.setFaults(null);
        await triggerSwUpdate(tabB);
        await waitForActiveSwVersion(tabB, relC.version);

        const tabC = await profMig.ctx.newPage();
        await tabC.goto(`${srvMig.origin}/web/#/exam/91001`, { waitUntil: "load" });
        const tabCBoot = await waitForSyntheticBoot(tabC);

        assert(tab1SidAfterB === tab1Sid, "Legacy Tab 1 reloaded during migration to Fixed B");
        assert(tab1Rev.ver === "LA" && tab1Rev.review === "LA" && !tab1Rev.err, `Legacy Tab 1 lazy chunk broken after migration: ${JSON.stringify(tab1Rev)}`);
        assert(!(swB.cacheEntries["ielts-web-shell"] || []).includes("/web/"), "Legacy /web/ shell key not cleaned up after migration");
        assert(tabBBoot.booted && tabBBoot.appVersion === "B" && tabBDraft === "legacy-user-draft", `Migration to B failed: ${JSON.stringify(tabBBoot)}`);
        assert(tabCAttemptBoot.booted && tabCAttemptBoot.appVersion === "B", `Post-migration B→C 503 not protected: ${JSON.stringify(tabCAttemptBoot)}`);
        assert(tabCBoot.booted && tabCBoot.appVersion === "C", `Post-migration recovery to C failed: ${JSON.stringify(tabCBoot)}`);

        return {
          legacyLimitation: legacyLimitationEvidence,
          migrationLegacyTabPreserved: tab1SidAfterB === tab1Sid && tab1Rev.review === "LA",
          migrationReopenVersion: tabBBoot.appVersion,
          migrationDraftPreserved: tabBDraft,
          postMigrationProtectedDuringC503: tabCAttemptBoot.appVersion === "B",
          postMigrationRecoveredVersion: tabCBoot.appVersion
        };
      } finally {
        await profMig.close();
        await srvMig.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // S9: REAL Candidate Web Build (A / B) + REAL candidate/webapi/server.mjs
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("S9_real_candidate_build_dual_version_with_webapi", async () => {
      const realOut = join(RUN_ROOT, "real-builds");
      const { metaA, metaB } = buildRealDualCandidateReleases(FRONTEND_DIR, realOut, {
        TMPDIR: TMP_BASE,
        HOME: HOME_BASE,
        XDG_CACHE_HOME: CACHE_BASE
      });

      // Boot real webapi/server.mjs with synthetic pack
      const packInfo = await buildSyntheticPack(CANDIDATE_DIR, join(RUN_ROOT, "pack"));
      const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));
      const apiPort = await findFreeStagingPort();
      const apiDataDir = join(RUN_ROOT, "webapi-state");
      const accountsDir = join(RUN_ROOT, "webapi-accounts");
      mkdirSync(apiDataDir, { recursive: true, mode: 0o700 });
      mkdirSync(accountsDir, { recursive: true, mode: 0o700 });

      const srv = await startRealCandidateDualServer({
        tls,
        initialDir: metaA.dir,
        apiTargetPort: apiPort
      });
      activeCleanups.add(() => srv.close());

      const api = await startWebApi({
        stateDir: apiDataDir,
        accountsDir,
        mediaRoot: packInfo.mediaRoot,
        packs: packInfo.refs,
        port: apiPort,
        origin: srv.origin,
        basePath: "/web",
        staticRoot: metaA.dir,
        env: {
          ...process.env,
          BANK_REGISTER_IP_DAY: "50",
          BANK_REGISTER_DEVICE_DAY: "50"
        }
      });
      activeCleanups.add(() => api.close());

      await api.accounts.register(
        { phone: ACCOUNT_A.phone, password: ACCOUNT_A.password, deviceId: "dev-s9-a", deviceName: "Synthetic WebUpgrade A" },
        "127.0.0.0/8"
      );

      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "s9-real-build");
      try {
        const p1 = await prof.ctx.newPage();
        await p1.goto(`${srv.origin}/web/#/login`, { waitUntil: "domcontentloaded" });
        await p1.waitForSelector('input[name="phone"]', { timeout: 15000 });
        await p1.fill('input[name="phone"]', ACCOUNT_A.phone);
        await p1.fill('input[name="password"]', ACCOUNT_A.password);
        await p1.click('button.wl-go[type="submit"]');
        await waitFor(
          async () => {
            const h = await p1.evaluate(() => location.hash);
            return h && !h.startsWith("#/login");
          },
          { timeoutMs: 12000, label: "S9 login redirect" }
        );

        // Wait for Build A SW to register via real fresh.ts and activate
        const swA = await waitForActiveSwVersion(p1, metaA.version, 15000);
        await sleep(500);

        // Open real ExamView for synthetic reading unit 91001 and type an answer
        const openRealExamAndWaitInput = async (page, label = "exam") => {
          const pageErrors = [];
          const consoleErrors = [];
          const failedReqs = [];
          const onErr = (e) => pageErrors.push(String(e?.message || e));
          const onCon = (m) => { if (m.type() === "error" || m.type() === "warning") consoleErrors.push(`${m.type()}: ${m.text()}`); };
          const onResp = (r) => { if (r.status() >= 400) failedReqs.push(`${r.status()} ${r.url()}`); };
          const onReqFail = (r) => failedReqs.push(`FAIL ${r.url()} ${r.failure()?.errorText || ""}`);
          page.on("pageerror", onErr);
          page.on("console", onCon);
          page.on("response", onResp);
          page.on("requestfailed", onReqFail);
          try {
            await page.goto(`${srv.origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "domcontentloaded" });
            await sleep(500);
            const untimed = page.locator("button.ts-card", { hasText: "不计时" });
            if (await untimed.isVisible().catch(() => false)) {
              await untimed.click();
              await sleep(100);
            }
            const startBtn = page.locator("button.btn.primary", { hasText: "开始考试" });
            if (await startBtn.isVisible().catch(() => false)) {
              await startBtn.click();
            }
            const inp = page.locator('input.blank-input[data-q="1"]');
            try {
              await inp.waitFor({ state: "visible", timeout: 10000 });
            } catch (err) {
              const diag = await page.evaluate(() => ({
                href: location.href,
                buildTag: window.__REAL_CANDIDATE_BUILD_TAG || "A",
                examTag: window.__REAL_CANDIDATE_EXAM_CHUNK_TAG || null,
                bodyText: (document.body?.innerText || "").slice(0, 300),
                appHtmlLen: document.querySelector("#app")?.innerHTML.length || 0
              })).catch(() => ({}));
              throw new Error(`${label} input wait failed: ${err?.message} | diag=${JSON.stringify(diag)} | pageErrors=${JSON.stringify(pageErrors)} | console=${JSON.stringify(consoleErrors.slice(-8))} | failedReqs=${JSON.stringify(failedReqs.slice(-8))}`);
            }
            return inp;
          } finally {
            page.off("pageerror", onErr);
            page.off("console", onCon);
            page.off("response", onResp);
            page.off("requestfailed", onReqFail);
          }
        };

        const firstInput = await openRealExamAndWaitInput(p1, "p1-buildA");
        await firstInput.fill("real-draft-A1");
        await sleep(600);
        const tab1Marker = await p1.evaluate(() => {
          window.__realTabMarker = "tab1-alive";
          return window.__realTabMarker;
        });

        // Switch server to real Build B with Build B's entry JS returning 503
        srv.setActiveDir(metaB.dir);
        srv.setFaults(({ path }) => (path === metaB.entryJs ? { status: 503, body: "503 real B entry js" } : null));

        await triggerSwUpdate(p1);
        await sleep(800);

        // Open Tab 2 (first visit during 503) and close
        const tab2 = await prof.ctx.newPage();
        await tab2.goto(`${srv.origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "domcontentloaded" }).catch(() => null);
        await sleep(800);
        await tab2.close();

        // Tab 1 edit continues uninterrupted
        await firstInput.fill("real-draft-A2");
        await sleep(600);
        const tab1MarkerStill = await p1.evaluate(() => window.__realTabMarker);

        // Reopen in Tab 3 during entry JS 503 -> MUST open working Build A ExamView with "real-draft-A2"
        const tab3 = await prof.ctx.newPage();
        const tab3Input = await openRealExamAndWaitInput(tab3, "tab3-during-503");
        const tab3Val = await tab3Input.inputValue();
        const tab3BuildTag = await tab3.evaluate(() => window.__REAL_CANDIDATE_BUILD_TAG || "A");
        const swDuring503 = await inspectSwAndCaches(tab3);
        await tab3.close();

        // Verify ZERO /web/api/* or /v1/media/* in SW caches
        const swCachedAll = [
          ...(swDuring503.cacheEntries["ielts-web-shell"] || []),
          ...(swDuring503.cacheEntries["ielts-web-assets"] || [])
        ];
        const leakedApiMedia = swCachedAll.filter((u) => u.startsWith("/web/api/") || u.startsWith("/v1/media/"));

        assert(tab1MarkerStill === tab1Marker, "Real Tab 1 reloaded during Build B entry JS 503");
        assert(tab3BuildTag === "A", `Expected Build A during 503, got ${tab3BuildTag}`);
        assert(tab3Val === "real-draft-A2", `Real ExamView reopen draft mismatch: ${tab3Val}`);
        assert(swDuring503.swVersion === metaA.version, `Real SW version drifted during 503: ${swDuring503.swVersion}`);
        assert(leakedApiMedia.length === 0, `Real build cached API/media: ${JSON.stringify(leakedApiMedia)}`);

        // Now clear 503 -> recover to Build B -> Tab 1 still NOT reloaded -> reopen loads Build B cleanly!
        srv.setFaults(null);
        await triggerSwUpdate(p1);
        const swB = await waitForActiveSwVersion(p1, metaB.version, 15000);
        const tab1MarkerAfterRecover = await p1.evaluate(() => window.__realTabMarker);

        // Online reopen into Build B ExamView: verify Build B active & draft rendered in ExamView input
        const tab4Online = await prof.ctx.newPage();
        const tab4Input = await openRealExamAndWaitInput(tab4Online, "tab4-buildB-online");
        const tab4Val = await tab4Input.inputValue();
        const tab4Tags = await tab4Online.evaluate(() => ({
          buildTag: window.__REAL_CANDIDATE_BUILD_TAG || "A",
          examChunkTag: window.__REAL_CANDIDATE_EXAM_CHUNK_TAG || "A"
        }));

        // Close all /web/ tabs, go completely offline, reopen Build B offline:
        // app shell + entry JS/CSS + lazy ExamView chunk must all load offline & local draft stay intact!
        srv.setOffline(true);
        await prof.ctx.setOffline(true);
        await closeOriginPages(prof.ctx, prof.anchor);

        const tab5Offline = await prof.ctx.newPage();
        await tab5Offline.goto(`${srv.origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "load" });
        await tab5Offline.waitForFunction(
          () => window.__REAL_CANDIDATE_BUILD_TAG === "B" && window.__REAL_CANDIDATE_EXAM_CHUNK_TAG === "B",
          undefined,
          { timeout: 10000 }
        );
        const tab5OfflineState = await tab5Offline.evaluate(() => {
          const draftKeys = Object.keys(localStorage).filter((k) => k.startsWith("trainer.exam.v1:"));
          const drafts = draftKeys.map((k) => localStorage.getItem(k) || "");
          return {
            buildTag: window.__REAL_CANDIDATE_BUILD_TAG || "A",
            examChunkTag: window.__REAL_CANDIDATE_EXAM_CHUNK_TAG || "A",
            appMounted: (document.querySelector("#app")?.innerHTML.length || 0) > 40,
            hasDraftA2: drafts.some((d) => d.includes("real-draft-A2"))
          };
        });

        assert(tab1MarkerAfterRecover === tab1Marker, "Real Tab 1 reloaded when Build B activated");
        assert(swB.swVersion === metaB.version, "Real SW did not activate Build B");
        assert(tab4Tags.buildTag === "B" && tab4Tags.examChunkTag === "B", `Online reopen did not boot real Build B: ${JSON.stringify(tab4Tags)}`);
        assert(tab4Val === "real-draft-A2", `Real Build B lost draft: ${tab4Val}`);
        assert(
          tab5OfflineState.buildTag === "B" && tab5OfflineState.examChunkTag === "B" && tab5OfflineState.appMounted && tab5OfflineState.hasDraftA2,
          `Real Build B offline reopen failed: ${JSON.stringify(tab5OfflineState)}`
        );

        return {
          buildAVersion: metaA.version,
          buildBVersion: metaB.version,
          precacheCountA: metaA.precache.length,
          precacheCountB: metaB.precache.length,
          tab1PreservedUnreloaded: tab1MarkerAfterRecover === tab1Marker,
          reopenDuring503Build: tab3BuildTag,
          reopenDuring503Draft: tab3Val,
          recoveredOnlineBuild: tab4Tags.buildTag,
          recoveredOnlineExamChunk: tab4Tags.examChunkTag,
          recoveredOnlineDraft: tab4Val,
          recoveredOfflineAppMounted: tab5OfflineState.appMounted,
          recoveredOfflineDraftIntact: tab5OfflineState.hasDraftA2,
          leakedApiMediaCount: leakedApiMedia.length
        };
      } finally {
        await prof.close();
        await srv.close();
        await api.close();
      }
    })
  );

  const executed = results.filter(Boolean);
  const passed = executed.filter((r) => r.status === "PASS").length;
  const failed = executed.filter((r) => r.status === "FAIL").length;
  const summary = {
    runAtUtc: new Date().toISOString(),
    passed,
    failed,
    total: executed.length,
    results: executed
  };

  writeFileSync(join(EVIDENCE_DIR, "results.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`\nSummary: ${passed}/${executed.length} PASS, ${failed} FAIL (evidence: ${join(EVIDENCE_DIR, "results.json")})`);

  await cleanupAll();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error("Fatal error:", err);
  await cleanupAll();
  process.exit(2);
});
