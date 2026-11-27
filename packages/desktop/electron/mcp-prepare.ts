/**
 * 群聊轮次开始前，把码盾 MCP 的配置文件落盘（mcp-prepare.ts）。
 *
 * ## 为什么不放在各通道里各写一份
 *
 * 六家的配置文件格式与写入时机不同，但**内容都是同一个 server 路径**。
 * 若让每家在自己的 `run()` 里写，会出现三个问题：
 *
 * 1. 同一轮里 N 家并发发言 → 同一文件被并发写（内容相同也会踩半截读）；
 * 2. 写盘是异步 IO，混进 `buildArgs`（同步函数）只能改成异步，波及六家签名；
 * 3. 失败处理分散：某家写盘失败时，它自己该不该降级为「无 MCP」，各写一套。
 *
 * 因此统一在**一轮开始前写一次**，之后每个参与者只拿到路径。
 *
 * ## 为什么写到临时目录而不是项目目录
 *
 * 用户的仓库是用户的资产。为了一次群聊去改项目根的 `.mcp.json` /
 * `opencode.json` 是越权 —— 用户没同意，而且群聊结束后这些文件会
 * 留在工作区里成为「未追踪改动」，污染 `chat-write-audit` 的差集判定。
 * 临时目录随应用退出被系统回收，不会留下痕迹。
 *
 * 例外：Codex 的 `-c` 注入不需要文件，它直接收 JSON 参数。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { McpTier } from './mcp-tier';
import { buildMcpConfigContent, opencodeConfigContent } from './agent-channels/mcp-injection';

/** 一次群聊轮次里所有家共用的 MCP 配置（各家取自己那份路径） */
export interface PreparedMcp {
  /** Claude / CodeBuddy 风格 JSON 的路径（`mcpServers` 键） */
  claudeStyle: string | null;
  /** OpenCode 风格 JSON 的路径（`mcp` 键） */
  opencodeStyle: string | null;
}

/**
 * 按 provider 取它该用的配置路径。
 *
 * Codex 不用文件（走 `-c` 参数），但**仍然需要 mcp-injection 返回非 null
 * 才能进入注入分支**，故给它 claudeStyle（内容它不读，只用于判定「已准备」）。
 */
export function mcpConfigPathFor(prepared: PreparedMcp, provider: string): string | null {
  switch (provider) {
    case 'claude':
    case 'codex':
    case 'workbuddy':
      return prepared.claudeStyle;
    case 'opencode':
      return prepared.opencodeStyle;
    default:
      // Gemini / Cursor：只支持改用户级配置，未实测且会污染用户环境，不接
      return null;
  }
}

/**
 * 落盘两份配置。任一份失败都返回 null，由调用方降级为「本轮无检测数据」。
 *
 * **不抛错**：MCP 接不上不该让整轮群聊失败。用户宁可看到六个 Agent
 * 正常讨论（只是没有检测数据），也不愿看到一条「配置文件写入失败」的红条。
 */
export async function prepareMcpConfigs(opts: {
  /** 主进程的临时目录根（`app.getPath('temp')` 或测试用临时目录） */
  tempRoot: string;
  serverPath: string;
  tier: McpTier;
  /** 轮次标识，便于并发多轮时互不覆盖；缺省用进程内时间戳 */
  roundToken?: string;
}): Promise<PreparedMcp> {
  const token = opts.roundToken ?? `${Date.now()}-${process.pid}`;
  // 每轮一个子目录：并发两轮（用户连点发送）时不会互相覆盖同一个文件
  const dir = join(opts.tempRoot, 'zhshield-mcp', token);
  const claudeStyle = join(dir, 'mcp-claude.json');
  const opencodeStyle = join(dir, 'mcp-opencode.json');

  try {
    await mkdir(dir, { recursive: true });
    await Promise.all([
      writeFile(claudeStyle, buildMcpConfigContent(opts.serverPath), 'utf-8'),
      writeFile(opencodeStyle, opencodeConfigContent(opts.serverPath), 'utf-8'),
    ]);
    return { claudeStyle, opencodeStyle };
  } catch {
    return { claudeStyle: null, opencodeStyle: null };
  }
}
