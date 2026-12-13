import { randomUUID } from "node:crypto";
import { AiError } from "../ai/store.js";
import { measuredUsage } from "../ai/upstream.js";
import { COACH_PROPOSAL as PROPOSAL, hasCoachProse, jsonObject, PLAN_PROMPT, parseStrategy, text } from "./strategy.js";

const notConfigured = () => new AiError(409, "AI_NOT_CONFIGURED", "请先在题库设置中填写访问码",
  { data: { required: "bankAccessCode" } });

export function aiConfigurationError(ai) {
  if (!ai.store.hasConfigs()) return notConfigured();
  try { ai.upstream.connection?.(); }
  catch (error) {
    if (!(error instanceof AiError)) throw error;
    return error.code === "AI_NEEDS_ACCESS_CODE" ? notConfigured() : error;
  }
  return null;
}

async function call(ai, operation, messages, { maxTokens, temperature, onDelta, json = false, retryTransport = true, requestId, responseType }) {
  const started = Date.now();
  const input = JSON.stringify(messages);
  let status = "OK";
  let usage = null;
  try {
    const configurationError = aiConfigurationError(ai);
    if (configurationError) throw configurationError;
    const config = ai.store.getConfig();
    const result = await ai.upstream.chat(config, {
      messages, signal: new AbortController().signal, onDelta, json, allowTextFallback: true,
      retryTransport, requestId, responseType, options: { max_tokens: maxTokens, temperature }
    });
    usage = measuredUsage(result.rawUsage, input, result.text, config);
    return result;
  } catch (error) {
    status = error instanceof AiError ? error.code : "AI_INTERNAL_ERROR";
    throw error;
  } finally {
    try { ai.store.log(operation, status, input.length, Date.now() - started, usage); } catch {}
  }
}

export async function modelStrategy(ai, inputs, onProgress) {
  const configurationError = aiConfigurationError(ai);
  if (configurationError) return { strategy: null, attempts: 0, reason: configurationError.code };
  const messages = [{ role: "system", content: PLAN_PROMPT }, { role: "user", content: JSON.stringify(inputs) }];
  const requestId = randomUUID();
  let reason = "COACH_INVALID_STRATEGY";
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt === 2) {
      onProgress("正在重试生成策略");
      messages.push({ role: "user", content: "上次未得到完整有效的策略。请重新输出一个完整 JSON。逐项检查日期连续，五科占比合计 100，里程碑日期在边界内。" });
    }
    try {
      const result = await call(ai, "coach:strategy", messages, {
        maxTokens: 4000, temperature: .25, json: attempt === 1, retryTransport: false, requestId, responseType: "strategy"
      });
      const strategy = parseStrategy(result.text, inputs);
      if (strategy) return { strategy, attempts: attempt };
      reason = "COACH_INVALID_STRATEGY";
    } catch (error) {
      reason = error instanceof AiError ? error.code : "AI_INTERNAL_ERROR";
    }
  }
  onProgress("正在使用本地策略");
  return { strategy: null, attempts: 2, reason };
}

const DAILY_PROMPT = `你是雅思督学教练。用自然简洁的中文给出约 50–110 字的今日练习建议。从今天待办里选一到两项，用题目名称和给定时长说明先做什么、怎样做。没有待办时，建议休息或简单复盘。练习完成情况、正确率和进度已经由应用展示，只需给建议。不要新增任务或时间，不编造记录、分数、任务或正确率。避免套话、责备和 Markdown 标题。不要提到材料来源或系统规则，例如“题包”“题库”“官方真题”。
数据里「第几天」为 1 时是计划第 1 天：不要提“昨天”，不要写昨天没有练习或缺少正确率，用欢迎、鼓励的语气说明今天先做什么，并说明之后会按练习情况调整计划。`;

export async function modelDaily(ai, tasks, onDelta, { dayNumber = null, firstDay = false } = {}) {
  const context = { 第几天: dayNumber, 今天待办: tasks.filter((task) => task.status !== "done")
    .map((task) => ({ 练习: task.titleZh, 分钟: task.minutes })) };
  if (firstDay) context.初日 = true;
  const result = await call(ai, "coach:daily", [
    { role: "system", content: DAILY_PROMPT }, { role: "user", content: JSON.stringify(context) }
  ], { maxTokens: 2048, temperature: .45, onDelta, responseType: "coach-daily" });
  const body = result.text.trim();
  if (!hasCoachProse(body, result.finishReason, 16)) {
    throw new AiError(502, "COACH_INVALID_MESSAGE", "督学点评没有生成完整正文");
  }
  return body;
}

export async function modelDiagnosis(ai, data, onDelta) {
  const result = await call(ai, "coach:diagnosis", [{
    role: "system",
    content: "你是雅思诊断教练。用中文输出总体判断、强弱项与证据、每个弱项的具体练法、预计提分空间和复测方式。样本少的题型只当线索，区分错因线索和确定事实。错因百分比以错题为分母，不可当成占全部作答的比例；空着没答不能证明基础能力有问题。只引用数据里真实存在的题型、题量、正确率、题目或专辑；未评分的科目明确写数据不足。提分空间用条件和区间表达，不承诺分数。正文控制在约 400–650 个汉字。"
  }, { role: "user", content: JSON.stringify(data) }], { maxTokens: 3072, temperature: .35, onDelta, responseType: "coach-diagnosis" });
  const body = result.text.trim();
  if (!hasCoachProse(body, result.finishReason, 40)) {
    throw new AiError(502, "COACH_INVALID_DIAGNOSIS", "诊断解读没有生成完整正文");
  }
  return body;
}

const PROPOSAL_END = "</PLAN_ADJUSTMENT>";
const CHAT_PROMPT = `你是一个务实、友善的雅思学习教练。用中文对话，帮助学习、复盘，也接住倾诉。
下面附有真实的目标、计划摘要、进度、近 7 天练习统计与能力画像。只使用已给数据，不编造记录和分数。
一般控制在约 300–450 字。给出切实可执行的动作，把全日预算和某一科的时长写清楚。
只调整单科技能投入时，必须在已有每日可用时间内重新分配。只有用户明确表示每日可用时间增加时，才建议提高日总时长。
涉及日期时优先采用 adjustmentCalendar.requestedRange 里的准确起止日，正文和建议用同一范围。adjustmentCalendar.today 是新加坡日期，一周从周一到周日。尊重用户明确指定的起止日。
用户要求暂停某科时，在 reasonZh 中用「暂停写作、口语」这种格式列出暂停科目。调整只支持日期、每日总时长、加强科目和暂停科目。不要承诺单科的精确时长、只复习旧词或其他系统排程无法落实的限制。
若用户明确改了日总时长，在 reasonZh 用「每日学习时长调整为 N 分钟」。如果还给了几天或某日起止范围，根据 adjustmentCalendar.today 换算，用「YYYY-MM-DD 起连续 N 天」或「YYYY-MM-DD 至 YYYY-MM-DD」。
若用户要求或你建议调整学习计划（例如这周忙、想加强写作，或落后较多需要减量），先用正文说明建议，在正文末尾另起一行输出：
${PROPOSAL}{"reasonZh":"能脱离对话独立执行，写清时间范围、科目或时长","summaryZh":"中文简短概述"}${PROPOSAL_END}
标记和 JSON 不用 Markdown 围栏。仅在提出实际调整时使用；不声称已经调整，等用户应用。`;

export async function modelChat(ai, history, prompt, data, onDelta) {
  let visible = "";
  let pending = "";
  let inProposal = false;
  let proposalRaw = "";
  function delta(chunk) {
    if (inProposal) { proposalRaw += chunk; return; }
    pending += chunk;
    const index = pending.indexOf(PROPOSAL);
    if (index >= 0) {
      proposalRaw += pending.slice(index + PROPOSAL.length);
      inProposal = true;
    }
    let end = index >= 0 ? index : pending.length;
    if (!inProposal) {
      for (let i = Math.min(pending.length, PROPOSAL.length - 1); i > 0; i--) {
        if (pending.endsWith(PROPOSAL.slice(0, i))) { end -= i; break; }
      }
    }
    const part = pending.slice(0, end);
    pending = inProposal ? "" : pending.slice(end);
    if (part) { visible += part; onDelta(part); }
  }

  const result = await call(ai, "coach:chat", [
    { role: "system", content: `${CHAT_PROMPT}\n\n${JSON.stringify(data)}` },
    ...history.slice(-20).map(({ role, text }) => ({ role, content: text })),
    { role: "user", content: prompt }
  ], { maxTokens: 2400, temperature: .55, onDelta: delta, responseType: "coach-chat" });
  if (!inProposal && pending) { visible += pending; onDelta(pending); }
  const body = visible.trim() || (!inProposal ? result.text.trim() : "");
  if (!body) throw new AiError(502, "COACH_INVALID_MESSAGE", "教练没有返回可显示的回复");
  const proposal = jsonObject(proposalRaw.split(PROPOSAL_END, 1)[0], (object) => {
    const reasonZh = text(object.reasonZh, 500);
    const summaryZh = text(object.summaryZh, 300);
    return reasonZh && summaryZh ? { reasonZh, summaryZh } : null;
  });
  return { text: body, ...(proposal ? { proposal } : {}) };
}
