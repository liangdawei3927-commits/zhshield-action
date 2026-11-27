/**
 * MCP 侧对 zhshield CLI 的派发封装。
 *
 * 从 `zhshield-mcp.ts` 抽出：这一组关心的是「怎么找到 CLI、怎么跑、失败怎么翻译」，
 * 与 MCP 的工具注册正交。抽出来后主文件只剩工具声明，也回到行数门禁之内。
 */
import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { t } from '@zh/i18n';
import { sanitizeEnv } from '@zh/shared';
import type { RefactorReport } from './zhshield-acceptance';

const execFileAsync = promisify(execFile);

interface CliInvocation {
  cmd: string;
  args: string[];
  cwd: string;
}

/** MCP 可触达的 CLI 命令。accept 为离线比对，不派发扫描器 */
export type CliCommand = 'inspect' | 'guard' | 'refactor' | 'pipeline' | 'accept';

async function resolveCliInvocation(
  command: CliCommand,
  projectPath: string,
  extraArgs: string[] = [],
): Promise<CliInvocation | null> {
  // 必须指向 zhshield.js —— 它是 package.json 的 bin/main，也是唯一入库的产物。
  // 旧实现指向 dist/index.js：那是 tsc 的中间产物、**未入库**，新克隆的仓库里根本不存在；
  // 而开发机上遗留的旧 index.js 会抢先命中，导致 MCP 实际调用的是数月前的陈旧 CLI
  //（实测该残留文件里没有 accept 命令，等于 MCP 永远够不到新能力）。
  const cliDist = join(__dirname, '..', '..', 'cli', 'dist', 'zhshield.js');
  const cliSrc = join(__dirname, '..', '..', 'cli', 'src', 'index.ts');
  // monorepo 根（node_modules 与本地 tsx 所在），npx 需在此目录解析本地工具
  const repoRoot = join(__dirname, '..', '..', '..');

  try {
    await access(cliDist);
    return {
      cmd: 'node',
      args: [cliDist, command, '--dir', projectPath, ...extraArgs],
      cwd: projectPath,
    };
  } catch {
    // dist 不存在，回退到 src + 本地 tsx
  }
  try {
    await access(cliSrc);
    // --no-install 且 cwd=repoRoot：强制使用 monorepo 本地 tsx，避免 npx 从
    // npm 缓存下载另一版本 tsx 导致 @zh/* workspace 包解析失败（MODULE_NOT_FOUND）
    return {
      cmd: 'npx',
      args: ['--no-install', 'tsx', cliSrc, command, '--dir', projectPath, ...extraArgs],
      cwd: repoRoot,
    };
  } catch {
    return null;
  }
}

/** 调用 zhshield CLI（自动探测 dist/src） */
export async function runCli(
  command: CliCommand,
  projectPath: string,
  opts: {
    sop?: boolean;
    dryRun?: boolean;
    format?: 'json' | 'text';
    /** 追加的原始命令行参数（accept 的 --before/--after/--target 走这里） */
    extraArgs?: string[];
    /** 单次调用超时；accept 是纯文件比对，不必等默认的 10 分钟 */
    timeoutMs?: number;
  } = {},
): Promise<string> {
  const invocation = await resolveCliInvocation(command, projectPath, opts.extraArgs ?? []);
  if (!invocation) {
    return JSON.stringify({ ok: false, error: t('mcp.cliNotFound') });
  }

  const args = [...invocation.args];
  if (opts.sop) args.push('--sop');
  if (opts.dryRun) args.push('--dry-run');
  if (opts.format) args.push('--format', opts.format);

  try {
    const { stdout } = await execFileAsync(invocation.cmd, args, {
      // guard 的 TEST-001 会真实执行整套测试（冷缓存约 4 分钟），60s 超时会把
      // 尚未完成的检查整体杀死，导致诊断误报「未发现测试用例」
      timeout: opts.timeoutMs ?? 600_000,
      maxBuffer: 2 * 1024 * 1024,
      cwd: invocation.cwd,
      env: sanitizeEnv(),
    });
    return (
      stdout || JSON.stringify({ ok: true, message: t('mcp.commandDoneNoOutput', { command }) })
    );
  } catch (err) {
    // accept 用 exit 1 表达「验收未通过」，这不是执行失败 —— stdout 里有完整结论。
    // 旧逻辑把所有非零退出都当作 error，会把「判定为未修复」误报成「命令执行失败」，
    // 让 AI 收到错误信号去重试，而不是去修代码。
    const failed = err as { stdout?: unknown; code?: unknown };
    if (command === 'accept' && failed.code === 1 && typeof failed.stdout === 'string') {
      return failed.stdout;
    }
    const output =
      err && typeof err === 'object' && 'stdout' in err
        ? String((err as { stdout: unknown }).stdout)
        : err instanceof Error
          ? err.message
          : String(err);
    return JSON.stringify({ ok: false, error: t('mcp.commandFailed', { command }), output });
  }
}

/**
 * 跑一次重构扫描并取回结构化报告。
 *
 * 必须走 `--report <file>` + 读文件，不能解析 stdout：CLI 的 `--format json` 决定的是
 * **落盘文件**的格式，stdout 永远是人类可读的彩色文本（实测 `refactor --format json`
 * 的 stdout 以「智汇码盾 — 代码质量管理报告」开头）。依赖 stdout 会永远拿不到 JSON。
 *
 * 报告落在临时目录而非 .zhshield/acceptance：baseline 与 after 由调用方分别写，
 * 这里避免中间产物覆盖已记录的快照。
 */
export async function scanRefactorReport(root: string): Promise<RefactorReport | null> {
  const tmpDir = join(root, '.zhshield', 'acceptance');
  const tmpPath = join(tmpDir, `scan-${Date.now()}.json`);
  await mkdir(tmpDir, { recursive: true });
  const out = await runCli('refactor', root, {
    extraArgs: ['--format', 'json', '--report', tmpPath],
  });
  // runCli 在命令失败时返回 {"ok":false,...}，不是 JSON 报告
  if (out.trim().startsWith('{"ok":false')) return null;
  try {
    const text = await readFile(tmpPath, 'utf-8');
    const parsed = JSON.parse(text) as RefactorReport;
    return Array.isArray(parsed?.files) ? parsed : null;
  } catch {
    return null;
  } finally {
    await rm(tmpPath, { force: true }).catch(() => undefined);
  }
}
