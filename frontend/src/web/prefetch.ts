// 网页版首屏数据：接住 early.js 提前发出的合包请求（/v1/web/boot，webapi/boot.mjs），
// 把里面的各个子响应当作页面随后发出的同一批 GET 的结果（session.ts 的 webFetch 先问这里），首屏只剩一次回源。
// 再次打开：先用本机上次的合包快照（Cache Storage）立即出内容，合包新结果回来后若有变化再让页面重读（stale-while-revalidate）。
// 规则：
//  - 只在页面打开后的短时间内有效（新结果到达后 20 秒），任何写入（交卷、打勾、保存草稿…）之后立即作废，之后一律走网络；
//  - 快照按账号分开：换了账号或退出登录就清掉；隔天的快照不用（今天的任务会变）。
type Entry = { status: number; body: any };
type Boot = { at?: string; uid?: string | null; day?: string; responses: Record<string, Entry> };
interface EarlyBoot { page: string; t0: number; uid: string | null; fresh?: Promise<Boot | null>; stale?: Promise<Boot | null>; topics?: Promise<any> }

const DATA_CACHE = "ielts-web-data";
const UID = "trainer.web.uid";
const W: EarlyBoot | undefined = typeof window !== "undefined" ? (window as any).__ieltsBoot : undefined;
const seeds = new Map<string, Entry>();
const used = new Set<string>();
let validUntil = 0;
let staleShown = false;
let ready: Promise<void> = Promise.resolve();
let dead = false;   // 有过写入：本次打开不再用合包
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

/** 与服务端 bootKey 相同：路径 + 排序后的查询串 */
export function bootKey(path: string): string {
  const u = new URL(path, "http://x");
  const q = [...u.searchParams].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const s = new URLSearchParams(q).toString();
  return u.pathname + (s ? "?" + s : "");
}
/** 合包里可能有的请求：只有这些在合包到达前会稍等，其它请求照常直接发 */
const bootable = (k: string) => k === "/v1/auth/me" || /^\/v1\/coach\/(profile|plan|today|profile-analysis)$/.test(k) || k === "/local/packs" ||
  k === "/local/speaking/sets" || k === "/local/speaking/records?markersOnly=1" || /^\/practice\/v1\/albums(\/[^/]+\/units)?\?/.test(k);

function seed(b: Boot | null) {
  if (!b?.responses || dead) return;
  seeds.clear();
  for (const [k, v] of Object.entries(b.responses)) if (v && typeof v.status === "number") seeds.set(k, v);
  validUntil = Date.now() + 20000;
}
const timeout = <T>(p: Promise<T> | undefined, ms: number): Promise<T | null> =>
  p ? Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]) : Promise.resolve(null);

function uidOf(b: Boot | null): string | null {
  const u = b?.responses?.["/v1/auth/me"];
  return u?.status === 200 && u.body?.user?.id != null ? String(u.body.user.id) : null;
}
async function saveSnapshot(page: string, b: Boot) {
  const uid = uidOf(b);
  try {
    if (!uid) { localStorage.removeItem(UID); await clearData(); return; }
    const prev = localStorage.getItem(UID);
    if (prev && prev !== uid) await clearData();
    localStorage.setItem(UID, uid);
    if (!page || !self.caches) return;
    const c = await caches.open(DATA_CACHE);
    await c.put(`/web/__boot/${page}`, new Response(JSON.stringify({ ...b, uid, day: localDay() }), { headers: { "Content-Type": "application/json" } }));
  } catch { /* 存不了就算了 */ }
}
/** 退出登录、注销、换账号：清掉本机的数据快照 */
export async function clearData(opts?: { keepUid?: boolean }) {
  seeds.clear(); validUntil = 0;
  if (!opts?.keepUid) {
    try { localStorage.removeItem(UID); } catch { /* */ }
  }
  try { if (self.caches) await caches.delete(DATA_CACHE); } catch { /* */ }
}

function same(a: Entry | undefined, b: Entry | undefined) { return !!a && !!b && a.status === b.status && JSON.stringify(a.body) === JSON.stringify(b.body); }

export function initPrefetch() {
  if (!W?.fresh) return;
  const page = W.page;
  ready = (async () => {
    const stale = await timeout(W.stale, 400);
    if (stale && stale.uid && stale.uid === W.uid && stale.day === localDay() && stale.responses?.["/v1/auth/me"]?.status === 200) {
      seed(stale); staleShown = true; return;
    }
    seed(await timeout(W.fresh, 15000));
  })();
  void W.fresh.then(async (fresh) => {
    if (!fresh) return;
    void saveSnapshot(page, fresh);
    if (!staleShown) { if (!seeds.size) seed(fresh); return; }
    // 先显示了本机快照：页面已经用过的请求若结果变了，换成新结果并通知页面重读
    const changed = [...used].filter((k) => !same(seeds.get(k), fresh.responses[k]));
    seed(fresh);
    if (!changed.length || dead) return;
    const me = fresh.responses["/v1/auth/me"];
    if (me && me.status !== 200) { window.dispatchEvent(new CustomEvent("trainer-web-auth")); return; }
    window.dispatchEvent(new CustomEvent("trainer-web-fresh", { detail: { changed } }));
  });
}

/** webFetch 的 GET：合包里有就直接给，没有返回 null（照常发请求） */
export async function seeded(path: string): Promise<Response | null> {
  if (!W?.fresh || dead) return null;
  const k = bootKey(path);
  if (!bootable(k)) return null;
  if (validUntil && Date.now() > validUntil) return null;
  await ready;
  if (Date.now() > validUntil) return null;
  const e = seeds.get(k);
  if (!e) return null;
  used.add(k);
  return new Response(JSON.stringify(e.body), { status: e.status, headers: { "Content-Type": "application/json", "X-Web-Seeded": staleShown ? "stale" : "boot" } });
}
/** 有写入：合包里的结果可能已经过时，之后都走网络 */
export function invalidateSeeds(path?: string) {
  if (path && /^\/(v1\/coach\/daily-message|ai\/)/.test(path)) return;   // 不改动页面数据的写入
  dead = true; seeds.clear(); validUntil = 0;
}
/** 口语题库：early.js 已经提前请求了就直接用 */
export function takeEarlyTopics(): Promise<any> | null { const p = W?.topics ?? null; if (W) W.topics = undefined; return p; }
export const earlyPage = () => W?.page ?? "";
