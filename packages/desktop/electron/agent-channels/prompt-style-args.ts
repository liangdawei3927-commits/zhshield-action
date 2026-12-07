/**
 * 「Claude 风格」参数构造的入参与实现（Claude / Gemini 共用）。
 *
 * 从 `types.ts` 拆出：入口文件已过 400 行代码门禁，而这段是独立、可单测的
 * 纯函数。经 `types.ts` 重导出，调用方导入路径不变。
 *
 * 提取成类型而不是各写一遍结构化签名：门禁实测到同一段字面量出现四次，
 * 更要紧的是给某个通道加参数时（如 model 改成必填）会漏改其中一处。
 */
import type { ChatPermission } from '../../src/agent-chat/chat-core';
import type { McpTier } from '../mcp-tier';

export interface PromptStyleArgsOpts {
  prompt: string;
  model?: string;
  sessionId: string | null;
  newSessionId: string;
  /** 权限档位；缺省 discuss，保证旧调用方逐字不变 */
  permission?: ChatPermission;
  /** 码盾 MCP 注入；缺省不注入 */
  mcp?: { configPath: string | null; tier: McpTier };
}

/**
 * 构造「Claude 风格」CLI 的参数。
 *
 * Claude 与 Gemini 的接口几乎同构（实测 2026-11-24）：
 * 都用 `-p <prompt>`、`--session-id` / `--resume`、`--output-format stream-json`、`--model`。
 * 差异只有权限模式与额外的 flag，故共用这段，各自再追加。
 *
 * 单独提取的理由不只是去重：两家的**参数顺序若不一致**，
 * 排查问题时很容易以为是某家 CLI 的怪癖，实际是我们自己写歪了。
 */
export function buildPromptStyleArgs(opts: PromptStyleArgsOpts): string[] {
  const args = ['-p', opts.prompt];
  if (opts.sessionId) args.push('--resume', opts.sessionId);
  else args.push('--session-id', opts.newSessionId);
  args.push('--output-format', 'stream-json');
  if (opts.model?.trim()) args.push('--model', opts.model.trim());
  return args;
}
