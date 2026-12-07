// 卷面 HTML 清洗：去掉文档外壳、脚本、事件属性；内联样式只保留排版相关（颜色交给主题）
const KEEP_STYLE = /^(border(-collapse|-spacing)?|border-(top|bottom|left|right)(-width|-style)?|width|min-width|max-width|text-align|vertical-align|padding(-\w+)?|margin(-\w+)?|display|white-space|table-layout|line-height|font-weight|font-style|text-decoration)$/;
export function cleanHtml(html?: string | null): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(String(html), "text/html");
  doc.querySelectorAll("script,style,title,meta,link,iframe,object,embed").forEach((e) => e.remove());
  doc.body.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith("on") || n === "class" || n === "id" || n.startsWith("data-") && !["data-q"].includes(n)) el.removeAttribute(a.name);
      if (n === "color" || n === "bgcolor" || n === "face") el.removeAttribute(a.name);
    }
    const st = (el as HTMLElement).getAttribute("style");
    if (st) {
      const kept = st.split(";").map((d) => d.trim()).filter(Boolean).filter((d) => KEEP_STYLE.test(d.split(":")[0].trim().toLowerCase()))
        .map((d) => d.replace(/#000(000)?\b|black|rgb\(0,\s*0,\s*0\)/gi, "var(--c-border-strong)"));
      if (kept.length) el.setAttribute("style", kept.join(";")); else el.removeAttribute("style");
    }
    if (el.tagName === "TABLE") el.removeAttribute("border");
  });
  return doc.body.innerHTML;
}
/** HTML → 纯文本 */
export function htmlText(html?: string | null): string {
  if (!html) return "";
  const d = new DOMParser().parseFromString(String(html), "text/html");
  return (d.body.textContent || "").replace(/\s+/g, " ").trim();
}
