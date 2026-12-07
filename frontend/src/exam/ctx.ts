import { inject, type InjectionKey } from "vue";
import type { Group, Option, Part } from "@/lib/types";

export interface QResult { state: string | null; rightAnswer: string | null; userAnswer: string }
export interface ExamCtx {
  mode: "exam" | "review";
  channel: string;
  answers: Record<string, string>;
  bookmarks: Record<string, boolean>;
  current: string | null;
  picked: { groupId: string; optionNum: string; text: string } | null;
  locked: boolean;
  results: Record<string, QResult>;
  showAnswers: boolean;
  setAnswer(q: string, v: string): void;
  toggleBookmark(key: string): void;
  setCurrent(q: string, opts?: { scroll?: boolean }): void;
  dropOption(group: Group, toQ: string, optionNum: string, fromQ?: string): void;
  clearSlot(q: string): void;
  isProjected(group: Group): boolean;
  partOf(group: Group): Part | undefined;
}
export const CTX: InjectionKey<ExamCtx> = Symbol("exam-ctx");
export function useCtx() { return inject(CTX)!; }

export function optText(o?: Option | null) { return String(o?.option ?? o?.optionContent ?? "").trim(); }
export function groupOptions(g: Group): Option[] {
  const opts = g.options?.length ? g.options : g.questions?.[0]?.options || [];
  return opts;
}
export function reusable(g: Group) { return String(g.nb ?? "0") === "1" || String(g.reuse ?? "0") === "1"; }
export function qNums(g: Group): string[] {
  if (g.questions?.length) return g.questions.map((q) => String(q.qNumber));
  const m = String(g.contentHtml || "").matchAll(/placeholder="(\d+)"/g);
  return [...m].map((x) => x[1]);
}
/** 题号条项：多选题合并成号段 */
export function navItems(g: Group): { key: string; nums: string[]; label: string }[] {
  const nums = qNums(g);
  if (g.type === "multiple-choice" && nums.length > 1) return [{ key: `${nums[0]}-${nums[nums.length - 1]}`, nums, label: `${nums[0]}–${nums[nums.length - 1]}` }];
  return nums.map((n) => ({ key: n, nums: [n], label: n }));
}
export function verdictClass(r?: QResult) { return !r ? "" : r.state == null ? "un" : r.state === "1" ? "ok" : "bad"; }
/** 已判分且没答对：本地后端 "2"=答错、"0"=留空，都算错，题内要给出正确答案 */
export function isWrong(r?: QResult | null) { return !!r && r.state != null && r.state !== "1"; }
/** 标准答案的第一种写法（用于显示） */
export function firstAnswer(ra?: string | null) { return ra ? String(ra).split("|")[0] : ""; }
