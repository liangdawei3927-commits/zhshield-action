/**
 * 「把某家厂商加进群」的纯逻辑（无 React / 无 IPC，可单测）。
 *
 * ## 为什么要单独成模块
 *
 * 这个动作在界面上有三处入口：一级侧边栏点厂商、栏头「+」号（在「管理Agent」前）、
 * 新群默认成员。三处若各写一遍「先找模板、再生成 key、再补默认值」，
 * 口径必然漂移 —— 典型症状是同一个厂商从侧边栏加进来叫「Codex」，
 * 从「+」号加进来叫「codex」，@ 提及因此一半失效。
 *
 * ## 群成员与会话成员是两个对象
 *
 * 加成员要写两处：组的配置（影响这个群今后的会话）与当前会话（立刻生效）。
 * 这是一个动作的两面，不该让调用方各写一次 —— 漏写组配置的话，
 * 用户下次进这个群时会发现刚加的厂商没了，而完全看不出原因。
 */
import { BUILTIN_AGENTS, makeCustomAgentKey, type ChatAgent } from './chat-core';
import { defaultRoleForJoin } from './chat-role';
import type { GroupMember } from './chat-contract';

/** 某一家的默认配置（职责 + 人格提示词），取自内置模板 */
export function templateForProvider(provider: string): ChatAgent | null {
  return BUILTIN_AGENTS.find((a) => a.provider === provider) ?? null;
}

/**
 * 生成组内成员的 key。
 *
 * 内置厂商直接用厂商名（claude / codex / …），这样「一个群每家只拉一次」
 * 是天然成立的，@提及也短。要同厂商多开（Claude 扮两个人格）时走 custom_<n>，
 * 与 `makeCustomAgentKey` 同口径。
 */
export function memberKeyForProvider(
  provider: string,
  existing: readonly { key: string }[],
): string {
  const used = new Set(existing.map((m) => m.key));
  if (!used.has(provider)) return provider;
  // 同厂商重复拉进来：退化为 custom_<n>，而不是覆盖已有那位成员
  return makeCustomAgentKey(existing);
}

/**
 * 由厂商 id 造出一个组成员。
 *
 * 没有内置模板的厂商（用户手填的名字）也要能加：name 回落为 provider 本身，
 * 职责与提示词留空 —— 空提示词是合法状态（只靠该 CLI 的默认风格），
 * 编一段出来反而会盖掉模型本来的差异。
 *
 * 角色由 `defaultRoleForJoin` 预设（Claude 在多人群里默认审查者），
 * 模板本身不带角色 —— 同一个厂商在单人群与多人群里该拿的角色不同。
 */
export function buildMember(
  provider: string,
  existing: readonly { key: string; provider?: string }[],
): GroupMember {
  const tpl = templateForProvider(provider);
  return {
    key: memberKeyForProvider(provider, existing),
    name: tpl?.name ?? provider,
    provider,
    model: tpl?.model ?? null,
    duty: tpl?.duty ?? '',
    systemPrompt: tpl?.systemPrompt ?? '',
    // 已有成员缺 provider 时退回 key（两者对内置厂商是同一个值）
    role: defaultRoleForJoin(provider, existing.map((m) => m.provider ?? m.key)),
  };
}

/** 组成员 → 会话内参与者（写进当前会话时用） */
export function memberToAgent(member: GroupMember): ChatAgent {
  return {
    key: member.key,
    name: member.name,
    provider: member.provider,
    model: member.model,
    duty: member.duty,
    systemPrompt: member.systemPrompt,
    role: member.role ?? 'executor',
    // 新加入当前会话的人还没发过言：不带任何别的会话的钥匙
    sessionId: null,
  };
}

/** 该议题/群是否已经包含这家厂商（用于侧边栏判断格子状态与去重提示） */
export function hasProvider(members: readonly { provider: string }[], provider: string): boolean {
  return members.some((m) => m.provider === provider);
}

/**
 * 还没进群的内置厂商：面板「一键补齐」区的数据源。
 *
 * 栏头那颗裸「+」（自动挑一家没加的厂商）删掉后，这条能力搬进管理面板，
 * 改成列出所有还没加入的官方厂商让用户**点名**加 —— 自动挑一家用户控制不了，
 * 点名加才能决定「这一家我要不要」。
 */
export function unusedBuiltinProviders(
  members: readonly { provider: string }[],
): readonly { provider: string; label: string }[] {
  return BUILTIN_AGENTS.filter((a) => !hasProvider(members, a.provider)).map((a) => ({
    provider: a.provider,
    label: a.name,
  }));
}

/**
 * 当前会话里可发言的参与者是否覆盖了群成员。
 *
 * 用来在界面上提示「群里有 N 家，本会话只有 M 家」——
 * 会话是建它那一刻的快照，之后往群里加的厂商不会自动进去。
 * 不提示的话，用户会以为新加的厂商坏了。
 */
export function missingFromTopic(
  groupMembers: readonly GroupMember[],
  topicAgents: readonly ChatAgent[],
): GroupMember[] {
  const present = new Set(topicAgents.map((a) => a.provider));
  return groupMembers.filter((m) => !present.has(m.provider));
}
