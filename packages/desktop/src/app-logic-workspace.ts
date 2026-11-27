/**
 * 顶层工作区切换（盾 / Agent）的状态与持久化。
 *
 * 两个工作区是**并列的产品线**，不是同一页面里的两个标签：
 * - `shield` 守护侧：十域治理 + 设置侧边栏；
 * - `agent` 讨论侧：多 Agent 群聊，整块让给厂商栏 / 群聊栏 / 对话流。
 *
 * 之所以单独成模块而不是塞进 `app-logic.ts`：那份文件的职责是「把项目族与开关族
 * 装配起来」，工作区与它们没有任何共享状态，混进去只会让它继续膨胀。
 */

import { useCallback, useState } from 'react';
import { readStoredString, writeStoredString } from './app-storage';
import type { WorkspaceMode } from './app-logic-types';

/** 上次所在工作区 —— 重启后回到用户离开的那一侧，而不是每次都弹回守护页 */
export const WORKSPACE_STORAGE_KEY = 'zh:workspace';

const KNOWN_MODES: readonly WorkspaceMode[] = ['shield', 'agent'];

/**
 * 读取工作区模式。
 *
 * 非法/缺失值一律回落到 `shield`：守护侧是产品的主场，
 * 且只有它能在「一个项目都没有」时给出可操作的引导页。
 */
export function readWorkspaceMode(): WorkspaceMode {
  const raw = readStoredString(WORKSPACE_STORAGE_KEY);
  return KNOWN_MODES.includes(raw as WorkspaceMode) ? (raw as WorkspaceMode) : 'shield';
}

export function writeWorkspaceMode(mode: WorkspaceMode): void {
  writeStoredString(WORKSPACE_STORAGE_KEY, mode);
}

export function useWorkspaceMode(): {
  workspace: WorkspaceMode;
  setWorkspace: (mode: WorkspaceMode) => void;
  toggleWorkspace: () => void;
} {
  const [workspace, setWorkspaceState] = useState<WorkspaceMode>(readWorkspaceMode);

  const setWorkspace = useCallback((mode: WorkspaceMode) => {
    setWorkspaceState(mode);
    writeWorkspaceMode(mode);
  }, []);

  const toggleWorkspace = useCallback(() => {
    setWorkspaceState((prev) => {
      const next: WorkspaceMode = prev === 'agent' ? 'shield' : 'agent';
      writeWorkspaceMode(next);
      return next;
    });
  }, []);

  return { workspace, setWorkspace, toggleWorkspace };
}
