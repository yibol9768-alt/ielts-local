import { watch } from "vue";
import { ApiError, api, mediaUrl } from "./api";
import { authState } from "./auth";
import { cloudSync } from "./cloudSync";
import { kvGet } from "./kv";
import type { Grade } from "./ai";
import {
  currentBoundAccountId,
  currentDraftOwner,
  draftSessionState,
  isForeignDraftStore,
  reconcileDraftOwner
} from "./drafts";

export interface WUnitRow { id: string; albumId: string; title: string; titleZh?: string; cardBodyText?: string; writingTaskType?: string; writingTaskTypeLabel?: string; materialThumbnail?: { thumbnailUrl?: string; url?: string } | string | null; displayOrder?: number }
export interface WAlbum { id: string; title: string; unitCount?: number }
export interface WRef { chartSummary?: string; outlineZh?: string[]; modelEssays?: { band?: string; text: string; wordCount?: number }[]; analysisZh?: string; expressions?: { en: string; zh: string; note?: string }[] }
export interface WPart { reference?: WRef | null; id: string; partNum?: string; description?: string; articleJson?: string | null; assets?: { url: string; mimeType?: string; displayOrder?: number }[]; groups?: { questions?: { prompt?: string; question?: string }[] }[]; writingTaskType?: string; writingTaskTypeLabel?: string }
export interface WUnit { unit: { id: string; albumId: string; title: string; titleZh?: string }; parts: WPart[] }
export interface WRecord { attemptId: string; unitId: string; title: string; task: "task1" | "task2"; words: number; at: string; elapsed: number; band?: number | null }

export const thumbOf = (u: WUnitRow) => { const t = u.materialThumbnail; return mediaUrl(typeof t === "string" ? t : t?.thumbnailUrl || t?.url || null); };
export const taskOf = (p?: WPart | WUnitRow) => (/^task1/.test(String(p?.writingTaskType || "")) || /Part 1/.test(String((p as WPart)?.partNum || "")) ? "task1" : "task2");
export function promptText(p: WPart): string {
  let aj: any = p.articleJson; if (typeof aj === "string") { try { aj = JSON.parse(aj); } catch { aj = null; } }
  const paras = (aj?.segments || []).map((s: any) => (s.sentences || []).map((x: any) => x.text).join(" ")).filter(Boolean);
  if (paras.length) return paras.join("\n\n");
  const q = (p.groups || []).flatMap((g) => g.questions || []).map((q) => q.prompt || q.question).filter(Boolean);
  return q.join("\n\n");
}
export const images = (p: WPart) => [...(p.assets || [])].filter((a) => /image|png|jpe?g|gif|webp/i.test(a.mimeType || a.url)).sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)).map((a) => mediaUrl(a.url)!);
// 词＝字母或数字开头结尾、中间可带连字符或撇号（well-known、don't 算 1 个）；单独的标点（---、'）不算
// 字数：字母（含带音符的 naïve、café）、数字各算词；缩写/连字符复合词（don't、well-known、COVID-19）算 1 个；
// 小数、千分位、货币（3.5、5,000、£3.5）算 1 个。服务端 bankserver/grader/word-count.mjs 目前不数纯数字，已请主会话对齐。
export const countWords = (t: string) => (t.match(/[£$€¥]?[\p{L}\p{M}\p{N}]+(?:(?:[’'-]|(?<=\p{N})[.,](?=\p{N}))[\p{L}\p{M}\p{N}]+)*/gu) || []).length;
/** Task 1 改卷时交给 AI 的图表数据：优先用题包参考里的图表文字转写（可核对考生报的数字） */
export const chartText = (p: WPart) => (p.reference?.chartSummary || "").trim().slice(0, 12000);
export async function albums() { const r = await api.get<{ list?: WAlbum[]; albums?: WAlbum[] }>("/practice/v1/units/writing/albums"); return r?.list || r?.albums || []; }
export async function albumUnits(id: string) { const r = await api.get<{ list?: WUnitRow[]; units?: WUnitRow[]; taskTypeTabs?: { code: string; label: string; count: number }[] }>(`/practice/v1/units/writing/albums/${id}/units`); return { list: r?.list || r?.units || [], tabs: r?.taskTypeTabs || [] }; }
export const getUnit = (id: string) => api.get<WUnit>(`/practice/v1/units/writing/${id}`);
interface DesktopKvMeta {
  accountSwitchSeq?: number | null;
  authGeneration?: number | null;
  boundAccountId?: string | null;
  pendingOfflineAccountId?: string | null;
  trustedAccountId?: string | null;
}

interface WritingWriteContext {
  epoch: number;
  switchSeq: number;
  owner: string | null;
  accountId: string | null;
}

let writingSessionEpoch = 0;
let lastObservedOwner = currentDraftOwner();
let lastObservedSwitchSeq = cloudSync.accountSwitchSeq;

watch(
  () => [
    authState.status,
    authState.user?.id ?? "",
    authState.user?.phone ?? "",
    cloudSync.accountSwitchSeq,
    draftSessionState.stale
  ] as const,
  ([status, _uid, _phone, switchSeq, stale]) => {
    const nextOwner = currentDraftOwner();
    const seqChanged = switchSeq !== lastObservedSwitchSeq;
    lastObservedSwitchSeq = switchSeq;
    if (stale || seqChanged) {
      writingSessionEpoch += 1;
      lastObservedOwner = nextOwner;
      return;
    }
    if (nextOwner !== lastObservedOwner) {
      writingSessionEpoch += 1;
      lastObservedOwner = nextOwner;
      return;
    }
    if (status === "expired") {
      writingSessionEpoch += 1;
    }
  },
  { flush: "sync" }
);

function currentWritingAccountId(): string | null {
  if (authState.status !== "signedIn" && authState.status !== "offline") return null;
  const raw = authState.user?.id;
  if (raw != null && String(raw).trim()) return String(raw).trim();
  return currentBoundAccountId();
}

function makeOwnershipError(reason: string, msg = "当前账号状态已变更，已阻止写入写作记录"): ApiError {
  return new ApiError(msg, "ACCOUNT_MISMATCH", { reason });
}

export function isWritingOwnershipError(err: unknown): boolean {
  const e = err as { code?: unknown } | null;
  const code = String(e?.code ?? "").toUpperCase();
  return code === "ACCOUNT_MISMATCH" || code === "409";
}

function captureWritingContext(): WritingWriteContext {
  if (draftSessionState.stale) {
    throw makeOwnershipError("stale_tab", "当前账号已在其他标签页退出或切换，已阻止写入写作记录");
  }
  if (authState.status === "expired") {
    throw new ApiError("登录已失效，重新登录后可同步写作记录", "TOKEN_EXPIRED", { reason: "expired" });
  }
  const rec = reconcileDraftOwner();
  if (!rec.allowed) {
    throw makeOwnershipError(rec.reason || "blocked");
  }
  const owner = currentDraftOwner();
  if (owner === "acct:unknown" || owner === "expired") {
    throw makeOwnershipError(owner === "expired" ? "expired" : "unconfirmed_identity");
  }
  return {
    epoch: writingSessionEpoch,
    switchSeq: cloudSync.accountSwitchSeq,
    owner,
    accountId: currentWritingAccountId()
  };
}

function assertWritingContext(ctx: WritingWriteContext, meta?: DesktopKvMeta | null) {
  if (draftSessionState.stale) {
    throw makeOwnershipError("stale_tab", "当前账号已在其他标签页退出或切换，已阻止写入写作记录");
  }
  if (writingSessionEpoch !== ctx.epoch) {
    throw makeOwnershipError("session_changed");
  }
  if (cloudSync.accountSwitchSeq !== ctx.switchSeq) {
    throw makeOwnershipError("switch_seq_changed");
  }
  if (currentDraftOwner() !== ctx.owner) {
    throw makeOwnershipError("owner_changed");
  }
  if (currentWritingAccountId() !== ctx.accountId) {
    throw makeOwnershipError("account_changed");
  }
  const rec = reconcileDraftOwner();
  if (!rec.allowed || rec.switched) {
    throw makeOwnershipError(rec.reason || "owner_switched");
  }
  if (ctx.owner?.startsWith("acct:") && rec.owner !== ctx.owner) {
    throw makeOwnershipError("owner_mismatch");
  }
  if (meta && typeof meta === "object") {
    if (ctx.accountId) {
      if (meta.trustedAccountId && meta.trustedAccountId !== ctx.accountId) {
        throw makeOwnershipError("session_account_mismatch");
      }
      if (meta.boundAccountId && meta.boundAccountId !== ctx.accountId) {
        throw makeOwnershipError("account_mismatch");
      }
      if (meta.pendingOfflineAccountId && meta.pendingOfflineAccountId !== ctx.accountId) {
        throw makeOwnershipError("pending_offline_account_mismatch");
      }
    } else if (ctx.owner === "guest") {
      if (meta.boundAccountId || meta.trustedAccountId || meta.pendingOfflineAccountId) {
        throw makeOwnershipError("owner_mismatch");
      }
    }
  }
}

function isWritingTombstoneRecord(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const item = raw as Record<string, unknown>;
  if (item.deleted === true) return true;
  if (typeof item.deletedAt === "string" && item.deletedAt.trim() !== "") return true;
  if (item.state === "deleted" || item.status === "deleted") return true;
  return false;
}

function isUnsupportedReconcileError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  return code === "404" || code === "40404" || code === "501" || code === "NOT_FOUND" || code === "NOT_AVAILABLE";
}

function writingTimeMs(at: unknown): number {
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function sanitizeWritingHistoryList(raw: unknown): WRecord[] {
  if (!Array.isArray(raw)) return [];
  const deletedIds = new Set<string>();
  for (const item of raw) {
    if (!isWritingTombstoneRecord(item)) continue;
    const id = typeof (item as any)?.attemptId === "string" ? String((item as any).attemptId).trim() : "";
    if (id) deletedIds.add(id);
  }
  const byKey = new Map<string, { idx: number; key: string; record: WRecord }>();
  let seq = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (isWritingTombstoneRecord(item)) continue;
    const src = item as Record<string, unknown>;
    const attemptId = typeof src.attemptId === "string" ? src.attemptId.trim() : "";
    if (attemptId && deletedIds.has(attemptId)) continue;
    const key = attemptId
      ? `att:${attemptId}`
      : `leg:${JSON.stringify([src.unitId ?? "", src.at ?? "", src.task ?? "", src.title ?? ""])}`;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
      if (k === "answerText" || k === "essay" || k === "text" || k === "payload" || k === "webReview" || k === "grade" || k === "rewrite" || k === "annotations") {
        continue;
      }
      clean[k] = v;
    }
    const rec: WRecord = {
      ...(clean as unknown as WRecord),
      attemptId,
      unitId: String(src.unitId ?? ""),
      title: String(src.title ?? ""),
      task: src.task === "task1" ? "task1" : "task2",
      words: Number.isFinite(Number(src.words)) && Number(src.words) >= 0 ? Math.round(Number(src.words)) : 0,
      at: String(src.at ?? ""),
      elapsed: Number.isFinite(Number(src.elapsed)) && Number(src.elapsed) >= 0 ? Math.round(Number(src.elapsed)) : 0,
      ...(src.band != null && Number.isFinite(Number(src.band)) ? { band: Number(src.band) } : {})
    };
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { idx: seq++, key, record: rec });
    } else {
      const merged: WRecord = { ...prev.record, ...rec };
      if (rec.band == null && prev.record.band != null) merged.band = prev.record.band;
      if (!rec.title && prev.record.title) merged.title = prev.record.title;
      byKey.set(key, { idx: prev.idx, key, record: merged });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => {
      const dt = writingTimeMs(b.record.at) - writingTimeMs(a.record.at);
      if (dt !== 0) return dt;
      if (a.idx !== b.idx) return a.idx - b.idx;
      if (b.record.attemptId !== a.record.attemptId) return b.record.attemptId < a.record.attemptId ? -1 : 1;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    })
    .map((x) => x.record);
}

function buildKvPutBody(value: unknown, ctx: WritingWriteContext, meta?: DesktopKvMeta | null): Record<string, unknown> {
  const body: Record<string, unknown> = { value };
  if (ctx.accountId) body.accountId = ctx.accountId;
  if (ctx.owner) body.owner = ctx.owner;
  const seq = typeof meta?.accountSwitchSeq === "number" ? meta.accountSwitchSeq : ctx.switchSeq;
  if (typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0) {
    body.accountSwitchSeq = seq;
  }
  if (typeof meta?.authGeneration === "number" && Number.isSafeInteger(meta.authGeneration) && meta.authGeneration >= 0) {
    body.authGeneration = meta.authGeneration;
  }
  return body;
}

let historyWriteChain: Promise<unknown> = Promise.resolve();
function enqueueHistoryWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = historyWriteChain.catch(() => undefined).then(task);
  historyWriteChain = next.catch(() => undefined);
  return next;
}

/** 严格只读加载写作记录：优先调后端单次读时对账接口 /practice/v1/units/writing/attempts，旧后台不支持时安全退回只读 KV，绝不因列表查询写入学习数据 */
export async function loadWritingHistory(): Promise<WRecord[]> {
  const ctx = captureWritingContext();
  const query: Record<string, string> = {};
  if (ctx.accountId) query.accountId = ctx.accountId;
  if (ctx.owner) query.owner = ctx.owner;
  const hasQuery = Object.keys(query).length > 0;

  let res: { list?: unknown; reconciled?: boolean; _kvMeta?: DesktopKvMeta | null } | null = null;
  let unsupported = false;
  try {
    res = await api.get<{ list?: unknown; reconciled?: boolean; _kvMeta?: DesktopKvMeta | null }>(
      "/practice/v1/units/writing/attempts",
      hasQuery ? query : undefined
    );
    if (!res || typeof res !== "object" || !Array.isArray(res.list)) {
      unsupported = true;
    }
  } catch (err) {
    assertWritingContext(ctx);
    if (isUnsupportedReconcileError(err)) {
      unsupported = true;
    } else {
      throw err;
    }
  }

  if (!unsupported && res && Array.isArray(res.list)) {
    assertWritingContext(ctx, res._kvMeta);
    return sanitizeWritingHistoryList(res.list);
  }

  // 旧版桌面（0.3.3，未知 GET 返回 data:null）或旧版 WebAPI（404/40404/501）：安全退回只读 KV 列表
  assertWritingContext(ctx);
  const { list, meta } = await readHistoryStrictWithMeta();
  assertWritingContext(ctx, meta);
  return sanitizeWritingHistoryList(list);
}

export async function history(): Promise<WRecord[]> {
  try {
    return await loadWritingHistory();
  } catch {
    return [];
  }
}

async function readHistoryStrictWithMeta(): Promise<{ list: WRecord[]; meta: DesktopKvMeta | null }> {
  const r = await api.get<{ value: WRecord[] | null; _kvMeta?: DesktopKvMeta | null }>("/local/kv/writing-history");
  return {
    list: Array.isArray(r?.value) ? [...r.value] : [],
    meta: r?._kvMeta && typeof r._kvMeta === "object" ? r._kvMeta : null
  };
}

export async function readHistoryStrict(): Promise<WRecord[]> {
  return (await readHistoryStrictWithMeta()).list;
}

export async function addHistory(r: WRecord) {
  const ctx = captureWritingContext();
  return enqueueHistoryWrite(async () => {
    assertWritingContext(ctx);
    const { list: h, meta } = await readHistoryStrictWithMeta();
    assertWritingContext(ctx, meta);
    const existingIdx = h.findIndex((x) => x.attemptId === r.attemptId);
    let nextRecord: WRecord = { ...r };
    if (existingIdx >= 0) {
      const existing = h[existingIdx];
      nextRecord = { ...existing, ...r, band: r.band ?? existing.band };
      h.splice(existingIdx, 1);
    }
    h.unshift(nextRecord);
    assertWritingContext(ctx, meta);
    await api.put("/local/kv/writing-history", buildKvPutBody(h.slice(0, 500), ctx, meta));
    assertWritingContext(ctx, meta);
  });
}

export async function setBand(attemptId: string, band: number, fallbackRecord?: WRecord) {
  const ctx = captureWritingContext();
  return enqueueHistoryWrite(async () => {
    assertWritingContext(ctx);
    const { list: h, meta } = await readHistoryStrictWithMeta();
    assertWritingContext(ctx, meta);
    const x = h.find((r) => r.attemptId === attemptId);
    if (x) {
      x.band = band;
    } else if (fallbackRecord && fallbackRecord.attemptId === attemptId) {
      h.unshift({ ...fallbackRecord, band });
    } else {
      return;
    }
    assertWritingContext(ctx, meta);
    await api.put("/local/kv/writing-history", buildKvPutBody(h.slice(0, 500), ctx, meta));
    assertWritingContext(ctx, meta);
  });
}

export const getGrade = (attemptId: string) => kvGet<Grade | null>(`writing-grade:${attemptId}`, null);
export async function saveGrade(attemptId: string, g: Grade) {
  const ctx = captureWritingContext();
  await api.put(`/local/kv/${encodeURIComponent(`writing-grade:${attemptId}`)}`, buildKvPutBody(g, ctx));
  assertWritingContext(ctx);
}
export const hasRef = (p?: WPart | null) => { const r = p?.reference; return !!r && !!(r.modelEssays?.length || r.outlineZh?.length || r.analysisZh || r.chartSummary || r.expressions?.length); };

export interface WritingErrorInfo {
  kind: "auth" | "network" | "not_found" | "other";
  text: string;
}
/** 面向考生的简短写作错误文案（不透出 undefined 或英文技术栈） */
export function writingErrorInfo(err: unknown, fallback = "操作没有成功，请稍后重试"): WritingErrorInfo {
  const e = err as { code?: unknown; status?: unknown; message?: unknown } | null;
  const code = String(e?.code ?? e?.status ?? "").toUpperCase();
  const msg = String(e?.message || "").trim();
  if (code === "401" || /^(LOGIN_REQUIRED|TOKEN_EXPIRED|TOKEN_INVALID|UNAUTHORIZED)$/.test(code) || /登录已失效|重新登录|请先登录/.test(msg)) {
    return { kind: "auth", text: "登录已失效，重新登录后可继续提交" };
  }
  if (code === "NETWORK" || code === "TIMEOUT" || /超时|连不上|没有响应|network|failed to fetch|load failed/i.test(msg)) {
    return { kind: "network", text: /[\u4e00-\u9fa5]/.test(msg) ? msg.replace(/[。.]$/, "") : "网络不稳定，暂时连不上服务" };
  }
  if (code === "404" || code === "NOT_FOUND" || /not\s*found|404/i.test(msg)) {
    return { kind: "not_found", text: "没有找到这道写作题，所在题包可能已停用或删除" };
  }
  if (/[\u4e00-\u9fa5]/.test(msg)) {
    return { kind: "other", text: msg.replace(/[。.]$/, "") };
  }
  return { kind: "other", text: fallback };
}

/** 本机没交卷的写作草稿（WriteExam 存在 localStorage 的 trainer.write.v1:<unitId>）：只算写了字的，且跳过其他账号草稿 */
export function writeDrafts(store: Pick<Storage, "length" | "key" | "getItem"> = localStorage): Record<string, { words: number; savedAt: number }> {
  const out: Record<string, { words: number; savedAt: number }> = {};
  try {
    if (store === localStorage) {
      if (!reconcileDraftOwner().allowed) return out;
    } else if (isForeignDraftStore(store)) {
      return out;
    }
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (!k?.startsWith("trainer.write.v1:")) continue;
      let d: any = null;
      try { d = JSON.parse(store.getItem(k) || "null"); } catch { continue; }
      const words = countWords(String(d?.text || ""));
      if (words) out[k.slice("trainer.write.v1:".length)] = { words, savedAt: Number(d.savedAt) || 0 };
    }
  } catch { /* 存储不可用 */ }
  return out;
}
