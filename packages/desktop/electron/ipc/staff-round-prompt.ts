/**
 * 参谋轮次的提示词注入与冷启动推进（从 `chat-autorounds.ts` 抽出）。
 *
 * ## 为什么单独放
 *
 * 这两件事都只服务参谋：给参谋追加档案/冷启动块，以及首轮真的问出口后推进
 * 持久化状态。留在自动续跑模块会让那个文件越过 400 行门禁，也会让
 * `runAutoDiscussion` 同时背着“开轮、判定、落库、引导状态”四件事。
 *
 * ## 失败轮为什么不推进
 *
 * 一次网络故障把“从没问过”记成“已经问过”，冷启动就永久丢了。故只有
 * 中止、全员失败、或本轮没有任何落库发言时保持原状态。
 */
import type { ChatAgent } from '../../src/agent-chat/chat-core';
import { profilePromptBlock } from '../../src/agent-chat/chat-profile';
import type { ColdStartHooks } from '../../src/agent-chat/chat-cold-start';
import type { RoundSummary } from './chat-round';

export interface StaffPromptOpts extends ColdStartHooks {
  staffAgentKey?: string;
  speakers: readonly ChatAgent[];
  memoryBlock?: string;
}

/** 给参谋本人追加本轮档案提案/冷启动指令；其他参与者逐字不变 */
export function withStaffProfilePrompt(opts: StaffPromptOpts): readonly ChatAgent[] {
  if (!opts.staffAgentKey) return opts.speakers;
  const block = profilePromptBlock({
    // `profileColdStart` 是主进程按持久化状态算出的权威值；`emptyArchive`
    // 只是旧调用方的兼容回落，不能让模板索引再把冷启动判没。
    coldStart: opts.profileColdStart,
    emptyArchive: (opts.memoryBlock ?? '').trim() === '',
  });
  return opts.speakers.map((agent) =>
    agent.key === opts.staffAgentKey
      ? { ...agent, systemPrompt: `${agent.systemPrompt}\n\n${block}` }
      : agent,
  );
}

export interface ColdStartRoundOpts extends ColdStartHooks {
  signal: AbortSignal;
  opening: RoundSummary;
}

/** 首轮确实问出口后才推进状态；中止/全员失败/无落库发言都不算问过 */
export async function markColdStartAsked(opts: ColdStartRoundOpts): Promise<void> {
  const prompt = opts.profileColdStart;
  if (
    opts.signal.aborted ||
    prompt === undefined ||
    prompt.kind === 'off' ||
    opts.opening.messages.length === 0 ||
    opts.opening.allFailed
  ) {
    return;
  }
  await opts.onProfileColdStartAsked?.(prompt);
}
