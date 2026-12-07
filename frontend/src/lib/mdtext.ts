// AI 文本的轻量 Markdown 渲染与排版规整（无依赖，tools/md-test.mjs 直接测）
/** 模型输出的常见排版毛病先规整一遍：单独一行的冒号/标点并回上一行、行首冒号接回加粗小标题、
 *  加粗后的英文冒号换成中文冒号、冒号写在加粗里面的挪到外面、分隔线去掉、多余空行合并 */
export function tidyAiText(src: string): string {
  const lines = String(src || "").replace(/\r\n?/g, "\n").replace(/ /g, " ").split("\n");
  const out: string[] = [];
  const lastIdx = () => { for (let i = out.length - 1; i >= 0; i--) if (out[i].trim()) return i; return -1; };
  for (let raw of lines) {
    let line = raw.replace(/\s+$/, "");
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(""); continue; }          // --- *** ___
    const t = line.trim();
    const li = lastIdx();
    // 单独一行的标点（“：”“。”“，”等）→ 接回上一行
    if (/^[：:，,。.；;、！!？?）)]+$/.test(t) && li >= 0) { out.length = li + 1; out[li] = out[li].replace(/\s+$/, "") + t.replace(/^:$/, "："); continue; }
    // 行首是冒号：上一行是加粗/标题/以文字结尾的短行 → 合并成“小标题：正文”
    if (/^[：:]\s*\S/.test(t) && li >= 0 && out[li].trim().length <= 40 && !/[。！？.!?：:]$/.test(out[li].trim())) {
      out.length = li + 1; out[li] = out[li].replace(/\s+$/, "") + "：" + t.replace(/^[：:]\s*/, ""); continue;
    }
    line = line
      .replace(/\*\*([^*\n]+?)\s*[：:]\s*\*\*/g, "**$1**：")                         // **强项：** → **强项**：
      .replace(/\*\*([^*\n]+?)\*\*\s*:\s*(?=[一-鿿“「（(\d]|$)/g, "**$1**：")    // **强项**: → **强项**：
      .replace(/\*\*([^*\n]+?)\*\*[ \t]+：/g, "**$1**：")
      .replace(/(\S)：[ \t]+(?=\S)/g, "$1：");                                        // 中文冒号后不留空格
    if (!line.trim() && out.length && !out[out.length - 1].trim()) continue;         // 连续空行只留一个
    out.push(line);
  }
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.join("\n");
}
export function md(src: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const inline = (s: string) => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/\*\*/g, "")                                                              // 没配对的 ** 不显示
    .replace(/\[([^\]]+)\]\(#sentence-(\d+)\)/g, '<a class="sent-link" data-si="$2">$1</a>')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  const out: string[] = []; let list: "ul" | "ol" | null = null; let gap = false;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } gap = false; };
  let table: string[][] | null = null;
  const flushTable = () => { if (!table) return; const rows = table.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c.trim()))); out.push(`<table class="md-t">${rows.map((r, i) => `<tr>${r.map((c) => `<${i ? "td" : "th"}>${inline(c.trim())}</${i ? "td" : "th"}>`).join("")}</tr>`).join("")}</table>`); table = null; };
  for (const line of tidyAiText(src).split(/\n/)) {
    if (/^\s*\|.*\|\s*$/.test(line)) { close(); (table ||= []).push(line.trim().slice(1, -1).split("|")); continue; }
    flushTable();
    const ol = /^\s*(\d+)(?:[.)]\s+|[．、]\s*)(.*)$/.exec(line), ul = /^\s*[-*•·]\s+(.*)$/.exec(line), hd = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    // 整行只有加粗（可带结尾冒号）→ 当小标题
    const bh = /^\s*\*\*([^*]+)\*\*\s*[：:]?\s*$/.exec(line);
    if (ol && ol[2].trim()) {
      // 列表项之间隔了空行也算同一个列表，编号接着排
      if (list !== "ol") { close(); out.push(ol[1] !== "1" ? `<ol start="${Number(ol[1])}">` : "<ol>"); list = "ol"; }
      gap = false; out.push(`<li>${inline(ol[2])}</li>`);
    }
    else if (ul) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } gap = false; out.push(`<li>${inline(ul[1])}</li>`); }
    else if (hd) { close(); out.push(`<h4>${inline(hd[2].replace(/\s*#+\s*$/, "").replace(/[：:]\s*$/, ""))}</h4>`); }
    else if (bh) { close(); out.push(`<h4>${inline(bh[1].replace(/[：:]\s*$/, ""))}</h4>`); }
    else if (!line.trim()) { if (list) gap = true; }
    else if (list && !gap && /^\s{2,}\S/.test(line)) { out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, `<br>${inline(line.trim())}</li>`); } // 列表项的续行
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close(); flushTable();
  return out.join("");
}
/** 纯文本展示的 AI 文字（督学点评）：去掉 Markdown 记号，保留分段 */
export function plainAi(src: string): string {
  return tidyAiText(src)
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/\*\*/g, "")
    .replace(/^\s*[-*•]\s+/gm, "· ")
    .replace(/`([^`]+)`/g, "$1");
}
