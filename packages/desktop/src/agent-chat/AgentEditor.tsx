/**
 * 群成员管理面板：成员列表 + 移除 / 一键补齐动作。
 *
 * 编辑单人的表单（`AgentForm`）与删除确认 / 一键补齐（`AgentPanelParts`）都拆成
 * 独立文件 —— 三者职责不同，混在这里会让主面板越过 400 行门禁。
 * 「已有会话不可改 provider」的原因写在 `AgentFormCard.tsx` 里。
 *
 * 2026-11-26：用户要求删除「+ 添加参与者」（自定义新建）入口。添加成员现只走
 * `QuickAddProviders` 一键补齐内置厂商，避免与栏头/厂商栏的添加入口重复。
 *
 * 同日晚些时候重排成员行：`[官方 LOGO] 名称 / 模型介绍 ... [铅笔] [叉号]`。
 * 编辑/移除从文字按钮改成图标，视觉更轻；两枚都保留 `aria-label` / `title`
 * —— 图标去掉文字后，读屏与悬停提示是唯一的可访问入口，不能省。
 */
import { useCallback, useState } from 'react';
import type { ChatAgent } from './chat-core';
import { chatAgentRoleLabel } from './chat-role';
import type { ChannelProbeInfo } from './chat-contract';
import { channelAvailability, type ChannelAvailability } from './channel-availability';
import { SecondaryButton } from '../components/ui/SecondaryButton';
import { ChipButton } from '../components/ui/ChipButton';
import { AgentForm } from './AgentFormCard';
import { QuickAddProviders, RemoveConfirm } from './AgentPanelParts';
import { GroupProfileEditor, type GroupProfile } from './GroupProfileEditor';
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

interface AgentEditorProps {
  agents: readonly ChatAgent[];
  channels: readonly ChannelProbeInfo[];
  onSave: (agent: ChatAgent) => Promise<boolean>;
  /** 移除参与者：组合动作——同时删组配置与当前会话两张表 */
  onRemove: (agentKey: string) => Promise<boolean>;
  /** 一键补齐：把某家内置厂商加进群（承接被删掉的栏头「+」） */
  onAddProvider: (provider: string) => Promise<void>;
  /** 还没加入的内置厂商 */
  unusedProviders: readonly { provider: string; label: string }[];
  /** 一轮发言进行中：禁止增删，避免写库时会话正在引用这位成员 */
  running: boolean;
  onClose: () => void;
  /** 群资料（群名 / 公告 / 保存）；缺省则不渲染顶部「群资料」块（测试与被裁掉入口的旧场景） */
  group?: GroupProfile;
  /**
   * 重新检测某一家 CLI（缺省不渲染按钮）。
   *
   * 15 号稿 §6.2 第 3 条：判断结论必须配一个可执行动作。用户装完 CLI 之后
   * 不必去终端敲命令、也不必重启应用 —— 点一下这一行就够了。
   *
   * 返回 Promise：按钮在往返期间保持「检测中…」，否则瞬间完成时只会闪一下。
   */
  onReprobe?: (provider: string) => Promise<void>;
}

/**
 * 一行的展示（从 AgentEditor 拆出，减少该组件分支数）。
 *
 * 布局（2026-11-26 用户指定）：`[官方 LOGO] 名称 / 模型介绍 ... [铅笔] [叉号]`。
 * 原来那串等宽小字（provider / model / 会话状态）删掉：LOGO 已经表明是哪一家，
 * 「尚未发言 / 已建立会话」保留成名称后的一枚浅色角标 —— 它是判断是否续聊的
 * 实据，但不再占据独立一行。模型介绍（duty）挪到名称下方一行。
 */
/**
 * 成员行上的模型下拉（2026-11-30 用户要求）。
 *
 * 用户原话：「点击群管理进去，每个Agent的模型应该支持选择」。此前模型只能
 * 点铅笔进编辑表单才改得了，多一步却没有任何信息增益 —— 换模型是「这个成员
 * 用哪个脑子」的日常调整，不该跟改名字/改提示词绑在一起。
 *
 * 选中即保存（不设确认键）：它和「移除成员」不同，可逆且无破坏性，
 * 再改一次就回去了。失败时 `saveAgent` 会把错误写进横幅，胶囊本身仍显示
 * 库里的旧值（受控组件），不会留下一个假的成功态。
 */
/** 行内的一枚小字状态：可用时说会话状态，不可用时说「未检测到 / 未探准」 */
function ProbeStatusNote({
  availability,
  hasSession,
}: {
  availability: ChannelAvailability;
  hasSession: boolean;
}) {
  if (availability === 'missing') {
    return (
      <span className="text-[11px]" style={{ color: 'rgb(var(--zh-warning-700))' }}>
        未检测到
      </span>
    );
  }
  // 「未探准」与「未检测到」必须分开说：前者让用户去重装一个本来装好的 CLI
  if (availability === 'unknown') {
    return (
      <span className="text-[11px]" style={{ color: 'rgb(var(--zh-warning-700))' }}>
        未探准
      </span>
    );
  }
  return (
    <span className="text-[11px] text-zh-ink-2">{hasSession ? '已建立会话' : '尚未发言'}</span>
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

function AgentRow({
  agent,
  probeAvailability,
  canRemove,
  onEdit,
  onAskRemove,
  onModel,
  onReprobe,
  reprobing,
}: {
  agent: ChatAgent;
  probeAvailability: ChannelAvailability;
  canRemove: boolean;
  onEdit: () => void;
  onAskRemove: () => void;
  /** 直接改模型；'' 表示跟随 CLI 默认 */
  onModel: (model: string) => void;
  /**
   * 重新检测这家（缺省不渲染那颗按钮）。
   *
   * 这是 15 号稿 §6.2 第 3 条「失败必须给出可执行动作」的落点：此前判断
   * 「装没装」的结论只能靠等下一次探测，用户看到橙点后的唯一出路是去终端敲命令。
   */
  onReprobe?: () => void;
  /** 该家正在重探（按钮置灰，避免连点） */
  reprobing?: boolean;
}) {
  // 只有「没装」或「没测准」才值得给重探入口；可用时它是个噪音
  const needReprobe = probeAvailability !== 'available' && onReprobe !== undefined;
  return (
    <div className="flex items-center gap-2 py-2 border-b border-zh-line last:border-b-0">
      <ProviderBadge provider={agent.provider} size={22} agentKey={agent.key} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[13px] font-medium text-zh-ink">{agent.name}</span>
          <ProbeStatusNote
            availability={probeAvailability}
            hasSession={agent.sessionId !== null}
          />
          {needReprobe && (
            <ReprobeButton name={agent.name} busy={reprobing === true} onClick={onReprobe} />
          )}
          {/* 角色常显：分工是「谁能改文件」的唯一可见依据，不能藏在编辑表单里 */}
          <span
            className="text-[11px] text-zh-ink-2"
            title="角色决定默认权限：审查者 / 顾问只读"
          >
            {chatAgentRoleLabel(agent.role)}
          </span>
        </div>
        <p className="text-[12px] text-zh-ink-2 m-0 mt-0.5 leading-snug truncate">{agent.duty}</p>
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
 * 面板顶部（群资料编辑 + 「群成员」小标题）。
 *
 * 从 `AgentEditor` 抽出来，把主组件压回 80 行以内 ——「改群名/公告」与成员列表
 * 是两件事，只是共用面板外壳。给了 `group` 才显示资料编辑；旧场景
 * （没有保存入口）退回一行「群成员 + 完成」。
 */
function AgentEditorHead({
  agentsCount,
  running,
  group,
  onClose,
}: {
  agentsCount: number;
  running: boolean;
  group?: GroupProfile;
  onClose: () => void;
}) {
  if (!group) {
    return (
      <div className="flex items-center justify-between mb-2">
        <span className="text-[13px] font-semibold text-zh-ink">群成员（{agentsCount}）</span>
        <SecondaryButton onClick={onClose}>完成</SecondaryButton>
      </div>
    );
  }
  return (
    <>
      {/* 群资料（改群名 / 群公告）钉在成员区**上方**：面板已从「管理Agent」改名成
          「群管理」，管理这个群先管它叫什么、公告写什么，再看有谁。成员区一行不动。 */}
      <GroupProfileEditor
        name={group.name}
        announcement={group.announcement}
        onSave={group.save}
        running={running}
        onClose={onClose}
      />
      <div className="border-t border-zh-line my-3" />
      <div className="flex items-center justify-between mb-2">
        <span className="text-[13px] font-semibold text-zh-ink">群成员（{agentsCount}）</span>
      </div>
    </>
  );
}

/**
 * 成员列表（编辑表单 / 成员行 + 移除确认的映射）。
 *
 * 从 `AgentEditor` 抽出来把主组件压回 80 行；状态与回调仍由主组件传入，
 * 这里只负责「有谁、当前在编辑谁、当前在确认移除谁」到 JSX 的映射。
 */
function AgentMemberRows({
  agents,
  editing,
  onEdit,
  onCancelEdit,
  onSave,
  running,
  probeOf,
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
      {agents.map((a) =>
        editing === a.key ? (
          <AgentForm
            key={a.key}
            initial={a}
            onSave={async (next) => {
              const ok = await onSave(next);
              if (ok) onCancelEdit();
              return ok;
            }}
            onCancel={onCancelEdit}
          />
        ) : (
          <span key={a.key} className="block">
            <AgentRow
              agent={a}
              probeAvailability={probeOf(a.provider)}
              canRemove={!running}
              onEdit={() => onEdit(a.key)}
              onAskRemove={() => onAskRemove(a.key)}
              onModel={(model) =>
                void onSave({ ...a, model: model.trim() === '' ? null : model.trim() })
              }
              onReprobe={onReprobe ? () => onReprobe(a.provider) : undefined}
              reprobing={reprobing === a.provider}
            />
            {pendingRemove === a.key && pendingAgent && (
              <RemoveConfirm
                agent={pendingAgent}
                removing={removing}
                onConfirm={onConfirmRemove}
                onCancel={onCancelRemove}
              />
            )}
          </span>
        ),
      )}
    </>
  );
}

/**
 * 「重新检测」的状态与动作（从 `AgentEditor` 抽出，压回 80 行门禁）。
 *
 * 只做两件事：记住哪一家正在探（只置灰那一行），以及把用户点击翻译成
 * 一次带 Promise 的调用 —— 按钮靠这个 Promise 决定什么时候从「检测中…」恢复。
 */
function useReprobeAction(onReprobe?: (provider: string) => Promise<void>): {
  reprobing: string | null;
  reprobe: (provider: string) => Promise<void>;
} {
  const [reprobing, setReprobing] = useState<string | null>(null);

  const reprobe = useCallback(
    (provider: string): Promise<void> => {
      // 同一时刻只允许一家在探：连点时第二下直接忽略，而不是排队
      if (!onReprobe || reprobing !== null) return Promise.resolve();
      setReprobing(provider);
      return onReprobe(provider).finally(() => setReprobing(null));
    },
    [onReprobe, reprobing],
  );
  return { reprobing, reprobe };
}

export function AgentEditor({
  agents,
  channels,
  onSave,
  onRemove,
  onAddProvider,
  unusedProviders,
  running,
  onClose,
  group,
  onReprobe,
}: AgentEditorProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const { reprobing, reprobe } = useReprobeAction(onReprobe);

  const probeOf = (provider: string): ChannelAvailability => channelAvailability(channels, provider);
  const pendingAgent = agents.find((a) => a.key === pendingRemove);

  const confirmRemove = async () => {
    if (!pendingRemove) return;
    setRemoving(true);
    const ok = await onRemove(pendingRemove);
    setRemoving(false);
    if (ok) setPendingRemove(null);
  };

  return (
    /* `min-h-full`：面板铺满消息区（2026-11-30 用户要求「到底部、到输入框附近」），
       卡片随槽位一起长到整屏；成员多到装不下时由槽位滚动，不是把卡片截断。 */
    <div className="rounded-lg border border-zh-line bg-zh-panel p-3 min-h-full">
      {/* 群资料（改群名 / 群公告）钉在成员区**上方**：面板已从「管理Agent」改名成
          「群管理」，管理这个群先管它叫什么、公告写什么，再看有谁。成员区一行不动。 */}
      <AgentEditorHead
        agentsCount={agents.length}
        running={running}
        group={group}
        onClose={onClose}
      />

      <AgentMemberRows
        agents={agents}
        editing={editing}
        onEdit={setEditing}
        onCancelEdit={() => setEditing(null)}
        onSave={onSave}
        running={running}
        probeOf={probeOf}
        pendingRemove={pendingRemove}
        pendingAgent={pendingAgent}
        removing={removing}
        onAskRemove={setPendingRemove}
        onCancelRemove={() => setPendingRemove(null)}
        onConfirmRemove={() => void confirmRemove()}
        onReprobe={onReprobe ? reprobe : undefined}
        reprobing={reprobing}
      />

      <QuickAddProviders
        options={unusedProviders}
        disabled={running}
        onAdd={(provider) => void onAddProvider(provider)}
      />
    </div>
  );
}
