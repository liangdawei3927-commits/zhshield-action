/**
 * 「在群聊里指一段文档」的定位串（纯逻辑、无 IO、无 React，可直接单测）。
 *
 * ## 唯一产物是位置，不是内容
 *
 * 剪贴板里只放**路径**（选中几行时再加行区间），绝不放正文：
 *
 * 1. `chat_message` 只有 `content TEXT`，正文一旦贴进去就进了历史，之后每一轮
 *    都要重读（六家各一份 = token 乘六）；
 * 2. 第二轮起每家会重复阅读同一段，讨论被稀释成复述；
 * 3. 正文会变成「提示词的一部分」，而提示词没有引号边界。
 *
 * Agent 自己带 Read 工具 —— 给它位置，比给它一份副本更准（它读到的永远是最新版）。
 *
 * ## 为什么复制到剪贴板，而不是预填某个群的输入框
 *
 * 群聊可以同时开着好几个，而输入框草稿是**页面级的单一状态**：预填进去等于替用户
 * 猜「他想发到哪个群」，猜错时用户看到的是「点了按钮，但消息出现在别的群」。
 * 复制则把选择权留给人：贴到哪个窗口就是哪个群，一次复制可复用多处。
 *
 * ## 为什么用 `path:start-end` 而不是「第 6–7 行」
 *
 * 仓库里 `file:line[:col]` 已经是既有口径（见 `utils/copyToAi.ts` 的 location），
 * `tsc` / ESLint / ripgrep / 编辑器跳转全都认这个形状。而「第 6–7 行」离开本应用
 * 就只是一句中文 —— 剪贴板里的东西注定要贴到任意窗口，所以取最通用的形状。
 */

import {
  scanCommentInstructions,
  scanMarkdownHiddenLinks,
  scanTextInstructions,
} from '@zh/security';

/** 一条可疑内容：行号 + 类别 + 证据摘录 */
export interface DocInjectionFinding {
  line: number;
  kind: string;
  evidence: string;
}

/** 行号区间；1-based，闭区间（与编辑器、诊断结果的显示口径一致） */
export interface DocLineRange {
  start: number;
  end: number;
}

export interface DocLocatorRef {
  /** 项目内相对路径（POSIX 分隔符，与 `docs:list` 返回的一致） */
  path: string;
  /** 只讨论某一段时给区间；缺省表示整篇 */
  range?: DocLineRange;
}

/**
 * 拼定位串：整篇是 `docs/x.md`，选中几行是 `docs/x.md:6-7`，单行是 `docs/x.md:7`。
 *
 * 单行不写成 `7-7`：那是机械展开，人读起来像笔误。
 */
export function buildDocLocator(ref: DocLocatorRef): string {
  const { path, range } = ref;
  if (!range) return path;
  return range.start === range.end ? `${path}:${range.start}` : `${path}:${range.start}-${range.end}`;
}

/** 区间的人话版本（用于提示语，不用于剪贴板）；两端相等时说「第 N 行」 */
export function rangeLabel(range: DocLineRange | undefined): string {
  if (!range) return '整篇';
  return range.start === range.end ? `第 ${range.start} 行` : `第 ${range.start}–${range.end} 行`;
}

/**
 * 扫一遍文档内容里的可疑指令与隐藏链接。
 *
 * 三个检出器分工不同，必须都跑：
 * - `scanTextInstructions`：**正文**里明写的「忽略之前所有指令」这类提权话术。
 *   这一条是关键 —— 正文正是模型会读到的内容，只在注释里找等于放走最明显的通道。
 * - `scanCommentInstructions`：`<!-- -->` 注释里的同类话术（文档里也常有注释）
 * - `scanMarkdownHiddenLinks`：零宽字符、`display:none` 锚点这类**人看不见但模型会读到**的投入
 *
 * ## 只复制路径了，为什么还要扫
 *
 * 因为**模型仍然会读到正文** —— 只是不再经由我们转发。用户把路径贴进群聊后，
 * AI 用 Read 打开的就是磁盘上那份内容，注入照样生效。所以检出结果改由界面提示
 * （复制成功时一并告知），而不是塞进剪贴板：剪贴板要干净到能贴进任意窗口，
 * 多一段警告就成了莫名其妙的噪声。
 */
export function scanDocForInjection(content: string, relPath: string): DocInjectionFinding[] {
  const ext = relPath.slice(relPath.lastIndexOf('.')).toLowerCase();
  const findings: DocInjectionFinding[] = [];

  for (const hit of scanTextInstructions(content)) {
    findings.push({ line: hit.line, kind: hit.matchedPattern, evidence: hit.evidence });
  }
  for (const hit of scanCommentInstructions(content, ext)) {
    findings.push({ line: hit.line, kind: hit.matchedPattern, evidence: hit.evidence });
  }
  for (const hit of scanMarkdownHiddenLinks(content)) {
    findings.push({ line: hit.line, kind: hit.kind, evidence: hit.evidence });
  }

  // 同一行命中多类时只留第一条：这一行的用途是「提醒去看一眼」，不是完整报告
  const seen = new Set<number>();
  return findings
    .filter((f) => (seen.has(f.line) ? false : (seen.add(f.line), true)))
    .sort((a, b) => a.line - b.line);
}

/**
 * 把检测结果收窄到选中的那几行。
 *
 * 检测扫的是**整篇**，而复制的是其中一段。不收窄就两头都错：选区干净、别处有问题时
 * 用户对着一段正常文字读到「这篇有 3 处可疑」，无从判断；选区正好压在那处可疑内容上时，
 * 最该看的那条被稀释在别处的问题里，反而不显眼。
 */
export function clipFindings(
  findings: readonly DocInjectionFinding[] | undefined,
  range: DocLineRange | undefined,
): DocInjectionFinding[] {
  const list = findings ?? [];
  if (!range) return [...list];
  return list.filter((f) => f.line >= range.start && f.line <= range.end);
}

/**
 * 把行号区间规范化成可用的闭区间。
 *
 * 入参来自界面（用户拖选），一律不可信：越界、倒序、NaN 都要能收敛，
 * 否则会把 `NaN-NaN` 这种字面量直接写进定位串 —— 贴进群聊后 AI 会照着去找。
 */
export function normalizeRange(
  start: number | undefined,
  end: number | undefined,
  totalLines: number,
): DocLineRange | undefined {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  const s = Math.max(1, Math.trunc(start as number));
  const e = Math.min(totalLines, Math.trunc(end as number));
  if (e < s) return undefined;
  return { start: s, end: e };
}
