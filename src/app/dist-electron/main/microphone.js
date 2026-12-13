import { isTrainerUiPage } from "./updater/hotui-runtime.js"; // localapp: 热更新界面（userData/ui/<版本>/）同样是本应用页面
const CHANNEL = "trainer:speaking-request-microphone-access";
const SETTINGS_CHANNEL = "trainer:speaking-open-microphone-settings";
const MICROPHONE_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
const ui = new URL("../../ui/index.html", import.meta.url);

export function registerMicrophoneAccess({ ipcMain, session, systemPreferences, shell }, platform = process.platform) {
  const devOrigin = URL.parse(process.env.VITE_DEV_SERVER_URL ?? "")?.origin;
  function isTrainerPage(value) {
    const url = URL.parse(value ?? "");
    return !!url && (url.protocol === ui.protocol && url.host === ui.host && url.pathname === ui.pathname ||
      url.origin !== "null" && url.origin === devOrigin || isTrainerUiPage(url.href));
  }

  const isTrainerSender = ({ sender, senderFrame }) =>
    senderFrame === sender.mainFrame && isTrainerPage(senderFrame?.url);

  let pending;
  async function request() {
    if (platform !== "darwin") return { granted: true, status: "not-applicable", openSettings: false };
    try {
      let status = systemPreferences.getMediaAccessStatus("microphone");
      if (status === "not-determined" || pending) {
        pending ??= systemPreferences.askForMediaAccess("microphone").finally(() => { pending = null; });
        if (await pending) status = "granted";
        else status = systemPreferences.getMediaAccessStatus("microphone") === "restricted" ? "restricted" : "denied";
      }
      return { granted: status === "granted", status, openSettings: status === "denied" };
    } catch {
      return { granted: false, status: "unknown", openSettings: false };
    }
  }

  ipcMain.handle(CHANNEL, (event) => {
    if (!isTrainerSender(event)) {
      return { granted: false, status: "invalid-origin", openSettings: false };
    }
    return request();
  });
  ipcMain.handle(SETTINGS_CHANNEL, async (event) => {
    if (!isTrainerSender(event)) return { ok: false, status: "invalid-origin" };
    if (platform !== "darwin") return { ok: false, status: "unsupported" };
    try {
      await shell.openExternal(MICROPHONE_SETTINGS);
      return { ok: true, status: "opened" };
    } catch {
      return { ok: false, status: "unavailable" };
    }
  });

  // 已构建的界面直接调用 getUserMedia 时，也先等系统授权结果。
  if (platform !== "darwin") return;
  const isTrainerFrame = (details) => details.isMainFrame && isTrainerPage(details.requestingUrl);
  session.defaultSession.setPermissionCheckHandler((_contents, permission, _origin, details) =>
    permission !== "media" || isTrainerFrame(details) && details.mediaType === "audio" &&
      systemPreferences.getMediaAccessStatus("microphone") === "granted");
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    if (permission !== "media") return callback(true);
    if (!isTrainerFrame(details) || details.mediaTypes?.length !== 1 || details.mediaTypes[0] !== "audio") return callback(false);
    request().then(({ granted }) => callback(granted));
  });
}
