// 口语「贴回练习记录 → AI 打分」：用户把在 ChatGPT 里练的整段问答记录贴回来，由应用自己的 AI 按雅思口语四项标准打分。
// 1) organize：把粘贴的整段对话整理成「问题 / 我的回答」对。认 ChatGPT 网页和 App 复制出来的常见格式
//    （You said: / ChatGPT said:、你说：/ ChatGPT 说：、User: / Assistant:、Examiner: / Me:、Q1: / A1: 等），
//    跳过贴进去的练习资料本身和「请给我反馈」之类的话；考官轮次里只取最后一个问题，ChatGPT 的点评和分数都不要。
//    认不出格式就整段原样交给 AI（recognized = false）。
// 2) gradeRequest：组成 /ai/grade/speaking 的请求（question ≤ 12,000 字、transcript ≤ 24,000 字，主进程的上限）。
// 3) fromGrade：把 AI 返回的评分整理成四项分 + 总分 + 中文反馈。该通道只看转写、发音固定为空，
//    这里按另外三项推断一个发音分（明确标「按文本推断，仅供参考」），总分按雅思规则由四项算。
import type { Grade } from "./ai";
import { cleanLimits } from "./aiLimits";
import { overallOf, type Crit } from "./speakback";

export interface QA { q: string; a: string }
export interface Organized {
  pairs: QA[];
  /** 认出的格式名（界面上提示用） */
  format: string;
  recognized: boolean;
  /** 跳过的 ChatGPT 点评 / 资料轮次数 */
  skipped: number;
}
type Role = "me" | "examiner";
interface Turn { role: Role; text: string }

// 行首的说话人标签。允许 Markdown 标题、加粗、全角冒号；只有标题或整行就是标签时才允许不带冒号。
const ME = String.raw`you\s+said|you|user|me|candidate|student|human|i|我说|你说|您说|我|考生|学生|用户|回答|我的回答|my\s+answer|answer|a\d{0,2}`;
const EX = String.raw`chatgpt\s+said|chatgpt\s*说|chatgpt|gpt|assistant|ai|examiner|interviewer|teacher|考官|老师|助手|question|q\d{0,2}|问题\s*\d{0,2}|question\s*\d{1,2}`;
const LABEL_RE = new RegExp(String.raw`^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:(${ME})|(${EX}))(?![A-Za-z])\s*(?:\d{1,2})?\s*(?:\*\*|__)?\s*([:：])?\s*(?:\*\*|__)?\s*(.*)$`, "i");

function label(line: string): { role: Role; rest: string; name: string } | null {
  const m = LABEL_RE.exec(line);
  if (!m) return null;
  const name = (m[1] || m[2] || "").trim();
  const colon = !!m[3]; const rest = m[4] || "";
  const heading = /^\s*#{1,6}\s/.test(line);
  // 不带冒号只认「## User」这种标题或整行只有「You said」「ChatGPT said」
  if (!colon && !(heading && !rest.trim()) && !(/said|说$/i.test(name) && !rest.trim())) return null;
  // 单字母 / 短词（I、A、Q、AI、me）必须紧跟冒号，避免把正文句子「I think…」当成标签
  if (/^(?:i|me|ai|a|q|answer|question|you)$/i.test(name) && !colon) return null;
  if (/^i$/i.test(name)) return null; // 「I: …」太罕见，误认风险大
  return { role: m[1] ? "me" : "examiner", rest, name: name.toLowerCase() };
}

function turnsOf(text: string): { turns: Turn[]; names: Set<string> } {
  const turns: Turn[] = []; const names = new Set<string>();
  let cur: Turn | null = null;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const l = label(raw);
    if (l) {
      names.add(l.name.replace(/\d+$/, "").replace(/\s+/g, " "));
      if (cur && cur.role === l.role && !cur.text.trim()) { cur.text = l.rest; continue; }
      cur = { role: l.role, text: l.rest }; turns.push(cur); continue;
    }
    if (cur) cur.text += (cur.text ? "\n" : "") + raw;
  }
  for (const t of turns) t.text = t.text.trim();
  return { turns: turns.filter((t) => t.text), names };
}

const words = (s: string) => (s.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || []).length;
/** 用户贴进 ChatGPT 的练习资料本身（不是回答） */
const isPack = (t: string) => /##\s*Questions|SCORES:\s*FC|Examiner notes|You should say:[\s\S]*##|act as (?:an? )?(?:IELTS )?(?:speaking )?examiner/i.test(t) && (words(t) > 80 || /SCORES:\s*FC\s*</i.test(t));
/** 结束语 / 要反馈 / 开场确认 */
const isMeta = (t: string) => {
  const s = t.trim();
  if (/that'?s the end of the test|give me (?:the |some )?feedback|please (?:grade|score|evaluate)|请(?:给我)?(?:反馈|打分|评分|点评)|结束(?:了|测试)/i.test(s) && words(s) <= 25) return true;
  return words(s) <= 4 && /^(?:ok(?:ay)?|yes|yeah|sure|ready|i'?m ready|let'?s (?:start|begin|go)|go ahead|start|hi|hello|hey|你好|好的?|可以|开始吧?|准备好了)[.!。！]*$/i.test(s);
};
/** 考官轮次是不是在给反馈 / 打分（这类轮次里的问题不算考题） */
const isFeedback = (t: string) => /\bband\b|SCORES:|fluency\s*(?:&|and)\s*coherence|lexical resource|grammatical range|评分|总分|分数/i.test(t) && (words(t) > 60 || /SCORES:/i.test(t));

/** 考官一轮话里真正问的那句：最后一个问句；Part 2 题卡取 Describe… 开头那段；都没有就取最后一行 */
export function questionOf(turn: string): string {
  const t = turn.replace(/\*\*|__|`/g, "").trim();
  const lines = t.split("\n").map((x) => x.trim()).filter(Boolean);
  const cue = lines.findIndex((x) => /^(?:\d+\.\s*)?(?:describe|talk about|tell me about)\b/i.test(x));
  if (cue >= 0) {
    const card = lines.slice(cue).filter((x) => !/^(?:you (?:will )?(?:have|get) (?:one|1|two|2|a) minutes?|you can make (?:some )?notes|please start|okay\b|alright\b)/i.test(x));
    return card.join(" ").replace(/\s+/g, " ").slice(0, 400);
  }
  const sentences = t.replace(/\n+/g, " ").match(/[^.?!。？！]*[?？]/g);
  if (sentences?.length) return sentences[sentences.length - 1].replace(/^[\s"'“”)\]]+/, "").replace(/^(?:question\s*\d*|next(?:\s+question)?|q\d*|问题\s*\d*)\s*[:：]\s*/i, "").trim().slice(0, 300);
  return (lines[lines.length - 1] || "").slice(0, 300);
}

export function organize(text: string): Organized {
  const src = String(text || "");
  const { turns, names } = turnsOf(src);
  const hasMe = turns.some((t) => t.role === "me"), hasEx = turns.some((t) => t.role === "examiner");
  if (!hasMe || !hasEx) return { pairs: [], format: "", recognized: false, skipped: 0 };
  const pairs: QA[] = []; let q = ""; let skipped = 0; let ended = false;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (t.role === "examiner") {
      if (isFeedback(t.text)) { skipped++; q = ""; continue; }
      q = questionOf(t.text); continue;
    }
    if (ended || isPack(t.text)) { skipped++; continue; }
    // 第一个考题之前的短句（打招呼、「我们开始吧」）不是回答
    if (!q && !pairs.length && words(t.text) < 8 && t.text.length < 40) { skipped++; continue; }
    if (isMeta(t.text)) { if (/end of the test|feedback|反馈|打分|评分|结束/i.test(t.text)) ended = true; skipped++; continue; }
    // 同一个问题下连着几段回答（语音被切成几条）合并
    const last = pairs[pairs.length - 1];
    if (last && last.q === q && i > 0 && turns[i - 1].role === "me") { last.a += " " + t.text; continue; }
    pairs.push({ q: q || "(question not captured)", a: t.text });
  }
  const fmt = names.has("you said") || names.has("chatgpt said") ? "ChatGPT 网页 / App 复制格式"
    : names.has("你说") || names.has("您说") || names.has("chatgpt 说") || names.has("chatgpt说") ? "ChatGPT 中文界面复制格式"
      : [...names].some((n) => /^(?:q|a|question|answer|问题|回答|my answer|我的回答)/.test(n)) ? "问答编号格式"
        : "对话格式";
  return { pairs: pairs.filter((p) => words(p.a) >= 1 || p.a.trim().length > 1), format: fmt, recognized: pairs.length > 0, skipped };
}

/* ---------- 请求 ---------- */
export const Q_MAX = 12000, T_MAX = 24000;
export function gradeRequest(o: Organized, raw: string, title = ""): { question: string; transcript: string; truncated: boolean } {
  if (!o.recognized) {
    const t = String(raw || "").trim();
    return {
      question: `IELTS Speaking practice${title ? ` (${title})` : ""}: a full conversation copied from a ChatGPT voice session. The examiner's questions and comments are mixed in; only the candidate's own answers are to be assessed.`.slice(0, Q_MAX),
      transcript: t.slice(0, T_MAX), truncated: t.length > T_MAX
    };
  }
  const qs = o.pairs.map((p, i) => `Q${i + 1}: ${p.q}`);
  let question = `IELTS Speaking practice${title ? ` (${title})` : ""}, ${o.pairs.length} question${o.pairs.length > 1 ? "s" : ""}. Each [Qn] block in the transcript is the candidate's answer to Qn.\n${qs.join("\n")}`;
  if (question.length > Q_MAX) question = question.slice(0, Q_MAX - 1) + "…";
  // 超长时按比例截每段回答（整套 10 题一般只有几千字，远不到上限）
  const block = (i: number, a: string) => `[Q${i + 1}] ${a}`;
  let transcript = o.pairs.map((p, i) => block(i, p.a)).join("\n\n");
  let truncated = false;
  if (transcript.length > T_MAX) {
    truncated = true;
    const per = Math.floor((T_MAX - o.pairs.length * 12) / o.pairs.length);
    transcript = o.pairs.map((p, i) => block(i, p.a.length > per ? p.a.slice(0, per - 1) + "…" : p.a)).join("\n\n").slice(0, T_MAX);
  }
  return { question, transcript, truncated };
}

/* ---------- 结果 ---------- */
export interface Example { quote: string; better: string; why: string }
export interface AiResult {
  scores: Record<Crit, number | null>;
  overall: number | null;
  /** 发音是按另外三项推断的（通道只看文字） */
  pInferred: boolean;
  strengths: string[];
  problems: string[];
  examples: Example[];
  rewrite: string;
  /** full：旧通道的整篇改写；examples：整段记录模式的 2–3 句改写示范 */
  rewriteKind: "full" | "examples";
  limitations: string[];
}
const half = (n: number) => Math.round(n * 2 + 1e-9) / 2;
const ZH: Record<Crit, string> = { fc: "流利与连贯", lr: "词汇", gra: "语法", p: "发音" };
const okBand = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 9 ? half(x) : null);

export function fromGrade(g: Grade, transcript: string): AiResult {
  const s = g?.scores || {};
  const fc = okBand(s.fluencyAndCoherence), lr = okBand(s.lexicalResource), gra = okBand(s.grammaticalRangeAndAccuracy);
  // 新外壳（mode = transcript）：发音由 AI 按文本推断；旧外壳只评三项、发音为空，这里按三项平均补一个，同样标「按文本推断」
  const transcriptMode = g?.mode === "transcript";
  let p = okBand(s.pronunciation); let pInferred = transcriptMode ? !!g.pronunciationInferred : false;
  const three = [fc, lr, gra].filter((x): x is number => x != null);
  if (p == null && three.length) { p = half(three.reduce((a, b) => a + b, 0) / three.length); pInferred = true; }
  const scores: Record<Crit, number | null> = { fc, lr, gra, p };
  // 相对强项：三项里分最高的（并列都列）；三项一样就说均衡
  const rated = (["fc", "lr", "gra"] as Crit[]).filter((c) => scores[c] != null);
  const top = Math.max(...rated.map((c) => scores[c]!));
  const best = rated.filter((c) => scores[c] === top);
  const aiStrengths = Array.isArray(g?.strengths) ? g.strengths.filter((x) => typeof x === "string" && x.trim()).slice(0, 3) : [];
  const strengths = aiStrengths.length ? aiStrengths : !rated.length ? [] : best.length === rated.length
    ? [`三项水平均衡（都在 ${top.toFixed(1)} 左右），没有明显短板。`]
    : [`相对强项：${best.map((c) => `${ZH[c]}（${scores[c]!.toFixed(1)}）`).join("、")}，可以保持现在的做法。`];
  const cfb = g?.criterionFeedback || {};
  for (const k of ["fluencyAndCoherence", "lexicalResource", "grammaticalRangeAndAccuracy"]) { const c = (cfb as any)[k]?.comment; if (typeof c === "string" && c.trim() && strengths.length < 3) strengths.push(c.trim()); }
  const examples: Example[] = [];
  for (const a of Array.isArray(g?.annotations) ? g.annotations : []) {
    if (examples.length >= 3) break;
    const quote = Number.isSafeInteger(a?.start) && Number.isSafeInteger(a?.end) ? transcript.slice(a.start, a.end) : "";
    if (!quote || !a.suggestion) continue;
    examples.push({ quote, better: String(a.suggestion), why: String(a.comment || "") });
  }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
  const limitations = [...new Set([...cleanLimits(g?.limitations).filter((x) => !/总分按可评的三项暂估/.test(x)),
    ...(pInferred && !transcriptMode ? ["转写文本无法判断发音，发音分按其余三项推断，仅供参考；总分按雅思规则由四项算出。"] : [])])];
  return {
    scores, overall: overallOf(scores), pInferred, strengths,
    problems: list(g?.improvementChecklist).slice(0, 5), examples, rewrite: typeof g?.rewrite === "string" ? g.rewrite : "", limitations,
    rewriteKind: transcriptMode ? "examples" : "full"
  };
}

/** 存进记录里的反馈全文（中文，可读） */
export function feedbackText(r: AiResult, o: Organized): string {
  const f = (x: number | null) => (x == null ? "—" : x.toFixed(1));
  const L = [
    `AI 打分（应用内 AI，按对话记录）：FC ${f(r.scores.fc)} | LR ${f(r.scores.lr)} | GRA ${f(r.scores.gra)} | P ${f(r.scores.p)}${r.pInferred ? "（按文本推断）" : ""} | 总分 ${f(r.overall)}`,
    o.recognized ? `评了 ${o.pairs.length} 段回答（${o.format}）。` : "没认出问答格式，整段交给 AI 评。"
  ];
  if (r.strengths.length) L.push("", "【优点】", ...r.strengths.map((x) => `- ${x}`));
  if (r.problems.length) L.push("", "【主要问题】", ...r.problems.map((x, i) => `${i + 1}. ${x}`));
  if (r.examples.length) L.push("", "【改写示范】", ...r.examples.flatMap((e) => [`- 原句：${e.quote}`, `  改为：${e.better}`, ...(e.why ? [`  原因：${e.why}`] : [])]));
  if (r.rewrite) L.push("", r.rewriteKind === "examples" ? "【更多改写示范】" : "【整段改写】", r.rewrite);
  if (r.limitations.length) L.push("", "【说明】", ...r.limitations.map((x) => `- ${x}`));
  return L.join("\n");
}
