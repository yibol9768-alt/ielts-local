// 练习页（阅读听力做题 / 解析、写作 / 写作复盘）的“退出 / 返回”目标：按来源回到原来的页面。
// 来源判断顺序：
//   1. 真实的上一页：练习页在 beforeRouteEnter 里调用 rememberOrigin(to, from) 记下；刷新页面后改看
//      vue-router 记在 history.state.back 的上一页。从「计划」页任务、题库、报告里点进来时最准；
//   2. 地址里的 ?from=（today / plan / stats / diagnosis / library / writing / history / coach）——
//      页面之间互跳（交卷后进解析、解析里“再做一次”）时上一页是练习页本身，靠它接力；
//   3. 都没有：做题回题库，写作回写作。
import type { RouteLocationNormalized, RouteLocationNormalizedLoaded } from "vue-router";

export type BackKey = "today" | "plan" | "stats" | "library" | "writing" | "coach";

const LABEL: Record<BackKey, string> = { today: "今天", plan: "计划", stats: "报告", library: "题库", writing: "写作", coach: "教练" };

// ?from= 取值 → 页面与默认地址
const FROM: Record<string, { key: BackKey; path: string }> = {
  today: { key: "today", path: "/today" },
  plan: { key: "plan", path: "/plan" },
  stats: { key: "stats", path: "/stats" },
  report: { key: "stats", path: "/stats" },
  records: { key: "stats", path: "/stats?tab=records" },
  mistakes: { key: "stats", path: "/stats?tab=mistakes" },
  diagnosis: { key: "stats", path: "/diagnosis" },
  ability: { key: "stats", path: "/diagnosis" },
  library: { key: "library", path: "/library" },
  writing: { key: "writing", path: "/writing" },
  history: { key: "writing", path: "/writing?view=history" },
  coach: { key: "coach", path: "/coach" }
};

// 上一页地址 → from 取值（只认这些 app 页；练习页之间互跳不算来源）
function fromPath(path: string): string | null {
  const [p, q = ""] = path.split("?");
  switch (p) {
    case "/today": case "/": return "today";
    case "/plan": return "plan";
    case "/stats": return /(^|&)tab=ability\b/.test(q) ? "ability" : /(^|&)tab=records\b/.test(q) ? "records" : /(^|&)tab=mistakes\b/.test(q) ? "mistakes" : "stats";
    case "/diagnosis": return "diagnosis";
    case "/library": return "library";
    case "/writing": return /(^|&)view=history\b/.test(q) ? "history" : "writing";
    case "/coach": return "coach";
    default: return null;
  }
}

export interface BackTarget {
  key: BackKey;
  /** 接力用的 ?from= 取值：从当前练习页再跳到别的练习页时带上 */
  from: string;
  /** 页面名：今天 / 计划 / 报告 / 题库 / 写作 / 教练 */
  name: string;
  /** 按钮文案：返回今天 … */
  text: string;
  /** 目标地址（含原来的查询参数，例如题库的 albumId） */
  to: string;
}

let origin: { to: string; from: string } | null = null;
/** 在练习页的 beforeRouteEnter 里调用：记下真实的上一页 */
export function rememberOrigin(to: RouteLocationNormalized, from: RouteLocationNormalized) {
  origin = from.matched.length ? { to: to.fullPath, from: from.fullPath } : null;
}

function prevPath(route: RouteLocationNormalizedLoaded): string | null {
  if (origin && origin.to === route.fullPath) return origin.from;
  try {
    const st = window.history.state as { back?: unknown; current?: unknown } | null;
    return st && st.current === route.fullPath && typeof st.back === "string" ? st.back : null;
  } catch { return null; }
}

export function backTarget(route: RouteLocationNormalizedLoaded, fallback: "library" | "writing"): BackTarget {
  const prev = prevPath(route);
  const viaHistory = prev ? fromPath(prev) : null;
  const q = route.query.from ? String(route.query.from) : "";
  const from = viaHistory || (FROM[q] ? q : fallback);
  const f = FROM[from];
  let to = viaHistory && prev ? prev : f.path;
  // 题库：没有记下原地址时，用做题页带着的 albumId 回到同一个专辑
  if (f.key === "library" && to === "/library" && route.query.albumId) to = `/library?albumId=${encodeURIComponent(String(route.query.albumId))}`;
  return { key: f.key, from, name: LABEL[f.key], text: `返回${LABEL[f.key]}`, to };
}
