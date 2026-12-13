// 首次使用 ④：按目标推荐“第一周够用”的少量题包（PM-SPEC §1.2 ④）。规则只看题库目录里的 id / 名称 / 类别，改规则只改这里。
// 12-07 起题包全部公开（GitHub Release），推荐不再区分有没有访问码。
import { PACK_CATS, catIcon as libCatIcon, catRank, packCat } from "./library";
export interface RecCtx { overall: number; writingHigher: boolean }
export interface RecItem { pack: BankPack; note: string; checked: boolean }
export interface Rec { picked: RecItem[]; suggested: RecItem[] }

const txt = (p: BankPack) => `${p.id} ${p.name}`;
const isStarter = (p: BankPack) => /starter|入门模考/i.test(txt(p));
const isSpeak1 = (p: BankPack) => /speaking-part1\b|口语 · Part 1/i.test(txt(p));
const isSpeak23 = (p: BankPack) => /speaking-part2|Part 2&3/i.test(txt(p));
const isTask2 = (p: BankPack) => /writing-task2|大作文/.test(txt(p));
const isTask1 = (p: BankPack) => /writing-task1|小作文/.test(txt(p));
const isListen1 = (p: BankPack) => /listening-yearly-high-01|全年高频 1\//.test(txt(p));
const isCoreVocab = (p: BankPack) => /vocab-ielts-core|核心词 · 第 1 级/.test(txt(p));
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** 阅读高频按期排序（新的在前）：按 id 里的月份 / 名称里的“N 月”，同月再看 updatedAt */
function readingHigh(packs: BankPack[]) {
  const month = (p: BankPack) => { const m = /reading-([a-z]{3})-high/.exec(p.id); if (m) return MONTHS.indexOf(m[1]) + 1; const z = /(\d{1,2}) 月高频/.exec(p.name); return z ? Number(z[1]) : 0; };
  return packs.filter((p) => /reading-[a-z]{3}-high|阅读 · \d{1,2} 月高频/.test(txt(p)))
    .sort((a, b) => month(b) - month(a) || (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export function recommend(all: BankPack[], ctx: RecCtx): Rec {
  const packs = all.filter((p) => !p.locked);
  const picked: RecItem[] = [], suggested: RecItem[] = [];
  const seen = new Set<string>();
  const add = (list: RecItem[], p: BankPack | undefined, note: string, checked: boolean) => { if (!p || seen.has(p.id)) return; seen.add(p.id); list.push({ pack: p, note, checked }); };
  const find = (f: (p: BankPack) => boolean) => packs.find(f);
  const reads = readingHigh(packs);

  add(picked, find(isStarter), "诊断和第一天用", true);
  add(picked, reads[0], "最新一期", true);
  add(picked, find(isTask2), "Task 2 议论文", true);
  if (ctx.writingHigher) add(picked, find(isTask1), "写作要求更高，图表题也练", true);
  add(picked, find(isSpeak1), "可一键复制给 ChatGPT 语音模式练", true);

  add(suggested, find(isListen1), "计划从第 2 天起每天有听力", false);
  add(suggested, find(isTask1), "Task 1 图表题", false);
  add(suggested, find(isSpeak23), "Part 2 题卡和 Part 3 讨论", false);
  add(suggested, find(isCoreVocab), "计划每天有背单词", false);
  if (ctx.overall >= 7) add(suggested, reads[1], "上一期，目标 7 分以上多练", false);
  return { picked, suggested };
}

/** 完整列表的分类、顺序和图标与下载中心一致：复用 lib/library.ts 的 PACK_CATS / packCat / catIcon */
export const CAT_ORDER: readonly string[] = PACK_CATS;
export const catOf = (p: BankPack): string => packCat(p);
export function groupPacks(all: BankPack[]): [string, BankPack[]][] {
  const m = new Map<string, BankPack[]>();
  for (const p of all.filter((x) => !x.locked)) { const c = catOf(p); if (!m.has(c)) m.set(c, []); m.get(c)!.push(p); }
  return [...m.entries()].sort((a, b) => catRank(a[0]) - catRank(b[0]));
}
export const catIcon = (c?: string) => libCatIcon(c || "");
