/**
 * 「管理Agent」面板的槽位：钉在消息滚动区**之外**的固定位置。
 *
 * 单独成文件的理由只有一条：它要被放在 `chat-page-views.tsx` 的滚动区之前，
 * 而那个文件已经贴着 400 行门禁。把槽位的壳（限高 / 自带滚动 / 补白）搬出来，
 * `MessageArea` 就只说「面板在这儿、滚动区在那儿」这一层结构。
 *
 * 历史：面板原本是滚动流的第一个子元素，于是有聊天记录的群里「滚到底」之后
 * 点「管理Agent」，面板只在视口上方几千像素处挂载 —— 用户看到的就是
 * 「点了没反应」（空群没有历史、本来就停在顶部，所以那里一插就出现，
 * 一直以为功能是好的）。执行档工作台当年踩的是同一个坑。
 */
import type { useChat } from './chat-logic';
import { AgentEditor } from './AgentEditor';

export function AgentEditorSlot({
  chat,
  onRemoveAgent,
  onAddProvider,
  unusedProviders,
  onClose,
}: {
  chat: ReturnType<typeof useChat>;
  onRemoveAgent: (agentKey: string) => Promise<boolean>;
  onAddProvider: (provider: string) => Promise<void>;
  unusedProviders: readonly { provider: string; label: string }[];
  onClose: () => void;
}) {
  /* `max-h` + 自带滚动：群里成员多、窗口又矮时，面板不能把消息区挤没；
     `shrink-0` 让它不参与消息流的高度分配。`pr-7` 与消息区一致，
     给右侧发言导航让出那 16px。 */
  return (
    <div
      data-testid="agent-editor-slot"
      className="shrink-0 pl-5 pr-7 pt-3 max-h-[45%] overflow-y-auto"
    >
      <AgentEditor
        agents={chat.agents}
        channels={chat.channels}
        onSave={chat.saveAgent}
        onRemove={onRemoveAgent}
        onAddProvider={onAddProvider}
        unusedProviders={unusedProviders}
        running={chat.running}
        onClose={onClose}
      />
    </div>
  );
}
