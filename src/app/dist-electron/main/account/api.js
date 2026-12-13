import path from "node:path";
import { createRequire } from "node:module";
import { bankConnection, readBankConfig } from "../ai/bank-config.js";
import { ACCESS_CODE_RECOVERY } from "../bankConfigStore.js";
import { AccountStore } from "./store.js";
import { deviceName } from "./device.js";

const require = createRequire(import.meta.url);
const REFRESH_EARLY_MS = 120_000;
const RECOVERY_MS = 30_000;
const REQUEST_MS = 8_000;
const STARTUP_MS = 4_000;
const LOGIN_ERRORS = new Set(["TOKEN_INVALID", "LOGIN_REQUIRED", "TOKEN_EXPIRED", "ACCOUNT_DISABLED"]);
const loginRequired = () => new AccountError("LOGIN_REQUIRED", "请先登录。");
const unavailable = () => new AccountError("SERVER_UNAVAILABLE", "服务器暂时没有响应，请稍后重试。");
const networkError = () => new AccountError("NETWORK", "连不上服务器，检查网络后再试。");

export class AccountError extends Error {
  constructor(code, message, { retryAfterSeconds, legacy } = {}) {
    super(message);
    Object.assign(this, { code, retryAfterSeconds, legacy });
  }
}

function userFields(user) {
  if (!Number.isInteger(user?.id) || typeof user.phone !== "string") throw unavailable();
  const { id, phone, role, email, emailVerified, createdAt, legacyCodeBound, activeSessions } = user;
  return { id, phone, email, emailVerified, createdAt, legacyCodeBound, activeSessions,
    ...(role === "user" || role === "admin" ? { role } : {}) };
}

function tokenFields(data, now) {
  const serverExpiry = Date.parse(data.accessExpiresAt);
  const accessExpiresAt = Number.isFinite(data.expiresIn) && data.expiresIn > 0
    ? now + data.expiresIn * 1000 : serverExpiry;
  if (typeof data.accessToken !== "string" || typeof data.refreshToken !== "string" || !Number.isFinite(accessExpiresAt)) {
    throw unavailable();
  }
  return { accessToken: data.accessToken, refreshToken: data.refreshToken, accessExpiresAt };
}

async function resultOf(fn) {
  try { return { ok: true, ...await fn() }; }
  catch (error) {
    const e = error instanceof AccountError ? error : unavailable();
    return { ok: false, code: e.code, error: e.message,
      ...(Number.isSafeInteger(e.retryAfterSeconds) ? { retryAfterSeconds: e.retryAfterSeconds } : {}) };
  }
}

export class AccountApi {
  constructor({ store, getBankConfig = readBankConfig, fetchImpl = fetch, clock = Date.now } = {}) {
    Object.assign(this, { store, getBankConfig, fetchImpl, clock });
    this.session = null;
    this.source = null;
    this.accessCode = "";
    this.accessCodeUnreadable = false;
    this.legacy = null;
    this.quota = null;
    this.offline = false;
    this.expired = null;
    this.storageWarning = null;
    this.legacyPrompt = false;
    this.unreadable = false;
    this.listeners = new Set();
    this.revision = 0;
  }

  configure() {
    let next;
    try { next = bankConnection(this.getBankConfig); }
    catch { next = { source: null, accessCode: "" }; }
    const accessCodeUnreadable = next.accessCodeUnreadable === true;
    if (this.source === next.source && this.accessCode === next.accessCode && this.accessCodeUnreadable === accessCodeUnreadable) return;
    const sourceChanged = this.source !== next.source;
    this.accessCode = next.accessCode;
    this.accessCodeUnreadable = accessCodeUnreadable;
    if (sourceChanged) {
      const previous = this.session;
      if (previous?.remember || this.unreadable) this.clearSaved();
      if (previous) void this.revoke(previous.source, previous);
      this.source = next.source;
      this.session = null;
      this.legacy = null;
      this.expired = null;
      this.offline = false;
      this.storageWarning = null;
      this.unreadable = false;
      this.revision++;
      const saved = next.source && this.store.read();
      if (saved && saved.source === next.source) {
        this.unreadable = !!saved.unreadable;
        if (saved.refreshToken) {
          this.session = { ...saved, remember: true };
          this.legacy = saved.legacy ?? null;
          this.quota = saved.quota ?? null;
        }
      }
    }
    if (!this.session) this.quota = null;
    this.legacyPrompt = false;
    this.initial = null;
    this.schedule();
    this.publish();
  }

  snapshot() {
    const active = this.legacy && this.legacy.active && Date.parse(this.legacy.until) > this.clock();
    return {
      signedIn: Boolean(this.session),
      user: this.session?.user ?? null,
      quota: this.quota,
      status: this.expired ? "expired" : this.offline || this.unreadable ? "offline" : this.session ? "signedIn" : "guest",
      legacy: {
        has: Boolean(this.accessCode), bound: Boolean(this.session?.user?.legacyCodeBound),
        retired: active === false, active, until: this.legacy?.until ?? null, prompt: this.legacyPrompt
      },
      storageWarning: this.accessCodeUnreadable ? ACCESS_CODE_RECOVERY : this.storageWarning ?? (this.session?.remember && this.store.plaintext
        ? "系统安全存储不可用，登录信息保存在本机受限文件中。"
        : this.unreadable || this.store.readUnavailable ? "暂时无法读取本机的登录信息。" : null),
      ...(this.expired ? { code: this.expired } : {})
    };
  }

  onChange(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  publish() {
    const state = this.snapshot();
    const json = JSON.stringify(state);
    if (json === this.lastState) return;
    this.lastState = json;
    for (const listener of this.listeners) listener(state);
  }

  async request(source, route, { body, token, accessCode } = {}) {
    if (!source) throw unavailable();
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    if (accessCode) headers["X-Access-Code"] = accessCode;
    let response, data;
    try {
      response = await this.fetchImpl(source + "/v1/" + route, {
        method: body === undefined ? "GET" : "POST", headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error", signal: AbortSignal.timeout(REQUEST_MS)
      });
      data = await response.json();
    } catch (error) {
      throw error instanceof SyntaxError ? unavailable() : networkError();
    }
    if (response.ok && data && typeof data === "object") return data;
    const code = data?.error;
    // 账号功能关闭的旧服务只返回小写 not_found。
    if (typeof code !== "string" || !/^[A-Za-z_]+$/.test(code)) throw unavailable();
    const retry = data.retryAfterSeconds ?? response.headers.get("retry-after");
    const seconds = /^\d+$/.test(retry) ? Number(retry) : undefined;
    throw new AccountError(code, typeof data.message === "string" ? data.message : unavailable().message,
      { retryAfterSeconds: seconds, legacy: data.legacy });
  }

  start() {
    this.configure();
    if (!this.initial) {
      this.initial = this.session ? this.loadMe(this.session).catch(() => {})
        : this.accessCode && !this.expired ? this.checkLegacy().catch(() => {}) : Promise.resolve();
    }
    return this.initial;
  }

  async state() {
    const ready = this.start();
    let timer;
    try {
      return await Promise.race([
        ready.then(() => this.snapshot()),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            resolve({ ...this.snapshot(), signedIn: false, user: null, quota: null, status: "guest" });
          }, STARTUP_MS);
        })
      ]);
    } finally { clearTimeout(timer); }
  }

  schedule(delayMs) {
    clearTimeout(this.timer);
    if (!this.session && !(this.offline && this.accessCode && !this.expired)) return;
    const wait = delayMs ?? (this.session?.accessToken
      ? Math.max(0, this.session.accessExpiresAt - this.clock() - REFRESH_EARLY_MS) : RECOVERY_MS);
    this.timer = setTimeout(async () => {
      this.configure();
      try {
        if (this.session) await this.loadMe(this.session);
        else if (this.offline && this.accessCode && !this.expired) await this.checkLegacy();
      } catch {
        this.schedule(RECOVERY_MS);
      }
    }, wait);
    this.timer.unref();
  }

  updateLegacy(legacy) {
    if (typeof legacy?.active === "boolean" && Number.isFinite(Date.parse(legacy.until))) {
      this.legacy = { active: legacy.active, until: legacy.until };
    } else if (legacy?.active === false) {
      this.legacy = { active: false, until: null };
    }
  }

  persist(session) {
    if (!session.remember) return;
    try {
      this.store.save({ ...session, quota: this.quota, legacy: this.legacy });
      this.storageWarning = null;
    } catch {
      this.storageWarning = "登录信息没有保存，重新打开应用后可能需要登录。";
      this.clearSaved();
    }
  }

  clearSaved() {
    try { this.store.clear(); }
    catch { this.storageWarning = "无法清除本机保存的登录信息。"; }
  }

  expire(session, code) {
    if (this.session !== session) return;
    this.session = null;
    this.offline = false;
    this.expired = code === "ACCOUNT_DISABLED" ? code : "TOKEN_INVALID";
    this.legacyPrompt = false;
    this.clearSaved();
    this.schedule();
    this.publish();
  }

  refresh(session) {
    if (this.session !== session) throw loginRequired();
    if (session.refreshing) return session.refreshing;
    session.refreshing = this.request(session.source, "auth/refresh", { body: { refreshToken: session.refreshToken } })
      .then((data) => tokenFields(data, this.clock()))
      .then((tokens) => {
        if (this.session === session) {
          // 先持久化轮换结果，再更新供并发调用使用的内存令牌。
          this.persist({ ...session, ...tokens });
          Object.assign(session, tokens);
          this.offline = false;
          this.schedule();
          this.publish();
        }
        return tokens;
      })
      .catch((error) => {
        if (LOGIN_ERRORS.has(error.code)) this.expire(session, error.code);
        else if (this.session === session && error.code === "NETWORK") this.connectionLost();
        throw error;
      })
      .finally(() => { session.refreshing = null; });
    return session.refreshing;
  }

  async accessFor(session) {
    if (this.session !== session) throw loginRequired();
    if (session.refreshing || !session.accessToken || session.accessExpiresAt - this.clock() <= REFRESH_EARLY_MS) {
      await this.refresh(session);
    }
    if (this.session !== session) throw loginRequired();
    return session.accessToken;
  }

  async retryAccess(session, previous) {
    if (this.session !== session) throw loginRequired();
    if (session.refreshing || session.accessToken === previous) await this.refresh(session);
    if (this.session !== session) throw loginRequired();
    return session.accessToken;
  }

  async authorizedRequest(session, route, body) {
    if (!session) throw loginRequired();
    try {
      const token = await this.accessFor(session);
      try { return await this.request(session.source, route, { body, token }); }
      catch (error) {
        if (error.code !== "TOKEN_EXPIRED") throw error;
        return await this.request(session.source, route, { body, token: await this.retryAccess(session, token) });
      }
    } catch (error) {
      if (LOGIN_ERRORS.has(error.code)) this.expire(session, error.code);
      else if (this.session === session && error.code === "NETWORK") this.connectionLost();
      throw error;
    }
  }

  loadMe(session) {
    if (!session.meRequest) session.meRequest = this.readMe(session).finally(() => { session.meRequest = null; });
    return session.meRequest;
  }

  async readMe(session) {
    const data = await this.authorizedRequest(session, "auth/me");
    if (this.session !== session) throw loginRequired();
    session.user = userFields(data.user);
    this.quota = data.quota ?? null;
    this.updateLegacy(data.legacy);
    this.offline = false;
    this.persist(session);
    this.schedule();
    this.publish();
    return { user: session.user, quota: this.quota };
  }

  async checkLegacy() {
    const { source, accessCode, revision } = this;
    const current = () => this.revision === revision && this.accessCode === accessCode && !this.session && !this.expired;
    try {
      const data = await this.request(source, "ai/status", { accessCode });
      if (!current()) return;
      this.updateLegacy(data.legacy);
      this.quota = data.quota ?? null;
      this.offline = false;
      this.publish();
    } catch (error) {
      if (!current()) return;
      if (error.code === "NETWORK") this.connectionLost();
      else if (error.code === "ACCESS_CODE_RETIRED") {
        this.updateLegacy(error.legacy ?? { active: false });
        this.quota = null;
        this.offline = false;
        this.publish();
      }
      throw error;
    }
  }

  connectionLost() {
    this.offline = true;
    this.schedule(RECOVERY_MS);
    this.publish();
  }

  signIn(route, input, remember) {
    return resultOf(async () => {
      this.configure();
      const source = this.source;
      const revision = ++this.revision;
      const data = await this.request(source, "auth/" + route, { body: {
        phone: input?.phone, password: input?.password, deviceId: this.store.deviceId(), deviceName: deviceName()
      } });
      const tokens = tokenFields(data, this.clock());
      if (this.revision !== revision) {
        void this.revoke(source, tokens);
        throw loginRequired();
      }
      const session = { source, ...tokens, user: userFields(data.user), remember };
      const previous = this.session;
      this.session = session;
      this.unreadable = false;
      this.expired = null;
      this.offline = false;
      this.quota = null;
      this.legacyPrompt = false;
      this.storageWarning = null;
      if (remember) this.persist(session);
      else this.clearSaved();
      if (previous) void this.revoke(previous.source, previous);
      const hydrate = this.loadMe(session).catch((error) => {
        if (LOGIN_ERRORS.has(error.code)) throw error;
      });
      this.initial = hydrate.catch(() => {});
      this.schedule();
      this.publish();
      await hydrate;
      if (this.session !== session) throw loginRequired();
      if (this.accessCode && this.legacy?.active !== false && !this.snapshot().legacy.retired && !session.user.legacyCodeBound) {
        try { this.legacyPrompt = this.store.markLegacyPrompted(source, session.user.id); } catch {}
        this.publish();
      }
      return { user: session.user };
    });
  }

  register(input) { return this.signIn("register", input, true); }
  login(input) { return this.signIn("login", input, input?.remember !== false); }

  async revoke(source, session) {
    const tokens = await session.refreshing?.catch(() => null) ?? session;
    await this.request(source, "auth/logout", {
      token: tokens.accessToken, body: { refreshToken: tokens.refreshToken }
    }).catch(() => {});
  }

  clearLocal() {
    this.revision++;
    this.session = null;
    this.unreadable = false;
    this.expired = null;
    this.offline = false;
    this.quota = null;
    this.legacyPrompt = false;
    this.storageWarning = null;
    this.initial = null;
    this.clearSaved();
    this.schedule();
    this.publish();
  }

  async logout() {
    this.configure();
    const previous = this.session;
    this.clearLocal();
    if (previous) void this.revoke(previous.source, previous);
    return { ok: true };
  }

  logoutAll() {
    return resultOf(async () => {
      this.configure();
      const session = this.session;
      const { revokedSessions } = await this.authorizedRequest(session, "auth/logout-all", {});
      if (this.session === session) this.clearLocal();
      return { revokedSessions };
    });
  }

  deleteAccount(input) {
    return resultOf(async () => {
      this.configure();
      const { session, revision } = this;
      const data = await this.authorizedRequest(session, "auth/delete", { password: input?.password });
      if (data.ok !== true) throw unavailable();
      const current = this.session;
      const sameAccount = session.user?.id != null && current?.source === session.source && current.user?.id === session.user.id;
      if (current === session || sameAccount || (!current && this.revision === revision)) this.clearLocal();
    });
  }

  changePassword(input) {
    return resultOf(async () => {
      this.configure();
      const session = this.session;
      const { currentPassword, newPassword } = input ?? {};
      const { revokedSessions } = await this.authorizedRequest(session, "auth/password", { currentPassword, newPassword });
      if (this.session === session) await this.loadMe(session).catch(() => {});
      return { revokedSessions };
    });
  }

  me() {
    return resultOf(() => {
      this.configure();
      return this.session ? this.loadMe(this.session) : Promise.reject(loginRequired());
    });
  }

  async quotaState() {
    this.configure();
    if (this.session) {
      const result = await this.me();
      if (!result.ok) return result;
      return { ok: true, quota: result.quota };
    }
    const state = await this.state();
    return { ok: true, quota: state.quota };
  }

  bindLegacy(input) {
    return resultOf(async () => {
      this.configure();
      const session = this.session;
      const entered = typeof input?.code === "string" ? input.code.trim() : "";
      const code = entered || this.accessCode;
      if (session && !code) throw new AccountError("BAD_ACCESS_CODE", "本机没有保存旧访问码，请手动输入。");
      try {
        const { user } = await this.authorizedRequest(session, "auth/legacy-code/bind", { code });
        if (this.session !== session) throw loginRequired();
        session.user = userFields(user);
        this.legacyPrompt = false;
        this.persist(session);
        this.publish();
        return { legacyCodeBound: true };
      } catch (error) {
        if (this.session === session && error.code === "ACCESS_CODE_RETIRED") {
          this.updateLegacy(error.legacy ?? { active: false });
          this.publish();
        }
        throw error;
      }
    });
  }

  async aiCredentials({ source, accessCode }) {
    this.configure();
    if (this.source !== source) throw loginRequired();
    const session = this.session;
    if (session) {
      await this.accessFor(session);
      if (Date.parse(this.quota?.resetAt) <= this.clock()) await this.loadMe(session);
      return { source, session, token: session.accessToken };
    }
    if (this.expired || this.unreadable || !accessCode) throw loginRequired();
    return { source, session, accessCode, retired: this.snapshot().legacy.retired };
  }

  observeAi(credentials, data, error) {
    if (credentials.source !== this.source || credentials.session !== this.session ||
        (!credentials.session && credentials.accessCode !== this.accessCode)) return;
    if (error === "NETWORK") return this.connectionLost();
    if (credentials.session && LOGIN_ERRORS.has(error)) {
      if (credentials.token === credentials.session.accessToken) this.expire(credentials.session, error);
      return;
    }
    const legacy = data?.legacy ?? (error === "ACCESS_CODE_RETIRED" ? { active: false } : null);
    this.updateLegacy(legacy);
    if (error === "ACCESS_CODE_RETIRED" && !this.session) this.quota = null;
    if (data?.quota) this.quota = data.quota;
    if (error === "AI_QUOTA_EXCEEDED" && this.quota?.features && data.resetAt === this.quota.resetAt &&
        Object.hasOwn(this.quota.features, data.feature)) {
      this.quota = { ...this.quota, features: { ...this.quota.features, [data.feature]: {
        ...this.quota.features[data.feature], limit: data.limit, used: data.used, remaining: 0, unlimited: false
      } } };
    }
    const recovered = this.offline;
    this.offline = false;
    if (recovered && this.session) this.schedule(0);
    this.publish();
  }
}

let shared;
export function getAccountApi() {
  if (shared) return shared;
  const { app, safeStorage } = require("electron");
  if (!app) return null;
  shared = new AccountApi({ store: new AccountStore({ file: path.join(app.getPath("userData"), "trainer-account.json"), safeStorage }) });
  return shared;
}
