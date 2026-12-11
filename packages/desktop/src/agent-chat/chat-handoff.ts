/**
 * Agent 间的交接（HANDOFF）：解析与校验（纯逻辑）。
 *
 * ## 为什么交接必须由代码解析，而不是让模型自己「叫下一个」
 *
 * 让模型在正文里写「请 Claude 验收」，然后由代码扫描自然语言去猜目标，
 * 等于把调度交给一个不确定的字符串匹配：改一句措辞、说句客套话，
 * 就可能触发一次带写权限的唤醒。交接沿用 `TASK: DONE / CONTINUE` 的
 * 结构化标记口径 —— 只有明确的一行 `HANDOFF:` 才算交接，其余一律当没发生。
 *
 * ## 格式
 *
 * ```
 * HANDOFF: <目标名或 key> | <交接原因> | <下一步要求>
 * ```
 *
 * 后两段可省略；取**最后一条** `HANDOFF:` 行（与 TASK 信号同一取舍：
 * 模型先复述旧标记、再给结论时，以最后的为准）。
 *
 * ## 校验为什么不信任模型
 *
 * 七项校验里有五项是「模型说错了也不能照做」的：目标不在群里、交接给自己、
 * 环、深度、次数。带着写权限的唤醒风暴正是从这五项漏检开始的。
 *
 * ## 为什么交给执行者一律要人确认
 *
 * 审查者 / 顾问只读，交过去最多多花一次只读调用；执行者能改文件，
 * 一次未经确认的交接就可能把「验收」变成「另一个 Agent 直接改工作区」。
 * 所以只要目标是执行者，无论发起者是谁，都必须由用户点确认。
 */
import { hasPipelineSeat, normalizeChatAgentRole, type ChatAgentRole } from './chat-role';
import type { ChatMessage } from './chat-core';

/** 一条解析出来的交接 */
export interface Handoff {
  /** 目标：模型写的名字或 key，原样保留，校验时再解析 */
  target: string;
  /** 交接原因（可空串） */
  reason: string;
  /** 对目标的下一步要求（可空串） */
  next: string;
}

/** 一条已发生的交接边 */
export interface HandoffLink {
  from: string;
  to: string;
}

/**
 * 发给界面的交接提案。
 *
 * 校验结论（requiresConfirm）随提案一起下发：界面据此决定按钮文案是
 * 「确认唤醒」还是「确认后只读验收」，而不是自己再猜一遍角色。
 */
/** 一条交接边在界面上的样子（已换成名字，供横幅直接显示） */
export interface HandoffEdgeName {
  fromName: string;
  toName: string;
}

export interface HandoffProposal {
  fromKey: string;
  fromName: string;
  targetKey: string;
  targetName: string;
  reason: string;
  next: string;
  requiresConfirm: boolean;
  /**
   * 本场此前已发生的交接（按顺序）。
   *
   * 需求稿 4.3 要求这条链「在会话里可见，不得只存在于后台日志」：
   * 只看当前这条提案，用户无法判断「这是第几次交接、有没有来回绕」。
   * 放在提案里一起下发，界面不必再为此多开一趟 IPC。
   */
  chain?: readonly HandoffEdgeName[];
}

/** 单场讨论的交接上限（需求稿第五节） */
export const HANDOFF_MAX_DEPTH = 2;
export const HANDOFF_MAX_COUNT = 3;

/** 交接行：行首允许空白，标记不区分大小写 */
const HANDOFF_LINE = /^\s*HANDOFF:\s*(.*)$/i;

/**
 * 解析最后一条交接标记；没有则返回 null。
 *
 * 只认行首的 `HANDOFF:`：正文中间引用一句「HANDOFF 的格式是…」不算交接，
 * 这与 TASK 信号「只认自报行」同一条纪律。
 */
export function parseHandoff(text: string): Handoff | null {
  let hit: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = HANDOFF_LINE.exec(line);
    if (m) hit = m[1] ?? '';
  }
  if (hit === null) return null;

  // 用竖线分段：目标名里可能出现空格（「Claude Code」），不能用空格切
  const parts = hit.split('|');
  const target = (parts[0] ?? '').trim();
  if (target === '') return null;
  return {
    target,
    reason: (parts[1] ?? '').trim(),
    next: (parts[2] ?? '').trim(),
  };
}

/** 校验需要的最小参与者形状（不绑死 ChatAgent 的全部字段） */
export interface HandoffAgent {
  key: string;
  name: string;
  role?: ChatAgentRole | string;
}

export type HandoffDecision =
  | {
      ok: true;
      target: HandoffAgent;
      /** 目标是否必须由用户点确认 */
      requiresConfirm: boolean;
    }
  | { ok: false; reason: string };

/**
 * 按名字或 key 找目标；先精确、再忽略大小写。
 *
 * 与 `parseMentions` 的分辨口径不同是有意的：交接只有一个目标，
 * 不存在「多个命中取最长」的问题；这里优先精确匹配，命中即止。
 */
function resolveTarget(
  target: string,
  agents: readonly HandoffAgent[],
): HandoffAgent | undefined {
  const exact = agents.find((a) => a.key === target || a.name === target);
  if (exact) return exact;
  const lower = target.toLowerCase();
  return agents.find(
    (a) => a.key.toLowerCase() === lower || a.name.toLowerCase() === lower,
  );
}

/**
 * 七项校验。
 *
 * 失败原因写成人话：它会直接显示给用户，而不是只写日志。
 */
export function validateHandoff(opts: {
  handoff: Handoff;
  from: HandoffAgent;
  agents: readonly HandoffAgent[];
  /** 本场讨论已发生的交接边 */
  chain: readonly HandoffLink[];
  maxDepth?: number;
  maxCount?: number;
}): HandoffDecision {
  const maxDepth = opts.maxDepth ?? HANDOFF_MAX_DEPTH;
  const maxCount = opts.maxCount ?? HANDOFF_MAX_COUNT;
  const target = resolveTarget(opts.handoff.target, opts.agents);
  if (!target) return { ok: false, reason: `交接目标「${opts.handoff.target}」不在群里` };
  if (target.key === opts.from.key) return { ok: false, reason: '不能把交接交给自己' };
  // 仅讨论的成员在流水线里休眠：交接过去会让一个不该干活的人开始干活
  if (!hasPipelineSeat(target.role)) {
    return { ok: false, reason: `「${target.name}」只参加讨论，不进流水线` };
  }

  // 深度按「本场讨论累计的交接边数」算：A→B 是 1 层，B→C 是 2 层
  if (opts.chain.length + 1 > maxDepth) {
    return { ok: false, reason: `交接深度已到上限（${maxDepth} 层）` };
  }
  if (opts.chain.length >= maxCount) {
    return { ok: false, reason: `本场交接次数已到上限（${maxCount} 次）` };
  }
  // 防环：目标此前发起过给当前发言人的交接，等于 A→B→A
  if (opts.chain.some((e) => e.from === target.key && e.to === opts.from.key)) {
    return { ok: false, reason: `交接成环：${target.name} 此前已把活交回 ${opts.from.name}` };
  }

  // 目标是执行者就必须人确认：它能改文件，不能由模型替用户决定
  const requiresConfirm = normalizeChatAgentRole(target.role) === 'executor';
  return { ok: true, target, requiresConfirm };
}

/**
 * 把链上的 key 换成显示名。
 *
 * 查不到就退回显示 key：参与者可能已被删掉，而审计记录不该因此变成空白 ——
 * 「查不到名字」和「没发生过这次交接」是两件事。
 */
export function namedChain(
  links: readonly HandoffLink[],
  agents: readonly HandoffAgent[],
): HandoffEdgeName[] {
  const nameOf = (key: string): string =>
    agents.find((a) => a.key === key)?.name ?? key;
  return links.map((l) => ({ fromName: nameOf(l.from), toName: nameOf(l.to) }));
}

/** 追加一条交接边（纯函数，返回新数组） */
export function extendChain(
  chain: readonly HandoffLink[],
  from: string,
  to: string,
): HandoffLink[] {
  return [...chain, { from, to }];
}

/** 本轮最后一条有效发言：跳过失败占位与空正文（交接 / TASK / VERDICT 共用同一口径） */
export function lastEffectiveMessage(messages: readonly ChatMessage[]): ChatMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m.failed && m.content.trim() !== '') return m;
  }
  return undefined;
}

/** 只要正文：标记解析的入参。与 `lastEffectiveMessage` 同一判据，不各判一套「有效」 */
export function lastStatementOf(messages: readonly ChatMessage[]): string {
  return lastEffectiveMessage(messages)?.content ?? '';
}

/**
 * 从一轮发言里识别交接提案。
 *
 * 返回 null = 没有交接；`{ ok:false }` = 写了标记但校验不过；`{ ok:true }` =
 * 合法提案。自动续跑与确认轮共用这一处解析 + 校验：两条路径若各有一套规则，
 * 「界面上确认了、自动走的是另一套」只是时间问题。
 */
export function detectHandoffFromMessages(
  messages: readonly ChatMessage[],
  speakers: readonly HandoffAgent[],
  chain: readonly HandoffLink[] = [],
): { ok: true; proposal: HandoffProposal } | { ok: false; reason: string } | null {
  const msg = lastEffectiveMessage(messages);
  if (!msg) return null;
  const handoff = parseHandoff(msg.content);
  if (!handoff) return null;
  const from = speakers.find((s) => s.key === msg.agentKey);
  if (!from) return null;
  const decision = validateHandoff({ handoff, from, agents: speakers, chain });
  if (!decision.ok) return { ok: false, reason: decision.reason };
  return {
    ok: true,
    proposal: {
      fromKey: from.key,
      fromName: from.name,
      targetKey: decision.target.key,
      targetName: decision.target.name,
      reason: handoff.reason,
      next: handoff.next,
      requiresConfirm: decision.requiresConfirm,
      // 已发生的链一起下发：用户要能看出这是第几次交接、有没有来回绕
      chain: namedChain(chain, speakers),
    },
  };
}

/** 交接提示词段：告诉模型可用的目标与格式；执行者之外的角色不给这个入口 */
export function handoffPromptBlock(candidates: readonly { name: string; role: string }[]): string {
  if (candidates.length === 0) return '';
  const list = candidates.map((c) => `${c.name}（${c.role}）`).join('、');
  return (
    '如果这件事该交给别人做，在最后单独一行写：\n' +
    'HANDOFF: 目标名 | 交接原因 | 下一步要求\n' +
    `可交接的对象：${list}。没有要交接的就不要写这一行。`
  );
}
