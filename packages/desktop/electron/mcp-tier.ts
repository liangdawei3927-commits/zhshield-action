/**
 * MCP 暴露档位（mcp-tier.ts）— 纯逻辑，主进程与 MCP server 各进程共用。
 *
 * ## 为什么要有这一层
 *
 * 群聊接上码盾 MCP 之后，Agent 会多出 7 个工具，其中 `runInspect` 与
 * `runGuard` **会真的跑扫描甚至测试套件**（冷缓存可达数分钟），
 * `beginAcceptance` / `verifyAcceptance` 会写 `.zhshield` 状态。
 *
 * 「只讨论」档的核心承诺是「只读、不改任何文件、不跑命令」。若把
 * `runGuard` 一并暴露出去，这个承诺就成了空话 —— 而它恰恰是用户
 * 唯一依赖的那句保证。
 *
 * ## 为什么在服务端按档位裁剪，而不是只靠 CLI 参数
 *
 * 实测（2026-11-27）六家能力差异极大：
 *
 * | CLI | 能否按工具白名单硬限制 | 实测结果 |
 * |---|---|---|
 * | Claude | 能，`--allowedTools` | `runGuard` 被真实拒绝 |
 * | Codex | 不能（无 per-tool 开关） | 只读档看不到 tool 列表 |
 * | OpenCode | 不能 | plan 档仍能看到**全部** 7 个工具 |
 *
 * 也就是说「靠 CLI 参数限制」这条路在 OpenCode 上会失效。因此真正的
 * 硬约束必须落在**服务端**：档位不够时工具**根本不注册**，
 * 客户端连工具名都发现不了。CLI 白名单只作为纵深防御的第二层。
 *
 * ## 环境变量而非参数
 *
 * MCP server 是 stdio 子进程，除 env 与 stdin 外没有别的通道。
 * 档位通过 `ZH_SHIELD_MCP_TIER` 传入，由通道层为**每个子进程单独设置** ——
 * 不改 process.env，避免漏给同进程里的其他 spawn。
 */

/** 与群聊三档同名（规划 / 手动 / 自动），便于直接把 ChatPermission 传进来 */
export type McpTier = 'plan' | 'manual' | 'auto';

/** 档位由低到高；比较用数值，避免写一串 if */
const TIER_RANK: Record<McpTier, number> = {
  plan: 0,
  manual: 1,
  auto: 2,
};

/** 档位环境变量名 */
export const MCP_TIER_ENV = 'ZH_SHIELD_MCP_TIER';

/**
 * 缺省档位。
 *
 * **必须是 `auto`**：MCP server 同时服务于外部客户端（Claude Code / Cursor /
 * Trae / VS Code 扩展）。那些链路一直能看到全部工具，若默认收紧，
 * 已经装好的用户会突然发现 `runGuard` 不见了 —— 这是**回归**，不是改进。
 * 收紧只发生在群聊这条**明确传了档位**的路径上。
 */
export const DEFAULT_MCP_TIER: McpTier = 'auto';

/**
 * 归一化：脏值/缺值一律回落到 `auto`（保持外部客户端行为不变）。
 *
 * 旧四档（`discuss` / `docs` / `code` / `all`）**不在这里转换** ——
 * `chat-permission.normalizeChatPermission` 是唯一的迁移入口，
 * 群聊路径上送进来的档位已经归一化过了。这里再写一份映射只会让
 * 「旧 `all` 到底算手动还是自动」出现两套答案。
 */
export function normalizeMcpTier(value: unknown): McpTier {
  return value === 'plan' || value === 'manual' || value === 'auto' ? value : DEFAULT_MCP_TIER;
}

/** 当前档位是否达到 `required`（高挡可覆盖低挡的需求） */
export function tierAllows(tier: McpTier, required: McpTier): boolean {
  return TIER_RANK[normalizeMcpTier(tier)] >= TIER_RANK[required];
}

/**
 * 每个工具要求的最低档位。
 *
 * 判据只有一条：**它会不会产生副作用**。
 *
 * - 只读三件（诊断 / issues / 集成配置）：任何档位都能用，包括规划模式。
 *   没有它们，接 MCP 就没有意义 —— Agent 仍然只能凭空猜。
 * - 验收两件：会写 `.zhshield` 状态（记基线、落判定），但不动源码。
 *   要求手动模式及以上，因为规划模式不该留下任何痕迹。
 * - `runInspect`：跑扫描、写诊断缓存。属「督察类」动作，同样放手动模式。
 * - `runGuard`：可能真实执行测试套件。只给自动模式 —— 这是唯一明确
 *   允许「可跑本地命令」的档位，语义对齐而非另立标准。
 */
export const MCP_TOOL_MIN_TIER: Readonly<Record<string, McpTier>> = {
  getDiagnostics: 'plan',
  getIssues: 'plan',
  getIntegration: 'plan',
  beginAcceptance: 'manual',
  verifyAcceptance: 'manual',
  runInspect: 'manual',
  runGuard: 'auto',
};

/**
 * 该档位下允许暴露的工具名（服务端据此决定注不注册）。
 *
 * 顺序与 {@link MCP_TOOL_MIN_TIER} 一致，便于断言与调试。
 */
export function allowedMcpTools(tier: McpTier): string[] {
  return Object.entries(MCP_TOOL_MIN_TIER)
    .filter(([, required]) => tierAllows(tier, required))
    .map(([name]) => name);
}

/**
 * Claude 风格 `--allowedTools` 需要的完整名字（带 `mcp__<server>__` 前缀）。
 *
 * 只有 Claude 与 CodeBuddy 支持这个参数；其余几家没有等价开关，
 * 其约束由服务端裁剪保证（见文件头）。
 */
export function claudeAllowedToolIds(tier: McpTier, serverName = 'zhshield'): string[] {
  return allowedMcpTools(tier).map((name) => `mcp__${serverName}__${name}`);
}
