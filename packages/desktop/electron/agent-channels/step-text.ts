/**
 * 步骤文本的三道处理：脱敏 / 截断 / 编辑片段（27 号稿 §七）。
 *
 * ## 为什么集中在一处
 *
 * 「输出尾截多少、片片段截多少、密钥怎么消」如果不收敛，Claude 与 Codex
 * 各写一份，两边迟早给出不同口径 —— 界面上一个通道能展开、另一个像是空的，
 * 用户会以为坏了一个。这里只做纯字符串处理，不碰 IO，便于单测。
 *
 * ## 为什么编辑片段只截开头
 *
 * 工作台要回答的是「它改了什么」，不是提供可回滚补丁。截开头已经足够
 * 让人认出改动位置与性质；截尾部反而会丢掉最有辨识度的上下文。
 */
import { TOOL_DIFF_SEPARATOR } from '../../src/agent-chat/chat-contract';

/** 输出尾上限：2KB 与规格一致；超出只留尾部（错误通常出现在末尾） */
export const OUTPUT_TAIL_MAX = 2048;

/** 编辑片段上限：old / new 各自截多少 */
export const DIFF_EXCERPT_MAX = 4096;

/**
 * 常见凭据形态：输出与编辑内容在**归一化时**统一消掉。
 *
 * 展示与落库共用这一份文本 —— 两处各脱一次，必然出现「界面干净、库里带密钥」
 * 或相反的老鼠洞。替换只保留字段名，不保留值，避免「脱敏后还能猜回原文」。
 */
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{16,}/g, 'sk-***'],
  [/AKIA[0-9A-Z]{16}/g, 'AKIA***'],
  [/ghp_[A-Za-z0-9]{20,}/g, 'ghp_***'],
  [/(password|passwd|api[_-]?key|secret|access[_-]?token)\s*[:=]\s*['"]?[^\s,'";]{4,}/gi, '$1=***'],
  [/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, '***私钥***'],
];

/** 把文本里的常见凭据形态替换成占位符 */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, to] of SECRET_PATTERNS) out = out.replace(re, to);
  return out;
}

/** 留尾部截断：错误信息通常出现在末尾，头部的进度行反而可丢 */
export function clipTail(text: string, max: number = OUTPUT_TAIL_MAX): string {
  if (text.length <= max) return text;
  return `…（已截断 ${text.length - max} 字）\n${text.slice(-max)}`;
}

/** 留头部截断：编辑片段与新建文件内容都从开头看起 */
export function clipHead(text: string, max: number = DIFF_EXCERPT_MAX): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（已截断 ${text.length - max} 字）`;
}

/** 行数：空串算 0 行；末尾换行不多算一行 */
export function countLines(text: string): number {
  if (text === '') return 0;
  return text.replace(/\n$/, '').split('\n').length;
}

/**
 * 从工具入参生成编辑片段与「本次编辑」增删行数。
 *
 * - `Edit`：old → removed，new → added（这是**这次替换**的量）；
 * - `Write`：没有旧串，removed 为 0，added 为新文件行数；
 * - 其余（Read / Grep / Bash）不产生片段。
 */
export function editPreview(args: {
  oldText?: unknown;
  newText?: unknown;
}): { addedLines?: number; removedLines?: number; diffExcerpt?: string } {
  const before = typeof args.oldText === 'string' ? args.oldText : '';
  const after = typeof args.newText === 'string' ? args.newText : '';
  if (before === '' && after === '') return {};
  const diffExcerpt = `${clipHead(redactSecrets(before))}${TOOL_DIFF_SEPARATOR}${clipHead(
    redactSecrets(after),
  )}`;
  return {
    addedLines: countLines(after),
    removedLines: countLines(before),
    diffExcerpt,
  };
}

/** `tool_result.content` 的两种形态：字符串，或 `[{type:'text',text}]` 块数组 */
export function toolResultText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const rec = block as Record<string, unknown>;
    if (typeof rec.text === 'string') parts.push(rec.text);
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/** 结果文本的最终形态：脱敏后再截尾；空文本返回 undefined（不显示空输出） */
export function resultTail(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = clipTail(redactSecrets(raw));
  return cleaned.trim() === '' ? undefined : cleaned;
}
