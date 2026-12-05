/**
 * 改动账本的 IPC（列表 + 整轮撤销）。
 *
 * ## 为什么撤销要按「轮」而不是按「文件」
 *
 * 用户的心智是「把刚才那一轮退掉」。逐文件点对一次跨 8 个文件的改动来说是
 * 8 次确认，且中途状态（退了一半）既不在轮前也不在轮后，比什么都没退更糟。
 * 单文件粒度留给界面展示（列清楚改了什么），动作仍按轮。
 *
 * ## 为什么这里要重新构造 `RoundCapture`
 *
 * `undoWriteRound` 需要轮前 HEAD、备份目录、路径集合 —— 这些在轮结束时都还在
 * 内存里，但撤销可能发生在**几小时后、甚至重启之后**。所以真源只能是数据库：
 * `chat_write_round` 存 `project_path` / `base_commit`，`chat_write_file` 存
 * 每个文件的 `dirty_before` / `backup_rel`。本文件负责把两者拼回那个结构。
 *
 * ## 复核快照
 *
 * 撤销前再取一次 `git status`：`chat-write-ledger` 据此判断某个文件是否在
 * **轮后又被改过**。改过就跳过并报告，不静默覆盖 —— 那可能是用户自己刚写的。
 */

import { ipcMain } from 'electron';
import {
  getChatWriteRound,
  listChatWriteFiles,
  listChatWriteRounds,
  markChatWriteRoundUndone,
  type ChatWriteFileRow,
  type ChatWriteRoundRow,
} from '@zh/db';
import { requireDbReady } from '../ipc-context';
import type { LedgerRoundView, UndoRoundReply } from '../../src/agent-chat/chat-contract';
import { snapshotWorkspace } from './chat-write-audit';
import { undoWriteRound, type LedgerEntry, type RoundCapture } from './chat-write-ledger';
import { registerChatRoundCardsIpc } from './chat-round-cards';

/** 一次撤销的返回体；渲染层据此逐条列出「退回去了 / 没退回去」—— 类型在 contract 层 */

function toEntry(row: ChatWriteFileRow): LedgerEntry {
  return {
    path: row.path,
    changeKind: row.change_kind,
    dirtyBefore: row.dirty_before === 1,
    backupRel: row.backup_rel,
  };
}

function toCapture(row: ChatWriteRoundRow, files: readonly ChatWriteFileRow[]): RoundCapture {
  const backups: Record<string, string> = {};
  for (const f of files) {
    if (f.backup_rel !== null) backups[f.path] = f.backup_rel;
  }
  return {
    roundId: row.id,
    projectPath: row.project_path,
    baseCommit: row.base_commit,
    // 撤销不读轮前戳集合（它只用 baseCommit / backups / projectPath），
    // 但类型上要给，故留空 —— 不要为了「填满字段」去重算一次 git status
    before: [],
    backups,
    unavailableReason: row.unavailable_reason,
  };
}

function toView(row: ChatWriteRoundRow, files: readonly ChatWriteFileRow[]): LedgerRoundView {
  return {
    id: row.id,
    status: row.status,
    fileCount: row.file_count,
    createdAt: row.created_at,
    undoneAt: row.undone_at,
    unavailableReason: row.unavailable_reason,
    files: files.map((f) => ({
      path: f.path,
      changeKind: f.change_kind,
      restored: f.restored_at !== null,
    })),
  };
}

/**
 * 注册「改了什么」这一组 IPC：改动账本（list / undo）+ 轮次任务卡（迁移 027）。
 *
 * 两件事一起注册，因为它们查的是同两轮的账本行 —— 分成两个注册入口后，
 * 调用方很可能只记得加一个，而症状是「卡片能看、按钮点了没反应」这种
 * 只在运行时暴露的缺口。
 */
export function registerChatLedgerIpc(): void {
  ipcMain.handle('chat:listWriteRounds', async (_event, sessionId: unknown) => {
    const db = await requireDbReady();
    if (!db) return { ok: false as const, error: '数据库不可用' };
    if (typeof sessionId !== 'string' || sessionId === '') {
      return { ok: false as const, error: '会话 id 无效' };
    }

    const rows = listChatWriteRounds(db, sessionId);
    return {
      ok: true as const,
      rounds: rows.map((r) => toView(r, listChatWriteFiles(db, r.id))),
    };
  });

  ipcMain.handle('chat:undoWriteRound', async (_event, roundId: unknown): Promise<UndoRoundReply> => {
    const db = await requireDbReady();
    if (!db) return { ok: false, restored: [], removed: [], skipped: [], error: '数据库不可用' };
    if (typeof roundId !== 'string' || roundId === '') {
      return { ok: false, restored: [], removed: [], skipped: [], error: '轮次 id 无效' };
    }

    const row = getChatWriteRound(db, roundId);
    if (!row) {
      return { ok: false, restored: [], removed: [], skipped: [], error: '找不到这一轮的账本' };
    }
    // 已经撤销过就别再覆盖一次：第二轮撤销会把用户在撤销后手写的改动再吃掉一遍
    if (row.status === 'undone') {
      return { ok: false, restored: [], removed: [], skipped: [], error: '这一轮已经撤销过' };
    }
    if (row.unavailable_reason !== null) {
      return {
        ok: false,
        restored: [],
        removed: [],
        skipped: [],
        error: `这一轮在开始时就没能留下备份：${row.unavailable_reason}`,
      };
    }

    const files = listChatWriteFiles(db, roundId);
    if (files.length === 0) {
      return { ok: false, restored: [], removed: [], skipped: [], error: '这一轮没有记录任何改动' };
    }

    // 复核快照：发现轮后被外部改过的文件就跳过，不静默覆盖
    const afterSnap = await snapshotWorkspace(row.project_path);

    const result = await undoWriteRound({
      capture: toCapture(row, files),
      entries: files.map(toEntry),
      after: afterSnap.ok ? afterSnap.stamps : null,
    });

    const recovered = [...result.restored, ...result.removed];
    // 部分成功也要把成功的那批标上：界面按 restored_at 区分「退回去了 / 没退成」
    if (recovered.length > 0) markChatWriteRoundUndone(db, roundId, recovered);

    return {
      ok: result.ok,
      restored: result.restored,
      removed: result.removed,
      skipped: result.skipped,
      error: result.error,
    };
  });

  // 任务卡与账本同源，一起注册（见函数头）
  registerChatRoundCardsIpc();
}
