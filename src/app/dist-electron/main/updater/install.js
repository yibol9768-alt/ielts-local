// Electron waits for the app to exit before running the Windows NSIS helper.
// macOS opens the verified disk image and lets Finder handle the copy to Applications.
import fs from "node:fs";
import path from "node:path";

export class InstallError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "InstallError";
    this.code = code;
    Object.assign(this, extra);
  }
}

function psString(value) { return "'" + String(value).replace(/'/g, "''") + "'"; }

function windowsArgument(value) {
  const text = String(value);
  if (text && !/[\s"]/.test(text)) return text;
  return '"' + text.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

export function windowsHelperScript({ installer, appExe, args = [], resultFile }) {
  return `
$ErrorActionPreference = 'Stop'
$code = 'INSTALL_FAILED'
try {
  $setup = Start-Process -FilePath ${psString(installer)} -ArgumentList '/S' -PassThru
  if (!$setup.WaitForExit(300000) -or $setup.ExitCode -ne 0) { throw 'Installer failed' }
  $code = 'OK'
} catch {
  if ($_.Exception.NativeErrorCode -in @(5, 1223, 1260)) { $code = 'WINDOWS_INSTALL_BLOCKED' }
}
try {
  $info = [System.Diagnostics.ProcessStartInfo]::new()
  $info.FileName = ${psString(appExe)}
  $info.Arguments = ${psString(args.map(windowsArgument).join(" "))}
  $info.UseShellExecute = $false
  $info.WorkingDirectory = [IO.Path]::GetDirectoryName($info.FileName)
  $file = ${psString(resultFile)}
  [IO.File]::WriteAllText($file + '.tmp', '{"code":"' + $code + '"}')
  Move-Item -Force -LiteralPath ($file + '.tmp') -Destination $file
  [void][System.Diagnostics.Process]::Start($info)
} catch {
  [IO.File]::WriteAllText(${psString(resultFile)}, '{"code":"WINDOWS_RELAUNCH_FAILED"}')
}
`.trim();
}

export async function installUpdate({
  platform = process.platform, file, execPath = process.execPath, args = [],
  fsImpl = fs, env = process.env, openPath, scheduleRelaunch, resultFile
}) {
  if (typeof file !== "string" || !file || !fsImpl.existsSync(file)) {
    throw new InstallError("UPDATE_FILE_MISSING", "安装包不存在，请重新下载");
  }
  const installer = path.resolve(file);
  if (platform === "darwin") {
    if (!/\.dmg$/i.test(installer)) throw new InstallError("BAD_ASSET_NAME", "macOS 安装包必须是 .dmg");
    const error = await openPath(installer);
    if (error) throw new InstallError("DMG_OPEN_FAILED", "无法打开磁盘映像，请重试", { fallback: "manual-dmg" });
    return { ok: true, relaunch: false, platform, installer: path.basename(installer), action: "manual-dmg",
      message: "已打开磁盘映像。请退出雅思训练，再把新应用拖入「应用程序」并选择替换。" };
  }
  if (platform !== "win32") return { ok: false, code: "UPDATE_UNSUPPORTED", message: "当前系统请到发布页下载安装包" };
  if (!/\.exe$/i.test(installer) || !/\.exe$/i.test(execPath)) throw new InstallError("BAD_ASSET_NAME", "Windows 安装包必须是 .exe");
  const local = env.LOCALAPPDATA;
  const appExe = local ? path.win32.join(local, "Programs", "IELTS Trainer", "IELTS Trainer.exe") : execPath;
  const ps = path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = windowsHelperScript({ installer, appExe, args, resultFile });
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  try {
    fsImpl.writeFileSync(resultFile, '{"code":"WINDOWS_INSTALL_INTERRUPTED"}', { mode: 0o600 });
    scheduleRelaunch({ execPath: ps, args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded] });
  } catch {
    try { fsImpl.rmSync(resultFile, { force: true }); } catch {}
    throw new InstallError("INSTALL_LAUNCH_FAILED", "无法启动 Windows 安装助手");
  }
  return { ok: true, relaunch: true, platform, installer: path.basename(installer), action: "silent-install" };
}
