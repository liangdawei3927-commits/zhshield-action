/**
 * 「临时状态 X 秒后自动还原」的定时器持有者（纯逻辑，可在 node 环境单测）。
 *
 * ## 为什么需要它
 *
 * 「复制成功」这类提示是本地反馈，要自己消失。仓里至少有两处手写过同一段逻辑
 * （消息的复制按钮、文档选区工具条的复制行号），而两处各漏了一半：
 *
 * - 一处漏了**卸载清理**：用户点完复制立刻切会话，1.5 秒后定时器仍会
 *   对已卸载组件写 state；
 * - 一处漏了**连点去重**：快速点两次复制，第一个定时器会提前把第二次的提示抹掉。
 *
 * 两个都是「定时器归属不清」的表现 —— 谁持有它、什么时候该清，没有单一答案。
 * 把它收进一个对象之后，调用方只需要问两件事：`schedule()` 和 `dispose()`。
 *
 * ## 为什么不用 hook
 *
 * 测试环境是 `node`（无 DOM、无 jsdom），挂载组件这条路走不通。定时器语义
 * 与 React 无关，做成普通工厂就能直接测：连点、卸载、重复 dispose 都能覆盖。
 * React 侧只包一层 `useEffect(() => () => timer.dispose(), [])`。
 */

export interface RestoreTimer {
  /** 排一个「延迟后执行」；已有未执行的先取消（连点只留最后一次） */
  schedule: () => void;
  /** 取消当前未执行的定时器；可重复调用 */
  dispose: () => void;
  /** 是否有未执行的定时器（测试与调试用） */
  pending: () => boolean;
}

/**
 * @param restore 到点后要做的事（通常是「把临时状态置回」）
 * @param delayMs 延迟毫秒
 * @param scheduleFn / clearFn 可注入，便于单测用假时钟；线上不传
 */
export function createRestoreTimer(
  restore: () => void,
  delayMs: number,
  scheduleFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
  clearFn: (id: ReturnType<typeof setTimeout>) => void = clearTimeout,
): RestoreTimer {
  let id: ReturnType<typeof setTimeout> | null = null;

  const dispose = (): void => {
    if (id === null) return;
    clearFn(id);
    id = null;
  };

  return {
    schedule: () => {
      // 连点：前一次的还原必须作废，否则它会在第二次提示刚出现时就把它抹掉
      dispose();
      id = scheduleFn(() => {
        // 先清 id 再跑回调：回调里若又 schedule，不会误清新的那一个
        id = null;
        restore();
      }, delayMs);
    },
    dispose,
    pending: () => id !== null,
  };
}
