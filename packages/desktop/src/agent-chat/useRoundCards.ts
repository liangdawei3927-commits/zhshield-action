/**
 * 轮次任务卡的状态与拉取（25 号稿 §4.4）。
 *
 * ## 为什么单独一个 hook，而不是塞进 `useChatStore`
 *
 * 卡片是**派生视图**：它的真源在库里（摘要表 + 账本表），随「当前会话」
 * 与「一轮结束」两个信号刷新。塞进 store 就要在 store 里挂一个 sessionId
 * 依赖的副作用，而 store 是纯状态容器（那边连 `activeIdRef` 都是外部传入的）。
 *
 * ## 什么时候拉
 *
 * 1. 切到某个会话时（`sessionId` 变化）；
 * 2. 一轮结束时（`round-done` 到达）。
 *
 * 不订阅 `write-ledger` 事件：那条事件在轮次收尾**之前**发（账本先落，
 * 摘要后封口），此时拉到的摘要还是「未收尾」。等 `round-done` 一次拉全。
 *
 * ## 为什么失败不弹错误条
 *
 * 卡片是附加信息。拉不到时界面少一块内容，不该盖住「这一轮讨论本身失败了」
 * 那种真正需要用户处理的红条。失败只留日志。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoundCardView } from './chat-contract';
import { getBridge } from './chat-bridge-types';
import { syncCardsAfterUndo } from './round-card-sync';

export interface RoundCardsState {
  cards: RoundCardView[];
  refresh: () => void;
  /**
   * 按撤销结果就地更新一张卡（不必整表重拉）。
   *
   * 必须带上结果：撤销可能一个文件都没退成，此时卡片**不能**标成已撤销
   * （那是假开关）。判据见 `round-card-sync.ts`。
   */
  markUndone: (roundId: string, res: Parameters<typeof syncCardsAfterUndo>[2]) => void;
}

/**
 * 拉取并把卡片写进状态。
 *
 * `sessionId` 为空（还没选会话 / 参谋冷启动）时不发请求：拿一个空 id 去查
 * 只会让主进程回一条「会话 id 无效」。
 */
export function useRoundCards(sessionId: string | null, running: boolean): RoundCardsState {
  const [cards, setCards] = useState<RoundCardView[]>([]);
  // 上一次拉取的会话：切换话题时先清空，避免新话题里闪出上一个话题的卡
  const loadedFor = useRef<string | null>(null);

  const refresh = useCallback(() => {
    if (!sessionId) return;
    const bridge = getBridge();
    if (!bridge) return;
    void bridge
      .listRoundCards({ sessionId })
      .then((res) => {
        if (!res.ok) return;
        setCards(res.cards ?? []);
        loadedFor.current = sessionId;
      })
      .catch(() => {
        // 见文件头：卡片拉不到不该打扰用户
      });
  }, [sessionId]);

  // 换会话：先清空再拉。不清空的话新话题会先显示上一个话题的卡（哪怕只有一帧）
  useEffect(() => {
    if (loadedFor.current !== sessionId) {
      setCards([]);
      loadedFor.current = null;
    }
    refresh();
  }, [sessionId, refresh]);

  // 一轮结束：拉一次。只在「从跑 -> 不跑」这一跳上拉，运行中每秒都拉没必要
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) refresh();
    wasRunning.current = running;
  }, [running, refresh]);

  const markUndone = useCallback(
    (roundId: string, res: Parameters<typeof syncCardsAfterUndo>[2]) => {
      setCards((prev) => syncCardsAfterUndo(prev, roundId, res));
    },
    [],
  );

  return { cards, refresh, markUndone };
}
