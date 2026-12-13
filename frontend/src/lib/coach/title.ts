// 篇目标题显示：题包里改编版的标题带「（版本二）」「V2」这类内部后缀，界面上去掉（主进程 coach/titles.js 同一规则，
// 新生成的计划在主进程里就已去重编号；这里兜住已经存下的旧计划和题库里直接读出的英文标题）。
const VERSION_MARK = /\s*[（(]\s*(?:版本\s*[一二三四五六七八九十\d]+|[Vv]\s*\d+)\s*[)）]|\s+[Vv]\d+(?=\s*(?:[（(]|$))/g;

export function stripVersion(title: string): string;
export function stripVersion(title: string | undefined | null): string | undefined | null;
export function stripVersion(title: string | undefined | null) {
  if (typeof title !== "string") return title;
  return title.replace(VERSION_MARK, "").replace(/\s{2,}/g, " ").trim() || title.trim();
}

const versionOf = (title: string) => Number(/版本\s*([一二三四五六七八九十\d]+)/.exec(title)?.[1]?.replace(/./g, (c) => String("一二三四五六七八九十".indexOf(c) + 1 || c)))
  || Number(/[Vv]\s*(\d+)/.exec(title)?.[1]) || 1;

/**
 * 题库列表、错题本用的篇名（与主进程 coach/titles.js 的 cleanUnitTitles 同一规则）：
 * 中文名去掉「（版本二）」后重名的，第一篇用原名，其余写「（第 N 套题）」；英文名只去掉「V2」。
 * 同一篇出现在多个专辑里按 id 只算一次。原地修改，返回同一数组。
 */
export function cleanUnitTitles<T extends { id: string | number; title?: string | null; titleZh?: string | null }>(units: T[]): T[] {
  const byId = new Map<string, T[]>();
  for (const u of units) { const k = String(u.id); (byId.get(k) || byId.set(k, []).get(k)!).push(u); }
  const groups = new Map<string, { id: string; raw: string; version: number }[]>();
  for (const [id, list] of byId) {
    const raw = String(list[0].titleZh ?? "");
    if (!raw) continue;
    const clean = stripVersion(raw).replace(/\s*[（(]另一套题[)）]$/, "");
    (groups.get(clean) || groups.set(clean, []).get(clean)!).push({ id, raw, version: versionOf(raw) });
  }
  const zh = new Map<string, string>();
  for (const [clean, list] of groups) {
    if (!list.some((x) => stripVersion(x.raw) !== x.raw)) continue;
    list.sort((a, b) => a.version - b.version || a.id.localeCompare(b.id));
    list.forEach((x, i) => zh.set(x.id, i ? `${clean}（第 ${i + 1} 套题）` : clean));
  }
  for (const [id, list] of byId) for (const u of list) {
    if (zh.has(id)) u.titleZh = zh.get(id)!;
    if (typeof u.title === "string") u.title = stripVersion(u.title);
  }
  return units;
}
