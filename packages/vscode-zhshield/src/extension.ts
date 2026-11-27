/**
 * VSCode / Cursor 扩展入口（extension.ts）。
 *
 * 这里只做「接线」：读文件、调 CLI、注册诊断与命令。
 * 所有判断逻辑都在 diagnostics.ts / mcp-config.ts / collaboration.ts 里，
 * 那三个文件不依赖 vscode，因而可以被单测覆盖 —— 这是刻意的分层。
 */
import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

import {
  parseDiagnostics,
  groupByFile,
  severityRank,
  buildIssuesForAi,
  type ZhDiagnostics,
} from './diagnostics';
import { MCP_CONFIG_FILENAME, mergeMcpConfig, hasZhshieldMcp } from './mcp-config';

const execFileAsync = promisify(execFile);

const DIAGNOSTICS_REL = path.join('.zhshield', 'diagnostics', 'latest.json');
const MCP_SERVER_REL = path.join('dist-electron', 'zhshield-mcp.js');

let diagnosticsCollection: vscode.DiagnosticCollection;

export function activate(context: vscode.ExtensionContext): void {
  diagnosticsCollection = vscode.languages.createDiagnosticCollection('zhshield');
  context.subscriptions.push(diagnosticsCollection);

  context.subscriptions.push(
    vscode.commands.registerCommand('zhshield.scan', () => runScan()),
    vscode.commands.registerCommand('zhshield.showAcceptance', () => showAcceptance()),
    vscode.commands.registerCommand('zhshield.registerMcp', () => registerMcp(context)),
    vscode.commands.registerCommand('zhshield.copyIssuesForAi', () => copyIssuesForAi()),
  );

  // 打开项目时先展示磁盘上已有的扫描结果：用户不必先手动跑一次才看到东西
  void refreshDiagnostics();

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async () => {
      const enabled = vscode.workspace
        .getConfiguration('zhshield')
        .get<boolean>('autoScanOnSave', false);
      if (enabled) await runScan();
    }),
  );
}

export function deactivate(): void {
  diagnosticsCollection?.dispose();
}

function projectRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function cliPath(): string {
  return vscode.workspace.getConfiguration('zhshield').get<string>('cliPath', 'zhshield');
}

/** 扫描：跑 CLI 后刷新诊断 */
async function runScan(): Promise<void> {
  const root = projectRoot();
  if (!root) {
    void vscode.window.showWarningMessage('智汇码盾：请先打开一个项目文件夹。');
    return;
  }

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: '智汇码盾：正在扫描…' },
    async (progress) => {
      progress.report({ message: '运行 zhshield pipeline --full' });
      try {
        await execFileAsync(cliPath(), ['pipeline', '--full', '--dir', root], {
          cwd: root,
          maxBuffer: 32 * 1024 * 1024,
        });
      } catch (err) {
        // CLI 发现问题时以非零码退出属于正常情况：结果已落盘，继续读即可。
        // 只有连报告都产不出来时才算真失败。
        const diag = await readDiagnostics(root);
        if (!diag) {
          const msg = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`智汇码盾扫描失败：${msg}`);
          return;
        }
      }
      await refreshDiagnostics();
    },
  );
}

async function readDiagnostics(root: string): Promise<ZhDiagnostics | null> {
  try {
    const text = await readFile(path.join(root, DIAGNOSTICS_REL), 'utf-8');
    return parseDiagnostics(JSON.parse(text));
  } catch {
    return null;
  }
}

/** 把 latest.json 转成编辑器诊断 */
async function refreshDiagnostics(): Promise<void> {
  const root = projectRoot();
  if (!root) return;

  const enabled = vscode.workspace
    .getConfiguration('zhshield')
    .get<boolean>('showDiagnostics', true);
  if (!enabled) {
    diagnosticsCollection.clear();
    return;
  }

  const diag = await readDiagnostics(root);
  if (!diag) {
    diagnosticsCollection.clear();
    return;
  }

  diagnosticsCollection.clear();
  for (const [file, issues] of groupByFile(diag)) {
    const vsDiags = issues.map((issue) => {
      // 行号可能是 1-based 且可能超出文件末尾（扫描后文件被改短），
      // VSCode 会因此静默丢弃诊断 —— 统一收敛到 0 保证至少能显示
      const line = Math.max(0, issue.line - 1);
      const col = Math.max(0, issue.column - 1);
      const d = new vscode.Diagnostic(
        new vscode.Range(line, col, line, col + 120),
        issue.suggestion ? `${issue.message}（建议：${issue.suggestion}）` : issue.message,
        severityRank(issue.severity),
      );
      d.source = `zhshield/${issue.source}`;
      d.code = issue.ruleId;
      return d;
    });
    diagnosticsCollection.set(vscode.Uri.file(file), vsDiags);
  }
}

/** 展示验收结论：优先读 MCP 同源的历史，读不到就明确说明原因 */
async function showAcceptance(): Promise<void> {
  const root = projectRoot();
  if (!root) {
    void vscode.window.showWarningMessage('智汇码盾：请先打开一个项目文件夹。');
    return;
  }

  const historyFile = path.join(root, '.zhshield', 'history', 'inspect.jsonl');
  try {
    const text = await readFile(historyFile, 'utf-8');
    const lines = text.trim().split('\n').filter(Boolean);
    if (lines.length < 2) {
      void vscode.window.showInformationMessage(
        `智汇码盾：目前只有 ${lines.length} 次扫描，无法比对。再扫描一次即可看到「是否真的修好」。`,
      );
      return;
    }
    void vscode.window.showInformationMessage(
      `智汇码盾：已有 ${lines.length} 次扫描记录。修复验收请用 MCP 工具 verifyAcceptance 获取逐条判定。`,
    );
  } catch {
    // 明确区分「没有历史」与「出了错」：沉默会让用户以为功能坏了
    void vscode.window.showInformationMessage(
      '智汇码盾：还没有扫描历史，先运行一次「扫描当前项目」。',
    );
  }
}

/** 把智汇码盾 MCP 注册到项目级 .mcp.json，供 Claude Code 读取 */
async function registerMcp(context: vscode.ExtensionContext): Promise<void> {
  const root = projectRoot();
  if (!root) {
    void vscode.window.showWarningMessage('智汇码盾：请先打开一个项目文件夹。');
    return;
  }

  // 桌面版打包后 MCP server 在 asar.unpacked；开发态在包目录里。
  // 两处都探测一遍，避免「装了扩展但路径不对」的静默失败。
  const candidates = [
    path.join(root, MCP_SERVER_REL),
    path.join(context.extensionPath, '..', 'desktop', MCP_SERVER_REL),
  ];
  let serverPath = '';
  for (const c of candidates) {
    try {
      await readFile(c);
      serverPath = c;
      break;
    } catch {
      /* 继续找下一个 */
    }
  }
  if (!serverPath) {
    void vscode.window.showErrorMessage(
      `智汇码盾：找不到 MCP server（${MCP_SERVER_REL}）。请确认已安装桌面版或已构建。`,
    );
    return;
  }

  const cfgPath = path.join(root, MCP_CONFIG_FILENAME);
  let existing: unknown = null;
  try {
    existing = JSON.parse(await readFile(cfgPath, 'utf-8'));
  } catch {
    existing = null;
  }

  const already = hasZhshieldMcp(existing);
  const merged = mergeMcpConfig(existing, serverPath);
  await writeFile(cfgPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf-8');

  void vscode.window
    .showInformationMessage(
      already
        ? `智汇码盾：MCP 已更新（${MCP_CONFIG_FILENAME}）。重启 Claude Code 会话后生效。`
        : `智汇码盾：已写入 ${MCP_CONFIG_FILENAME}。重启 Claude Code 会话后即可使用 getDiagnostics / verifyAcceptance 等工具。`,
      '打开配置',
    )
    .then((pick) => {
      if (pick === '打开配置') {
        void vscode.window.showTextDocument(vscode.Uri.file(cfgPath));
      }
    });
}

/** 复制问题清单给 AI（不依赖 MCP 时的兜底通道） */
async function copyIssuesForAi(): Promise<void> {
  const root = projectRoot();
  if (!root) return;
  const diag = await readDiagnostics(root);
  if (!diag || diag.issues.length === 0) {
    void vscode.window.showInformationMessage('智汇码盾：没有可复制的问题，先扫描一次。');
    return;
  }
  await vscode.env.clipboard.writeText(buildIssuesForAi(diag));
  void vscode.window.showInformationMessage(
    `智汇码盾：已复制 ${Math.min(30, diag.issues.length)} 条问题，可直接粘贴给 AI。`,
  );
}
