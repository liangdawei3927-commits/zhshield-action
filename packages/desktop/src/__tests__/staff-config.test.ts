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

import {
  DEFAULT_INDEX_MAX_LINES,
  DEFAULT_INTERVENTION_ENABLED,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_TOKENS,
  DEFAULT_SITUATION_ENABLED,
  loadStaffConfig,
} from '../../electron/ipc/staff-config';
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

function writeRetrievalArchive(): void {
  mkdirSync(join(archiveRoot(), 'profile'), { recursive: true });
  writeFileSync(
    join(archiveRoot(), 'index.md'),
    [
      '# 索引',
      '',
      '## 2026-11',
      '',
      '- 11-09 `responsibility-boundary` 门禁只管放行，不兼巡检 → judgment-log#2026-11-09-responsibility-boundary 【回溯】',
    ].join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(archiveRoot(), 'profile', 'judgment-log.md'),
    [
      '# 判断日志',
      '',
      '### 2026-11-09 · 门禁该不该常驻',
      '',
      '- 场景：门禁系统首页是「一键扫描」按钮',
      '- 判断：门禁应常驻运行，不是一键扫描',
      '- 标签：responsibility-boundary',
      '- origin: retro',
    ].join('\n') + '\n',
    'utf8',
  );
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
      maxEntries: DEFAULT_MAX_ENTRIES,
      maxTokens: DEFAULT_MAX_TOKENS,
      situationEnabled: DEFAULT_SITUATION_ENABLED,
      interventionEnabled: DEFAULT_INTERVENTION_ENABLED,
    });
    expect((await loadStaffConfig(archiveRoot())).indexMaxLines).toBe(DEFAULT_INDEX_MAX_LINES);
  });

  it('S3：intervention.enabled 缺省 true，显式 false 生效，脏值回落 true', async () => {
    expect((await loadStaffConfig(archiveRoot())).interventionEnabled).toBe(true);

    writeConfig({ intervention: { enabled: false } });
    expect((await loadStaffConfig(archiveRoot())).interventionEnabled).toBe(false);

    writeConfig({ intervention: { enabled: 'false' } });
    expect((await loadStaffConfig(archiveRoot())).interventionEnabled).toBe(true);
  });

  it('S1.5：situation.enabled 缺省 true，显式 false 生效，脏值（字符串）回落 true', async () => {
    // 缺文件：默认开（态势卡是 S1 的主交付，默认关等于功能没上）
    expect((await loadStaffConfig(archiveRoot())).situationEnabled).toBe(true);

    writeConfig({ situation: { enabled: false } });
    expect((await loadStaffConfig(archiveRoot())).situationEnabled).toBe(false);

    // 脏值必须回落默认，而不是被 Boolean("false") 静默当成 true —— 那会让
    // 「关了但还在发」成为最难排查的一类失效
    writeConfig({ situation: { enabled: 'false' } });
    expect((await loadStaffConfig(archiveRoot())).situationEnabled).toBe(true);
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

  it('A1：没有正文时，injection 参数不改变索引；intervention 仍未被消费', async () => {
    writeIndex(10);
    writeConfig({
      ledger: { indexMaxLines: 200 },
      // maxEntries/maxTokens 已在 A1 接入，但没有 judgment-log 时不应影响索引
      injection: { maxEntries: 1, maxTokens: 1, order: ['x'] },
      intervention: { auto: true },
    });

    const mem = await readStaffMemory();
    expect(mem.truncated).toBe(false);
    // 若是被 maxEntries=1 截过，这里就只剩第 1 条
    expect(mem.content).toContain('第 10 条判断');
  });

  it('A1：injection.maxEntries / maxTokens 被读取，并按合理区间归一', async () => {
    writeConfig({ injection: { maxEntries: 2, maxTokens: 300 } });
    const cfg = await loadStaffConfig(archiveRoot());
    expect(cfg.maxEntries).toBe(2);
    expect(cfg.maxTokens).toBe(300);

    writeConfig({ injection: { maxEntries: 0, maxTokens: 50 } });
    const clamped = await loadStaffConfig(archiveRoot());
    expect(clamped.maxEntries).toBe(1);
    expect(clamped.maxTokens).toBe(100);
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

  it('A1：带 query 时追加相关正文，不带 query 仍只注入索引', async () => {
    writeRetrievalArchive();

    const without = await readStaffMemory();
    expect(without.content).not.toContain('本轮相关档案正文');
    expect(without.bodyEntries).toBe(0);

    const withQuery = await readStaffMemory('门禁');
    expect(withQuery.bodyEntries).toBe(1);
    expect(withQuery.content).toContain('## 本轮相关档案正文');
    expect(withQuery.content).toContain('门禁应常驻运行');
  });

  it('hasEntries 只认真实判断条目，不把索引行数当档案', async () => {
    writeIndex(3);
    expect((await readStaffMemory()).hasEntries).toBe(false);

    writeRetrievalArchive();
    expect((await readStaffMemory()).hasEntries).toBe(true);
  });

  it('索引没有条目但正文有 ID 时仍算已有档案', async () => {
    mkdirSync(join(archiveRoot(), 'profile'), { recursive: true });
    writeFileSync(join(archiveRoot(), 'index.md'), '# 索引\n', 'utf8');
    writeFileSync(
      join(archiveRoot(), 'profile', 'judgment-log.md'),
      '# 判断日志\n\n- ID：2026-12-01-old\n',
      'utf8',
    );
    expect((await readStaffMemory()).hasEntries).toBe(true);
  });

  it('旧档案只有 ### 条目、没有稳定 ID 时也算已有档案', async () => {
    mkdirSync(join(archiveRoot(), 'profile'), { recursive: true });
    writeFileSync(join(archiveRoot(), 'index.md'), '# 索引\n', 'utf8');
    writeFileSync(
      join(archiveRoot(), 'profile', 'judgment-log.md'),
      '# 判断日志\n\n### 2026-11-09 · 门禁该不该常驻\n\n- 判断：应该常驻\n',
      'utf8',
    );
    expect((await readStaffMemory()).hasEntries).toBe(true);
  });
});
