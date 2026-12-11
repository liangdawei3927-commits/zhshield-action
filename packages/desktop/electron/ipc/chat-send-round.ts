/**
 * 发送后的自动讨论启动与自动交接接力（从 `chat.ts` 拆出：那份文件被 400 行门禁卡住）。
 *
 * ## 自动交接为什么在这里
 *
 * 自动模式下，合法交接不再挂「确认交接」横幅：一轮结束、本窗口的 running
 * 槽位释放之后，主进程直接把提案跑成下一轮（2026-12-06 用户要求：
 * Codex 开发完 → Claude 测试 / 审查 / 合并推送必须无人值守）。
 * 手动 / 规划档不受影响，仍由界面确认。
 *
 * ## 为什么先记提案、等 finally 再接力
 *
 * `runAutoDiscussion` 在跑的时候占着本窗口唯一的 running 槽位，直接开确认轮
 * 会被「上一轮还在进行」挡回来。所以交接提案先记在闭包里，等 `running.done`
 * 之后再交给 `relayAutoHandoff`。被用户中止的轮次不接力 —— 手已经按了停止，
 * 不能又替他开一轮。
 */
import type { BrowserWindow } from 'electron';
import {
  appendChatMessage,
  getChatSessionRound,
  listChatMessages,
} from '@zh/db';
import { runAutoDiscussion, type AutoDiscussionOpts } from './chat-autorounds';
import {
  STOPPED_OUTCOME,
  type DiscussionOutcome,
} from '../../src/agent-chat/chat-discussion-outcome';
import { relayAutoHandoff, type HandoffIpcDeps } from './chat-handoff-ipc';
import { toChatMessage } from './chat-agents';
import { pickSpeakersForMode } from '../../src/agent-chat/chat-core';
import type { HandoffProposal } from '../../src/agent-chat/chat-handoff';
import type { ProfileProposal } from '../../src/agent-chat/chat-profile';
import type { ChatEvent } from './chat-events-type';
import type { RoundOpts } from './chat-round';
import type { RunningRegistry } from './running-registry';
import { announceStaffNotices } from './staff-notices';

type Db = NonNullable<Parameters<typeof listChatMessages>[0]>;
type StaffNoticeParams = Parameters<typeof announceStaffNotices>[3];

export interface StartAutoDiscussionParams {
  win: BrowserWindow;
  db: Db;
  running: RunningRegistry;
  controller: AbortController;
  sessionId: string;
  projectPath: string | null;
  speakers: RoundOpts['speakers'];
  groupAgents: RoundOpts['groupAgents'];
  history: RoundOpts['history'];
  userInput: string;
  attachments: RoundOpts['attachments'];
  mode: RoundOpts['mode'];
  permission: RoundOpts['permission'];
  /** 本场不自动升「反驳」档（核实群专用；见 SendPayload.noEscalate） */
  noEscalate?: boolean;
  mcp: RoundOpts['mcp'];
  signal: AbortSignal;
  startingRound: number;
  announcement: string;
  handoffChain: AutoDiscussionOpts['handoffChain'];
  staffAgentKey?: string;
  staffParams: StaffNoticeParams;
  onProfileProposal: (proposal: ProfileProposal) => void;
  emit: (win: BrowserWindow, e: ChatEvent) => void;
  shouldConclude: () => boolean;
  /** 自动交接接力要用的一整套依赖（与确认交接的 IPC 共用同一份） */
  handoffDeps: HandoffIpcDeps;
}

/** 启动自动讨论；结束后若有自动交接提案，直接接力开下一轮 */
export function startAutoDiscussion(p: StartAutoDiscussionParams): void {
  let autoHandoffProposal: HandoffProposal | null = null;
  // 提案的写回必须留在**本函数的闭包**里：`finally` 读的就是这个 let。
  // 只把 opts 字面量搬进 `buildAutoDiscussionOpts`，赋值就会落进那个函数的
  // 作用域，这里永远是 null —— 自动交接静默失效，且报表上告警消失看不出来。
  const opts = buildAutoDiscussionOpts(p, (proposal) => {
    autoHandoffProposal = proposal;
  });

  // 整场讨论的运行态由 run-start / run-end 一对事件表达，而不是每轮的 round-done：
  // 自动续跑期间暂停 / 收束按钮必须始终可见，否则用户找不到停止入口（2026-12-07 现场）
  p.emit(p.win, { type: 'run-start' });
  let outcome: DiscussionOutcome = STOPPED_OUTCOME;
  void runAutoDiscussion(opts)
    .then((res) => {
      outcome = res;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      p.emit(p.win, { type: 'error', message: `群聊异常终止：${msg}` });
    })
    .finally(() => {
      finishAutoDiscussionRun(p, outcome, autoHandoffProposal);
    });
}

/**
 * 组装 `runAutoDiscussion` 的选项。
 *
 * 大量字段是对 `StartAutoDiscussionParams` 的原样透传，注释随字段一起搬 ——
 * 那些注释写的是字段的语义（群公告不建会话时快照、全员名单要带审查者），
 * 留在调用方会和字段脱节。
 *
 * `onAutoHandoff` 由调用方传入而不是在这里新建：提案要写回调用方闭包里的
 * `let`（`.finally` 才读得到），在本函数内定义回调只能写到本函数作用域。
 */
function buildAutoDiscussionOpts(
  p: StartAutoDiscussionParams,
  onAutoHandoff: (proposal: HandoffProposal) => void,
): AutoDiscussionOpts {
  return {
    startingRound: p.startingRound,
    shouldConclude: p.shouldConclude,
    win: p.win,
    db: p.db,
    sessionId: p.sessionId,
    projectPath: p.projectPath,
    speakers: p.speakers,
    // 全员名单：流水线的交接目标（审查者）不在本轮 speakers 里，
    // 没有它 HANDOFF 会被判成「目标不在群里」
    groupAgents: p.groupAgents,
    history: p.history,
    userInput: p.userInput,
    attachments: p.attachments,
    // 群公告：开轮时现读，之后每一轮（含自动续跑与收束轮）都由 RoundOpts 带下去。
    // 不在建会话时快照 —— 群主改了公告，现存话题也必须立刻按新约定办事。
    announcement: p.announcement,
    ...announceStaffNotices(p.emit, p.win, p.sessionId, p.staffParams),
    staffAgentKey: p.staffAgentKey,
    onProfileProposal: p.onProfileProposal,
    signal: p.signal,
    mode: p.mode,
    permission: p.permission,
    noEscalate: p.noEscalate,
    // 群里有流水线席位时，讨论耗尽预算 / 墙钟会把结论转交流水线修复
    // （判据与 `relayDiscussionToPipeline` 同一份：流水线至少要有一个席位成员）
    canRepair: pickSpeakersForMode('pipeline', p.groupAgents ?? p.speakers, []).length > 0,
    mcp: p.mcp,
    emit: p.emit,
    // 自动模式：合法交接直接触发下一轮，不再挂横幅等确认（手动/规划档不受影响）
    autoHandoff: onAutoHandoff,
    handoffChain: p.handoffChain,
    // C4：判定者不可用时启用重复度规则降级。该规则在 AutoDiscussionOpts 里
    // 默认关闭，发送路径显式开启；要关掉改这一行或传 false。
    ruleConvergence: true,
  };
}

/**
 * `runAutoDiscussion` 结束后的收尾：先释放本窗口槽位，再决定接力还是收场。
 *
 * 顺序不能调换 —— 两种接力都要在 `running.done` 之后才能占到新槽位。
 * 收敛结论的流水线接力优先于自动交接；`relayDiscussionToPipeline` 返回 true
 * 表示已经接力，此时本场**不能再发 run-end**（新一场自带起止，否则按钮会在
 * 两个事件之间闪一下）。
 */
function finishAutoDiscussionRun(
  p: StartAutoDiscussionParams,
  outcome: DiscussionOutcome,
  autoHandoffProposal: HandoffProposal | null,
): void {
  p.running.done(p.win.id);
  // 收敛后的流水线接力优先于交接：讨论已经得出结论，下一步就是修
  if (!p.controller.signal.aborted && outcome.concluded && outcome.plan !== '') {
    if (relayDiscussionToPipeline(p, outcome.plan)) return;
  }
  if (!autoHandoffProposal || p.controller.signal.aborted) {
    // 没有接力才算整场结束；有接力时由 handleConfirmHandoff 自带一对起止，
    // 这里不先发 run-end，避免按钮在两个事件之间闪一下
    p.emit(p.win, { type: 'run-end' });
    return;
  }
  relayAutoHandoff({
    db: p.db,
    win: p.win,
    proposal: autoHandoffProposal,
    payload: {
      sessionId: p.sessionId,
      targetKey: autoHandoffProposal.targetKey,
      permission: p.permission,
      mode: p.mode,
      projectPath: p.projectPath,
    },
    deps: p.handoffDeps,
    // handleSend 里的 emit 已经是绑定好本会话的 emitForSession，
    // 直接传下去即可（参数更少的函数可以赋给期望三个参数的签名）
    emit: p.emit,
  });
}

/**
 * 把讨论结论作为任务，自动开一场流水线（执行 → 验收）。
 *
 * ## 为什么接在 `runAutoDiscussion` 的 finally 里
 *
 * 讨论循环跑着的时候占着本窗口唯一的 running 槽位，直接开新一场会被
 * 「上一轮还在进行」挡回来。所以先等 `running.done`，再 `running.start` 新槽位。
 *
 * ## 权限边界（2026-12-08 用户要求「全程全自动、不需要我授权」）
 *
 * 收敛后**无论当前是什么档位**都自动开流水线，并把这一场抬到自动档：
 * 流水线是「方案已定、去把它做出来」的执行阶段，每一步写操作再逐个弹确认
 * 只会把人从结论页拽回来点按钮。规划档同样抬 —— 只读档下执行者写不了文件，
 * 开一场注定空转的流水线只会白烧钱。
 *
 * 抬档会先发一条 notice 说明「已切到自动档」，不是静默提权。
 *
 * 返回 true 表示已接力（调用方不再发 run-end，由新一场自己管起止）。
 */
function relayDiscussionToPipeline(
  p: StartAutoDiscussionParams,
  plan: string,
): boolean {
  const agents = p.groupAgents ?? p.speakers;
  const speakers = pickSpeakersForMode('pipeline', agents, []);
  if (speakers.length === 0) {
    p.emit(p.win, { type: 'error', message: '讨论已收敛，但群里没有可执行修复的参与者' });
    return false;
  }
  const controller = p.running.start(p.win.id, p.sessionId);
  if (!controller) {
    p.emit(p.win, { type: 'error', message: '讨论已收敛，但上一轮还没释放，无法自动开始修复' });
    return false;
  }
  // 结论落一条用户消息：它既让界面上看得见「系统给执行者派了什么活」，
  // 也让下一场的提示词历史里有完整任务原文（不靠隐式变量传递）。
  //
  // **必须显式撤销核实轮的只读约束**：核实群的首条用户提示词写着
  // 「现在只核实，不改文件，等我看过结论再决定怎么动手」。那是一条用户发言，
  // 会一直留在会话上下文里；只追加「自动转修复」而不说旧约束失效，执行者会
  // 继续按只读办，或只写分析脚本不碰业务代码（2026-12-08 现场）。
  //
  // 验收范围同样要写死：提交 / 推送 / 安装依赖是仓库状态操作，自动档授权
  // 本来就要求先确认；无人值守的流水线若把「没 push」当失败，会永远退不回来。
  const task =
    `【讨论结论 · 自动转修复】\n` +
    `核实 / 讨论阶段已经结束，本轮是修复执行步：允许并应当修改项目文件。` +
    `此前「只核实，不改文件」只约束核实轮，现已失效。\n` +
    `验收以代码修复与验证证据为准；提交、推送、安装依赖等仓库状态操作` +
    `不属于本轮验收范围，不要因为它们判失败。\n\n` +
    plan;
  appendChatMessage(p.db, {
    sessionId: p.sessionId,
    authorKind: 'user',
    content: task,
  });
  // 输入区的模式胶囊 / 权限胶囊跟着换档：顶部徽标换成「流水线」，底部不能
  // 还停在「交流」——否则用户下一条消息会带着旧档位发出去，把自动流水线
  // 悄悄降回讨论（2026-12-08 现场）
  p.emit(p.win, { type: 'mode-changed', mode: 'pipeline', permission: 'auto' });
  p.emit(p.win, {
    type: 'notice',
    level: 'info',
    message:
      '讨论已收敛：结论已作为修复任务转交流水线，执行者开始修复，审查者随后验收。' +
      '流水线全程自动运行（已切到自动档，不再逐条询问授权）',
  });
  p.emit(p.win, { type: 'run-end' });
  startAutoDiscussion({
    ...p,
    // 必须换成流水线的发言人：`...p` 带进来的是讨论档的全员，
    // 直接用会让审查者与顾问在「执行步」一起发言（写互斥就破了）
    speakers,
    controller,
    signal: controller.signal,
    mode: 'pipeline',
    // 全自动：交接与写操作不再逐个等用户确认（见函数头的权限边界）
    permission: 'auto',
    userInput: task,
    history: listChatMessages(p.db, p.sessionId).map(toChatMessage),
    startingRound: getChatSessionRound(p.db, p.sessionId) + 1,
    handoffChain: undefined,
    // 新一场的交接链从头算：上一场的执行 / 验收边不属于这次修复任务
    shouldConclude: p.shouldConclude,
  });
  return true;
}
