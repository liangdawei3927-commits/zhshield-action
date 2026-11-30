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
import { useState } from 'react';
import type { ChatAgent } from './chat-core';
import type { ChannelProbeInfo } from './chat-contract';
import { channelAvailability, type ChannelAvailability } from './channel-availability';
import { SecondaryButton } from '../components/ui/SecondaryButton';
import { AgentForm } from './AgentFormCard';
import { QuickAddProviders, RemoveConfirm } from './AgentPanelParts';
import { GroupProfileEditor, type GroupProfilePatch } from './GroupProfileEditor';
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
  /** 当前群名；给了 `onUpdateGroup` 时才渲染顶部「群资料」块（改群名 / 群公告） */
  groupName?: string;
  /** 当前群公告；空串 = 没写 */
  announcement?: string;
  /** 保存群名 / 群公告；缺省则不渲染群资料块（测试与被裁掉入口的旧场景） */
  onUpdateGroup?: (patch: GroupProfilePatch) => Promise<boolean>;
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
function AgentRow({
  agent,
  probeAvailability,
  canRemove,
  onEdit,
  onAskRemove,
  onModel,
}: {
  agent: ChatAgent;
  probeAvailability: ChannelAvailability;
  canRemove: boolean;
  onEdit: () => void;
  onAskRemove: () => void;
  /** 直接改模型；'' 表示跟随 CLI 默认 */
  onModel: (model: string) => void;
}) {
  return (
    <div className="flex items-center gap-2 py-2 border-b border-zh-line last:border-b-0">
      <ProviderBadge provider={agent.provider} size={22} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[13px] font-medium text-zh-ink">{agent.name}</span>
          {/* 确认没装才说「未检测到」；探测超时只是没测出来，
              写在这里会让人去重装一个本来装好的 CLI */}
          {probeAvailability === 'missing' ? (
            <span className="text-[11px]" style={{ color: 'rgb(var(--zh-warning-700))' }}>
              未检测到
            </span>
          ) : (
            <span className="text-[11px] text-zh-ink-2">
              {agent.sessionId ? '已建立会话' : '尚未发言'}
            </span>
          )}
        </div>
        <p className="text-[12px] text-zh-ink-2 m-0 mt-0.5 leading-snug truncate">{agent.duty}</p>
      </div>
      <span className="shrink-0 inline-flex items-center gap-1">
        <ModelPicker
          provider={agent.provider}
          value={agent.model ?? ''}
          onChange={onModel}
          variant="chip"
        />
        <button
          onClick={onEdit}
          title={`编辑 ${agent.name}`}
          aria-label={`编辑 ${agent.name}`}
          className="flex items-center justify-center w-7 h-7 rounded border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer transition-colors hover:text-brand-600 hover:border-brand-300"
        >
          <PencilGlyph />
        </button>
        <button
          onClick={onAskRemove}
          disabled={!canRemove}
          title={canRemove ? `移除 ${agent.name}` : '发言进行中，不能移除成员'}
          aria-label={canRemove ? `移除 ${agent.name}` : '发言进行中，不能移除成员'}
          className="flex items-center justify-center w-7 h-7 rounded border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer transition-colors hover:text-red-600 hover:border-red-300 disabled:opacity-40 disabled:cursor-default"
        >
          <CloseGlyph />
        </button>
      </span>
    </div>
  );
}

/**
 * 面板顶部（群资料编辑 + 「群成员」小标题）。
 *
 * 从 `AgentEditor` 抽出来，把主组件压回 80 行以内 ——「改群名/公告」与成员列表
 * 是两件事，只是共用面板外壳。给了 `onUpdateGroup` 才显示资料编辑；旧场景
 * （没有保存入口）退回一行「群成员 + 完成」。
 */
function AgentEditorHead({
  agentsCount,
  running,
  groupName,
  announcement,
  onUpdateGroup,
  onClose,
}: {
  agentsCount: number;
  running: boolean;
  groupName?: string;
  announcement?: string;
  onUpdateGroup?: (patch: GroupProfilePatch) => Promise<boolean>;
  onClose: () => void;
}) {
  if (!onUpdateGroup) {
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
        name={groupName ?? ''}
        announcement={announcement ?? ''}
        onSave={onUpdateGroup}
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

export function AgentEditor({
  agents,
  channels,
  onSave,
  onRemove,
  onAddProvider,
  unusedProviders,
  running,
  onClose,
  groupName,
  announcement,
  onUpdateGroup,
}: AgentEditorProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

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
        groupName={groupName}
        announcement={announcement}
        onUpdateGroup={onUpdateGroup}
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
      />

      <QuickAddProviders
        options={unusedProviders}
        disabled={running}
        onAdd={(provider) => void onAddProvider(provider)}
      />
    </div>
  );
}
