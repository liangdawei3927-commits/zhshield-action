/**
 * 群成员管理面板：成员列表 + 移除 / 一键补齐动作。
 *
 * 成员行（`AgentRow` / `AgentMemberRows`）已拆到 `AgentMemberRows.tsx`：
 * 那里讲「一行长什么样」，这里讲「有谁、谁在编辑、谁在确认移除」。
 * 编辑单人的表单（`AgentForm`）与删除确认 / 一键补齐（`AgentPanelParts`）同样
 * 各自独立 —— 职责不同，混在一起会让主面板越过 400 行门禁。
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
import type { ChannelProbeInfo } from './chat-contract';
import { channelAvailability, channelProbeReason, type ChannelAvailability } from './channel-availability';
import { SecondaryButton } from '../components/ui/SecondaryButton';
import { QuickAddProviders } from './AgentPanelParts';
import { GroupProfileEditor, type GroupProfile } from './GroupProfileEditor';
import { AgentMemberRows } from './AgentMemberRows';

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
  const reasonOf = (provider: string): string | null => channelProbeReason(channels, provider);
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
        reasonOf={reasonOf}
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
