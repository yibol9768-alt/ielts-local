#!/usr/bin/env node
// 题库服务的本地 mock（按 BANKSERVER_PLAN.md v1 接口），只用于前端开发与验收。
//   node tools/mock-bank.mjs <bankDir> [--port 28090] [--rate <KB/s>]
// <bankDir>/bank.json: { packs: [{ id, version, file, name, description, category, access: "public"|"code", codes?: [] }] }
// 接口：GET /v1/catalog；GET /v1/packs/{id}/{version}.ieltspack（Range、ETag）；access=code 的包需 X-Access-Code。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const args = process.argv.slice(2);
const dir = path.resolve(args[0] || ".");
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const port = Number(opt("port", 28090));
const rate = Number(opt("rate", 0)) * 1024; // 限速，方便看下载进度

const cfg = JSON.parse(fs.readFileSync(path.join(dir, "bank.json"), "utf8"));
const hashCache = new Map();
function sha256(file) {
  const st = fs.statSync(file);
  const k = `${file}:${st.size}:${st.mtimeMs}`;
  if (!hashCache.has(k)) hashCache.set(k, crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
  return hashCache.get(k);
}
function packFile(p) { return path.resolve(dir, p.file); }
function canSee(p, code) { return p.access !== "code" || (code && (p.codes || []).includes(code)); }

function log(...a) { console.log(new Date().toISOString(), ...a); }

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const code = req.headers["x-access-code"] || "";
  // 与真实 bankserver 一致：没带码只列 public；带了错码 → 403 bad_access_code（--legacy-locked 时沿用旧行为：显示为 locked）
  const allCodes = new Set(cfg.packs.flatMap((p) => p.codes || []));
  if (code && !allCodes.has(code) && !args.includes("--legacy-locked")) { res.writeHead(403, { "Content-Type": "application/json" }); log("bad code", url.pathname); return res.end(JSON.stringify({ error: "bad_access_code" })); }
  if (url.pathname === "/v1/catalog") {
    const packs = cfg.packs.filter((p) => args.includes("--legacy-locked") || canSee(p, code)).map((p) => {
      const f = packFile(p); const st = fs.statSync(f);
      const base = { id: p.id, name: p.name, description: p.description || "", category: p.category, version: String(p.version),
        sizeBytes: st.size, unitCount: p.unitCount ?? null, updatedAt: p.updatedAt || st.mtime.toISOString(), access: p.access || "public" };
      if (!canSee(p, code)) return { ...base, locked: true, sha256: null };
      return { ...base, sha256: p.sha256Override || sha256(f) }; // sha256Override：验收“校验失败”用
    });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    log("catalog", code ? "(code)" : "");
    return res.end(JSON.stringify({ packs }));
  }
  const m = /^\/v1\/packs\/([^/]+)\/([^/]+)\.ieltspack$/.exec(url.pathname);
  if (m) {
    const p = cfg.packs.find((x) => x.id === m[1] && String(x.version) === m[2]);
    if (!p) { res.writeHead(404); return res.end("not found"); }
    if (!canSee(p, code)) { res.writeHead(403, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: "ACCESS_CODE_REQUIRED" })); }
    const f = packFile(p); const size = fs.statSync(f).size; const etag = `"${sha256(f)}"`;
    const base = { "Content-Type": "application/octet-stream", "Accept-Ranges": "bytes", ETag: etag };
    let start = 0, end = size - 1, status = 200;
    const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if (r) { start = Number(r[1]); if (r[2]) end = Math.min(Number(r[2]), size - 1); if (start >= size) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); return res.end(); } status = 206; }
    res.writeHead(status, { ...base, "Content-Length": end - start + 1, ...(status === 206 ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) });
    log("pack", p.id, p.version, `${start}-${end}`);
    const stream = fs.createReadStream(f, { start, end, highWaterMark: 64 * 1024 });
    if (!rate) return stream.pipe(res);
    stream.on("data", (chunk) => { stream.pause(); res.write(chunk); setTimeout(() => stream.resume(), (chunk.length / rate) * 1000); });
    stream.on("end", () => res.end());
    res.on("close", () => stream.destroy());
    return;
  }
  res.writeHead(404); res.end("not found");
}).listen(port, "127.0.0.1", () => log(`mock bank on http://127.0.0.1:${port} dir=${dir}`));
