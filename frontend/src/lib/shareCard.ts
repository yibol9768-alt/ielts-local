// 雅思训练 · 应用内分享海报渲染引擎（纯前端离线 SVG + Canvas 2D 高清 2x PNG）
// 不依赖外部网络或后端截图服务，杜绝 <foreignObject> 污染 Canvas，确保桌面 Electron 与移动端 Safari/Chrome 稳定导出。

export type ShareCardTemplate = "score" | "streak";
export type ShareCardTheme = "ivory" | "charcoal";
export type ShareCardAspect = "xhs" | "moments";
export type SkillBandKey = "listening" | "reading" | "writing" | "speaking";

export interface ShareCardScoreData {
  overall: number | null;
  skills: Partial<Record<SkillBandKey, number | null>>;
  targetOverall?: number | null;
  countdownDays?: number | null;
  examDate?: string | null;
  attempts?: number;
  questions?: number;
  strengthLabel?: string | null;
  weaknessLabel?: string | null;
  subtitle?: string | null;
}

export interface ShareCardStreakData {
  streakDays: number;
  totalQuestions?: number;
  masteredWords?: number;
  weeklyCompletionPct?: number | null;
  activeDays?: number;
  totalAttempts?: number;
  quote?: string | null;
  targetOverall?: number | null;
  countdownDays?: number | null;
}

export interface ShareCardPayload {
  template: ShareCardTemplate;
  theme?: ShareCardTheme;
  aspect?: ShareCardAspect;
  nickname?: string | null;
  /** 默认 true；无论是否显式传入，手机号都不会出现在分享图上 */
  hidePhone?: boolean;
  inviteCode?: string | null;
  showInvite?: boolean;
  dateLabel?: string | null;
  score?: ShareCardScoreData;
  streak?: ShareCardStreakData;
}

export interface ShareCardRenderResult {
  dataUrl: string;
  blob: Blob | null;
  width: number;
  height: number;
  svg: string;
}

interface ThemePalette {
  bg: string;
  bgGradEnd: string;
  card: string;
  cardAlt: string;
  cardBorder: string;
  divider: string;
  ink: string;
  ink2: string;
  ink3: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  ok: string;
  okSoft: string;
  okText: string;
  radarGrid: string;
  radarFill: string;
  track: string;
}

const PALETTES: Record<ShareCardTheme, ThemePalette> = {
  ivory: {
    bg: "#F5F4ED",
    bgGradEnd: "#EFECE2",
    card: "#FDFCF9",
    cardAlt: "#FAF8F2",
    cardBorder: "#E5E0D5",
    divider: "#E8E4DA",
    ink: "#1F1E1D",
    ink2: "#53524E",
    ink3: "#75726A",
    accent: "#B5573A",
    accentSoft: "#F5E6DE",
    accentText: "#9E472B",
    ok: "#5E8050",
    okSoft: "#E8EDDF",
    okText: "#47663D",
    radarGrid: "#DDD8CC",
    radarFill: "rgba(181, 87, 58, 0.22)",
    track: "#EAE6DC"
  },
  charcoal: {
    bg: "#1E1D1B",
    bgGradEnd: "#262522",
    card: "#2B2A27",
    cardAlt: "#32312D",
    cardBorder: "#3F3D38",
    divider: "#3A3833",
    ink: "#F1EFE8",
    ink2: "#C2BEB4",
    ink3: "#9A958B",
    accent: "#D97757",
    accentSoft: "#3E2E27",
    accentText: "#F0A88D",
    ok: "#8DB07D",
    okSoft: "#2D362A",
    okText: "#A8CA98",
    radarGrid: "#48453E",
    radarFill: "rgba(217, 119, 87, 0.28)",
    track: "#3C3A35"
  }
};

const FONT_SERIF = "'Tiempos Headline', 'Charter', 'Georgia', 'Noto Serif CJK SC', 'Songti SC', serif";
const FONT_SANS = "'-apple-system', 'BlinkMacSystemFont', 'PingFang SC', 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif";

const SKILL_META: { key: SkillBandKey; zh: string; en: string }[] = [
  { key: "listening", zh: "听力", en: "Listening" },
  { key: "reading", zh: "阅读", en: "Reading" },
  { key: "writing", zh: "写作", en: "Writing" },
  { key: "speaking", zh: "口语", en: "Speaking" }
];

const DEFAULT_QUOTES = [
  "不追一次爆发，每天把一篇阅读和十个生词落到实处，分数自然会跟上来。",
  "备考不是和别人比速度，而是让今天的自己比昨天更稳一点。",
  "每一次限时模考和错题复盘，都是在帮考场上的自己减少一次犹豫。"
];

const PHONE_RAW_RE = /(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g;
const PHONE_MASK_RE = /(?<!\d)1[3-9]\d\*{3,5}\d{2,4}(?!\d)/g;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function getShareCardDimensions(aspect: ShareCardAspect = "xhs"): { width: number; height: number } {
  return aspect === "moments" ? { width: 1080, height: 1620 } : { width: 1080, height: 1440 };
}

/** 严格转义 XML/SVG 文本与属性，并剥离不可见控制字符，防止 XSS / SVG 注入 */
export function escapeSvgText(raw: unknown): string {
  return String(raw ?? "")
    .replace(CONTROL_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 检测文本中是否包含 11 位中国大陆手机号或打码手机号 */
export function containsPhoneNumber(raw: string): boolean {
  const s = String(raw || "");
  PHONE_RAW_RE.lastIndex = 0;
  PHONE_MASK_RE.lastIndex = 0;
  return PHONE_RAW_RE.test(s) || PHONE_MASK_RE.test(s);
}

/** 清除字符串中的手机号（默认开启隐私保护） */
export function stripPhoneNumbers(raw: string): string {
  return String(raw || "")
    .replace(CONTROL_RE, "")
    .replace(PHONE_RAW_RE, "")
    .replace(PHONE_MASK_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 昵称脱敏与长度裁剪：绝不允许真实或打码手机号出现在海报上 */
export function sanitizeNickname(raw?: string | null, fallback = "备考同学"): string {
  const cleaned = stripPhoneNumbers(String(raw ?? "").trim());
  if (!cleaned) return fallback;
  return truncateByWidth(cleaned, 20);
}

/** 邀请码清洗：只允许安全字母数字及短横线，且剥离手机号 */
export function sanitizeInviteCode(raw?: string | null): string {
  const stripped = stripPhoneNumbers(String(raw ?? "").trim());
  return stripped
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 20);
}

function charWidth(ch: string): number {
  return /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/.test(ch) ? 2 : 1;
}

export function truncateByWidth(text: string, maxUnits: number): string {
  const s = String(text || "").replace(CONTROL_RE, "").trim();
  let units = 0;
  let out = "";
  for (const ch of s) {
    const w = charWidth(ch);
    if (units + w > maxUnits) return `${out.trimEnd()}…`;
    out += ch;
    units += w;
  }
  return out;
}

/** 按 CJK/拉丁字符宽度均匀折行，避免长句子在 SVG 中溢出裁切 */
export function wrapTextLines(raw: string, maxUnitsPerLine: number, maxLines = 3): string[] {
  const clean = stripPhoneNumbers(String(raw || "").replace(/\s+/g, " ").trim());
  if (!clean) return [];
  const lines: string[] = [];
  let cur = "";
  let units = 0;
  const chars = [...clean];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const w = charWidth(ch);
    if (units + w > maxUnitsPerLine && cur.length > 0) {
      if (lines.length === maxLines - 1) {
        lines.push(`${truncateByWidth(cur, Math.max(4, maxUnitsPerLine - 2))}…`);
        return lines;
      }
      lines.push(cur.trimEnd());
      cur = ch === " " ? "" : ch;
      units = ch === " " ? 0 : w;
    } else {
      cur += ch;
      units += w;
    }
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.slice(0, maxLines);
}

function clampBand(v?: number | null): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  return Math.max(0, Math.min(9, Math.round(v * 2) / 2));
}

function fmtScore(v?: number | null): string {
  const n = clampBand(v);
  return n == null ? "—" : n.toFixed(1);
}

function todayStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 计算四科能力雷达多边形顶点坐标（上=听力，右=阅读，下=写作，左=口语，满分为 9.0） */
export function radarPolygonPoints(
  skills: Partial<Record<SkillBandKey, number | null>>,
  cx: number,
  cy: number,
  radius: number,
  minMissingBand = 1.2
): { points: string; vertices: { key: SkillBandKey; x: number; y: number; band: number | null }[] } {
  const dirs: { key: SkillBandKey; dx: number; dy: number }[] = [
    { key: "listening", dx: 0, dy: -1 },
    { key: "reading", dx: 1, dy: 0 },
    { key: "writing", dx: 0, dy: 1 },
    { key: "speaking", dx: -1, dy: 0 }
  ];
  const vertices = dirs.map((d) => {
    const b = clampBand(skills[d.key]);
    const ratio = Math.max(0.08, Math.min(1, (b ?? minMissingBand) / 9));
    return {
      key: d.key,
      band: b,
      x: Number((cx + d.dx * radius * ratio).toFixed(1)),
      y: Number((cy + d.dy * radius * ratio).toFixed(1))
    };
  });
  return {
    points: vertices.map((v) => `${v.x},${v.y}`).join(" "),
    vertices
  };
}

function buildHeaderSvg(p: ThemePalette, width: number, badgeText: string, nickname: string, dateText: string): string {
  const safeBadge = escapeSvgText(badgeText);
  const safeNick = escapeSvgText(nickname);
  const safeDate = escapeSvgText(dateText);
  return `
  <g id="card-header">
    <rect x="64" y="64" width="44" height="44" rx="12" fill="${p.accent}" />
    <text x="86" y="94" text-anchor="middle" font-family="${FONT_SERIF}" font-size="24" font-weight="700" fill="#FFFFFF">雅</text>
    <text x="124" y="83" font-family="${FONT_SERIF}" font-size="24" font-weight="700" fill="${p.ink}">雅思训练</text>
    <text x="124" y="106" font-family="${FONT_SANS}" font-size="14" letter-spacing="1.6" fill="${p.ink3}">IELTS TRAINER</text>
    <rect x="${width - 64 - 230}" y="66" width="230" height="40" rx="20" fill="${p.accentSoft}" />
    <text x="${width - 64 - 115}" y="91" text-anchor="middle" font-family="${FONT_SANS}" font-size="15" font-weight="600" letter-spacing="1.2" fill="${p.accentText}">${safeBadge}</text>
    <line x1="64" y1="132" x2="${width - 64}" y2="132" stroke="${p.divider}" stroke-width="1.5" />
    <text x="64" y="168" font-family="${FONT_SANS}" font-size="21" font-weight="600" fill="${p.ink}">${safeNick}</text>
    <text x="${width - 64}" y="168" text-anchor="end" font-family="${FONT_SANS}" font-size="19" fill="${p.ink3}">${safeDate}</text>
  </g>`;
}

function buildFooterSvg(
  p: ThemePalette,
  width: number,
  height: number,
  inviteCode: string,
  showInvite: boolean,
  disclaimer: string
): string {
  const safeDisclaimer = escapeSvgText(disclaimer);
  const footTop = showInvite && inviteCode ? height - 208 : height - 122;
  const inviteBlock =
    showInvite && inviteCode
      ? `
    <rect x="64" y="${footTop}" width="${width - 128}" height="82" rx="18" fill="${p.accentSoft}" stroke="${p.cardBorder}" stroke-width="1" />
    <text x="92" y="${footTop + 34}" font-family="${FONT_SANS}" font-size="17" font-weight="600" fill="${p.accentText}">刷题永久免费 · 好友填码各得 7 天 AI 算力</text>
    <text x="92" y="${footTop + 62}" font-family="${FONT_SANS}" font-size="15" fill="${p.ink2}">只为 AI 算力付费 · 无广告 · 手机电脑同步 · 填码即领</text>
    <rect x="${width - 64 - 236}" y="${footTop + 17}" width="212" height="48" rx="12" fill="${p.card}" stroke="${p.accent}" stroke-width="1.5" />
    <text x="${width - 64 - 130}" y="${footTop + 48}" text-anchor="middle" font-family="${FONT_SANS}" font-size="22" font-weight="700" letter-spacing="2" fill="${p.accentText}">${escapeSvgText(inviteCode)}</text>`
      : "";

  const barY = height - 92;
  return `
  <g id="card-footer">
    ${inviteBlock}
    <line x1="64" y1="${barY}" x2="${width - 64}" y2="${barY}" stroke="${p.divider}" stroke-width="1.5" />
    <text x="64" y="${barY + 34}" font-family="${FONT_SERIF}" font-size="20" font-weight="600" fill="${p.ink}">雅思训练 · IELTS Trainer</text>
    <text x="${width - 64}" y="${barY + 34}" text-anchor="end" font-family="${FONT_SANS}" font-size="15" fill="${p.ink3}">${safeDisclaimer}</text>
  </g>`;
}

function buildScoreCardBody(
  p: ThemePalette,
  width: number,
  height: number,
  data: ShareCardScoreData,
  showInvite: boolean,
  hasInvite: boolean
): string {
  const isMoments = height >= 1600;
  const overall = clampBand(data.overall);
  const target = clampBand(data.targetOverall);
  const skills = data.skills || {};
  const gradedCount = SKILL_META.filter((s) => clampBand(skills[s.key]) != null).length;

  // 1. Hero overall band card
  const heroY = 196;
  const heroH = isMoments ? 296 : 270;
  const overallLabel = gradedCount === 4 ? "四科综合估分" : gradedCount > 0 ? `阶段估分 · 已测 ${gradedCount}/4 科` : "雅思能力估分";
  const subtitleText = truncateByWidth(
    stripPhoneNumbers(data.subtitle || (gradedCount === 4 ? "基于近期真实模考与练习记录折算" : "完成听读写说评测后自动汇总四科总分")),
    42
  );

  let targetBadge = "";
  let progressLine = "";
  if (target != null) {
    const gap = overall != null ? Number((target - overall).toFixed(1)) : null;
    const reached = gap != null && gap <= 0;
    const progressPct = overall != null ? Math.max(8, Math.min(100, Math.round((overall / target) * 100))) : 0;
    const barW = 460;
    const fillW = Math.round((barW * progressPct) / 100);
    const statusLabel =
      gap == null
        ? `目标总分 ${target.toFixed(1)}`
        : reached
          ? `已达到目标分 ${target.toFixed(1)}`
          : `目标 ${target.toFixed(1)} · 距目标还差 ${gap.toFixed(1)} 分`;

    progressLine = `
      <text x="412" y="${heroY + 148}" font-family="${FONT_SANS}" font-size="20" font-weight="600" fill="${reached ? p.okText : p.ink}">${escapeSvgText(statusLabel)}</text>
      <rect x="412" y="${heroY + 168}" width="${barW}" height="14" rx="7" fill="${p.track}" />
      ${fillW > 0 ? `<rect x="412" y="${heroY + 168}" width="${fillW}" height="14" rx="7" fill="${reached ? p.ok : p.accent}" />` : ""}
      <text x="${412 + barW}" y="${heroY + 148}" text-anchor="end" font-family="${FONT_SANS}" font-size="18" font-weight="600" fill="${p.ink2}">${progressPct}%</text>
    `;
  } else {
    progressLine = `
      <text x="412" y="${heroY + 154}" font-family="${FONT_SANS}" font-size="20" font-weight="600" fill="${p.ink}">持续模考追踪四科提升轨迹</text>
      <text x="412" y="${heroY + 186}" font-family="${FONT_SANS}" font-size="17" fill="${p.ink3}">可在学习计划中设置目标分与考试日期</text>
    `;
  }

  if (typeof data.countdownDays === "number" && Number.isFinite(data.countdownDays) && data.countdownDays >= 0) {
    const cdText = data.countdownDays === 0 ? "今日上考场" : `备考倒计时 ${Math.round(data.countdownDays)} 天`;
    targetBadge = `
      <rect x="412" y="${heroY + 204}" width="224" height="38" rx="19" fill="${p.accentSoft}" />
      <text x="524" y="${heroY + 229}" text-anchor="middle" font-family="${FONT_SANS}" font-size="16" font-weight="600" fill="${p.accentText}">${escapeSvgText(cdText)}</text>
    `;
  }

  const attemptsText =
    data.attempts || data.questions
      ? `累计 ${data.attempts ?? 0} 次练习 · ${data.questions ?? 0} 题判分`
      : "官方 IELTS 9 分制换算";

  const heroSvg = `
  <g id="score-hero">
    <rect x="64" y="${heroY}" width="${width - 128}" height="${heroH}" rx="28" fill="${p.card}" stroke="${p.cardBorder}" stroke-width="1.5" />
    <text x="108" y="${heroY + 56}" font-family="${FONT_SANS}" font-size="18" font-weight="600" letter-spacing="1" fill="${p.ink3}">OVERALL BAND · ${escapeSvgText(overallLabel)}</text>
    <text x="108" y="${heroY + 186}" font-family="${FONT_SERIF}" font-size="126" font-weight="700" fill="${overall == null ? p.ink3 : p.accent}">${escapeSvgText(fmtScore(overall))}</text>
    <text x="108" y="${heroY + 228}" font-family="${FONT_SANS}" font-size="17" fill="${p.ink3}">${escapeSvgText(attemptsText)}</text>
    <line x1="372" y1="${heroY + 46}" x2="372" y2="${heroY + heroH - 42}" stroke="${p.divider}" stroke-width="1.5" />
    <text x="412" y="${heroY + 94}" font-family="${FONT_SANS}" font-size="19" fill="${p.ink2}">${escapeSvgText(subtitleText)}</text>
    ${progressLine}
    ${targetBadge}
  </g>`;

  // 2. Middle section: Left Radar + Right 4 Skill Cards
  const midY = heroY + heroH + 30;
  const midH = isMoments ? 548 : 488;
  const radarCardW = 456;
  const skillsX = 64 + radarCardW + 24;
  const skillsW = width - 64 - skillsX;

  const rcx = 64 + radarCardW / 2;
  const rcy = midY + midH / 2 + 16;
  const rMax = isMoments ? 156 : 142;

  const rings = [3, 6, 9]
    .map((bandVal) => {
      const r = (bandVal / 9) * rMax;
      const pts = `${rcx},${(rcy - r).toFixed(1)} ${(rcx + r).toFixed(1)},${rcy} ${rcx},${(rcy + r).toFixed(1)} ${(rcx - r).toFixed(1)},${rcy}`;
      return `<polygon points="${pts}" fill="none" stroke="${p.radarGrid}" stroke-width="${bandVal === 9 ? 1.5 : 1}" stroke-dasharray="${bandVal === 6 ? "5 5" : ""}" />`;
    })
    .join("\n");

  const radar = radarPolygonPoints(skills, rcx, rcy, rMax);
  const targetPoly =
    target != null
      ? (() => {
          const rt = (target / 9) * rMax;
          const pts = `${rcx},${(rcy - rt).toFixed(1)} ${(rcx + rt).toFixed(1)},${rcy} ${rcx},${(rcy + rt).toFixed(1)} ${(rcx - rt).toFixed(1)},${rcy}`;
          return `<polygon points="${pts}" fill="none" stroke="${p.ok}" stroke-width="1.8" stroke-dasharray="6 5" opacity="0.85" />`;
        })()
      : "";

  const radarSvg = `
  <g id="score-radar">
    <rect x="64" y="${midY}" width="${radarCardW}" height="${midH}" rx="26" fill="${p.card}" stroke="${p.cardBorder}" stroke-width="1.5" />
    <text x="96" y="${midY + 46}" font-family="${FONT_SERIF}" font-size="22" font-weight="600" fill="${p.ink}">四维能力雷达</text>
    <text x="${64 + radarCardW - 32}" y="${midY + 46}" text-anchor="end" font-family="${FONT_SANS}" font-size="14" fill="${p.ink3}">满分 9.0</text>
    ${rings}
    <line x1="${rcx}" y1="${rcy - rMax}" x2="${rcx}" y2="${rcy + rMax}" stroke="${p.radarGrid}" stroke-width="1" />
    <line x1="${rcx - rMax}" y1="${rcy}" x2="${rcx + rMax}" y2="${rcy}" stroke="${p.radarGrid}" stroke-width="1" />
    ${targetPoly}
    <polygon points="${radar.points}" fill="${p.radarFill}" stroke="${p.accent}" stroke-width="3" stroke-linejoin="round" />
    ${radar.vertices
      .map((v) => `<circle cx="${v.x}" cy="${v.y}" r="${v.band != null ? 6.5 : 4.5}" fill="${v.band != null ? p.accent : p.ink3}" stroke="${p.card}" stroke-width="2.5" />`)
      .join("\n")}
    <text x="${rcx}" y="${rcy - rMax - 18}" text-anchor="middle" font-family="${FONT_SANS}" font-size="17" font-weight="600" fill="${p.ink}">听力 ${escapeSvgText(fmtScore(skills.listening))}</text>
    <text x="${rcx + rMax + 14}" y="${rcy + 6}" text-anchor="start" font-family="${FONT_SANS}" font-size="17" font-weight="600" fill="${p.ink}">阅读</text>
    <text x="${rcx + rMax + 14}" y="${rcy + 28}" text-anchor="start" font-family="${FONT_SANS}" font-size="15" fill="${p.ink3}">${escapeSvgText(fmtScore(skills.reading))}</text>
    <text x="${rcx}" y="${rcy + rMax + 32}" text-anchor="middle" font-family="${FONT_SANS}" font-size="17" font-weight="600" fill="${p.ink}">写作 ${escapeSvgText(fmtScore(skills.writing))}</text>
    <text x="${rcx - rMax - 14}" y="${rcy + 6}" text-anchor="end" font-family="${FONT_SANS}" font-size="17" font-weight="600" fill="${p.ink}">口语</text>
    <text x="${rcx - rMax - 14}" y="${rcy + 28}" text-anchor="end" font-family="${FONT_SANS}" font-size="15" fill="${p.ink3}">${escapeSvgText(fmtScore(skills.speaking))}</text>
  </g>`;

  const gapY = 16;
  const cardH = Math.floor((midH - gapY * 3) / 4);
  const skillCardsSvg = SKILL_META.map((sk, idx) => {
    const cy = midY + idx * (cardH + gapY);
    const val = clampBand(skills[sk.key]);
    const barW = skillsW - 196;
    const fillW = val != null ? Math.max(10, Math.round((val / 9) * barW)) : 0;
    const reached = val != null && target != null && val >= target;
    return `
    <g id="skill-${sk.key}">
      <rect x="${skillsX}" y="${cy}" width="${skillsW}" height="${cardH}" rx="20" fill="${p.card}" stroke="${p.cardBorder}" stroke-width="1.5" />
      <text x="${skillsX + 26}" y="${cy + 40}" font-family="${FONT_SANS}" font-size="21" font-weight="600" fill="${p.ink}">${sk.zh}</text>
      <text x="${skillsX + 82}" y="${cy + 40}" font-family="${FONT_SANS}" font-size="15" fill="${p.ink3}">${sk.en}</text>
      <rect x="${skillsX + 26}" y="${cy + cardH - 30}" width="${barW}" height="9" rx="4.5" fill="${p.track}" />
      ${fillW > 0 ? `<rect x="${skillsX + 26}" y="${cy + cardH - 30}" width="${fillW}" height="9" rx="4.5" fill="${reached ? p.ok : p.accent}" />` : ""}
      <text x="${skillsX + skillsW - 28}" y="${cy + cardH / 2 + 16}" text-anchor="end" font-family="${FONT_SERIF}" font-size="${val != null ? 44 : 24}" font-weight="700" fill="${val != null ? p.ink : p.ink3}">${escapeSvgText(val != null ? val.toFixed(1) : "待评测")}</text>
    </g>`;
  }).join("\n");

  // 3. Insight summary strip
  const footReserve = showInvite && hasInvite ? 228 : 144;
  const insightY = midY + midH + 26;
  const availH = height - footReserve - insightY;
  const insightH = Math.max(116, Math.min(isMoments ? 210 : 162, availH));
  const strText = truncateByWidth(stripPhoneNumbers(data.strengthLabel || "保持每日听力精听与阅读限时手感"), 36);
  const weakText = truncateByWidth(stripPhoneNumbers(data.weaknessLabel || "完成整套限时模考，定位薄弱题型"), 36);
  const halfW = (width - 128 - 20) / 2;

  const insightSvg = `
  <g id="score-insights">
    <rect x="64" y="${insightY}" width="${halfW}" height="${insightH}" rx="22" fill="${p.cardAlt}" stroke="${p.cardBorder}" stroke-width="1.2" />
    <rect x="90" y="${insightY + 24}" width="84" height="30" rx="15" fill="${p.okSoft}" />
    <text x="132" y="${insightY + 44}" text-anchor="middle" font-family="${FONT_SANS}" font-size="14" font-weight="600" fill="${p.okText}">优势项</text>
    <text x="90" y="${insightY + 86}" font-family="${FONT_SANS}" font-size="19" font-weight="600" fill="${p.ink}">${escapeSvgText(truncateByWidth(strText, 24))}</text>
    ${insightH >= 150 ? `<text x="90" y="${insightY + 118}" font-family="${FONT_SANS}" font-size="15" fill="${p.ink3}">稳定发挥，继续巩固正确率</text>` : ""}

    <rect x="${64 + halfW + 20}" y="${insightY}" width="${halfW}" height="${insightH}" rx="22" fill="${p.cardAlt}" stroke="${p.cardBorder}" stroke-width="1.2" />
    <rect x="${64 + halfW + 46}" y="${insightY + 24}" width="98" height="30" rx="15" fill="${p.accentSoft}" />
    <text x="${64 + halfW + 95}" y="${insightY + 44}" text-anchor="middle" font-family="${FONT_SANS}" font-size="14" font-weight="600" fill="${p.accentText}">提分突破</text>
    <text x="${64 + halfW + 46}" y="${insightY + 86}" font-family="${FONT_SANS}" font-size="19" font-weight="600" fill="${p.ink}">${escapeSvgText(truncateByWidth(weakText, 24))}</text>
    ${insightH >= 150 ? `<text x="${64 + halfW + 46}" y="${insightY + 118}" font-family="${FONT_SANS}" font-size="15" fill="${p.ink3}">下阶段模考与专项复盘重点</text>` : ""}
  </g>`;

  return `${heroSvg}\n${radarSvg}\n${skillCardsSvg}\n${insightSvg}`;
}

function buildStreakCardBody(
  p: ThemePalette,
  width: number,
  height: number,
  data: ShareCardStreakData,
  showInvite: boolean,
  hasInvite: boolean
): string {
  const isMoments = height >= 1600;
  const days = Math.max(0, Math.round(Number(data.streakDays) || 0));
  const totalQ = Math.max(0, Math.round(Number(data.totalQuestions) || 0));
  const mastered = Math.max(0, Math.round(Number(data.masteredWords) || 0));
  const weekPct =
    typeof data.weeklyCompletionPct === "number" && Number.isFinite(data.weeklyCompletionPct)
      ? Math.max(0, Math.min(100, Math.round(data.weeklyCompletionPct)))
      : null;

  // 1. Hero streak milestone card
  const heroY = 198;
  const heroH = isMoments ? 410 : 368;
  const activeDots = Math.min(7, days > 0 ? ((days - 1) % 7) + 1 : 0);
  const dotLabels = ["D1", "D2", "D3", "D4", "D5", "D6", "D7"];
  const dotStartX = width / 2 - 3 * 72;
  const dotY = heroY + heroH - 58;
  const dotsSvg = dotLabels
    .map((lb, idx) => {
      const cx = dotStartX + idx * 72;
      const on = idx < activeDots;
      return `
      <circle cx="${cx}" cy="${dotY}" r="18" fill="${on ? p.accent : p.track}" />
      <text x="${cx}" y="${dotY + 5}" text-anchor="middle" font-family="${FONT_SANS}" font-size="13" font-weight="600" fill="${on ? "#FFFFFF" : p.ink3}">${lb}</text>`;
    })
    .join("\n");

  const milestoneBadge =
    days >= 30
      ? "三十日长期主义"
      : days >= 21
        ? "21 天习惯养成"
        : days >= 14
          ? "两周节奏已养成"
          : days >= 7
            ? "一周连击达成"
            : days >= 1
              ? "坚持打卡进行中"
              : "开启雅思备考旅程";

  const heroSvg = `
  <g id="streak-hero">
    <rect x="64" y="${heroY}" width="${width - 128}" height="${heroH}" rx="30" fill="${p.card}" stroke="${p.cardBorder}" stroke-width="1.5" />
    <rect x="${width / 2 - 110}" y="${heroY + 34}" width="220" height="36" rx="18" fill="${p.accentSoft}" />
    <text x="${width / 2}" y="${heroY + 58}" text-anchor="middle" font-family="${FONT_SANS}" font-size="16" font-weight="600" fill="${p.accentText}">${escapeSvgText(milestoneBadge)}</text>
    <text x="${width / 2}" y="${heroY + 214}" text-anchor="middle" font-family="${FONT_SERIF}" font-size="152" font-weight="700" fill="${p.accent}">${days}<tspan font-size="40" dx="14" fill="${p.ink2}">天</tspan></text>
    <text x="${width / 2}" y="${heroY + 264}" text-anchor="middle" font-family="${FONT_SANS}" font-size="22" font-weight="500" fill="${p.ink2}">连续学习打卡里程碑</text>
    ${dotsSvg}
  </g>`;

  // 2. Three KPI cards
  const kpiY = heroY + heroH + 28;
  const kpiH = isMoments ? 218 : 196;
  const kpiGap = 20;
  const kpiW = Math.floor((width - 128 - kpiGap * 2) / 3);
  const kpis = [
    { label: "累计刷题", value: `${totalQ}`, unit: "题", sub: data.totalAttempts ? `共完成 ${data.totalAttempts} 篇练习` : "听说读写持续积累" },
    { label: "已掌握雅思词", value: `${mastered}`, unit: "词", sub: "FSRS 间隔复习巩固" },
    {
      label: weekPct != null ? "本周完成率" : "累计活跃天数",
      value: weekPct != null ? `${weekPct}%` : `${Math.max(days, Math.round(Number(data.activeDays) || 0))}`,
      unit: weekPct != null ? "" : "天",
      sub: weekPct != null ? "按计划稳步推进" : "点滴进步都有迹可循"
    }
  ];

  const kpiSvg = kpis
    .map((k, idx) => {
      const kx = 64 + idx * (kpiW + kpiGap);
      return `
    <g id="streak-kpi-${idx}">
      <rect x="${kx}" y="${kpiY}" width="${kpiW}" height="${kpiH}" rx="24" fill="${p.card}" stroke="${p.cardBorder}" stroke-width="1.5" />
      <text x="${kx + 28}" y="${kpiY + 46}" font-family="${FONT_SANS}" font-size="18" font-weight="600" fill="${p.ink3}">${escapeSvgText(k.label)}</text>
      <text x="${kx + 28}" y="${kpiY + 124}" font-family="${FONT_SERIF}" font-size="56" font-weight="700" fill="${p.ink}">${escapeSvgText(k.value)}<tspan font-size="22" dx="6" fill="${p.ink3}">${escapeSvgText(k.unit)}</tspan></text>
      <text x="${kx + 28}" y="${kpiY + kpiH - 28}" font-family="${FONT_SANS}" font-size="15" fill="${p.ink3}">${escapeSvgText(k.sub)}</text>
    </g>`;
    })
    .join("\n");

  // 3. Gentle grounded quote card
  const quoteY = kpiY + kpiH + 28;
  const footReserve = showInvite && hasInvite ? 232 : 148;
  const availH = height - footReserve - quoteY;
  const quoteH = Math.max(196, availH - 16);
  const rawQuote = stripPhoneNumbers(data.quote || DEFAULT_QUOTES[days % DEFAULT_QUOTES.length]);
  const lines = wrapTextLines(rawQuote, 50, 3);
  const blockH = lines.length * 46;
  const lineStartY = quoteY + Math.max(92, Math.round((quoteH - 60 - blockH) / 2) + 40);

  const goalPieces: string[] = [];
  if (clampBand(data.targetOverall) != null) goalPieces.push(`目标总分 ${clampBand(data.targetOverall)!.toFixed(1)}`);
  if (typeof data.countdownDays === "number" && Number.isFinite(data.countdownDays) && data.countdownDays >= 0) {
    goalPieces.push(data.countdownDays === 0 ? "今日考试加油" : `距考试还有 ${Math.round(data.countdownDays)} 天`);
  }
  const goalLine = goalPieces.join("  ·  ") || "每天推进一小步，把目标分拆解成可完成的日常";

  const quoteSvg = `
  <g id="streak-quote">
    <rect x="64" y="${quoteY}" width="${width - 128}" height="${quoteH}" rx="26" fill="${p.cardAlt}" stroke="${p.cardBorder}" stroke-width="1.5" />
    <text x="104" y="${quoteY + 58}" font-family="${FONT_SERIF}" font-size="48" font-weight="700" fill="${p.accent}" opacity="0.55">“</text>
    ${lines
      .map(
        (ln, i) =>
          `<text x="104" y="${lineStartY + i * 42}" font-family="${FONT_SERIF}" font-size="26" font-weight="500" fill="${p.ink}">${escapeSvgText(ln)}</text>`
      )
      .join("\n")}
    <line x1="104" y1="${quoteY + quoteH - 60}" x2="${width - 104}" y2="${quoteY + quoteH - 60}" stroke="${p.divider}" stroke-width="1" />
    <text x="104" y="${quoteY + quoteH - 26}" font-family="${FONT_SANS}" font-size="17" font-weight="500" fill="${p.ink2}">${escapeSvgText(goalLine)}</text>
  </g>`;

  return `${heroSvg}\n${kpiSvg}\n${quoteSvg}`;
}

/** 生成完整离线 SVG 海报字符串（可在 jsdom 单测中严格断言，也可直接通过 Canvas 导出 2x PNG） */
export function buildShareCardSvg(payload: ShareCardPayload): string {
  const theme: ShareCardTheme = payload.theme === "charcoal" ? "charcoal" : "ivory";
  const aspect: ShareCardAspect = payload.aspect === "moments" ? "moments" : "xhs";
  const { width, height } = getShareCardDimensions(aspect);
  const p = PALETTES[theme];

  // 无论 hidePhone 传入什么，始终执行手机号脱敏，保证隐私零泄漏
  const nickname = sanitizeNickname(payload.nickname, "备考同学");
  const dateText = stripPhoneNumbers(payload.dateLabel || todayStr()) || todayStr();
  const inviteCode = sanitizeInviteCode(payload.inviteCode);
  const showInvite = Boolean(payload.showInvite && inviteCode);

  const badgeText = payload.template === "streak" ? "STUDY STREAK" : "MOCK SCORE REPORT";
  const disclaimer =
    payload.template === "streak"
      ? "坚持每一天 · 专注真实进步"
      : "练习估分仅供参考，不代表官方考试成绩";

  const body =
    payload.template === "streak"
      ? buildStreakCardBody(p, width, height, payload.streak || { streakDays: 1 }, showInvite, Boolean(inviteCode))
      : buildScoreCardBody(
          p,
          width,
          height,
          payload.score || { overall: null, skills: {} },
          showInvite,
          Boolean(inviteCode)
        );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeSvgText(`雅思训练 ${payload.template === "streak" ? "连续打卡" : "模考成绩单"} 分享海报`)}">`,
    `  <defs>`,
    `    <linearGradient id="bg-grad" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `      <stop offset="0%" stop-color="${p.bg}" />`,
    `      <stop offset="100%" stop-color="${p.bgGradEnd}" />`,
    `    </linearGradient>`,
    `  </defs>`,
    `  <rect width="${width}" height="${height}" fill="url(#bg-grad)" />`,
    `  <rect x="24" y="24" width="${width - 48}" height="${height - 48}" rx="34" fill="none" stroke="${p.cardBorder}" stroke-width="1.5" opacity="0.8" />`,
    buildHeaderSvg(p, width, badgeText, nickname, dateText),
    body,
    buildFooterSvg(p, width, height, inviteCode, showInvite, disclaimer),
    `</svg>`
  ].join("\n");
}

/** 生成适合小红书 / 微信朋友圈的克制真实配套打卡文案（同样严格脱敏） */
export function buildShareCopy(payload: ShareCardPayload): string {
  const inviteCode = sanitizeInviteCode(payload.inviteCode);
  const showInvite = Boolean(payload.showInvite && inviteCode);
  const lines: string[] = [];

  if (payload.template === "streak") {
    const s = payload.streak || { streakDays: 1 };
    const days = Math.max(0, Math.round(Number(s.streakDays) || 0));
    lines.push(`雅思备考连续打卡第 ${days} 天。`);
    const parts: string[] = [];
    if (s.totalQuestions) parts.push(`累计刷题 ${Math.round(s.totalQuestions)} 题`);
    if (s.masteredWords) parts.push(`已掌握 ${Math.round(s.masteredWords)} 个雅思核心词`);
    if (typeof s.weeklyCompletionPct === "number" && Number.isFinite(s.weeklyCompletionPct)) {
      parts.push(`本周计划完成度 ${Math.round(s.weeklyCompletionPct)}%`);
    }
    if (parts.length) lines.push(`${parts.join("，")}。`);
    if (clampBand(s.targetOverall) != null) {
      lines.push(`朝着目标总分 ${clampBand(s.targetOverall)!.toFixed(1)} 稳步推进中。`);
    }
  } else {
    const sc = payload.score || { overall: null, skills: {} };
    const ov = clampBand(sc.overall);
    lines.push(ov != null ? `刚完成一次雅思阶段模考，当前综合估分 ${ov.toFixed(1)}。` : "刚在雅思训练做完一次限时模考复盘。");
    const skParts = SKILL_META.map((m) => {
      const b = clampBand(sc.skills?.[m.key]);
      return b != null ? `${m.zh} ${b.toFixed(1)}` : "";
    }).filter(Boolean);
    if (skParts.length) lines.push(`四科明细：${skParts.join(" / ")}。`);
    if (clampBand(sc.targetOverall) != null && ov != null) {
      const diff = Number((clampBand(sc.targetOverall)! - ov).toFixed(1));
      lines.push(diff <= 0 ? `已达到阶段目标 ${clampBand(sc.targetOverall)!.toFixed(1)}，继续稳住！` : `距离目标 ${clampBand(sc.targetOverall)!.toFixed(1)} 还差 ${diff.toFixed(1)} 分，继续针对弱项复盘。`);
    }
  }

  if (showInvite) {
    lines.push(`也在备考的话，可以在「雅思训练」（无广告 · 刷题永久免费 · 手机电脑同步 · 只为 AI 算力付费）填我的邀请码 ${inviteCode}，刷题永久免费 · 好友填码各得 7 天 AI 算力。`);
  } else {
    lines.push("正在用「雅思训练」备考：无广告 · 刷题永久免费 · 手机电脑同步（只为 AI 算力付费）。");
  }
  lines.push("#雅思备考 #雅思模考 #雅思打卡");
  return stripPhoneNumbers(lines.join("\n"));
}

/** 将 SVG 字符串转为可直接用于 <img> 预览的 Data URL */
export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 在浏览器内通过离屏 Canvas 2D 渲染 2x Retina 高清 PNG */
export async function renderShareCardPng(payload: ShareCardPayload, scale = 2): Promise<ShareCardRenderResult> {
  const svg = buildShareCardSvg(payload);
  const { width, height } = getShareCardDimensions(payload.aspect);
  const safeScale = Math.max(1, Math.min(3, Number(scale) || 2));
  const outW = Math.round(width * safeScale);
  const outH = Math.round(height * safeScale);

  if (typeof document === "undefined" || typeof Image === "undefined") {
    throw new Error("当前环境不支持 Canvas 图片导出");
  }

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 Canvas 2D 渲染上下文");

  const img = new Image();
  img.decoding = "async";

  let objectUrl = "";
  const src =
    typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? (objectUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" })))
      : svgToDataUrl(svg);

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("海报图像加载失败"));
      img.src = src;
    });

    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);

    const blob = await new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob === "function") {
        canvas.toBlob((b) => resolve(b), "image/png");
      } else {
        resolve(null);
      }
    });
    const dataUrl = canvas.toDataURL("image/png");
    return { dataUrl, blob, width: outW, height: outH, svg };
  } finally {
    if (objectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

/** 渲染 2x PNG 并触发浏览器下载 */
export async function downloadShareCardPng(payload: ShareCardPayload, filename?: string): Promise<ShareCardRenderResult> {
  const res = await renderShareCardPng(payload, 2);
  const stamp = todayStr().replace(/-/g, "");
  const defaultName = `ielts-trainer-${payload.template === "streak" ? "streak" : "score"}-${payload.aspect || "xhs"}-${stamp}.png`;
  const a = document.createElement("a");
  a.download = filename || defaultName;

  let href = res.dataUrl;
  let revoke = false;
  if (res.blob && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    href = URL.createObjectURL(res.blob);
    revoke = true;
  }
  a.href = href;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (revoke) {
    setTimeout(() => URL.revokeObjectURL(href), 2000);
  }
  return res;
}

/** 尝试将高清 PNG 写入系统剪贴板 */
export async function copyShareCardImageToClipboard(payload: ShareCardPayload): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await renderShareCardPng(payload, 2);
    if (!res.blob) return { ok: false, reason: "当前浏览器不支持生成剪贴板图片" };
    if (typeof navigator === "undefined" || !navigator.clipboard || typeof navigator.clipboard.write !== "function" || typeof ClipboardItem === "undefined") {
      return { ok: false, reason: "当前环境不支持直接复制图片，请点击下载 PNG" };
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": res.blob })]);
    return { ok: true };
  } catch (e: unknown) {
    return { ok: false, reason: e instanceof Error ? e.message : "复制图片失败，请尝试下载 PNG" };
  }
}

/** 复制分享文案到剪贴板（含无 Clipboard API 时的 textarea 兜底） */
export async function copyShareText(text: string): Promise<boolean> {
  const safe = stripPhoneNumbers(text);
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(safe);
      return true;
    }
  } catch {
    /* 退回到 execCommand 兜底 */
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = safe;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
