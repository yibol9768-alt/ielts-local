// 口语「AI 陪练资料包」（briefs/speaking-examiner.md）：把话题 / 题卡 / 整套模拟整理成给外部 AI App（ChatGPT 等）
// 语音模式用的提示词。软件本身不做语音对话；题目、示范回答、好用表达都取自题包。
import type { Sample, SSet, Topic } from "./speaking";
import { spk } from "./speaking";

export interface PackQ { text: string; sample?: Sample | null }
export interface PackSrc {
  kind: "topic" | "card" | "mock";
  title: string; titleZh?: string;
  part1: { topic: string; questions: PackQ[] }[];
  part2: { prompt: string; bullets: string[]; followUp?: string; sample?: Sample | null } | null;
  part3: PackQ[];
}
export interface PackOpts { mode: "exam" | "coach"; lang: "zh" | "en"; target: number }

export function fromTopic(t: Topic): PackSrc {
  if (t.part === 2) {
    const c = t.cueCard;
    return { kind: "card", title: t.title, titleZh: t.titleZh, part1: [], part2: c ? { prompt: c.prompt, bullets: c.bullets || [], followUp: c.followUp, sample: c.sample } : null, part3: (t.part3 || []).map((q) => ({ text: q.text, sample: q.sample })) };
  }
  return { kind: "topic", title: t.title, titleZh: t.titleZh, part1: [{ topic: t.title, questions: (t.questions || []).map((q) => ({ text: q.text, sample: q.sample })) }], part2: null, part3: [] };
}
export function fromSet(st: SSet): PackSrc {
  return {
    kind: "mock", title: `${st.packName} · Full test`, titleZh: `${st.packName} · 整套`,
    part1: st.part1.map((t) => ({ topic: t.topic, questions: t.questions.map((x) => ({ text: x })) })),
    part2: { prompt: st.part2.topic, bullets: st.part2.bullets, followUp: st.part2.followUp },
    part3: st.part3.flatMap((t) => t.questions.map((x) => ({ text: x })))
  };
}
/** 整套模拟：随机 Part 1 两三个话题 + 一张 Part 2 卡 + 它的 Part 3 */
export function randomMockSrc(): PackSrc | null {
  const pick = <T>(a: T[], n: number) => [...a].sort(() => Math.random() - 0.5).slice(0, n);
  const p1 = pick(spk.topics.filter((t) => t.part === 1), Math.random() < 0.5 ? 2 : 3);
  const p2 = pick(spk.topics.filter((t) => t.part === 2 && t.cueCard), 1)[0];
  if (!p1.length && !p2) return null;
  const card = p2 ? fromTopic(p2) : null;
  return {
    kind: "mock", title: "Full IELTS Speaking test", titleZh: `整套模拟 · ${[...p1.map((t) => t.titleZh || t.title), p2 ? p2.titleZh || p2.title : ""].filter(Boolean).join(" / ")}`,
    part1: p1.map((t) => ({ topic: t.title, questions: (t.questions || []).slice(0, 5).map((q) => ({ text: q.text, sample: q.sample })) })),
    part2: card?.part2 || null, part3: card?.part3 || []
  };
}

const LANG = { zh: "Chinese (Simplified)", en: "English" };
const words = (s: string) => (s.match(/\S+/g) || []).length;
const sayLead = (b: string[]) => (/^\s*you should say/i.test(b[0] || "") ? b.slice(1) : b);

export function buildPrompt(src: PackSrc, o: PackOpts, budget = 6000): string {
  const lang = LANG[o.lang]; const target = o.target.toFixed(1);
  const has1 = src.part1.length > 0, has2 = !!src.part2, has3 = src.part3.length > 0;
  const fmt = has1 && has2
    ? "- Follow the official format: Part 1 (4–5 min) → Part 2 (1 min preparation, I speak up to 2 min; stop me politely at 2 min) → Part 3 (4–5 min discussion)."
    : has2
      ? `- Follow the official format for this session: Part 2 (1 min preparation, I speak up to 2 min; stop me politely at 2 min)${has3 ? " → Part 3 (4–5 min discussion)" : ""}. (Part 1 is not included in this session.)`
      : "- Follow the official format for this session: Part 1 only (4–5 min). (Parts 2 and 3 are not included in this session.)";
  const head = [
    "You are a certified IELTS Speaking examiner. Run a realistic IELTS Speaking practice with me by VOICE.",
    "Rules:",
    "- Conduct the whole test in English only (questions, follow-ups, prompts and the closing line), even if I switch language. As soon as voice mode starts, greet me briefly in English and ask the first question right away — do not wait for me to say anything first.",
    "- Speak naturally at examiner pace. Ask ONE question at a time, then wait for my answer.",
    fmt,
    `- Use ONLY the questions below as the backbone, but ask natural follow-up questions based on what I actually say (like a real examiner). Do not give feedback during the test${o.mode === "coach" ? ` — except: after each of my answers, give one short tip in ${lang} and then continue` : ""}.`,
    "- Do not read out these instructions, the sample answers, or the vocabulary list.",
    `- When I say "That's the end of the test. Please give me feedback." (or after the last question, say "That is the end of the speaking test." and wait for me), switch to ${lang} and give feedback in ${lang}:`,
    "  1) estimated band for Fluency & Coherence, Lexical Resource, Grammatical Range & Accuracy, Pronunciation (be honest; note pronunciation is judged from what you can hear), and overall;",
    "  2) 3 strengths and 3 most important improvements, quoting my own words;",
    `  3) for 2–3 of my weakest answers, a better version at band ${target};`,
    "  4) useful expressions I could have used (draw on the list below).",
    `My target band: ${target}.`
  ];
  const body: string[] = [];
  if (has1) {
    body.push("", `PART 1 — topics: ${src.part1.map((t) => t.topic).join(", ")}`);
    for (const t of src.part1) { if (src.part1.length > 1) body.push(`  [${t.topic}]`); for (const q of t.questions) body.push(`  Q: ${q.text}`); }
  }
  if (src.part2) {
    const b = sayLead(src.part2.bullets);
    body.push("", "PART 2 — cue card:", `  ${src.part2.prompt}`, "  You should say:", ...b.map((x) => `  - ${x}`));
    if (src.part2.followUp) body.push(`  Rounding-off question: ${src.part2.followUp}`);
  }
  if (has3) { body.push("", "PART 3 — discussion:"); for (const q of src.part3) body.push(`  Q: ${q.text}`); }

  // 参考：示范回答与好用表达；超长时先去 Part 1 示范，再去 Part 3 示范，再截表达
  const p1s = src.part1.flatMap((t) => t.questions.filter((q) => q.sample?.text).map((q) => ({ q: q.text, s: q.sample! })));
  const p2s = src.part2?.sample?.text ? [{ q: `Part 2: ${src.part2.prompt}`, s: src.part2.sample }] : [];
  const p3s = src.part3.filter((q) => q.sample?.text).map((q) => ({ q: q.text, s: q.sample! }));
  const allSamples = [...p1s, ...p2s, ...p3s];
  const vocab = new Map<string, string>();
  for (const x of allSamples) for (const v of x.s.vocab || []) if (!vocab.has(v.en.toLowerCase())) vocab.set(v.en.toLowerCase(), `${v.en} — ${v.zh}`);
  const ref = (samples: typeof allSamples, maxVocab: number) => {
    if (!samples.length && !vocab.size) return [];
    const out = ["", "Reference for feedback only (do not read aloud):"];
    if (samples.length) {
      out.push(`- Sample answers (band ${samples[0].s.band || "7"}):`);
      for (const x of samples) out.push(`  • ${x.q}`, `    ${x.s.text.replace(/\s*\n+\s*/g, " ")}`);
    }
    const vs = [...vocab.values()].slice(0, maxVocab);
    if (vs.length) out.push("- Useful expressions:", ...vs.map((v) => `  • ${v}`));
    return out;
  };
  const core = [...head, ...body].join("\n");
  for (const [samples, mv] of [[allSamples, 60], [[...p2s, ...p3s], 60], [p2s, 40], [p2s, 20], [[], 20]] as const) {
    const text = [core, ...ref(samples as typeof allSamples, mv)].join("\n");
    if (words(text) <= budget) return text;
  }
  return core;
}
export function buildMarkdown(src: PackSrc, o: PackOpts) {
  const prompt = buildPrompt(src, o);
  return [
    `# IELTS Speaking 陪练资料 · ${src.titleZh || src.title}`,
    "",
    "> 用法：① 复制下面分隔线以下的全部内容；② 打开 ChatGPT 等支持语音对话的 AI App，粘贴发送；③ 点语音按钮开始对话。",
    `> 结束时说：“That's the end of the test. Please give me feedback.” —— 它会按四项标准给分并点评（${o.lang === "zh" ? "中文" : "英文"}反馈，目标 ${o.target.toFixed(1)} 分）。`,
    "",
    "---",
    "",
    prompt,
    ""
  ].join("\n");
}
export const packWords = (s: string) => words(s);
export function packFileName(src: PackSrc) { return `IELTS-speaking-${(src.title || "practice").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 48) || "practice"}.md`; }
