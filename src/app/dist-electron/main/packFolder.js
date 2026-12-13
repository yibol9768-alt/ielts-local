// localapp: 题包页用的两个本机接口（包 C 的按钮）：题包所在磁盘的剩余空间、在系统文件管理器里显示题包文件夹。
// 只针对应用自己的题包目录（userData/packs），渲染层不能传任意路径进来。
import fs from "node:fs";
import path from "node:path";
import { PACK_ID_RE } from "./pack/format.js";

// 目录还没建（从没装过题包）时往上找最近的已存在目录，量的是同一块磁盘
function existingAncestor(dir, exists) {
  let cur = path.resolve(dir);
  while (!exists(cur)) { const up = path.dirname(cur); if (up === cur) return null; cur = up; }
  return cur;
}

/** → { ok:true, path, freeBytes, totalBytes } 或 { ok:false, code:"DISK_INFO_FAILED", error } */
export async function packsDiskSpace(packsDir, { statfs = fs.promises.statfs, exists = fs.existsSync } = {}) {
  try {
    const at = existingAncestor(packsDir, exists);
    if (!at) throw new Error("no existing directory");
    const s = await statfs(at);
    const bsize = Number(s.bsize);
    const freeBytes = Number(s.bavail) * bsize, totalBytes = Number(s.blocks) * bsize;
    if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes) || freeBytes < 0 || totalBytes <= 0) throw new Error("bad statfs");
    return { ok: true, path: path.resolve(packsDir), freeBytes, totalBytes };
  } catch (e) {
    return { ok: false, code: "DISK_INFO_FAILED", error: "读不到磁盘剩余空间" };
  }
}

/**
 * 在系统文件管理器里显示题包文件夹。packId 省略：显示题包根目录；给了：显示这个题包的文件夹（须已安装）。
 * → { ok:true, path } 或 { ok:false, code, error }；code 为 INVALID_PACK_ID / PACK_NOT_FOUND / SHOW_FAILED
 */
export function showPacksFolder(packsDir, packId, { shell, exists = fs.existsSync, mkdir = (d) => fs.mkdirSync(d, { recursive: true }) } = {}) {
  const root = path.resolve(packsDir);
  let target = root;
  if (packId !== undefined && packId !== null && packId !== "") {
    if (typeof packId !== "string" || !PACK_ID_RE.test(packId)) return { ok: false, code: "INVALID_PACK_ID", error: "题包编号不正确" };
    target = path.join(root, packId);
    if (path.dirname(target) !== root || !exists(target)) return { ok: false, code: "PACK_NOT_FOUND", error: "这个题包没有安装在本机" };
  } else if (!exists(root)) mkdir(root);
  try { shell.showItemInFolder(target); return { ok: true, path: target }; }
  catch { return { ok: false, code: "SHOW_FAILED", error: "没能打开文件夹" }; }
}
