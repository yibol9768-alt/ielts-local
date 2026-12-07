// localapp: 本地版用户目录改名。旧版本仍在运行或目标已存在时保留原目录。
import fs from "node:fs";
import path from "node:path";
import { hostname } from "node:os";

function profileInUse(dir) {
  const lock = path.join(dir, "SingletonLock");
  let owner;
  try { owner = fs.readlinkSync(lock); }
  catch (error) { return error.code !== "ENOENT"; }
  const match = /^(.*)-(\d+)$/.exec(owner);
  if (!match || match[1] !== hostname()) return true;
  try { process.kill(Number(match[2]), 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

export function migrateUserData(appData, target) {
  const legacy = path.join(appData, "xxgg-ielts-local");
  try {
    const source = fs.lstatSync(legacy, { throwIfNoEntry: false });
    if (!source?.isDirectory()) return;
    if (fs.lstatSync(target, { throwIfNoEntry: false })) return;
    if (profileInUse(legacy)) {
      console.warn("旧用户目录正在使用，继续使用旧目录，退出旧版后将重新尝试迁移");
      return legacy;
    }
    fs.renameSync(legacy, target);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn("用户目录迁移未完成", error.code);
      if (fs.existsSync(legacy) && !fs.existsSync(target)) return legacy;
    }
  }
}
