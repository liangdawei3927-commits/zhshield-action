/**
 * 为 Claude Code 注册智汇码盾 MCP（mcp-config.ts）。
 *
 * 纯函数 + 文件路径参数化，不 import `vscode`，可在 node 环境单测。
 *
 * ## 为什么这条路径是对的
 *
 * 智汇码盾已经有一整套 MCP server（`dist-electron/zhshield-mcp.js`），提供
 * getDiagnostics / getIssues / getIntegration / runInspect / runGuard /
 * verifyAcceptance 六个工具。Claude Code 原生支持 MCP，
 * **所以「接入 Claude Code」不需要重写任何检测逻辑**，只需要把 server 注册进去。
 *
 * 这也解释了为什么之前桌面端的「AI 工具集成」功能没意义：它只是写了配置文件，
 * 但没有让 AI 真正拿到项目上下文。MCP 才是有内容的通道。
 *
 * ## 配置合并策略
 *
 * Claude Code 的配置文件里可能已经有用户自己的 mcpServers。
 * 必须**合并**而非覆盖 —— 直接写会导致用户已有的其他 MCP server 全部消失，
 * 这是不可接受的数据破坏。停用时也只摘掉 `zhshield` 这一项。
 */

/** Claude Code 的 MCP 配置文件名（项目级） */
export const MCP_CONFIG_FILENAME = '.mcp.json';

export interface McpServerEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface McpConfig {
  mcpServers: Record<string, McpServerEntry>;
}

/**
 * 构造指向智汇码盾 MCP server 的条目。
 *
 * 用 `node <abs-path>` 而不是直接执行 .js：
 * 打包后的 `.js` 不一定有 shebang，直接执行会 EACCES；
 * 显式用 node 也避免用户切换 node 版本时解析到错误的 runtime。
 */
export function buildZhshieldMcpEntry(serverJsPath: string): McpServerEntry {
  return {
    command: 'node',
    args: [serverJsPath],
  };
}

/**
 * 把 zhshield 合并进已有配置。
 *
 * @param existing 磁盘上已有的配置（可能是 null / 非法 / 空对象）
 * @param serverJsPath MCP server 的绝对路径
 */
export function mergeMcpConfig(existing: unknown, serverJsPath: string): McpConfig {
  const base: McpConfig =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? coerceConfig(existing as Record<string, unknown>)
      : { mcpServers: {} };

  return {
    ...base,
    mcpServers: {
      ...base.mcpServers,
      zhshield: buildZhshieldMcpEntry(serverJsPath),
    },
  };
}

/**
 * 从配置里摘掉 zhshield，其余原样保留。
 * 用于「停用」路径：绝不能因为停用就把用户的其他 server 一起清掉。
 */
export function removeZhshieldFromConfig(existing: unknown): McpConfig {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
    return { mcpServers: {} };
  }
  const cfg = coerceConfig(existing as Record<string, unknown>);
  const { zhshield: _removed, ...rest } = cfg.mcpServers;
  void _removed;
  return { ...cfg, mcpServers: rest };
}

/** 保留未知字段（如 Claude Code 未来新增的顶层键），只规范化 mcpServers */
function coerceConfig(o: Record<string, unknown>): McpConfig {
  const servers = o.mcpServers;
  const normalized: Record<string, McpServerEntry> = {};
  if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
    for (const [name, val] of Object.entries(servers as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const v = val as Record<string, unknown>;
      if (typeof v.command !== 'string') continue;
      normalized[name] = {
        command: v.command,
        args: Array.isArray(v.args) ? v.args.filter((a): a is string => typeof a === 'string') : [],
        ...(v.env && typeof v.env === 'object'
          ? { env: v.env as Record<string, string> }
          : {}),
      };
    }
  }
  return { ...o, mcpServers: normalized } as McpConfig;
}

/** 判断配置里是否已经注册了 zhshield（用于命令的幂等性提示） */
export function hasZhshieldMcp(existing: unknown): boolean {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false;
  const servers = (existing as Record<string, unknown>).mcpServers;
  if (!servers || typeof servers !== 'object') return false;
  return 'zhshield' in (servers as Record<string, unknown>);
}
