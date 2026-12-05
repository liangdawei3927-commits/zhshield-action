/**
 * 每轮改动的行数统计（25 号稿 §六 A5）。
 *
 * ## 为什么这几条要单独钉
 *
 * 行数是**给用户看的数字**，错了不会报错、不会崩，只会让卡片撒谎：
 *
 * - 「重写整个文件」用行数差算出来是 `+0 −0`，用户会以为这一轮什么都没改
 * - 二进制文件被当文本切行，会给出一个毫无意义的数字
 * - 创建的文件按 `"a\nb\n".split('\n')` 会多数一行
 * - 轮前没备份的修改，硬算就是在猜
 *
 * 所以这里一半是纯函数边界，一半是拿真临时目录 + 真备份结构跑。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachLineCounts, countLineDiff } from '../../electron/ipc/chat-round-lines';
import type { LedgerEntry, RoundCapture } from '../../electron/ipc/chat-write-ledger';

describe('countLineDiff', () => {
  it('新增文件：全部算加', () => {
    expect(countLineDiff('', 'a\nb\nc\n')).toEqual({ added: 3, removed: 0 });
  });

  it('删空文件：全部算删', () => {
    expect(countLineDiff('a\nb\n', '')).toEqual({ added: 0, removed: 2 });
  });

  it('中间插入两行：加 2 删 0', () => {
    expect(countLineDiff('a\nb\n', 'a\nx\ny\nb\n')).toEqual({ added: 2, removed: 0 });
  });

  it('改一行：加 1 删 1', () => {
    expect(countLineDiff('a\nb\nc\n', 'a\nB\nc\n')).toEqual({ added: 1, removed: 1 });
  });

  it('整体重写但行数相同：不是 +0 −0（这正是行数差算错的那种）', () => {
    const before = 'one\ntwo\nthree\n';
    const after = 'alpha\nbeta\ngamma\n';
    expect(countLineDiff(before, after)).toEqual({ added: 3, removed: 3 });
  });

  it('内容完全没变：加 0 删 0', () => {
    expect(countLineDiff('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
  });

  it('末尾换行差异只算一行', () => {
    // "a\nb" 与 "a\nb\n" 是同一份内容，多出来的那个空行不算改动
    expect(countLineDiff('a\nb', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
  });

  it('行数超过阈值时返回 null（不把主进程拖垮）', () => {
    const huge = Array.from({ length: 20_001 }, (_, i) => `line${i}`).join('\n');
    expect(countLineDiff(huge, huge)).toBeNull();
  });
});

describe('attachLineCounts（真备份目录）', () => {
  let dir: string;
  let capture: RoundCapture;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zh-round-lines-'));
    capture = {
      roundId: 'round-1',
      projectPath: dir,
      baseCommit: null,
      before: [],
      // 备份文件名按 `backupNameOf` 的口径（整条路径 encodeURIComponent）
      backups: { 'src/mod.ts': 'src%2Fmod.ts', 'src/gone.ts': 'src%2Fgone.ts' },
      unavailableReason: null,
    };
    mkdirSync(join(dir, '.zhshield', 'chat-ledgers', 'round-1', 'files'), { recursive: true });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function writeBackup(name: string, text: string): void {
    writeFileSync(join(dir, '.zhshield', 'chat-ledgers', 'round-1', 'files', name), text);
  }

  function writeCurrent(rel: string, text: string | Buffer): void {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }

  const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({
    path: 'src/mod.ts',
    changeKind: 'modified',
    dirtyBefore: false,
    backupRel: 'src%2Fmod.ts',
    ...over,
  });

  it('修改：拿备份与当前比，加删都对', async () => {
    writeBackup('src%2Fmod.ts', 'a\nb\nc\n');
    writeCurrent('src/mod.ts', 'a\nb\nc\nd\ne\n');

    const [out] = await attachLineCounts(capture, [entry({})]);
    expect(out?.addedLines).toBe(2);
    expect(out?.removedLines).toBe(0);
  });

  it('新建：当前文件的行数，末尾换行不多算一行', async () => {
    writeCurrent('src/new.ts', 'x\ny\n');

    const [out] = await attachLineCounts(capture, [
      entry({ path: 'src/new.ts', changeKind: 'created', backupRel: null }),
    ]);
    expect(out?.addedLines).toBe(2);
    expect(out?.removedLines).toBe(0);
  });

  it('删除：备份里的行数', async () => {
    writeBackup('src%2Fgone.ts', 'one\ntwo\nthree\n');

    const [out] = await attachLineCounts(capture, [
      entry({ path: 'src/gone.ts', changeKind: 'deleted', backupRel: 'src%2Fgone.ts' }),
    ]);
    expect(out?.addedLines).toBe(0);
    expect(out?.removedLines).toBe(3);
  });

  it('二进制文件（含 NUL）：两列都留空，不猜', async () => {
    writeBackup('src%2Fmod.ts', 'text\n');
    writeCurrent('src/mod.ts', Buffer.from([0x61, 0x00, 0x62]));

    const [out] = await attachLineCounts(capture, [entry({})]);
    expect(out?.addedLines).toBeUndefined();
    expect(out?.removedLines).toBeUndefined();
  });

  it('轮前没备份的修改：留空（无从对比，不猜）', async () => {
    writeCurrent('src/mod.ts', 'whatever\n');

    const [out] = await attachLineCounts(capture, [entry({ backupRel: null })]);
    expect(out?.addedLines).toBeUndefined();
    expect(out?.removedLines).toBeUndefined();
  });

  it('轮后文件已被删掉的修改：留空', async () => {
    writeBackup('src%2Fmod.ts', 'a\n');
    // 当前文件不存在

    const [out] = await attachLineCounts(capture, [entry({})]);
    expect(out?.addedLines).toBeUndefined();
  });

  it('一个测不出来不影响其他文件', async () => {
    writeBackup('src%2Fmod.ts', 'text\n');
    writeCurrent('src/mod.ts', Buffer.from([0x00, 0x01]));
    writeCurrent('src/new.ts', 'x\n');

    const out = await attachLineCounts(capture, [
      entry({}),
      entry({ path: 'src/new.ts', changeKind: 'created', backupRel: null }),
    ]);
    expect(out[0]?.addedLines).toBeUndefined();
    expect(out[1]?.addedLines).toBe(1);
  });

  it('空列表直接返回空，不去读磁盘', async () => {
    expect(await attachLineCounts(capture, [])).toEqual([]);
  });
});
