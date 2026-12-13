import fsp from "node:fs/promises";
import path from "node:path";
import { compareUiVersions } from "../updater/hotui.js";
import { backendError, downloadArchive, GITHUB_BASE, MANIFEST_NAME, readManifest, requestBackend, verifyBackendManifest } from "./package.js";

const INTERVAL = 6 * 60 * 60 * 1000;
const AUTH_FAILURES = new Set(["BACKEND_MANIFEST_INVALID", "BACKEND_SIGNATURE_INVALID", "BACKEND_PACKAGE_INVALID", "BACKEND_VERSION_REUSED"]);
const DISK_ERRORS = new Set(["ENOSPC", "EDQUOT", "EACCES", "EPERM", "EROFS"]);

export class BackendUpdater {
  constructor({ store, getActive, getBankConfig, isEnabled, emit, github = GITHUB_BASE, fetchImpl = fetch }) {
    Object.assign(this, { store, getActive, getBankConfig, isEnabled, emit, github, fetchImpl });
    this.phase = "idle";
    this.progress = this.error = this.latest = this.source = this.pending = null;
  }

  state() {
    const { staged, bad, lastCheckAt } = this.store.read();
    const active = this.getActive();
    return {
      phase: this.phase === "idle" && staged ? "ready" : this.phase, active, staged,
      bundledVersion: this.store.bundled, shellVersion: this.store.shellVersion,
      bad: bad.map(({ version }) => version), source: this.source,
      latest: this.latest, lastCheckAt, progress: this.progress, error: this.error,
      canRetry: this.phase === "error" && !AUTH_FAILURES.has(this.error?.code)
    };
  }

  set(phase, patch = {}) {
    this.phase = phase;
    Object.assign(this, patch);
    const state = this.state();
    this.emit(state);
    return state;
  }

  check({ force = false } = {}) {
    if (this.pending) return this.pending;
    if (!force && !this.isEnabled()) return Promise.resolve(this.set("disabled"));
    const last = this.store.read().lastCheckAt;
    if (!force && last && Date.now() >= last && Date.now() - last < INTERVAL) return Promise.resolve(this.state());
    this.pending = this.run().finally(() => { this.pending = null; });
    return this.pending;
  }

  async run() {
    this.set("checking", { progress: null, error: null, latest: null, source: null });
    let lastError;
    try {
      this.store.write({ lastCheckAt: Date.now() });
      const cfg = this.getBankConfig();
      const bank = String(cfg?.sourceUrl ?? "").replace(/\/+$/, "");
      const sources = [
        ...(this.github ? [{ name: "github", base: this.github }] : []),
        ...(bank ? [{ name: "bank", base: `${bank}/v1/app/`, bank, accessCode: cfg.accessCode }] : [])
      ];
      for (const source of sources) {
        try {
          const request = (name, seconds) => requestBackend(new URL(name, source.base).href, {
            ...source, fetchImpl: this.fetchImpl, signal: AbortSignal.timeout(seconds * 1000)
          });
          const manifest = verifyBackendManifest(await readManifest(await request(MANIFEST_NAME, 12)), this.store.keys);
          const { version, minShell, notes = null, publishedAt, size } = manifest;
          this.source = source.name;
          this.latest = { version, minShell, notes, publishedAt, size };
          const { bad, staged, confirmed } = this.store.read();
          if (bad.some((entry) => entry.version === version)) return this.set("skipped-bad", { progress: null });
          if (compareUiVersions(version, this.store.bundled) <= 0 ||
            [staged, ...confirmed, this.getActive().version].filter(Boolean).some((have) => compareUiVersions(version, have) <= 0)) {
            return this.set(staged ? "ready" : "latest", { progress: null });
          }
          if (!this.store.compatible(manifest)) return this.set("needs-shell", { progress: null });
          const stage = await fsp.mkdtemp(path.join(this.store.root, ".stage-"));
          try {
            this.set("downloading", { progress: { received: 0, total: size, percent: 0 } });
            const archive = path.join(stage, manifest.file);
            await downloadArchive(await request(manifest.file, 120), archive, size,
              (progress) => this.set("downloading", { progress }));
            await this.store.stage(stage, manifest);
          } finally { await fsp.rm(stage, { recursive: true, force: true }).catch(() => {}); }
          return this.set("ready", { progress: null });
        } catch (error) {
          lastError = error;
          if (AUTH_FAILURES.has(error.code) || DISK_ERRORS.has(error.code)) break;
        }
      }
    } catch (error) { lastError = error; }
    const failure = DISK_ERRORS.has(lastError?.code)
      ? backendError("BACKEND_DISK_ERROR", "后台更新无法写入磁盘，请检查剩余空间和权限")
      : lastError?.code?.startsWith("BACKEND_") ? lastError
        : backendError("BACKEND_CHECK_FAILED", "暂时无法下载后台更新");
    return this.set("error", { progress: null, error: { code: failure.code, message: failure.message } });
  }
}
