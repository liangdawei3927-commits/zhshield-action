/**
 * 主张徽标的视图模型（M1 第 4 刀，UI 层纯逻辑）。
 *
 * ## 为什么提成纯函数而不是写在 JSX 里
 *
 * 本仓没有 `@testing-library/react`，交互态测不到（见 `round-card-sync.test` 的说明）。
 * 把「某条消息是不是一条被跟踪的主张、处于什么态、该显示什么字」抽成纯函数后，
 * 这些都能直接断言，不必为了测一个徽标引入新依赖。
 *
 * ## 只有两态、绝不出绿
 *
 * 与 `discussion-state` 一致：只 `unchecked`（未校验）/ `challenged`（待判定）。
 * 「站住（绿）」要 M2 达标判定，这里绝不产出，免得界面先谎称「已站住」。
 */
import type { DiscussionState } from './discussion-contract';

export type ClaimBadgeTone = 'unchecked' | 'challenged';

export interface ClaimBadgeView {
  tone: ClaimBadgeTone;
  /** 徽标正文：未校验 / 待判定 */
  label: string;
  /** 悬停说明：谁在质疑、还差什么 */
  hint: string;
}

const LABEL: Record<ClaimBadgeTone, string> = {
  unchecked: '未校验',
  challenged: '待判定',
};

/**
 * 某条消息的主张徽标；不是主张、或没有讨论态时返回 null（普通发言不挂徽标）。
 *
 * 入参取 `DiscussionState | undefined`：老调用方（未接线 `discussion` 的
 * MessageStream）不传时是 `undefined`，这里安全返回 null，不炸、不挂空徽标。
 */
export function claimBadgeFor(
  messageId: string,
  state: DiscussionState | undefined,
): ClaimBadgeView | null {
  if (!state) return null;
  const claim = state.claims.find((c) => c.messageId === messageId);
  if (!claim) return null;
  const tone: ClaimBadgeTone = claim.state === 'challenged' ? 'challenged' : 'unchecked';
  const hint =
    claim.state === 'challenged'
      ? `有 ${claim.attackedBy.length} 人质疑，尚未裁决`
      : '尚无人检验，不等于成立';
  return { tone, label: LABEL[tone], hint };
}
