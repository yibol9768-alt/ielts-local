// 卷面 HTML 清洗：去掉文档外壳、脚本、事件属性、外链；内联样式只保留排版相关（颜色交给主题）
const KEEP_STYLE = /^(border(-collapse|-spacing)?|border-(top|bottom|left|right)(-width|-style)?|width|min-width|max-width|text-align|vertical-align|padding(-\w+)?|margin(-\w+)?|display|white-space|table-layout|line-height|font-weight|font-style|text-decoration)$/;
/** 一律删掉的元素（文档外壳、可执行、可加载外部资源、能改写相对地址的 base） */
const DROP_TAGS = "script,style,title,meta,link,base,iframe,frame,frameset,object,embed,applet";
/** 一律删掉的属性（跳转目标、外链探测、自带 URL 集合等） */
const DROP_ATTRS = ["target", "ping", "rel", "srcset", "imagesrcset", "formaction", "action", "poster", "background", "dynsrc", "lowsrc", "longdesc", "usemap", "srcdoc"];

/** 去掉控制字符（浏览器解析 URL 前也会丢掉 tab/换行，`java\tscript:` 仍是脚本） */
function ctlFree(v: string): string {
  return v.replace(/[\u0000-\u001F\u007F]/g, "").trim();
}
/** 是否带协议头（javascript:/data:/vbscript:/http(s): 等） */
function hasScheme(v: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(ctlFree(v));
}
/**
 * 只允许 `media:` 资源与相对路径。
 * 协议地址（http/https/javascript/data/vbscript/file）与协议相对地址（//host）一律不放行。
 */
export function safeUrl(v?: string | null): boolean {
  if (v == null) return false;
  const u = ctlFree(v);
  if (!u) return false;
  if (/^media:/i.test(u)) return true;
  if (u.startsWith("//")) return false;
  return !hasScheme(u);
}
/** 拆掉元素、只留里面的节点（保留文字） */
function unwrap(el: Element): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}
export function cleanHtml(html?: string | null): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(String(html), "text/html");
  doc.querySelectorAll(DROP_TAGS).forEach((e) => e.remove());
  // 先定元素去留（要在清属性之前，否则 href/src 被清掉就看不出原地址了）
  // 链接：只留页内锚点（#…），其余外链拆成纯文字
  doc.body.querySelectorAll("a").forEach((a) => {
    const href = a.getAttribute("href");
    if (href !== null && !ctlFree(href).startsWith("#")) unwrap(a);
  });
  // 图片：只留 media: 与相对路径，其余整张去掉
  doc.body.querySelectorAll("img").forEach((img) => {
    if (!safeUrl(img.getAttribute("src"))) img.remove();
  });
  // SVG 的 <image>/<use>/<feImage> 同样会拉外部资源
  doc.body.querySelectorAll("image,use,feimage").forEach((el) => {
    for (const name of ["href", "xlink:href"]) {
      const v = el.getAttribute(name);
      if (v !== null && !safeUrl(v)) el.removeAttribute(name);
    }
  });
  doc.body.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith("on") || n === "class" || n === "id" || n.startsWith("data-") && !["data-q"].includes(n)) el.removeAttribute(a.name);
      if (n === "color" || n === "bgcolor" || n === "face") el.removeAttribute(a.name);
      if (DROP_ATTRS.includes(n)) el.removeAttribute(a.name);
      // 任何属性里的脚本/内联数据地址都清掉（href、src、formaction…）
      if (/^(javascript|vbscript|data):/i.test(ctlFree(a.value))) el.removeAttribute(a.name);
    }
    const st = (el as HTMLElement).getAttribute("style");
    if (st) {
      const kept = st.split(";").map((d) => d.trim()).filter(Boolean).filter((d) => KEEP_STYLE.test(d.split(":")[0].trim().toLowerCase()))
        .map((d) => d.replace(/#000(000)?\b|black|rgb\(0,\s*0,\s*0\)/gi, "var(--c-border-strong)"));
      if (kept.length) el.setAttribute("style", kept.join(";")); else el.removeAttribute("style");
    }
    if (el.tagName === "TABLE") el.removeAttribute("border");
    // 任何还会触发资源加载的 src（video/audio/source/track…）都按同一规则过滤
    const src = el.getAttribute("src");
    if (src !== null && !safeUrl(src)) el.removeAttribute("src");
  });
  return doc.body.innerHTML;
}
/** HTML → 纯文本 */
export function htmlText(html?: string | null): string {
  if (!html) return "";
  const d = new DOMParser().parseFromString(String(html), "text/html");
  return (d.body.textContent || "").replace(/\s+/g, " ").trim();
}
