/// <reference types="vite/client" />
declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const c: DefineComponent<object, object, any>;
  export default c;
}
interface BankJob { id: string; version: string; state: "queued" | "downloading" | "paused" | "verifying" | "installing" | "done" | "error" | "cancelled"; received: number; total: number; speed: number; error: string | null; name?: string; message?: string }
interface BankPack { id: string; name: string; description?: string; category?: string; version: string; sizeBytes: number; sha256: string | null; unitCount?: number | null; updatedAt?: string; access?: "public" | "code"; locked?: boolean; downloadUrl?: string }
interface TrainerBridge {
  apiBase: string;
  info(): Promise<{ version: string; platform: string; fakeMac: boolean; electron: string; userData: string }>;
  setTheme(source: "system" | "light" | "dark"): Promise<{ dark: boolean }>;
  setOverlayColor(color: string, symbolColor: string): Promise<unknown>;
  pickPackFile(): Promise<string | null>;
  bank: {
    getConfig(): Promise<{ sourceUrl: string; accessCode: string }>;
    setConfig(c: { sourceUrl?: string; accessCode?: string }): Promise<{ sourceUrl: string; accessCode: string }>;
    catalog(probe?: { sourceUrl?: string; accessCode?: string }): Promise<{ ok: boolean; packs?: BankPack[]; jobs?: BankJob[]; error?: string; code?: string | null; offline?: boolean; sourceUrl?: string | null }>;
    jobs(): Promise<BankJob[]>;
    download(p: BankPack): Promise<{ ok: boolean; job?: BankJob; error?: string }>;
    pause(id: string): Promise<boolean>;
    cancel(id: string): Promise<boolean>;
    onProgress(f: (j: BankJob) => void): () => void;
  };
  onMenu(f: (cmd: string) => void): () => void;
}
interface Window { trainer?: TrainerBridge }
declare const __APP_VERSION__: string;
