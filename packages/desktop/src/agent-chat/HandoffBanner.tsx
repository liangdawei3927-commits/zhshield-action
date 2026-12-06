/**
 * 交接确认条（2026-11-30）。
 *
 * ## 为什么停在横幅上，而不是自动开下一轮
 *
 * 交接意味着「换个人花下一轮的钱」。执行者还能改文件，自动执行等于让模型
 * 替用户决定要不要再动工作区；即使目标是只读的审查者，自动唤醒也会让
 * 一场已经收尾的讨论继续烧钱。所以这里只挂提案，点头才走。
 *
 * ## 自动模式是唯一例外（2026-12-06）
 *
 * 用户在自动模式已经授权 Agent 自行改文件、跑命令，再要求他为交接点一次头
 * 等于同一份授权点两次。这条分支在主进程完成（`chat.ts` 收到 `autoHandoff`
 * 就直接调确认轮），根本不会走到这张横幅；手动 / 规划档仍是本组件。
 *
 * ## 为什么把「目标是只读」写出来
 *
 * 用户点确认时最想知道的是「这一下会不会改我的文件」。审查者 / 顾问的
 * 只读是调度层保证的，界面必须把这条保证说出来，否则他会因为不确定而放弃使用。
 */
import type { HandoffProposal } from './chat-handoff';
import { BannerActionButtons, BannerShell } from './BannerActionButtons';

export function HandoffBanner({
  proposal,
  running,
  onConfirm,
  onDismiss,
}: {
  proposal: HandoffProposal;
  /** 还有轮次在跑时禁止确认：主进程同一窗口只允许一个进行中的任务 */
  running: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  return (
    <BannerShell>
      <span className="flex-1 min-w-0">
        <span className="block text-[13px] font-medium text-zh-ink truncate">
          交接：{proposal.fromName} → {proposal.targetName}
        </span>
        {proposal.reason !== '' && (
          <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
            原因：{proposal.reason}
          </span>
        )}
        {proposal.next !== '' && (
          <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
            下一步：{proposal.next}
          </span>
        )}
        {!proposal.requiresConfirm && (
          <span className="block text-[11px] text-zh-ink-2 mt-0.5">
            目标是只读角色，确认后不会改动文件。
          </span>
        )}
        {proposal.chain && proposal.chain.length > 0 && (
          // 已发生的交接：需求稿要求这条链在会话里可见，而不是只留在后台日志
          <span className="block text-[11px] text-zh-ink-2 mt-0.5 truncate">
            已发生：{proposal.chain.map((e) => `${e.fromName} → ${e.toName}`).join('、')}
          </span>
        )}
      </span>
      <BannerActionButtons
        primaryLabel="确认交接"
        onPrimary={onConfirm}
        onDismiss={onDismiss}
        disabled={running}
      />
    </BannerShell>
  );
}
