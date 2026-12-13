import { LABELS } from "./strategy.js";

export function answeredCount(payload) {
  let n = 0;
  for (const part of payload?.parts ?? []) for (const group of part.groups ?? []) for (const q of group.questions ?? []) {
    const a = q?.userAnswer;
    if (Array.isArray(a) ? a.some((x) => String(x ?? "").trim()) : String(a ?? "").trim()) n++;
  }
  return n;
}

export function isBlankExamPayload(payload) {
  return Array.isArray(payload?.parts) && payload.parts.length > 0 && answeredCount(payload) === 0;
}

export function examTitles(unitId, channel, meta, unit, part, partNo) {
  const isTitle = (value) => typeof value === "string" && value.trim() && value.trim() !== unitId;
  const localized = [meta?.titleZh, unit?.titleZh, part?.titleZh];
  const title = [unit?.title, meta?.title, part?.title, unit?.titleZh, meta?.titleZh, part?.titleZh]
    .find(isTitle)?.trim() ?? `${LABELS[channel]}篇目${partNo ? ` · Part ${partNo}` : ""}`;
  const titleZh = [...localized, title].find((value) => isTitle(value) && /\p{Script=Han}/u.test(value))?.trim() ?? title;
  return { title, titleZh };
}
