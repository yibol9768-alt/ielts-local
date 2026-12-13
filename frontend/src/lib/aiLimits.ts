// AI 评分的「评估限制」说明：模型偶尔把内部字段名和 JSON 值写进去（如「pronunciation记为null」），
// 也常和界面上已有的固定说明重复。展示前去掉含内部字段名的条目，并按发音说明去重。
const INTERNAL = /\bnull\b|\bpronunciation\b|fluencyAndCoherence|lexicalResource|grammaticalRange|taskAchievement|taskResponse|coherenceAndCohesion|\blimitations\b|\bscores?\b\s*[:：]/i;
const PRON = /发音|语调|口音/;

export function cleanLimits(list: unknown): string[] {
  const out: string[] = [];
  let pron = false;
  for (const raw of Array.isArray(list) ? list : []) {
    const t = typeof raw === "string" ? raw.trim() : "";
    if (!t || INTERNAL.test(t) || out.includes(t)) continue;
    // 同一层意思（只有文字、发音没法评）只留一条：保留最后一条（主进程追加的统一说法在最后）
    if (PRON.test(t)) { if (pron) out.splice(out.findIndex((x) => PRON.test(x)), 1); pron = true; }
    out.push(t);
  }
  return out;
}
