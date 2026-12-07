// FSRS-5（默认参数）。评分：1 忘了/不认识，2 模糊/提示后才对，3 认识/答对，4 很熟。
const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const DECAY = -0.5, FACTOR = 19 / 81;
export const RETENTION = 0.9;
export type Rating = 1 | 2 | 3 | 4;
export interface Card {
  id: string; book: string; s: number; d: number; reps: number; lapses: number;
  state: 0 | 1 | 2 | 3; // 新 / 学习中 / 复习 / 重学
  due: string; last: string | null; mastered?: boolean; addedAt?: string; learnedAt?: string;
  /** 客观答错次数（选错、拼错）；自评“不认识”另记 unsure，两者都不由 FSRS 评分推算 */
  wrong?: number; unsure?: number;
}
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const d0 = (g: Rating) => clamp(W[4] - Math.exp(W[5] * (g - 1)) + 1, 1, 10);
export function retrievability(days: number, s: number) { return Math.pow(1 + (FACTOR * days) / Math.max(s, 0.01), DECAY); }
export function intervalDays(s: number, r = RETENTION) { return (s / FACTOR) * (Math.pow(r, 1 / DECAY) - 1); }
export function newCard(id: string, book: string): Card {
  return { id, book, s: 0, d: 0, reps: 0, lapses: 0, state: 0, due: new Date().toISOString(), last: null, wrong: 0, addedAt: new Date().toISOString() };
}
export function elapsedDays(c: Card, now = Date.now()) { return c.last ? Math.max(0, (now - Date.parse(c.last)) / 86400000) : 0; }
export function review(c: Card, g: Rating, now = Date.now()): Card {
  const n = { ...c };
  if (c.state === 0 || !c.s) { n.s = W[g - 1]; n.d = d0(g); n.learnedAt = new Date(now).toISOString(); }
  else {
    const t = elapsedDays(c, now);
    const r = retrievability(t, c.s);
    const dNext = c.d - W[6] * (g - 3);
    n.d = clamp(W[7] * d0(4) + (1 - W[7]) * dNext, 1, 10);
    if (t < 1) n.s = c.s * Math.exp(W[17] * (g - 3 + W[18])); // 当天再次复习
    else if (g === 1) n.s = Math.min(c.s, W[11] * Math.pow(c.d, -W[12]) * (Math.pow(c.s + 1, W[13]) - 1) * Math.exp((1 - r) * W[14]));
    else n.s = c.s * (1 + Math.exp(W[8]) * (11 - c.d) * Math.pow(c.s, -W[9]) * (Math.exp((1 - r) * W[10]) - 1) * (g === 2 ? W[15] : 1) * (g === 4 ? W[16] : 1));
  }
  n.s = clamp(n.s, 0.05, 36500);
  n.reps = c.reps + 1;
  if (g === 1) { n.lapses = c.lapses + (c.state === 2 ? 1 : 0); n.state = c.state === 0 ? 1 : 3; }
  else n.state = 2;
  const ivlMs = g === 1 ? 10 * 60000 : Math.max(1, Math.round(intervalDays(n.s))) * 86400000;
  n.due = new Date(now + ivlMs).toISOString();
  n.last = new Date(now).toISOString();
  return n;
}
/** 一个词“掌握”的口径：稳定性 ≥ 21 天，或已斩 */
export const isMastered = (c?: Card) => !!c && (c.mastered || c.s >= 21);
