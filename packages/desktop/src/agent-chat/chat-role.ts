/**
 * 参与者角色与「角色 → 权限」的唯一推导入口（2026-11-30）。
 *
 * ## 为什么角色要独立于 duty
 *
 * duty 是给用户和模型看的一句话介绍，用户随时可改；拿它做调度匹配，
 * 改一个字分工就失效。角色是枚举，调度与权限都按它走，可单测、可回归。
 *
 * ## 为什么审查者 / 顾问强制只读
 *
 * 整轮权限过去是「一个档位套所有人」：用户选手动 / 自动后，同轮的审查者
 * 也拿到写权限，于是「干活的」和「检查的」变成同一个角色。角色分工要成立，
 * 权限必须按发言人下发 —— 审查者即使在本轮写档里也只读。
 *
 * ## 为什么提示词只给审查者 / 顾问加一段
 *
 * 执行者的行为与过去完全一致（提示词逐字不变），避免这次改动把存量讨论的
 * 表现悄悄换掉；审查者 / 顾问则需要明确的「不要动手」说明，否则它们拿到
 * 只读权限后仍会在正文里假装改了文件。
 */
import { normalizeChatPermission, type ChatPermission } from './chat-permission';

export type ChatAgentRole = 'executor' | 'reviewer' | 'advisor';

/** 缺省角色：与迁移前的「本轮统一权限」行为一致 */
export const DEFAULT_CHAT_AGENT_ROLE: ChatAgentRole = 'executor';

export interface ChatAgentRoleSpec {
  id: ChatAgentRole;
  label: string;
  /** 菜单里的一行小字：这个角色到底能做什么 */
  hint: string;
}

export const CHAT_AGENT_ROLE_SPECS: readonly ChatAgentRoleSpec[] = [
  {
    id: 'executor',
    label: '执行者',
    hint: '可改文件、跑命令；权限跟随本轮档位（默认角色）',
  },
  {
    id: 'reviewer',
    label: '审查者',
    hint: '只读验收，不改文件；即使本轮选了写档也只读',
  },
  {
    id: 'advisor',
    label: '顾问',
    hint: '只出判断与建议，不动文件',
  },
];

const VALID = new Set<string>(CHAT_AGENT_ROLE_SPECS.map((s) => s.id));

/** 唯一归一化入口：脏值、缺值一律落到最保守的默认角色 */
export function normalizeChatAgentRole(value: unknown): ChatAgentRole {
  return typeof value === 'string' && VALID.has(value)
    ? (value as ChatAgentRole)
    : DEFAULT_CHAT_AGENT_ROLE;
}

/**
 * 同一场讨论内禁止改角色（需求稿 1.3 / 验收用例 10）。
 *
 * 理由不是「技术上做不到」，而是**读史会失真**：前面几轮以审查者身份发言、
 * 后面突然变成执行者，用户回看时无法分辨「刚才那句只读结论」还算不算数。
 * 换分工去新开话题 —— 那本来就是另一件事。
 *
 * 没有发言时允许改：新建参与者、还没开聊时选错角色是常态。
 */
export function roleChangeRejection(
  existingRole: string | null | undefined,
  nextRole: string,
  hasMessages: boolean,
): string | null {
  if (!hasMessages || existingRole === null || existingRole === undefined) return null;
  if (normalizeChatAgentRole(existingRole) === normalizeChatAgentRole(nextRole)) return null;
  return '同一场讨论内不能更改角色；如需换分工，请新开话题再改。';
}

export function chatAgentRoleLabel(value: ChatAgentRole | string | undefined): string {
  const id = normalizeChatAgentRole(value);
  return CHAT_AGENT_ROLE_SPECS.find((s) => s.id === id)?.label ?? '执行者';
}

/**
 * 进群时的默认角色预设（2026-12-05）。
 *
 * ## 为什么要有预设
 *
 * 不给预设时所有人都是「执行者」。用户按「Codex 开发迭代、Claude 测试验收」
 * 的工作方式建一个 Claude + Codex 的群直接切流水线，两人都能写、没有一个只读
 * 审查者 —— 流水线退化成「两个能改文件的人轮流干」，「验收」这层分工根本不存在，
 * 而界面上看不出任何异常。
 *
 * ## 三条取舍
 *
 * 1. **只让 Claude 当审查者。** 它在本项目的协作分工里就是验收方，这是唯一
 *    有实证依据的默认；其他厂商一律执行者，「让谁验收」不该由系统替用户猜。
 * 2. **群里只有它一个时仍是执行者。** 单 Agent 群的常见用法是切「执行档」让
 *    它直接干完；此时若把它设成只读审查者，执行档会挑到一个写不了文件的人，
 *    整轮空转。审查者的意义来自「另有别人在写」。
 * 3. **只在首次进群时算。** 已经在群里的成员变了角色（用户手改过）不能被
 *    预设覆盖；`buildMember` / `syncProviders` 只对新增成员调用它。
 *
 * @param provider 厂商 id
 * @param others   群里**其余**成员（不含这一位）的 provider 列表
 */
export function defaultRoleForJoin(
  provider: string,
  others: readonly string[],
): ChatAgentRole {
  if (provider === 'claude' && others.some((p) => p !== 'claude')) return 'reviewer';
  return DEFAULT_CHAT_AGENT_ROLE;
}

/**
 * 某个发言人本轮实际拿到的权限。
 *
 * - 执行者：跟随用户在界面上选的档位（保持存量行为）。
 * - 审查者 / 顾问：一律 plan（只读）。这是角色分工的硬边界，不能被
 *   「本轮统一授权」顺带放开。
 */
export function speakerPermission(
  role: ChatAgentRole | string | undefined,
  base: ChatPermission | undefined,
): ChatPermission {
  if (normalizeChatAgentRole(role) === 'executor') return normalizeChatPermission(base);
  return 'plan';
}

/**
 * 角色对应的提示词段；执行者返回空串（保持存量提示词逐字不变）。
 */
export function rolePromptBlock(role: ChatAgentRole | string | undefined): string {
  const id = normalizeChatAgentRole(role);
  if (id === 'reviewer') {
    return '你在本次工作中是**审查者**：只读验收，不改任何文件、不运行会写盘的命令。' +
      '结论固定为「通过 / 不通过 + 理由 + 需要谁改什么」；发现问题只说怎么改，不要自己动手。';
  }
  if (id === 'advisor') {
    return '你在本次工作中是**顾问**：只给判断、依据与建议，不修改任何文件、不执行改盘操作。' +
      '建议要能落到具体的人与下一步动作。';
  }
  return '';
}
