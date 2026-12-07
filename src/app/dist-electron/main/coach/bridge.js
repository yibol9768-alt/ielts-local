import { AiError } from "../ai/store.js";
import { CoachService } from "./service.js";

const TODAY_ROUTE = "/today";
const PREFIX = "trainer:coach-";

export function registerCoachBridge({ app, ipcMain, BrowserWindow, Notification }, getBackend) {
  let service;
  const coach = () => {
    const backend = getBackend();
    if (!backend) throw new AiError(503, "COACH_NOT_READY", "本地学习记录还没有就绪");
    return service ??= new CoachService(backend);
  };
  const register = (name, invoke) => ipcMain.handle(PREFIX + name, async (event, payload) => {
    function emit(channel, value) {
      if (!event.sender.isDestroyed()) event.sender.send(PREFIX + channel, value);
    }
    try {
      return await invoke(coach(), payload, emit);
    } catch (error) {
      if (error instanceof AiError) {
        return { ok: false, code: error.code, error: error.message, status: error.status, ...(error.data ? { data: error.data } : {}) };
      }
      return { ok: false, code: "COACH_ERROR", error: "学习计划操作失败，请重试", status: 500 };
    }
  });

  register("get-profile", (coach) => coach.getProfile());
  register("save-profile", (coach, data) => coach.saveProfile(data));
  register("generate-plan", (coach, data, emit) => coach.generatePlan(data, (value) => emit("plan-progress", value)));
  register("get-plan", (coach) => coach.getPlan());
  register("today", (coach) => coach.today());
  register("daily-message", (coach, data, emit) => coach.dailyMessage(data, (value) => emit("message-chunk", value)));
  register("adjust-plan", (coach, data, emit) => coach.adjustPlan(data, (value) => emit("plan-progress", value)));
  register("preview-adjust", (coach, data, emit) => coach.adjustPlan(data, (value) => emit("plan-progress", value), true));
  register("profile-analysis", (coach) => coach.diagnostic.profileAnalysis());
  register("diagnosis-report", (coach, data, emit) => coach.diagnostic.diagnosisReport(data, (value) => emit("diagnosis-chunk", value)));
  register("start-diagnostic", (coach, data) => coach.diagnostic.startDiagnostic(data));
  register("practice-by-type", (coach, data) => coach.diagnostic.practiceByType(data));
  register("chat-history", (coach) => coach.chatHistory());
  register("chat-send", (coach, data, emit) => coach.chatSend(data, (value) => emit("chat-chunk", value)));
  register("chat-clear", (coach) => coach.chatClear());

  function openToday() {
    let win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (!win) {
      app.emit("activate");
      win = BrowserWindow.getAllWindows()[0];
    }
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    const go = () => {
      if (win.isDestroyed()) return;
      const current = win.webContents.getURL();
      if (!current) return;
      const url = new URL(current);
      url.hash = TODAY_ROUTE;
      if (url.href !== current) win.webContents.loadURL(url.href).catch(() => {});
    };
    if (win.webContents.isLoadingMainFrame()) win.webContents.once("did-finish-load", go);
    else go();
  }

  let notification;
  function notify(count) {
    if (!Notification.isSupported()) return false;
    notification = new Notification({ title: "雅思训练 · 每日提醒", body: `今天还有 ${count} 项学习任务，点此打开今天的计划。` });
    notification.on("click", openToday);
    notification.show();
    return true;
  }

  // 也处理系统睡眠后唤醒、提醒时间修改和应用启动晚于提醒时刻。
  function tick() {
    if (!getBackend()) return;
    const instance = coach();
    try {
      instance.checkReminder(notify);
      if (BrowserWindow.getAllWindows().length) {
        instance.primeDailyMessage()?.catch(() => {});
        instance.diagnostic.primeReport()?.catch(() => {});
      }
    } catch {}
  }
  const timer = setInterval(tick, 30_000);
  timer.unref();
  app.once("will-quit", () => clearInterval(timer));
  app.on("browser-window-created", () => setImmediate(tick));
}
