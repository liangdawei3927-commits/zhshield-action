/**
 * 验收闭环服务端支撑的单测（zhshield-acceptance.ts）。
 *
 * 这个模块是 MCP 工具 beginAcceptance / verifyAcceptance 的落盘层，测它的价值在于：
 * 快照结构与路径约定一旦漂移，闭环会以「stdout 为空、退出码 1」这种极难定位的方式失败
 *（实测踩过：把带包装的快照直接喂给 accept --before，accept 读不到 issues）。
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  baselineReportPath,
  buildNextAction,
  readSnapshot,
  saveScanReport,
  scanReportPath,
  snapshotPath,
  writeSnapshot,
} from '../../electron/zhshield-acceptance';
import type { AcceptanceReport, RefactorReport } from '../../electron/zhshield-acceptance';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'acceptance-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const REPORT: RefactorReport = {
  projectRoot: '/proj',
  scannedFiles: 2,
  skippedFiles: [],
  files: [{ filePath: '/proj/src/a.ts', smells: [{ ruleId: 'duplicated-code' }] }],
};

const TARGETS = [{ file: 'src/a.ts', ruleId: 'duplicated-code' }];

describe('快照读写', () => {
  it('写入后能读回，且同时产出裸报告供 accept --before 使用', async () => {
    const snap = await writeSnapshot(dir, TARGETS, REPORT);
    expect(snap.version).toBe(1);
    expect(snap.targets).toEqual(TARGETS);

    const readBack = await readSnapshot(dir);
    expect(readBack?.targets).toEqual(TARGETS);
    expect(readBack?.report.scannedFiles).toBe(2);

    // 裸报告必须是**没有包装**的 RefactorReport：accept 按 RefactorReport 解析，
    // 喂包装结构会导致读不到 issues（stdout 为空、exit 1）
    const raw = JSON.parse(await readFile(baselineReportPath(dir), 'utf-8')) as Record<string, unknown>;
    expect(Array.isArray(raw.files)).toBe(true);
    expect(raw.targets).toBeUndefined();
    expect(raw.version).toBeUndefined();
  });

  it('快照路径落在 .zhshield/acceptance 下', () => {
    expect(snapshotPath(dir)).toContain(join('.zhshield', 'acceptance', 'baseline.json'));
    expect(baselineReportPath(dir)).toContain('baseline-report.json');
    expect(scanReportPath(dir)).toContain('scan.json');
  });

  it('skipFiles 证据随快照保留（判定「扫过没扫过」的前提）', async () => {
    await writeSnapshot(dir, TARGETS, { ...REPORT, skippedFiles: ['src/broken.ts'] });
    const readBack = await readSnapshot(dir);
    expect(readBack?.report.skippedFiles).toEqual(['src/broken.ts']);
  });
});

describe('readSnapshot — 拒绝半截快照', () => {
  it('文件不存在返回 null', async () => {
    expect(await readSnapshot(dir)).toBeNull();
  });

  it('JSON 损坏返回 null（不抛异常打断 MCP）', async () => {
    await writeSnapshot(dir, TARGETS, REPORT);
    await writeFile(snapshotPath(dir), '{ 坏掉的 json', 'utf-8');
    expect(await readSnapshot(dir)).toBeNull();
  });

  it('版本不符返回 null', async () => {
    await writeSnapshot(dir, TARGETS, REPORT);
    const snap = JSON.parse(await readFile(snapshotPath(dir), 'utf-8')) as Record<string, unknown>;
    await writeFile(snapshotPath(dir), JSON.stringify({ ...snap, version: 99 }), 'utf-8');
    expect(await readSnapshot(dir)).toBeNull();
  });

  it('缺 targets 返回 null', async () => {
    await writeSnapshot(dir, TARGETS, REPORT);
    const snap = JSON.parse(await readFile(snapshotPath(dir), 'utf-8')) as Record<string, unknown>;
    delete snap.targets;
    await writeFile(snapshotPath(dir), JSON.stringify(snap), 'utf-8');
    expect(await readSnapshot(dir)).toBeNull();
  });
});

describe('saveScanReport', () => {
  it('写出合法 JSON 并返回路径', async () => {
    const p = await saveScanReport(dir, REPORT);
    expect(p).toBe(scanReportPath(dir));
    const parsed = JSON.parse(await readFile(p, 'utf-8')) as RefactorReport;
    expect(parsed.files).toHaveLength(1);
  });
});

describe('buildNextAction — 不通过时必须给出可执行指令', () => {
  function verdict(partial: Partial<AcceptanceReport>): AcceptanceReport {
    return {
      mode: 'target',
      passed: false,
      results: [],
      ...partial,
    } as AcceptanceReport;
  }

  it('通过时明确结束', () => {
    const text = buildNextAction(verdict({ passed: true }));
    expect(text).toContain('验收通过');
  });

  it('unresolved 时点名文件与规则，并提醒改行号/重命名不算修复', () => {
    const text = buildNextAction(
      verdict({
        results: [
          {
            verdict: 'unresolved',
            file: 'src/a.ts',
            ruleId: 'duplicated-code',
            before: 1,
            after: 1,
            reason: '条目数仍为 1',
          },
        ],
      }),
    );
    expect(text).toContain('src/a.ts');
    expect(text).toContain('duplicated-code');
    expect(text).toContain('行号');
  });

  it('inconclusive 与 unresolved 分开表述（前者不该靠重试解决）', () => {
    const text = buildNextAction(
      verdict({
        results: [
          {
            verdict: 'inconclusive',
            file: 'src/b.ts',
            ruleId: 'long-method',
            before: 0,
            after: 0,
            reason: '报告未记录 skippedFiles',
          },
        ],
      }),
    );
    expect(text).toContain('证据不足');
    expect(text).toContain('不应反复重试');
  });

  it('趋势模式通过时明确说明「不代表已修复」', () => {
    const text = buildNextAction(verdict({ mode: 'trend', passed: true }));
    expect(text).toContain('不代表');
  });
});
