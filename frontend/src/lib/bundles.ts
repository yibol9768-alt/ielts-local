// 题库三档（docs/BUNDLES.md）：入门版 ⊂ 进阶版 ⊂ 完整版，一键下载、升级只补差额。
// 纯函数，题包页和首次向导共用；catalog 没给 bundles 时用下面的静态兜底（与 BUNDLES.md 表一致）。
import { packCat } from "./library";

export interface BankBundle { id: string; name: string; summary?: string; includes: string | null; packIds: string[]; totalPacks?: number; totalBytes?: number }

const VOCAB_TOPIC = /^vocab-topic-/;
export const FALLBACK_BUNDLES: BankBundle[] = [
  { id: "starter", name: "入门版", summary: "一套免费模考加四科高频题，先把题型练熟。", includes: null,
    packIds: ["starter-mock-1", "reading-recent-high", "reading-extra", "writing-task1", "writing-task2", "speaking-part1", "speaking-part2-3", "vocab-ielts-core", "listening-yearly-high-01"] },
  { id: "plus", name: "进阶版", summary: "听力扩到五册，加话题词、同义替换和场景听写，适合系统备考。", includes: "starter",
    packIds: ["listening-yearly-high-02", "listening-yearly-high-03", "listening-yearly-high-04", "listening-yearly-high-05", "vocab-ielts-intermediate", "vocab-paraphrase", "wordlist-spelling"] },
  { id: "full", name: "完整版", summary: "全部九册听力和全部词书，冲高分、刷完整题库。", includes: "plus",
    packIds: ["listening-yearly-high-06", "listening-yearly-high-07", "listening-yearly-high-08", "listening-yearly-high-09", "vocab-ielts-advanced", "vocab-nawl", "vocab-ngsl"] }
];

/** catalog 的 bundles 合法就用它，否则用兜底；兜底把话题词归进阶版，没归档的公开包归完整版（完整版 = 全部） */
export function resolveBundles(catalogBundles: unknown, packs: BankPack[]): BankBundle[] {
  const ok = Array.isArray(catalogBundles) && catalogBundles.length > 0 && catalogBundles.every((b: any) => b && typeof b.id === "string" && Array.isArray(b.packIds));
  if (ok) return (catalogBundles as BankBundle[]).map((b) => ({ ...b, packIds: [...b.packIds] }));
  const out = FALLBACK_BUNDLES.map((b) => ({ ...b, packIds: [...b.packIds] }));
  const plus = out.find((b) => b.id === "plus")!, full = out[out.length - 1];
  for (const p of packs) if (VOCAB_TOPIC.test(p.id) && !plus.packIds.includes(p.id)) plus.packIds.push(p.id);
  const listed = new Set(out.flatMap((b) => b.packIds));
  for (const p of packs) if (!listed.has(p.id)) full.packIds.push(p.id);
  return out;
}

/** 按 includes 链排成 入门 → 进阶 → 完整 的顺序（catalog 顺序不可靠时也对） */
export function orderBundles(bundles: BankBundle[]): BankBundle[] {
  const byId = new Map(bundles.map((b) => [b.id, b]));
  const depth = (b: BankBundle) => { let d = 0, cur: BankBundle | undefined = b; const seen = new Set<string>(); while (cur?.includes && !seen.has(cur.id)) { seen.add(cur.id); cur = byId.get(cur.includes); d++; } return d; };
  return [...bundles].sort((a, b) => depth(a) - depth(b));
}

/** 累计清单：沿 includes 往上展开（先基础档再本档），去重、防环 */
export function expandBundle(bundles: BankBundle[], id: string): string[] {
  const byId = new Map(bundles.map((b) => [b.id, b]));
  const chain: BankBundle[] = []; const seen = new Set<string>();
  for (let cur = byId.get(id); cur && !seen.has(cur.id); cur = cur.includes ? byId.get(cur.includes) : undefined) { seen.add(cur.id); chain.unshift(cur); }
  const ids: string[] = [];
  for (const b of chain) for (const p of b.packIds) if (!ids.includes(p)) ids.push(p);
  return ids;
}

/** 档位大小：十进制 GB/MB，与服务端 totalBytes、官网一致（0.89 GB / 3.27 GB / 5.12 GB） */
export const gb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n > 0 ? `${Math.max(1, Math.round(n / 1e3))} KB` : "0 MB");

// ---------------------------------------------------------------- 内容量（从 catalog 现算）
export interface ContentLine { key: string; label: string; n: number; unit: string }
const wordsOf = (p: BankPack) => { const c = p.counts || {}; const n = c.vocabEntries ?? c.vocabularyWords; if (n) return n; const m = /（([\d,]+)\s*词）/.exec(p.name || ""); return m ? Number(m[1].replace(/,/g, "")) : 0; };
export function contentsOf(packs: BankPack[]): ContentLine[] {
  const acc: Record<string, ContentLine> = {};
  const add = (key: string, label: string, unit: string, n: number) => { if (!n) return; (acc[key] ||= { key, label, n: 0, unit }).n += n; };
  for (const p of packs) {
    const c = p.counts || {}, n = Number(p.unitCount) || 0;
    switch (packCat(p)) {
      case "模考": add("mock", "模考", "套", 1); break;
      case "阅读": add("reading", "阅读", "篇", c.units || n); break;
      case "听力": add("listening", "听力", "篇", c.units || n); break;
      case "写作": add("writing", "写作", "题", c.writingUnits || n); break;
      case "口语": add("speaking", "口语", "话题", c.speakingTopics || n); break;
      case "单词书": add("vocab", "单词", "词", wordsOf(p)); break;
      case "听力词表": add("spelling", "听写", "段", c.spellingUnits || n); break;
      default: break;
    }
  }
  const order = ["mock", "reading", "listening", "writing", "speaking", "vocab", "spelling"];
  return order.filter((k) => acc[k]).map((k) => acc[k]);
}

// ---------------------------------------------------------------- 已装状态
export type Installed = Record<string, string>; // packId → 已装版本
export interface TierInfo {
  bundle: BankBundle; index: number;
  ids: string[]; packs: BankPack[]; own: BankPack[];
  totalBytes: number; contents: ContentLine[];
  /** 累计清单里没装的 / 装了但落后版本的 */
  missing: BankPack[]; outdated: BankPack[];
  needBytes: number; complete: boolean; ownInstalled: number;
}
export interface TierSummary { tiers: TierInfo[]; level: number; partial: TierInfo | null; label: string; installedAny: boolean }

export function tierStatus(bundles: BankBundle[], packs: BankPack[], installed: Installed): TierSummary {
  const byId = new Map(packs.map((p) => [p.id, p]));
  const ordered = orderBundles(bundles);
  const tiers: TierInfo[] = ordered.map((b, index) => {
    const ids = expandBundle(ordered, b.id);
    const list = ids.map((id) => byId.get(id)).filter((p): p is BankPack => !!p && !p.locked);
    const own = b.packIds.map((id) => byId.get(id)).filter((p): p is BankPack => !!p && !p.locked);
    const missing = list.filter((p) => installed[p.id] == null);
    const outdated = list.filter((p) => installed[p.id] != null && String(installed[p.id]) !== String(p.version));
    const totalBytes = Number.isFinite(b.totalBytes) && b.totalBytes! > 0 ? Number(b.totalBytes) : list.reduce((a, p) => a + (p.sizeBytes || 0), 0);
    return {
      bundle: b, index, ids, packs: list, own, totalBytes, contents: contentsOf(list), missing, outdated,
      needBytes: [...missing, ...outdated].reduce((a, p) => a + (p.sizeBytes || 0), 0),
      complete: list.length > 0 && missing.length === 0, ownInstalled: own.filter((p) => installed[p.id] != null).length
    };
  });
  let level = -1;
  for (const t of tiers) { if (t.complete) level = t.index; else break; }
  const next = tiers[level + 1];
  const partial = next && next.ownInstalled > 0 ? next : null;
  const installedAny = packs.some((p) => installed[p.id] != null);
  let label = "还没有安装题包";
  if (level >= 0) label = `已装 ${tiers[level].bundle.name}${partial ? ` + 部分${partial.bundle.name.replace(/版$/, "")}` : ""}`;
  else if (partial) label = `已装部分${partial.bundle.name}`;
  else if (installedAny) label = "已装部分题包";
  return { tiers, level, partial, label, installedAny };
}

export type TierAction = "installed" | "update" | "fill" | "upgrade" | "download" | "unavailable";
/** 每张卡的按钮：已安装 / 更新 / 补齐 / 升级到此档 / 下载 */
export function tierAction(sum: TierSummary, t: TierInfo): TierAction {
  if (!t.packs.length) return "unavailable";
  // 低于当前档的卡只显示「已安装」：它的更新由当前档的「更新」一并完成，三张卡不同时出现更新按钮
  if (t.complete) return t.outdated.length && t.index >= sum.level ? "update" : "installed";
  if (sum.partial === t) return "fill";
  return sum.installedAny ? "upgrade" : "download";
}
/** 低于当前档的卡显示「已包含」 */
export const tierIncluded = (sum: TierSummary, t: TierInfo) => t.index < sum.level;

/** 推荐档：默认入门版 */
export const defaultTier = (bundles: BankBundle[]) => orderBundles(bundles)[0]?.id ?? "starter";

// ---------------------------------------------------------------- 档位进度
export interface TierProgress { state: "idle" | "queued" | "downloading" | "verifying" | "installing" | "paused" | "error"; received: number; total: number; pct: number; speed: number; error: string | null; done: number; count: number }
const ACTIVE = new Set(["queued", "downloading", "verifying", "installing", "paused", "error"]);
/** 主进程给了档位进度就用它；否则用单包任务合计（已是当前版本的包算已完成）。
 *  只有本档新增的包在下载时才算这档在忙：只升级到进阶版时，完整版卡不跟着显示进度 */
export function tierProgress(t: TierInfo, installed: Installed, jobs: Record<string, BankJob>, bs?: BankBundleStatus | null): TierProgress {
  if (bs && ACTIVE.has(bs.state)) {
    const total = bs.total || t.totalBytes;
    return { state: bs.state as TierProgress["state"], received: bs.received, total, pct: total ? Math.min(100, (bs.received / total) * 100) : 0, speed: bs.speed || 0, error: bs.error, done: bs.installedPacks, count: bs.totalPacks || t.packs.length };
  }
  let received = 0, speed = 0, done = 0, error: string | null = null; const states = new Set<string>();
  const own = new Set(t.own.map((p) => p.id));
  for (const p of t.packs) {
    const j = jobs[p.id];
    const cur = installed[p.id] != null && String(installed[p.id]) === String(p.version);
    if (j && ACTIVE.has(j.state)) { if (own.has(p.id)) states.add(j.state); received += j.state === "downloading" || j.state === "paused" || j.state === "error" ? j.received : j.state === "queued" ? 0 : p.sizeBytes; speed += j.state === "downloading" ? j.speed || 0 : 0; if (j.state === "error" && !error) error = j.error; }
    else if (cur || j?.state === "done") { received += p.sizeBytes || 0; done++; }
  }
  const total = t.packs.reduce((a, p) => a + (p.sizeBytes || 0), 0);
  const state: TierProgress["state"] = !states.size ? "idle" : states.has("downloading") ? "downloading" : states.has("installing") ? "installing" : states.has("verifying") ? "verifying" : states.has("queued") ? "queued" : states.has("error") ? "error" : "paused";
  return { state, received, total, pct: total ? Math.min(100, (received / total) * 100) : 0, speed, error, done, count: t.packs.length };
}

/** 首次向导档位卡的一句话内容：第一档列全，高一档只列比上一档多出来的（“入门版全部，再加 …”） */
export function tierLine(t: TierInfo, prev?: TierInfo): string {
  const fmt = (xs: ContentLine[]) => xs.map((c) => `${c.label} ${c.n.toLocaleString("en-US")} ${c.unit}`).join(" · ");
  if (!prev) return fmt(t.contents);
  const before = new Map(prev.contents.map((c) => [c.key, c.n]));
  const more = t.contents.map((c) => ({ ...c, n: c.n - (before.get(c.key) || 0) })).filter((c) => c.n > 0);
  return more.length ? `${prev.bundle.name}全部，再加${fmt(more)}` : `${prev.bundle.name}全部内容`;
}
