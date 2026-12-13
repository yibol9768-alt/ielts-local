import { reactive } from "vue";
import { api } from "./api";
import type { Album, AlbumUnits, UnitRow } from "./types";
import { cleanUnitTitles } from "./coach/title";

/** installedBytes：解压后在本机的实际占用（主进程 pack/store.js 提供；旧版主进程没有时为 undefined） */
export interface PackEntry { source?: { albums?: string[] | null; kind?: string } | null; packId: string; name: string; version: string; enabled: boolean; installedAt?: string; counts?: Record<string, number>; mediaBytes?: number; installedBytes?: number; importedFrom?: string; dirExists?: boolean }

// ---------------------------------------------------------------- 题包分类（题包页、引导共用；纯展示）
/** 显示顺序：模考、阅读、听力、写作、口语、单词书、听力词表 */
export const PACK_CATS = ["模考", "阅读", "听力", "写作", "口语", "单词书", "听力词表"] as const;
export type PackCat = (typeof PACK_CATS)[number] | "其他";
/** 题库目录里入门模考归在“阅读”、单词书和听力词表都叫“词表”，这里按 id/名称重新归类 */
export function packCat(p: { id?: string; packId?: string; name?: string; category?: string; source?: { kind?: string } | null }): PackCat {
  const id = String(p.id ?? p.packId ?? ""), name = String(p.name ?? ""), c = String(p.category ?? "");
  if (/mock/i.test(id) || /模考/.test(name)) return "模考";
  if ((c === "词表" && !id.startsWith("vocab-")) || /词表|机经词/.test(name)) return "听力词表";
  if (id.startsWith("vocab-") || (p.source as any)?.kind === "vocab" || c === "词表" || /词书|核心词|基础必备词|话题词/.test(name)) return "单词书";
  if (c === "阅读" || /^阅读/.test(name)) return "阅读";
  if (c === "听力" || /^听力/.test(name)) return "听力";
  if (c === "写作" || /^写作/.test(name)) return "写作";
  if (c === "口语" || /^口语/.test(name)) return "口语";
  return "其他";
}
export const catRank = (c: string) => { const i = (PACK_CATS as readonly string[]).indexOf(c); return i < 0 ? PACK_CATS.length : i; };
export const catIcon = (c: string) => ({ 模考: "target", 阅读: "book", 听力: "head", 写作: "pen", 口语: "mic", 单词书: "words", 听力词表: "words" } as Record<string, string>)[c] || "box";
/** 旧链接里的分类名（?cat=词表）映射到新分类 */
export const normCat = (c: string) => (c === "词表" ? "单词书" : c);

/** 从本机 .ieltspack 文件导入（题包页、阅读听力空状态共用）。返回导入的题包名，取消返回 null */
export async function importPackFile(): Promise<{ name: string; units: number } | null> {
  const path = await window.trainer?.pickPackFile();
  if (!path) return null;
  const r = await api.post<{ pack: { name: string; counts?: { units?: number } } }>("/local/packs/import", { path }, 600000);
  await loadPacks(); loadLibrary(true);
  return { name: r.pack.name, units: r.pack.counts?.units ?? 0 };
}

export const lib = reactive({
  loaded: false, loading: false, dirty: false, error: "" as string,
  albums: [] as Album[],
  units: {} as Record<string, AlbumUnits>,
  packs: [] as PackEntry[],
  stamp: 0
});

export function markLibraryDirty() {
  lib.dirty = true;
}

export async function loadPacks() {
  const r = await api.get<{ packs: PackEntry[] }>("/local/packs");
  lib.packs = r.packs || [];
  return lib.packs;
}
export const isVocabPack = (p: PackEntry) => (p.source as any)?.kind === "vocab";
export const examPacks = () => lib.packs.filter((p) => !isVocabPack(p));
export const enabledPacks = () => lib.packs.filter((p) => p.enabled && !isVocabPack(p));

let inflight: Promise<void> | null = null;
let inflightForce = false;
let pendingForce: Promise<void> | null = null;
let lastLoadedAt = 0;
export function loadLibrary(force = false): Promise<void> {
  if (inflight) {
    if (!force || inflightForce || !lib.loaded) return inflight;
    if (!pendingForce) {
      pendingForce = inflight.finally(() => { pendingForce = null; }).then(() => loadLibrary(true));
    }
    return pendingForce;
  }
  if (lib.loaded && !lib.error && !lib.dirty && !force) return Promise.resolve();
  // 同一次进入页面时（侧边栏先 loadLibrary()、题库页再 loadLibrary(true)）刚拉完且有内容无错无脏标就别再拉一遍：
  // 失败后、脏数据或空题库重试不受 800ms 节流阻挡。
  if (force && lib.loaded && !lib.error && !lib.dirty && lib.albums.length > 0 && Date.now() - lastLoadedAt < 800) return Promise.resolve();
  inflightForce = force || lib.dirty;
  inflight = doLoad().finally(() => { inflight = null; inflightForce = false; });
  return inflight;
}
async function doLoad() {
  lib.loading = true; lib.error = "";
  try {
    await loadPacks();
    if (!enabledPacks().length) {
      lib.albums = []; lib.units = {}; lib.loaded = true; lib.dirty = false; lib.stamp++;
      return;
    }
    const r = await api.get<{ list: Album[] }>("/practice/v1/albums", { includeEntryModes: "memory_link,spelling_recall" });
    const albums = (r?.list || []).filter((a) => !a.hidden && (a.channel === "reading" || a.channel === "listening"));
    const units: Record<string, AlbumUnits> = {};
    let unitFailed = 0;
    let firstUnitErr = "";
    await Promise.all(albums.map(async (a) => {
      try {
        const u = await api.get<AlbumUnits>(`/practice/v1/albums/${a.id}/units`, { includeEntryModes: "memory_link,spelling_recall" });
        // 只有机经/背景（外链）的行本地无法练习，不显示
        units[a.id] = { ...u, list: (u?.list || []).filter((x) => (x.entryMode || "exam") === "exam").map((x) => ({ ...x, albumId: x.albumId || a.id })) };
      } catch (e: any) {
        unitFailed++;
        if (!firstUnitErr) firstUnitErr = e?.message || "题目列表加载失败";
        units[a.id] = { list: [] };
      }
    }));
    if (albums.length && unitFailed === albums.length) {
      throw new Error(firstUnitErr || "题目列表加载失败");
    }
    // 篇名里的「（版本二）」「V2」：阅读、听力各自统一改成「（第 2 套题）」/ 去掉（同主进程督学的规则）
    for (const ch of ["reading", "listening"]) cleanUnitTitles(albums.filter((a) => a.channel === ch).flatMap((a) => units[a.id]?.list || []));
    lib.albums = albums.filter((a) => units[a.id]?.list.length).sort((x, y) => (x.channel === y.channel ? (x.displayOrder ?? 0) - (y.displayOrder ?? 0) : x.channel === "reading" ? -1 : 1));
    lib.units = units;
    lib.loaded = true; lib.dirty = false; lib.stamp++;
    if (unitFailed > 0) {
      lib.error = `部分专辑加载失败（${unitFailed}/${albums.length}），可点击重试刷新。`;
    } else {
      lastLoadedAt = Date.now();
    }
  } catch (e: any) {
    lib.error = e?.message || "题库加载失败";
  } finally { lib.loading = false; }
}
export function allUnits(): UnitRow[] { return Object.values(lib.units).flatMap((u) => u.list); }
export function findUnit(id: string): UnitRow | undefined { return allUnits().find((u) => String(u.id) === String(id)); }
