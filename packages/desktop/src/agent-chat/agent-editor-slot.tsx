/**
 * 「管理Agent」面板的槽位：铺满消息区（从栏头下方一直到底部、贴着输入框）。
 *
 * 单独成文件的理由只有一条：它要被放在 `chat-page-views.tsx` 的滚动区之前，
 * 而那个文件已经贴着 400 行门禁。把槽位的壳（定位 / 自带滚动 / 补白）搬出来，
 * `MessageArea` 就只说「面板在这儿、滚动区在那儿」这一层结构。
 *
 * 历史：面板原本是滚动流的第一个子元素，于是有聊天记录的群里「滚到底」之后
 * 点「管理Agent」，面板只在视口上方几千像素处挂载 —— 用户看到的就是
 * 「点了没反应」（空群没有历史、本来就停在顶部，所以那里一插就出现，
 * 一直以为功能是好的）。执行档工作台当年踩的是同一个坑。
 *
 * 2026-11-30：用户截图指出面板只展开半个（`max-h-[45%]` 把 6 个成员截成 4 个，
 * 剩下的还要在面板里再滚一次），要求「到底部、到聊天输入框附近」。
 * 改成绝对定位覆盖整个消息区：消息流仍在下面挂载（不清空、不丢滚动位置），
 * 面板自己铺满并自带滚动，`z-20` 压在发言导航（`z-10`）之上。
 * 背景必须不透明（`bg-zh-bg`），否则下面的消息会从缝隙里透出来。
 */
import type { useChat } from './chat-logic';
import { AgentEditor } from './AgentEditor';
import type { GroupProfilePatch } from './GroupProfileEditor';

export function AgentEditorSlot({
  chat,
  groupName,
  announcement,
  onUpdateGroup,
  onRemoveAgent,
  onAddProvider,
  unusedProviders,
  onClose,
}: {
  chat: ReturnType<typeof useChat>;
  /** 当前群名 / 群公告：面板顶部「群资料」的回显 */
  groupName: string;
  announcement: string;
  /** 保存群名 / 群公告 */
  onUpdateGroup: (patch: GroupProfilePatch) => Promise<boolean>;
  onRemoveAgent: (agentKey: string) => Promise<boolean>;
  onAddProvider: (provider: string) => Promise<void>;
  unusedProviders: readonly { provider: string; label: string }[];
  onClose: () => void;
}) {
  /* `absolute inset-0`：面板自己铺满消息区，高度随窗口走 —— 窗口再矮也不会
     把成员行截掉一半，只是面板内部滚动。`pr-7` 与消息区一致，留出右侧那 16px。 */
  return (
    <div
      data-testid="agent-editor-slot"
      className="absolute inset-0 z-20 overflow-y-auto bg-zh-bg pl-5 pr-7 py-3"
    >
      <AgentEditor
        agents={chat.agents}
        channels={chat.channels}
        onSave={chat.saveAgent}
        onRemove={onRemoveAgent}
        onAddProvider={onAddProvider}
        unusedProviders={unusedProviders}
        running={chat.running}
        groupName={groupName}
        announcement={announcement}
        onUpdateGroup={onUpdateGroup}
        onClose={onClose}
      />
    </div>
  );
}
