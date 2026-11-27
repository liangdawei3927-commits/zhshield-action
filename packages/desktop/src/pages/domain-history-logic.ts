/**
 * 历史记录展示层纯逻辑（无 React、无 IO，便于单测）。
 *
 * 为什么放在渲染层重算 diff、而不是主进程存好：
 * 指纹集本来就随每条记录落盘，diff 是一次集合运算（几百条量级），
 * 放在展示层算的好处是「改对比口径不需要重写历史文件」。
 * 主进程只在需要跨设备/跨版本对比时才需要持久化 diff 结果。
 *
 * ── 口径（2026-11-23 修正）：按 (文件, 规则) 计数，不按指纹集合 ──
 * 原始指纹形如 `duplicated-code:/abs/src/a.ts:2`，**含行号**（见 domain-history.ts
 * 顶部注释）。按指纹集合做 diff 时，行号一变就被算成「旧的修好 + 新的新增」。
 *
 * 实测（同一缺陷、仅在其上方插入 2 行 import）：
 *   旧: duplicated-code:src/a.ts:2
 *   新: duplicated-code:src/a.ts:4
 *   → added=1, removed=1, persisting=0
 * 即：一个没修的缺陷，被报成「修复 1 项 + 新增 1 项 + 无遗留」。三项全错。
 *
 * 因此改为与 @zh/refactor 的验收同一口径：把指纹截到 `规则:相对路径` 后计数比较。
 * 行号位移、重复指纹都不再影响结论；同一 (文件,规则) 的多条按条数计。
 */

import type { DomainScanRecordData } from '../types/electron';

/**
 * 把原始指纹收敛成「与行号无关」的计数键：`规则:相对路径`。
 *
 * 指纹格式为 `规则:路径:行号`（路径可能含 `:`？不会 —— 调用方已在
 * domain-history.ts 的 normalizeFingerprint 里剥掉项目绝对前缀，剩下相对路径）。
 * 这里只做「去掉尾部行号」这一件事，不做任何路径归一化：上游已经把路径相对化了，
 * 改得越多越容易与快照里那份对不上。
 *
 * 无行号的指纹（如 jscpd 的 `jscpd:0:file:lines`、垃圾清理的 `type:path:reason`）
 * 原样返回 —— 它们本身不含行号，截断反而会把不同问题并成一个。
 */
export function fingerprintGroupKey(fingerprint: string): string {
  if (!fingerprint) return '';
  const parts = fingerprint.split(':');
  // 末段是纯数字才认定是行号；否则说明这条指纹没有行号
  const last = parts[parts.length - 1] ?? '';
  if (parts.length > 1 && /^\d+$/.test(last)) {
    return parts.slice(0, -1).join(':');
  }
  return fingerprint;
}

/** 一行历史记录 + 相对「上一次」的变化 */
export interface HistoryRow {
  record: DomainScanRecordData;
  /** 本次新增的问题（上一条没有、这条有） */
  added: number;
  /** 本次修复的问题（上一条有、这条没有） */
  removed: number;
  /** 仍然存在的问题数 */
  persisting: number;
  /** 分数变化；任一侧无分数（该域不出分）→ null，不当作 0 处理 */
  scoreDelta: number | null;
  /** 问题总数变化 */
  totalDelta: number;
}

/**
 * 把「新→旧」的记录数组转成带变化的行。
 *
 * 最后一条（最早的一次）没有更早的记录可比 → added/removed 记 0，
 * scoreDelta 为 null —— 首次扫描不编造涨跌。
 */
export function buildHistoryRows(records: readonly DomainScanRecordData[]): HistoryRow[] {
  return records.map((record, index) => {
    const previous = records[index + 1] ?? null;
    if (!previous) {
      return {
        record,
        added: 0,
        removed: 0,
        persisting: record.fingerprints.length,
        scoreDelta: null,
        totalDelta: 0,
      };
    }

    // 按 (规则, 相对路径) 计数比较：行号位移不会让同一问题变成「修复+新增」
    const current = countByGroup(record.fingerprints);
    const before = countByGroup(previous.fingerprints);
    let added = 0;
    let removed = 0;
    let persisting = 0;
    for (const [key, curCount] of current) {
      const prevCount = before.get(key) ?? 0;
      persisting += Math.min(curCount, prevCount);
      if (curCount > prevCount) added += curCount - prevCount;
    }
    for (const [key, prevCount] of before) {
      const curCount = current.get(key) ?? 0;
      if (prevCount > curCount) removed += prevCount - curCount;
    }

    const scoreDelta =
      record.score !== null && previous.score !== null
        ? Math.round((record.score - previous.score) * 10) / 10
        : null;
    return {
      record,
      added,
      removed,
      persisting,
      scoreDelta,
      totalDelta: record.total - previous.total,
    };
  });
}

/** 把指纹集压成 `分组键 -> 条数`；同组多条按条数计（重复指纹不会塌成一条） */
function countByGroup(fingerprints: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const fingerprint of fingerprints) {
    const key = fingerprintGroupKey(fingerprint);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** 变化方向（用于配色）：up=分数涨、down=跌、flat=持平/无基线 */
export function deltaDirection(delta: number | null): 'up' | 'down' | 'flat' {
  if (delta === null || delta === 0) return 'flat';
  return delta > 0 ? 'up' : 'down';
}
