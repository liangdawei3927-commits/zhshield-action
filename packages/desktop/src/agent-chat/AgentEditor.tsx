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
}

/**
 * 一行的展示（从 AgentEditor 拆出，减少该组件分支数）。
 *
 * 布局（2026-11-26 用户指定）：`[官方 LOGO] 名称 / 模型介绍 ... [铅笔] [叉号]`。
 * 原来那串等宽小字（provider / model / 会话状态）删掉：LOGO 已经表明是哪一家，
 * 「尚未发言 / 已建立会话」保留成名称后的一枚浅色角标 —— 它是判断是否续聊的
 * 实据，但不再占据独立一行。模型介绍（duty）挪到名称下方一行。
 */
function AgentRow({
  agent,
  probeAvailability,
  canRemove,
  onEdit,
  onAskRemove,
}: {
  agent: ChatAgent;
  probeAvailability: ChannelAvailability;
  canRemove: boolean;
  onEdit: () => void;
  onAskRemove: () => void;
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

export function AgentEditor({
  agents,
  channels,
  onSave,
  onRemove,
  onAddProvider,
  unusedProviders,
  running,
  onClose,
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
      <div className="flex items-center justify-between mb-2">
        <span className="text-[13px] font-semibold text-zh-ink">群成员（{agents.length}）</span>
        <SecondaryButton onClick={onClose}>完成</SecondaryButton>
      </div>

      {agents.map((a) =>
        editing === a.key ? (
          <AgentForm
            key={a.key}
            initial={a}
            onSave={async (next) => {
              const ok = await onSave(next);
              if (ok) setEditing(null);
              return ok;
            }}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <span key={a.key} className="block">
            <AgentRow
              agent={a}
              probeAvailability={probeOf(a.provider)}
              canRemove={!running}
              onEdit={() => setEditing(a.key)}
              onAskRemove={() => setPendingRemove(a.key)}
            />
            {pendingRemove === a.key && pendingAgent && (
              <RemoveConfirm
                agent={pendingAgent}
                removing={removing}
                onConfirm={() => void confirmRemove()}
                onCancel={() => setPendingRemove(null)}
              />
            )}
          </span>
        ),
      )}

      <QuickAddProviders
        options={unusedProviders}
        disabled={running}
        onAdd={(provider) => void onAddProvider(provider)}
      />
    </div>
  );
}
