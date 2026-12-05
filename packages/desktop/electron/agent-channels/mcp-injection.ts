/**
 * 把码盾 MCP 接进群聊通道（mcp-injection.ts）— 主进程侧。
 *
 * ## 为什么需要这一层
 *
 * 在此之前，群聊里的六个模型是在**看不见检测数据**的情况下讨论代码的：
 * 六个通道都没有向 CLI 传递任何 MCP 配置，于是那 400+ 条结构化发现对它们
 * 完全隐形，只能靠自带 grep 从零理解项目。能力全都在（5+2 个 MCP 工具、
 * `skills/zhshield/SKILL.md`、已打进 asarUnpack 的 `zhshield-mcp.js`），
 * 缺的只是这根线。
 *
 * ## 六家的 MCP 入口差异极大（2026-11-27 本机实测）
 *
 * | CLI | 注入方式 | 能否按工具白名单硬限制 | 实测结论 |
 * |---|---|---|---|
 * | Claude | `--mcp-config <file>` | 能，`--allowedTools` | 实调 `getIssues` 返回 403；`runGuard` 被真实拒绝 |
 * | Codex | `-c mcp_servers.x.command=...` | **不能** | 只读档看不到 tool；但可读 resource（返回 430） |
 * | OpenCode | `OPENCODE_CONFIG=<file>` | **不能** | plan 档仍能看到全部 7 个工具 |
 * | Gemini | `GEMINI_CLI_HOME` 下 settings.json | 不能 | 未登录，未验证 |
 * | Cursor | `.cursor/mcp.json` | 需 `--approve-mcps` | 未实测 |
 * | CodeBuddy | `--mcp-config <file>` | 未验证 | 触发限流，未验证 |
 *
 * **关键结论：不能只靠 CLI 参数限制权限。** OpenCode 在只读的 plan 档下
 * 仍能看到 `runGuard`，说明「工具发现」不受权限模式约束。因此真正的
 * 硬约束落在两处：
 *
 * 1. **服务端按档位裁剪**（`mcp-tier.ts` + `ZH_SHIELD_MCP_TIER` 环境变量）——
 *    档位不够的工具根本不注册，跨厂商一致；
 * 2. **Claude / CodeBuddy 的 `--allowedTools`** —— 纵深防御的第二层。
 *
 * ## 为什么只对实测通过的家开启
 *
 * 未验证的家（Gemini 未登录、Cursor 未实测、CodeBuddy 限流）默认**不注入**。
 * 理由不是保守，而是：注入失败时的表现是「Agent 以为有工具、调用后报错」，
 * 比「没有工具」更糟 —— 它会让模型把时间浪费在无效重试上，
 * 还会把错误信息混进讨论正文。等实测通过再开，是唯一能保证质量的做法。
 */

import { isAbsolute } from 'node:path';
import {
  allowedMcpTools,
  claudeAllowedToolIds,
  MCP_TIER_ENV,
  type McpTier,
} from '../mcp-tier';

/**
 * 支持注入且已实测的家。新增前必须先在本机实测，不允许「照文档推测」。
 *
 * 三家的共同点是：都能用**文件或参数**指定 MCP，且不改用户已有配置文件。
 * Gemini / Cursor 只能改用户级配置，CodeBuddy 尚未验证 —— 三者都排除。
 */
const VERIFIED_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'codex', 'opencode']);

/** 该 provider 是否已实测通过、可安全注入 */
export function canInjectMcp(provider: string, configPath: string | null): boolean {
  return configPath !== null && isAbsolute(configPath) && VERIFIED_PROVIDERS.has(provider);
}

/**
 * MCP server 的绝对路径。
 *
 * 打包后 `__dirname` 指向 `app.asar/dist-electron`。这里**保留 asar 路径**，
 * 不要换成 `app.asar.unpacked`：server 是独立 Node 进程，模块解析要沿目录
 * 找到 `app.asar/node_modules`；换到 unpacked 后 `@zh/i18n` 这类 workspace
 * 包会找不到，server 启动即报 `Cannot find module '@zh/i18n'`，OpenCode
 * 会卡在 MCP 初始化直到 180s 超时（2026-12-05 实测）。
 *
 * Electron 二进制以 `ELECTRON_RUN_AS_NODE=1` 运行时能读 asar 内部路径，
 * 也能完成上述模块解析；这条环境变量已由各家的 MCP 配置一并注入。
 *
 * 允许 `ZH_SHIELD_MCP_PATH` 覆盖：开发态与测试不必依赖真实构建产物，
 * 也便于用户在非标准安装布局下手动指定。
 */
export function resolveMcpServerPath(dirname: string): string {
  const override = process.env.ZH_SHIELD_MCP_PATH?.trim();
  if (override) return override;

  return `${dirname}/zhshield-mcp.js`;
}

/** 写入 MCP 配置文件的完整内容（Claude / CodeBuddy 风格的 JSON） */
export function buildMcpConfigContent(serverPath: string): string {
  return JSON.stringify(
    {
      // Claude 与 CodeBuddy 都用 `mcpServers` 键；OpenCode 的格式不同，
      // 故 OpenCode 走它自己的 JSON（见 opencodeConfigContent）
      mcpServers: {
        zhshield: {
          command: process.execPath,
          args: [serverPath],
          // 打包后 process.execPath 是 Electron 二进制；不带这个变量会按 GUI 启动，
          // MCP 握手永远等不到，CLI 只能挂到超时。
          env: { ELECTRON_RUN_AS_NODE: '1' },
        },
      },
    },
    null,
    2,
  );
}

/** OpenCode 的 MCP 配置内容（键名与结构都与 Claude 不同，实测确认） */
export function opencodeConfigContent(serverPath: string): string {
  return JSON.stringify(
    {
      mcp: {
        zhshield: {
          type: 'local',
          command: [process.execPath, serverPath],
          enabled: true,
          // 同 Claude 风格：确保 Electron 二进制以 Node 模式跑 MCP server，
          // 否则它会尝试开 GUI，OpenCode 一直等 MCP 握手直到 180s 超时。
          environment: { ELECTRON_RUN_AS_NODE: '1' },
        },
      },
    },
    null,
    2,
  );
}

/**
 * 给子进程追加的环境变量。
 *
 * **档位变量必须传**：MCP server 是 CLI 的孙进程，它读的是自己 env 里的
 * `ZH_SHIELD_MCP_TIER`。只在参数里写档位而不同步 env，服务端会回落到
 * 默认档（`all`），裁剪就完全失效了 —— 这是本设计最容易漏的一环。
 *
 * 只返回给本次 spawn 的增量，**不改 process.env**：群聊里多家并发发言时，
 * 改全局会让先跑的那家拿到后一家的档位。
 */
export function mcpEnvFor(
  provider: string,
  mcp: { configPath: string | null; tier: McpTier } | undefined,
): Record<string, string> | undefined {
  if (!mcp || !canInjectMcp(provider, mcp.configPath)) return undefined;

  const env: Record<string, string> = { [MCP_TIER_ENV]: mcp.tier };
  if (provider === 'opencode') {
    // OpenCode 只能从环境变量指定的配置文件读 MCP
    env.OPENCODE_CONFIG = mcp.configPath as string;
  }
  return env;
}

/**
 * 参数尾部的 MCP 注入（各家不共用一套参数，故按 provider 分派）。
 *
 * `configPath` 为 null 时返回空数组：宁可不接，也不要让 Agent
 * 看到半截配置 —— 那会让它以为有工具、调用后失败。
 */
export function mcpArgs(
  provider: string,
  mcp: { configPath: string | null; tier: McpTier } | undefined,
): string[] {
  if (!mcp || !canInjectMcp(provider, mcp.configPath)) return [];
  const path = mcp.configPath as string;

  switch (provider) {
    case 'claude':
      return [
        '--mcp-config',
        path,
        // 纵深防御：即使服务端已按档位裁剪，这里再收一次。
        // 实测 `runGuard` 会被真实拒绝（不只是提示），且不会放开文件写。
        '--allowedTools',
        claudeAllowedToolIds(mcp.tier).join(','),
      ];
    case 'codex':
      // Codex 没有 per-tool 白名单，且工具可见性受 sandbox 影响
      // （实测 read-only 下看不到 tool、但能读 resource）。约束仍由服务端档位保证。
      //
      // 注意这里传的是 **JSON 数组字面量**，不是文件路径 —— Codex 的
      // `-c` 按 TOML 解析，`args` 必须是数组而不是字符串。
      return [
        '-c',
        `mcp_servers.zhshield.command="${process.execPath}"`,
        '-c',
        `mcp_servers.zhshield.args=["${path}"]`,
      ];
    case 'opencode':
      // OpenCode 从 OPENCODE_CONFIG 读，无需命令行参数（见 mcpEnvFor）
      return [];
    default:
      return [];
  }
}

/**
 * 提示词里的「检测数据可用性」说明。
 *
 * 不接 MCP 时必须**明确说出来**，否则模型会以为自己该去 grep 源码，
 * 或者更糟 —— 编造出「我检查了诊断报告」这种不存在的事实。
 *
 * 接上 MCP 时也要点明数据是缓存，避免它把「getIssues 返回 403」
 * 当成实时库存。
 */
export function mcpPromptNote(mcp: { configPath: string | null; tier: McpTier } | undefined): string {
  if (!mcp || mcp.configPath === null) {
    return (
      '\n\n【检测数据 · 不可用】本次没有接入码盾的诊断工具。' +
      '如果你需要项目的问题清单，请明确说明「我没有检测数据」，' +
      '不要凭阅读源码猜测数量或结论。'
    );
  }

  const allowed = allowedMcpTools(mcp.tier);
  const canRefresh = allowed.includes('runInspect');
  return (
    `\n\n【检测数据 · 可用】你可以调用码盾的 MCP 工具读取真实检测结果：${allowed.join(' / ')}。\n` +
    '注意：这些工具返回的是**最近一次体检的缓存结果**，不是实时分析。' +
    (canRefresh
      ? '需要最新数据时先调 runInspect 刷新。'
      : '本档位不能刷新缓存（runInspect 未开放），结论请注明「基于上次体检」。') +
    '\n汇报时请给出具体数字与规则 id，不要只说「有一些问题」。'
  );
}
