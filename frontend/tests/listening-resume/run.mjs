#!/usr/bin/env node
/**
 * 37-listening-resume: Real Vue + Real Local Headless Chromium Listening Resume Suite
 *
 * Empirically verifies & regresses listening draft resume across:
 * - R1: auto_audio Part 2 saved with intro+endcheck1 -> server removes intro+endcheck1 -> resumes Part 2 (not Part 4)
 * - R2: auto_audio Part 3 saved with intro+endcheck1+endcheck2 -> guidance-audios 503 on reopen -> resumes Part 3 (not Part 1)
 * - R3: auto_audio Part 3 saved when guidance-audios failed (503) -> guidance recovers on reopen -> resumes Part 3 (not Part 1 endcheck)
 * - R4: auto_audio saved during Part 2 endcheck -> endcheck2 removed on reopen -> degrades safely to Part 3 at 0s (no Part 2 replay)
 * - R5: auto_audio formal mock finished (allDone) -> save & reopen (even after outro removed) -> NO replay allowed
 * - R6: auto_audio saved during outro -> outro removed on reopen -> degrades to allDone (NO Part 4 replay)
 * - R7: Legacy {idx, time} drafts (without kind/partId) under guidance failure -> safe Part 2 & Part 3 recovery
 * - R8: Manual multi-Part resume when missing Part 2 audio is restored + HTTP 503 retry preserving seek position + Submit -> ReviewView multi-Part
 * - R9: Narrow screen 320x640 xl resumed Part 2, resumed allDone, and ReviewView multi-Part layout & screenshots
 * - Security/Privacy: draft.media never persists URLs or auth metadata
 * - Loopback-only, synthetic PCM WAV, zero external requests, zero pageErrors, zero GPU.
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSyntheticWav, serveBufferWithRange } from "../listening-multipart/wav.mjs";
import { buildMultiPartListeningData, gradeSubmission } from "../listening-multipart/fixtures.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");

const TMP_ROOT = resolve(process.env.TMPDIR || join(WORK_ROOT, "t37"));
const DIST_DIR = resolve(process.env.RESUME_DIST_DIR || join(TMP_ROOT, "dist-web"));
const OUT_DIR = resolve(process.env.RESUME_EVIDENCE_DIR || join(WORK_ROOT, "jobs/37-listening-resume/evidence"));
const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");

process.env.TMPDIR = TMP_ROOT;
mkdirSync(TMP_ROOT, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
    "/home/liuyibo/.cache/ms-playwright/chromium_headless_shell-1255/chrome-linux64/chrome",
    "/home/liuyibo/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome"
  ].filter(Boolean);
  for (const p of candidates) if (existsSync(p)) return p;
  throw new Error("No local Chromium executable found.");
}

function buildWebAppIfNeeded() {
  if (process.env.RESUME_SKIP_BUILD === "1" && existsSync(join(DIST_DIR, "index.html"))) {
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
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(buf.length)
  });
  res.end(buf);
}

function assertNoSensitiveMedia(media) {
  const raw = JSON.stringify(media ?? {});
  const forbidden = /(https?:\/\/|\/media\/|media:|\.wav|\.mp3|token|bearer|cookie|session|auth|phone|138000)/i;
  return !forbidden.test(raw);
}

function createLoopbackServer() {
  // Fast 4-Part unit for auto_audio resume testing (1.8s per part, 0.9s guidance clips)
  const autoData = buildMultiPartListeningData({ durations: [1.8, 1.8, 1.8, 1.8], missingPart2Audio: false });
  autoData.exam.unitId = "listen-resume-auto";
  autoData.exam.title = "Synthetic Resume Auto Listening";
  autoData.exam.parts.forEach((p, idx) => {
    p.id = `lra-${idx + 1}`;
    p.audioUrl = `media:listening/r-part${idx + 1}.wav`;
    p.partEndCheckAudioEnabled = idx < 3;
  });

  // Manual 4-Part unit whose Part 2 audio can be toggled missing <-> restored dynamically
  const manualFullData = buildMultiPartListeningData({ durations: [8, 10, 12, 9], missingPart2Audio: false });
  manualFullData.exam.unitId = "listen-resume-manual";
  manualFullData.exam.title = "Synthetic Resume Manual Listening";
  manualFullData.exam.parts.forEach((p, idx) => {
    p.id = `lrm-${idx + 1}`;
  });
  const manualTranslations = {};
  for (let i = 0; i < 4; i++) {
    manualTranslations[`lrm-${i + 1}`] = manualFullData.translationsByPart[`lp-${i + 1}`] || [];
  }

  const wavs = {
    "/media/listening/r-part1.wav": createSyntheticWav({ durationSec: 1.8, freqHz: 330 }),
    "/media/listening/r-part2.wav": createSyntheticWav({ durationSec: 2.2, freqHz: 440 }),
    "/media/listening/r-part3.wav": createSyntheticWav({ durationSec: 2.2, freqHz: 554 }),
    "/media/listening/r-part4.wav": createSyntheticWav({ durationSec: 1.8, freqHz: 660 }),
    "/media/listening/intro.wav": createSyntheticWav({ durationSec: 0.9, freqHz: 262 }),
    "/media/listening/endcheck1.wav": createSyntheticWav({ durationSec: 0.9, freqHz: 349 }),
    "/media/listening/endcheck2.wav": createSyntheticWav({ durationSec: 1.1, freqHz: 392 }),
    "/media/listening/endcheck3.wav": createSyntheticWav({ durationSec: 0.8, freqHz: 494 }),
    "/media/listening/outro.wav": createSyntheticWav({ durationSec: 1.1, freqHz: 523 }),
    "/media/listening/part1.wav": createSyntheticWav({ durationSec: 8, freqHz: 330 }),
    "/media/listening/part2.wav": createSyntheticWav({ durationSec: 10, freqHz: 440 }),
    "/media/listening/part3.wav": createSyntheticWav({ durationSec: 12, freqHz: 554 }),
    "/media/listening/part4.wav": createSyntheticWav({ durationSec: 9, freqHz: 660 })
  };

  const state = {
    guidanceMode: "full", // "full" | "none" | "fail503" | "no_intro_ec1" | "no_ec2" | "no_outro"
    guidanceDelayMs: 0,
    manualMissingPart2: false,
    failCounts: {},
    delaysMs: {},
    mediaHits: {},
    reviews: new Map(),
    records: new Map(),
    resultSeq: 1
  };

  function currentGuidanceClips() {
    const all = [
      { slotType: "unit_intro", audioUrl: "media:listening/intro.wav", enabled: true },
      { slotType: "part_end_check", partNumber: 1, audioUrl: "media:listening/endcheck1.wav", enabled: true },
      { slotType: "part_end_check", partNumber: 2, audioUrl: "media:listening/endcheck2.wav", enabled: true },
      { slotType: "part_end_check", partNumber: 3, audioUrl: "media:listening/endcheck3.wav", enabled: true },
      { slotType: "unit_outro", audioUrl: "media:listening/outro.wav", enabled: true }
    ];
    if (state.guidanceMode === "full") return all;
    if (state.guidanceMode === "none") return [];
    if (state.guidanceMode === "no_intro_ec1") {
      return all.filter((c) => c.slotType !== "unit_intro" && !(c.slotType === "part_end_check" && c.partNumber === 1));
    }
    if (state.guidanceMode === "no_ec2") {
      return all.filter((c) => !(c.slotType === "part_end_check" && c.partNumber === 2));
    }
    if (state.guidanceMode === "no_outro") {
      return all.filter((c) => c.slotType !== "unit_outro");
    }
    return [];
  }

  function currentManualExam() {
    return {
      ...manualFullData.exam,
      parts: manualFullData.exam.parts.map((p, idx) => ({
        ...p,
        audioUrl: idx === 1 && state.manualMissingPart2 ? "" : p.audioUrl
      }))
    };
  }

  const server = createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = u.pathname;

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

    if (pathname.startsWith("/web/api/")) {
      const apiPath = pathname.slice("/web/api".length);
      if (apiPath === "/v1/auth/me") {
        sendJson(res, 200, {
          user: { id: 37, phone: "13800000037", email: null, legacyCodeBound: false, activeSessions: 1 },
          quota: { resetAt: new Date(Date.now() + 86400000).toISOString(), boost: 1, features: {} }
        });
        return;
      }
      if (apiPath === "/v1/web/boot") {
        sendJson(res, 200, {
          at: new Date().toISOString(),
          uid: "37",
          responses: {
            "/v1/auth/me": {
              status: 200,
              body: {
                user: { id: 37, phone: "13800000037", email: null, legacyCodeBound: false, activeSessions: 1 },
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
        if (state.guidanceMode === "fail503") {
          sendJson(res, 503, { code: "503", msg: "guidance service unavailable" });
          return;
        }
        sendJson(res, 200, { code: "200", data: { clips: currentGuidanceClips() } });
        return;
      }
      const examMatch = /^\/practice\/v1\/units\/([^/]+)\/exam$/.exec(apiPath);
      if (examMatch) {
        const uid = decodeURIComponent(examMatch[1]);
        if (uid === "listen-resume-auto") { sendJson(res, 200, { code: "200", data: autoData.exam }); return; }
        if (uid === "listen-resume-manual") { sendJson(res, 200, { code: "200", data: currentManualExam() }); return; }
        sendJson(res, 404, { code: "404", msg: "Unit not found" });
        return;
      }
      if (apiPath === "/practice/v1/attempts" && req.method === "POST") {
        const body = await readBody(req);
        const rid = `rev-37-${state.resultSeq++}`;
        const srcExam = body.unitId === "listen-resume-auto" ? autoData.exam : currentManualExam();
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
        const list = manualTranslations[pid] || [];
        sendJson(res, 200, { code: "200", data: { hasTranslations: list.length > 0, translations: list } });
        return;
      }
      if (apiPath.startsWith("/local/vocab/")) {
        sendJson(res, 200, { code: "200", data: { annotations: [], sentences: [], words: [], available: true } });
        return;
      }
      if (apiPath === "/practice/v1/me/part-attempts") {
        sendJson(res, 200, { code: "200", data: { list: [], total: 0, hasMore: false } });
        return;
      }
      sendJson(res, 200, { code: "200", data: {} });
      return;
    }

    let rel = pathname;
    if (rel === "/" || rel === "/web" || rel === "/web/") rel = "/web/index.html";
    if (rel.startsWith("/web/")) {
      const sub = rel.slice("/web/".length);
      const fp = resolve(DIST_DIR, sub);
      if (fp.startsWith(DIST_DIR) && existsSync(fp)) {
        const content = readFileSync(fp);
        const ext = extname(fp);
        res.writeHead(200, {
          "Content-Type": MIME[ext] || "application/octet-stream",
          "Cache-Control": "no-store",
          "Content-Length": String(content.length)
        });
        res.end(content);
        return;
      }
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found: " + pathname);
  });

  return { server, state };
}

async function waitUntil(fn, timeoutMs = 8000, intervalMs = 60) {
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
      readyState: a.readyState,
      errorCode: a.error ? a.error.code : null
    }));
    const active = list.filter((x) => x.hasSrcAttr && x.src);
    const playing = list.filter((x) => !x.paused && !x.ended && x.hasSrcAttr && x.src);
    const latest = active[active.length - 1] || list[list.length - 1] || null;
    return { total: list.length, activeCount: active.length, playingCount: playing.length, latest };
  });
}

async function readStoredDraft(page, unitId) {
  return page.evaluate((uid) => {
    const raw = localStorage.getItem(`trainer.exam.v1:${uid}`);
    return raw ? JSON.parse(raw) : null;
  }, unitId);
}

async function getToastsText(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll(".toast, [role='alert'], [role='status']")]
      .map((e) => e.textContent?.trim())
      .filter(Boolean)
      .join(" | ")
  );
}

async function measureNarrowLayout(page, mode) {
  return page.evaluate((kind) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));
    const rectOf = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const overlaps = (a, b) => {
      if (!a || !b) return false;
      return (Math.min(a.right, b.right) - Math.max(a.left, b.left)) > 2 && (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) > 2;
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
        clipped.push({ tag: el.tagName, cls: el.className, text: (el.textContent || "").trim().slice(0, 24), left: Math.round(r.left), right: Math.round(r.right), vw });
      }
    }
    if (kind === "exam") {
      const player = rectOf(".exam-bar .player");
      const body = rectOf(".listen-body");
      const nav = rectOf("footer.exam-nav");
      return {
        vw, vh, docOverflow, clippedCount: clipped.length, clipped,
        playerOverlapsBody: overlaps(player, body),
        bodyOverlapsNav: overlaps(body, nav),
        listenBodyHeight: body?.height || 0
      };
    }
    const player = rectOf(".rv-player");
    const scrub = rectOf(".rv-player .scrub");
    const scroll = rectOf(".rv-scroll");
    const nav = rectOf("footer.rv-nav");
    return {
      vw, vh, docOverflow, clippedCount: clipped.length, clipped,
      playerOverlapsScroll: overlaps(player, scroll),
      scrollOverlapsNav: overlaps(scroll, nav),
      scrubW: scrub?.width || 0,
      rvScrollHeight: scroll?.height || 0
    };
  }, mode);
}

async function readInputIfPresent(page, sel) {
  const loc = page.locator(sel);
  if ((await loc.count()) === 0) return null;
  return loc.inputValue();
}

async function seedLocalDraftAndOpen(page, origin, unitId, draftObj) {
  await page.goto(`${origin}/web/#/library`, { waitUntil: "load" });
  await page.waitForSelector(".lib, .sb, .app, main", { timeout: 8000 });
  await page.waitForTimeout(300);
  await page.evaluate(([uid, obj]) => {
    localStorage.setItem(`trainer.exam.v1:${uid}`, JSON.stringify(obj));
  }, [unitId, draftObj]);
  await page.goto(`${origin}/web/#/exam/${unitId}`, { waitUntil: "load" });
}

async function exitAndSave(page) {
  await page.click(".exam-bar .exit-btn");
  await page.waitForSelector('.modal:has-text("退出练习？")');
  await page.click('.modal:has-text("退出练习？") .btn.primary');
  await page.waitForURL(/#\/library/, { timeout: 6000 });
  await page.waitForTimeout(150);
}

async function main() {
  buildWebAppIfNeeded();
  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const exe = findChromiumExecutable();

  const { server, state } = createLoopbackServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  console.log(`[server] loopback running at ${origin}`);

  const checks = [];
  const externalRequests = [];
  const pageErrors = [];

  function record(id, ok, detail) {
    checks.push({ id, ok: Boolean(ok), detail });
    console.log(`[${ok ? "PASS" : "FAIL"}] ${id} :: ${JSON.stringify(detail)}`);
  }

  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"]
  });

  async function newContext(viewport = { width: 1280, height: 800 }, textScale = "regular") {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    await context.addInitScript((scale) => {
      try {
        localStorage.setItem("trainer.debug", "1");
        localStorage.setItem("trainer.web.signedIn", "1");
        localStorage.setItem("trainer.web.uid", "37");
        localStorage.setItem("trainer.draft.owner.v1", "acct:37");
        localStorage.setItem("trainer.prefs.v1", JSON.stringify({ theme: "light", textScale: scale }));
        document.documentElement.dataset.textScale = scale;
      } catch { /* ignore */ }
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

  try {
    // =========================================================================
    // R1: auto_audio Part 2 saved with intro+endcheck1 -> server removes intro & endcheck1 -> resumes Part 2
    // =========================================================================
    {
      state.records.clear();
      state.guidanceMode = "full";
      state.guidanceDelayMs = 120;
      const { context, page } = await newContext();
      await page.goto(`${origin}/web/#/exam/listen-resume-auto?fresh=1`, { waitUntil: "load" });
      await page.waitForSelector(".ts-cards");
      await page.click('.ts-card:has-text("自动播放")');
      await page.click(".modal-foot .btn.primary");

      // Wait until Part 2 main audio (idx 3: intro=0, p1=1, ec1=2, p2=3) is playing past 0.5s
      const reachedP2 = await waitUntil(async () => {
        const tel = await getAudioTelemetry(page);
        return tel.latest?.src.includes("r-part2.wav") && tel.latest?.time > 0.5;
      }, 10000);
      await page.fill("#q-5 input", "1892");
      await exitAndSave(page);

      const savedDraft = await readStoredDraft(page, "listen-resume-auto");
      const mediaSafe = assertNoSensitiveMedia(savedDraft?.media);

      // Server removes intro + endcheck1 -> plan shifts left by 2 (p2 moves from idx 3 to idx 1!)
      state.guidanceMode = "no_intro_ec1";
      await page.goto(`${origin}/web/#/exam/listen-resume-auto`, { waitUntil: "load" });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(200);

      const reopenTel = await getAudioTelemetry(page);
      const reopenPart = (await page.locator(".part-band > b").textContent())?.trim();
      const q5Val = await readInputIfPresent(page, "#q-5 input");
      const toastText = await getToastsText(page);

      // Click Play -> must continue playing Part 2 (not Part 4!)
      await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(250);
      const playingTel = await getAudioTelemetry(page);

      record("R1-auto-part2-guidance-removed-resumes-part2",
        reachedP2 &&
        mediaSafe &&
        reopenPart === "Part 2" &&
        reopenTel.latest?.src.includes("r-part2.wav") &&
        reopenTel.latest?.time >= 0.4 &&
        reopenTel.playingCount === 0 &&
        q5Val === "1892" &&
        playingTel.playingCount === 1 &&
        playingTel.latest?.src.includes("r-part2.wav"),
        { reachedP2, savedMedia: savedDraft?.media, mediaSafe, reopenPart, reopenTel: reopenTel.latest, q5Val, toastText, playingTel: playingTel.latest }
      );
      await context.close();
    }

    // =========================================================================
    // R2: auto_audio Part 3 saved with full guidance (idx 5) -> guidance-audios 503 on reopen -> resumes Part 3
    // =========================================================================
    {
      state.records.clear();
      state.guidanceMode = "full";
      state.guidanceDelayMs = 80;
      const { context, page } = await newContext();
      await page.goto(`${origin}/web/#/exam/listen-resume-auto?fresh=1`, { waitUntil: "load" });
      await page.waitForSelector(".ts-cards");
      await page.click('.ts-card:has-text("自动播放")');
      await page.click(".modal-foot .btn.primary");

      // Speed up playback slightly? No, auto_audio is 1.0x default, wait or jump via player rate 1.3x to reach Part 3 fast
      await page.waitForSelector(".exam-bar .player select.rate");
      await page.selectOption(".exam-bar .player select.rate", "1.3");
      const reachedP3 = await waitUntil(async () => {
        const tel = await getAudioTelemetry(page);
        return tel.latest?.src.includes("r-part3.wav") && tel.latest?.time > 0.5;
      }, 15000);
      await page.fill("#q-9 input", "Patel");
      await exitAndSave(page);

      const savedDraft = await readStoredDraft(page, "listen-resume-auto");
      const mediaSafe = assertNoSensitiveMedia(savedDraft?.media);

      // Server guidance-audios now FAILS with 503 -> plan shrinks from 9 clips to 4 clips!
      state.guidanceMode = "fail503";
      await page.goto(`${origin}/web/#/exam/listen-resume-auto`, { waitUntil: "load" });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(200);

      const reopenTel = await getAudioTelemetry(page);
      const reopenPart = (await page.locator(".part-band > b").textContent())?.trim();
      const q9Val = await readInputIfPresent(page, "#q-9 input");
      await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(250);
      const playTel = await getAudioTelemetry(page);

      record("R2-auto-part3-guidance-503-resumes-part3",
        reachedP3 &&
        mediaSafe &&
        reopenPart === "Part 3" &&
        reopenTel.latest?.src.includes("r-part3.wav") &&
        reopenTel.latest?.time >= 0.4 &&
        q9Val === "Patel" &&
        playTel.playingCount === 1 &&
        playTel.latest?.src.includes("r-part3.wav"),
        { reachedP3, savedMedia: savedDraft?.media, mediaSafe, reopenPart, reopenTel: reopenTel.latest, q9Val, playTel: playTel.latest }
      );
      await context.close();
    }

    // =========================================================================
    // R3: auto_audio Part 3 saved when guidance-audios 503 (idx 2) -> guidance recovers full on reopen -> resumes Part 3
    // =========================================================================
    {
      state.records.clear();
      state.guidanceMode = "fail503";
      state.guidanceDelayMs = 80;
      const { context, page } = await newContext();
      await page.goto(`${origin}/web/#/exam/listen-resume-auto?fresh=1`, { waitUntil: "load" });
      await page.waitForSelector(".ts-cards");
      await page.click('.ts-card:has-text("自动播放")');
      await page.click(".modal-foot .btn.primary");
      await page.waitForSelector(".exam-bar .player select.rate");
      await page.selectOption(".exam-bar .player select.rate", "1.3");

      const reachedP3 = await waitUntil(async () => {
        const tel = await getAudioTelemetry(page);
        return tel.latest?.src.includes("r-part3.wav") && tel.latest?.time > 0.5;
      }, 12000);
      await page.fill("#q-9 input", "Patel");
      await exitAndSave(page);

      const savedDraft = await readStoredDraft(page, "listen-resume-auto");

      // Server guidance-audios recovers with full 9 clips -> old idx 2 would hit endcheck1!
      state.guidanceMode = "full";
      await page.goto(`${origin}/web/#/exam/listen-resume-auto`, { waitUntil: "load" });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(200);

      const reopenTel = await getAudioTelemetry(page);
      const reopenPart = (await page.locator(".part-band > b").textContent())?.trim();
      const q9Val = await readInputIfPresent(page, "#q-9 input");
      await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(250);
      const playTel = await getAudioTelemetry(page);

      record("R3-auto-part3-guidance-added-resumes-part3",
        reachedP3 &&
        reopenPart === "Part 3" &&
        reopenTel.latest?.src.includes("r-part3.wav") &&
        reopenTel.latest?.time >= 0.4 &&
        q9Val === "Patel" &&
        playTel.playingCount === 1 &&
        playTel.latest?.src.includes("r-part3.wav"),
        { reachedP3, savedMedia: savedDraft?.media, reopenPart, reopenTel: reopenTel.latest, q9Val, playTel: playTel.latest }
      );
      await context.close();
    }

    // =========================================================================
    // R4: auto_audio saved during Part 2 endcheck -> endcheck2 removed on reopen -> degrades safely to Part 3 (no Part 2 replay)
    // =========================================================================
    {
      state.records.clear();
      state.guidanceMode = "full";
      state.guidanceDelayMs = 50;
      const { context, page } = await newContext();
      await page.goto(`${origin}/web/#/exam/listen-resume-auto?fresh=1`, { waitUntil: "load" });
      await page.waitForSelector(".ts-cards");
      await page.click('.ts-card:has-text("自动播放")');
      await page.click(".modal-foot .btn.primary");
      await page.waitForSelector(".exam-bar .player select.rate");
      await page.selectOption(".exam-bar .player select.rate", "1.3");

      const reachedEc2 = await waitUntil(async () => {
        const tel = await getAudioTelemetry(page);
        return tel.latest?.src.includes("endcheck2.wav") && tel.latest?.time > 0.12;
      }, 15000);
      await page.fill("#q-5 input", "1892");
      await exitAndSave(page);

      const savedDraft = await readStoredDraft(page, "listen-resume-auto");

      // Server removes endcheck2 -> must degrade to Part 3 at 0s, NOT replay Part 2!
      state.guidanceMode = "no_ec2";
      await page.goto(`${origin}/web/#/exam/listen-resume-auto`, { waitUntil: "load" });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(200);

      const reopenTel = await getAudioTelemetry(page);
      const reopenPart = (await page.locator(".part-band > b").textContent())?.trim();
      await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(250);
      const playTel = await getAudioTelemetry(page);

      record("R4-auto-endcheck2-removed-degrades-to-part3-no-part2-replay",
        reachedEc2 &&
        reopenPart === "Part 3" &&
        reopenTel.latest?.src.includes("r-part3.wav") &&
        reopenTel.latest?.time < 0.25 &&
        playTel.playingCount === 1 &&
        playTel.latest?.src.includes("r-part3.wav"),
        { reachedEc2, savedMedia: savedDraft?.media, reopenPart, reopenTel: reopenTel.latest, playTel: playTel.latest }
      );
      await context.close();
    }

    // =========================================================================
    // R5 & R6: Formal mock finished (allDone) & outro-removed -> reopen MUST NOT allow replay
    // =========================================================================
    {
      state.records.clear();
      state.guidanceMode = "no_intro_ec1"; // fewer clips so it finishes faster while still having outro!
      state.guidanceDelayMs = 40;
      const { context, page } = await newContext();
      await page.goto(`${origin}/web/#/exam/listen-resume-auto?fresh=1`, { waitUntil: "load" });
      await page.waitForSelector(".ts-cards");
      await page.click('.ts-card:has-text("自动播放")');
      await page.click(".modal-foot .btn.primary");
      await page.waitForSelector(".exam-bar .player select.rate");
      await page.selectOption(".exam-bar .player select.rate", "1.3");

      const allPlayedShown = await waitUntil(async () => (await page.locator('.modal:has-text("录音已全部播完")').count()) > 0, 20000);
      if (allPlayedShown) await page.click('.modal:has-text("录音已全部播完") button:has-text("继续答题")');
      await page.fill("#q-13 input", "clay");
      await exitAndSave(page);

      const savedDoneDraft = await readStoredDraft(page, "listen-resume-auto");
      const doneMediaSafe = assertNoSensitiveMedia(savedDoneDraft?.media);

      // Remove outro (and fail guidance) before reopening!
      state.guidanceMode = "fail503";
      await page.goto(`${origin}/web/#/exam/listen-resume-auto`, { waitUntil: "load" });
      await page.waitForSelector(".exam-bar .player .pp");
      await page.waitForTimeout(300);

      const ppDisabled = await page.locator(".exam-bar .player .pp").isDisabled();
      if (!ppDisabled) await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(250);
      const playingAfterPp = (await getAudioTelemetry(page)).playingCount;

      await page.click('.exam-bar .right .bar-btn:has-text("暂停")');
      await page.waitForSelector(".pause-lock");
      await page.click(".pause-card .btn.primary");
      await page.waitForTimeout(250);
      const playingAfterPause = (await getAudioTelemetry(page)).playingCount;
      const q13Val = await readInputIfPresent(page, "#q-13 input");
      const doneToast = await getToastsText(page);

      record("R5-auto-alldone-reopen-forbids-replay-even-without-outro",
        allPlayedShown &&
        savedDoneDraft?.media?.done === true &&
        doneMediaSafe &&
        ppDisabled &&
        playingAfterPp === 0 &&
        playingAfterPause === 0 &&
        q13Val === "clay",
        { allPlayedShown, savedMedia: savedDoneDraft?.media, doneMediaSafe, ppDisabled, playingAfterPp, playingAfterPause, q13Val, doneToast }
      );

      // R6: Seed a draft saved mid-outro (kind: "outro", done not yet true), then outro removed on reopen -> allDone, NO Part 4 replay!
      state.records.clear();
      state.guidanceMode = "no_outro";
      const nowR6 = Date.now();
      await seedLocalDraftAndOpen(page, origin, "listen-resume-auto", {
        v: 1,
        unitId: "listen-resume-auto",
        channel: "listening",
        title: "Synthetic Resume Auto Listening",
        answers: { "13": "clay", "16": "photogrammetry" },
        bookmarks: {},
        annotations: [],
        partIdx: 3,
        currentQ: "16",
        timer: { mode: "auto_audio", durationMin: 60, startedAt: nowR6 - 120000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
        savedAt: nowR6 - 2000,
        media: { idx: 8, time: 0.5, kind: "outro" }
      });
      await page.waitForSelector(".exam-bar .player .pp");
      await page.waitForTimeout(250);
      const outroPpDisabled = await page.locator(".exam-bar .player .pp").isDisabled();
      if (!outroPpDisabled) await page.click(".exam-bar .player .pp");
      await page.waitForTimeout(250);
      const outroPlaying = (await getAudioTelemetry(page)).playingCount;
      const q16Val = await readInputIfPresent(page, "#q-16 input");

      record("R6-auto-outro-removed-degrades-to-alldone-no-part4-replay",
        outroPpDisabled && outroPlaying === 0 && q16Val === "photogrammetry",
        { outroPpDisabled, outroPlaying, q16Val }
      );
      await context.close();
    }

    // =========================================================================
    // R7: Legacy { idx, time } drafts (no kind/partId) under guidance failure
    // =========================================================================
    {
      state.records.clear();
      state.guidanceMode = "fail503";
      const { context, page } = await newContext();
      // R7a: Legacy Part 2 draft saved when guidance was on (idx: 3, partIdx: 1) -> guidance 503 (plan len 4) -> must resume Part 2, NOT Part 4!
      const nowR7a = Date.now();
      await seedLocalDraftAndOpen(page, origin, "listen-resume-auto", {
        v: 1,
        unitId: "listen-resume-auto",
        channel: "listening",
        title: "Synthetic Resume Auto Listening",
        answers: { "5": "1892" },
        bookmarks: {},
        annotations: [],
        partIdx: 1,
        currentQ: "5",
        timer: { mode: "auto_audio", durationMin: 60, startedAt: nowR7a - 60000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
        savedAt: nowR7a - 2000,
        media: { idx: 3, time: 0.7 }
      });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(200);
      const legP2Tel = await getAudioTelemetry(page);
      const legP2Part = (await page.locator(".part-band > b").textContent())?.trim();
      const legQ5 = await readInputIfPresent(page, "#q-5 input");

      record("R7a-legacy-draft-part2-guidance-503-recovers-part2",
        legP2Part === "Part 2" && legP2Tel.latest?.src.includes("r-part2.wav") && legP2Tel.latest?.time >= 0.5 && legQ5 === "1892",
        { legP2Part, tel: legP2Tel.latest, legQ5 }
      );

      // R7b: Legacy Part 3 draft out-of-bounds (idx: 5, partIdx: 2) -> guidance 503 (plan len 4) -> must resume Part 3, NOT reset to Part 1!
      state.records.clear();
      const nowR7b = Date.now();
      await seedLocalDraftAndOpen(page, origin, "listen-resume-auto", {
        v: 1,
        unitId: "listen-resume-auto",
        channel: "listening",
        title: "Synthetic Resume Auto Listening",
        answers: { "9": "Patel" },
        bookmarks: {},
        annotations: [],
        partIdx: 2,
        currentQ: "9",
        timer: { mode: "auto_audio", durationMin: 60, startedAt: nowR7b - 90000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
        savedAt: nowR7b - 2000,
        media: { idx: 5, time: 0.8 }
      });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(200);
      const legP3Tel = await getAudioTelemetry(page);
      const legP3Part = (await page.locator(".part-band > b").textContent())?.trim();
      const legQ9 = await readInputIfPresent(page, "#q-9 input");

      record("R7b-legacy-draft-part3-oob-guidance-503-recovers-part3",
        legP3Part === "Part 3" && legP3Tel.latest?.src.includes("r-part3.wav") && legP3Tel.latest?.time >= 0.6 && legQ9 === "Patel",
        { legP3Part, tel: legP3Tel.latest, legQ9 }
      );
      await context.close();
    }

    // =========================================================================
    // R8: Manual multi-Part resume when missing Part 2 audio is restored + 503 retry + ReviewView multi-Part
    // =========================================================================
    let reviewIdForNarrow = "";
    {
      state.records.clear();
      state.manualMissingPart2 = true;
      const { context, page } = await newContext();
      await page.goto(`${origin}/web/#/exam/listen-resume-manual?fresh=1`, { waitUntil: "load" });
      await page.waitForSelector(".ts-cards");
      await page.click(".modal-foot .btn.primary"); // manual mode
      await page.waitForSelector(".exam-bar .player .pp");

      // Answer Part 1 Q1, switch to Part 3 (idx 1 because Part 2 has no audio!), scrub to ~50% (~6s), answer Q9 & Q10 (wrong)
      await page.fill("#q-1 input", "Cedar");
      await page.click('.part-band .seg button:has-text("Part 3")');
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.src.includes("part3.wav") && (await getAudioTelemetry(page)).latest?.duration > 11, 5000);
      const sb = await page.locator(".exam-bar .player .scrub").boundingBox();
      await page.mouse.click(sb.x + sb.width * 0.5, sb.y + sb.height / 2);
      await page.waitForTimeout(150);
      await page.fill("#q-9 input", "Patel");
      await page.click('#q-10 button.opt:has-text("Tram corridor")'); // wrong (right is B)
      await exitAndSave(page);

      const savedManual = await readStoredDraft(page, "listen-resume-manual");
      const manualMediaSafe = assertNoSensitiveMedia(savedManual?.media);

      // Now Part 2 audio is restored (plan shifts Part 3 from idx 1 -> idx 2) AND part3.wav returns 503 once!
      state.manualMissingPart2 = false;
      state.failCounts["/media/listening/part3.wav"] = 2;
      await page.goto(`${origin}/web/#/exam/listen-resume-manual`, { waitUntil: "load" });
      await page.waitForSelector(".exam-bar .player .pp");
      const errShown = await waitUntil(async () => (await page.locator(".exam-bar .player .p-err").count()) > 0, 5000);
      const reopenManualPart = (await page.locator(".part-band > b").textContent())?.trim();

      // Clear 503 and click retry if error appeared
      state.failCounts["/media/listening/part3.wav"] = 0;
      if (errShown) await page.click(".exam-bar .player .p-err");
      const retryOk = await waitUntil(async () => {
        const errCnt = await page.locator(".exam-bar .player .p-err").count();
        const tel = await getAudioTelemetry(page);
        return errCnt === 0 && tel.latest?.src.includes("part3.wav") && tel.latest?.duration > 11;
      }, 3000);
      await page.waitForTimeout(200);
      const afterRetryTel = await getAudioTelemetry(page);
      const q9Manual = await readInputIfPresent(page, "#q-9 input");

      record("R8a-manual-multipart-shift-and-503-retry-keeps-part3-and-time",
        manualMediaSafe &&
        errShown &&
        reopenManualPart === "Part 3" &&
        retryOk &&
        afterRetryTel.latest?.src.includes("part3.wav") &&
        afterRetryTel.latest?.time >= 4.5 &&
        afterRetryTel.latest?.time <= 7.5 &&
        q9Manual === "Patel",
        { savedMedia: savedManual?.media, manualMediaSafe, errShown, reopenManualPart, retryOk, tel: afterRetryTel.latest, q9Manual }
      );

      // Submit resumed exam and verify multi-Part ReviewView works cleanly!
      await page.click("footer.exam-nav .finish");
      await page.waitForSelector(".modal-foot .btn.primary");
      await page.click(".modal-foot .btn.primary");
      await page.waitForURL(/#\/review\//, { timeout: 8000 });
      reviewIdForNarrow = (/\/review\/([^?]+)/.exec(page.url()) || [])[1] || "";
      await page.waitForSelector(".modal-foot .btn.primary");
      await page.click(".modal-foot .btn.primary");
      await page.waitForSelector(".rv-player .pp");
      await page.click('footer.rv-nav .part-pill:has-text("Part 3")');
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.src.includes("part3.wav") && (await getAudioTelemetry(page)).latest?.duration > 11, 5000);
      await page.click('.qcard.open .ans-play .btn');
      await page.waitForTimeout(350);
      const rvP3Tel = await getAudioTelemetry(page);
      await page.click(".rv-player .pp");

      record("R8b-resumed-exam-submit-and-multipart-review-sync",
        Boolean(reviewIdForNarrow) && rvP3Tel.latest?.src.includes("part3.wav") && rvP3Tel.latest?.time >= 3.5,
        { reviewIdForNarrow, tel: rvP3Tel.latest }
      );
      await context.close();
    }

    // =========================================================================
    // R9: Narrow screen 320x640 xl resumed Part 2 + allDone + ReviewView multi-Part + screenshots
    // =========================================================================
    {
      state.records.clear();
      state.guidanceMode = "fail503";
      const { context, page } = await newContext({ width: 320, height: 640 }, "xl");
      const nowR9a = Date.now();
      await seedLocalDraftAndOpen(page, origin, "listen-resume-auto", {
        v: 1,
        unitId: "listen-resume-auto",
        channel: "listening",
        title: "Synthetic Resume Auto Listening",
        answers: { "5": "1892" },
        bookmarks: {},
        annotations: [],
        partIdx: 1,
        currentQ: "5",
        timer: { mode: "auto_audio", durationMin: 60, startedAt: nowR9a - 60000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
        savedAt: nowR9a - 1500,
        media: { idx: 3, time: 0.9, kind: "main", partId: "lra-2", partNum: 2 }
      });
      await page.waitForSelector(".exam-bar .player .pp");
      await waitUntil(async () => (await getAudioTelemetry(page)).latest?.readyState >= 1, 5000);
      await page.waitForTimeout(200);
      const mResumed = await measureNarrowLayout(page, "exam");
      await page.screenshot({ path: join(OUT_DIR, "narrow-320x640-xl-resumed-part2.png") });
      const narrowPart = (await page.locator(".part-band > b").textContent())?.trim();

      record("R9a-narrow-320x640-xl-resumed-part2-layout",
        narrowPart === "Part 2" && mResumed.docOverflow === 0 && mResumed.clippedCount === 0 && !mResumed.playerOverlapsBody && !mResumed.bodyOverlapsNav && mResumed.listenBodyHeight >= 180,
        { narrowPart, ...mResumed }
      );

      // Narrow screen allDone resumed
      state.records.clear();
      const nowR9b = Date.now();
      await seedLocalDraftAndOpen(page, origin, "listen-resume-auto", {
        v: 1,
        unitId: "listen-resume-auto",
        channel: "listening",
        title: "Synthetic Resume Auto Listening",
        answers: { "13": "clay" },
        bookmarks: {},
        annotations: [],
        partIdx: 3,
        currentQ: "13",
        timer: { mode: "auto_audio", durationMin: 60, startedAt: nowR9b - 120000, pausedMs: 0, pausedAt: null, pauseCount: 0, overtime: false },
        savedAt: nowR9b - 1500,
        media: { idx: 8, time: 1.1, kind: "outro", done: true }
      });
      await page.waitForSelector(".exam-bar .player .pp");
      await page.waitForTimeout(200);
      const narrowAllDoneDisabled = await page.locator(".exam-bar .player .pp").isDisabled();
      const mAllDone = await measureNarrowLayout(page, "exam");
      await page.screenshot({ path: join(OUT_DIR, "narrow-320x640-xl-resumed-alldone.png") });

      record("R9b-narrow-320x640-xl-resumed-alldone-layout",
        narrowAllDoneDisabled && mAllDone.docOverflow === 0 && mAllDone.clippedCount === 0 && !mAllDone.playerOverlapsBody && !mAllDone.bodyOverlapsNav,
        { narrowAllDoneDisabled, ...mAllDone }
      );

      // Narrow screen ReviewView multi-Part
      if (reviewIdForNarrow) {
        await page.goto(`${origin}/web/#/review/${reviewIdForNarrow}`, { waitUntil: "load" });
        await page.waitForSelector(".rv-player .pp");
        await waitUntil(async () => (await getAudioTelemetry(page)).latest?.duration > 7, 5000);
        await page.waitForTimeout(200);
        const mRev = await measureNarrowLayout(page, "review");
        await page.screenshot({ path: join(OUT_DIR, "narrow-320x640-xl-review.png") });
        record("R9c-narrow-320x640-xl-review-layout",
          mRev.docOverflow === 0 && mRev.clippedCount === 0 && !mRev.playerOverlapsScroll && !mRev.scrollOverlapsNav && mRev.scrubW >= 60,
          mRev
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
  const summary = { timestamp: new Date().toISOString(), passed, failed, total: checks.length, checks };
  writeFileSync(join(OUT_DIR, "results.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`\n=== SUMMARY: ${passed}/${checks.length} PASS, ${failed} FAIL ===`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
