/**
 * 「这家能不能用」的界面判定（栏头 / 竖栏 / 成员面板三处共用）。
 *
 * ## 为什么必须集中一处
 *
 * 三处各自写 `available === false` 时，同一个语义会被翻译成三种说法：
 * 栏头写「未装」、竖栏打橙点、成员面板写「未检测到」。以前它们都只看
 * 一个布尔，所以三处一致 —— 但那是因为它们**都错了**：把「探测超时」
 * 和「确认没装」当成了同一件事，于是已装好的 CLI 会随机显示成未装。
 *
 * 拆出四态后，「没测准」就不会再退化成任何一个下结论的文案。
 */
import type { ChannelProbeInfo } from './chat-contract';

/**
 * 一家通道的展示状态。
 *
 * - `available`   探到了，能用
 * - `missing`     **确认**没装或跑不起来（进程不存在 / 退出码非零）
 * - `unknown`     这次没测出结论（超时）。已装的 CLI 常有几十秒的 `--version`，
 *                 此时说「未装」就是错话
 * - `unprobed`    还没探过（挂载初期 / 刚切换项目），什么都不该显示
 */
export type ChannelAvailability = 'available' | 'missing' | 'unknown' | 'unprobed';

/** 把探测结果折成四态；找不到该 provider 的记录即「还没探过」 */
export function channelAvailability(
  channels: readonly ChannelProbeInfo[],
  provider: string,
): ChannelAvailability {
  const found = channels.find((c) => c.provider === provider);
  if (!found) return 'unprobed';
  if (found.available) return 'available';
  return found.indeterminate === true ? 'unknown' : 'missing';
}

/**
 * 缺省的一句说明（`missing` / `unknown` 各一句，其余为空串）。
 *
 * `unknown` 刻意不说「未装」：用户看到那句会去重装一个本来装好的东西，
 * 而真正该做的是「再探一次」或「等一会儿」。
 */
export function channelAvailabilityNote(state: ChannelAvailability): string {
  switch (state) {
    case 'missing':
      return '未装';
    case 'unknown':
      return '未探准';
    default:
      return '';
  }
}
