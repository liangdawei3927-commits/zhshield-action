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

export type ChatAgentRole = 'none' | 'executor' | 'reviewer' | 'advisor';

/**
 * 缺省角色：**仅讨论**。
 *
 * 角色只在流水线里生效（2026-12-08 用户决定），进群的人默认都只参加
 * 交流 / 辩论 / 反驳；要进流水线，得由用户显式给一个席位（执行者 / 审查者 /
 * 顾问）。默认给「执行者」会让往群里加任何一个 Agent 都自动进入流水线，
 * 与「加几个人都无所谓」相冲突。
 */
export const DEFAULT_CHAT_AGENT_ROLE: ChatAgentRole = 'none';

export interface ChatAgentRoleSpec {
  id: ChatAgentRole;
  label: string;
  /** 菜单里的一行小字：这个角色到底能做什么 */
  hint: string;
}

export const CHAT_AGENT_ROLE_SPECS: readonly ChatAgentRoleSpec[] = [
  {
    id: 'none',
    label: '仅讨论',
    hint: '只参加交流 / 辩论 / 反驳；不进流水线，不会在修复阶段发言',
  },
  {
    id: 'executor',
    label: '执行者',
    hint: '流水线里改文件、跑命令的那一个；权限跟随本轮档位',
  },
  {
    id: 'reviewer',
    label: '审查者',
    hint: '流水线里只读验收，不改文件；即使本轮选了写档也只读',
  },
  {
    id: 'advisor',
    label: '顾问',
    hint: '流水线里只出判断与建议，不动文件',
  },
];

/** 是否有流水线席位（仅讨论的成员不参与流水线） */
export function hasPipelineSeat(role: ChatAgentRole | string | undefined): boolean {
  return normalizeChatAgentRole(role) !== 'none';
}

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
  return CHAT_AGENT_ROLE_SPECS.find((s) => s.id === id)?.label ?? '仅讨论';
}

/**
 * 进群时的默认席位预设（2026-12-08 用户定稿：Claude 执行 / Codex 审查 / Cursor 顾问）。
 *
 * ## 席位只在流水线里生效
 *
 * 讨论三档（交流 / 辩论 / 反驳）三家**同权**：谁能发言都一样，都按用户选的
 * 档位下发权限，都给方案。席位要到流水线才起作用，见 `speakerPermission`
 * 与 `chat-core` 里「角色段只在 pipeline 注入」那一处。
 *
 * 所以「建群即分好角色」不会让讨论阶段出现不平等的三家 —— 它只是把
 * 「讨论出方案之后谁来干、谁来验、谁出判断」提前写死，免得进入流水线时
 * 才发现没人可派活。
 *
 * ## 三条取舍
 *
 * 1. **只给这三家席位。** 其他厂商默认「仅讨论」：加进群里不影响流水线，
 *    要让它参与修复必须由用户显式改角色。
 * 2. **不再按「群里有没有别人」推导。** 旧预设会在 Claude 遇到非 Claude 成员时
 *    自动给它审查者席位；现在席位是固定分工，推导会随人数变化而漂移。
 * 3. **只在首次进群时算。** 已经在群里的成员变了角色（用户手改过）不能被
 *    预设覆盖；`buildMember` / `syncProviders` 只对新增成员调用它。
 */
const SEAT_BY_PROVIDER: Readonly<Record<string, ChatAgentRole>> = {
  claude: 'executor',
  codex: 'reviewer',
  cursor: 'advisor',
};

export function defaultRoleForJoin(provider: string): ChatAgentRole {
  return SEAT_BY_PROVIDER[provider] ?? DEFAULT_CHAT_AGENT_ROLE;
}

/**
 * 某个发言人本轮实际拿到的权限。
 *
 * **角色只在流水线里生效**（2026-12-08）：讨论三档谁都能发言、权重一样，
 * 一律按用户选的档位下发 —— 把审查者压成只读只发生在流水线（验收步本来
 * 就不该动手）。传 `mode` 的调用方都是按轮次下发的调度层。
 *
 * - 流水线执行步：执行者跟随用户档位，其余一律 plan（只读）。
 * - 讨论档 / 未给模式：跟随用户档位。
 */
export function speakerPermission(
  role: ChatAgentRole | string | undefined,
  base: ChatPermission | undefined,
  mode?: string | undefined,
): ChatPermission {
  if (mode !== 'pipeline') return normalizeChatPermission(base);
  if (normalizeChatAgentRole(role) === 'executor') return normalizeChatPermission(base);
  return 'plan';
}

/**
 * 流水线里可参与的成员：有席位的（角色不是「仅讨论」）。
 *
 * 没有席位的 Agent 在流水线阶段**完全休眠**：不进调度、不消耗 token、
 * 也不能被交接 —— 它们只参加讨论。
 */
export function pipelineMembers<T extends { role?: ChatAgentRole | string }>(
  agents: readonly T[],
): T[] {
  return agents.filter((a) => hasPipelineSeat(a.role));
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
