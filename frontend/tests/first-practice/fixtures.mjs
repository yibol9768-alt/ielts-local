/**
 * 14-first-practice 合成题包与隔离回环基础设施
 *
 * 严格边界：
 * - 纯合成短阅读题包（2 篇短阅读 + 答案/定位句/解析），不含任何真实题库或原平台内容
 * - 独立隔离 Vite 构建（Web 模式与桌面 UI 模式分别输出到 jobs/14-first-practice/tmp/dist-*，不碰共享 dist）
 * - Web 模式：真实 candidate/webapi/server.mjs + 自签回环 HTTPS 代理（支持受控故障注入与恢复）
 * - 桌面 UI 模式：真实 PackStore + LearningCore + CoachService + examReviewRoutes（node:sqlite），
 *   仅在浏览器注入最小 window.trainer IPC 桥替代 Electron 主进程依赖（不伪造已完成记录）
 */
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { extname, join, normalize, resolve } from "node:path";

export const PACK_ID = "reading-recent-high";
export const ALBUM_ID = "97000";
export const READING_UNIT_1 = "97001";
export const READING_PART_1 = "97101";
export const READING_UNIT_2 = "97002";
export const READING_PART_2 = "97102";

export const SYNTH_ACCOUNTS = {
  desktopWeb: { phone: "19900014001", password: "Passw0rd-FP1" },
  mobileWeb: { phone: "19900014002", password: "Passw0rd-FP2" },
  recoveryPack: { phone: "19900014003", password: "Passw0rd-FP3" },
  recoveryLib: { phone: "19900014004", password: "Passw0rd-FP4" },
  recoveryExam: { phone: "19900014005", password: "Passw0rd-FP5" }
};

export function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export async function findFreeStagingPort() {
  for (let i = 0; i < 160; i++) {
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
  throw new Error("Unable to find free staging port in 39000-39999");
}

export async function findFreePort() {
  const probe = net.createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

export async function buildSyntheticReadingPack(candidateDir, runRoot) {
  const { ZipWriter } = await import(resolve(candidateDir, "localapp/app/dist-electron/main/pack/zip.js"));
  const { splitPacks } = await import(resolve(candidateDir, "webapi/split-pack.mjs"));
  const { sha256 } = await import(resolve(candidateDir, "webapi/media.mjs"));

  const part1 = {
    id: READING_PART_1,
    label: "Passage 1",
    partNum: "Passage 1",
    title: "Synthetic Timber Observatory",
    channel: "reading",
    partDescription: "Synthetic short reading passage 1 for first-practice regression.",
    articleJson: {
      title: "The Synthetic Timber Observatory",
      segments: [
        {
          paragraph_index: 1,
          sentences: [
            {
              sentence_index: 1,
              text: "The coastal timber observatory was built in 1924 using recycled cedar beams."
            },
            {
              sentence_index: 2,
              text: "Visitors ascend a narrow glass walkway suspended above alpine moss gardens."
            }
          ]
        },
        {
          paragraph_index: 2,
          sentences: [
            {
              sentence_index: 3,
              text: "A climate vault beneath the deck preserves rare seeds gathered along northern cliffs."
            },
            {
              sentence_index: 4,
              text: "Tidal turbines anchored in the bay generate electricity for the observatory lamps."
            }
          ]
        }
      ]
    },
    groups: [
      {
        id: "97201",
        type: "fill-in-the-blank",
        qRange: "1-3",
        typeDescription: "Complete the notes below. Write ONE WORD AND/OR A NUMBER.",
        questions: [
          {
            id: "97301",
            qNumber: "1",
            question: "The coastal observatory was built in",
            sentenceIndex: "1",
            analyses: [
              {
                labelsOne: "答案解析",
                content: "第 1 段第 1 句明确写出 built in **1924**，因此第 1 题填 1924。",
                displayOrder: 1
              }
            ]
          },
          {
            id: "97302",
            qNumber: "2",
            question: "Visitors walk along a narrow glass",
            sentenceIndex: "2",
            analyses: [
              {
                labelsOne: "答案解析",
                content: "第 1 段第 2 句对应 narrow glass **walkway**，注意原词拼写，不可误填 bridge。",
                displayOrder: 1
              }
            ]
          },
          {
            id: "97303",
            qNumber: "3",
            question: "The climate vault preserves rare",
            sentenceIndex: "3",
            analyses: [
              {
                labelsOne: "答案解析",
                content: "第 2 段第 1 句提到 preserves rare **seeds**，直接填复数名词 seeds。",
                displayOrder: 1
              }
            ]
          }
        ]
      },
      {
        id: "97202",
        type: "single-choice",
        qRange: "4",
        typeDescription: "Choose the correct letter, A, B or C.",
        questions: [
          {
            id: "97304",
            qNumber: "4",
            question: "What generates electricity for the observatory lamps?",
            sentenceIndex: "4",
            options: [
              { optionNum: "A", option: "Tidal turbines", optionContent: "Tidal turbines" },
              { optionNum: "B", option: "Diesel generators", optionContent: "Diesel generators" },
              { optionNum: "C", option: "Roof solar panels", optionContent: "Roof solar panels" }
            ],
            analyses: [
              {
                labelsOne: "答案解析",
                content: "第 2 段第 2 句指出 **Tidal turbines** anchored in the bay generate electricity，故选 A。",
                displayOrder: 1
              }
            ]
          }
        ]
      }
    ]
  };

  const part2 = {
    id: READING_PART_2,
    label: "Passage 1",
    partNum: "Passage 1",
    title: "Synthetic Tidal Archive",
    channel: "reading",
    partDescription: "Synthetic short reading passage 2 as next-step practice item.",
    articleJson: {
      title: "The Synthetic Tidal Archive",
      segments: [
        {
          paragraph_index: 1,
          sentences: [
            {
              sentence_index: 1,
              text: "The tidal archive opened in 1958 inside a former limestone quarry."
            },
            {
              sentence_index: 2,
              text: "Curators store ceramic maps charting seasonal currents across shallow reefs."
            }
          ]
        }
      ]
    },
    groups: [
      {
        id: "97203",
        type: "fill-in-the-blank",
        qRange: "1-2",
        typeDescription: "Complete the notes below. Write ONE WORD AND/OR A NUMBER.",
        questions: [
          {
            id: "97305",
            qNumber: "1",
            question: "The archive opened in",
            sentenceIndex: "1",
            analyses: [{ labelsOne: "答案解析", content: "原文第 1 句写明 **1958**。", displayOrder: 1 }]
          },
          {
            id: "97306",
            qNumber: "2",
            question: "Curators store ceramic",
            sentenceIndex: "2",
            analyses: [{ labelsOne: "答案解析", content: "原文第 2 句写明 ceramic **maps**。", displayOrder: 1 }]
          }
        ]
      }
    ]
  };

  const exam1 = {
    id: READING_UNIT_1,
    title: "Synthetic Timber Observatory",
    titleZh: "合成木构观测站",
    channel: "reading",
    parts: [part1],
    requiredParts: []
  };

  const exam2 = {
    id: READING_UNIT_2,
    title: "Synthetic Tidal Archive",
    titleZh: "合成潮汐档案库",
    channel: "reading",
    parts: [part2],
    requiredParts: []
  };

  const packFile = join(runRoot, `${PACK_ID}.ieltspack`);
  const writer = new ZipWriter(packFile);
  await writer.open();
  const files = {};
  const add = async (name, data) => {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
    files[name] = { size: bytes.length, sha256: sha256(bytes) };
    await writer.add(name, bytes, { compress: !name.startsWith("media/") });
  };

  await add("content/catalog/albums.json", {
    albums: [{ id: ALBUM_ID, title: "阅读高频合成练习", channel: "reading", displayOrder: 1 }]
  });
  await add(`content/catalog/album-units/${ALBUM_ID}.json`, {
    albumId: ALBUM_ID,
    view: {},
    units: [
      {
        id: READING_UNIT_1,
        title: exam1.title,
        titleZh: exam1.titleZh,
        albumId: ALBUM_ID,
        channel: "reading",
        partId: READING_PART_1,
        partNo: "P1",
        mixedSlot: "P1",
        sevenDayReportTotal: 88,
        parts: [{ partId: READING_PART_1, partNo: "P1", questionTypes: ["fill-in-the-blank", "single-choice"] }]
      },
      {
        id: READING_UNIT_2,
        title: exam2.title,
        titleZh: exam2.titleZh,
        albumId: ALBUM_ID,
        channel: "reading",
        partId: READING_PART_2,
        partNo: "P2",
        mixedSlot: "P2",
        sevenDayReportTotal: 42,
        parts: [{ partId: READING_PART_2, partNo: "P2", questionTypes: ["fill-in-the-blank"] }]
      }
    ]
  });
  await add(`content/units/${READING_UNIT_1}.json`, exam1);
  await add(`content/units/${READING_UNIT_2}.json`, exam2);
  await add(`answers/${READING_UNIT_1}.json`, {
    unitId: READING_UNIT_1,
    questions: {
      "97301": { qNumber: "1", rightAnswer: "1924", sentenceIndex: "1" },
      "97302": { qNumber: "2", rightAnswer: "walkway", sentenceIndex: "2" },
      "97303": { qNumber: "3", rightAnswer: "seeds", sentenceIndex: "3" },
      "97304": { qNumber: "4", rightAnswer: "A", sentenceIndex: "4" }
    }
  });
  await add(`answers/${READING_UNIT_2}.json`, {
    unitId: READING_UNIT_2,
    questions: {
      "97305": { qNumber: "1", rightAnswer: "1958", sentenceIndex: "1" },
      "97306": { qNumber: "2", rightAnswer: "maps", sentenceIndex: "2" }
    }
  });
  await writer.add(
    "manifest.json",
    JSON.stringify({
      format: "ieltspack",
      schemaVersion: 1,
      packId: PACK_ID,
      version: "1",
      name: "阅读近期高频（合成）",
      counts: { units: 2 },
      source: { kind: "reading", albums: [ALBUM_ID] },
      files
    })
  );
  await writer.close();

  const mediaRoot = join(runRoot, "media");
  const refs = await splitPacks([{ file: packFile }], mediaRoot);
  const packSize = statSync(packFile).size;
  return { packFile, packSize, mediaRoot, refs };
}

export function createLoopbackCert(tlsDir) {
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
      "subjectAltName=IP:127.0.0.1"
    ],
    { stdio: "pipe" }
  );
  return {
    key: readFileSync(keyPath),
    cert: readFileSync(certPath)
  };
}

export function ensureIsolatedBuild(frontendDir, distDir, mode, env) {
  const marker = join(distDir, `.vite-built-${mode}`);
  if (existsSync(join(distDir, "index.html")) && existsSync(marker) && process.env.FIRST_PRACTICE_REBUILD !== "1") {
    return { rebuilt: false, distDir };
  }
  mkdirSync(distDir, { recursive: true });
  const args = [resolve(frontendDir, "node_modules/vite/bin/vite.js"), "build", "--outDir", distDir];
  const buildEnv = { ...process.env, ...env };
  if (mode === "web") {
    args.push("--mode", "web");
    buildEnv.VITE_WEB = "1";
  } else {
    delete buildEnv.VITE_WEB;
  }
  const res = spawnSync(process.execPath, args, {
    cwd: frontendDir,
    env: buildEnv,
    encoding: "utf8",
    timeout: 120_000
  });
  if (res.status !== 0) {
    throw new Error(`Isolated vite ${mode} build failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
  writeFileSync(marker, `mode=${mode}\n`, "utf8");
  return { rebuilt: true, distDir };
}

/**
 * 自签回环 HTTPS 反向代理：挂在真实 candidate/webapi/server.mjs 前面，
 * 支持：
 * - 动态切换后端端口（例如模拟“初始无题包 → 服务器上线合成题包”）
 * - 精准受控的故障注入（模拟接口 503 失败后恢复）
 */
export async function startSwitchableHttpsProxy({ initialTargetPort, tls, faultHook }) {
  let targetPort = initialTargetPort;
  const requests = [];

  const server = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const rawBody = Buffer.concat(chunks);
      const urlObj = new URL(req.url || "/", "https://127.0.0.1");
      const entry = {
        method: req.method || "GET",
        path: urlObj.pathname,
        query: urlObj.search,
        status: 0,
        injected: false
      };
      requests.push(entry);

      if (faultHook) {
        try {
          const decision = await faultHook({
            method: entry.method,
            path: entry.path,
            url: req.url || "/",
            req,
            res
          });
          if (decision && decision.handled) {
            entry.injected = true;
            entry.status = decision.status ?? res.statusCode ?? 503;
            return;
          }
        } catch (err) {
          entry.injected = true;
          entry.status = 500;
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "PROXY_HOOK_ERROR", message: String(err?.message || err) }));
          return;
        }
      }

      const headers = { ...req.headers };
      delete headers["accept-encoding"];
      delete headers["content-length"];
      if (rawBody.length > 0) headers["content-length"] = String(rawBody.length);
      headers["x-forwarded-proto"] = "https";
      const up = http.request(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          path: req.url,
          method: req.method,
          headers
        },
        (upRes) => {
          const resChunks = [];
          upRes.on("data", (c) => resChunks.push(c));
          upRes.on("end", () => {
            const resBuf = Buffer.concat(resChunks);
            entry.status = upRes.statusCode || 0;
            if (!res.destroyed && !res.headersSent) {
              const outHeaders = { ...upRes.headers };
              delete outHeaders["transfer-encoding"];
              outHeaders["content-length"] = String(resBuf.length);
              res.writeHead(upRes.statusCode || 502, outHeaders);
              res.end(resBuf);
            }
          });
        }
      );
      up.on("error", (err) => {
        entry.status = 502;
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "BAD_GATEWAY", message: String(err?.message || err) }));
        }
      });
      if (rawBody.length) up.write(rawBody);
      up.end();
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    port,
    origin: `https://127.0.0.1:${port}`,
    requests,
    setTargetPort(nextPort) {
      targetPort = nextPort;
    },
    close: () => new Promise((r) => server.close(r))
  };
}

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon"
};

/**
 * 桌面 UI 真实候选回环服务端（不依赖 Electron 原生二进制，复用真实 PackStore + LearningCore + CoachService + examReviewRoutes）
 * - 静态托管隔离构建的 dist-desktop
 * - /api/* 走真实 buildRoutes + examReviewRoutes + /local/packs（PackStore）
 * - /__bridge/coach/* 走真实 CoachService（供 window.trainer.coach 最小 IPC 壳调用）
 * - /__bridge/bank/* 提供受控题包目录与下载安装（真实调用 PackStore.import(packFile)）
 */
export async function startDesktopCandidateServer({
  candidateDir,
  distDir,
  stateDir,
  packFile,
  packSize,
  initialCatalogOffline = true
}) {
  const { PackStore } = await import(resolve(candidateDir, "localapp/app/dist-electron/main/pack/store.js"));
  const { LearningCore, buildRoutes, ok, fail, normPath } = await import(
    resolve(candidateDir, "localapp/app/dist-electron/main/learningCore.js")
  );
  const { CoachService } = await import(resolve(candidateDir, "localapp/app/dist-electron/main/coach/service.js"));
  const { examReviewRoutes } = await import(resolve(candidateDir, "localapp/app/dist-electron/main/coach/examReview.js"));
  const { openLearningDb, transaction } = await import(resolve(candidateDir, "webapi/sqlite.mjs"));

  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const packsDir = join(stateDir, "packs");
  const dbPath = join(stateDir, "desktop-learning.sqlite");
  const db = openLearningDb(dbPath);
  // Provide better-sqlite3-compatible db.transaction(fn) helper expected by LearningCore & examReviewRoutes
  if (typeof db.transaction !== "function") {
    db.transaction = (fn) => (...args) => transaction(db, () => fn(...args));
  }

  const packs = new PackStore(packsDir, { mediaPrefix: "media:" });

  class DesktopTestBackend extends LearningCore {
    constructor() {
      super("local-user");
      this.db = db;
      this.packs = this.content = packs;
      this.ai = { store: { hasConfigs: () => false }, getReview: () => null };
      this.routes = buildRoutes(this, {
        auth: () => {},
        policy: () => {},
        packs: (on) => {
          on("GET", "/local/packs", () => ok({ packs: this.packs.list() }));
          on("PUT", "/local/packs/{id}", (c) => {
            const p = this.packs.setEnabled(c.params.id, Boolean(c.body?.enabled));
            return p ? ok({ pack: p }) : fail("404", "没有找到该题包");
          });
          on("DELETE", "/local/packs/{id}", (c) => {
            const removed = this.packs.remove(c.params.id);
            return removed ? ok({ removed: true }) : fail("404", "没有找到该题包");
          });
        }
      });
      const addRoute = (method, pattern, fn) => {
        const keys = [];
        const re = new RegExp(
          "^" +
            pattern.replace(/\{([^}]+)\}/g, (_, k) => {
              keys.push(k);
              return "([^/]+)";
            }) +
            "$"
        );
        this.routes.push({ method, re, keys, fn });
      };
      examReviewRoutes(this, addRoute, ok, fail);
    }
    contentSource() {
      return { kind: "packs", packs: this.packs.enabled.map((p) => p.packId) };
    }
    contentEnvelope(method, apiPath, query) {
      const data = this.content.lookup(method, apiPath, query);
      return data === undefined ? null : ok(data);
    }
    adaptContent(env) {
      return env;
    }
  }

  const backend = new DesktopTestBackend();
  const coach = new CoachService(backend, { clock: () => new Date() });

  let catalogOffline = initialCatalogOffline;
  const catalogPack = {
    id: PACK_ID,
    name: "阅读近期高频（合成）",
    version: "1",
    category: "阅读",
    unitCount: 2,
    sizeBytes: packSize,
    access: "public",
    counts: { units: 2 },
    description: "纯合成短阅读题包（2 篇）"
  };
  const catalogBundles = [
    {
      id: "starter",
      name: "入门版",
      summary: "合成入门阅读题包（用于首次练习与恢复验收）。",
      includes: null,
      packIds: [PACK_ID],
      totalPacks: 1,
      totalBytes: packSize
    }
  ];

  const coachMap = {
    "GET profile": () => coach.getProfile(),
    "PUT profile": (body) => coach.saveProfile(body),
    "POST generate-plan": (body) => coach.generatePlan(body || {}),
    "GET plan": () => coach.getPlan(),
    "GET today": () => coach.today(),
    "POST checkin": () => coach.checkin(),
    "PUT task-status": (body) => coach.setTaskStatus(body),
    "POST refill-materials": () => coach.refillMaterials(),
    "POST daily-message": (body) => coach.dailyMessage(body || {}),
    "GET profile-analysis": () => coach.diagnostic.profileAnalysis(),
    "POST diagnosis-report": (body) => coach.diagnostic.diagnosisReport(body || {}),
    "POST start-diagnostic": (body) => coach.diagnostic.startDiagnostic(body || {}),
    "POST practice-by-type": (body) => coach.diagnostic.practiceByType(body || {}),
    "GET chat-history": () => ({ messages: coach.chatHistory() }),
    "POST chat-clear": () => coach.chatClear()
  };

  const sendJson = (res, status, data) => {
    const buf = Buffer.from(JSON.stringify(data));
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": buf.length,
      "Cache-Control": "no-store"
    });
    res.end(buf);
  };

  const readJsonBody = async (req) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const txt = Buffer.concat(chunks).toString("utf8");
    if (!txt) return {};
    try {
      return JSON.parse(txt);
    } catch {
      return {};
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = urlObj.pathname;
      const method = req.method === "HEAD" ? "GET" : req.method || "GET";

      // Bank bridge (catalog & pack install)
      if (pathname === "/__bridge/bank/catalog" && method === "GET") {
        if (catalogOffline) {
          return sendJson(res, 200, {
            ok: false,
            offline: true,
            code: "NETWORK",
            error: "连不上题库服务",
            packs: [],
            bundles: [],
            jobs: []
          });
        }
        return sendJson(res, 200, {
          ok: true,
          offline: false,
          packs: [catalogPack],
          bundles: catalogBundles,
          jobs: []
        });
      }
      if (pathname === "/__bridge/bank/install" && method === "POST") {
        if (catalogOffline) {
          return sendJson(res, 200, { ok: false, error: "当前无法连接题库服务" });
        }
        await packs.import(packFile);
        backend.resetIndexes?.();
        return sendJson(res, 200, {
          ok: true,
          job: {
            id: PACK_ID,
            name: catalogPack.name,
            state: "done",
            received: packSize,
            total: packSize
          }
        });
      }

      // Coach bridge (real CoachService)
      if (pathname.startsWith("/__bridge/coach/")) {
        const op = pathname.slice("/__bridge/coach/".length);
        const body = method === "GET" ? {} : await readJsonBody(req);
        const fn = coachMap[`${method} ${op}`];
        if (!fn) return sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: `Unknown coach op: ${method} ${op}` });
        try {
          const data = await fn(body);
          return sendJson(res, 200, { ok: true, data });
        } catch (err) {
          return sendJson(res, 200, {
            ok: false,
            code: err?.code || "COACH_ERROR",
            error: err?.message || String(err)
          });
        }
      }

      // Real local backend API (/api/*)
      if (pathname.startsWith("/api/")) {
        const apiPath = normPath(pathname.slice(4));
        const query = Object.fromEntries(urlObj.searchParams);
        const body = ["POST", "PUT", "PATCH", "DELETE"].includes(method) ? await readJsonBody(req) : {};
        if (apiPath === "/ai/status") {
          return sendJson(res, 200, ok({ status: "needs_login", capabilities: { chat: false } }));
        }
        const ctx = {
          method,
          path: apiPath,
          query,
          body,
          params: {},
          legacyPause: false,
          replayData: () => backend.replayData(method, apiPath, query),
          replayOr(fallback, transform) {
            const d = this.replayData();
            if (d === undefined) return fallback();
            return ok(transform ? transform(d) : d);
          }
        };
        for (const r of backend.routes) {
          if (r.method !== method) continue;
          const m = r.re.exec(apiPath);
          if (!m) continue;
          r.keys.forEach((k, i) => {
            ctx.params[k] = decodeURIComponent(m[i + 1]);
          });
          const out = await r.fn(ctx);
          if (out === null || out === undefined) break;
          if (out.noteStatus) return sendJson(res, out.noteStatus, out.body);
          return sendJson(res, 200, out);
        }
        const replayed = backend.replayData(method, apiPath, query);
        if (replayed !== undefined) return sendJson(res, 200, ok(replayed));
        return sendJson(res, 404, fail("40404", "接口或内容不存在"));
      }

      // Static dist-desktop
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const safe = normalize(rel).replace(/^(\.\.[/\\])+/, "");
      let filePath = join(distDir, safe);
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(distDir, "index.html");
      }
      const data = readFileSync(filePath);
      const mime = STATIC_MIME[extname(filePath)] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime, "Content-Length": data.length, "Cache-Control": "no-store" });
      res.end(data);
    } catch (err) {
      sendJson(res, 500, fail("500", String(err?.message || err)));
    }
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;

  return {
    port,
    origin,
    setCatalogOffline(flag) {
      catalogOffline = Boolean(flag);
    },
    getInstalledPacks: () => packs.list(),
    close: async () => {
      await new Promise((r) => server.close(r));
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  };
}

/**
 * 桌面模式最小 window.trainer IPC 桥脚本（注入到浏览器 preload 层，仅代理 IPC 到真实回环服务）
 */
export function makeDesktopPreloadScript(origin) {
  return `(() => {
    const ORIGIN = ${JSON.stringify(origin)};
    const progressSubs = new Set();
    const bundleSubs = new Set();
    const acctSubs = new Set();
    const emitProgress = (j) => progressSubs.forEach((f) => { try { f(j); } catch {} });
    const emitBundle = (b) => bundleSubs.forEach((f) => { try { f(b); } catch {} });

    async function callCoach(method, op, body) {
      const res = await fetch(ORIGIN + "/__bridge/coach/" + op, {
        method,
        headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const j = await res.json();
      if (!j.ok) return j;
      return j.data;
    }

    async function installPackViaBridge(packId) {
      emitProgress({ id: packId, name: "阅读近期高频（合成）", state: "downloading", received: 1024, total: 2048 });
      const res = await fetch(ORIGIN + "/__bridge/bank/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: packId })
      });
      const j = await res.json();
      if (j.ok && j.job) {
        setTimeout(() => emitProgress(j.job), 60);
      } else {
        emitProgress({ id: packId, name: "阅读近期高频（合成）", state: "error", error: j.error || "安装失败", received: 0, total: 1 });
      }
      return j;
    }

    const legacy = { has: false, bound: false, retired: false, until: null, active: null, prompt: false };
    const guestState = { signedIn: false, status: "guest", user: null, quota: null, legacy };

    window.trainer = {
      apiBase: ORIGIN + "/api",
      web: false,
      info: async () => ({ version: "0.3.3", uiVersion: "0.3.3", platform: "linux", fakeMac: false, electron: "test-shim", userData: "" }),
      setTheme: async () => ({ dark: false }),
      setOverlayColor: async () => null,
      pickPackFile: async () => null,
      onMenu: () => () => {},
      speaking: {
        topics: async () => [],
        requestMicrophoneAccess: async () => ({ granted: false, status: "denied", openSettings: false }),
        openMicrophoneSettings: async () => null
      },
      account: {
        state: async () => guestState,
        login: async () => ({ ok: false, code: "NOT_USED", error: "guest test" }),
        register: async () => ({ ok: false, code: "NOT_USED", error: "guest test" }),
        logout: async () => ({ ok: true }),
        logoutAll: async () => ({ ok: true, revokedSessions: 0 }),
        changePassword: async () => ({ ok: false, code: "NOT_USED", error: "" }),
        me: async () => ({ ok: false, code: "NOT_SIGNED_IN", error: "" }),
        bindLegacy: async () => ({ ok: false, code: "NOT_USED", error: "" }),
        deleteAccount: async () => ({ ok: false, code: "NOT_USED", error: "" }),
        onChange: (cb) => { acctSubs.add(cb); return () => acctSubs.delete(cb); }
      },
      bank: {
        getConfig: async () => ({ sourceUrl: ORIGIN, accessCode: "", hasAccessCode: false }),
        setConfig: async () => ({ ok: true }),
        catalog: async () => {
          const res = await fetch(ORIGIN + "/__bridge/bank/catalog");
          return res.json();
        },
        jobs: async () => [],
        download: async (pack) => installPackViaBridge(pack.id),
        installBundle: async (tierId) => {
          emitBundle({ id: tierId, state: "downloading", done: 0, total: 1 });
          const r = await installPackViaBridge(${JSON.stringify(PACK_ID)});
          if (r.ok) {
            setTimeout(() => emitBundle({ id: tierId, state: "done", done: 1, total: 1 }), 90);
            return { ok: true, bundle: { id: tierId, state: "downloading", done: 0, total: 1 } };
          }
          emitBundle({ id: tierId, state: "error", error: r.error || "安装失败" });
          return { ok: false, error: r.error || "安装失败" };
        },
        bundleStatus: async () => ({ ok: true, bundles: [] }),
        pause: async () => false,
        cancel: async () => false,
        onProgress: (cb) => { progressSubs.add(cb); return () => progressSubs.delete(cb); },
        onBundleProgress: (cb) => { bundleSubs.add(cb); return () => bundleSubs.delete(cb); }
      },
      coach: {
        getProfile: () => callCoach("GET", "profile"),
        saveProfile: (p) => callCoach("PUT", "profile", p),
        generatePlan: (o) => callCoach("POST", "generate-plan", o || {}),
        onPlanProgress: () => () => {},
        getPlan: () => callCoach("GET", "plan"),
        today: () => callCoach("GET", "today"),
        dailyMessage: (o) => callCoach("POST", "daily-message", o || {}),
        onMessageChunk: () => () => {},
        adjustPlan: (o) => callCoach("POST", "adjust-plan", o || {}),
        refillMaterials: () => callCoach("POST", "refill-materials", {}),
        setTaskStatus: (o) => callCoach("PUT", "task-status", o || {}),
        checkin: () => callCoach("POST", "checkin", {}),
        profileAnalysis: () => callCoach("GET", "profile-analysis"),
        diagnosisReport: (o) => callCoach("POST", "diagnosis-report", o || {}),
        onDiagnosisChunk: () => () => {},
        startDiagnostic: (o) => callCoach("POST", "start-diagnostic", o || {}),
        practiceByType: (o) => callCoach("POST", "practice-by-type", o || {}),
        chat: {
          history: () => callCoach("GET", "chat-history"),
          send: async () => ({ ok: false, code: "AI_LOGIN_REQUIRED", error: "未登录" }),
          clear: () => callCoach("POST", "chat-clear", {}),
          onChunk: () => () => {}
        }
      }
    };
  })();`;
}
