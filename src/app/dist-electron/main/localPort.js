// localapp: 本地练习服务的端口。优先用固定端口（默认 28080，可用环境变量 XXGG_LOCAL_PORT 指定），
// 被占用（上次没退干净的残留进程、别的程序）时改用系统分配的空闲端口，不再弹「本地练习服务启动失败」。
// 实际端口通过窗口的 additionalArguments（PORT_ARG）交给 preload，前端的 apiBase 跟着变。
export const DEFAULT_LOCAL_PORT = 28080;
export const PORT_ARG = "--xxgg-local-port=";
const RETRY_CODES = new Set(["EADDRINUSE", "EACCES"]);

export function preferredLocalPort(env = process.env) {
  const n = Number(env?.XXGG_LOCAL_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_LOCAL_PORT;
}

/** 在 host 上监听 port；端口被占用或无权限时退到系统分配的空闲端口。返回实际端口，其他错误照常抛出。 */
export function listenWithFallback(server, host, port, { log = () => {} } = {}) {
  const once = (p) => new Promise((resolve, reject) => {
    const onError = (e) => { server.off("listening", onListening); reject(e); };
    const onListening = () => { server.off("error", onError); resolve(server.address().port); };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(p, host);
  });
  return once(port).catch((e) => {
    if (port === 0 || !RETRY_CODES.has(e?.code)) throw e;
    log(`port ${port} unavailable (${e.code}), using a free port instead`);
    return once(0);
  });
}

/** 渲染进程命令行里的实际端口（preload 里有同样的解析，preload 是 CJS 不能 import 这里）。 */
export function portFromArgv(argv) {
  const hit = (argv || []).find((a) => typeof a === "string" && a.startsWith(PORT_ARG));
  const n = hit ? Number(hit.slice(PORT_ARG.length)) : NaN;
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}
