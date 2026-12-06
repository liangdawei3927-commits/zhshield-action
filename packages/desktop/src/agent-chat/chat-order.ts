/**
 * 参谋的「拟令」（ORDER 标记）—— 26 号稿 S3。
 *
 * ## 参谋的边界：拟令，不动手
 *
 * 参谋没有文件写权限（`staffModeRejection` 拒绝 execute/pipeline），它能
 * 提供给用户的最高价值形态是**把讨论收敛成一条可执行的指令**：目标、动作、
 * 验收标准。用户看一眼，觉得可以，拿去项目群派给执行者——签发权永远在人手里。
 *
 * ## 为什么不做「一键派发」
 *
 * 跨群自动开轮意味着参谋间接获得写权限：项目群里的执行者能改文件，而指令
 * 内容是参谋写的。那等于绕过「参谋只做判断」这条硬规则，且用户对「谁让改的」
 * 无从追溯。所以 S3 的交付形态是 `ORDER:` 标记 → 界面横幅 → 用户亲手带走。
 *
 * ## 为什么沿用标记行纪律
 *
 * 与 HANDOFF / PROFILE-PROPOSAL / TASK 同一条：只有行首的标记行才算，
 * 正文里引用「ORDER 的格式是…」不算；取最后一条（模型先复述旧标记、
 * 再给结论时以最后的为准）。
 *
 * ## 格式
 *
 * ```
 * ORDER: <指令> | <验收标准>
 * ```
 *
 * 两段都必填。缺验收标准的指令不可执行（执行者不知道做到什么程度算完），
 * 而「缺了就拒绝」比「给个默认验收」诚实——默认值等于替用户签发。
 */
import type { ChatMessage } from './chat-core';

/** 一条通过结构校验的拟令提案 */
export interface OrderProposal {
  /** 来源消息 id；界面按它定位（与档案提案同口径） */
  messageId: string;
  /** 要做什么（对项目群说的话） */
  instruction: string;
  /** 做到什么程度算完成 */
  acceptance: string;
}

export type ParseOrderResult = { ok: true; order: Omit<OrderProposal, 'messageId'> } | { ok: false; error: string } | null;

/** 字段上限：超过就不是一条指令，是一段正文 */
const MAX_INSTRUCTION = 600;
const MAX_ACCEPTANCE = 300;
const MARKER_LINE = /^\s*ORDER:\s*(.*)$/i;

/**
 * 解析最后一条 ORDER 标记；没有则返回 null。
 *
 * 返回 null = 这条发言没有拟令；`ok:false` = 写了标记但结构不合法。
 * 两者必须分开：前者是常态（多数回复没有指令），后者要显式告诉用户
 * 「参谋写了但写坏了」，否则用户以为它没拟令，白白错过。
 */
export function parseOrder(text: string): ParseOrderResult {
  let hit: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = MARKER_LINE.exec(line);
    if (m) hit = m[1] ?? '';
  }
  if (hit === null) return null;

  const parts = hit.split('|');
  const instruction = (parts[0] ?? '').trim();
  const acceptance = (parts[1] ?? '').trim();
  if (instruction === '') return { ok: false, error: '拟令缺少「要做什么」' };
  if (acceptance === '') return { ok: false, error: '拟令缺少「验收标准」——没有验收标准的指令不可执行' };
  if (instruction.length > MAX_INSTRUCTION) {
    return { ok: false, error: `「要做什么」超过 ${MAX_INSTRUCTION} 字，请拆成两条` };
  }
  if (acceptance.length > MAX_ACCEPTANCE) {
    return { ok: false, error: `「验收标准」超过 ${MAX_ACCEPTANCE} 字，请写得更可检验` };
  }
  return { ok: true, order: { instruction, acceptance } };
}

/**
 * 从一轮的落库发言里找最后一条合法拟令；只认参谋本人的发言。
 *
 * 与 `profileProposalFromMessages` 同一纪律：失败占位、空台词、非参谋发言
 * 一律跳过——项目群里任何执行者都能写 `ORDER:` 的话，就等于把「谁能对
 * 用户发指令」开放给了七个厂商。
 */
export function orderFromMessages(
  messages: readonly ChatMessage[],
  opts: { staffAgentKey: string },
): OrderProposal | null {
  let found: OrderProposal | null = null;
  for (const message of messages) {
    if (message.failed || message.content.trim() === '') continue;
    if (message.agentKey !== opts.staffAgentKey) continue;
    const parsed = parseOrder(message.content);
    if (!parsed || !parsed.ok) continue;
    found = { messageId: message.id, ...parsed.order };
  }
  return found;
}

/**
 * 界面上「带走这条指令」的完整文本。
 *
 * 拼进验收标准一行：用户复制到项目群时，两个要素一起走，执行者才知道
 * 什么算完成。不拼「ORDER:」前缀——那是参谋内部标记，对执行者是噪音。
 */
export function formatOrderForHandoff(order: OrderProposal): string {
  return [
    order.instruction,
    '',
    `验收标准：${order.acceptance}`,
  ].join('\n');
}
