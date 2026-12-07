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
import type { listChatMessages } from '@zh/db';
import { runAutoDiscussion, type AutoDiscussionOpts } from './chat-autorounds';
import { relayAutoHandoff, type HandoffIpcDeps } from './chat-handoff-ipc';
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
  mcp: RoundOpts['mcp'];
  signal: AbortSignal;
  startingRound: number;
  roundCap: number;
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
  const opts: AutoDiscussionOpts = {
    startingRound: p.startingRound,
    // 有效上限跟着开轮参数走：自动续跑、收敛判定与提示词三处都用它，
    // 否则用户点了「再续 10 轮」，这轮讨论照样在第 10 轮就被自己收尾
    roundCap: p.roundCap,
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
    mcp: p.mcp,
    emit: p.emit,
    // 自动模式：合法交接直接触发下一轮，不再挂横幅等确认（手动/规划档不受影响）
    autoHandoff: (proposal) => {
      autoHandoffProposal = proposal;
    },
    handoffChain: p.handoffChain,
    // C4：判定者不可用时启用重复度规则降级。该规则在 AutoDiscussionOpts 里
    // 默认关闭，发送路径显式开启；要关掉改这一行或传 false。
    ruleConvergence: true,
  };

  // 整场讨论的运行态由 run-start / run-end 一对事件表达，而不是每轮的 round-done：
  // 自动续跑期间暂停 / 收束按钮必须始终可见，否则用户找不到停止入口（2026-12-07 现场）
  p.emit(p.win, { type: 'run-start' });
  void runAutoDiscussion(opts)
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      p.emit(p.win, { type: 'error', message: `群聊异常终止：${msg}` });
    })
    .finally(() => {
      p.running.done(p.win.id);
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
    });
}
