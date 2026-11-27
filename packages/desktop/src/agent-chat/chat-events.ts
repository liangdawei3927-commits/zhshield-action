/**
 * 群聊事件分发（从 useChat 拆出）。
 *
 * 事件处理本身是一组独立的状态迁移，塞进 useChat 会让那个 hook 变成
 * 239 行的巨型闭包（重构门禁实测复杂度 28，阈值 15）。
 * 拆出来后每类事件的处理规则独立可读，也便于单独断言。
 */
import type { ChatAgent, ChatMessage } from './chat-core';
import type { ChatEventPayload, WriteLedgerState } from './chat-contract';
import type { StreamingMap } from './chat-logic';

/** 事件处理所需的状态写入器 */
export interface EventSink {
  setStreaming: (fn: (prev: StreamingMap) => StreamingMap) => void;
  setThinking: (v: { key: string; name: string } | null) => void;
  appendMessage: (m: ChatMessage) => void;
  addCost: (delta: number) => void;
  addTokens: (delta: number) => void;
  setRunning: (v: boolean) => void;
  setError: (msg: string | null) => void;
  reloadSessions: () => void;
  /** 本轮改动账本；null 表示当前没有可撤销的轮次 */
  setWriteLedger: (v: WriteLedgerState | null) => void;
}

/** 清掉某个角色的流式临时内容 */
function dropStreaming(prev: StreamingMap, key: string): StreamingMap {
  const next = { ...prev };
  delete next[key];
  return next;
}

/**
 * 处理一条群聊事件。
 *
 * 关键：**流式内容与正式消息是两套状态**。
 * 一条正在生成的消息每个增量都会变，塞进 messages 会让整列表每帧重算；
 * 等 agent-done 才合并成正式消息，并清掉临时态（否则界面上会出现两条一样的）。
 */
export function applyChatEvent(e: ChatEventPayload, sink: EventSink): void {
  switch (e.type) {
    case 'agent-start':
      sink.setThinking({ key: e.agentKey ?? '', name: e.name ?? '' });
      sink.setStreaming((prev) => ({ ...prev, [e.agentKey ?? '']: '' }));
      return;

    case 'agent-delta':
      sink.setStreaming((prev) => ({ ...prev, [e.agentKey ?? '']: e.text ?? '' }));
      return;

    case 'agent-done': {
      const key = e.agentKey ?? '';
      sink.setThinking(null);
      sink.setStreaming((prev) => dropStreaming(prev, key));
      sink.appendMessage({
        id: `live_${key}_${Date.now()}`,
        kind: 'agent',
        agentKey: key,
        name: e.name ?? key,
        content: e.text ?? '',
        failed: e.failed === true,
        createdAt: Date.now(),
      });
      if (e.costUsd) sink.addCost(e.costUsd);
      if (e.tokens) sink.addTokens(e.tokens);
      return;
    }

    case 'round-done':
      sink.setThinking(null);
      sink.setRunning(false);
      sink.setStreaming(() => ({}));
      // round-done 带的是本轮汇总；逐条的 agent-done 已经累加过，
      // 这里只用来兜底与刷新会话列表
      sink.reloadSessions();
      // 写档的范围核对结论走这里：不冒充「讨论失败」，但必须让用户看见
      if (e.warning) sink.setError(e.warning);
      return;

    case 'write-ledger':
      // 只讨论档与「没动文件」的轮次主进程根本不发这条，故这里不必再判空。
      // 单独一条状态而不是塞进 error：可撤销提示不是错误，混进错误横幅会让
      // 用户以为这轮讨论失败了。
      sink.setWriteLedger({
        roundId: e.roundId ?? '',
        files: (e.files ?? []).map((f) => ({
          path: f.path,
          changeKind: f.changeKind ?? 'modified',
        })),
        unavailableReason: e.unavailableReason ?? null,
      });
      return;

    case 'error':
      sink.setThinking(null);
      sink.setRunning(false);
      sink.setStreaming(() => ({}));
      sink.setError(e.message ?? '群聊异常');
      return;

    default:
      return;
  }
}

/** 把「角色列表更新」统一成 upsert 语义：同 key 原地改，不新增 */
export function upsertAgentList(prev: ChatAgent[], next: ChatAgent): ChatAgent[] {
  const idx = prev.findIndex((a) => a.key === next.key);
  if (idx === -1) return [...prev, next];
  const copy = [...prev];
  // 保留既有会话 uuid：改名不该让 Agent 失忆
  copy[idx] = { ...next, sessionId: prev[idx]?.sessionId ?? next.sessionId };
  return copy;
}
