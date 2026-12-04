/**
 * 失败文案的合成与压缩（从 `chat-round.ts` 拆出）。
 *
 * 拆的理由不是「文件太长」这一条：这里是**全是纯函数**的一层 —— 给一个通道
 * 原话，产出气泡正文或汇总清单里的一行；不需要数据库、不需要窗口、不需要
 * 子进程。轮次调度那半边正好相反，几乎每一行都要 db / win / spawn。
 * 两者混在一个文件里时，单测想验证文案就得把整个调度环境搭起来。
 */
import type { SpokenResult } from './chat-round';

/** 汇总提示里每家原因的最大长度：一行能扫完优先，细节仍留在气泡里 */
const REASON_MAX = 160;

/**
 * 失败时的正文（导出供单测直接断言：不需要起数据库就能验证文案合成）。
 *
 * 有正文就保留正文（用户能看到模型到底说了什么），但**错误原因不能因此丢掉**。
 *
 * 原实现只在正文为空时才写占位，于是「有正文的失败」会把 `error` 整段丢弃。
 * 这在实际调用里是常态而非边缘情况：未登录时 CLI 会把原因当成「正文」说出来
 * （实测 WorkBuddy：`Authentication required. Please use /login command to sign in ...`），
 * 而真正能指导下一步的是通道给出的可操作提示（「请先 /login」）。
 * 结果是各家的登录问题在界面上都退化成同一句难懂的英文，用户只能来问。
 */
export function failedContent(
  agentName: string,
  text: string,
  error: string | undefined,
): string {
  const body = text.trim();
  const placeholder = `（${agentName}未给出回应：${error ?? '未知错误'}）`;
  if (body === '') return placeholder;
  // 正文里已经含原因时不再重复一遍（Cursor 的报错就会把原文带进正文）
  if (error && body.includes(error)) return body;
  return `${body}\n${placeholder}`;
}

/**
 * 把通道给的失败原话压成「一句能放进汇总清单」的话。
 *
 * 三件事按顺序做，少一件都会毁掉这条线索：
 *
 * 1. **取首行**：`MODULE_NOT_FOUND` 的堆栈有十几行，结论全在第一行。
 * 2. **去掉包裹气泡用的括号**：正文已带原因时（见 `failedContent` 的第二条分支）
 *    原话会被包成 `（Gemini未给出回应：…）`，直接贴进清单会变成双层括号。
 * 3. **截断**：一条横幅里塞三段完整堆栈，用户只会整段跳过。
 */
export function failureLine(reason: string | undefined): string | null {
  const raw = (reason ?? '').trim();
  if (raw === '') return null;
  const first = raw.split('\n').map((s) => s.trim()).find((s) => s !== '');
  if (first === undefined) return null;
  // 先剥合成气泡的外壳，再判空：剥完可能是空串（原因字段本身就是那个壳）
  const unwrapped = first.replace(/^（[^：]*未给出回应：/, '').replace(/）$/, '').trim();
  const body = unwrapped === '' ? first : unwrapped;
  return body.length > REASON_MAX ? `${body.slice(0, REASON_MAX)}…` : body;
}

/**
 * 把每家的失败原话排成清单（`各家原因：` + 一行一家）。
 *
 * 同名成员去重：同一轮里若同一家被调度两次（流水线的执行者/审查者），
 * 列出两行一样的原文只会让清单变长、信息不变。
 */
export function reasonLines(results: readonly SpokenResult[]): string {
  const rows: string[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    if (!r.message.failed) continue;
    const line = failureLine(r.failureReason);
    if (line === null) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    rows.push(`· ${r.agent.name}：${line}`);
  }
  return rows.length === 0 ? '' : `\n各家原因：\n${rows.join('\n')}`;
}
