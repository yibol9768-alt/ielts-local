import { readJson } from "./catalog.js";

export const QUESTION_LABELS = {
  judgment_true_false_not_given: "判断题（TFNG）", judgment_yes_no_not_given: "观点判断（YNNG）",
  reading_heading: "段落标题配对", information_matching: "段落信息配对", feature_matching: "特征配对",
  sentence_ending_matching: "句尾配对", matching: "匹配题", "single-choice": "单选题", "multiple-choice": "多选题",
  sentence_completion: "句子填空", summary_completion: "摘要填空", note_completion: "笔记填空",
  table_completion: "表格填空", form_completion: "表单填空", flowchart_fill: "流程图填空", diagram_fill: "示意图填空",
  "fill-in-the-blank": "填空题", map: "地图或平面图", short_answer: "简答题", other: "其他题型"
};

const alias = {
  regular_single_choice: "single-choice", contain: "information_matching", reading_person_match: "feature_matching",
  true_false_not_given: "judgment_true_false_not_given", yes_no_not_given: "judgment_yes_no_not_given",
  "short-answer": "short_answer", reading_information: "information_matching", flow_chart_completion: "flowchart_fill",
  plan_labelling: "map", note_fill: "note_completion", table_fill: "table_completion",
  summary_fill: "summary_completion", sentence_fill: "sentence_completion"
};

export function normalizeType(value) {
  const key = String(value ?? "").trim();
  if (Object.hasOwn(alias, key)) return alias[key];
  return Object.hasOwn(QUESTION_LABELS, key) ? key : Object.keys(QUESTION_LABELS).find((id) => QUESTION_LABELS[id] === key);
}

function instructions(group) {
  return [group.typeDescription, group.title, group.title1, group.title2, group.description]
    .filter((s) => typeof s === "string").join(" ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ");
}

export function classifyQuestion(channel, group, question = {}) {
  const sub = normalizeType(question.questionSubtype ?? question.subtype ?? group.questionSubtype ?? group.subtype);
  if (sub) return sub;
  const type = question.type ?? group.type;
  const title = instructions(group).toLowerCase();
  if (/true.{0,75}false.{0,75}not given|\btfng\b|判断正误/i.test(title)) return "judgment_true_false_not_given";
  if (/\byes.{0,75}\bno\b.{0,75}not given|\bynng\b|观点判断/i.test(title)) return "judgment_yes_no_not_given";
  if (/short[- ]answer|(?:answer the (?:following )?questions|write your answers).{0,180}(no more than|one word)|简答/.test(title)) return "short_answer";
  if (type === "map") return channel === "reading" ? "information_matching" : "map";
  if (type === "matching") {
    if (/headings|段落标题/.test(title)) return "reading_heading";
    if (/which (?:paragraph|section|passage) contains|段落信息/.test(title)) return "information_matching";
    if (/sentence endings|句尾/.test(title)) return "sentence_ending_matching";
  }
  if (type === "fill-in-the-blank") {
    const clues = [
      [/flow.?chart|流程图/, "flowchart_fill"], [/table|表格/, "table_completion"], [/summary|摘要/, "summary_completion"],
      [/notes?\b|笔记/, "note_completion"], [/\bform\b|表单/, "form_completion"], [/sentences?\b|句子/, "sentence_completion"],
      [/diagram|示意图/, "diagram_fill"], [/\bmap\b|floor plan|地图|平面图/, "map"]
    ];
    return clues.find(([test]) => test.test(title))?.[1] ?? "fill-in-the-blank";
  }
  return normalizeType(type) ?? "other";
}

function words(value) {
  return String(value ?? "").toLowerCase().match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/g) ?? [];
}

function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) {
      next.push(Math.min(previous[j + 1] + 1, next[j] + 1, previous[j] + Number(a[i] !== b[j])));
    }
    previous = next;
  }
  return previous[b.length];
}

const limits = { one: 1, two: 2, three: 3, four: 4, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4 };
function wordLimit(text) {
  const match = /(?:no more than|not more than|最多|不超过)\s*(one|two|three|four|[1-4一二两三四])\s*(?:words?\b|个?词)/i.exec(text);
  if (match) return limits[match[1].toLowerCase()] ?? Number(match[1]);
  if (/\bone word only\b/i.test(text)) return 1;
  return null;
}

export const CAUSE_LABELS = {
  blank: "空着没答", spelling: "拼写近似", word_form: "单复数或冠词",
  nearby_word: "误选定位句附近的词", multi_partial: "多选部分正确", word_limit: "超字数",
  judgment: "判断选项混淆", other: "其他或原因不明"
};

function form(value) {
  return value.filter((word) => !["a", "an", "the"].includes(word))
    .map((word) => word.length > 3 ? word.replace(/ies$/, "y").replace(/(?:[sxz]|ch|sh)es$/, (s) => s.slice(0, -2)).replace(/(?<!s)s$/, "") : word).join(" ");
}

function nearby(part, index, answer) {
  if (index == null || !answer.length) return false;
  const article = typeof part.articleJson === "string" ? readJson(part.articleJson) : part.articleJson;
  const sentences = article?.segments?.flatMap((segment) => segment.sentences ?? []) ?? [];
  const phrase = " " + answer.join(" ") + " ";
  return sentences.some((sentence) => {
    const no = Number(sentence.sentenceIndex ?? sentence.sentence_index);
    return Math.abs(no - Number(index)) <= 1 && (" " + words(sentence.text).join(" ") + " ").includes(phrase);
  });
}

export function wrongCause(type, group, question, part) {
  const raw = String(question.userAnswer ?? "").trim();
  if (!raw) return "blank";
  if (type === "multiple-choice") {
    if (group.questions?.some((q) => String(q.state) === "1")) return "multi_partial";
    const selected = new Set(raw.toUpperCase().match(/\b[A-Z]\b/g) ?? []);
    const correct = String(question.rightAnswer ?? "").toUpperCase().match(/\b[A-Z]\b/g) ?? [];
    return correct.length > 1 && correct.some((item) => selected.has(item)) ? "multi_partial" : "other";
  }
  if (type.startsWith("judgment_")) return "judgment";
  if (!type.endsWith("_completion") && !/_fill$/.test(type) && !["fill-in-the-blank", "short_answer"].includes(type)) return "other";
  const answer = words(raw).slice(0, 30);
  const rule = instructions(group);
  const limit = wordLimit(rule) ?? (Number.isInteger(group.maxWords) ? group.maxWords : null);
  const count = /(?:and\/or|and|or)\s+(?:a|one)\s+number/i.test(rule) ? answer.filter((s) => !/^\d+$/.test(s)).length : answer.length;
  if (limit != null && count > limit) return "word_limit";
  const correct = String(question.rightAnswer ?? "").split("|").map(words).filter((value) => value.length);
  if (correct.some((value) => form(answer) === form(value) && answer.join(" ") !== value.join(" "))) return "word_form";
  const typed = answer.join(" ");
  if (typed.length >= 3 && typed.length <= 100 && correct.some((value) => {
    const expected = value.join(" ");
    return expected.length <= 100 && typed !== expected && distance(typed, expected) <= (expected.length >= 8 ? 2 : 1);
  })) return "spelling";
  if (nearby(part, question.sentenceIndex ?? question.sentence_index, answer)) return "nearby_word";
  return "other";
}
