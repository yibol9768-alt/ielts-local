import fs from "node:fs";
import path from "node:path";

export function prepareMacRelease(stage, frontendPackage) {
  const packageFile = path.join(stage, "package.json");
  const pkg = JSON.parse(fs.readFileSync(packageFile, "utf8"));
  const frontend = JSON.parse(fs.readFileSync(frontendPackage, "utf8"));
  if (pkg.name !== "ielts-trainer" || !/^\d+\.\d+\.\d+$/.test(pkg.version) || pkg.version !== frontend.version) {
    throw new Error("应用和界面的名称或版本不匹配");
  }
  const main = path.join(stage, "dist-electron/main");
  const bridgeFile = path.join(main, "trainerBridge.js");
  const source = fs.readFileSync(bridgeFile, "utf8");
  const bridge = source.replace(/^export const NEW_UI = .*;$/m, "export const NEW_UI = true;");
  if (!bridge.includes("export const NEW_UI = true;")) throw new Error("无法启用新版界面");
  fs.writeFileSync(bridgeFile, bridge);

  const preloadFile = path.join(stage, "dist-electron/preload/index.cjs");
  const preload = fs.readFileSync(preloadFile, "utf8");
  const trainerStart = 'if (process.env.XXGG_UI !== "legacy") {';
  const offset = preload.indexOf(trainerStart);
  if (offset === -1) throw new Error("缺少新版界面的 preload");
  fs.writeFileSync(preloadFile, '"use strict";\n{' + preload.slice(offset + trainerStart.length));

  pkg.main = "dist-electron/main/release.js";
  if (!fs.existsSync(path.join(stage, pkg.main))) throw new Error("缺少 macOS 发布入口");
  delete pkg.author;
  delete pkg.dependencies["electron-updater"];
  fs.writeFileSync(packageFile, JSON.stringify(pkg, null, 2) + "\n");
  for (const relative of ["dist", "dist-electron/assets", "dist-electron/shared", "dist-electron/main/index.js",
    "dist-electron/main/ai/test", "dist-electron/main/ai/API.md", "dist-electron/main/coach/test",
    "dist-electron/main/coach/API.md", "node_modules/electron-updater"]) {
    fs.rmSync(path.join(stage, relative), { recursive: true, force: true });
  }
  return pkg.version;
}
