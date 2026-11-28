/**
 * 执行档的「任务完成标记」解析。
 *
 * ## 为什么让执行者自己报，而不是另起一个判定模型
 *
 * 用户选的就是自报：零额外调用、零额外等待。代价是执行者有动机偏差
 * （想早点说自己干完了），所以另外两道兜底必须一直在：
 * 轮次硬顶（10 轮），以及用户随时能点「中止」/「收束」。
 *
 * ## 为什么解析失败要当作「还没完」
 *
 * 模型经常把标记写成 `**TASK: DONE**`、`TASK：DONE`（全角冒号）甚至夹在
 * 正文中间。解析失败时若当「完成」，一个刚改了一半的任务会被判成功收工，
 * 用户下次看到的是一份没做完的改动；而当「未完成」最多白跑一轮，
 * 到硬顶自然会停。
 */

/** 执行者应在每轮末尾单独一行输出的标记 */
export interface TaskSignal {
  status: 'done' | 'continue' | 'unknown';
  /** `TASK: CONTINUE` 后面的「下一步」；没有则为 undefined */
  nextStep?: string;
}

/** 匹配时先把全角冒号与常见 Markdown 包裹字符归一化 */
function normalize(text: string): string {
  return text.replace(/：/g, ':').replace(/[`*_]/g, '');
}

/**
 * 取**最后一条**标记。
 *
 * 执行者常先写 `TASK: CONTINUE ...` 又改口写成 `TASK: DONE`（或反过来），
 * 末尾那条才是最终自评；取第一条会让「先继续后完成」的对被读成永远没完。
 */
export function parseTaskSignal(text: string): TaskSignal {
  const normalized = normalize(text);
  const pattern = /TASK:\s*(DONE|CONTINUE)/gi;
  let last: { kind: 'done' | 'continue'; end: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(normalized)) !== null) {
    last = { kind: m[1].toUpperCase() === 'DONE' ? 'done' : 'continue', end: m.index + m[0].length };
  }
  if (last === null) return { status: 'unknown' };
  if (last.kind === 'done') return { status: 'done' };

  // 下一步 = 标记之后到本行结束的文字（模型常写在同一行）
  const rest = normalized.slice(last.end).split('\n')[0].replace(/^\s*(?:<|:)?\s*/,'').trim();
  return {
    status: 'continue',
    nextStep: rest === '' ? undefined : rest.slice(0, 200),
  };
}

/**
 * 给下一轮执行者的「接着干」说明。
 *
 * 必须点明「不要重做已完成的改动」：执行档每轮都是同一个会话 resume，
 * 模型看到历史里自己刚写的文件，容易再改一遍 —— 改动账本里就会出现
 * 同一文件的重复条目，用户要撤销时会分不清是哪一次。
 */
export function taskContinueNote(round: number, nextStep?: string): string {
  const head = `这是执行档的第 ${round} 轮，接着上一轮继续干。`;
  const tail = nextStep ? `上一轮你报的下一步是：${nextStep}。` : '按你自己的判断继续下一步。';
  return `${head}${tail}只做新的一步，不要重做已完成的改动；做完照旧在末尾报 TASK: DONE 或 TASK: CONTINUE。`;
}
