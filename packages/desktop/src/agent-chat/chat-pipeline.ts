/**
 * 协作流水线：验收结论的解析与结束判定（纯逻辑）。
 *
 * ## 为什么验收结论也要结构化标记
 *
 * 需求稿给流水线定的结束条件是「验收通过」，而「通过」如果只能从审查者的
 * 自然语言里读，就等于把**何时停**交给了模型措辞：它写一句「基本没问题，
 * 建议后续观察」算不算通过？代码判不了，结果是任务要么一直跑，要么被一句
 * 客套话收工。所以沿用 `TASK:` / `HANDOFF:` 的同一套纪律 ——
 * 只有明确的 `VERDICT: PASS` 才算通过，其余一律当「未通过，继续」。
 *
 * ## 为什么解析失败当「未通过」而不是「通过」
 *
 * 与 `parseTaskSignal` 同一条取舍：把没验完的当通过，用户拿到的是一份没人
 * 看过的改动收工；当未通过最多多跑一步，由用户点停止或预算 / 墙钟兜底。
 */
/** 审查者的验收结论 */
export type PipelineVerdict = 'pass' | 'fail' | 'unknown';

export interface VerdictSignal {
  kind: PipelineVerdict;
  /** `VERDICT: FAIL` 之后同一行的理由（便于在界面上一句话交代） */
  reason?: string;
}

/** 匹配前先把全角冒号与常见 Markdown 包裹字符归一化（与 chat-task 同一口径） */
function normalize(text: string): string {
  return text.replace(/：/g, ':').replace(/[`*_]/g, '');
}

/**
 * 取**最后一条** `VERDICT:` 行。
 *
 * 取末条的理由与 TASK 信号相同：审查者常先写「初步看没问题」，复核后改口；
 * 末尾那条才是最终结论。
 */
export function parseVerdict(text: string): VerdictSignal {
  const normalized = normalize(text);
  const pattern = /VERDICT:\s*(PASS|FAIL)/gi;
  let last: { kind: 'pass' | 'fail'; end: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(normalized)) !== null) {
    last = { kind: m[1].toUpperCase() === 'PASS' ? 'pass' : 'fail', end: m.index + m[0].length };
  }
  if (last === null) return { kind: 'unknown' };
  if (last.kind === 'pass') return { kind: 'pass' };
  const rest = normalized.slice(last.end).split('\n')[0].replace(/^\s*(?:<|:)?\s*/, '').trim();
  return { kind: 'fail', reason: rest === '' ? undefined : rest.slice(0, 200) };
}

/** 流水线的终止结论 */
export interface PipelineStop {
  stop: boolean;
  /** 给用户看的一句话；不停止时为 undefined */
  reason?: string;
}

/**
 * 这一步跑完之后该不该停。
 *
 * **只认验收通过**，不按步数判停（2026-12-06 用户决定）：流水线是
 * 「干完并验过才算完」的任务，跑的步数由任务本身决定，按步数掐断会
 * 把验收进行到一半的任务作废。来回打转由用户点停止与预算 / 墙钟硬限兜底。
 *
 * 交接待确认不在这里判：它由 `chat-autorounds` 的交接分支处理，
 * 那条路径会停自动续跑并等用户点确认，两处都判会互相覆盖提示文案。
 */
export function pipelineStopAfter(verdict: VerdictSignal): PipelineStop {
  if (verdict.kind === 'pass') return { stop: true, reason: '验收通过：审查者给出了 PASS' };
  return { stop: false };
}

/**
 * 这个档位是否「改了文件才算推进」。
 *
 * 流水线此前只认验收通过：执行者若被只读约束卡住、一步接一步复述同一个阻塞，
 * 循环会无限续跑（2026-12-07 现场）。这条打转刹车是它的唯一兜底。
 */
export function tracksFileProgress(mode: string | undefined): boolean {
  return mode === 'pipeline';
}

/** 给用户的「为什么没停」说明；没有验收结论时提示下一步该发生什么 */
export function pipelineProgressNote(verdict: VerdictSignal): string {
  if (verdict.kind === 'fail') {
    return `验收未通过${verdict.reason ? `：${verdict.reason}` : ''}，下一步应退回执行者修改`;
  }
  return '这一步没有给出验收结论（`VERDICT: PASS / FAIL`），按未通过处理';
}
