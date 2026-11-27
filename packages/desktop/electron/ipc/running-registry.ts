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

  /** 已有任务在跑时返回 null；否则登记并返回新控制器 */
  start(winId: number): AbortController | null {
    if (this.map.has(winId)) return null;
    const controller = new AbortController();
    this.map.set(winId, controller);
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
    return true;
  }

  /** 正常结束后摘除（不做 abort：任务已自然结束） */
  done(winId: number): void {
    this.map.delete(winId);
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
