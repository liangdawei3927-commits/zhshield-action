/**
 * 群聊页的主区视图（从 ChatPage 拆出）。
 *
 * ChatPage 曾到 422 行 / 主区函数 81 行（门禁阈值 400 / 80）。
 * 拆出的边界是**「布局」与「接线」**：本文件只负责画（消息区、话题头、
 * 空态引导、删群确认），ChatPage 只负责把 hook 的输出传进来。
 *
 * 这样拆之后还有一个实际好处：这些子组件全都不依赖 IPC，
 * 将来要做「消息区」的独立预览或截图回归，不必启动整个页面。
 */
import type { useChat } from '../agent-chat/chat-logic';
import type { useChatGroups } from '../agent-chat/chat-groups-logic';
import type { ChatGroupSummary, GroupMember } from '../agent-chat/chat-contract';
import type { ChatMessage } from '../agent-chat/chat-core';
import type { PendingAttachment } from '../agent-chat/chat-attachments';
import { memberToAgent } from '../agent-chat/group-member-logic';
import { AgentEditorSlot } from '../agent-chat/agent-editor-slot';
import type { GroupProfilePatch } from '../agent-chat/GroupProfileEditor';
import {
  GroupAnnouncementCard,
  useAnnouncementToggle,
} from '../agent-chat/GroupAnnouncementButton';
import { MessageScrollBody } from '../agent-chat/MessageScrollBody';
import { MessageNavigator } from '../agent-chat/MessageNavigator';
import { hasNavigator } from '../agent-chat/message-nav-logic';
import { ChatComposer } from '../agent-chat/ChatViews';
import { AgentBar } from '../agent-chat/AgentBar';
import { TopicBanners, composerDisclaimer } from '../agent-chat/TopicBanners';
import { useRoundCards } from '../agent-chat/useRoundCards';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import type { useT } from '../i18n';

type T = ReturnType<typeof useT>;

/**
 * 无可显示会话时的提示。正常流程只在「刚建好群、会话还没落地」的一瞬出现。
 *
 * 2026-11-26 文案改短：原两句是「选择或新建一个群聊 / 一个群就是一个会话，点左侧群名
 * 即可开始；点 Agent 栏里的格子，就能把对应的 AI 拉进群。」—— 说清了机制，但用户
 * 在空态里想看的是「这一步能得到什么」。改成一句动作 + 一句结果，机制说明由界面
 * 自己承担（空态按钮就写着「创建 Agent 群聊」，Agent 栏的格子点得动）。
 *
 * `verifyScope` 有值时说明这次是**带着一批问题来的**（「多Agent核实」）：
 * 建群 + 拉人 + 探测通道要好几秒，不说清在等什么，用户会以为按钮没反应。
 */
export function EmptyTopicView({
  group,
  verifyScope,
  onRetry,
  hasGroups = false,
}: {
  group: ChatGroupSummary | null;
  /** 正在核实的范围（如「重复代码 213 处」）；无核实任务时为空 */
  verifyScope?: string | null;
  /** 会话没建起来时重试一次（不是「新开话题」：一个群本来就只有这个会话） */
  onRetry: () => void;
  /**
   * 左侧已经有群、只是没有选中。
   *
   * 冷启动时若有未读的群，不会自动进任何一个（口径见 `chat-read-policy.ts`），
   * 中间区就落在这个状态。此时说「创建一个 Agent 群聊」是错的
   * —— 群明明在左边列着，用户会以为自己的群没了。
   */
  hasGroups?: boolean;
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
      <p className="text-sm text-zh-ink-2 m-0 mb-2">
        {verifyScope
          ? `正在为「${verifyScope}」准备 Agent 群聊…`
          : group
            ? `正在打开「${group.name}」…`
            : hasGroups
              ? '在左侧选择一个群聊'
              : '创建Agent专家群组'}
      </p>
      <p className="text-[13px] text-zh-ink m-0 max-w-[380px] leading-relaxed">
        {verifyScope
          ? '正在挑选可用的模型并建立会话，马上把问题发出去。'
          : hasGroups
            ? '有未读消息的群会亮红点，点进去即视为已读。'
            : '马上进入多Agent 协同工作。'}
      </p>
      {group && (
        <button
          onClick={onRetry}
          className="mt-4 text-[12px] px-3 py-1.5 rounded border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer hover:text-zh-ink"
        >
          重试
        </button>
      )}
    </div>
  );
}

/** 群里有、本话题没有：老话题是快照，不自动跟进新成员，必须提示原因 */
function MissingMembersBar({
  missing,
  onAdd,
}: {
  missing: readonly GroupMember[];
  onAdd: (m: GroupMember) => void;
}) {
  if (missing.length === 0) return null;
  return (
    <div
      className="px-4 py-2 text-[12px] shrink-0 flex items-center gap-2 flex-wrap"
      style={{ background: 'rgb(var(--zh-warning-50))', color: 'rgb(var(--zh-warning-700))' }}
    >
      <span>本会话没有：{missing.map((m) => m.name).join('、')}（会话是建它那一刻的快照）</span>
      {missing.map((m) => (
        <button
          key={m.key}
          onClick={() => onAdd(m)}
          className="text-[12px] px-2 py-0.5 rounded border border-zh-line bg-zh-card cursor-pointer"
          style={{ color: 'rgb(var(--zh-warning-700))' }}
        >
          加入 {m.name}
        </button>
      ))}
    </div>
  );
}

/**
 * 「去文档」入口：已打开几篇 + 点一下做什么。
 *
 * 打包成一个对象而不是两个 props，只是为了让这条链路（ChatCenter → TopicPane →
 * TopicHeader → AgentBar）不在每一层都多出一行类型与一行解构 —— TopicPane 已经
 * 贴着 80 行的门禁线。
 */
export interface DocsEntry {
  count: number;
  open: () => void;
}

/** 主区头部：群名 + 成员条 + 缺失成员提示 + 去文档的入口 */
function TopicHeader({
  chat,
  solo,
  groupName,
  announcement,
  announcementOpen,
  onToggleAnnouncement,
  missing,
  docsEntry,
  onToggleManage,
  onAddMissing,
}: {
  chat: ReturnType<typeof useChat>;
  groupName: string;
  /** 群公告；收成群名后的一颗小喇叭图标 */
  announcement: string;
  /** 公告卡片是否展开（受控） */
  announcementOpen: boolean;
  onToggleAnnouncement: () => void;
  missing: readonly GroupMember[];
  docsEntry: DocsEntry;
  onToggleManage: () => void;
  onAddMissing: (m: GroupMember) => void;
  /** 参谋单聊：没有成员可管、没有公告、也没有「缺了谁要补」 */
  solo?: boolean;
}) {
  return (
    <>
      <AgentBar
        title={groupName}
        announcement={announcement}
        announcementOpen={announcementOpen}
        onToggleAnnouncement={onToggleAnnouncement}
        agents={chat.agents}
        channels={chat.channels}
        status={chat.agentStatus}
        running={chat.running}
        roundInfo={chat.roundInfo}
        openDocs={docsEntry.count}
        onOpenDocs={docsEntry.open}
        onToggleManage={onToggleManage}
        solo={solo}
      />
      {/* 参谋单聊里「本会话没有 X」是个坏提示：它暗示可以补人进来，
          而这正是要拦住的那件事（档案只给参谋读，见 `useGroupMemberActions`） */}
      {!solo && <MissingMembersBar missing={missing} onAdd={onAddMissing} />}
    </>
  );
}

interface MessageAreaProps {
  chat: ReturnType<typeof useChat>;
  showAgents: boolean;
  setShowAgents: (v: boolean) => void;
  /** 参谋单聊：成员管理面板与群公告卡片都不存在 */
  solo?: boolean;
  /** 群名 / 群公告：面板顶部「群资料」的回显 */
  groupName: string;
  announcement: string;
  /** 公告卡片是否浮出（浮层，不占布局；打开管理面板时不叠在面板上） */
  announcementOpen: boolean;
  /** 保存群名 / 群公告；缺省则不渲染顶部「群资料」块 */
  onUpdateGroup?: (patch: GroupProfilePatch) => Promise<boolean>;
  onRemoveAgent: (agentKey: string) => Promise<boolean>;
  onAddProvider: (provider: string) => Promise<void>;
  unusedProviders: readonly { provider: string; label: string }[];
  /** 消息区滚动容器（滚动策略在 `chat-scroll.ts`，这里只负责挂上去） */
  scrollRef: React.RefObject<HTMLDivElement>;
  t: T;
  /** 用户气泡下方的「重新编辑发送」（页面层接线；缺省则不渲染该按钮） */
  onEditMessage?: (m: ChatMessage) => void;
  /** 用户气泡下方的「删除」（页面层接线；缺省则不渲染该按钮） */
  onRetractMessage?: (m: ChatMessage) => void;
  /**
   * 这几颗按钮当前不可用的原因（如「等这一轮说完」）。
   *
   * 有值时按钮留在原位、变灰、悬停给出这句原因 —— 比整排消失好：
   * 消失会让用户以为功能没了，而这句原因直接回答「为什么现在点不了」。
   */
  actionsDisabledReason?: string;
}

/**
 * 卡片里的「撤销本轮」：走同一个 `chat.undoRound`，顺手做卡片的乐观更新。
 *
 * 撤销本身要几秒（复核磁盘 + 写回文件），等它回来再刷新整表会让用户
 * 以为按钮没反应。抽成函数而不是内联，是为了让 `MessageArea` 的 JSX
 * 保持「传什么、画什么」，不被一段带注释的回调撑长。
 */
function undoWithCardSync(
  chat: MessageAreaProps['chat'],
  cards: ReturnType<typeof useRoundCards>,
): (roundId: string) => void {
  return (roundId) => {
    // 先等结果再更新卡片：撤销可能一个文件都没退成（备份缺失 / 文件在轮后
    // 被外部改过 / 路径越界）。无条件标成「已撤销」就是假开关
    void chat.undoRound(roundId).then((res) => {
      if (res) cards.markUndone(roundId, res);
    });
  };
}

export function MessageArea({
  chat,
  showAgents,
  setShowAgents,
  solo = false,
  groupName,
  announcement,
  announcementOpen,
  onUpdateGroup,
  onRemoveAgent,
  onAddProvider,
  unusedProviders,
  scrollRef,
  t,
  onEditMessage,
  onRetractMessage,
  actionsDisabledReason,
}: MessageAreaProps) {
  const empty = chat.messages.length === 0 && !chat.running;
  const centered = empty && !showAgents;
  const withNav = hasNavigator(chat.messages);
  // 参谋单聊没有「成员」这个概念：面板即便是被残留状态打开着也不渲染，
  // 否则用户会在这块只有一个 AI 的窗口里看到「邀请 Agent」的勾选框
  const managing = showAgents && !solo;
  // 历史轮次的任务卡：按「当前会话 + 一轮结束」两个信号拉取。
  // 参谋不拉：它没有任务轮这回事，多一次 IPC 只为了空着不渲染
  const roundCards = useRoundCards(solo ? null : chat.activeId, chat.running);
  return (
    /* 滚动条占最右缘，导航浮在它的**左边**（用户 2026-11-25 要求两者换位）。
       做法：外层不再做 flex 两列，滚动区铺满整栏（滚动条自然贴到最右），
       导航用绝对定位压在滚动区内侧 —— 它不在滚动区里，所以不会跟着滚，
       tooltip 往左铺也不会被 `overflow` 裁掉。 */
    <div className="relative flex-1 min-w-0 min-h-0 flex flex-col">
      {/* 面板钉在滚动区**之外**（原因写在 `agent-editor-slot.tsx`）：
          放进滚动流里时，有聊天记录的群里滚到底后点「管理Agent」会看到
          「点了没反应」—— 面板挂载在视口上方几千像素处。 */}
      {managing && (
        <AgentEditorSlot
          chat={chat}
          group={onUpdateGroup ? { name: groupName, announcement, save: onUpdateGroup } : undefined}
          onRemoveAgent={onRemoveAgent}
          onAddProvider={onAddProvider}
          unusedProviders={unusedProviders}
          onClose={() => setShowAgents(false)}
        />
      )}

      {/* 群公告卡片：浮在聊天页顶部、盖在消息之上，不占布局高度。
          打开管理面板时收起，免得两张面板叠在一起。参谋单聊没有公告。 */}
      {!solo && (
        <GroupAnnouncementCard text={announcement} open={announcementOpen && !managing} />
      )}

      <MessageScrollBody
        chat={chat}
        empty={empty}
        centered={centered}
        withNav={withNav}
        t={t}
        solo={solo}
        onEditMessage={onEditMessage}
        onRetractMessage={onRetractMessage}
        actionsDisabledReason={actionsDisabledReason}
        scrollRef={scrollRef}
        roundCards={roundCards.cards}
        onUndoRound={undoWithCardSync(chat, roundCards)}
      />

      {/* 贴在滚动区内侧：`right-2`（8px）让开 6px 宽的滚动条，两者不叠在一起 */}
      {withNav && (
        <div className="absolute inset-y-0 right-2 z-10">
          <MessageNavigator messages={chat.messages} />
        </div>
      )}
    </div>
  );
}


/** 主区完整内容（群名 + 成员条 + 消息 + 输入区） */
export interface TopicPaneProps {
  chat: ReturnType<typeof useChat>;
  groups: ReturnType<typeof useChatGroups>;
  /** 参谋单聊：群专属的一切（成员管理、公告、缺人提示）都不存在 */
  solo?: boolean;
  /** 当前群名 —— 一个群就是一个会话，它就是这段会话的标题 */
  groupName: string;
  /** 群公告；空串 = 没写（整块不渲染） */
  announcement: string;
  missing: readonly GroupMember[];
  docsEntry: DocsEntry;
  draft: string;
  mention: string[];
  /** 已选附件（草稿态）：与正文同属这一条待发消息 */
  attachments: readonly PendingAttachment[];
  /** 原生对话框打开中（两颗附件入口一起置灰） */
  picking: boolean;
  /** 光标项目目录：只用于「这个附件在项目外」的提示 */
  projectPath?: string | null;
  showAgents: boolean;
  /** 消息区滚动容器（滚动策略在 `chat-scroll.ts`） */
  scrollRef: React.RefObject<HTMLDivElement>;
  setDraft: (v: string) => void;
  setMention: (v: string[]) => void;
  setShowAgents: (v: boolean) => void;
  onPickAttachment: () => void;
  onRemoveAttachment: (path: string) => void;
  /** 点缩略图看大图（浮层挂在页面根节点，见 ChatPageDialogs） */
  onPreviewAttachment: (item: PendingAttachment) => void;
  onRemoveAgent: (agentKey: string) => Promise<boolean>;
  onAddProvider: (provider: string) => Promise<void>;
  unusedProviders: readonly { provider: string; label: string }[];
  send: () => void;
  t: T;
}

/**
 * 主区输入区：把页面的回调拼成 `ChatComposer` 需要的形状。
 *
 * 单独成组件有两个原因：一是 `TopicPane` 已被门禁判为 long-method；
 * 二是「选执行档就把权限抬到手动」这条联动必须有地方写清楚理由，
 * 夹在一个大段 JSX 中间时，没人会注意到它其实是一次可见的提权。
 */
function TopicComposer({ p }: { p: TopicPaneProps }) {
  const { chat, draft, mention, send, t } = p;
  return (
    <ChatComposer
      agents={chat.agents}
      draft={draft}
      mention={mention}
      running={chat.running}
      disabled={!chat.activeId}
      mode={chat.mode}
      // 参谋单聊：模式胶囊与收束都只适用于多模型讨论（主进程也已忽略多出来的模式）
      solo={p.solo}
      permission={chat.permission}
      disclaimer={composerDisclaimer(chat.permission, t)}
      onDraft={p.setDraft}
      onMention={p.setMention}
      onMode={(m) => {
        chat.setMode(m);
        // 选「执行」/「流水线」而模式还停在「规划」时，一并抬到「手动」——**不抬到自动**。
        // 不说的话：提示词要求直接改文件，CLI 却是只读，整个任务空转一圈
        // 回来只有一段「我打算这样改」。抬到手动足以让动作跑起来，而「自动」
        // 是用户明确要把判断权交出去才会选的档，不能在换模式时替他决定。
        // 这是点击当刻就可见的档位切换，不是后台静默提权 —— 胶囊会同步亮起。
        // 流水线同样抬：它的执行步要改文件；审查者的只读由角色另行强制，
        // 不靠全局档位保证（见 chat-role.ts 的 speakerPermission）。
        if ((m === 'execute' || m === 'pipeline') && chat.permission === 'plan') {
          chat.setPermission('manual');
        }
      }}
      onPermission={(perm) => chat.setPermission(perm)}
      onSend={send}
      // 发送与暂停共用同一颗方块按钮：讨论中它换成暂停图标，点它就是停下
      onStop={() => void chat.stop()}
      // 收束：停下论证但产出三项结论（不丢已等到的内容）
      onConclude={() => void chat.conclude()}
      attachments={p.attachments}
      projectPath={p.projectPath}
      picking={p.picking}
      onPickAttachment={p.onPickAttachment}
      onRemoveAttachment={p.onRemoveAttachment}
      onPreviewAttachment={p.onPreviewAttachment}
    />
  );
}

/**
 * 消息气泡上那两件事：编辑重发、删除整轮，以及「现在能不能做」。
 *
 * 抽出来的理由和 `MessageActionButton` 带文字是同一条：它们是独立的一件事，
 * 混在 `TopicPane` 里既让那个组件越过 long-method 阈值，也读不出「删除怎么判」。
 */
function useMessageActions(
  chat: ReturnType<typeof useChat>,
  setDraft: (text: string) => void,
): {
  handleEditMessage: (m: ChatMessage) => Promise<void>;
  handleRetractMessage: (m: ChatMessage) => void;
  /** 有值 = 这些动作当前不可用，值是给用户看的原因 */
  actionsDisabledReason?: string;
} {
  /**
   * 「重新编辑发送」：先把这条发言撤回，成功再把正文带回输入框。
   *
   * 先撤回、成功后才回填 —— 顺序反了的话，撤回失败（例如会话已切走）时
   * 输入框里凭空多出一段用户没打的字，而他并不知道那句话其实还在记录里，
   * 一发送就成了重复发言。
   *
   * 只回填正文，不恢复附件：附件已落盘成会话内的副本，重发时会被再拷一份；
   * 「重新编辑」通常是为了改措辞，材料原样重挑一遍更清楚。
   */
  const handleEditMessage = async (m: ChatMessage): Promise<void> => {
    const ok = await chat.retractMessage(m.id);
    if (ok) setDraft(m.content);
  };

  const handleRetractMessage = (m: ChatMessage): void => {
    void chat.retractMessage(m.id);
  };

  // 讨论进行中不让改历史发言：撤回会打乱正在生成的那一轮所依据的上下文。
  // 传的是「原因」而不是把回调置空 —— 置空会让整排按钮消失，用户以为功能没了；
  // 按钮变灰 + 悬停说明，正好回答「为什么现在点不了」。
  const actionsDisabledReason = chat.running ? '等这一轮说完再改历史发言' : undefined;

  return { handleEditMessage, handleRetractMessage, actionsDisabledReason };
}

export function TopicPane(p: TopicPaneProps) {
  const { chat, groups, showAgents, setShowAgents, t } = p;
  const error = chat.error ?? groups.error;
  // 先取出账本再判空：闭包在点击时才执行，直接断言 `chat.writeLedger!`
  // 会在渲染后账本被清空时抛 TypeError
  const ledger = chat.writeLedger;

  const { handleEditMessage, handleRetractMessage, actionsDisabledReason } =
    useMessageActions(chat, p.setDraft);

  // 公告卡片开合：状态必须挂在这里 —— 开关在栏头（AgentBar）、卡片在消息区顶部，
  // 两者隔着两层组件，只能由共同祖先持有。开合 + 点外部收回的具体逻辑收在 hook 里。
  const [showAnnouncement, toggleAnnouncement] = useAnnouncementToggle();

  return (
    <>
      <TopicHeader
        chat={chat}
        solo={p.solo}
        groupName={p.groupName}
        announcement={p.announcement}
        announcementOpen={showAnnouncement}
        onToggleAnnouncement={toggleAnnouncement}
        missing={p.missing}
        docsEntry={p.docsEntry}
        onToggleManage={() => setShowAgents(!showAgents)}
        onAddMissing={(m) => void chat.saveAgent(memberToAgent(m))}
      />
      <TopicBanners
        ledger={ledger}
        error={error}
        chat={chat}
        t={t}
        onRestoreDraft={p.setDraft}
      />
      <MessageArea
        chat={chat}
        showAgents={showAgents}
        setShowAgents={setShowAgents}
        solo={p.solo}
        groupName={p.groupName}
        announcement={p.announcement}
        announcementOpen={showAnnouncement}
        onUpdateGroup={(patch) => {
          const id = groups.activeGroupId;
          return id ? groups.updateGroup(id, patch) : Promise.resolve(false);
        }}
        onRemoveAgent={p.onRemoveAgent}
        onAddProvider={p.onAddProvider}
        unusedProviders={p.unusedProviders}
        scrollRef={p.scrollRef}
        t={t}
        // 讨论进行中仍然把回调传下去，让按钮留在原位变灰：整排消失会让用户
        // 以为「这个功能没有」，而悬停的说明能直接告诉他为什么现在不能点
        onEditMessage={handleEditMessage}
        onRetractMessage={handleRetractMessage}
        actionsDisabledReason={actionsDisabledReason}
      />
      <TopicComposer p={p} />
    </>
  );
}

/** 删群确认（删组会连带删掉它的聊天记录，必须明确告知） */
export function RemoveGroupDialog({
  target,
  onConfirm,
  onCancel,
}: {
  target: ChatGroupSummary | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      open={target !== null}
      title="删除群聊"
      message={
        target && (
          <>
            删除「{target.name}」会同时删掉它的全部聊天记录。
            <br />
            此操作不可恢复。
          </>
        )
      }
      confirmLabel="删除"
      variant="danger"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
