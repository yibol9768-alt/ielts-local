import fs from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { app, utilityProcess } from "electron";
import { LOCAL_TOKEN_HEADER, localAccessHeaders, setLocalPort } from "../localAccess.js";
import { UI_PUBLIC_KEYS } from "../updater/uiKey.js";
import { BackendStore } from "./store.js";
import { backendError } from "./package.js";

const ENTRY = fileURLToPath(new URL("./child.cjs", import.meta.url));
const BUNDLED = path.dirname(path.dirname(ENTRY));
const CANDIDATE_TIMEOUT = 45_000;
const BUNDLED_TIMEOUT = 90_000;
const STABILITY_MS = 750;
const IO_ERRORS = new Set(["ENOSPC", "EDQUOT", "EACCES", "EPERM", "EROFS", "SQLITE_FULL", "SQLITE_READONLY"]);
const PROGRESS = new Set(["plan-progress", "message-chunk", "diagnosis-chunk", "chat-chunk"]);

async function processStopped(pid) {
  try { process.kill(pid, 0); }
  catch (error) { if (error.code === "ESRCH") return true; }
  if (process.platform === "win32") return false;
  // A zombie has closed every file handle but still answers kill(0) until reaped.
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-p", String(pid), "-o", "stat="], { timeout: 1500 }, (error, stdout) => {
      resolve(error?.code === 1 || (!error && /^Z/.test(stdout.trim())));
    });
  });
}

function asError(data) {
  return Object.assign(new Error(data?.message ?? "后台服务异常"), data);
}

class BackendProcess {
  constructor({ dir, hot, services, log }) {
    this.timeoutMs = hot ? CANDIDATE_TIMEOUT : BUNDLED_TIMEOUT;
    this.requests = new Map();
    this.nextId = 0;
    this.closed = false;
    this.expectedExit = false;
    this.child = utilityProcess.fork(ENTRY, [], { serviceName: "IELTS Trainer Backend", stdio: "pipe" });
    this.child.stdout?.resume();
    this.child.stderr?.resume();
    this.bound = Promise.withResolvers();
    this.exited = Promise.withResolvers();
    this.failed = Promise.withResolvers();
    this.failed.promise.catch(() => {});
    this.child.on("exit", (code) => this.finishExit(code));
    this.child.on("error", () => log("backend utility process fatal error"));
    this.child.once("spawn", () => {
      this.pid = this.child.pid;
      if (this.expectedExit) { this.child.kill(); return; }
      log(`backend child spawned: ${hot ? "hot" : "bundled"}`);
      this.child.postMessage({
        kind: "init", dir, hot, userData: app.getPath("userData"), isPackaged: app.isPackaged,
        token: localAccessHeaders()[LOCAL_TOKEN_HEADER]
      });
    });
    this.child.on("message", (msg) => {
      if (!msg || this.closed) return;
      if (msg.kind === "bound" && Number.isInteger(msg.port) && msg.port > 0 && msg.port < 65536) {
        log(`backend listening: ${msg.port}`);
        this.bound.resolve(msg.port);
      } else if (msg.kind === "failed") {
        this.failed.reject(backendError(IO_ERRORS.has(msg.code) ? msg.code : "BACKEND_START_FAILED", "后台服务启动失败"));
      } else if (msg.kind === "crashed") {
        const error = backendError("BACKEND_UNCAUGHT_EXCEPTION", "后台发生未捕获异常");
        this.failed.reject(error);
        if (this.onCrash && !this.expectedExit) {
          this.stop().then(() => this.onCrash(error), (cause) => {
            log(`backend stop failed: ${cause.code}`);
            app.quit();
          });
        }
      } else if (msg.kind === "request" && Object.hasOwn(services, msg.method) && Array.isArray(msg.args)) {
        Promise.resolve().then(() => services[msg.method](...msg.args)).then(
          (value) => this.reply(msg.id, { value }),
          (error) => this.reply(msg.id, { error: { code: error.code, message: error.message,
            retryAfterSeconds: error.retryAfterSeconds, legacy: error.legacy } })
        ).catch(() => {});
      } else {
        const request = this.requests.get(msg.id);
        if (!request) return;
        if (msg.kind === "progress" && PROGRESS.has(msg.channel)) request.emit?.(msg.channel, msg.value);
        if (msg.kind === "result") {
          this.requests.delete(msg.id);
          if (msg.error) request.reject(asError(msg.error));
          else request.resolve(msg.value);
        }
      }
    });
  }

  finishExit(code) {
    if (this.closed) return;
    this.closed = true;
    const error = backendError("BACKEND_EXITED", `后台进程退出 (${code})`);
    this.failed.reject(error);
    this.exited.resolve(code);
    for (const request of this.requests.values()) request.reject(error);
    this.requests.clear();
    if (!this.expectedExit) this.onCrash?.(error);
  }

  reply(id, data) {
    if (!this.closed) this.child.postMessage({ kind: "reply", id, ...data });
  }

  async ready() {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(backendError("BACKEND_START_TIMEOUT", "后台服务启动超时")), this.timeoutMs);
    const deadline = new Promise((_, reject) => timeout.signal.addEventListener("abort", () => reject(timeout.signal.reason), { once: true }));
    const exited = this.failed.promise;
    try {
      const port = await Promise.race([this.bound.promise, deadline, exited]);
      const probe = async () => {
        const response = await fetch(`http://127.0.0.1:${port}/__localapp/backend-ready`, {
          headers: localAccessHeaders(), signal: timeout.signal, redirect: "error", cache: "no-store"
        });
        if (!response.ok || (await response.json())?.data?.ready !== true) {
          throw backendError("BACKEND_NOT_HEALTHY", "后台健康检查失败");
        }
      };
      await Promise.race([(async () => {
        await probe();
        await delay(STABILITY_MS, undefined, { signal: timeout.signal });
        await probe();
      })(), exited, deadline]);
      return port;
    } finally { clearTimeout(timer); }
  }

  call(method, args = [], emit) {
    if (this.closed || this.expectedExit) return Promise.reject(backendError("BACKEND_EXITED", "本地后台服务不可用"));
    const id = ++this.nextId;
    const request = Promise.withResolvers();
    this.requests.set(id, { ...request, emit });
    try { this.child.postMessage({ kind: "call", id, method, args }); }
    catch (error) { this.requests.delete(id); request.reject(error); }
    return request.promise;
  }

  async stop() {
    this.expectedExit = true;
    if (this.closed) return;
    const pid = this.pid ?? this.child.pid;
    this.child.kill();
    // Close all SQLite handles before doing any on-disk recovery. Electron can
    // omit its exit event for a crashed macOS helper, so also check the OS.
    const exited = this.exited.promise.then(() => true);
    if (await Promise.race([exited, delay(2500, false, { ref: false })])) return;
    if (!pid || await processStopped(pid)) { this.finishExit(null); return; }
    if (process.platform !== "win32" && this.child.pid === pid) {
      try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
    if (await Promise.race([exited, delay(2500, false, { ref: false })])) return;
    if (await processStopped(pid)) { this.finishExit(null); return; }
    throw backendError("BACKEND_STOP_TIMEOUT", "旧后台尚未退出，不能恢复数据库");
  }
}

export function createBackendRuntime({ services }) {
  const userData = app.getPath("userData");
  const log = (entry) => {
    console.info(`[backend] ${entry}`);
    try {
      const dir = path.join(userData, "logs");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "backend-update.log");
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 256 * 1024) fs.renameSync(file, file + ".1");
      fs.appendFileSync(file, `${new Date().toISOString()} ${entry}\n`);
    } catch {}
  };
  const store = new BackendStore({ userData, keys: UI_PUBLIC_KEYS, shellVersion: app.getVersion(), log });
  let active = { version: store.bundled, source: "bundled", rolledBack: null };
  let worker;
  let runDir;
  let quitting = false;
  const cleanRun = () => {
    if (!runDir) return;
    try { fs.rmSync(runDir, { recursive: true, force: true }); }
    catch (error) { log(`backend temporary directory cleanup: ${error.code ?? "ERROR"}`); }
    runDir = null;
  };

  async function start() {
    let rolledBack = store.recover("BACKEND_INTERRUPTED_START");
    store.cleanup();
    const { staged, confirmed, bad } = store.read();
    for (const version of new Set([staged, ...confirmed].filter(Boolean))) {
      if (bad.some((entry) => entry.version === version)) continue;
      let trial = false;
      let failedChild;
      try {
        const manifest = store.manifest(version);
        if (!store.compatible(manifest)) continue;
        runDir = await store.prepare(version, manifest);
        const previousSchema = await store.startTrial(version);
        trial = true;
        failedChild = new BackendProcess({ dir: runDir, hot: true, services, log });
        const port = await failedChild.ready();
        store.confirm(version, previousSchema);
        active = { version, source: "hot", rolledBack };
        return activate(failedChild, port);
      } catch (error) {
        const reason = error.code ?? "BACKEND_START_FAILED";
        log(`backend startup rejected ${version}: ${reason}`);
        await failedChild?.stop();
        if (trial || store.read().trial) {
          rolledBack = store.recover(reason) ?? rolledBack;
        } else if (!IO_ERRORS.has(reason)) {
          store.markBad(version, reason);
          rolledBack = version;
        } else {
          log(`backend deferred ${version}: ${reason}`);
        }
        cleanRun();
      }
    }
    active = { version: store.bundled, source: "bundled", rolledBack };
    const child = new BackendProcess({ dir: BUNDLED, hot: false, services, log });
    try { return activate(child, await child.ready()); }
    catch (error) { await child.stop(); throw error; }
  }

  function activate(child, port) {
    worker = child;
    setLocalPort(port);
    log(`backend ready ${active.source} ${active.version}`);
    worker.onCrash = (error) => {
      if (quitting) return;
      cleanRun();
      log(`backend exit ${active.version}: ${error.code}`);
      if (active.source === "hot") {
        // The database has already passed the compatibility gate. Keep live user writes.
        try { store.markBad(active.version, error.code); app.relaunch(); }
        catch (cause) { log(`could not record rollback: ${cause.code ?? "ERROR"}`); }
      }
      app.quit();
    };
    return port;
  }

  let shutdownStarted = false;
  app.on("before-quit", (event) => {
    if (!worker || worker.closed) return;
    event.preventDefault();
    if (shutdownStarted) return;
    shutdownStarted = quitting = true;
    worker.stop().then(() => {
      try { cleanRun(); } catch {}
      app.quit();
    }, (error) => {
      log(`backend stop failed: ${error.code}`);
      app.exit(1);
    });
  });
  return { start, store, active: () => active, call: (...args) => worker.call(...args) };
}
