/**
 * 一次工具调用的归一化描述（27 号稿 §4.1）。
 *
 * ## 为什么从 `types.ts` 拆出来
 *
 * 入口文件已越过 400 行代码门禁；工具调用的「开始态」与「结果态」
 * （`types-result.ts`）本就是一对，放在一起比散落在通道契约中间更好读。
 * 本模块经 `types.ts` 重导出，所有调用方的导入路径不变。
 *
 * ## 为什么 stepId / startedAt 在通道层而不是事件层生成
 *
 * 只有解析器知道原生 id（Claude 的 `tool_use.id`）与开始时刻；
 * 到事件层再补，就只剩「按位置猜」这一条路，乱序必配错。
 */
export interface ToolCall {
  kind: 'read' | 'edit' | 'run' | 'search' | 'other';
  /** 具体对象：文件路径 / 命令 / 网址；界面上直接展示 */
  detail: string;
  /** 原生工具名（排查「它到底调了什么」时要看原始值） */
  raw?: string;
  /**
   * 稳定的步骤 id：Claude 用 `tool_use.id`，无 id 的通道由解析层合成。
   * 界面按它原地合并「开始」与「结果」。
   */
  stepId?: string;
  /** 开始时刻（主进程时钟，毫秒）；耗时口径统一在主进程 */
  startedAt?: number;
  /**
   * 编辑类：**本次编辑**的增 / 删行数。
   *
   * 与账本里的文件级增删不是一回事：一个文件被编辑三次时，账本记最终
   * 净变化，这里记每一次的替换量。界面上分开表述，避免两处数字对不上。
   */
  addedLines?: number;
  removedLines?: number;
  /**
   * 编辑类：old / new 片段（以 `TOOL_DIFF_SEPARATOR` 分隔），已脱敏截断。
   *
   * 只截两段各自的开头，不做全文件 diff —— 工作台要的是「它改了什么」，
   * 不是可回滚的补丁。
   */
  diffExcerpt?: string;
  /** 本次动作涉及的文件数（Codex 的 `file_change.changes[]` 长度等） */
  fileCount?: number;
}
