// 整套（阅读 3 篇 / 听力 4 段，共 40 题）的答对题数 → 雅思分数。
// 按常用的学术类阅读、听力换算表估算；各场考试的实际换算会上下浮动，界面上标明“仅供参考”。
// 只对恰好 40 题、全部判过分的整套给分；单篇或不完整的组卷不估分。
type Row = [min: number, band: number];
const READING: Row[] = [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5]];
const LISTENING: Row[] = [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5]];

/** 返回估分；不是完整 40 题时返回 null；答对不到 4 题返回 0（界面显示“低于 2.5”） */
export function rawToBand(channel: string, correct: number, total: number, ungraded = 0): number | null {
  if (total !== 40 || ungraded > 0 || !Number.isFinite(correct) || correct < 0 || correct > 40) return null;
  const t = channel === "listening" ? LISTENING : READING;
  for (const [min, band] of t) if (correct >= min) return band;
  return 0;
}
export const bandEstText = (b: number) => (b <= 0 ? "低于 2.5 分" : `约 ${b.toFixed(1)} 分`);
export const BAND_EST_NOTE = "按常用的 40 题换算表估算，各场考试略有浮动，仅供参考";
