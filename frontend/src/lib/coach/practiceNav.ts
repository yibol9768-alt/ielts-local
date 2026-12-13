// 专项练习与今日任务在 Web / 桌面端的可用性判定与可达下一步（纯函数，无副作用导入）
import type { RouteLocationRaw } from "vue-router";
import { IS_WEB } from "@/web/session";
import type { Finding } from "./diagnosis";
import type { Task, TaskKind } from "./types";

export type ExamChannel = "reading" | "listening";

export interface AlbumLite {
  id: string;
  channel: string;
}

export interface UnitLiteNav {
  id: string;
  channel: string;
  albumId?: string;
}

export interface MaterialSnapshot {
  isWeb: boolean;
  online: boolean;
  libLoaded: boolean;
  libError: string;
  albums: AlbumLite[];
  units: UnitLiteNav[];
  speakingLoaded?: boolean;
  speakingTopicsCount?: number;
  speakingSetsCount?: number;
  speakingError?: string;
  writingAvailable?: boolean | null;
  writingError?: string;
}

export interface GuidanceAction {
  label: string;
  primary?: boolean;
  retry?: boolean;
  to?: RouteLocationRaw;
}

export type GuidanceKind = "error" | "no_match" | "missing_channel" | "bank_empty" | "desktop_install";

export interface MaterialGuidance {
  kind: GuidanceKind;
  alert?: boolean;
  icon: "offline" | "info" | "book" | "mic";
  title: string;
  body: string;
  actions: GuidanceAction[];
}

const CH_ZH: Record<ExamChannel, string> = { reading: "阅读", listening: "听力" };
const KIND_CAT: Partial<Record<TaskKind, string>> = {
  reading: "阅读",
  listening: "听力",
  writing: "写作",
  speaking: "口语"
};

export function isWebMode(): boolean {
  return IS_WEB || (typeof window !== "undefined" && Boolean((window.trainer as any)?.web));
}

export function isOfflineNow(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function normalizeExamChannel(ch?: string | null, questionType?: string | null): ExamChannel | "" {
  if (ch === "reading" || ch === "listening") return ch;
  const raw = String(questionType || "");
  const m = /^(reading|listening)[:·]/.exec(raw);
  return (m?.[1] as ExamChannel | undefined) || "";
}

export function otherExamChannel(ch: ExamChannel | ""): ExamChannel | "" {
  return ch === "reading" ? "listening" : ch === "listening" ? "reading" : "";
}

export function desktopDownloadRoute(cat?: string): string {
  return cat ? `/downloads?cat=${encodeURIComponent(cat)}` : "/downloads";
}

export function libraryRouteFor(albums: AlbumLite[], units: UnitLiteNav[], channel?: ExamChannel): RouteLocationRaw | null {
  if (channel) {
    const alb = albums.find((a) => a.channel === channel);
    if (alb) return { path: "/library", query: { albumId: alb.id } };
    const u = units.find((x) => x.channel === channel);
    if (u) return u.albumId ? { path: "/library", query: { albumId: u.albumId } } : { path: "/library" };
    return null;
  }
  if (albums.length) return { path: "/library", query: { albumId: albums[0].id } };
  if (units.length) return units[0].albumId ? { path: "/library", query: { albumId: units[0].albumId } } : { path: "/library" };
  return null;
}

export function availableLibraryTarget(albums: AlbumLite[], units: UnitLiteNav[]): { channel: ExamChannel; zh: string; to: RouteLocationRaw } | null {
  for (const ch of ["reading", "listening"] as const) {
    const to = libraryRouteFor(albums, units, ch);
    if (to) return { channel: ch, zh: CH_ZH[ch], to };
  }
  return null;
}

function hasChannel(snapshot: MaterialSnapshot, ch: ExamChannel): boolean {
  return snapshot.units.some((u) => u.channel === ch) || snapshot.albums.some((a) => a.channel === ch);
}

function withRetryHint(msg: string, fallback: string): string {
  const clean = msg.trim();
  if (!clean) return fallback;
  return /重试|再试|刷新/.test(clean) ? clean : `${clean}。可点击重试重新加载。`;
}

function shortTypeLabel(finding: Pick<Finding, "labelZh">): string {
  const raw = String(finding.labelZh || "").trim();
  const parts = raw.split("·").map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join(" · ") : raw;
}

/** 专项练习弹窗：按 Web/桌面 与可用信息区分临时错误、无匹配题、缺少某科、题库尚未开放 */
export function resolvePracticeState(
  finding: Pick<Finding, "channel" | "questionType" | "labelZh">,
  opts: { error?: string; errorCode?: string; snapshot: MaterialSnapshot }
): MaterialGuidance {
  const { snapshot, error = "", errorCode = "" } = opts;
  const ch = normalizeExamChannel(finding.channel, finding.questionType);
  const chZh = ch ? CH_ZH[ch] : "";
  const otherCh = otherExamChannel(ch);
  const otherZh = otherCh ? CH_ZH[otherCh] : "";

  // 1) 临时错误 / 离线：Web 与桌面都不把加载失败误报成「已装题包无题」
  if (error) {
    const offline = !snapshot.online || errorCode === "NETWORK";
    return {
      kind: "error",
      alert: true,
      icon: "offline",
      title: offline ? "当前处于离线状态" : "专项练习暂时加载失败",
      body: withRetryHint(error, offline ? "连不上服务器，请检查网络后点击重试。" : "暂时拉不到专项练习列表，请稍后重试。"),
      actions: [{ label: "重试", primary: true, retry: true }]
    };
  }

  const hasCh = ch ? hasChannel(snapshot, ch) : snapshot.units.length > 0 || snapshot.albums.length > 0;
  const hasOtherCh = otherCh ? hasChannel(snapshot, otherCh) : false;
  const sameRoute = ch ? libraryRouteFor(snapshot.albums, snapshot.units, ch) : libraryRouteFor(snapshot.albums, snapshot.units);
  const otherRoute = otherCh ? libraryRouteFor(snapshot.albums, snapshot.units, otherCh) : null;

  // 2) 桌面端：保留离线题包安装入口
  if (!snapshot.isWeb) {
    const missingCh = Boolean(ch && snapshot.libLoaded && !snapshot.libError && !hasCh);
    const actions: GuidanceAction[] = [
      { label: "去装题包", primary: true, to: desktopDownloadRoute(chZh || undefined) }
    ];
    if (sameRoute) {
      actions.push({ label: chZh ? `去练其他${chZh}篇目` : "去「阅读 · 听力」", to: sameRoute });
    }
    return {
      kind: "desktop_install",
      icon: "info",
      title: missingCh ? `还没有装${chZh}题包` : "已装题包里没有这类题",
      body: missingCh ? `去「题包」页装好${chZh}题包，再回来练。` : "去「题包」页多装几个题包，再回来练。",
      actions
    };
  }

  // 3) Web 端：离线或题库目录自身加载失败
  if (!snapshot.online) {
    return {
      kind: "error",
      alert: true,
      icon: "offline",
      title: "当前处于离线状态",
      body: "连不上在线题库，恢复网络后点击重试即可重新加载。",
      actions: [{ label: "重试", primary: true, retry: true }]
    };
  }
  if (!snapshot.libLoaded && snapshot.libError) {
    return {
      kind: "error",
      alert: true,
      icon: "offline",
      title: "暂时无法确认题库状态",
      body: withRetryHint(snapshot.libError, "题库目录加载失败，请点击重试。"),
      actions: [{ label: "重试", primary: true, retry: true }]
    };
  }

  // 4) Web 端：在线题库尚未开放（听读均无题）
  const totalAvailable = snapshot.units.length + snapshot.albums.length;
  if (snapshot.libLoaded && !snapshot.libError && totalAvailable === 0) {
    return {
      kind: "bank_empty",
      icon: "info",
      title: "在线题库暂未开放这类题",
      body: "当前在线题库还没有阅读和听力题目，无需手动安装题包。题目开放后点击重新检查即可开始练习。",
      actions: [{ label: "重新检查", primary: true, retry: true }]
    };
  }

  // 5) Web 端：缺少该科，但另一科有题
  if (ch && snapshot.libLoaded && !snapshot.libError && !hasCh && hasOtherCh && otherRoute) {
    return {
      kind: "missing_channel",
      icon: "info",
      title: `当前在线题库暂缺${chZh}题目`,
      body: `网页版题目由服务器统一提供，目前还没有${chZh}篇目。可以先去练现有的${otherZh}题目，或稍后重新检查。`,
      actions: [
        { label: `去练现有${otherZh}`, primary: true, to: otherRoute },
        { label: "重新检查", retry: true }
      ]
    };
  }

  // 6) Web 端：该科有题，但当前题库无匹配题型（或无法确认缺科）
  const typeName = shortTypeLabel(finding);
  const actions: GuidanceAction[] = [];
  if (sameRoute) {
    actions.push({ label: chZh ? `去练其他${chZh}篇目` : "去「阅读 · 听力」", primary: true, to: sameRoute });
    actions.push({ label: "重新检查", retry: true });
  } else {
    actions.push({ label: "重新检查", primary: true, retry: true });
  }
  return {
    kind: "no_match",
    icon: "info",
    title: typeName ? `当前在线题库暂无「${typeName}」` : "当前在线题库暂无这类题",
    body: chZh && hasCh
      ? `当前在线${chZh}题库里还没有包含这类题型的篇目，可以先去练其他${chZh}篇目，或稍后重新检查。`
      : "当前在线题库里暂时没有匹配的篇目，可稍后点击重新检查。",
    actions
  };
}

/** TaskRow 在缺题时的行内标签与右侧文案（同步计算） */
export function missingTaskRowCopy(task: Pick<Task, "kind">, snapshot: MaterialSnapshot): { tag: string; goText: string } {
  if (!snapshot.isWeb) return { tag: "还没有题目", goText: "去装题包" };
  if (!snapshot.online) return { tag: "当前离线", goText: "重试" };
  if (task.kind === "reading" || task.kind === "listening") {
    const ch = task.kind;
    const chZh = CH_ZH[ch];
    const otherCh = otherExamChannel(ch) as ExamChannel;
    if (!snapshot.libLoaded && snapshot.libError) return { tag: "加载失败", goText: "重试" };
    if (snapshot.libLoaded && !snapshot.libError) {
      if (hasChannel(snapshot, ch)) return { tag: "待选篇目", goText: `去练${chZh}` };
      if (hasChannel(snapshot, otherCh)) return { tag: `暂缺${chZh}题目`, goText: "查看去处" };
      if (snapshot.units.length === 0 && snapshot.albums.length === 0) return { tag: "题库暂未开放", goText: "重新检查" };
    }
    return { tag: "暂未分配题目", goText: "重新检查" };
  }
  if (task.kind === "speaking") {
    if (snapshot.speakingError) return { tag: "加载失败", goText: "重试" };
    if (snapshot.speakingLoaded) {
      const hasSpk = (snapshot.speakingTopicsCount || 0) > 0 || (snapshot.speakingSetsCount || 0) > 0;
      return hasSpk ? { tag: "未指定话题", goText: "去选口语" } : { tag: "暂缺口语题目", goText: "查看去处" };
    }
    return { tag: "暂未分配题目", goText: "查看去处" };
  }
  if (task.kind === "writing") {
    if (snapshot.writingError) return { tag: "加载失败", goText: "重试" };
    if (snapshot.writingAvailable === true) return { tag: "未指定题目", goText: "去选写作" };
    if (snapshot.writingAvailable === false) return { tag: "暂缺写作题目", goText: "查看去处" };
    return { tag: "暂未分配题目", goText: "查看去处" };
  }
  return { tag: "暂无题目", goText: "重新检查" };
}

/** 点击缺题任务行时的跳转或页内指引 */
export function resolveMissingTaskAction(
  task: Pick<Task, "kind">,
  snapshot: MaterialSnapshot
): { directTo?: RouteLocationRaw; guidance?: MaterialGuidance } {
  if (!snapshot.isWeb) {
    return { directTo: desktopDownloadRoute(KIND_CAT[task.kind]) };
  }
  if (!snapshot.online) {
    return {
      guidance: {
        kind: "error",
        alert: true,
        icon: "offline",
        title: "当前处于离线状态",
        body: "连不上在线题库，恢复网络后点击重试即可重新检查。",
        actions: [{ label: "重试", primary: true, retry: true }]
      }
    };
  }

  if (task.kind === "reading" || task.kind === "listening") {
    const ch = task.kind;
    const chZh = CH_ZH[ch];
    const otherCh = otherExamChannel(ch) as ExamChannel;
    const otherZh = CH_ZH[otherCh];
    if (!snapshot.libLoaded && snapshot.libError) {
      return {
        guidance: {
          kind: "error",
          alert: true,
          icon: "offline",
          title: "题库暂时加载失败",
          body: withRetryHint(snapshot.libError, "暂时连不上在线题库，请稍后重试。"),
          actions: [{ label: "重试", primary: true, retry: true }]
        }
      };
    }
    const sameRoute = libraryRouteFor(snapshot.albums, snapshot.units, ch);
    if (sameRoute) return { directTo: sameRoute };
    const otherRoute = libraryRouteFor(snapshot.albums, snapshot.units, otherCh);
    if (otherRoute) {
      return {
        guidance: {
          kind: "missing_channel",
          icon: "info",
          title: `当前在线题库暂缺${chZh}题目`,
          body: `网页版题目由服务器统一提供，目前还没有${chZh}篇目。可以先去练现有的${otherZh}题目，或稍后重新检查。`,
          actions: [
            { label: `去练现有${otherZh}`, primary: true, to: otherRoute },
            { label: "重新检查", retry: true }
          ]
        }
      };
    }
    return {
      guidance: {
        kind: "bank_empty",
        icon: "info",
        title: "在线题库暂未开放这类题",
        body: "当前在线题库还没有阅读和听力题目，无需手动安装题包。题目开放后点击重新检查即可开始练习。",
        actions: [{ label: "重新检查", primary: true, retry: true }]
      }
    };
  }

  if (task.kind === "speaking") {
    if (snapshot.speakingError) {
      return {
        guidance: {
          kind: "error",
          alert: true,
          icon: "offline",
          title: "口语题库暂时加载失败",
          body: withRetryHint(snapshot.speakingError, "暂时连不上口语题库，请稍后重试。"),
          actions: [{ label: "重试", primary: true, retry: true }]
        }
      };
    }
    if ((snapshot.speakingTopicsCount || 0) > 0 || (snapshot.speakingSetsCount || 0) > 0) {
      return { directTo: { path: "/speaking" } };
    }
    const alt = availableLibraryTarget(snapshot.albums, snapshot.units);
    if (alt) {
      return {
        guidance: {
          kind: "missing_channel",
          icon: "mic",
          title: "当前在线题库暂缺口语题目",
          body: `网页版题目由服务器统一提供，目前还没有口语话题。可以先去练现有的${alt.zh}题目，或稍后重新检查。`,
          actions: [
            { label: `去练现有${alt.zh}`, primary: true, to: alt.to },
            { label: "重新检查", retry: true }
          ]
        }
      };
    }
    if (!snapshot.libLoaded && snapshot.libError) {
      return {
        guidance: {
          kind: "error",
          alert: true,
          icon: "offline",
          title: "暂时无法确认题库状态",
          body: withRetryHint(snapshot.libError, "题库加载失败，请点击重试。"),
          actions: [{ label: "重试", primary: true, retry: true }]
        }
      };
    }
    return {
      guidance: {
        kind: "bank_empty",
        icon: "mic",
        title: "在线题库暂未开放口语题目",
        body: "当前在线题库还没有开放口语题目，无需手动安装题包。开放后点击重新检查即可开始练习。",
        actions: [{ label: "重新检查", primary: true, retry: true }]
      }
    };
  }

  if (task.kind === "writing") {
    if (snapshot.writingError) {
      return {
        guidance: {
          kind: "error",
          alert: true,
          icon: "offline",
          title: "写作题库暂时加载失败",
          body: withRetryHint(snapshot.writingError, "暂时连不上写作题库，请稍后重试。"),
          actions: [{ label: "重试", primary: true, retry: true }]
        }
      };
    }
    if (snapshot.writingAvailable === true) {
      return { directTo: { path: "/writing" } };
    }
    const alt = availableLibraryTarget(snapshot.albums, snapshot.units);
    if (alt) {
      return {
        guidance: {
          kind: "missing_channel",
          icon: "info",
          title: "当前在线题库暂缺写作题目",
          body: `网页版题目由服务器统一提供，目前还没有写作题目。可以先去练现有的${alt.zh}题目，或稍后重新检查。`,
          actions: [
            { label: `去练现有${alt.zh}`, primary: true, to: alt.to },
            { label: "重新检查", retry: true }
          ]
        }
      };
    }
    if (!snapshot.libLoaded && snapshot.libError) {
      return {
        guidance: {
          kind: "error",
          alert: true,
          icon: "offline",
          title: "暂时无法确认题库状态",
          body: withRetryHint(snapshot.libError, "题库加载失败，请点击重试。"),
          actions: [{ label: "重试", primary: true, retry: true }]
        }
      };
    }
    return {
      guidance: {
        kind: "bank_empty",
        icon: "info",
        title: "在线题库暂未开放写作题目",
        body: "当前在线题库还没有开放写作题目，无需手动安装题包。开放后点击重新检查即可开始练习。",
        actions: [{ label: "重新检查", primary: true, retry: true }]
      }
    };
  }

  return {
    guidance: {
      kind: "bank_empty",
      icon: "info",
      title: "当前暂无对应题目",
      body: "请稍后点击重新检查刷新今日任务。",
      actions: [{ label: "重新检查", primary: true, retry: true }]
    }
  };
}

/** 口语资料入口（复制给 ChatGPT）拿不到对应题目时的指引 */
export function resolveSpeakingCopyGuidance(
  snapshot: MaterialSnapshot,
  opts: { error?: string } = {}
): MaterialGuidance {
  const err = opts.error || snapshot.speakingError || "";
  if (err || !snapshot.online) {
    const offline = !snapshot.online;
    return {
      kind: "error",
      alert: true,
      icon: "offline",
      title: offline ? "当前处于离线状态" : "口语资料暂时加载失败",
      body: withRetryHint(err, offline ? "连不上服务器，恢复网络后点击重试。" : "暂时读不到这项任务的口语题，请点击重试。"),
      actions: [{ label: "重试", primary: true, retry: true }]
    };
  }

  const hasSpk = (snapshot.speakingTopicsCount || 0) > 0 || (snapshot.speakingSetsCount || 0) > 0;
  if (!snapshot.isWeb) {
    if (hasSpk) {
      return {
        kind: "no_match",
        icon: "mic",
        title: "已装口语题包里没找到这项任务的题目",
        body: "可以去「口语」页换其他话题复制资料，或去「题包」页补装口语题包。",
        actions: [
          { label: "去「口语」页", primary: true, to: { path: "/speaking" } },
          { label: "去装口语题包", to: desktopDownloadRoute("口语") }
        ]
      };
    }
    return {
      kind: "desktop_install",
      icon: "mic",
      title: "还没有装口语题包",
      body: "没找到这项任务的口语题，先去「题包」装口语题包。",
      actions: [{ label: "去装口语题包", primary: true, to: desktopDownloadRoute("口语") }]
    };
  }

  if (hasSpk) {
    return {
      kind: "no_match",
      icon: "mic",
      title: "当前在线口语题库里没有这项任务的题目",
      body: "这项任务对应的话题暂不在当前在线口语题库里，可以去「口语」页挑选其他话题复制资料。",
      actions: [
        { label: "去「口语」页挑其他话题", primary: true, to: { path: "/speaking" } },
        { label: "重新检查", retry: true }
      ]
    };
  }

  const alt = availableLibraryTarget(snapshot.albums, snapshot.units);
  if (alt) {
    return {
      kind: "missing_channel",
      icon: "mic",
      title: "当前在线题库暂缺口语题目",
      body: `目前在线题库还没有口语话题，无法复制这项任务的资料。可以先去练现有的${alt.zh}题目，或稍后重新检查。`,
      actions: [
        { label: `去练现有${alt.zh}`, primary: true, to: alt.to },
        { label: "重新检查", retry: true }
      ]
    };
  }

  if (!snapshot.libLoaded && snapshot.libError) {
    return {
      kind: "error",
      alert: true,
      icon: "offline",
      title: "暂时无法确认题库状态",
      body: withRetryHint(snapshot.libError, "题库目录加载失败，请点击重试。"),
      actions: [{ label: "重试", primary: true, retry: true }]
    };
  }

  return {
    kind: "bank_empty",
    icon: "mic",
    title: "在线题库暂未开放口语题目",
    body: "当前在线题库还没有开放口语题目，无需手动安装题包。开放后点击重新检查即可复制练习资料。",
    actions: [{ label: "重新检查", primary: true, retry: true }]
  };
}

/** 组卷模考在缺题或出错时的指引 */
export function resolveMockGuidance(
  channel: ExamChannel,
  opts: { notEnough?: boolean; error?: string },
  snapshot: MaterialSnapshot
): MaterialGuidance {
  const chZh = CH_ZH[channel];
  const otherCh = otherExamChannel(channel) as ExamChannel;
  const otherZh = CH_ZH[otherCh];

  if (!opts.notEnough && (opts.error || !snapshot.online)) {
    const offline = !snapshot.online;
    return {
      kind: "error",
      alert: true,
      icon: "offline",
      title: offline ? "当前处于离线状态" : "模考组卷暂时失败",
      body: withRetryHint(opts.error || "", offline ? "连不上服务器，恢复网络后点击重试。" : "暂时无法生成整套模考，请点击重试。"),
      actions: [{ label: "重试", primary: true, retry: true }]
    };
  }

  if (!snapshot.isWeb) {
    return {
      kind: "desktop_install",
      icon: "info",
      title: `本机${chZh}题库凑不齐一整套`,
      body: "本地题库凑不齐一整套，多装几个题包再试。",
      actions: [{ label: "去装题包", primary: true, to: desktopDownloadRoute(chZh) }]
    };
  }

  if (!snapshot.libLoaded && snapshot.libError) {
    return {
      kind: "error",
      alert: true,
      icon: "offline",
      title: "题库暂时加载失败",
      body: withRetryHint(snapshot.libError, "暂时连不上在线题库，请点击重试。"),
      actions: [{ label: "重试", primary: true, retry: true }]
    };
  }

  const sameRoute = libraryRouteFor(snapshot.albums, snapshot.units, channel);
  if (sameRoute) {
    return {
      kind: "no_match",
      icon: "book",
      title: `当前在线${chZh}题库暂不足一整套`,
      body: `目前在线${chZh}篇目还凑不齐整套模考，可以先去「阅读 · 听力」单篇练习，或稍后重新检查。`,
      actions: [
        { label: `去练现有${chZh}`, primary: true, to: sameRoute },
        { label: "重新检查", retry: true }
      ]
    };
  }

  const otherRoute = libraryRouteFor(snapshot.albums, snapshot.units, otherCh);
  if (otherRoute) {
    return {
      kind: "missing_channel",
      icon: "info",
      title: `当前在线题库暂缺${chZh}题目`,
      body: `目前在线题库还没有${chZh}篇目，暂无法组卷。可以先去练现有的${otherZh}题目，或稍后重新检查。`,
      actions: [
        { label: `去练现有${otherZh}`, primary: true, to: otherRoute },
        { label: "重新检查", retry: true }
      ]
    };
  }

  return {
    kind: "bank_empty",
    icon: "info",
    title: "在线题库暂未开放组卷题目",
    body: "当前在线题库还没有足够篇目可以组卷，无需手动安装题包。题目开放后点击重新检查即可重试。",
    actions: [{ label: "重新检查", primary: true, retry: true }]
  };
}
