#!/usr/bin/env node
/**
 * 53-reading-continuity: Independent Read-Only Long Reading Continuity Acceptance Suite
 *
 * Strictly read-only against product code & existing tests.
 * - Takes an isolated snapshot of candidate/frontend into TMPDIR/snapshot-frontend,
 *   records SHA-256 input hashes, and builds into TMPDIR/dist-web (never touches shared dist/ or 51's edits).
 * - Serves real compiled Vue Web app + loopback API with 100% synthetic 3-passage (40-question) IELTS Reading data.
 * - Runs real local headless Chromium (--disable-gpu, 0 external network, 0 GPU, 0 preview_*).
 * - Covers:
 *     Suite A: Desktop 1280x800 full workflow (answer mid/late across 3 Parts & all question types,
 *              keyboard navigation, repeated-phrase highlights/underlines/notes, font scale change,
 *              desktop resize, tab hide, hard reload, exit & reopen, finish remaining, submit,
 *              ReviewView wrong-question location, .qref jump, showInPaper, translations, review notes)
 *     Suite B: Phone 390x844 portrait + rotation 844x390 (narrow reading/question panes, projected headings,
 *              MapGrid sticky column, AnnoMenu/MarkPop viewport bounds, reload continuity, ReviewView)
 *     Suite C: Small phone + XL font 320x640 xl (timed & untimed) + rotation 640x320 xl (chrome height,
 *              passage/question heights, overflow, AnnoMenu/MarkPop clipping, MapGrid, ReviewView)
 *     Suite D: Targeted edge & negative regressions (cross-skip selection, delete specific repeated occurrence,
 *              empty note pruning, rapid Part switch while MarkPop open, touch-only selection without mouseup,
 *              ReviewView showAnswers=false with exam marks preserved)
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync
} from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLongReadingExamData, gradeReadingSubmission } from "./fixtures.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");

const TMP_ROOT = resolve(process.env.TMPDIR || join(WORK_ROOT, "t53"));
const SNAPSHOT_DIR = resolve(process.env.READING_SNAPSHOT_DIR || join(TMP_ROOT, "snapshot-frontend"));
const DIST_DIR = resolve(process.env.READING_DIST_DIR || join(TMP_ROOT, "dist-web"));
const OUT_DIR = resolve(process.env.READING_EVIDENCE_DIR || join(WORK_ROOT, "jobs/53-reading-continuity/evidence"));
const SHOT_DIR = join(OUT_DIR, "screenshots");
const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");

process.env.TMPDIR = TMP_ROOT;
mkdirSync(TMP_ROOT, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(SHOT_DIR, { recursive: true });

function sha256File(fp) {
  return createHash("sha256").update(readFileSync(fp)).digest("hex");
}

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

const SNAPSHOT_HASH_FILES = [
  "src/views/ExamView.vue",
  "src/views/ReviewView.vue",
  "src/exam/Passage.vue",
  "src/exam/QuestionGroup.vue",
  "src/exam/ChoiceList.vue",
  "src/exam/HtmlBlanks.vue",
  "src/exam/OptionBank.vue",
  "src/exam/MapGrid.vue",
  "src/exam/AnnoMenu.vue",
  "src/exam/MarkPop.vue",
  "src/exam/annotate.ts",
  "src/exam/annoKit.ts",
  "src/exam/ctx.ts",
  "src/exam/dnd.ts",
  "src/lib/article.ts",
  "src/lib/drafts.ts",
  "src/lib/scroll.ts",
  "src/web/records.ts",
  "src/styles/exam.css",
  "src/styles/review.css",
  "vite.config.ts",
  "package.json",
  ".env.web"
];

function buildIsolatedSnapshot() {
  if (process.env.READING_SKIP_BUILD === "1" && existsSync(join(DIST_DIR, "index.html")) && existsSync(join(OUT_DIR, "snapshot-inputs.sha256"))) {
    console.log(`[snapshot] reusing existing isolated build at ${DIST_DIR}`);
    return readFileSync(join(OUT_DIR, "snapshot-inputs.sha256"), "utf8");
  }

  console.log(`[snapshot] creating isolated frontend snapshot at ${SNAPSHOT_DIR} ...`);
  rmSync(SNAPSHOT_DIR, { recursive: true, force: true });
  mkdirSync(SNAPSHOT_DIR, { recursive: true });

  const copyEntries = ["src", "public", "index.html", "package.json", "tsconfig.json", "vite.config.ts", ".env.web"];
  for (const entry of copyEntries) {
    const srcPath = join(FRONTEND_DIR, entry);
    if (existsSync(srcPath)) {
      cpSync(srcPath, join(SNAPSHOT_DIR, entry), { recursive: true });
    }
  }
  symlinkSync(join(FRONTEND_DIR, "node_modules"), join(SNAPSHOT_DIR, "node_modules"), "dir");

  const hashLines = [];
  for (const rel of SNAPSHOT_HASH_FILES) {
    const fp = join(SNAPSHOT_DIR, rel);
    if (existsSync(fp)) {
      hashLines.push(`${sha256File(fp)}  snapshot-frontend/${rel}`);
    } else {
      hashLines.push(`MISSING  snapshot-frontend/${rel}`);
    }
  }
  const hashText = hashLines.join("\n") + "\n";
  writeFileSync(join(OUT_DIR, "snapshot-inputs.sha256"), hashText, "utf8");

  console.log(`[build] building real Vue web bundle from isolated snapshot into ${DIST_DIR} ...`);
  const viteBin = resolve(FRONTEND_DIR, "node_modules/.bin/vite");
  execFileSync(viteBin, ["build", "--mode", "web", "--outDir", DIST_DIR], {
    cwd: SNAPSHOT_DIR,
    env: { ...process.env, TMPDIR: TMP_ROOT },
    stdio: "inherit"
  });
  return hashText;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png"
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

function createLoopbackServer() {
  const data = buildLongReadingExamData();
  const state = {
    records: new Map(),           // `${kind}:${id}` -> { data, updatedAt, revision }
    reviews: new Map(),           // resultId -> ReviewData
    submissions: [],              // raw POST /attempts payloads
    questionNotes: new Map(),     // `${resultId}:${qid}` -> { content, revision }
    studyAnnotations: new Map(),  // partId -> Annotation[]
    studySentences: new Map(),    // partId -> SentenceCard[]
    apiLog: [],                   // { ts, method, path, status, note? }
    resultSeq: 1,
    revSeq: 1,
    studyIdSeq: 1
  };

  // Pre-seed a review for independent mobile/layout ReviewView checks if needed
  const server = createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = u.pathname;

    if (pathname.startsWith("/web/api/")) {
      const apiPath = pathname.slice("/web/api".length);
      const reply = (status, obj, note = "") => {
        state.apiLog.push({ ts: new Date().toISOString(), method: req.method, path: apiPath + u.search, status, ...(note ? { note } : {}) });
        sendJson(res, status, obj);
      };

      if (apiPath === "/v1/auth/me") {
        reply(200, {
          user: { id: 53, phone: "13800000053", email: null, legacyCodeBound: false, activeSessions: 1 },
          quota: { resetAt: new Date(Date.now() + 86400000).toISOString(), boost: 1, features: {} }
        });
        return;
      }
      if (apiPath === "/v1/web/boot") {
        reply(200, {
          at: new Date().toISOString(),
          uid: "53",
          responses: {
            "/v1/auth/me": {
              status: 200,
              body: {
                user: { id: 53, phone: "13800000053", email: null, legacyCodeBound: false, activeSessions: 1 },
                quota: { resetAt: new Date(Date.now() + 86400000).toISOString(), boost: 1, features: {} }
              }
            }
          }
        });
        return;
      }
      if (apiPath === "/v1/learning/records" || apiPath.startsWith("/v1/learning/records/") || apiPath === "/v1/records" || apiPath.startsWith("/v1/records/")) {
        const parts = apiPath.split("/").filter(Boolean);
        // Handle both /v1/learning/records/:kind/:id (idx 3,4) and /v1/records/:kind/:id (idx 2,3)
        const recIdx = parts.indexOf("records");
        const kind = recIdx >= 0 && parts[recIdx + 1] ? decodeURIComponent(parts[recIdx + 1]) : "";
        const id = recIdx >= 0 && parts[recIdx + 2] ? decodeURIComponent(parts[recIdx + 2]) : "";
        if (req.method === "GET") {
          if (kind && id) {
            const rec = state.records.get(`${kind}:${id}`);
            if (!rec) { reply(404, { error: "not_found" }); return; }
            reply(200, { kind, id, data: rec.data, updatedAt: rec.updatedAt, revision: rec.revision });
            return;
          }
          const items = [];
          for (const [k, rec] of state.records.entries()) {
            const idx = k.indexOf(":");
            items.push({ kind: k.slice(0, idx), id: k.slice(idx + 1), data: rec.data, updatedAt: rec.updatedAt, revision: rec.revision });
          }
          reply(200, { items, records: items });
          return;
        }
        const body = await readBody(req);
        if (kind && id) {
          const key = `${kind}:${id}`;
          if (req.method === "DELETE") {
            state.records.delete(key);
            reply(200, { ok: true, updatedAt: Date.now(), revision: state.revSeq++ });
            return;
          }
          const payloadData = body.data ?? body;
          const revision = state.revSeq++;
          const updatedAt = Date.now();
          state.records.set(key, { data: payloadData, updatedAt, revision });
          reply(200, { ok: true, updatedAt, revision }, `answers=${Object.keys(payloadData?.answers || {}).length},annos=${(payloadData?.annotations || []).length},part=${payloadData?.partIdx},cur=${payloadData?.currentQ}`);
          return;
        }
        reply(200, { ok: true, updatedAt: Date.now(), revision: state.revSeq++ });
        return;
      }
      if (apiPath === "/practice/v1/albums") {
        reply(200, { code: "200", data: { list: [{ id: "alb-53", title: "Synthetic Reading Set", channel: "reading", unitCount: 1 }] } });
        return;
      }
      if (apiPath === "/practice/v1/units") {
        reply(200, { code: "200", data: { list: [{ id: "reading-long-3p", title: data.exam.title, channel: "reading", albumId: "alb-53" }] } });
        return;
      }
      const examMatch = /^\/practice\/v1\/units\/([^/]+)\/exam$/.exec(apiPath);
      if (examMatch) {
        const uid = decodeURIComponent(examMatch[1]);
        if (uid === "reading-long-3p") {
          reply(200, { code: "200", data: data.exam });
          return;
        }
        reply(404, { code: "404", msg: "Unit not found" });
        return;
      }
      if (apiPath === "/practice/v1/attempts" && req.method === "POST") {
        const body = await readBody(req);
        const rid = `rev-53-${state.resultSeq++}`;
        state.submissions.push({ resultId: rid, body });
        const rev = gradeReadingSubmission(data.exam, data.answerKey, body, rid);
        state.reviews.set(rid, rev);
        reply(200, { code: "200", data: { resultId: rid } }, `score=${rev.attempt.correctCount}/${rev.attempt.totalCount},annos=${(body.annotationSnapshot?.annotations || []).length}`);
        return;
      }
      const revMatch = /^\/practice\/v1\/results\/([^/]+)\/review$/.exec(apiPath);
      if (revMatch) {
        const rid = decodeURIComponent(revMatch[1]);
        const rev = state.reviews.get(rid);
        if (!rev) { reply(404, { code: "404", msg: "result not found" }); return; }
        reply(200, { code: "200", data: rev });
        return;
      }
      const transMatch = /^\/practice\/v1\/parts\/([^/]+)\/sentence-translations$/.exec(apiPath);
      if (transMatch) {
        const pid = decodeURIComponent(transMatch[1]);
        const list = data.translationsByPart[pid] || [];
        reply(200, { code: "200", data: { hasTranslations: list.length > 0, translations: list } });
        return;
      }
      const notesMatch = /^\/practice\/v1\/results\/([^/]+)\/question-notes$/.exec(apiPath);
      if (notesMatch) {
        const rid = decodeURIComponent(notesMatch[1]);
        if (req.method === "PUT") {
          const body = await readBody(req);
          const key = `${rid}:${body.questionId}`;
          const prev = state.questionNotes.get(key);
          const revision = (prev?.revision || 0) + 1;
          state.questionNotes.set(key, { content: body.content || "", revision });
          reply(200, { code: "200", data: { revision } }, `qid=${body.questionId},len=${(body.content || "").length}`);
          return;
        }
        const notes = [];
        for (const [k, v] of state.questionNotes.entries()) {
          if (k.startsWith(`${rid}:`)) notes.push({ questionId: k.slice(rid.length + 1), content: v.content, revision: v.revision });
        }
        reply(200, { code: "200", data: { notes } });
        return;
      }
      if (apiPath === "/practice/v1/me/part-attempts") {
        reply(200, { code: "200", data: { list: [], total: 0, hasMore: false } });
        return;
      }
      if (apiPath === "/local/vocab/article") {
        const unitId = u.searchParams.get("unitId") || "reading-long-3p";
        const partId = u.searchParams.get("partId") || "rp-1";
        reply(200, {
          code: "200",
          data: {
            source: { unitId, partId },
            words: [],
            sentences: state.studySentences.get(partId) || [],
            annotations: state.studyAnnotations.get(partId) || []
          }
        });
        return;
      }
      if (apiPath === "/local/vocab/annotations" && req.method === "POST") {
        const body = await readBody(req);
        const pid = body.source?.partId || "rp-1";
        const now = new Date().toISOString();
        const ann = {
          id: `st-an-${state.studyIdSeq++}`,
          source: body.source,
          type: body.type,
          color: body.color || null,
          note: body.note || null,
          sentenceIndex: body.sentenceIndex ?? null,
          range: body.range,
          createdAt: now,
          updatedAt: now
        };
        const list = state.studyAnnotations.get(pid) || [];
        list.push(ann);
        state.studyAnnotations.set(pid, list);
        reply(200, { code: "200", data: { annotation: ann } });
        return;
      }
      const delStudyAn = /^\/local\/vocab\/annotations\/([^/]+)$/.exec(apiPath);
      if (delStudyAn) {
        const id = decodeURIComponent(delStudyAn[1]);
        if (req.method === "PUT") {
          const body = await readBody(req);
          let found = null;
          for (const list of state.studyAnnotations.values()) {
            const hit = list.find((x) => x.id === id);
            if (hit) { hit.note = body.note ?? hit.note; hit.updatedAt = new Date().toISOString(); found = hit; }
          }
          reply(200, { code: "200", data: { annotation: found } });
          return;
        }
        if (req.method === "DELETE") {
          for (const [pid, list] of state.studyAnnotations.entries()) {
            state.studyAnnotations.set(pid, list.filter((x) => x.id !== id));
          }
          reply(200, { code: "200", data: { ok: true } });
          return;
        }
      }
      if (apiPath === "/local/vocab/sentences" && req.method === "POST") {
        const body = await readBody(req);
        const pid = body.source?.partId || "rp-1";
        const card = {
          id: `st-sc-${state.studyIdSeq++}`,
          source: body.source,
          text: body.text,
          translation: body.translation || null,
          words: body.words || [],
          note: null,
          createdAt: new Date().toISOString()
        };
        const list = state.studySentences.get(pid) || [];
        list.push(card);
        state.studySentences.set(pid, list);
        reply(200, { code: "200", data: { card, created: true } });
        return;
      }
      if (apiPath.startsWith("/local/vocab/")) {
        reply(200, { code: "200", data: { ok: true, words: [], sentences: [], annotations: [] } });
        return;
      }
      if (apiPath === "/coach/today" || apiPath.startsWith("/coach/")) {
        reply(200, { code: "200", data: { tasks: [] } });
        return;
      }
      if (apiPath === "/v1/bootstrap" || apiPath === "/v1/prefetch") {
        reply(200, { ok: true, data: {} });
        return;
      }
      reply(200, { code: "200", data: {} });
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

  return { server, state, data };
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

/**
 * Select the N-th (0-based) occurrence of `phrase` inside `[data-anno-root]` matching `rootSelector`,
 * walking the exact same non-SKIP text nodes as `src/exam/annotate.ts`.
 */
async function selectOccurrence(page, { rootSelector, phrase, occurrence = 0, trigger = "mouseup" }) {
  return page.evaluate(({ rootSelector, phrase, occurrence, trigger }) => {
    const SKIP = "[data-anno-skip], input, textarea, button, select, .bq, .slot";
    const root = document.querySelector(rootSelector);
    if (!root) return { ok: false, reason: `root not found: ${rootSelector}` };

    const nodes = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement;
        if (!p || !n.nodeValue) return NodeFilter.FILTER_REJECT;
        const sk = p.closest(SKIP);
        if (sk && root.contains(sk)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);

    const full = nodes.map((t) => t.nodeValue).join("");
    const matches = [];
    let pos = 0;
    while (true) {
      const idx = full.indexOf(phrase, pos);
      if (idx < 0) break;
      matches.push(idx);
      pos = idx + 1;
    }
    if (occurrence >= matches.length) {
      return { ok: false, reason: `occurrence ${occurrence} not found (total=${matches.length}) for "${phrase}"` };
    }
    const targetStart = matches[occurrence];
    const targetEnd = targetStart + phrase.length;

    let acc = 0, sNode = null, sOff = 0, eNode = null, eOff = 0;
    for (const t of nodes) {
      const len = t.length;
      if (!sNode && acc + len > targetStart) {
        sNode = t;
        sOff = targetStart - acc;
      }
      if (!eNode && acc + len >= targetEnd) {
        eNode = t;
        eOff = targetEnd - acc;
        break;
      }
      acc += len;
    }
    if (!sNode || !eNode) return { ok: false, reason: "could not resolve text nodes" };

    // Scroll nearest scrollable container to center the target parent element without scrolling root
    const el = sNode.parentElement;
    if (el) {
      let sc = el.parentElement;
      while (sc && sc !== document.body && sc !== document.documentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight + 1) break;
        sc = sc.parentElement;
      }
      if (sc && sc !== document.body && sc !== document.documentElement) {
        const r = el.getBoundingClientRect();
        const b = sc.getBoundingClientRect();
        sc.scrollTop = Math.max(0, sc.scrollTop + (r.top - b.top) - b.height * 0.42);
      }
    }

    const range = document.createRange();
    range.setStart(sNode, sOff);
    range.setEnd(eNode, eOff);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const rect = range.getBoundingClientRect();

    if (trigger === "mouseup") {
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }));
    } else if (trigger === "touch") {
      document.dispatchEvent(new Event("selectionchange"));
      el.dispatchEvent(new Event("touchend", { bubbles: true, cancelable: true }));
    }
    return {
      ok: true,
      targetStart,
      targetEnd,
      totalMatches: matches.length,
      selectedText: sel.toString(),
      rect: { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) }
    };
  }, { rootSelector, phrase, occurrence, trigger });
}

/**
 * Inspect all rendered <mark data-anno> inside a given [data-anno-root] and verify their exact text & occurrence index.
 */
async function inspectMarks(page, rootSelector) {
  return page.evaluate((rootSelector) => {
    const SKIP = "[data-anno-skip], input, textarea, button, select, .bq, .slot";
    const root = document.querySelector(rootSelector);
    if (!root) return { found: false, marks: [], fullLength: 0 };

    const nodes = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement;
        if (!p || !n.nodeValue) return NodeFilter.FILTER_REJECT;
        const sk = p.closest(SKIP);
        if (sk && root.contains(sk)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);

    let full = "";
    const spans = new Map(); // annoId -> { id, layer, className, start, end, text }
    for (const t of nodes) {
      const start = full.length;
      const val = t.nodeValue;
      full += val;
      const end = full.length;
      for (let m = t.parentElement?.closest("mark[data-anno]"); m && root.contains(m); m = m.parentElement?.closest("mark[data-anno]")) {
        const id = m.dataset.anno;
        if (!spans.has(id)) {
          spans.set(id, { id, layer: m.dataset.layer || "", className: m.className, start, end, text: val });
        } else {
          const cur = spans.get(id);
          cur.start = Math.min(cur.start, start);
          cur.end = Math.max(cur.end, end);
          cur.text = full.slice(cur.start, cur.end);
        }
      }
    }

    const noteIcons = new Map();
    root.querySelectorAll(".anno-note-ic").forEach((ic) => {
      noteIcons.set(ic.dataset.anno, { title: ic.getAttribute("title") || "", ariaLabel: ic.getAttribute("aria-label") || "" });
    });

    const marks = [...spans.values()].map((m) => {
      let occ = -1, total = 0, pos = 0;
      if (m.text) {
        while (true) {
          const idx = full.indexOf(m.text, pos);
          if (idx < 0) break;
          if (idx === m.start) occ = total;
          total += 1;
          pos = idx + 1;
        }
      }
      return {
        ...m,
        occurrenceIndex: occ,
        totalOccurrences: total,
        noteIcon: noteIcons.get(m.id) || null
      };
    });

    return { found: true, fullLength: full.length, marks };
  }, rootSelector);
}

async function measureExamLayout(page, label) {
  return page.evaluate((label) => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));
    const rectOf = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        left: Math.round(r.left), right: Math.round(r.right),
        width: Math.round(r.width), height: Math.round(r.height),
        scrollHeight: Math.round(el.scrollHeight), clientHeight: Math.round(el.clientHeight),
        scrollWidth: Math.round(el.scrollWidth), clientWidth: Math.round(el.clientWidth),
        scrollTop: Math.round(el.scrollTop)
      };
    };
    const pStyle = document.querySelector(".passage") ? getComputedStyle(document.querySelector(".passage")) : null;
    const tlLabel = rectOf(".timer .tl-label");
    return {
      label,
      viewport: { vw, vh },
      textScale: getComputedStyle(document.documentElement).getPropertyValue("--text-scale").trim(),
      docOverflow,
      examBar: rectOf(".exam-bar"),
      tlLabel,
      partBand: rectOf(".part-band"),
      examBody: rectOf(".exam-body"),
      passage: rectOf(".passage"),
      passageInlineStyle: document.querySelector(".passage")?.getAttribute("style") || "",
      passageFontSize: pStyle ? Number(parseFloat(pStyle.fontSize).toFixed(1)) : null,
      passageLineHeight: pStyle ? Number(parseFloat(pStyle.lineHeight).toFixed(1)) : null,
      questions: rectOf(".questions"),
      examNav: rectOf(".exam-nav"),
      hasMobilePaneToggle: Boolean(document.querySelector("[data-pane-toggle], .pane-tabs, .mobile-pane-switch"))
    };
  }, label);
}

async function measureReviewLayout(page, label) {
  return page.evaluate((label) => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));
    const rectOf = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        left: Math.round(r.left), right: Math.round(r.right),
        width: Math.round(r.width), height: Math.round(r.height),
        scrollHeight: Math.round(el.scrollHeight), clientHeight: Math.round(el.clientHeight),
        scrollTop: Math.round(el.scrollTop)
      };
    };
    return {
      label,
      viewport: { vw, vh },
      textScale: getComputedStyle(document.documentElement).getPropertyValue("--text-scale").trim(),
      docOverflow,
      rvBar: rectOf(".rv-bar"),
      rvTools: rectOf(".rv-tools"),
      rvScroll: rectOf(".rv-scroll"),
      rvQ: rectOf(".rv-q"),
      cards: rectOf(".cards"),
      rvNav: rectOf(".rv-nav")
    };
  }, label);
}

async function measurePopupBounds(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { visible: false };
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    return {
      visible: true,
      left: Math.round(r.left),
      right: Math.round(r.right),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      width: Math.round(r.width),
      height: Math.round(r.height),
      vw,
      vh,
      clippedLeft: r.left < 0 ? Math.round(-r.left) : 0,
      clippedRight: r.right > vw ? Math.round(r.right - vw) : 0,
      clippedTop: r.top < 0 ? Math.round(-r.top) : 0,
      clippedBottom: r.bottom > vh ? Math.round(r.bottom - vh) : 0
    };
  }, selector);
}

async function run() {
  const startedAt = new Date().toISOString();
  const snapshotHashes = buildIsolatedSnapshot();
  const { server, state, data } = createLoopbackServer();

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/web/`;
  console.log(`[server] loopback running at ${baseUrl}`);

  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const executablePath = findChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
  });

  const checks = [];
  const metrics = [];
  const telemetry = {
    startedAt,
    executablePath,
    consoleLogs: [],
    pageErrors: [],
    failedRequests: [],
    externalRequests: [],
    buttonNavigations: [],
    dataComparisons: {}
  };

  function record(id, suite, title, pass, detail, opts = {}) {
    const entry = {
      id,
      suite,
      title,
      category: opts.category || "functional",
      severity: pass ? "ok" : (opts.severity || "high"),
      pass: Boolean(pass),
      detail
    };
    checks.push(entry);
    const tag = pass ? "PASS" : (entry.category === "ux_observation" ? "NOTE" : "FAIL");
    console.log(`[${tag}] ${id} (${suite}) ${title} :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }

  async function newTrackedContext(viewport, extraStorage = {}) {
    const context = await browser.newContext({ viewport, serviceWorkers: "block" });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(`http://127.0.0.1:${port}`) || url.startsWith("data:") || url.startsWith("blob:")) {
        route.continue();
      } else {
        telemetry.externalRequests.push({ url, method: route.request().method() });
        route.abort("blockedbyclient");
      }
    });
    const page = await context.newPage();
    await page.addInitScript((initObj) => {
      for (const [k, v] of Object.entries(initObj)) {
        try { localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v)); } catch {}
      }
    }, extraStorage);
    page.on("console", (msg) => {
      telemetry.consoleLogs.push({ type: msg.type(), text: msg.text() });
    });
    page.on("pageerror", (err) => {
      telemetry.pageErrors.push({ message: String(err?.message || err), stack: String(err?.stack || "") });
    });
    page.on("requestfailed", (req) => {
      telemetry.failedRequests.push({ url: req.url(), method: req.method(), failure: req.failure()?.errorText || "" });
    });
    return { context, page };
  }

  try {
    // =========================================================================
    // SUITE A: Desktop 1280x800 Full End-to-End Reading Continuity Workflow
    // =========================================================================
    {
      const { context, page } = await newTrackedContext({ width: 1280, height: 800 });
      const examUrl = `${baseUrl}#/exam/reading-long-3p?from=library`;
      await page.goto(examUrl, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards", { timeout: 10000 });

      // Start timed 60-min exam
      await page.locator(".modal .btn.primary").click();
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(200);

      const mDeskInit = await measureExamLayout(page, "A1-desktop-1280x800-regular");
      metrics.push(mDeskInit);
      record("A1.1", "A-desktop", "3-passage long reading loads with multi-screen scroll height",
        mDeskInit.passage.scrollHeight > mDeskInit.passage.clientHeight * 2.2 &&
        mDeskInit.questions.scrollHeight > mDeskInit.questions.clientHeight * 1.5 &&
        mDeskInit.docOverflow === 0,
        { passageScroll: `${mDeskInit.passage.scrollHeight}/${mDeskInit.passage.clientHeight}`, qScroll: `${mDeskInit.questions.scrollHeight}/${mDeskInit.questions.clientHeight}`, docOverflow: mDeskInit.docOverflow }
      );

      // Verify 3 Parts & 40 questions
      const navSum0 = await page.locator(".exam-nav .nav-sum").textContent();
      const segCount = await page.locator(".part-band .seg button").count();
      record("A1.2", "A-desktop", "3 Parts and 40 total questions rendered cleanly",
        segCount === 3 && /0\s*\/\s*40/.test(navSum0 || ""),
        { segCount, navSum0: (navSum0 || "").trim() }
      );

      // ---- Part 1: Fill-in-the-blank Q1-Q6 using keyboard Enter between blanks ----
      const p1Answers = {
        "1": "cordgrass",   // right
        "2": "mud",         // intentionally WRONG (right: silt|clay) -> tests ReviewView .ra shift!
        "3": "oxygen",      // right
        "4": "revetments",  // right
        "5": "dredging",    // right
        "6": "realignment"  // right
      };
      const enterOrder = [];
      await page.locator('#q-1 input.blank-input').click();
      for (const qn of ["1", "2", "3", "4", "5", "6"]) {
        const activeQ = await page.evaluate(() => document.activeElement?.getAttribute("data-q"));
        enterOrder.push(activeQ);
        await page.keyboard.type(p1Answers[qn]);
        if (qn !== "6") await page.keyboard.press("Enter");
      }
      record("A2.1", "A-desktop", "Desktop keyboard Enter advances focus across blanks Q1->Q6 without jumping",
        enterOrder.join(",") === "1,2,3,4,5,6",
        { enterOrder }
      );

      // Blur input and press 'R' to bookmark current question (Q6)
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.keyboard.press("r");
      const q6Flagged = await page.locator('.exam-nav .qb.flg', { hasText: /^6$/ }).count();
      record("A2.2", "A-desktop", "Keyboard shortcut 'R' toggles bookmark on current question Q6",
        q6Flagged === 1,
        { q6Flagged }
      );

      // Answer Part 1 TRUE/FALSE/NOT GIVEN Q7-Q13 (mix right & wrong: Q8 wrong, Q11 wrong)
      const p1Judge = { "7": 0, "8": 0, "9": 2, "10": 0, "11": 0, "12": 0, "13": 2 }; // option indices: 0=TRUE,1=FALSE,2=NG
      for (const [qn, optIdx] of Object.entries(p1Judge)) {
        await page.locator(`#q-${qn} .opts .opt`).nth(optIdx).click();
      }
      // Bookmark Q11 via .flag-btn
      await page.locator("#q-11 .flag-btn").click();
      const q11Cur = await page.evaluate(() => document.querySelector(".exam-nav .qb.cur")?.textContent?.trim());
      record("A2.3", "A-desktop", "Part 1 TFNG Q7-Q13 answered and Q11 bookmarked; current stays synced",
        q11Cur === "13" && (await page.locator("#q-11.flagged").count()) === 1,
        { currentAfterQ13: q11Cur, q11Flagged: await page.locator("#q-11.flagged").count() }
      );

      // ---- Part 1: Repeated phrase highlighting & notes on 2nd and 3rd occurrences of "thermal equilibrium" ----
      const selP1Occ2 = await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "thermal equilibrium", occurrence: 1 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator(".anno-menu .am-dot.c-yellow").click();
      await page.waitForTimeout(100);
      // Re-select same 2nd occurrence and stack underline on top!
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "thermal equilibrium", occurrence: 1 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator('.anno-menu .am-tool[aria-label="下划线"]').click();
      await page.waitForTimeout(100);

      // Select 3rd occurrence of "thermal equilibrium" (Para F) and add a note
      const selP1Occ3 = await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "thermal equilibrium", occurrence: 2 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator('.anno-menu .am-tool[aria-label="加批注"]').click();
      const markPopOpened = await waitUntil(() => page.locator(".mark-pop textarea").isVisible(), 2000);
      if (markPopOpened) {
        await page.locator(".mark-pop textarea").fill("Para F third occurrence note");
        await page.locator(".passage .p-title").click({ force: true });
      }
      await page.waitForTimeout(150);

      const p1Marks = await inspectMarks(page, '.passage [data-anno-root]');
      const occ2Hl = p1Marks.marks.find((m) => m.layer === "bg" && m.text === "thermal equilibrium");
      const occ2Ul = p1Marks.marks.find((m) => m.layer === "ul" && m.text === "thermal equilibrium");
      const occ3Nt = p1Marks.marks.find((m) => m.layer === "nt" && m.text === "thermal equilibrium");
      record("A2.4", "A-desktop", "Repeated phrase 'thermal equilibrium' wraps exact 2nd (hl+ul) & 3rd (note) occurrences, not 1st",
        Boolean(occ2Hl && occ2Hl.occurrenceIndex === 1 && occ2Hl.totalOccurrences === 4 &&
          occ2Ul && occ2Ul.occurrenceIndex === 1 &&
          occ3Nt && occ3Nt.occurrenceIndex === 2 && occ3Nt.noteIcon?.title === "Para F third occurrence note"),
        { selP1Occ2, selP1Occ3, marks: p1Marks.marks }
      );

      // Highlight "thermal equilibrium" inside HtmlBlanks (rg-1a) AFTER wrong blank Q2! (Tests ReviewView .ra shift!)
      const selQ1a = await selectOccurrence(page, { rootSelector: '#g-rg-1a [data-anno-root]', phrase: "thermal equilibrium", occurrence: 1 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator(".anno-menu .am-dot.c-green").click();
      await page.waitForTimeout(120);
      const q1aMarksExam = await inspectMarks(page, '#g-rg-1a [data-anno-root]');
      record("A2.5", "A-desktop", "Question-area highlight in HtmlBlanks (after Q2) wraps exact 2nd 'thermal equilibrium'",
        q1aMarksExam.marks.length === 1 && q1aMarksExam.marks[0].text === "thermal equilibrium" && q1aMarksExam.marks[0].occurrenceIndex === 1,
        { selQ1a, q1aMarksExam }
      );

      await page.screenshot({ path: join(SHOT_DIR, "A-desktop-part1-marks.png") });

      // ---- Part 2: Switch via .part-band .seg button -> projected headings + matching + multi-choice + MCQ ----
      await page.locator(".part-band .seg button").nth(1).click();
      await page.waitForSelector(".passage .drop[data-drop-q='14']", { timeout: 5000 });
      await page.waitForTimeout(150);

      const p2InitialCur = await page.evaluate(() => document.querySelector(".exam-nav .qb.cur")?.textContent?.trim());
      const p2Scrolls = await page.evaluate(() => ({
        passageTop: Math.round(document.querySelector(".passage")?.scrollTop || 0),
        qTop: Math.round(document.querySelector(".questions")?.scrollTop || 0)
      }));
      record("A2.6", "A-desktop", "Switching to Part 2 resets scroll to top and sets current to Q14",
        p2InitialCur === "14" && p2Scrolls.passageTop === 0 && p2Scrolls.qTop === 0,
        { p2InitialCur, p2Scrolls }
      );

      // Projected reading_heading Q14-Q19: click option iv -> auto fills current Q14; then click qnav Q16 -> verify .passage scrolls to #q-16!
      await page.locator('[data-bank="rg-2a"] .ob-chip[data-opt="iv"]').click(); // Q14 = iv (right)
      await page.locator('.exam-nav .qb', { hasText: /^16$/ }).click();
      await page.waitForTimeout(450);
      const q16VisibleInPassage = await page.evaluate(() => {
        const el = document.getElementById("q-16");
        const box = document.querySelector(".passage");
        if (!el || !box) return null;
        const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
        return { inView: r.top >= b.top - 2 && r.bottom <= b.bottom + 2, passageScrollTop: Math.round(box.scrollTop), isCur: el.classList.contains("cur") };
      });
      // Pick wrong option 'iii' for Q16 (right: vii) and right options for 15, 17, 18, 19
      await page.locator('[data-bank="rg-2a"] .ob-chip[data-opt="iii"]').click(); // fills current Q16 = iii (WRONG)
      await page.locator("#q-16 .flag-btn").click(); // bookmark projected heading Q16
      for (const [qn, opt] of [["15", "ii"], ["17", "i"], ["18", "v"], ["19", "viii"]]) {
        await page.locator(`[data-bank="rg-2a"] .ob-chip[data-opt="${opt}"]`).click();
        await page.locator(`#q-${qn}`).click();
      }
      const p2HeadingVals = await page.evaluate(() => {
        const out = {};
        for (const qn of ["14", "15", "16", "17", "18", "19"]) {
          out[qn] = document.querySelector(`#q-${qn} em`)?.textContent?.trim() || "";
        }
        return out;
      });
      record("A2.7", "A-desktop", "Projected reading_heading slots in Passage scroll into view on qnav jump & save answers/bookmarks",
        Boolean(q16VisibleInPassage?.inView) && p2HeadingVals["14"] === "iv" && p2HeadingVals["16"] === "iii" && p2HeadingVals["19"] === "viii",
        { q16VisibleInPassage, p2HeadingVals }
      );

      // Non-projected reusable matching letters Q20-Q23
      for (const [qn, opt] of [["20", "A"], ["21", "B"], ["22", "C"], ["23", "A"]]) { // Q23 intentionally WRONG (right: D)
        await page.locator(`[data-bank="rg-2b"] .ob-chip[data-opt="${opt}"]`).click();
        await page.locator(`#q-${qn}`).click();
      }

      // Multiple-choice pair Q24-Q25 (choose B [right] and E [wrong -> right is D]), bookmark 24-25
      await page.locator('#g-rg-2c .opts .opt').nth(1).click(); // B
      await page.locator('#g-rg-2c .opts .opt').nth(4).click(); // E (wrong for Q25)
      await page.locator('#g-rg-2c .flag-btn').click();
      // Single-choice Q26 -> C (right)
      await page.locator('#q-26 .opts .opt').nth(2).click();

      // Part 2 repeated phrase "adaptive resilience" 2nd occurrence (Para E) -> blue highlight + note
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "adaptive resilience", occurrence: 1 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator(".anno-menu .am-dot.c-blue").click();
      await page.waitForTimeout(100);
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "adaptive resilience", occurrence: 1 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator('.anno-menu .am-tool[aria-label="加批注"]').click();
      await waitUntil(() => page.locator(".mark-pop textarea").isVisible(), 2000);
      await page.locator(".mark-pop textarea").fill("Para E adaptive resilience note");

      // Test Suspect #3: Switch to Part 3 WHILE MarkPop is still open!
      await page.locator('.exam-nav .part-pill', { hasText: /Passage 3/ }).click();
      await page.waitForTimeout(250);
      const markPopStillOpenAfterPartSwitch = await page.locator(".mark-pop").isVisible();
      record("A2.8", "A-desktop", "Switching Part while MarkPop is open closes floating MarkPop cleanly",
        !markPopStillOpenAfterPartSwitch,
        { markPopStillOpenAfterPartSwitch, note: markPopStillOpenAfterPartSwitch ? "BUG: switchPart() clears s.sel but forgets s.at, leaving previous Part's MarkPop floating over new Part!" : "closed cleanly" },
        { severity: "medium" }
      );
      if (markPopStillOpenAfterPartSwitch) {
        await page.keyboard.press("Escape");
        await page.waitForTimeout(100);
      }

      // ---- Part 3: MapGrid contain (Q27-Q32) + YNNG (Q33-Q36) + Table blanks (Q37-Q38; leave Q39-Q40 for after reopen) ----
      const p3Map = { "27": "B", "28": "C", "29": "D", "30": "A", "31": "F", "32": "G" }; // Q30 wrong (right: E)
      for (const [qn, letter] of Object.entries(p3Map)) {
        await page.locator(`button.mradio[aria-label="${qn} 选 ${letter}"]`).click();
      }
      await page.locator("#q-30 .flag-btn").click(); // bookmark Q30

      const p3Ynng = { "33": 0, "34": 1, "35": 2, "36": 0 };
      for (const [qn, idx] of Object.entries(p3Ynng)) {
        await page.locator(`#q-${qn} .opts .opt`).nth(idx).click();
      }
      await page.locator('#q-37 input.blank-input').fill("gyroscopes");
      await page.locator('#q-38 input.blank-input').fill("probes");

      // Part 3 late-paragraph (Para H) 3rd occurrence of "acoustic signature" -> pink highlight + note
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "acoustic signature", occurrence: 2 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator(".anno-menu .am-dot.c-pink").click();
      await page.waitForTimeout(100);
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "acoustic signature", occurrence: 2 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator('.anno-menu .am-tool[aria-label="加批注"]').click();
      await waitUntil(() => page.locator(".mark-pop textarea").isVisible(), 2000);
      await page.locator(".mark-pop textarea").fill("Para H acoustic signature note");
      await page.locator(".passage .p-title").click({ force: true });
      await page.waitForTimeout(150);

      // Open notes-drawer and verify count=3, edit note 3 inside drawer!
      await page.locator('.exam-bar .bar-btn', { hasText: /笔记/ }).click();
      await waitUntil(() => page.locator(".notes-drawer").isVisible(), 2000);
      const drawerNoteCount = await page.locator(".notes-drawer .note-item").count();
      const thirdDrawerTextarea = page.locator(".notes-drawer .note-item textarea").last();
      await thirdDrawerTextarea.fill("Para H acoustic signature note (edited in drawer)");
      await page.waitForTimeout(150);
      // Check whether .anno-note-ic title updated after editing note in drawer (tests watch key a.noteContent ? 1 : 0!)
      const p3MarksAfterDrawerEdit = await inspectMarks(page, '.passage [data-anno-root]');
      const p3NoteMark = p3MarksAfterDrawerEdit.marks.find((m) => m.layer === "nt");
      record("A2.9", "A-desktop", "Notes drawer lists all 3 Parts' notes and syncs edited text to passage note icon",
        drawerNoteCount === 3 && p3NoteMark?.noteIcon?.title === "Para H acoustic signature note (edited in drawer)",
        { drawerNoteCount, expectedTitle: "Para H acoustic signature note (edited in drawer)", actualIconTitle: p3NoteMark?.noteIcon?.title || null },
        { severity: "low" }
      );
      await page.screenshot({ path: join(SHOT_DIR, "A-desktop-part3-notes-drawer.png") });
      await page.locator('.notes-drawer button[aria-label="关闭"]').click();

      // ---- Test cross-Part prev/next arrows (step(-1) / step(+1)) ----
      await page.locator('.exam-nav .qb', { hasText: /^27$/ }).click();
      await page.waitForTimeout(200);
      await page.locator('.exam-nav button.arrow[aria-label="上一题"]').click();
      await page.waitForTimeout(350);
      const afterStepBack = await page.evaluate(() => ({
        activePart: document.querySelector(".part-band .seg button.on")?.textContent?.trim(),
        curQ: document.querySelector(".exam-nav .qb.cur")?.textContent?.trim()
      }));
      await page.locator('.exam-nav button.arrow[aria-label="下一题"]').click();
      await page.waitForTimeout(350);
      const afterStepFwd = await page.evaluate(() => ({
        activePart: document.querySelector(".part-band .seg button.on")?.textContent?.trim(),
        curQ: document.querySelector(".exam-nav .qb.cur")?.textContent?.trim()
      }));
      record("A2.10", "A-desktop", "Prev/Next arrow buttons cross Part 3 <-> Part 2 boundary smoothly (Q27 <-> Q26)",
        afterStepBack.activePart === "Passage 2" && afterStepBack.curQ === "26" &&
        afterStepFwd.activePart === "Passage 3" && afterStepFwd.curQ === "27",
        { afterStepBack, afterStepFwd }
      );

      // Jump back to late Q38
      await page.locator('.exam-nav .qb', { hasText: /^38$/ }).click();
      await page.waitForTimeout(350);

      // ---- A3: Font Scale Change (regular -> xl) & Desktop Resize (1280x800 -> 844x390 -> 1280x800) ----
      await page.locator('.exam-bar .scale-wrap .bar-btn').click();
      await page.locator('.exam-bar .scale-wrap .menu-item', { hasText: /超大|大号|特大/ }).last().click();
      await page.waitForTimeout(200);
      const mDeskXl = await measureExamLayout(page, "A3-desktop-1280x800-xl");
      metrics.push(mDeskXl);
      const p3MarksXl = await inspectMarks(page, '.passage [data-anno-root]');
      record("A3.1", "A-desktop", "Changing font scale to XL keeps all marks aligned & 0 overflow",
        mDeskXl.docOverflow === 0 && p3MarksXl.marks.some((m) => m.text === "acoustic signature" && m.occurrenceIndex === 2),
        { textScale: mDeskXl.textScale, passageFontSize: mDeskXl.passageFontSize, docOverflow: mDeskXl.docOverflow, marks: p3MarksXl.marks }
      );

      // Test Suspect #15: Resize desktop 1280x800 -> 844x390 (landscape narrow desktop width > 720px!)
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(250);
      const mDeskResized = await measureExamLayout(page, "A3-resize-1280-to-844x390");
      metrics.push(mDeskResized);
      record("A3.2", "A-desktop", "Resizing viewport from 1280x800 to 844x390 recalculates split column width (questions >= 300px)",
        mDeskResized.questions.width >= 300 && mDeskResized.docOverflow === 0,
        { passageWidth: mDeskResized.passage.width, questionsWidth: mDeskResized.questions.width, passageInlineStyle: mDeskResized.passageInlineStyle, docOverflow: mDeskResized.docOverflow },
        { category: "layout_accessibility", severity: "high" }
      );
      await page.screenshot({ path: join(SHOT_DIR, "A3-desktop-resized-844x390-split-bug.png") });
      // Restore 1280x800 & regular scale
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator('.exam-bar .scale-wrap .bar-btn').click();
      await page.locator('.exam-bar .scale-wrap .menu-item', { hasText: /标准/ }).first().click();
      await page.waitForTimeout(200);

      // ---- A4: Tab Hide + Hard Reload + Exit & Reopen Continuity ----
      // Simulate tab hide (visibilitychange: hidden + pagehide)
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
      });
      await page.waitForTimeout(500);
      const savedRecBeforeReload = state.records.get("exam-draft:reading-long-3p")?.data;
      telemetry.dataComparisons.draftBeforeReload = {
        partIdx: savedRecBeforeReload?.partIdx,
        currentQ: savedRecBeforeReload?.currentQ,
        answerCount: Object.values(savedRecBeforeReload?.answers || {}).filter((v) => String(v).trim()).length,
        bookmarkKeys: Object.keys(savedRecBeforeReload?.bookmarks || {}).sort(),
        annotationCount: (savedRecBeforeReload?.annotations || []).length
      };
      record("A4.1", "A-desktop", "Tab hide/pagehide flushes complete 38-answer + 5-bookmark + 8-annotation draft at Part 3 Q38",
        savedRecBeforeReload?.partIdx === 2 &&
        savedRecBeforeReload?.currentQ === "38" &&
        telemetry.dataComparisons.draftBeforeReload.answerCount === 38 &&
        telemetry.dataComparisons.draftBeforeReload.bookmarkKeys.join(",") === "11,16,24-25,30,6" &&
        telemetry.dataComparisons.draftBeforeReload.annotationCount === 8,
        telemetry.dataComparisons.draftBeforeReload,
        { category: "data_integrity", severity: "critical" }
      );

      // Hard Reload
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(350);

      const afterReload = await page.evaluate(() => {
        const q38 = document.getElementById("q-38");
        const qBox = document.querySelector(".questions");
        const r = q38?.getBoundingClientRect(), b = qBox?.getBoundingClientRect();
        return {
          activePart: document.querySelector(".part-band .seg button.on")?.textContent?.trim(),
          curQ: document.querySelector(".exam-nav .qb.cur")?.textContent?.trim(),
          navSum: document.querySelector(".exam-nav .nav-sum")?.textContent?.trim(),
          q38Val: document.querySelector('#q-38 input.blank-input')?.value,
          q38InViewImmediately: Boolean(r && b && r.top >= b.top && r.bottom <= b.bottom),
          passageScrollTop: Math.round(document.querySelector(".passage")?.scrollTop || 0),
          questionsScrollTop: Math.round(document.querySelector(".questions")?.scrollTop || 0),
          timerText: document.querySelector(".timer b")?.textContent?.trim()
        };
      });
      const p3MarksAfterReload = await inspectMarks(page, '.passage [data-anno-root]');
      record("A4.2", "A-desktop", "Hard reload restores Part 3, current Q38, 38 answers, 5 bookmarks, and Part 3 late marks accurately",
        afterReload.activePart === "Passage 3" &&
        afterReload.curQ === "38" &&
        /38\s*\/\s*40/.test(afterReload.navSum || "") &&
        /标记复查\s*5/.test(afterReload.navSum || "") &&
        afterReload.q38Val === "probes" &&
        p3MarksAfterReload.marks.some((m) => m.layer === "bg" && m.text === "acoustic signature" && m.occurrenceIndex === 2) &&
        p3MarksAfterReload.marks.some((m) => m.layer === "nt" && m.text === "acoustic signature" && m.occurrenceIndex === 2 && m.noteIcon?.title === "Para H acoustic signature note (edited in drawer)"),
        { afterReload, p3MarksAfterReload: p3MarksAfterReload.marks },
        { category: "data_integrity", severity: "critical" }
      );

      // Distinguish scroll position UX difference vs 1-click context recovery!
      await page.locator('.exam-nav .qb.cur').click();
      await page.waitForTimeout(450);
      const q38AfterOneClick = await page.evaluate(() => {
        const el = document.getElementById("q-38");
        const box = document.querySelector(".questions");
        if (!el || !box) return null;
        const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
        return { inView: r.top >= b.top - 2 && r.bottom <= b.bottom + 2, questionsScrollTop: Math.round(box.scrollTop) };
      });
      record("A4.3", "A-desktop", "UX check: reload starts scrollTop=0 (no auto-scroll to currentQ), but 1 click on highlighted cur Q38 recovers context",
        Boolean(q38AfterOneClick?.inView),
        { immediateScrollAfterReload: { passage: afterReload.passageScrollTop, questions: afterReload.questionsScrollTop, q38InViewImmediately: afterReload.q38InViewImmediately }, afterOneClickCurPill: q38AfterOneClick },
        { category: "ux_observation", severity: "low" }
      );

      // Verify Part 1 & Part 2 annotations and answers also survived reload with zero drift!
      await page.locator(".part-band .seg button").nth(0).click();
      await page.waitForTimeout(200);
      const p1MarksReload = await inspectMarks(page, '.passage [data-anno-root]');
      const q1aMarksReload = await inspectMarks(page, '#g-rg-1a [data-anno-root]');
      const p1Q1Val = await page.locator('#q-1 input.blank-input').inputValue();
      await page.locator(".part-band .seg button").nth(1).click();
      await page.waitForTimeout(200);
      const p2MarksReload = await inspectMarks(page, '.passage [data-anno-root]');
      const p2Q16Val = await page.locator('#q-16 em').textContent();
      const p2Multi2425Flagged = await page.locator('#g-rg-2c .cq.multi.flagged').count();
      record("A4.4", "A-desktop", "Part 1 & Part 2 repeated-phrase marks, projected headings & multi-choice bookmark survive reload intact",
        p1Q1Val === "cordgrass" &&
        p1MarksReload.marks.some((m) => m.layer === "bg" && m.text === "thermal equilibrium" && m.occurrenceIndex === 1) &&
        p1MarksReload.marks.some((m) => m.layer === "nt" && m.text === "thermal equilibrium" && m.occurrenceIndex === 2) &&
        q1aMarksReload.marks.some((m) => m.text === "thermal equilibrium" && m.occurrenceIndex === 1) &&
        p2Q16Val?.trim() === "iii" &&
        p2Multi2425Flagged === 1 &&
        p2MarksReload.marks.some((m) => m.layer === "nt" && m.text === "adaptive resilience" && m.occurrenceIndex === 1),
        { p1Q1Val, p1MarksCount: p1MarksReload.marks.length, q1aMarksCount: q1aMarksReload.marks.length, p2Q16Val: p2Q16Val?.trim(), p2Multi2425Flagged, p2MarksCount: p2MarksReload.marks.length },
        { category: "data_integrity", severity: "critical" }
      );

      // ---- Explicit Exit ("退出" -> "保存并返回题库") -> Reopen ----
      await page.locator(".part-band .seg button").nth(2).click();
      await page.waitForTimeout(150);
      await page.locator('.exam-nav .qb', { hasText: /^38$/ }).click();
      await page.waitForTimeout(200);
      const timerBeforeExit = await page.locator(".timer b").textContent();

      await page.locator(".exam-bar .exit-btn").click();
      await waitUntil(() => page.locator(".modal").isVisible(), 2000);
      const exitPrimaryBtn = page.locator(".modal .btn.primary");
      const exitBtnLabel = (await exitPrimaryBtn.textContent())?.trim();
      await exitPrimaryBtn.click();
      await waitUntil(() => page.url().includes("#/library"), 4000);
      telemetry.buttonNavigations.push({ from: "ExamView", button: exitBtnLabel, landedUrl: page.url() });
      record("A4.5", "A-desktop", "Exit button '保存并返回题库' navigates to /library and persists draft",
        page.url().includes("#/library"),
        { exitBtnLabel, landedUrl: page.url() }
      );

      // Reopen exam
      await page.goto(examUrl, { waitUntil: "networkidle" });
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(350);
      const reopenState = await page.evaluate(() => ({
        setupModalVisible: Boolean(document.querySelector(".ts-cards")),
        activePart: document.querySelector(".part-band .seg button.on")?.textContent?.trim(),
        curQ: document.querySelector(".exam-nav .qb.cur")?.textContent?.trim(),
        navSum: document.querySelector(".exam-nav .nav-sum")?.textContent?.trim(),
        timerText: document.querySelector(".timer b")?.textContent?.trim()
      }));
      record("A4.6", "A-desktop", "Reopen skips timer setup modal, restores Part 3 Q38, 38/40 answers, and continues timer",
        !reopenState.setupModalVisible && reopenState.activePart === "Passage 3" && reopenState.curQ === "38" && /38\s*\/\s*40/.test(reopenState.navSum || ""),
        { timerBeforeExit: timerBeforeExit?.trim(), reopenState },
        { category: "data_integrity", severity: "critical" }
      );

      // ---- A5: Finish Q39-Q40, Submit -> ReviewView Full Verification ----
      await page.locator('#q-39 input.blank-input').fill("copper"); // intentionally WRONG (right: titanium)
      await page.locator('#q-40 input.blank-input').fill("tsunami"); // right
      await page.waitForTimeout(150);

      await page.locator(".exam-nav .finish").click();
      await waitUntil(() => page.locator(".modal").isVisible(), 2000);
      const submitModalBody = (await page.locator(".modal .confirm-body").textContent())?.trim();
      await page.locator(".modal .btn.primary").click();
      await waitUntil(() => page.url().includes("#/review/"), 8000);
      telemetry.buttonNavigations.push({ from: "ExamView", button: "交卷 -> 提交", landedUrl: page.url() });

      // Verify submitted payload integrity!
      const lastSub = state.submissions[state.submissions.length - 1];
      const flatSubmitted = [];
      for (const p of lastSub?.body?.parts || []) {
        for (const g of p.groups || []) {
          for (const q of g.questions || []) flatSubmitted.push(q);
        }
      }
      const bookmarkedNums = flatSubmitted.filter((q) => q.bookmarked).map((q) => q.qNumber);
      const answeredSubmitted = flatSubmitted.filter((q) => q.userAnswer).length;
      telemetry.dataComparisons.submittedPayload = {
        totalQs: flatSubmitted.length,
        answeredSubmitted,
        bookmarkedNums,
        annotationSnapshotCount: (lastSub?.body?.annotationSnapshot?.annotations || []).length
      };
      record("A5.1", "A-desktop", "Submit payload sends all 40 answers, expanded multi-choice bookmarks (24,25), and 8 annotations",
        flatSubmitted.length === 40 && answeredSubmitted === 40 &&
        bookmarkedNums.includes("6") && bookmarkedNums.includes("11") && bookmarkedNums.includes("16") &&
        bookmarkedNums.includes("24") && bookmarkedNums.includes("25") && bookmarkedNums.includes("30") &&
        telemetry.dataComparisons.submittedPayload.annotationSnapshotCount === 8,
        { submitModalBody, ...telemetry.dataComparisons.submittedPayload },
        { category: "data_integrity", severity: "critical" }
      );

      // Enter ReviewView ("显示答案")
      await waitUntil(() => page.locator(".modal .btn.primary").isVisible(), 4000);
      await page.locator(".modal .btn.primary").click();
      await page.waitForSelector(".rv-scroll .passage-inner", { timeout: 8000 });
      await page.waitForTimeout(350);

      const mRevDesk = await measureReviewLayout(page, "A5-review-1280x800");
      metrics.push(mRevDesk);

      // Verify initial landing is first wrong question (Q2) with answer sentence highlighted & scrolled!
      const revInit = await page.evaluate(() => {
        const curCard = document.querySelector(".qcard.open");
        const activeSent = document.querySelector(".rv-scroll span.s.active");
        const box = document.querySelector(".rv-scroll");
        const r = activeSent?.getBoundingClientRect(), b = box?.getBoundingClientRect();
        return {
          openCardId: curCard?.id || "",
          activeSi: activeSent?.getAttribute("data-si") || "",
          activeSentInView: Boolean(r && b && r.top >= b.top - 4 && r.bottom <= b.bottom + 4),
          bandEst: document.querySelector(".score-strip .band-est")?.textContent?.trim() || "",
          scoreBig: document.querySelector(".score-strip .big")?.textContent?.trim() || "",
          myMarksBtn: document.querySelector(".rv-tools button",)?.parentElement?.textContent || "",
          examNotesCount: document.querySelectorAll(".exam-notes .en-item").length,
          examNotesText: [...document.querySelectorAll(".exam-notes .en-item")].map((el) => el.textContent?.trim())
        };
      });
      record("A5.2", "A-desktop", "ReviewView opens first wrong Q2, scrolls & highlights answer sentence, shows 40-Q band estimate & exam notes",
        revInit.openCardId === "card-2" && revInit.activeSi === "6" && revInit.activeSentInView && Boolean(revInit.bandEst) && revInit.examNotesCount === 1,
        revInit
      );

      // Verify Part 1 exam highlights & notes in ReviewView + zhMode ("sentence" -> "para" -> "off") alignment!
      const revP1MarksOff = await inspectMarks(page, '.rv-text [data-anno-root]');
      await page.locator(".rv-tools button.toggle", { hasText: /翻译/ }).click();
      await page.waitForTimeout(250);
      const revP1MarksSent = await inspectMarks(page, '.rv-text [data-anno-root]');
      await page.locator(".rv-tools .seg button", { hasText: /按段/ }).click();
      await page.waitForTimeout(250);
      const revP1MarksPara = await inspectMarks(page, '.rv-text [data-anno-root]');
      await page.locator(".rv-tools button.toggle", { hasText: /翻译/ }).click(); // off
      await page.waitForTimeout(200);

      const checkRevP1Marks = (res) =>
        res.marks.some((m) => m.layer === "bg" && m.text === "thermal equilibrium" && m.occurrenceIndex === 1) &&
        res.marks.some((m) => m.layer === "nt" && m.text === "thermal equilibrium" && m.occurrenceIndex === 2);
      record("A5.3", "A-desktop", "ReviewView exam marks stay aligned on exact repeated occurrences across zhMode off / sentence / para",
        checkRevP1Marks(revP1MarksOff) && checkRevP1Marks(revP1MarksSent) && checkRevP1Marks(revP1MarksPara),
        { off: revP1MarksOff.marks, sentence: revP1MarksSent.marks, para: revP1MarksPara.marks },
        { category: "data_integrity", severity: "high" }
      );

      // Test clicking snapshot .anno-note-ic in ReviewView (records actual behavior!)
      const snapNoteIc = page.locator('.rv-text .anno-note-ic').first();
      await snapNoteIc.click();
      await page.waitForTimeout(150);
      const snapNoteOpenedPop = await page.locator(".mark-pop").isVisible();
      record("A5.4", "A-desktop", "Clicking snapshot exam note icon (.anno-note-ic) in ReviewView behavior",
        snapNoteOpenedPop,
        { snapNoteOpenedPop, note: snapNoteOpenedPop ? "opened MarkPop" : "Clicking exam snapshot .anno-note-ic in ReviewView is silent (liveMarks excludes snapMarks); note content is still readable in bottom .exam-notes list & title tooltip" },
        { category: "ux_observation", severity: "low" }
      );

      // Test Suspect #9: Switch to "原题" (paper) tab on Part 1 -> check HtmlBlanks green highlight after WRONG Q2!
      // Check BOTH initial tab entry AND after toggling "我的标注" off->on (when .ra is already populated with "silt"!)
      await page.locator(".rv-q-head .seg button", { hasText: /^原题$/ }).click();
      await page.waitForTimeout(250);
      const revPaperQ1aInitial = await inspectMarks(page, '.paper-q #g-rg-1a [data-anno-root]');
      // Toggle "我的标注" off -> on so paintMarks() runs AFTER HtmlBlanks.sync() injected .ra="silt"
      await page.locator(".rv-tools button.toggle", { hasText: /我的标注/ }).click();
      await page.waitForTimeout(120);
      await page.locator(".rv-tools button.toggle", { hasText: /我的标注/ }).click();
      await page.waitForTimeout(200);
      const revPaperQ1aRepainted = await inspectMarks(page, '.paper-q #g-rg-1a [data-anno-root]');
      const raTextQ2 = await page.locator('.paper-q #q-2 .ra').textContent();
      await page.screenshot({ path: join(SHOT_DIR, "A5-review-paper-ra-mark-shift.png") });
      record("A5.5", "A-desktop", "ReviewView '原题' tab: HtmlBlanks highlight after wrong Q2 does NOT shift after repaint with injected .ra text",
        revPaperQ1aInitial.marks.length === 1 && revPaperQ1aInitial.marks[0].text === "thermal equilibrium" &&
        revPaperQ1aRepainted.marks.length === 1 && revPaperQ1aRepainted.marks[0].text === "thermal equilibrium",
        {
          expectedText: "thermal equilibrium",
          initialMark: revPaperQ1aInitial.marks[0] || null,
          repaintedMark: revPaperQ1aRepainted.marks[0] || null,
          injectedRaTextOnQ2: raTextQ2?.trim() || ""
        },
        { category: "functional", severity: "medium" }
      );

      // Click .qref.qjump badge for Q11 in Passage -> switches back to "逐题解析" and opens card-11!
      await page.locator('.rv-scroll button.qref.qjump', { hasText: /^11$/ }).click();
      await page.waitForTimeout(350);
      const afterQref11 = await page.evaluate(() => ({
        activeTab: document.querySelector(".rv-q-head .seg button.on")?.textContent?.trim(),
        openCardId: document.querySelector(".qcard.open")?.id || ""
      }));
      record("A5.6", "A-desktop", "Clicking Passage .qref badge for Q11 switches to '逐题解析' and opens card-11",
        afterQref11.activeTab === "逐题解析" && afterQref11.openCardId === "card-11",
        afterQref11
      );

      // Switch to Part 2 in ReviewView -> test wrong Q16 (heading) & wrong Q25 (2nd item of multiple-choice 24-25!)
      await page.locator(".rv-tools .seg button", { hasText: /Passage 2/ }).click();
      await page.waitForTimeout(300);
      const revP2Init = await page.evaluate(() => ({
        openCardId: document.querySelector(".qcard.open")?.id || "",
        examNotesCount: document.querySelectorAll(".exam-notes .en-item").length
      }));
      // Click Q25 in bottom nav -> open card-25 -> click "在原题中查看" (Suspect #2!)
      await page.locator('.rv-nav .qb', { hasText: /^25$/ }).click();
      await page.waitForTimeout(250);
      await page.locator('#card-25 button.to-paper').click();
      await page.waitForTimeout(350);
      const afterShowInPaper25 = await page.evaluate(() => {
        const paperQ = document.querySelector(".paper-q");
        const q24Multi = paperQ?.querySelector("#q-24");
        const r = q24Multi?.getBoundingClientRect(), b = paperQ?.getBoundingClientRect();
        return {
          activeTab: document.querySelector(".rv-q-head .seg button.on")?.textContent?.trim(),
          q25ElemExists: Boolean(paperQ?.querySelector('[id="q-25"], [data-jump="25"]')),
          q24MultiInView: Boolean(r && b && r.top >= b.top - 4 && r.bottom <= b.bottom + 4),
          q24MultiFlashed: Boolean(q24Multi?.classList.contains("jump-flash")),
          q24MultiFlaggedClass: Boolean(q24Multi?.classList.contains("flagged")),
          paperScrollTop: Math.round(paperQ?.scrollTop || 0)
        };
      });
      record("A5.7", "A-desktop", "ReviewView '在原题中查看' on 2nd question (Q25) of multi-choice pair locates & scrolls to Q24-25 block",
        afterShowInPaper25.activeTab === "原题" && afterShowInPaper25.q24MultiInView && afterShowInPaper25.q24MultiFlashed,
        { revP2Init, afterShowInPaper25 },
        { category: "functional", severity: "medium" }
      );

      // Switch to Part 3 in ReviewView, test wrong-only toggle, keyboard ArrowDown/Up, and review note persistence!
      await page.locator(".rv-tools .seg button", { hasText: /Passage 3/ }).click();
      await page.locator(".rv-q-head .seg button", { hasText: /^逐题解析$/ }).click();
      await page.waitForTimeout(300);
      const revP3Marks = await inspectMarks(page, '.rv-text [data-anno-root]');
      const revP3Notes = await page.evaluate(() => [...document.querySelectorAll(".exam-notes .en-item")].map((x) => x.textContent?.trim()));
      // Enable "只看错题" -> Part 3 has 2 wrong questions: Q30 and Q39!
      await page.locator(".rv-q-head .wrong-only .switch").click();
      await page.waitForTimeout(200);
      const wrongCardsP3 = await page.locator(".cards .qcard").count();
      const firstWrongP3 = await page.locator(".cards .qcard.open").getAttribute("id");
      // Press ArrowDown to move from Q30 to Q39!
      await page.locator(".cards .qcard.open .qhead").focus();
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(350);
      const secondWrongP3 = await page.locator(".cards .qcard.open").getAttribute("id");
      // Type review note on Q39 and wait for autosave (>700ms)
      await page.locator("#card-39 .memo textarea").fill("Q39 review note: titanium spheres not copper");
      await waitUntil(async () => (await page.locator("#card-39 .memo-st").textContent())?.includes("已保存"), 3500);
      const q39NoteStatus = (await page.locator("#card-39 .memo-st").textContent())?.trim();

      // Reload ReviewView to verify review note & exam marks persist
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".rv-scroll .passage-inner", { timeout: 8000 });
      await page.waitForTimeout(200);
      const freshModalReappeared = await page.locator(".modal .btn.primary").isVisible();
      if (freshModalReappeared) {
        await page.locator(".modal .btn.primary").click();
        await page.waitForTimeout(150);
      }
      await page.locator(".rv-tools .seg button", { hasText: /Passage 3/ }).click();
      await page.locator('.rv-nav .qb', { hasText: /^39$/ }).click();
      await page.waitForTimeout(250);
      const q39NoteAfterReload = await page.locator("#card-39 .memo textarea").inputValue();
      await page.screenshot({ path: join(SHOT_DIR, "A5-review-desktop-part3.png") });
      record("A5.8", "A-desktop", "ReviewView Part 3 wrong-only filter, keyboard ArrowDown (Q30->Q39), edited exam note & review note persist",
        wrongCardsP3 === 2 && firstWrongP3 === "card-30" && secondWrongP3 === "card-39" &&
        q39NoteStatus === "已保存" && q39NoteAfterReload === "Q39 review note: titanium spheres not copper" &&
        revP3Marks.marks.some((m) => m.text === "acoustic signature" && m.occurrenceIndex === 2) &&
        revP3Notes.some((t) => t?.includes("edited in drawer")),
        { wrongCardsP3, firstWrongP3, secondWrongP3, q39NoteStatus, q39NoteAfterReload, freshModalReappeared, revP3Notes }
      );

      await context.close();
    }

    // =========================================================================
    // SUITE B: Mobile 390x844 Portrait + Rotation 844x390 + Continuity
    // =========================================================================
    {
      state.records.clear();
      const { context, page } = await newTrackedContext({ width: 390, height: 844 });
      const examUrl = `${baseUrl}#/exam/reading-long-3p?from=library`;
      await page.goto(examUrl, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards", { timeout: 10000 });
      await page.locator(".modal .btn.primary").click();
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(200);

      const m390Exam = await measureExamLayout(page, "B1-mobile-390x844-regular");
      metrics.push(m390Exam);
      record("B1.1", "B-mobile-390", "390x844 portrait layout has 0 horizontal overflow and both passage & questions scrollable",
        m390Exam.docOverflow === 0 && m390Exam.passage.height >= 180 && m390Exam.questions.height >= 220,
        { docOverflow: m390Exam.docOverflow, passageH: m390Exam.passage.height, questionsH: m390Exam.questions.height, partBandH: m390Exam.partBand.height, examNavH: m390Exam.examNav.height, hasMobilePaneToggle: m390Exam.hasMobilePaneToggle }
      );

      // Test AnnoMenu & MarkPop bounds near left edge & right edge on 390x844
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "Along", occurrence: 0 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      const annoLeft390 = await measurePopupBounds(page, ".anno-menu");
      await page.screenshot({ path: join(SHOT_DIR, "B1-mobile-390x844-annomenu-left.png") });
      // Apply highlight & note on 2nd "thermal equilibrium"
      await page.locator(".passage .p-title").click({ force: true });
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "thermal equilibrium", occurrence: 1 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      const annoMid390 = await measurePopupBounds(page, ".anno-menu");
      await page.locator('.anno-menu .am-tool[aria-label="加批注"]').click();
      await waitUntil(() => page.locator(".mark-pop").isVisible(), 2000);
      const markPop390 = await measurePopupBounds(page, ".mark-pop");
      await page.locator(".mark-pop textarea").fill("390 phone note");
      await page.locator(".passage .p-title").click({ force: true });
      record("B1.2", "B-mobile-390", "390x844 AnnoMenu (near left edge) and MarkPop stay inside viewport without clipping",
        annoLeft390.clippedLeft === 0 && annoLeft390.clippedRight === 0 &&
        markPop390.clippedLeft === 0 && markPop390.clippedRight === 0 && markPop390.clippedBottom === 0,
        { annoLeft390, annoMid390, markPop390 },
        { category: "layout_accessibility", severity: "high" }
      );

      // Switch to Part 2 on 390x844: test projected reading_heading across stacked top/bottom panes!
      await page.locator(".part-band .seg button").nth(1).click();
      await page.waitForSelector(".passage .drop[data-drop-q='14']", { timeout: 5000 });
      await page.waitForTimeout(150);
      const bankHintMobile = (await page.locator('[data-bank="rg-2a"] .bank-hint').textContent())?.trim();
      await page.locator('[data-bank="rg-2a"] .ob-chip[data-opt="iv"]').click(); // auto-fills Q14
      await page.locator('[data-bank="rg-2a"] .ob-chip[data-opt="ii"]').click(); // picks ii
      await page.locator('#q-15').click(); // taps Q15 slot in top .passage pane!
      const p2MobAnswers = {
        q14: (await page.locator("#q-14 em").textContent())?.trim(),
        q15: (await page.locator("#q-15 em").textContent())?.trim()
      };
      await page.screenshot({ path: join(SHOT_DIR, "B2-mobile-390x844-part2-heading.png") });
      record("B1.3", "B-mobile-390", "390x844 projected reading_heading tap-to-place works across bottom OptionBank & top Passage pane",
        p2MobAnswers.q14 === "iv" && p2MobAnswers.q15 === "ii",
        { p2MobAnswers, bankHintMobile }
      );

      // Switch to Part 3 MapGrid on 390x844: verify sticky .mq column & horizontal scroll inside .map-scroll without doc overflow
      await page.locator(".part-band .seg button").nth(2).click();
      await page.waitForSelector(".map-table", { timeout: 5000 });
      await page.waitForTimeout(150);
      await page.locator('button.mradio[aria-label="27 选 B"]').click();
      await page.locator('button.mradio[aria-label="32 选 G"]').click();
      const map390 = await page.evaluate(() => {
        const sc = document.querySelector(".map-scroll");
        const mq = document.querySelector(".map-table td.mq");
        return {
          docOverflow: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
          mapScrollW: Math.round(sc?.scrollWidth || 0),
          mapClientW: Math.round(sc?.clientWidth || 0),
          mqPos: mq ? getComputedStyle(mq).position : "",
          mqW: Math.round(mq?.getBoundingClientRect().width || 0)
        };
      });
      record("B1.4", "B-mobile-390", "390x844 MapGrid (contain) scrolls horizontally inside .map-scroll with sticky stem & 0 doc overflow",
        map390.docOverflow === 0 && map390.mqPos === "sticky",
        map390
      );

      // ---- Rotation: 390x844 -> 844x390 -> 390x844 (Suspect #15!) ----
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(250);
      const m844Land = await measureExamLayout(page, "B2-mobile-rotated-844x390");
      metrics.push(m844Land);
      await page.screenshot({ path: join(SHOT_DIR, "B2-mobile-rotated-844x390.png") });
      record("B2.1", "B-mobile-390", "Rotating 390x844 -> 844x390 gives balanced side-by-side panes (>=320px each) & 0 overflow",
        m844Land.docOverflow === 0 && m844Land.passage.width >= 320 && m844Land.questions.width >= 320 && m844Land.examBody.height >= 180,
        { passageW: m844Land.passage.width, questionsW: m844Land.questions.width, passageInlineStyle: m844Land.passageInlineStyle, examBodyH: m844Land.examBody.height, examBarH: m844Land.examBar.height, partBandH: m844Land.partBand.height, examNavH: m844Land.examNav.height, docOverflow: m844Land.docOverflow },
        { category: "layout_accessibility", severity: "high" }
      );

      // Rotate back to 390x844 and reload -> verify answers & notes intact
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(550); // let draft debounce save
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".map-table", { timeout: 10000 });
      await page.waitForTimeout(250);
      const afterMobReload = await page.evaluate(() => ({
        activePart: document.querySelector(".part-band .seg button.on")?.textContent?.trim(),
        curQ: document.querySelector(".exam-nav .qb.cur")?.textContent?.trim(),
        q27On: document.querySelector('button.mradio[aria-label="27 选 B"]')?.classList.contains("on"),
        q32On: document.querySelector('button.mradio[aria-label="32 选 G"]')?.classList.contains("on"),
        noteBadge: document.querySelector(".exam-bar .bar-btn .count")?.textContent?.trim()
      }));
      record("B2.2", "B-mobile-390", "390x844 state survives rotation + reload (Part 3, Q32, MapGrid selections, note badge)",
        afterMobReload.activePart === "Passage 3" && afterMobReload.curQ === "32" && afterMobReload.q27On && afterMobReload.q32On && afterMobReload.noteBadge === "1",
        afterMobReload,
        { category: "data_integrity", severity: "critical" }
      );

      // Open existing ReviewView at 390x844 and rotated 844x390
      const firstRevId = [...state.reviews.keys()][0];
      await page.goto(`${baseUrl}#/review/${firstRevId}?from=library`, { waitUntil: "networkidle" });
      await page.waitForSelector(".rv-scroll .passage-inner", { timeout: 10000 });
      await page.waitForTimeout(300);
      const mRev390 = await measureReviewLayout(page, "B3-review-390x844");
      metrics.push(mRev390);
      await page.screenshot({ path: join(SHOT_DIR, "B3-review-390x844.png") });
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(250);
      const mRev844 = await measureReviewLayout(page, "B3-review-844x390");
      metrics.push(mRev844);
      await page.screenshot({ path: join(SHOT_DIR, "B3-review-844x390.png") });
      record("B3.1", "B-mobile-390", "ReviewView 390x844 & 844x390 have 0 doc overflow and adequate passage/card heights",
        mRev390.docOverflow === 0 && mRev390.rvScroll.height >= 180 && mRev844.docOverflow === 0 && mRev844.rvScroll.height >= 160,
        { m390: { docOverflow: mRev390.docOverflow, rvScrollH: mRev390.rvScroll.height, cardsH: mRev390.cards?.height }, m844: { docOverflow: mRev844.docOverflow, rvScrollH: mRev844.rvScroll.height, rvQH: mRev844.rvQ?.height } }
      );

      await context.close();
    }

    // =========================================================================
    // SUITE C: Small Phone + XL Font 320x640 xl (Timed & Untimed) + Rotation 640x320 xl
    // =========================================================================
    {
      state.records.clear();
      const { context, page } = await newTrackedContext(
        { width: 320, height: 640 },
        { "trainer.prefs.v1": { textScale: "xl", theme: "light" } }
      );
      const examUrl = `${baseUrl}#/exam/reading-long-3p?from=library`;
      await page.goto(examUrl, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards", { timeout: 10000 });
      // Start Timed mode first
      await page.locator(".modal .btn.primary").click();
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(250);

      const m320Timed = await measureExamLayout(page, "C1-mobile-320x640-xl-timed");
      metrics.push(m320Timed);
      await page.screenshot({ path: join(SHOT_DIR, "C1-mobile-320x640-xl-timed.png") });
      const visibleLines320 = m320Timed.passage && m320Timed.passageLineHeight
        ? Number(((m320Timed.passage.height - 28) / m320Timed.passageLineHeight).toFixed(1))
        : 0;
      record("C1.1", "C-mobile-320xl", "320x640 xl (3-Part timed): 0 overflow, single-line timer, and readable passage/question viewport heights (>=140px)",
        m320Timed.docOverflow === 0 && (m320Timed.tlLabel?.height || 99) <= 22 && m320Timed.passage.height >= 140 && m320Timed.questions.height >= 160,
        { docOverflow: m320Timed.docOverflow, tlLabelH: m320Timed.tlLabel?.height, examBarH: m320Timed.examBar.height, partBandH: m320Timed.partBand.height, examNavH: m320Timed.examNav.height, examBodyH: m320Timed.examBody.height, passageH: m320Timed.passage.height, questionsH: m320Timed.questions.height, estPassageLines: visibleLines320 },
        { category: "layout_accessibility", severity: "high" }
      );

      // Test AnnoMenu & MarkPop clipping on 320x640 xl!
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "Along", occurrence: 0 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      const annoLeft320 = await measurePopupBounds(page, ".anno-menu");
      await page.screenshot({ path: join(SHOT_DIR, "C1-mobile-320x640-xl-annomenu-clip.png") });
      await page.locator(".passage .p-title").click({ force: true });

      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "thermal equilibrium", occurrence: 0 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator('.anno-menu .am-tool[aria-label="加批注"]').click();
      await waitUntil(() => page.locator(".mark-pop").isVisible(), 2000);
      const markPop320 = await measurePopupBounds(page, ".mark-pop");
      await page.screenshot({ path: join(SHOT_DIR, "C1-mobile-320x640-xl-markpop.png") });
      await page.locator(".mark-pop textarea").fill("320xl note");
      await page.locator(".passage .p-title").click({ force: true });
      record("C1.2", "C-mobile-320xl", "320x640 xl AnnoMenu & MarkPop stay within 320x640 viewport without horizontal/bottom clipping",
        annoLeft320.clippedLeft === 0 && annoLeft320.clippedRight === 0 &&
        markPop320.clippedLeft === 0 && markPop320.clippedRight === 0 && markPop320.clippedBottom === 0,
        { annoLeft320, markPop320 },
        { category: "layout_accessibility", severity: "high" }
      );

      // Rotate 320x640 -> 640x320 xl (phone landscape!) -> Suspect #13 (reading chrome not tightened like listening!)
      await page.setViewportSize({ width: 640, height: 320 });
      await page.waitForTimeout(250);
      const m640Land = await measureExamLayout(page, "C2-mobile-640x320-xl-land");
      metrics.push(m640Land);
      await page.screenshot({ path: join(SHOT_DIR, "C2-mobile-640x320-xl-land.png") });
      record("C2.1", "C-mobile-320xl", "640x320 xl rotated landscape (3-Part reading) preserves >=140px reading/question body height & 0 overflow",
        m640Land.docOverflow === 0 && m640Land.examBody.height >= 140 && m640Land.passage.height >= 140 && m640Land.questions.height >= 140,
        { docOverflow: m640Land.docOverflow, examBarH: m640Land.examBar.height, partBandH: m640Land.partBand.height, examNavH: m640Land.examNav.height, examBodyH: m640Land.examBody.height, passageH: m640Land.passage.height, questionsH: m640Land.questions.height },
        { category: "layout_accessibility", severity: "high" }
      );

      // Check untimed mode at 320x640 xl!
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto(`${baseUrl}#/exam/reading-long-3p?fresh=1&from=library`, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards", { timeout: 10000 });
      await page.locator(".ts-card").nth(1).click(); // Untimed
      await page.locator(".modal .btn.primary").click();
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(200);
      const m320Untimed = await measureExamLayout(page, "C3-mobile-320x640-xl-untimed");
      metrics.push(m320Untimed);
      await page.screenshot({ path: join(SHOT_DIR, "C3-mobile-320x640-xl-untimed.png") });
      record("C3.1", "C-mobile-320xl", "320x640 xl untimed (3-Part): 0 overflow, single-line timer, and passage >=120px",
        m320Untimed.docOverflow === 0 && (m320Untimed.tlLabel?.height || 99) <= 22 && m320Untimed.passage.height >= 120 && m320Untimed.questions.height >= 140,
        { docOverflow: m320Untimed.docOverflow, tlLabelH: m320Untimed.tlLabel?.height, examBarH: m320Untimed.examBar.height, partBandH: m320Untimed.partBand.height, examNavH: m320Untimed.examNav.height, examBodyH: m320Untimed.examBody.height, passageH: m320Untimed.passage.height, questionsH: m320Untimed.questions.height },
        { category: "layout_accessibility", severity: "high" }
      );

      // Check Part 3 MapGrid at 320x640 xl
      await page.locator(".part-band .seg button").nth(2).click();
      await page.waitForSelector(".map-table", { timeout: 5000 });
      await page.waitForTimeout(200);
      const map320 = await page.evaluate(() => ({
        docOverflow: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
        mqW: Math.round(document.querySelector(".map-table td.mq")?.getBoundingClientRect().width || 0),
        mapClientW: Math.round(document.querySelector(".map-scroll")?.clientWidth || 0),
        mapScrollW: Math.round(document.querySelector(".map-scroll")?.scrollWidth || 0)
      }));
      await page.screenshot({ path: join(SHOT_DIR, "C3-mobile-320x640-xl-part3-mapgrid.png") });
      record("C3.2", "C-mobile-320xl", "320x640 xl Part 3 MapGrid has 0 document overflow and scrollable radio columns",
        map320.docOverflow === 0 && map320.mapScrollW > map320.mapClientW,
        map320
      );

      // ReviewView at 320x640 xl & 640x320 xl
      const firstRevId = [...state.reviews.keys()][0];
      await page.goto(`${baseUrl}#/review/${firstRevId}?from=library`, { waitUntil: "networkidle" });
      await page.waitForSelector(".rv-scroll .passage-inner", { timeout: 10000 });
      await page.waitForTimeout(250);
      const mRev320 = await measureReviewLayout(page, "C4-review-320x640-xl");
      metrics.push(mRev320);
      await page.screenshot({ path: join(SHOT_DIR, "C4-review-320x640-xl.png") });
      await page.setViewportSize({ width: 640, height: 320 });
      await page.waitForTimeout(250);
      const mRev640 = await measureReviewLayout(page, "C4-review-640x320-xl");
      metrics.push(mRev640);
      await page.screenshot({ path: join(SHOT_DIR, "C4-review-640x320-xl.png") });
      record("C4.1", "C-mobile-320xl", "ReviewView 320x640 xl & 640x320 xl: 0 overflow and >=160px passage height",
        mRev320.docOverflow === 0 && mRev320.rvScroll.height >= 180 && mRev640.docOverflow === 0 && mRev640.rvScroll.height >= 160,
        { m320: { docOverflow: mRev320.docOverflow, rvScrollH: mRev320.rvScroll.height, cardsH: mRev320.cards?.height }, m640: { docOverflow: mRev640.docOverflow, rvScrollH: mRev640.rvScroll.height, cardsH: mRev640.cards?.height } }
      );

      await context.close();
    }

    // =========================================================================
    // SUITE D: Edge & Negative Regression Cases
    // =========================================================================
    {
      state.records.clear();
      const { context, page } = await newTrackedContext({ width: 1280, height: 800 });
      const examUrl = `${baseUrl}#/exam/reading-long-3p?from=library`;
      await page.goto(examUrl, { waitUntil: "networkidle" });
      await page.waitForSelector(".ts-cards", { timeout: 10000 });
      await page.locator(".modal .btn.primary").click();
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(200);

      // D1: Select text spanning across paragraph boundary (including skipped .pl label "B"!)
      const d1Sel = await page.evaluate(() => {
        const p0 = document.querySelectorAll(".passage .para")[0];
        const p1 = document.querySelectorAll(".passage .para")[1];
        const s0 = p0.querySelectorAll("span.s");
        const lastS0 = s0[s0.length - 1];
        const firstS1 = p1.querySelector("span.s");
        const r = document.createRange();
        r.setStart(lastS0.firstChild, Math.max(0, lastS0.firstChild.length - 18));
        r.setEnd(firstS1.firstChild, 18);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        firstS1.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
        return { selected: sel.toString() };
      });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator(".anno-menu .am-dot.c-yellow").click();
      await page.waitForTimeout(120);
      const d1Marks = await inspectMarks(page, '.passage [data-anno-root]');
      const d1HasSkippedLabel = d1Marks.marks.some((m) => /\bB\b/.test(m.text));
      record("D1", "D-edge", "Cross-paragraph highlight excludes data-anno-skip paragraph label 'B' cleanly",
        d1Marks.marks.length === 1 && !d1HasSkippedLabel && d1Marks.marks[0].text.includes("The key mechanical"),
        { d1Sel, d1Mark: d1Marks.marks[0] || null }
      );

      // D2: Highlight 1st & 3rd occurrences of "sediment capture", delete ONLY 3rd -> 1st stays intact!
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "sediment capture", occurrence: 0 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator(".anno-menu .am-dot.c-green").click();
      await page.waitForTimeout(100);
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "sediment capture", occurrence: 2 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator(".anno-menu .am-dot.c-pink").click();
      await page.waitForTimeout(100);
      // Click the pink mark (3rd occurrence) -> remove it via MarkPop
      await page.locator('.passage mark.anno.c-pink').first().click();
      await waitUntil(() => page.locator(".mark-pop .mp-item").isVisible(), 2000);
      await page.locator(".mark-pop .mp-item").first().click();
      await page.waitForTimeout(120);
      const d2Marks = await inspectMarks(page, '.passage [data-anno-root]');
      const d2Sediment = d2Marks.marks.filter((m) => m.text === "sediment capture");
      record("D2", "D-edge", "Deleting 3rd occurrence of repeated phrase 'sediment capture' preserves 1st occurrence intact",
        d2Sediment.length === 1 && d2Sediment[0].occurrenceIndex === 0 && d2Sediment[0].className.includes("c-green"),
        { d2Sediment }
      );

      // D3: Empty note creation -> close without typing -> negative check: empty note is pruned (0 ghost notes)
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "thermal equilibrium", occurrence: 0 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator('.anno-menu .am-tool[aria-label="加批注"]').click();
      await waitUntil(() => page.locator(".mark-pop textarea").isVisible(), 2000);
      await page.locator(".passage .p-title").click({ force: true });
      await page.waitForTimeout(150);
      const d3NoteIcons = await page.locator(".passage .anno-note-ic").count();
      const d3Badge = await page.locator(".exam-bar .bar-btn .count").count();
      record("D3", "D-edge", "Empty note is pruned on close without leaving ghost note icons or badge",
        d3NoteIcons === 0 && d3Badge === 0,
        { d3NoteIcons, d3Badge }
      );

      // D4: Type a note in MarkPop, then IMMEDIATELY reload (<100ms, before 400ms debounce!) -> beforeunload saves it!
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "thermal equilibrium", occurrence: 3 });
      await waitUntil(() => page.locator(".anno-menu").isVisible(), 2000);
      await page.locator('.anno-menu .am-tool[aria-label="加批注"]').click();
      await waitUntil(() => page.locator(".mark-pop textarea").isVisible(), 2000);
      await page.locator(".mark-pop textarea").fill("Immediate reload note <400ms");
      // Reload immediately without waiting 400ms!
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".passage-inner .para", { timeout: 10000 });
      await page.waitForTimeout(250);
      const d4Marks = await inspectMarks(page, '.passage [data-anno-root]');
      const d4Note = d4Marks.marks.find((m) => m.layer === "nt" && m.occurrenceIndex === 3);
      record("D4", "D-edge", "Note typed in MarkPop and immediately reloaded (<400ms debounce) is preserved via beforeunload/pagehide",
        Boolean(d4Note && d4Note.noteIcon?.title === "Immediate reload note <400ms"),
        { d4Note: d4Note || null },
        { category: "data_integrity", severity: "high" }
      );

      // D5: Touch-only selection simulation (Selection + selectionchange + touchend, NO mouseup)
      await page.locator(".passage .p-title").click({ force: true });
      await selectOccurrence(page, { rootSelector: '.passage [data-anno-root]', phrase: "cordgrass", occurrence: 0, trigger: "touch" });
      await page.waitForTimeout(200);
      const d5AnnoVisibleOnTouch = await page.locator(".anno-menu").isVisible();
      record("D5", "D-edge", "Touch-only selection (selectionchange + touchend without mouseup) opens AnnoMenu",
        d5AnnoVisibleOnTouch,
        { d5AnnoVisibleOnTouch, note: d5AnnoVisibleOnTouch ? "opened" : "ExamView/ReviewView only bind @mouseup and @contextmenu (no selectionchange/touchend listener); touch-handle selection on mobile browsers may not open AnnoMenu" },
        { category: "functional", severity: "medium" }
      );

      // D6: ReviewView showAnswers = false ("不显示答案" mode) hides .qref & .s.active while keeping exam marks aligned!
      const firstRevId = [...state.reviews.keys()][0];
      await page.goto(`${baseUrl}#/review/${firstRevId}?fresh=1&from=library`, { waitUntil: "networkidle" });
      await waitUntil(() => page.locator(".modal .ts-card").first().isVisible(), 4000);
      await page.locator(".modal .ts-card").nth(0).click(); // "不显示答案"
      await page.locator(".modal .btn.primary").click();
      await page.waitForSelector(".rv-scroll .passage-inner", { timeout: 8000 });
      await page.waitForTimeout(250);
      const d6State = await page.evaluate(() => ({
        qrefCount: document.querySelectorAll(".rv-scroll .qref").length,
        activeSentCount: document.querySelectorAll(".rv-scroll span.s.active").length,
        hiddenAnsText: document.querySelector(".hidden-ans")?.textContent?.trim() || ""
      }));
      const d6Marks = await inspectMarks(page, '.rv-text [data-anno-root]');
      record("D6", "D-edge", "ReviewView '不显示答案' hides answer badges/sentences while preserving exam marks on exact occurrences",
        d6State.qrefCount === 0 && d6State.activeSentCount === 0 && Boolean(d6State.hiddenAnsText) &&
        d6Marks.marks.some((m) => m.layer === "bg" && m.text === "thermal equilibrium" && m.occurrenceIndex === 1),
        { d6State, d6MarksCount: d6Marks.marks.length }
      );

      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  // Final runtime hygiene check
  const consoleErrors = telemetry.consoleLogs.filter((c) => c.type === "error");
  record("HYGIENE", "runtime", "Zero external network requests and zero uncaught pageErrors across all suites",
    telemetry.externalRequests.length === 0 && telemetry.pageErrors.length === 0,
    { externalRequests: telemetry.externalRequests.length, pageErrors: telemetry.pageErrors.length, consoleErrors: consoleErrors.length, apiCalls: state.apiLog.length }
  );

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    total: checks.length,
    passed: checks.filter((c) => c.pass).length,
    failed: checks.filter((c) => !c.pass && c.category !== "ux_observation").length,
    uxNotes: checks.filter((c) => !c.pass && c.category === "ux_observation").length,
    snapshotDir: SNAPSHOT_DIR,
    distDir: DIST_DIR,
    outDir: OUT_DIR
  };

  writeFileSync(join(OUT_DIR, "results.json"), JSON.stringify({ summary, checks }, null, 2), "utf8");
  writeFileSync(join(OUT_DIR, "metrics.json"), JSON.stringify({ metrics }, null, 2), "utf8");
  writeFileSync(join(OUT_DIR, "telemetry.json"), JSON.stringify({ ...telemetry, apiLog: state.apiLog }, null, 2), "utf8");

  console.log("\n=== SUMMARY ===");
  console.log(JSON.stringify(summary, null, 2));

  // For read-only acceptance, exit code reflects whether any real (non-ux_observation) check failed if READING_STRICT=1, else 0 after writing full evidence.
  if (process.env.READING_STRICT === "1" && summary.failed > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("[FATAL]", err);
  process.exit(1);
});
