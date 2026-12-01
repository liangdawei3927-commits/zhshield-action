/**
 * 「Claude 风格」JSON 流式协议的公共解析件。
 *
 * 仓库里有两个供应商（`claude.ts`、`workbuddy.ts`）吃的是同一套 CLI 协议：
 * 每行一个 JSON 对象，中间是增量事件、末尾是一行 `type: "result"` 的最终结论。
 * 差异只在中间事件的形状（claude 走 `stream_event`，workbuddy 走 `assistant`）。
 *
 * 曾经两处各写一份「尾段判定 + 会话状态接口」，改一处忘另一处就会出现
 * 「一个供应商升级支持了 result 行、另一个仍然丢台词」。故收敛到这里。
 */

/** 解析中的会话状态：累计正文 + 最终结论行 + 续聊钥匙 */
export interface StreamingChannelState {
  accumulated: string;
  final: Record<string, unknown> | undefined;
  sessionId: string | null;
}

/** 单行解析结果：要么是增量文本，要么是最终结论，要么（可选的）单独带出的 session id */
export interface ParsedStreamLine {
  delta?: string;
  sessionId?: string;
  final?: Record<string, unknown>;
}

/**
 * 协议共有的两段：`result` 行一律作为最终结论返回，其余返回 null。
 *
 * 调用方应在中间事件解析完之后调用本函数收尾 —— 这样「未知行」与
 * 「result 行」的判定不必各写一遍。
 */
export function asFinalResult(rec: Record<string, unknown>): ParsedStreamLine | null {
  return rec.type === 'result' ? { final: rec } : null;
}

/**
 * 把一段抽取到的文本包成增量结果；空文本返回 null。
 *
 * `claude` 与 `workbuddy` 的解析函数末尾都是「拿到 text → 有就产出 delta →
 * 否则交给 result 行判定」，这段收尾曾在两处逐字相同。
 */
export function deltaOf(text: string): ParsedStreamLine | null {
  return text ? { delta: text } : null;
}

/**
 * 解析单行后的收尾：`result` 行作为最终结论，其余行返回 null。
 *
 * `claude` 与 `workbuddy` 的解析函数末尾原本逐字相同（连注释一起），
 * 收进共享件后各自只保留自己的中间事件分支。
 */
export function finishLineParse(rec: Record<string, unknown>): ParsedStreamLine | null {
  return rec.type === 'result' ? { final: rec } : null;
}

/**
 * 通用的「增量 + 收尾」两步：先试中间事件，再交给 result 判定。
 *
 * 两个供应商的解析函数都是这个形状，差别只在中间事件的抽取方式。
 */
export function parseWithTail(
  rec: Record<string, unknown>,
  extractDelta: (rec: Record<string, unknown>) => string | null,
): ParsedStreamLine | null {
  const text = extractDelta(rec);
  return text !== null ? deltaOf(text) : finishLineParse(rec);
}

/**
 * 从事件里接住续聊钥匙（字段名各家不同：`sessionId` / `sessionID` / `session_id`）。
 *
 * 三个通道（OpenCode / DeepSeek / …）的解析器开头都是同一段「取字段、判类型、
 * 非空才写」。抽成一处不只是去重：漏判空串会让续聊带着一个 `''` 去 resume，
 * 而 CLI 那边只会表现为「每轮都失忆」，最难查。
 */
export function captureSessionId(
  rec: Record<string, unknown>,
  field: string,
  state: { sessionId: string | null },
): void {
  const id = rec[field];
  if (typeof id === 'string' && id !== '') state.sessionId = id;
}

/**
 * 把解析结果并入会话状态。
 *
 * 五个通道的 `consumeLine` 骨架相同：接住 session id、收下最终结论、
 * 否则把增量拼到累计正文。抽出来后，「result 行优先」这条纪律只有一份实现。
 */
export function applyParsedLine(s: StreamingChannelState, parsed: ParsedStreamLine): void {
  if (parsed.sessionId) s.sessionId = parsed.sessionId;
  if (parsed.final) {
    s.final = parsed.final;
    if (typeof parsed.final.session_id === 'string') s.sessionId = parsed.final.session_id;
    return;
  }
  if (parsed.delta) s.accumulated += parsed.delta;
}

/**
 * 把最终结论行翻译成统一结果。
 *
 * 保留为独立导出：单测直接断言「result 行怎么翻译成成败」比构造整个
 * 子进程便宜得多。两个供应商共用同一套口径 —— `subtype` 非 success
 * 也算错误，不能当成「正常但没说话」。
 */
export function finalToResult(
  final: Record<string, unknown> | undefined,
  accumulated: string,
  fallbackSessionId: string | null,
): {
  ok: boolean;
  text: string;
  sessionId: string | null;
  costUsd: number;
  error?: string;
} {
  const text = (typeof final?.result === 'string' ? final.result : accumulated).trim();
  const cost = typeof final?.total_cost_usd === 'number' ? final.total_cost_usd : 0;
  const sessionId = typeof final?.session_id === 'string' ? final.session_id : fallbackSessionId;
  const isError = final?.is_error === true || (final !== undefined && final.subtype !== 'success');

  if (isError) {
    return { ok: false, text, sessionId, costUsd: cost, error: 'AI 返回了错误结果' };
  }
  if (text === '') {
    return { ok: false, text, sessionId, costUsd: cost, error: 'AI 通道无输出' };
  }
  return { ok: true, text, sessionId, costUsd: cost };
}

/**
 * 本次发言的可见正文。
 *
 * **终态 result 行优先，其次才是流式累计**。这两者不总相等：
 * 实测（2026-06-16）出现过 result 行有正文而流式 delta 一条都没解析到的情况
 * （此时只看累计会得到空台词，判定成「AI 没说话」，而它其实答了）。
 * result 行是 CLI 给的最终结论，永远以它为准。
 */
export function visibleText(s: StreamingChannelState): string {
  return typeof s.final?.result === 'string' ? s.final.result : s.accumulated;
}
