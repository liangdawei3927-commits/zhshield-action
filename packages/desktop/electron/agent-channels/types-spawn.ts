/**
 * 起子进程的公共参数：可执行文件、参数、工作目录、取消信号。
 *
 * ## 为什么单独一个文件
 *
 * 流式通道（`runChannelLines`）与一次性子进程（`agent-spawn.ts` 的
 * `RunChildOptions`）都要这几项，各写一份会被重复代码巡检判成重复区，
 * 且改字段时要记得改两处。入口文件已过 400 行门禁，故这块独立出来，
 * 经 `types.ts` 重导出，调用方导入路径不变。
 */
export interface SpawnBase {
  /** 可执行文件名或绝对路径 */
  bin: string;
  /** 已构造好的 CLI 参数 */
  args: string[];
  /** 工作目录，默认继承主进程 */
  cwd?: string;
  /** 取消信号：中止时杀掉子进程 */
  signal?: AbortSignal;
}
