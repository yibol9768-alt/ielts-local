#!/usr/bin/env node
/**
 * 44-web-build 默认构建模式行为验收套件（不从 shell 传 VITE_WEB）
 *
 * 在独立临时快照副本中直接执行候选默认命令 `npm run build:web` 与 `npm run build`
 * （不覆盖共享 dist/dist-web，不修改任何产品源码或旧测试），并用已有本地无头 Chromium、
 * 临时回环 HTTPS（短寿命自签证书 + SPKI，不修改系统信任）与真实 candidate/webapi/server.mjs
 * 实证以下产物行为断言：
 *
 * - BM1: 默认 `npm run build:web`（无 VITE_WEB 环境变量）的真实 Web UI 行为：
 *        is-web 样式类、window.trainer.web === true、未登录自动跳转手机登录页（WebLogin.vue）、
 *        真实同源 /web/api 接口选择（零 127.0.0.1:28080 请求）、登录后引导流程（#/today 设定目标 -> #/welcome）、
 *        隐藏桌面题包入口与 /downloads -> /library 重定向、以及 /web/sw.js 真实注册激活与非缓存边界。
 * - BM2: 默认 `npm run build`（无 VITE_WEB 环境变量，即使 .env.web 存在）的真实桌面 UI 行为：
 *        相对路径 ./assets/、无 sw.js / manifest.webmanifest / icon.svg、is-web 为 false、
 *        保留 Electron preload 的 window.trainer 本地 apiBase（不覆写为 Web 桥）、不跳转 /login、
 *        保留桌面本地入口（侧栏「题包」与 #/downloads 可访问、请求走本地桌面 API）、
 *        即使在 HTTPS 安全上下文中也不注册任何 Web Service Worker（无 preload 时同样不注入 Web 桥、不注册 SW）。
 * - BM3: 不靠显式环境开关的默认 `npm run build:web` 双版本（A / B）升级中断、离线进入上一版、
 *        保留练习草稿与联网自动恢复（复用 39 只读回环与证书设施，但两个版本均由默认 npm run build:web 直接构建）。
 *
 * 退出码：0=全部通过，1=存在失败项，2=运行环境异常
 */
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import http from "node:http";
import https from "node:https";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createShortLivedLoopbackCert,
  findChromiumExecutable,
  findFreeLoopbackPort,
  startRealCandidateDualServer
} from "../web-upgrade/fixtures.mjs";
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

const TMP_BASE = process.env.TMPDIR || resolve(WORK_ROOT, "t44");
const EVIDENCE_DIR = process.env.BUILD_MODES_EVIDENCE_DIR || "";
const ONLY_FILTER = process.env.BUILD_MODES_ONLY || "";
const KEEP_TMP = process.env.BUILD_MODES_KEEP_TMP === "1";

const HOME_DIR = join(TMP_BASE, "home");
const CACHE_DIR = join(HOME_DIR, ".cache");
const RUN_ROOT = join(TMP_BASE, `build-modes-${Date.now()}-${process.pid}`);

process.env.TMPDIR = TMP_BASE;
process.env.HOME = HOME_DIR;
process.env.XDG_CACHE_HOME = CACHE_DIR;

mkdirSync(TMP_BASE, { recursive: true, mode: 0o700 });
mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });
mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
mkdirSync(RUN_ROOT, { recursive: true, mode: 0o700 });
if (EVIDENCE_DIR) mkdirSync(EVIDENCE_DIR, { recursive: true });

const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");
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
  if (!KEEP_TMP) {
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

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`Timeout waiting for ${label} (${timeoutMs}ms), last=${JSON.stringify(last)}`);
}

function makeCleanEnvWithoutViteWeb() {
  const env = {
    ...process.env,
    TMPDIR: TMP_BASE,
    HOME: HOME_DIR,
    XDG_CACHE_HOME: CACHE_DIR
  };
  delete env.VITE_WEB;
  return env;
}

function copyFrontendSnapshot(srcDir, dstDir) {
  rmSync(dstDir, { recursive: true, force: true });
  mkdirSync(dstDir, { recursive: true, mode: 0o700 });
  const skip = new Set(["node_modules", "dist", "dist-web", "tests"]);
  for (const name of readdirSync(srcDir)) {
    if (skip.has(name)) continue;
    cpSync(join(srcDir, name), join(dstDir, name), { recursive: true });
  }
  symlinkSync(join(srcDir, "node_modules"), join(dstDir, "node_modules"), "dir");
}

function runDefaultNpmBuild(snapDir, scriptName, logName) {
  const env = makeCleanEnvWithoutViteWeb();
  assert(env.VITE_WEB === undefined, "VITE_WEB must be unset before invoking default npm script");
  const res = spawnSync("npm", ["run", scriptName], {
    cwd: snapDir,
    env,
    encoding: "utf8",
    timeout: 180_000
  });
  if (EVIDENCE_DIR && logName) {
    writeFileSync(join(EVIDENCE_DIR, logName), `${res.stdout || ""}\n${res.stderr || ""}`, "utf8");
  }
  return res;
}

function readWebBuildMeta(distWebDir) {
  const topFiles = existsSync(distWebDir) ? readdirSync(distWebDir).sort() : [];
  const swPath = join(distWebDir, "sw.js");
  const htmlPath = join(distWebDir, "index.html");
  assert(existsSync(swPath), `Missing sw.js in ${distWebDir}`);
  assert(existsSync(htmlPath), `Missing index.html in ${distWebDir}`);
  const sw = readFileSync(swPath, "utf8");
  const html = readFileSync(htmlPath, "utf8");
  const version = sw.match(/const VERSION = "([^"]+)"/)?.[1] || null;
  const precacheRaw = sw.match(/const PRECACHE = (\[[^\]]+\])/)?.[1] || "[]";
  const precache = JSON.parse(precacheRaw);
  const entryJs = html.match(/src="(\/web\/assets\/index-[^"]+\.js)"/)?.[1] || null;
  const entryCss = html.match(/href="(\/web\/assets\/index-[^"]+\.css)"/)?.[1] || null;
  const examChunk = precache.find((u) => /\/web\/assets\/ExamView-[^/]+\.js$/.test(u)) || null;
  return {
    dir: distWebDir,
    topFiles,
    version,
    precache,
    entryJs,
    entryCss,
    examChunk,
    hasManifestLink: html.includes('href="/web/manifest.webmanifest"')
  };
}

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

async function startStaticHttpsServer(tls, distDir) {
  const requests = [];
  const server = https.createServer(tls, (req, res) => {
    const urlPath = String(req.url || "/").split("?")[0];
    requests.push({ method: req.method, path: urlPath });
    let rel = urlPath.replace(/^\/+/, "");
    if (!rel) rel = "index.html";
    const full = resolve(distDir, rel);
    if (!full.startsWith(resolve(distDir)) || !existsSync(full)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Not Found");
      return;
    }
    const buf = readFileSync(full);
    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT[extname(full).toLowerCase()] || "application/octet-stream",
      "Content-Length": buf.length,
      "Cache-Control": "no-store"
    });
    res.end(buf);
  });
  const port = await findFreeLoopbackPort();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const closer = () => new Promise((r) => server.close(r));
  activeCleanups.add(closer);
  return {
    port,
    origin: `https://127.0.0.1:${port}`,
    requests,
    close: async () => {
      activeCleanups.delete(closer);
      await closer();
    }
  };
}

async function startMockDesktopLocalApi() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const urlPath = String(req.url || "/").split("?")[0];
    requests.push({ method: req.method, path: urlPath });
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    let data = {};
    if (urlPath === "/api/local/packs") {
      data = {
        packs: [
          {
            packId: "desktop-synth-1",
            name: "合成桌面阅读题包",
            version: "1.0.0",
            enabled: true,
            counts: { units: 1 }
          }
        ]
      };
    } else if (urlPath.startsWith("/api/local/kv/")) {
      data = { value: null };
    } else if (urlPath.includes("/albums")) {
      data = { albums: [] };
    }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ code: "200", msg: "ok", data }));
  });
  const port = await findFreeLoopbackPort();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const closer = () => new Promise((r) => server.close(r));
  activeCleanups.add(closer);
  return {
    port,
    apiBase: `http://127.0.0.1:${port}/api`,
    requests,
    close: async () => {
      activeCleanups.delete(closer);
      await closer();
    }
  };
}

async function launchIsolatedContext(chromium, chromiumPath, tls, name, { mobile = true } = {}) {
  const profileDir = join(RUN_ROOT, `profile-${name}`);
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromiumPath,
    headless: true,
    ignoreHTTPSErrors: true,
    serviceWorkers: "allow",
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    ...(mobile ? { isMobile: true, hasTouch: true } : {}),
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
  return {
    ctx,
    anchor,
    close: async () => {
      activeCleanups.delete(closer);
      await closer();
    }
  };
}

async function closeOriginPages(ctx, anchor) {
  for (const p of ctx.pages()) {
    if (p !== anchor) {
      await p.close().catch(() => null);
    }
  }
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

async function waitForActiveSwVersion(page, expectedVersion, timeoutMs = 15000) {
  return await waitFor(
    async () => {
      const info = await inspectSwAndCaches(page);
      if (info.controller && info.swVersion === expectedVersion) return info;
      return null;
    },
    { timeoutMs, label: `active SW version=${expectedVersion}` }
  );
}

async function triggerSwUpdate(page) {
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration("/web/");
    if (reg) await reg.update().catch(() => null);
  });
}

async function openRealExamAndWaitInput(page, origin, unitId, label = "exam") {
  const pageErrors = [];
  const failedReqs = [];
  const onErr = (e) => pageErrors.push(String(e?.message || e));
  const onResp = (r) => {
    if (r.status() >= 400) failedReqs.push(`${r.status()} ${r.url()}`);
  };
  page.on("pageerror", onErr);
  page.on("response", onResp);
  try {
    await page.goto(`${origin}/web/#/exam/${unitId}`, { waitUntil: "domcontentloaded" });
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
      await inp.waitFor({ state: "visible", timeout: 12000 });
    } catch (err) {
      const diag = await page
        .evaluate(() => ({
          href: location.href,
          buildTag: window.__BUILD_MODE_TAG || "A",
          examTag: window.__BUILD_MODE_EXAM_TAG || "A",
          bodyText: (document.body?.innerText || "").slice(0, 260)
        }))
        .catch(() => ({}));
      throw new Error(
        `${label} exam input wait failed: ${err?.message} | diag=${JSON.stringify(diag)} | pageErrors=${JSON.stringify(pageErrors)} | failedReqs=${JSON.stringify(failedReqs.slice(-6))}`
      );
    }
    return inp;
  } finally {
    page.off("pageerror", onErr);
    page.off("response", onResp);
  }
}

async function runScenario(name, fn) {
  if (ONLY_FILTER && !name.includes(ONLY_FILTER)) return null;
  const startedAt = Date.now();
  try {
    const details = await fn();
    const durationMs = Date.now() - startedAt;
    console.log(`[PASS] ${name} (${durationMs}ms)`);
    return { name, status: "PASS", durationMs, details };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    console.error(`[FAIL] ${name} (${durationMs}ms): ${err?.message || err}`);
    return { name, status: "FAIL", durationMs, error: String(err?.stack || err) };
  }
}

async function main() {
  const chromiumPath = findChromiumExecutable();
  const pw = await import(PLAYWRIGHT_ENTRY);
  const chromium = pw.chromium ?? pw.default?.chromium;
  const tls = createShortLivedLoopbackCert(join(RUN_ROOT, "tls"));

  // Prepare isolated main snapshot and run BOTH default npm scripts WITHOUT VITE_WEB in shell
  const snapMain = join(RUN_ROOT, "snap-main");
  copyFrontendSnapshot(FRONTEND_DIR, snapMain);
  const envWebPath = join(snapMain, ".env.web");
  const envWebContent = existsSync(envWebPath) ? readFileSync(envWebPath, "utf8").trim() : null;

  const webBuildA = runDefaultNpmBuild(snapMain, "build:web", "build-web-A.log");
  assert(webBuildA.status === 0, `Default npm run build:web failed (exit ${webBuildA.status}): ${webBuildA.stderr || webBuildA.stdout}`);
  const metaA = readWebBuildMeta(join(snapMain, "dist-web"));

  const deskBuild = runDefaultNpmBuild(snapMain, "build", "build-desktop.log");
  assert(deskBuild.status === 0, `Default npm run build failed (exit ${deskBuild.status}): ${deskBuild.stderr || deskBuild.stdout}`);
  const distDeskDir = join(snapMain, "dist");
  const deskTopFiles = readdirSync(distDeskDir).sort();
  const deskHtml = readFileSync(join(distDeskDir, "index.html"), "utf8");

  const results = [];

  // -------------------------------------------------------------------------
  // BM1: Default `npm run build:web` -> Mobile login, onboarding, real Web API, SW registration
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("BM1_default_web_build_mobile_login_onboarding_api_and_sw", async () => {
      assert(metaA.topFiles.includes("sw.js"), "dist-web missing sw.js");
      assert(metaA.topFiles.includes("manifest.webmanifest"), "dist-web missing manifest.webmanifest");
      assert(metaA.topFiles.includes("icon.svg"), "dist-web missing icon.svg");
      assert(metaA.hasManifestLink && metaA.entryJs && metaA.entryCss && metaA.version, `Incomplete web build meta: ${JSON.stringify(metaA)}`);

      const packInfo = await buildSyntheticPack(CANDIDATE_DIR, join(RUN_ROOT, "pack-bm1"));
      const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));
      const apiPort = await findFreeStagingPort();
      const apiDataDir = join(RUN_ROOT, "bm1-webapi-state");
      const accountsDir = join(RUN_ROOT, "bm1-webapi-accounts");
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
        env: { ...makeCleanEnvWithoutViteWeb(), BANK_REGISTER_IP_DAY: "50", BANK_REGISTER_DEVICE_DAY: "50" }
      });
      activeCleanups.add(() => api.close());

      await api.accounts.register(
        { phone: ACCOUNT_A.phone, password: ACCOUNT_A.password, deviceId: "dev-bm1-a", deviceName: "BM1 Synthetic Mobile" },
        "127.0.0.0/8"
      );

      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "bm1-web", { mobile: true });
      try {
        const page = await prof.ctx.newPage();
        const outgoingUrls = [];
        page.on("request", (req) => outgoingUrls.push(req.url()));

        // 1. Unauthenticated open of /web/ MUST redirect to #/login (mobile login UI)
        await page.goto(`${srv.origin}/web/`, { waitUntil: "load" });
        await page.waitForSelector('input[name="phone"]', { timeout: 15000 });
        const swInfo = await waitForActiveSwVersion(page, metaA.version, 15000);

        const loginState = await page.evaluate(() => ({
          hash: location.hash,
          hasIsWebClass: document.documentElement.classList.contains("is-web"),
          trainerWeb: Boolean(window.trainer?.web),
          trainerApiBase: window.trainer?.apiBase ?? null,
          hasPhoneInput: Boolean(document.querySelector('input[name="phone"]')),
          hasPasswordInput: Boolean(document.querySelector('input[name="password"]')),
          submitText: document.querySelector('button.wl-go')?.textContent?.trim() || ""
        }));

        assert(loginState.hash.startsWith("#/login"), `Unauthenticated web app did not redirect to #/login: ${loginState.hash}`);
        assert(loginState.hasIsWebClass === true, "Web build missing html.is-web class");
        assert(loginState.trainerWeb === true, "Web build did not install window.trainer.web === true");
        assert(loginState.trainerApiBase === `${srv.origin}/web/api`, `Unexpected web apiBase: ${loginState.trainerApiBase}`);
        assert(loginState.hasPhoneInput && loginState.hasPasswordInput, "Mobile phone login form missing");

        const swScopes = swInfo.regs.map((r) => new URL(r.scope).pathname);
        assert(swScopes.length === 1 && swScopes[0] === "/web/", `Unexpected SW scope: ${JSON.stringify(swScopes)}`);
        assert(swInfo.swVersion === metaA.version, `SW version mismatch: ${swInfo.swVersion} !== ${metaA.version}`);
        assert((swInfo.cacheEntries["ielts-web-shell"] || []).some((k) => k.startsWith("/web/__shell/")), "Missing versioned SW shell cache");
        assert((swInfo.cacheEntries["ielts-web-assets"] || []).length >= metaA.precache.length, "SW precache incomplete");

        // 2. Log in with temporary synthetic account -> real /web/api/v1/auth/login -> mobile onboarding
        await page.fill('input[name="phone"]', ACCOUNT_A.phone);
        await page.fill('input[name="password"]', ACCOUNT_A.password);
        await page.click('button.wl-go[type="submit"]');
        await waitFor(
          async () => {
            const h = await page.evaluate(() => location.hash);
            return h && !h.startsWith("#/login") ? h : null;
          },
          { timeoutMs: 12000, label: "BM1 post-login navigation" }
        );
        await sleep(600);

        const postLoginState = await page.evaluate(() => ({
          hash: location.hash,
          hasSidebarDownloadsLink: Boolean(document.querySelector('a[href="#/downloads"]')),
          bodyText: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 260)
        }));
        assert(postLoginState.hasSidebarDownloadsLink === false, "Web build must hide desktop #/downloads sidebar link");

        // 3. Verify mobile onboarding (/welcome) works over Web API
        const welcomePageErrors = [];
        const onWelcomePageError = (e) => welcomePageErrors.push(String(e?.message || e));
        page.on("pageerror", onWelcomePageError);
        const goalBtn = page.locator("button", { hasText: "设定目标" }).first();
        if (await goalBtn.isVisible().catch(() => false)) {
          await goalBtn.click();
        } else if (!postLoginState.hash.startsWith("#/welcome")) {
          await page.evaluate(() => { location.hash = "#/welcome"; });
        }
        await waitFor(
          async () => {
            const h = await page.evaluate(() => location.hash);
            return h.startsWith("#/welcome") ? h : null;
          },
          { timeoutMs: 10000, label: "BM1 onboarding #/welcome" }
        );
        try {
          await page.waitForSelector(".wl-main", { state: "visible", timeout: 10000 });
        } catch (err) {
          const diag = await page.evaluate(() => ({
            hash: location.hash,
            hasWl: Boolean(document.querySelector(".wl")),
            hasWlMain: Boolean(document.querySelector(".wl-main")),
            bodyText: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300)
          }));
          throw new Error(`Onboarding .wl-main not ready: ${err?.message} | diag=${JSON.stringify(diag)} | pageErrors=${JSON.stringify(welcomePageErrors)}`);
        } finally {
          page.off("pageerror", onWelcomePageError);
        }
        const welcomeState = await page.evaluate(() => ({
          hash: location.hash,
          hasIsWebClass: document.documentElement.classList.contains("is-web"),
          hasGoalNextBtn: Boolean(document.querySelector(".wl-main .ws-foot button.btn.primary")),
          bodyText: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 240)
        }));
        assert(welcomeState.hash.startsWith("#/welcome"), `Failed to open web onboarding: ${welcomeState.hash}`);
        assert(welcomeState.hasGoalNextBtn && welcomeState.bodyText.length > 20, `Onboarding page incomplete: ${JSON.stringify(welcomeState)}`);

        // 4. Verify Web route guard: #/downloads redirects to #/library
        await page.evaluate(() => { location.hash = "#/downloads"; });
        const downloadsRedirectHash = await waitFor(
          async () => {
            const h = await page.evaluate(() => location.hash);
            return h.startsWith("#/library") ? h : null;
          },
          { timeoutMs: 8000, label: "BM1 /downloads -> /library redirect" }
        );

        // 5. Verify real Web API endpoints used & ZERO requests to desktop 127.0.0.1:28080 & ZERO API/media in SW caches
        const hits28080 = outgoingUrls.filter((u) => u.includes("127.0.0.1:28080"));
        const webApiPaths = srv.requests
          .filter((r) => r.path.startsWith("/web/api/"))
          .map((r) => `${r.method} ${r.path} (${r.status})`);
        const swAfter = await inspectSwAndCaches(page);
        const cachedForbidden = [
          ...(swAfter.cacheEntries["ielts-web-shell"] || []),
          ...(swAfter.cacheEntries["ielts-web-assets"] || [])
        ].filter((u) => u.startsWith("/web/api/") || u.startsWith("/v1/media/"));

        assert(hits28080.length === 0, `Web build unexpectedly called desktop 127.0.0.1:28080: ${JSON.stringify(hits28080)}`);
        assert(webApiPaths.some((x) => x.includes("POST /web/api/v1/auth/login (200)")), `Missing real web login API hit: ${JSON.stringify(webApiPaths)}`);
        assert(webApiPaths.some((x) => x.includes("/web/api/v1/auth/me")), `Missing real web auth/me API hit: ${JSON.stringify(webApiPaths)}`);
        assert(cachedForbidden.length === 0, `SW cached forbidden API/media URLs: ${JSON.stringify(cachedForbidden)}`);

        return {
          envWebContent,
          buildVersion: metaA.version,
          precacheCount: metaA.precache.length,
          loginRedirectHash: loginState.hash,
          hasIsWebClass: loginState.hasIsWebClass,
          trainerWeb: loginState.trainerWeb,
          trainerApiBase: loginState.trainerApiBase,
          swScope: swScopes[0],
          swVersion: swInfo.swVersion,
          postLoginHash: postLoginState.hash,
          onboardingHash: welcomeState.hash,
          downloadsRedirectHash,
          desktop28080HitCount: hits28080.length,
          webApiHitCount: webApiPaths.length,
          sampleWebApiHits: webApiPaths.slice(0, 8),
          forbiddenSwCachedCount: cachedForbidden.length
        };
      } finally {
        await prof.close();
        await srv.close();
        await api.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // BM2: Default `npm run build` -> Desktop local entry preserved, no Web SW
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("BM2_default_desktop_build_preserves_local_entry_and_no_web_sw", async () => {
      assert(deskTopFiles.includes("index.html") && deskTopFiles.includes("assets"), `Unexpected desktop dist files: ${JSON.stringify(deskTopFiles)}`);
      assert(!deskTopFiles.includes("sw.js"), `Desktop build must NOT emit sw.js: ${JSON.stringify(deskTopFiles)}`);
      assert(!deskTopFiles.includes("manifest.webmanifest"), `Desktop build must NOT emit manifest.webmanifest: ${JSON.stringify(deskTopFiles)}`);
      assert(!deskTopFiles.includes("icon.svg"), `Desktop build must NOT emit icon.svg: ${JSON.stringify(deskTopFiles)}`);
      assert(deskHtml.includes('src="./assets/'), "Desktop index.html must use relative ./assets/ paths");
      assert(!deskHtml.includes("/web/manifest.webmanifest"), "Desktop index.html must NOT include Web PWA manifest");

      const deskApi = await startMockDesktopLocalApi();
      const deskSrv = await startStaticHttpsServer(tls, distDeskDir);
      const profWithPreload = await launchIsolatedContext(chromium, chromiumPath, tls, "bm2-desk-preload", { mobile: false });
      const profNoPreload = await launchIsolatedContext(chromium, chromiumPath, tls, "bm2-desk-bare", { mobile: false });

      try {
        // Sub-check A: Desktop build with Electron-like window.trainer preload over HTTPS
        const p1 = await profWithPreload.ctx.newPage();
        const p1Urls = [];
        p1.on("request", (req) => p1Urls.push(req.url()));
        await p1.addInitScript((localApiBase) => {
          window.trainer = {
            apiBase: localApiBase,
            info: async () => ({ version: "0.3.3", uiVersion: "0.3.3", platform: "linux", fakeMac: false, electron: "35.0.0", userData: "/tmp/synth" }),
            setTheme: async () => ({ dark: false }),
            setOverlayColor: async () => null,
            pickPackFile: async () => null,
            onMenu: () => () => {},
            account: {
              state: async () => ({ signedIn: false, status: "guest", user: null, quota: null, legacy: { has: false, bound: false, retired: false, until: null, active: null, prompt: false } }),
              onChange: () => () => {}
            },
            bank: {
              getConfig: async () => ({ sourceUrl: "", hasAccessCode: false }),
              catalog: async () => ({ ok: true, packs: [], bundles: [], jobs: [] }),
              jobs: async () => [],
              onProgress: () => () => {},
              bundleStatus: async () => ({ ok: true, bundles: [] }),
              onBundleProgress: () => () => {}
            },
            coach: {
              getProfile: async () => null,
              getPlan: async () => null,
              getToday: async () => ({ date: "2026-12-12", tasks: [], pace: { expectedPct: 0, actualPct: 0, status: "on_track", deltaDays: 0 }, streak: 0, message: null, stale: false })
            },
            speaking: {
              topics: async () => [],
              requestMicrophoneAccess: async () => ({ granted: false, status: "denied", openSettings: false }),
              openMicrophoneSettings: async () => null
            }
          };
        }, deskApi.apiBase);

        await p1.goto(`${deskSrv.origin}/`, { waitUntil: "load" });
        await sleep(1200);

        const deskState = await p1.evaluate(async () => {
          const sw = navigator.serviceWorker;
          const regs = sw ? await sw.getRegistrations() : [];
          return {
            hash: location.hash,
            hasIsWebClass: document.documentElement.classList.contains("is-web"),
            trainerWeb: Boolean(window.trainer?.web),
            trainerApiBase: window.trainer?.apiBase ?? null,
            hasPhoneInput: Boolean(document.querySelector('input[name="phone"]')),
            hasSidebarDownloadsLink: Boolean(document.querySelector('a[href="#/downloads"]')),
            swRegCount: regs.length,
            swController: sw?.controller?.scriptURL ?? null
          };
        });

        await p1.evaluate(() => { location.hash = "#/downloads"; });
        await sleep(600);
        const downloadsHash = await p1.evaluate(() => location.hash);

        assert(deskState.hasIsWebClass === false, "Desktop build must NOT set html.is-web");
        assert(deskState.trainerWeb === false, "Desktop build must NOT overwrite preload with web trainer");
        assert(deskState.trainerApiBase === deskApi.apiBase, `Desktop preload apiBase altered: ${deskState.trainerApiBase}`);
        assert(!deskState.hash.startsWith("#/login") && !deskState.hasPhoneInput, `Desktop guest unexpectedly forced to /login: ${deskState.hash}`);
        assert(deskState.hasSidebarDownloadsLink === true, "Desktop build lost local Sidebar #/downloads entry");
        assert(downloadsHash === "#/downloads", `Desktop #/downloads redirected unexpectedly to ${downloadsHash}`);
        assert(deskState.swRegCount === 0 && deskState.swController === null, `Desktop build registered SW: ${JSON.stringify(deskState)}`);

        const localHits = deskApi.requests.map((r) => `${r.method} ${r.path}`);
        const webApiHits = p1Urls.filter((u) => u.includes("/web/api/"));
        const swReqs = deskSrv.requests.filter((r) => r.path.includes("sw.js"));

        assert(localHits.some((h) => h.includes("/api/local/packs")), `Desktop build did not call local /api/local/packs: ${JSON.stringify(localHits)}`);
        assert(webApiHits.length === 0, `Desktop build unexpectedly called /web/api/: ${JSON.stringify(webApiHits)}`);
        assert(swReqs.length === 0, `Desktop build unexpectedly requested sw.js: ${JSON.stringify(swReqs)}`);

        // Sub-check B: Desktop build without preload over HTTPS -> still does NOT inject web trainer or register SW
        const p2 = await profNoPreload.ctx.newPage();
        await p2.goto(`${deskSrv.origin}/`, { waitUntil: "load" });
        await sleep(1000);
        const bareState = await p2.evaluate(async () => {
          const sw = navigator.serviceWorker;
          const regs = sw ? await sw.getRegistrations() : [];
          return {
            hash: location.hash,
            hasIsWebClass: document.documentElement.classList.contains("is-web"),
            hasWindowTrainer: typeof window.trainer !== "undefined",
            swRegCount: regs.length
          };
        });
        assert(bareState.hasIsWebClass === false, "Bare desktop build set html.is-web");
        assert(bareState.hasWindowTrainer === false, "Bare desktop build injected window.trainer");
        assert(!bareState.hash.startsWith("#/login"), `Bare desktop build forced /login: ${bareState.hash}`);
        assert(bareState.swRegCount === 0, `Bare desktop build registered SW: ${bareState.swRegCount}`);

        return {
          distTopFiles: deskTopFiles,
          preloadInitialHash: deskState.hash,
          preloadDownloadsHash: downloadsHash,
          hasSidebarDownloadsLink: deskState.hasSidebarDownloadsLink,
          trainerApiBasePreserved: deskState.trainerApiBase === deskApi.apiBase,
          localApiHitCount: localHits.length,
          sampleLocalApiHits: localHits.slice(0, 6),
          webApiHitCount: webApiHits.length,
          swRegCountWithPreload: deskState.swRegCount,
          swRegCountWithoutPreload: bareState.swRegCount,
          swRequestCount: swReqs.length
        };
      } finally {
        await profWithPreload.close();
        await profNoPreload.close();
        await deskSrv.close();
        await deskApi.close();
      }
    })
  );

  // -------------------------------------------------------------------------
  // BM3: Default `npm run build:web` (no explicit VITE_WEB) dual versions A -> B:
  //      upgrade interruption (503) -> full offline fallback to Build A + draft preserved -> online recovery to Build B
  // -------------------------------------------------------------------------
  results.push(
    await runScenario("BM3_default_web_build_upgrade_interruption_offline_fallback_and_recovery", async () => {
      // Build B in a second isolated snapshot inside TMPDIR using exact default `npm run build:web` (VITE_WEB unset)
      const snapBuildB = join(RUN_ROOT, "snap-build-b");
      copyFrontendSnapshot(FRONTEND_DIR, snapBuildB);

      // Inject benign runtime version markers ONLY inside the isolated temporary snapshot so Vite produces
      // a genuinely distinct default-command Build B (distinct content hashes, CSP sha256, and sw.js VERSION).
      const mainTsPath = join(snapBuildB, "src/main.ts");
      writeFileSync(
        mainTsPath,
        readFileSync(mainTsPath, "utf8") + '\n(window as any).__BUILD_MODE_TAG = "B";\n',
        "utf8"
      );
      const examVuePath = join(snapBuildB, "src/views/ExamView.vue");
      const examVueSrc = readFileSync(examVuePath, "utf8");
      assert(examVueSrc.includes("</script>"), "Isolated ExamView.vue missing </script>");
      writeFileSync(
        examVuePath,
        examVueSrc.replace("</script>", '(window as any).__BUILD_MODE_EXAM_TAG = "B";\n</script>'),
        "utf8"
      );

      const webBuildB = runDefaultNpmBuild(snapBuildB, "build:web", "build-web-B.log");
      assert(webBuildB.status === 0, `Default npm run build:web (Build B) failed (exit ${webBuildB.status}): ${webBuildB.stderr || webBuildB.stdout}`);
      const metaB = readWebBuildMeta(join(snapBuildB, "dist-web"));

      assert(metaB.version && metaB.version !== metaA.version, `Expected distinct SW versions: A=${metaA.version}, B=${metaB.version}`);
      assert(metaB.entryJs && metaB.entryJs !== metaA.entryJs, `Expected distinct entry JS: A=${metaA.entryJs}, B=${metaB.entryJs}`);
      assert(metaB.examChunk && metaB.examChunk !== metaA.examChunk, `Expected distinct ExamView chunk: A=${metaA.examChunk}, B=${metaB.examChunk}`);

      // Boot real candidate/webapi/server.mjs + loopback HTTPS proxy
      const packInfo = await buildSyntheticPack(CANDIDATE_DIR, join(RUN_ROOT, "pack-bm3"));
      const { startWebApi } = await import(resolve(CANDIDATE_DIR, "webapi/server.mjs"));
      const apiPort = await findFreeStagingPort();
      const apiDataDir = join(RUN_ROOT, "bm3-webapi-state");
      const accountsDir = join(RUN_ROOT, "bm3-webapi-accounts");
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
        env: { ...makeCleanEnvWithoutViteWeb(), BANK_REGISTER_IP_DAY: "50", BANK_REGISTER_DEVICE_DAY: "50" }
      });
      activeCleanups.add(() => api.close());

      await api.accounts.register(
        { phone: ACCOUNT_A.phone, password: ACCOUNT_A.password, deviceId: "dev-bm3-a", deviceName: "BM3 Synthetic Mobile" },
        "127.0.0.0/8"
      );

      const prof = await launchIsolatedContext(chromium, chromiumPath, tls, "bm3-upgrade", { mobile: true });
      try {
        // 1. Open Build A -> auto-redirect to #/login -> login -> SW A active
        const tab1 = await prof.ctx.newPage();
        await tab1.goto(`${srv.origin}/web/`, { waitUntil: "domcontentloaded" });
        await tab1.waitForSelector('input[name="phone"]', { timeout: 15000 });
        await tab1.fill('input[name="phone"]', ACCOUNT_A.phone);
        await tab1.fill('input[name="password"]', ACCOUNT_A.password);
        await tab1.click('button.wl-go[type="submit"]');
        await waitFor(
          async () => {
            const h = await tab1.evaluate(() => location.hash);
            return h && !h.startsWith("#/login");
          },
          { timeoutMs: 12000, label: "BM3 login redirect" }
        );
        await waitForActiveSwVersion(tab1, metaA.version, 15000);
        await sleep(400);

        // 2. Open ExamView on Build A and save practice draft
        const tab1Input = await openRealExamAndWaitInput(tab1, srv.origin, READING_UNIT_ID, "BM3-tab1-buildA");
        await tab1Input.fill("bm3-draft-v1");
        await sleep(600);
        await tab1.evaluate(() => { window.__bm3Tab1Alive = "alive"; });

        // 3. Switch server to default-built Build B with entry JS returning 503 (interrupted upgrade)
        srv.setActiveDir(metaB.dir);
        srv.setFaults(({ path }) => (path === metaB.entryJs ? { status: 503, body: "503 build B entry js" } : null));
        await triggerSwUpdate(tab1);
        await sleep(700);

        // Intermediate tab visit during 503 must NOT poison Build A shell cache
        const tabProbe = await prof.ctx.newPage();
        await tabProbe.goto(`${srv.origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "domcontentloaded" }).catch(() => null);
        await sleep(600);
        await tabProbe.close();

        // Tab 1 continues editing without reload
        await tab1Input.fill("bm3-draft-v2");
        await sleep(700);
        const tab1StillAlive = await tab1.evaluate(() => window.__bm3Tab1Alive === "alive");
        assert(tab1StillAlive, "Tab 1 unexpectedly reloaded during interrupted Build B upgrade");

        // 4. Online reopen during 503 enters Build A with updated draft
        const tabDuring503 = await prof.ctx.newPage();
        const tabDuring503Input = await openRealExamAndWaitInput(tabDuring503, srv.origin, READING_UNIT_ID, "BM3-during-503");
        const during503Val = await tabDuring503Input.inputValue();
        const during503Tag = await tabDuring503.evaluate(() => window.__BUILD_MODE_TAG || "A");
        const swDuring503 = await inspectSwAndCaches(tabDuring503);
        await tabDuring503.close();

        assert(during503Tag === "A", `Expected Build A during 503, got ${during503Tag}`);
        assert(during503Val === "bm3-draft-v2", `Draft mismatch during 503: ${during503Val}`);
        assert(swDuring503.swVersion === metaA.version, `SW drifted during 503: ${swDuring503.swVersion}`);

        // 5. Cut network completely & close all /web/ tabs -> MUST still open previous version (Build A) offline & preserve draft!
        srv.setOffline(true);
        await prof.ctx.setOffline(true);
        await closeOriginPages(prof.ctx, prof.anchor);

        const tabOfflineA = await prof.ctx.newPage();
        await tabOfflineA.goto(`${srv.origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "load" });
        await waitFor(
          async () => {
            return await tabOfflineA.evaluate(() => {
              const mounted = (document.querySelector("#app")?.innerHTML.length || 0) > 40;
              return mounted && document.documentElement.classList.contains("is-web") ? true : null;
            });
          },
          { timeoutMs: 12000, label: "BM3 offline reopen Build A mounted" }
        );
        const offlineAState = await tabOfflineA.evaluate(() => {
          const rawDraft = localStorage.getItem("trainer.exam.v1:91001") || "";
          return {
            hash: location.hash,
            buildTag: window.__BUILD_MODE_TAG || "A",
            examChunkTag: window.__BUILD_MODE_EXAM_TAG || "A",
            hasIsWebClass: document.documentElement.classList.contains("is-web"),
            trainerWeb: Boolean(window.trainer?.web),
            appMounted: (document.querySelector("#app")?.innerHTML.length || 0) > 40,
            hasDraftV2: rawDraft.includes("bm3-draft-v2")
          };
        });
        const swOfflineA = await inspectSwAndCaches(tabOfflineA);

        assert(offlineAState.buildTag === "A" && offlineAState.examChunkTag === "A", `Offline fallback did not stay on Build A: ${JSON.stringify(offlineAState)}`);
        assert(offlineAState.hasIsWebClass && offlineAState.trainerWeb && offlineAState.appMounted, `Offline Build A did not mount properly: ${JSON.stringify(offlineAState)}`);
        assert(!offlineAState.hash.startsWith("#/login"), `Offline fallback wrongly kicked signed-in user to #/login: ${offlineAState.hash}`);
        assert(offlineAState.hasDraftV2, "Offline fallback lost practice draft bm3-draft-v2");
        assert(swOfflineA.swVersion === metaA.version, `Offline SW version unexpected: ${swOfflineA.swVersion}`);

        // 6. Restore network & clear 503 -> online event recovers to Build B automatically!
        srv.setFaults(null);
        srv.setOffline(false);
        await prof.ctx.setOffline(false);
        await tabOfflineA.evaluate(() => window.dispatchEvent(new Event("online")));
        const swRecoveredB = await waitForActiveSwVersion(tabOfflineA, metaB.version, 15000);

        // Reopen online -> MUST boot default-built Build B with draft preserved in ExamView input
        const tabOnlineB = await prof.ctx.newPage();
        const tabOnlineBInput = await openRealExamAndWaitInput(tabOnlineB, srv.origin, READING_UNIT_ID, "BM3-recovered-online-B");
        const onlineBVal = await tabOnlineBInput.inputValue();
        const onlineBTags = await tabOnlineB.evaluate(() => ({
          buildTag: window.__BUILD_MODE_TAG || "A",
          examChunkTag: window.__BUILD_MODE_EXAM_TAG || "A",
          hasIsWebClass: document.documentElement.classList.contains("is-web"),
          trainerWeb: Boolean(window.trainer?.web)
        }));

        // Final offline check on Build B -> Build B works offline too, zero leaked API/media in SW caches
        srv.setOffline(true);
        await prof.ctx.setOffline(true);
        await closeOriginPages(prof.ctx, prof.anchor);

        const tabOfflineB = await prof.ctx.newPage();
        await tabOfflineB.goto(`${srv.origin}/web/#/exam/${READING_UNIT_ID}`, { waitUntil: "load" });
        await tabOfflineB.waitForFunction(
          () => window.__BUILD_MODE_TAG === "B" && window.__BUILD_MODE_EXAM_TAG === "B",
          undefined,
          { timeout: 12000 }
        );
        const offlineBState = await tabOfflineB.evaluate(() => {
          const rawDraft = localStorage.getItem("trainer.exam.v1:91001") || "";
          return {
            buildTag: window.__BUILD_MODE_TAG || "A",
            examChunkTag: window.__BUILD_MODE_EXAM_TAG || "A",
            appMounted: (document.querySelector("#app")?.innerHTML.length || 0) > 40,
            hasDraftV2: rawDraft.includes("bm3-draft-v2")
          };
        });
        const swFinal = await inspectSwAndCaches(tabOfflineB);
        const leakedApiMedia = [
          ...(swFinal.cacheEntries["ielts-web-shell"] || []),
          ...(swFinal.cacheEntries["ielts-web-assets"] || [])
        ].filter((u) => u.startsWith("/web/api/") || u.startsWith("/v1/media/"));

        assert(swRecoveredB.swVersion === metaB.version, `Did not recover to Build B SW: ${swRecoveredB.swVersion}`);
        assert(onlineBTags.buildTag === "B" && onlineBTags.examChunkTag === "B", `Online reopen did not boot Build B: ${JSON.stringify(onlineBTags)}`);
        assert(onlineBVal === "bm3-draft-v2", `Build B lost practice draft: ${onlineBVal}`);
        assert(offlineBState.buildTag === "B" && offlineBState.examChunkTag === "B" && offlineBState.appMounted && offlineBState.hasDraftV2, `Build B offline reopen failed: ${JSON.stringify(offlineBState)}`);
        assert(leakedApiMedia.length === 0, `SW cached API/media: ${JSON.stringify(leakedApiMedia)}`);

        return {
          buildAVersion: metaA.version,
          buildBVersion: metaB.version,
          precacheCountA: metaA.precache.length,
          precacheCountB: metaB.precache.length,
          tab1PreservedDuring503: tab1StillAlive,
          reopenDuring503Build: during503Tag,
          reopenDuring503Draft: during503Val,
          offlineFallbackBuild: offlineAState.buildTag,
          offlineFallbackSwVersion: swOfflineA.swVersion,
          offlineFallbackDraftPreserved: offlineAState.hasDraftV2,
          recoveredSwVersion: swRecoveredB.swVersion,
          recoveredOnlineBuild: onlineBTags.buildTag,
          recoveredOnlineExamChunk: onlineBTags.examChunkTag,
          recoveredOnlineDraft: onlineBVal,
          recoveredOfflineBuildB: offlineBState.buildTag,
          recoveredOfflineDraftPreserved: offlineBState.hasDraftV2,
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
    viteWebEnvInjected: false,
    envWebContent,
    passed,
    failed,
    total: executed.length,
    results: executed
  };

  if (EVIDENCE_DIR) {
    writeFileSync(join(EVIDENCE_DIR, "results.json"), JSON.stringify(summary, null, 2), "utf8");
  }
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nSummary: ${passed}/${executed.length} PASS, ${failed} FAIL`);

  await cleanupAll();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error("Fatal error:", err);
  await cleanupAll();
  process.exit(2);
});
