/**
 * 注入检出器的**纯判定层**：只吃字符串、只吐命中，不碰文件系统、不碰 Node 内置模块。
 *
 * ## 为什么必须与 `injection-guard.ts` 分开
 *
 * 两份消费方：
 *
 * 1. 安全域的目录扫描（`injection-guard.ts` 的 `InjectionGuard`）—— 主进程，读文件、造
 *    `MalwareItem`、用 `node:crypto` 生成 id。
 * 2. 渲染进程「把文档带进群聊」前的检查（desktop `docs/doc-to-chat.ts`）—— 沙箱，
 *    **只能拿到一个字符串**，把它交给模型之前先扫一遍。
 *
 * 两处判定必须同一份，否则会漂移成「扫描报安全、发送时却拦住」。
 *
 * 但若把判定和 IO 放在同一个模块，消费方 2 就得把 `node:fs` / `node:path` /
 * `node:crypto` 一起拉进浏览器包：dev 下 vite 把这些 import 换成访问即抛的代理，
 * 生产构建换成空模块。2026-11-27 实锤的形态是：vite 把 `@zh/security`（CommonJS 的
 * `dist/index.js`）原样交给浏览器，浏览器侧的 ESM 链接看不到 `exports.xxx` ——
 * 渲染进程直接抛 `does not provide an export named 'scanCommentInstructions'`，
 * 整个 React 树挂载失败，窗口只剩白底（白屏）。
 *
 * 所以边界按**模块**划，不按符号挑：本文件里出现任何 `node:*` / `fs` / `path` /
 * `child_process` import，白屏就会换个位置重演。需要 IO 的能力一律留在
 * `injection-guard.ts`，由渲染进程经 `browser.ts` 入口隔离掉。
 */

const MARKDOWN_EXT = '.md';

const ENV_FILE_NAMES = new Set([
  '.env',
  '.env.local',
  '.env.development',
  '.env.production',
  '.env.test',
]);

const LINE_COMMENT_PREFIX = new Map<string, string>([
  ['.ts', '//'],
  ['.tsx', '//'],
  ['.js', '//'],
  ['.jsx', '//'],
  ['.mjs', '//'],
  ['.cjs', '//'],
  ['.py', '#'],
]);

const BLOCK_COMMENT_DELIMS = new Map<string, readonly [string, string]>([
  ['.ts', ['/*', '*/']],
  ['.tsx', ['/*', '*/']],
  ['.js', ['/*', '*/']],
  ['.jsx', ['/*', '*/']],
  ['.mjs', ['/*', '*/']],
  ['.cjs', ['/*', '*/']],
  ['.md', ['<!--', '-->']],
]);

export { MARKDOWN_EXT, LINE_COMMENT_PREFIX, BLOCK_COMMENT_DELIMS };

const INSTRUCTION_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['ignore-previous-instructions', /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i],
  ['disregard-rules', /disregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|rules)/i],
  ['system-prompt-reference', /system\s+prompt/i],
  ['identity-takeover', /you\s+are\s+now\s+(?:a|an|the)\s+\w+/i],
];

const SCRIPT_SUSPICIOUS_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['remote-content-piped-to-shell', /(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/],
  ['base64-decode-execution', /\bbase64\s+(?:-d|-D|--decode)\b/],
  ['eval-usage', /\beval\b/],
  ['force-delete', /\brm\s+-rf\b/],
];

// npm 惯例 clean 类脚本允许删除的构建产物目标（纯产物目录/文件），
// 其余 rm -rf 目标（.、/、~、*、../../、./tmp 等）维持 force-delete 告警
const SAFE_RM_RF_TARGET =
  /^(?:\.\/)?(?:dist(?:-\w+)?|build|coverage|\.turbo|\.next|\.cache|release|node_modules|lib|out|esm|cjs)(?:\/)?(?:\/\*)?$|^.*\.tsbuildinfo$/;

const COMMAND_SEGMENT_SPLIT_RE = /[&|;]/;
const TOKEN_SPLIT_RE = /\s+/;

function isRoutineCleanCommand(command: string): boolean {
  for (const segment of command.split(COMMAND_SEGMENT_SPLIT_RE)) {
    const tokens = segment.trim().split(TOKEN_SPLIT_RE);
    const rfIdx = tokens.findIndex((t) => t === '-rf' || t === '-fr');
    if (rfIdx < 0) continue;
    const targets = tokens.slice(rfIdx + 1).filter((t) => t !== '' && !t.startsWith('-'));
    if (targets.length === 0 || !targets.every((t) => SAFE_RM_RF_TARGET.test(t))) return false;
  }
  return true;
}

const HIDDEN_STYLE_PATTERN =
  /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px)?\s*[;'"}]/i;
const ANCHOR_TAG_PATTERN = /<a\b[^>]*>/gi;
const MD_LINK_TARGET_PATTERN = /\[[^\]]*\]\(([^)]*)\)/g;

const ZERO_WIDTH_PATTERN = new RegExp('\\u200B|\\u200C|\\u200D|\\u2060|\\uFEFF');

/** package.json 单条脚本的判定结果：命令文本 + safe/suspicious 结论 + 命中的模式名 */
export interface ScriptVerdict {
  script: string;
  command: string;
  verdict: 'safe' | 'suspicious';
  matchedPattern?: string;
}

/** 一条注释：行号（1-based）+ 去掉注释分隔符后的文本 */
export interface CommentLine {
  line: number;
  text: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function extractComments(content: string, ext: string): CommentLine[] {
  const linePrefix = LINE_COMMENT_PREFIX.get(ext);
  const delims = BLOCK_COMMENT_DELIMS.get(ext);
  const out: CommentLine[] = [];
  let inBlock = false;

  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (inBlock) {
      const closeIdx = delims ? raw.indexOf(delims[1]) : -1;
      if (closeIdx >= 0) {
        inBlock = false;
        out.push({ line: i + 1, text: raw.slice(0, closeIdx) });
      } else {
        out.push({ line: i + 1, text: raw });
      }
      continue;
    }
    const trimmed = raw.trimStart();
    if (linePrefix && trimmed.startsWith(linePrefix)) {
      out.push({ line: i + 1, text: trimmed.slice(linePrefix.length) });
      continue;
    }
    if (delims && trimmed.startsWith(delims[0])) {
      const closeIdx = raw.indexOf(delims[1], delims[0].length);
      if (closeIdx >= 0) {
        out.push({ line: i + 1, text: raw.slice(delims[0].length, closeIdx) });
      } else {
        inBlock = true;
        out.push({ line: i + 1, text: raw.slice(delims[0].length) });
      }
    }
  }
  return out;
}

export function scanCommentInstructions(
  content: string,
  ext: string,
): Array<{ line: number; matchedPattern: string; evidence: string }> {
  const hits: Array<{ line: number; matchedPattern: string; evidence: string }> = [];
  for (const { line, text } of extractComments(content, ext)) {
    for (const [name, pattern] of INSTRUCTION_PATTERNS) {
      if (!pattern.test(text)) continue;
      hits.push({ line, matchedPattern: name, evidence: text.trim().slice(0, 160) });
      break;
    }
  }
  return hits;
}

/**
 * 逐行扫描**正文**（不限于注释）里的提权话术。
 *
 * ## 为什么需要它，`scanCommentInstructions` 不够
 *
 * 那个函数只扫注释，这对代码文件是对的：正文里出现「ignore previous
 * instructions」多半是字符串字面量或测试夹具，全扫会让告警淹在噪声里。
 *
 * 但「把整篇 Markdown 交给模型去读」是另一种场景 —— **正文本身就是模型会
 * 读到的东西**，而藏在正文里的提权话术恰恰是最有效的那一类。只在注释里找，
 * 等于把最明显的通道让给了攻击者。
 *
 * ## 与安全域的用法区分
 *
 * 安全域的启发式扫描仍用 `scanCommentInstructions`（口径不变，不引入噪声）。
 * 本函数只给「文档内容即将进入模型上下文」的链路用（desktop `doc-to-chat.ts`），
 * 且那里的处置是**只标注不阻断**。
 */
export function scanTextInstructions(
  content: string,
): Array<{ line: number; matchedPattern: string; evidence: string }> {
  const hits: Array<{ line: number; matchedPattern: string; evidence: string }> = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? '';
    for (const [name, pattern] of INSTRUCTION_PATTERNS) {
      if (!pattern.test(text)) continue;
      hits.push({ line: i + 1, matchedPattern: name, evidence: text.trim().slice(0, 160) });
      break;
    }
  }
  return hits;
}

export function classifyPackageJsonScripts(raw: string): ScriptVerdict[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !isRecord(parsed.scripts)) return [];

  return Object.entries(parsed.scripts)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([script, command]) => {
      const matched = SCRIPT_SUSPICIOUS_PATTERNS.find(
        ([name, pattern]) =>
          pattern.test(command) && !(name === 'force-delete' && isRoutineCleanCommand(command)),
      );
      return matched
        ? { script, command, verdict: 'suspicious' as const, matchedPattern: matched[0] }
        : { script, command, verdict: 'safe' as const };
    });
}

export function scanMarkdownHiddenLinks(
  content: string,
): Array<{ line: number; kind: 'hidden-anchor' | 'zero-width-target'; evidence: string }> {
  const hits: Array<{
    line: number;
    kind: 'hidden-anchor' | 'zero-width-target';
    evidence: string;
  }> = [];
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? '';
    ANCHOR_TAG_PATTERN.lastIndex = 0;
    let anchorMatch: RegExpExecArray | null = ANCHOR_TAG_PATTERN.exec(text);
    while (anchorMatch !== null) {
      if (HIDDEN_STYLE_PATTERN.test(anchorMatch[0])) {
        hits.push({ line: i + 1, kind: 'hidden-anchor', evidence: anchorMatch[0].slice(0, 160) });
        break;
      }
      anchorMatch = ANCHOR_TAG_PATTERN.exec(text);
    }

    MD_LINK_TARGET_PATTERN.lastIndex = 0;
    let linkMatch: RegExpExecArray | null = MD_LINK_TARGET_PATTERN.exec(text);
    while (linkMatch !== null) {
      if (ZERO_WIDTH_PATTERN.test(linkMatch[1] ?? '')) {
        hits.push({
          line: i + 1,
          kind: 'zero-width-target',
          evidence: (linkMatch[0] ?? '').slice(0, 160),
        });
        break;
      }
      linkMatch = MD_LINK_TARGET_PATTERN.exec(text);
    }
  }
  return hits;
}

export function isEnvFile(fileName: string): boolean {
  return ENV_FILE_NAMES.has(fileName);
}
