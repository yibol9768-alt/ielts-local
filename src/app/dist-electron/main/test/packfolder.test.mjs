// 题包页的两个本机接口：题包所在磁盘剩余空间（trainer.disk.free）、在文件管理器中显示题包文件夹（trainer.disk.showPacksFolder）。
// 直接跑：node --test localapp/app/dist-electron/main/test/packfolder.test.mjs （不依赖 Electron，shell 用假实现）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { packsDiskSpace, showPacksFolder } from "../packFolder.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "packfolder-"));
const packs = path.join(tmp, "packs");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const fakeShell = () => { const shown = []; return { shown, shell: { showItemInFolder: (p) => shown.push(p) } }; };

test("剩余空间：真实目录读到合理的字节数，和 statfs 一致", async () => {
  fs.mkdirSync(packs, { recursive: true });
  const r = await packsDiskSpace(packs);
  assert.equal(r.ok, true);
  assert.equal(r.path, path.resolve(packs));
  const s = await fs.promises.statfs(packs);
  assert.equal(r.totalBytes, s.blocks * s.bsize);
  assert.ok(r.freeBytes >= 0 && r.freeBytes <= r.totalBytes);
});

test("剩余空间：题包目录还没建时量最近的已存在上级目录", async () => {
  const asked = [];
  const r = await packsDiskSpace(path.join(tmp, "not-yet", "packs"), { statfs: async (p) => { asked.push(p); return { bsize: 4096, bavail: 10, blocks: 100 }; } });
  assert.deepEqual(r, { ok: true, path: path.join(tmp, "not-yet", "packs"), freeBytes: 40960, totalBytes: 409600 });
  assert.deepEqual(asked, [tmp]);
});

test("剩余空间：statfs 失败或数据异常时返回 DISK_INFO_FAILED，不抛异常", async () => {
  const fail = await packsDiskSpace(packs, { statfs: async () => { throw new Error("EIO"); } });
  assert.deepEqual(fail, { ok: false, code: "DISK_INFO_FAILED", error: "读不到磁盘剩余空间" });
  assert.equal((await packsDiskSpace(packs, { statfs: async () => ({ bsize: 4096, bavail: 1, blocks: 0 }) })).code, "DISK_INFO_FAILED");
});

test("显示文件夹：不传 packId 显示题包根目录（没有就先建）", () => {
  const root = path.join(tmp, "fresh", "packs");
  const { shell, shown } = fakeShell();
  assert.deepEqual(showPacksFolder(root, undefined, { shell }), { ok: true, path: root });
  assert.ok(fs.existsSync(root));
  assert.deepEqual(shown, [root]);
});

test("显示文件夹：已安装的题包显示它自己的文件夹", () => {
  fs.mkdirSync(path.join(packs, "starter-mock-1"), { recursive: true });
  const { shell, shown } = fakeShell();
  assert.deepEqual(showPacksFolder(packs, "starter-mock-1", { shell }), { ok: true, path: path.join(packs, "starter-mock-1") });
  assert.deepEqual(shown, [path.join(packs, "starter-mock-1")]);
});

test("显示文件夹：非法编号、路径穿越、没安装的题包都拒绝，且不调用 shell", () => {
  const { shell, shown } = fakeShell();
  for (const bad of ["../etc", "a/b", "..", "/tmp", 42, {}]) assert.equal(showPacksFolder(packs, bad, { shell }).code, "INVALID_PACK_ID", String(bad));
  assert.equal(showPacksFolder(packs, "not-installed-pack", { shell }).code, "PACK_NOT_FOUND");
  assert.deepEqual(shown, []);
});

test("显示文件夹：shell 出错时返回 SHOW_FAILED", () => {
  const shell = { showItemInFolder: () => { throw new Error("no file manager"); } };
  assert.deepEqual(showPacksFolder(packs, undefined, { shell }), { ok: false, code: "SHOW_FAILED", error: "没能打开文件夹" });
});

test("preload 暴露 trainer.disk，主进程注册了对应 IPC，目录是 userData/packs", () => {
  const preload = fs.readFileSync(new URL("../../preload/index.cjs", import.meta.url), "utf8");
  assert.match(preload, /free: \(\) => ipcRenderer\.invoke\("trainer:disk-free"\)/);
  assert.match(preload, /showPacksFolder: \(packId\) => ipcRenderer\.invoke\("trainer:show-packs-folder", packId\)/);
  const bridge = fs.readFileSync(new URL("../trainerBridge.js", import.meta.url), "utf8");
  assert.match(bridge, /ipcMain\.handle\("trainer:disk-free", \(\) => packsDiskSpace\(path\.join\(app\.getPath\("userData"\), "packs"\)\)\)/);
  assert.match(bridge, /ipcMain\.handle\("trainer:show-packs-folder", \(_e, packId\) => showPacksFolder\(path\.join\(app\.getPath\("userData"\), "packs"\), packId, \{ shell \}\)\)/);
});
