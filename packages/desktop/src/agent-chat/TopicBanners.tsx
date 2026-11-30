/**
 * 主区顶部的三条横带：错误条、改动账本、输入区范围提示。
 *
 * 从 `chat-page-views.tsx` 拆出。这一组只吃「一个错误字符串 / 一个账本 / 一个档位」，
 * 全是无状态展示，与消息流、输入框没有共享状态 —— 是清楚的一刀。
 */
import type { ChatPermission } from './chat-core';
import { pickChatDisclaimer } from './chat-permission';
import type { WriteLedgerState } from './chat-contract';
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
