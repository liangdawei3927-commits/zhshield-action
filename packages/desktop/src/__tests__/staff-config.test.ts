/**
 * 档案配置只读「真正生效的字段」（24 号稿 R1）。
 *
 * ## 为什么这条值得单独测
 *
 * `config.json` 里有一整套参数，但 2026-12-03 核对发现没有一行代码读它 ——
 * 维护者翻到那份配置会以为闸都在，实际是整份 `index.md` 全文注入。这类
 * 「声明了但没接」的字段最危险：它不会报错，只会让人把错误的假设当成事实。
 *
 * 所以这里钉两件事：
 * 1. 声明生效的那个字段（`ledger.indexMaxLines`）**真的**改变注入结果；
 * 2. 尚未消费的字段**真的**不改变注入结果 —— 否则 R1 只是换了个假象。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hoisted = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => (key === 'userData' ? hoisted.userData : hoisted.userData),
  },
}));

import { DEFAULT_INDEX_MAX_LINES, loadStaffConfig } from '../../electron/ipc/staff-config';
import { readStaffMemory } from '../../electron/ipc/staff-session-opts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zh-staff-config-'));
  hoisted.userData = root;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 档案根：`chiefOfStaffDir()` 落在 `<userData>/chief-of-staff` */
function archiveRoot(): string {
  return join(root, 'chief-of-staff');
}

function writeIndex(lines: number): void {
  mkdirSync(archiveRoot(), { recursive: true });
  const body = Array.from({ length: lines }, (_, i) => `- 第 ${i + 1} 条判断`).join('\n');
  writeFileSync(join(archiveRoot(), 'index.md'), `${body}\n`, 'utf8');
}

function writeConfig(cfg: unknown): void {
  mkdirSync(archiveRoot(), { recursive: true });
  writeFileSync(
    join(archiveRoot(), 'config.json'),
    typeof cfg === 'string' ? cfg : JSON.stringify(cfg),
    'utf8',
  );
}

describe('loadStaffConfig：读不到就回落默认，绝不抛错', () => {
  it('T-R1-1 缺文件时用默认上限', async () => {
    expect((await loadStaffConfig(archiveRoot())).indexMaxLines).toBe(DEFAULT_INDEX_MAX_LINES);
  });

  it('T-R1-2 非法 JSON 不抛错，回落默认', async () => {
    writeConfig('{ 这不是 JSON');
    await expect(loadStaffConfig(archiveRoot())).resolves.toEqual({
      indexMaxLines: DEFAULT_INDEX_MAX_LINES,
    });
    expect((await loadStaffConfig(archiveRoot())).indexMaxLines).toBe(DEFAULT_INDEX_MAX_LINES);
  });

  it('脏值（负数 / 字符串 / NaN）逐字段回落，不把注入截成 0 行', async () => {
    writeConfig({ ledger: { indexMaxLines: -5 } });
    expect((await loadStaffConfig(archiveRoot())).indexMaxLines).toBe(1);
    writeConfig({ ledger: { indexMaxLines: '80' } });
    expect((await loadStaffConfig(archiveRoot())).indexMaxLines).toBe(DEFAULT_INDEX_MAX_LINES);
  });
});

describe('readStaffMemory：生效字段真的改变注入结果', () => {
  it('T-R1-3 indexMaxLines 截断，并带上「不是全量」的说明', async () => {
    writeIndex(10);
    writeConfig({ ledger: { indexMaxLines: 3 } });

    const mem = await readStaffMemory();

    expect(mem.truncated).toBe(true);
    expect(mem.maxLines).toBe(3);
    expect(mem.missing).toBe(false);
    // 只留前 3 行
    expect(mem.content).toContain('第 1 条判断');
    expect(mem.content).toContain('第 3 条判断');
    expect(mem.content).not.toContain('第 4 条判断');
    // 模型必须知道「你看到的不是全量」，否则会把残缺索引当成全部
    expect(mem.content).toContain('已截断');
  });

  it('未超限时不截断、不加说明', async () => {
    writeIndex(3);
    writeConfig({ ledger: { indexMaxLines: 3 } });

    const mem = await readStaffMemory();
    expect(mem.truncated).toBe(false);
    expect(mem.content).not.toContain('已截断');
  });

  it('T-R1-4 未消费的字段不改变注入内容（防止换个假象）', async () => {
    writeIndex(10);
    writeConfig({
      ledger: { indexMaxLines: 200 },
      // 这些都是「声明了但没接」的参数：本稿刻意不读
      injection: { maxEntries: 1, maxTokens: 1, order: ['x'] },
      intervention: { auto: true },
    });

    const mem = await readStaffMemory();
    expect(mem.truncated).toBe(false);
    // 若是被 maxEntries=1 截过，这里就只剩第 1 条
    expect(mem.content).toContain('第 10 条判断');
  });

  it('索引缺失时报 missing，且内容为空串（提示词逐字不变）', async () => {
    const mem = await readStaffMemory();
    expect(mem.missing).toBe(true);
    expect(mem.content).toBe('');
  });

  it('索引是空文件时同样算 missing：空档案与读不到档案对用户是一回事', async () => {
    writeIndex(0);
    writeFileSync(join(archiveRoot(), 'index.md'), '   \n\n', 'utf8');
    expect((await readStaffMemory()).missing).toBe(true);
  });
});
