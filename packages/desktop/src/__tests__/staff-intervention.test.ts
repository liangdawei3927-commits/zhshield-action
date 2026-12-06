/**
 * 谏言：档案里命中的改判 / 矛盾条目主动提示（26 号稿 S3）。
 *
 * ## 为什么锁这四条
 *
 * 1. **只提示已注入的**：预算外的冲突模型看不到，提示它等于让参谋引用
 *    不存在的依据。
 * 2. **开关只关提示、不关注入**：想静音通知的人不应连带失去依据。
 * 3. **集合不变不重复**：同一批冲突连续命中很多轮，每轮一条等于教用户
 *    无视通知。
 * 4. **没有冲突时清记录**：冲突解除后再次出现，必须还能提示一次。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';

const hoisted = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => (key === 'userData' ? hoisted.userData : hoisted.userData),
  },
}));

import { selectStaffEntries } from '../agent-chat/staff-retrieval';
import { readStaffMemory, staffRoundOpts } from '../../electron/ipc/staff-session-opts';
import { announceStaffIntervention } from '../../electron/ipc/staff-notices';
import type { ChatEvent } from '../../electron/ipc/chat-events-type';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zh-intervention-'));
  hoisted.userData = root;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function archiveRoot(): string {
  return join(root, 'chief-of-staff');
}

/** 一条被改判的旧条目 + 一条普通条目，都指向门禁话题 */
function writeConflictArchive(): void {
  mkdirSync(join(archiveRoot(), 'profile'), { recursive: true });
  writeFileSync(
    join(archiveRoot(), 'index.md'),
    [
      '# 索引',
      '',
      '## 2026-11',
      '',
      '- 11-09 `responsibility-boundary` 门禁应常驻运行 → judgment-log#2026-11-09-responsibility-boundary 【回溯】',
      '- 11-20 `responsibility-boundary` 门禁不做巡检 → judgment-log#2026-11-20-responsibility-boundary 【亲口】',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    join(archiveRoot(), 'profile', 'judgment-log.md'),
    [
      '# 判断日志',
      '',
      '### 2026-11-09 · 门禁该不该常驻',
      '',
      '- 场景：门禁系统首页是一键扫描',
      '- 判断：门禁应常驻运行',
      '- 标签：responsibility-boundary',
      '- origin: retro',
      '',
      '### 2026-11-20 · 门禁不做巡检',
      '',
      '- 场景：门禁系统该不该兼巡检',
      '- 判断：门禁不做巡检，巡检归定时任务',
      '- 结果：推翻 11-09 的常驻方案',
      '- 标签：responsibility-boundary',
      '- ID：2026-11-20-responsibility-boundary',
      '- superseded-by: 2026-11-21-duty-split',
      '- origin: user',
    ].join('\n'),
    'utf8',
  );
}

function writeConfig(cfg: unknown): void {
  mkdirSync(archiveRoot(), { recursive: true });
  writeFileSync(join(archiveRoot(), 'config.json'), JSON.stringify(cfg), 'utf8');
}

describe('selectStaffEntries：冲突条目进结果（只算已注入的）', () => {
  it('改判条目被选中时出现在 conflicts；普通条目不算', () => {
    writeConflictArchive();
    const index = require('node:fs').readFileSync(join(archiveRoot(), 'index.md'), 'utf8');
    const log = require('node:fs').readFileSync(join(archiveRoot(), 'profile', 'judgment-log.md'), 'utf8');
    const result = selectStaffEntries(index, log, { query: '门禁 巡检', maxEntries: 5, maxTokens: 1200 });
    expect(result.conflicts.length).toBe(1);
    expect(result.conflicts[0].entryId).toBe('2026-11-20-responsibility-boundary');
  });

  it('预算为 1 条时 budget 外的冲突不标出来（提示不存在的依据是最坏的）', () => {
    writeConflictArchive();
    const index = require('node:fs').readFileSync(join(archiveRoot(), 'index.md'), 'utf8');
    const log = require('node:fs').readFileSync(join(archiveRoot(), 'profile', 'judgment-log.md'), 'utf8');
    // maxTokens 只够一条：无论选中的是哪条，conflicts 与 entries 必须对齐
    const result = selectStaffEntries(index, log, { query: '门禁', maxEntries: 1, maxTokens: 100 });
    expect(result.conflicts.length).toBeLessThanOrEqual(result.entries.length);
    for (const c of result.conflicts) {
      expect(result.entries.some((e) => e.entryId === c.entryId)).toBe(true);
    }
  });
});

describe('staffRoundOpts：intervention 开关', () => {
  it('缺省（无 config）时回传冲突；intervention.enabled=false 时回传空数组但正文照旧注入', async () => {
    writeConflictArchive();

    const on = await staffRoundOpts(null as never, true, 's1', '门禁 巡检');
    expect(on.staffConflicts?.length).toBe(1);
    // 注入内容不因开关变化
    expect(on.memoryBlock).toContain('本轮相关档案正文');

    writeConfig({ intervention: { enabled: false } });
    const off = await staffRoundOpts(null as never, true, 's1', '门禁 巡检');
    expect(off.staffConflicts).toEqual([]);
    // 关键：关掉提示 ≠ 关掉依据
    expect(off.memoryBlock).toContain('本轮相关档案正文');
    expect(off.memoryBlock).toBe(on.memoryBlock);
  });

  it('没有冲突时回传空数组', async () => {
    const opts = await staffRoundOpts(null as never, true, 's1', '门禁');
    expect(opts.staffConflicts).toEqual([]);
  });
});

describe('announceStaffIntervention：只提示一次、状态变化才重发', () => {
  function fakeEmit(): { emit: (win: BrowserWindow, e: ChatEvent) => void; seen: ChatEvent[] } {
    const seen: ChatEvent[] = [];
    return { emit: (_w, e) => seen.push(e), seen };
  }
  const win = {} as BrowserWindow;

  it('首次命中发一条 notice；同一集合不重复', () => {
    const { emit, seen } = fakeEmit();
    const conflicts = [{ entryId: 'a', summary: '门禁不做巡检', date: '2026-11-20' }];
    announceStaffIntervention(emit, win, 'sess-x', { staffConflicts: conflicts });
    announceStaffIntervention(emit, win, 'sess-x', { staffConflicts: conflicts });
    expect(seen).toHaveLength(1);
    const notice = seen[0];
    expect(notice.type).toBe('notice');
    if (notice.type === 'notice') {
      expect(notice.message).toContain('改判');
      expect(notice.message).toContain('门禁不做巡检');
    }
  });

  it('集合变化（出现新冲突）时补一条', () => {
    const { emit, seen } = fakeEmit();
    announceStaffIntervention(emit, win, 'sess-y', {
      staffConflicts: [{ entryId: 'a', summary: 'A', date: '2026-11-20' }],
    });
    announceStaffIntervention(emit, win, 'sess-y', {
      staffConflicts: [
        { entryId: 'a', summary: 'A', date: '2026-11-20' },
        { entryId: 'b', summary: 'B', date: '2026-11-21' },
      ],
    });
    expect(seen).toHaveLength(2);
  });

  it('冲突解除后再出现，会重新提示（清记录）', () => {
    const { emit, seen } = fakeEmit();
    const conflicts = [{ entryId: 'a', summary: 'A', date: '2026-11-20' }];
    announceStaffIntervention(emit, win, 'sess-z', { staffConflicts: conflicts });
    announceStaffIntervention(emit, win, 'sess-z', { staffConflicts: [] });
    announceStaffIntervention(emit, win, 'sess-z', { staffConflicts: conflicts });
    expect(seen).toHaveLength(2);
  });

  it('没有 conflicts 字段（群聊）时什么都不做', () => {
    const { emit, seen } = fakeEmit();
    announceStaffIntervention(emit, win, 'sess-g', {});
    expect(seen).toHaveLength(0);
  });
});

describe('readStaffMemory：冲突字段与检索一致', () => {
  it('带 query 时 conflicts 与正文条目对齐；不带 query 时为空', async () => {
    writeConflictArchive();
    const withQuery = await readStaffMemory('门禁 巡检');
    expect(withQuery.conflicts.length).toBe(1);

    const without = await readStaffMemory();
    expect(without.conflicts).toEqual([]);
  });
});
