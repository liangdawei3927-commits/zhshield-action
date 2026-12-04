/**
 * 「起一次 `--version`，再按三类结论分流」——Cursor 与 WorkBuddy 共用的探测骨架。
 *
 * ## 为什么要提这一层
 *
 * 两家的判据完全相同，只有文案和耗时上限不同：
 *
 * | 分支 | 含义 | 漏判的后果 |
 * |---|---|---|
 * | spawn 失败 | 没装 / 没有执行权限 | 看起来像已装 |
 * | 超时 | **没测出来**，不是没装 | 已装好的机器随机变红 |
 * | 退出码非 0 | 装了但起不来，原因在 stderr | 「起不来」退化成「没装」 |
 * | 退出 0 | 可用（各家自行解析版本串） | — |
 *
 * 原先这段在两家各写一遍，改一处忘一处就会出现「Cursor 会带 stderr、
 * WorkBuddy 不会」这种只有用户才撞得上的差异。判据必须只有一处。
 *
 * 注意这里**只负责分流，不解释版本串**：Cursor 要拿 `--version` 自证
 * 「这个 agent 是不是 Cursor」，WorkBuddy 要把输出交给 `probeDetail`
 * 认版本 —— 那是各家自己的事，塞进这里只会让公共层长出一堆开关。
 */
import { runChild, type RunChildResult } from '../agent-spawn';
import { describeProbeFailure, type ChannelProbe } from './types';

export interface VersionProbeOpts {
  /**
   * 超时上限。
   *
   * 必须由调用方给：两家 `--version` 的实测耗时差一个数量级
   * （Cursor 15–22s，WorkBuddy 33–43s），共用一个常数必然有一边判错。
   */
  timeoutMs: number;
  /** 额外环境变量（WorkBuddy 的 lite 产物开关就走这里，见该通道文件头） */
  env?: Record<string, string>;
  /** spawn 失败时的文案；入参是底层错误的那一句 */
  binMissing: (spawnMessage: string) => string;
  /** 超时时的文案 */
  timedOut: string;
}

/** 分流结果：要么直接拿到失败结论，要么拿到可继续解析的原始输出 */
export type VersionProbe =
  | { failed: ChannelProbe; raw?: undefined }
  | { raw: RunChildResult; failed?: undefined };

export async function probeVersion(bin: string, opts: VersionProbeOpts): Promise<VersionProbe> {
  const raw = await runChild({
    bin,
    args: ['--version'],
    timeoutMs: opts.timeoutMs,
    env: opts.env,
  });
  if (raw.spawnError) {
    return { failed: { available: false, error: opts.binMissing(raw.spawnError.message) } };
  }
  // 超时 = 没测出来，不是没装（`indeterminate` 让界面别画成红灯）
  if (raw.timedOut) {
    return { failed: { available: false, indeterminate: true, error: opts.timedOut } };
  }
  // 退出码非 0：带着它自己说的那句话，否则「起不来」和「没装」在界面上分不开
  if (raw.code !== 0) {
    return {
      failed: {
        available: false,
        error: describeProbeFailure(bin, raw.code, raw.stderr, raw.stdout),
      },
    };
  }
  return { raw };
}
