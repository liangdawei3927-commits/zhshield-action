/**
 * 收敛判定的执行侧：挑一个**不参辩**的模型，问它「本轮有没有新增论据」。
 *
 * ## 判定者从哪里来
 *
 * 优先用群里没有的厂商（用户装了但它没进这个群）。若群里已经覆盖了本机
 * 所有可用厂商，就没有「不参辩」的模型可挑 —— 这时**不判定**，返回 null，
 * 由调用方按「无判定」继续跑到硬顶。让参辩模型互相打分是需求稿明确排除的
 * 方案（有动机偏差），宁可不判也不能假装判了。
 *
 * ## 为什么用全新会话
 *
 * 判定者若继承某家的会话，就带着那家的立场和上下文进来，等价于让其中一方
 * 当裁判。`sessionId: null` 保证它只看本轮这几段发言。
 *
 * ## 为什么判定的花费也记账
 *
 * 它确实花了钱。不记的话用户看到的会话成本会低于真实账单，
 * 而这种偏差在「用户要求看得到花费」的产品里是不能接受的。
 */
import { addChatSessionCost } from '@zh/db';
import {
  buildJudgePrompt,
  parseJudgeVerdict,
  statementsOf,
  type ConvergenceVerdict,
} from '../../src/agent-chat/chat-converge';
import type { ChatMessage } from '../../src/agent-chat/chat-core';
import { getChannel, probeAllCached, providerLabel } from '../agent-channels/registry';

export interface JudgeOpts {
  db: NonNullable<Parameters<typeof addChatSessionCost>[0]>;
  sessionId: string;
  mode: 'exchange' | 'debate' | 'rebut';
  /** 本轮各家发言（含失败占位，函数内部会剔除） */
  messages: readonly ChatMessage[];
  /** 已在群里的厂商：判定者必须避开它们 */
  speakerProviders: readonly string[];
  projectPath: string | null;
  signal: AbortSignal;
}

/**
 * 挑一个可用的判定厂商。
 *
 * 优先「已安装且不在群里」的（装了但没登录要等真调用才知道，
 * 那一步的失败由 `runVerdict` 兜底，返回 null=不判定）。
 *
 * ## 群外一家都没有时，退而用群内的（2026-12-08 修）
 *
 * 原先这里返回 null 就彻底不判定。但「多 Agent 核实」恰好把本机可用的厂商
 * 全拉进群（核实群的建群逻辑就是取可用厂商），于是这个兜底永远命中：
 * 判不出收敛 → 讨论跑到 30 分钟 / $5 硬限 → 方案早就出来了却不进流水线。
 *
 * 现在的取舍：**群外优先，群内兜底**。群内判定仍有动机偏差，但用全新会话
 * （`sessionId: null`）+ 只给结构判据的提示词，把「它认得自己那段话」的
 * 影响压到最低；而「永远判不出来」是确定性的坏结果，两害相权取轻。
 */
async function pickJudgeProvider(
  speakerProviders: readonly string[],
): Promise<string | null> {
  const inGroup = new Set(speakerProviders);
  // 与侧边栏共用同一份缓存：两边各存一份会让同一时刻出现两种探测结论
  const channels = await probeAllCached();
  const available = channels.filter((c) => c.available);
  const outside = available.find((c) => !inGroup.has(c.provider));
  if (outside) return outside.provider;
  // 兜底：取群里第一位 —— 排序稳定，同一场讨论里判定者不会来回跳
  return available.find((c) => inGroup.has(c.provider))?.provider ?? null;
}

/**
 * 跑一次判定。返回 null 表示「无法判定」（没有中立模型 / 调用失败 / 格式不可解析）。
 *
 * 失败不抛：判定是**附加能力**，接不上时应继续跑到硬顶，而不是让整轮群聊报错。
 *
 * 返回值带回 `costUsd`：它确实花了钱，预算硬限必须把这一笔算进去，
 * 否则「判定每轮都跑」的会话会低估成本、绕过上限。
 */
export async function runVerdict(
  opts: JudgeOpts,
): Promise<(ConvergenceVerdict & { costUsd: number }) | null> {
  const statements = statementsOf(opts.messages);
  if (statements.length === 0) return null;

  const provider = await pickJudgeProvider(opts.speakerProviders);
  if (provider === null) return null;
  const channel = getChannel(provider);
  if (!channel) return null;

  const prompt = buildJudgePrompt({ mode: opts.mode, statements });
  const result = await channel.run({
    prompt,
    // 判定不需要写权限，也不接码盾 MCP：它只看这几段文字
    sessionId: null,
    cwd: opts.projectPath ?? undefined,
    signal: opts.signal,
    permission: 'plan',
  });

  if (result.costUsd > 0) addChatSessionCost(opts.db, opts.sessionId, result.costUsd);
  if (!result.ok || result.text.trim() === '') return null;

  const verdict = parseJudgeVerdict(result.text);
  return {
    ...verdict,
    reason: `${providerLabel(provider)} 判定：${verdict.reason}`,
    costUsd: result.costUsd,
  };
}
