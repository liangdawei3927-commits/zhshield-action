/**
 * 多 Agent 群聊 — 核心逻辑（纯函数，无 Electron / React / DB 依赖，可单测）。
 *
 * ## 从「单厂商多角色」改为「跨厂商多模型」
 *
 * 早期版本把参与者建模成「角色」（架构师/评审员/务实派），全部跑同一个 claude CLI，
 * 差异只来自提示词。那是**同一个模型换三个视角**，不是真正的多方讨论 ——
 * 分歧是演出来的，容易互相附和。
 *
 * 现在参与者是 { provider, model, persona }：Claude 和 Codex 各自是**真实不同的模型**，
 * 它们看到的东西不同、盲区不同，反驳才有信息量。
 *
 * persona 仍保留：真实跨厂商已带来差异，但「让 Claude 扮安全专家」在自己只装了
 * 一家时仍有价值。两者叠加而非二选一。
 *
 * ## 三条设计纪律
 *
 * 1. **默认并发**。跨厂商群聊的价值在于「同时看多家观点」，一轮耗时 = 最慢那家。
 *    严格串行（后者看到前者再反驳）更接近真人会议，但 N 家 = N 倍延迟，
 *    故作为可选项而非默认。
 * 2. **每个参与者独立会话**。共享会话会让各家上下文趋同，聊几轮就开始互相附和。
 * 3. **人类是群成员**。用户发言广播进所有参与者的上下文。
 */
import { canWriteFiles, permissionGrantText, type ChatPermission } from './chat-permission';

/** 一个群聊参与者：真实厂商 + 可选人格 */
export interface ChatAgent {
  key: string;
  name: string;
  /** 走哪个厂商的 CLI。'claude' | 'codex' | 'gemini' */
  provider: string;
  /** 厂商内的具体模型；留空交给该 CLI 决定（避免模型名过期写死） */
  model?: string | null;
  /** 一句话职责，界面直接显示 */
  duty: string;
  /** 人格提示词；空串表示只用人格中的默认风格 */
  systemPrompt: string;
  /** 该参与者的 claude/codex/gemini 会话 id；null 表示还没发过言 */
  sessionId: string | null;
}

/** 消息作者：人类或某个参与者 */
export interface ChatMessage {
  id: string;
  kind: 'user' | 'agent';
  /** agent 时是对应的 agent.key；user 时为 null */
  agentKey: string | null;
  /** 展示名（用户显示「你」） */
  name: string;
  content: string;
  /** 该条是否失败占位（空台词 ≠ 没说话） */
  failed: boolean;
  createdAt: number;
}

/**
 * 写权限的真源（四档类型、归一化、范围判据、提示词授权段）已拆到
 * `chat-permission.ts`：那份文件被渲染层下拉、五家 CLI 参数、主进程事后核对
 * 三处共用，放在 chat-core 里会让「界面显示的档位」和「实际判据」有机会漂移。
 *
 * 这里保留 re-export，让已有的 `from './chat-core'` 调用方不必逐个改路径。
 */
export {
  CHAT_PERMISSION_SPECS,
  DEFAULT_CHAT_PERMISSION,
  canWriteFiles,
  chatPermissionLabel,
  isPathAllowed,
  needsPermissionConfirm,
  normalizeChatPermission,
  pickChatDisclaimer,
  shouldRunSerial,
  type ChatPermission,
  type ChatPermissionSpec,
} from './chat-permission';

/**
 * 内置参与者：默认放入三家（Claude / Codex / Gemini）。
 *
 * 与早期版本的关键区别：这是三个**真实不同的模型**，不是同一模型演三个角色。
 * 提示词只做轻微引导（讨论纪律），真正的差异来自模型本身 ——
 * 过度设计人设会掩盖掉这个差异，反而退回「表演式分歧」。
 *
 * 不在此处按可用性过滤：装了但没登录只有调用时才知道，
 * 界面标注可用状态、由用户决定留谁。
 *
 * ## 为什么 OpenCode / Cursor 也在表里却不进默认群
 *
 * 这张表是**可选模板全集**（栏头「+」号从这里取），而「新群默认拉谁」
 * 由 `provider-catalog.ts` 的 DEFAULT_GROUP_PROVIDERS 决定（只拉 Claude + Codex）。
 * 两个问题不同：前者是「有哪些能选」，后者是「开局给谁」。
 */
export const BUILTIN_AGENTS: readonly ChatAgent[] = [
  {
    key: 'claude',
    name: 'Claude',
    provider: 'claude',
    model: null,
    duty: 'Anthropic 的模型，偏长链条推理与结构化拆解',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '如果别人的方案有问题，直接指出；如果你觉得谁说得对，说清是哪一点说服了你。' +
      '不要分点罗列，不要写「综上所述」。控制在 200 字以内。',
    sessionId: null,
  },
  {
    key: 'codex',
    name: 'Codex',
    provider: 'codex',
    model: null,
    duty: 'OpenAI 的模型，偏工程实现与代码细节',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '你关注实现细节与代码层面的可行性；看到别人方案里落不了地的部分就直接说。' +
      '不要分点罗列。控制在 200 字以内。',
    sessionId: null,
  },
  {
    key: 'gemini',
    name: 'Gemini',
    provider: 'gemini',
    model: null,
    duty: 'Google 的模型，偏多角度权衡与边界条件',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '你关注被忽略的边界条件与替代路线；如果你能想到别人都没提的做法，直接说。' +
      '不要分点罗列。控制在 200 字以内。',
    sessionId: null,
  },
  {
    key: 'opencode',
    name: 'OpenCode',
    provider: 'opencode',
    model: null,
    duty: '开源多模型 CLI，可在其内切换模型',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '你能实际读写本地代码，所以看到方案里落不了地的部分就直接说。' +
      '不要分点罗列。控制在 200 字以内。',
    sessionId: null,
  },
  {
    key: 'cursor',
    name: 'Cursor',
    provider: 'cursor',
    model: null,
    duty: 'Cursor Agent，偏仓库内的实际改动',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '你熟悉这个仓库的结构，别人提到某处代码时可以直接指出它在哪、以及改动会波及什么。' +
      '不要分点罗列。控制在 200 字以内。',
    sessionId: null,
  },
  {
    key: 'workbuddy',
    name: 'WorkBuddy',
    provider: 'workbuddy',
    model: null,
    duty: '腾讯 CodeBuddy，偏国内研发流程与工程落地',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '你熟悉国内研发环境与工程落地约束，看到方案在真实团队里推不动的地方就直接说。' +
      '不要分点罗列。控制在 200 字以内。',
    sessionId: null,
  },
] as const;

/**
 * 本轮该谁发言。
 *
 * `mention` 是用户在输入框里 @ 的角色 key 列表：
 * - 有 @ → 只让被 @ 的说话（用户想听特定意见，不该让全场复读）
 * - 无 @ → 按顺序所有人都说（默认的「大家一起聊」）
 *
 * 过滤掉不存在的 key：角色可能刚被删除，而输入框里的 @ 还在。
 * 若 @ 的 key 全都无效，退化为「全员发言」而不是「没人说话」——
 * 后者会让用户点了发送却什么都没发生。
 */
export function pickSpeakers(
  agents: readonly ChatAgent[],
  mention: readonly string[],
): ChatAgent[] {
  if (agents.length === 0) return [];
  if (mention.length === 0) return [...agents];

  const wanted = new Set(mention);
  const picked = agents.filter((a) => wanted.has(a.key));
  return picked.length > 0 ? picked : [...agents];
}

/**
 * 构造某个参与者本轮看到的提示词。
 *
 * ## 并发模式下的关键取舍
 *
 * 默认并发：本轮各家同时回答，互相**看不到**本轮内容。所以 `roundSoFar` 通常为空。
 * 若切到串行模式，`roundSoFar` 会带上本轮已发言者 —— 同一个函数适配两种模式，
 * 不另开分支，避免两种模式的提示词口径漂移。
 *
 * ## 续聊与首次的区别
 *
 * 首次发言时给出完整群聊历史；续聊时只带本轮新增 ——
 * 因为该参与者自己的 CLI 会话已持有它看过的一切，重复塞既费 token
 * 又会让模型以为被重复提问而敷衍。
 */
export function buildChatPrompt(opts: {
  agent: ChatAgent;
  /** 会话全部消息（按时间序） */
  history: readonly ChatMessage[];
  /** 本轮已发过言的其他人（并发模式下为空；串行模式下是接话依据） */
  roundSoFar: readonly ChatMessage[];
  /** 用户本轮的原话 */
  userInput: string;
  /** 是否是该参与者的第一次发言 */
  firstTime: boolean;
  /** 群里其他人的名字（让模型知道自己不是在独白） */
  peers?: readonly string[];
  /** 权限档位；缺省按 discuss 处理，保证旧调用方行为不变 */
  permission?: ChatPermission;
}): string {
  const { agent, history, roundSoFar, userInput, firstTime, peers } = opts;

  // 只讨论档返回空串：CLI 侧的 plan / read-only 已是硬约束，
  // 保持默认提示词逐字不变。三档写档由 chat-permission.ts 统一生成，
  // 与事后核对的 isPathAllowed 共用同一份范围定义。
  const grant = permissionGrantText(opts.permission);

  const incoming =
    roundSoFar.length > 0
      ? roundSoFar
          .map((m) =>
            m.kind === 'user' ? `【你（人类）】${m.content}` : `【${m.name}】${m.content}`,
          )
          .join('\n\n')
      : '';

  const roleBlock = agent.systemPrompt.trim() ? `${agent.systemPrompt}\n\n` : '';

  const peerHint = peers && peers.length > 0 ? `（群里还有：${peers.join('、')}）\n\n` : '';

  if (!firstTime) {
    const parts = [roleBlock];
    if (incoming) parts.push(`本轮其他人的发言：\n\n${incoming}\n\n`);
    parts.push(
      incoming
        ? `请针对以上发言继续讨论。你可以同意、反驳、补充，或提出新问题。` +
            `如果你改变了之前的判断，说清是被什么说服的。`
        : `${peerHint}你（人类）刚说：「${userInput}」\n\n请回应。`,
    );
    parts.push(grant);
    return parts.join('');
  }

  // 首次发言：给出会话背景，让它知道自己加入的是什么讨论
  const prior = history
    .filter((m) => !m.failed)
    .map((m) => (m.kind === 'user' ? `【你（人类）】${m.content}` : `【${m.name}】${m.content}`))
    .join('\n\n');

  const parts = [roleBlock];
  if (prior) parts.push(`群聊此前的记录：\n\n${prior}\n\n`);
  if (incoming) parts.push(`本轮其他人的发言：\n\n${incoming}\n\n`);
  parts.push(
    `${peerHint}你（人类）说：「${userInput}」\n\n` +
      (canWriteFiles(opts.permission)
        ? `你刚加入这个群聊。请发表意见；涉及落地时按末尾的执行授权直接修改文件。`
        : `你刚加入这个群聊。请发表意见 —— 像同事在群里说话那样，` +
          `可以提问、可以反驳上面的人、可以说你不确定。不要写文档，不要分点罗列。`),
  );
  parts.push(grant);
  return parts.join('');
}

/**
 * 从首条用户发言生成会话标题。
 *
 * 取前 24 个字符并压掉换行：列表里要能一眼认出是哪次讨论。
 * 太短（如「你好」）时给一个默认标题，而不是留一个无信息量的名字。
 */
export function deriveTitle(firstUserMessage: string): string {
  const flat = firstUserMessage.replace(/\s+/g, ' ').trim();
  if (flat === '') return '新群聊';
  const clipped = flat.length > 24 ? `${flat.slice(0, 24)}…` : flat;
  return clipped.length < 2 ? '新群聊' : clipped;
}

/**
 * 解析输入框里的 @ 提及。
 *
 * 支持 `@名字` 与 `@key` 两种写法：用户看得见的是名字，但内部键是 key。
 * 返回命中的 agent.key 列表（去重），未命中的忽略。
 *
 * **最长优先消费**：若同时存在「架构」与「架构师」两个角色，
 * `@架构师` 必须只命中后者。光把候选按长度排序不够 —— `@架构师` 里
 * 确实"包含"了 `@架构` 这个子串，两个都会命中。
 * 所以命中一个就把那段文本从待匹配内容里**抹掉**，再匹配下一个。
 */
export function parseMentions(text: string, agents: readonly ChatAgent[]): string[] {
  const hits = new Set<string>();
  let remaining = text;

  const candidates = agents
    .flatMap((a) => [
      { key: a.key, token: a.name },
      { key: a.key, token: a.key },
    ])
    .filter((c) => c.token.length > 0)
    .sort((a, b) => b.token.length - a.token.length);

  for (const c of candidates) {
    const tag = `@${c.token}`;
    if (!remaining.includes(tag)) continue;
    hits.add(c.key);
    // 用等长空白替换而非删除：保持其余文本的相对位置不变，
    // 避免删除后把两侧文字拼成新的意外匹配
    remaining = remaining.split(tag).join(' '.repeat(tag.length));
  }

  return [...hits];
}

/** 生成自定义参与者的 key（内置的用厂商名，自定义统一前缀便于区分） */
export function makeCustomAgentKey(existing: readonly { key: string }[]): string {
  const used = new Set(existing.map((a) => a.key));
  for (let i = 1; i < 1000; i++) {
    const key = `custom_${i}`;
    if (!used.has(key)) return key;
  }
  return `custom_${Date.now()}`;
}

/**
 * 同一厂商能否在群里出现多次。
 *
 * 允许：装了 Claude 但没装 Codex 时，用户仍可以用「Claude 扮两个不同人格」
 * 做多视角讨论（降级模式）。但两者价值不同 —— 跨厂商是真差异，
 * 同厂商多开只是提示词差异，界面应提示这一点。
 */
export function providerUsage(agents: readonly ChatAgent[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const a of agents) counts[a.provider] = (counts[a.provider] ?? 0) + 1;
  return counts;
}

/** 该群是否真的跨了厂商（至少两家不同 provider） */
export function isCrossProvider(agents: readonly ChatAgent[]): boolean {
  return new Set(agents.map((a) => a.provider)).size > 1;
}
