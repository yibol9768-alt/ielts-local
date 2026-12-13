#!/usr/bin/env node
/**
 * 14-first-practice 新用户首次引导至首练、复盘、重开与缺包/加载失败恢复回归
 *
 * 覆盖场景（均从空白浏览器上下文开始，不直接写入已完成状态、不绕开关键交互）：
 * - S1 (Web 桌面 1280×800 标准字号): 注册 → 首次引导 → 短阅读练习（2对2错）→ 提交 → 错题定位/只看错题/复盘笔记 → 回首页 → 关闭重开找到已完成记录与下一步
 * - S2 (Web 手机窄屏 320×640 特大字号 xl): 完整新用户首练至重开流程 + 全流程 320px xl 布局溢出/裁切/可达性核验
 * - S3 (Web 缺包与加载失败后恢复可用):
 *     - S3a: 首次进入服务端 0 题包 → /welcome 题包页报错 → 恢复后点界面「重试」能否无误完成引导并进入首练
 *     - S3b: /library 题库加载 503 失败 → 恢复后界面是否提示错误并可点「重试」恢复（不卡死骨架屏）
 *     - S3c: /exam 题目加载 503 失败 → 恢复后是否支持页内重试及返回重进恢复
 * - S4 (桌面 UI 真实候选入口 1280×800):
 *     - S4a: 空白游客自动进 /welcome 5 步向导 → 题包目录离线 → 恢复后点「重试」→ 下载安装合成题包 → 生成计划 → 首练/复盘/标为已复盘/重开
 *     - S4b: 向导跳过题包 → /today 缺题提示 → 去 /downloads → 目录离线 → 点「重试」→ 安装题包 → 返回 /today 自动补题可开练
 *
 * 退出码：0=全部检查通过，1=存在实证失败（红例），2=运行环境/初始化失败
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PACK_ID,
  READING_UNIT_1,
  READING_UNIT_2,
  SYNTH_ACCOUNTS,
  buildSyntheticReadingPack,
  createLoopbackCert,
  ensureIsolatedBuild,
  findChromiumExecutable,
  findFreeStagingPort,
  makeDesktopPreloadScript,
  startDesktopCandidateServer,
  startSwitchableHttpsProxy
} from "./fixtures.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");
const JOB_DIR = resolve(WORK_ROOT, "jobs/14-first-practice");

const TMP_BASE = process.env.TMPDIR && process.env.TMPDIR.startsWith(JOB_DIR) ? process.env.TMPDIR : join(JOB_DIR, "tmp");
const HOME_BASE = process.env.HOME && process.env.HOME.startsWith(JOB_DIR) ? process.env.HOME : join(JOB_DIR, "home");
const CACHE_BASE =
  process.env.XDG_CACHE_HOME && process.env.XDG_CACHE_HOME.startsWith(JOB_DIR)
    ? process.env.XDG_CACHE_HOME
    : join(HOME_BASE, ".cache");
const EVIDENCE_DIR = process.env.FIRST_PRACTICE_EVIDENCE_DIR || join(JOB_DIR, "evidence");

// Isolate TMPDIR / HOME / XDG_CACHE_HOME strictly inside JOB_DIR
process.env.TMPDIR = TMP_BASE;
process.env.HOME = HOME_BASE;
process.env.XDG_CACHE_HOME = CACHE_BASE;

mkdirSync(TMP_BASE, { recursive: true, mode: 0o700 });
mkdirSync(HOME_BASE, { recursive: true, mode: 0o700 });
mkdirSync(CACHE_BASE, { recursive: true, mode: 0o700 });
mkdirSync(EVIDENCE_DIR, { recursive: true });

const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");
const RUN_ID = `r${process.pid.toString(36)}`;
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
  if (process.env.FIRST_PRACTICE_KEEP_TMP !== "1") {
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

const checks = [];
const screenshots = [];

function recordCheck(id, ok, detail = {}) {
  checks.push({ id, ok: Boolean(ok), detail });
  const tag = ok ? "PASS" : "FAIL";
  const summary = JSON.stringify(detail);
  console.log(`[${tag}] ${id} :: ${summary.length > 420 ? summary.slice(0, 420) + "…" : summary}`);
}

async function saveShot(page, name) {
  const filename = `${name}.png`;
  const out = join(EVIDENCE_DIR, filename);
  await page.screenshot({ path: out, fullPage: false });
  screenshots.push({ name, path: out });
  return out;
}

async function attachGuards(page, allowedOrigin) {
  const externalRequests = [];
  const pageErrors = [];
  const consoleErrors = [];
  const toastsSeen = [];

  await page.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(allowedOrigin) || u.startsWith("data:") || u.startsWith("blob:")) {
      return route.continue();
    }
    externalRequests.push(u);
    return route.abort("blockedbyclient");
  });

  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  const sampleToasts = async () => {
    try {
      const texts = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".toast, [role='status'], [role='alert']"))
          .map((el) => el.textContent?.trim() || "")
          .filter(Boolean)
      );
      for (const t of texts) {
        if (!toastsSeen.includes(t)) toastsSeen.push(t);
      }
    } catch {
      /* page may be navigating */
    }
  };

  return { externalRequests, pageErrors, consoleErrors, toastsSeen, sampleToasts };
}

/**
 * 测量当前页面的视口布局健康度（重点用于 320px 特大字号 xl 与桌面端对比）
 */
async function measureLayout(page, stageName, primarySelectors = []) {
  return page.evaluate(
    ({ stage, selectors }) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));
      const bodyOverflow = Math.max(0, Math.round(document.body.scrollWidth - vw));

      // Check overflowing visible interactive elements (buttons, links, inputs, tabs)
      const clippedControls = [];
      const nodes = document.querySelectorAll("button, a.btn, input, textarea, [role='tab'], .task");
      for (const el of nodes) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        // Skip elements inside horizontally scrollable containers (like .qnav or .seg)
        let scrollParent = el.parentElement;
        let inHScroll = false;
        while (scrollParent && scrollParent !== document.body) {
          const pcs = getComputedStyle(scrollParent);
          if ((pcs.overflowX === "auto" || pcs.overflowX === "scroll") && scrollParent.scrollWidth > scrollParent.clientWidth + 2) {
            inHScroll = true;
            break;
          }
          scrollParent = scrollParent.parentElement;
        }
        if (inHScroll) continue;
        if (r.right > vw + 2 || r.left < -2) {
          clippedControls.push({
            text: (el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.className || "").trim().slice(0, 48),
            cls: String(el.className || "").slice(0, 48),
            left: Math.round(r.left),
            right: Math.round(r.right),
            width: Math.round(r.width),
            vw
          });
        }
      }

      // Check primary controls specifically
      const primaryChecks = selectors.map((sel) => {
        const el = document.querySelector(sel);
        if (!el) return { sel, found: false };
        const r = el.getBoundingClientRect();
        return {
          sel,
          found: true,
          visible: r.width > 0 && r.height > 0,
          inViewportX: r.left >= -2 && r.right <= vw + 2,
          left: Math.round(r.left),
          right: Math.round(r.right),
          height: Math.round(r.height)
        };
      });

      // Extra narrow-screen readability checks on ExamView & ReviewView
      const timerLabelEl = document.querySelector(".exam-bar .timer .tl-label");
      const timerLabelRect = timerLabelEl ? timerLabelEl.getBoundingClientRect() : null;
      const rvScrollEl = document.querySelector(".review .rv-scroll");
      const rvScrollRect = rvScrollEl ? rvScrollEl.getBoundingClientRect() : null;
      const rvCardsEl = document.querySelector(".review .cards");
      const rvCardsRect = rvCardsEl ? rvCardsEl.getBoundingClientRect() : null;

      return {
        stage,
        vw,
        vh,
        textScale: document.documentElement.dataset.textScale || "regular",
        hash: location.hash,
        docOverflow,
        bodyOverflow,
        clippedCount: clippedControls.length,
        clippedSample: clippedControls.slice(0, 6),
        primaryChecks,
        timerLabelHeight: timerLabelRect ? Math.round(timerLabelRect.height) : null,
        rvScrollHeight: rvScrollRect ? Math.round(rvScrollRect.height) : null,
        rvCardsHeight: rvCardsRect ? Math.round(rvCardsRect.height) : null
      };
    },
    { stage: stageName, selectors: primarySelectors }
  );
}

/**
 * 通用 Web 注册并完成首次引导（不跳过任何真实按钮）
 */
async function registerAndOnboardWeb(page, origin, account, { label, shotsPrefix, layoutLog }) {
  const pathSteps = [];
  await page.goto(`${origin}/web/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".wl-card", { timeout: 15000 });
  pathSteps.push(`land:${await page.evaluate(() => location.hash)}`);

  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:login`, [".wl-go", "input[name='phone']"]));

  // Switch to Register tab
  await page.locator(".wl-tabs button[role='tab']", { hasText: "注册" }).click();
  await page.locator("input[name='phone']").fill(account.phone);
  await page.locator("input[name='password']").fill(account.password);
  await page.locator("input[name='password2']").fill(account.password);
  if (shotsPrefix) await saveShot(page, `${shotsPrefix}-01-register`);
  await page.locator("button.wl-go").click();

  // Wait for navigation away from #/login
  await page.waitForFunction(() => !location.hash.startsWith("#/login"), { timeout: 15000 });
  await page.waitForTimeout(600);
  const afterRegisterHash = await page.evaluate(() => location.hash);
  pathSteps.push(`afterRegister:${afterRegisterHash}`);

  // Real Web behavior: when packs exist on server, decideStart() lands on #/today empty-goal card ("设定目标")
  if (afterRegisterHash.startsWith("#/today")) {
    await page.locator(".td-start a.btn.primary", { hasText: "设定目标" }).waitFor({ state: "visible", timeout: 15000 });
    if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:today-empty-goal`, [".td-start a.btn.primary"]));
    if (shotsPrefix) await saveShot(page, `${shotsPrefix}-02-today-goal-card`);
    await page.locator(".td-start a.btn.primary", { hasText: "设定目标" }).click();
    await page.waitForFunction(() => location.hash.startsWith("#/welcome"), { timeout: 15000 });
  }

  pathSteps.push(`welcome:${await page.evaluate(() => location.hash)}`);
  // Step 0: GoalStep
  await page.locator(".ws-head h1", { hasText: "你的目标是多少分" }).waitFor({ state: "visible", timeout: 15000 });
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:welcome-goal`, [".ws-foot .btn.primary"]));
  if (shotsPrefix) await saveShot(page, `${shotsPrefix}-03-welcome-goal`);
  await page.locator(".ws-foot button.btn.primary").click();

  // Step 1: TimeStep
  await page.locator(".ws-head h1", { hasText: "每天能学多久" }).waitFor({ state: "visible", timeout: 15000 });
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:welcome-time`, [".ws-foot .btn.primary"]));
  await page.locator(".ws-foot button.btn.primary").click();

  // If full wizard (not only=goal), handle Step 2 (LoginStep) & Step 3 (PackStep)
  await page.waitForTimeout(300);
  const stepHeading = await page.locator(".wl-card h1, .wl-card h2").first().textContent().catch(() => "");
  if (stepHeading && /登录/.test(stepHeading)) {
    pathSteps.push("welcome:login-step");
    await page.locator(".ws-foot button.btn.primary, .ws-foot button.ws-skip").first().click();
    await page.waitForTimeout(300);
  }
  const stepHeading2 = await page.locator(".wl-card h1, .wl-card h2").first().textContent().catch(() => "");
  if (stepHeading2 && /题库档位/.test(stepHeading2)) {
    pathSteps.push("welcome:pack-step");
    await page.locator(".ws-foot button.pk-go").click();
  }

  // Step 4: GenerateStep → auto navigates to #/today
  await page.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 25000 });
  await page.locator(".tasks-card").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(400);
  pathSteps.push(`todayReady:${await page.evaluate(() => location.hash)}`);

  return { pathSteps, afterRegisterHash };
}

/**
 * 通用短阅读完整首练、提交、错题定位与复盘、回首页与重开核验
 */
async function completeReadingAndReviewFlow(
  page,
  reopenUrl,
  { label, shotsPrefix, layoutLog, expectReviewMarkButton = false }
) {
  const pathSteps = [];

  // Observe /today before practice
  const todayBefore = await page.evaluate(() => {
    const diagCard = document.querySelector(".td-first-diag");
    const tasks = Array.from(document.querySelectorAll(".tasks-card .task")).map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      sub: el.querySelector(".t-sub")?.textContent?.trim() || "",
      go: el.querySelector(".t-go")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo"
    }));
    return {
      hasFirstDiag: Boolean(diagCard),
      firstDiagText: diagCard?.querySelector("h3")?.textContent?.trim() || "",
      tasks
    };
  });
  pathSteps.push(`todayBefore:tasks=${todayBefore.tasks.length},firstDiag=${todayBefore.hasFirstDiag}`);
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:today-before`, [".tasks-card .task"]));
  if (shotsPrefix) await saveShot(page, `${shotsPrefix}-04-today-before`);

  // Find our short reading task ("Synthetic Timber Observatory" / "合成木构观测站")
  const readingTask = page.locator(".tasks-card .task").filter({ hasText: /Timber Observatory|合成木构观测站/ }).first();
  const hasReadingTaskOnToday = (await readingTask.count()) > 0;
  if (!hasReadingTaskOnToday) {
    throw new Error(`Reading task not found on /today; tasks=${JSON.stringify(todayBefore.tasks)}`);
  }

  await readingTask.click();
  await page.waitForFunction((uid) => location.hash.startsWith(`#/exam/${uid}`), READING_UNIT_1, { timeout: 15000 });
  pathSteps.push(`exam:${await page.evaluate(() => location.hash)}`);

  // TimerSetup modal
  await page.locator(".modal button.btn.primary", { hasText: "开始考试" }).waitFor({ state: "visible", timeout: 15000 });
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:exam-timer-setup`, [".modal button.btn.primary"]));
  await page.locator(".modal button.btn.primary", { hasText: "开始考试" }).click();

  // Wait for passage and inputs
  await page.locator("input.blank-input[data-q='1']").waitFor({ state: "visible", timeout: 15000 });
  const passageVisible = await page.locator(".passage").textContent();
  if (!passageVisible || !passageVisible.includes("1924")) {
    throw new Error("Reading passage text did not render expected synthetic content");
  }
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:exam-active`, ["footer.exam-nav .finish", "input.blank-input[data-q='1']"]));

  // Answer 4 questions: Q1 right ("1924"), Q2 wrong ("bridge"), Q3 right ("seeds"), Q4 wrong ("B")
  await page.locator("input.blank-input[data-q='1']").fill("1924");
  await page.locator("input.blank-input[data-q='2']").fill("bridge");
  await page.locator("input.blank-input[data-q='3']").fill("seeds");
  await page.locator("#q-4 .opt").filter({ hasText: "Diesel generators" }).click();
  await page.waitForTimeout(300);

  const navSumText = (await page.locator(".exam-nav .nav-sum").textContent())?.trim() || "";
  if (shotsPrefix) await saveShot(page, `${shotsPrefix}-05-exam-answered`);
  pathSteps.push(`answered:${navSumText}`);

  // Submit exam
  await page.locator("footer.exam-nav button.finish").click();
  await page.locator(".modal button.btn.primary", { hasText: "提交" }).waitFor({ state: "visible", timeout: 10000 });
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:exam-submit-modal`, [".modal button.btn.primary"]));
  await page.locator(".modal button.btn.primary", { hasText: "提交" }).click();

  // Wait for ReviewView
  await page.waitForFunction(() => location.hash.startsWith("#/review/"), { timeout: 20000 });
  const reviewHash = await page.evaluate(() => location.hash);
  const resultIdMatch = /#\/review\/([^?]+)/.exec(reviewHash);
  const resultId = resultIdMatch ? decodeURIComponent(resultIdMatch[1]) : "";
  pathSteps.push(`review:${reviewHash}`);

  // Enter review modal ("进入解析")
  const enterModalBtn = page.locator(".modal button.btn.primary", { hasText: "进入解析" });
  await enterModalBtn.waitFor({ state: "visible", timeout: 15000 });
  // Ensure "显示答案" card is selected (avoid matching "不显示答案")
  await page.locator(".modal .ts-card", { hasText: /^显示答案/ }).click();
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:review-mode-modal`, [".modal button.btn.primary"]));
  await enterModalBtn.click();

  await page.locator(".rv-body").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(350);

  // Verify score strip & initial auto-located wrong question (Q2)
  const reviewInitial = await page.evaluate(() => {
    const scoreStrip = document.querySelector(".score-strip")?.textContent?.replace(/\s+/g, " ").trim() || "";
    const openCard = document.querySelector(".qcard.open");
    const openId = openCard?.id || "";
    const openText = openCard?.textContent?.replace(/\s+/g, " ").trim() || "";
    const sent2 = document.querySelector('.rv-scroll [data-si="2"]');
    const sent2Text = sent2?.textContent?.trim() || "";
    const sent2HasMark = Boolean(sent2 && (sent2.classList.contains("active") || sent2.classList.contains("ans") || sent2.querySelector(".qmark")));
    return { scoreStrip, openId, openText, sent2Text, sent2HasMark };
  });
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:review-initial`, [".rv-bar .exit-btn", ".wrong-only .switch"]));
  if (shotsPrefix) await saveShot(page, `${shotsPrefix}-06-review-wrong`);

  // Toggle "只看错题"
  await page.locator(".wrong-only button.switch").click();
  await page.waitForTimeout(250);
  const wrongOnlyState = await page.evaluate(() => ({
    cardIds: Array.from(document.querySelectorAll(".cards .qcard")).map((el) => el.id),
    collapsedText: document.querySelector(".cards .collapsed")?.textContent?.trim() || ""
  }));

  // Click Q4 to locate second wrong question
  await page.locator("#card-4 .qhead").click();
  await page.waitForTimeout(250);
  const q4State = await page.evaluate(() => {
    const card = document.querySelector("#card-4");
    const sent4 = document.querySelector('.rv-scroll [data-si="4"]');
    return {
      isOpen: Boolean(card?.classList.contains("open")),
      text: card?.textContent?.replace(/\s+/g, " ").trim() || "",
      sent4Active: Boolean(sent4?.classList.contains("active") || sent4?.querySelector(".qmark"))
    };
  });

  // Re-open Q2 and write a review note
  const noteText = `错把 walkway 看成 bridge (${label})`;
  await page.locator("#card-2 .qhead").click();
  await page.locator("#card-2 textarea").fill(noteText);
  await page.waitForFunction(
    () => (document.querySelector("#card-2 .memo-st")?.textContent || "").includes("已保存"),
    { timeout: 10000 }
  );
  const noteStatus = (await page.locator("#card-2 .memo-st").textContent())?.trim() || "";

  // Check optional "标为已复盘" button (Desktop backend supports examReviewRoutes; Web may hide it)
  let reviewMarked = false;
  const markBtn = page.locator("button.rv-mark-btn");
  const markBtnCount = await markBtn.count();
  if (markBtnCount > 0) {
    await markBtn.click();
    await page.locator(".rv-marked").waitFor({ state: "visible", timeout: 10000 });
    reviewMarked = true;
  }
  pathSteps.push(`reviewDone:wrongCards=${wrongOnlyState.cardIds.join(",")},note=${noteStatus},marked=${reviewMarked}`);

  // Return to home (/today)
  const todayBandBtn = page.locator(".today-band button");
  if ((await todayBandBtn.count()) > 0 && (await todayBandBtn.isVisible())) {
    await todayBandBtn.click();
  } else {
    await page.locator("header.rv-bar button.exit-btn").click();
  }
  await page.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 15000 });
  await page.locator(".tasks-card").waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(400);

  const todayAfterReturn = await page.evaluate(() => {
    const tasks = Array.from(document.querySelectorAll(".tasks-card .task")).map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      go: el.querySelector(".t-go")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo"
    }));
    const meta = document.querySelector(".tasks-card .card-head .meta")?.textContent?.trim() || "";
    const allDoneBanner = document.querySelector(".tasks-card .all-done")?.textContent?.trim() || "";
    const links = Array.from(document.querySelectorAll(".td-links a")).map((a) => ({
      text: a.textContent?.trim() || "",
      href: a.getAttribute("href") || ""
    }));
    return { tasks, meta, allDoneBanner, links };
  });
  if (layoutLog) layoutLog.push(await measureLayout(page, `${label}:today-after-return`, [".tasks-card .task.done"]));
  if (shotsPrefix) await saveShot(page, `${shotsPrefix}-07-today-after`);
  pathSteps.push(`todayAfterReturn:meta=${todayAfterReturn.meta}`);

  // Reopen / reload in a brand-new tab of the same browser context (simulating close & reopen!)
  const ctx = page.context();
  await page.close();
  const reopened = await ctx.newPage();
  const reopenGuards = await attachGuards(reopened, new URL(reopenUrl).origin);
  await reopened.goto(reopenUrl, { waitUntil: "domcontentloaded" });
  await reopened.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 15000 });
  await reopened.locator(".tasks-card").waitFor({ state: "visible", timeout: 15000 });
  await reopened.waitForTimeout(450);

  const todayAfterReopen = await reopened.evaluate(() => {
    const hash = location.hash;
    const tasks = Array.from(document.querySelectorAll(".tasks-card .task")).map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      go: el.querySelector(".t-go")?.textContent?.trim() || "",
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo"
    }));
    const meta = document.querySelector(".tasks-card .card-head .meta")?.textContent?.trim() || "";
    const allDoneBanner = document.querySelector(".tasks-card .all-done")?.textContent?.trim() || "";
    const hasNextTodoTask = tasks.some((t) => t.status !== "done");
    return { hash, tasks, meta, allDoneBanner, hasNextTodoTask };
  });
  if (layoutLog) layoutLog.push(await measureLayout(reopened, `${label}:today-reopened`, [".tasks-card .task.done"]));
  if (shotsPrefix) await saveShot(reopened, `${shotsPrefix}-08-reopened-today`);

  // Click completed task ("复盘") after reopen → verify saved review & note persisted
  const doneTask = reopened.locator(".tasks-card .task.done").filter({ hasText: /Timber Observatory|合成木构观测站/ }).first();
  await doneTask.click();
  await reopened.waitForFunction(() => location.hash.startsWith("#/review/"), { timeout: 15000 });
  await reopened.locator(".rv-body").waitFor({ state: "visible", timeout: 15000 });
  await reopened.waitForTimeout(450);
  const persistedReview = await reopened.evaluate(() => {
    const scoreStrip = document.querySelector(".score-strip")?.textContent?.replace(/\s+/g, " ").trim() || "";
    const noteVal = document.querySelector("#card-2 textarea")?.value || "";
    const markedBadge = document.querySelector(".rv-marked")?.textContent?.trim() || "";
    return { hash: location.hash, scoreStrip, noteVal, markedBadge };
  });

  // Back to /today → click "已做过的题目" (/library?filter=done) → verify completed record & accuracy
  const backBtn2 = reopened.locator(".today-band button");
  if ((await backBtn2.count()) > 0 && (await backBtn2.isVisible())) await backBtn2.click();
  else await reopened.locator("header.rv-bar button.exit-btn").click();
  await reopened.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 15000 });

  await reopened.locator(".td-links a", { hasText: "已做过的题目" }).click();
  await reopened.waitForFunction(() => location.hash.includes("/library"), { timeout: 15000 });
  await reopened.locator(".unit-table .unit").first().waitFor({ state: "visible", timeout: 15000 });
  await reopened.waitForTimeout(350);
  const libraryDone = await reopened.evaluate(() => {
    const rows = Array.from(document.querySelectorAll(".unit-table .unit")).map((el) => ({
      title: el.querySelector(".t b")?.textContent?.trim() || "",
      done: Boolean(el.querySelector(".st.done")),
      acc: el.querySelector(".acc b")?.textContent?.trim() || el.querySelector(".acc-none")?.textContent?.trim() || ""
    }));
    return { hash: location.hash, rows };
  });
  if (shotsPrefix) await saveShot(reopened, `${shotsPrefix}-09-library-done`);

  // Check next step in library (switch filter to "全部" or check remaining unit 97002 on /today)
  const navToday = reopened.locator(".sidebar .nav a[href='#/today'], .tabbar a[href='#/today']");
  for (let i = 0; i < (await navToday.count()); i++) {
    if (await navToday.nth(i).isVisible()) {
      await navToday.nth(i).click();
      break;
    }
  }
  await reopened.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 15000 });
  await reopened.locator(".td-links a", { hasText: "错题本" }).click();
  await reopened.waitForFunction(() => location.hash.includes("/stats") && location.hash.includes("mistakes"), { timeout: 15000 });
  await reopened.waitForTimeout(700);
  const mistakesCheck = await reopened.evaluate(() => {
    const text = document.body.innerText || "";
    return {
      hash: location.hash,
      hasUnitOrWrong: /Timber Observatory|合成木构观测站|walkway|bridge|Tidal turbines|错题/.test(text),
      snippet: text.replace(/\s+/g, " ").slice(0, 320)
    };
  });
  if (shotsPrefix) await saveShot(reopened, `${shotsPrefix}-10-mistakes`);

  const reviewOk =
    reviewInitial.scoreStrip.includes("2 / 4") &&
    reviewInitial.scoreStrip.includes("对 2") &&
    reviewInitial.scoreStrip.includes("错 2") &&
    reviewInitial.openId === "card-2" &&
    reviewInitial.openText.includes("bridge") &&
    reviewInitial.openText.includes("walkway") &&
    reviewInitial.sent2Text.includes("walkway") &&
    wrongOnlyState.cardIds.length === 2 &&
    wrongOnlyState.cardIds.includes("card-2") &&
    wrongOnlyState.cardIds.includes("card-4") &&
    wrongOnlyState.collapsedText.includes("另有 2 题全对") &&
    q4State.isOpen &&
    q4State.text.includes("Tidal turbines") &&
    noteStatus.includes("已保存") &&
    (!expectReviewMarkButton || reviewMarked);

  const reopenOk =
    todayAfterReopen.hash.startsWith("#/today") &&
    todayAfterReopen.tasks.some((t) => /Timber Observatory|合成木构观测站/.test(t.title) && t.status === "done" && t.go.includes("复盘")) &&
    (todayAfterReopen.hasNextTodoTask || Boolean(todayAfterReopen.allDoneBanner)) &&
    persistedReview.scoreStrip.includes("2 / 4") &&
    persistedReview.noteVal === noteText &&
    (!expectReviewMarkButton || persistedReview.markedBadge.includes("已复盘")) &&
    libraryDone.rows.some((r) => /Timber Observatory/.test(r.title) && r.done && r.acc.includes("50%")) &&
    mistakesCheck.hasUnitOrWrong;

  await reopened.close();
  return {
    pathSteps,
    resultId,
    todayBefore,
    navSumText,
    reviewInitial,
    wrongOnlyState,
    q4State,
    noteStatus,
    reviewMarked,
    todayAfterReturn,
    todayAfterReopen,
    persistedReview,
    libraryDone,
    mistakesCheck,
    reviewOk,
    reopenOk,
    reopenGuards
  };
}

// ============================================================================
// Main Runner
// ============================================================================
async function main() {
  const chromiumPath = findChromiumExecutable();
  if (!chromiumPath) {
    console.error("Chromium executable not found");
    process.exit(2);
  }
  if (!existsSync(PLAYWRIGHT_ENTRY)) {
    console.error(`Playwright entry not found: ${PLAYWRIGHT_ENTRY}`);
    process.exit(2);
  }

  console.log(`[14-first-practice] RUN_ROOT=${RUN_ROOT}`);
  console.log(`[14-first-practice] EVIDENCE_DIR=${EVIDENCE_DIR}`);
  console.log(`[14-first-practice] Chromium=${chromiumPath}`);

  // 1. Build synthetic reading pack (pure synthetic, 2 passages)
  const packData = await buildSyntheticReadingPack(CANDIDATE_DIR, RUN_ROOT);
  console.log(`[14-first-practice] Built synthetic pack: ${packData.packFile} (${packData.packSize} bytes)`);

  // 2. Build isolated Web & Desktop dists inside JOB_DIR/tmp (never touching shared dist)
  const webDistDir = join(TMP_BASE, "dist-web");
  const desktopDistDir = join(TMP_BASE, "dist-desktop");
  const buildEnv = { TMPDIR: TMP_BASE, HOME: HOME_BASE, XDG_CACHE_HOME: CACHE_BASE };
  const webBuild = ensureIsolatedBuild(FRONTEND_DIR, webDistDir, "web", buildEnv);
  const desktopBuild = ensureIsolatedBuild(FRONTEND_DIR, desktopDistDir, "desktop", buildEnv);
  console.log(
    `[14-first-practice] Builds ready: web=${webBuild.rebuilt ? "rebuilt" : "cached"}, desktop=${desktopBuild.rebuilt ? "rebuilt" : "cached"}`
  );

  // 3. Create loopback TLS cert & start real candidate/webapi/server.mjs
  const tls = createLoopbackCert(join(RUN_ROOT, "tls"));
  const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));

  const webStateDir = join(RUN_ROOT, "w");
  const webPort = await findFreeStagingPort();

  let activeFault = null;
  const proxy = await startSwitchableHttpsProxy({
    initialTargetPort: webPort,
    tls,
    faultHook: async (ctx) => {
      if (!activeFault) return null;
      return activeFault(ctx);
    }
  });
  activeCleanups.add(() => proxy.close());

  const webApi = await startWebApi({
    stateDir: webStateDir,
    mediaRoot: packData.mediaRoot,
    packs: packData.refs,
    port: webPort,
    origin: proxy.origin,
    basePath: "/web",
    staticRoot: webDistDir,
    bankOrigin: "http://127.0.0.1:1" // deliberately unreachable: no real bankserver/AI calls
  });
  activeCleanups.add(() => webApi.close());

  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const browser = await chromium.launch({
    executablePath: chromiumPath,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
  });
  activeCleanups.add(() => browser.close());

  // ==========================================================================
  // S1: Web Desktop Normal Flow (1280x800, textScale=regular)
  // ==========================================================================
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    try {
      const page = await ctx.newPage();
      const guards = await attachGuards(page, proxy.origin);
      const layoutLog = [];
      const onboard = await registerAndOnboardWeb(page, proxy.origin, SYNTH_ACCOUNTS.desktopWeb, {
        label: "S1-web-desktop",
        shotsPrefix: "s1-web-desktop",
        layoutLog
      });
      const flow = await completeReadingAndReviewFlow(page, `${proxy.origin}/web/`, {
        label: "S1-web-desktop",
        shotsPrefix: "s1-web-desktop",
        layoutLog,
        expectReviewMarkButton: false
      });

      const layoutBad = layoutLog.filter((m) => m.docOverflow > 2 || m.bodyOverflow > 2 || m.clippedCount > 0);
      const allExternal = [...guards.externalRequests, ...flow.reopenGuards.externalRequests];
      const allPageErrors = [...guards.pageErrors, ...flow.reopenGuards.pageErrors];

      recordCheck(
        "S1/web-desktop-onboarding-to-review",
        flow.reviewOk && allExternal.length === 0 && allPageErrors.length === 0,
        {
          afterRegisterHash: onboard.afterRegisterHash,
          onboardPath: onboard.pathSteps,
          flowPath: flow.pathSteps,
          todayBeforeTasks: flow.todayBefore.tasks.length,
          hasFirstDiag: flow.todayBefore.hasFirstDiag,
          navSum: flow.navSumText,
          scoreStrip: flow.reviewInitial.scoreStrip,
          autoOpenWrong: flow.reviewInitial.openId,
          wrongOnlyCards: flow.wrongOnlyState.cardIds,
          noteStatus: flow.noteStatus,
          externalRequests: allExternal.length,
          pageErrors: allPageErrors
        }
      );

      recordCheck("S1/web-desktop-reopen-record-and-next-step", flow.reopenOk, {
        todayAfterReopen: flow.todayAfterReopen,
        persistedReview: flow.persistedReview,
        libraryDone: flow.libraryDone,
        mistakesHasWrong: flow.mistakesCheck.hasUnitOrWrong
      });

      recordCheck("S1/web-desktop-layout-clean", layoutBad.length === 0, {
        stagesChecked: layoutLog.length,
        overflowOrClipped: layoutBad
      });
    } catch (err) {
      recordCheck("S1/web-desktop-onboarding-to-review", false, { error: String(err?.stack || err) });
    } finally {
      await ctx.close();
    }
  }

  // ==========================================================================
  // S2: Web Mobile Narrow 320x640 + Large Font (textScale=xl)
  // ==========================================================================
  {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, ignoreHTTPSErrors: true });
    // Pre-set ONLY the user accessibility textScale="xl" preference (zero account/practice state)
    await ctx.addInitScript(() => {
      if (!localStorage.getItem("trainer.prefs.v1")) {
        localStorage.setItem(
          "trainer.prefs.v1",
          JSON.stringify({ theme: "light", textScale: "xl", readFont: "serif", showTypes: true, hideWritingRef: false })
        );
      }
    });
    try {
      const page = await ctx.newPage();
      const guards = await attachGuards(page, proxy.origin);
      const layoutLog = [];
      const onboard = await registerAndOnboardWeb(page, proxy.origin, SYNTH_ACCOUNTS.mobileWeb, {
        label: "S2-320-xl",
        shotsPrefix: "s2-mobile-320xl",
        layoutLog
      });
      const flow = await completeReadingAndReviewFlow(page, `${proxy.origin}/web/`, {
        label: "S2-320-xl",
        shotsPrefix: "s2-mobile-320xl",
        layoutLog,
        expectReviewMarkButton: false
      });

      const allExternal = [...guards.externalRequests, ...flow.reopenGuards.externalRequests];
      const allPageErrors = [...guards.pageErrors, ...flow.reopenGuards.pageErrors];
      const layoutIssues = layoutLog.filter(
        (m) =>
          m.docOverflow > 2 ||
          m.bodyOverflow > 2 ||
          m.clippedCount > 0 ||
          m.primaryChecks.some((p) => !p.found || !p.visible || !p.inViewportX) ||
          (m.stage.endsWith(":exam-active") && m.timerLabelHeight != null && m.timerLabelHeight > 28) ||
          (m.stage.endsWith(":review-initial") && m.rvScrollHeight != null && m.rvScrollHeight < 120)
      );

      recordCheck(
        "S2/mobile-320xl-e2e-functional",
        flow.reviewOk && flow.reopenOk && allExternal.length === 0 && allPageErrors.length === 0,
        {
          onboardPath: onboard.pathSteps,
          flowPath: flow.pathSteps,
          scoreStrip: flow.reviewInitial.scoreStrip,
          wrongOnlyCards: flow.wrongOnlyState.cardIds,
          reopenTasks: flow.todayAfterReopen.tasks,
          libraryDoneCount: flow.libraryDone.rows.length,
          externalRequests: allExternal.length,
          pageErrors: allPageErrors
        }
      );

      recordCheck("S2/mobile-320xl-layout-no-overflow-or-clip", layoutIssues.length === 0, {
        stagesChecked: layoutLog.length,
        issueCount: layoutIssues.length,
        issues: layoutIssues
      });
    } catch (err) {
      recordCheck("S2/mobile-320xl-e2e-functional", false, { error: String(err?.stack || err) });
    } finally {
      await ctx.close();
    }
  }

  // ==========================================================================
  // S3a: Web Initial Empty Pack (0 packs on server) → /welcome PackStep → Server Recovers → UI Retry
  // ==========================================================================
  {
    const emptyStateDir = join(RUN_ROOT, "e");
    const emptyPort = await findFreeStagingPort();
    const emptyProxy = await startSwitchableHttpsProxy({ initialTargetPort: emptyPort, tls });
    activeCleanups.add(() => emptyProxy.close());

    const emptyApi = await startWebApi({
      stateDir: emptyStateDir,
      mediaRoot: packData.mediaRoot,
      packs: [],
      port: emptyPort,
      origin: emptyProxy.origin,
      basePath: "/web",
      staticRoot: webDistDir,
      bankOrigin: "http://127.0.0.1:1"
    });
    activeCleanups.add(() => emptyApi.close());

    // Prepare a second webapi sharing the SAME stateDir after emptyApi closes (to simulate server deploying the pack)
    let recoveredApi = null;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    try {
      const page = await ctx.newPage();
      const guards = await attachGuards(page, emptyProxy.origin);

      await page.goto(`${emptyProxy.origin}/web/`, { waitUntil: "domcontentloaded" });
      await page.locator(".wl-tabs button[role='tab']", { hasText: "注册" }).click();
      await page.locator("input[name='phone']").fill(SYNTH_ACCOUNTS.recoveryPack.phone);
      await page.locator("input[name='password']").fill(SYNTH_ACCOUNTS.recoveryPack.password);
      await page.locator("input[name='password2']").fill(SYNTH_ACCOUNTS.recoveryPack.password);
      await page.locator("button.wl-go").click();

      // Wait for navigation away from #/login (record actual route: does decideStart() send to #/welcome or #/today?)
      await page.waitForFunction(() => !location.hash.startsWith("#/login"), { timeout: 15000 });
      await page.waitForTimeout(500);
      const afterRegHash = await page.evaluate(() => location.hash);
      if (afterRegHash.startsWith("#/today")) {
        await page.locator(".td-start a.btn.primary", { hasText: "设定目标" }).waitFor({ state: "visible", timeout: 10000 });
        await page.locator(".td-start a.btn.primary", { hasText: "设定目标" }).click();
        await page.waitForFunction(() => location.hash.startsWith("#/welcome"), { timeout: 15000 });
      }
      const welcomeHash = await page.evaluate(() => location.hash);
      // Step 0 Goal → Step 1 Time → Step 2 Login (already signed in) → Step 3 PackStep
      await page.locator(".ws-foot button.btn.primary").click();
      await page.locator(".ws-head h1", { hasText: "每天能学多久" }).waitFor({ state: "visible", timeout: 10000 });
      await page.locator(".ws-foot button.btn.primary").click();
      await page.locator(".ws-head h1", { hasText: "登录" }).waitFor({ state: "visible", timeout: 10000 });
      await page.locator(".ws-foot button.btn.primary", { hasText: "去选题包" }).click();
      await page.locator(".ws-head h1", { hasText: "选一个题库档位" }).waitFor({ state: "visible", timeout: 15000 });
      await page.waitForTimeout(400);

      const beforeRetryUi = await page.evaluate(() => ({
        emptyBoxText: document.querySelector(".pk-empty")?.textContent?.replace(/\s+/g, " ").trim() || "",
        hasRetryBtn: Boolean(document.querySelector(".pk-empty button")),
        primaryBtnText: document.querySelector(".ws-foot .pk-go")?.textContent?.replace(/\s+/g, " ").trim() || ""
      }));
      await saveShot(page, "s3a-web-empty-pack-step");

      // Now bring the pack online on the same stateDir (restart webapi on a new staging port with packData.refs)
      await emptyApi.close();
      const recoveredPort = await findFreeStagingPort();
      recoveredApi = await startWebApi({
        stateDir: emptyStateDir,
        mediaRoot: packData.mediaRoot,
        packs: packData.refs,
        port: recoveredPort,
        origin: emptyProxy.origin,
        basePath: "/web",
        staticRoot: webDistDir,
        bankOrigin: "http://127.0.0.1:1"
      });
      activeCleanups.add(() => recoveredApi.close());
      emptyProxy.setTargetPort(recoveredPort);

      // Click UI "重试" in PackStep
      await page.locator(".pk-empty button", { hasText: "重试" }).click();
      await page.waitForTimeout(600);
      await guards.sampleToasts();

      const afterRetryUi = await page.evaluate(() => ({
        stillEmpty: Boolean(document.querySelector(".pk-empty")),
        tierCardsCount: document.querySelectorAll(".tc-card, .tier-card, .pk-tier-wrap button").length,
        primaryBtnText: document.querySelector(".ws-foot .pk-go")?.textContent?.replace(/\s+/g, " ").trim() || "",
        hasSkipBtn: Boolean(document.querySelector(".ws-foot .pk-skip"))
      }));
      await saveShot(page, "s3a-web-after-retry");

      // Click primary CTA in PackStep ("继续" or "下载...并继续")
      await page.locator(".ws-foot button.pk-go").click();
      await page.waitForTimeout(400);
      await guards.sampleToasts();
      const toastAfterClick = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".toast")).map((el) => el.textContent?.trim() || "")
      );

      // Wait for plan generation & redirect to /today
      await page.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 20000 });
      await page.locator(".tasks-card").waitFor({ state: "visible", timeout: 15000 });
      await page.waitForTimeout(400);
      const todayAfterRecovery = await page.evaluate(() => ({
        hash: location.hash,
        tasks: Array.from(document.querySelectorAll(".tasks-card .task")).map((el) => ({
          title: el.querySelector(".t-title")?.textContent?.trim() || "",
          missingTag: el.querySelector(".tag.warn")?.textContent?.trim() || "",
          go: el.querySelector(".t-go")?.textContent?.trim() || ""
        })),
        banners: Array.from(document.querySelectorAll(".banner")).map((el) => el.textContent?.replace(/\s+/g, " ").trim() || "")
      }));
      await saveShot(page, "s3a-web-today-after-recovery");

      // Strict check:
      // 1) In Web mode, packs live on server so clicking Retry should recognize server packs as already available (primary="继续", NO "下载...并继续" / "网页版不需要下载题包" error!)
      // 2) Copy should not mislead Web users to nonexistent "「题包」页下载"
      const hadDownloadErrorToast = [...guards.toastsSeen, ...toastAfterClick].some((t) =>
        /网页版不需要下载题包|无法开始/.test(t)
      );
      const cleanWebRetry =
        welcomeHash.startsWith("#/welcome") &&
        beforeRetryUi.hasRetryBtn &&
        !afterRetryUi.stillEmpty &&
        !afterRetryUi.primaryBtnText.includes("下载") &&
        !hadDownloadErrorToast &&
        todayAfterRecovery.tasks.some((t) => /Timber Observatory|合成木构观测站/.test(t.title) && !t.missingTag);

      recordCheck("S3a/web-empty-pack-welcome-retry-clean", cleanWebRetry, {
        afterRegHash,
        welcomeHash,
        beforeRetryUi,
        afterRetryUi,
        toastAfterClick,
        toastsSeen: guards.toastsSeen,
        hadDownloadErrorToast,
        todayAfterRecovery,
        downstreamTaskAvailable: todayAfterRecovery.tasks.some((t) => /Timber Observatory|合成木构观测站/.test(t.title)),
        note: cleanWebRetry
          ? "Web PackStep recovered cleanly via UI retry"
          : "WelcomeView.loadBank() did not refresh lib.packs on Retry; Web PackStep misclassifies newly available server packs as un-installed ('下载入门版并继续') and triggers error toast '网页版不需要下载题包'"
      });
    } catch (err) {
      recordCheck("S3a/web-empty-pack-welcome-retry-clean", false, { error: String(err?.stack || err) });
    } finally {
      await ctx.close();
      if (recoveredApi) await recoveredApi.close();
      await emptyProxy.close();
    }
  }

  // ==========================================================================
  // S3b: Web Library Load Failure (503) → Backend Recovers → Can User Retry in UI?
  // ==========================================================================
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    try {
      const page = await ctx.newPage();
      const guards = await attachGuards(page, proxy.origin);
      // Register first, then open a fresh tab directly to #/library while initial library load returns 503
      await registerAndOnboardWeb(page, proxy.origin, SYNTH_ACCOUNTS.recoveryLib, {
        label: "S3b-lib-fail",
        shotsPrefix: null,
        layoutLog: null
      });
      await page.close();

      // Inject 503 on /local/packs, /practice/v1/albums, and /v1/web/boot BEFORE the fresh tab boots #/library
      activeFault = ({ path, res }) => {
        if (path.endsWith("/practice/v1/albums") || path.endsWith("/local/packs") || path.endsWith("/v1/web/boot")) {
          res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ code: "503", msg: "题库服务暂时不可用（合成故障注入）" }));
          return { handled: true, status: 503 };
        }
        return null;
      };

      const libPage = await ctx.newPage();
      const libGuards = await attachGuards(libPage, proxy.origin);
      await libPage.goto(`${proxy.origin}/web/#/library`, { waitUntil: "domcontentloaded" });
      await libPage.waitForFunction(() => location.hash.startsWith("#/library"), { timeout: 15000 });
      await libPage.waitForTimeout(2400); // wait past webRequest's 2 automatic retries

      const failedLibraryUi = await libPage.evaluate(() => {
        const text = document.querySelector(".lib")?.textContent?.replace(/\s+/g, " ").trim() || "";
        const skelCount = document.querySelectorAll(".lib .skel").length;
        const retryBtns = Array.from(document.querySelectorAll(".lib button")).filter((b) =>
          /重试|刷新/.test(b.textContent || "")
        );
        const unitCount = document.querySelectorAll(".lib .unit:not(:has(.skel))").length;
        return {
          hash: location.hash,
          skelCount,
          unitCount,
          hasErrorText: /失败|不可用|连不上|出错/.test(text),
          hasRetryButton: retryBtns.length > 0,
          visibleTextSnippet: text.slice(0, 240)
        };
      });
      await saveShot(libPage, "s3b-web-library-load-fail");

      // Backend recovers now!
      activeFault = null;

      let recoveredViaUiRetry = false;
      if (failedLibraryUi.hasRetryButton) {
        await libPage.locator(".lib button", { hasText: /重试|刷新/ }).first().click();
        await libPage.waitForTimeout(800);
        recoveredViaUiRetry = (await libPage.locator(".lib .unit .t b", { hasText: "Timber Observatory" }).count()) > 0;
      }

      // Downstream segmented check: does leaving to /today and coming back to /library recover?
      await libPage.locator(".sidebar .nav a[href='#/today']").click();
      await libPage.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 10000 });
      await libPage.locator(".sidebar .nav a[href='#/library']").click();
      await libPage.waitForFunction(() => location.hash.startsWith("#/library"), { timeout: 10000 });
      await libPage.waitForTimeout(900);
      const downstreamNavRecovered =
        (await libPage.locator(".lib .unit .t b", { hasText: "Timber Observatory" }).count()) > 0;

      const s3bOk = failedLibraryUi.hasErrorText && failedLibraryUi.hasRetryButton && recoveredViaUiRetry;
      recordCheck("S3b/web-library-load-fail-ui-retry", s3bOk, {
        failedLibraryUi,
        recoveredViaUiRetry,
        downstreamNavRecovered,
        pageErrors: [...guards.pageErrors, ...libGuards.pageErrors],
        note: s3bOk
          ? "Library displayed error and recovered via in-page Retry button"
          : "LibraryView ignores lib.error when lib.loaded=false: stays stuck on infinite skeleton placeholders with no error message and no Retry button"
      });
      await libPage.close();
    } catch (err) {
      activeFault = null;
      recordCheck("S3b/web-library-load-fail-ui-retry", false, { error: String(err?.stack || err) });
    } finally {
      activeFault = null;
      await ctx.close();
    }
  }

  // ==========================================================================
  // S3c: Web Exam Load Failure (503) → Backend Recovers → In-Place Retry vs Back & Re-Enter
  // ==========================================================================
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    try {
      const page = await ctx.newPage();
      const guards = await attachGuards(page, proxy.origin);
      await registerAndOnboardWeb(page, proxy.origin, SYNTH_ACCOUNTS.recoveryExam, {
        label: "S3c-exam-fail",
        shotsPrefix: null,
        layoutLog: null
      });

      // Inject 503 on reading exam fetch
      activeFault = ({ path, res }) => {
        if (path.endsWith(`/practice/v1/units/${READING_UNIT_1}/exam`)) {
          res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ code: "503", msg: "题目服务暂时不可用（合成故障注入）" }));
          return { handled: true, status: 503 };
        }
        return null;
      };

      await page.locator(".tasks-card .task").filter({ hasText: /Timber Observatory|合成木构观测站/ }).first().click();
      await page.waitForFunction((uid) => location.hash.startsWith(`#/exam/${uid}`), READING_UNIT_1, { timeout: 15000 });
      await page.locator(".empty").waitFor({ state: "visible", timeout: 15000 });

      const failedExamUi = await page.evaluate(() => {
        const empty = document.querySelector(".empty");
        const buttons = Array.from(empty?.querySelectorAll("button") || []).map((b) => b.textContent?.trim() || "");
        return {
          title: empty?.querySelector("h2, h3, b, .empty-title")?.textContent?.trim() || "",
          text: empty?.textContent?.replace(/\s+/g, " ").trim() || "",
          buttons,
          hasInPlaceRetry: buttons.some((t) => /重试/.test(t))
        };
      });
      await saveShot(page, "s3c-web-exam-load-fail");

      // Backend recovers now!
      activeFault = null;

      // Test in-place retry vs back-and-reenter
      recordCheck("S3c/web-exam-load-fail-inplace-retry", failedExamUi.hasInPlaceRetry, {
        failedExamUi,
        note: failedExamUi.hasInPlaceRetry
          ? "ExamView offers in-place Retry button on load failure"
          : "ExamView EmptyState shows error ('这一篇暂时打不开') with only a Back button ('返回今天'), no in-place Retry button"
      });

      // Downstream recovery: click Back button → re-click reading task on /today → exam opens cleanly!
      await page.locator(".empty button").first().click();
      await page.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 10000 });
      await page.locator(".tasks-card .task").filter({ hasText: /Timber Observatory|合成木构观测站/ }).first().click();
      await page.waitForFunction((uid) => location.hash.startsWith(`#/exam/${uid}`), READING_UNIT_1, { timeout: 15000 });
      await page.locator(".modal button.btn.primary", { hasText: "开始考试" }).waitFor({ state: "visible", timeout: 15000 });
      await page.locator(".modal button.btn.primary", { hasText: "开始考试" }).click();
      await page.locator("input.blank-input[data-q='1']").waitFor({ state: "visible", timeout: 15000 });
      await saveShot(page, "s3c-web-exam-recovered");

      recordCheck("S3c/web-exam-load-fail-back-reenter-recovery", guards.pageErrors.length === 0, {
        recoveredExamLoaded: true,
        pageErrors: guards.pageErrors
      });
    } catch (err) {
      activeFault = null;
      recordCheck("S3c/web-exam-load-fail-back-reenter-recovery", false, { error: String(err?.stack || err) });
    } finally {
      activeFault = null;
      await ctx.close();
    }
  }

  // ==========================================================================
  // S4a: Desktop-UI Real Entry — Blank Guest → /welcome 5-Step Wizard → PackStep Offline → Retry → Download → Practice → Review → Mark Reviewed → Reopen
  // ==========================================================================
  {
    const deskStateDir = join(RUN_ROOT, "desktop-s4a-state");
    const deskServer = await startDesktopCandidateServer({
      candidateDir: CANDIDATE_DIR,
      distDir: desktopDistDir,
      stateDir: deskStateDir,
      packFile: packData.packFile,
      packSize: packData.packSize,
      initialCatalogOffline: true
    });
    activeCleanups.add(() => deskServer.close());

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(makeDesktopPreloadScript(deskServer.origin));
    try {
      const page = await ctx.newPage();
      const guards = await attachGuards(page, deskServer.origin);
      const layoutLog = [];

      // Blank desktop guest visits "/" → decideStart() sees 0 packs & no profile → routes to #/welcome
      await page.goto(`${deskServer.origin}/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => location.hash.startsWith("#/welcome"), { timeout: 15000 });

      // Step 0 Goal → Step 1 Time → Step 2 Login (Skip) → Step 3 PackStep (initially offline)
      await page.locator(".ws-head h1", { hasText: "你的目标是多少分" }).waitFor({ state: "visible", timeout: 15000 });
      await page.locator(".ws-foot button.btn.primary").click();
      await page.locator(".ws-head h1", { hasText: "每天能学多久" }).waitFor({ state: "visible", timeout: 15000 });
      await page.locator(".ws-foot button.btn.primary").click();
      await page.locator(".ws-head h1", { hasText: "登录" }).waitFor({ state: "visible", timeout: 15000 });
      await page.locator(".ws-foot button.ws-skip", { hasText: "先跳过" }).click();
      await page.locator(".ws-head h1", { hasText: "选一个题库档位" }).waitFor({ state: "visible", timeout: 15000 });
      await page.locator(".pk-empty button", { hasText: "重试" }).waitFor({ state: "visible", timeout: 10000 });

      const offlineText = (await page.locator(".pk-empty").textContent())?.replace(/\s+/g, " ").trim() || "";
      await saveShot(page, "s4a-desktop-welcome-pack-offline");

      // Catalog recovers → click "重试"
      deskServer.setCatalogOffline(false);
      await page.locator(".pk-empty button", { hasText: "重试" }).click();
      await page.locator(".ws-foot button.pk-go", { hasText: "下载入门版并继续" }).waitFor({ state: "visible", timeout: 10000 });
      await saveShot(page, "s4a-desktop-welcome-pack-recovered");

      // Click "下载入门版并继续" → real PackStore.import installs pack → Step 4 GenerateStep → #/today
      await page.locator(".ws-foot button.pk-go").click();
      await page.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 25000 });
      await page.locator(".tasks-card").waitFor({ state: "visible", timeout: 15000 });
      await page.waitForTimeout(400);

      const flow = await completeReadingAndReviewFlow(page, `${deskServer.origin}/`, {
        label: "S4a-desktop-ui",
        shotsPrefix: "s4a-desktop",
        layoutLog,
        expectReviewMarkButton: true
      });

      const allExternal = [...guards.externalRequests, ...flow.reopenGuards.externalRequests];
      const allPageErrors = [...guards.pageErrors, ...flow.reopenGuards.pageErrors];
      const okS4a =
        offlineText.includes("连不上题库服务") &&
        deskServer.getInstalledPacks().some((p) => p.packId === PACK_ID) &&
        flow.reviewOk &&
        flow.reviewMarked &&
        flow.reopenOk &&
        allExternal.length === 0 &&
        allPageErrors.length === 0;

      recordCheck("S4a/desktop-welcome-offline-retry-download-and-first-practice", okS4a, {
        offlineText,
        installedPacks: deskServer.getInstalledPacks().map((p) => p.packId),
        flowPath: flow.pathSteps,
        scoreStrip: flow.reviewInitial.scoreStrip,
        reviewMarked: flow.reviewMarked,
        persistedMarkedBadge: flow.persistedReview.markedBadge,
        todayAfterReopen: flow.todayAfterReopen,
        externalRequests: allExternal.length,
        pageErrors: allPageErrors
      });
    } catch (err) {
      recordCheck("S4a/desktop-welcome-offline-retry-download-and-first-practice", false, {
        error: String(err?.stack || err)
      });
    } finally {
      await ctx.close();
      await deskServer.close();
    }
  }

  // ==========================================================================
  // S4b: Desktop-UI Skip Pack in Welcome → Missing Pack on /today → /downloads Offline → Retry → Install → Return /today Auto-Refill
  // ==========================================================================
  {
    const deskStateDir = join(RUN_ROOT, "desktop-s4b-state");
    const deskServer = await startDesktopCandidateServer({
      candidateDir: CANDIDATE_DIR,
      distDir: desktopDistDir,
      stateDir: deskStateDir,
      packFile: packData.packFile,
      packSize: packData.packSize,
      initialCatalogOffline: true
    });
    activeCleanups.add(() => deskServer.close());

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(makeDesktopPreloadScript(deskServer.origin));
    try {
      const page = await ctx.newPage();
      const guards = await attachGuards(page, deskServer.origin);

      await page.goto(`${deskServer.origin}/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => location.hash.startsWith("#/welcome"), { timeout: 15000 });
      await page.locator(".ws-foot button.btn.primary").click(); // Goal
      await page.locator(".ws-head h1", { hasText: "每天能学多久" }).waitFor({ state: "visible", timeout: 10000 });
      await page.locator(".ws-foot button.btn.primary").click(); // Time
      await page.locator(".ws-head h1", { hasText: "登录" }).waitFor({ state: "visible", timeout: 10000 });
      await page.locator(".ws-foot button.ws-skip").click(); // Skip login
      await page.locator(".ws-head h1", { hasText: "选一个题库档位" }).waitFor({ state: "visible", timeout: 10000 });
      // Offline with 0 packs → click "继续" to enter without packs
      await page.locator(".ws-foot button.pk-go").click();
      await page.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 25000 });
      await page.waitForTimeout(500);

      const missingTodayUi = await page.evaluate(() => ({
        text: document.querySelector(".co-inner")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 320) || "",
        hasGoDownloads: Boolean(document.querySelector('a[href="#/downloads"]'))
      }));
      await saveShot(page, "s4b-desktop-today-missing-pack");

      // Click "去装题包" → #/downloads
      await page.locator('a[href="#/downloads"]').first().click();
      await page.waitForFunction(() => location.hash.startsWith("#/downloads"), { timeout: 10000 });
      await page.locator(".empty button", { hasText: "重试" }).waitFor({ state: "visible", timeout: 10000 });
      const dlOfflineText = (await page.locator(".empty").textContent())?.replace(/\s+/g, " ").trim() || "";
      await saveShot(page, "s4b-desktop-downloads-offline");

      // Catalog recovers → click "重试" on /downloads → click download tier button
      deskServer.setCatalogOffline(false);
      await page.locator(".empty button", { hasText: "重试" }).click();
      await page.locator(".dl-tiers button.btn.primary").first().waitFor({ state: "visible", timeout: 10000 });
      await page.locator(".dl-tiers button.btn.primary").first().click();
      await page.waitForTimeout(600);
      await saveShot(page, "s4b-desktop-downloads-installed");

      // Return to /today → verify refill populated real reading task & can open /exam/97001
      await page.locator(".sidebar .nav a[href='#/today']").click();
      await page.waitForFunction(() => location.hash.startsWith("#/today"), { timeout: 10000 });
      await page.waitForTimeout(600);
      // Click refresh if needed? Wait: Sidebar.onProgress calls refillAfterInstall() automatically! Let's observe BEFORE clicking refresh!
      const todayRefilled = await page.evaluate(() => ({
        tasks: Array.from(document.querySelectorAll(".tasks-card .task")).map((el) => ({
          title: el.querySelector(".t-title")?.textContent?.trim() || "",
          go: el.querySelector(".t-go")?.textContent?.trim() || "",
          missing: Boolean(el.querySelector(".tag.warn"))
        })),
        banners: Array.from(document.querySelectorAll(".banner")).map((el) => el.textContent?.replace(/\s+/g, " ").trim() || "")
      }));
      await saveShot(page, "s4b-desktop-today-refilled");

      const canStartRefilled = todayRefilled.tasks.some(
        (t) => /Timber Observatory|合成木构观测站/.test(t.title) && !t.missing && t.go.includes("开始")
      );
      let examOpened = false;
      if (canStartRefilled) {
        await page.locator(".tasks-card .task").filter({ hasText: /Timber Observatory|合成木构观测站/ }).first().click();
        await page.waitForFunction((uid) => location.hash.startsWith(`#/exam/${uid}`), READING_UNIT_1, { timeout: 10000 });
        examOpened = true;
      }

      const okS4b =
        missingTodayUi.hasGoDownloads &&
        dlOfflineText.includes("读不到题包目录") &&
        canStartRefilled &&
        examOpened &&
        guards.externalRequests.length === 0 &&
        guards.pageErrors.length === 0;

      recordCheck("S4b/desktop-skip-pack-downloads-retry-and-today-refill", okS4b, {
        missingTodayUi,
        dlOfflineText,
        todayRefilled,
        canStartRefilled,
        examOpened,
        externalRequests: guards.externalRequests.length,
        pageErrors: guards.pageErrors
      });
    } catch (err) {
      recordCheck("S4b/desktop-skip-pack-downloads-retry-and-today-refill", false, {
        error: String(err?.stack || err)
      });
    } finally {
      await ctx.close();
      await deskServer.close();
    }
  }

  // Write compact JSON evidence
  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.filter((c) => !c.ok).length;
  const report = {
    runId: RUN_ID,
    timestampUtc: new Date().toISOString(),
    chromiumPath,
    summary: { total: checks.length, passed, failed },
    screenshots,
    checks
  };
  const jsonPath = join(EVIDENCE_DIR, "results.json");
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  console.log(`\n[14-first-practice] Summary: ${passed}/${checks.length} passed, ${failed} failed. JSON: ${jsonPath}`);

  await runAllCleanups();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error("[14-first-practice] Fatal error:", err);
  await runAllCleanups();
  process.exit(2);
});
