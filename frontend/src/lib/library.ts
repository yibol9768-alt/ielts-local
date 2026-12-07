import { reactive } from "vue";
import { api } from "./api";
import type { Album, AlbumUnits, UnitRow } from "./types";

export interface PackEntry { source?: { albums?: string[] | null; kind?: string } | null; packId: string; name: string; version: string; enabled: boolean; installedAt?: string; counts?: Record<string, number>; mediaBytes?: number; importedFrom?: string; dirExists?: boolean }

export const lib = reactive({
  loaded: false, loading: false, error: "" as string,
  albums: [] as Album[],
  units: {} as Record<string, AlbumUnits>,
  packs: [] as PackEntry[],
  stamp: 0
});

export async function loadPacks() {
  const r = await api.get<{ packs: PackEntry[] }>("/local/packs");
  lib.packs = r.packs || [];
  return lib.packs;
}
export const isVocabPack = (p: PackEntry) => (p.source as any)?.kind === "vocab";
export const examPacks = () => lib.packs.filter((p) => !isVocabPack(p));
export const enabledPacks = () => lib.packs.filter((p) => p.enabled && !isVocabPack(p));

let inflight: Promise<void> | null = null;
export function loadLibrary(force = false): Promise<void> {
  if (inflight) return force ? inflight.then(() => loadLibrary(true)) : inflight;
  if (lib.loaded && !force) return Promise.resolve();
  inflight = doLoad().finally(() => { inflight = null; });
  return inflight;
}
async function doLoad() {
  lib.loading = true; lib.error = "";
  try {
    await loadPacks();
    if (!enabledPacks().length) { lib.albums = []; lib.units = {}; lib.loaded = true; return; }
    const r = await api.get<{ list: Album[] }>("/practice/v1/albums", { includeEntryModes: "memory_link,spelling_recall" });
    const albums = (r?.list || []).filter((a) => !a.hidden && (a.channel === "reading" || a.channel === "listening"));
    const units: Record<string, AlbumUnits> = {};
    await Promise.all(albums.map(async (a) => {
      try {
        const u = await api.get<AlbumUnits>(`/practice/v1/albums/${a.id}/units`, { includeEntryModes: "memory_link,spelling_recall" });
        // 只有机经/背景（外链）的行本地无法练习，不显示
        units[a.id] = { ...u, list: (u?.list || []).filter((x) => (x.entryMode || "exam") === "exam").map((x) => ({ ...x, albumId: x.albumId || a.id })) };
      } catch { units[a.id] = { list: [] }; }
    }));
    lib.albums = albums.filter((a) => units[a.id]?.list.length).sort((x, y) => (x.channel === y.channel ? (x.displayOrder ?? 0) - (y.displayOrder ?? 0) : x.channel === "reading" ? -1 : 1));
    lib.units = units;
    lib.loaded = true; lib.stamp++;
  } catch (e: any) {
    lib.error = e?.message || "题库加载失败";
  } finally { lib.loading = false; }
}
export function allUnits(): UnitRow[] { return Object.values(lib.units).flatMap((u) => u.list); }
export function findUnit(id: string): UnitRow | undefined { return allUnits().find((u) => String(u.id) === String(id)); }
