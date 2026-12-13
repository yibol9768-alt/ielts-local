/**
 * 39-web-upgrade 合成双版本与真实候选构建夹具（纯本地回环，隔离 profile，短寿命自签测试证书）
 *
 * - 不修改构建配置、依赖、鉴权、同步或既有测试
 * - 自签证书仅存在本轮临时目录，寿命 1 天，绝不加入系统信任库；Chromium 仅通过 SPKI 哈希放行该临时证书
 * - 支持两种验证模式：
 *   1) 合成双/三版本真实 Service Worker + 真实编译后的 src/web/fresh.ts + 真实无头 Chromium
 *   2) 真实候选 vite build --mode web 双版本产物（A / B）+ 真实 candidate/webapi/server.mjs
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import https from "node:https";
import net from "node:net";
import { extname, join, resolve } from "node:path";

export function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/home/liuyibo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error("No Chromium executable found for web-upgrade tests.");
}

export async function findFreeLoopbackPort() {
  const probe = net.createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const addr = probe.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  await new Promise((r) => probe.close(r));
  if (!port) throw new Error("Failed to allocate free loopback port.");
  return port;
}

/**
 * 生成寿命 1 天的本机回环自签证书（仅落盘至临时目录，不加入系统信任），并计算 Chromium --ignore-certificate-errors-spki-list 所需 SPKI SHA-256。
 */
export function createShortLivedLoopbackCert(tlsDir) {
  mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
  const keyPath = join(tlsDir, "key.pem");
  const certPath = join(tlsDir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:localhost"
    ],
    { stdio: "pipe" }
  );
  const key = readFileSync(keyPath);
  const cert = readFileSync(certPath);
  const x509 = new X509Certificate(cert);
  const spkiDer = x509.publicKey.export({ type: "spki", format: "der" });
  const spkiSha256 = createHash("sha256").update(spkiDer).digest("base64");
  return { key, cert, spkiSha256 };
}

/**
 * 与 vite.config.ts webShell 插件完全一致的 SW 模板替换逻辑。
 */
export function compileSwFromTemplate(swSourcePath, { version, precache }) {
  const raw = readFileSync(swSourcePath, "utf8");
  return raw
    .replace('"__VERSION__"', JSON.stringify(version))
    .replace("__PRECACHE__", JSON.stringify(precache));
}

/**
 * 使用前端自带 esbuild 编译真实的 src/web/fresh.ts（将 IS_WEB 设为 true，仅桩掉非 SW 依赖），
 * 使合成双版本回归直接执行真实候选 fresh.ts 逻辑。
 */
export async function compileRealFreshJs(frontendDir, freshSourcePath) {
  const esbuildMod = await import(resolve(frontendDir, "node_modules/esbuild/lib/main.js"));
  const esbuild = esbuildMod.default ?? esbuildMod;
  const res = await esbuild.build({
    entryPoints: [freshSourcePath],
    bundle: true,
    format: "esm",
    write: false,
    platform: "browser",
    target: ["chrome100", "safari15"],
    plugins: [
      {
        name: "stub-non-sw-deps",
        setup(build) {
          build.onResolve({ filter: /^\.\/session$/ }, () => ({ path: "virtual:session", namespace: "virt" }));
          build.onResolve({ filter: /^\.\/web\.css$/ }, () => ({ path: "virtual:webcss", namespace: "virt" }));
          build.onResolve({ filter: /^\.\.\/lib\/(coach|library|speaking)$/ }, (args) => ({
            path: `virtual:${args.path}`,
            namespace: "virt"
          }));
          build.onLoad({ filter: /.*/, namespace: "virt" }, (args) => {
            if (args.path === "virtual:session") return { contents: "export const IS_WEB = true;", loader: "js" };
            if (args.path === "virtual:webcss") return { contents: "", loader: "js" };
            return {
              contents: "export async function loadCoach(){} export async function loadLibrary(){} export async function loadSpeaking(){}",
              loader: "js"
            };
          });
        }
      }
    ]
  });
  return res.outputFiles[0].text;
}

const TAG_COLORS = {
  A: "rgb(12, 110, 253)",
  B: "rgb(25, 135, 84)",
  C: "rgb(111, 66, 193)",
  LA: "rgb(214, 51, 132)"
};

/**
 * 构造单个合成移动网页发布版（含真实 sw.js 模板、真实 fresh.ts 编译代码、入口 JS/CSS、双懒加载分块与共享分块）。
 */
export function buildSyntheticRelease({ tag, swSourcePath, freshJs, sharedChunkName = "shared-vendor-v1.js" }) {
  const entryJsName = `index-${tag}.js`;
  const entryCssName = `index-${tag}.css`;
  const lazyExamName = `ExamView-${tag}.js`;
  const lazyReviewName = `ReviewView-${tag}.js`;
  const accentColor = TAG_COLORS[tag] || "rgb(201, 100, 66)";

  const assetFiles = [
    `assets/${entryJsName}`,
    `assets/${entryCssName}`,
    `assets/${lazyExamName}`,
    `assets/${lazyReviewName}`,
    `assets/${sharedChunkName}`
  ].sort();

  const precache = assetFiles.map((f) => "/web/" + f);
  const version = createHash("sha256").update(`${tag}\n${assetFiles.join("\n")}`).digest("hex").slice(0, 16);

  const sharedCode = `export const SHARED_MAGIC = "ielts-shared-v1";\n`;

  const lazyExamCode = `
export function mountExam(root, { tag, draftKey }) {
  window.__loadedLazyExam = tag;
  const readDraft = () => {
    try { return JSON.parse(localStorage.getItem(draftKey) || "null"); } catch { return null; }
  };
  const draft = readDraft() || { answers: { "1": "" }, savedAt: Date.now() };
  root.innerHTML = \`
    <section id="exam-view" data-exam-version="\${tag}">
      <h2>Practice Exam (\${tag})</h2>
      <input id="draft-input" type="text" value="" />
      <span id="draft-saved-at"></span>
    </section>
  \`;
  const input = root.querySelector("#draft-input");
  const savedEl = root.querySelector("#draft-saved-at");
  input.value = draft.answers?.["1"] || "";
  savedEl.textContent = String(draft.savedAt || "");
  input.addEventListener("input", () => {
    const next = {
      unitId: "91001",
      answers: { "1": input.value },
      savedAt: Date.now(),
      owner: localStorage.getItem("trainer.web.uid") || "acct:1"
    };
    localStorage.setItem(draftKey, JSON.stringify(next));
    savedEl.textContent = String(next.savedAt);
  });
}
`;

  const lazyReviewCode = `
export function mountReview(root, { tag }) {
  window.__loadedLazyReview = tag;
  root.innerHTML = \`<section id="review-view" data-review-version="\${tag}">Review Ready (\${tag})</section>\`;
}
`;

  const entryCss = `
:root { --app-version-tag: "${tag}"; }
body {
  margin: 0;
  font-family: sans-serif;
  background-color: rgb(245, 244, 237);
  border-top: 6px solid ${accentColor};
}
#app-shell { padding: 16px; }
`;

  const entryJs = `
${freshJs}
import { SHARED_MAGIC } from "/web/assets/${sharedChunkName}";

const TAG = ${JSON.stringify(tag)};
const VERSION = ${JSON.stringify(version)};
const DRAFT_KEY = "trainer.draft.v1.acct:1:91001";

window.__appVersion = TAG;
window.__appBuildHash = VERSION;
window.__sharedMagic = SHARED_MAGIC;
window.__tabSessionId = window.__tabSessionId || ("tab-" + Math.random().toString(36).slice(2) + "-" + Date.now());
window.__loadedLazyExam = null;
window.__loadedLazyReview = null;
window.__lazyError = null;
window.__bootReady = false;

const app = document.getElementById("app");
app.innerHTML = \`
  <main id="app-shell" data-version="\${TAG}" data-hash="\${VERSION}">
    <header id="ver-banner">IELTS Web \${TAG}</header>
    <div id="route-slot"></div>
  </main>
\`;

async function renderRoute() {
  const slot = document.getElementById("route-slot");
  const hash = location.hash || "#/today";
  window.__lazyError = null;
  if (hash.startsWith("#/exam/")) {
    try {
      const mod = await import("/web/assets/${lazyExamName}");
      mod.mountExam(slot, { tag: TAG, draftKey: DRAFT_KEY });
    } catch (err) {
      window.__lazyError = String(err && err.message || err);
      slot.innerHTML = \`<div id="lazy-error">EXAM_CHUNK_FAILED: \${window.__lazyError}</div>\`;
    }
    return;
  }
  if (hash.startsWith("#/review/")) {
    try {
      const mod = await import("/web/assets/${lazyReviewName}");
      mod.mountReview(slot, { tag: TAG });
    } catch (err) {
      window.__lazyError = String(err && err.message || err);
      slot.innerHTML = \`<div id="lazy-error">REVIEW_CHUNK_FAILED: \${window.__lazyError}</div>\`;
    }
    return;
  }
  let draftText = "";
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    draftText = d?.answers?.["1"] || "";
  } catch {}
  slot.innerHTML = \`<section id="home-view" data-home-version="\${TAG}">Home (\${TAG}) draft=\${draftText}</section>\`;
}

window.__openExam = async () => {
  location.hash = "#/exam/91001";
  await renderRoute();
};
window.__openReview = async () => {
  location.hash = "#/review/91001";
  await renderRoute();
};
window.__querySwVersion = async () => {
  const ctrl = navigator.serviceWorker?.controller;
  if (!ctrl) return null;
  return await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 3000);
    const onMsg = (ev) => {
      if (ev.data && typeof ev.data.version === "string") {
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener("message", onMsg);
        resolve(ev.data.version);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    ctrl.postMessage("version");
  });
};

window.addEventListener("hashchange", () => { void renderRoute(); });
await renderRoute();
window.__bootReady = true;
`;

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>雅思训练 ${tag}</title>
  <script>
    window.__ieltsBoot = { page: "today", t0: Date.now() };
    var ROUTES = {"today":["assets/${lazyExamName}","assets/${lazyReviewName}"]};
  </script>
  <script type="module" crossorigin src="/web/assets/${entryJsName}"></script>
  <link rel="stylesheet" crossorigin href="/web/assets/${entryCssName}">
</head>
<body>
  <div id="app"></div>
</body>
</html>
`;

  const swJs = compileSwFromTemplate(swSourcePath, { version, precache });

  const assets = new Map([
    [`/web/assets/${entryJsName}`, { contentType: "text/javascript; charset=utf-8", body: entryJs }],
    [`/web/assets/${entryCssName}`, { contentType: "text/css; charset=utf-8", body: entryCss }],
    [`/web/assets/${lazyExamName}`, { contentType: "text/javascript; charset=utf-8", body: lazyExamCode }],
    [`/web/assets/${lazyReviewName}`, { contentType: "text/javascript; charset=utf-8", body: lazyReviewCode }],
    [`/web/assets/${sharedChunkName}`, { contentType: "text/javascript; charset=utf-8", body: sharedCode }]
  ]);

  return {
    tag,
    version,
    accentColor,
    html,
    swJs,
    precache,
    entryJsPath: `/web/assets/${entryJsName}`,
    entryCssPath: `/web/assets/${entryCssName}`,
    lazyExamPath: `/web/assets/${lazyExamName}`,
    lazyReviewPath: `/web/assets/${lazyReviewName}`,
    sharedPath: `/web/assets/${sharedChunkName}`,
    assets
  };
}

/**
 * 本地回环 HTTPS 测试站点（支持动态切换 A/B/C 版本、单资源 503、断网、错误 HTML 注入及请求记录）。
 */
export async function startSyntheticUpgradeServer({ tls, initialRelease }) {
  let current = initialRelease;
  const previousReleases = new Map();
  let serveLegacyAssets = false;
  let offline = false;
  let faultInjector = null;
  const requests = [];
  const activeSockets = new Set();

  const server = https.createServer(tls, (req, res) => {
    const urlPath = String(req.url || "/").split("?")[0];
    const entry = {
      ts: Date.now(),
      method: req.method,
      path: urlPath,
      release: current.tag,
      status: 0,
      note: ""
    };
    requests.push(entry);

    if (offline) {
      entry.status = -1;
      entry.note = "offline-drop";
      req.socket.destroy();
      return;
    }

    if (faultInjector) {
      const decision = faultInjector({ path: urlPath, method: req.method, release: current.tag, req });
      if (decision) {
        if (decision.action === "drop") {
          entry.status = -1;
          entry.note = "fault-drop";
          req.socket.destroy();
          return;
        }
        const status = decision.status ?? 503;
        const ct = decision.contentType ?? "text/plain; charset=utf-8";
        const body = decision.body ?? "Service Unavailable";
        entry.status = status;
        entry.note = decision.note || `fault-${status}`;
        res.writeHead(status, {
          "Content-Type": ct,
          "Cache-Control": "no-store"
        });
        res.end(body);
        return;
      }
    }

    if (urlPath === "/web/" || urlPath === "/web/index.html") {
      entry.status = 200;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=0, s-maxage=60, must-revalidate"
      });
      res.end(current.html);
      return;
    }

    if (urlPath === "/web/sw.js") {
      entry.status = 200;
      res.writeHead(200, {
        "Content-Type": "text/javascript; charset=utf-8",
        "Cache-Control": "no-cache"
      });
      res.end(current.swJs);
      return;
    }

    if (urlPath === "/web/data/speaking-topics.js") {
      entry.status = 200;
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-cache"
      });
      res.end(JSON.stringify({ version: current.tag, topics: [{ id: "t1", title: "Synthetic Topic" }] }));
      return;
    }

    if (urlPath.startsWith("/web/assets/")) {
      let asset = current.assets.get(urlPath);
      if (!asset && serveLegacyAssets) {
        for (const rel of previousReleases.values()) {
          if (rel.assets.has(urlPath)) {
            asset = rel.assets.get(urlPath);
            break;
          }
        }
      }
      if (!asset) {
        entry.status = 404;
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "NOT_FOUND" }));
        return;
      }
      entry.status = 200;
      res.writeHead(200, {
        "Content-Type": asset.contentType,
        "Cache-Control": "public, max-age=31536000, immutable"
      });
      res.end(asset.body);
      return;
    }

    // User API & media endpoints (must NEVER be cached by SW!)
    if (urlPath.startsWith("/web/api/")) {
      entry.status = 200;
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      });
      res.end(JSON.stringify({ ok: true, path: urlPath, ts: Date.now(), secretAnswer: "PRIVATE_USER_ANSWER_42" }));
      return;
    }

    if (urlPath.startsWith("/v1/media/")) {
      entry.status = 200;
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Cache-Control": "private, no-store"
      });
      res.end(Buffer.from("RIFF0000WAVEfmt "));
      return;
    }

    if (urlPath === "/outside/probe.txt") {
      entry.status = 200;
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store"
      });
      res.end("outside-scope-ok");
      return;
    }

    entry.status = 404;
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("Not Found");
  });

  server.on("connection", (sock) => {
    activeSockets.add(sock);
    sock.on("close", () => activeSockets.delete(sock));
  });

  const port = await findFreeLoopbackPort();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");

  return {
    port,
    origin: `https://127.0.0.1:${port}`,
    requests,
    setRelease(next) {
      if (current && current !== next) previousReleases.set(current.tag, current);
      current = next;
    },
    setOffline(val) {
      offline = Boolean(val);
      if (offline) {
        for (const s of activeSockets) {
          try { s.destroy(); } catch { /* ignore */ }
        }
      }
    },
    setFaults(fn) {
      faultInjector = fn;
    },
    setServeLegacyAssets(val) {
      serveLegacyAssets = Boolean(val);
    },
    async close() {
      for (const s of activeSockets) {
        try { s.destroy(); } catch { /* ignore */ }
      }
      await new Promise((r) => server.close(r));
    }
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
  ".woff2": "font/woff2",
  ".wav": "audio/wav"
};

/**
 * 构建真实候选 vite --mode web 产物（distA），并基于 distA 派生真实可运行的双版本 distB（修改入口 JS/CSS 与 ExamView 懒加载分块哈希、重算 CSP sha256 与 sw.js 清单）。
 */
export function buildRealDualCandidateReleases(frontendDir, outRoot, env = {}) {
  const distA = join(outRoot, "dist-real-A");
  const distB = join(outRoot, "dist-real-B");
  rmSync(distA, { recursive: true, force: true });
  rmSync(distB, { recursive: true, force: true });
  mkdirSync(distA, { recursive: true });

  const buildRes = spawnSync(
    process.execPath,
    [resolve(frontendDir, "node_modules/vite/bin/vite.js"), "build", "--mode", "web", "--outDir", distA],
    {
      cwd: frontendDir,
      env: { ...process.env, ...env, VITE_WEB: "1" },
      encoding: "utf8",
      timeout: 120_000
    }
  );
  if (buildRes.status !== 0) {
    throw new Error(`Real candidate web build failed (exit ${buildRes.status}):\n${buildRes.stderr || buildRes.stdout}`);
  }

  // Read version & entry/exam chunks from distA
  const readSwMeta = (dir) => {
    const sw = readFileSync(join(dir, "sw.js"), "utf8");
    const vMatch = sw.match(/const VERSION = "([^"]+)"/);
    const pMatch = sw.match(/const PRECACHE = (\[[^\]]+\])/);
    const html = readFileSync(join(dir, "index.html"), "utf8");
    const entryJs = html.match(/src="(\/web\/assets\/index-[^"]+\.js)"/)?.[1] || null;
    const entryCss = html.match(/href="(\/web\/assets\/index-[^"]+\.css)"/)?.[1] || null;
    const precache = pMatch ? JSON.parse(pMatch[1]) : [];
    const examChunk = precache.find((u) => /\/web\/assets\/ExamView-[^/]+\.js$/.test(u)) || null;
    return {
      dir,
      version: vMatch?.[1] || null,
      precache,
      entryJs,
      entryCss,
      examChunk
    };
  };

  const metaA = readSwMeta(distA);
  if (!metaA.version || !metaA.entryJs || !metaA.entryCss || !metaA.examChunk) {
    throw new Error(`Failed to extract real build A metadata: ${JSON.stringify(metaA)}`);
  }

  // Clone distA -> distB and produce genuinely distinct content-hashed Build B.
  // Compute transitive closure of all files affected by renaming entry JS/CSS & ExamView so
  // strict content-hash immutability holds even across circular chunk references (__vite__mapDeps <-> imports).
  cpSync(distA, distB, { recursive: true });
  const assetsDirB = join(distB, "assets");
  const allAssetFiles = readdirSync(assetsDirB).filter((f) => /\.(js|css)$/.test(f));
  const contents = new Map(allAssetFiles.map((f) => [f, readFileSync(join(assetsDirB, f), "utf8")]));

  const entryJsBase = metaA.entryJs.replace(/^\/web\/assets\//, "");
  const entryCssBase = metaA.entryCss.replace(/^\/web\/assets\//, "");
  const examChunkBase = metaA.examChunk.replace(/^\/web\/assets\//, "");

  contents.set(entryJsBase, contents.get(entryJsBase) + `\nwindow.__REAL_CANDIDATE_BUILD_TAG = "B";\n`);
  contents.set(entryCssBase, contents.get(entryCssBase) + `\n:root { --real-candidate-build: "B"; }\n`);
  contents.set(examChunkBase, contents.get(examChunkBase) + `\nwindow.__REAL_CANDIDATE_EXAM_CHUNK_TAG = "B";\n`);

  const affected = new Set([entryJsBase, entryCssBase, examChunkBase]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of allAssetFiles) {
      if (affected.has(f)) continue;
      const txt = contents.get(f);
      for (const target of affected) {
        if (txt.includes(target)) {
          affected.add(f);
          grew = true;
          break;
        }
      }
    }
  }

  const renames = new Map();
  for (const oldBase of affected) {
    const ext = extname(oldBase);
    const stem = oldBase.slice(0, -ext.length);
    const h = createHash("sha256").update(contents.get(oldBase) + ":buildB").digest("hex").slice(0, 8);
    const basePrefix = stem.replace(/-[^-]+$/, "");
    renames.set(oldBase, `${basePrefix}-vB${h}${ext}`);
  }

  for (const oldBase of affected) {
    let txt = contents.get(oldBase);
    for (const [from, to] of renames.entries()) {
      if (txt.includes(from)) txt = txt.split(from).join(to);
    }
    const newBase = renames.get(oldBase);
    rmSync(join(assetsDirB, oldBase), { force: true });
    writeFileSync(join(assetsDirB, newBase), txt, "utf8");
  }

  let htmlB = readFileSync(join(distB, "index.html"), "utf8");
  for (const [from, to] of renames.entries()) {
    htmlB = htmlB.split(from).join(to);
  }

  // Recompute CSP sha256 if inline script changed
  const inlineScriptMatch = htmlB.match(/<script>([\s\S]*?)<\/script>/);
  if (inlineScriptMatch) {
    const newSha = createHash("sha256").update(inlineScriptMatch[1]).digest("base64");
    htmlB = htmlB.replace(/script-src 'self' 'sha256-[^']+'/, `script-src 'self' 'sha256-${newSha}'`);
  }
  writeFileSync(join(distB, "index.html"), htmlB, "utf8");

  // Verify strict immutability invariant: any filename present in both distA and distB must be byte-identical
  const assetsDirA = join(distA, "assets");
  for (const name of readdirSync(assetsDirB)) {
    const fileA = join(assetsDirA, name);
    if (existsSync(fileA)) {
      const hA = createHash("sha256").update(readFileSync(fileA)).digest("hex");
      const hB = createHash("sha256").update(readFileSync(join(assetsDirB, name))).digest("hex");
      if (hA !== hB) {
        throw new Error(`Content-hash immutability violated for ${name} between distA and distB`);
      }
    }
  }

  // Regenerate sw.js in distB with exact vite.config.ts logic
  const filesB = readdirSync(assetsDirB)
    .filter((f) => /\.(js|css)$/.test(f))
    .map((f) => `assets/${f}`)
    .sort();
  const precacheB = filesB.map((f) => `/web/${f}`);
  const versionB = createHash("sha256").update(filesB.join("\n")).digest("hex").slice(0, 16);
  const swB = compileSwFromTemplate(resolve(frontendDir, "src/web/sw.js"), {
    version: versionB,
    precache: precacheB
  });
  writeFileSync(join(distB, "sw.js"), swB, "utf8");

  const metaB = readSwMeta(distB);
  if (metaB.version === metaA.version) {
    throw new Error("Expected distinct versions for real build A and build B");
  }
  return { metaA, metaB };
}

/**
 * 为真实候选 Web 构建提供 HTTPS 本地回环站点，并将 /web/api/* 与 /v1/media/* 反向代理至真实 candidate/webapi/server.mjs。
 */
export async function startRealCandidateDualServer({ tls, initialDir, apiTargetPort }) {
  let activeDir = initialDir;
  let offline = false;
  let faultInjector = null;
  const requests = [];
  const activeSockets = new Set();

  const httpMod = await import("node:http");

  const server = https.createServer(tls, (req, res) => {
    const rawUrl = String(req.url || "/");
    const urlPath = rawUrl.split("?")[0];
    const rec = { ts: Date.now(), method: req.method, path: urlPath, dir: activeDir, status: 0, note: "" };
    requests.push(rec);

    if (offline) {
      rec.status = -1;
      rec.note = "offline-drop";
      req.socket.destroy();
      return;
    }

    if (faultInjector) {
      const decision = faultInjector({ path: urlPath, method: req.method, dir: activeDir });
      if (decision) {
        if (decision.action === "drop") {
          rec.status = -1;
          rec.note = "fault-drop";
          req.socket.destroy();
          return;
        }
        rec.status = decision.status ?? 503;
        rec.note = decision.note || `fault-${rec.status}`;
        res.writeHead(rec.status, {
          "Content-Type": decision.contentType ?? "text/plain; charset=utf-8",
          "Cache-Control": "no-store"
        });
        res.end(decision.body ?? "Service Unavailable");
        return;
      }
    }

    // Reverse proxy /web/api/* and /v1/* to real webapi/server.mjs
    if (urlPath.startsWith("/web/api/") || urlPath.startsWith("/v1/")) {
      const upstream = httpMod.request(
        {
          hostname: "127.0.0.1",
          port: apiTargetPort,
          path: rawUrl,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${apiTargetPort}`, "x-forwarded-proto": "https" }
        },
        (upRes) => {
          rec.status = upRes.statusCode || 502;
          res.writeHead(rec.status, upRes.headers);
          upRes.pipe(res);
        }
      );
      upstream.on("error", () => {
        rec.status = 502;
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end("Bad Gateway");
      });
      req.pipe(upstream);
      return;
    }

    // Serve static /web/* files from activeDir
    if (urlPath.startsWith("/web")) {
      let rel = urlPath.replace(/^\/web\/?/, "");
      if (!rel) rel = "index.html";
      let full = resolve(activeDir, rel);
      if (!full.startsWith(resolve(activeDir)) || !existsSync(full)) {
        if (rel.startsWith("assets/") || extname(rel)) {
          rec.status = 404;
          res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          res.end(JSON.stringify({ error: "NOT_FOUND" }));
          return;
        }
        full = join(activeDir, "index.html");
        rel = "index.html";
      }
      const buf = readFileSync(full);
      const hashed = rel.startsWith("assets/");
      const cc = hashed
        ? "public, max-age=31536000, immutable"
        : rel === "index.html"
        ? "public, max-age=0, s-maxage=60, must-revalidate"
        : rel === "sw.js"
        ? "no-cache"
        : "public, max-age=3600";
      rec.status = 200;
      res.writeHead(200, {
        "Content-Type": MIME_BY_EXT[extname(full).toLowerCase()] || "application/octet-stream",
        "Content-Length": buf.length,
        "Cache-Control": cc
      });
      res.end(buf);
      return;
    }

    rec.status = 404;
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });

  server.on("connection", (sock) => {
    activeSockets.add(sock);
    sock.on("close", () => activeSockets.delete(sock));
  });

  const port = await findFreeLoopbackPort();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");

  return {
    port,
    origin: `https://127.0.0.1:${port}`,
    requests,
    setActiveDir(dir) {
      activeDir = dir;
    },
    setOffline(val) {
      offline = Boolean(val);
      if (offline) {
        for (const s of activeSockets) {
          try { s.destroy(); } catch { /* ignore */ }
        }
      }
    },
    setFaults(fn) {
      faultInjector = fn;
    },
    async close() {
      for (const s of activeSockets) {
        try { s.destroy(); } catch { /* ignore */ }
      }
      await new Promise((r) => server.close(r));
    }
  };
}
