/**
 * 「每个窗口最多一个进行中任务」的通用登记表。
 *
 * 群聊每一轮发言都要表达同一件事：同一窗口不允许并发发起两轮讨论，
 * 并且要能被用户中断。
 */
import { ipcMain, BrowserWindow, type WebContents } from 'electron';

/** 窗口 id → 中断控制器 */
export class RunningRegistry {
  private readonly map = new Map<number, AbortController>();
  /**
   * 已请求「收束」的窗口。
   *
   * 收束与中止是两件事：中止立刻 abort、丢掉半截发言；收束**不打断当前轮**，
   * 等这一轮跑完再补一轮只出结论的收束轮。把它做成 abort 会让用户已经等到的
   * 这一轮发言白白作废 —— 而那正是点「停止」的人想保住的东西。
   */
  private readonly concludeRequests = new Set<number>();

  /** 已有任务在跑时返回 null；否则登记并返回新控制器 */
  start(winId: number): AbortController | null {
    if (this.map.has(winId)) return null;
    const controller = new AbortController();
    this.map.set(winId, controller);
    // 上一轮留下的收束请求不能带进新的一轮：会变成「刚发一句就直接出结论」
    this.concludeRequests.delete(winId);
    return controller;
  }

  get(winId: number): AbortController | undefined {
    return this.map.get(winId);
  }

  /** 中断并摘除；没有在跑的任务时返回 false */
  stop(winId: number): boolean {
    const controller = this.map.get(winId);
    if (!controller) return false;
    controller.abort();
    this.map.delete(winId);
    this.concludeRequests.delete(winId);
    return true;
  }

  /** 正常结束后摘除（不做 abort：任务已自然结束） */
  done(winId: number): void {
    this.map.delete(winId);
    this.concludeRequests.delete(winId);
  }

  /**
   * 请求收束：不 abort，只记一个标记，由驱动在**本轮收尾后**读取。
   *
   * 没有在跑的任务时返回 false —— 与「中止」同一套「没有可停的东西」判据，
   * 界面不会因为点收束而卡住等一个永远不会来的结论。
   */
  requestConclude(winId: number): boolean {
    if (!this.map.has(winId)) return false;
    this.concludeRequests.add(winId);
    return true;
  }

  /** 驱动在每轮收尾后查询：用户是否已要求收束 */
  isConcludeRequested(winId: number): boolean {
    return this.concludeRequests.has(winId);
  }
}

/**
 * 注册「停止」IPC 处理器。
 *
 * 停止语义在各调用点完全一致（都是按窗口中断当前任务），
 * 各写一遍会被门禁判重复；更要紧的是「没有任务在跑」时的文案
 * 分头硬编码，用户在不同入口会看到不一样的提示。
 */
export function registerStopHandler(
  channel: string,
  registry: RunningRegistry,
  emptyErrorMessage: string,
): void {
  ipcMain.handle(channel, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender as WebContents);
    if (!win) return { ok: false };
    const stopped = registry.stop(win.id);
    return stopped ? { ok: true } : { ok: false, error: emptyErrorMessage };
  });
}

/**
 * 注册「收束」IPC：停下论证并产出三项结论。
 *
 * 与「停止」分成两个通道而不是一个带 flag 的通道：两者对用户的承诺完全不同
 * （一个丢半截、一个保内容），混成一个参数意味着前端某次忘了传 flag 就会
 * 静默走成另一条语义 —— 用户看到的是同类操作时好时坏。
 */
export function registerConcludeHandler(
  channel: string,
  registry: RunningRegistry,
  emptyErrorMessage: string,
): void {
  ipcMain.handle(channel, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender as WebContents);
    if (!win) return { ok: false };
    const accepted = registry.requestConclude(win.id);
    return accepted ? { ok: true } : { ok: false, error: emptyErrorMessage };
  });
}
