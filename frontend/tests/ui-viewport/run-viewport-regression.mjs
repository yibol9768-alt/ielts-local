#!/usr/bin/env node
/**
 * 独立本地无头浏览器 UI 渲染回归测试（真实 Vue 组件：SpeakRun、SpeakingTopic、AiChat + ai.css/review.css）
 *
 * 边界：
 * - 零外网：Vite 仅绑定 127.0.0.1 随机空闲端口，Playwright route 拦截并中止一切非回环请求
 * - 零 GPU：headless Chromium 带 --disable-gpu
 * - 纯合成数据：所有题卡、AI 评分、Markdown 表格、流式输出均由本地回环 middleware 合成
 * - 隔离临时 profile：使用 UI_VIEWPORT_TMPDIR / TMPDIR 下的独立目录，不触碰真实用户配置
 *
 * 退出码：
 * - 0：所有渲染断言通过
 * - 1：存在实证 UI 缺陷或断言失败
 * - 2：无头浏览器运行时不可用
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(__dirname, "../..");
const CANDIDATE_DIR = resolve(FRONTEND_DIR, "..");
const PLAYWRIGHT_ENTRY = resolve(CANDIDATE_DIR, "webapi/e2e/node_modules/playwright/index.mjs");

const TMP_BASE =
  process.env.UI_VIEWPORT_TMPDIR ||
  process.env.TMPDIR ||
  resolve(CANDIDATE_DIR, "../jobs/04-ui-validation/tmp");
const ARTIFACTS_DIR = process.env.UI_VIEWPORT_ARTIFACTS_DIR || "";
const KEEP_PROFILE = process.env.UI_VIEWPORT_KEEP_PROFILE === "1";

mkdirSync(TMP_BASE, { recursive: true });
if (ARTIFACTS_DIR) mkdirSync(ARTIFACTS_DIR, { recursive: true });

const LONG_UNBREAKABLE_WORD =
  "SupercalifragilisticexpialidociousInterdisciplinaryTelecommunicationsInfrastructure";
const LONG_CODE_TOKEN =
  "antidisestablishmentarianism_hyperconnectivity_observability_pipeline_v2026";

const SYNTHETIC_GRADE = {
  overallBand: 6.5,
  bandRange: { low: 6.0, high: 7.0 },
  scores: {
    fluencyAndCoherence: 6.5,
    lexicalResource: 6.5,
    grammaticalRangeAndAccuracy: 6.0,
    pronunciation: null
  },
  annotations: [
    {
      start: 0,
      end: 11,
      type: "vocabulary",
      comment: "口语开篇表达偏直白，可以更自然地道。",
      suggestion: "I was born and raised in"
    },
    {
      start: 14,
      end: 29,
      type: "vocabulary",
      comment: "small nice 形容词堆叠偏基础，建议换成更有画面感的词组。",
      suggestion: "a vibrant coastal city"
    },
    {
      start: 56,
      end: 56 + LONG_UNBREAKABLE_WORD.length,
      type: "lexical",
      comment: "超长合成词批注测试：验证触控批注面板内长词折行。",
      suggestion: `renovated ${LONG_UNBREAKABLE_WORD} pavilion`
    }
  ],
  improvementChecklist: [
    "把笼统的 nice / very good 替换为具体细节（如建筑材质、光线或人的活动）。",
    `避免一次性塞入过长生硬词如 ${LONG_UNBREAKABLE_WORD}，拆成自然短语更利于流利度。`,
    "在原因和感受之间加入自然衔接词（for instance / what really stands out is）。"
  ],
  rewrite: `I was born and raised in a vibrant coastal city, and what really stands out is our riverside pavilion with its ${LONG_UNBREAKABLE_WORD} acoustic roof where neighbours gather every evening.`,
  disclaimer: "AI 评分仅供参考，不能替代官方考官打分",
  limitations: ["仅基于文字转写评估，未包含发音语调实测"]
};

const SYNTHETIC_TRANSCRIPT =
  `I come from a small nice city near the sea and I really like the ${LONG_UNBREAKABLE_WORD} cultural hall because it is very good for everyone.`;

const SYNTHETIC_CHAT_MARKDOWN = [
  "#### 表达升级与对比表",
  `请先看 [第 3 句](#sentence-3) 的核心主干，再核对下面超长词 ${LONG_UNBREAKABLE_WORD} 与内联代码 \`${LONG_CODE_TOKEN}\` 的换行效果。`,
  "",
  "| 维度 | 原句问题 | 高分改写示例 | 考官关注点 | 长词测试列 |",
  "| --- | --- | --- | --- | --- |",
  `| 词汇精确度 | small nice city 偏泛泛 | a vibrant coastal city with walkable piers | Lexical Resource | ${LONG_UNBREAKABLE_WORD} |`,
  "| 流利与衔接 | 连续用 and 连接多个分句 | What really stands out is the shaded riverside promenade. | Fluency & Coherence | natural_discourse_marker_chain_example |",
  "| 语法多样性 | 缺少定语从句与强调句 | It is the open courtyard where neighbours unwind after work. | Grammatical Range | complex_subordinate_clause_structure |",
  "",
  "1. 尝试在 [第 5 句](#sentence-5) 后补一个个人亲身经历。",
  "2. 练习用自然停顿替代重复连接词。"
].join("\n");

const SYNTHETIC_GPT_HISTORY = [
  {
    id: "gpt-hist-1",
    topicId: "p2-long-card",
    source: "chatgpt",
    title: "城市里一座兼具历史与现代功能的超长标题建筑地标测试",
    at: "2026-12-12T08:30:00.000Z",
    band: 7.0,
    transcript:
      "Examiner: Describe an unusual landmark... Candidate: I would like to talk about the riverside cultural pavilion."
  }
];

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

function createMockMiddleware() {
  return (req, res, next) => {
    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    if (pathname === "/ai/status") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { status: "ready", capabilities: ["chat", "transcribe", "vision"] } }));
      return;
    }
    if (pathname === "/ai/conversations") {
      const scope = urlObj.searchParams.get("scope") || "";
      const list =
        scope === "validation:markdown-table"
          ? [{ id: "conv-md-1", scope, updatedAt: "2026-12-12T10:00:00.000Z" }]
          : [];
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { conversations: list } }));
      return;
    }
    if (pathname === "/ai/conversations/conv-md-1") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          code: "200",
          data: {
            id: "conv-md-1",
            messages: [
              { role: "user", content: `请帮我分析包含长词 ${LONG_UNBREAKABLE_WORD} 的口语回答并列出对比表` },
              { role: "assistant", content: SYNTHETIC_CHAT_MARKDOWN }
            ]
          }
        })
      );
      return;
    }
    if (pathname === "/ai/grade/speaking" && req.method === "POST") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: SYNTHETIC_GRADE }));
      return;
    }
    if (pathname === "/ai/transcribe" && req.method === "POST") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { text: SYNTHETIC_TRANSCRIPT, usage: null } }));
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
        const slow = /__SLOW_STREAM__/.test(content);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        });
        res.write(`event: meta\ndata: ${JSON.stringify({ conversationId: "conv-md-1" })}\n\n`);
        if (slow) {
          // Stay open with no delta yet so .aichat-typing renders and Escape can abort cleanly
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.write(`event: delta\ndata: ${JSON.stringify({ text: "delayed" })}\n\n`);
              res.write(`event: done\ndata: ${JSON.stringify({ conversationId: "conv-md-1" })}\n\n`);
              res.end();
            }
          }, 15000);
          req.on("close", () => clearTimeout(timer));
          return;
        }
        res.write(`event: delta\ndata: ${JSON.stringify({ text: SYNTHETIC_CHAT_MARKDOWN })}\n\n`);
        res.write(
          `event: done\ndata: ${JSON.stringify({
            conversationId: "conv-md-1",
            usage: { totalTokens: 248 }
          })}\n\n`
        );
        res.end();
      });
      return;
    }
    if (pathname === "/api/local/speaking/sets") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { sets: [] } }));
      return;
    }
    if (pathname === "/api/local/speaking/records") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { practiced: {}, history: SYNTHETIC_GPT_HISTORY } }));
      return;
    }
    if (pathname.startsWith("/api/local/speaking/answers/") && req.method === "PUT") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: "200", data: { at: "2026-12-12T12:00:00.000Z", band: 6.5 } }));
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

async function openHarness(ctx, baseUrl, query, viewport, extraInitScript = null) {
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
  if (extraInitScript) await page.addInitScript(extraInitScript);
  await page.setViewportSize(viewport);
  await page.goto(`${baseUrl}/tests/ui-viewport/harness.html?${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__uiHarness && window.__uiHarness.ready), { timeout: 15000 });
  return { page, externalRequests, pageErrors };
}

/**
 * Measure horizontal overflow of a container and any direct/descendant elements sticking out
 * past container's visible right edge (ignoring intentional scroll containers like .md-t or .spk-fb-tabs).
 */
async function measureOverflow(page, containerSelector, allowScrollSelectors = []) {
  return page.evaluate(
    ({ containerSelector, allowScrollSelectors }) => {
      const root = document.querySelector(containerSelector);
      if (!root) return { missing: true };
      const rRect = root.getBoundingClientRect();
      const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const rootOverflow = root.scrollWidth - root.clientWidth;
      const offenders = [];
      const nodes = root.querySelectorAll("*");
      for (const el of nodes) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        // Skip elements inside an intentionally scrollable or clipping ancestor
        let insideClippedOrAllowed = false;
        for (const sel of allowScrollSelectors) {
          const match = el.closest(sel);
          if (match && match !== el) {
            insideClippedOrAllowed = true;
            break;
          }
        }
        if (!insideClippedOrAllowed) {
          let p = el.parentElement;
          while (p && p !== root) {
            const pcs = getComputedStyle(p);
            if (
              pcs.overflowX === "hidden" ||
              pcs.overflowX === "clip" ||
              pcs.overflowX === "auto" ||
              pcs.overflowX === "scroll"
            ) {
              insideClippedOrAllowed = true;
              break;
            }
            p = p.parentElement;
          }
        }
        if (insideClippedOrAllowed) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const rightDelta = Math.round((rect.right - rRect.right) * 10) / 10;
        const leftDelta = Math.round((rRect.left - rect.left) * 10) / 10;
        if (rightDelta > 2 || leftDelta > 2) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            cls: typeof el.className === "string" ? el.className.trim().slice(0, 80) : "",
            text: (el.textContent || "").trim().slice(0, 50),
            rectRight: Math.round(rect.right),
            containerRight: Math.round(rRect.right),
            rightDelta,
            leftDelta,
            width: Math.round(rect.width),
            scrollW: el.scrollWidth,
            clientW: el.clientWidth
          });
          if (offenders.length >= 12) break;
        }
      }
      return {
        missing: false,
        viewportW: window.innerWidth,
        docOverflow,
        rootScrollW: root.scrollWidth,
        rootClientW: root.clientWidth,
        rootOverflow,
        offenders
      };
    },
    { containerSelector, allowScrollSelectors }
  );
}

async function maybeShot(page, name) {
  if (!ARTIFACTS_DIR) return;
  try {
    await page.screenshot({ path: join(ARTIFACTS_DIR, `${name}.png`), fullPage: false });
  } catch {
    // ignore screenshot errors
  }
}

async function runSpeakRunChecks(ctx, baseUrl) {
  const viewports = [
    { name: "320", width: 320, height: 640, scale: "regular" },
    { name: "390", width: 390, height: 844, scale: "regular" },
    { name: "1280", width: 1280, height: 800, scale: "regular" },
    { name: "320-xl", width: 320, height: 640, scale: "xl" }
  ];

  for (const vp of viewports) {
    // 1) Part 2 long cue card + prep layout + Chinese toggle + long word wrapping
    const { page, externalRequests, pageErrors } = await openHarness(
      ctx,
      baseUrl,
      `scenario=speak-run&start=0&scale=${vp.scale}`,
      { width: vp.width, height: vp.height }
    );
    await page.waitForSelector(".spk-cue");
    // Toggle Chinese
    const zhBtn = page.locator("button", { hasText: "看中文" });
    await zhBtn.click();
    await page.waitForSelector(".spk-run-cue-zh");

    const prepInfo = await page.evaluate(() => {
      const prep = document.querySelector(".spk-prep");
      const cue = document.querySelector(".spk-cue");
      const h3 = cue?.querySelector("h3");
      const zh = cue?.querySelector(".spk-run-cue-zh");
      const prepActsBtns = [...document.querySelectorAll(".spk-prep-acts button")].map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent?.trim(), w: Math.round(r.width), h: Math.round(r.height), clipped: b.scrollWidth > b.clientWidth + 1 };
      });
      return {
        prepDir: prep ? getComputedStyle(prep).flexDirection : "",
        cueUserSelect: cue ? getComputedStyle(cue).userSelect : "",
        h3Wrap: h3 ? getComputedStyle(h3).overflowWrap : "",
        zhCount: cue ? cue.querySelectorAll(".spk-run-cue-zh").length : 0,
        zhColor: zh ? getComputedStyle(zh).color : "",
        prepActsBtns
      };
    });
    const prepOverflow = await measureOverflow(page, ".spk-run");
    const expectedDir = vp.width <= 720 ? "column" : "row";
    const okPrep =
      !prepOverflow.missing &&
      prepOverflow.docOverflow <= 1 &&
      prepOverflow.rootOverflow <= 1 &&
      prepOverflow.offenders.length === 0 &&
      prepInfo.prepDir === expectedDir &&
      prepInfo.cueUserSelect === "text" &&
      prepInfo.zhCount === 5 &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    if (!okPrep) await maybeShot(page, `speakrun-prep-${vp.name}`);
    recordCheck(`SpeakRun/prep-long-cue@${vp.name}`, okPrep, {
      expectedDir,
      prepDir: prepInfo.prepDir,
      rootOverflow: prepOverflow.rootOverflow,
      docOverflow: prepOverflow.docOverflow,
      offenders: prepOverflow.offenders.slice(0, 4),
      zhCount: prepInfo.zhCount,
      externalRequests,
      pageErrors
    });

    // 2) Review phase: enter text -> SampleAnswer tab overflow check -> Keyboard Tab switch -> AI Grade -> Touch annotations & .g-band -> AI Coach nested AiChat
    await page.locator(".spk-prep-acts button", { hasText: "文字作答" }).click();
    await page.waitForSelector("textarea.spk-ans-text");
    await page.fill("textarea.spk-ans-text", SYNTHETIC_TRANSCRIPT);

    // Check SampleAnswer tab at this viewport
    await page.waitForSelector(".spk-sample");
    const sampleHeadInfo = await page.evaluate(() => {
      const head = document.querySelector(".spk-smp-head");
      const headRect = head?.getBoundingClientRect();
      const ma = head?.querySelector(".mini-audio");
      const maText = head?.querySelector(".mini-audio .ma-t");
      const wordCount = head?.querySelector(".muted.num");
      const maRect = ma?.getBoundingClientRect();
      const maTextRect = maText?.getBoundingClientRect();
      const wcRect = wordCount?.getBoundingClientRect();
      return {
        headOverflow: head ? head.scrollWidth - head.clientWidth : 0,
        headWrap: head ? getComputedStyle(head).flexWrap : "",
        headW: headRect ? Math.round(headRect.width) : 0,
        maOverflowX: ma ? ma.scrollWidth - ma.clientWidth : 0,
        maTextOverlapsWordCount:
          Boolean(maTextRect && wcRect && maTextRect.right > wcRect.left - 1),
        maTextRight: maTextRect ? Math.round(maTextRect.right) : 0,
        wcLeft: wcRect ? Math.round(wcRect.left) : 0,
        wcHeight: wcRect ? Math.round(wcRect.height) : 0,
        maRectW: maRect ? Math.round(maRect.width) : 0
      };
    });
    const sampleOverflow = await measureOverflow(page, ".spk-fb-card");
    const okSample =
      !sampleOverflow.missing &&
      sampleOverflow.docOverflow <= 1 &&
      sampleOverflow.rootOverflow <= 1 &&
      sampleHeadInfo.headOverflow <= 1 &&
      sampleHeadInfo.maOverflowX <= 1 &&
      !sampleHeadInfo.maTextOverlapsWordCount &&
      sampleOverflow.offenders.length === 0;
    if (!okSample) {
      await page.locator(".spk-fb-card").scrollIntoViewIfNeeded();
      await maybeShot(page, `speakrun-sample-${vp.name}`);
    }
    recordCheck(`SpeakRun/sample-answer-layout@${vp.name}`, okSample, {
      rootOverflow: sampleOverflow.rootOverflow,
      docOverflow: sampleOverflow.docOverflow,
      sampleHeadInfo,
      offenders: sampleOverflow.offenders.slice(0, 5)
    });

    // Keyboard tab switching: focus tab[0], ArrowRight -> tab[1] (grade), verify focus moves!
    const tabs = page.locator('.spk-fb-tabs [role="tab"]');
    await tabs.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    const tabSwitchState = await page.evaluate(() => {
      const list = [...document.querySelectorAll('.spk-fb-tabs [role="tab"]')];
      const activeIdx = list.findIndex((el) => el === document.activeElement);
      const selectedIdx = list.findIndex((el) => el.getAttribute("aria-selected") === "true");
      return { activeIdx, selectedIdx };
    });
    recordCheck(
      `SpeakRun/feedback-tablist-keyboard@${vp.name}`,
      tabSwitchState.activeIdx === 1 && tabSwitchState.selectedIdx === 1,
      tabSwitchState
    );

    // Trigger AI grading
    await page.locator(".spk-fb-card button", { hasText: "开始评分" }).click();
    await page.waitForSelector("mark.spk-tmark");
    await page.waitForSelector(".g-band.spk-sg");

    // Touch visibility of annotation: click/tap mark without mouse hover, verify .spk-ann-box opens with quote/comment/suggestion
    const firstMark = page.locator("mark.spk-tmark").first();
    await firstMark.click();
    await page.waitForSelector(".spk-ann-detail");
    const annStep1 = await page.evaluate(() => ({
      idx: document.querySelector(".spk-ann-idx")?.textContent?.trim(),
      comment: document.querySelector(".spk-ann-comment")?.textContent?.trim(),
      sugg: document.querySelector(".spk-ann-sugg")?.textContent?.trim(),
      pressed: document.querySelector("mark.spk-tmark")?.getAttribute("aria-pressed")
    }));
    // Navigate to annotation #3 (contains LONG_UNBREAKABLE_WORD) via next button
    await page.locator('button[aria-label="下一条批注"]').click();
    await page.locator('button[aria-label="下一条批注"]').click();
    const annStep3 = await page.evaluate(() => ({
      idx: document.querySelector(".spk-ann-idx")?.textContent?.trim(),
      quote: document.querySelector(".spk-ann-quote")?.textContent?.trim(),
      sugg: document.querySelector(".spk-ann-sugg")?.textContent?.trim()
    }));
    // Keyboard toggle on mark (focus + Space closes/opens)
    const secondMark = page.locator("mark.spk-tmark").nth(1);
    await secondMark.focus();
    await page.keyboard.press("Enter");
    const annKeyOpened = await page.evaluate(() => ({
      idx: document.querySelector(".spk-ann-idx")?.textContent?.trim(),
      isFocused: document.activeElement === document.querySelectorAll("mark.spk-tmark")[1]
    }));

    const annOverflow = await measureOverflow(page, ".spk-answer");
    const okAnn =
      annStep1.idx === "批注 1 / 3" &&
      annStep1.pressed === "true" &&
      Boolean(annStep1.comment) &&
      Boolean(annStep1.sugg) &&
      annStep3.idx === "批注 3 / 3" &&
      annKeyOpened.idx === "批注 2 / 3" &&
      annKeyOpened.isFocused &&
      annOverflow.rootOverflow <= 1 &&
      annOverflow.offenders.length === 0;
    if (!okAnn) await maybeShot(page, `speakrun-ann-${vp.name}`);
    recordCheck(`SpeakRun/touch-and-keyboard-annotations@${vp.name}`, okAnn, {
      annStep1,
      annStep3Idx: annStep3.idx,
      annKeyOpened,
      annOverflow: { rootOverflow: annOverflow.rootOverflow, offenders: annOverflow.offenders.slice(0, 4) }
    });

    // Check .g-band + .spk-check + .rewrite + .spk-fb-tabs geometry
    const gradeLayout = await page.evaluate(() => {
      const gBand = document.querySelector(".g-band.spk-sg");
      const bandBig = gBand?.querySelector(".band-big");
      const bars = [...document.querySelectorAll(".g-band.spk-sg .crit .bar")].map((el) => Math.round(el.getBoundingClientRect().width));
      const crits = [...document.querySelectorAll(".g-band.spk-sg .crit")].map((el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), right: Math.round(r.right), scrollW: el.scrollWidth, clientW: el.clientWidth };
      });
      const tabsEl = document.querySelector(".spk-fb-tabs");
      const tabBtns = [...document.querySelectorAll(".spk-fb-tabs button")].map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent?.trim(), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) };
      });
      const checkOl = document.querySelector("ol.spk-check");
      const rewrite = document.querySelector(".spk-fb-card .rewrite");
      return {
        gBandDir: gBand ? getComputedStyle(gBand).flexDirection : "",
        bandBigDir: bandBig ? getComputedStyle(bandBig).flexDirection : "",
        bars,
        crits,
        tabsOverflow: tabsEl ? tabsEl.scrollWidth - tabsEl.clientWidth : 0,
        tabsRectW: tabsEl ? Math.round(tabsEl.getBoundingClientRect().width) : 0,
        tabBtns,
        olFontSize: checkOl ? getComputedStyle(checkOl).fontSize : "",
        olPadLeft: checkOl ? getComputedStyle(checkOl).paddingLeft : "",
        rewriteFontSize: rewrite ? parseFloat(getComputedStyle(rewrite).fontSize) : 0
      };
    });
    const gradeOverflow = await measureOverflow(page, ".spk-run", [".spk-fb-tabs"]);
    const expectedGBandDir = vp.width <= 480 ? "column" : "row";
    const expectedTabMinH = vp.width <= 720 ? 36 : 24;
    const okGrade =
      gradeLayout.gBandDir === expectedGBandDir &&
      gradeLayout.bars.length === 4 &&
      gradeLayout.bars.every((w) => w >= 28) &&
      gradeLayout.tabBtns.every((b) => b.h >= expectedTabMinH) &&
      gradeLayout.olPadLeft === "20px" &&
      (vp.scale === "xl" ? gradeLayout.rewriteFontSize > 18 : gradeLayout.rewriteFontSize >= 15) &&
      gradeOverflow.docOverflow <= 1 &&
      gradeOverflow.rootOverflow <= 1 &&
      gradeOverflow.offenders.length === 0;
    if (vp.name === "320") {
      await page.locator(".spk-fb-tabs").scrollIntoViewIfNeeded();
      await maybeShot(page, "speakrun-grade-tabs-320");
    }
    if (!okGrade) await maybeShot(page, `speakrun-grade-${vp.name}`);
    recordCheck(`SpeakRun/grade-band-and-tabs@${vp.name}`, okGrade, {
      expectedGBandDir,
      gBandDir: gradeLayout.gBandDir,
      bars: gradeLayout.bars,
      tabsOverflow: gradeLayout.tabsOverflow,
      tabBtns: gradeLayout.tabBtns,
      rewriteFontSize: gradeLayout.rewriteFontSize,
      rootOverflow: gradeOverflow.rootOverflow,
      offenders: gradeOverflow.offenders.slice(0, 4)
    });

    // Switch to AI Coach tab (nested AiChat compact inside SpeakRun)
    await tabs.nth(2).click();
    await page.waitForSelector(".spk-fb-card.coach .aichat.compact");
    await page.fill(".spk-fb-card.coach textarea", "给我一个表格对比");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".spk-fb-card.coach .md-t");

    const coachInfo = await page.evaluate(() => {
      const card = document.querySelector(".spk-fb-card.coach");
      const table = card?.querySelector(".md-t");
      const msgs = card?.querySelector(".chat-msgs");
      const suggBtns = [...(card?.querySelectorAll(".sugg button") || [])].map((b) => ({
        h: Math.round(b.getBoundingClientRect().height),
        clippedY: b.scrollHeight > b.clientHeight + 2
      }));
      return {
        cardOverflow: card ? card.scrollWidth - card.clientWidth : 0,
        msgsOverflow: msgs ? msgs.scrollWidth - msgs.clientWidth : 0,
        tableDisplay: table ? getComputedStyle(table).display : "",
        tableOverflowX: table ? getComputedStyle(table).overflowX : "",
        tableScrollW: table ? table.scrollWidth : 0,
        tableClientW: table ? table.clientWidth : 0,
        suggBtns
      };
    });
    const coachOverflow = await measureOverflow(page, ".spk-fb-card.coach", [".md-t"]);
    const okCoach =
      coachInfo.cardOverflow <= 1 &&
      coachInfo.msgsOverflow <= 1 &&
      coachInfo.tableDisplay === "block" &&
      coachInfo.tableOverflowX === "auto" &&
      coachInfo.suggBtns.every((b) => !b.clippedY) &&
      coachOverflow.offenders.length === 0;
    if (!okCoach) await maybeShot(page, `speakrun-coach-${vp.name}`);
    recordCheck(`SpeakRun/nested-aichat-coach@${vp.name}`, okCoach, {
      ...coachInfo,
      offenders: coachOverflow.offenders.slice(0, 4)
    });

    await page.close();
  }

  // 3) Part 1 Recorder layout (320 / 390 / 1280) + Space key non-hijacking + Esc cancel
  for (const vp of [
    { name: "320", width: 320, height: 640 },
    { name: "390", width: 390, height: 844 },
    { name: "1280", width: 1280, height: 800 }
  ]) {
    const { page, externalRequests, pageErrors } = await openHarness(
      ctx,
      baseUrl,
      "scenario=speak-run&start=1",
      vp
    );
    await page.waitForSelector(".spk-recorder");
    const recOverflow = await measureOverflow(page, ".spk-run");
    const recLayout = await page.evaluate(() => {
      const rec = document.querySelector(".spk-recorder");
      const side = document.querySelector(".spk-rec-side");
      const wave = document.querySelector(".spk-wave");
      const waveRect = wave?.getBoundingClientRect();
      const clippedBars = wave && waveRect
        ? [...wave.querySelectorAll("i")].filter((i) => i.getBoundingClientRect().right > waveRect.right + 1).length
        : 0;
      return {
        wrap: rec ? getComputedStyle(rec).flexWrap : "",
        sideAlign: side ? getComputedStyle(side).alignItems : "",
        waveW: waveRect ? Math.round(waveRect.width) : 0,
        waveClippedBars: clippedBars
      };
    });

    // Keyboard safety: focus "再听一遍" button -> press Space -> must NOT call requestMicrophoneAccess
    const replayBtn = page.locator("button", { hasText: "再听一遍" });
    await replayBtn.focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(80);
    const afterBtnSpace = await page.evaluate(() => ({
      micRequests: window.__uiHarness.micRequests,
      waiting: document.querySelector(".spk-rec")?.classList.contains("waiting")
    }));

    // Blur button, click non-interactive heading area, press Space -> enters waiting -> press Escape -> cancels
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
    await page.keyboard.press("Space");
    await page.waitForTimeout(80);
    const afterBodySpace = await page.evaluate(() => ({
      micRequests: window.__uiHarness.micRequests,
      waiting: document.querySelector(".spk-rec")?.classList.contains("waiting")
    }));

    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
    const afterEsc = await page.evaluate(() => ({
      waiting: document.querySelector(".spk-rec")?.classList.contains("waiting")
    }));

    const okRec =
      recOverflow.docOverflow <= 1 &&
      recOverflow.rootOverflow <= 1 &&
      recOverflow.offenders.length === 0 &&
      recLayout.wrap === (vp.width <= 720 ? "wrap" : "nowrap") &&
      afterBtnSpace.micRequests === 0 &&
      !afterBtnSpace.waiting &&
      afterBodySpace.micRequests === 1 &&
      Boolean(afterBodySpace.waiting) &&
      !afterEsc.waiting &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    if (!okRec) await maybeShot(page, `speakrun-recorder-${vp.name}`);
    recordCheck(`SpeakRun/recorder-and-space-esc-keyboard@${vp.name}`, okRec, {
      recLayout,
      rootOverflow: recOverflow.rootOverflow,
      offenders: recOverflow.offenders.slice(0, 4),
      afterBtnSpace,
      afterBodySpace,
      afterEsc
    });

    // Also check mic denied guide card layout at this viewport
    await page.evaluate(() => window.__uiHarness.setMicMode("denied"));
    await page.locator("button.spk-rec").click();
    await page.waitForSelector(".spk-mic-guide");
    const micGuideInfo = await page.evaluate(() => {
      const g = document.querySelector(".spk-mic-guide");
      return {
        dir: g ? getComputedStyle(g).flexDirection : "",
        overflow: g ? g.scrollWidth - g.clientWidth : 0
      };
    });
    const micGuideOverflow = await measureOverflow(page, ".spk-run");
    const okMicGuide =
      micGuideInfo.dir === (vp.width <= 720 ? "column" : "row") &&
      micGuideInfo.overflow <= 1 &&
      micGuideOverflow.rootOverflow <= 1 &&
      micGuideOverflow.offenders.length === 0;
    if (!okMicGuide) await maybeShot(page, `speakrun-mic-guide-${vp.name}`);
    recordCheck(`SpeakRun/mic-denied-guide@${vp.name}`, okMicGuide, {
      micGuideInfo,
      rootOverflow: micGuideOverflow.rootOverflow,
      offenders: micGuideOverflow.offenders.slice(0, 4)
    });

    await page.close();
  }

  // 4) SpeakRun .spk-my-rec + MiniAudio.wide (:deep(.ma-track)) via synthetic browser MediaRecorder stub at 320px
  {
    const mediaStubScript = () => {
      window.__uiHarness_enableFakeMedia = true;
      const fakeTrack = { stop() {} };
      const fakeStream = { getTracks: () => [fakeTrack] };
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () => fakeStream
        }
      });
      class FakeAnalyser {
        fftSize = 256;
        frequencyBinCount = 128;
        getFloatTimeDomainData(arr) {
          arr.fill(0.15);
        }
        getByteFrequencyData(arr) {
          arr.fill(64);
        }
      }
      class FakeAudioContext {
        createMediaStreamSource() {
          return { connect() {} };
        }
        createAnalyser() {
          return new FakeAnalyser();
        }
        close() {
          return Promise.resolve();
        }
      }
      window.AudioContext = FakeAudioContext;
      class FakeMediaRecorder {
        static isTypeSupported() {
          return true;
        }
        state = "inactive";
        mimeType = "audio/webm";
        onstart = null;
        onstop = null;
        ondataavailable = null;
        start() {
          this.state = "recording";
          setTimeout(() => {
            this.onstart?.();
            const buf = new Uint8Array(4096);
            this.ondataavailable?.({ data: new Blob([buf], { type: "audio/webm" }) });
          }, 10);
        }
        stop() {
          this.state = "inactive";
          setTimeout(() => this.onstop?.(), 10);
        }
      }
      window.MediaRecorder = FakeMediaRecorder;
    };

    const { page } = await openHarness(
      ctx,
      baseUrl,
      "scenario=speak-run&start=1",
      { width: 320, height: 640 },
      mediaStubScript
    );
    await page.evaluate(() => window.__uiHarness.setMicMode("granted"));
    await page.locator("button.spk-rec").click();
    await page.waitForSelector("button.spk-rec.on", { timeout: 5000 });
    await page.waitForTimeout(1150); // >= 1s so recording is accepted
    await page.locator("button.spk-rec.on").click();
    await page.waitForSelector(".spk-my-rec .mini-audio.wide", { timeout: 5000 });

    const myRecInfo = await page.evaluate(() => {
      const ma = document.querySelector(".spk-my-rec .mini-audio.wide");
      const track = ma?.querySelector(".ma-track");
      return {
        maMinWidth: ma ? getComputedStyle(ma).minWidth : "",
        maWidth: ma ? Math.round(ma.getBoundingClientRect().width) : 0,
        trackFlexGrow: track ? getComputedStyle(track).flexGrow : "",
        trackWidth: track ? Math.round(track.getBoundingClientRect().width) : 0
      };
    });
    const myRecOverflow = await measureOverflow(page, ".spk-answer");
    const okMyRec =
      myRecInfo.maMinWidth === "0px" &&
      myRecInfo.trackFlexGrow === "1" &&
      myRecInfo.trackWidth > 40 &&
      myRecOverflow.rootOverflow <= 1 &&
      myRecOverflow.offenders.length === 0;
    if (!okMyRec) await maybeShot(page, "speakrun-my-rec-320");
    recordCheck("SpeakRun/my-rec-miniaudio-wide-deep@320", okMyRec, {
      myRecInfo,
      rootOverflow: myRecOverflow.rootOverflow,
      offenders: myRecOverflow.offenders.slice(0, 4)
    });
    await page.close();
  }
}

async function runSpeakingTopicChecks(ctx, baseUrl) {
  const viewports = [
    { name: "320", width: 320, height: 640, scale: "regular" },
    { name: "390", width: 390, height: 844, scale: "regular" },
    { name: "1280", width: 1280, height: 800, scale: "regular" },
    { name: "320-xl", width: 320, height: 640, scale: "xl" }
  ];

  for (const vp of viewports) {
    const { page, externalRequests, pageErrors } = await openHarness(
      ctx,
      baseUrl,
      `scenario=speaking-topic&scale=${vp.scale}`,
      { width: vp.width, height: vp.height }
    );
    await page.waitForSelector(".spk-cue-card");

    // Toggle Chinese translation
    const zhBtn = page.locator(".toolbar button", { hasText: "显示中文" });
    await zhBtn.click();
    await page.waitForSelector(".spk-topic-cue-zh");

    // 1) Measure SpeakingTopic core layout BEFORE expanding embedded SampleAnswer
    // Keyboard focus-visible check on <details class="spk-inapp"><summary>
    await page.locator(".spk-inapp > summary").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    const topicMetrics = await page.evaluate(() => {
      const opts = document.querySelector(".spk-topic-pack .spk-opts");
      const qMainBtn = document.querySelector(".spk-q-main .mini-audio.compact .ma-btn");
      const qActs = document.querySelector(".spk-q-acts");
      const cueTop = document.querySelector(".spk-cue-top");
      const cueH3 = document.querySelector(".spk-cue-card h3");
      const summary = document.querySelector(".spk-inapp > summary");
      const toolbar = document.querySelector(".spk-topic .toolbar");
      const toolbarRect = toolbar?.getBoundingClientRect();
      const qBtnRect = qMainBtn?.getBoundingClientRect();
      const qRowRect = document.querySelector(".spk-q-main")?.getBoundingClientRect();
      const qTextRect = document.querySelector(".spk-q-t")?.getBoundingClientRect();
      const qActsRect = qActs?.getBoundingClientRect();
      return {
        toolbarH: toolbarRect ? Math.round(toolbarRect.height) : 0,
        toolbarWrap: toolbar ? getComputedStyle(toolbar).flexWrap : "",
        optsBorderTop: opts ? getComputedStyle(opts).borderTopStyle : "",
        optsPadTop: opts ? parseFloat(getComputedStyle(opts).paddingTop) : 0,
        qBtnW: qBtnRect ? Math.round(qBtnRect.width) : 0,
        qBtnH: qBtnRect ? Math.round(qBtnRect.height) : 0,
        qActsOnOwnRow: qActsRect && qTextRect ? qActsRect.top >= qTextRect.bottom - 2 : false,
        qRowW: qRowRect ? Math.round(qRowRect.width) : 0,
        cueTopWrap: cueTop ? getComputedStyle(cueTop).flexWrap : "",
        cueH3Selectable: cueH3 ? getComputedStyle(cueH3).userSelect : "",
        cueZhCount: document.querySelectorAll(".spk-topic-cue-zh").length,
        summaryFocused: document.activeElement === summary,
        summaryOutlineStyle: summary ? getComputedStyle(summary).outlineStyle : ""
      };
    });

    const coreOverflow = await measureOverflow(page, ".spk-topic-inner");
    const expectedBtnSize = vp.width <= 720 ? 40 : 30;
    const expectedOwnRow = vp.width <= 720;
    const okTopicCore =
      !coreOverflow.missing &&
      coreOverflow.docOverflow <= 1 &&
      coreOverflow.rootOverflow <= 1 &&
      coreOverflow.offenders.length === 0 &&
      topicMetrics.optsBorderTop === "solid" &&
      topicMetrics.optsPadTop >= 10 &&
      topicMetrics.qBtnW === expectedBtnSize &&
      topicMetrics.qBtnH === expectedBtnSize &&
      topicMetrics.qActsOnOwnRow === expectedOwnRow &&
      topicMetrics.cueTopWrap === "wrap" &&
      topicMetrics.cueH3Selectable === "text" &&
      topicMetrics.cueZhCount === 5 &&
      topicMetrics.summaryFocused &&
      topicMetrics.summaryOutlineStyle !== "none" &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    if (!okTopicCore) await maybeShot(page, `speaking-topic-core-${vp.name}`);
    recordCheck(`SpeakingTopic/core-layout-deep-touch-focus@${vp.name}`, okTopicCore, {
      ...topicMetrics,
      expectedBtnSize,
      expectedOwnRow,
      docOverflow: coreOverflow.docOverflow,
      rootOverflow: coreOverflow.rootOverflow,
      offenders: coreOverflow.offenders.slice(0, 5),
      externalRequests,
      pageErrors
    });

    // Dedicated check: SpeakingTopic toolbar should remain compact single-row even with a long English title
    const okToolbar = topicMetrics.toolbarH > 0 && topicMetrics.toolbarH <= 64;
    if (!okToolbar && vp.name === "320") await maybeShot(page, "speaking-topic-toolbar-320");
    recordCheck(`SpeakingTopic/toolbar-single-row@${vp.name}`, okToolbar, {
      toolbarH: topicMetrics.toolbarH,
      toolbarWrap: topicMetrics.toolbarWrap
    });

    // 2) Expand Cue Card sample (contains long word + vocab + MiniAudio) and measure while open
    const cueSampleBtn = page.locator(".spk-cue-act button", { hasText: "示范回答" });
    await cueSampleBtn.click();
    await page.waitForSelector("#spk-topic-cue-sample");
    await page.waitForTimeout(240); // allow 180ms fade-in transition to settle

    const cueSampleOverflow = await measureOverflow(page, ".spk-topic-inner");
    const cueSampleHeadInfo = await page.evaluate(() => {
      const head = document.querySelector("#spk-topic-cue-sample .spk-smp-head");
      const ma = head?.querySelector(".mini-audio");
      const maText = head?.querySelector(".mini-audio .ma-t");
      const wordCount = head?.querySelector(".muted.num");
      const maTextRect = maText?.getBoundingClientRect();
      const wcRect = wordCount?.getBoundingClientRect();
      return {
        maOverflowX: ma ? ma.scrollWidth - ma.clientWidth : 0,
        maTextOverlapsWordCount: Boolean(maTextRect && wcRect && maTextRect.right > wcRect.left - 1)
      };
    });
    const okCueSample =
      !cueSampleOverflow.missing &&
      cueSampleOverflow.docOverflow <= 1 &&
      cueSampleOverflow.rootOverflow <= 1 &&
      cueSampleHeadInfo.maOverflowX <= 1 &&
      !cueSampleHeadInfo.maTextOverlapsWordCount &&
      cueSampleOverflow.offenders.length === 0;
    if (!okCueSample) {
      await page.locator("#spk-topic-cue-sample").scrollIntoViewIfNeeded();
      await maybeShot(page, `speaking-topic-expanded-sample-${vp.name}`);
    }
    recordCheck(`SpeakingTopic/expanded-sample-overflow@${vp.name}`, okCueSample, {
      docOverflow: cueSampleOverflow.docOverflow,
      rootOverflow: cueSampleOverflow.rootOverflow,
      cueSampleHeadInfo,
      offenders: cueSampleOverflow.offenders.slice(0, 5)
    });

    // Also verify Part 3 Q1 sample switches open via aria-controls (SpeakingTopic keeps one sample open at a time)
    const p3SampleBtn = page.locator(".spk-q-row .spk-q-acts > button").first();
    await p3SampleBtn.click();
    await page.waitForSelector("#spk-topic-sample-0");
    await page.waitForTimeout(240);
    await page.close();
  }
}

async function runAiChatPanelChecks(ctx, baseUrl) {
  const viewports = [
    { name: "320", width: 320, height: 640, scale: "regular" },
    { name: "390", width: 390, height: 844, scale: "regular" },
    { name: "1280", width: 1280, height: 800, scale: "regular" },
    { name: "320-xl", width: 320, height: 640, scale: "xl" }
  ];

  for (const vp of viewports) {
    const { page, externalRequests, pageErrors } = await openHarness(
      ctx,
      baseUrl,
      `scenario=ai-chat-panel&scale=${vp.scale}`,
      { width: vp.width, height: vp.height }
    );
    await page.waitForSelector(".ai-panel .md-t");

    // 1) Nested style isolation + Markdown table containment + suggestion chip wrapping + send button touch target
    const chatMetrics = await page.evaluate(() => {
      const panel = document.querySelector(".ai-panel");
      const msgs = panel?.querySelector(".chat-msgs");
      const composer = panel?.querySelector(".composer");
      const sendBtn = panel?.querySelector("button.send");
      const table = panel?.querySelector(".md-t");
      const aiMsg = panel?.querySelector(".msg.ai");
      const globalTyping = document.querySelector("#global-typing-probe");
      const suggBtns = [...(panel?.querySelectorAll(".sugg button") || [])].map((b) => {
        const r = b.getBoundingClientRect();
        return {
          w: Math.round(r.width),
          h: Math.round(r.height),
          clippedY: b.scrollHeight > b.clientHeight + 2,
          clippedX: b.scrollWidth > b.clientWidth + 2
        };
      });
      const msgsCS = msgs ? getComputedStyle(msgs) : null;
      const sendRect = sendBtn?.getBoundingClientRect();
      const tableHeaders = [...(table?.querySelectorAll("th") || [])].map((th) => {
        const r = th.getBoundingClientRect();
        return { text: th.textContent?.trim(), w: Math.round(r.width), h: Math.round(r.height) };
      });
      const tableFirstRowCells = [...(table?.querySelectorAll("tr:nth-child(2) td") || [])].map((td) => {
        const r = td.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      });
      const tableRect = table?.getBoundingClientRect();
      return {
        msgsPaddingTop: msgsCS?.paddingTop || "",
        msgsMask: msgsCS?.maskImage || msgsCS?.webkitMaskImage || "",
        composerMarginBottom: composer ? getComputedStyle(composer).marginBottom : "",
        sendOpacity: sendBtn ? getComputedStyle(sendBtn).opacity : "",
        sendW: sendRect ? Math.round(sendRect.width) : 0,
        sendH: sendRect ? Math.round(sendRect.height) : 0,
        sendAria: sendBtn?.getAttribute("aria-label") || "",
        aiMsgFontSize: aiMsg ? parseFloat(getComputedStyle(aiMsg).fontSize) : 0,
        globalTypingDisplay: globalTyping ? getComputedStyle(globalTyping).display : "",
        tableDisplay: table ? getComputedStyle(table).display : "",
        tableOverflowX: table ? getComputedStyle(table).overflowX : "",
        tableScrollW: table ? table.scrollWidth : 0,
        tableClientW: table ? table.clientWidth : 0,
        tableHeight: tableRect ? Math.round(tableRect.height) : 0,
        tableHeaders,
        tableFirstRowCells,
        msgsOverflowX: msgs ? msgs.scrollWidth - msgs.clientWidth : 0,
        panelOverflowX: panel ? panel.scrollWidth - panel.clientWidth : 0,
        suggBtns
      };
    });

    const panelOverflow = await measureOverflow(page, ".ai-panel", [".md-t"]);
    const expectedSendSize = vp.width <= 720 ? 36 : 32;
    const expectedSuggMinH = vp.width <= 720 ? 36 : 30;
    const okLayout =
      chatMetrics.msgsPaddingTop === "18px" &&
      chatMetrics.msgsMask.includes("linear-gradient") &&
      chatMetrics.composerMarginBottom === "12px" &&
      chatMetrics.sendOpacity === "1" &&
      chatMetrics.sendW === expectedSendSize &&
      chatMetrics.sendH === expectedSendSize &&
      chatMetrics.sendAria === "发送消息" &&
      chatMetrics.globalTypingDisplay === "inline-flex" &&
      chatMetrics.tableDisplay === "block" &&
      chatMetrics.tableOverflowX === "auto" &&
      chatMetrics.msgsOverflowX <= 1 &&
      chatMetrics.panelOverflowX <= 1 &&
      panelOverflow.docOverflow <= 1 &&
      panelOverflow.offenders.length === 0 &&
      chatMetrics.suggBtns.length === 2 &&
      chatMetrics.suggBtns.every((b) => b.h >= expectedSuggMinH && !b.clippedY && !b.clippedX) &&
      (vp.scale === "xl" ? chatMetrics.aiMsgFontSize > 18 : chatMetrics.aiMsgFontSize >= 15) &&
      externalRequests.length === 0 &&
      pageErrors.length === 0;
    if (!okLayout || vp.name === "320") {
      await page.locator(".ai-panel .md-t").scrollIntoViewIfNeeded();
      await maybeShot(page, `aichat-panel-${vp.name}`);
    }
    recordCheck(`AiChat/nested-isolation-table-chips@${vp.name}`, okLayout, {
      ...chatMetrics,
      expectedSendSize,
      expectedSuggMinH,
      docOverflow: panelOverflow.docOverflow,
      offenders: panelOverflow.offenders.slice(0, 4)
    });

    // Dedicated Markdown wide-table readability check:
    // Because .msg.ai sets overflow-wrap: anywhere, th/td inherit it and Chromium crushes a 5-column table into ~36px vertical slivers instead of scrolling horizontally.
    const minColW = Math.min(...chatMetrics.tableHeaders.map((h) => h.w));
    const maxHeaderH = Math.max(...chatMetrics.tableHeaders.map((h) => h.h));
    const tableUsesHorizontalScroll = chatMetrics.tableScrollW > chatMetrics.tableClientW + 4;
    const okTableReadable = tableUsesHorizontalScroll || (minColW >= 56 && maxHeaderH <= 44);
    recordCheck(`AiChat/markdown-table-column-readability@${vp.name}`, okTableReadable, {
      tableClientW: chatMetrics.tableClientW,
      tableScrollW: chatMetrics.tableScrollW,
      tableUsesHorizontalScroll,
      minColW,
      maxHeaderH,
      tableHeight: chatMetrics.tableHeight,
      tableHeaders: chatMetrics.tableHeaders
    });

    // 2) Keyboard focus on .sent-link + Enter/Space sentence emission
    const sentLink = page.locator(".ai-panel .sent-link").first();
    await sentLink.focus();
    // Trigger keyboard focus-visible via Tab round-trip
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    const focusInfo = await page.evaluate(() => {
      const a = document.querySelector(".ai-panel .sent-link");
      return {
        isFocused: document.activeElement === a,
        role: a?.getAttribute("role"),
        tabindex: a?.getAttribute("tabindex"),
        outlineStyle: a ? getComputedStyle(a).outlineStyle : ""
      };
    });
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    const sentEvents = await page.evaluate(() => window.__uiHarness.sentenceEvents.slice());
    recordCheck(
      `AiChat/sent-link-keyboard-focus@${vp.name}`,
      focusInfo.isFocused &&
        focusInfo.role === "button" &&
        focusInfo.tabindex === "0" &&
        focusInfo.outlineStyle !== "none" &&
        sentEvents.length === 2 &&
        sentEvents[0] === 3 &&
        sentEvents[1] === 3,
      { focusInfo, sentEvents }
    );

    // 3) Streaming .aichat-typing isolation + Shift+Enter newline + Enter send + Escape abort
    const ta = page.locator(".ai-panel textarea");
    await ta.click();
    await ta.fill("Line 1");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("__SLOW_STREAM__");
    const valBeforeSend = await ta.inputValue();
    await page.keyboard.press("Enter");
    await page.waitForSelector(".ai-panel .aichat-typing");
    const streamState = await page.evaluate(() => {
      const localTyping = document.querySelector(".ai-panel .aichat-typing");
      const globalTyping = document.querySelector("#global-typing-probe");
      const stopBtn = document.querySelector('.ai-panel button[aria-label="停止生成"]');
      return {
        localDisplay: localTyping ? getComputedStyle(localTyping).display : "",
        localRole: localTyping?.getAttribute("role") || "",
        globalDisplay: globalTyping ? getComputedStyle(globalTyping).display : "",
        hasStopBtn: Boolean(stopBtn),
        leakedGlobalTypingInsideChat: Boolean(document.querySelector(".ai-panel .typing"))
      };
    });
    await ta.focus();
    await page.keyboard.press("Escape");
    await page.waitForSelector(".ai-panel .msg .err[role='alert']");
    const errText = await page.locator(".ai-panel .msg .err").last().textContent();
    const okStream =
      valBeforeSend.includes("\n") &&
      streamState.localDisplay === "flex" &&
      streamState.localRole === "status" &&
      streamState.globalDisplay === "inline-flex" &&
      streamState.hasStopBtn &&
      !streamState.leakedGlobalTypingInsideChat &&
      Boolean(errText && errText.includes("已停止"));
    recordCheck(`AiChat/stream-typing-isolation-and-esc@${vp.name}`, okStream, {
      valHasNewline: valBeforeSend.includes("\n"),
      streamState,
      errText: errText?.trim()
    });

    await page.close();
  }
}

async function runCoexistenceCheck(ctx, baseUrl) {
  const { page, externalRequests, pageErrors } = await openHarness(
    ctx,
    baseUrl,
    "scenario=coexistence",
    { width: 390, height: 844 }
  );
  await page.waitForSelector("#coex-topic .spk-topic-cue-say");
  await page.waitForSelector("#coex-run .spk-run-cue-say");
  await page.waitForSelector("#coex-chat .md-t");

  // Enable Chinese in both SpeakingTopic and SpeakRun
  await page.locator("#coex-topic .toolbar button", { hasText: "显示中文" }).click();
  await page.locator("#coex-run button", { hasText: "看中文" }).click();
  await page.waitForSelector("#coex-topic .spk-topic-cue-zh");
  await page.waitForSelector("#coex-run .spk-run-cue-zh");

  const coex = await page.evaluate(() => {
    const runSay = document.querySelector("#coex-run .spk-run-cue-say");
    const topicSay = document.querySelector("#coex-topic .spk-topic-cue-say");
    const runZh = document.querySelector("#coex-run .spk-run-cue-zh");
    const topicZh = document.querySelector("#coex-topic .spk-topic-cue-zh");
    const globalTyping = document.querySelector("#coex-global-typing");
    return {
      runSayMarginTop: runSay ? getComputedStyle(runSay).marginTop : "",
      runSayFontSize: runSay ? getComputedStyle(runSay).fontSize : "",
      topicSayMarginTop: topicSay ? getComputedStyle(topicSay).marginTop : "",
      topicSayFontSize: topicSay ? getComputedStyle(topicSay).fontSize : "",
      runZhColor: runZh ? getComputedStyle(runZh).color : "",
      topicZhColor: topicZh ? getComputedStyle(topicZh).color : "",
      globalTypingDisplay: globalTyping ? getComputedStyle(globalTyping).display : "",
      hasOldCueSay: Boolean(document.querySelector(".spk-cue-say")),
      hasOldCueZh: Boolean(document.querySelector(".spk-cue-zh"))
    };
  });

  const okCoex =
    coex.runSayMarginTop === "10px" &&
    coex.runSayFontSize === "15.5px" &&
    coex.topicSayMarginTop === "6px" &&
    coex.runZhColor === coex.topicZhColor &&
    coex.globalTypingDisplay === "inline-flex" &&
    !coex.hasOldCueSay &&
    !coex.hasOldCueZh &&
    externalRequests.length === 0 &&
    pageErrors.length === 0;
  recordCheck("Coexistence/scoped-css-isolation@390", okCoex, {
    ...coex,
    externalRequests,
    pageErrors
  });
  await page.close();
}

async function main() {
  if (!existsSync(PLAYWRIGHT_ENTRY)) {
    console.error(`RUNTIME_UNAVAILABLE: Playwright package missing at ${PLAYWRIGHT_ENTRY}`);
    process.exit(2);
  }
  const executablePath = findChromiumExecutable();
  if (!executablePath) {
    console.error("RUNTIME_UNAVAILABLE: No local Chromium / Chrome headless binary found.");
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

  const pkg = req("./package.json");
  const server = await createServer({
    root: FRONTEND_DIR,
    configFile: false,
    cacheDir: viteCacheDir,
    logLevel: "error",
    plugins: [
      vuePlugin(),
      {
        name: "ui-viewport-mock-api",
        configureServer(srv) {
          srv.middlewares.use(createMockMiddleware());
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
        "--mute-audio"
      ]
    });

    await runSpeakRunChecks(browserCtx, baseUrl);
    await runSpeakingTopicChecks(browserCtx, baseUrl);
    await runAiChatPanelChecks(browserCtx, baseUrl);
    await runCoexistenceCheck(browserCtx, baseUrl);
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
      JSON.stringify({ executablePath, total: results.length, passed, failed, results }, null, 2)
    );
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(2);
});
