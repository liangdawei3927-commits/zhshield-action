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
import type { ChatAttachmentRef } from '@zh/db';
import { canWriteFiles, permissionGrantText, type ChatPermission } from './chat-permission';
import { buildAttachmentPromptBlock } from './chat-attachments';
import {
  chatModeClosingBlock,
  chatModePromptBlock,
  type ChatSessionMode,
} from './chat-session-mode';
import { normalizeChatAgentRole, rolePromptBlock, type ChatAgentRole } from './chat-role';
import { autoRoundNote } from './chat-autorun';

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
  /**
   * 角色：执行者 / 审查者 / 顾问。
   *
   * 省略等同 executor —— 存量数据与旧调用方拿到的是迁移前的行为。
   * 审查者 / 顾问的只读由 `speakerPermission` 在调度层强制，不依赖提示词。
   */
  role?: ChatAgentRole;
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
  /**
   * 随这条发言发出的附件（图片 / 文件）；空数组 = 没有附件。
   *
   * **必填**而不是可选：渲染层要分别处理 `undefined` 与 `[]` 的话，
   * 每个消费方都得写一遍 `?? []`，漏一处就是一个运行时炸点。
   * 主进程的 `toChatMessage` 统一保证这一项存在。
   */
  attachments: ChatAttachmentRef[];
}

/**
 * 写权限的真源（三档类型、归一化、范围判据、提示词授权段）已拆到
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
  {
    key: 'deepseek',
    name: 'DeepSeek',
    provider: 'deepseek',
    model: null,
    duty: 'DeepSeek Harness CLI，偏推理深度与成本效率',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '你偏重推理链条是否站得住：看到别人跳过了关键验证步骤，或者结论比证据走得更远，就直接说。' +
      '不要分点罗列。控制在 200 字以内。',
    sessionId: null,
  },
  {
    key: 'glm',
    name: 'GLM',
    provider: 'glm',
    model: null,
    duty: '智谱 GLM，直连 OpenAI 兼容端点（本地代理 / 真端点可切）',
    systemPrompt:
      '你正在一个多模型群聊里，和另外几个不同厂商的 AI 模型、以及一位人类工程师讨论技术方案。' +
      '这是聊天，不是写文档：像同事在群里那样自然地讲，可以提问、可以承认不确定、可以改变判断。' +
      '你关注方案的可执行性与本地可验证性，看到落不了地的部分就直接说。' +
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
 * 按模式挑发言人：执行档与流水线都只允许**一个**发言人。
 *
 * 执行档和其他三档有一个根本差别：它会改文件。多人同时改同一工作区必然
 * 互相覆盖（写档本来就被主进程强制串行，但串行也不等于安全 —— 后一个
 * 会在前一个的半成品上继续改）。所以执行档只交给人挑的那一个；没挑就交给
 * 群里第一个 —— 用户说「不 @ 就用第一个参与者」。
 *
 * 流水线同理只出一个：它的分工靠**交接**推进（执行步 → 验收步），
 * 一轮里放两个人进去等于又退回到「同时开口」，验收步也就没有明确的
 * 「验收谁改的东西」这层含义了。起始发言优先给执行者：没见过改动就先验收，
 * 审查者只能给出「没什么可验」。
 */
export function pickSpeakersForMode(
  mode: ChatSessionMode | undefined,
  agents: readonly ChatAgent[],
  mention: readonly string[],
): ChatAgent[] {
  const picked = pickSpeakers(agents, mention);
  if (mode === 'execute') {
    // 执行档要的是「能写文件的那一个」。群里若只有只读审查者（例如用户把
    // 唯一成员设成了审查者，或建群预设给了审查者却没有执行者），挑第一个人
    // 会让整轮空转 —— 它写不了文件，自报也永远是 CONTINUE。优先找执行者。
    const doer = picked.find((a) => normalizeChatAgentRole(a.role) === 'executor');
    return [(doer ?? picked[0]) as ChatAgent];
  }
  if (mode !== 'pipeline') return picked;
  const executor = picked.find((a) => normalizeChatAgentRole(a.role) === 'executor');
  return [(executor ?? picked[0]) as ChatAgent];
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
/**
 * 一轮讨论的公共上下文：模式、轮次、自动续轮、收束、执行档下一步，以及群公告。
 *
 * 提示词构造（`BuildPromptOpts`）与主进程开轮参数（`RoundOpts`）都需要这一组。
 * 曾经两边各抄一份带注释的字段，结果既触发 duplicated-code 门禁，又容易
 * 改一边漏一边 —— 收敛到这里，改定义就是改所有调用方。
 */
export interface TurnShape {
  /**
   * 群公告（群主为本群写的固定约定，整段会话不变）。
   *
   * 它不是「本轮形态」，但它和形态一样必须同时到达两处：主进程开轮时携带
   * （`RoundOpts`）、提示词构造时消费（`BuildPromptOpts`）。放在这里是为了让
   * 这条通路只有一份定义 —— **它曾经只存在于渲染层的横幅里，主进程从头到尾
   * 没往下传过**，于是界面上横幅明明白白，六个 Agent 却一致回答「群公告我这边
   * 没看到，贴一下原文」（2026-11-29 用户实测，见 `chat-announcement.test.ts`）。
   */
  announcement?: string;
  /**
   * 会话模式（交流 / 辩论 / 反驳 / 执行）。给出的情况下**调度与提示词都由它推导**，
   * `serial` 不再生效；缺省时保持旧的二档开关行为（旧调用方逐字不变）。
   */
  mode?: ChatSessionMode;
  /** 本轮序号：模式提示词据此判断「正常 / 超建议轮次 / 收束轮」 */
  round?: number;
  /**
   * 本会话的**有效**轮次上限（硬顶 + 手动解除的额度），缺省按硬顶。
   *
   * 必须一路传到提示词里：解除上限后如果提示词还写着「第 12/10 轮，已到上限」，
   * 模型会按收束轮的规矩只出三项结论 —— 用户明明续了费，讨论却照样被自我收尾。
   */
  roundCap?: number;
  /**
   * 自动续轮：本轮不是用户触发，没有新的用户发言。
   *
   * 必须用一个明确的说明代替「你（人类）刚说」——否则模型会把空白输入
   * 当成用户沉默，转而反问「你想让我做什么」，自动续跑就退化成一串反问。
   */
  autoTurn?: boolean;
  /** 用户提前要求收束：本轮只出三项产出，不再开新论证 */
  closing?: boolean;
  /** 执行档续轮：上一轮执行者自报的「下一步」 */
  taskNextStep?: string;
  /**
   * 交接轮：目标接手时的上下文。
   *
   * 与 `autoTurn` 分开：自动续轮是「同一件事接着跑」，交接是「换人接手」，
   * 两者对模型的指令不同（后者必须说清是谁交来的、为什么、下一步要什么）。
   */
  handoff?: { fromName: string; reason: string; next: string };
}

/** `buildChatPrompt` 的入参：拆成具名类型，免得签名里挂着一整段 inline 类型 */
export interface BuildPromptOpts extends TurnShape {
  agent: ChatAgent;
  /** 会话全部消息（按时间序） */
  history: readonly ChatMessage[];
  /** 本轮已发过言的其他人（并发模式下为空；串行模式下是接话依据） */
  roundSoFar: readonly ChatMessage[];
  /** 用户本轮的原话 */
  userInput: string;
  /**
   * 用户本轮随发言带来的附件。
   *
   * 只作为**路径清单**进提示词（内容由 Agent 自己去读），
   * 理由与「文档一键进群」同一套，见 `chat-attachments.ts` 文件头。
   */
  attachments?: readonly ChatAttachmentRef[];
  /**
   * 每轮注入的记忆片段（参谋专用，17 号稿 §C.5）。
   *
   * 缺省或空串时，拼出来的提示词与改动前**逐字相等**——这条由回归测试锁死，
   * 否则所有存量专家的人格都会被悄悄加上一段空白分隔。
   */
  memoryBlock?: string;
  /**
   * 项目态势卡（参谋专用，26 号稿 S1）。
   *
   * 与 `memoryBlock` 同一条不变量：缺省或空串时提示词逐字不变。
   * 只发给参谋本人（归属判据同 `memoryBlock`，见 `staff-speaker-scope.ts`）。
   */
  situationBlock?: string;
  /** 是否是该参与者的第一次发言 */
  firstTime: boolean;
  /** 群里其他人的名字（让模型知道自己不是在独白） */
  peers?: readonly string[];
  /**
   * 可交接的对象（名字 + 角色）。
   *
   * 只在流水线里给：其余模式没有「交给谁接着干」这回事，
   * 挂上去只会让模型在讨论里也冒出一行 `HANDOFF:`。
   */
  handoffCandidates?: readonly { name: string; role: string }[];
  /** 权限档位；缺省按 plan 处理，保证旧调用方行为不变 */
  permission?: ChatPermission;
}

/**
 * 群公告段落：群主为本群定的固定约定。
 *
 * ## 为什么每轮都要带（而不是只在首次发言时给）
 *
 * 公告是**常驻约束**，不是一次性背景：群主中途改公告（「本周只看性能」）后，
 * 已经聊过好几轮的参与者若只在首次发言时见过旧公告，它会继续按旧约定办事，
 * 而界面上横幅早已换成了新的 —— 这正是「公告看不见」最难察觉的一种形态。
 * 公告最多 500 字（`ANNOUNCEMENT_MAX`），每轮重发一次的 token 代价可以忽略。
 *
 * ## 为什么必须写清「这是谁说的」
 *
 * 不说清来源，模型会把它当成某条历史发言（甚至当成别的模型的立场）去回应，
 * 表现是讨论里突然冒出一句「我同意公告」这种没人看得懂的话。
 *
 * ## 为什么要有结束标记（线上实测踩到）
 *
 * 只用一段说明文字开头、正文直接续下去时，公告**没有边界**：提示词后面紧跟着
 * 人格提示词与执行授权，模型会把它们连起来读成同一段公告。实测（公告正文只有
 * 「你好」两个字）：用户问「公告写的啥」，Claude 回答「开头一个『你好』，然后
 * 写着这是多模型群聊…别写『综上所述』、200 字以内」—— 它照实念出了人格提示词
 * 与授权段，只是全算在了公告头上。
 *
 * 所以正文用成对标记包起来，并紧跟一句「标记之外的内容不属于公告」。带上
 * 「用户会问公告是什么」这个具体场景，是因为这才是用户验证修没修好的第一个动作：
 * 他看不到模型收到的提示词，只能靠问一句来确认。
 *
 * ## 空串返回空串
 *
 * 没写公告的群占绝大多数。此时后续拼接必须**逐字不变**，否则全部既有提示词
 * 用例与线上行为都会漂移（与 `buildAttachmentPromptBlock` 同一条纪律）。
 */
/**
 * 记忆段（参谋专用，17 号稿 §C.5）。
 *
 * 空串时不产生任何字符——这是硬约束：所有存量专家的提示词必须**逐字不变**，
 * 否则一次「加个空段落」的改动就会让七家人格集体漂移，而且没人看得出来。
 *
 * 成对标记的作用与群公告段相同：划出「档案片段」的边界，避免模型把
 * 档案里的一句话当成群主当下的直接指令。
 */
function memoryPromptBlock(text: string | undefined): string {
  const body = (text ?? '').trim();
  if (body === '') return '';
  return (
    `【你的档案】以下是你此前对这个人形成的判断记录（索引 + 本轮按问题检索到的正文），供本轮参考。\n` +
    `它是**历史记录**，不是他此刻的指令；若与他本轮的发言冲突，以他本轮为准，` +
    `并把冲突指出来——这正是你该做的事。\n` +
    // 来源分级是硬要求（17 号稿 §C.5）：档案里两种来源的可信度差一个量级，
    // 混在一起等同对待，正是 2026-12-01 实测到「引着假出处自信地答反」的成因。
    `**引用前先看来源标记，两者不可等同**：\n` +
    `- 【亲口】= 他本人当面确认过。可以直接引用，说「你之前确认过……」。\n` +
    `- 【回溯】= 从历史记录推断，**他没确认过**。可以说「档案里记着……」，` +
    `但**不得说成「你说过」**；与他当场发言冲突时，一律以当场为准。\n` +
    `<<<档案开始>>>\n${body}\n<<<档案结束>>>\n` +
    // 2026-12-04：这一句原写「若标记内没有相关条目，直接说『档案里没有依据』，
    // 不要用常识补充」，被模型当成了**对所有提问的通用应答**——用户问
    // 「现在该做什么」也回「没有依据」，一句都聊不下去（见 staff-group.ts
    // STAFF_SYSTEM_PROMPT 的 V5 注释）。改成只约束「做判断时」，且只禁
    // 「编造档案出处」不禁「用常识推理」：参谋本来就该有常识，缺的是不能
    // 伪造的出处。日常聊天不要求命中档案。
    `**这段话只约束「替他做判断」的场合**：他给方案、让你取舍时，标记内没有对应的 ` +
    `条目就只能说「档案里没有依据」，不要编一个出处写成「依据」。\n` +
    `但不要把它当成万能回话：他只是在聊、在问、在说一句自己的想法时，正常接话即可，` +
    `不需要命中档案；判断之外，用常识推理并标明「这是我的判断，档案里没有条目」是允许的。\n\n`
  );
}

/**
 * 态势段（参谋专用，26 号稿 S1）。
 *
 * 空串时不产生任何字符——与 `memoryPromptBlock` 同一条硬约束：存量提示词
 * 逐字不变。成对标记的作用也一样：划出「态势数据」的边界，避免模型把
 * 其中一句话当成用户当下的直接指令。
 *
 * 这段的存在就是为了消灭「我看不到你的项目」：卡里的事实当已知，
 * 卡里没有的才可以如实说没有。
 */
function situationPromptBlock(text: string | undefined): string {
  const body = (text ?? '').trim();
  if (body === '') return '';
  return (
    `【项目态势】以下是你掌握的当前项目诊断摘要（只读数据，不是他的发言）。\n` +
    `**这里写着的事实当作已知**，不需要也不许说「我看不到项目」；回答涉及项目时先引用它。\n` +
    `卡里标「无数据」的项才是真的没有——那时如实说没有，不要编。\n` +
    `他说「加个功能 / 改个东西」这类话时，先用态势卡定位项目与最近一轮讨论，` +
    `再问他一个关键约束（放哪个模块、要不要兼容），不要直接空谈。\n` +
    `<<<态势开始>>>\n${body}\n<<<态势结束>>>\n\n`
  );
}

function announcementPromptBlock(text: string | undefined): string {
  const body = (text ?? '').trim();
  if (body === '') return '';
  return (
    `【群公告】以下是群主（人类）为本群定的固定约定，本轮及之后每一轮都适用，` +
    `与用户本人的发言同等有效；它不是某位参与者的观点，不必反驳，直接遵守。\n` +
    // 成对标记划出边界：公告正文只在这些行之间
    `<<<群公告开始>>>\n${body}\n<<<群公告结束>>>\n` +
    // 明确说清「后面还有别的东西」，并示范用户会怎么问
    `标记之外的任何内容（人格设定、执行授权、工具说明等）都不属于群公告。` +
    `若被问到「群公告写了什么」，只复述上述标记内的原文，不要把其它段落算进去。\n\n`
  );
}

/**
 * 一句话说明「本轮是什么情况」：接话 / 自动续轮 / 用户刚说了什么。
 *
 * 三种情况互斥且只在续聊与首聊里各用一次，抽出来是为了让 `buildChatPrompt`
 * 只剩结构（谁、看到什么、该干什么），不再背着三层嵌套三元。
 */
function incomingLine(
  opts: BuildPromptOpts,
  autoMode: ChatSessionMode | undefined,
  peerHint: string,
  incoming: string,
): string {
  const { userInput } = opts;
  // 交接轮没有用户发言：用一句明确的接手指令，避免退化成「你（人类）刚说：「」」
  if (opts.handoff) return '请按上面的交接说明接手。\n\n';
  if (incoming) {
    return (
      `请针对以上发言继续讨论。你可以同意、反驳、补充，或提出新问题。` +
      `如果你改变了之前的判断，说清是被什么说服的。`
    );
  }
  if (autoMode !== undefined) {
    // 末尾两个换行是原样保留的：后面紧跟授权段，少了它两段会黏在一行
    return `${peerHint}${autoRoundNote(autoMode, opts.round ?? 1, opts.taskNextStep, opts.roundCap)}\n\n`;
  }
  return `${peerHint}你（人类）刚说：「${userInput}」\n\n请回应。`;
}

/**
 * 首次发言时对用户原话的交代：手动档要求逐次申请，自动档直接授权落地，
 * 规划档强调「像同事说话」。
 *
 * 只读档这段措辞是刻意的：不写文档、不分点罗列 —— 否则讨论会退化成一堆
 * 模板化清单，用户读到的不是观点而是目录。
 */
function openingAsk(opts: BuildPromptOpts, peerHint: string, autoMode: ChatSessionMode | undefined): string {
  if (opts.handoff) {
    return `${peerHint}你刚接手 ${opts.handoff.fromName} 交来的活。先按上面的交接说明接手，不要从头开始。`;
  }
  if (autoMode !== undefined) {
    return `${peerHint}${autoRoundNote(autoMode, opts.round ?? 1, opts.taskNextStep, opts.roundCap)}`;
  }
  const ask = canWriteFiles(opts.permission)
    ? opts.permission === 'auto'
      ? `你刚加入这个群聊。请发表意见；涉及落地时按末尾的执行授权直接修改文件。`
      : `你刚加入这个群聊。请发表意见；涉及落地时按末尾的执行授权逐次申请后再动手。`
    : `你刚加入这个群聊。请发表意见 —— 像同事在群里说话那样，` +
      `可以提问、可以反驳上面的人、可以说你不确定。不要写文档，不要分点罗列。`;
  return `${peerHint}你（人类）说：「${opts.userInput}」\n\n${ask}`;
}

/** 模式段：先定「这轮在干什么」；无模式时返回空串，后续拼接逐字不变 */
function modePromptHead(opts: BuildPromptOpts): string {
  if (opts.mode === undefined) return '';
  const block =
    opts.closing === true
      ? chatModeClosingBlock(opts.mode, opts.round ?? 1, opts.agent.role, opts.roundCap)
      : chatModePromptBlock(opts.mode, opts.round ?? 1, opts.agent.role, opts.roundCap);
  return block === '' ? '' : `${block}\n\n`;
}

/** 交接段：说清是谁交来的、为什么、下一步要什么；没有交接时为空串 */
function handoffPromptHead(handoff: BuildPromptOpts['handoff']): string {
  if (!handoff) return '';
  return (
    `【交接】${handoff.fromName} 把这件活交给了你。` +
    `交接原因：${handoff.reason || '未说明'}。` +
    `下一步要求：${handoff.next || '按你的判断继续'}。` +
    `请直接接手，不要从头重做。\n\n`
  );
}

/**
 * 首次发言重放群聊历史的字符预算（约 10k tokens）。
 *
 * 续聊时各家 CLI 会话自己持有上下文，只有首次发言（新成员加入、死会话
 * 重开）才需要整段历史。没有上限时，长会话一次能灌进几千条消息——token、
 * 费用与上下文窗口同时失控，而用户看不出发生了什么。
 */
export const HISTORY_REPLAY_MAX_CHARS = 20_000;

/**
 * 从最近往远取历史，直到字符预算用完。
 *
 * 至少保留最近一条：单条就超预算时丢掉它，等于告诉模型「什么都没发生过」，
 * 比截断更糟。省略条数交给调用方写进提示词，不静默截断。
 */
export function replayHistoryText(
  history: readonly ChatMessage[],
): { text: string; omitted: number } {
  const lines = history
    .filter((m) => !m.failed)
    .map(messageLine);
  const kept: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    // 段间两个换行；第一条没有前置分隔符
    const cost = line.length + (kept.length === 0 ? 0 : 2);
    if (kept.length > 0 && used + cost > HISTORY_REPLAY_MAX_CHARS) break;
    kept.push(line);
    used += cost;
  }
  return { text: kept.reverse().join('\n\n'), omitted: lines.length - kept.length };
}

export function buildChatPrompt(opts: BuildPromptOpts): string {
  const { agent, history, roundSoFar, firstTime, peers } = opts;
  const modeHead = modePromptHead(opts);
  // 群公告排在模式段之后、人格段之前：先定「这轮干什么、群里有什么约定」，
  // 再让它以自己的人格参与。空公告时为空串，后续拼接逐字不变。
  const announceHead = announcementPromptBlock(opts.announcement);
  const handoffHead = handoffPromptHead(opts.handoff);
  // 自动续轮必须同时有模式：没有模式的旧调用方不会走到这条路径
  const autoMode = opts.autoTurn === true ? opts.mode : undefined;
  // 附件段落为空串时后续拼接**逐字不变**（旧行为不受影响）
  const attachBlock = buildAttachmentPromptBlock(opts.attachments ?? []);

  // 规划档返回空串：CLI 侧的 plan / read-only 已是硬约束，
  // 保持默认提示词逐字不变。手动 / 自动两档由 chat-permission.ts 统一生成，
  // 与事后核对的 isPathAllowed 共用同一份范围定义。
  const grant = permissionGrantText(opts.permission);

  const incoming =
    roundSoFar.length > 0 ? roundSoFar.map(messageLine).join('\n\n') : '';

  // 角色段只对审查者 / 顾问生成文字；执行者返回空串，保持存量提示词逐字不变
  const roleHint = rolePromptBlock(agent.role);
  const roleText = [roleHint, agent.systemPrompt.trim()].filter(Boolean).join('\n\n');
  const roleBlock = roleText ? `${roleText}\n\n` : '';

  // 记忆段（参谋专用）排在角色段之前：先给「你是谁、你手上有什么」，
  // 再给「这一轮的角色要求」，最后才是人格。空串时后续拼接逐字不变。
  // 态势段排在档案段之前：先给「战场长什么样」，再给「你的历史判断」。
  const situationHead = situationPromptBlock(opts.situationBlock);
  const memoryHead = memoryPromptBlock(opts.memoryBlock);

  const peerHint = peers && peers.length > 0 ? `（群里还有：${peers.join('、')}）\n\n` : '';

  if (!firstTime) {
    const parts = [modeHead, announceHead, handoffHead, situationHead, memoryHead, roleBlock];
    if (incoming) parts.push(`本轮其他人的发言：\n\n${incoming}\n\n`);
    parts.push(incomingLine(opts, autoMode, peerHint, incoming));
    if (attachBlock) parts.push(`\n\n${attachBlock}\n\n`);
    parts.push(grant);
    return parts.join('');
  }

  // 首次发言：给出会话背景，让它知道自己加入的是什么讨论；超预算时只保留
  // 最近部分，并在提示词里说明省略了多少条（静默截断会让模型把缺失当成没发生）
  const replay = replayHistoryText(history);
  const omittedNote =
    replay.omitted > 0
      ? `（更早的 ${replay.omitted} 条已省略，仅保留最近部分）\n\n`
      : '';

  const parts = [modeHead, announceHead, handoffHead, situationHead, memoryHead, roleBlock];
  if (replay.text) parts.push(`群聊此前的记录：\n\n${omittedNote}${replay.text}\n\n`);
  if (incoming) parts.push(`本轮其他人的发言：\n\n${incoming}\n\n`);
  parts.push(openingAsk(opts, peerHint, autoMode));
  if (attachBlock) parts.push(`\n\n${attachBlock}\n\n`);
  parts.push(grant);
  return parts.join('');
}

/**
 * 一条历史发言在提示词里的样子。
 *
 * 附件**只列文件名**（不列路径）：历史里的附件早已落在应用数据目录，
 * 而一段长路径在上下文里除了占位没有别的用处；模型真要读，本轮提示词
 * 末尾的附件段落给的是绝对路径。这里写下文件名是为了让首次加入的参与者
 * 知道「那句话还带了什么材料」，不至于把上下文里的空白当成没发过附件。
 */
function messageLine(m: ChatMessage): string {
  const head = m.kind === 'user' ? `【你（人类）】${m.content}` : `【${m.name}】${m.content}`;
  if (m.attachments.length === 0) return head;
  return `${head}\n（附件：${m.attachments.map((a) => a.name).join('、')}）`;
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
