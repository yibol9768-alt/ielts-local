// 网页版 Service Worker（/web/sw.js，作用域 /web/）。由 vite.config.ts 的 web-shell 插件在构建时填入版本号和核心壳层预缓存清单。
// - 原子版本升级：新版本必须先核验入口 HTML 与本版核心入口清单匹配，并把核心壳层脚本、样式与 PWA 图标完整写入缓存后才激活；
//   任何单项下载失败（503/断网/错误页）都会回滚本次新增缓存并中止安装，上一可用版本与已开练习标签页保持完好。
// - 轻量预缓存 + 按需 stale-while-revalidate：安装阶段只预缓存入口 JS/CSS、vendor-vue 与 manifest/图标，避免弱网首次安装拉爆带宽；
//   懒加载分块（/web/assets/*）与静态图标按访问缓存并在后台静默刷新，激活时保留当前版 + 上一版缓存保护已开标签页。
// - 导航兼容：同时匹配 /web、/web/ 与 /web/index.html。
// - 接口（/web/api/*）、答案、媒体（/v1/media/*）一律不经过这里，照常走网络；绝不清理用户存储。
const VERSION = "__VERSION__";
const PRECACHE = __PRECACHE__;
const SHELL = "ielts-web-shell";
const ASSETS = "ielts-web-assets";
const INDEX = "/web/";
const SHELL_PREFIX = "/web/__shell/";
const SHELL_KEY = SHELL_PREFIX + VERSION;
const META_KEY = "/web/__meta";
const ASSET_SET = new Set(PRECACHE);
const PWA_STATIC_SET = new Set([
  "/web/manifest.webmanifest",
  "/web/icon.svg",
  "/web/icon-192.png",
  "/web/icon-512.png",
  "/web/icon-maskable-512.png",
  "/web/apple-touch-icon.png"
]);
const MAX_LEGACY_KEEP = 400;

function isValidAssetResponse(url, res) {
  if (!res || !res.ok || res.type === "opaque") return false;
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (/\.(?:js|mjs|css)(?:\?|$)/i.test(url) && ct.includes("text/html")) return false;
  if (/\.(?:png|svg|webmanifest)(?:\?|$)/i.test(url) && ct.includes("text/html")) return false;
  return true;
}

function isValidShellHtml(html) {
  if (typeof html !== "string" || !html) return false;
  const refs = new Set();
  // 仅校检 HTML 标签直接引用的入口脚本与样式（避免误扫内联 early.js 中的懒加载 ROUTES 预加载表）
  for (const m of html.matchAll(/(?:src|href)=["'](?:\/web\/|\.\/)?(assets\/[^"'\s<>?#]+\.(?:js|css))["']/g)) {
    refs.add("/web/" + m[1]);
  }
  if (refs.size === 0) return false;
  let hasJs = false;
  for (const ref of refs) {
    if (!ASSET_SET.has(ref)) return false;
    if (ref.endsWith(".js")) hasJs = true;
  }
  return hasJs;
}

async function fetchValidatedShell(cacheMode) {
  const res = await fetch(INDEX, { cache: cacheMode });
  if (!res.ok || res.redirected) throw new Error(`shell status ${res.status}`);
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!ct.includes("text/html")) throw new Error(`shell content-type ${ct}`);
  const html = await res.clone().text();
  if (!isValidShellHtml(html)) throw new Error("shell html does not match precache manifest");
  return res;
}

async function precacheStrict(assets) {
  const added = [];
  try {
    for (let i = 0; i < PRECACHE.length; i += 6) {
      await Promise.all(PRECACHE.slice(i, i + 6).map(async (url) => {
        if (await assets.match(url)) return;
        const r = await fetch(url, { cache: "default" });
        if (!isValidAssetResponse(url, r)) throw new Error(`asset failed ${url} (${r?.status})`);
        await assets.put(url, r);
        added.push(url);
      }));
    }
    return added;
  } catch (err) {
    await Promise.all(added.map((u) => assets.delete(u).catch(() => null)));
    throw err;
  }
}

async function precacheRepair() {
  const assets = await caches.open(ASSETS);
  for (let i = 0; i < PRECACHE.length; i += 6) {
    await Promise.all(PRECACHE.slice(i, i + 6).map(async (url) => {
      if (await assets.match(url)) return;
      try {
        const r = await fetch(url, { cache: "default" });
        if (isValidAssetResponse(url, r)) await assets.put(url, r);
      } catch { /* */ }
    }));
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const shellCache = await caches.open(SHELL);
    const assets = await caches.open(ASSETS);
    const shellRes = await fetchValidatedShell("reload");
    let added = [];
    try {
      added = await precacheStrict(assets);
      await shellCache.put(SHELL_KEY, shellRes);
    } catch (err) {
      await shellCache.delete(SHELL_KEY).catch(() => null);
      await Promise.all(added.map((u) => assets.delete(u).catch(() => null)));
      throw err;
    }
    await self.skipWaiting();
  })());
});

async function readMeta(shellCache) {
  try {
    const r = await shellCache.match(META_KEY);
    if (!r) return null;
    const j = await r.json();
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const shellCache = await caches.open(SHELL);
    const assets = await caches.open(ASSETS);
    const prevMeta = await readMeta(shellCache);
    const currentSet = new Set(PRECACHE.map((u) => new URL(u, self.location.origin).href));
    const existingKeys = await assets.keys();

    let previous = null;
    if (prevMeta?.current && prevMeta.current.version !== VERSION && Array.isArray(prevMeta.current.precache)) {
      // 保护仍打开的上一版标签页：保留上一版核心预缓存与上一版运行时按需缓存的分块（不跨越到更早版本）
      const prevKeep = new Set(prevMeta.current.precache);
      const olderSet = new Set(Array.isArray(prevMeta.previous?.precache) ? prevMeta.previous.precache : []);
      for (const k of existingKeys) {
        const p = new URL(k.url).pathname;
        if (p.startsWith("/web/assets/") && !ASSET_SET.has(p) && !olderSet.has(p) && prevKeep.size < MAX_LEGACY_KEEP) {
          prevKeep.add(p);
        }
      }
      previous = { version: prevMeta.current.version, precache: [...prevKeep] };
    } else if (prevMeta?.current && prevMeta.current.version === VERSION) {
      previous = prevMeta.previous ?? null;
    } else {
      // 首次从旧版（无元数据）迁移：把现有缓存中非本版的旧静态资源记为 previous，保护仍打开的旧标签页至下一次升级
      const legacy = existingKeys
        .map((k) => new URL(k.url).pathname)
        .filter((p) => p.startsWith("/web/assets/") && !ASSET_SET.has(p))
        .slice(0, MAX_LEGACY_KEEP);
      if (legacy.length) previous = { version: "legacy", precache: legacy };
    }

    const nextMeta = { current: { version: VERSION, precache: PRECACHE }, previous };
    await shellCache.put(META_KEY, new Response(JSON.stringify(nextMeta), { headers: { "Content-Type": "application/json" } }));

    // 清理过期的版本外壳与旧版 /web/ 键（保留本版外壳、元数据与口语静态题库）
    const shellKeys = await shellCache.keys();
    await Promise.all(shellKeys.map((k) => {
      const p = new URL(k.url).pathname;
      if (p === INDEX || p === "/web" || (p.startsWith(SHELL_PREFIX) && p !== SHELL_KEY)) return shellCache.delete(k);
      return null;
    }));

    // 仅保留本版 + 上一版清单内资源，清理更早版本的陈旧文件（防止缓存无限增长）
    const keep = new Set(currentSet);
    if (previous && Array.isArray(previous.precache)) {
      for (const u of previous.precache) keep.add(new URL(u, self.location.origin).href);
    }
    await Promise.all(existingKeys.filter((k) => !keep.has(k.url)).map((k) => assets.delete(k)));

    await self.clients.claim();
  })());
});

async function shell(event) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(SHELL_KEY);
  if (cached) return cached;
  // 极端情况（浏览器回收了本版外壳缓存）：回源获取；仅在 HTML 与本版清单一致时写回本版键，避免错配污染
  try {
    const r = await fetch(INDEX, { cache: "no-cache" });
    if (r.ok && !r.redirected) {
      const ct = (r.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html") && isValidShellHtml(await r.clone().text())) {
        event.waitUntil(cache.put(SHELL_KEY, r.clone()).catch(() => null));
      }
    }
    return r;
  } catch {
    return Response.error();
  }
}

async function assetCacheFirst(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  const r = await fetch(request);
  if (isValidAssetResponse(request.url, r)) cache.put(request.url, r.clone()).catch(() => null);
  return r;
}

async function staleWhileRevalidate(event, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(event.request.url);
  const update = fetch(event.request).then(async (r) => {
    if (isValidAssetResponse(event.request.url, r)) {
      await cache.put(event.request.url, r.clone());
    }
    return r;
  });
  if (hit) {
    event.waitUntil(update.catch(() => null));
    return hit;
  }
  return update;
}

async function data(event) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(event.request.url);
  const update = fetch(event.request).then(async (r) => {
    if (r.ok && !(r.headers.get("content-type") || "").toLowerCase().includes("text/html")) {
      await cache.put(event.request.url, r.clone());
    }
    return r;
  });
  if (hit) { event.waitUntil(update.catch(() => null)); return hit; }
  return update;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (req.mode === "navigate" && (p === "/web" || p === "/web/" || p === "/web/index.html")) return event.respondWith(shell(event));
  if (p.startsWith("/web/assets/")) {
    if (ASSET_SET.has(p)) return event.respondWith(assetCacheFirst(req));
    return event.respondWith(staleWhileRevalidate(event, ASSETS));
  }
  if (PWA_STATIC_SET.has(p)) return event.respondWith(staleWhileRevalidate(event, ASSETS));
  if (p === "/web/data/speaking-topics.js") return event.respondWith(data(event));
});

self.addEventListener("message", (event) => {
  if (event.data === "version") event.source?.postMessage({ version: VERSION });
  if (event.data === "precache") event.waitUntil(precacheRepair());
});
