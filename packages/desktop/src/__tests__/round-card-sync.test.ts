/**
 * 撤销结果 → 卡片状态（25 号稿 §六 A8）。
 *
 * ## 为什么这条必须单独测
 *
 * 它决定界面**有没有说谎**。原先的实现是「点一下就无条件标成已撤销」，
 * 而撤销其实可能一个文件都没退成（备份缺失 / 文件在轮后被外部改过 /
 * 路径越界）。那种情况下卡片显示「已撤销」，用户去 `git status` 却看到
 * 残留 —— 正是本仓反复拒绝的假开关。
 *
 * 本仓没有 `@testing-library/react`，交互态测不到；把逻辑提成纯函数之后，
 * 这三种结果都能直接断言，不必引入新依赖。
 */
import { describe, expect, it } from 'vitest';
import { syncCardsAfterUndo, undoFailedReason } from '../agent-chat/round-card-sync';
import type { RoundCardView } from '../agent-chat/chat-contract';

/** 一张带两个文件的卡 */
function card(over: Partial<RoundCardView> = {}): RoundCardView {
  return {
    roundId: 'r1',
    round: 1,
    mode: 'pipeline',
    status: 'done',
    signal: 'task_done',
    todos: [],
    changedFiles: 2,
    costUsd: 0,
    tokens: 0,
    createdAt: '2026-12-05 10:00:00',
    files: [
      { path: 'a.ts', changeKind: 'modified', restored: false },
      { path: 'b.ts', changeKind: 'created', restored: false },
    ],
    undoable: true,
    ...over,
  };
}

const okReply = {
  ok: true,
  restored: ['a.ts'],
  removed: ['b.ts'],
  skipped: [],
};

describe('undoFailedReason', () => {
  it('一个文件都没退成：返回原因', () => {
    expect(
      undoFailedReason({ restored: [], removed: [], skipped: [], error: '备份缺失' }),
    ).toBe('备份缺失');
  });

  it('没有任何文件且没给原因：也给一句兜底的话', () => {
    expect(undoFailedReason({ restored: [], removed: [], skipped: [] })).toContain('撤销未成功');
  });

  it('全部退成：没有原因（null）', () => {
    expect(undoFailedReason(okReply)).toBeNull();
  });

  it('部分退成：不算失败（没退成的由错误横幅逐条交代）', () => {
    expect(
      undoFailedReason({
        ok: false,
        restored: ['a.ts'],
        removed: [],
        skipped: [{ path: 'b.ts', reason: '轮后被外部改过' }],
      }),
    ).toBeNull();
  });
});

describe('syncCardsAfterUndo', () => {
  it('全部退成：该卡不可再撤销，两个文件都标已恢复', () => {
    const [out] = syncCardsAfterUndo([card()], 'r1', okReply);
    expect(out?.undoable).toBe(false);
    expect(out?.undoBlockedReason).toContain('已经撤销');
    expect(out?.files.every((f) => f.restored)).toBe(true);
  });

  it('一个文件都没退成：卡片原样不动（用户还能再试一次）', () => {
    const before = card();
    const [out] = syncCardsAfterUndo([before], 'r1', {
      ok: false,
      restored: [],
      removed: [],
      skipped: [],
      error: '这一轮没有记录任何改动',
    });

    expect(out?.undoable).toBe(true);
    expect(out?.undoBlockedReason).toBeUndefined();
    expect(out?.files.every((f) => !f.restored)).toBe(true);
  });

  it('部分退成：只标记真退回去的那几个，整体仍算已撤销', () => {
    const [out] = syncCardsAfterUndo([card()], 'r1', {
      ok: false,
      restored: ['a.ts'],
      removed: [],
      skipped: [{ path: 'b.ts', reason: '轮后被外部改过' }],
    });

    expect(out?.undoable).toBe(false);
    // 这一步是关键：没退成的 b.ts 不能跟着被标成已恢复
    expect(out?.files.find((f) => f.path === 'a.ts')?.restored).toBe(true);
    expect(out?.files.find((f) => f.path === 'b.ts')?.restored).toBe(false);
  });

  it('只影响被撤销的那一轮，同会话其他卡原样', () => {
    const other = card({ roundId: 'r2', undoable: true });
    const out = syncCardsAfterUndo([card(), other], 'r1', okReply);

    expect(out[0]?.undoable).toBe(false);
    expect(out[1]?.undoable).toBe(true);
    expect(out[1]?.files.every((f) => !f.restored)).toBe(true);
  });

  it('返回新数组、不改入参（React state 不能被就地改写）', () => {
    const before = card();
    const arr = [before];
    const out = syncCardsAfterUndo(arr, 'r1', okReply);

    expect(out).not.toBe(arr);
    expect(arr[0]?.undoable).toBe(true);
    expect(arr[0]?.files[0]?.restored).toBe(false);
  });

  it('roundId 对不上时什么都不改', () => {
    const out = syncCardsAfterUndo([card()], 'nope', okReply);
    expect(out[0]?.undoable).toBe(true);
  });
});
