/**
 * MCP 验收闭环工具：beginAcceptance / verifyAcceptance。
 *
 * 从 zhshield-mcp.ts 抽出，理由是那个文件已触发 oversized-file：
 * 工具注册与 CLI 调用辅助混在一起，继续堆会同时恶化可读性与文件长度门禁。
 *
 * 判定逻辑**不在这里实现**，统一走 CLI 的 `accept --format json`：
 *  1. node_modules 里的 @zh/refactor 可能是旧副本（实测是 11/15 的拷贝，
 *     缺 acceptance 模块），直接 import 会静默拿到陈旧实现；
 *  2. 人和 AI 因此走同一份判定代码与同一份快照，结论同源可审计；
 *  3. 「什么算修好」属于引擎职责，MCP 只做搬运，避免两处口径漂移。
 */
import { t } from '@zh/i18n';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  baselineReportPath,
  buildNextAction,
  readSnapshot,
  saveScanReport,
  writeSnapshot,
} from './zhshield-acceptance';
import type { AcceptanceReport, AcceptanceTarget, RefactorReport } from './zhshield-acceptance';

/** 扫描与 CLI 调用的注入缝（便于测试，也让本模块不直接依赖 zhshield-mcp 内部的 runCli） */
export interface AcceptanceDeps {
  /** 跑一次重构扫描，返回结构化报告；失败返回 null */
  scanRefactorReport: (root: string) => Promise<RefactorReport | null>;
  /** 调用 CLI，返回 stdout */
  runCli: (
    command: 'accept',
    projectPath: string,
    opts: { format?: 'json' | 'text'; extraArgs?: string[]; timeoutMs?: number },
  ) => Promise<string>;
}

/** 解析 JSON；失败返回 null（不抛异常打断 MCP 会话） */
function parseJsonOrNull(text: string): unknown | null {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** 统计基线里各目标当前的条数，回给 AI 一份「动手前」的确切起点 */
export function countTargetSmells(
  report: RefactorReport,
  targets: AcceptanceTarget[],
  root: string,
): Array<{ file: string; ruleId: string; count: number }> {
  const files = Array.isArray(report?.files) ? report.files : [];
  return targets.map((target) => {
    const rel = target.file.replace(/\\/g, '/');
    const count = files
      .filter((f) => {
        const fp = String(f.filePath ?? '')
          .replace(root, '')
          .replace(/^[/\\]/, '')
          .replace(/\\/g, '/');
        return fp === rel || fp.endsWith(`/${rel}`);
      })
      .reduce(
        (n, f) =>
          n + (Array.isArray(f.smells) ? f.smells.filter((s) => s.ruleId === target.ruleId).length : 0),
        0,
      );
    return { file: rel, ruleId: target.ruleId, count };
  });
}

/** 工具入参 schema（抽成常量，避免两个注册函数里各写一遍导致口径漂移） */
const PROJECT_PATH_SCHEMA = {
  projectPath: z.string().optional().describe(t('mcp.projectPathDesc')),
};

const BEGIN_ARGS_SCHEMA = {
  ...PROJECT_PATH_SCHEMA,
  targets: z
    .array(
      z.object({
        file: z.string().describe(t('mcp.acceptTargetFileDesc')),
        ruleId: z.string().describe(t('mcp.acceptTargetRuleDesc')),
      }),
    )
    .min(1)
    .describe(t('mcp.acceptTargetsDesc')),
};

/** beginAcceptance 的 handler：记录基线快照 */
async function handleBeginAcceptance(
  deps: AcceptanceDeps,
  projectPath: string | undefined,
  targets: AcceptanceTarget[],
) {
  const root = projectPath ?? process.cwd();
  // 用 --report 落盘再读文件，而不是解析 stdout：CLI 的 --format json 只决定
  // **落盘文件**的格式，stdout 始终是人类可读的彩色文本（实测如此）。
  const report = await deps.scanRefactorReport(root);
  if (!report) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: t('mcp.scanFailed') }) }],
    };
  }
  const snapshot = await writeSnapshot(root, targets, report);
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          ok: true,
          capturedAt: snapshot.capturedAt,
          projectPath: root,
          targets,
          baselineSmells: countTargetSmells(report, targets, root),
          next: t('mcp.beginAcceptanceNext'),
        }),
      },
    ],
  };
}

/** verifyAcceptance 的 handler：重新扫描并与基线比对 */
async function handleVerifyAcceptance(deps: AcceptanceDeps, projectPath: string | undefined) {
  const root = projectPath ?? process.cwd();
  const snapshot = await readSnapshot(root);
  if (!snapshot) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: t('mcp.noSnapshot') }) }],
    };
  }
  const report = await deps.scanRefactorReport(root);
  if (!report) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: t('mcp.scanFailed') }) }],
    };
  }
  const afterPath = await saveScanReport(root, report);

  // 用裸报告作为 --before：accept 按 RefactorReport 解析，喂带包装的快照会读不到
  // issues（实测表现为 stdout 为空、exit 1）。也不要把 format 放进 extraArgs ——
  // runCli 已按 opts.format 追加过一次，重复的 --format 会让参数解析错位。
  const args = [
    '--before',
    baselineReportPath(root),
    '--after',
    afterPath,
    ...snapshot.targets.flatMap((target) => ['--target', `${target.file}:${target.ruleId}`]),
  ];
  const verdictJson = await deps.runCli('accept', root, {
    format: 'json',
    extraArgs: args,
    timeoutMs: 60_000,
  });
  const verdict = parseJsonOrNull(verdictJson);
  if (!verdict) {
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            ok: false,
            error: t('mcp.acceptUnparseable'),
            raw: verdictJson.slice(0, 500),
          }),
        },
      ],
    };
  }
  // 附带可执行的下一步指令：只给 passed:false 等于让 AI 靠猜重试
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          { ok: true, ...(verdict as object), next: buildNextAction(verdict as AcceptanceReport) },
          null,
          2,
        ),
      },
    ],
  };
}

/**
 * 注册两个验收闭环工具。
 *
 * `allow` 是档位门控（见 `mcp-tier.ts`）：不通过的工具**不注册**，
 * 客户端因此连工具名都发现不了。这是唯一跨厂商有效的硬约束 ——
 * OpenCode 实测在 plan 档仍能看到全部工具，CLI 层参数管不住工具发现。
 */
export function registerAcceptanceTools(
  server: McpServer,
  deps: AcceptanceDeps,
  allow: (tool: string) => boolean = () => true,
): void {
  if (allow('beginAcceptance'))
    server.tool(
      'beginAcceptance',
      t('mcp.beginAcceptanceDesc'),
      BEGIN_ARGS_SCHEMA,
      async ({ projectPath, targets }) => handleBeginAcceptance(deps, projectPath, targets),
    );

  if (allow('verifyAcceptance'))
    server.tool(
      'verifyAcceptance',
      t('mcp.verifyAcceptanceDesc'),
      PROJECT_PATH_SCHEMA,
      async ({ projectPath }) => handleVerifyAcceptance(deps, projectPath),
    );
}

