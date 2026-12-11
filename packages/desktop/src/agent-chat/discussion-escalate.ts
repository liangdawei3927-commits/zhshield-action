/**
 * 「这一轮实际按哪档跑」的确定性推演（28 号稿 D2 / M1）。
 *
 * ## 为什么复用 advanceSessionMode，而不是另造一套递进
 *
 * 仓里已有 `PROGRESSION=['exchange','debate','rebut']` 与
 * `advanceSessionMode`（只向前、末档回 null 进收束）。M1 的「自动升级」只是决定
 * **要不要向前走一格**，绝不新建第二套状态机——两套递进迟早打架，表现为
 * 「界面说升到反驳、实际还停在辩论」。
 *
 * ## 只向前、不回头
 *
 * 一旦本会话升过严格证伪（escalatedOnce），后续讨论轮保持 rebut，不会因为
 * 这一轮恰好没人抬杠就退回辩论——否则「升了又降」会让用户以为系统乱跳。
 * 用户想省流，只有主动把旋钮拨回「快速同步」这一条合法降级路径。
 *
 * ## 非讨论档不参与
 *
 * 执行 / 流水线不是「较真阶梯」上的档，传进来原样返回，免得它们被误升。
 */
import { advanceSessionMode, type ChatSessionMode } from './chat-session-mode';
import type { DiscussionSignal } from './discussion-contract';
import { parseSignals } from './discussion-parse';

export interface EscalateInput {
  /** 用户旋钮当前档（通常是讨论三档之一） */
  selector: ChatSessionMode;
  /** 本轮解析出的结构化信号 */
  signals: readonly DiscussionSignal[];
  /** 高风险谓词结果（§4.3） */
  highRisk: boolean;
  /** 本会话是否已经升过一次 rebut（调用方持有的会话内记忆） */
  escalatedOnce: boolean;
}

export interface EscalateResult {
  /** 本轮实际要跑的档 */
  mode: ChatSessionMode;
  /** 下一轮调用方应带上的 escalatedOnce */
  escalatedOnce: boolean;
}

const DISCUSSION_MODES: readonly ChatSessionMode[] = ['exchange', 'debate', 'rebut'];

export function effectiveMode(input: EscalateInput): EscalateResult {
  const { selector, signals, highRisk, escalatedOnce } = input;

  // 非讨论档（执行 / 流水线）：不参与升严，原样返回
  if (!DISCUSSION_MODES.includes(selector)) {
    return { mode: selector, escalatedOnce };
  }

  // 用户显式选「快速同步」：系统不得自行升级
  if (selector === 'exchange') {
    return { mode: 'exchange', escalatedOnce };
  }

  // 用户显式选「严格证伪」：保持
  if (selector === 'rebut') {
    return { mode: 'rebut', escalatedOnce };
  }

  // 到这里 selector === 'debate'
  // 只向前：本会话已升过就保持 rebut
  if (escalatedOnce) return { mode: 'rebut', escalatedOnce: true };

  // 「达标真分歧」在 M1 的近似：存在一条**指明了 target** 的结构化攻击；
  // 真正「达标」的三要素结构检查留 M2——M1 只用「有没有人真去拆」这个更弱的判据。
  const hasAttack = signals.some(
    (s) => s.kind === 'attack' && s.targetMessageId !== undefined,
  );
  if (hasAttack || highRisk) {
    const next = advanceSessionMode('debate'); // 正向一格 = 'rebut'
    return { mode: next ?? 'rebut', escalatedOnce: true };
  }
  return { mode: 'debate', escalatedOnce: false };
}

/**
 * 运行时决策核：给「一轮各家发言全文」判本轮该用哪档、是否已升级过一次。
 *
 * ## 为什么单独抽出来、且现在不接线
 *
 * 主进程的轮间循环（`chat-autorounds` 的 `for(;;)`）将来会用它在轮与轮之间升档；
 * 但那段循环由子进程驱动、带预算/串行状态机，本机无法完整验证。先把决策本身做成
 * 纯函数并测死——接线那天，逻辑已是被证明对的，只剩「怎么把发言喂进来」。
 *
 * ## 判据
 *
 * 从每段正文抽结构化信号后交给 `effectiveMode`：只有**指明了 target 的结构化攻击**
 * （或高风险）才触发升档；缺 target 的「空攻击」不算。攻击信号自身的 messageId 用
 * 序号占位即可——effectiveMode 只看 attack 的 targetMessageId，不看攻击者自己的 id。
 */
export interface RoundEscalationInput {
  /** 本轮各家发言全文（按原文抽结构化信号；攻击需指向真实 target 才算） */
  texts: readonly string[];
  /** 用户旋钮当前档 */
  baseMode: ChatSessionMode;
  /** 高风险谓词结果 */
  highRisk: boolean;
  /** 本会话是否已升过一次 rebut */
  escalatedOnce: boolean;
}

export function escalationForRound(input: RoundEscalationInput): EscalateResult {
  const signals = input.texts.flatMap((t, i) => parseSignals(t, `round_${i}`));
  return effectiveMode({
    selector: input.baseMode,
    signals,
    highRisk: input.highRisk,
    escalatedOnce: input.escalatedOnce,
  });
}
