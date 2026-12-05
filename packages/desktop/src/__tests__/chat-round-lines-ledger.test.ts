/**
 * 行数真的落进了账本（25 号稿 §六 A5 的端到端那一半）。
 *
 * ## 为什么单测「attachLineCounts 算得对」还不够
 *
 * 算得对但没写进库，界面上照样没有行数 —— 而这条链路上有两处会静默丢数据：
 * `recordWriteLedger` 要把两个字段传进 `insertChatWriteRound`，
 * 那一步漏了不会报任何错（两列都是可空）。所以这里拿真库 + 真 git 仓库跑一遍。
 *
 * 用真 git 是因为轮前备份只认 `git status --porcelain` 的产物：桩一个快照
 * 就等于跳过了「备份文件名怎么来」这一段，而 `backup_rel` 与备份文件名对不上
 * 时，行数统计会静默返回 null。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

import { beginWriteRound } from '../../electron/ipc/chat-write-ledger';
import { recordWriteLedger } from '../../electron/ipc/chat-round-ledger';
import { snapshotWorkspace } from '../../electron/ipc/chat-write-audit';
import { initDatabase, listChatWriteFiles } from '@zh/db';

let dir: string;
let db: ReturnType<typeof initDatabase>;

function git(args: string[]): void {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-lines-ledger-'));
  // 一个真实的小仓库：轮前状态由 git 决定，备份才有东西可抄
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'test']);
  // `.zhshield/` 必须被忽略，否则备份文件本身会被当成「本轮新建的文件」
  writeFileSync(join(dir, '.gitignore'), '.zhshield/\n');
  writeFileSync(join(dir, 'mod.ts'), 'a\nb\nc\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'init']);

  db = initDatabase({ dbPath: join(dir, 'test.db'), migrationsDir: join(__dirname, '../../../db/migrations') });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('行数落进账本', () => {
  it('修改两个文件后，每行的 added_lines / removed_lines 都对', async () => {
    // 轮前必须让两个文件都**是脏的**：干净的文件的原文在 HEAD 里，
    // 备份不会抄（`beginWriteRound` 只备份 `git status` 看得见的文件），
    // 而 `backup_rel` 为 NULL 时行数无从对比 —— 那正是「测不出来」的形态。
    writeFileSync(join(dir, 'mod.ts'), 'a\nb\nc\nd\n');
    writeFileSync(join(dir, 'other.ts'), 'x\n');
    git(['add', '.']);

    const before = await snapshotWorkspace(dir);
    const capture = await beginWriteRound({ projectPath: dir, roundId: 'r1', snapshot: before });
    expect(capture.unavailableReason).toBeNull();

    // 轮后：mod.ts 加两行；other.ts 改一行
    writeFileSync(join(dir, 'mod.ts'), 'a\nb\nc\nd\ne\nf\n');
    writeFileSync(join(dir, 'other.ts'), 'y\n');

    const after = await snapshotWorkspace(dir);
    const changed = await recordWriteLedger({
      db,
      sessionId: 's1',
      capture,
      after,
      emit: () => {},
      win: {} as never,
    });
    expect(changed).toBe(2);

    const files = listChatWriteFiles(db, 'r1');
    const mod = files.find((f) => f.path === 'mod.ts');
    const other = files.find((f) => f.path === 'other.ts');

    expect(mod?.added_lines).toBe(2);
    expect(mod?.removed_lines).toBe(0);
    // other.ts 从 "x" 改成 "y"：加 1 删 1（不是 +0 −0）
    expect(other?.added_lines).toBe(1);
    expect(other?.removed_lines).toBe(1);
  });

  it('新建的文件全部算新增', async () => {
    const before = await snapshotWorkspace(dir);
    const capture = await beginWriteRound({ projectPath: dir, roundId: 'r2', snapshot: before });

    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/new.ts'), 'one\ntwo\nthree\n');

    const after = await snapshotWorkspace(dir);
    await recordWriteLedger({
      db,
      sessionId: 's1',
      capture,
      after,
      emit: () => {},
      win: {} as never,
    });

    const file = listChatWriteFiles(db, 'r2').find((f) => f.path === 'src/new.ts');
    expect(file?.change_kind).toBe('created');
    expect(file?.added_lines).toBe(3);
    expect(file?.removed_lines).toBe(0);
  });
});
