import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipReader } from "../pack/zip.js";
import { GITHUB_REPO, normalizeVersion } from "../update.js";
import { isAllowedAssetUrl, originOf, sha256File } from "../updater/download.js";
import { normalizeUiVersion } from "../updater/hotui.js";

export const RELEASE_TAG = "backend-latest";
export const MANIFEST_NAME = "backend-manifest.json";
export const GITHUB_BASE = `https://github.com/${GITHUB_REPO}/releases/download/${RELEASE_TAG}/`;
export const MAX_ZIP = 12 * 1024 * 1024;
const MAX_UNPACKED = 24 * 1024 * 1024;
const MAX_FILES = 300;
const ROOT_FILES = new Set([
  "localBackend.js", "learningCore.js", "localAccess.js", "localPort.js", "speakingStore.js", "httpRange.js",
  "vocabContent.js", "sentencePrompts.js", "vocabStore.js", "studyStore.js", "fsrs.js",
  "bankConfigStore.js"
]);
const REQUIRED = ["localBackend.js", "localAccess.js", "coach/operations.js", "account/api.js"];
const BAD_NAMES = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i;
const REDIRECT = new Set([301, 302, 303, 307, 308]);

export function backendError(code, message) { return Object.assign(new Error(message), { code }); }

export function allowedFile(name) {
  if (ROOT_FILES.has(name) || name === "pack/speaking-tags.json") return true;
  return /^(?:ai|coach|pack|account)\/[a-zA-Z][a-zA-Z0-9-]*\.js$/.test(name) &&
    !BAD_NAMES.test(path.posix.basename(name)) && !["coach/bridge.js"].includes(name);
}

export function backendVersion(value) {
  return typeof value === "string" && /^\d{1,6}(?:\.\d{1,6}){3}$/.test(value) &&
    normalizeUiVersion(value) === value && value.split(".").every((part) => String(Number(part)) === part) ? value : null;
}

function payload(m) {
  return Buffer.from(JSON.stringify([
    "ielts-trainer-backend-manifest/v1", m.schema, m.version, m.minShell, m.file, m.size, m.sha256,
    m.keyId, m.publishedAt, m.notes ?? ""
  ]));
}

export function signBackendManifest(input, privateKey, keyId) {
  const manifest = { ...input, keyId };
  return { ...manifest, signature: crypto.sign(null, payload(manifest), privateKey).toString("base64") };
}

export function verifyBackendManifest(m, keys) {
  if (!m || m.schema !== 1 || !backendVersion(m.version) || !normalizeVersion(m.minShell) ||
    normalizeVersion(m.minShell) !== m.minShell || m.file !== `backend-${m.version}.zip` ||
    typeof m.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(m.sha256) ||
    !Number.isInteger(m.size) || m.size < 1 || m.size > MAX_ZIP ||
    typeof m.publishedAt !== "string" || !Number.isFinite(Date.parse(m.publishedAt)) ||
    (m.notes != null && (typeof m.notes !== "string" || m.notes.length > 4000)) ||
    typeof m.keyId !== "string" || typeof m.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(m.signature)) {
    throw backendError("BACKEND_MANIFEST_INVALID", "后台更新清单格式无效");
  }
  const key = Object.hasOwn(keys, m.keyId) && keys[m.keyId];
  if (!key || !crypto.verify(null, payload(m), key, Buffer.from(m.signature, "base64"))) {
    throw backendError("BACKEND_SIGNATURE_INVALID", "后台更新签名无效");
  }
  return m;
}

export async function extractBackend(zip, destination) {
  const reader = new ZipReader(zip);
  try {
    await reader.open();
    const names = new Set();
    let bytes = 0;
    for (const [name, entry] of reader.entries) {
      if (!allowedFile(name) || names.has(name.toLowerCase()) || !Number.isSafeInteger(entry.usize) || entry.usize < 0) {
        throw backendError("BACKEND_PACKAGE_INVALID", "后台更新包含不允许的文件");
      }
      names.add(name.toLowerCase());
      bytes += entry.usize;
    }
    if (names.size > MAX_FILES || bytes > MAX_UNPACKED || !REQUIRED.every((name) => reader.has(name))) {
      throw backendError("BACKEND_PACKAGE_INVALID", "后台包文件不完整或超过限制");
    }
    for (const name of reader.entries.keys()) {
      const target = path.join(destination, name);
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await pipeline(await reader.stream(name, { maxBytes: MAX_UNPACKED }), fs.createWriteStream(target, { flags: "wx", mode: 0o600 }));
    }
    // 固定模块格式，清单和 ZIP 均不能提供 package.json 或 node_modules。
    await fsp.writeFile(path.join(destination, "package.json"), '{"type":"module"}\n', { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (["ENOSPC", "EDQUOT", "EACCES", "EPERM", "EROFS"].includes(error.code)) throw error;
    throw backendError("BACKEND_PACKAGE_INVALID", "后台包解压验证失败");
  } finally {
    await reader.close();
  }
}

export async function verifyArchive(file, manifest) {
  const stat = await fsp.lstat(file);
  if (!stat.isFile() || stat.size !== manifest.size || await sha256File(file) !== manifest.sha256) {
    throw backendError("BACKEND_SHA256_MISMATCH", "后台包大小或 SHA-256 不一致");
  }
}

export async function requestBackend(url, { bank, accessCode, fetchImpl, signal }) {
  for (let hop = 0; hop <= 5; hop++) {
    if (!isAllowedAssetUrl(url, { bankSourceUrl: bank })) throw backendError("BACKEND_BAD_URL", "后台更新地址不受支持");
    const headers = { "User-Agent": "ielts-trainer-backend" };
    if (accessCode && bank && originOf(url) === originOf(bank)) headers["X-Access-Code"] = accessCode;
    const response = await fetchImpl(url, { redirect: "manual", cache: "no-store", headers, signal });
    if (!REDIRECT.has(response.status)) {
      if (response.ok && response.body) return response.body;
      await response.body?.cancel();
      throw backendError("BACKEND_HTTP_ERROR", `后台更新源返回 HTTP ${response.status}`);
    }
    const next = response.headers.get("location");
    await response.body?.cancel();
    if (!next) break;
    url = new URL(next, url).href;
  }
  throw backendError("BACKEND_HTTP_ERROR", "后台更新重定向无效");
}

export async function readManifest(body) {
  const chunks = [];
  let received = 0;
  for await (const chunk of body) {
    received += chunk.length;
    if (received > 64 * 1024) throw backendError("BACKEND_MANIFEST_INVALID", "后台更新清单超过大小限制");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw backendError("BACKEND_MANIFEST_INVALID", "后台更新清单无法读取"); }
}

export async function downloadArchive(body, file, size, onProgress) {
  let received = 0;
  let last = 0;
  await pipeline(body, new Transform({
    transform(chunk, _encoding, done) {
      received += chunk.length;
      if (received > size) return done(backendError("BACKEND_SHA256_MISMATCH", "后台包超过清单大小"));
      if (received === size || Date.now() - last >= 150) {
        last = Date.now();
        onProgress({ received, total: size, percent: Math.round(received / size * 100) });
      }
      done(null, chunk);
    }
  }), fs.createWriteStream(file, { flags: "wx", mode: 0o600 }));
}
