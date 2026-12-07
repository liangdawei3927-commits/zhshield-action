/**
 * 流式解析的「差分推送」闭包。
 *
 * ## 为什么单独一个文件
 *
 * 这段逻辑原先住在 `types.ts` 里，跟着 `runChannelLines` 一起。2026-12-02
 * 加第 8 家通道（GLM）时，`types.ts` 越过 400 行代码阈值，`zhcheck` 的
 * `oversized-file` 门禁把提交拦了下来。
 *
 * 门禁的口径是「一个文件只讲一件事」，而这件事本来就与通道契约无关：
 * `types.ts` 定义的是「一条通道长什么样」，这里做的是「进程吐出来的行
 * 怎么变成界面上的增量」。分成两件事之后，加通道不再需要动这个文件。
 *
 * 只搬不改：函数体、注释、闭包状态一字未动。
 */
import type { TodoItem, ToolCall, ToolCallResult } from './types';

/**
 * 每读到一行，判断要不要推流 / 推工具 / 推待办。
 *
 * 三件事都是同一套「先取快照、与上一轮比、变了才推」的差分：
 * 对比不在这里做，而是集中在这里返回的闭包里，
 * 免得 `runChannelLines` 同时背着进程启动与三条推送口径。
 */
export function makeLinePusher<S>(opts: {
  state: S;
  consumeLine: (line: string, state: S) => void;
  readText: (state: S) => string;
  onStream?: (accumulated: string) => void;
  onTool?: (call: ToolCall) => void;
  readTools?: (state: S) => readonly ToolCall[];
  onToolResult?: (result: ToolCallResult) => void;
  readToolResults?: (state: S) => readonly ToolCallResult[];
  onTodo?: (todos: readonly TodoItem[]) => void;
  readTodos?: (state: S) => readonly TodoItem[] | undefined;
}): (line: string) => void {
  // 已报过多少条工具调用：state 里可能已经有历史（续聊），从当前长度起算
  let toolsBefore = opts.readTools ? opts.readTools(opts.state).length : 0;
  let resultsBefore = opts.readToolResults ? opts.readToolResults(opts.state).length : 0;
  let todosJson = '';

  return (line: string) => {
    const before = opts.readText(opts.state);
    opts.consumeLine(line, opts.state);
    const after = opts.readText(opts.state);
    // 只在正文真的变了才推流：空增量会让渲染层每帧重算整个消息列表
    if (after !== before) opts.onStream?.(after);
    if (opts.onTool && opts.readTools) {
      const tools = opts.readTools(opts.state);
      for (let i = toolsBefore; i < tools.length; i += 1) opts.onTool(tools[i]);
      toolsBefore = tools.length;
    }
    // 结果与开始同构的差分：解析器只管追加，两条通道各自按长度报新增
    if (opts.onToolResult && opts.readToolResults) {
      const results = opts.readToolResults(opts.state);
      for (let i = resultsBefore; i < results.length; i += 1) {
        opts.onToolResult(results[i]);
      }
      resultsBefore = results.length;
    }
    if (opts.onTodo && opts.readTodos) {
      const todos = opts.readTodos(opts.state);
      if (todos) {
        const json = JSON.stringify(todos);
        // 全量快照，只在真的变了才推：同一个清单重复发会让界面闪
        if (json !== todosJson) {
          todosJson = json;
          opts.onTodo(todos);
        }
      }
    }
  };
}
