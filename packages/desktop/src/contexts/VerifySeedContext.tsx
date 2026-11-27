/**
 * 「多Agent核实」的一次性传递通道（VerifySeedContext）
 *
 * ## 它取代了什么
 *
 * 早先的圆桌页是靠 `RoundtableSeedContext` 把问题带过去的：种子里只有一个
 * 问题列表，目标页是**同一个工作区里的一个页面**。现在目标换成了 Agent 群聊
 * ——那是另一个工作区（换壳），所以这个通道多担一件事：把用户送过去。
 *
 * ## 为什么队列里只留一条
 *
 * 用户点「多Agent核实」时脑子里只有那一类问题。留多条队列没有任何入口能
 * 让用户看到或撤回第二条，只会出现「点了 A 又点 B，结果进了 A 的群」。
 * 后一次请求直接覆盖前一次 —— 那正是用户最后一次意图。
 *
 * ## 为什么要「取走即清空」
 *
 * 群聊页挂载时就取走并清空。否则用户从顶部导航切回 Agent 工作区时，
 * 会莫名其妙又新建/重发一次核实请求；而那时他可能只是想看看上次的聊天记录。
 */
import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import type { VerifyRequest } from '../agent-verify/verify-logic';

export interface VerifySeedValue {
  /**
   * 放入一次核实请求并切到 Agent 工作区。
   *
   * 两件事合成一个动作是刻意的：只放不切，用户看不到任何反应；
   * 只切不放，群聊页会开一个「空的核实」。分开暴露必然有人只调一半。
   */
  readonly launch: (request: VerifyRequest) => void;
  /** 取走待办核实请求；无请求或已被取走时为 null */
  readonly consume: () => VerifyRequest | null;
}

const VerifySeedContext = createContext<VerifySeedValue | null>(null);

export function VerifySeedProvider({
  children,
  /** 切到 Agent 工作区（由 App 注入：工作区状态不在本 context 的职责内） */
  onEnterAgent,
  /** 测试注入用：固定初始请求。生产路径恒为不传（由 launch() 运行时写入） */
  initial,
}: {
  children: React.ReactNode;
  onEnterAgent: () => void;
  initial?: VerifyRequest | null;
}) {
  const pending = useRef<VerifyRequest | null>(initial ?? null);

  const launch = useCallback(
    (request: VerifyRequest) => {
      pending.current = request;
      onEnterAgent();
    },
    [onEnterAgent],
  );

  const consume = useCallback((): VerifyRequest | null => {
    const value = pending.current;
    pending.current = null;
    return value;
  }, []);

  const value = useMemo<VerifySeedValue>(() => ({ launch, consume }), [launch, consume]);

  return <VerifySeedContext.Provider value={value}>{children}</VerifySeedContext.Provider>;
}

/**
 * 取核实通道。**可为 null**：结果页可能在无 Provider 的独立测试/预览里渲染，
 * 此时按钮应静默降级（不渲染入口），而不是抛错让整个结果页崩掉。
 */
export function useVerifySeed(): VerifySeedValue | null {
  return useContext(VerifySeedContext);
}
