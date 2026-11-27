/**
 * 验收卡片的结论推导逻辑（acceptance-verdict.ts）。
 *
 * 从 AcceptanceCard.tsx 抽出的原因：组件自己 `useDomainHistory` 取数，
 * 在 node 环境（无真实 DOM、无 IPC）无法渲染出「有基线」的分支 ——
 * 判定逻辑若留在组件里就没法在单测里覆盖，而结论正确与否恰恰是最要命的部分
 *（把「有新增问题」渲染成绿色通过，用户就会带着新缺陷收工）。
 *
 * 判据与 `zhshield accept` / MCP verifyAcceptance 同源：
 * 按 (文件, 规则) 条目计数比对，不含行列（见 domain-history-logic 的 fingerprintGroupKey）。
 */
import type { HistoryRow } from './domain-history-logic';

/** 结论等级：决定配色与文案。顺序即严重度（regressed 最需要注意） */
export type Verdict = 'fixed' | 'progress' | 'regressed' | 'clean' | 'stale';

export interface VerdictMeta {
  verdict: Verdict;
  /** i18n key 后缀（页面从 page.acceptance.verdict.<key> 取文案） */
  labelKey: Verdict;
  /** i18n key 后缀（页面从 page.acceptance.hint.<key> 取文案） */
  hintKey: Verdict;
  /**
   * 配色 token 名：danger / success / warning / muted。
   * 不直接返回 `rgb(var(--zh-xxx))` 字符串 —— 那会把样式细节渗进纯逻辑，
   * 也让测试只能断言长串 CSS 而非语义。
   */
  tone: 'danger' | 'success' | 'warning' | 'muted';
  /** 用于插值的数量，供 hint 文案替换 */
  vars: Record<string, number>;
}

/**
 * 由一行历史记录推导验收结论。
 *
 * 优先级（不可调换）：regressed > fixed > progress > clean > stale。
 *
 * 「恶化」必须压过「有修复」：一次「修 3 条、又新进 3 条」的改动，
 * 若被绿色修复文案盖住，用户就看不到自己刚引入的风险。
 *
 * 「fixed」必须先于「progress」：removed>0 且 persisting===0 是完全修复；
 * 只有在还有遗留时才降级为部分修复。
 */
export function deriveVerdict(row: HistoryRow): VerdictMeta {
  const { added, removed, persisting } = row;

  if (added > 0) {
    return {
      verdict: 'regressed',
      labelKey: 'regressed',
      hintKey: 'regressed',
      tone: 'danger',
      vars: { added, removed },
    };
  }
  if (removed > 0 && persisting === 0) {
    return {
      verdict: 'fixed',
      labelKey: 'fixed',
      hintKey: 'fixed',
      tone: 'success',
      vars: { removed },
    };
  }
  if (removed > 0) {
    return {
      verdict: 'progress',
      labelKey: 'progress',
      hintKey: 'progress',
      tone: 'warning',
      vars: { removed, persisting },
    };
  }
  if (persisting === 0) {
    return {
      verdict: 'clean',
      labelKey: 'clean',
      hintKey: 'clean',
      tone: 'success',
      vars: {},
    };
  }
  return {
    verdict: 'stale',
    labelKey: 'stale',
    hintKey: 'stale',
    tone: 'muted',
    vars: { persisting },
  };
}

/** tone → CSS 变量（渲染层专用；纯逻辑只给语义名） */
export const VERDICT_TONE_COLOR: Readonly<Record<VerdictMeta['tone'], string>> = {
  danger: 'rgb(var(--zh-danger))',
  success: 'rgb(var(--zh-success))',
  warning: 'rgb(var(--zh-warning))',
  muted: 'rgb(var(--zh-muted))',
};
