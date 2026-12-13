// @vitest-environment jsdom
/**
 * 38-speaking-pack 专属验证套件：
 * 1) 验证原 speakpack.test.ts 在合成题包下写出的 3 份导出 markdown（full-test.md / part1-topic.md / part2-3-card.md）
 * 2) 验证有效长卡与预算裁剪、缺选填项、换行/标点/缩写、内联 "You should say:"、模式与反馈语言、朗读与考官备注边界
 *
 * 注意：全部输入均为原创合成题包，不等同于真实商业题库验收通过。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { normTopic, topicQs, type Topic } from "../../src/lib/speaking";
import {
  buildMarkdown,
  buildPrompt,
  fromQueue,
  fromTopic,
  fromTopics,
  PACK_BUDGET,
  packFileName,
  packKeys,
  packQuestionCount,
  packWords
} from "../../src/lib/speakpack";
import { SYNTHETIC_MARKER, writeSyntheticSpeakingPacks } from "./generate-synthetic-packs.mjs";

const CJK_RE = /[一-鿿]/;

let ownedTmpDir = "";
function ensurePacksAndExports() {
  const envPacks = process.env.SPEAK_PACKS || "";
  const envOut = process.env.SPEAK2_OUT || "";
  const requirePrewritten = process.env.SPEAKPACK_REQUIRE_PREWRITTEN === "1";
  const hasEnvPacks = Boolean(envPacks && fs.existsSync(path.join(envPacks, "speaking-part1", "content", "speaking", "topics.json")));
  const hasEnvExports = Boolean(
    envOut &&
      ["full-test.md", "part1-topic.md", "part2-3-card.md"].every((f) => fs.existsSync(path.join(envOut, f)))
  );

  if (requirePrewritten) {
    return { packsDir: envPacks, outDir: envOut, fromEnv: true };
  }
  if (hasEnvPacks && hasEnvExports) {
    return { packsDir: envPacks, outDir: envOut, fromEnv: true };
  }

  const baseTmp = process.env.TMPDIR || os.tmpdir();
  fs.mkdirSync(baseTmp, { recursive: true });
  ownedTmpDir = fs.mkdtempSync(path.join(baseTmp, "speakpack-spec-"));
  const packsDir = hasEnvPacks ? envPacks : path.join(ownedTmpDir, "packs");
  const outDir = path.join(ownedTmpDir, "out");
  if (!hasEnvPacks) writeSyntheticSpeakingPacks(packsDir);
  const p1 = loadTopics(packsDir, "speaking-part1");
  const p2 = loadTopics(packsDir, "speaking-part2-3");
  const o = { mode: "exam" as const, lang: "zh" as const, target: 6.5 };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "full-test.md"), buildMarkdown(fromTopics([p1[0], p1[7], p2[3]]), o));
  fs.writeFileSync(path.join(outDir, "part1-topic.md"), buildMarkdown(fromTopic(p1[0]), o));
  fs.writeFileSync(path.join(outDir, "part2-3-card.md"), buildMarkdown(fromTopic(p2[3]), { ...o, mode: "coach" }));
  return { packsDir, outDir, fromEnv: false };
}

function loadTopics(dir: string, pack: string): Topic[] {
  const raw = JSON.parse(fs.readFileSync(path.join(dir, pack, "content", "speaking", "topics.json"), "utf8"));
  return (raw.topics as Topic[]).map((t) => normTopic(t, pack));
}

function splitMarkdown(md: string) {
  const idx = md.indexOf("\n# IELTS Speaking practice (voice)");
  expect(idx).toBeGreaterThan(0);
  return {
    header: md.slice(0, idx),
    prompt: md.slice(idx + 1)
  };
}

function extractQuestionsBlock(prompt: string) {
  const start = prompt.indexOf("## Questions");
  const end = prompt.search(/\n## (Examiner notes|Feedback)/);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return prompt.slice(start, end);
}

function extractExaminerNotesBlock(prompt: string) {
  const start = prompt.indexOf("## Examiner notes — DO NOT read aloud");
  if (start < 0) return "";
  const end = prompt.indexOf("\n## Feedback", start);
  expect(end).toBeGreaterThan(start);
  return prompt.slice(start, end);
}

const ctx = ensurePacksAndExports();
const p1 = loadTopics(ctx.packsDir, "speaking-part1");
const p2 = loadTopics(ctx.packsDir, "speaking-part2-3");
const examZh = { mode: "exam" as const, lang: "zh" as const, target: 6.5 };

afterAll(() => {
  if (ownedTmpDir) {
    fs.rmSync(ownedTmpDir, { recursive: true, force: true });
  }
});

describe("合成口语题包结构与原创声明", () => {
  it("包含明确合成标记、多组 Part1/Part2-3 主题、中英说明与长短差异", () => {
    const markerPath = path.join(ctx.packsDir, "SYNTHETIC-PACK.json");
    expect(fs.existsSync(markerPath)).toBe(true);
    const meta = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    expect(meta.synthetic).toBe(true);
    expect(meta.marker).toBe(SYNTHETIC_MARKER);
    expect(meta.warning).toMatch(/NOT real commercial question bank/i);

    expect(p1.length).toBeGreaterThanOrEqual(9);
    expect(p2.length).toBeGreaterThanOrEqual(7);
    expect(p1.some((t) => Boolean(t.titleZh))).toBe(true);
    expect(p1.some((t) => !t.titleZh)).toBe(true);
    expect(p2.some((t) => Boolean(t.cueCard?.promptZh && t.cueCard?.bulletsZh?.length))).toBe(true);
    expect(p2.some((t) => !t.titleZh && !t.cueCard?.followUp)).toBe(true);

    // 验证长短差异：既有精简短题卡，也有实质高密度长卡
    const cardLengths = p2.map((c) => packWords(buildPrompt(fromTopic(c), examZh)));
    expect(Math.max(...cardLengths) - Math.min(...cardLengths)).toBeGreaterThan(350);
  });
});

describe("三份实际导出 Markdown（SPEAK2_OUT）逐项核实", () => {
  it("三份导出文件真实存在、非空，且头部中文说明与英文 AI 提示严格隔离", () => {
    expect(ctx.outDir).toBeTruthy();
    const names = ["full-test.md", "part1-topic.md", "part2-3-card.md"] as const;
    for (const name of names) {
      const fullPath = path.join(ctx.outDir, name);
      expect(fs.existsSync(fullPath)).toBe(true);
      const md = fs.readFileSync(fullPath, "utf8");
      expect(md.length).toBeGreaterThan(800);
      const { header, prompt } = splitMarkdown(md);
      expect(header).toMatch(/^<!-- 雅思训练 · 口语语音练习资料：[^\r\n]+ -->/);
      expect(header).toContain("把这份文件的全部内容复制");
      expect(header).toContain("贴回对话，AI 打分");
      expect(prompt).not.toMatch(CJK_RE);
      expect(packWords(prompt)).toBeLessThanOrEqual(PACK_BUDGET);
    }
  });

  it("full-test.md：完整 Part1→Part2→Part3 顺序、题序、计时、exam 模式、中文反馈与考官备注边界", () => {
    const md = fs.readFileSync(path.join(ctx.outDir, "full-test.md"), "utf8");
    const { header, prompt } = splitMarkdown(md);
    expect(header).toContain("整套模考");
    expect(header).toContain("中文反馈，目标 6.5 分");

    const qBlock = extractQuestionsBlock(prompt);
    const i = (s: string) => prompt.indexOf(s);
    expect(i("## Rules")).toBeLessThan(i("## Questions"));
    expect(i("### Part 1 — Morning habits")).toBeLessThan(i("### Part 1 — Neighbourhood cafés"));
    expect(i("### Part 1 — Neighbourhood cafés")).toBeLessThan(i("### Part 2 — Cue card"));
    expect(i("### Part 2 — Cue card")).toBeLessThan(i("### Part 3 — Discussion"));
    expect(i("## Questions")).toBeLessThan(i("## Examiner notes — DO NOT read aloud"));
    expect(i("## Examiner notes — DO NOT read aloud")).toBeLessThan(i("## Feedback"));

    // 核实题目顺序与数量：2 个 Part 1 话题各取前 4 题 + Part 2 题卡/要点/追问 + Part 3 全部 5 题
    const expectedP1A = (p1[0].questions || []).slice(0, 4).map((q, idx) => `${idx + 1}. ${q.text}`);
    const expectedP1B = (p1[7].questions || []).slice(0, 4).map((q, idx) => `${idx + 1}. ${q.text}`);
    const expectedP3 = (p2[3].part3 || []).map((q, idx) => `${idx + 1}. ${q.text}`);
    let cursor = -1;
    for (const line of [...expectedP1A, ...expectedP1B, `**${p2[3].cueCard!.prompt}**`, `Rounding-off question: ${p2[3].cueCard!.followUp}`, ...expectedP3]) {
      const pos = qBlock.indexOf(line, cursor + 1);
      expect(pos, `missing or out-of-order line: ${line}`).toBeGreaterThan(cursor);
      cursor = pos;
    }

    // 计时、模式、语言、朗读禁止与考官备注边界
    expect(prompt).toContain("Keep the real exam order and pace: Part 1 → Part 2 → Part 3");
    expect(prompt).toContain("Part 1 takes about 4–5 minutes, Part 3 about 4–5 minutes.");
    expect(prompt).toContain('say "You have one minute to prepare."');
    expect(prompt).toContain('At 2 minutes, stop me politely: "Thank you. That\'s the end of the time."');
    expect(prompt).toContain("Do not give feedback, praise or corrections during the test.");
    expect(prompt).not.toContain("Coach mode:");
    expect(prompt).toContain("Switch to Simplified Chinese for the feedback, but keep all English examples in English. My target band is 6.5.");
    expect(prompt).toContain('Never read aloud the section "Examiner notes"');

    const notesBlock = extractExaminerNotesBlock(prompt);
    expect(notesBlock).toContain("For your follow-up questions and feedback only.");
    expect(notesBlock).toContain("### Useful expressions");
    expect(notesBlock).not.toMatch(CJK_RE);
  });

  it("part1-topic.md：仅含 Part 1 单话题、无 Part 2/3 与 1 分钟备考规则、更短且含考官备注", () => {
    const md = fs.readFileSync(path.join(ctx.outDir, "part1-topic.md"), "utf8");
    const { header, prompt } = splitMarkdown(md);
    expect(header).toContain("晨间习惯");
    expect(header).toContain("中文反馈，目标 6.5 分");

    expect(prompt).toContain("### Part 1 — Morning habits");
    expect(prompt).not.toContain("### Part 2");
    expect(prompt).not.toContain("### Part 3");
    expect(prompt).toContain("This session covers Part 1 only. Keep the real exam pace (Part 1 takes about 4–5 minutes).");
    expect(prompt).not.toContain("You have one minute to prepare.");
    expect(prompt).toContain("Do not give feedback, praise or corrections during the test.");
    expect(packWords(prompt)).toBeLessThan(1000);

    const qBlock = extractQuestionsBlock(prompt);
    let cursor = -1;
    for (const [idx, q] of (p1[0].questions || []).entries()) {
      const line = `${idx + 1}. ${q.text}`;
      const pos = qBlock.indexOf(line, cursor + 1);
      expect(pos).toBeGreaterThan(cursor);
      cursor = pos;
    }
    expect(extractExaminerNotesBlock(prompt)).toContain("### Model answer points");
  });

  it("part2-3-card.md：仅含 Part 2+3 单题卡、coach 模式中文提示、计时规则与考官备注", () => {
    const md = fs.readFileSync(path.join(ctx.outDir, "part2-3-card.md"), "utf8");
    const { header, prompt } = splitMarkdown(md);
    expect(header).toContain("一次风景优美的火车旅行");
    expect(header).toContain("中文反馈，目标 6.5 分");

    expect(prompt).not.toContain("### Part 1");
    expect(prompt).toContain("### Part 2 — Cue card");
    expect(prompt).toContain("### Part 3 — Discussion");
    expect(prompt.indexOf("### Part 2 — Cue card")).toBeLessThan(prompt.indexOf("### Part 3 — Discussion"));
    expect(prompt).toContain("This session covers Part 2 → Part 3 only. Keep the real exam pace.");
    expect(prompt).toContain('say "You have one minute to prepare."');
    expect(prompt).toContain('At 2 minutes, stop me politely: "Thank you. That\'s the end of the time."');
    expect(prompt).toContain("Coach mode: after each of my answers, give ONE short tip in Simplified Chinese");
    expect(prompt).not.toContain("Do not give feedback, praise or corrections during the test.");
    expect(packWords(prompt)).toBeLessThan(1400);

    const qBlock = extractQuestionsBlock(prompt);
    expect(qBlock).toContain("- where the journey began and ended");
    expect(qBlock).toContain("and explain why this journey stayed in your memory");
    expect(qBlock).toContain(`Rounding-off question: ${p2[3].cueCard!.followUp}`);
    expect(extractExaminerNotesBlock(prompt)).toContain("### Model answer points");
    expect(extractExaminerNotesBlock(prompt)).toContain("### Useful expressions");
  });
});

describe("有效长卡与预算裁剪边界", () => {
  it("有效长卡单卡 ≤ 预算，且完整保留 5 条题卡要点、收尾追问与全部 7 道 Part 3 题目", () => {
    const longCard = p2[6];
    const prompt = buildPrompt(fromTopic(longCard), examZh);
    const w = packWords(prompt);
    expect(w).toBeGreaterThan(850);
    expect(w).toBeLessThanOrEqual(PACK_BUDGET);
    expect(prompt).not.toMatch(CJK_RE);

    const qBlock = extractQuestionsBlock(prompt);
    expect(qBlock).toContain(`**${longCard.cueCard!.prompt}**`);
    expect(qBlock).toContain("and explain how the renovation balanced architectural preservation with everyday usefulness");
    expect(qBlock).toContain(`Rounding-off question: ${longCard.cueCard!.followUp}`);
    for (const [idx, q] of (longCard.part3 || []).entries()) {
      expect(qBlock).toContain(`${idx + 1}. ${q.text}`);
    }
    expect(extractExaminerNotesBlock(prompt)).toContain("### Model answer points (band 8.0)");
  });

  it("3 个高信息量 Part 1 + 有效长卡触发考官备注预算裁剪，但仍保留所有题目、反馈与 ≤ 预算", () => {
    const src = fromTopics([p1[3], p1[6], p1[8], p2[6]]);
    const fullBudgetPrompt = buildPrompt(src, examZh, 10000);
    const normalPrompt = buildPrompt(src, examZh);

    // 确认未裁剪时确实超过 PACK_BUDGET（证明不是空数据，真实触发了裁剪阶梯）
    expect(packWords(fullBudgetPrompt)).toBeGreaterThan(PACK_BUDGET);
    expect(packWords(normalPrompt)).toBeLessThanOrEqual(PACK_BUDGET);

    // 确认核心题目、Part 顺序与反馈区块均未被裁掉
    expect(normalPrompt.indexOf("### Part 1 — Public libraries")).toBeGreaterThan(0);
    expect(normalPrompt.indexOf("### Part 1 — Podcasts and radio")).toBeGreaterThan(normalPrompt.indexOf("### Part 1 — Public libraries"));
    expect(normalPrompt.indexOf("### Part 1 — Weekend cooking")).toBeGreaterThan(normalPrompt.indexOf("### Part 1 — Podcasts and radio"));
    expect(normalPrompt.indexOf("### Part 2 — Cue card")).toBeGreaterThan(normalPrompt.indexOf("### Part 1 — Weekend cooking"));
    expect(normalPrompt.indexOf("### Part 3 — Discussion")).toBeGreaterThan(normalPrompt.indexOf("### Part 2 — Cue card"));
    expect(normalPrompt).toContain("## Examiner notes — DO NOT read aloud");
    expect(normalPrompt).toContain("## Feedback");
    expect(normalPrompt).not.toMatch(CJK_RE);
  });
});

describe("缺选填项边界", () => {
  it("Part 1 缺 titleZh/tags/textZh/audio/sample/vocab/band 及空白 sample.text 均能干净输出", () => {
    const topic = p1[4];
    const src = fromTopic(topic);
    const md = buildMarkdown(src, examZh);
    const { header, prompt } = splitMarkdown(md);
    expect(header).toContain("Handwritten notes");
    expect(prompt).not.toMatch(CJK_RE);
    expect(prompt).toContain("### Part 1 — Handwritten notes");

    const notesBlock = extractExaminerNotesBlock(prompt);
    expect(notesBlock).toContain("### Model answer points (band 7)");
    // 空白 sample.text 不得生成空要点行
    expect(notesBlock).not.toMatch(/—\s*$/m);
    // 空白 vocab.en 不得生成前导/连续分隔符
    expect(notesBlock).not.toMatch(/^ · | ·  · | · $/m);
    expect(notesBlock).toContain("scratch pads");
  });

  it("Part 2-3 缺 titleZh/followUp 与无 You should say: 引导语的 bullets 正常渲染，且重复生成不破坏原数组", () => {
    const topic = p2[1];
    const bulletsBefore = [...topic.cueCard!.bullets];
    const md = buildMarkdown(fromTopic(topic), examZh);
    const prompt2 = buildPrompt(fromTopic(topic), examZh);
    // 复现 downloadPack 连续调用 buildMarkdown + buildPrompt 的路径，确认原题卡 bullets 未被原地 pop 破坏
    expect(topic.cueCard!.bullets).toEqual(bulletsBefore);
    for (const p of [splitMarkdown(md).prompt, prompt2]) {
      const qBlock = extractQuestionsBlock(p);
      expect(qBlock).toContain("You should say:");
      expect(qBlock).toContain("- where this outdoor spot is located");
      expect(qBlock).toContain("and explain why it helps you relax");
      expect(qBlock).not.toContain("Rounding-off question");
      expect(p).toContain("### Part 3 — Discussion");
      expect(extractExaminerNotesBlock(p)).toContain("### Model answer points (band 7)");
    }
  });

  it("全题无 sample 时不输出空的 Examiner notes 区块", () => {
    const prompt = buildPrompt(fromTopic(p2[4]), examZh);
    expect(prompt).not.toContain("## Examiner notes");
    expect(prompt).toContain("## Questions");
    expect(prompt).toContain("## Feedback");
  });

  it("空 part3、空白 followUp 与空白 bullet 不产生空题、错误题数或悬空列表项", () => {
    const src = fromTopic(p2[5]);
    expect(packQuestionCount(src)).toBe(1);
    const prompt = buildPrompt(src, examZh);
    expect(prompt).not.toContain("### Part 3");
    expect(prompt).toContain("This session covers Part 2 only.");
    expect(prompt).not.toContain("Rounding-off question");
    const qBlock = extractQuestionsBlock(prompt);
    expect(qBlock).not.toMatch(/^- \s*$/m);
  });

  it("题卡 bullets 为空数组时不输出悬空的 You should say: 标题", () => {
    const emptyBulletsCard: Topic = normTopic({
      id: "syn-p2-empty-bullets",
      part: 2,
      title: "An unexpected conversation",
      cueCard: {
        prompt: "Describe an unexpected conversation that gave you a useful idea",
        bullets: []
      },
      part3: [{ id: "syn-eb-p3-1", text: "Why do casual chats sometimes spark better ideas than formal meetings?" }]
    });
    const prompt = buildPrompt(fromTopic(emptyBulletsCard), examZh);
    const qBlock = extractQuestionsBlock(prompt);
    expect(qBlock).toContain("**Describe an unexpected conversation that gave you a useful idea**");
    expect(qBlock).not.toContain("You should say:");
  });
});

describe("换行、标点、缩写与内联引导语边界", () => {
  it("Part 1/2/3 含嵌入式换行与特殊标点时，Markdown 标题/题干/列表/词汇与 HTML 注释均保持单行完好", () => {
    const src = fromTopics([p1[5], p2[2]]);
    const md = buildMarkdown(src, examZh);
    const { header, prompt } = splitMarkdown(md);

    // HTML 注释保持单行且不被换行截断
    const firstLine = header.split("\n")[0];
    expect(firstLine).toMatch(/^<!-- .* -->$/);

    // Part 1 标题与题目不得跨行断裂
    expect(prompt).toContain("### Part 1 — City parks & street trees");
    expect(prompt).toContain("1. Do you live close to a green park or tree-lined avenue?");

    // Part 2 题干、内联 You should say: 首条要点、多行要点与收尾追问保持单行且不丢首条要点
    const qBlock = extractQuestionsBlock(prompt);
    expect(qBlock).toContain("**Describe a hands-on community workshop that taught you something unexpected**");
    expect(qBlock).toContain("- what practical skill the workshop focused on");
    expect(qBlock).toContain("- who led the session and how it was organised");
    expect(qBlock).toContain("Rounding-off question: Would you join another hands-on workshop with friends next month?");
    expect(qBlock).toContain("1. Why are short, hands-on adult workshops becoming popular in many cities?");

    // 考官备注：斜体标签与缩写（Dr. Patel / e.g.）均不断裂、不提前截断；词汇行保持单行并大小写/空格去重
    const notesBlock = extractExaminerNotesBlock(prompt);
    expect(notesBlock).toContain("led by Dr. Patel at our neighbourhood arts centre");
    expect(notesBlock).not.toMatch(/led by Dr\.\s*(?:\n|$)/);
    for (const line of notesBlock.split("\n").filter((l) => l.startsWith("- *"))) {
      expect(line).toMatch(/^- \*[^*\n]+\* — .+/);
    }
    const exprLines = notesBlock.split("### Useful expressions\n")[1]?.trim().split("\n") || [];
    expect(exprLines.length).toBe(1);
    expect(exprLines[0]).toContain("tree-lined avenue");
    expect(exprLines[0]).toContain("archival paper");
    expect(exprLines[0].toLowerCase().split(" · ").filter((x) => x === "pocket park").length).toBe(1);
  });

  it("buildMarkdown 标题含 --> 或换行时不会提前闭合 HTML 注释", () => {
    const weird: Topic = normTopic({
      id: "syn-p1-comment-guard",
      part: 1,
      title: "Arrows -> and -->\ntest",
      titleZh: "边界 --> 标题\n换行",
      questions: [{ id: "syn-cg-q1", text: "What symbols do you use when taking quick notes?" }]
    });
    const md = buildMarkdown(fromTopic(weird), examZh);
    const firstLine = md.split("\n")[0];
    expect(firstLine.startsWith("<!-- ")).toBe(true);
    expect(firstLine.endsWith(" -->")).toBe(true);
    expect(firstLine.slice(5, -4)).not.toContain("-->");
    expect(packFileName(fromTopic(weird))).toMatch(/^IELTS-speaking-[\w-]+\.md$/);
  });

  it("strict 队列模式下，含换行的合成话题仍保证全局编号 1..N 单行对齐且 packKeys 完整匹配", () => {
    const queue = [...topicQs(p1[5]).slice(0, 2), ...topicQs(p2[2]).slice(0, 3)];
    const src = fromQueue(queue, "合成换行边界 · 严格顺序");
    const prompt = buildPrompt(src, examZh);
    const qBlock = extractQuestionsBlock(prompt);
    const numbered = [...qBlock.matchAll(/^(\d+)\. (.*)$/gm)].map((m) => ({
      n: Number(m[1]),
      text: m[2].replace(/\*\*/g, "")
    }));
    expect(numbered.length).toBe(queue.length);
    expect(numbered.map((x) => x.n)).toEqual([1, 2, 3, 4, 5]);
    expect(numbered.map((x) => x.text)).toEqual(queue.map((q) => q.text.replace(/\s*\n+\s*/g, " ").trim()));
    expect(packKeys(src, queue.map((q) => ({ key: q.key, text: q.text })))).toEqual(queue.map((q) => q.key));
  });
});

describe("模式、目标分与反馈语言矩阵", () => {
  it("exam/coach × zh/en × 不同目标分下，中英文说明和 AI 英文提示边界一致", () => {
    const src = fromTopics([p1[0], p1[7], p2[3]]);
    const cases = [
      { mode: "exam" as const, lang: "zh" as const, target: 6, headerLang: "中文反馈，目标 6.0 分", fbLang: "Simplified Chinese" },
      { mode: "exam" as const, lang: "en" as const, target: 7.5, headerLang: "英文反馈，目标 7.5 分", fbLang: "English" },
      { mode: "coach" as const, lang: "zh" as const, target: 6.5, headerLang: "中文反馈，目标 6.5 分", fbLang: "Simplified Chinese" },
      { mode: "coach" as const, lang: "en" as const, target: 7, headerLang: "英文反馈，目标 7.0 分", fbLang: "English" }
    ];
    for (const c of cases) {
      const md = buildMarkdown(src, { mode: c.mode, lang: c.lang, target: c.target });
      const { header, prompt } = splitMarkdown(md);
      expect(header).toContain(c.headerLang);
      expect(prompt).not.toMatch(CJK_RE);
      expect(prompt).toContain(`Switch to ${c.fbLang} for the feedback`);
      expect(prompt).toContain(`My target band is ${c.target.toFixed(1)}.`);
      expect(prompt).toContain(`rewrite each at band ${c.target.toFixed(1)}`);
      if (c.mode === "coach") {
        expect(prompt).toContain(`Coach mode: after each of my answers, give ONE short tip in ${c.fbLang}`);
        expect(prompt).not.toContain("Do not give feedback, praise or corrections during the test.");
      } else {
        expect(prompt).toContain("Do not give feedback, praise or corrections during the test.");
        expect(prompt).not.toContain("Coach mode:");
      }
    }
  });
});
