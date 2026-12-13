#!/usr/bin/env node
/**
 * 10-audio-access 独立自动回归（真实候选 Vue 组件 + 生产 CSS + 合成 WAV + 无头 Chromium）
 *
 * 覆盖 07-ui-fix 未覆盖项：
 * 1. SampleAnswer / MiniAudio 真实合成 WAV 播放、暂停、拖动进度、键盘可达与焦点、互斥与播完、错误音频可恢复性
 * 2. 深色主题（data-theme="dark"）在 320px 大字号（xl）与桌面（1280×800 regular）的实际渲染：
 *    音频控件裁切/溢出、焦点描边可见性与裁切、WCAG 对比度（含 AI 停止键、音频控件、示范回答、表格与推荐键）
 * 3. AI 发送键扩展热区（.send::before { inset: -4px }）及音频键扩展热区（.ma-btn::before）与相邻控件误触检验
 *    （同时使用 elementFromPoint 几何命中与真实 mouse.click 事件流验证）
 *
 * 退出码：0=全通过，1=发现实证缺陷或断言失败，2=运行环境不可用
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSyntheticWav, serveBufferWithRange } from "./wav.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const WORK_ROOT = resolve(CANDIDATE_DIR, "..");
const JOB_DIR = resolve(WORK_ROOT, "jobs/10-audio-access");
const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");

const TMP_BASE = process.env.UI_VIEWPORT_TMPDIR || process.env.TMPDIR || join(JOB_DIR, "tmp");
const ARTIFACTS_DIR = process.env.UI_VIEWPORT_ARTIFACTS_DIR || join(JOB_DIR, "evidence");
const KEEP_PROFILE = process.env.UI_VIEWPORT_KEEP_PROFILE === "1";

mkdirSync(TMP_BASE, { recursive: true });
if (ARTIFACTS_DIR) mkdirSync(ARTIFACTS_DIR, { recursive: true });

// Pre-generate deterministic synthetic WAV buffers in memory (~220 KB total)
const WAV_12S = createSyntheticWav({ durationSec: 12.0, sampleRate: 8000, freqHz: 440 });
const WAV_ALT_10S = createSyntheticWav({ durationSec: 10.0, sampleRate: 8000, freqHz: 523.25 });
const WAV_SHORT_06S = createSyntheticWav({ durationSec: 0.6, sampleRate: 8000, freqHz: 659.25 });
const CORRUPT_WAV_BYTES = Buffer.from("NOT_A_VALID_RIFF_WAVE_PAYLOAD_0123456789", "utf8");

const SYNTHETIC_CHAT_MARKDOWN = [
  "#### 表达升级与对比表",
  "先看 [第 2 句](#sentence-2) 的建筑细节描写，再对照下面的深色主题表格：",
  "",
  "| 维度 | 原句表达 | 高分改写 | 考官关注点 |",
  "| --- | --- | --- | --- |",
  "| 词汇 | nice old building | timber pavilion blending traditional craftsmanship | Lexical Resource |",
  "| 连贯 | and then I go there | Whenever I feel drained, sitting there helps me unwind. | Fluency & Coherence |"
].join("\n");

const SYNTHETIC_GRADE = {
  overallBand: 7.0,
  bandRange: { low: 6.5, high: 7.5 },
  scores: {
    fluencyAndCoherence: 7.0,
    lexicalResource: 7.0,
    grammaticalRangeAndAccuracy: 6.5,
    pronunciation: null
  },
  annotations: [
    {
      start: 0,
      end: 17,
      type: "vocabulary",
      comment: "可以换成更具画面感的开场短语。",
      suggestion: "I would like to describe"
    }
  ],
  improvementChecklist: ["用具体视觉细节替代泛泛形容词。"],
  rewrite: "I would like to describe a riverside timber pavilion that blends traditional craftsmanship with modern acoustics.",
  disclaimer: "AI 评分仅供参考，不能替代官方考官打分",
  limitations: ["仅基于文字转写评估"]
};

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
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function createMockServerMiddleware(state) {
  return (req, res, next) => {
    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    // Synthetic WAV media endpoints
    if (pathname === "/media/synthetic/sample-12s.wav") {
      state.audioHits.sample12s += 1;
      serveBufferWithRange(req, res, WAV_12S, "audio/wav");
      return;
    }
    if (pathname === "/media/synthetic/sample-alt-10s.wav") {
      state.audioHits.sampleAlt10s += 1;
      serveBufferWithRange(req, res, WAV_ALT_10S, "audio/wav");
      return;
    }
    if (pathname === "/media/synthetic/sample-short-06s.wav") {
      state.audioHits.short06s += 1;
      serveBufferWithRange(req, res, WAV_SHORT_06S, "audio/wav");
      return;
    }
    if (pathname === "/media/synthetic/broken-404.wav") {
      state.audioHits.broken404 += 1;
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Synthetic 404 Audio Not Found");
      return;
    }
    if (pathname === "/media/synthetic/corrupt.wav") {
      state.audioHits.corruptWav += 1;
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": String(CORRUPT_WAV_BYTES.length),
        "Cache-Control": "no-store"
      });
      res.end(CORRUPT_WAV_BYTES);
      return;
    }

    // Synthetic AI & local APIs
    if (pathname === "/ai/status") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { status: "ready", capabilities: ["chat", "transcribe"] } }));
      return;
    }
    if (pathname === "/ai/conversations") {
      const scope = urlObj.searchParams.get("scope") || "";
      const list = scope === "audio-access:dark-hit" ? [{ id: "conv-dark-1", scope, updatedAt: "2026-12-12T12:00:00.000Z" }] : [];
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { conversations: list } }));
      return;
    }
    if (pathname === "/ai/conversations/conv-dark-1") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          code: "200",
          data: {
            id: "conv-dark-1",
            messages: [
              { role: "user", content: "请对比我的建筑地标表达并给高分改写" },
              { role: "assistant", content: SYNTHETIC_CHAT_MARKDOWN }
            ]
          }
        })
      );
      return;
    }
    if (pathname === "/ai/chat" && req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        let parsed = {};
        try {
          parsed = JSON.parse(raw || "{}");
        } catch {
          parsed = {};
        }
        const content = parsed?.messages?.[0]?.content || "";
        state.chatLog.push({ content, at: Date.now() });
        const slow = /__SLOW_STREAM__/.test(content);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        });
        res.write(`event: meta\ndata: ${JSON.stringify({ conversationId: "conv-dark-1" })}\n\n`);
        if (slow) {
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.write(`event: delta\ndata: ${JSON.stringify({ text: "slow done" })}\n\n`);
              res.write(`event: done\ndata: ${JSON.stringify({ conversationId: "conv-dark-1" })}\n\n`);
              res.end();
            }
          }, 15000);
          req.on("close", () => clearTimeout(timer));
          return;
        }
        res.write(`event: delta\ndata: ${JSON.stringify({ text: `收到合成提问：${content}` })}\n\n`);
        res.write(`event: done\ndata: ${JSON.stringify({ conversationId: "conv-dark-1", usage: { totalTokens: 64 } })}\n\n`);
        res.end();
      });
      return;
    }
    if (pathname === "/ai/grade/speaking" && req.method === "POST") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: SYNTHETIC_GRADE }));
      return;
    }
    if (pathname === "/api/local/speaking/sets") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { sets: [] } }));
      return;
    }
    if (pathname === "/api/local/speaking/records") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { practiced: {}, history: [] } }));
      return;
    }
    if (pathname.startsWith("/api/local/kv/")) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { value: null } }));
      return;
    }
    next();
  };
}

const results = [];
function recordCheck(id, ok, detail = {}) {
  results.push({ id, ok, detail });
  const tag = ok ? "PASS" : "FAIL";
  const summary = typeof detail === "string" ? detail : JSON.stringify(detail);
  console.log(`[${tag}] ${id}${summary && summary !== "{}" ? " :: " + summary : ""}`);
}

async function openHarness(ctx, baseUrl, query, viewport) {
  const page = await ctx.newPage();
  const externalRequests = [];
  const pageErrors = [];
  await page.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(baseUrl) || u.startsWith("data:") || u.startsWith("blob:")) {
      return route.continue();
    }
    externalRequests.push(u);
    return route.abort("blockedbyclient");
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.setViewportSize(viewport);
  await page.goto(`${baseUrl}/tests/audio-access/harness.html?${query}`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => Boolean(window.__audioHarness?.ready), { timeout: 15000 });
  return { page, externalRequests, pageErrors };
}

/**
 * Browser-side WCAG 2.1 contrast helper (composites semi-transparent ancestor backgrounds).
 */
async function measureElementContrast(page, selector, opts = {}) {
  return page.evaluate(
    ({ sel, pseudo, colorProp, bgProp, compareAgainstParentBg }) => {
      const el = document.querySelector(sel);
      if (!el) return { found: false, sel };
      const parseRgba = (str) => {
        if (!str || str === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
        const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i);
        if (!m) return null;
        return {
          r: Number(m[1]),
          g: Number(m[2]),
          b: Number(m[3]),
          a: m[4] === undefined ? 1 : Number(m[4])
        };
      };
      const blend = (fg, bg) => {
        const a = fg.a;
        return {
          r: fg.r * a + bg.r * (1 - a),
          g: fg.g * a + bg.g * (1 - a),
          b: fg.b * a + bg.b * (1 - a),
          a: 1
        };
      };
      const effBg = (node, includeSelf = true) => {
        const layers = [];
        let cur = includeSelf ? node : node.parentElement;
        while (cur) {
          const c = parseRgba(getComputedStyle(cur).backgroundColor);
          if (c && c.a > 0) layers.push(c);
          cur = cur.parentElement;
        }
        // Start from root opaque canvas
        let base = { r: 38, g: 38, b: 36, a: 1 };
        for (let i = layers.length - 1; i >= 0; i--) {
          base = blend(layers[i], base);
        }
        return base;
      };
      const lum = ({ r, g, b }) => {
        const f = (v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const ratio = (c1, c2) => {
        const l1 = lum(c1);
        const l2 = lum(c2);
        return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
      };
      const fmt = (c) => `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;

      const cs = pseudo ? getComputedStyle(el, pseudo) : getComputedStyle(el);
      const rawFg = parseRgba(cs[colorProp || "color"]);
      let bg;
      if (bgProp) {
        const rawBg = parseRgba(cs[bgProp]);
        const parentBg = effBg(el, false);
        bg = rawBg ? blend(rawBg, parentBg) : parentBg;
      } else {
        bg = effBg(el, !compareAgainstParentBg);
      }
      const fg = rawFg ? blend(rawFg, bg) : null;
      return {
        found: true,
        sel,
        pseudo: pseudo || null,
        fgRaw: cs[colorProp || "color"],
        fgResolved: fg ? fmt(fg) : null,
        bgResolved: fmt(bg),
        contrast: fg ? ratio(fg, bg) : 0,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight
      };
    },
    {
      sel: selector,
      pseudo: opts.pseudo || null,
      colorProp: opts.colorProp || "color",
      bgProp: opts.bgProp || null,
      compareAgainstParentBg: Boolean(opts.compareAgainstParentBg)
    }
  );
}

async function saveShot(page, filename) {
  if (!ARTIFACTS_DIR) return null;
  const out = join(ARTIFACTS_DIR, filename);
  await page.screenshot({ path: out, fullPage: false });
  return out;
}

// ============================================================================
// Suite A: Real Synthetic WAV Playback, Scrubbing, Keyboard, & Error Recovery
// ============================================================================
async function runAudioInteractionChecks(ctx, baseUrl, serverState) {
  // 1. Pre-play scrub & keyboard seek check (tests whether user can scrub/seek BEFORE clicking Play)
  {
    const { page, externalRequests, pageErrors } = await openHarness(
      ctx,
      baseUrl,
      "scenario=audio-lab&theme=dark&scale=regular",
      { width: 1280, height: 800 }
    );
    const slider = page.locator('[data-testid="sample-card"] .ma-track');
    await slider.waitFor({ state: "visible" });
    const beforeState = await slider.evaluate((el) => ({
      role: el.getAttribute("role"),
      tabindex: el.getAttribute("tabindex"),
      valuemin: el.getAttribute("aria-valuemin"),
      valuemax: el.getAttribute("aria-valuemax"),
      valuenow: el.getAttribute("aria-valuenow"),
      barWidth: el.querySelector("i")?.style.width || ""
    }));

    // Attempt pointer scrub at 50% BEFORE pressing Play
    const box = await slider.boundingBox();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.waitForTimeout(300);
    const afterPreplayClick = await slider.evaluate((el) => ({
      valuemax: Number(el.getAttribute("aria-valuemax") || 0),
      valuenow: Number(el.getAttribute("aria-valuenow") || 0),
      barWidth: el.querySelector("i")?.style.width || "",
      labelText: el.closest(".mini-audio")?.querySelector(".ma-t")?.textContent?.trim() || ""
    }));

    // Attempt keyboard ArrowRight BEFORE pressing Play (fresh page to isolate from pointer click)
    await page.close();
    const fresh = await openHarness(
      ctx,
      baseUrl,
      "scenario=audio-lab&theme=dark&scale=regular",
      { width: 1280, height: 800 }
    );
    const freshSlider = fresh.page.locator('[data-testid="sample-card"] .ma-track');
    await freshSlider.focus();
    await fresh.page.keyboard.press("ArrowRight");
    await fresh.page.waitForTimeout(300);
    const afterPreplayKey = await freshSlider.evaluate((el) => ({
      valuemax: Number(el.getAttribute("aria-valuemax") || 0),
      valuenow: Number(el.getAttribute("aria-valuenow") || 0),
      barWidth: el.querySelector("i")?.style.width || "",
      labelText: el.closest(".mini-audio")?.querySelector(".ma-t")?.textContent?.trim() || ""
    }));

    const preplayOk =
      afterPreplayClick.valuenow >= 4 &&
      afterPreplayKey.valuenow >= 4 &&
      externalRequests.length === 0 &&
      pageErrors.length === 0 &&
      fresh.pageErrors.length === 0;
    recordCheck("Audio/preplay-slider-seek-and-metadata", preplayOk, {
      beforeState,
      afterPreplayClick,
      afterPreplayKey,
      note: preplayOk
        ? "Slider loaded metadata and allowed pre-play seek"
        : "Slider rendered with aria-valuemax=0 before first Play; lazy ensure() prevents pre-play pointer scrub and keyboard ArrowRight seek"
    });
    await fresh.page.close();
  }

  // 2. Real WAV Play, Pause, Pointer Drag Scrub, and Keyboard Seek (after metadata loads)
  {
    const { page, externalRequests, pageErrors } = await openHarness(
      ctx,
      baseUrl,
      "scenario=audio-lab&theme=dark&scale=regular",
      { width: 1280, height: 800 }
    );
    const sampleAudio = page.locator('[data-testid="sample-card"] .mini-audio');
    const playBtn = sampleAudio.locator(".ma-btn");
    const slider = sampleAudio.locator(".ma-track");

    // Click Play and verify real HTMLAudioElement playback progresses
    await playBtn.click();
    await page.waitForFunction(
      () => {
        const pill = document.querySelector('[data-testid="sample-card"] .mini-audio');
        const tr = pill?.querySelector(".ma-track");
        const active = Array.from(window.__miniAudios || []).find((a) => !a.paused);
        return (
          pill?.classList.contains("on") &&
          Number(tr?.getAttribute("aria-valuemax") || 0) >= 11 &&
          Boolean(active && active.currentTime >= 0.25)
        );
      },
      { timeout: 6000 }
    );

    const playingMetrics = await page.evaluate(() => {
      const pill = document.querySelector('[data-testid="sample-card"] .mini-audio');
      const btn = pill?.querySelector(".ma-btn");
      const tr = pill?.querySelector(".ma-track");
      const audios = Array.from(window.__miniAudios || []);
      const active = audios.find((a) => !a.paused) || audios[0] || null;
      return {
        hasOnClass: pill?.classList.contains("on") || false,
        ariaLabel: btn?.getAttribute("aria-label") || "",
        valuemax: Number(tr?.getAttribute("aria-valuemax") || 0),
        valuenow: Number(tr?.getAttribute("aria-valuenow") || 0),
        timeText: pill?.querySelector(".ma-t")?.textContent?.trim() || "",
        audioCurrentTime: active ? Number(active.currentTime.toFixed(2)) : -1,
        audioDuration: active ? Number(active.duration.toFixed(2)) : -1,
        audioPaused: active ? active.paused : true
      };
    });

    // Click Pause and confirm time freezes
    await playBtn.click();
    await page.waitForTimeout(150);
    const paused1 = await page.evaluate(() => {
      const pill = document.querySelector('[data-testid="sample-card"] .mini-audio');
      const btn = pill?.querySelector(".ma-btn");
      const active = Array.from(window.__miniAudios || [])[0] || null;
      return {
        hasOnClass: pill?.classList.contains("on") || false,
        ariaLabel: btn?.getAttribute("aria-label") || "",
        audioCurrentTime: active ? Number(active.currentTime.toFixed(2)) : -1,
        audioPaused: active ? active.paused : null
      };
    });
    await page.waitForTimeout(300);
    const paused2Time = await page.evaluate(() => {
      const active = Array.from(window.__miniAudios || [])[0] || null;
      return active ? Number(active.currentTime.toFixed(2)) : -1;
    });

    const okPlayPause =
      playingMetrics.hasOnClass &&
      playingMetrics.ariaLabel === "暂停" &&
      playingMetrics.audioDuration >= 11.5 &&
      playingMetrics.audioDuration <= 12.5 &&
      playingMetrics.audioCurrentTime >= 0.2 &&
      !playingMetrics.audioPaused &&
      !paused1.hasOnClass &&
      paused1.ariaLabel === "播放" &&
      paused1.audioPaused === true &&
      Math.abs(paused2Time - paused1.audioCurrentTime) < 0.05 &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    recordCheck("Audio/sample-answer-play-pause", okPlayPause, {
      playingMetrics,
      paused1,
      paused2Time,
      sample12sHits: serverState.audioHits.sample12s
    });

    // Pointer drag scrub on .ma-track (press at 25%, drag to 75%, release)
    const sbox = await slider.boundingBox();
    await page.mouse.move(sbox.x + sbox.width * 0.25, sbox.y + sbox.height * 0.5);
    await page.mouse.down();
    const midScrub = await page.evaluate(() => {
      const tr = document.querySelector('[data-testid="sample-card"] .ma-track');
      const active = Array.from(window.__miniAudios || [])[0] || null;
      return {
        valuenow: Number(tr?.getAttribute("aria-valuenow") || 0),
        barWidth: tr?.querySelector("i")?.style.width || "",
        currentTime: active ? Number(active.currentTime.toFixed(2)) : -1
      };
    });
    await page.mouse.move(sbox.x + sbox.width * 0.75, sbox.y + sbox.height * 0.5, { steps: 6 });
    const dragScrub = await page.evaluate(() => {
      const tr = document.querySelector('[data-testid="sample-card"] .ma-track');
      const active = Array.from(window.__miniAudios || [])[0] || null;
      return {
        valuenow: Number(tr?.getAttribute("aria-valuenow") || 0),
        barWidth: tr?.querySelector("i")?.style.width || "",
        timeText: tr?.closest(".mini-audio")?.querySelector(".ma-t")?.textContent?.trim() || "",
        currentTime: active ? Number(active.currentTime.toFixed(2)) : -1,
        focusedTag: document.activeElement?.className || ""
      };
    });
    await page.mouse.up();

    const okScrub =
      midScrub.currentTime >= 2.2 &&
      midScrub.currentTime <= 3.8 &&
      dragScrub.currentTime >= 8.0 &&
      dragScrub.currentTime <= 10.0 &&
      dragScrub.valuenow >= 8 &&
      dragScrub.valuenow <= 10 &&
      dragScrub.focusedTag.includes("ma-track") &&
      pageErrors.length === 0;
    recordCheck("Audio/sample-answer-pointer-scrub", okScrub, { midScrub, dragScrub });

    // Keyboard navigation & focus-visible on .ma-btn and .ma-track
    await page.locator('[data-testid="sample-card"] .spk-band-chip').click();
    // Tab into .ma-btn then .ma-track
    let reachedBtn = false;
    let btnFocusStyle = null;
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          isBtn: el.matches('[data-testid="sample-card"] .ma-btn'),
          outlineStyle: cs.outlineStyle,
          outlineWidth: cs.outlineWidth,
          outlineColor: cs.outlineColor
        };
      });
      if (info?.isBtn) {
        reachedBtn = true;
        btnFocusStyle = info;
        break;
      }
    }
    // Toggle play/pause via Space & Enter on .ma-btn
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    const spacePlaying = await sampleAudio.evaluate((el) => el.classList.contains("on"));
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    const enterPaused = await sampleAudio.evaluate((el) => !el.classList.contains("on"));

    // Tab to .ma-track slider and test Home -> ArrowRight (+5s) -> ArrowLeft (-5s) -> Shift+ArrowRight (clamped 12s) -> End (12s)
    await page.keyboard.press("Tab");
    const sliderFocus = await page.evaluate(() => {
      const el = document.activeElement;
      const cs = el ? getComputedStyle(el) : null;
      return {
        isTrack: Boolean(el?.matches('[data-testid="sample-card"] .ma-track')),
        outlineStyle: cs?.outlineStyle || "",
        outlineWidth: cs?.outlineWidth || "",
        outlineColor: cs?.outlineColor || ""
      };
    });

    await page.keyboard.press("Home");
    const tHome = await slider.evaluate((el) => Number(el.getAttribute("aria-valuenow") || -1));
    await page.keyboard.press("ArrowRight");
    const tRight = await slider.evaluate((el) => Number(el.getAttribute("aria-valuenow") || -1));
    await page.keyboard.press("Shift+ArrowRight");
    const tShiftRight = await slider.evaluate((el) => Number(el.getAttribute("aria-valuenow") || -1));
    await page.keyboard.press("ArrowLeft");
    const tLeft = await slider.evaluate((el) => Number(el.getAttribute("aria-valuenow") || -1));
    await page.keyboard.press("End");
    const tEnd = await slider.evaluate((el) => Number(el.getAttribute("aria-valuenow") || -1));

    const okKeyboard =
      reachedBtn &&
      btnFocusStyle?.outlineStyle === "solid" &&
      spacePlaying &&
      enterPaused &&
      sliderFocus.isTrack &&
      sliderFocus.outlineStyle === "solid" &&
      tHome === 0 &&
      tRight === 5 &&
      tShiftRight === 12 &&
      tLeft === 7 &&
      tEnd === 12 &&
      pageErrors.length === 0;
    recordCheck("Audio/sample-answer-keyboard-focus-and-seek", okKeyboard, {
      reachedBtn,
      btnFocusStyle,
      spacePlaying,
      enterPaused,
      sliderFocus,
      keySequence: { tHome, tRight, tShiftRight, tLeft, tEnd }
    });

    // Mutual exclusion (stopOthers) + natural ended event on 0.6s WAV
    const primaryBtn = page.locator('[data-testid="mini-primary"] .ma-btn');
    const shortBtn = page.locator('[data-testid="mini-short"] .ma-btn');
    await primaryBtn.click();
    await page.waitForFunction(() => document.querySelector('[data-testid="mini-primary"] .mini-audio')?.classList.contains("on"), { timeout: 5000 });
    await shortBtn.click();
    await page.waitForTimeout(150);
    const afterSwitch = await page.evaluate(() => ({
      primaryOn: document.querySelector('[data-testid="mini-primary"] .mini-audio')?.classList.contains("on") || false,
      shortOn: document.querySelector('[data-testid="mini-short"] .mini-audio')?.classList.contains("on") || false
    }));
    // Wait for 0.6s short WAV to naturally finish
    await page.waitForFunction(
      () => (window.__audioHarness?.endedEvents || []).includes("short"),
      { timeout: 5000 }
    );
    const afterShortEnded = await page.evaluate(() => {
      const pill = document.querySelector('[data-testid="mini-short"] .mini-audio');
      const tr = pill?.querySelector(".ma-track");
      return {
        shortOn: pill?.classList.contains("on") || false,
        valuenow: Number(tr?.getAttribute("aria-valuenow") || -1),
        endedEvents: [...(window.__audioHarness?.endedEvents || [])]
      };
    });
    const okMutualAndEnd =
      !afterSwitch.primaryOn &&
      !afterShortEnded.shortOn &&
      afterShortEnded.valuenow === 0 &&
      afterShortEnded.endedEvents.includes("short") &&
      pageErrors.length === 0;
    recordCheck("Audio/mini-audio-mutual-exclusion-and-ended", okMutualAndEnd, {
      afterSwitch,
      afterShortEnded
    });

    await page.close();
  }

  // 3. Broken audio (404 & corrupt WAV) error fallback, focus retention, and src-change recovery
  {
    const { page, externalRequests, pageErrors } = await openHarness(
      ctx,
      baseUrl,
      "scenario=audio-lab&sampleMode=broken404&theme=dark&scale=regular",
      { width: 1280, height: 800 }
    );
    const samplePill = page.locator('[data-testid="sample-card"] .mini-audio');
    const sampleBtn = samplePill.locator(".ma-btn");

    // 404 audio click -> must fall back cleanly without staying stuck in playing=true
    await sampleBtn.click();
    await page.waitForFunction(
      () => {
        const pill = document.querySelector('[data-testid="sample-card"] .mini-audio');
        const txt = pill?.querySelector(".ma-t")?.textContent || "";
        return txt.includes("系统语音") && !pill?.classList.contains("on");
      },
      { timeout: 6000 }
    );
    const after404 = await samplePill.evaluate((pill) => ({
      hasOn: pill.classList.contains("on"),
      hasSlider: Boolean(pill.querySelector(".ma-track")),
      label: pill.querySelector(".ma-t")?.textContent?.trim() || "",
      title: pill.getAttribute("title") || ""
    }));

    // Second click in fallback mode must not hang or throw (offline Linux headless has 0 voices -> resolves <= 1.2s)
    await sampleBtn.click();
    await page.waitForTimeout(1000);
    const after404FallbackClick = await samplePill.evaluate((pill) => ({
      hasOn: pill.classList.contains("on"),
      ariaLabel: pill.querySelector(".ma-btn")?.getAttribute("aria-label") || ""
    }));

    // Switch to corrupt WAV -> click play -> must also fall back cleanly
    await page.evaluate(() => window.__audioHarness.setSampleMode?.("corrupt"));
    await page.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="sample-card"] .ma-track')),
      { timeout: 4000 }
    );
    await sampleBtn.click();
    await page.waitForFunction(
      () => {
        const pill = document.querySelector('[data-testid="sample-card"] .mini-audio');
        return (pill?.querySelector(".ma-t")?.textContent || "").includes("系统语音") && !pill?.classList.contains("on");
      },
      { timeout: 6000 }
    );
    const afterCorrupt = await samplePill.evaluate((pill) => ({
      hasOn: pill.classList.contains("on"),
      hasSlider: Boolean(pill.querySelector(".ma-track")),
      label: pill.querySelector(".ma-t")?.textContent?.trim() || ""
    }));

    // Recovery: switch src from broken/corrupt to valid 12s WAV -> slider returns, plays & seeks normally!
    await page.evaluate(() => window.__audioHarness.setSampleMode?.("valid"));
    await page.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="sample-card"] .ma-track')),
      { timeout: 4000 }
    );
    await sampleBtn.click();
    await page.waitForFunction(
      () => {
        const pill = document.querySelector('[data-testid="sample-card"] .mini-audio');
        const tr = pill?.querySelector(".ma-track");
        return pill?.classList.contains("on") && Number(tr?.getAttribute("aria-valuemax") || 0) >= 11;
      },
      { timeout: 6000 }
    );
    await page.waitForTimeout(300);
    const afterRecovery = await samplePill.evaluate((pill) => ({
      hasOn: pill.classList.contains("on"),
      hasSlider: Boolean(pill.querySelector(".ma-track")),
      valuemax: Number(pill.querySelector(".ma-track")?.getAttribute("aria-valuemax") || 0),
      timeText: pill.querySelector(".ma-t")?.textContent?.trim() || ""
    }));
    await sampleBtn.click(); // pause cleanly

    const okErrorRecovery =
      !after404.hasOn &&
      !after404.hasSlider &&
      after404.label.includes("系统语音") &&
      !after404FallbackClick.hasOn &&
      !afterCorrupt.hasOn &&
      !afterCorrupt.hasSlider &&
      afterCorrupt.label.includes("系统语音") &&
      afterRecovery.hasOn &&
      afterRecovery.hasSlider &&
      afterRecovery.valuemax >= 11 &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    recordCheck("Audio/error-404-corrupt-fallback-and-recovery", okErrorRecovery, {
      after404,
      after404FallbackClick,
      afterCorrupt,
      afterRecovery,
      broken404Hits: serverState.audioHits.broken404,
      corruptHits: serverState.audioHits.corruptWav,
      externalRequests,
      pageErrors
    });

    await page.close();
  }
}

// ============================================================================
// Suite B: Dark Theme Rendering (320px xl & Desktop 1280x800) - Clipping, Focus, Contrast
// ============================================================================
async function runDarkThemeChecks(ctx, baseUrl) {
  const configs = [
    { name: "320-xl-dark", viewport: { width: 320, height: 640 }, scale: "xl" },
    { name: "1280-regular-dark", viewport: { width: 1280, height: 800 }, scale: "regular" }
  ];

  for (const cfg of configs) {
    // B1: SampleAnswer + MiniAudio (real loaded WAV at 50%) in dark theme
    {
      const { page, externalRequests, pageErrors } = await openHarness(
        ctx,
        baseUrl,
        `scenario=audio-lab&theme=dark&scale=${cfg.scale}`,
        cfg.viewport
      );
      const pill = page.locator('[data-testid="sample-card"] .mini-audio');
      await pill.locator(".ma-btn").click();
      await page.waitForFunction(
        () => Number(document.querySelector('[data-testid="sample-card"] .ma-track')?.getAttribute("aria-valuemax") || 0) >= 11,
        { timeout: 6000 }
      );
      // Pause and scrub to 50% (0:06 / 0:12) so filled track + time string are both rendered
      await pill.locator(".ma-btn").click();
      const slider = pill.locator(".ma-track");
      await slider.focus();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight"); // 0:05 / 0:12

      const layout = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="sample-card"]');
        const head = card.querySelector(".spk-smp-head");
        const ma = head.querySelector(".mini-audio");
        const btn = ma.querySelector(".ma-btn");
        const tr = ma.querySelector(".ma-track");
        const fill = tr.querySelector("i");
        const txt = ma.querySelector(".ma-t");
        const chip = head.querySelector(".spk-band-chip");
        const wc = head.querySelector(".muted");
        const rCard = card.getBoundingClientRect();
        const rMa = ma.getBoundingClientRect();
        const rBtn = btn.getBoundingClientRect();
        const rTr = tr.getBoundingClientRect();
        const rTxt = txt.getBoundingClientRect();
        const rChip = chip.getBoundingClientRect();
        const rWc = wc.getBoundingClientRect();
        const overlap = (a, b) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        const trFocus = getComputedStyle(tr);
        return {
          theme: document.documentElement.dataset.theme,
          rootOverflowX: Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
          cardOverflowX: Math.round(card.scrollWidth - card.clientWidth),
          maOverflowX: Math.round(ma.scrollWidth - ma.clientWidth),
          maWithinCard: rMa.left >= rCard.left - 1 && rMa.right <= rCard.right + 1,
          maW: Math.round(rMa.width),
          maH: Math.round(rMa.height),
          btnW: Math.round(rBtn.width),
          btnH: Math.round(rBtn.height),
          trackW: Math.round(rTr.width),
          fillW: Math.round(fill.getBoundingClientRect().width),
          timeText: txt.textContent?.trim() || "",
          timeTextTruncated: txt.scrollWidth - txt.clientWidth > 1,
          timeTextWithinPill: rTxt.right <= rMa.right + 1,
          overlapChipMa: overlap(rChip, rMa),
          overlapWcMa: overlap(rWc, rMa),
          overlapChipWc: overlap(rChip, rWc),
          sliderFocusOutlineStyle: trFocus.outlineStyle,
          sliderFocusOutlineColor: trFocus.outlineColor
        };
      });

      const contrasts = {
        maBtnIcon: await measureElementContrast(page, '[data-testid="sample-card"] .ma-btn'),
        maTimeText: await measureElementContrast(page, '[data-testid="sample-card"] .ma-t'),
        maTrackFilled: await measureElementContrast(page, '[data-testid="sample-card"] .ma-track i', {
          colorProp: "backgroundColor",
          compareAgainstParentBg: true
        }),
        maTrackUnfilled: await measureElementContrast(page, '[data-testid="sample-card"] .ma-track', {
          pseudo: "::before",
          colorProp: "backgroundColor",
          compareAgainstParentBg: true
        }),
        maFocusRing: await measureElementContrast(page, '[data-testid="sample-card"] .ma-track', {
          colorProp: "outlineColor",
          compareAgainstParentBg: true
        }),
        bandChip: await measureElementContrast(page, '[data-testid="sample-card"] .spk-band-chip'),
        sampleBodyText: await measureElementContrast(page, '[data-testid="sample-card"] .spk-smp-text'),
        vocabTitle: await measureElementContrast(page, '[data-testid="sample-card"] .spk-xp-item b'),
        vocabZh: await measureElementContrast(page, '[data-testid="sample-card"] .spk-xp-item .spk-xp-zh'),
        vocabNote: await measureElementContrast(page, '[data-testid="sample-card"] .spk-xp-item .spk-xp-note'),
        tipsText: await measureElementContrast(page, '[data-testid="sample-card"] .spk-smp-tip p')
      };

      await saveShot(page, `dark-sample-audio-${cfg.name}.png`);

      const okAudioLayout =
        layout.theme === "dark" &&
        layout.rootOverflowX <= 0 &&
        layout.cardOverflowX <= 0 &&
        layout.maOverflowX <= 0 &&
        layout.maWithinCard &&
        layout.trackW >= 48 &&
        layout.fillW >= 15 &&
        !layout.timeTextTruncated &&
        layout.timeTextWithinPill &&
        !layout.overlapChipMa &&
        !layout.overlapWcMa &&
        !layout.overlapChipWc &&
        layout.sliderFocusOutlineStyle === "solid" &&
        externalRequests.length === 0 &&
        pageErrors.length === 0;
      recordCheck(`Dark/sample-audio-layout@${cfg.name}`, okAudioLayout, layout);

      // WCAG 2.1 AA contrast checks: text >= 4.5, UI/focus/track >= 3.0
      const okAudioContrast =
        contrasts.maBtnIcon.contrast >= 3.0 &&
        contrasts.maTimeText.contrast >= 4.5 &&
        contrasts.maTrackFilled.contrast >= 3.0 &&
        contrasts.maTrackUnfilled.contrast >= 3.0 &&
        contrasts.maFocusRing.contrast >= 3.0 &&
        contrasts.bandChip.contrast >= 4.5 &&
        contrasts.sampleBodyText.contrast >= 4.5 &&
        contrasts.vocabTitle.contrast >= 4.5 &&
        contrasts.vocabZh.contrast >= 4.5 &&
        contrasts.vocabNote.contrast >= 4.5 &&
        contrasts.tipsText.contrast >= 4.5;
      recordCheck(`Dark/sample-audio-contrast@${cfg.name}`, okAudioContrast, {
        maBtnIcon: contrasts.maBtnIcon.contrast,
        maTimeText: contrasts.maTimeText.contrast,
        maTrackFilled: contrasts.maTrackFilled.contrast,
        maTrackUnfilled: {
          contrast: contrasts.maTrackUnfilled.contrast,
          fg: contrasts.maTrackUnfilled.fgResolved,
          bg: contrasts.maTrackUnfilled.bgResolved
        },
        maFocusRing: contrasts.maFocusRing.contrast,
        bandChip: contrasts.bandChip.contrast,
        sampleBodyText: contrasts.sampleBodyText.contrast,
        vocabTitle: contrasts.vocabTitle.contrast,
        vocabZh: contrasts.vocabZh.contrast,
        vocabNote: contrasts.vocabNote.contrast,
        tipsText: contrasts.tipsText.contrast
      });

      await page.close();
    }

    // B2: SpeakingTopic dark theme (toolbar + compact MiniAudio + expanded SampleAnswer with real WAV)
    {
      const { page, externalRequests, pageErrors } = await openHarness(
        ctx,
        baseUrl,
        `scenario=speaking-topic&theme=dark&scale=${cfg.scale}`,
        cfg.viewport
      );
      await page.locator(".spk-cue-card").waitFor({ state: "visible" });
      await page.locator(".spk-cue-act button").click();
      await page.locator("#spk-topic-cue-sample .mini-audio .ma-btn").click();
      await page.waitForFunction(
        () => Number(document.querySelector("#spk-topic-cue-sample .ma-track")?.getAttribute("aria-valuemax") || 0) >= 11,
        { timeout: 6000 }
      );
      await page.locator("#spk-topic-cue-sample .mini-audio .ma-btn").click(); // pause
      // Also start compact examiner audio on Part 3 Q1 so we can measure .on playing state contrast
      const q1AudioBtn = page.locator(".spk-q-row .spk-q-main .mini-audio.compact .ma-btn").first();
      const q1IdleContrast = await measureElementContrast(page, ".spk-q-row .spk-q-main .mini-audio.compact .ma-btn");
      await q1AudioBtn.click();
      await page.waitForFunction(
        () => document.querySelector(".spk-q-row .spk-q-main .mini-audio.compact")?.classList.contains("on"),
        { timeout: 5000 }
      );
      const q1PlayingContrast = await measureElementContrast(page, ".spk-q-row .spk-q-main .mini-audio.compact .ma-btn");
      await q1AudioBtn.click(); // pause

      // Focus title button via real keyboard Tab so :focus-visible activates in dark theme
      await page.locator(".spk-topic .toolbar button").first().focus();
      await page.keyboard.press("Tab");
      const titleFocusContrast = await measureElementContrast(page, ".spk-title-btn", {
        colorProp: "outlineColor",
        compareAgainstParentBg: true
      });
      const topicMetrics = await page.evaluate(() => {
        const tb = document.querySelector(".spk-topic .toolbar");
        const sample = document.querySelector("#spk-topic-cue-sample");
        const ma = sample?.querySelector(".mini-audio");
        const tr = ma?.querySelector(".ma-track");
        const titleBtn = document.querySelector(".spk-title-btn");
        return {
          toolbarH: Math.round(tb.getBoundingClientRect().height),
          rootOverflowX: Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
          sampleOverflowX: sample ? Math.round(sample.scrollWidth - sample.clientWidth) : -1,
          maOverflowX: ma ? Math.round(ma.scrollWidth - ma.clientWidth) : -1,
          trackW: tr ? Math.round(tr.getBoundingClientRect().width) : 0,
          titleFocusedByTab: document.activeElement === titleBtn,
          titleFocusOutline: titleBtn ? getComputedStyle(titleBtn).outlineStyle : ""
        };
      });
      await saveShot(page, `dark-speaking-topic-${cfg.name}.png`);

      const okTopic =
        topicMetrics.toolbarH <= 60 &&
        topicMetrics.rootOverflowX <= 0 &&
        topicMetrics.sampleOverflowX <= 0 &&
        topicMetrics.maOverflowX <= 0 &&
        topicMetrics.trackW >= 48 &&
        topicMetrics.titleFocusedByTab &&
        topicMetrics.titleFocusOutline === "solid" &&
        titleFocusContrast.contrast >= 3.0 &&
        q1IdleContrast.contrast >= 3.0 &&
        q1PlayingContrast.contrast >= 3.0 &&
        externalRequests.length === 0 &&
        pageErrors.length === 0;
      recordCheck(`Dark/speaking-topic-audio@${cfg.name}`, okTopic, {
        topicMetrics,
        titleFocusContrast: titleFocusContrast.contrast,
        q1IdleContrast: q1IdleContrast.contrast,
        q1PlayingContrast: q1PlayingContrast.contrast,
        pageErrors
      });
      await page.close();
    }

    // B3: AiChat dark theme contrast (including .send enabled, .send.stop streaming, .md-t table, .sent-link, focus)
    {
      const { page, externalRequests, pageErrors } = await openHarness(
        ctx,
        baseUrl,
        `scenario=ai-chat&theme=dark&scale=${cfg.scale}`,
        cfg.viewport
      );
      await page.locator(".md-t").waitFor({ state: "visible" });

      // Type text so .send becomes enabled; wait past 120ms CSS background transition before measuring
      await page.locator(".composer textarea").fill("测试深色发送按钮");
      await page.waitForTimeout(220);
      const enabledSendContrast = await measureElementContrast(page, ".composer .send");

      // Focus .sent-link via keyboard Tab to verify real :focus-visible outline contrast
      await page.locator(".rv-bar h1").click();
      let sentLinkReached = false;
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Tab");
        const isSent = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("sent-link")));
        if (isSent) {
          sentLinkReached = true;
          break;
        }
      }
      const sentLinkFocus = await measureElementContrast(page, ".sent-link", {
        colorProp: "outlineColor",
        compareAgainstParentBg: true
      });
      const sentLinkOutlineStyle = await page.locator(".sent-link").first().evaluate((el) => getComputedStyle(el).outlineStyle);
      const sentLinkText = await measureElementContrast(page, ".sent-link");
      const tableTh = await measureElementContrast(page, ".md-t th");
      const tableTd = await measureElementContrast(page, ".md-t td");
      const suggBtn = await measureElementContrast(page, ".sugg button");
      const composerText = await measureElementContrast(page, ".composer textarea");
      const fineText = await measureElementContrast(page, ".composer .fine");

      // Trigger slow stream so .send.stop renders in dark theme!
      await page.locator(".composer textarea").fill("__SLOW_STREAM__ dark stop contrast check");
      await page.locator(".composer .send").click();
      await page.locator(".composer .send.stop").waitFor({ state: "visible", timeout: 5000 });
      const stopSendContrast = await measureElementContrast(page, ".composer .send.stop");

      await saveShot(page, `dark-aichat-stop-${cfg.name}.png`);

      // Abort stream cleanly with Escape
      await page.locator(".composer textarea").focus();
      await page.keyboard.press("Escape");
      await page.locator(".composer .send:not(.stop)").waitFor({ state: "visible", timeout: 5000 });
      await page.waitForTimeout(220);
      const disabledSendContrast = await measureElementContrast(page, ".composer .send");

      const okAiDark =
        enabledSendContrast.contrast >= 3.0 &&
        stopSendContrast.contrast >= 3.0 &&
        sentLinkReached &&
        sentLinkOutlineStyle === "solid" &&
        sentLinkFocus.contrast >= 3.0 &&
        sentLinkText.contrast >= 4.5 &&
        tableTh.contrast >= 4.5 &&
        tableTd.contrast >= 4.5 &&
        suggBtn.contrast >= 4.5 &&
        composerText.contrast >= 4.5 &&
        fineText.contrast >= 4.5 &&
        externalRequests.length === 0 &&
        pageErrors.length === 0;
      recordCheck(`Dark/aichat-contrast-and-stop-button@${cfg.name}`, okAiDark, {
        enabledSend: { contrast: enabledSendContrast.contrast, fg: enabledSendContrast.fgResolved, bg: enabledSendContrast.bgResolved },
        stopSend: { contrast: stopSendContrast.contrast, fg: stopSendContrast.fgResolved, bg: stopSendContrast.bgResolved },
        disabledSendDiagnostic: { contrast: disabledSendContrast.contrast, fg: disabledSendContrast.fgResolved, bg: disabledSendContrast.bgResolved },
        sentLinkReached,
        sentLinkOutlineStyle,
        sentLinkText: sentLinkText.contrast,
        sentLinkFocus: sentLinkFocus.contrast,
        tableTh: tableTh.contrast,
        tableTd: tableTd.contrast,
        suggBtn: suggBtn.contrast,
        composerText: composerText.contrast,
        fineText: fineText.contrast,
        pageErrors
      });
      await page.close();
    }

    // B4: SpeakRun dark theme (SampleAnswer tab with real WAV + fb-tabs contrast + compact AiChat .send::before vs textarea & adjacent button)
    {
      const { page, externalRequests, pageErrors } = await openHarness(
        ctx,
        baseUrl,
        `scenario=speak-run&theme=dark&scale=${cfg.scale}`,
        cfg.viewport
      );
      // Enter review phase directly on 示范回答 tab via real UI button
      const directSampleBtn = page.getByRole("button", { name: /直接看示范|先看示范/ });
      await directSampleBtn.waitFor({ state: "visible", timeout: 5000 });
      await directSampleBtn.click();
      await page.locator(".spk-fb-tabs").waitFor({ state: "visible", timeout: 5000 });

      // Default tab is 示范回答 -> play & pause synthetic WAV inside SpeakRun
      const runAudioBtn = page.locator(".spk-fb-card .mini-audio .ma-btn");
      await runAudioBtn.click();
      await page.waitForFunction(
        () => Number(document.querySelector(".spk-fb-card .ma-track")?.getAttribute("aria-valuemax") || 0) >= 11,
        { timeout: 6000 }
      );
      await runAudioBtn.click();

      const tabActiveContrast = await measureElementContrast(page, '.spk-fb-tabs button[aria-selected="true"]');
      const tabIdleContrast = await measureElementContrast(page, '.spk-fb-tabs button[aria-selected="false"]');

      const sampleInRun = await page.evaluate(() => {
        const card = document.querySelector(".spk-fb-card");
        const ma = card.querySelector(".mini-audio");
        const tr = ma.querySelector(".ma-track");
        const tabs = document.querySelector(".spk-fb-tabs");
        return {
          rootOverflowX: Math.round(document.documentElement.scrollWidth - document.documentElement.clientWidth),
          cardOverflowX: Math.round(card.scrollWidth - card.clientWidth),
          maOverflowX: Math.round(ma.scrollWidth - ma.clientWidth),
          trackW: Math.round(tr.getBoundingClientRect().width),
          tabsOverflowX: Math.round(tabs.scrollWidth - tabs.clientWidth)
        };
      });

      // Switch to AI 陪练 tab (compact AiChat inside SpeakRun) and verify .send::before doesn't collide with textarea or 下一题/完成 button
      await page.getByRole("tab", { name: /AI 陪练/ }).click();
      await page.locator(".spk-fb-card.coach .composer textarea").waitFor({ state: "visible", timeout: 5000 });
      await page.locator(".spk-fb-card.coach .composer textarea").fill("compact coach draft");
      await page.locator(".spk-fb-card.coach .composer").scrollIntoViewIfNeeded();
      await page.waitForTimeout(220);

      const coachHit = await page.evaluate(() => {
        const ta = document.querySelector(".spk-fb-card.coach .composer textarea");
        const send = document.querySelector(".spk-fb-card.coach .composer .send");
        const footBtn = document.querySelector(".spk-run-foot button");
        const rTa = ta.getBoundingClientRect();
        const rSend = send.getBoundingClientRect();
        const rFoot = footBtn.getBoundingClientRect();
        const cx = Math.round(rSend.left + rSend.width / 2);
        const taBottomHit = document.elementFromPoint(cx, rTa.bottom - 2);
        const footTopHit = document.elementFromPoint(Math.round(rFoot.left + rFoot.width / 2), rFoot.top + 4);
        return {
          gapTaToSend: Number((rSend.top - rTa.bottom).toFixed(1)),
          gapSendToFootBtn: Number((rFoot.top - rSend.bottom).toFixed(1)),
          taBottomHitsSend: Boolean(taBottomHit?.closest?.(".send")),
          taBottomHitsTextarea: taBottomHit === ta,
          footBtnHitsSend: Boolean(footTopHit?.closest?.(".send"))
        };
      });

      await saveShot(page, `dark-speakrun-coach-${cfg.name}.png`);

      const okRunDark =
        sampleInRun.rootOverflowX <= 0 &&
        sampleInRun.cardOverflowX <= 0 &&
        sampleInRun.maOverflowX <= 0 &&
        sampleInRun.trackW >= 48 &&
        sampleInRun.tabsOverflowX <= 0 &&
        tabActiveContrast.contrast >= 4.5 &&
        tabIdleContrast.contrast >= 4.5 &&
        !coachHit.taBottomHitsSend &&
        coachHit.taBottomHitsTextarea &&
        !coachHit.footBtnHitsSend &&
        externalRequests.length === 0 &&
        pageErrors.length === 0;
      recordCheck(`Dark/speakrun-audio-tabs-and-coach@${cfg.name}`, okRunDark, {
        sampleInRun,
        tabActiveContrast: tabActiveContrast.contrast,
        tabIdleContrast: tabIdleContrast.contrast,
        coachHit,
        pageErrors
      });
      await page.close();
    }
  }
}

// ============================================================================
// Suite C: Expanded Hit-Area (.send::before & .ma-btn::before) vs Adjacent Controls
// (Real geometry + document.elementFromPoint + real mouse.click event verification)
// ============================================================================
async function runHitAreaCollisionChecks(ctx, baseUrl, serverState) {
  const viewports = [
    { name: "320-xl-dark", viewport: { width: 320, height: 640 }, scale: "xl", expectExpanded: true },
    { name: "1280-regular-dark", viewport: { width: 1280, height: 800 }, scale: "regular", expectExpanded: false }
  ];

  for (const vp of viewports) {
    // C1: AiChat .send::before vs <textarea> & .fine (hit-testing + REAL click events!)
    {
      const { page, externalRequests, pageErrors } = await openHarness(
        ctx,
        baseUrl,
        `scenario=ai-chat&theme=dark&scale=${vp.scale}`,
        vp.viewport
      );
      await page.locator(".composer textarea").waitFor({ state: "visible" });
      await page.locator(".composer textarea").fill("unfinished draft should not send");
      // Blur textarea so we can verify whether clicking inside textarea's bottom-right focuses textarea or fires .send!
      await page.locator(".ai-head").click();

      const geom = await page.evaluate(() => {
        const ta = document.querySelector(".composer textarea");
        const send = document.querySelector(".composer .send");
        const fine = document.querySelector(".composer .fine");
        const comp = document.querySelector(".composer");
        const rTa = ta.getBoundingClientRect();
        const rSend = send.getBoundingClientRect();
        const rFine = fine.getBoundingClientRect();
        const rComp = comp.getBoundingClientRect();
        const before = getComputedStyle(send, "::before");
        const hasBefore = before.content && before.content !== "none" && before.content !== "normal";
        const sendCenterX = rSend.left + rSend.width / 2;

        // Probe points strictly INSIDE textarea's bottom-right region (above send visual box)
        const probeInsideTaBottom = [1, 2, 3].map((dy) => {
          const x = Math.round(sendCenterX);
          const y = Number((rTa.bottom - dy).toFixed(1));
          const hit = document.elementFromPoint(x, y);
          return {
            x,
            y,
            dyFromTaBottom: dy,
            hitTag: hit?.tagName || "",
            hitClass: hit?.className || "",
            hitIsSend: Boolean(hit?.closest?.(".send")),
            hitIsTextarea: hit === ta
          };
        });

        // Probe point inside .fine right edge
        const fineRightX = Number((rFine.right - 2).toFixed(1));
        const fineMidY = Number((rFine.top + rFine.height / 2).toFixed(1));
        const hitFine = document.elementFromPoint(fineRightX, fineMidY);

        // Probe outer ring of expanded send hit-target (right/bottom padding side, safe outside textarea)
        const safeOuterRight = document.elementFromPoint(rSend.right + 2, rSend.top + rSend.height / 2);
        const safeOuterBottom = document.elementFromPoint(sendCenterX, rSend.bottom + 2);

        return {
          hasBefore,
          taBottom: Number(rTa.bottom.toFixed(1)),
          sendTop: Number(rSend.top.toFixed(1)),
          verticalGapTaToSend: Number((rSend.top - rTa.bottom).toFixed(1)),
          horizontalGapFineToSend: Number((rSend.left - rFine.right).toFixed(1)),
          sendWithinComposer:
            rSend.left - 4 >= rComp.left &&
            rSend.right + 4 <= rComp.right &&
            rSend.bottom + 4 <= rComp.bottom,
          probeInsideTaBottom,
          fineRightProbe: {
            x: fineRightX,
            y: fineMidY,
            hitTag: hitFine?.tagName || "",
            hitIsSend: Boolean(hitFine?.closest?.(".send"))
          },
          outerRightHitsSend: Boolean(safeOuterRight?.closest?.(".send")),
          outerBottomHitsSend: Boolean(safeOuterBottom?.closest?.(".send")),
          clickTargetInTextarea: {
            x: Math.round(sendCenterX),
            y: Number((rTa.bottom - 2).toFixed(1))
          }
        };
      });

      // Execute REAL mouse click at (sendCenterX, textarea.bottom - 2) — strictly INSIDE textarea bounding box!
      const chatCountBefore = serverState.chatLog.length;
      await page.mouse.click(geom.clickTargetInTextarea.x, geom.clickTargetInTextarea.y);
      await page.waitForTimeout(250);
      const afterTaEdgeClick = await page.evaluate(() => ({
        activeTag: document.activeElement?.tagName || "",
        textareaValue: document.querySelector(".composer textarea")?.value || ""
      }));
      const chatCountAfter = serverState.chatLog.length;
      const accidentalSendFired = chatCountAfter > chatCountBefore;

      // Also test during streaming (.send.stop): clicking inside textarea bottom-right must NOT abort stream!
      await page.locator(".composer textarea").fill("__SLOW_STREAM__ hit collision check");
      await page.locator(".composer .send").click();
      await page.locator(".composer .send.stop").waitFor({ state: "visible", timeout: 5000 });
      await page.locator(".ai-head").click(); // blur
      await page.mouse.click(geom.clickTargetInTextarea.x, geom.clickTargetInTextarea.y);
      await page.waitForTimeout(250);
      const afterStopTaEdgeClick = await page.evaluate(() => ({
        stillStreaming: Boolean(document.querySelector(".composer .send.stop")),
        activeTag: document.activeElement?.tagName || "",
        alertText: document.querySelector(".msg .err")?.textContent?.trim() || ""
      }));

      // Save screenshot showing exact hit overlap if any
      if (accidentalSendFired || !afterStopTaEdgeClick.stillStreaming) {
        await saveShot(page, `defect-send-hit-overlap-${vp.name}.png`);
      }

      // Clean up streaming if still open
      if (afterStopTaEdgeClick.stillStreaming) {
        await page.locator(".composer .send.stop").click();
        await page.locator(".composer .send:not(.stop)").waitFor({ state: "visible", timeout: 5000 });
      }

      const anyTaPointHijacked = geom.probeInsideTaBottom.some((p) => p.hitIsSend);
      const okSendHitIsolation =
        !anyTaPointHijacked &&
        !geom.fineRightProbe.hitIsSend &&
        !accidentalSendFired &&
        afterTaEdgeClick.activeTag === "TEXTAREA" &&
        afterStopTaEdgeClick.stillStreaming &&
        afterStopTaEdgeClick.activeTag === "TEXTAREA" &&
        (!vp.expectExpanded || (geom.outerRightHitsSend && geom.outerBottomHitsSend)) &&
        externalRequests.length === 0 &&
        pageErrors.length === 0;

      recordCheck(`HitArea/aichat-send-vs-adjacent@${vp.name}`, okSendHitIsolation, {
        verticalGapTaToSend: geom.verticalGapTaToSend,
        horizontalGapFineToSend: geom.horizontalGapFineToSend,
        probeInsideTaBottom: geom.probeInsideTaBottom,
        fineRightProbe: geom.fineRightProbe,
        outerRightHitsSend: geom.outerRightHitsSend,
        outerBottomHitsSend: geom.outerBottomHitsSend,
        accidentalSendFired,
        afterTaEdgeClick,
        afterStopTaEdgeClick
      });
      await page.close();
    }

    // C2: MiniAudio .ma-btn::before vs adjacent .ma-track (SampleAnswer) & 示范 button (SpeakingTopic)
    {
      const { page, externalRequests, pageErrors } = await openHarness(
        ctx,
        baseUrl,
        `scenario=speaking-topic&theme=dark&scale=${vp.scale}`,
        vp.viewport
      );
      await page.locator(".spk-cue-act button").click();
      await page.locator("#spk-topic-cue-sample .mini-audio .ma-btn").click();
      await page.waitForFunction(
        () => Number(document.querySelector("#spk-topic-cue-sample .ma-track")?.getAttribute("aria-valuemax") || 0) >= 11,
        { timeout: 6000 }
      );
      await page.locator("#spk-topic-cue-sample .mini-audio .ma-btn").click(); // pause at ~0s

      // Step 1: Probe & click left edge of .ma-track (ensure visible in viewport first)
      await page.locator("#spk-topic-cue-sample .mini-audio").scrollIntoViewIfNeeded();
      const trackHitCheck = await page.evaluate(() => {
        const ma = document.querySelector("#spk-topic-cue-sample .mini-audio");
        const btn = ma.querySelector(".ma-btn");
        const tr = ma.querySelector(".ma-track");
        const rBtn = btn.getBoundingClientRect();
        const rTr = tr.getBoundingClientRect();
        const trackLeftHit = document.elementFromPoint(rTr.left + 2, rTr.top + rTr.height / 2);
        return {
          gapBtnToTrack: Number((rTr.left - rBtn.right).toFixed(1)),
          trackLeftHitsBtn: Boolean(trackLeftHit?.closest?.(".ma-btn")),
          trackLeftHitsTrack: Boolean(trackLeftHit?.closest?.(".ma-track")),
          trackLeftCoords: { x: Number((rTr.left + 2).toFixed(1)), y: Number((rTr.top + rTr.height / 2).toFixed(1)) }
        };
      });
      await page.mouse.click(trackHitCheck.trackLeftCoords.x, trackHitCheck.trackLeftCoords.y);
      await page.waitForTimeout(150);
      const trackClickResult = await page.evaluate(() => ({
        audioPlaying: document.querySelector("#spk-topic-cue-sample .mini-audio")?.classList.contains("on") || false,
        focusedTrack: document.activeElement?.classList.contains("ma-track") || false
      }));

      // Step 2: Scroll Part 3 row into view BEFORE elementFromPoint and real mouse click!
      await page.locator(".spk-q-row .spk-q-acts").first().scrollIntoViewIfNeeded();
      const sampleBtnHitCheck = await page.evaluate(() => {
        const qActs = document.querySelector(".spk-q-row .spk-q-acts");
        const qBtn = qActs.querySelector(".mini-audio.compact .ma-btn");
        const qSampleBtn = qActs.querySelector("button.btn");
        const rQBtn = qBtn.getBoundingClientRect();
        const rQSample = qSampleBtn.getBoundingClientRect();
        const sampleLeftHit = document.elementFromPoint(rQSample.left + 2, rQSample.top + rQSample.height / 2);
        const btnOuterRightHit = document.elementFromPoint(rQBtn.right + 2, rQBtn.top + rQBtn.height / 2);
        return {
          gapCompactBtnToSampleBtn: Number((rQSample.left - rQBtn.right).toFixed(1)),
          sampleBtnLeftHitsAudio: Boolean(sampleLeftHit?.closest?.(".ma-btn")),
          sampleBtnLeftHitsSampleBtn: sampleLeftHit?.closest?.("button") === qSampleBtn,
          btnOuterRightHitsAudio: Boolean(btnOuterRightHit?.closest?.(".ma-btn")),
          sampleBtnLeftCoords: { x: Number((rQSample.left + 2).toFixed(1)), y: Number((rQSample.top + rQSample.height / 2).toFixed(1)) }
        };
      });
      await page.mouse.click(sampleBtnHitCheck.sampleBtnLeftCoords.x, sampleBtnHitCheck.sampleBtnLeftCoords.y);
      await page.waitForTimeout(150);
      const sampleBtnClickResult = await page.evaluate(() => ({
        compactAudioPlaying: document.querySelector(".spk-q-row .spk-q-main .mini-audio.compact")?.classList.contains("on") || false,
        sampleExpanded: Boolean(document.querySelector("#spk-topic-sample-0"))
      }));

      const okAudioHit =
        !trackHitCheck.trackLeftHitsBtn &&
        trackHitCheck.trackLeftHitsTrack &&
        !trackClickResult.audioPlaying &&
        trackClickResult.focusedTrack &&
        !sampleBtnHitCheck.sampleBtnLeftHitsAudio &&
        sampleBtnHitCheck.sampleBtnLeftHitsSampleBtn &&
        !sampleBtnClickResult.compactAudioPlaying &&
        sampleBtnClickResult.sampleExpanded &&
        externalRequests.length === 0 &&
        pageErrors.length === 0;
      recordCheck(`HitArea/miniaudio-btn-vs-adjacent@${vp.name}`, okAudioHit, {
        trackHitCheck,
        trackClickResult,
        sampleBtnHitCheck,
        sampleBtnClickResult,
        pageErrors
      });
      await page.close();
    }
  }
}

async function main() {
  if (!existsSync(PLAYWRIGHT_ENTRY)) {
    console.error(`RUNTIME_UNAVAILABLE: Playwright missing at ${PLAYWRIGHT_ENTRY}`);
    process.exit(2);
  }
  const executablePath = findChromiumExecutable();
  if (!executablePath) {
    console.error("RUNTIME_UNAVAILABLE: No local Chromium headless binary found.");
    process.exit(2);
  }

  const { chromium } = await import(PLAYWRIGHT_ENTRY);
  const req = createRequire(join(FRONTEND_DIR, "package.json"));
  const { createServer } = await import(resolve(FRONTEND_DIR, "node_modules/vite/dist/node/index.js"));
  const vuePlugin = (await import(resolve(FRONTEND_DIR, "node_modules/@vitejs/plugin-vue/dist/index.mjs"))).default;

  const viteCacheDir = join(TMP_BASE, "vite-cache");
  const profileDir = join(TMP_BASE, `pw-profile-${process.pid}-${Date.now()}`);
  mkdirSync(viteCacheDir, { recursive: true });
  mkdirSync(profileDir, { recursive: true });

  const serverState = {
    audioHits: { sample12s: 0, sampleAlt10s: 0, short06s: 0, broken404: 0, corruptWav: 0 },
    chatLog: []
  };

  const pkg = req("./package.json");
  const server = await createServer({
    root: FRONTEND_DIR,
    configFile: false,
    cacheDir: viteCacheDir,
    logLevel: "error",
    plugins: [
      vuePlugin(),
      {
        name: "audio-access-mock-api",
        configureServer(srv) {
          srv.middlewares.use(createMockServerMiddleware(serverState));
        }
      }
    ],
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    resolve: { alias: { "@": resolve(FRONTEND_DIR, "src") } },
    server: { host: "127.0.0.1", port: 0, strictPort: false }
  });

  await server.listen();
  const addr = server.httpServer.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  console.log(`Harness server: ${baseUrl}`);
  console.log(`Chromium binary: ${executablePath}`);
  console.log(`Isolated profile: ${profileDir}`);

  let browserCtx;
  try {
    browserCtx = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless: true,
      args: [
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-background-networking",
        "--disable-default-apps",
        "--disable-extensions",
        "--mute-audio",
        "--autoplay-policy=no-user-gesture-required"
      ]
    });

    await runAudioInteractionChecks(browserCtx, baseUrl, serverState);
    await runDarkThemeChecks(browserCtx, baseUrl);
    await runHitAreaCollisionChecks(browserCtx, baseUrl, serverState);
  } finally {
    if (browserCtx) await browserCtx.close().catch(() => null);
    await server.close().catch(() => null);
    if (!KEEP_PROFILE) rmSync(profileDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${results.length})`);

  if (ARTIFACTS_DIR) {
    writeFileSync(
      join(ARTIFACTS_DIR, "results.json"),
      JSON.stringify(
        {
          timestampUtc: new Date().toISOString(),
          executablePath,
          total: results.length,
          passed,
          failed,
          audioHits: serverState.audioHits,
          results
        },
        null,
        2
      )
    );
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(2);
});
