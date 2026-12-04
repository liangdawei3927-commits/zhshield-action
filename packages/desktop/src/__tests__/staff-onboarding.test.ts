/**
 * C6 冷启动状态机的接线测试（真临时目录，不 mock 文件系统）。
 *
 * 2026-12-05 真机失败现场：档案为空 → 第一问 → 用户“跳过” → 用户“继续”
 * → 参谋又重复第一问。根因不是提示词，而是“是否首次见面”每轮都从注入
 * 字符串重新推断。这里锁住完整序列，防止回归到无状态实现。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hoisted = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => (key === 'userData' || key === 'appData' ? hoisted.userData : hoisted.userData),
  },
}));

import { ensureStaffArchive } from '../../electron/ipc/staff-archive';
import { staffRoundOpts } from '../../electron/ipc/staff-session-opts';
import { STAFF_ONBOARDING_FILE } from '../../electron/ipc/staff-onboarding';

let root: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'zh-staff-onboarding-'));
  hoisted.userData = root;
  await ensureStaffArchive();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function archiveRoot(): string {
  return join(root, 'chief-of-staff');
}

function readState(): { asked: number; skipped: boolean; completed: boolean } {
  return JSON.parse(
    readFileSync(join(archiveRoot(), STAFF_ONBOARDING_FILE), 'utf8'),
  ) as { asked: number; skipped: boolean; completed: boolean };
}

describe('C6 冷启动：模板索引不能把空档案判成非空', () => {
  it('全新安装只有索引模板时仍然触发第一问', async () => {
    const opts = await staffRoundOpts(null as never, true, 's1', '');
    // 模板正文非空，不能因此认为“已经有档案”
    expect(opts.memoryBlock).toContain('判断档案索引');
    expect(opts.staffMemory?.hasEntries).toBe(false);
    expect(opts.profileColdStart).toEqual({ kind: 'first' });
  });
});

describe('C6 冷启动：跳过之后不再重复追问', () => {
  it('第一问问出后推进到第二问', async () => {
    const first = await staffRoundOpts(null as never, true, 's1', '');
    expect(first.profileColdStart).toEqual({ kind: 'first' });
    await first.onProfileColdStartAsked?.({ kind: 'first' });

    const second = await staffRoundOpts(null as never, true, 's1', '继续');
    expect(second.profileColdStart).toEqual({ kind: 'next', question: 2 });
  });

  it('用户说“跳过”后落盘，再说“继续”也只返回 off', async () => {
    const skip = await staffRoundOpts(null as never, true, 's1', '跳过');
    expect(skip.profileColdStart).toEqual({ kind: 'off' });
    expect(readState()).toMatchObject({ skipped: true, completed: true });

    const later = await staffRoundOpts(null as never, true, 's1', '继续');
    expect(later.profileColdStart).toEqual({ kind: 'off' });
  });
});

describe('C6 冷启动：有真实条目时从不打扰', () => {
  it('索引里已有真实判断行就不引导', async () => {
    writeFileSync(
      join(archiveRoot(), 'index.md'),
      [
        '# 判断日志索引',
        '',
        '## 2026-12',
        '',
        '- 12-01 `old` 旧条目 → judgment-log#2026-12-01-old 【亲口】',
      ].join('\n') + '\n',
      'utf8',
    );
    const opts = await staffRoundOpts(null as never, true, 's1', '继续');
    expect(opts.staffMemory?.hasEntries).toBe(true);
    expect(opts.profileColdStart).toEqual({ kind: 'off' });
  });
});
