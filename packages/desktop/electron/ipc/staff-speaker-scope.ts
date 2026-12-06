/**
 * 「参谋的档案参数归谁」——按发言人分发，而不是整轮广播。
 *
 * ## 为什么值得单独一个文件
 *
 * 这条判断在三个地方要用：并发轮、串行轮、以及提示词构造器（`memoryBlock`
 * 进的是提示词，`workDir` 进的是子进程 cwd，两条路都不能漏）。留在大文件里
 * 时，任何一处漏判的症状都不是报错：
 *
 * - 漏给提示词 → 参谋从未收到档案，却仍一本正经地答「档案里没有依据」
 *   （2026-12-02 实测：`staffRoundOpts` 每轮都算、注入日志每轮都记，
 *   但 `buildChatPrompt` 那条路上根本没人把 `memoryBlock` 传进去）
 * - 漏给 cwd → 参谋读得到全部项目源码
 * - 多给客座成员 → 档案进了第三方模型的上下文，且全程无声
 *
 * 抽成一个纯函数之后，「谁能拿到」只有一处定义，三处调用点只需要记得调用它。
 */

/**
 * 这两个字段的最小形状（不依赖 `RoundOpts`，避免反向 import 大文件）。
 *
 * 用结构类型而不是 `Pick<RoundOpts, ...>`：本模块被单测直接 import，
 * 而 `chat-round.ts` 顶层会牵进 Electron 与一堆运行时依赖。
 */
export interface StaffScopedParams {
  /** 覆盖工作目录（参谋专用）；缺省沿用项目路径 */
  workDir?: string;
  /** 每轮注入的记忆片段（参谋专用）；空串/缺省时提示词逐字不变 */
  memoryBlock?: string;
  /** 每轮注入的项目态势卡（参谋专用，26 号稿 S1）；空串/缺省时逐字不变 */
  situationBlock?: string;
  /** 上面几项归属于哪位发言人（参谋的 `agent_key`）；缺省 = 本轮无人可用 */
  staffAgentKey?: string;
}

/** 这位发言人能不能拿到参谋的档案目录与档案片段 */
export function staffMemoryFor(
  opts: StaffScopedParams,
  agentKey: string,
): { workDir?: string; memoryBlock?: string; situationBlock?: string } {
  if (!opts.staffAgentKey || agentKey !== opts.staffAgentKey) return {};
  return {
    workDir: opts.workDir,
    memoryBlock: opts.memoryBlock,
    situationBlock: opts.situationBlock,
  };
}
