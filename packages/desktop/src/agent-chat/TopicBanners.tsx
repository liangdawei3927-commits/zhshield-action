/**
 * 主区顶部的三条横带：错误条、改动账本、输入区范围提示。
 *
 * 从 `chat-page-views.tsx` 拆出。这一组只吃「一个错误字符串 / 一个账本 / 一个档位」，
 * 全是无状态展示，与消息流、输入框没有共享状态 —— 是清楚的一刀。
 */
import type { ChatPermission } from './chat-core';
import { pickChatDisclaimer } from './chat-permission';
import type { WriteLedgerState } from './chat-contract';
import type { useChat } from './chat-logic';
import { HandoffBanner } from './HandoffBanner';
import { ProfileProposalBanner } from './ProfileProposalBanner';
import { StaffOrderBanner } from './StaffOrderBanner';
import type { useT } from '../i18n';

type T = ReturnType<typeof useT>;

/** 主区顶部的错误条：会话或群操作失败时贴在这里（不弹窗，不打断正在输入的字） */
export function ChatErrorBanner({ text }: { text: string }) {
  return (
    <div
      className="px-4 py-2 text-[12px] shrink-0"
      style={{ background: 'rgb(var(--zh-danger-100))', color: 'rgb(var(--zh-danger-700))' }}
    >
      {text}
    </div>
  );
}

/**
 * 过程提示条：能力**正常降级**，不是故障。
 *
 * ## 为什么不能复用错误条
 *
 * 错误条是红的，用户看到的第一反应是「是不是没装好 / 坏了」，于是去查
 * 安装、查登录、查网络——全是白费。而这条要说的通常是「它的原会话被那边
 * 清理了，已自动重开，上下文从现在开始」：系统一切正常，只是它不记得之前了。
 *
 * 把它画成故障，用户会把时间花在错误的排查方向上；而真正的处置很简单
 * ——把关键背景再说一遍。所以这里用中性色，并给一个可关闭的叉。
 *
 * ## 为什么可关闭
 *
 * 提示是**一次性的告知**，不是常驻状态。用户读完之后它继续占着顶部，
 * 会把本该属于正文的空间挤掉。
 */
export function ChatNoticeBanner({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div
      className="px-4 py-2 text-[12px] shrink-0 flex items-start gap-3"
      style={{ background: 'rgb(var(--zh-brand-50))', color: 'rgb(var(--zh-ink))' }}
    >
      <span className="flex-1">{text}</span>
      <button
        onClick={onDismiss}
        className="shrink-0 bg-transparent border-0 p-0 cursor-pointer text-[13px] leading-none text-zh-ink-2 hover:text-zh-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 rounded"
        title="知道了"
        aria-label="关闭提示"
      >
        ×
      </button>
    </div>
  );
}

/**
 * 本轮改动账本横幅：写档跑完后，把「改了哪几个文件」摆出来并给一枚撤销。
 *
 * ## 为什么不是弹窗
 *
 * 撤销是**可选的收尾**，不是必须打断的确认。弹窗会逼用户当场决定，
 * 而多数时候他想先 diff 看一眼再定 —— 横幅挂在顶部可以一直等到他决定。
 *
 * ## 为什么 `unavailableReason` 非空时不渲染按钮
 *
 * 那种情况下这一轮压根没留成底（不是 git 仓库 / 轮前脏文件过多 / 备份写失败），
 * 给一个点不动的按钮就是假开关。只说清原因，让用户自己用 git 处理。
 */
export function WriteLedgerBanner({
  ledger,
  onUndo,
  t,
}: {
  ledger: WriteLedgerState;
  onUndo: () => void;
  t: T;
}) {
  const unavailable = ledger.unavailableReason !== null;
  // 能归属到人时带上名字：用户要回答的是「这个文件是谁改的」，
  // 只列路径时还得自己回看发言去猜
  const shown = ledger.files
    .slice(0, 3)
    .map((f) => (f.agentName ? `${f.path}（${f.agentName}）` : f.path));
  const more = ledger.files.length > 3 ? ` 等 ${ledger.files.length} 个文件` : '';
  // 文件级跳过单独说一句：这些退不回去，但其余文件照常能退 ——
  // 混进上面那句整轮警告会让用户以为按钮点了也没用，从而放弃本来能救的部分
  const skipped = ledger.skippedFiles ?? [];
  const skippedHint =
    skipped.length === 0
      ? null
      : t('chat.ledgerSkipped')
          .replace('{count}', String(skipped.length))
          .replace('{paths}', skipped.slice(0, 3).map((s) => s.path).join('、'));

  return (
    <div
      className="px-4 py-2 text-[12px] shrink-0 flex items-center gap-3"
      style={
        unavailable
          ? { background: 'rgb(var(--zh-warning-100))', color: 'rgb(var(--zh-warning-700))' }
          : { background: 'rgb(var(--zh-bg-tertiary))', color: 'rgb(var(--zh-ink-2))' }
      }
    >
      <span className="flex-1 min-w-0 truncate">
        {unavailable
          ? t('chat.ledgerUnavailable').replace('{reason}', ledger.unavailableReason as string)
          : `${t('chat.ledgerTitle').replace('{count}', String(ledger.files.length))}${shown.join('、')}${more}`}
        {skippedHint !== null && !unavailable && (
          <span className="ml-2 opacity-80" style={{ color: 'rgb(var(--zh-warning-700))' }}>
            {skippedHint}
          </span>
        )}
      </span>
      {!unavailable && (
        <button
          onClick={onUndo}
          className="shrink-0 px-2 h-6 rounded-md border border-zh-line bg-zh-bg text-zh-ink text-[12px] cursor-pointer hover:bg-zh-hover transition-colors"
        >
          {t('chat.ledgerUndo')}
        </button>
      )}
    </div>
  );
}

/** 输入区底部的范围提示：档位 → 一句警示（规划档为空串，整行不占位） */
export function composerDisclaimer(permission: ChatPermission | undefined, t: T): string {
  return pickChatDisclaimer(permission, {
    plan: '',
    manual: t('chat.disclaimerManual'),
    auto: t('chat.disclaimerAuto'),
  });
}

/** 顶部一条条：改动账本 → 交接 → 提示 → 错误（顺序即优先级） */
export function TopicBanners({
  ledger,
  error,
  chat,
  t,
}: {
  ledger: WriteLedgerState | null;
  error: string | null;
  chat: ReturnType<typeof useChat>;
  t: T;
}) {
  const handoff = chat.handoff;
  const profileProposal = chat.profileProposal;
  const order = chat.order;
  return (
    <>
      {/* 账本横幅在错误条之上：它比「某家报错」更需要被看见 —— 撤销窗口只有这一轮 */}
      {ledger && (
        <WriteLedgerBanner
          ledger={ledger}
          onUndo={() => void chat.undoRound(ledger.roundId)}
          t={t}
        />
      )}
      {/* 档案提案需要用户点头才写盘：与交接一样是“等确认”的动作，
          但不必暂停自动续跑，所以放在交接之上、错误条之下 */}
      {profileProposal && (
        <ProfileProposalBanner
          proposal={profileProposal}
          onConfirm={() => void chat.confirmProfileProposal(profileProposal.messageId)}
          onDismiss={() => chat.setProfileProposal(null)}
        />
      )}
      {/* 拟令横幅：参谋收敛出的可带走指令。它在档案提案之下 ——
          写档案是长期资产，指令只是一次性动作 */}
      {order && (
        <StaffOrderBanner order={order} onDismiss={() => chat.setOrder(null)} />
      )}
      {/* 交接提案需要用户点头才开下一轮：放在错误条之上，不让它被报错淹没 */}
      {handoff && (
        <HandoffBanner
          proposal={handoff}
          running={chat.running}
          onConfirm={() => void chat.confirmHandoff(handoff.targetKey)}
          onDismiss={() => chat.setHandoff(null)}
        />
      )}
      {/* 提示条在错误条之上：它解释的是「为什么它忘了刚才的话」，
          排进正文之前用户才看得到。错误条讲的是「哪里坏了」，两者不抢位 */}
      {chat.notice && (
        <ChatNoticeBanner text={chat.notice} onDismiss={() => chat.setNotice(null)} />
      )}
      {error && <ChatErrorBanner text={error} />}
    </>
  );
}
