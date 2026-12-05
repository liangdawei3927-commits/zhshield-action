import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { t } from '@zh/i18n';
import {
  applyIssueQuery,
  extractReportIssues,
  trimDiagnostics,
  DEFAULT_ISSUE_LIMIT,
  type IssueQuery,
} from './mcp-diagnostics-shaping';
import { runCli, scanRefactorReport } from './mcp-cli';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
// 深路径直取：@zh/guard 的桶文件会连带加载 eslint / typescript-eslint / sonarjs
// 整套引擎，实测 require 耗时 9.7s，直接把 MCP server 的 stdio 握手拖过 Codex 的
// 30s 上限（实测报 "timed out handshaking with MCP server after 30s"）。
// guard-report-store 只依赖 node:fs / node:path，改走子路径后降到 5ms。
// 注意必须带 .js 后缀：package.json exports 的 "./*" 映射到 ./dist/*，Node 不做扩展名补全。
import { listGuardReports } from '@zh/guard/guard-report-store.js';
import type { GuardReportRecord } from '@zh/guard/guard-report-store.js';
import { persistDiagnosticsFromEntries, readAggregatedDiagnostics } from './zh-diagnostics';
import type { DiagnosticEntry } from './zh-diagnostics';
import { registerAcceptanceTools } from './zhshield-mcp-acceptance';
import {
  MCP_TIER_ENV,
  MCP_TOOL_MIN_TIER,
  normalizeMcpTier,
  tierAllows,
  type McpTier,
} from './mcp-tier';

const server = new McpServer({ name: 'zhshield', version: '1.1.0' });

/**
 * 本次进程的暴露档位。
 *
 * 群聊通道会按四档权限为**每个子进程单独设置** `ZH_SHIELD_MCP_TIER`；
 * 外部客户端（Claude Code / Cursor / Trae / VS Code 扩展）不设该变量，
 * 归一到 `all` —— 它们此前就能看到全部工具，默认收紧等于制造回归。
 */
const TIER: McpTier = normalizeMcpTier(process.env[MCP_TIER_ENV]);

/**
 * 该工具在本档位下是否注册。
 *
 * 判断放在**注册前**而不是工具回调里：不注册则客户端连工具名都发现不了，
 * 这是唯一跨厂商都有效的硬约束（OpenCode 实测在 plan 档仍能看到全部工具，
 * CLI 层的权限参数管不住 MCP 工具发现）。
 */
function exposes(tool: string): boolean {
  const min = MCP_TOOL_MIN_TIER[tool];
  // 未登记的工具有两种可能：新加工具忘了登记，或拼写错误。
  // 一律按「不暴露」处理（fail-closed），否则新工具会默认全档可见。
  if (min === undefined) return false;
  return tierAllows(TIER, min);
}

// ─── 辅助：读取 .zhshield 下的 JSON 文件 ────────────────────
async function readZhshieldJson(root: string, relativePath: string): Promise<string> {
  const filePath = join(root, '.zhshield', relativePath);
  try {
    const text = await readFile(filePath, 'utf-8');
    // 空文件（如未配置的 integration.json）返回结构化错误，避免调用方拿到非法 JSON
    if (text.trim() === '') {
      return JSON.stringify({ ok: false, error: t('mcp.emptyFile', { relativePath }) });
    }
    return text;
  } catch {
    return JSON.stringify({ ok: false, error: t('mcp.fileNotFound', { relativePath }) });
  }
}

// ─── 辅助：静默读取 .zhshield 下的 JSON 文件（缺失返回 null） ──
async function tryReadZhshieldJson(root: string, relativePath: string): Promise<string | null> {
  try {
    return await readFile(join(root, '.zhshield', relativePath), 'utf-8');
  } catch {
    return null;
  }
}

// ─── 辅助：诊断读取（含首次引导） ──────────────────────────
// AI 工具接入全新项目的常态是目标项目从未做过体检（无 latest.json）。
// 直接返回 fileNotFound 会让调用方一无所获——首次引导自动触发一次巡检，
// 保证冷启动调用必有结果。巡检后仍无 latest.json（该文件是桌面端专属
// 缓存，CLI 不落盘），则回退读取 CLI 写出的巡检报告 zhshield.json。
interface DiagnosticsRead {
  text: string;
  bootstrapped: boolean;
}

/** 聚合各域快照：latest.json 只保留最后写入的引擎结果，直读会丢失其他域 */
async function aggregateDiagnostics(root: string, text: string): Promise<string> {
  try {
    const parsed = JSON.parse(text) as { issues?: unknown };
    // 首次引导的回退包装形态没有 issues 数组，保持原样
    if (!Array.isArray(parsed.issues)) return text;
  } catch {
    return text;
  }
  const aggregated = await readAggregatedDiagnostics(root);
  return aggregated ? JSON.stringify(aggregated) : text;
}

async function readDiagnosticsWithBootstrap(root: string): Promise<DiagnosticsRead> {
  const existing = await tryReadZhshieldJson(root, 'diagnostics/latest.json');
  if (existing !== null) {
    return { text: await aggregateDiagnostics(root, existing), bootstrapped: false };
  }

  // --format json：CLI 仅在 json 格式下落盘巡检报告 zhshield.json，
  // text 格式只打印不写文件，首次引导将拿不到任何持久化结果
  await runCli('inspect', root, { format: 'json' });

  const afterScan = await tryReadZhshieldJson(root, 'diagnostics/latest.json');
  if (afterScan !== null) {
    return { text: await aggregateDiagnostics(root, afterScan), bootstrapped: true };
  }

  try {
    const report = await readFile(join(root, 'zhshield.json'), 'utf-8');
    return {
      text: JSON.stringify({
        ok: true,
        bootstrapped: true,
        note: t('mcp.bootstrapReportFallback'),
        report: JSON.parse(report),
      }),
      bootstrapped: true,
    };
  } catch {
    return {
      text: JSON.stringify({
        ok: false,
        bootstrapped: true,
        error: t('mcp.fileNotFound', { relativePath: 'diagnostics/latest.json' }),
      }),
      bootstrapped: true,
    };
  }
}

// ─── 辅助：toolError 分离、排序与裁剪见 mcp-diagnostics-shaping.ts ───

async function filterIssues(root: string, query: IssueQuery): Promise<string> {
  const { text } = await readDiagnosticsWithBootstrap(root);
  let parsed: {
    issues?: ReadonlyArray<Record<string, unknown>>;
    report?: Record<string, unknown>;
    note?: string;
  };
  try {
    parsed = JSON.parse(text);
  } catch {
    return JSON.stringify({ ok: false, error: t('mcp.diagnosticsUnparseable') });
  }
  // 首次引导的回退形态：latest.json 缺失时返回的是巡检报告包装（issues 嵌在 report 内）。
  // 旧实现在此直接 return 原文 —— source/severity/category/limit 全部失效（实测传入
  // severity=error 仍返回全量），且调用方拿到的结构与其他分支不一致。改为取 report.issues
  // 走同一套过滤链路，并把引导说明保留在 note 字段。
  const rawIssues: ReadonlyArray<Record<string, unknown>> | undefined = Array.isArray(parsed.issues)
    ? parsed.issues
    : extractReportIssues(parsed.report);
  if (!rawIssues) return text;

  const filtered = applyIssueQuery(rawIssues, query);
  return JSON.stringify({
    ok: true,
    total: filtered.total,
    returned: filtered.issues.length,
    truncated: filtered.truncated,
    issues: filtered.issues,
    ...(typeof parsed.note === 'string' ? { note: parsed.note } : {}),
    toolErrors: {
      count: filtered.toolErrors.length,
      note: t('mcp.toolErrorsNote'),
      items: filtered.toolErrors,
    },
  });
}

// ─── 辅助：CLI 探测与派发见 mcp-cli.ts ─────────────────────

// 注：以下每个 `if (exposes(...))` 都是**档位门控**。不注册而非注册后拒绝调用，
// 是刻意的 —— 客户端能否发现工具，各家行为不同（OpenCode 在 plan 档仍能看到
// 全部工具），只有在注册阶段裁掉才跨厂商一致。见 mcp-tier.ts 文件头。

// ─── 工具 1：读取体检诊断 ──────────────────────────────────
if (exposes('getDiagnostics'))
  server.tool(
    'getDiagnostics',
    t('mcp.getDiagnosticsDesc'),
    {
      projectPath: z.string().optional().describe(t('mcp.projectPathDesc')),
      includeFiles: z.boolean().optional().describe(t('mcp.includeFilesDesc')),
    },
    async ({ projectPath, includeFiles }) => {
      const root = projectPath ?? process.cwd();
      const { text } = await readDiagnosticsWithBootstrap(root);
      // 默认省略 files 段（逐文件计数），避免把整包诊断塞进 AI 上下文
      return { content: [{ type: 'text', text: trimDiagnostics(text, includeFiles === true) }] };
    },
  );

// ─── 工具 1b：按条件过滤 issues（便于 Trae/AI 精准取数） ────
if (exposes('getIssues'))
  server.tool(
    'getIssues',
    t('mcp.getIssuesDesc'),
    {
      projectPath: z.string().optional().describe(t('mcp.projectPathDesc')),
      severity: z
        .enum(['error', 'warning', 'info'])
        .optional()
        .describe(t('mcp.severityFilterDesc')),
      category: z.string().optional().describe(t('mcp.categoryFilterDesc')),
      source: z
        .enum(['guard', 'inspect', 'refactor', 'deps', 'techdebt', 'security', 'performance'])
        .optional()
        .describe(t('mcp.sourceFilterDesc')),
      limit: z.number().int().min(1).max(500).optional().describe(t('mcp.limitDesc')),
    },
    async ({ projectPath, severity, category, source, limit }) => {
      const root = projectPath ?? process.cwd();
      const text = await filterIssues(root, { severity, category, source, limit });
      return { content: [{ type: 'text', text }] };
    },
  );

// ─── 工具 2：读取集成配置 ──────────────────────────────────
if (exposes('getIntegration'))
  server.tool(
    'getIntegration',
    t('mcp.getIntegrationDesc'),
    { projectPath: z.string().optional().describe(t('mcp.projectPathDesc')) },
    async ({ projectPath }) => {
      const root = projectPath ?? process.cwd();
      const text = await readZhshieldJson(root, 'integration.json');
      return { content: [{ type: 'text', text }] };
    },
  );

// ─── 工具 3：触发巡检 ──────────────────────────────────────
if (exposes('runInspect'))
  server.tool(
    'runInspect',
    t('mcp.runInspectDesc'),
    {
      projectPath: z.string().describe(t('mcp.inspectProjectPathDesc')),
      sop: z.boolean().optional().describe(t('mcp.sopModeDesc')),
    },
    async ({ projectPath, sop }) => {
      const text = await runCli('inspect', projectPath, { sop });
      return { content: [{ type: 'text', text }] };
    },
  );

// ─── 辅助：guard 记录 → 诊断条目（与桌面 IPC normalizeGuardSource 同一语义） ──
function guardRecordToDiagnostics(record: GuardReportRecord): DiagnosticEntry[] {
  return record.checks
    .filter((check) => check.status !== 'passed')
    .map((check) => ({
      ruleId: check.checkId,
      severity: check.severity,
      category: 'quality',
      message: check.message,
      file: '',
      autoFixable: false,
      source: 'guard' as const,
      fingerprint: `${check.checkId}:${check.adapter}:0`,
    }));
}

// ─── 工具 4：触发门禁检查（dry-run 只报告不阻断） ──────────
// 只给「自动」档：它可能真实执行测试套件（冷缓存可达数分钟），
// 与四档里唯一明确授权「可跑本地命令」的那一档语义对齐。
if (exposes('runGuard'))
  server.tool(
    'runGuard',
    t('mcp.runGuardDesc'),
    {
      projectPath: z.string().describe(t('mcp.guardProjectPathDesc')),
      sop: z.boolean().optional().describe(t('mcp.guardSopModeDesc')),
    },
    async ({ projectPath, sop }) => {
      const text = await runCli('guard', projectPath, { sop, dryRun: true });
      // 检查完成后落盘诊断：CLI 已写入 guard-reports.jsonl（非 SOP 模式），
      // 同步更新 latest.json，保证 getDiagnostics 反映最新门禁结果而非上次体检
      if (!sop) {
        try {
          const records = listGuardReports(projectPath, 1);
          if (records.length > 0) {
            // A1：锚门禁记录自带时间，重复落盘只记一条历史
            await persistDiagnosticsFromEntries(
              projectPath,
              guardRecordToDiagnostics(records[0]),
              ['guard'],
              {
                generatedAt: records[0].timestamp,
              },
            );
          }
        } catch (e) {
          console.warn('[zhshield-mcp] 诊断落盘失败:', e instanceof Error ? e.message : String(e));
        }
      }
      return { content: [{ type: 'text', text }] };
    },
  );

// ─── Resources：补 resources/list 能力声明 ────────────────
// McpServer 只在注册了 resource 时才向客户端声明 resources 能力（SDK 内
// setResourceRequestHandlers 才 registerCapabilities）。只注册 tool 的服务端
// 对 resources/list 返回 -32601。
//
// 实测（2026-11-23，ACP 探针）：Claude Code 容忍该错误、照常调用工具；但 Codex
// 的 codex_core::tools::router 先探测 resources/list，收到 -32601 即判定该 MCP
// server 不可用并整条链路退回自行 grep 源码 —— 码盾的诊断数据对它完全隐形。
//
// 以下三个均为只读投影，不新增任何写入口，符合「工具半自动」原则。
const JSON_MIME = 'application/json';

server.registerResource(
  'diagnostics-latest',
  'zhshield://diagnostics/latest',
  {
    title: t('mcp.resourceDiagnosticsTitle'),
    description: t('mcp.resourceDiagnosticsDesc'),
    mimeType: JSON_MIME,
  },
  async (uri) => {
    const { text } = await readDiagnosticsWithBootstrap(process.cwd());
    return {
      contents: [{ uri: uri.href, mimeType: JSON_MIME, text: trimDiagnostics(text, false) }],
    };
  },
);

// 按严重等级取数的 URI 模板：zhshield://issues/error | warning | info
// 需要指定 projectPath 或 category/source 过滤时走 getIssues 工具；
// resource 只服务「零参数快速取数」场景，故根目录固定为进程 cwd。
server.registerResource(
  'issues-by-severity',
  new ResourceTemplate('zhshield://issues/{severity}', {
    // 三个等级全部枚举出来，客户端无需先读模板即可发现可用 URI
    list: async () => ({
      resources: ['error', 'warning', 'info'].map((level) => ({
        uri: `zhshield://issues/${level}`,
        name: `issues-${level}`,
        mimeType: JSON_MIME,
      })),
    }),
    complete: {
      severity: (value) => ['error', 'warning', 'info'].filter((level) => level.startsWith(value)),
    },
  }),
  {
    title: t('mcp.resourceIssuesTitle'),
    description: t('mcp.resourceIssuesDesc'),
    mimeType: JSON_MIME,
  },
  async (uri, { severity }) => {
    const level = typeof severity === 'string' ? severity : 'error';
    const allowed = new Set(['error', 'warning', 'info']);
    // 非法等级不抛错：回落 error，避免客户端因 URI 拼错而拿不到任何数据
    const text = await filterIssues(process.cwd(), {
      severity: allowed.has(level) ? level : 'error',
      limit: DEFAULT_ISSUE_LIMIT,
    });
    return { contents: [{ uri: uri.href, mimeType: JSON_MIME, text }] };
  },
);

server.registerResource(
  'integration',
  'zhshield://integration',
  {
    title: t('mcp.resourceIntegrationTitle'),
    description: t('mcp.resourceIntegrationDesc'),
    mimeType: JSON_MIME,
  },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: JSON_MIME,
        text: await readZhshieldJson(process.cwd(), 'integration.json'),
      },
    ],
  }),
);

// ─── 工具 5：验收闭环（begin / verify）─────────────────────
// 实现在 zhshield-mcp-acceptance.ts：工具注册与 CLI 调用分离，避免本文件超长。
// 传入 exposes 作为档位门控：只讨论档下这两件根本不注册。
registerAcceptanceTools(server, { scanRefactorReport, runCli }, exposes);

/**
 * 父进程（各家 CLI）关闭 stdin 或被杀时，MCP server 必须跟着退出。
 *
 * 原先只连 transport、不处理退出：OpenCode 跑完一轮后 CLI 等 MCP 子进程结束，
 * 而 MCP 子进程等 stdin 上永远不会再来的消息 —— 两边互等，`opencode run`
 * 永不退出，应用只能等 180s 判「响应超时」。2026-12-05 实测一条进程挂了 6 小时。
 *
 * stdin 的 `end`/`close` 是父进程关闭管道的可靠信号；SIGTERM/SIGINT 覆盖
 * 主动杀进程；watchdog 兜底父进程被 SIGKILL 后 ppid 变成 1 的情形。
 */
function installShutdownHandlers(): void {
  const shutdown = () => process.exit(0);
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  const watchdog = setInterval(() => {
    if (process.ppid === 1) shutdown();
  }, 5_000);
  // 不能因为这个兜底定时器把进程钉住：正常运行时它不该是「活着的理由」
  watchdog.unref();
}
installShutdownHandlers();

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
  process.stderr.write(`[zhshield-mcp] 启动失败: ${message}\n`);
  process.exitCode = 1;
});
