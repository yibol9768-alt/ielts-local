// 口语「贴回 ChatGPT 的反馈」：用户在 ChatGPT 语音练完后，把它给的反馈全文贴回应用。
// 1) parseFeedback：从全文里认出四项分（FC / LR / GRA / P）和总分。优先认资料包要求的固定行
//    「SCORES: FC 6.0 | LR 6.0 | GRA 5.5 | P 6.0 | Overall 6.0」；旧资料没有这一行，就从中英文自然语言里尽量认。
//    分数必须是 0–9 之间、0.5 的整数倍；9.5、3.2、区间「6–6.5」都不收，留空并说明原因，让用户自己填。
// 2) saveChatGptFeedback：存进本机口语记录 speaking-history（与应用内 AI 评分同一个列表，source 区分），
//    并把这次练到的题记为练过（speaking-practiced）。主进程的分数走势、诊断估分、今天任务完成状态都直接读这两项，
//    所以不用改主进程：band = 总分，grade = { overallBand, scores: 四项（主进程认的键名） }。
import { IS_WEB } from "../web/session";
import { ApiError, api } from "./api";
import { kvGet, kvSet } from "./kv";
import { applySpeakingRecord, markPracticedMany, type Practice } from "./speaking";
import {
  assertSpeakingContext,
  buildSpeakingGuardBody,
  buildSpeakingGuardQuery,
  captureSpeakingContext,
  enqueueSpeakingKvWrite,
  isSpeakingContextCurrent,
  isSpeakingOwnershipError,
  type DesktopKvMeta
} from "./speakingSession";

export type Crit = "fc" | "lr" | "gra" | "p";
export const CRITS: Crit[] = ["fc", "lr", "gra", "p"];
/** 与应用内 AI 评分、主进程 coach/analysis.js 的 DIMENSIONS 同名 */
export const CRIT_KEY: Record<Crit, string> = { fc: "fluencyAndCoherence", lr: "lexicalResource", gra: "grammaticalRangeAndAccuracy", p: "pronunciation" };
export const CRIT_ZH: Record<Crit, string> = { fc: "流利与连贯", lr: "词汇", gra: "语法", p: "发音" };
export const CRIT_EN: Record<Crit, string> = { fc: "FC", lr: "LR", gra: "GRA", p: "P" };

export type Field = Crit | "overall";
export interface ParseIssue { field: Field; raw: string; why: "range" | "step" | "interval" }
export interface Parsed {
  scores: Record<Crit, number | null>;
  /** ChatGPT 给出的总分（没给就是 null；界面上再按四项算） */
  overall: number | null;
  /** 认到了 SCORES 固定行 */
  fromLine: boolean;
  /** 认到了但不合法的值（留空让用户填） */
  issues: ParseIssue[];
}

/** 合法的雅思分：0–9，0.5 的整数倍 */
export function checkBand(x: unknown): number | null {
  if (typeof x === "string" && !x.trim()) return null;
  const n = typeof x === "string" ? Number(x.trim()) : x;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 9) return null;
  return Math.abs(n * 2 - Math.round(n * 2)) < 1e-9 ? Math.round(n * 2) / 2 : null;
}
/** 雅思总分：四项平均，取到 0.5（.25 进到 .5，.75 进到下一个整数）；缺项返回 null */
export function overallOf(s: Record<Crit, number | null>): number | null {
  const v = CRITS.map((c) => s[c]);
  if (v.some((x) => x == null)) return null;
  const m = (v as number[]).reduce((a, b) => a + b, 0) / 4;
  return Math.round(m * 2 + 1e-9) / 2;
}

/** 全角数字、冒号、竖线、小数点 → 半角；去掉 Markdown 加粗 */
function norm(t: string) {
  return t.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ":").replace(/[｜]/g, "|").replace(/[．。](?=\d)/g, ".").replace(/\*\*|__/g, "");
}

const NUM = String.raw`(\d+(?:\.\d+)?)`;
const RANGE = String.raw`(?:\s*(?:-|–|—|~|～|to|至|到)\s*(\d+(?:\.\d+)?))?`;
// 自然语言里的标签（中英文常见写法）；P 单字母只在固定行里认，自然语言里太容易误认
const LABELS: Record<Field, string> = {
  fc: String.raw`fluency\s*(?:&|and|＆|\/)?\s*coherence|fluency|\bFC\b|流利(?:度|性)?\s*(?:与|和|及|&|\/)?\s*连贯(?:性)?|流利度|流畅度|流利`,
  lr: String.raw`lexical\s*resources?|vocabulary|\bLR\b|词汇(?:资源|丰富度|多样性|量)?`,
  gra: String.raw`grammatical\s*range\s*(?:&|and|＆|\/)?\s*accuracy|grammatical\s*range|grammar|\bGRA\b|语法(?:多样性|范围)?\s*(?:与|和|及|&|\/)?\s*(?:准确性|准确度)?|语法`,
  p: String.raw`pronunciation|发音`,
  overall: String.raw`overall(?:\s*band)?(?:\s*score)?|总分|总体(?:分数|得分|评分|分)?|综合(?:分数|得分|评分|分)?|整体(?:分数|得分|评分|分)?`
};
// 标签和分数之间允许的连接：冒号、括号缩写、「Band」「分」、表格竖线、破折号等，不许夹别的数字和换行
const GAP = String.raw`[^\d\n]{0,28}?`;

function take(field: Field, m: RegExpMatchArray | null, issues: ParseIssue[]): number | null | undefined {
  if (!m) return undefined;
  const a = m[1], b = m[2];
  if (b) { issues.push({ field, raw: `${a}–${b}`, why: "interval" }); return null; }
  const v = checkBand(a);
  if (v == null) issues.push({ field, raw: a, why: Number(a) > 9 || Number(a) < 0 ? "range" : "step" });
  return v;
}

export function parseFeedback(text: string): Parsed {
  const t = norm(String(text || ""));
  const scores: Record<Crit, number | null> = { fc: null, lr: null, gra: null, p: null };
  let overall: number | null = null; const issues: ParseIssue[] = [];
  const seen = new Set<Field>();

  // 1) 固定行：取最后一行 SCORES（ChatGPT 偶尔先复述格式再给真分）
  const lines = [...t.matchAll(/SCORES?\s*:\s*([^\n]+)/gi)];
  const line = lines.length ? lines[lines.length - 1][1] : "";
  if (line) {
    const short: Record<Field, string> = { fc: String.raw`\bFC\b|fluency`, lr: String.raw`\bLR\b|lexical`, gra: String.raw`\bGRA\b|grammar|grammatical`, p: String.raw`\bP\b|pronunciation`, overall: String.raw`overall|\bOA\b|总分` };
    for (const f of [...CRITS, "overall"] as Field[]) {
      const m = line.match(new RegExp(String.raw`(?:${short[f]})[^\d|]{0,12}?${NUM}${RANGE}`, "i"));
      const v = take(f, m, issues);
      if (v === undefined) continue;
      seen.add(f);
      if (f === "overall") overall = v; else scores[f] = v;
    }
  }
  const fromLine = seen.size > 0;

  // 2) 自然语言兜底：固定行里没认到的项，取全文第一次出现「标签 … 分数」
  for (const f of [...CRITS, "overall"] as Field[]) {
    if (seen.has(f)) continue;
    const re = new RegExp(String.raw`(?:${LABELS[f]})${GAP}(?:band\s*)?${NUM}${RANGE}`, "i");
    // 「词汇」「语法」后面紧跟的数字才算：避免「用了 3 个习语」这类句子（GAP 不含数字，取第一个合法匹配）
    let m: RegExpMatchArray | null = null; let rest = t;
    for (let k = 0; k < 6; k++) {
      const x = rest.match(re); if (!x || x.index == null) break;
      const after = rest.slice(x.index + x[0].length, x.index + x[0].length + 12);
      // 跳过「3 个」「5 words」这类明显是计数的；分数后面常见的是 / 分 . 空格 换行 |
      if (/^\s*(?:个|次|种|处|条|words?|times|idioms?|mistakes?|errors?|%)/i.test(after)) { rest = rest.slice(x.index + x[0].length); continue; }
      m = x; break;
    }
    const v = take(f, m, issues);
    if (v === undefined) continue;
    seen.add(f);
    if (f === "overall") overall = v; else scores[f] = v;
  }
  return { scores, overall, fromLine, issues };
}

export const ISSUE_ZH: Record<ParseIssue["why"], string> = { range: "超出 0–9", step: "不是 0.5 的整数倍", interval: "是区间，请选一个分数" };

/* ---------- 存储 ---------- */
/** app-ai：应用内单题 AI 评分；app-ai-transcript：贴回整段 ChatGPT 练习记录后由应用 AI 打分；
 *  chatgpt-self-reported：AI 不可用时直接用 ChatGPT 自己给的分；chatgpt：上一版「贴回 ChatGPT 反馈」存的记录 */
export type SpkSource = "app-ai" | "app-ai-transcript" | "chatgpt-self-reported" | "chatgpt";
/** speaking-history 里的一条（应用内 AI 评分按题记，ChatGPT 反馈按一次练习记） */
export interface SpkRec {
  at: string; part: number; question: string; transcript?: string; band?: number | null;
  grade?: { overallBand?: number; scores?: Record<string, number | null> } & Record<string, unknown> | null;
  /** 没有 source 的旧记录都是应用内 AI 评分 */
  source?: SpkSource;
  /** ChatGPT 反馈全文 */
  feedback?: string;
  /** 这次练的范围：话题 id、整套/单话题、练到的题 key */
  scope?: { kind?: string; topicId?: string; topicIds?: string[]; keys?: string[]; taskId?: string };
}
const SOURCES: SpkSource[] = ["app-ai-transcript", "chatgpt-self-reported", "chatgpt"];
export const sourceOf = (r: SpkRec): SpkSource => (SOURCES.includes(r.source as SpkSource) ? r.source as SpkSource : "app-ai");
export const SOURCE_ZH: Record<SpkSource, string> = { "app-ai": "应用内 AI", "app-ai-transcript": "AI 打分", "chatgpt-self-reported": "ChatGPT 自评", chatgpt: "ChatGPT" };
/** 整次练习的记录（贴回的对话 / 反馈），区别于应用内按题评分 */
export const isPasted = (r: SpkRec) => sourceOf(r) !== "app-ai";

/** 贴回时的上下文：由复制资料的地方带过来 */
export interface BackCtx { title: string; kind?: string; keys?: string[]; topicId?: string; topicIds?: string[]; taskId?: string; taskKeys?: string[] }
export const FEEDBACK_MAX = 30000;
const HIST_MAX = 200;
const QUESTION_MAX = 4000;
const FORBIDDEN_AUDIO_KEY = /^(?:audio|recording|audioBase64|blob|bytes|audioRef|__proto__|prototype|constructor)$/i;

function sanitizeExtra(value: unknown, depth = 0): unknown {
  if (depth > 6 || value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeExtra(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AUDIO_KEY.test(k) || v === undefined) continue;
    out[k] = sanitizeExtra(v, depth + 1);
  }
  return out;
}

function canonicalRecJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalRecJson(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalRecJson(obj[k])}`).join(",")}}`;
}

interface IncrementalFeedbackResponse {
  saved?: boolean;
  deduplicated?: boolean;
  at?: string;
  practiced?: Record<string, Practice>;
}

function isUnsupportedIncrementalFeedbackError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  return code === "404" || code === "40404" || code === "405" || code === "501" ||
    code === "NOT_FOUND" || code === "NOT_AVAILABLE" || code === "METHOD_NOT_ALLOWED";
}

function isBodyTooLargeError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  return code === "413" || code === "BODY_TOO_LARGE";
}

function makeFeedbackError(message: string, code: string): Error {
  return typeof ApiError === "function"
    ? new ApiError(message, code)
    : Object.assign(new Error(message), { code });
}

export async function saveChatGptFeedback(ctx: BackCtx, v: { scores: Record<Crit, number | null>; overall: number; text: string; source?: Exclude<SpkSource, "app-ai">; extra?: Record<string, unknown> }, now = new Date()): Promise<SpkRec> {
  const overall = checkBand(v.overall);
  if (overall == null || overall <= 0) throw new Error("总分需要是 0.5–9 之间、0.5 的整数倍");
  const sessionCtx = captureSpeakingContext();
  const scores: Record<string, number | null> = {};
  for (const c of CRITS) scores[CRIT_KEY[c]] = checkBand(v.scores[c]);
  const keys = [...new Set([...(ctx.keys || []), ...(ctx.taskKeys || [])].filter((k): k is string => typeof k === "string" && !!k))];
  const scope: NonNullable<SpkRec["scope"]> = { keys };
  if (typeof ctx.kind === "string" && ctx.kind) scope.kind = ctx.kind;
  if (typeof ctx.topicId === "string" && ctx.topicId) scope.topicId = ctx.topicId;
  if (Array.isArray(ctx.topicIds) && ctx.topicIds.length) scope.topicIds = [...new Set(ctx.topicIds.filter((x): x is string => typeof x === "string" && !!x))];
  if (typeof ctx.taskId === "string" && ctx.taskId) scope.taskId = ctx.taskId;
  const safeExtra = v.extra && typeof v.extra === "object" && !Array.isArray(v.extra)
    ? sanitizeExtra(v.extra) as Record<string, unknown>
    : {};
  const rec: SpkRec = {
    at: now.toISOString(), part: 0, question: String(ctx.title || "").slice(0, QUESTION_MAX), transcript: "", band: overall,
    grade: { overallBand: overall, scores, ...safeExtra }, source: v.source || "chatgpt", feedback: String(v.text || "").slice(0, FEEDBACK_MAX),
    scope
  };
  let practicedUpdatedByServer = false;
  await enqueueSpeakingKvWrite(async () => {
    assertSpeakingContext(sessionCtx);
    let fallbackToFullList = !IS_WEB || typeof (api as { post?: unknown })?.post !== "function";
    if (!fallbackToFullList) {
      const guard = buildSpeakingGuardBody(sessionCtx);
      try {
        const res = await api.post<IncrementalFeedbackResponse>("/local/speaking/feedback", {
          record: rec,
          ...(keys.length ? { practicedKeys: keys } : {}),
          ...guard
        });
        if (res && typeof res === "object" && res.saved === true) {
          assertSpeakingContext(sessionCtx);
          if (keys.length && res.practiced && typeof res.practiced === "object") {
            const practicedMap = res.practiced;
            const allConfirmed = keys.every((k) => practicedMap[k] && typeof practicedMap[k].at === "string");
            if (typeof applySpeakingRecord === "function") {
              for (const k of keys) {
                const entry = practicedMap[k];
                if (entry && typeof entry.at === "string") {
                  applySpeakingRecord(k, entry, sessionCtx.epoch);
                }
              }
            }
            if (allConfirmed) practicedUpdatedByServer = true;
          }
          return;
        }
        // 未返回明确 saved: true 确认（如未知路由返回 null 的旧端）：安全回退至完整列表，绝不误判为已保存
        fallbackToFullList = true;
      } catch (err) {
        if (!isUnsupportedIncrementalFeedbackError(err)) throw err;
        fallbackToFullList = true;
      }
    }

    // 完整列表回退路径（桌面本地后端或无增量接口的旧版服务端）：绝不向旧端发单条覆盖，始终先读后合并完整列表
    assertSpeakingContext(sessionCtx);
    const query = buildSpeakingGuardQuery(sessionCtx);
    let meta: DesktopKvMeta | null = null;
    const hist = await kvGet<SpkRec[]>("speaking-history", [], {
      strict: true,
      query: Object.keys(query).length ? query : undefined,
      onMeta: (m) => { meta = m; }
    });
    assertSpeakingContext(sessionCtx, meta);
    const recSig = canonicalRecJson(rec);
    const list = (Array.isArray(hist) ? hist : []).filter((item) => canonicalRecJson(item) !== recSig);
    list.unshift(rec);
    const guard = buildSpeakingGuardBody(sessionCtx, meta);
    try {
      await (Object.keys(guard).length ? kvSet("speaking-history", list.slice(0, HIST_MAX), guard) : kvSet("speaking-history", list.slice(0, HIST_MAX)));
    } catch (err) {
      if (IS_WEB && isBodyTooLargeError(err)) {
        throw makeFeedbackError(
          "当前服务端暂不支持单条增量保存，口语历史总大小已超过上传上限，本次未保存（已有历史未受影响，请更新服务端后重试）。",
          "BODY_TOO_LARGE"
        );
      }
      throw err;
    }
    assertSpeakingContext(sessionCtx, meta);
  });
  // 这次练到的题都记为练过：今天口语任务、诊断按题 key 认完成；不覆盖应用内 AI 给的单题分
  // 等练过记录落盘再返回：随后刷新今天任务时主进程才读得到；只更新时间，不覆盖应用内 AI 给的单题分
  if (!practicedUpdatedByServer && isSpeakingContextCurrent(sessionCtx)) {
    await markPracticedMany(keys, now).catch((err) => {
      if (isSpeakingOwnershipError(err)) throw err;
      return null;
    });
  }
  return rec;
}

/** 应用内练习记录：去掉贴回的整次记录，也去掉贴回时顺带写下的「练过」标记
 *  （主进程把没有作答记录的练过标记显示成 legacy 行；贴回时 markPracticedMany 用的就是这条贴回记录的时间）。
 *  应用内真实作答（有 id、转写、录音或评分）一律保留。 */
export function appRecords<T extends SpkRec & { questionId?: string; legacy?: boolean }>(hist: T[]): T[] {
  const list = Array.isArray(hist) ? hist : [];
  const pasted = list.filter(isPasted);
  const fromPaste = (r: T) => !!r.legacy && !r.transcript && r.band == null && !!r.questionId &&
    pasted.some((p) => (p.scope?.keys || []).includes(r.questionId!) && Math.abs(Date.parse(p.at) - Date.parse(r.at)) < 60_000);
  return list.filter((r) => !isPasted(r) && !fromPaste(r));
}

/** 某个话题 / 某次范围贴回的整次练习记录（AI 打分、ChatGPT 自评、旧版 ChatGPT 反馈；新的在前） */
export function chatGptRecs(hist: SpkRec[], f?: { topicId?: string }) {
  return (Array.isArray(hist) ? hist : []).filter((r) => isPasted(r) && (!f?.topicId || r.scope?.topicId === f.topicId || r.scope?.topicIds?.includes(f.topicId)));
}
