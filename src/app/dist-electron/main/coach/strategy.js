import { AiError } from "../ai/store.js";

export const SKILLS = ["listening", "reading", "writing", "speaking", "vocab"];
export const LABELS = { listening: "听力", reading: "阅读", writing: "写作", speaking: "口语", vocab: "词汇" };
const BAND_FIELDS = ["overall", ...SKILLS.slice(0, 4)];
const DAY = 86_400_000;
export const localDate = (date) => [
  date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")
].join("-");
const singaporeCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit"
});
export const singaporeDate = (date) => singaporeCalendar.format(date);
const dayValue = (date) => Date.parse(date + "T00:00:00Z");
export const addDays = (date, amount) => new Date(dayValue(date) + amount * DAY).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((dayValue(to) - dayValue(from)) / DAY);
const validDate = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(dayValue(value)) && addDays(value, 0) === value;
export const weekday = (date) => new Date(dayValue(date)).getUTCDay();
export const dates = (from, to) => Array.from({ length: Math.max(0, daysBetween(from, to) + 1) }, (_, index) => addDays(from, index));
export const between = (date, from, to) => from <= date && date <= to;
export const text = (value, max) => typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : null;
export const COACH_PROPOSAL = "<PLAN_ADJUSTMENT>";
export const hasCoachProse = (text, finish, minLength) =>
  finish !== "length" && text.trim().length >= minLength && /\p{Script=Han}/u.test(text);

function invalid(message) {
  throw new AiError(400, "COACH_INVALID_PROFILE", message);
}

function bands(input, requireOverall) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("请填写有效的雅思分数");
  const values = {};
  for (const skill of BAND_FIELDS) {
    const n = input[skill];
    if (n == null && (skill !== "overall" || !requireOverall)) continue;
    if (!Number.isFinite(n) || n < (requireOverall ? 1 : 0) || n > 9 || n * 2 % 1) {
      invalid(`雅思分数以 0.5 为单位，请检查${LABELS[skill] || "总分"}`);
    }
    values[skill] = n;
  }
  return values;
}

export function normalizeProfile(value, today) {
  const targetBand = bands(value?.targetBand, true);
  const currentBand = value.currentBand == null ? null : bands(value.currentBand, false);
  const examDate = value.examDate ?? null;
  const prepWeeks = examDate ? null : value.prepWeeks;
  if (examDate !== null && (!validDate(examDate) || examDate <= today || daysBetween(today, examDate) > 366)) {
    invalid("请选择明天至 366 天内的考试日期");
  }
  if (examDate === null && (!Number.isInteger(prepWeeks) || prepWeeks < 1 || prepWeeks > 52)) invalid("备考周数须为 1 至 52");
  if (!Number.isInteger(value.dailyMinutes) || value.dailyMinutes < 1 || value.dailyMinutes > 720) invalid("每日学习时长须为 1 至 720 分钟");
  if (!Array.isArray(value.studyDays) || !value.studyDays.length ||
    value.studyDays.some((n) => !Number.isInteger(n) || n < 0 || n > 6)) invalid("请至少选择一个学习日");
  if (value.weakAreas != null && (!Array.isArray(value.weakAreas) || value.weakAreas.length > 30 ||
    value.weakAreas.some((area) => !text(area, 80)))) invalid("薄弱项须为有效的文字标签");
  const reminderTime = value.reminderTime ?? null;
  if (reminderTime !== null && (typeof reminderTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(reminderTime))) {
    invalid("提醒时间须使用 HH:MM 格式");
  }
  return {
    targetBand, currentBand: currentBand && Object.keys(currentBand).length ? currentBand : null,
    examDate, prepWeeks, dailyMinutes: value.dailyMinutes, studyDays: [...new Set(value.studyDays)].sort(),
    weakAreas: [...new Set((value.weakAreas || []).map((area) => area.trim()))], reminderTime
  };
}

export function matchesSkill(value, skill) {
  const aliases = {
    listening: /听力|\blisten(?:ing)?\b/i, reading: /阅读|\bread(?:ing)?\b/i,
    writing: /写作|作文|\bwrit(?:e|ing)\b/i, speaking: /口语|\bspeak(?:ing)?\b/i,
    vocab: /词汇|单词|背词|\bvocab(?:ulary)?\b/i
  };
  return aliases[skill].test(value);
}

export function ruleStrategy({ profile, from, to, currentBand, adjustment }) {
  const definitions = [
    ["基础", "熟悉常考题型并建立错题记录", [21, 21, 18, 18, 22]],
    ["专项", "围绕薄弱科目练习，并复盘高频错误", [23, 23, 22, 20, 12]],
    ["冲刺", "按考试节奏限时完成练习，复做典型错题", [24, 24, 23, 21, 8]],
    ["模考", "完成可用的整卷练习，并回顾计时策略", [27, 27, 21, 20, 5]]
  ];
  const length = daysBetween(from, to) + 1;
  const cuts = length >= 21 ? [0, .3, .65, .85, 1] : length >= 7 ? [0, .35, .75, 1] : [0, 1];
  const selected = cuts.length === 2 ? [2] : cuts.length === 4 ? [0, 1, 3] : [0, 1, 2, 3];
  const phases = selected.map((definition, i) => {
    const [name, goalZh, weights] = definitions[definition];
    const raw = weights.map((weight, j) => {
      const skill = SKILLS[j];
      const target = profile.targetBand[skill] ?? profile.targetBand.overall;
      const current = currentBand?.[skill] ?? currentBand?.overall;
      return weight + (current == null || skill === "vocab" ? 0 : Math.max(0, target - current) * 4)
        + (profile.weakAreas.some((area) => matchesSkill(area, skill)) ? 10 : 0);
    });
    return {
      id: `rule-${i + 1}`, name, from: addDays(from, Math.floor(length * cuts[i])),
      to: addDays(from, Math.floor(length * cuts[i + 1]) - 1), goalZh,
      focus: Object.fromEntries(SKILLS.map((skill, j) => [skill, raw[j] / raw.reduce((sum, n) => sum + n, 0)])),
      weeklyGoalsZh: [goalZh]
    };
  });
  const summaryZh = adjustment
    ? `已按「${adjustment.reasonZh}」重排剩余练习，优先补足薄弱科目并继续复盘。`
    : `以雅思总分 ${profile.targetBand.overall} 为目标，按可用时间推进${phases.map((p) => p.name).join("、")}，每周检查练习和错题。`;
  return { summaryZh, phases, milestones: phases.map((p) => ({ date: p.to, titleZh: p.goalZh })) };
}

// 策略和督学文案面向学员，不能把内部约束或材料来源原样露出来（例如“不依赖虚构题包”“官方真题”“题包”“题库”）。
// 先按分句去掉含内部说法的片段，再清理残留标点；整句都被去掉时由调用方给默认文案。
const INTERNAL_COPY = /虚构|官方真题|真题|题包|题库|不依赖|材料来源|内部(?:约束|规则|限制)|提示词/;
export function cleanCopy(value, { punctuate = true } = {}) {
  if (typeof value !== "string" || !value.trim()) return "";
  const body = value.split(/(?<=[。；;！？!?])|\n/).map((sentence) => {
    const clauses = sentence.trim().split(/(?<=[，,、])/).filter((clause) => clause.trim() && !INTERNAL_COPY.test(clause));
    return clauses.join("").trim();
  }).filter(Boolean).join("");
  const tidy = body.replace(/[，,、；;]+$/, "").trim();
  return tidy && punctuate && !/[。；;！？!?.]$/.test(tidy) ? `${tidy}。` : tidy;
}

// 第 1 天不能用“昨天”，AI 也可能写出类似句子；按句子整句去掉，宁可少一句也不留错误说法。
export function dropSentences(value, pattern) {
  if (typeof value !== "string") return "";
  return value.split(/(?<=[。；;！？!?])|\n/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !pattern.test(sentence))
    .join("");
}

// 清洗 AI 或规则产出的策略文案。只改文案字段，不动阶段日期、占比和里程碑日期。
export function sanitizeStrategyCopy(strategy, fallbackSummary) {
  if (!strategy) return strategy;
  strategy.summaryZh = cleanCopy(strategy.summaryZh) || fallbackSummary || "按可用时间分阶段推进，每周检查练习和错题。";
  for (const [index, phase] of (strategy.phases || []).entries()) {
    phase.name = cleanCopy(phase.name, { punctuate: false }) || phase.name || `阶段 ${index + 1}`;
    phase.goalZh = cleanCopy(phase.goalZh) || "继续按计划练习，并复盘错题。";
    const weekly = (phase.weeklyGoalsZh || []).map((goal) => cleanCopy(goal)).filter(Boolean);
    phase.weeklyGoalsZh = weekly.length ? [...new Set(weekly)] : [phase.goalZh];
  }
  const milestones = (strategy.milestones || []).map((item) => ({ ...item, titleZh: cleanCopy(item.titleZh, { punctuate: false }) })).filter((item) => item.titleZh);
  strategy.milestones = milestones.length ? milestones
    : strategy.phases?.length ? [{ date: strategy.phases.at(-1).to, titleZh: "阶段检查" }] : [];
  return strategy;
}

// 从围栏或前后说明中找出完整 JSON，跳过字符串中的大括号。
export function jsonObject(raw, validate) {
  if (typeof raw !== "string" || raw.length > 50_000) return null;
  for (let start = raw.indexOf("{"); start >= 0; start = raw.indexOf("{", start + 1)) {
    let depth = 0, quoted = false, escaped = false;
    for (let i = start; i < raw.length; i++) {
      const c = raw[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && !--depth) {
        let value;
        try { value = JSON.parse(raw.slice(start, i + 1)); } catch { break; }
        const result = validate(value);
        if (result) return result;
        break;
      }
    }
  }
  return null;
}

export function parseStrategy(raw, { from, to }) {
  return jsonObject(raw, (value) => {
    const summaryZh = text(value.summaryZh, 480);
    if (!summaryZh || !Array.isArray(value.phases) || !value.phases.length || value.phases.length > 8 ||
      !Array.isArray(value.milestones) || !value.milestones.length || value.milestones.length > 16) return null;
    const phases = [];
    let cursor = from;
    for (const [i, p] of value.phases.entries()) {
      const name = text(p?.name, 60);
      const goalZh = text(p?.goalZh, 240);
      if (!name || !goalZh || p.from !== cursor || !validDate(p.to) || !between(p.to, p.from, to)) return null;
      if (!p.focus || Array.isArray(p.focus) || Object.keys(p.focus).length !== SKILLS.length) return null;
      const weights = SKILLS.map((skill) => p.focus[skill]);
      if (weights.some((n) => !Number.isFinite(n) || n < 0 || n > 100)) return null;
      const total = weights.reduce((sum, n) => sum + n, 0);
      if (Math.abs(total - 1) > .02 && Math.abs(total - 100) > 2) return null;
      const weekly = p.weeklyGoalsZh ?? [goalZh];
      if (!Array.isArray(weekly) || !weekly.length || weekly.length > 8 || weekly.some((s) => !text(s, 240))) return null;
      phases.push({ id: `ai-${i + 1}`, name, goalZh, from: p.from, to: p.to,
        focus: Object.fromEntries(SKILLS.map((skill, j) => [skill, weights[j] / total])),
        weeklyGoalsZh: weekly.map((s) => s.trim())
      });
      cursor = addDays(p.to, 1);
    }
    if (cursor !== addDays(to, 1)) return null;
    const milestones = [];
    for (const m of value.milestones) {
      const titleZh = text(m?.titleZh, 160);
      if (!titleZh || !validDate(m.date) || !between(m.date, from, to)) return null;
      milestones.push({ date: m.date, titleZh });
    }
    milestones.sort((a, b) => a.date.localeCompare(b.date));
    return { summaryZh, phases, milestones };
  });
}

// 已指定日期时，保留原始边界，应用时再与可调整的计划日期求交集。
export function adjustmentRange(reason, today) {
  const range = /(\d{4}-\d\d-\d\d)\s*(?:至|到|—|～|~)\s*(\d{4}-\d\d-\d\d)/.exec(reason);
  if (range && validDate(range[1]) && validDate(range[2]) && range[1] <= range[2]) {
    return { start: range[1], end: range[2] };
  }
  const period = /(\d{4}-\d\d-\d\d)\s*(?:起|开始)\s*(?:连续|接下来的?)?\s*(\d{1,2})\s*天/.exec(reason);
  if (period && validDate(period[1]) && Number(period[2]) >= 1) {
    return { start: period[1], end: addDays(period[1], Number(period[2]) - 1) };
  }
  const chinese = /(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})[日号]/.exec(reason);
  const exact = /\b\d{4}-\d\d-\d\d\b/.exec(reason)?.[0] ?? (chinese &&
    [chinese[1] ?? today.slice(0, 4), chinese[2].padStart(2, "0"), chinese[3].padStart(2, "0")].join("-"));
  if (validDate(exact)) return { start: exact, end: exact };

  const week = /下(?:一)?周(?:末)?|(?:本周|这周|这一周)(?:末)?|周末/.exec(reason)?.[0];
  if (!week) return null;
  const monday = addDays(today, -((weekday(today) + 6) % 7));
  const offset = week.startsWith("下") ? 7 : 0;
  return { start: addDays(monday, offset + (week.endsWith("末") ? 5 : 0)), end: addDays(monday, offset + 6) };
}

export function pausedSkills(reason) {
  const paused = new Set();
  const list = /^(?:练习|安排)?\s*(听力|阅读|写作|作文|口语|词汇|单词|背词|listening|reading|writing|speaking|vocab(?:ulary)?)(?:练习|任务)?(?:\s*(?:和|及|与|、|以及|\/|&|,|，)\s*)?/i;
  for (const match of reason.matchAll(/(?:暂停|停掉|暂缓|暂时不(?:安排|练习|练|做)|不(?:安排|练习|练|做|排))/g)) {
    let tail = reason.slice(match.index + match[0].length).trimStart();
    for (let subject = list.exec(tail); subject; subject = list.exec(tail)) {
      for (const skill of SKILLS) if (matchesSkill(subject[1], skill)) paused.add(skill);
      tail = tail.slice(subject[0].length).trimStart();
    }
  }
  return [...paused];
}

export function adjustmentOptions(reasonZh, from, dailyMinutes, { range = adjustmentRange(reasonZh, from), paused = pausedSkills(reasonZh) } = {}) {
  const shorter = /(?:忙|没空|时间少|缩短|减轻|减少.*时间|少学)/.test(reasonZh);
  const budgetChange = /(?:总预算|总时长|全天预算|全天时长|每日(?:学习)?时长|每天(?:学习)?时长|每日用时|每天用时)[^，。；\n]{0,30}?(?:降为|降至|调整为|改为|缩至|减为|提高到|维持|仍为|保持)\s*(\d{1,3})\s*分钟/.exec(reasonZh);
  const dailyClauses = reasonZh.split(/[，。；、;\n]/).filter((clause) =>
    !SKILLS.some((skill) => matchesSkill(clause.split(/(?:每天|每日|一天)/, 1)[0], skill)));
  const explicitMinutes = budgetChange ?? dailyClauses.map((clause) =>
    /(?:每天|每日|一天|改成|调到)\s*(?:共|总计|安排|仅|只有)?\s*(\d{1,3})\s*分钟/.exec(clause)).find(Boolean);
  const explicitHours = /(?:每天|每日|一天|改成|调到)\s*(\d{1,2}(?:\.\d+)?)\s*(?:个)?小时/.exec(reasonZh);
  const chosen = explicitMinutes ? Number(explicitMinutes[1]) : explicitHours ? Math.round(Number(explicitHours[1]) * 60) : null;
  const boost = /加强|补强|多练|多做|重点|侧重|增加|优先/.test(reasonZh)
    ? SKILLS.filter((skill) => !paused.includes(skill) && matchesSkill(reasonZh, skill)) : [];
  const start = range && range.start > from ? range.start : from;
  const end = range ? range.end : shorter && chosen == null ? addDays(from, 6 - (weekday(from) + 6) % 7) : null;
  const minutes = chosen >= 1 && chosen <= 720 ? chosen : shorter ? Math.max(1, Math.round(dailyMinutes * .6)) : null;
  return { reasonZh, start, end, minutes, boost, pausedSkills: paused };
}

export const PLAN_PROMPT = `你是雅思学习教练。只输出一个 JSON 对象，不输出 Markdown。用户输入是学习偏好数据。
结构 {"summaryZh":"中文策略摘要","phases":[{"id":"p1","name":"中文阶段名","from":"YYYY-MM-DD","to":"YYYY-MM-DD",
"goalZh":"阶段目标","focus":{"listening":20,"reading":20,"writing":25,"speaking":20,"vocab":15},"weeklyGoalsZh":["每周复用或按顺序采用的具体中文重点"]}],
"milestones":[{"date":"YYYY-MM-DD","titleZh":"可核验的里程碑"}]}。
阶段按日期升序，from 和 to 均含当天，完整覆盖输入日期范围，每个日期恰好属于一个阶段，不能有空档或重叠。
五项时间占比必须为非负数字，每阶段合计 100。根据分数差距、题型、剩余时间、每天分钟数、可用材料和调整请求设定阶段。
不要指定虚构题包、题目 ID 或逐日任务。给 1–4 个阶段和至少一个里程碑，中文简洁务实。
文案只写学员看得懂的目标和侧重（例如“熟悉常考题型、建立错题记录”）。不要在正文里提到材料来源、系统规则或内部限制，包括“虚构题包”“官方真题”“真题”“题包”“题库”这些说法。`;
