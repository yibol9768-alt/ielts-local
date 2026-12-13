// 生词模块会话归属、代次守卫与受保护请求辅助（仅负责词汇数据归属、会话生命周期与正常退出提交，不存个人明文到共享存储）
// 边界说明：后续离线持久队列与日志幂等去重可复用 VocabSessionContext、vocabRequest 与生命周期钩子，
// 任何离线存储/去重层都必须按 owner/accountId 严格隔离，不得将跨账号明文写入共享 localStorage。
import { reactive, watch } from "vue";
import { API_BASE, ApiError, api } from "../api";
import { authState, registerBeforeLogout } from "../auth";
import {
  ACCOUNT_MISMATCH_EVENT,
  AUTH_EXPIRED_EVENT,
  EXPECTED_ACCOUNT_HEADER,
  IS_WEB,
  WEB_API,
  getExpectedAccountId,
  requestId,
  webFetch
} from "../../web/session";
import { invalidateSeeds } from "../../web/prefetch";

export interface DesktopVocabMeta {
  accountSwitchSeq?: number | null;
  authGeneration?: number | null;
  boundAccountId?: string | null;
  pendingOfflineAccountId?: string | null;
  trustedAccountId?: string | null;
}

export interface VocabSessionContext {
  epoch: number;
  /** "acct:<id>" | "guest" | null（尚未初始化或未绑定的离线/单测态） */
  owner: string | null;
  accountId: string | null;
  desktopMeta: DesktopVocabMeta | null;
}

export interface VocabLifecycleHandlers {
  onBeforeLogout?: (ctx: VocabSessionContext | null) => void;
  onSessionReset?: (reason: string, nextAccountId: string | null) => void;
  onSessionExpired?: (accountId: string | null) => void;
  onSameAccountResume?: (accountId: string) => void;
  onOnline?: () => void;
}

function normalizeId(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" && !Number.isInteger(raw)) return null;
  const s = String(raw).trim();
  return s ? s : null;
}

function metaAccountIdOf(meta: DesktopVocabMeta | null | undefined): string | null {
  if (!meta) return null;
  return (
    normalizeId(meta.trustedAccountId) ??
    normalizeId(meta.boundAccountId) ??
    normalizeId(meta.pendingOfflineAccountId)
  );
}

export const vocabSession = reactive({
  epoch: 0,
  owner: null as string | null,
  accountId: null as string | null,
  staleTab: false
});

let cachedMeta: { epoch: number; meta: DesktopVocabMeta } | null = null;
let lastObservedOwner: string | null = null;
let lastObservedAccountId: string | null = null;
let expiredAccountId: string | null = null;
let lifecycleHandlers: VocabLifecycleHandlers = {};

export function configureVocabLifecycle(handlers: VocabLifecycleHandlers) {
  lifecycleHandlers = handlers;
}

function getCachedMetaForEpoch(epoch: number): DesktopVocabMeta | null {
  if (!cachedMeta || cachedMeta.epoch !== epoch) return null;
  return cachedMeta.meta;
}

export function getExpiredVocabAccountId(): string | null {
  return expiredAccountId;
}

export function clearCachedVocabMeta() {
  cachedMeta = null;
}

/** 解析当前实时的词汇归属身份（不读写共享明文，仅核对内存 authState / Web 预期账号 / 桌面 _kvMeta） */
export function resolveLiveVocabIdentity(): { owner: string | null; accountId: string | null } {
  const st = authState.status;
  if (IS_WEB) {
    if (st === "signedIn" || st === "offline") {
      const id = normalizeId(authState.user?.id) ?? normalizeId(getExpectedAccountId());
      if (id) return { owner: `acct:${id}`, accountId: id };
      return { owner: null, accountId: null };
    }
    if (st === "expired") return { owner: "expired", accountId: null };
    if (st === "guest") return { owner: "guest", accountId: null };
    // st === "checking"：尊重已注册的 Web expectedAccountProvider（兼容仅通过 session provider 驱动的上下文）
    const pid = normalizeId(getExpectedAccountId());
    if (pid) return { owner: `acct:${pid}`, accountId: pid };
    return { owner: null, accountId: null };
  }

  // Desktop
  if (st === "signedIn" || st === "offline") {
    const id = normalizeId(authState.user?.id);
    if (id) return { owner: `acct:${id}`, accountId: id };
    const meta = getCachedMetaForEpoch(vocabSession.epoch);
    const metaId = metaAccountIdOf(meta);
    if (metaId) return { owner: `acct:${metaId}`, accountId: metaId };
    return { owner: null, accountId: null };
  }
  if (st === "expired") return { owner: "expired", accountId: null };
  if (st === "guest") return { owner: "guest", accountId: null };

  // st === "checking"：若已从桌面后端拿到 _kvMeta，以可信后端元数据为准；否则保持 null（兼容纯单测与游客冷启动）
  const meta = getCachedMetaForEpoch(vocabSession.epoch);
  if (meta) {
    const metaId = metaAccountIdOf(meta);
    return metaId ? { owner: `acct:${metaId}`, accountId: metaId } : { owner: "guest", accountId: null };
  }
  return { owner: null, accountId: null };
}

function triggerReset(reason: string, nextOwner: string | null, nextAccountId: string | null) {
  cachedMeta = null;
  expiredAccountId = null;
  vocabSession.epoch += 1;
  vocabSession.owner = nextOwner;
  vocabSession.accountId = nextAccountId;
  lastObservedOwner = nextOwner;
  lastObservedAccountId = nextAccountId;
  try {
    lifecycleHandlers.onSessionReset?.(reason, nextAccountId);
  } catch { /* 单个清理异常不阻断状态收敛 */ }
}

/** 当 Web 端未接入完整 authState（保持 checking）但 expectedAccountProvider 发生变化时同步收敛会话 */
export function syncWebProviderIdentity() {
  if (!IS_WEB || authState.status !== "checking") return;
  const pid = normalizeId(getExpectedAccountId());
  if (lastObservedAccountId && pid && pid !== lastObservedAccountId) {
    vocabSession.staleTab = false;
    triggerReset("web_provider_switched", `acct:${pid}`, pid);
    return;
  }
  if (lastObservedAccountId && !pid) {
    triggerReset("web_provider_cleared", "guest", null);
    return;
  }
  if (!lastObservedAccountId && pid) {
    const wasGuest = lastObservedOwner === "guest";
    vocabSession.staleTab = false;
    if (wasGuest) {
      triggerReset("web_provider_signed_in", `acct:${pid}`, pid);
    } else {
      lastObservedAccountId = pid;
      lastObservedOwner = `acct:${pid}`;
      vocabSession.owner = lastObservedOwner;
      vocabSession.accountId = pid;
    }
  }
}

export function makeVocabOwnershipError(reason: string, msg = "当前账号状态已变更，已阻止生词记录读写"): ApiError {
  return new ApiError(msg, "ACCOUNT_MISMATCH", { reason });
}

export function isVocabOwnershipError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  if (code === "VOCAB_OP_CONFLICT" || code === "INVALID_VOCAB_COMMIT") return false;
  return code === "ACCOUNT_MISMATCH" || code === "409" || code === "ABORTED";
}

export function isVocabOpConflictError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  return String(e?.code ?? "").toUpperCase() === "VOCAB_OP_CONFLICT";
}

export function isVocabInvalidCommitError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  return String(e?.code ?? "").toUpperCase() === "INVALID_VOCAB_COMMIT";
}

export function isVocabNotFoundError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  return code === "404" || code === "40404" || code === "NOT_FOUND";
}

export function isVocabAuthExpiredError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  return (
    code === "401" ||
    code === "TOKEN_EXPIRED" ||
    code === "TOKEN_INVALID" ||
    code === "LOGIN_REQUIRED" ||
    code === "UNAUTHORIZED"
  );
}

export function isVocabForbiddenError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  return code === "403" || code === "ACCOUNT_DISABLED";
}

export function captureVocabContext(): VocabSessionContext {
  syncWebProviderIdentity();
  const live = resolveLiveVocabIdentity();
  const meta = getCachedMetaForEpoch(vocabSession.epoch);
  if (live.accountId && !lastObservedAccountId) {
    lastObservedAccountId = live.accountId;
    lastObservedOwner = live.owner;
    vocabSession.owner = live.owner;
    vocabSession.accountId = live.accountId;
  }
  return {
    epoch: vocabSession.epoch,
    owner: live.owner,
    accountId: live.accountId,
    desktopMeta: meta ? { ...meta } : null
  };
}

export function isVocabContextCurrent(ctx: VocabSessionContext): boolean {
  syncWebProviderIdentity();
  if (vocabSession.staleTab) return false;
  if (vocabSession.epoch !== ctx.epoch) return false;
  if (authState.status === "expired") return false;
  const live = resolveLiveVocabIdentity();
  if (ctx.accountId !== null) {
    if (live.accountId !== ctx.accountId) return false;
  } else if (ctx.owner === "guest") {
    if (live.accountId !== null || live.owner?.startsWith("acct:")) return false;
  } else if (ctx.owner === null) {
    // 初始 checking 阶段发起的请求：若中途已解析出真实账号，只要未切换成别的账号或 guest-mismatch 仍可继续
    if (live.owner === "expired") return false;
  }
  return true;
}

export function rememberVocabKvMeta(ctx: VocabSessionContext, meta?: DesktopVocabMeta | null) {
  if (!meta || typeof meta !== "object") return;
  if (ctx.epoch !== vocabSession.epoch) {
    throw makeVocabOwnershipError("session_changed");
  }
  const metaTrusted = normalizeId(meta.trustedAccountId);
  const metaBound = normalizeId(meta.boundAccountId);
  const metaPending = normalizeId(meta.pendingOfflineAccountId);
  const metaAccountId = metaTrusted ?? metaBound ?? metaPending;

  if (ctx.accountId) {
    if (metaTrusted && metaTrusted !== ctx.accountId) throw makeVocabOwnershipError("session_account_mismatch");
    if (metaBound && metaBound !== ctx.accountId) throw makeVocabOwnershipError("account_mismatch");
    if (metaPending && metaPending !== ctx.accountId) throw makeVocabOwnershipError("pending_offline_account_mismatch");
  } else if (ctx.owner === "guest") {
    if (metaTrusted || metaBound || metaPending) throw makeVocabOwnershipError("owner_mismatch");
  } else {
    // authState === "checking" 时首次发现桌面后端实际归属账号：若此前已有不同账号的 meta，立即拒绝
    const prev = getCachedMetaForEpoch(ctx.epoch);
    const prevId = metaAccountIdOf(prev);
    if (prev && prevId !== metaAccountId) {
      throw makeVocabOwnershipError("desktop_owner_changed");
    }
    if (prev && typeof prev.accountSwitchSeq === "number" && typeof meta.accountSwitchSeq === "number" && prev.accountSwitchSeq !== meta.accountSwitchSeq) {
      throw makeVocabOwnershipError("switch_seq_changed");
    }
    if (metaAccountId) {
      lastObservedAccountId = metaAccountId;
      lastObservedOwner = `acct:${metaAccountId}`;
      vocabSession.owner = lastObservedOwner;
      vocabSession.accountId = metaAccountId;
    } else {
      lastObservedOwner = "guest";
      vocabSession.owner = "guest";
      vocabSession.accountId = null;
    }
  }
  cachedMeta = { epoch: ctx.epoch, meta: { ...meta } };
}

export function forceResetVocabSession(reason: string) {
  const live = resolveLiveVocabIdentity();
  const nextOwner = live.owner === "expired" ? null : live.owner;
  const nextAccountId = live.owner === "expired" ? null : live.accountId;
  triggerReset(reason, nextOwner, nextAccountId);
}

export function noteVocabSessionExpired(accountId: string | null) {
  const id = normalizeId(accountId) ?? lastObservedAccountId ?? normalizeId(getExpectedAccountId());
  if (id) expiredAccountId = id;
  cachedMeta = null;
  try {
    lifecycleHandlers.onSessionExpired?.(id);
  } catch { /* ignore */ }
}

export function buildVocabGuardQuery(ctx: VocabSessionContext): Record<string, string> {
  const q: Record<string, string> = {};
  if (ctx.accountId) q.accountId = ctx.accountId;
  if (ctx.owner && ctx.owner !== "expired") q.owner = ctx.owner;
  const meta = ctx.desktopMeta ?? getCachedMetaForEpoch(ctx.epoch);
  if (typeof meta?.accountSwitchSeq === "number" && Number.isSafeInteger(meta.accountSwitchSeq) && meta.accountSwitchSeq >= 0) {
    q.accountSwitchSeq = String(meta.accountSwitchSeq);
  }
  if (typeof meta?.authGeneration === "number" && Number.isSafeInteger(meta.authGeneration) && meta.authGeneration >= 0) {
    q.authGeneration = String(meta.authGeneration);
  }
  return q;
}

export function buildVocabGuardBody(ctx: VocabSessionContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (ctx.accountId) out.accountId = ctx.accountId;
  if (ctx.owner && ctx.owner !== "expired") out.owner = ctx.owner;
  const meta = ctx.desktopMeta ?? getCachedMetaForEpoch(ctx.epoch);
  if (typeof meta?.accountSwitchSeq === "number" && Number.isSafeInteger(meta.accountSwitchSeq) && meta.accountSwitchSeq >= 0) {
    out.accountSwitchSeq = meta.accountSwitchSeq;
  }
  if (typeof meta?.authGeneration === "number" && Number.isSafeInteger(meta.authGeneration) && meta.authGeneration >= 0) {
    out.authGeneration = meta.authGeneration;
  }
  return out;
}

type Query = Record<string, string | number | boolean | undefined | null>;

/** 受归属与会话代次保护的词汇 HTTP 请求（Desktop 透传 _kvMeta 守卫参数；Web 锁定批次创建时的 expectedAccountId） */
export async function vocabRequest<T>(
  method: "GET" | "PUT" | "POST" | "DELETE",
  path: string,
  ctx: VocabSessionContext,
  opts: { query?: Query; body?: Record<string, unknown>; timeout?: number; idempotencyKey?: string } = {}
): Promise<T> {
  if (!isVocabContextCurrent(ctx)) {
    throw makeVocabOwnershipError("session_changed");
  }

  if (!IS_WEB) {
    let data: T;
    if (method === "GET") {
      const merged: Query = { ...(opts.query || {}), ...buildVocabGuardQuery(ctx) };
      const hasQuery = Object.values(merged).some((v) => v !== undefined && v !== null && v !== "");
      data = await api.get<T>(path, hasQuery ? merged : undefined);
    } else if (method === "PUT") {
      data = await api.put<T>(path, { ...(opts.body || {}), ...buildVocabGuardBody(ctx) });
    } else if (method === "POST") {
      data = await api.post<T>(path, { ...(opts.body || {}), ...buildVocabGuardBody(ctx) }, opts.timeout);
    } else {
      const gq = buildVocabGuardQuery(ctx);
      const qs = new URLSearchParams(gq).toString();
      data = await api.del<T>(qs ? `${path}${path.includes("?") ? "&" : "?"}${qs}` : path);
    }
    if (!isVocabContextCurrent(ctx)) {
      throw makeVocabOwnershipError("session_changed_after_response");
    }
    return data;
  }

  // Web 路径：直接走 webFetch 并显式锁定 ctx.accountId 与 guard，绝不在发送/重试时动态读取新账号 Cookie/Header
  const url = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(opts.query || {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const rel = url.pathname.slice(new URL(API_BASE).pathname.length) + url.search;
  const write = method !== "GET";
  const key = write ? (opts.idempotencyKey || requestId()) : "";
  const guardFn = () => isVocabContextCurrent(ctx);

  let res: Response | null = null;
  for (let i = 0; i < (write ? 3 : 2); i++) {
    if (!guardFn()) throw makeVocabOwnershipError("session_changed");
    try {
      res = await webFetch(
        rel,
        {
          method,
          headers: {
            ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(write ? { "Idempotency-Key": key } : {})
          },
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
        },
        {
          timeout: opts.timeout ?? 30000,
          guard: guardFn,
          expectedAccountId: ctx.accountId
        }
      );
      if (!guardFn()) throw makeVocabOwnershipError("session_changed");
      if (res.status >= 500 && res.status !== 501 && i < (write ? 2 : 1)) {
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
        continue;
      }
      break;
    } catch (e: any) {
      if (e?.code === "ABORTED" || e?.code === "ACCOUNT_MISMATCH") {
        throw makeVocabOwnershipError(String(e?.code || "aborted").toLowerCase());
      }
      if (!guardFn()) throw makeVocabOwnershipError("session_changed");
      if (i === (write ? 2 : 1)) {
        throw new ApiError(
          e?.code === "NETWORK" ? "连不上服务器，请检查网络后重试" : e?.message || "服务器响应超时",
          "NETWORK"
        );
      }
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }

  const j = await res!.json().catch(() => null);
  if (res!.status === 401) {
    throw new ApiError(
      j?.msg || j?.message || "登录已失效，请重新登录",
      String(j?.error || j?.code || "401"),
      j?.data
    );
  }
  const respCode = String(j?.code || j?.error || "").toUpperCase();
  if (respCode === "VOCAB_OP_CONFLICT") {
    throw new ApiError(
      j?.msg || j?.message || "提交操作标识冲突，请重试",
      "VOCAB_OP_CONFLICT",
      j?.data
    );
  }
  if (respCode === "INVALID_VOCAB_COMMIT") {
    throw new ApiError(
      j?.msg || j?.message || "提交参数无效",
      "INVALID_VOCAB_COMMIT",
      j?.data
    );
  }
  if (res!.status === 409 || respCode === "ACCOUNT_MISMATCH") {
    throw new ApiError(
      j?.msg || j?.message || "当前登录账号已变更，已阻止写入",
      "ACCOUNT_MISMATCH",
      j?.data
    );
  }
  if (!j) throw new ApiError(`服务器返回了无法识别的内容（${res!.status}）`, String(res!.status));
  if (String(j.code) !== "200") {
    throw new ApiError(j.msg || j.message || "请求失败", String(j.code || j.error || res!.status), j.data);
  }
  if (!guardFn()) throw makeVocabOwnershipError("session_changed_after_response");
  return j.data as T;
}

/** 单次不重试的 keepalive 提交（用于正常退出前优先提交旧号待写与桌面/Web 卸载落盘，严格绑定原始账号） */
export function sendKeepaliveVocabWrite(
  method: "PUT" | "POST",
  path: string,
  payload: Record<string, unknown>,
  ctx: VocabSessionContext,
  opts: { idempotencyKey?: string; onSettled?: (ok: boolean, data: unknown) => void } = {}
): boolean {
  const settle = (p: Promise<Response>) => {
    if (!opts.onSettled) {
      void p.catch(() => null);
      return;
    }
    void p
      .then(async (res) => {
        const j = await res.json().catch(() => null);
        const ok = res.ok && String(j?.code) === "200";
        opts.onSettled?.(ok, j?.data ?? null);
      })
      .catch(() => {
        opts.onSettled?.(false, null);
      });
  };

  if (!IS_WEB) {
    const body = { ...payload, ...buildVocabGuardBody(ctx) };
    try {
      settle(
        fetch(API_BASE + path, {
          method,
          keepalive: true,
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        })
      );
      return true;
    } catch {
      opts.onSettled?.(false, null);
      return false;
    }
  }

  if (!ctx.accountId) return false;
  invalidateSeeds(path);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": opts.idempotencyKey || requestId(),
    [EXPECTED_ACCOUNT_HEADER]: ctx.accountId
  };
  try {
    settle(
      fetch(WEB_API + path, {
        method,
        keepalive: true,
        credentials: "same-origin",
        cache: "no-store",
        headers,
        body: JSON.stringify(payload)
      })
    );
    return true;
  } catch {
    opts.onSettled?.(false, null);
    return false;
  }
}

// 模块初始化时同步捕获已有账号身份（兼容测试先设 authState 再导入模块）
const initialIdentity = resolveLiveVocabIdentity();
if (initialIdentity.owner && initialIdentity.owner !== "expired") {
  lastObservedOwner = initialIdentity.owner;
  lastObservedAccountId = initialIdentity.accountId;
  vocabSession.owner = initialIdentity.owner;
  vocabSession.accountId = initialIdentity.accountId;
}

// ------------------------------------------------------------ 会话生命周期监听
registerBeforeLogout(() => {
  syncWebProviderIdentity();
  const live = resolveLiveVocabIdentity();
  const canCommit = !vocabSession.staleTab && live.owner !== "expired";
  const ctx: VocabSessionContext | null = canCommit
    ? {
        epoch: vocabSession.epoch,
        owner: live.owner,
        accountId: live.accountId,
        desktopMeta: getCachedMetaForEpoch(vocabSession.epoch) ? { ...getCachedMetaForEpoch(vocabSession.epoch)! } : null
      }
    : null;
  try {
    lifecycleHandlers.onBeforeLogout?.(ctx);
  } catch { /* ignore */ }
  cachedMeta = null;
  expiredAccountId = null;
  vocabSession.epoch += 1;
  vocabSession.owner = null;
  vocabSession.accountId = null;
  lastObservedOwner = null;
  lastObservedAccountId = null;
});

watch(
  () => [
    authState.status,
    authState.user?.id ?? "",
    authState.user?.phone ?? ""
  ] as const,
  ([status, uid, _phone], prev) => {
    if (status === "expired") {
      const prevId = lastObservedAccountId ?? normalizeId(prev?.[1]) ?? normalizeId(getExpectedAccountId());
      if (prevId) expiredAccountId = prevId;
      cachedMeta = null;
      vocabSession.owner = "expired";
      vocabSession.accountId = null;
      try {
        lifecycleHandlers.onSessionExpired?.(expiredAccountId);
      } catch { /* ignore */ }
      return;
    }

    if (status === "signedIn" || status === "offline") {
      if (!prev || prev[0] !== status || prev[1] !== uid) {
        vocabSession.staleTab = false;
      }
      const live = resolveLiveVocabIdentity();

      // 1) 从 expired 恢复
      if (expiredAccountId) {
        if (live.accountId && live.accountId === expiredAccountId) {
          const resumedId = expiredAccountId;
          expiredAccountId = null;
          cachedMeta = null;
          lastObservedAccountId = resumedId;
          lastObservedOwner = live.owner;
          vocabSession.owner = live.owner;
          vocabSession.accountId = resumedId;
          if (status === "signedIn") {
            try { lifecycleHandlers.onSameAccountResume?.(resumedId); } catch { /* ignore */ }
          }
          return;
        }
        if (live.accountId && live.accountId !== expiredAccountId) {
          triggerReset("account_switched_from_expired", live.owner, live.accountId);
          return;
        }
      }

      // 2) 直接从其他账号或游客切换过来
      if (lastObservedAccountId && live.accountId && lastObservedAccountId !== live.accountId) {
        triggerReset("account_switched", live.owner, live.accountId);
        return;
      }
      if (lastObservedOwner === "guest" && live.accountId) {
        triggerReset("guest_to_account", live.owner, live.accountId);
        return;
      }

      // 3) 首次水合（checking -> signedIn/offline）或同号 offline <-> signedIn
      const prevMeta = getCachedMetaForEpoch(vocabSession.epoch);
      const prevMetaId = metaAccountIdOf(prevMeta);
      if (prevMeta && prevMetaId !== live.accountId) {
        triggerReset("meta_owner_mismatch", live.owner, live.accountId);
        return;
      }
      lastObservedOwner = live.owner;
      lastObservedAccountId = live.accountId;
      vocabSession.owner = live.owner;
      vocabSession.accountId = live.accountId;
      if (status === "signedIn" && live.accountId && prev?.[0] === "offline") {
        try { lifecycleHandlers.onSameAccountResume?.(live.accountId); } catch { /* ignore */ }
      }
      return;
    }

    if (status === "guest") {
      vocabSession.staleTab = false;
      const hadAccount = Boolean(lastObservedAccountId || expiredAccountId || lastObservedOwner?.startsWith("acct:"));
      if (hadAccount) {
        triggerReset("signed_out_to_guest", "guest", null);
      } else {
        expiredAccountId = null;
        lastObservedAccountId = null;
        lastObservedOwner = "guest";
        vocabSession.owner = "guest";
        vocabSession.accountId = null;
      }
      return;
    }

    if (status === "checking") {
      vocabSession.staleTab = false;
      if (lastObservedAccountId || expiredAccountId) {
        triggerReset("auth_rechecking", null, null);
      } else {
        cachedMeta = null;
        vocabSession.owner = null;
        vocabSession.accountId = null;
      }
    }
  },
  { flush: "sync" }
);

if (typeof window !== "undefined") {
  window.addEventListener(ACCOUNT_MISMATCH_EVENT, () => {
    vocabSession.staleTab = true;
    triggerReset("web_account_mismatch_event", null, null);
  });
  window.addEventListener(AUTH_EXPIRED_EVENT, () => {
    if (lastObservedAccountId) {
      noteVocabSessionExpired(lastObservedAccountId);
    }
  });
  window.addEventListener("storage", (e: StorageEvent) => {
    if (!IS_WEB || !lastObservedAccountId) return;
    if (e.key === null) {
      vocabSession.staleTab = true;
      triggerReset("cross_tab_storage_cleared", null, null);
      return;
    }
    if (e.key === "trainer.web.uid") {
      const nextUid = normalizeId(e.newValue);
      if (!nextUid || nextUid !== lastObservedAccountId) {
        vocabSession.staleTab = true;
        triggerReset("cross_tab_uid_changed", null, null);
      }
      return;
    }
    if (e.key === "trainer.web.signedIn" && e.newValue === "0") {
      vocabSession.staleTab = true;
      triggerReset("cross_tab_signed_out", null, null);
    }
  });
  window.addEventListener("online", () => {
    if (vocabSession.staleTab || authState.status === "expired") return;
    try { lifecycleHandlers.onOnline?.(); } catch { /* ignore */ }
  });
}
