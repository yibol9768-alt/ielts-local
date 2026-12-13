/**
 * 12-web-resume 合成夹具与隔离回环基础设施
 * - 纯合成听读试题包（ZipWriter + candidate/webapi/split-pack.mjs，不含任何真实/原平台数据）
 * - 独立隔离 vite --mode web 构建（写入 jobs/12-web-resume/tmp/dist-web，不碰共享 dist）
 * - 临时自签 HTTPS 反向代理（挂在真实 candidate/webapi/server.mjs 前面，用于真实 HttpOnly/Secure Cookie、请求时序观测与受控故障注入）
 * - 隔离账号 SQLite 只读核验（直接验证服务端真实落库归属）
 */
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const READING_UNIT_ID = "91001";
export const READING_PART_ID = "94001";
export const LISTENING_UNIT_ID = "91002";
export const LISTENING_PART_ID = "94002";

export const ACCOUNT_A = { phone: "19900010001", password: "Passw0rd-WebA" };
export const ACCOUNT_B = { phone: "19900010002", password: "Passw0rd-WebB" };

export function createSyntheticWav({ durationSec = 15, sampleRate = 8000, freqHz = 440, amplitude = 0.15 } = {}) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);

  const maxSample = Math.round(32767 * amplitude);
  const twoPiF = 2 * Math.PI * freqHz;
  for (let i = 0; i < numSamples; i++) {
    const env = Math.min(1, i / 400, (numSamples - 1 - i) / 400);
    const val = Math.round(Math.sin((twoPiF * i) / sampleRate) * maxSample * env);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

export async function findFreeStagingPort() {
  for (let i = 0; i < 150; i++) {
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

export async function buildSyntheticPack(candidateDir, runRoot) {
  const { ZipWriter } = await import(resolve(candidateDir, "localapp/app/dist-electron/main/pack/zip.js"));
  const { splitPacks } = await import(resolve(candidateDir, "webapi/split-pack.mjs"));
  const { sha256 } = await import(resolve(candidateDir, "webapi/media.mjs"));

  const wavBytes = createSyntheticWav({ durationSec: 15, sampleRate: 8000, freqHz: 440 });

  const readingPart = {
    id: READING_PART_ID,
    label: "Passage 1",
    partNum: "Passage 1",
    title: "Synthetic Botanical Dome",
    channel: "reading",
    partDescription: "Synthetic reading passage for web resume regression.",
    articleJson: {
      title: "The Synthetic Botanical Dome",
      segments: [
        {
          paragraph_index: 1,
          sentences: [
            { sentence_index: 1, text: "The central dome was built in 1924 using recycled timber arches." },
            { sentence_index: 2, text: "Visitors walk along a suspended glass canopy overlooking alpine ferns." }
          ]
        },
        {
          paragraph_index: 2,
          sentences: [
            { sentence_index: 3, text: "The archive stores rare seeds collected from coastal meadows." },
            { sentence_index: 4, text: "Solar panels mounted on the south ridge power the entire greenhouse." }
          ]
        }
      ]
    },
    groups: [
      {
        id: "95001",
        type: "fill-in-the-blank",
        qRange: "1-3",
        typeDescription: "Complete the notes below. Write ONE WORD AND/OR A NUMBER.",
        questions: [
          { id: "96001", qNumber: "1", question: "The central dome was built in" },
          { id: "96002", qNumber: "2", question: "Visitors walk along a suspended" },
          { id: "96003", qNumber: "3", question: "The archive stores rare" }
        ]
      },
      {
        id: "95002",
        type: "single-choice",
        qRange: "4",
        typeDescription: "Choose the correct letter, A, B or C.",
        questions: [
          {
            id: "96004",
            qNumber: "4",
            question: "What powers the greenhouse?",
            options: [
              { optionNum: "A", content: "Solar panels" },
              { optionNum: "B", content: "Wind turbines" },
              { optionNum: "C", content: "Geothermal heat" }
            ]
          }
        ]
      }
    ]
  };

  const listeningPart = {
    id: LISTENING_PART_ID,
    label: "Part 1",
    partNum: "Part 1",
    title: "Synthetic Harbour Tour",
    channel: "listening",
    partDescription: "Synthetic listening part with generated WAV audio.",
    audioUrl: "media:synthetic.test/listening-p1.wav",
    groups: [
      {
        id: "95003",
        type: "fill-in-the-blank",
        qRange: "1-2",
        typeDescription: "Complete the form below. Write ONE WORD OR A NUMBER.",
        questions: [
          { id: "96005", qNumber: "1", question: "The ferry departs from gate" },
          { id: "96006", qNumber: "2", question: "Passengers should bring a waterproof" }
        ]
      }
    ]
  };

  const readingExam = {
    id: READING_UNIT_ID,
    title: "Synthetic Reading 91001",
    channel: "reading",
    parts: [readingPart],
    requiredParts: []
  };

  const listeningExam = {
    id: LISTENING_UNIT_ID,
    title: "Synthetic Listening 91002",
    channel: "listening",
    parts: [listeningPart],
    requiredParts: []
  };

  const packFile = join(runRoot, "synthetic-resume-1.ieltspack");
  const writer = new ZipWriter(packFile);
  await writer.open();
  const files = {};
  const add = async (name, data) => {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
    files[name] = { size: bytes.length, sha256: sha256(bytes) };
    await writer.add(name, bytes, { compress: !name.startsWith("media/") });
  };

  await add("content/catalog/albums.json", {
    albums: [
      { id: "90001", title: "Synthetic Reading", channel: "reading" },
      { id: "90002", title: "Synthetic Listening", channel: "listening" }
    ]
  });
  await add("content/catalog/album-units/90001.json", {
    albumId: "90001",
    view: {},
    units: [{ id: READING_UNIT_ID, title: readingExam.title, albumId: "90001", channel: "reading", partId: READING_PART_ID, mixedSlot: "P1" }]
  });
  await add("content/catalog/album-units/90002.json", {
    albumId: "90002",
    view: {},
    units: [{ id: LISTENING_UNIT_ID, title: listeningExam.title, albumId: "90002", channel: "listening", partId: LISTENING_PART_ID, mixedSlot: "P1" }]
  });
  await add(`content/units/${READING_UNIT_ID}.json`, readingExam);
  await add(`content/units/${LISTENING_UNIT_ID}.json`, listeningExam);
  await add(`answers/${READING_UNIT_ID}.json`, {
    unitId: READING_UNIT_ID,
    questions: {
      "96001": { qNumber: "1", rightAnswer: "1924" },
      "96002": { qNumber: "2", rightAnswer: "canopy" },
      "96003": { qNumber: "3", rightAnswer: "seeds" },
      "96004": { qNumber: "4", rightAnswer: "A" }
    }
  });
  await add(`answers/${LISTENING_UNIT_ID}.json`, {
    unitId: LISTENING_UNIT_ID,
    questions: {
      "96005": { qNumber: "1", rightAnswer: "7" },
      "96006": { qNumber: "2", rightAnswer: "jacket" }
    }
  });
  await add("media/synthetic.test/listening-p1.wav", wavBytes);
  await writer.add(
    "manifest.json",
    JSON.stringify({
      format: "ieltspack",
      schemaVersion: 1,
      packId: "synthetic-resume",
      version: "1",
      name: "Synthetic Web Resume Fixture",
      counts: { units: 2 },
      files
    })
  );
  await writer.close();

  const mediaRoot = join(runRoot, "media");
  const refs = await splitPacks([{ file: packFile }], mediaRoot);
  return { packFile, mediaRoot, refs };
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

export function ensureIsolatedWebBuild(frontendDir, distDir, env) {
  const marker = join(distDir, ".vite-web-1");
  if (existsSync(join(distDir, "index.html")) && existsSync(marker) && process.env.WEB_RESUME_REBUILD !== "1") {
    return { rebuilt: false, distDir };
  }
  mkdirSync(distDir, { recursive: true });
  const res = spawnSync(
    process.execPath,
    [resolve(frontendDir, "node_modules/vite/bin/vite.js"), "build", "--mode", "web", "--outDir", distDir],
    {
      cwd: frontendDir,
      env: { ...process.env, ...env, VITE_WEB: "1" },
      encoding: "utf8",
      timeout: 120_000
    }
  );
  if (res.status !== 0) {
    throw new Error(`Isolated vite web build failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
  writeFileSync(marker, "VITE_WEB=1\n", "utf8");
  return { rebuilt: true, distDir };
}

function parseAccessCookie(cookieHeader) {
  if (!cookieHeader) return null;
  for (const part of String(cookieHeader).split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith("__Host-ielts-access=")) {
      return trimmed.slice("__Host-ielts-access=".length);
    }
  }
  return null;
}

function summarizePayload(path, rawBody) {
  if (!rawBody || !rawBody.length) return {};
  try {
    const j = JSON.parse(rawBody.toString("utf8"));
    if (path.includes("/v1/learning/records/exam-draft/")) {
      return {
        baseRevision: j.baseRevision,
        savedAt: j.data?.savedAt ?? null,
        isDelete: j.data === null,
        answers: j.data?.answers ?? null,
        media: j.data?.media ?? null
      };
    }
    if (path.endsWith("/practice/v1/attempts")) {
      const answers = {};
      for (const p of j.parts || []) {
        for (const g of p.groups || []) {
          for (const q of g.questions || []) {
            if (q.userAnswer) answers[String(q.qNumber)] = q.userAnswer;
          }
        }
      }
      return { unitId: j.unitId, channel: j.channel, answers };
    }
    return {};
  } catch {
    return {};
  }
}

/**
 * Thin HTTPS loopback reverse proxy in front of real startWebApi.
 * Records all /web/api/* requests/responses & supports controlled network/fault injection.
 */
export async function startHttpsProxy({ tls, targetPort, resolveCookieUser, getRunStartMs }) {
  const apiEvents = [];
  let seq = 0;
  const controls = {
    /** Optional function (info) => null | { action: 'drop' } | { action: 'status', status, body } | { action: 'delay', ms } */
    interceptor: null
  };

  const server = https.createServer(tls, (req, res) => {
    const urlPath = String(req.url || "/").split("?")[0];
    const isApi = urlPath.startsWith("/web/api/");
    const startedMs = Date.now();
    const tMs = startedMs - getRunStartMs();
    const chunks = [];
    let clientAborted = false;

    req.on("aborted", () => {
      clientAborted = true;
    });
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const rawBody = Buffer.concat(chunks);
      const token = parseAccessCookie(req.headers.cookie);
      const cookieUserId = token ? resolveCookieUser(token) : null;
      const idempotencyKey = req.headers["idempotency-key"] ? String(req.headers["idempotency-key"]) : null;
      const payloadMeta = isApi ? summarizePayload(urlPath, rawBody) : {};

      const record = isApi
        ? {
            seq: ++seq,
            tMs,
            method: req.method,
            path: urlPath,
            idempotencyKey,
            cookieUserId,
            ...payloadMeta,
            status: null,
            durationMs: null,
            aborted: false,
            fault: null
          }
        : null;
      if (record) apiEvents.push(record);

      if (isApi && controls.interceptor) {
        const verdict = await controls.interceptor({
          method: req.method,
          path: urlPath,
          cookieUserId,
          idempotencyKey,
          payloadMeta
        });
        if (verdict?.action === "drop") {
          record.fault = "drop";
          record.status = 0;
          record.durationMs = Date.now() - startedMs;
          res.destroy();
          return;
        }
        if (verdict?.action === "status") {
          record.fault = `status:${verdict.status}`;
          record.status = verdict.status;
          record.durationMs = Date.now() - startedMs;
          const out = JSON.stringify(verdict.body ?? { error: "INJECTED_FAULT" });
          res.writeHead(verdict.status, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Length": Buffer.byteLength(out)
          });
          res.end(out);
          return;
        }
        if (verdict?.action === "delay" && verdict.ms > 0) {
          record.fault = `delay:${verdict.ms}`;
          await new Promise((r) => setTimeout(r, verdict.ms));
        }
      }

      const headers = { ...req.headers };
      delete headers["content-length"];
      if (rawBody.length > 0) headers["content-length"] = String(rawBody.length);

      const upstream = http.request(
        {
          host: "127.0.0.1",
          port: targetPort,
          method: req.method,
          path: req.url,
          headers
        },
        (upRes) => {
          const resChunks = [];
          upRes.on("data", (c) => resChunks.push(c));
          upRes.on("end", () => {
            const resBuf = Buffer.concat(resChunks);
            if (record) {
              record.status = upRes.statusCode;
              record.durationMs = Date.now() - startedMs;
              record.aborted = clientAborted;
              if (urlPath.includes("/v1/learning/records/exam-draft/") && upRes.statusCode === 200) {
                try {
                  const j = JSON.parse(resBuf.toString("utf8"));
                  record.responseRevision = j?.data?.revision ?? null;
                } catch {
                  /* ignore */
                }
              }
            }
            if (!res.destroyed && !res.headersSent) {
              res.writeHead(upRes.statusCode || 502, upRes.headers);
              res.end(resBuf);
            }
          });
        }
      );

      upstream.on("error", (err) => {
        if (record) {
          record.status = 502;
          record.durationMs = Date.now() - startedMs;
          record.fault = `upstream:${err.code || err.message}`;
        }
        if (!res.destroyed && !res.headersSent) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "PROXY_UPSTREAM_ERROR" }));
        }
      });

      if (rawBody.length > 0) upstream.write(rawBody);
      upstream.end();
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();

  return {
    port,
    origin: `https://127.0.0.1:${port}`,
    apiEvents,
    controls,
    clearEvents() {
      apiEvents.length = 0;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  };
}

export function inspectUserDb(stateDir, userId) {
  const file = join(stateDir, "learn", `${String(userId)}.sqlite`);
  if (!existsSync(file)) {
    return { exists: false, examDrafts: {}, attempts: [], conflictCount: 0 };
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const examDrafts = {};
    const draftRows = db.prepare("SELECT id, revision, updated_at, data FROM web_records WHERE kind='exam-draft'").all();
    for (const row of draftRows) {
      examDrafts[row.id] = {
        revision: row.revision,
        updatedAt: row.updated_at,
        data: row.data ? JSON.parse(row.data) : null
      };
    }

    const attempts = [];
    const attRows = db.prepare("SELECT id, unit_id, created_at, payload FROM attempts WHERE kind='exam' ORDER BY created_at ASC, id ASC").all();
    for (const row of attRows) {
      let answers = {};
      try {
        const p = JSON.parse(row.payload || "{}");
        for (const part of p.parts || []) {
          for (const g of part.groups || []) {
            for (const q of g.questions || []) {
              if (q.userAnswer) answers[String(q.qNumber)] = q.userAnswer;
            }
          }
        }
      } catch {
        /* ignore */
      }
      attempts.push({
        id: row.id,
        unitId: row.unit_id,
        createdAt: row.created_at,
        answers
      });
    }

    const conflictRow = db.prepare("SELECT COUNT(*) AS cnt FROM web_conflicts").get();
    return {
      exists: true,
      examDrafts,
      attempts,
      conflictCount: Number(conflictRow?.cnt || 0)
    };
  } finally {
    db.close();
  }
}
