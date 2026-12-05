/**
 * 撤销结果 → 卡片状态的纯逻辑（从 `useRoundCards` 拆出）。
 *
 * ## 为什么要拆成纯函数
 *
 * 原先是「点一下就无条件把卡片标成已撤销」。这在撤销**成功**时看起来没问题，
 * 但它把「乐观更新」做成了「无条件更新」：撤销失败（备份缺失、文件在轮后被
 * 外部改过、路径越界）时，卡片会显示「已撤销」，而磁盘上什么都没变 ——
 * 正是本仓反复拒绝的假开关。
 *
 * ## 为什么按撤销结果决定，而不是按 HTTP 式的 ok
 *
 * `undoWriteRound` 的返回里 `ok` 与「退回了几个文件」不是一回事：部分成功时
 * `ok` 为 false 但 `restored` / `removed` 里有一批是真退回去的。卡片要反映的
 * 是**这一轮现在还剩哪些没退**，所以判据是「是不是一个文件都没退成」。
 *
 * ## 为什么单独成文件
 *
 * 它是纯函数，能直接用 Vitest 断言（本仓没有 `@testing-library/react`，
 * 交互态测不到，而这段逻辑正是最容易错的地方）。hook 只负责「什么时候调」。
 */
import type { RoundCardView } from './chat-contract';

/** 一个文件都没退成：这一轮的状态不该变，只把原因补上 */
export function undoFailedReason(res: {
  restored: readonly string[];
  removed: readonly string[];
  skipped: readonly { path: string; reason: string }[];
  error?: string;
}): string | null {
  const done = res.restored.length + res.removed.length;
  if (done === 0) return res.error ?? '撤销未成功：没有任何文件被退回';
  // 部分成功：有文件退回去了，但这一轮整体仍是「已撤销」——卡片该显示成功，
  // 没退成的那些由错误横幅逐条交代（那边本来就会列，见 applyUndoResult）
  return null;
}

/**
 * 按撤销结果更新一批卡片。
 *
 * 返回**新数组**，不修改入参：入参来自 React state，就地改写会让
 * 「状态没变但界面变了」这类问题变得难查。
 *
 * 三种情况：
 * - 没退成 → 原样返回（只在错误横幅上说话，卡片保持可用，用户可以再试）
 * - 全退成 → 该卡 `undoable=false`、文件全标 `restored`
 * - 部分退成 → 同上（这一轮已经撤销过，不能再撤第二次；
 *   `chat:undoWriteRound` 对已撤销的轮次本来就会拒绝）
 */
export function syncCardsAfterUndo(
  cards: readonly RoundCardView[],
  roundId: string,
  res: {
    restored: readonly string[];
    removed: readonly string[];
    skipped: readonly { path: string; reason: string }[];
    error?: string;
  },
): RoundCardView[] {
  if (undoFailedReason(res) !== null) return [...cards];

  // 哪些文件真的退回去了：`restored` 与 `removed` 都算（一个是恢复原文、
  // 一个是删掉本轮新建的）。没退成的留在 skipped 里，它们的 restored 保持 false
  const succeeded = new Set([...res.restored, ...res.removed]);

  return cards.map((c) =>
    c.roundId === roundId
      ? {
          ...c,
          undoable: false,
          undoBlockedReason: '这一轮已经撤销过',
          files: c.files.map((f) => ({ ...f, restored: succeeded.has(f.path) })),
        }
      : c,
  );
}
