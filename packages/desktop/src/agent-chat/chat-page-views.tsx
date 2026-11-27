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
import type { ChatGroupSummary, GroupMember, WriteLedgerState } from '../agent-chat/chat-contract';
import { pickChatDisclaimer } from '../agent-chat/chat-core';
import type { ChatPermission } from '../agent-chat/chat-permission';
import { memberToAgent } from '../agent-chat/group-member-logic';
import { AgentEditor } from '../agent-chat/AgentEditor';
import { MessageStream } from '../agent-chat/MessageStream';
import { MessageNavigator } from '../agent-chat/MessageNavigator';
import { hasNavigator } from '../agent-chat/message-nav-logic';
import { AgentBar, ChatComposer } from '../agent-chat/ChatViews';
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
}: {
  group: ChatGroupSummary | null;
  /** 正在核实的范围（如「重复代码 213 处」）；无核实任务时为空 */
  verifyScope?: string | null;
  /** 会话没建起来时重试一次（不是「新开话题」：一个群本来就只有这个会话） */
  onRetry: () => void;
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
      <p className="text-sm text-zh-ink-2 m-0 mb-2">
        {verifyScope
          ? `正在为「${verifyScope}」准备 Agent 群聊…`
          : group
            ? `正在打开「${group.name}」…`
            : '创建一个 Agent 群聊'}
      </p>
      <p className="text-[13px] text-zh-ink m-0 max-w-[380px] leading-relaxed">
        {verifyScope
          ? '正在挑选可用的模型并建立会话，马上把问题发出去。'
          : '马上进入多 Agent 协同交流。'}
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

/**
 * 群公告横幅（空公告整块不渲染，不留空行）。
 *
 * 刻意不做「可关闭」：公告是团队约定，关掉之后没有任何地方能再看到它，
 * 用户只能怀疑「我上次写的公告是不是没保存」。真不想看就去编辑里清空。
 *
 * 超过三行折起来（`line-clamp-3`），完整内容在 `title` 里 —— 公告写成长文
 * 也不该把消息区挤到只剩一条缝。
 */
function GroupAnnouncement({ text }: { text: string }) {
  const body = text.trim();
  if (body === '') return null;
  return (
    <div className="shrink-0 px-4 pt-2">
      <div className="flex gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2">
        <span className="shrink-0 text-[11px] font-semibold leading-relaxed text-brand-700">
          群公告
        </span>
        <span
          className="min-w-0 text-[12px] leading-relaxed text-zh-ink whitespace-pre-line line-clamp-3"
          title={body}
        >
          {body}
        </span>
      </div>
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
  groupName,
  missing,
  docsEntry,
  onToggleManage,
  onAddMissing,
}: {
  chat: ReturnType<typeof useChat>;
  groupName: string;
  missing: readonly GroupMember[];
  docsEntry: DocsEntry;
  onToggleManage: () => void;
  onAddMissing: (m: GroupMember) => void;
}) {
  return (
    <>
      <AgentBar
        title={groupName}
        agents={chat.agents}
        channels={chat.channels}
        thinkKey={chat.thinking?.key ?? null}
        streaming={chat.streaming}
        running={chat.running}
        openDocs={docsEntry.count}
        onOpenDocs={docsEntry.open}
        onToggleManage={onToggleManage}
        onStop={() => void chat.stop()}
      />
      <MissingMembersBar missing={missing} onAdd={onAddMissing} />
    </>
  );
}

/**
 * 主区消息流（含成员编辑面板与空态）。
 *
 * 空态提示要落在消息区正中，而不是顶部往下垫一段 padding：
 * 外层 `flex-1` + 空态自身 `flex-1 justify-center` 才是真正的垂直居中，
 * 窗口高度变化也不会跑偏。成员编辑面板打开时不居中，提示留在面板下方。
 */
export function MessageArea({
  chat,
  showAgents,
  setShowAgents,
  onRemoveAgent,
  onAddProvider,
  unusedProviders,
  bottomRef,
  t,
}: {
  chat: ReturnType<typeof useChat>;
  showAgents: boolean;
  setShowAgents: (v: boolean) => void;
  onRemoveAgent: (agentKey: string) => Promise<boolean>;
  onAddProvider: (provider: string) => Promise<void>;
  unusedProviders: readonly { provider: string; label: string }[];
  bottomRef: React.RefObject<HTMLDivElement>;
  t: T;
}) {
  const empty = chat.messages.length === 0 && !chat.running;
  const centered = empty && !showAgents;
  const withNav = hasNavigator(chat.messages);
  return (
    /* 滚动条占最右缘，导航浮在它的**左边**（用户 2026-11-25 要求两者换位）。
       做法：外层不再做 flex 两列，滚动区铺满整栏（滚动条自然贴到最右），
       导航用绝对定位压在滚动区内侧 —— 它不在滚动区里，所以不会跟着滚，
       tooltip 往左铺也不会被 `overflow` 裁掉。 */
    <div className="relative flex-1 min-w-0 min-h-0">
      <div className="h-full overflow-auto flex flex-col">
        <div className={`py-4 pl-5 flex-1 flex flex-col ${withNav ? 'pr-7' : 'pr-5'}`}>
          {showAgents && (
            <AgentEditor
              agents={chat.agents}
              channels={chat.channels}
              onSave={chat.saveAgent}
              onRemove={onRemoveAgent}
              onAddProvider={onAddProvider}
              unusedProviders={unusedProviders}
              running={chat.running}
              onClose={() => setShowAgents(false)}
            />
          )}

          {empty && (
            <div
              className={
                centered
                  ? 'flex-1 flex flex-col items-center justify-center text-center'
                  : 'text-center py-12'
              }
            >
              <p className="text-[15px] font-medium text-zh-ink m-0 mb-2">{t('chat.emptyHint')}</p>
              <p className="text-[12px] text-zh-ink-2 m-0">{t('chat.emptyHint2')}</p>
            </div>
          )}

          <MessageStream
            messages={chat.messages}
            streaming={chat.streaming}
            thinking={chat.thinking}
            agents={chat.agents}
          />
          <div ref={bottomRef} />
        </div>
      </div>

      {/* 贴在滚动区内侧：`right-2`（8px）让开 6px 宽的滚动条，两者不叠在一起 */}
      {withNav && (
        <div className="absolute inset-y-0 right-2 z-10">
          <MessageNavigator messages={chat.messages} />
        </div>
      )}
    </div>
  );
}

/** 主区顶部的错误条：会话或群操作失败时贴在这里（不弹窗，不打断正在输入的字） */
function ChatErrorBanner({ text }: { text: string }) {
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
function WriteLedgerBanner({
  ledger,
  onUndo,
  t,
}: {
  ledger: WriteLedgerState;
  onUndo: () => void;
  t: T;
}) {
  const unavailable = ledger.unavailableReason !== null;
  const shown = ledger.files.slice(0, 3).map((f) => f.path);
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

/** 输入区底部的范围提示：档位 → 一句警示（只讨论档为空串，整行不占位） */
function composerDisclaimer(permission: ChatPermission | undefined, t: T): string {
  return pickChatDisclaimer(permission, {
    discuss: '',
    docs: t('chat.disclaimerDocs'),
    code: t('chat.disclaimerCode'),
    all: t('chat.disclaimerAll'),
  });
}

/** 主区完整内容（群名 + 成员条 + 消息 + 输入区） */
export interface TopicPaneProps {
  chat: ReturnType<typeof useChat>;
  groups: ReturnType<typeof useChatGroups>;
  /** 当前群名 —— 一个群就是一个会话，它就是这段会话的标题 */
  groupName: string;
  /** 群公告；空串 = 没写（整块不渲染） */
  announcement: string;
  missing: readonly GroupMember[];
  docsEntry: DocsEntry;
  draft: string;
  mention: string[];
  showAgents: boolean;
  bottomRef: React.RefObject<HTMLDivElement>;
  setDraft: (v: string) => void;
  setMention: (v: string[]) => void;
  setShowAgents: (v: boolean) => void;
  onRemoveAgent: (agentKey: string) => Promise<boolean>;
  onAddProvider: (provider: string) => Promise<void>;
  unusedProviders: readonly { provider: string; label: string }[];
  send: () => void;
  t: T;
}

export function TopicPane(p: TopicPaneProps) {
  const { chat, groups, showAgents, setShowAgents, draft, mention, send, t } = p;
  const error = chat.error ?? groups.error;
  return (
    <>
      <TopicHeader
        chat={chat}
        groupName={p.groupName}
        missing={p.missing}
        docsEntry={p.docsEntry}
        onToggleManage={() => setShowAgents(!showAgents)}
        onAddMissing={(m) => void chat.saveAgent(memberToAgent(m))}
      />
      <GroupAnnouncement text={p.announcement} />
      {/* 账本横幅在错误条之上：它比「某家报错」更需要被看见 —— 撤销窗口只有这一轮 */}
      {chat.writeLedger && (
        <WriteLedgerBanner
          ledger={chat.writeLedger}
          onUndo={() => void chat.undoRound(chat.writeLedger!.roundId)}
          t={t}
        />
      )}
      {error && <ChatErrorBanner text={error} />}
      <MessageArea
        chat={chat}
        showAgents={showAgents}
        setShowAgents={setShowAgents}
        onRemoveAgent={p.onRemoveAgent}
        onAddProvider={p.onAddProvider}
        unusedProviders={p.unusedProviders}
        bottomRef={p.bottomRef}
        t={t}
      />
      <ChatComposer
        agents={chat.agents}
        draft={draft}
        mention={mention}
        running={chat.running}
        disabled={!chat.activeId}
        serial={chat.serial}
        permission={chat.permission}
        disclaimer={composerDisclaimer(chat.permission, t)}
        onDraft={p.setDraft}
        onMention={p.setMention}
        onToggleSerial={() => chat.setSerial((v) => !v)}
        onPermission={(p2) => chat.setPermission(p2)}
        onSend={send}
      />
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
