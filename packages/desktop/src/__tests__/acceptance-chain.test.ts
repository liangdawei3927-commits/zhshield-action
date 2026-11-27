/**
 * 验收链路端到端（指纹集 → HistoryRow → 结论）。
 *
 * 补的空洞：既有 verdict 单测用**手造 HistoryRow**，历史逻辑单测用**手造指纹**，
 * 没有一条从「真实格式的指纹集」一路走到结论。卡片长时间不被看见，正是各段都绿、
 * 链路却不成立 —— 单段测试无法发现这类断裂。
 *
 * 数据内联（不读磁盘种子文件）：测试要能在干净克隆与 CI 上跑。
 */
import { describe, expect, it } from 'vitest';
import { buildHistoryRows } from '../pages/domain-history-logic';
import { deriveVerdict } from '../pages/acceptance-verdict';
import type { DomainScanRecordData } from '../types/electron';

function rec(
  scanId: string,
  scannedAt: string,
  fingerprints: string[],
  total = fingerprints.length,
): DomainScanRecordData {
  return {
    scanId,
    domain: 'inspect',
    scannedAt,
    recordedAt: scannedAt,
    score: 60,
    total,
    error: 0,
    warning: total,
    info: 0,
    fingerprintsHash: `h-${scanId}`,
    severityApplicable: true,
    fingerprints,
  } as DomainScanRecordData;
}

/** 新 → 旧 */
const RECORDS: DomainScanRecordData[] = [
  rec('after', '2026-11-23T10:00:00.000Z', [
    'type-error:src/pages/GarbagePage.tsx:130', // 上一轮是 :126，仅行号位移 → 不算修复
    'null-safety:src/pages/DependencyPage.tsx:210', // 未修
    'strict-mode:src/pages/GuardPage.tsx:1', // 新增
  ]),
  rec('before', '2026-11-22T10:00:00.000Z', [
    'type-error:src/pages/GarbagePage.tsx:126',
    'type-error:src/pages/GarbagePage.tsx:165', // 真修好
    'null-safety:src/pages/DependencyPage.tsx:210',
  ]),
];

describe('验收链路：指纹集 → HistoryRow → 结论', () => {
  it('行号位移不算修复；真修 1 条；新增 1 条', () => {
    const latest = buildHistoryRows(RECORDS)[0]!;
    expect(latest.added).toBe(1);
    expect(latest.removed).toBe(1);
    expect(latest.persisting).toBe(2);
  });

  it('有新增 → regressed（红），压过「也修好了 1 条」', () => {
    const meta = deriveVerdict(buildHistoryRows(RECORDS)[0]!);
    expect(meta.verdict).toBe('regressed');
    expect(meta.tone).toBe('danger');
  });

  it('只做行号位移（缺陷全在）→ not regressed 但 persisting 满额，判为 stale 而非 fixed', () => {
    const shifted: DomainScanRecordData[] = [
      rec('s2', '2026-11-23T10:00:00.000Z', ['type-error:src/a.ts:99']),
      rec('s1', '2026-11-22T10:00:00.000Z', ['type-error:src/a.ts:10']),
    ];
    const latest = buildHistoryRows(shifted)[0]!;
    expect(latest.removed).toBe(0);
    expect(latest.added).toBe(0);
    expect(latest.persisting).toBe(1);
    expect(deriveVerdict(latest).verdict).toBe('stale');
  });
});
