// 口语「ChatGPT 语音练习资料包」：把话题 / 题卡 / 整套模考 / 自选组合整理成一份 Markdown，
// 用户复制后粘贴到 ChatGPT（或其他支持语音对话的 AI App），开语音模式和“考官”练。软件本身不做语音对话。
// 题目、示范回答要点、好用表达都取自已装口语题包；给 AI 的部分全用英文，中文只出现在下载文件开头给用户看的用法说明里。
import { reactive } from "vue";
import type { RunQ, Sample, SSet, Topic } from "./speaking";
import { setQueue, spk } from "./speaking";

export interface PackQ { text: string; sample?: Sample | null }
/** cueless：只有 Part 3、没有题卡（应用内单练 Part 3 时） */
export interface PackCard { title: string; prompt: string; bullets: string[]; followUp?: string; sample?: Sample | null; part3: PackQ[]; cueless?: boolean }
export interface PackSrc {
  kind: "topic" | "card" | "mock" | "custom";
  title: string; titleZh?: string;
  part1: { topic: string; questions: PackQ[] }[];
  cards: PackCard[];
  /** 与应用内作答页同一套题：要求考官按列出的顺序逐题问完、不增删，题目全局编号 */
  strict?: boolean;
}
export interface PackOpts { mode: "exam" | "coach"; lang: "zh" | "en"; target: number }

/* ---------- 题目来源 → PackSrc ---------- */
function cardOf(t: Topic): PackCard | null {
  const c = t.cueCard; if (!c) return null;
  return { title: t.title, prompt: c.prompt, bullets: c.bullets || [], followUp: c.followUp, sample: c.sample, part3: (t.part3 || []).map((q) => ({ text: q.text, sample: q.sample })) };
}
const p1Of = (t: Topic, n = 99) => ({ topic: t.title, questions: (t.questions || []).slice(0, n).map((q) => ({ text: q.text, sample: q.sample })) });

export function fromTopic(t: Topic): PackSrc {
  if (t.part === 2) { const c = cardOf(t); return { kind: "card", title: t.title, titleZh: t.titleZh, part1: [], cards: c ? [c] : [] }; }
  return { kind: "topic", title: t.title, titleZh: t.titleZh, part1: [p1Of(t)], cards: [] };
}
/** 多选组合：Part 1 话题按勾选顺序在前，题卡（各带自己的 Part 3）在后；恰好 2–3 个 Part 1 + 1 张题卡时就是一整套模考 */
export function fromTopics(ts: Topic[]): PackSrc {
  const p1 = ts.filter((t) => t.part === 1), p2 = ts.filter((t) => t.part === 2);
  if (ts.length === 1) return fromTopic(ts[0]);
  const isMock = p1.length >= 1 && p2.length === 1;
  // 整套里 Part 1 每个话题取 3–4 题，保证 Part 1 在 4–5 分钟内；纯 Part 1 组合保留全部题目
  const per = isMock ? (p1.length >= 3 ? 3 : 4) : 99;
  const names = ts.map((t) => t.titleZh || t.title);
  return {
    kind: isMock ? "mock" : "custom",
    title: isMock ? "Full IELTS Speaking test" : "IELTS Speaking practice",
    titleZh: `${isMock ? "整套模考" : "自选组合"} · ${names.slice(0, 4).join(" / ")}${names.length > 4 ? ` 等 ${names.length} 个` : ""}`,
    part1: p1.map((t) => p1Of(t, per)), cards: p2.map(cardOf).filter((x): x is PackCard => !!x)
  };
}
/** 整套模考：随机 Part 1 两三个话题 + 一张 Part 2 题卡 + 它的 Part 3 */
export function randomMockTopics(): Topic[] {
  const pick = <T>(a: T[], n: number) => [...a].sort(() => Math.random() - 0.5).slice(0, n);
  const p1 = pick(spk.topics.filter((t) => t.part === 1), Math.random() < 0.5 ? 2 : 3);
  const p2 = pick(spk.topics.filter((t) => t.part === 2 && t.cueCard), 1);
  return [...p1, ...p2];
}
/** 老格式“入门模考”整套 */
export function fromSet(st: SSet): PackSrc {
  return {
    kind: "mock", title: "Full IELTS Speaking test", titleZh: `${st.packName} · 整套`,
    part1: st.part1.map((t) => ({ topic: t.topic, questions: t.questions.map((x) => ({ text: x })) })),
    cards: [{ title: st.part2.topicZh || st.part2.topic, prompt: st.part2.topic, bullets: st.part2.bullets, followUp: st.part2.followUp, part3: st.part3.flatMap((t) => t.questions.map((x) => ({ text: x }))) }]
  };
}

/** 应用内作答页的题目队列 → 资料包：题目、顺序与作答页完全一致（整套模考、老套题、随机一套、今天任务都走这里）。
 *  Part 1 按相邻同话题分组；Part 2 题卡后的无题卡 Part 2 题是收尾追问；Part 3 挂到前一张题卡下（没有题卡时单独成组）。 */
export function fromQueue(queue: RunQ[], titleZh: string): PackSrc {
  const part1: PackSrc["part1"] = []; const cards: PackCard[] = [];
  const en = (q: RunQ) => q.topicEn || (/[一-鿿]/.test(q.topic) ? "" : q.topic);
  for (const q of queue) {
    const one: PackQ = { text: q.text, sample: q.sample };
    if (q.part === 1) {
      const name = en(q) || `Topic ${part1.length + 1}`; const last = part1[part1.length - 1];
      if (last && last.topic === name) last.questions.push(one); else part1.push({ topic: name, questions: [one] });
    } else if (q.part === 2 && q.cue) {
      // 题卡自带的 followUp 作答页不单独问，这里也不列（题数要与作答页一致）；老套题的追问是队列里单独一题
      cards.push({ title: en(q) || q.cue.prompt, prompt: q.cue.prompt, bullets: q.cue.bullets || [], sample: q.sample, part3: [] });
    } else if (q.part === 2) {
      const c = cards[cards.length - 1];
      if (c && !c.followUp) c.followUp = q.text; else if (c) c.part3.push(one); else cards.push({ title: en(q), prompt: q.text, bullets: [], sample: q.sample, part3: [] });
    } else {
      let c = cards[cards.length - 1];
      if (!c) { c = { title: en(q), prompt: "", bullets: [], part3: [], cueless: true }; cards.push(c); }
      c.part3.push(one);
    }
  }
  const realCards = cards.filter((c) => !c.cueless).length;
  const kind: PackSrc["kind"] = part1.length && realCards ? "mock" : realCards === 1 && !part1.length ? "card" : part1.length === 1 && !cards.length ? "topic" : "custom";
  return { kind, title: kind === "mock" ? "Full IELTS Speaking test" : "IELTS Speaking practice", titleZh, part1, cards, strict: true };
}
const hasFollowUp = (c: PackCard) => !c.cueless && Boolean(one(c.followUp));
/** 作答页里的题数（Part 2 题卡算 1 题，收尾追问另算 1 题）：与资料包全局编号的题数一致 */
export function packQuestionCount(src: PackSrc) {
  return src.part1.reduce((n, t) => n + t.questions.length, 0) + src.cards.reduce((n, c) => n + (c.cueless ? 0 : 1) + (hasFollowUp(c) ? 1 : 0) + c.part3.length, 0);
}
/** 老格式套题按作答页同样的取题规则（setQueue）生成资料：今天任务、口语首页「入门模考」都用这一份 */
export function fromSetRun(st: SSet, part: 0 | 1 | 2 | 3 = 0) {
  return fromQueue(setQueue(st, part), `${st.packName} · ${part ? `Part ${part}` : "整套模考"}`);
}

/* ---------- 生成 Markdown ---------- */
const LANG = { zh: "Simplified Chinese", en: "English" };
const words = (s: string) => (s.match(/[A-Za-z0-9’'-]+|[一-鿿]/g) || []).length;
const one = (s?: string | null) => (s || "").replace(/\s*[\r\n]+\s*/g, " ").trim();
function sayLead(b: string[]) {
  const list = (b || []).map((x) => one(x));
  if (list.length && /^\s*you should say\b/i.test(list[0])) {
    const rest = list[0].replace(/^\s*you should say\s*:?\s*/i, "").trim();
    list.splice(0, 1, ...(rest ? [rest] : []));
  }
  return list.filter(Boolean);
}
const ABBR = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.K|U\.S)\.$/i;
function sentsOf(t: string) {
  const clean = one(t);
  const raw = clean.match(/[^.!?]+[.!?]+["”’)]*|[^.!?]+$/g) || [clean];
  const out: string[] = [];
  for (const part of raw) {
    const s = part.trim();
    if (!s) continue;
    const prev = out[out.length - 1];
    const compact = prev && ((/\d\.$/.test(prev) && /^\d/.test(s)) || (/\b[A-Za-z]\.$/.test(prev) && /^[A-Za-z]\./.test(s)));
    if (prev && (compact || ABBR.test(prev))) {
      out[out.length - 1] = compact || /^[,;:)\]]/.test(s) ? prev + s : `${prev} ${s}`;
    } else {
      out.push(s);
    }
  }
  return out.length ? out : [clean];
}
/** 示范回答只留要点（给考官当参考，不是让它背诵）：不超过 maxW 个词。
 *  多段的（Part 2）取每段首句，能覆盖题卡各个要点；单段的取前几句。 */
function excerpt(text: string, maxW: number) {
  const paras = text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  const sents = paras.length > 1 ? paras.map((x) => sentsOf(x)[0].trim()) : sentsOf(text);
  let out = ""; let n = 0;
  for (const s of sents) { const w = words(s); if (n && n + w > maxW) break; out += (out ? " " : "") + s.trim(); n += w; if (n >= maxW) break; }
  const ws = out.split(/\s+/);
  return ws.length > maxW + 8 ? ws.slice(0, maxW).join(" ") + " …" : out;
}

export const PACK_BUDGET = 1800;

export function buildPrompt(src: PackSrc, o: PackOpts, budget = PACK_BUDGET): string {
  const lang = LANG[o.lang]; const target = o.target.toFixed(1);
  const has1 = src.part1.length > 0, nCards = src.cards.filter((c) => !c.cueless).length, has3 = src.cards.some((c) => c.part3.length);
  const total = packQuestionCount(src);
  const n1 = src.part1.reduce((n, t) => n + t.questions.length, 0), n2 = nCards + src.cards.filter(hasFollowUp).length, n3 = src.cards.reduce((n, c) => n + c.part3.length, 0);
  const order = [has1 && "Part 1", nCards && "Part 2", has3 && "Part 3"].filter(Boolean).join(" → ");
  const L: string[] = [];
  L.push("# IELTS Speaking practice (voice)", "");
  L.push("You are my IELTS Speaking examiner. We are practising by voice. Follow these rules strictly.", "");
  L.push("## Rules");
  const rules = [
    "Speak English only during the test, even if I switch language. Start right away: greet me in one short sentence, then ask the first question. Do not wait for me to speak first.",
    "Ask ONE question at a time. Then stop talking and wait until I have completely finished. Do not interrupt me.",
    nCards > 1 || (nCards && has1)
      ? `Keep the real exam order and pace: ${order}, in the order listed under "Questions" below. Part 1 takes about 4–5 minutes, Part 3 about 4–5 minutes.`
      : `This session covers ${order} only. Keep the real exam pace${has1 ? " (Part 1 takes about 4–5 minutes)" : ""}.`,
    nCards ? `Part 2: read me the cue card, then say "You have one minute to prepare." Stay silent for one minute (if I say "I'm ready", start early). Then let me talk for up to 2 minutes. At 2 minutes, stop me politely: "Thank you. That's the end of the time."${nCards > 1 ? " Do the same for every cue card." : ""}` : "",
    src.strict
      ? `This is a fixed set of exactly ${total} numbered questions (${[n1 && `Part 1: ${n1}`, n2 && `Part 2: ${n2} including the cue card${n2 > nCards ? " and the rounding-off question" : ""}`, n3 && `Part 3: ${n3}`].filter(Boolean).join("; ")}). Ask ALL of them, in exactly the numbered order (1 → ${total}). Do not skip, reorder, merge or replace any question, and do not add new main questions. You may add at most one very short follow-up after an answer if it sounds natural.`
      : "Use the questions below as the backbone, but ask short, natural follow-up questions based on what I actually say, like a real examiner. Keep your own turns short.",
    src.strict && src.kind === "mock"
      ? `Timing, like the real test: Part 1 about 4–5 minutes in total; Part 2 one minute to prepare, then up to 2 minutes of talking${n2 > nCards ? ", then the rounding-off question" : ""}; Part 3 about 4–5 minutes. The whole test takes about 11–14 minutes. Announce each part briefly ("Now we move on to Part 2.").`
      : "",
    o.mode === "coach"
      ? `Coach mode: after each of my answers, give ONE short tip in ${lang} (at most two sentences: one thing to fix, with a better phrase), then go on to the next question in English.`
      : "Do not give feedback, praise or corrections during the test. Neutral replies only (\"Thank you.\", \"OK.\").",
    "Never read aloud the section \"Examiner notes\" (model answer points, useful expressions). It is only for your feedback.",
    src.strict
      ? `After question ${total}, say "That is the end of the speaking test." and then give me the feedback below right away (in the format under "Feedback"). If I stop early and say "That's the end of the test. Please give me feedback.", give it then.`
      : "When all questions are done, say \"That is the end of the speaking test.\" and wait."
  ].filter(Boolean);
  rules.forEach((r, i) => L.push(`${i + 1}. ${r}`));

  L.push("", "## Questions");
  // strict：全局编号 1…N（与作答页“第 n 题”一致）；否则每组从 1 开始
  let no = 0; const num = (i: number) => (src.strict ? ++no : i + 1);
  if (has1) for (const t of src.part1) {
    L.push("", `### Part 1 — ${one(t.topic)}`);
    t.questions.forEach((q, i) => L.push(`${num(i)}. ${one(q.text)}`));
  }
  src.cards.forEach((c, k) => {
    if (c.cueless) {
      const title = one(c.title);
      L.push("", `### Part 3 — Discussion${title ? ` (${title})` : ""}`);
      c.part3.forEach((q, i) => L.push(`${num(i)}. ${one(q.text)}`));
      return;
    }
    const items = sayLead(c.bullets);
    const last = items.length && /^\s*and\s/i.test(items[items.length - 1]) ? items.pop()! : "";
    const prompt = one(c.prompt);
    L.push("", `### Part 2 — Cue card${nCards > 1 ? ` ${k + 1}` : ""}`, src.strict ? `${num(0)}. **${prompt}**` : `**${prompt}**`);
    if (items.length || last) {
      L.push("", "You should say:", ...items.map((x) => `- ${x}`));
      if (last) L.push(last);
    }
    const fu = one(c.followUp);
    if (fu) L.push("", src.strict ? `${num(0)}. Rounding-off question (ask right after my 2-minute talk): ${fu}` : `Rounding-off question: ${fu}`);
    if (c.part3.length) {
      L.push("", `### Part 3 — Discussion${nCards > 1 ? ` (linked to cue card ${k + 1})` : ""}`);
      c.part3.forEach((q, i) => L.push(`${num(i)}. ${one(q.text)}`));
    }
  });
  const core = L;

  // 反馈格式（放最后，ChatGPT 结束时最容易照着做）
  const fb = [
    "", src.strict ? `## Feedback (right after question ${total}, or when I say "That's the end of the test. Please give me feedback.")` : "## Feedback (only when I say \"That's the end of the test. Please give me feedback.\")",
    `Switch to ${lang} for the feedback${o.lang === "zh" ? ", but keep all English examples in English" : ""}. My target band is ${target}.`,
    // 打分交给应用：用户把整段对话复制回应用，由应用的 AI 按四项标准打分（lib/speaktranscript.ts）；ChatGPT 打不打分都可以
    "Band scores are optional: I will copy this whole conversation back into my IELTS app, which grades my answers itself. Focus on useful feedback; if you skip scores, skip item 5 too.",
    "1. (Optional) Band scores for Fluency & Coherence, Lexical Resource, Grammatical Range & Accuracy, and Pronunciation (judge only from what you heard), plus overall. One short reason for each.",
    "2. Three strengths and three most important improvements. Quote my exact words for each.",
    `3. Take my 2–3 weakest answers and rewrite each at band ${target}: show my version, then the better version.`,
    "4. 5–8 expressions I could have used: my phrase → a better phrase (use the Examiner notes above where they fit).",
    "Be honest and specific. Do not inflate the scores.",
    // 固定可解析的分数行：用户把反馈贴回应用时据此自动填分（见 lib/speakback.ts）；模板里不写具体数字，免得整段对话贴回时被误认成分数
    "5. Only if you gave band scores: end the feedback with ONE final line in exactly this format, with real band numbers such as 6.0 or 5.5 (keep it in English even if the feedback is in another language):",
    "`SCORES: FC <band> | LR <band> | GRA <band> | P <band> | Overall <band>`"
  ];

  // 考官参考：示范要点与好用表达；超长时依次去掉 Part 1 → Part 3 示范，再缩短表达
  type Note = { label: string; s: Sample; maxW: number };
  const p1n: Note[] = src.part1.flatMap((t) => t.questions.filter((q) => one(q.sample?.text)).map((q) => ({ label: `${one(t.topic)}: ${one(q.text)}`, s: q.sample!, maxW: 32 })));
  const p2n: Note[] = src.cards.filter((c) => one(c.sample?.text)).map((c) => ({ label: `Part 2: ${one(c.prompt)}`, s: c.sample!, maxW: 75 }));
  const p3n: Note[] = src.cards.flatMap((c) => c.part3.filter((q) => one(q.sample?.text)).map((q) => ({ label: `Part 3: ${one(q.text)}`, s: q.sample!, maxW: 40 })));
  const vocabOf = (ns: Note[]) => {
    const m = new Map<string, string>();
    for (const n of ns) for (const v of n.s.vocab || []) {
      const en = one(v.en);
      if (en && !m.has(en.toLowerCase())) m.set(en.toLowerCase(), en);
    }
    return [...m.values()];
  };
  const notes = (ns: Note[], maxVocab: number) => {
    const vs = vocabOf(ns.length ? ns : [...p1n, ...p2n, ...p3n]).slice(0, maxVocab);
    if (!ns.length && !vs.length) return [] as string[];
    const out = ["", "## Examiner notes — DO NOT read aloud", "For your follow-up questions and feedback only."];
    if (ns.length) {
      out.push("", `### Model answer points (band ${one(ns[0].s.band) || "7"})`);
      for (const n of ns) out.push(`- *${n.label}* — ${excerpt(n.s.text, n.maxW)}`);
    }
    if (vs.length) out.push("", "### Useful expressions", vs.join(" · "));
    return out;
  };
  const tries: [Note[], number][] = [[[...p1n, ...p2n, ...p3n], 40], [[...p2n, ...p3n], 40], [[...p2n, ...p3n], 24], [p2n, 24], [p2n, 12], [[], 12]];
  for (const [ns, mv] of tries) {
    const text = [...core, ...notes(ns, mv), ...fb].join("\n");
    if (words(text) <= budget) return text + "\n";
  }
  return [...core, ...fb].join("\n") + "\n";
}

/** 下载的 .md：开头一段给用户看的中文用法说明，下面是原样给 AI 的内容 */
export function buildMarkdown(src: PackSrc, o: PackOpts) {
  const commentTitle = one(src.titleZh || src.title).replace(/-->/g, "—>");
  return [
    `<!-- 雅思训练 · 口语语音练习资料：${commentTitle} -->`,
    "> **用法**：① 把这份文件的全部内容复制（或直接把文件发给 ChatGPT）；② 在 ChatGPT App 里粘贴发送；③ 点语音按钮开始对话。",
    `> 结束时说：“That's the end of the test. Please give me feedback.”——它会点评（${o.lang === "zh" ? "中文" : "英文"}反馈，目标 ${o.target.toFixed(1)} 分），打不打分都可以。`,
    "> **练完把整段对话（考官问题和你的回答）全部复制，回到应用点「贴回对话，AI 打分」**，应用的 AI 会按雅思口语四项标准打分，记进口语记录。",
    "",
    buildPrompt(src, o)
  ].join("\n");
}
export const packWords = (s: string) => words(s);
export function packFileName(src: PackSrc) {
  const base = src.kind === "mock" ? "full-test" : src.kind === "custom" ? "custom" : (src.title || "practice");
  return `IELTS-speaking-${base.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 48) || "practice"}.md`;
}

/* ---------- 选项（记住上次选择）与复制 / 下载 ---------- */
const PREF = "trainer.speakpack.v1";
function readPref(): Partial<PackOpts> & { targetManual?: boolean } { try { return JSON.parse(localStorage.getItem(PREF) || "{}"); } catch { return {}; } }
const saved = readPref();
export const packOpts = reactive<PackOpts & { targetFrom: "saved" | "plan" | "default" }>({
  mode: saved.mode === "coach" ? "coach" : "exam", lang: saved.lang === "en" ? "en" : "zh",
  target: saved.targetManual && saved.target ? Number(saved.target) : 6.5, targetFrom: saved.targetManual && saved.target ? "saved" : "default"
});
/** 没手动选过目标分时，取学习计划里的口语目标（没有就总分目标） */
export function applyPlanTarget(p: { targetBand?: { speaking?: number | null; overall?: number | null } } | null | undefined) {
  if (packOpts.targetFrom === "saved") return;
  const t = p?.targetBand?.speaking ?? p?.targetBand?.overall;
  if (t) { packOpts.target = Number(t); packOpts.targetFrom = "plan"; }
}
export function setPackOpt<K extends keyof PackOpts>(k: K, v: PackOpts[K]) {
  packOpts[k] = v as never;
  if (k === "target") packOpts.targetFrom = "saved";
  try { localStorage.setItem(PREF, JSON.stringify({ mode: packOpts.mode, lang: packOpts.lang, target: packOpts.target, targetManual: packOpts.targetFrom === "saved" })); } catch { /* 存不了就只在本次有效 */ }
}
const opts = (): PackOpts => ({ mode: packOpts.mode, lang: packOpts.lang, target: packOpts.target });

export async function writeClipboard(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand("copy"); } catch { ok = false; } ta.remove(); return ok;
  }
}
/** 最近一次复制 / 下载的结果：页面上的“已复制”反馈条和“预览全文”都读这里 */
export const lastPack = reactive({ at: 0, ok: false, action: "" as "" | "copy" | "download", title: "", text: "", words: 0, src: null as PackSrc | null, ctx: null as PackCtx | null });
/** 复制 / 下载时顺带记下这份资料对应哪些题（贴回 ChatGPT 反馈时据此记练过、归到话题历史、完成今天任务） */
export interface PackCtx { keys?: string[]; topicId?: string; topicIds?: string[]; taskId?: string; taskKeys?: string[] }
export async function copyPack(src: PackSrc, ctx?: PackCtx) {
  const text = buildPrompt(src, opts());
  const ok = await writeClipboard(text);
  Object.assign(lastPack, { at: Date.now(), ok, action: "copy", title: src.titleZh || src.title, text, words: words(text), src, ctx: ctx || null });
  return ok;
}
/** 资料里出现的题目文字 → 候选题里对应的 key（候选来自资料取题的那些话题 / 套题，按文字对上才算） */
export function packKeys(src: PackSrc, cands: { key: string; text: string }[]) {
  const n = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase();
  const texts = new Set<string>();
  for (const t of src.part1) for (const q of t.questions) texts.add(n(q.text));
  for (const c of src.cards) { if (c.prompt) texts.add(n(c.prompt)); if (c.followUp) texts.add(n(c.followUp)); for (const q of c.part3) texts.add(n(q.text)); }
  return [...new Set(cands.filter((q) => texts.has(n(q.text))).map((q) => q.key))];
}
export function downloadPack(src: PackSrc, ctx?: PackCtx) {
  const md = buildMarkdown(src, opts());
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = packFileName(src); document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  const text = buildPrompt(src, opts());
  Object.assign(lastPack, { at: Date.now(), ok: true, action: "download", title: src.titleZh || src.title, text, words: words(text), src, ctx: ctx || null });
}
