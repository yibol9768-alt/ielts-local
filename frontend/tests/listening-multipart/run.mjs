#!/usr/bin/env node
/**
 * 34-listening-multipart: Real Vue + Real Local Headless Chromium Multi-Part Listening Verification Suite
 *
 * Covers:
 * 1) Normal multi-Part manual practice, cross-Part forward/back, playback rate persistence across Parts,
 *    pointer & keyboard scrubbing, pause/reopen draft persistence (answers + partIdx + media.idx + media.time),
 *    rapid Part switch during slow metadata (no stale seek / no false AbortError)
 * 2) Audio failure (HTTP 503) & retry in ExamView + Web wording check (no non-existent 「题包」 download entry)
 * 3) Formal mock exam (auto_audio) rules: scrubber disabled, play button disabled while playing,
 *    pause lock & resume, auto-advance across Parts, error recovery via toast/button,
 *    guidance-audio reopen alignment, and NO replay allowed after all clips finish
 * 4) Submit -> ReviewView multi-Part: click wrong questions across Parts -> Part/audio/transcript sync,
 *    "播放答案句" exact span & auto-stop (including right after switching Part with slow metadata),
 *    scrubbing into inter-sentence gap + Space/Play (must NOT jump back to focusSi),
 *    ArrowUp/ArrowDown sentence nav, rate persistence across Parts, audio failure & retry + Web wording check
 * 5) Partial missing audio unit: Web autoReason wording, switching from audio Part -> missing-audio Part stops old audio
 * 6) Multi-viewport layout, overlap, touch & keyboard checks with screenshots:
 *    320x640 xl, 390x844 xl, 640x320 xl (phone landscape), 844x390 xl (wide phone landscape), 1280x800 regular/xl
 *
 * Strictly local loopback + synthetic WAV/data only. Zero GPU, zero external network, zero real data.
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSyntheticWav, serveBufferWithRange } from "./wav.mjs";
import { buildMultiPartListeningData, gradeSubmission } from "./fixtures.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");

const TMP_ROOT = resolve(process.env.TMPDIR || join(WORK_ROOT, "t34"));
const DIST_DIR = resolve(process.env.LISTENING_DIST_DIR || join(TMP_ROOT, "dist-web"));
const OUT_DIR = resolve(process.env.LISTENING_EVIDENCE_DIR || join(WORK_ROOT, "jobs/34-listening-multipart/evidence"));
const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");

process.env.TMPDIR = TMP_ROOT;
mkdirSync(TMP_ROOT, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  for (const p of candidates) if (existsSync(p)) return p;
  throw new Error("No local Chromium executable found.");
}

function buildWebAppIfNeeded() {
  if (process.env.LISTENING_SKIP_BUILD === "1" && existsSync(join(DIST_DIR, "index.html"))) {
    console.log(`[build] reusing existing dist at ${DIST_DIR}`);
    return;
  }
  console.log(`[build] building real Vue web bundle into ${DIST_DIR} ...`);
  const viteBin = resolve(FRONTEND_DIR, "node_modules/.bin/vite");
  execFileSync(viteBin, ["build", "--mode", "web", "--outDir", DIST_DIR], {
    cwd: FRONTEND_DIR,
    env: { ...process.env, TMPDIR: TMP_ROOT, VITE_WEB: "1" },
    stdio: "inherit"
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".wav": "audio/wav"
};

function readBody(req) {
  return new Promise((resolveBody) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try { resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch { resolveBody({}); }
    });
  });
}

function sendJson(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": String(buf.length) });
  res.end(buf);
}

function createLoopbackAppServer() {
  // Normal 4-Part listening durations: 8s, 10s, 12s, 9s
  const normalData = buildMultiPartListeningData({ durations: [8, 10, 12, 9], missingPart2Audio: false });
  // Fast 4-Part unit for auto_audio end-to-end completion without long waits: 1.8s each
  const fastAutoData = buildMultiPartListeningData({ durations: [1.8, 1.8, 1.8, 1.8], missingPart2Audio: false });
  fastAutoData.exam.unitId = "listen-auto-fast";
  fastAutoData.exam.title = "Synthetic Fast Auto Listening Test";
  fastAutoData.exam.parts.forEach((p, idx) => {
    p.id = `laf-${idx + 1}`;
    p.audioUrl = `media:listening/fast-part${idx + 1}.wav`;
  });
  // Partial missing audio unit
  const partialData = buildMultiPartListeningData({ durations: [8, 8, 8, 8], missingPart2Audio: true });

  const wavs = {
    "/media/listening/part1.wav": createSyntheticWav({ durationSec: 8, freqHz: 330 }),
    "/media/listening/part2.wav": createSyntheticWav({ durationSec: 10, freqHz: 440 }),
    "/media/listening/part3.wav": createSyntheticWav({ durationSec: 12, freqHz: 554 }),
    "/media/listening/part4.wav": createSyntheticWav({ durationSec: 9, freqHz: 660 }),
    "/media/listening/fast-part1.wav": createSyntheticWav({ durationSec: 1.8, freqHz: 350 }),
    "/media/listening/fast-part2.wav": createSyntheticWav({ durationSec: 1.8, freqHz: 460 }),
    "/media/listening/fast-part3.wav": createSyntheticWav({ durationSec: 1.8, freqHz: 570 }),
    "/media/listening/fast-part4.wav": createSyntheticWav({ durationSec: 1.8, freqHz: 680 }),
    "/media/listening/intro.wav": createSyntheticWav({ durationSec: 1.0, freqHz: 262 }),
    "/media/listening/endcheck1.wav": createSyntheticWav({ durationSec: 0.8, freqHz: 392 }),
    "/media/listening/outro.wav": createSyntheticWav({ durationSec: 0.8, freqHz: 523 })
  };

  const state = {
    failCounts: {},       // path -> remaining 503 failures
    delaysMs: {},         // path -> delay in ms before serving
    guidanceEnabled: false,
    guidanceDelayMs: 0,
    mediaHits: {},        // path -> count
    reviews: new Map(),   // resultId -> ReviewData
    notes: new Map(),     // `${resultId}:${qid}` -> { content, revision }
    records: new Map(),   // `${kind}:${id}` -> data
    resultSeq: 1
  };

  // Pre-seed a review for direct layout / partial-missing tests if needed
  const partialReview = gradeSubmission(partialData.exam, {
    parts: partialData.exam.parts.map((p) => ({
      id: p.id,
      groups: p.groups.map((g) => ({
        id: g.id,
        type: g.type,
        questions: g.questions.map((q) => ({ id: q.id, qNumber: q.qNumber, userAnswer: "wrong" }))
      }))
    }))
  }, "rev-partial-1");
  state.reviews.set("rev-partial-1", partialReview);

  const server = createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = u.pathname;

    // Media WAV endpoints
    if (pathname.startsWith("/media/")) {
      state.mediaHits[pathname] = (state.mediaHits[pathname] || 0) + 1;
      const delay = state.delaysMs[pathname] || 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      if ((state.failCounts[pathname] || 0) > 0) {
        state.failCounts[pathname] -= 1;
        res.writeHead(503, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
        res.end("Synthetic 503 media failure");
        return;
      }
      const buf = wavs[pathname];
      if (!buf) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }
      serveBufferWithRange(req, res, buf, "audio/wav");
      return;
    }

    // Web API endpoints
    if (pathname.startsWith("/web/api/")) {
      const apiPath = pathname.slice("/web/api".length);
      if (apiPath === "/v1/auth/me") {
        sendJson(res, 200, {
          user: { id: 34, phone: "13800000034", email: null, legacyCodeBound: false, activeSessions: 1 },
          quota: { resetAt: new Date(Date.now() + 86400000).toISOString(), boost: 1, features: {} }
        });
        return;
      }
      if (apiPath === "/v1/web/boot") {
        sendJson(res, 200, {
          at: new Date().toISOString(),
          uid: "34",
          responses: {
            "/v1/auth/me": {
              status: 200,
              body: {
                user: { id: 34, phone: "13800000034", email: null, legacyCodeBound: false, activeSessions: 1 },
                quota: { resetAt: new Date(Date.now() + 86400000).toISOString(), boost: 1, features: {} }
              }
            }
          }
        });
        return;
      }
      if (apiPath === "/v1/records" || apiPath.startsWith("/v1/records/")) {
        if (req.method === "GET") {
          const items = [];
          for (const [k, v] of state.records.entries()) {
            const [kind, id] = k.split(":");
            items.push({ kind, id, data: v, updatedAt: v?.savedAt || Date.now() });
          }
          sendJson(res, 200, { items, records: items });
          return;
        }
        const body = await readBody(req);
        const parts = apiPath.split("/").filter(Boolean);
        if (parts.length >= 4) {
          const kind = decodeURIComponent(parts[2]);
          const id = decodeURIComponent(parts[3]);
          if (req.method === "DELETE") state.records.delete(`${kind}:${id}`);
          else state.records.set(`${kind}:${id}`, body.data ?? body);
        }
        sendJson(res, 200, { ok: true, updatedAt: Date.now() });
        return;
      }
      if (apiPath === "/practice/v1/albums" || apiPath === "/practice/v1/units") {
        sendJson(res, 200, { code: "200", data: { list: [], albums: [], units: [] } });
        return;
      }
      if (apiPath === "/practice/v1/listening/guidance-audios") {
        if (state.guidanceDelayMs > 0) await new Promise((r) => setTimeout(r, state.guidanceDelayMs));
        const clips = state.guidanceEnabled
          ? [
              { slotType: "unit_intro", audioUrl: "media:listening/intro.wav", enabled: true },
              { slotType: "part_end_check", partNumber: 1, audioUrl: "media:listening/endcheck1.wav", enabled: true },
              { slotType: "unit_outro", audioUrl: "media:listening/outro.wav", enabled: true }
            ]
          : [];
        sendJson(res, 200, { code: "200", data: { clips } });
        return;
      }
      const examMatch = /^\/practice\/v1\/units\/([^/]+)\/exam$/.exec(apiPath);
      if (examMatch) {
        const uid = decodeURIComponent(examMatch[1]);
        if (uid === "listen-multi-4p") { sendJson(res, 200, { code: "200", data: normalData.exam }); return; }
        if (uid === "listen-auto-fast") { sendJson(res, 200, { code: "200", data: fastAutoData.exam }); return; }
        if (uid === "listen-partial-missing") { sendJson(res, 200, { code: "200", data: partialData.exam }); return; }
        sendJson(res, 404, { code: "404", msg: "Unit not found" });
        return;
      }
      if (apiPath === "/practice/v1/attempts" && req.method === "POST") {
        const body = await readBody(req);
        const rid = `rev-34-${state.resultSeq++}`;
        const srcExam = body.unitId === "listen-auto-fast" ? fastAutoData.exam : body.unitId === "listen-partial-missing" ? partialData.exam : normalData.exam;
        const rev = gradeSubmission(srcExam, body, rid);
        state.reviews.set(rid, rev);
        sendJson(res, 200, { code: "200", data: { resultId: rid } });
        return;
      }
      const revMatch = /^\/practice\/v1\/results\/([^/]+)\/review$/.exec(apiPath);
      if (revMatch) {
        const rid = decodeURIComponent(revMatch[1]);
        const rev = state.reviews.get(rid);
        if (!rev) { sendJson(res, 404, { code: "404", msg: "result not found" }); return; }
        sendJson(res, 200, { code: "200", data: rev });
        return;
      }
      const transMatch = /^\/practice\/v1\/parts\/([^/]+)\/sentence-translations$/.exec(apiPath);
      if (transMatch) {
        const pid = decodeURIComponent(transMatch[1]);
        const list = normalData.translationsByPart[pid] || partialData.translationsByPart[pid] || [];
        sendJson(res, 200, { code: "200", data: { hasTranslations: list.length > 0, translations: list } });
        return;
      }
      const notesMatch = /^\/practice\/v1\/results\/([^/]+)\/question-notes$/.exec(apiPath);
      if (notesMatch) {
        const rid = decodeURIComponent(notesMatch[1]);
        if (req.method === "PUT") {
          const body = await readBody(req);
          const key = `${rid}:${body.questionId}`;
          const prev = state.notes.get(key);
          const revNum = (prev?.revision || 0) + 1;
          state.notes.set(key, { content: body.content || "", revision: revNum });
          sendJson(res, 200, { code: "200", data: { revision: revNum } });
          return;
        }
        const notes = [];
        for (const [k, v] of state.notes.entries()) {
          if (k.startsWith(`${rid}:`)) notes.push({ questionId: k.slice(rid.length + 1), content: v.content, revision: v.revision });
        }
        sendJson(res, 200, { code: "200", data: { notes } });
        return;
      }
      if (apiPath === "/practice/v1/me/part-attempts") {
        sendJson(res, 200, { code: "200", data: { list: [], total: 0, hasMore: false } });
        return;
      }
      if (apiPath.startsWith("/local/vocab/")) {
        sendJson(res, 200, { code: "200", data: { annotations: [], sentences: [], words: [], available: true } });
        return;
      }
      if (apiPath === "/v1/bootstrap" || apiPath === "/v1/prefetch") {
        sendJson(res, 200, { ok: true, data: {} });
        return;
      }
      sendJson(res, 200, { code: "200", data: {} });
      return;
    }

    // Static built Web UI under /web/
    let rel = pathname;
    if (rel === "/" || rel === "/web" || rel === "/web/") rel = "/web/index.html";
    if (rel.startsWith("/web/")) {
      const sub = rel.slice("/web/".length);
      const fp = resolve(DIST_DIR, sub);
      if (fp.startsWith(DIST_DIR) && existsSync(fp)) {
        const content = readFileSync(fp);
        const ext = extname(fp);
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store", "Content-Length": String(content.length) });
        res.end(content);
        return;
      }
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found: " + pathname);
  });

  return { server, state, normalData, fastAutoData, partialData };
}

async function waitUntil(fn, timeoutMs = 6000, intervalMs = 60) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

async function getAudioTelemetry(page) {
  return page.evaluate(() => {
    const list = (window.__testAudios || []).map((a, idx) => ({
      idx,
      src: a.currentSrc || a.src || "",
      hasSrcAttr: a.hasAttribute("src"),
      paused: a.paused,
      ended: a.ended,
      time: Number(a.currentTime.toFixed(3)),
      duration: Number.isFinite(a.duration) ? Number(a.duration.toFixed(3)) : null,
      rate: Number(a.playbackRate.toFixed(2)),
      defaultRate: Number(a.defaultPlaybackRate.toFixed(2)),
      readyState: a.readyState,
      errorCode: a.error ? a.error.code : null
    }));
    const active = list.filter((x) => x.hasSrcAttr && x.src);
    const playing = list.filter((x) => !x.paused && !x.ended && x.hasSrcAttr && x.src);
    const latest = active[active.length - 1] || list[list.length - 1] || null;
    return { total: list.length, activeCount: active.length, playingCount: playing.length, playing, latest };
  });
}

async function measureLayout(page, kind) {
  return page.evaluate((mode) => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));
    const bodyOverflow = Math.max(0, Math.round(document.body.scrollWidth - vw));

    const rectOf = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        left: Math.round(r.left), right: Math.round(r.right),
        width: Math.round(r.width), height: Math.round(r.height)
      };
    };

    const overlaps = (a, b) => {
      if (!a || !b) return false;
      const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      return dx > 2 && dy > 2;
    };

    const clipped = [];
    for (const el of document.querySelectorAll("button, select, input, [role='slider']")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      let p = el.parentElement, inScroll = false;
      while (p && p !== document.body) {
        const pcs = getComputedStyle(p);
        if ((pcs.overflowX === "auto" || pcs.overflowX === "scroll") && p.scrollWidth > p.clientWidth + 2) { inScroll = true; break; }
        p = p.parentElement;
      }
      if (inScroll) continue;
      if (r.right > vw + 2 || r.left < -2) {
        clipped.push({
          tag: el.tagName,
          cls: el.className,
          text: (el.textContent || "").trim().slice(0, 28),
          left: Math.round(r.left), right: Math.round(r.right), vw
        });
      }
    }

    if (mode === "exam") {
      const bar = rectOf(".exam-bar");
      const player = rectOf(".exam-bar .player");
      const scrub = rectOf(".exam-bar .player .scrub");
      const pp = rectOf(".exam-bar .player .pp");
      const partBand = rectOf(".part-band");
      const listenBody = rectOf(".listen-body");
      const nav = rectOf("footer.exam-nav");
      const firstInput = rectOf(".listen-body input, .listen-body .opt");
      return {
        mode, vw, vh,
        textScale: document.documentElement.dataset.textScale || "regular",
        docOverflow, bodyOverflow,
        clippedCount: clipped.length, clipped,
        bar, player, scrub, pp, partBand, listenBody, nav, firstInput,
        playerOverlapsBody: overlaps(player, listenBody),
        playerOverlapsNav: overlaps(player, nav),
        bodyOverlapsNav: overlaps(listenBody, nav),
        playerClippedRight: player ? player.right > vw + 2 : false,
        scrubUsableWidth: scrub ? scrub.width : 0,
        listenBodyHeight: listenBody ? listenBody.height : 0
      };
    }

    // review mode
    const bar = rectOf(".rv-bar");
    const tools = rectOf(".rv-tools");
    const player = rectOf(".rv-player");
    const scrub = rectOf(".rv-player .scrub");
    const pp = rectOf(".rv-player .pp");
    const rvScroll = rectOf(".rv-scroll");
    const rvPassage = rectOf(".rv-passage");
    const rvQ = rectOf(".rv-q");
    const cards = rectOf(".cards");
    const firstCard = rectOf(".qcard");
    const ansPlayBtn = rectOf(".ans-play .btn");
    const nav = rectOf("footer.rv-nav");
    const firstTs = rectOf(".rt-transcript .ts");
    const focusedTs = rectOf(".rt-transcript .ts.focus");
    const rvPassageOverflowY = (() => {
      const el = document.querySelector(".rv-passage");
      return el ? Math.max(0, Math.round(el.scrollHeight - el.clientHeight)) : 0;
    })();
    const rvPassageScrollVsClient = (() => {
      const p = document.querySelector(".rv-passage");
      const sc = document.querySelector(".rv-scroll");
      if (!p || !sc) return null;
      const pr = p.getBoundingClientRect();
      const sr = sc.getBoundingClientRect();
      return { passageBottom: Math.round(pr.bottom), scrollBottom: Math.round(sr.bottom), overflowBelowPassage: Math.max(0, Math.round(sr.bottom - pr.bottom)) };
    })();

    return {
      mode, vw, vh,
      textScale: document.documentElement.dataset.textScale || "regular",
      docOverflow, bodyOverflow,
      clippedCount: clipped.length, clipped,
      bar, tools, player, scrub, pp, rvPassage, rvScroll, rvQ, cards, firstCard, ansPlayBtn, nav, firstTs, focusedTs,
      playerOverlapsTranscript: overlaps(player, rvScroll),
      playerOverlapsCards: overlaps(player, firstCard),
      playerOverlapsNav: overlaps(player, nav),
      scrollOverlapsNav: overlaps(rvScroll, nav),
      rvScrollHeight: rvScroll ? rvScroll.height : 0,
      scrubUsableWidth: scrub ? scrub.width : 0,
      rvPassageOverflowY,
      rvPassageScrollVsClient
    };
  }, kind);
}

async function main() {
  buildWebAppIfNeeded();
  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const exe = findChromiumExecutable();

  const { server, state } = createLoopbackAppServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  console.log(`[server] loopback running at ${origin}`);

  const checks = [];
  const metrics = {};
  const externalRequests = [];
  const pageErrors = [];

  function record(id, ok, detail) {
    checks.push({ id, ok: Boolean(ok), detail });
    console.log(`[${ok ? "PASS" : "FAIL"}] ${id} :: ${JSON.stringify(detail)}`);
  }

  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--autoplay-policy=no-user-gesture-required"
    ]
  });

  async function newContext(viewport = { width: 1280, height: 800 }, textScale = "regular") {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    await context.addInitScript((scale) => {
      try {
        localStorage.setItem("trainer.debug", "1");
        localStorage.setItem("trainer.web.signedIn", "1");
        localStorage.setItem("trainer.web.uid", "34");
        localStorage.setItem("trainer.draft.owner.v1", "acct:34");
        localStorage.setItem("trainer.prefs.v1", JSON.stringify({ theme: "light", textScale: scale }));
        document.documentElement.dataset.textScale = scale;
      } catch { /* ignore */ }
      // Observe real native HTMLAudioElement instances without altering playback
      const NativeAudio = window.Audio;
      window.__testAudios = [];
      window.Audio = function (...args) {
        const inst = new NativeAudio(...args);
        window.__testAudios.push(inst);
        return inst;
      };
      window.Audio.prototype = NativeAudio.prototype;
    }, textScale);
    const page = await context.newPage();
    await page.route("**/*", (route) => {
      const u = route.request().url();
      if (u.startsWith(origin) || u.startsWith("data:") || u.startsWith("blob:")) return route.continue();
      externalRequests.push(u);
      return route.abort("blockedbyclient");
    });
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    return { context, page };
  }

  let submittedResultId = "";

  try {
    // =========================================================================
    // SCENARIO 1: Manual multi-Part practice, cross-Part forward/back,
    // rate persistence, pointer & keyboard scrub, pause/reopen, rapid switch
    // =========================================================================
    {
      const { context, page } = await newContext({ width: 1280, height: 800 }, "regular");
      await page.goto(`${origin}/web/#/exam/listen-multi-4p?fresh=1`, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards");
      // Default is manual -> start
      await page.click(".modal-foot .btn.primary");
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.duration > 7, 5000);

      // Play Part 1 and verify real audio track advances
      await page.click(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.time > 0.45, 4000);
      const p1Play = await getAudioTelemetry(page);
      const p1UiTime = await page.locator(".exam-bar .player .pt").first().textContent();
      record("S1.1-part1-real-playback",
        p1Play.playingCount === 1 && p1Play.latest?.src.includes("part1.wav") && p1Play.latest?.time > 0.45,
        { playingCount: p1Play.playingCount, src: p1Play.latest?.src, time: p1Play.latest?.time, uiTime: p1UiTime?.trim() }
      );

      // Answer Q1 (correct: Cedar), Q2 (wrong: WrongName), Q3 (correct: B), Q4 (correct: 45)
      await page.fill("#q-1 input", "Cedar");
      await page.fill("#q-2 input", "Smith");
      await page.click('#q-3 button.opt:has-text("A blue lanyard")');
      await page.fill("#q-4 input", "45");

      // Set rate to 1.2x on Part 1
      await page.selectOption(".exam-bar .player select.rate", "1.2");
      await page.waitForTimeout(150);
      const rateBeforeSwitch = (await getAudioTelemetry(page)).latest?.rate;

      // Switch to Part 2 via part-band seg button
      await page.click('.part-band .seg button:has-text("Part 2")');
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.src.includes("part2.wav") && (await getAudioTelemetry(page)).latest?.duration > 9, 5000);
      await page.waitForTimeout(150);
      const p2AfterSwitch = await getAudioTelemetry(page);
      const p2RateUi = await page.locator(".exam-bar .player select.rate").inputValue();
      const activePartText = (await page.locator(".part-band > b").textContent())?.trim();

      record("S1.2-cross-part-no-crosstalk",
        p2AfterSwitch.playingCount === 0 && p2AfterSwitch.latest?.src.includes("part2.wav") && p2AfterSwitch.latest?.time < 0.2 && activePartText === "Part 2",
        { playingCount: p2AfterSwitch.playingCount, src: p2AfterSwitch.latest?.src, time: p2AfterSwitch.latest?.time, activePartText }
      );

      record("S1.3-rate-persists-across-parts",
        rateBeforeSwitch === 1.2 && p2RateUi === "1.2" && p2AfterSwitch.latest?.rate === 1.2,
        { rateBeforeSwitch, p2RateUi, actualAudioRate: p2AfterSwitch.latest?.rate, defaultRate: p2AfterSwitch.latest?.defaultRate }
      );

      // Pointer scrub Part 2 to ~50% (5s of 10s)
      const scrubBox = await page.locator(".exam-bar .player .scrub").boundingBox();
      await page.mouse.click(scrubBox.x + scrubBox.width * 0.5, scrubBox.y + scrubBox.height / 2);
      await page.waitForTimeout(120);
      const afterPtrScrub = (await getAudioTelemetry(page)).latest?.time;
      // Keyboard scrub on focused scrubber: ArrowLeft (-5s? no, let's do ArrowRight +5s? 5 + 5 = 10; let's do ArrowLeft -> ~0s then ArrowRight -> ~5s)
      await page.locator(".exam-bar .player .scrub").focus();
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(100);
      const afterKeyLeft = (await getAudioTelemetry(page)).latest?.time;
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(100);
      const afterKeyRight = (await getAudioTelemetry(page)).latest?.time;

      record("S1.4-exam-pointer-and-keyboard-scrub",
        afterPtrScrub > 4.0 && afterPtrScrub < 6.0 && afterKeyLeft < 1.0 && afterKeyRight > 4.0 && afterKeyRight < 6.0,
        { afterPtrScrub, afterKeyLeft, afterKeyRight }
      );

      // Answer Part 2: Q5 (correct: 1892), Q6 (wrong: B), Q7 (correct: 90), Q8 (correct: C)
      await page.fill("#q-5 input", "1892");
      await page.click('#q-6 button.opt:has-text("Inside the fern gallery")');
      await page.fill("#q-7 input", "90");
      await page.click('#q-8 button.opt:has-text("Accredited botanical researchers")');

      // Wait for draft save, leave & reopen without ?fresh=1 (pause/reopen flow)
      await page.waitForTimeout(700);
      await page.goto(`${origin}/web/#/library`, { waitUntil: "networkidle" });
      await page.waitForTimeout(150);
      await page.goto(`${origin}/web/#/exam/listen-multi-4p`, { waitUntil: "networkidle" });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(250);
      const afterReopen = await getAudioTelemetry(page);
      const reopenPart = (await page.locator(".part-band > b").textContent())?.trim();
      const q5Val = await page.locator("#q-5 input").inputValue();

      record("S1.5-reopen-restores-part-answers-and-media-time",
        reopenPart === "Part 2" && q5Val === "1892" && afterReopen.latest?.src.includes("part2.wav") && afterReopen.latest?.time >= 4.0 && afterReopen.latest?.time <= 6.2 && afterReopen.playingCount === 0,
        { reopenPart, q5Val, src: afterReopen.latest?.src, time: afterReopen.latest?.time, playingCount: afterReopen.playingCount }
      );

      // Switch BACK to Part 1 -> verify Part 1 answers preserved, Part 2 stopped
      await page.click('.part-band .seg button:has-text("Part 1")');
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.src.includes("part1.wav"), 5000);
      const q1Back = await page.locator("#q-1 input").inputValue();
      const q2Back = await page.locator("#q-2 input").inputValue();
      record("S1.6-switch-back-preserves-answers-and-audio",
        q1Back === "Cedar" && q2Back === "Smith" && (await getAudioTelemetry(page)).playingCount === 0,
        { q1Back, q2Back, telemetry: (await getAudioTelemetry(page)).latest }
      );

      // Rapid switch during slow play() / load(): delay part3 by 700ms, click Part 3, click Play, immediately switch to Part 4
      state.delaysMs["/media/listening/part3.wav"] = 700;
      await page.click('.part-band .seg button:has-text("Part 3")');
      await page.waitForTimeout(50);
      await page.click(".exam-bar .player .pp"); // pending play() on slow part3
      await page.waitForTimeout(80);
      await page.click('.part-band .seg button:has-text("Part 4")');
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.src.includes("part4.wav") && (await getAudioTelemetry(page)).latest?.duration > 8, 5000);
      await page.waitForTimeout(900); // wait for slow part3 request to settle
      state.delaysMs["/media/listening/part3.wav"] = 0;

      const p4HasErrBtn = await page.locator(".exam-bar .player .p-err").count();
      const p4Tel = await getAudioTelemetry(page);
      record("S1.7-rapid-part-switch-no-false-error-or-stale-seek",
        p4HasErrBtn === 0 && p4Tel.latest?.src.includes("part4.wav") && p4Tel.latest?.time < 0.2,
        { p4HasErrBtn, p4Tel: p4Tel.latest }
      );

      // Fill Part 3 & Part 4 answers so we can submit and inspect ReviewView in S4!
      await page.fill("#q-13 input", "clay");
      await page.click('#q-14 button.opt:has-text("By pack horse")'); // wrong (right is A)
      await page.fill("#q-15 input", "road");
      await page.fill("#q-16 input", "photogrammetry");

      // =========================================================================
      // SCENARIO 2: Audio failure (HTTP 503) & retry in ExamView + Web wording check
      // =========================================================================
      state.failCounts["/media/listening/part3.wav"] = 2; // fail initial load (Chrome may make 1-2 probes)
      await page.click('.part-band .seg button:has-text("Part 3")');
      const errShown = await waitUntil(async () => (await page.locator(".exam-bar .player .p-err").count()) > 0, 5000);
      await page.waitForTimeout(150);
      const toastTextExam = await page.evaluate(() => [...document.querySelectorAll(".toast, [role='alert'], [role='status']")].map((e) => e.textContent?.trim()).join(" | "));
      const errBtnText = errShown ? (await page.locator(".exam-bar .player .p-err").textContent())?.trim() : "";

      record("S2.1-exam-audio-fail-web-wording-no-pack",
        errShown && !toastTextExam.includes("题包"),
        { errShown, errBtnText, toastTextExam }
      );

      // Clear remaining failures and click retry (.p-err)
      state.failCounts["/media/listening/part3.wav"] = 0;
      const hitsBeforeRetry = state.mediaHits["/media/listening/part3.wav"] || 0;
      await page.click(".exam-bar .player .p-err");
      const recovered = await waitUntil(async () => {
        const errCnt = await page.locator(".exam-bar .player .p-err").count();
        const tel = await getAudioTelemetry(page);
        return errCnt === 0 && tel.latest?.duration > 11;
      }, 5000);
      await page.click(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.time > 0.3, 4000);
      const afterRetryTel = await getAudioTelemetry(page);

      record("S2.2-exam-audio-retry-recovers-and-plays",
        recovered && (state.mediaHits["/media/listening/part3.wav"] || 0) > hitsBeforeRetry && afterRetryTel.playingCount === 1 && afterRetryTel.latest?.time > 0.3 && afterRetryTel.latest?.rate === 1.2,
        { recovered, hitsBeforeRetry, hitsAfterRetry: state.mediaHits["/media/listening/part3.wav"], tel: afterRetryTel.latest }
      );
      await page.click(".exam-bar .player .pp"); // pause

      // Fill Part 3 answers: Q9 (correct: Patel), Q10 (wrong: A), Q11 (correct: harbour), Q12 (correct: 3)
      await page.fill("#q-9 input", "Patel");
      await page.click('#q-10 button.opt:has-text("Tram corridor")'); // wrong (right is B)
      await page.fill("#q-11 input", "harbour");
      await page.fill("#q-12 input", "3");

      // Submit exam -> go to ReviewView!
      await page.click("footer.exam-nav .finish");
      await page.waitForSelector(".modal-foot .btn.primary");
      await page.click(".modal-foot .btn.primary");
      await page.waitForURL(/#\/review\//, { timeout: 8000 });
      const revUrl = page.url();
      submittedResultId = (/\/review\/([^?]+)/.exec(revUrl) || [])[1] || "";
      // Dismiss "进入解析" modal (show answers)
      await page.waitForSelector(".modal-foot .btn.primary");
      await page.click(".modal-foot .btn.primary");
      await page.waitForSelector(".rv-player .pp");

      // =========================================================================
      // SCENARIO 4: ReviewView multi-Part listening tests
      // =========================================================================
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.duration > 7, 5000);
      const revInitPart = (await page.locator(".rv-bar .tag").textContent())?.trim();
      const revFocusCount = await page.locator(".rt-transcript .ts.focus").count();
      record("S4.1-review-opens-on-first-wrong-and-highlights",
        Boolean(submittedResultId) && revInitPart?.includes("Part 1") && revFocusCount >= 1,
        { submittedResultId, revInitPart, revFocusCount }
      );

      // Verify Q2 (wrong, Mrs. Oliver merged sentence 4-5) "播放答案句" jumps to sentence 4 start, plays, and stops at end!
      await page.click('.qcard.open .ans-play .btn');
      await page.waitForTimeout(350);
      const ansPlayStart = await getAudioTelemetry(page);
      const wordOnCount = await page.locator(".rt-transcript .w.on").count();
      // Wait for sentence 4-5 (span ~1.2s in 8s clip) to finish and auto-stop
      const autoStopped = await waitUntil(async () => (await getAudioTelemetry(page)).playingCount === 0, 4000);
      const ansPlayEnd = await getAudioTelemetry(page);
      record("S4.2-review-play-answer-sentence-and-autostop",
        ansPlayStart.latest?.time >= 2.5 && wordOnCount >= 1 && autoStopped && ansPlayEnd.latest?.time < 5.5,
        { startTime: ansPlayStart.latest?.time, wordOnCount, autoStopped, endTime: ansPlayEnd.latest?.time }
      );

      // Scrub into inter-sentence intro gap (0.2s, before sentence 0 at 0.6s) and press Play/Space:
      // MUST play from ~0.2s, NOT jump back to focusSi (~3s)!
      const rvScrubBox = await page.locator(".rv-player .scrub").boundingBox();
      await page.mouse.click(rvScrubBox.x + rvScrubBox.width * 0.025, rvScrubBox.y + rvScrubBox.height / 2);
      await page.waitForTimeout(100);
      const timeAtGap = (await getAudioTelemetry(page)).latest?.time;
      await page.click(".rv-player .pp");
      await page.waitForTimeout(250);
      const timeAfterPlayFromGap = (await getAudioTelemetry(page)).latest?.time;
      await page.click(".rv-player .pp"); // pause
      record("S4.3-review-scrub-gap-play-does-not-hijack-to-focus",
        timeAtGap < 0.5 && timeAfterPlayFromGap < 1.5,
        { timeAtGap, timeAfterPlayFromGap }
      );

      // Set rate 1.2x in ReviewView, then switch to Part 2 via bottom .part-pill!
      await page.selectOption(".rv-player select.rate >> nth=0", "1.2");
      await page.click('footer.rv-nav .part-pill:has-text("Part 2")');
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.src.includes("part2.wav") && (await getAudioTelemetry(page)).latest?.duration > 9, 5000);
      await page.waitForTimeout(150);
      const rvP2Tel = await getAudioTelemetry(page);
      const rvP2OpenQ = (await page.locator(".qcard.open .qno").textContent())?.trim();
      const rvP2FocusText = (await page.locator(".rt-transcript .ts.focus").first().textContent())?.trim();
      record("S4.4-review-switch-part2-syncs-wrong-q-transcript-audio-rate",
        rvP2OpenQ === "6" && rvP2Tel.latest?.src.includes("part2.wav") && rvP2Tel.playingCount === 0 && rvP2Tel.latest?.rate === 1.2 && Boolean(rvP2FocusText?.includes("audio guide desk")),
        { rvP2OpenQ, tel: rvP2Tel.latest, rvP2FocusText: rvP2FocusText?.slice(0, 60) }
      );

      // Slow-metadata race in ReviewView: delay part3.wav by 450ms, switch to Part 3, IMMEDIATELY click "播放答案句"!
      // Verify currentTime lands on Q10's answer sentence (~4.5-6.0s), NOT 0:00!
      state.delaysMs["/media/listening/part3.wav"] = 450;
      await page.click('footer.rv-nav .part-pill:has-text("Part 3")');
      await page.waitForSelector('.qcard.open .ans-play .btn');
      await page.click('.qcard.open .ans-play .btn');
      await waitUntil(async () => {
        const tel = await getAudioTelemetry(page);
        return tel.latest?.src.includes("part3.wav") && tel.latest?.readyState >= 1;
      }, 5000);
      await page.waitForTimeout(350);
      state.delaysMs["/media/listening/part3.wav"] = 0;
      const rvP3AnsTel = await getAudioTelemetry(page);
      await page.click(".rv-player .pp"); // pause if playing
      record("S4.5-review-play-answer-during-slow-metadata-lands-on-target",
        rvP3AnsTel.latest?.src.includes("part3.wav") && rvP3AnsTel.latest?.time >= 4.0,
        { tel: rvP3AnsTel.latest }
      );

      // Keyboard navigation in ReviewView: ArrowDown / ArrowUp / Space + Scrub keyboard
      await page.locator(".rv-scroll").click({ position: { x: 10, y: 10 } }).catch(() => {});
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(120);
      const curSiAfterDown = await page.locator(".rt-transcript .ts.cur").getAttribute("data-si");
      await page.keyboard.press("Space");
      await page.waitForTimeout(250);
      const spacePlaying = (await getAudioTelemetry(page)).playingCount;
      await page.keyboard.press("Space");
      await page.waitForTimeout(150);
      const spacePaused = (await getAudioTelemetry(page)).playingCount;
      record("S4.6-review-keyboard-arrows-and-space",
        curSiAfterDown !== null && spacePlaying === 1 && spacePaused === 0,
        { curSiAfterDown, spacePlaying, spacePaused }
      );

      // Audio failure & retry in ReviewView + Web wording check
      state.failCounts["/media/listening/part4.wav"] = 2;
      await page.click('footer.rv-nav .part-pill:has-text("Part 4")');
      const rvErrShown = await waitUntil(async () => (await page.locator(".rv-player .p-err").count()) > 0, 5000);
      await page.waitForTimeout(150);
      const rvToastText = await page.evaluate(() => [...document.querySelectorAll(".toast, [role='alert'], [role='status']")].map((e) => e.textContent?.trim()).join(" | "));
      record("S4.7-review-audio-fail-web-wording-no-pack",
        rvErrShown && !rvToastText.includes("题包"),
        { rvErrShown, rvToastText }
      );

      state.failCounts["/media/listening/part4.wav"] = 0;
      await page.click(".rv-player .p-err");
      const rvRecovered = await waitUntil(async () => (await page.locator(".rv-player .p-err").count()) === 0 && (await getAudioTelemetry(page)).latest?.duration > 8, 5000);
      await page.click(".rv-player .pp");
      await page.waitForTimeout(500);
      const rvAfterRetry = await getAudioTelemetry(page);
      await page.click(".rv-player .pp");
      record("S4.8-review-audio-retry-recovers-and-plays",
        rvRecovered && rvAfterRetry.playingCount === 1 && rvAfterRetry.latest?.src.includes("part4.wav") && rvAfterRetry.latest?.rate === 1.2,
        { rvRecovered, tel: rvAfterRetry.latest }
      );

      await context.close();
    }

    // =========================================================================
    // SCENARIO 3: Formal Mock Exam (auto_audio) rules + guidance reopen + no-replay
    // =========================================================================
    {
      state.guidanceEnabled = false;
      const { context, page } = await newContext({ width: 1280, height: 800 }, "regular");
      await page.goto(`${origin}/web/#/exam/listen-auto-fast?fresh=1`, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards");
      await page.click('.ts-card:has-text("自动播放")');
      await page.click(".modal-foot .btn.primary");
      await waitUntil(async () => {
        const tel = await getAudioTelemetry(page);
        return tel.playingCount === 1 && tel.latest?.time > 0.12;
      }, 5000);

      // Verify scrubber disabled and play button disabled while playing
      const ppDisabled = await page.locator(".exam-bar .player .pp").isDisabled();
      const scrubAriaDisabled = await page.locator(".exam-bar .player .scrub").getAttribute("aria-disabled");
      const beforeScrubT = (await getAudioTelemetry(page)).latest?.time;
      const sb = await page.locator(".exam-bar .player .scrub").boundingBox();
      await page.mouse.click(sb.x + sb.width * 0.9, sb.y + sb.height / 2);
      await page.waitForTimeout(80);
      const afterScrubT = (await getAudioTelemetry(page)).latest?.time;
      record("S3.1-auto-mode-blocks-scrub-and-disables-pp",
        ppDisabled && scrubAriaDisabled === "true" && (afterScrubT - beforeScrubT) < 0.6,
        { ppDisabled, scrubAriaDisabled, beforeScrubT, afterScrubT }
      );

      // Pause lock -> verify audio paused -> Resume -> continues playing
      await page.click('.exam-bar .right .bar-btn:has-text("暂停")');
      await page.waitForSelector(".pause-lock");
      const pausedTel = await getAudioTelemetry(page);
      await page.click(".pause-card .btn.primary");
      await page.waitForTimeout(250);
      const resumedTel = await getAudioTelemetry(page);
      record("S3.2-auto-mode-pause-lock-and-resume",
        pausedTel.playingCount === 0 && resumedTel.playingCount === 1,
        { pausedCount: pausedTel.playingCount, resumedCount: resumedTel.playingCount }
      );

      // Inject 1 failure on fast-part2 to verify toast "重新开始播放" (player.restart()) actually recovers!
      state.failCounts["/media/listening/fast-part2.wav"] = 1;
      const p2Err = await waitUntil(async () => (await page.locator(".exam-bar .player .p-err").count()) > 0, 5000);
      // Click toast action "重新开始播放"
      const restartBtn = page.locator('.toast button:has-text("重新开始播放")');
      const hasRestartToast = (await restartBtn.count()) > 0;
      if (hasRestartToast) await restartBtn.click();
      else await page.click(".exam-bar .player .p-err");
      const p2RecoveredAuto = await waitUntil(async () => {
        const tel = await getAudioTelemetry(page);
        return tel.latest?.src.includes("fast-part2.wav") && tel.playingCount === 1 && tel.latest?.time > 0.35;
      }, 5000);
      const p2ActivePart = (await page.locator(".part-band > b").textContent())?.trim();
      record("S3.3-auto-mode-error-restart-recovers-and-advances",
        p2Err && p2RecoveredAuto && p2ActivePart === "Part 2",
        { p2Err, hasRestartToast, p2RecoveredAuto, p2ActivePart }
      );

      // Wait for all 4 fast clips to complete -> "录音已全部播完" modal appears
      const allPlayedShown = await waitUntil(async () => (await page.locator('.modal:has-text("录音已全部播完")').count()) > 0, 12000);
      if (allPlayedShown) await page.click('.modal:has-text("录音已全部播完") button:has-text("继续答题")');
      await page.waitForTimeout(200);

      // Formal exam rule check: after allPlayed, clicking .pp OR Pause->Resume must NOT replay last clip!
      const ppDisabledAfterDone = await page.locator(".exam-bar .player .pp").isDisabled();
      if (!ppDisabledAfterDone) await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(300);
      const playingAfterPpClick = (await getAudioTelemetry(page)).playingCount;

      await page.click('.exam-bar .right .bar-btn:has-text("暂停")');
      await page.waitForSelector(".pause-lock");
      await page.click(".pause-card .btn.primary");
      await page.waitForTimeout(300);
      const playingAfterPauseResume = (await getAudioTelemetry(page)).playingCount;

      record("S3.4-auto-mode-no-replay-after-all-done",
        allPlayedShown && playingAfterPpClick === 0 && playingAfterPauseResume === 0,
        { allPlayedShown, ppDisabledAfterDone, playingAfterPpClick, playingAfterPauseResume }
      );
      await context.close();

      // S3.5: Guidance audio + auto_audio reopen alignment
      state.guidanceEnabled = true;
      state.guidanceDelayMs = 200;
      const gCtx = await newContext({ width: 1280, height: 800 }, "regular");
      const gPage = gCtx.page;
      await gPage.goto(`${origin}/web/#/exam/listen-auto-fast?fresh=1`, { waitUntil: "networkidle" });
      await gPage.waitForSelector(".ts-cards");
      await gPage.waitForTimeout(300); // let guidance load before start
      await gPage.click('.ts-card:has-text("自动播放")');
      await gPage.click(".modal-foot .btn.primary");
      // Wait until Part 1 main audio (idx 1 after intro at idx 0) is playing, then fast-forward to Part 2 (idx 3: intro=0, p1=1, endcheck1=2, p2=3)
      const reachedP2 = await waitUntil(async () => {
        const tel = await getAudioTelemetry(gPage);
        return tel.latest?.src.includes("fast-part2.wav") && tel.latest?.time > 0.3;
      }, 9000);
      // Save draft via pause/exit-save or wait for periodic save, then reload!
      await gPage.click(".exam-bar .exit-btn");
      await gPage.waitForSelector('.modal:has-text("退出练习？")');
      await gPage.click('.modal:has-text("退出练习？") .btn.primary');
      await gPage.waitForTimeout(300);
      await gPage.goto(`${origin}/web/#/exam/listen-auto-fast`, { waitUntil: "networkidle" });
      await gPage.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(gPage)).latest?.readyState >= 1, 5000);
      await gPage.waitForTimeout(250);
      const reopenGuidanceTel = await getAudioTelemetry(gPage);
      const reopenGuidancePart = (await gPage.locator(".part-band > b").textContent())?.trim();
      record("S3.5-auto-mode-guidance-reopen-resumes-same-clip",
        reachedP2 && reopenGuidancePart === "Part 2" && reopenGuidanceTel.latest?.src.includes("fast-part2.wav"),
        { reachedP2, reopenGuidancePart, tel: reopenGuidanceTel.latest }
      );
      state.guidanceEnabled = false;
      state.guidanceDelayMs = 0;
      await gCtx.context.close();
    }

    // =========================================================================
    // SCENARIO 5: Partial missing audio unit (Web wording + no old audio cross-talk)
    // =========================================================================
    {
      const { context, page } = await newContext({ width: 1280, height: 800 }, "regular");
      await page.goto(`${origin}/web/#/exam/listen-partial-missing?fresh=1`, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards");
      const autoCardText = (await page.locator('.ts-card:has-text("自动播放")').textContent())?.trim() || "";
      await page.click(".modal-foot .btn.primary"); // manual
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.duration > 7, 5000);
      // Play Part 1
      await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(400);
      const p1Playing = (await getAudioTelemetry(page)).playingCount;
      // Switch to Part 2 (which has NO audio!)
      await page.click('.part-band .seg button:has-text("Part 2")');
      await page.waitForTimeout(300);
      const p2NoAudioPlaying = (await getAudioTelemetry(page)).playingCount;
      // Even if user clicks Play on Part 2 (no audio), Part 1 MUST NOT play!
      const p2HasPp = await page.locator(".exam-bar .player .pp").count();
      if (p2HasPp && !(await page.locator(".exam-bar .player .pp").isDisabled())) {
        await page.click(".exam-bar .player .pp");
        await page.waitForTimeout(300);
      }
      const p2AfterClickPlaying = (await getAudioTelemetry(page)).playingCount;
      record("S5.1-exam-missing-part-audio-stops-old-audio",
        p1Playing === 1 && p2NoAudioPlaying === 0 && p2AfterClickPlaying === 0 && !autoCardText.includes("题包"),
        { autoCardText, p1Playing, p2NoAudioPlaying, p2AfterClickPlaying }
      );

      // Same check in ReviewView on rev-partial-1
      await page.goto(`${origin}/web/#/review/rev-partial-1`, { waitUntil: "networkidle" });
      await page.waitForSelector(".rv-player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.duration > 7, 5000);
      await page.click(".rv-player .pp");
      await page.waitForTimeout(350);
      const rvP1Play = (await getAudioTelemetry(page)).playingCount;
      await page.click('footer.rv-nav .part-pill:has-text("Part 2")');
      await page.waitForTimeout(250);
      const rvP2PlayBeforeClick = (await getAudioTelemetry(page)).playingCount;
      const rvP2HasPp = await page.locator(".rv-player .pp").count();
      if (rvP2HasPp && !(await page.locator(".rv-player .pp").isDisabled())) {
        await page.click(".rv-player .pp");
        await page.waitForTimeout(300);
      }
      const rvP2PlayAfterClick = (await getAudioTelemetry(page)).playingCount;
      record("S5.2-review-missing-part-audio-stops-old-audio",
        rvP1Play === 1 && rvP2PlayBeforeClick === 0 && rvP2PlayAfterClick === 0,
        { rvP1Play, rvP2PlayBeforeClick, rvP2PlayAfterClick }
      );
      await context.close();
    }

    // =========================================================================
    // SCENARIO 6: Multi-viewport layout, overlap, touch & screenshot matrix
    // =========================================================================
    const viewports = [
      { key: "320x640-xl", width: 320, height: 640, scale: "xl" },
      { key: "390x844-xl", width: 390, height: 844, scale: "xl" },
      { key: "640x320-xl-land", width: 640, height: 320, scale: "xl" },
      { key: "844x390-xl-land", width: 844, height: 390, scale: "xl" },
      { key: "1280x800-regular", width: 1280, height: 800, scale: "regular" },
      { key: "1280x800-xl", width: 1280, height: 800, scale: "xl" }
    ];

    for (const vp of viewports) {
      const { context, page } = await newContext({ width: vp.width, height: vp.height }, vp.scale);

      // ExamView layout
      await page.goto(`${origin}/web/#/exam/listen-multi-4p?fresh=1`, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards");
      await page.click(".modal-foot .btn.primary");
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.duration > 7, 5000);
      await page.waitForTimeout(150);
      const exM = await measureLayout(page, "exam");
      metrics[`exam-${vp.key}`] = exM;
      await page.screenshot({ path: join(OUT_DIR, `exam-${vp.key}.png`) });

      const minListenBodyH = vp.height <= 350 ? 100 : 180;
      const exOk =
        exM.docOverflow === 0 &&
        exM.clippedCount === 0 &&
        !exM.playerOverlapsBody &&
        !exM.playerOverlapsNav &&
        !exM.bodyOverlapsNav &&
        !exM.playerClippedRight &&
        exM.scrubUsableWidth >= 48 &&
        exM.listenBodyHeight >= minListenBodyH;

      record(`S6-exam-${vp.key}`, exOk, {
        docOverflow: exM.docOverflow,
        clippedCount: exM.clippedCount,
        scrubW: exM.scrubUsableWidth,
        listenBodyH: exM.listenBodyHeight,
        playerH: exM.player?.height,
        barH: exM.bar?.height,
        overlaps: { pb: exM.playerOverlapsBody, pn: exM.playerOverlapsNav, bn: exM.bodyOverlapsNav }
      });

      // On 320x640 xl, also capture ExamView audio-error state to check .p-err doesn't overflow/clip!
      if (vp.key === "320x640-xl") {
        state.failCounts["/media/listening/part2.wav"] = 2;
        await page.click('.part-band .seg button:has-text("Part 2")');
        await waitUntil(async () => (await page.locator(".exam-bar .player .p-err").count()) > 0, 5000);
        await page.waitForTimeout(150);
        const exErrM = await measureLayout(page, "exam");
        metrics["exam-320x640-xl-error"] = exErrM;
        await page.screenshot({ path: join(OUT_DIR, "exam-320x640-xl-error.png") });
        state.failCounts["/media/listening/part2.wav"] = 0;
        record("S6-exam-320x640-xl-error",
          exErrM.docOverflow === 0 && exErrM.clippedCount === 0 && !exErrM.playerClippedRight,
          { docOverflow: exErrM.docOverflow, clippedCount: exErrM.clippedCount, clipped: exErrM.clipped, scrubW: exErrM.scrubUsableWidth }
        );
      }

      // ReviewView layout (multi-Part listening)
      await page.goto(`${origin}/web/#/review/${submittedResultId}`, { waitUntil: "networkidle" });
      await page.waitForSelector(".rv-player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.duration > 7, 5000);
      await page.waitForTimeout(180);
      const rvM = await measureLayout(page, "review");
      metrics[`review-${vp.key}`] = rvM;
      await page.screenshot({ path: join(OUT_DIR, `review-${vp.key}.png`) });

      const minRvScrollH = vp.height <= 400 ? 130 : 180;
      const passageOverflowTol = rvM.rvPassageScrollVsClient?.overflowBelowPassage ?? 0;
      const rvOk =
        rvM.docOverflow === 0 &&
        rvM.clippedCount === 0 &&
        !rvM.playerOverlapsTranscript &&
        !rvM.playerOverlapsCards &&
        !rvM.playerOverlapsNav &&
        !rvM.scrollOverlapsNav &&
        rvM.scrubUsableWidth >= 60 &&
        rvM.rvScrollHeight >= minRvScrollH &&
        passageOverflowTol <= 2;

      record(`S6-review-${vp.key}`, rvOk, {
        docOverflow: rvM.docOverflow,
        clippedCount: rvM.clippedCount,
        clipped: rvM.clipped,
        scrubW: rvM.scrubUsableWidth,
        rvScrollH: rvM.rvScrollHeight,
        playerH: rvM.player?.height,
        overflowBelowPassage: passageOverflowTol,
        overlaps: { pt: rvM.playerOverlapsTranscript, pc: rvM.playerOverlapsCards, pn: rvM.playerOverlapsNav, sn: rvM.scrollOverlapsNav }
      });

      // On 320x640 xl, scroll ReviewView down to verify wrong cards, "播放答案句" button, and bottom nav are reachable
      if (vp.key === "320x640-xl") {
        await page.evaluate(() => {
          const r = document.querySelector(".review");
          if (r) r.scrollTop = r.scrollHeight;
        });
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(OUT_DIR, "review-320x640-xl-scrolled.png") });
        const navVisible = await page.evaluate(() => {
          const nav = document.querySelector("footer.rv-nav");
          const playAns = document.querySelector(".ans-play .btn");
          const nr = nav?.getBoundingClientRect();
          const pr = playAns?.getBoundingClientRect();
          return {
            navInView: Boolean(nr && nr.top < window.innerHeight && nr.bottom <= window.innerHeight + 2 && nr.width > 0),
            hasAnsPlayBtn: Boolean(pr && pr.width > 0 && pr.height > 0)
          };
        });
        record("S6-review-320x640-xl-bottom-reachable",
          navVisible.navInView && navVisible.hasAnsPlayBtn,
          navVisible
        );
      }

      await context.close();
    }

    record("G1-zero-external-requests", externalRequests.length === 0, { externalRequests });
    record("G2-zero-page-errors", pageErrors.length === 0, { pageErrors });
  } finally {
    await browser.close();
    server.close();
  }

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.filter((c) => !c.ok).length;
  const summary = {
    timestamp: new Date().toISOString(),
    passed,
    failed,
    total: checks.length,
    checks
  };
  writeFileSync(join(OUT_DIR, "results.json"), JSON.stringify(summary, null, 2), "utf8");
  writeFileSync(join(OUT_DIR, "metrics.json"), JSON.stringify(metrics, null, 2), "utf8");

  console.log(`\n=== SUMMARY: ${passed}/${checks.length} PASS, ${failed} FAIL ===`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
