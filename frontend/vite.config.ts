import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// localapp: Electron 从 file:// 加载相对资源，打包脚本用 --outDir 指定 ui/。
// 网页版：vite build --mode web（.env.web 设 VITE_WEB=1）→ dist-web/，挂在站点 /web/ 下，目标 iOS Safari 15+。
// 网页版：加主屏幕（PWA）所需的 manifest、图标和 iOS meta；桌面构建不注入
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="204 250 616 568"><path fill="#B5573A" d="M330 262 H694 A110 110 0 0 1 804 372 V604 A110 110 0 0 1 694 714 H470 L366 800 C356 808 342 801 344 788 L356 714 H330 A110 110 0 0 1 220 604 V372 A110 110 0 0 1 330 262 Z"/><path fill="none" stroke="#FBF6EC" stroke-width="30" stroke-linecap="round" stroke-linejoin="round" d="M512 404 C466 372 398 364 330 372 V586 C398 578 466 586 512 618 C558 586 626 578 694 586 V372 C626 364 558 372 512 404 Z"/><path stroke="#FBF6EC" stroke-width="22" stroke-linecap="round" d="M512 404 V610"/></svg>`;
// 网页版首屏字号/字体/theme-color 同步片段（与 public/theme-boot.js 保持一致，避免首帧闪烁）
const PREFS_BOOT_SNIPPET = `(function(){try{var el=document.documentElement,p=JSON.parse(localStorage.getItem("trainer.prefs.v1")||"{}"),t=p.theme||"system",d=t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches),c=d?"#161614":"#F5F3EC";el.dataset.theme=d?"dark":"light";el.dataset.textScale=p.textScale==="large"||p.textScale==="xl"?p.textScale:"regular";el.dataset.readFont=p.readFont==="sans"?"sans":"serif";var ms=document.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<ms.length;i++){var m=ms[i].getAttribute("media")||"";ms[i].setAttribute("content",t==="system"?(/dark/.test(m)?"#161614":/light/.test(m)?"#F5F3EC":c):c);}}catch(e){}})();`;
// 网页版首屏提速（reports/web-followup.md）：
// - src/web/early.js 内联进 HTML（替换 theme-boot.js 这次外链请求），CSP 按内容哈希放行；里面带上“页面 → 代码块”表，
//   打开时立刻预加载当前页面的代码块，并提前发首屏数据合包请求；
// - 生成 /web/sw.js（Service Worker），仅预缓存核心壳层入口与 PWA 图标，懒加载 chunk 按访问 stale-while-revalidate 缓存。
const ROUTE_VIEWS: Record<string, string> = { today: "CoachToday.vue", library: "LibraryView.vue", speaking: "SpeakingView.vue", login: "WebLogin.vue" };
const PWA_SHELL_ASSETS = [
  "/web/manifest.webmanifest",
  "/web/icon.svg",
  "/web/icon-192.png",
  "/web/icon-512.png",
  "/web/icon-maskable-512.png",
  "/web/apple-touch-icon.png"
];

function routeChunks(bundle: Record<string, any>) {
  const chunks = Object.values(bundle).filter((c: any) => c.type === "chunk");
  const entry: any = chunks.find((c: any) => c.isEntry);
  const loaded = new Set<string>([entry?.fileName, ...(entry?.imports ?? [])]);
  const byFile = new Map(chunks.map((c: any) => [c.fileName, c]));
  const out: Record<string, string[]> = {};
  for (const [page, view] of Object.entries(ROUTE_VIEWS)) {
    const top: any = chunks.find((c: any) => c.facadeModuleId?.endsWith("/views/" + view));
    if (!top) continue;
    const files = new Set<string>();
    const walk = (c: any) => {
      if (!c || files.has(c.fileName) || loaded.has(c.fileName)) return;
      files.add(c.fileName);
      for (const css of c.viteMetadata?.importedCss ?? []) files.add(css);
      for (const i of c.imports ?? []) walk(byFile.get(i));
    };
    walk(top);
    out[page] = [...files];
  }
  return out;
}

function coreShellPrecache(bundle: Record<string, any>): string[] {
  const chunks = Object.values(bundle).filter((c: any) => c.type === "chunk");
  const byFile = new Map(chunks.map((c: any) => [c.fileName, c]));
  const entry: any = chunks.find((c: any) => c.isEntry);
  const files = new Set<string>();
  const walk = (c: any) => {
    if (!c || files.has(c.fileName)) return;
    files.add(c.fileName);
    for (const css of c.viteMetadata?.importedCss ?? []) files.add(css);
    for (const dep of c.imports ?? []) walk(byFile.get(dep));
  };
  walk(entry);
  const precache = new Set<string>([...files].map((f) => "/web/" + f));
  for (const u of PWA_SHELL_ASSETS) precache.add(u);
  return [...precache].sort();
}

function webShell(): Plugin {
  let outDir = "dist-web";
  return {
    name: "web-shell",
    configResolved(c) { outDir = c.build.outDir; },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const routes = ctx.bundle ? routeChunks(ctx.bundle as any) : {};
        // 去掉注释行再内联（注释里也有占位符字样），并附加首帧字号/字体/theme-color 同步
        const earlyRaw = readFileSync(new URL("./src/web/early.js", import.meta.url), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n")
          .replace("var ROUTES = __ROUTES__;", `var ROUTES = ${JSON.stringify(routes)};`);
        const early = `${PREFS_BOOT_SNIPPET}\n${earlyRaw}`;
        const sha = createHash("sha256").update(early).digest("base64");
        // 移除可能已有的单色/旧色 theme-color，将浅灰/曜石深色双色 theme-color 置于首帧内联脚本之前，
        // 确保 PREFS_BOOT_SNIPPET 同步执行时可立即覆写手动主题状态栏颜色（零首帧闪烁、无重复标签）
        const themeMetas = `  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#F5F3EC" />\n  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#161614" />`;
        html = html
          .replace(/[ \t]*<meta\s+name="theme-color"[^>]*>\r?\n?/gi, "")
          .replace('<script src="./theme-boot.js"></script>', `${themeMetas}\n  <script>${early}</script>`)
          .replace("script-src 'self'", `script-src 'self' 'sha256-${sha}'`);
        return html.replace("</head>", `  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="雅思训练" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  <link rel="manifest" href="/web/manifest.webmanifest" />
  <link rel="icon" href="/web/icon.svg" type="image/svg+xml" />
  <link rel="icon" type="image/png" sizes="192x192" href="/web/icon-192.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="/web/apple-touch-icon.png" />
</head>`);
      }
    },
    writeBundle(_o, bundle) {
      const allFiles = Object.values(bundle).map((f: any) => f.fileName).filter((f: string) => /^assets\/.*\.(js|css)$/.test(f)).sort();
      const precache = coreShellPrecache(bundle as any);
      const version = createHash("sha256").update(allFiles.join("\n") + "\n" + precache.join("\n")).digest("hex").slice(0, 16);
      const sw = readFileSync(new URL("./src/web/sw.js", import.meta.url), "utf8")
        .replace('"__VERSION__"', JSON.stringify(version)).replace("__PRECACHE__", JSON.stringify(precache));
      writeFileSync(join(_o.dir ?? outDir, "sw.js"), sw);
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "icon.svg", source: icon });
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify({
        id: "/web/",
        name: "雅思训练 · IELTS Trainer",
        short_name: "雅思训练",
        description: "听读写说全科雅思机考、精读、FSRS 背词与学习计划工作台",
        start_url: "/web/",
        scope: "/web/",
        display: "standalone",
        orientation: "portrait-primary",
        background_color: "#F5F3EC",
        theme_color: "#F5F3EC",
        lang: "zh-CN",
        icons: [
          { src: "/web/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/web/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/web/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "/web/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }
        ]
      }) });
    }
  };
}

export default defineConfig(({ mode }) => ({
  base: mode === "web" ? "/web/" : "./",
  plugins: mode === "web" ? [vue(), webShell()] : [vue()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: mode === "web" ? "dist-web" : "dist",
    emptyOutDir: true,
    target: mode === "web" ? ["safari15", "chrome100"] : "chrome130",
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/vue/") || id.includes("/node_modules/@vue/") || id.includes("/node_modules/vue-router/")) {
            return "vendor-vue";
          }
        }
      }
    }
  },
  server: { port: 5178, strictPort: true }
}));
