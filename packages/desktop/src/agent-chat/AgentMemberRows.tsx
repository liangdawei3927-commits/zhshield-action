/**
 * 成员行（一行一个 Agent）：LOGO / 名称 / 状态 / 职务 / 探测原话 + 行尾动作。
 *
 * 从 `AgentEditor.tsx` 拆出。拆分的理由不是「文件太长」这一条，而是这里讲的
 * 事情与主面板完全不同：主面板管「有谁、谁在编辑、谁在确认移除」，
 * 这个文件管**一行长什么样**。混在一起时 `AgentRow` 与 `AgentMemberRows`
 * 双双越过 80 行门禁 —— 一个函数里同时有「布局」和「状态映射」，改哪边都要
 * 先读懂另一边。
 *
 * ## 2026-12-04：为什么这里多了一行「探测原话」
 *
 * Gemini 的代理壳指向了一个已删除的适配器，于是每次探测都是
 * `MODULE_NOT_FOUND` + 退出码 1，而界面上只有「未检测到」三个字。
 * 用户据此去重装了一个本来就装好的 CLI。
 *
 * 结论（未装 / 未探准）不足以决定该做什么：真没装要去装，装了但壳脚本坏了
 * 要去修配置，没登录要去登录。成因只有探测自己知道，所以必须铺出来。
 */
import type { ChatAgent } from './chat-core';
import { chatAgentRoleLabel } from './chat-role';
import type { ChannelAvailability } from './channel-availability';
import { ChipButton } from '../components/ui/ChipButton';
import { AgentForm } from './AgentFormCard';
import { RemoveConfirm } from './AgentPanelParts';
import { ModelPicker } from './ModelPicker';
import { ProviderBadge } from './ProviderLogo';

/** 图标外壳：13×13、currentColor、2 描边，与 GroupSidebar 的行内动作同规格 */
function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** 编辑 = 铅笔 */
function PencilGlyph() {
  return (
    <Glyph>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Glyph>
  );
}

/**
 * 移除 = 叉号（用户 2026-11-26 指定）。
 *
 * 这里与群行的「删除用垃圾桶」不冲突：群行叉号会被误读成「关面板」，
 * 而成员行是明确的「把这个成员移出群」，配合下方二次确认条，语义不会混。
 */
function CloseGlyph() {
  return (
    <Glyph>
      <path d="M18 6 6 18M6 6l12 12" />
    </Glyph>
  );
}

/**
 * 行内的一枚小字状态：可用时说会话状态，不可用时说「未检测到 / 未探准」。
 *
 * 这两句话必须分开：把「没测出来」说成「未检测到」，会让用户去重装一个
 * 本来装好的 CLI（`--version` 实测要 30–50 秒，超时不该等于没装）。
 */
function ProbeStatusNote({
  availability,
  hasSession,
  reason,
}: {
  availability: ChannelAvailability;
  hasSession: boolean;
  /** 探测原话，挂 title；不可用时才有值 */
  reason?: string | null;
}) {
  if (availability === 'missing') {
    return (
      <span
        className="text-[11px]"
        style={{ color: 'rgb(var(--zh-warning-700))' }}
        title={reason ?? undefined}
      >
        未检测到
      </span>
    );
  }
  if (availability === 'unknown') {
    return (
      <span
        className="text-[11px]"
        style={{ color: 'rgb(var(--zh-warning-700))' }}
        title={reason ?? undefined}
      >
        未探准
      </span>
    );
  }
  return (
    <span className="text-[11px] text-zh-ink-2">{hasSession ? '已建立会话' : '尚未发言'}</span>
  );
}

/**
 * 成员行名称下方的小字：职务 + （不可用时）探测原话。
 *
 * 原话单独铺一行而不是只放 title：「未检测到」无法区分「真没装」与
 * 「装了但壳脚本指向已删除的适配器」—— 前者该去装，后者该去修配置。
 */
function AgentRowCaption({
  duty,
  availability,
  reason,
}: {
  duty: string;
  availability: ChannelAvailability;
  reason?: string | null;
}) {
  const broken = availability !== 'available' && reason !== undefined && reason !== null;
  return (
    <>
      <p className="text-[12px] text-zh-ink-2 m-0 mt-0.5 leading-snug truncate">{duty}</p>
      {broken && (
        <p
          className="text-[11px] m-0 mt-0.5 leading-snug truncate"
          style={{ color: 'rgb(var(--zh-warning-700))' }}
          title={reason}
          data-testid="probe-reason"
        >
          {reason}
        </p>
      )}
    </>
  );
}

/**
 * 「重新检测」按钮：15 号稿 §6.2 第 3 条「失败必须给出可执行动作」的落点。
 *
 * 此前判断结论只能靠等下一次探测，用户看到橙点后的唯一出路是去终端敲命令。
 * 现在装好 / 登录后点一下就能变绿，不必重启应用。
 */
function ReprobeButton({
  name,
  busy,
  onClick,
}: {
  name: string;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <ChipButton
      onClick={onClick}
      disabled={busy}
      title={busy ? '正在重新检测…' : '重新检测这家 CLI（装好或登录后点一下，不必重启应用）'}
      aria-label={busy ? '正在重新检测' : `重新检测 ${name}`}
    >
      {busy ? '检测中…' : '重新检测'}
    </ChipButton>
  );
}

/** 行尾的动作区：模型胶囊 + 编辑 / 移除两枚图标按钮 */
function RowActions({
  name,
  provider,
  model,
  canRemove,
  onModel,
  onEdit,
  onAskRemove,
}: {
  name: string;
  provider: string;
  model: string | null | undefined;
  canRemove: boolean;
  onModel: (model: string) => void;
  onEdit: () => void;
  onAskRemove: () => void;
}) {
  return (
    <span className="shrink-0 inline-flex items-center gap-1">
      <ModelPicker provider={provider} value={model ?? ''} onChange={onModel} variant="chip" />
      <button
        onClick={onEdit}
        title={`编辑 ${name}`}
        aria-label={`编辑 ${name}`}
        className="flex items-center justify-center w-7 h-7 rounded border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer transition-colors hover:text-brand-600 hover:border-brand-300"
      >
        <PencilGlyph />
      </button>
      <button
        onClick={onAskRemove}
        disabled={!canRemove}
        title={canRemove ? `移除 ${name}` : '发言进行中，不能移除成员'}
        aria-label={canRemove ? `移除 ${name}` : '发言进行中，不能移除成员'}
        className="flex items-center justify-center w-7 h-7 rounded border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer transition-colors hover:text-red-600 hover:border-red-300 disabled:opacity-40 disabled:cursor-default"
      >
        <CloseGlyph />
      </button>
    </span>
  );
}

/** 成员行上半部分：名称 + 状态 + 重探 + 角色（布局与动作区无关，单独一段） */
function RowIdentity({
  agent,
  probeAvailability,
  probeReason,
  onReprobe,
  reprobing,
}: {
  agent: ChatAgent;
  probeAvailability: ChannelAvailability;
  probeReason?: string | null;
  onReprobe?: () => void;
  reprobing?: boolean;
}) {
  // 只有「没装」或「没测准」才值得给重探入口；可用时它是个噪音
  const needReprobe = probeAvailability !== 'available' && onReprobe !== undefined;
  return (
    <>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[13px] font-medium text-zh-ink">{agent.name}</span>
        <ProbeStatusNote
          availability={probeAvailability}
          hasSession={agent.sessionId !== null}
          reason={probeReason}
        />
        {needReprobe && (
          <ReprobeButton name={agent.name} busy={reprobing === true} onClick={onReprobe} />
        )}
        {/* 角色常显：分工是「谁能改文件」的唯一可见依据，不能藏在编辑表单里 */}
        <span className="text-[11px] text-zh-ink-2" title="角色决定默认权限：审查者 / 顾问只读">
          {chatAgentRoleLabel(agent.role)}
        </span>
      </div>
      <AgentRowCaption duty={agent.duty} availability={probeAvailability} reason={probeReason} />
    </>
  );
}

/** 一行成员 */
export function AgentRow({
  agent,
  probeAvailability,
  probeReason,
  canRemove,
  onEdit,
  onAskRemove,
  onModel,
  onReprobe,
  reprobing,
}: {
  agent: ChatAgent;
  probeAvailability: ChannelAvailability;
  /** 探测给的原话；不可用时铺在名称下方一行，让「为什么用不了」不必靠猜 */
  probeReason?: string | null;
  canRemove: boolean;
  onEdit: () => void;
  onAskRemove: () => void;
  /** 直接改模型；'' 表示「自动」——发言时解析为该家最新最强的模型 */
  onModel: (model: string) => void;
  /** 重新检测这家（缺省不渲染那颗按钮） */
  onReprobe?: () => void;
  /** 该家正在重探（按钮置灰，避免连点） */
  reprobing?: boolean;
}) {
  return (
    <div className="flex items-center gap-2 py-2 border-b border-zh-line last:border-b-0">
      <ProviderBadge provider={agent.provider} size={22} agentKey={agent.key} />
      <div className="flex-1 min-w-0">
        <RowIdentity
          agent={agent}
          probeAvailability={probeAvailability}
          probeReason={probeReason}
          onReprobe={onReprobe}
          reprobing={reprobing}
        />
      </div>
      <RowActions
        name={agent.name}
        provider={agent.provider}
        model={agent.model}
        canRemove={canRemove}
        onModel={onModel}
        onEdit={onEdit}
        onAskRemove={onAskRemove}
      />
    </div>
  );
}

/**
 * 一个成员位（编辑表单 / 成员行 + 移除确认）。
 *
 * 抽出来让 `AgentMemberRows` 守住 80 行：那个函数只该做「遍历」，
 * 而「这一位现在是在编辑还是在展示、要不要挂确认条」是另一层判断。
 */
function AgentMemberItem({
  agent,
  editing,
  onEdit,
  onCancelEdit,
  onSave,
  running,
  probeAvailability,
  probeReason,
  pendingRemove,
  removing,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
  onReprobe,
  reprobing,
}: {
  agent: ChatAgent;
  editing: boolean;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (agent: ChatAgent) => Promise<boolean>;
  running: boolean;
  probeAvailability: ChannelAvailability;
  probeReason: string | null;
  /** 仅当这一位正在确认移除时才有值 */
  pendingRemove: ChatAgent | undefined;
  removing: boolean;
  onAskRemove: () => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
  onReprobe?: () => void;
  reprobing?: boolean;
}) {
  if (editing) {
    return (
      <AgentForm
        initial={agent}
        onSave={async (next) => {
          const ok = await onSave(next);
          if (ok) onCancelEdit();
          return ok;
        }}
        onCancel={onCancelEdit}
      />
    );
  }
  return (
    <span className="block">
      <AgentRow
        agent={agent}
        probeAvailability={probeAvailability}
        probeReason={probeReason}
        canRemove={!running}
        onEdit={onEdit}
        onAskRemove={onAskRemove}
        onModel={(model) =>
          void onSave({ ...agent, model: model.trim() === '' ? null : model.trim() })
        }
        onReprobe={onReprobe}
        reprobing={reprobing}
      />
      {pendingRemove && (
        <RemoveConfirm
          agent={pendingRemove}
          removing={removing}
          onConfirm={onConfirmRemove}
          onCancel={onCancelRemove}
        />
      )}
    </span>
  );
}

/**
 * 成员列表（编辑表单 / 成员行 + 移除确认的映射）。
 *
 * 这里只做「遍历」：把每个人映射成 `AgentMemberItem`，
 * 「这一位在编辑还是在展示」的判断在那边。
 */
export function AgentMemberRows({
  agents,
  editing,
  onEdit,
  onCancelEdit,
  onSave,
  running,
  probeOf,
  reasonOf,
  pendingRemove,
  pendingAgent,
  removing,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
  onReprobe,
  reprobing,
}: {
  agents: readonly ChatAgent[];
  editing: string | null;
  onEdit: (key: string) => void;
  onCancelEdit: () => void;
  onSave: (agent: ChatAgent) => Promise<boolean>;
  running: boolean;
  probeOf: (provider: string) => ChannelAvailability;
  /** 探测给的原话；不可用时铺在成员行名称下方，让「为什么用不了」不必靠猜 */
  reasonOf: (provider: string) => string | null;
  pendingRemove: string | null;
  pendingAgent: ChatAgent | undefined;
  removing: boolean;
  onAskRemove: (key: string) => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
  /** 重新检测某一家（缺省不渲染按钮）；入参是 provider，返回 Promise 供按钮显示「检测中…」 */
  onReprobe?: (provider: string) => Promise<void>;
  /** 正在重探的 provider；其余行的按钮不受影响 */
  reprobing?: string | null;
}) {
  return (
    <>
      {agents.map((a) => (
        <AgentMemberItem
          key={a.key}
          agent={a}
          editing={editing === a.key}
          onEdit={() => onEdit(a.key)}
          onCancelEdit={onCancelEdit}
          onSave={onSave}
          running={running}
          probeAvailability={probeOf(a.provider)}
          probeReason={reasonOf(a.provider)}
          pendingRemove={pendingRemove === a.key ? pendingAgent : undefined}
          removing={removing}
          onAskRemove={() => onAskRemove(a.key)}
          onCancelRemove={onCancelRemove}
          onConfirmRemove={onConfirmRemove}
          onReprobe={onReprobe ? () => onReprobe(a.provider) : undefined}
          reprobing={reprobing === a.provider}
        />
      ))}
    </>
  );
}

/** 导出给单测用：状态文案是「未装 / 未探准」这条纪律的唯一实现 */
export { ProbeStatusNote };
