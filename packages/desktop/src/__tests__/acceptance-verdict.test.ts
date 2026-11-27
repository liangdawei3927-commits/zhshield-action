/**
 * 验收结论推导（acceptance-verdict.ts）的单测。
 *
 * 这是整张卡片最要命的部分：结论错了，用户会带着新引入的缺陷收工。
 * 逻辑已从组件里抽出，故可在 node 环境直接覆盖全部分支
 *（组件自身依赖 IPC 取数，无法在单测里造出「有基线」的渲染）。
 */
import { describe, expect, it } from 'vitest';
import { deriveVerdict, VERDICT_TONE_COLOR } from '../pages/acceptance-verdict';
import type { HistoryRow } from '../pages/domain-history-logic';
import type { DomainScanRecordData } from '../types/electron';

function row(over: Partial<HistoryRow> & { total?: number } = {}): HistoryRow {
  const record = {
    scanId: 's',
    domain: 'refactor',
    scannedAt: '2026-11-23T10:00:00.000Z',
    recordedAt: '2026-11-23T10:00:00.000Z',
    score: 80,
    total: over.total ?? 3,
    error: 0,
    warning: 3,
    info: 0,
    fingerprintsHash: 'h',
    fingerprints: [],
  } as DomainScanRecordData;
  return { record, added: 0, removed: 0, persisting: 3, scoreDelta: null, totalDelta: 0, ...over } as HistoryRow;
}

describe('deriveVerdict — 优先级', () => {
  it('有新增 → regressed，且压过「有修复」（修 3 又进 3 必须是红）', () => {
    const meta = deriveVerdict(row({ added: 3, removed: 3, persisting: 2 }));
    expect(meta.verdict).toBe('regressed');
    expect(meta.tone).toBe('danger');
    expect(meta.vars).toEqual({ added: 3, removed: 3 });
  });

  it('新增 1 项也要报 red（不因数量小就放过）', () => {
    expect(deriveVerdict(row({ added: 1, removed: 10, persisting: 0 })).verdict).toBe('regressed');
  });

  it('全部消除且无新增 → fixed', () => {
    const meta = deriveVerdict(row({ added: 0, removed: 5, persisting: 0, total: 0 }));
    expect(meta.verdict).toBe('fixed');
    expect(meta.tone).toBe('success');
  });

  it('消除一部分仍有遗留 → progress', () => {
    const meta = deriveVerdict(row({ added: 0, removed: 2, persisting: 1, total: 1 }));
    expect(meta.verdict).toBe('progress');
    expect(meta.tone).toBe('warning');
  });

  it('零问题 → clean', () => {
    expect(deriveVerdict(row({ added: 0, removed: 0, persisting: 0, total: 0 })).verdict).toBe('clean');
  });

  it('问题数没变 → stale，绝不能给 success 色', () => {
    const meta = deriveVerdict(row({ added: 0, removed: 0, persisting: 3, total: 3 }));
    expect(meta.verdict).toBe('stale');
    expect(meta.tone).not.toBe('success');
  });
});

describe('deriveVerdict — 边界', () => {
  it('fixed 必须早于 progress：removed>0 且无遗留不能算「部分修复」', () => {
    expect(deriveVerdict(row({ added: 0, removed: 1, persisting: 0, total: 0 })).verdict).toBe('fixed');
  });

  it('regressed 必须早于 fixed：哪怕遗留清零，只要有新增就报 regressed', () => {
    expect(deriveVerdict(row({ added: 2, removed: 9, persisting: 0, total: 2 })).verdict).toBe('regressed');
  });

  it('hint 插值变量齐全（用于 i18n 文案替换，缺了会渲染出裸占位符）', () => {
    expect(deriveVerdict(row({ added: 1, removed: 2 })).vars).toMatchObject({ added: 1, removed: 2 });
    expect(deriveVerdict(row({ removed: 1, persisting: 2 })).vars).toMatchObject({
      removed: 1,
      persisting: 2,
    });
    expect(deriveVerdict(row({ persisting: 7 })).vars).toMatchObject({ persisting: 7 });
  });
});

describe('VERDICT_TONE_COLOR', () => {
  it('四种语义色都有映射，且互不相同', () => {
    const values = Object.values(VERDICT_TONE_COLOR);
    expect(values).toHaveLength(4);
    expect(new Set(values).size).toBe(4);
  });
});
