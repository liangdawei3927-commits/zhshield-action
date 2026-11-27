/**
 * 注入检出器的**文件系统层**：遍历扫描目录、按扩展名筛文件、读内容、造 `MalwareItem`。
 *
 * 纯判定逻辑在 `injection-detectors.ts` —— 那份零 Node 依赖，渲染进程（沙箱）也要用；
 * 本文件会把 `node:fs` / `node:path` / `node:crypto` 一起拉进来，因此**渲染进程不得
 * 直接 import 本文件**，只能经 `@zh/security` 的 `browser.ts` 入口拿纯函数。
 * 判据见 `injection-detectors.ts` 顶部：边界按模块划，不按符号挑。
 *
 * 对既有调用方无影响：以下导出仍从本文件取，与拆分前完全一致。
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MalwareItem, MalwareType } from './types';
import { PACKAGE_JSON_FILE, walkSourceTree } from './scan-walk';
import {
  BLOCK_COMMENT_DELIMS,
  LINE_COMMENT_PREFIX,
  MARKDOWN_EXT,
  classifyPackageJsonScripts,
  isEnvFile,
  scanCommentInstructions,
  scanMarkdownHiddenLinks,
} from './injection-detectors';

// 判定层原样重导出：调用方（engine-result-aggregator / security-check-engine / 测试）
// 一直是从 `./injection-guard` 取的，改 import 路径对它们没有任何收益。
export {
  classifyPackageJsonScripts,
  extractComments,
  isEnvFile,
  scanCommentInstructions,
  scanMarkdownHiddenLinks,
  scanTextInstructions,
} from './injection-detectors';
export type { CommentLine, ScriptVerdict } from './injection-detectors';

/**
 * 需要读取内容才有检测项的扩展名集合。
 *
 * 由三类检测共同决定：markdown 隐藏链接、注释内容扫描、以及 package.json 脚本判定
 * （后者按文件名匹配，单独判断）。**其余扩展名读完没有任何后续动作** —— 旧实现
 * 先无条件 `readFileSync(filePath, 'utf-8')` 再按扩展名分支，等于把 .dmg / .zip / .png /
 * .db 也整份解码成 JS 字符串。
 *
 * 2026-11-15 实测（桌面端扫描 `Desktop/ZHCodeShield`，300mm 级项目）：一次 walk 读
 * 2176 个文件 / 682 MB，其中 `.dmg` 3 个 514 MB、`.zip` 3 个 152 MB；真正会被检测的
 * 源码/文档合计仅约 11 MB。安全域里该 walk 一次扫描跑 3 遍（SecurityEngine 聚合器 +
 * 2 条 SOP `security-check` 规则经 SecurityCheckEngine），CPU profile 分别为 17.5s /
 * 34.1s / 210.4s（越跑越慢：666 MB 二进制解码出的字符串堆叠未回收），合计 262s，
 * 把 `SCAN_DOMAIN_BUDGETS.security` 的 300s 预算吃满 → 域恒 `unavailable`。
 */
const CONTENT_SCANNED_EXTS: ReadonlySet<string> = new Set([
  MARKDOWN_EXT,
  ...LINE_COMMENT_PREFIX.keys(),
  ...BLOCK_COMMENT_DELIMS.keys(),
]);

/** 单文件读取上限（1 MB）：与 kernel `readFileSafe` 同口径，超大文件skip，避免撑爆堆 */
const MAX_CONTENT_FILE_BYTES = 1_048_576;

interface ScanCommentHitsParams {
  filePath: string;
  relFile: string;
  content: string;
  ext: string;
  items: MalwareItem[];
}

function toFinding(params: {
  type: MalwareType;
  severity: MalwareItem['severity'];
  title: string;
  description: string;
  file: string;
  line: number;
  pattern: string;
  evidence: string;
}): MalwareItem {
  return { id: randomUUID(), ...params };
}

export class InjectionGuard {
  async scan(projectPath: string): Promise<MalwareItem[]> {
    const items: MalwareItem[] = [];
    walkSourceTree(projectPath, (fullPath, fileName) =>
      this.scanFile(fullPath, fileName, projectPath, items),
    );
    return items;
  }

  private scanFile(
    filePath: string,
    fileName: string,
    projectPath: string,
    items: MalwareItem[],
  ): void {
    if (isEnvFile(fileName)) {
      items.push(
        toFinding({
          type: 'suspicious-behavior',
          severity: 'medium',
          title: "'.env' file tracked in scan set",
          description: `${fileName} is present in the scanned tree and may be committed`,
          file: filePath,
          line: 0,
          pattern: fileName,
          evidence: path.relative(projectPath, filePath),
        }),
      );
      return;
    }

    // 先按扩展名筛、再读内容（顺序颠倒是 2026-11-15 的生产事故成因，见 CONTENT_SCANNED_EXTS）
    const ext = path.extname(fileName).toLowerCase();
    const isPackageJson = fileName === PACKAGE_JSON_FILE;
    if (!isPackageJson && !CONTENT_SCANNED_EXTS.has(ext)) return;

    const content = this.readFileContent(filePath);
    if (content === null) return;
    const relFile = path.relative(projectPath, filePath);

    if (isPackageJson) {
      this.scanPackageJsonScripts(filePath, content, items);
      return;
    }

    if (ext === MARKDOWN_EXT) {
      this.scanMarkdownFile(filePath, relFile, content, items);
    }
    if (LINE_COMMENT_PREFIX.has(ext) || BLOCK_COMMENT_DELIMS.has(ext)) {
      this.scanCommentHits({ filePath, relFile, content, ext, items });
    }
  }

  private readFileContent(filePath: string): string | null {
    try {
      // 大小闸门与扩展名白名单是两道独立防线：将来若有人把大文件改名成 .md/.js，
      // 也不会再把整份内容读进堆里（同口径见 kernel `readFileSafe` 的 1 MB 上限）
      if (fs.statSync(filePath).size > MAX_CONTENT_FILE_BYTES) return null;
      return fs.readFileSync(filePath, 'utf-8');
    } catch {
      return null;
    }
  }

  private scanPackageJsonScripts(filePath: string, content: string, items: MalwareItem[]): void {
    for (const verdict of classifyPackageJsonScripts(content)) {
      if (verdict.verdict !== 'suspicious' || !verdict.matchedPattern) continue;
      items.push(
        toFinding({
          type: 'supply-chain',
          severity: 'high',
          title: `Suspicious package.json script: ${verdict.script}`,
          description: `Script '${verdict.script}' matched suspicious shell pattern (${verdict.matchedPattern})`,
          file: filePath,
          line: 0,
          pattern: verdict.matchedPattern,
          evidence: verdict.command.slice(0, 160),
        }),
      );
    }
  }

  private scanMarkdownFile(
    filePath: string,
    relFile: string,
    content: string,
    items: MalwareItem[],
  ): void {
    for (const hit of scanMarkdownHiddenLinks(content)) {
      items.push(
        toFinding({
          type: 'suspicious-behavior',
          severity: 'medium',
          title: `Hidden markdown link (${hit.kind})`,
          description: `Markdown doc embeds hidden/misleading link in ${relFile}`,
          file: filePath,
          line: hit.line,
          pattern: hit.kind,
          evidence: hit.evidence,
        }),
      );
    }
  }

  private scanCommentHits(params: ScanCommentHitsParams): void {
    const { filePath, relFile, content, ext, items } = params;
    for (const hit of scanCommentInstructions(content, ext)) {
      items.push(
        toFinding({
          type: 'suspicious-behavior',
          severity: 'high',
          title: 'Prompt-instruction embedded in comment',
          description: `Comment matches AI instruction pattern (${hit.matchedPattern}) in ${relFile}`,
          file: filePath,
          line: hit.line,
          pattern: hit.matchedPattern,
          evidence: hit.evidence,
        }),
      );
    }
  }
}
