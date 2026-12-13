// 桌面端云同步引擎（可随后台小包热更新，不改 Electron 外壳和 preload）。
// 通过本地 HTTP (/local/sync/*) 向渲染层暴露状态与触发入口，后台静默与服务器双向同步学习进度。
// 关键红线：
// 1. 未登录不发任何同步请求；
// 2. 切换账号时绝不把上一账号本地数据上传到新账号，先落盘隔离备份旧账号再拉取新账号云端数据；
// 3. 断网/服务端异常绝不影响本地做题，安静进入 offline 等待网络恢复后自动补同步；
// 4. 不同步大音频（speaking_audio）、登录凭据或外观偏好。
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { bankConnection, readBankConfig } from "../ai/bank-config.js";
import {
  DRAFT_KINDS,
  SYNC_PROTOCOL_VERSION,
  clearLearningData,
  draftTimestamp,
  hasLearningData,
  isValidDraftId,
  mergeSyncSnapshot,
  readSyncSnapshot
} from "./syncMerge.js";

const DEFAULT_DEBOUNCE_MS = 4000;
const DEFAULT_POLL_MS = 120_000;
const DEFAULT_FOCUS_MIN_GAP_MS = 15_000;
const DEFAULT_REQUEST_MS = 25_000;
const GZIP_MIN_BYTES = 2048;
const LOGIN_ERRORS = new Set(["TOKEN_INVALID", "LOGIN_REQUIRED", "TOKEN_EXPIRED", "ACCOUNT_DISABLED"]);

function atomicWriteJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(data), "utf8");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readJsonFile(file, fallback) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function defaultSyncBase(source) {
  const override = process.env.TRAINER_SYNC_URL;
  if (override && typeof override === "string") return override.replace(/\/+$/, "");
  return `${String(source || "").replace(/\/+$/, "")}/web/api`;
}

function isNetworkFailure(error) {
  const code = error?.code || error?.cause?.code || "";
  return error?.name === "AbortError" || error?.name === "TimeoutError" ||
    code === "NETWORK" || /^(?:UND_ERR_|ECONN|ENET|EHOST|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)/.test(String(code));
}

function sanitizeAccountId(id) {
  return String(id || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
}

function stableStringify(val) {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((x) => (x === undefined ? "null" : stableStringify(x))).join(",")}]`;
  const keys = Object.keys(val).filter((k) => val[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(",")}}`;
}

function fnv1a32(input, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function draftVersionToken(kind, data) {
  if (data === null || data === undefined) return "deleted";
  const payload = `${kind}\0${stableStringify(data)}`;
  return `v1:${fnv1a32(payload, 0x811c9dc5)}${fnv1a32(payload, 0x9e3779b1)}`;
}

function draftSavedAt(d) {
  const fromData = d?.data && typeof d.data === "object" ? Number(d.data.savedAt) : NaN;
  if (Number.isFinite(fromData) && fromData > 0) return fromData;
  const fromUpdated = typeof d?.updatedAt === "string" ? Date.parse(d.updatedAt) : NaN;
  return Number.isFinite(fromUpdated) && fromUpdated > 0 ? fromUpdated : 0;
}

function makeDraftReceipt(d, revision = 0) {
  if (!d || typeof d !== "object" || !DRAFT_KINDS.includes(d.kind) || !isValidDraftId(d.id)) return null;
  const deleted = d.data === null || d.data === undefined;
  const savedAt = draftSavedAt(d);
  const updatedAt = typeof d.updatedAt === "string" && Number.isFinite(Date.parse(d.updatedAt))
    ? new Date(Date.parse(d.updatedAt)).toISOString()
    : (savedAt > 0 ? new Date(savedAt).toISOString() : "");
  const version = deleted ? `deleted:${updatedAt || savedAt}` : draftVersionToken(d.kind, d.data);
  const revNum = Number(revision);
  return {
    kind: d.kind,
    id: d.id,
    savedAt,
    updatedAt,
    version,
    deleted,
    revision: Number.isSafeInteger(revNum) && revNum >= 0 ? revNum : 0
  };
}

function normalizeSyncedDrafts(raw) {
  const accountId = typeof raw?.accountId === "string" && raw.accountId ? raw.accountId : null;
  const items = {};
  if (accountId && raw?.items && typeof raw.items === "object" && !Array.isArray(raw.items)) {
    for (const [k, v] of Object.entries(raw.items)) {
      if (!v || typeof v !== "object" || !DRAFT_KINDS.includes(v.kind) || !isValidDraftId(v.id)) continue;
      if (`${v.kind}:${v.id}` !== k) continue;
      const savedAt = Number(v.savedAt);
      const rev = Number(v.revision);
      items[k] = {
        kind: v.kind,
        id: v.id,
        savedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : 0,
        updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : "",
        version: typeof v.version === "string" ? v.version : "",
        deleted: Boolean(v.deleted),
        revision: Number.isSafeInteger(rev) && rev >= 0 ? rev : 0
      };
    }
  }
  return { accountId, items };
}

function emptySyncedDrafts() {
  return { accountId: null, items: {} };
}

function draftFingerprint(d) {
  if (!d || typeof d !== "object") return null;
  if (!DRAFT_KINDS.includes(d.kind) || !isValidDraftId(d.id)) return null;
  const data = d.data === undefined ? null : d.data;
  if (data === null) {
    const updatedAt = typeof d.updatedAt === "string" && Number.isFinite(Date.parse(d.updatedAt))
      ? new Date(Date.parse(d.updatedAt)).toISOString()
      : "";
    return JSON.stringify([d.kind, d.id, "tombstone", updatedAt]);
  }
  return JSON.stringify([d.kind, d.id, data]);
}

export class CloudSync {
  constructor({
    db,
    userDataDir,
    getBankConfig = readBankConfig,
    account = null,
    fetchImpl = (...args) => fetch(...args),
    clock = () => Date.now(),
    syncBaseUrl = null,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    pollMs = DEFAULT_POLL_MS,
    focusMinGapMs = DEFAULT_FOCUS_MIN_GAP_MS,
    requestTimeoutMs = DEFAULT_REQUEST_MS,
    onDataChanged = () => {},
    log = () => {}
  }) {
    this.db = db;
    this.userDataDir = userDataDir;
    this.getBankConfig = getBankConfig;
    this.account = account;
    this.fetch = fetchImpl;
    this.clock = clock;
    this.syncBaseUrlOverride = syncBaseUrl;
    this.debounceMs = debounceMs;
    this.pollMs = pollMs;
    this.focusMinGapMs = focusMinGapMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.onDataChanged = onDataChanged;
    this.log = log;

    this.stateFile = path.join(userDataDir, "cloud-sync-state.json");
    this.draftsFile = path.join(userDataDir, "cloud-sync-drafts.json");
    this.stashDir = path.join(userDataDir, "cloud-sync-accounts");

    const saved = readJsonFile(this.stateFile, null);
    this.persisted = {
      version: 1,
      deviceId: typeof saved?.deviceId === "string" && saved.deviceId.length >= 8 ? saved.deviceId : `desktop-${randomUUID()}`,
      boundAccountId: typeof saved?.boundAccountId === "string" && saved.boundAccountId ? saved.boundAccountId : null,
      stashedAccountId: typeof saved?.stashedAccountId === "string" && saved.stashedAccountId ? saved.stashedAccountId : null,
      pendingClearAccountId: typeof saved?.pendingClearAccountId === "string" && saved.pendingClearAccountId ? saved.pendingClearAccountId : null,
      pendingOfflineAccountId: typeof saved?.pendingOfflineAccountId === "string" && saved.pendingOfflineAccountId ? saved.pendingOfflineAccountId : null,
      unattributedBlocked: Boolean(saved?.unattributedBlocked),
      lastRevision: Number.isSafeInteger(saved?.lastRevision) && saved.lastRevision >= 0 ? saved.lastRevision : 0,
      lastSyncAt: typeof saved?.lastSyncAt === "string" ? saved.lastSyncAt : null,
      localDirty: Boolean(saved?.localDirty),
      syncedDrafts: normalizeSyncedDrafts(saved?.syncedDrafts)
    };
    if (!saved?.deviceId) this.#saveState();

    const savedDrafts = readJsonFile(this.draftsFile, null);
    this.drafts = Array.isArray(savedDrafts?.drafts)
      ? savedDrafts.drafts.filter((d) => d && typeof d === "object" && DRAFT_KINDS.includes(d.kind) && isValidDraftId(d.id))
      : [];

    // 若上次隔离切号在暂存落盘后、清空旧库前异常中断，启动时立即补清旧库（旧数据已安全在 stash 文件中）
    if (this.persisted.pendingClearAccountId) {
      try {
        clearLearningData(this.db);
        this.drafts = [];
        this.#saveDrafts();
        const recovered = {
          ...this.persisted,
          pendingClearAccountId: null,
          pendingOfflineAccountId: null,
          unattributedBlocked: false,
          syncedDrafts: emptySyncedDrafts()
        };
        this.#commitStateStrict(recovered);
      } catch (e) {
        this.log(`sync: recover pendingClearAccountId failed: ${e?.message}`);
      }
    }

    this.unattributedAtStartup = false;
    this.unattributedIsolationBlocked = Boolean(this.persisted.unattributedBlocked);
    // 启动时核对本机可信会话元数据（旧 0.3.3 代理兼容）：
    // 1) 若尚未绑定归属但可信本地会话文件明确存在当前记住的登录账号，提前固化首次归属；
    // 2) 若尚未绑定归属但本地已有学习数据且可信会话文件已存在却无活动会话（说明曾登录并已退出/损坏），
    //    标记为不明旧记录，绝不默认归属给下一个登录者。
    if (this.account && this.persisted.boundAccountId === null && this.persisted.stashedAccountId === null && !this.unattributedIsolationBlocked) {
      const storeMeta = this.#readTrustedAccountStoreMeta();
      const syncSessionUid = this.#readAccountSessionIdSync();
      if (syncSessionUid) {
        this.#bindInitialAccount(syncSessionUid);
      } else if (storeMeta.exists && storeMeta.valid && storeMeta.signedIn && storeMeta.accountId) {
        const expectedSource = this.#readBankSourceSync();
        if (expectedSource !== undefined) {
          if (!expectedSource || !storeMeta.source || storeMeta.source === expectedSource) {
            this.#bindInitialAccount(storeMeta.accountId);
          }
        }
      } else if (storeMeta.exists && (!storeMeta.valid || !storeMeta.signedIn)) {
        if (hasLearningData(this.db, this.drafts) || this.drafts.length > 0) {
          this.unattributedAtStartup = true;
        }
      }
    }

    this.armed = false;
    this.runtimeState = "idle"; // idle | syncing | synced | offline | guest
    this.dataVersion = 0;
    this.accountSwitchSeq = 0;
    this.lastAttemptMs = 0;
    this.writeEpoch = 0;
    this.authGeneration = 0;
    this.loginTriggerSeq = 0;
    this.inAccountSwitch = false;
    this.switchGen = 0;
    this.rejectedSwitchDrafts = new Map(); // prevAccountId -> Set<fingerprint>
    this.inFlight = null;
    this.inFlightGen = 0;
    this.inFlightAbort = null;
    this.inFlightAccountId = null;
    this.inFlightSession = null;
    this.boundSession = null;
    this.queuedRun = null;
    this.queuedOpts = null;
    this.followUp = false;
    this.debounceTimer = null;
    this.pollTimer = null;
    this.disposed = false;
  }

  #saveState() {
    try { atomicWriteJson(this.stateFile, this.persisted); } catch (e) { this.log(`sync: save state failed: ${e?.message}`); }
  }

  #commitStateStrict(nextPersisted) {
    atomicWriteJson(this.stateFile, nextPersisted);
    this.persisted = nextPersisted;
  }

  #readAccountSessionIdSync() {
    if (!this.account || !Object.prototype.hasOwnProperty.call(this.account, "session")) return null;
    const s = this.account.session;
    const rawId = s && typeof s === "object" ? s.user?.id : null;
    if (Number.isInteger(rawId) || (typeof rawId === "string" && rawId.trim() !== "")) {
      return String(rawId).trim();
    }
    return null;
  }

  #readTrustedAccountStoreMeta() {
    const file = path.join(this.userDataDir, "trainer-account.json");
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { exists: true, valid: false, signedIn: false, accountId: null, source: null };
      }
      const session = parsed.session;
      if (session == null) {
        return { exists: true, valid: true, signedIn: false, accountId: null, source: null };
      }
      if (typeof session !== "object" || Array.isArray(session)) {
        return { exists: true, valid: false, signedIn: false, accountId: null, source: null };
      }
      // 仅读取非敏感的账号 ID 与题库来源元数据，绝不读取、复制或记录凭据与手机号
      const rawId = session.user?.id;
      const accountId = (Number.isInteger(rawId) || (typeof rawId === "string" && rawId.trim() !== ""))
        ? String(rawId).trim()
        : null;
      const source = typeof session.source === "string" && session.source.trim() ? session.source.trim() : null;
      return { exists: true, valid: true, signedIn: Boolean(accountId), accountId, source };
    } catch (error) {
      if (error?.code === "ENOENT") {
        return { exists: false, valid: true, signedIn: false, accountId: null, source: null };
      }
      return { exists: true, valid: false, signedIn: false, accountId: null, source: null };
    }
  }

  #readBankSourceSync() {
    try {
      const config = this.getBankConfig();
      if (config && typeof config.then === "function") return undefined;
      return bankConnection(() => config).source;
    } catch {
      return null;
    }
  }

  async #readBankSourceSafe() {
    try {
      const config = await this.getBankConfig();
      return bankConnection(() => config).source;
    } catch {
      return null;
    }
  }

  async #resolveTrustedAccount() {
    const local = await this.#peekLocalSession();
    if (local.known) {
      return {
        known: true,
        signedIn: local.session != null,
        accountId: local.session != null ? local.accountId : null,
        fromStore: false
      };
    }
    if (!this.account) {
      return { known: false, signedIn: false, accountId: null, fromStore: false };
    }
    const meta = this.#readTrustedAccountStoreMeta();
    if (!meta.exists || !meta.valid || !meta.signedIn || !meta.accountId) {
      return { known: false, signedIn: false, accountId: null, fromStore: meta.exists };
    }
    const expectedSource = await this.#readBankSourceSafe();
    if (expectedSource && meta.source && meta.source !== expectedSource) {
      return { known: false, signedIn: false, accountId: null, fromStore: true };
    }
    return { known: true, signedIn: true, accountId: meta.accountId, fromStore: true };
  }

  #isolateBoundAccount() {
    const prevAccountId = this.persisted.boundAccountId;
    if (!prevAccountId) return { ok: true, isolated: false, prevAccountId: null, cleared: false };
    const hadLocal = hasLearningData(this.db, this.drafts) || this.drafts.length > 0;
    try {
      if (hadLocal) {
        this.#writeStash(prevAccountId);
      }
      const clearingState = {
        ...this.persisted,
        boundAccountId: null,
        stashedAccountId: prevAccountId,
        pendingClearAccountId: hadLocal ? prevAccountId : null,
        pendingOfflineAccountId: null,
        unattributedBlocked: false,
        lastRevision: 0,
        localDirty: false,
        syncedDrafts: emptySyncedDrafts()
      };
      // 先将归属变更与待清理标记原子落盘；落盘失败则不清空旧库，保留可恢复原记录并阻止混写
      this.#commitStateStrict(clearingState);
      this.boundSession = null;
      if (hadLocal) {
        clearLearningData(this.db);
        this.drafts = [];
        this.#saveDrafts();
        this.dataVersion++;
        this.onDataChanged();
        try {
          this.#commitStateStrict({ ...this.persisted, pendingClearAccountId: null });
        } catch (e) {
          this.log(`sync: clear pendingClearAccountId failed: ${e?.message}`);
        }
      }
      return { ok: true, isolated: true, prevAccountId, cleared: hadLocal };
    } catch (error) {
      this.log(`sync: isolate account ${prevAccountId} failed: ${error?.message}`);
      return { ok: false, isolated: false, prevAccountId, cleared: false, error };
    }
  }

  #isolatePendingOfflineAccount() {
    const offlineId = this.persisted.pendingOfflineAccountId;
    if (!offlineId) return { ok: true, isolated: false, prevAccountId: null, cleared: false };
    const hadLocal = hasLearningData(this.db, this.drafts) || this.drafts.length > 0;
    try {
      if (hadLocal) {
        this.#writeOfflineStash(offlineId);
      }
      const clearingState = {
        ...this.persisted,
        boundAccountId: null,
        stashedAccountId: offlineId,
        pendingOfflineAccountId: null,
        pendingClearAccountId: hadLocal ? offlineId : null,
        unattributedBlocked: false,
        lastRevision: 0,
        localDirty: false,
        syncedDrafts: emptySyncedDrafts()
      };
      this.#commitStateStrict(clearingState);
      if (hadLocal) {
        clearLearningData(this.db);
        this.drafts = [];
        this.#saveDrafts();
        this.dataVersion++;
        this.onDataChanged();
        try {
          this.#commitStateStrict({ ...this.persisted, pendingClearAccountId: null });
        } catch (e) {
          this.log(`sync: clear pendingClearAccountId failed: ${e?.message}`);
        }
      }
      return { ok: true, isolated: true, prevAccountId: offlineId, cleared: hadLocal };
    } catch (error) {
      this.log(`sync: isolate offline account ${offlineId} failed: ${error?.message}`);
      return { ok: false, isolated: false, prevAccountId: offlineId, cleared: false, error };
    }
  }

  #isolateUnattributedLocalData() {
    const hadLocal = hasLearningData(this.db, this.drafts) || this.drafts.length > 0;
    if (!hadLocal) {
      this.unattributedAtStartup = false;
      this.unattributedIsolationBlocked = false;
      if (this.persisted.unattributedBlocked) {
        try { this.#commitStateStrict({ ...this.persisted, unattributedBlocked: false }); } catch {}
      }
      return { ok: true, isolated: false, prevAccountId: null, cleared: false };
    }
    const quarantineId = `unattributed-${this.clock()}-${randomUUID().slice(0, 8)}`;
    try {
      this.#writeStash(quarantineId, { unattributed: true });
      const clearingState = {
        ...this.persisted,
        boundAccountId: null,
        stashedAccountId: quarantineId,
        pendingOfflineAccountId: null,
        pendingClearAccountId: quarantineId,
        unattributedBlocked: false,
        lastRevision: 0,
        localDirty: false,
        syncedDrafts: emptySyncedDrafts()
      };
      this.#commitStateStrict(clearingState);
      clearLearningData(this.db);
      this.drafts = [];
      this.#saveDrafts();
      this.dataVersion++;
      this.onDataChanged();
      this.unattributedAtStartup = false;
      this.unattributedIsolationBlocked = false;
      try {
        this.#commitStateStrict({ ...this.persisted, pendingClearAccountId: null });
      } catch (e) {
        this.log(`sync: clear pendingClearAccountId failed: ${e?.message}`);
      }
      return { ok: true, isolated: true, prevAccountId: quarantineId, cleared: true };
    } catch (error) {
      // 隔离暂存写入失败：保留可恢复本地原件，标记阻断以防下一个登录者混写或误传
      this.unattributedIsolationBlocked = true;
      try {
        this.#commitStateStrict({ ...this.persisted, unattributedBlocked: true });
      } catch {}
      this.log(`sync: isolate unattributed local data failed: ${error?.message}`);
      return { ok: false, isolated: false, prevAccountId: null, cleared: false, error };
    }
  }

  #commitPendingOfflineAccount(accountId) {
    const id = String(accountId || "");
    if (!id) return false;
    if (this.persisted.pendingOfflineAccountId === id) return true;
    try {
      this.#commitStateStrict({
        ...this.persisted,
        pendingOfflineAccountId: id,
        localDirty: true
      });
      return true;
    } catch (error) {
      this.log(`sync: commit pendingOfflineAccountId ${id} failed: ${error?.message}`);
      return false;
    }
  }

  #bindInitialAccount(accountId, { markDirtyIfData = true } = {}) {
    const id = String(accountId || "");
    if (!id) return { ok: false };
    if (this.persisted.boundAccountId === id) return { ok: true };
    if (this.persisted.boundAccountId !== null || this.persisted.stashedAccountId !== null) return { ok: false };
    if (this.unattributedAtStartup || this.unattributedIsolationBlocked || this.persisted.unattributedBlocked) return { ok: false };
    const hasData = markDirtyIfData && (hasLearningData(this.db, this.drafts) || this.drafts.length > 0);
    const nextState = {
      ...this.persisted,
      boundAccountId: id,
      pendingOfflineAccountId: null,
      unattributedBlocked: false,
      localDirty: this.persisted.localDirty || hasData
    };
    try {
      this.#commitStateStrict(nextState);
      return { ok: true };
    } catch (error) {
      this.log(`sync: bind initial account ${id} failed: ${error?.message}`);
      return { ok: false, error };
    }
  }

  #saveDrafts() {
    try { atomicWriteJson(this.draftsFile, { version: 1, drafts: this.drafts }); } catch (e) { this.log(`sync: save drafts failed: ${e?.message}`); }
  }

  #stashFile(accountId) {
    return path.join(this.stashDir, `account-${sanitizeAccountId(accountId)}.json`);
  }

  #writeStash(accountId, { unattributed = false } = {}) {
    const snapshot = readSyncSnapshot(this.db, { drafts: this.drafts, stripWebReview: true, stripAudioRef: false });
    atomicWriteJson(this.#stashFile(accountId), {
      version: 1,
      accountId: String(accountId),
      ...(unattributed ? { unattributed: true } : {}),
      savedAt: new Date(this.clock()).toISOString(),
      snapshot
    });
  }

  #writeOfflineStash(accountId) {
    const primary = this.#stashFile(accountId);
    const snapshot = readSyncSnapshot(this.db, { drafts: this.drafts, stripWebReview: true, stripAudioRef: false });
    const target = fs.existsSync(primary)
      ? path.join(this.stashDir, `account-${sanitizeAccountId(accountId)}.offline-${this.clock()}-${randomUUID().slice(0, 6)}.json`)
      : primary;
    atomicWriteJson(target, {
      version: 1,
      accountId: String(accountId),
      savedAt: new Date(this.clock()).toISOString(),
      snapshot
    });
  }

  #readStash(accountId) {
    const file = this.#stashFile(accountId);
    const data = readJsonFile(file, null);
    if (!data || String(data.accountId) !== String(accountId) || !data.snapshot) return null;
    return data.snapshot;
  }

  #readAllStashes(accountId) {
    const out = [];
    const extraFiles = [];
    const primary = this.#readStash(accountId);
    if (primary) out.push(primary);
    const prefix = `account-${sanitizeAccountId(accountId)}.offline-`;
    try {
      if (fs.existsSync(this.stashDir)) {
        const names = fs.readdirSync(this.stashDir)
          .filter((n) => n.startsWith(prefix) && n.endsWith(".json"))
          .sort();
        for (const name of names) {
          const full = path.join(this.stashDir, name);
          const data = readJsonFile(full, null);
          if (data && String(data.accountId) === String(accountId) && data.snapshot) {
            out.push(data.snapshot);
            extraFiles.push(full);
          }
        }
      }
    } catch {}
    return { snapshots: out, extraFiles };
  }

  status() {
    const boundId = this.persisted.boundAccountId;
    return {
      supported: true,
      state: this.runtimeState,
      syncing: this.runtimeState === "syncing",
      lastSyncAt: this.persisted.lastSyncAt,
      pendingChanges: this.persisted.localDirty,
      accountId: boundId,
      revision: this.persisted.lastRevision,
      dataVersion: this.dataVersion,
      accountSwitchSeq: this.accountSwitchSeq,
      receiptProtocol: 1,
      syncedDrafts: this.getSyncedDrafts()
    };
  }

  getSyncedDrafts(kind = null, id = null) {
    const boundId = this.persisted.boundAccountId;
    if (!boundId || this.persisted.syncedDrafts?.accountId !== boundId) return [];
    return Object.values(this.persisted.syncedDrafts.items || {}).filter(
      (d) => (!kind || d.kind === kind) && (!id || d.id === id)
    );
  }

  #recordConfirmedDrafts(accountId, { sentDrafts = [], remoteDrafts = null, revision = 0, replaceAll = false } = {}) {
    const acct = accountId != null && String(accountId) !== "" ? String(accountId) : null;
    if (!acct) {
      this.persisted.syncedDrafts = emptySyncedDrafts();
      return;
    }
    const items = (!replaceAll && this.persisted.syncedDrafts?.accountId === acct)
      ? { ...(this.persisted.syncedDrafts.items || {}) }
      : {};
    if (Array.isArray(remoteDrafts)) {
      for (const rd of remoteDrafts) {
        const rec = makeDraftReceipt(rd, revision);
        if (rec) items[`${rec.kind}:${rec.id}`] = rec;
      }
    } else if (Array.isArray(sentDrafts)) {
      for (const sd of sentDrafts) {
        const rec = makeDraftReceipt(sd, revision);
        if (rec) items[`${rec.kind}:${rec.id}`] = rec;
      }
    }
    this.persisted.syncedDrafts = { accountId: acct, items };
  }

  #areCurrentDraftsConfirmed(accountId) {
    if (!this.drafts.length) return true;
    const acct = String(accountId || "");
    if (!acct || this.persisted.syncedDrafts?.accountId !== acct) return false;
    const map = this.persisted.syncedDrafts.items || {};
    for (const d of this.drafts) {
      const rec = makeDraftReceipt(d, 0);
      if (!rec) continue;
      const confirmed = map[`${rec.kind}:${rec.id}`];
      if (!confirmed) return false;
      if (confirmed.deleted !== rec.deleted) return false;
      if (confirmed.savedAt !== rec.savedAt || confirmed.version !== rec.version) return false;
    }
    return true;
  }

  async readDraftsSnapshot({ kind = null, id = null, requestedAccountId = null } = {}) {
    const empty = { drafts: [], syncedDrafts: [], accountId: null, receiptProtocol: 1 };
    if (this.disposed) return empty;
    const reqAcct = requestedAccountId != null && String(requestedAccountId).trim()
      ? String(requestedAccountId).trim()
      : null;
    if (
      this.persisted.pendingClearAccountId ||
      this.persisted.unattributedBlocked ||
      this.unattributedIsolationBlocked ||
      this.inAccountSwitch
    ) {
      return empty;
    }

    const boundId = this.persisted.boundAccountId;
    const pendingOfflineId = this.persisted.pendingOfflineAccountId;
    if (!this.account) {
      if (reqAcct && boundId && reqAcct !== boundId) return empty;
      return {
        drafts: this.getDrafts(kind, id),
        syncedDrafts: this.getSyncedDrafts(kind, id),
        accountId: boundId,
        receiptProtocol: 1
      };
    }

    const effectiveId = boundId ?? (this.persisted.stashedAccountId !== null ? pendingOfflineId : null);
    if (!effectiveId) return empty;
    if (reqAcct && reqAcct !== effectiveId) return empty;

    const trusted = await this.#resolveTrustedAccount();
    if (trusted.known) {
      if (!trusted.signedIn || !trusted.accountId || trusted.accountId !== effectiveId) {
        return empty;
      }
    } else {
      // 身份不能直接由可信存储确认（例如旧 0.3.3 remember=false、已登出、或账户文件损坏）
      const meta = this.#readTrustedAccountStoreMeta();
      if (meta.exists && !meta.valid) return empty;
      if (this.runtimeState === "guest") return empty;
      if (!boundId) return empty;
      const cur = await this.#currentSessionState();
      if (cur.known) {
        if (cur.session == null) return empty;
        if (cur.accountId && cur.accountId !== boundId) return empty;
        if (this.boundSession != null && cur.session !== this.boundSession) return empty;
      } else if (!cur.networkError) {
        return empty;
      }
    }

    return {
      drafts: this.getDrafts(kind, id),
      syncedDrafts: boundId ? this.getSyncedDrafts(kind, id) : [],
      accountId: effectiveId,
      receiptProtocol: 1
    };
  }

  getDrafts(kind = null, id = null) {
    return this.drafts.filter((d) => (!kind || d.kind === kind) && (!id || d.id === id));
  }

  #mergeDraftsInMemory(list) {
    if (!Array.isArray(list) || !list.length) return false;
    const byKey = new Map(this.drafts.map((d) => [`${d.kind}:${d.id}`, d]));
    let changed = false;
    for (const item of list) {
      if (!item || typeof item !== "object" || !DRAFT_KINDS.includes(item.kind) || !isValidDraftId(item.id)) continue;
      const key = `${item.kind}:${item.id}`;
      const updatedAt = typeof item.updatedAt === "string" && Number.isFinite(Date.parse(item.updatedAt))
        ? item.updatedAt : new Date(this.clock()).toISOString();
      const next = { kind: item.kind, id: item.id, updatedAt, data: item.data === undefined ? null : item.data };
      const cur = byKey.get(key);
      if (cur && draftTimestamp(next) < draftTimestamp(cur)) continue;
      if (!cur || JSON.stringify(cur.data) !== JSON.stringify(next.data) || cur.updatedAt !== next.updatedAt) {
        byKey.set(key, next);
        changed = true;
      }
    }
    if (changed) {
      this.drafts = [...byKey.values()].sort((a, b) => (`${a.kind}:${a.id}`).localeCompare(`${b.kind}:${b.id}`));
    }
    return changed;
  }

  upsertDrafts(list) {
    const changed = this.#mergeDraftsInMemory(list);
    if (changed) {
      this.#saveDrafts();
      this.notifyLocalChange();
    }
    return changed;
  }

  notifyLocalChange() {
    if (this.disposed) return;
    this.writeEpoch++;
    // 旧 0.3.3 代理或断网作答期间，通过可信本地会话元数据确立首次归属或离线待切号归属
    if (this.account && this.persisted.boundAccountId === null && !this.persisted.pendingClearAccountId && !this.unattributedIsolationBlocked && !this.persisted.unattributedBlocked) {
      let trustedSyncId = this.#readAccountSessionIdSync();
      if (!trustedSyncId) {
        const meta = this.#readTrustedAccountStoreMeta();
        if (meta.exists && meta.valid && meta.signedIn && meta.accountId) {
          const expectedSource = this.#readBankSourceSync();
          if (expectedSource !== undefined && (!expectedSource || !meta.source || meta.source === expectedSource)) {
            trustedSyncId = meta.accountId;
          }
        }
      }
      if (trustedSyncId) {
        if (this.persisted.stashedAccountId === null && !this.unattributedAtStartup) {
          this.#bindInitialAccount(trustedSyncId);
        } else if (this.persisted.stashedAccountId !== null && !this.persisted.pendingOfflineAccountId) {
          this.#commitPendingOfflineAccount(trustedSyncId);
        }
      }
    }
    if (!this.persisted.localDirty) {
      this.persisted.localDirty = true;
      this.#saveState();
    }
    if (!this.armed) return;
    if (this.inFlight) {
      this.followUp = true;
      return;
    }
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow({ reason: "write" });
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  #startPolling() {
    if (this.pollTimer || this.disposed || this.pollMs <= 0) return;
    this.pollTimer = setInterval(() => {
      if (!this.armed || this.disposed || this.inFlight) return;
      void this.syncNow({ reason: "poll" });
    }, this.pollMs);
    this.pollTimer.unref?.();
  }

  #stopTimers() {
    clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  #recordRejectedSwitchDrafts(ownerAccountId, list) {
    if (!ownerAccountId || !Array.isArray(list) || !list.length) return;
    const key = String(ownerAccountId);
    let set = this.rejectedSwitchDrafts.get(key);
    if (!set) {
      set = new Set();
      this.rejectedSwitchDrafts.set(key, set);
    }
    for (const d of list) {
      const fp = draftFingerprint(d);
      if (fp) set.add(fp);
    }
  }

  #collectForeignDraftFingerprints(targetAccountId) {
    const out = new Set();
    const target = targetAccountId != null ? String(targetAccountId) : null;
    try {
      if (fs.existsSync(this.stashDir)) {
        for (const name of fs.readdirSync(this.stashDir)) {
          if (!name.startsWith("account-") || !name.endsWith(".json")) continue;
          const parsed = readJsonFile(path.join(this.stashDir, name), null);
          if (!parsed || !parsed.accountId || !Array.isArray(parsed.snapshot?.drafts)) continue;
          if (target && String(parsed.accountId) === target) continue;
          for (const d of parsed.snapshot.drafts) {
            const fp = draftFingerprint(d);
            if (fp) out.add(fp);
          }
        }
      }
    } catch {}
    for (const [ownerId, set] of this.rejectedSwitchDrafts.entries()) {
      if (target && ownerId === target) continue;
      for (const fp of set) out.add(fp);
    }
    return out;
  }

  #filterForeignDrafts(list, targetAccountId) {
    if (!Array.isArray(list) || !list.length) return [];
    const foreign = this.#collectForeignDraftFingerprints(targetAccountId);
    if (!foreign.size) return list;
    const own = new Set(this.drafts.map(draftFingerprint).filter(Boolean));
    return list.filter((d) => {
      const fp = draftFingerprint(d);
      return !fp || !foreign.has(fp) || own.has(fp);
    });
  }

  async acceptIncomingDrafts(list, { accountId = null, accountSwitchSeq = null } = {}) {
    if (this.disposed) return { accepted: false, reason: "disposed" };
    if (!Array.isArray(list) || !list.length) return { accepted: true, changed: false };
    const reqAccountId = accountId != null && String(accountId) !== "" ? String(accountId) : null;
    const reqSwitchSeq = accountSwitchSeq != null && Number.isFinite(Number(accountSwitchSeq)) ? Number(accountSwitchSeq) : null;

    if (reqSwitchSeq !== null && reqSwitchSeq !== this.accountSwitchSeq) {
      return { accepted: false, reason: "switch_seq_mismatch" };
    }
    if (this.persisted.pendingClearAccountId || this.persisted.unattributedBlocked || this.unattributedIsolationBlocked) {
      return { accepted: false, reason: "isolation_blocked" };
    }
    if (this.inAccountSwitch) {
      const explicitMatch = reqAccountId !== null &&
        this.persisted.boundAccountId === reqAccountId &&
        reqSwitchSeq === this.accountSwitchSeq;
      if (!explicitMatch) {
        const trusted = (reqAccountId !== null && this.persisted.boundAccountId === null && reqSwitchSeq === this.accountSwitchSeq)
          ? await this.#resolveTrustedAccount()
          : null;
        const explicitSwitchMatch = Boolean(
          trusted?.known && trusted.signedIn && trusted.accountId === reqAccountId &&
          (!this.persisted.pendingOfflineAccountId || this.persisted.pendingOfflineAccountId === reqAccountId)
        );
        if (!explicitSwitchMatch) return { accepted: false, reason: "switch_in_progress" };
        const filteredDuringSwitch = this.#filterForeignDrafts(list, reqAccountId);
        if (!filteredDuringSwitch.length) return { accepted: false, reason: "foreign_account_draft" };
        if (!this.#commitPendingOfflineAccount(reqAccountId)) {
          return { accepted: false, reason: "state_save_failed" };
        }
        const changed = this.upsertDrafts(filteredDuringSwitch);
        return { accepted: true, changed, acceptedDrafts: filteredDuringSwitch.map((d) => makeDraftReceipt(d, 0)).filter(Boolean) };
      }
    }
    if (this.persisted.boundAccountId === null && this.persisted.stashedAccountId !== null) {
      if (reqAccountId !== null) {
        const trusted = await this.#resolveTrustedAccount();
        if (trusted.known && trusted.signedIn && trusted.accountId === reqAccountId) {
          if (this.persisted.pendingOfflineAccountId && this.persisted.pendingOfflineAccountId !== reqAccountId) {
            const iso = this.#isolatePendingOfflineAccount();
            if (!iso.ok) return { accepted: false, reason: "isolation_failed" };
          }
          const filteredPending = this.#filterForeignDrafts(list, reqAccountId);
          if (!filteredPending.length) return { accepted: false, reason: "foreign_account_draft" };
          if (!this.#commitPendingOfflineAccount(reqAccountId)) {
            return { accepted: false, reason: "state_save_failed" };
          }
          const changed = this.upsertDrafts(filteredPending);
          return { accepted: true, changed, acceptedDrafts: filteredPending.map((d) => makeDraftReceipt(d, 0)).filter(Boolean) };
        }
      }
      if (reqAccountId === null || reqAccountId === this.persisted.stashedAccountId) {
        this.#recordRejectedSwitchDrafts(this.persisted.stashedAccountId, list);
      }
      return { accepted: false, reason: "pending_account_switch" };
    }
    if (reqAccountId !== null && this.persisted.boundAccountId !== null && reqAccountId !== this.persisted.boundAccountId) {
      return { accepted: false, reason: "account_mismatch" };
    }
    if (this.account) {
      const trusted = await this.#resolveTrustedAccount();
      if (trusted.known) {
        if (!trusted.signedIn) {
          if (this.persisted.boundAccountId !== null) return { accepted: false, reason: "signed_out" };
        } else if (trusted.accountId !== null) {
          if (this.persisted.boundAccountId !== null && trusted.accountId !== this.persisted.boundAccountId) {
            return { accepted: false, reason: "session_account_mismatch" };
          }
          if (reqAccountId !== null && trusted.accountId !== reqAccountId) {
            return { accepted: false, reason: "session_account_mismatch" };
          }
          if (this.persisted.boundAccountId === null && this.persisted.stashedAccountId === null && !this.unattributedAtStartup) {
            const bound = this.#bindInitialAccount(trusted.accountId);
            if (!bound.ok) return { accepted: false, reason: "bind_failed" };
          }
        }
      }
    }
    const targetAccountId = reqAccountId ?? this.persisted.boundAccountId;
    const filtered = (reqAccountId === null || reqSwitchSeq === null)
      ? this.#filterForeignDrafts(list, targetAccountId)
      : list;
    if (!filtered.length) return { accepted: false, reason: "foreign_account_draft" };
    const changed = this.upsertDrafts(filtered);
    return { accepted: true, changed, acceptedDrafts: filtered.map((d) => makeDraftReceipt(d, 0)).filter(Boolean) };
  }

  #sanitizeDraftPayload(draftPayload) {
    if (!draftPayload || !Array.isArray(draftPayload.drafts) || !draftPayload.drafts.length) return null;
    const reqAccountId = draftPayload.accountId != null && String(draftPayload.accountId) !== "" ? String(draftPayload.accountId) : null;
    const reqSwitchSeq = draftPayload.accountSwitchSeq != null && Number.isFinite(Number(draftPayload.accountSwitchSeq)) ? Number(draftPayload.accountSwitchSeq) : null;

    if (reqSwitchSeq !== null && reqSwitchSeq !== this.accountSwitchSeq) return null;
    if (this.inAccountSwitch) {
      const explicitMatch = reqAccountId !== null &&
        this.persisted.boundAccountId === reqAccountId &&
        reqSwitchSeq === this.accountSwitchSeq;
      if (!explicitMatch) {
        if (this.persisted.stashedAccountId) this.#recordRejectedSwitchDrafts(this.persisted.stashedAccountId, draftPayload.drafts);
        return null;
      }
    }
    if (this.persisted.boundAccountId === null && this.persisted.stashedAccountId !== null && reqAccountId === null) {
      this.#recordRejectedSwitchDrafts(this.persisted.stashedAccountId, draftPayload.drafts);
      return null;
    }
    if (reqAccountId !== null && this.persisted.boundAccountId !== null && reqAccountId !== this.persisted.boundAccountId) {
      return null;
    }
    return {
      drafts: draftPayload.drafts,
      accountId: reqAccountId,
      accountSwitchSeq: reqSwitchSeq,
      entrySwitchSeq: this.accountSwitchSeq
    };
  }

  #abortStaleInFlight(fallbackState = "idle") {
    this.authGeneration++;
    this.followUp = false;
    this.inAccountSwitch = false;
    this.#stopTimers();
    const abort = this.inFlightAbort;
    this.inFlight = null;
    this.inFlightAbort = null;
    this.inFlightAccountId = null;
    this.inFlightSession = null;
    if (this.runtimeState === "syncing") this.runtimeState = fallbackState;
    try { abort?.abort(); } catch {}
  }

  #pauseForExpired() {
    this.authGeneration++;
    this.armed = false;
    this.followUp = false;
    this.queuedOpts = null;
    this.inAccountSwitch = false;
    this.#stopTimers();
    this.runtimeState = "guest";
    const abort = this.inFlightAbort;
    this.inFlight = null;
    this.inFlightAbort = null;
    this.inFlightAccountId = null;
    this.inFlightSession = null;
    this.boundSession = null;
    try { abort?.abort(); } catch {}
  }

  onSignedOut() {
    this.authGeneration++;
    this.armed = false;
    this.followUp = false;
    this.queuedOpts = null;
    this.inAccountSwitch = false;
    this.#stopTimers();
    this.runtimeState = "guest";
    const abort = this.inFlightAbort;
    this.inFlight = null;
    this.inFlightAbort = null;
    this.inFlightAccountId = null;
    this.inFlightSession = null;
    this.boundSession = null;
    try { abort?.abort(); } catch {}
    if (this.persisted.boundAccountId) {
      this.#isolateBoundAccount();
    } else if (this.persisted.pendingOfflineAccountId) {
      this.#isolatePendingOfflineAccount();
    } else if (hasLearningData(this.db, this.drafts) || this.drafts.length > 0) {
      this.#isolateUnattributedLocalData();
    }
  }

  async onAuthStateChanged(info) {
    if (this.disposed || !info || typeof info !== "object") return this.status();
    const signedIn = Boolean(info.signedIn);
    const status = String(info.status || (signedIn ? "signedIn" : "guest"));
    const nextAccountId = info.accountId != null && String(info.accountId) !== "" ? String(info.accountId) : null;

    if (!signedIn) {
      const beforeSeq = this.loginTriggerSeq;
      if (await this.#hasActiveSession()) return this.status();
      if (this.disposed || this.loginTriggerSeq !== beforeSeq) return this.status();
      if (status === "expired") this.#pauseForExpired();
      else this.onSignedOut();
      return this.status();
    }

    if (nextAccountId) {
      if (this.persisted.boundAccountId && this.persisted.boundAccountId !== nextAccountId) {
        // 主进程已切换为另一账号：立即中止旧在途请求并先将旧账号本地记录隔离暂存
        this.#abortStaleInFlight("idle");
        this.#isolateBoundAccount();
      } else if (this.persisted.boundAccountId === null && this.persisted.stashedAccountId === null) {
        // 首次登录即刻落盘归属，防止尚未完成首个 GET /head 就断网重启导致串号
        this.#bindInitialAccount(nextAccountId);
      }
    }
    return this.status();
  }

  async trigger(reason = "manual", { draftPayload = null } = {}) {
    if (this.disposed) return this.status();
    if (reason === "logout" || reason === "expired") {
      const beforeSeq = this.loginTriggerSeq;
      const cur = await this.#currentSessionState();
      if (this.disposed || this.loginTriggerSeq !== beforeSeq) {
        return this.status();
      }
      const activeSession = cur.known ? cur.session != null : Boolean(cur.networkError);
      if (activeSession) {
        // 若已有新账号登录导致活跃会话与当前绑定/在途旧会话不一致，不误杀新会话，但立即中止旧在途并隔离旧库
        if (reason === "logout" && cur.known && cur.session != null) {
          const trusted = await this.#resolveTrustedAccount();
          if (this.disposed || this.loginTriggerSeq !== beforeSeq) {
            return this.status();
          }
          const activeAcct = trusted.known && trusted.signedIn ? trusted.accountId : cur.accountId;
          const boundForeign = Boolean(activeAcct && this.persisted.boundAccountId && this.persisted.boundAccountId !== activeAcct);
          const pendingForeign = Boolean(
            activeAcct &&
            this.persisted.boundAccountId === null &&
            this.persisted.pendingOfflineAccountId &&
            this.persisted.pendingOfflineAccountId !== activeAcct
          );
          const inFlightStale = Boolean(
            this.inFlight &&
            !this.inAccountSwitch &&
            ((this.inFlightSession != null && cur.session !== this.inFlightSession) ||
              (activeAcct && this.inFlightAccountId && this.inFlightAccountId !== activeAcct))
          );
          if (inFlightStale || (boundForeign && !this.inAccountSwitch)) {
            this.#abortStaleInFlight("idle");
          }
          if (boundForeign) {
            this.#isolateBoundAccount();
          } else if (pendingForeign) {
            this.#isolatePendingOfflineAccount();
          }
        }
        return this.status();
      }
      if (reason === "expired") this.#pauseForExpired();
      else this.onSignedOut();
      return this.status();
    }
    if (reason === "login") {
      this.loginTriggerSeq++;
      if (this.account) {
        const trusted = await this.#resolveTrustedAccount();
        if (this.disposed) return this.status();
        const activeAcct = trusted.known && trusted.signedIn ? trusted.accountId : null;
        const boundForeign = Boolean(activeAcct && this.persisted.boundAccountId && this.persisted.boundAccountId !== activeAcct);
        const pendingForeign = Boolean(
          activeAcct &&
          this.persisted.boundAccountId === null &&
          this.persisted.pendingOfflineAccountId &&
          this.persisted.pendingOfflineAccountId !== activeAcct
        );
        let staleInFlight = Boolean(
          this.inFlight &&
          activeAcct &&
          this.inFlightAccountId &&
          this.inFlightAccountId !== activeAcct
        );
        if (!staleInFlight && this.inFlight && this.inFlightSession != null && !trusted.known) {
          const cur = await this.#currentSessionState();
          if (this.disposed) return this.status();
          if (cur.known && cur.session != null && cur.session !== this.inFlightSession) {
            staleInFlight = true;
          }
        }
        if (staleInFlight || boundForeign) {
          this.#abortStaleInFlight("idle");
        }
        if (boundForeign) {
          const iso = this.#isolateBoundAccount();
          if (!iso.ok) {
            this.runtimeState = "offline";
            return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
          }
        } else if (pendingForeign) {
          const iso = this.#isolatePendingOfflineAccount();
          if (!iso.ok) {
            this.runtimeState = "offline";
            return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
          }
        }
      }
    }
    this.armed = true;
    this.#startPolling();
    if (reason === "focus" && this.clock() - this.lastAttemptMs < this.focusMinGapMs && !this.persisted.localDirty) {
      return this.status();
    }
    return this.syncNow({ reason, draftPayload });
  }

  dispose() {
    this.disposed = true;
    this.authGeneration++;
    this.armed = false;
    this.followUp = false;
    this.queuedOpts = null;
    this.inAccountSwitch = false;
    this.#stopTimers();
    const abort = this.inFlightAbort;
    this.inFlight = null;
    this.inFlightAbort = null;
    this.inFlightAccountId = null;
    this.inFlightSession = null;
    this.boundSession = null;
    try { abort?.abort(); } catch {}
  }

  async #peekLocalSession() {
    if (!this.account) return { known: true, session: null, accountId: null };
    if (Object.prototype.hasOwnProperty.call(this.account, "session")) {
      const s = this.account.session;
      const uid = s && typeof s === "object" && s.user?.id != null ? String(s.user.id) : null;
      return { known: true, session: s ?? null, accountId: uid };
    }
    if (typeof this.account.currentSession === "function") {
      try {
        const info = await this.account.currentSession();
        if (info && typeof info === "object") {
          return {
            known: true,
            session: info.session ?? null,
            accountId: info.accountId != null ? String(info.accountId) : null
          };
        }
      } catch {
        return { known: false, session: null, accountId: null };
      }
    }
    return { known: false, session: null, accountId: null };
  }

  async #currentSessionState() {
    if (!this.account) return { known: true, session: null, accountId: null, networkError: false };
    const local = await this.#peekLocalSession();
    if (local.known) return { ...local, networkError: false };
    if (typeof this.account.currentSession === "function") {
      // 新外壳提供了 currentSession 但调用异常：fail-closed，不再回退触发额外网络刷新
      return { known: false, session: null, accountId: null, networkError: false };
    }
    try {
      const current = await this.#getCredentials();
      return {
        known: true,
        session: current ? current.session : null,
        accountId: current?.accountId != null ? String(current.accountId) : null,
        networkError: false
      };
    } catch (error) {
      return { known: false, session: null, accountId: null, networkError: error?.code === "NETWORK" };
    }
  }

  async #hasActiveSession() {
    const cur = await this.#currentSessionState();
    if (cur.known) return cur.session != null;
    // AccountApi.aiCredentials 仅在存在活动会话时才会因刷新触发 NETWORK；未登录直接抛 LOGIN_REQUIRED。
    return Boolean(cur.networkError);
  }

  async #getCredentials() {
    if (!this.account) return null;
    let config;
    try { config = await this.getBankConfig(); }
    catch { return null; }
    let conn;
    try { conn = bankConnection(() => config); }
    catch { return null; }
    try {
      const creds = await this.account.aiCredentials(conn);
      // 仅在真正账号登录时同步；旧访问码模式或未登录绝不发同步请求
      if (!creds?.token || creds.session == null) return null;
      return creds;
    } catch (error) {
      if (isNetworkFailure(error)) throw Object.assign(new Error("NETWORK"), { code: "NETWORK" });
      if (LOGIN_ERRORS.has(error?.code)) return null;
      return null;
    }
  }

  async #isSessionStale(startGen, creds) {
    if (this.disposed || startGen !== this.authGeneration) return true;
    const cur = await this.#currentSessionState();
    if (this.disposed || startGen !== this.authGeneration) return true;
    if (!cur.known) return true; // fail-closed：刷新断网或身份不明时绝不采纳旧响应
    return cur.session == null || cur.session !== creds.session;
  }

  #staleResult(startGen, fallbackState = "idle") {
    if (!this.disposed && startGen === this.authGeneration && this.runtimeState === "syncing") {
      this.runtimeState = fallbackState;
    }
    return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
  }

  async #apiRequest(creds, method, route, bodyObj, runSignal) {
    const base = this.syncBaseUrlOverride ? this.syncBaseUrlOverride.replace(/\/+$/, "") : defaultSyncBase(creds.source);
    let retriedAuth = false;
    for (;;) {
      if (runSignal?.aborted) throw Object.assign(new Error("ABORTED"), { code: "ABORTED", aborted: true });
      const headers = {
        Accept: "application/json",
        "Accept-Encoding": "gzip",
        Authorization: `Bearer ${creds.token}`
      };
      let body;
      if (bodyObj !== undefined) {
        const raw = Buffer.from(JSON.stringify(bodyObj), "utf8");
        headers["Content-Type"] = "application/json";
        if (raw.length >= GZIP_MIN_BYTES) {
          body = gzipSync(raw, { level: 6 });
          headers["Content-Encoding"] = "gzip";
        } else {
          body = raw;
        }
      }
      const timeoutSignal = AbortSignal.timeout(this.requestTimeoutMs);
      const signal = runSignal ? AbortSignal.any([timeoutSignal, runSignal]) : timeoutSignal;
      let res;
      try {
        res = await this.fetch(`${base}${route}`, {
          method,
          headers,
          body,
          redirect: "error",
          signal
        });
      } catch (error) {
        if (runSignal?.aborted) throw Object.assign(new Error("ABORTED"), { code: "ABORTED", aborted: true });
        throw Object.assign(new Error("NETWORK"), { code: "NETWORK", cause: error });
      }
      if (runSignal?.aborted) throw Object.assign(new Error("ABORTED"), { code: "ABORTED", aborted: true });
      const json = await res.json().catch(() => null);
      if (res.ok && json && String(json.code) === "200") return json.data;
      const errCode = String(json?.error || json?.code || res.status);
      if (res.status === 401 && errCode === "TOKEN_EXPIRED" && !retriedAuth && this.account?.retryAccess) {
        retriedAuth = true;
        try {
          creds.token = await this.account.retryAccess(creds.session, creds.token);
        } catch (err) {
          if (runSignal?.aborted) throw Object.assign(new Error("ABORTED"), { code: "ABORTED", aborted: true });
          if (isNetworkFailure(err)) throw Object.assign(new Error("NETWORK"), { code: "NETWORK", cause: err });
          if (LOGIN_ERRORS.has(err?.code)) {
            await this.account?.observeAi?.(creds, null, err.code);
            throw Object.assign(new Error(err.code), { code: err.code, authFailure: true });
          }
          throw err;
        }
        if (runSignal?.aborted) throw Object.assign(new Error("ABORTED"), { code: "ABORTED", aborted: true });
        continue;
      }
      if (res.status === 401 || (res.status === 403 && errCode === "ACCOUNT_DISABLED")) {
        await this.account?.observeAi?.(creds, json, errCode);
        throw Object.assign(new Error(errCode), { code: errCode, authFailure: true });
      }
      if (res.status >= 500 || res.status === 429) {
        throw Object.assign(new Error("SERVER_UNAVAILABLE"), { code: "NETWORK", status: res.status });
      }
      throw Object.assign(new Error(json?.message || json?.msg || errCode), { code: errCode, status: res.status });
    }
  }

  syncNow({ reason = "manual", force = false, draftPayload = null } = {}) {
    if (this.disposed) return Promise.resolve({ ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false });
    if (reason === "login") this.loginTriggerSeq++;
    const safeDrafts = this.#sanitizeDraftPayload(draftPayload);
    if (this.inFlight) {
      const mustWaitNext =
        force ||
        reason === "manual" ||
        reason === "login" ||
        reason === "online" ||
        this.inFlightGen !== this.authGeneration;
      if (!mustWaitNext) return this.inFlight;
      const queuedGen = this.authGeneration;
      if (!this.queuedOpts || this.queuedOpts.gen !== queuedGen) {
        this.queuedOpts = { gen: queuedGen, reason, force: Boolean(force), draftPayload: safeDrafts };
      } else {
        this.queuedOpts.force = this.queuedOpts.force || Boolean(force);
        if (reason === "login" || reason === "manual") this.queuedOpts.reason = reason;
        if (safeDrafts && (!this.queuedOpts.draftPayload || this.queuedOpts.draftPayload.entrySwitchSeq === safeDrafts.entrySwitchSeq)) {
          this.queuedOpts.draftPayload = safeDrafts;
        }
      }
      if (!this.queuedRun) {
        const waitFor = this.inFlight;
        this.queuedRun = waitFor.catch(() => null).then(() => {
          const opts = this.queuedOpts;
          this.queuedRun = null;
          this.queuedOpts = null;
          if (this.disposed || !opts || opts.gen !== this.authGeneration) {
            return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
          }
          return this.syncNow({ reason: opts.reason, force: opts.force, draftPayload: opts.draftPayload });
        });
      }
      return this.queuedRun;
    }
    const startGen = this.authGeneration;
    const startLoginSeq = this.loginTriggerSeq;
    const controller = new AbortController();
    this.inFlightGen = startGen;
    this.inFlightAbort = controller;
    this.inFlightAccountId = this.persisted.boundAccountId;
    this.inFlightSession = null;
    const run = this.#executeSync({ reason, force, startGen, startLoginSeq, signal: controller.signal, draftPayload: safeDrafts }).finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null;
        this.inFlightAbort = null;
        this.inFlightAccountId = null;
        this.inFlightSession = null;
        if (!this.disposed && startGen === this.authGeneration && this.runtimeState === "syncing") {
          this.runtimeState = "idle";
        }
      }
      if (this.followUp && !this.queuedRun && this.armed && !this.disposed && startGen === this.authGeneration) {
        this.followUp = false;
        clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          void this.syncNow({ reason: "followup" });
        }, 500);
        this.debounceTimer.unref?.();
      }
    });
    this.inFlight = run;
    return run;
  }

  async #executeSync({ reason, force, startGen, startLoginSeq, signal, draftPayload = null }) {
    this.lastAttemptMs = this.clock();
    clearTimeout(this.debounceTimer);
    this.debounceTimer = null;

    // 若存在未隔离成功或启动检测到的不明旧记录，先隔离暂存；隔离失败则阻断同步，保留本地原件
    if (this.persisted.unattributedBlocked || this.unattributedIsolationBlocked || this.unattributedAtStartup) {
      const isoUnattr = this.#isolateUnattributedLocalData();
      if (!isoUnattr.ok) {
        this.runtimeState = "offline";
        return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
      }
    }

    // 优先通过可信本地会话（新外壳 currentSession / 旧 0.3.3 trainer-account.json 元数据）确立首次归属或隔离异号
    const trustedLocal = await this.#resolveTrustedAccount();
    if (this.disposed || startGen !== this.authGeneration) {
      return this.#staleResult(startGen);
    }
    if (trustedLocal.known && trustedLocal.signedIn && trustedLocal.accountId) {
      this.inFlightAccountId = trustedLocal.accountId;
      if (this.persisted.boundAccountId === null && this.persisted.stashedAccountId === null) {
        const bound = this.#bindInitialAccount(trustedLocal.accountId);
        if (!bound.ok) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
      } else if (this.persisted.boundAccountId && this.persisted.boundAccountId !== trustedLocal.accountId) {
        const iso = this.#isolateBoundAccount();
        if (!iso.ok) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
      } else if (this.persisted.boundAccountId === null && this.persisted.pendingOfflineAccountId && this.persisted.pendingOfflineAccountId !== trustedLocal.accountId) {
        const iso = this.#isolatePendingOfflineAccount();
        if (!iso.ok) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
      }
    }

    let creds;
    try {
      creds = await this.#getCredentials();
    } catch (error) {
      if (this.disposed || startGen !== this.authGeneration) {
        return this.#staleResult(startGen);
      }
      if (error?.code === "NETWORK") {
        this.runtimeState = "offline";
        return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
      }
      this.runtimeState = "guest";
      return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
    }

    if (this.disposed || startGen !== this.authGeneration) {
      return this.#staleResult(startGen);
    }
    if (!creds) {
      // 若在查凭据期间已有新登录触发排队，不要误清空 queuedOpts
      if (this.loginTriggerSeq !== startLoginSeq || this.queuedOpts?.reason === "login") {
        return this.#staleResult(startGen);
      }
      this.#pauseForExpired();
      return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
    }

    // 兼容由 aiCredentials 透传 accountId 的场景（即使后续 GET /head 断网也能先固化首次归属）
    this.inFlightSession = creds.session ?? null;
    const credsAccountId = creds.accountId != null && String(creds.accountId) !== "" ? String(creds.accountId) : null;
    if (credsAccountId) {
      this.inFlightAccountId = credsAccountId;
      if (this.persisted.boundAccountId === null && this.persisted.stashedAccountId === null) {
        const bound = this.#bindInitialAccount(credsAccountId);
        if (!bound.ok) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
      } else if (this.persisted.boundAccountId && this.persisted.boundAccountId !== credsAccountId) {
        const iso = this.#isolateBoundAccount();
        if (!iso.ok) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
      } else if (this.persisted.boundAccountId === null && this.persisted.pendingOfflineAccountId && this.persisted.pendingOfflineAccountId !== credsAccountId) {
        const iso = this.#isolatePendingOfflineAccount();
        if (!iso.ok) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
      }
    }

    this.armed = true;
    this.#startPolling();
    this.runtimeState = "syncing";

    const epochAtStart = this.writeEpoch;
    try {
      const sameAccountHint = this.persisted.boundAccountId !== null;
      const headPath = sameAccountHint
        ? `/v1/learning/sync/head?sinceRevision=${this.persisted.lastRevision}`
        : "/v1/learning/sync/head";
      const head = await this.#apiRequest(creds, "GET", headPath, undefined, signal);
      if (await this.#isSessionStale(startGen, creds)) {
        return this.#staleResult(startGen);
      }
      const remoteAccountId = String(head.accountId);
      this.inFlightAccountId = remoteAccountId;

      // 情况 1：换了账号或登出隔离后首次恢复/切换！绝不把旧账号的本地数据上传到新账号
      if (
        (this.persisted.boundAccountId && this.persisted.boundAccountId !== remoteAccountId) ||
        (this.persisted.boundAccountId === null && this.persisted.stashedAccountId !== null)
      ) {
        const prevOwner = this.persisted.boundAccountId ?? this.persisted.stashedAccountId;
        if (draftPayload && prevOwner && prevOwner !== remoteAccountId && draftPayload.accountId !== remoteAccountId) {
          this.#recordRejectedSwitchDrafts(prevOwner, draftPayload.drafts);
        }
        const result = await this.#switchAccount(creds, remoteAccountId, startGen, signal, draftPayload);
        if (result.stale || this.disposed || startGen !== this.authGeneration) {
          return this.#staleResult(startGen);
        }
        if (result.failed) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
        this.runtimeState = "synced";
        return { ...this.status(), ...result, synced: true };
      }

      // 情况 1.5：首次登录确认归属——在发送 POST /sync 前先将 boundAccountId 严格落盘，
      // 防止 POST 失败后进程重启切号误将旧账号未同步数据传给新账号
      const acceptDraftsForAccount = () => {
        if (!draftPayload) return;
        if (draftPayload.entrySwitchSeq !== this.accountSwitchSeq) return;
        if (draftPayload.accountId !== null && draftPayload.accountId !== remoteAccountId) return;
        if (draftPayload.accountSwitchSeq !== null && draftPayload.accountSwitchSeq !== this.accountSwitchSeq) return;
        const safeList = (draftPayload.accountId === null || draftPayload.accountSwitchSeq === null)
          ? this.#filterForeignDrafts(draftPayload.drafts, remoteAccountId)
          : draftPayload.drafts;
        if (safeList.length) this.upsertDrafts(safeList);
      };
      if (this.persisted.boundAccountId === null) {
        acceptDraftsForAccount();
        const bound = this.#bindInitialAccount(remoteAccountId);
        if (!bound.ok) {
          this.runtimeState = "offline";
          return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
        }
      } else {
        acceptDraftsForAccount();
      }

      // 情况 2：同一账号，本地无改动、云端版本未变且当前所有后台草稿已有远端确认回执 → 零数据往返，直接完成
      const localHasData = hasLearningData(this.db, this.drafts);
      const localHasAny = localHasData || (this.persisted.boundAccountId === remoteAccountId && this.drafts.length > 0);
      const allDraftsConfirmed = this.#areCurrentDraftsConfirmed(remoteAccountId);
      if (this.persisted.boundAccountId === remoteAccountId && !this.persisted.localDirty && !head.changed && !force && allDraftsConfirmed && (head.empty || localHasAny)) {
        this.persisted.lastSyncAt = new Date(this.clock()).toISOString();
        this.#saveState();
        this.runtimeState = "synced";
        return { ...this.status(), synced: true, pulled: false, pushed: false, switchedAccount: false };
      }

      // 情况 3：同账号双向合并或首次绑定
      const mode = localHasAny ? "merge" : "pull";
      const outboundSnapshot = mode === "merge"
        ? readSyncSnapshot(this.db, { drafts: this.drafts, stripWebReview: true, stripAudioRef: true })
        : null;
      const sentDrafts = outboundSnapshot && Array.isArray(outboundSnapshot.drafts) ? outboundSnapshot.drafts : [];
      const payload = {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: this.persisted.deviceId,
        sinceRevision: this.persisted.boundAccountId === remoteAccountId ? this.persisted.lastRevision : 0,
        mode,
        ...(outboundSnapshot ? { snapshot: outboundSnapshot } : {})
      };

      const res = await this.#apiRequest(creds, "POST", "/v1/learning/sync", payload, signal);
      if (await this.#isSessionStale(startGen, creds)) {
        return this.#staleResult(startGen);
      }
      if (res?.accountId != null && String(res.accountId) !== remoteAccountId) {
        return this.#staleResult(startGen);
      }

      let pulled = false;
      if (res.snapshot) {
        const merged = mergeSyncSnapshot(this.db, res.snapshot, { isServer: false, localDrafts: this.drafts });
        if (merged.draftsChanged && Array.isArray(merged.mergedDrafts)) {
          this.drafts = merged.mergedDrafts;
          this.#saveDrafts();
        }
        if (merged.changed) {
          pulled = true;
          this.dataVersion++;
          this.onDataChanged();
        }
      }

      this.persisted.boundAccountId = remoteAccountId;
      this.boundSession = creds.session ?? null;
      this.persisted.stashedAccountId = null;
      this.persisted.lastRevision = Number(res.revision) || 0;
      this.persisted.lastSyncAt = new Date(this.clock()).toISOString();
      // 仅记录本次确实由远端确认的版本回执（绝不把在途期间本地新写入的后续版本冒充为已远端确认）
      this.#recordConfirmedDrafts(remoteAccountId, {
        sentDrafts,
        remoteDrafts: res.snapshot && Array.isArray(res.snapshot.drafts) ? res.snapshot.drafts : null,
        revision: this.persisted.lastRevision,
        replaceAll: Boolean(res.snapshot && Array.isArray(res.snapshot.drafts))
      });
      // 若同步过程中又有新的本地写入，保持 dirty 触发后续增量同步
      if (this.writeEpoch === epochAtStart) {
        this.persisted.localDirty = false;
      } else {
        this.persisted.localDirty = true;
        this.followUp = true;
      }
      this.#saveState();
      this.runtimeState = "synced";
      this.log(`sync ok (${reason}): rev=${this.persisted.lastRevision}, pushed=${Boolean(res.changedOnServer)}, pulled=${pulled}`);
      return { ...this.status(), synced: true, pulled, pushed: Boolean(res.changedOnServer), switchedAccount: false };
    } catch (error) {
      if (error?.aborted || this.disposed || startGen !== this.authGeneration) {
        return this.#staleResult(startGen);
      }
      if (error?.authFailure) {
        // 旧会话令牌被吊销与账号切换不是同一件事：先核对当前活动会话是否已切换，绝不误杀新账号排队切号
        const cur = await this.#currentSessionState();
        if (this.disposed || startGen !== this.authGeneration) {
          return this.#staleResult(startGen);
        }
        if (cur.known && cur.session != null && cur.session !== creds.session) {
          return this.#staleResult(startGen, "idle");
        }
        if (!cur.known) {
          return this.#staleResult(startGen, cur.networkError ? "offline" : "idle");
        }
        if (this.loginTriggerSeq !== startLoginSeq || this.queuedOpts?.reason === "login") {
          return this.#staleResult(startGen, "idle");
        }
        this.#pauseForExpired();
        return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
      }
      if (isNetworkFailure(error)) {
        this.runtimeState = "offline";
        return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
      }
      this.log(`sync failed (${reason}): ${error?.code || error?.message}`);
      this.runtimeState = "offline";
      return { ...this.status(), synced: false, pulled: false, pushed: false, switchedAccount: false };
    }
  }

  async #switchAccount(creds, nextAccountId, startGen, signal, draftPayload = null) {
    const prevAccountId = this.persisted.boundAccountId ?? this.persisted.stashedAccountId;
    const isCrossAccount = Boolean(prevAccountId && prevAccountId !== nextAccountId);

    this.inAccountSwitch = true;
    this.switchGen = startGen;
    try {
      // 若旧账号本地库尚未隔离（如未经 onSignedOut 直接换号），在拉取新账号前立即安全暂存并清空旧库；
      // 这样拉取等待期间新账号的早期写入绝不会被吞进旧账号暂存，且暂存失败会保留原库并阻止混写。
      if (this.persisted.boundAccountId && this.persisted.boundAccountId !== nextAccountId) {
        const iso = this.#isolateBoundAccount();
        if (!iso.ok) {
          return { pulled: false, pushed: false, switchedAccount: false, failed: true };
        }
      } else if (this.persisted.boundAccountId === null && this.persisted.pendingOfflineAccountId && this.persisted.pendingOfflineAccountId !== nextAccountId) {
        const iso = this.#isolatePendingOfflineAccount();
        if (!iso.ok) {
          return { pulled: false, pushed: false, switchedAccount: false, failed: true };
        }
      }

      // 从云端拉取新账号的数据（pull-only，绝不发本地任何数据）
      const pullRes = await this.#apiRequest(creds, "POST", "/v1/learning/sync", {
        protocolVersion: SYNC_PROTOCOL_VERSION,
        deviceId: this.persisted.deviceId,
        sinceRevision: 0,
        mode: "pull"
      }, signal);
      if (await this.#isSessionStale(startGen, creds) || (pullRes?.accountId != null && String(pullRes.accountId) !== nextAccountId)) {
        return { pulled: false, pushed: false, switchedAccount: false, stale: true };
      }

      const { snapshots: nextStashes, extraFiles: extraStashFiles } = this.#readAllStashes(nextAccountId);
      let incomingSwitchDrafts = [];
      if (
        draftPayload &&
        draftPayload.accountId !== null &&
        draftPayload.accountId === nextAccountId &&
        draftPayload.entrySwitchSeq === this.accountSwitchSeq &&
        (draftPayload.accountSwitchSeq === null || draftPayload.accountSwitchSeq === this.accountSwitchSeq)
      ) {
        incomingSwitchDrafts = this.#filterForeignDrafts(draftPayload.drafts, nextAccountId);
      }
      const hadLocalBeforeRestore = hasLearningData(this.db, this.drafts) || this.drafts.length > 0 || incomingSwitchDrafts.length > 0;
      const needPush = Boolean(nextStashes.length || hadLocalBeforeRestore);

      // 合并新账号数据前先严格持久化新归属；若归属保存失败则拒绝写入本地库，避免重启后归属错乱
      const pullConfirmedItems = {};
      if (pullRes.snapshot && Array.isArray(pullRes.snapshot.drafts)) {
        const pullRev = Number(pullRes.revision) || 0;
        for (const rd of pullRes.snapshot.drafts) {
          const rec = makeDraftReceipt(rd, pullRev);
          if (rec) pullConfirmedItems[`${rec.kind}:${rec.id}`] = rec;
        }
      }
      const switchedState = {
        ...this.persisted,
        boundAccountId: nextAccountId,
        stashedAccountId: null,
        pendingClearAccountId: null,
        pendingOfflineAccountId: null,
        unattributedBlocked: false,
        lastRevision: Number(pullRes.revision) || 0,
        lastSyncAt: new Date(this.clock()).toISOString(),
        localDirty: needPush,
        syncedDrafts: { accountId: nextAccountId, items: pullConfirmedItems }
      };
      try {
        this.#commitStateStrict(switchedState);
        this.boundSession = creds.session ?? null;
      } catch (error) {
        this.log(`sync: save switched account ${nextAccountId} failed: ${error?.message}`);
        return { pulled: false, pushed: false, switchedAccount: false, failed: true };
      }

      // 将本次明确归属新账号的离线草稿、新账号本地暂存（若有）与云端数据合入当前干净库
      if (incomingSwitchDrafts.length) {
        this.#mergeDraftsInMemory(incomingSwitchDrafts);
      }
      for (const nextStash of nextStashes) {
        const restored = mergeSyncSnapshot(this.db, nextStash, { isServer: false, localDrafts: this.drafts, preserveIncomingAudioRef: true });
        if (Array.isArray(restored.mergedDrafts)) this.drafts = restored.mergedDrafts;
      }
      if (pullRes.snapshot) {
        const merged = mergeSyncSnapshot(this.db, pullRes.snapshot, { isServer: false, localDrafts: this.drafts });
        if (Array.isArray(merged.mergedDrafts)) this.drafts = merged.mergedDrafts;
      }
      this.#saveDrafts();
      for (const f of extraStashFiles) {
        try { fs.rmSync(f, { force: true }); } catch {}
      }

      this.dataVersion++;
      if (isCrossAccount) this.accountSwitchSeq++;
      this.onDataChanged();
      this.log(`sync account ${isCrossAccount ? "switched" : "restored"} cleanly: ${prevAccountId} -> ${nextAccountId}, rev=${this.persisted.lastRevision}`);

      // 若新账号有本地暂存或隔离后早期写入，将其自身（绝非旧账号）的记录同步上去
      let pushed = false;
      if (needPush && (hasLearningData(this.db, this.drafts) || this.drafts.length > 0)) {
        const pushEpoch = this.writeEpoch;
        const pushSnapshot = readSyncSnapshot(this.db, { drafts: this.drafts, stripWebReview: true, stripAudioRef: true });
        const pushSentDrafts = Array.isArray(pushSnapshot.drafts) ? pushSnapshot.drafts : [];
        const pushRes = await this.#apiRequest(creds, "POST", "/v1/learning/sync", {
          protocolVersion: SYNC_PROTOCOL_VERSION,
          deviceId: this.persisted.deviceId,
          sinceRevision: this.persisted.lastRevision,
          mode: "merge",
          snapshot: pushSnapshot
        }, signal);
        if (await this.#isSessionStale(startGen, creds) || (pushRes?.accountId != null && String(pushRes.accountId) !== nextAccountId)) {
          return { pulled: true, pushed: false, switchedAccount: isCrossAccount, stale: true };
        }
        if (pushRes.snapshot) {
          const merged2 = mergeSyncSnapshot(this.db, pushRes.snapshot, { isServer: false, localDrafts: this.drafts });
          if (merged2.draftsChanged && Array.isArray(merged2.mergedDrafts)) {
            this.drafts = merged2.mergedDrafts;
            this.#saveDrafts();
          }
          if (merged2.changed) {
            this.dataVersion++;
            this.onDataChanged();
          }
        }
        this.persisted.lastRevision = Number(pushRes.revision) || this.persisted.lastRevision;
        this.#recordConfirmedDrafts(nextAccountId, {
          sentDrafts: pushSentDrafts,
          remoteDrafts: pushRes.snapshot && Array.isArray(pushRes.snapshot.drafts) ? pushRes.snapshot.drafts : null,
          revision: this.persisted.lastRevision,
          replaceAll: Boolean(pushRes.snapshot && Array.isArray(pushRes.snapshot.drafts))
        });
        if (this.writeEpoch === pushEpoch) {
          this.persisted.localDirty = false;
        } else {
          this.persisted.localDirty = true;
          this.followUp = true;
        }
        this.#saveState();
        pushed = Boolean(pushRes.changedOnServer);
      }

      return { pulled: true, pushed, switchedAccount: isCrossAccount };
    } finally {
      if (this.switchGen === startGen) this.inAccountSwitch = false;
    }
  }
}

export function syncRoutes(B, on, ok, fail) {
  on("GET", "/local/sync/status", () => ok(B.sync.status()));
  on("POST", "/local/sync/now", async (c) => {
    const draftPayload = Array.isArray(c.body?.drafts) && c.body.drafts.length
      ? { drafts: c.body.drafts, accountId: c.body?.accountId ?? null, accountSwitchSeq: c.body?.accountSwitchSeq ?? null }
      : null;
    const res = await B.sync.syncNow({
      reason: String(c.body?.reason || "manual"),
      force: true,
      draftPayload
    });
    const draftSnap = await B.sync.readDraftsSnapshot({ requestedAccountId: res.accountId ?? null });
    const drafts = !B.sync.account || (res.accountId && draftSnap.accountId === res.accountId) ? draftSnap.drafts : [];
    return ok({ ...res, drafts });
  });
  on("POST", "/local/sync/trigger", async (c) => {
    const reason = c.body?.signedIn === false
      ? (c.body?.reason === "expired" ? "expired" : "logout")
      : String(c.body?.reason || "trigger");
    if (reason === "logout" || reason === "expired") {
      const status = await B.sync.trigger(reason);
      return ok(status);
    }
    const draftPayload = Array.isArray(c.body?.drafts) && c.body.drafts.length
      ? { drafts: c.body.drafts, accountId: c.body?.accountId ?? null, accountSwitchSeq: c.body?.accountSwitchSeq ?? null }
      : null;
    const res = await B.sync.trigger(reason, { draftPayload });
    const draftSnap = await B.sync.readDraftsSnapshot({ requestedAccountId: res.accountId ?? null });
    const drafts = !B.sync.account || (res.accountId && draftSnap.accountId === res.accountId) ? draftSnap.drafts : [];
    return ok({ ...res, drafts });
  });
  on("GET", "/local/sync/drafts", async (c) => {
    const data = await B.sync.readDraftsSnapshot({
      kind: c.query?.kind || null,
      id: c.query?.id || null,
      requestedAccountId: c.query?.accountId || null
    });
    return ok(data);
  });
  on("PUT", "/local/sync/drafts", async (c) => {
    const list = Array.isArray(c.body?.drafts)
      ? c.body.drafts
      : (c.body?.kind && c.body?.id ? [c.body] : null);
    if (!list) return fail("400", "缺少草稿内容");
    const res = await B.sync.acceptIncomingDrafts(list, {
      accountId: c.body?.accountId ?? null,
      accountSwitchSeq: c.body?.accountSwitchSeq ?? null
    });
    if (!res.accepted) return fail("409", "当前账号状态已切换，已忽略旧草稿");
    const st = B.sync.status();
    return ok({
      saved: list.length,
      acceptedDrafts: res.acceptedDrafts || [],
      accountId: st.accountId,
      accountSwitchSeq: st.accountSwitchSeq
    });
  });
}
