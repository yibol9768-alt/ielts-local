// 篇目标题对用户的显示：题包里同一篇文章的改编版标题带「（版本二）」「V2」这类内部后缀，用户看不懂。
// 去掉这些后缀；同一科里去掉后重名的（版本一/版本二成对出现），第一篇用原名，其余写「（第 N 套题）」。
// 只有组里至少一篇带版本后缀时才改名，数据里原本就同名的不动。
const VERSION_MARK = /\s*[（(]\s*(?:版本\s*[一二三四五六七八九十\d]+|[Vv]\s*\d+)\s*[)）]|\s+[Vv]\d+(?=\s*(?:[（(]|$))/g;

export const stripVersion = (title) => typeof title === "string"
  ? title.replace(VERSION_MARK, "").replace(/\s{2,}/g, " ").trim() || title.trim()
  : title;

const versionOf = (title) => Number(/版本\s*([一二三四五六七八九十\d]+)/.exec(title)?.[1]?.replace(/./g, (c) => "一二三四五六七八九十".indexOf(c) + 1 || c))
  || Number(/[Vv]\s*(\d+)/.exec(title)?.[1]) || 1;

/** units：[{ id, title }]，原地把 title 换成显示用标题（同名的按版本号、再按 id 编号） */
export function cleanUnitTitles(units) {
  const groups = new Map();
  for (const unit of units) {
    // 「（另一套题）」也是区分同篇不同题的说明，和版本号一起按「第 N 套题」重排
    const clean = stripVersion(unit.title).replace(/\s*[（(]另一套题[)）]$/, "");
    if (!groups.has(clean)) groups.set(clean, []);
    groups.get(clean).push({ unit, version: versionOf(String(unit.title ?? "")) });
  }
  for (const [clean, list] of groups) {
    if (!list.some(({ unit }) => stripVersion(unit.title) !== unit.title)) continue;
    list.sort((a, b) => a.version - b.version || String(a.unit.id).localeCompare(String(b.unit.id)));
    list.forEach(({ unit }, index) => { unit.title = index ? `${clean}（第 ${index + 1} 套题）` : clean; });
  }
  return units;
}
