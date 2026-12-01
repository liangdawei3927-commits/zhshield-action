/**
 * 自动续跑策略（纯函数）。
 *
 * ## 为什么要有一个「策略」而不是直接写循环
 *
 * 「没到 10 轮就不停」是产品要求，但**何时停**不能交给模型自己判断
 * （参辩模型有动机偏差：让它说自己已收敛，它总会找到新的分歧）。所以续跑
 * 的判据全部放进这个纯模块：轮次、模式、中止信号、上一轮是否全员失败。
 * 主进程只照结论执行，判定本身可单测、可回归。
 *
 * ## 为什么交流不自动续跑
 *
 * 需求稿给交流定的结束条件是「参与模型各输出一次结论 + 下一步」——
 * 一轮就满足。再续只会把同一批结论重复一遍，既费钱又让用户以为系统卡住了。
 * 辩论与反驳的结束条件依赖「本轮是否新增达标论据」，在收敛判定接入之前，
 * 先用硬顶 10 轮兜底，提示词负责把重复压下去（超额轮次只许补新论据）。
 */
import {
  CHAT_EXECUTE_MAX_STEPS,
  CHAT_MAX_ROUNDS,
  type ChatSessionMode,
} from './chat-session-mode';
import { taskContinueNote } from './chat-task';

/** 续跑还是停 */
export type AutoRoundAction = 'stop' | 'continue';

export interface AutoRoundState {
  /** 未选模式（旧调用方）时不自动续跑 */
  mode: ChatSessionMode | undefined;
  /** 已完成的轮次数（含刚跑完的这一轮） */
  rounds: number;
  /**
   * 本会话的有效轮次上限（硬顶 + 手动解除的额度）；缺省按硬顶。
   *
   * 必须是入参而不是在函数里读常量：用户点了「再续 10 轮」之后，
   * 自动续跑若仍按 10 收手，解除就只对「用户自己发的那一句」生效 ——
   * 表现是「点了解除，讨论还是停在原地」。
   */
  cap?: number;
  /** 用户点了停止 */
  aborted: boolean;
  /** 上一轮全员失败：继续只会重复失败，且照样烧钱 */
  allFailed: boolean;
}

export function nextAutoRound(state: AutoRoundState): AutoRoundAction {
  const cap = state.cap ?? CHAT_MAX_ROUNDS;
  if (state.mode === undefined) return 'stop';
  if (state.aborted || state.allFailed) return 'stop';
  // 执行档与流水线都不套用讨论的 10 轮封顶：任务干完（并被验过）才算完，
  // 只受自己的步数保险约束
  if (state.mode === 'execute' || state.mode === 'pipeline') {
    return state.rounds >= CHAT_EXECUTE_MAX_STEPS ? 'stop' : 'continue';
  }
  if (state.rounds >= cap) return 'stop';
  if (state.mode === 'exchange') return 'stop';
  return 'continue';
}

/**
 * 自动续轮时给模型的说明（代替「用户刚说」那一句）。
 *
 * 必须明说「没有新的用户发言」：不说的话模型会把空白上下文当成用户沉默，
 * 转而追问「你想让我做什么」，自动续跑就退化成一串反问。
 */
export function autoRoundNote(
  mode: ChatSessionMode,
  round: number,
  taskNextStep?: string,
  cap: number = CHAT_MAX_ROUNDS,
): string {
  // 执行档不走「论据」那套：它没有论证可收敛，只有任务做没做完
  if (mode === 'execute') return taskContinueNote(round, taskNextStep);
  // 流水线同理：它也不靠论据收敛，靠交接与验收推进
  if (mode === 'pipeline') {
    return (
      `这是流水线的第 ${round} 步。若你上一轮是执行者且已交接，` +
      '本轮请按交接说明接手，不要从头重做；若你是审查者，直接给验收结论。'
    );
  }
  const common =
    `本轮没有新的用户发言，由会话模式自动续到第 ${round}/${cap} 轮。` +
    '只补新内容；没有新内容就明说「本轮无新增」，不要重复已说过的话。';
  if (mode === 'debate') {
    return `${common}继续针对各方立场挑漏洞，漏洞要给出反例、数据或可复现场景。`;
  }
  if (mode === 'rebut') {
    return `${common}继续为还没给出证伪路径的主张补路径；全部补完就直接说已收束。`;
  }
  return `${common}直接给结论与下一步。`;
}
