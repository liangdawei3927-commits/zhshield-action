/**
 * 主张徽标（thin view，M1 第 4 刀）。
 *
 * 只把 `discussion-badge` 产出的两态视图画出来，不含判断逻辑——
 * 判断在纯函数里测、这里只负责「长什么样」。**两态两色，绝不出现绿**。
 */
import type { ClaimBadgeView } from './discussion-badge';

/** 两态配色：未校验=中性灰，待判定=警示色；都用既有 token，不新造色阶 */
const TONE_CLASS: Record<ClaimBadgeView['tone'], string> = {
  unchecked: 'text-zh-ink-2 border-zh-line bg-zh-panel',
  challenged: 'text-warning-700 border-zh-line bg-zh-panel',
};

export function ClaimBadge({ view }: { view: ClaimBadgeView }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded border px-1.5 text-[11px] ${TONE_CLASS[view.tone]}`}
      title={view.hint}
      data-claim-tone={view.tone}
    >
      {view.label}
    </span>
  );
}

/** 「疑似附和」标：纯表态、未给独立论据。中性色（只标注，不警示）。 */
export function EchoBadge() {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded border px-1.5 text-[11px] text-zh-ink-3 border-zh-line bg-zh-panel"
      title="这条只是表态附和、没有提供独立论据，不计入论据"
    >
      疑似附和
    </span>
  );
}
