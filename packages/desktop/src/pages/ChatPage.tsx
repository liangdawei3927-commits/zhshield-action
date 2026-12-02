/**
 * 多 Agent 群聊页面（ChatPage.tsx）
 *
 * ## 布局：左侧两层 + 主区 + 右侧文档目录
 *
 *   一级 · Agent 栏      Claude / Codex / Gemini / OpenCode / Cursor ——「有哪些 AI 可选」
 *   二级 · 群聊栏       群聊组列表 ——「哪些 AI 在一个群」
 *   主区 · 对话流       当前群的会话消息流 + 底部输入（打开文档时换成正文）
 *   右侧 · 文档目录     当前项目的 Markdown 目录 —— 讨论时随手查设计文档
 *
 * ## 为什么文档正文在中间而不在侧栏
 *
 * 侧栏 280px（与盾侧一致）放不下可读的 Markdown：表格、代码块、长段落全变形。
 * 点一篇文档 → 正文占中间内容区，宽度交给阅读；关掉就回到对话流。
 * 选中状态由页面持有，侧栏与阅读区读同一份，避免「栏里选 A、中间显示 B」。
 *
 * ## 一个群 = 一个会话
 *
 * 用户的话：「每个群组点进去就是一个聊天会话」。
 * 所以这里不再有「组内话题」这层，也没有「+ 新开话题」——
 * 建群即建会话，换话题就是再建一个群。
 *
 * 早先的实现是群下面再分多个话题（成员配一次、任务各一份上下文），
 * 代价是每次开口前要先想「这句该放在哪个话题里」，以及三个入口
 * （建群 / 开话题 / 选话题）才能说到第一句话。现在只剩「建群」一个入口。
 * `chat-page-hooks` 里用一条幂等的对齐（当前会话 ← 当前群）兜住这件事。
 *
 * ## 文件分工
 *
 * | 文件 | 职责 |
 * |---|---|
 * | `ProviderRail.tsx` | 一级侧边栏（点击 = 把该厂商拉进当前群） |
 * | `GroupSidebar.tsx` | 二级侧边栏（群列表） |
 * | `chat-page-core.ts` | 页面的状态与行为（六个 useState、三组 hook、建群/删群） |
 * | `chat-page-center.tsx` | 中区装配（正文 / 对话 / 空态）+ 两个页面级弹窗 |
 * | `chat-page-views.tsx` | 消息区长什么样（气泡 / 输入框 / 公告横幅 / 删群确认） |
 * | `chat-page-hooks.ts` | 页面副作用（滚到底 / 首次建群 / 会话对齐）+ 加成员 |
 * | `docs/DocsSidebar.tsx` | 右侧文档目录（只列表，可收起） |
 * | `docs/DocReader.tsx` | 中间阅读区（正文 + 返回对话） |
 * | `docs/docs-logic.ts` | 目录 / 选中 / 正文的状态机（侧栏与阅读区共用） |
 * | 本文件 | 只做装配：四块拼起来，不进任何业务判断 |
 *
 * ## 沿用「讨论产出不是结论」的设计纪律
 *
 * 不自动改任何文件、失败要说清原因、人类裁决。
 */
import type { ChatPageVm } from '../agent-chat/chat-page-core';
import { useChatPageCore } from '../agent-chat/chat-page-core';
import { ChatCenter, ChatPageDialogs } from '../agent-chat/chat-page-center';
import { GroupSidebar } from '../agent-chat/GroupSidebar';
import { ProviderRail } from '../agent-chat/ProviderRail';
import { ProviderOrderProvider } from '../agent-chat/provider-order-context';
import { DocsSidebar } from '../docs/DocsSidebar';

interface ChatPageProps {
  projectPath: string;
  /** 右侧文档目录是否展开 —— 开关在品牌栏右上角（左侧两栏常驻，没有对应开关）；缺省收起 */
  docsOpen?: boolean;
}

/**
 * 左侧两层（厂商栏 + 群聊栏）。
 *
 * 抽出来让 ChatPage 只留四行装配；它和右栏、中区一样读同一个 vm，
 * 不再各自抄一遍 props。
 */
function LeftPanes({ vm }: { vm: ChatPageVm }) {
  return (
    <>
      <ProviderRail
        providersInGroup={vm.groups.members.map((m) => m.provider)}
        channels={vm.chat.channels}
        // 参谋单聊与「还没选群」是两种不同的不可加入：前者是**不允许**，
        // 后者是**没地方放**。给同一颗布尔没问题，但提示语必须说对，
        // 否则用户在参谋窗口里会去点、点不动、又读不到真实原因
        disabled={vm.groups.activeGroupId === null || vm.solo}
        disabledHint={vm.solo ? '参谋是一对一对话，不能拉别的 Agent 进来' : undefined}
        onAddProvider={(p) => void vm.addProvider(p)}
      />

      <GroupSidebar
        groups={vm.groups.groups}
        staff={vm.groups.staff}
        activeGroupId={vm.groups.activeGroupId}
        loading={vm.groups.loading}
        onSelectGroup={(id) => vm.groups.selectGroup(id)}
        onCreateGroup={vm.openEditor}
        onRemoveGroup={(g) => vm.setPendingRemoveGroup(g)}
      />
    </>
  );
}

export function ChatPage({ projectPath, docsOpen = false }: ChatPageProps): JSX.Element {
  const vm = useChatPageCore(projectPath);

  return (
    // 顺序是应用级偏好：侧边栏拖动、建群弹窗排列都读这一份，切群/重启不丢
    <ProviderOrderProvider>
      <div className="flex h-full w-full min-h-0">
        {/* 左两栏常驻：厂商栏与群聊栏同属「选哪个 AI / 哪个群」，是这一侧的主线，
            收起后正文会变成一片不知道在跟谁说话的空白（2026-11-25 去掉折叠开关） */}
        <LeftPanes vm={vm} />

        <ChatCenter vm={vm} />

        {/* 右侧文档目录：只列表；点一篇 → 正文进中间的阅读区。
            展开与否由品牌栏右上角的按钮控制（整栏收起，不留窄条）。
            默认收起（2026-11-26）：进页面先看对话，文档是点开才有的旁路 */}
        <DocsSidebar docs={vm.docs} onOpenFile={vm.openDoc} open={docsOpen} />

        {/* 弹窗挂在页面根节点：侧边栏有 overflow，会裁掉 fixed 的后代 */}
        <ChatPageDialogs vm={vm} />
      </div>
    </ProviderOrderProvider>
  );
}
