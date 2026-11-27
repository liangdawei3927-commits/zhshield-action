/**
 * 群成员面板的两个独立子组件（从 AgentEditor 拆出，避免主面板越过 400 行门禁）。
 *
 * - `RemoveConfirm`：删除的内联二次确认。删除是不可逆动作，且会丢掉该家的 CLI
 *   续聊钥匙（历史消息保留，但下次发言是新会话），必须让用户看清后果再点。
 * - `QuickAddProviders`：栏头裸「+」搬进来的快捷补齐区。列出还没加入的内置厂商，
 *   点哪家加哪家 —— 比原来「自动挑一家」可控。
 */
import type { ChatAgent } from './chat-core';
import { DangerConfirm } from './danger-confirm';
import { ProviderBadge } from './ProviderLogo';

/** 删除前的确认条：只在被点名的那一行下方展开，同一时刻最多一条 */
export function RemoveConfirm({
  agent,
  removing,
  onConfirm,
  onCancel,
}: {
  agent: ChatAgent;
  removing: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <DangerConfirm
      className="mt-1 mb-2"
      message={
        <>
          确定移除「{agent.name}」？历史消息会保留；但它的续聊记录会丢失，下次发言将是一次全新对话。
        </>
      }
      confirmLabel="确定移除"
      pending={{ busy: removing, label: '移除中…' }}
      handlers={{ onConfirm, onCancel }}
    />
  );
}


/** 还没加入的内置厂商：官方 LOGO + 名字，点一下就补齐（承接原栏头「+」） */
export function QuickAddProviders({
  options,
  disabled,
  onAdd,
}: {
  options: readonly { provider: string; label: string }[];
  disabled?: boolean;
  onAdd: (provider: string) => void;
}) {
  if (options.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-[12px] text-zh-ink-2">一键补齐：</span>
      {options.map((o) => (
        <button
          key={o.provider}
          type="button"
          data-provider={o.provider}
          disabled={disabled}
          onClick={() => onAdd(o.provider)}
          title={`把 ${o.label} 加进当前群`}
          className="inline-flex items-center gap-1 rounded-full border border-zh-line bg-zh-card px-2 py-0.5 text-[12px] text-zh-ink cursor-pointer hover:border-brand-300 disabled:opacity-50"
        >
          <ProviderBadge provider={o.provider} size={14} />
          {o.label}
        </button>
      ))}
    </div>
  );
}
