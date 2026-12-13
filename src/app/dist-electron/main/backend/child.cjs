"use strict";
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { registerHooks } = require("node:module");

const port = process.parentPort;
let nextId = 0;
const requests = new Map();
let operations;
let setup = false;

function call(method, args = []) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    requests.set(id, { resolve, reject });
    port.postMessage({ kind: "request", id, method, args });
  });
}

function failure(error) {
  return { message: String(error?.message ?? error), code: error?.code, status: error?.status, data: error?.data };
}

async function start({ dir, hot, userData, isPackaged, token }) {
  if (hot) {
    const sqlite = pathToFileURL(require.resolve("better-sqlite3-multiple-ciphers")).href;
    const root = pathToFileURL(dir + path.sep).href;
    registerHooks({
      resolve(specifier, context, next) {
        if (!context.parentURL?.startsWith(root)) return next(specifier, context);
        if (specifier === "better-sqlite3-multiple-ciphers") return { url: sqlite, shortCircuit: true };
        if (specifier.startsWith("node:")) return next(specifier, context);
        if (!specifier.startsWith("./") && !specifier.startsWith("../")) throw Error("Unsupported backend import");
        const resolved = next(specifier, context);
        if (!resolved.url.startsWith(root)) throw Error("Backend import outside package");
        return resolved;
      }
    });
  }
  const load = (file) => import(pathToFileURL(path.join(dir, file)).href);
  const [{ setBackendAccess }, backend, { CoachService }, { coachOperations }, { AccountError }, { AiError }] = await Promise.all([
    load("localAccess.js"), load("localBackend.js"), load("coach/service.js"),
    load("coach/operations.js"), load("account/api.js"), load("ai/store.js")
  ]);
  setBackendAccess(token);
  const accountCall = async (method, args) => {
    try { return await call(method, args); }
    catch (error) { throw new AccountError(error.code, error.message, error); }
  };
  const result = await backend.startLocalBackend({
    app: { getPath: () => userData, isPackaged },
    getBankConfig: () => call("bank-config"),
    account: {
      aiCredentials: (...args) => accountCall("ai-credentials", args),
      currentSession: () => call("ai-session"),
      retryAccess: (...args) => accountCall("ai-retry-access", args),
      observeAi: (...args) => call("ai-observe", args).catch(() => {})
    }
  });
  if (!result.ok) throw result.error;
  const coach = new CoachService(result.backend, { getDownloadPacks: () => call("coach-catalog") });
  let ticking = false;
  operations = {
    "pack-versions": () => result.backend.packs.list().filter((pack) => pack.dirExists).map((pack) => [pack.packId, Number(pack.version) || 0]),
    "import-pack": ([file]) => backend.importPackFromMenu(file),
    "remember-pack": ([file]) => backend.rememberPickedPack(file),
    "speaking-topics": () => backend.readSpeakingTopics(),
    "sync-auth-change": ([info]) => result.backend.sync?.onAuthStateChanged?.(info),
    coach: async ([name, payload], emit) => {
      try {
        if (!Object.hasOwn(coachOperations, name)) throw Error("Unknown coach operation");
        return await coachOperations[name](coach, payload, emit);
      } catch (error) {
        if (error instanceof AiError) {
          return { ok: false, ...failure(error), error: error.message };
        }
        return { ok: false, code: "COACH_ERROR", error: "学习计划操作失败，请重试", status: 500 };
      }
    },
    "coach-tick": async ([hasWindows]) => {
      if (ticking) return;
      ticking = true;
      try {
        await coach.checkReminder((count) => call("coach-notify", [count]));
        if (hasWindows) await Promise.allSettled([coach.primeDailyMessage(), coach.diagnostic.primeReport()]);
      } finally { ticking = false; }
    }
  };
  port.postMessage({ kind: "bound", port: result.port });
}

port.on("message", async ({ data }) => {
  if (data.kind === "init" && !setup) {
    setup = true;
    try { await start(data); }
    catch (error) {
      port.postMessage({ kind: "failed", code: error.code });
      process.exitCode = 1;
    }
    return;
  }
  if (data.kind === "reply") {
    const request = requests.get(data.id);
    if (!request) return;
    requests.delete(data.id);
    if (data.error) request.reject(Object.assign(new Error(data.error.message), data.error));
    else request.resolve(data.value);
    return;
  }
  if (data.kind !== "call" || !operations || !Object.hasOwn(operations, data.method)) return;
  try {
    const value = await operations[data.method](data.args,
      (channel, value) => port.postMessage({ kind: "progress", id: data.id, channel, value }));
    port.postMessage({ kind: "result", id: data.id, value });
  } catch (error) { port.postMessage({ kind: "result", id: data.id, error: failure(error) }); }
});

// Some macOS versions leave a crashed utility process unreaped and omit its
// Electron exit event. Report JavaScript failures directly before terminating.
process.on("uncaughtException", () => {
  port.postMessage({ kind: "crashed" });
  process.exit(1);
});
process.on("unhandledRejection", (error) => { throw error; });
