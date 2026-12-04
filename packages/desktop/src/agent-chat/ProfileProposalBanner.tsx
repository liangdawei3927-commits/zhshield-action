/**
 * 档案提案横幅（C7）。
 *
 * ## 为什么停在横幅上
 *
 * 档案是用户长期积累的判断，不是模型的工作区。模型只能“提案”，写盘必须
 * 由用户点确认；未确认的提案留在会话里，不产生任何文件变更。
 *
 * ## 为什么结果回填单独一种文案
 *
 * “写一条新判断”和“把旧判断的结果补上”是两种不同承诺：前者新增，后者
 * 修改历史条目且不允许覆盖已有结果。用同一个“确认”按钮会让人以为两者
 * 可以互相替代，所以按钮文案与说明都分开。
 */
import type { ProfileProposal } from './chat-profile';
import { PrimaryButton } from '../components/ui/PrimaryButton';
import { SecondaryButton } from '../components/ui/SecondaryButton';

export function ProfileProposalBanner({
  proposal,
  onConfirm,
  onDismiss,
}: {
  proposal: ProfileProposal;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  const profile = proposal.kind === 'profile';
  return (
    <div
      className="px-4 py-2 shrink-0 flex items-center gap-3 border-b border-zh-line"
      style={{ background: 'rgb(var(--zh-bg-tertiary))' }}
    >
      <span className="flex-1 min-w-0">
        <span className="block text-[13px] font-medium text-zh-ink truncate">
          {profile
            ? `档案提案：${proposal.date} · ${proposal.scene}`
            : `结果回填：${proposal.entryId}`}
        </span>
        {profile ? (
          <>
            <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
              判断：{proposal.judgment}
            </span>
            <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
              预测：{proposal.prediction}
            </span>
            <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
              依据：{proposal.evidence}
            </span>
            <span className="block text-[11px] text-zh-ink-2 mt-0.5">
              标签：{proposal.tag} · 确认后写入 judgment-log.md 与 index.md
            </span>
          </>
        ) : (
          <>
            <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
              结果：{proposal.result}
            </span>
            <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
              证据：{proposal.evidence}
            </span>
            <span className="block text-[11px] text-zh-ink-2 mt-0.5">
              确认后回填到 judgment-log.md；已有结果的条目不会被覆盖。
            </span>
          </>
        )}
      </span>
      <PrimaryButton onClick={onConfirm} className="shrink-0 h-7 px-3 text-[12px]">
        确认写入
      </PrimaryButton>
      <SecondaryButton onClick={onDismiss} className="shrink-0 h-7 px-3 text-[12px]">
        忽略
      </SecondaryButton>
    </div>
  );
}
