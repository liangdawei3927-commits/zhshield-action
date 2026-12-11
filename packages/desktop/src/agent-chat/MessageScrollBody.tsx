/**
 * 消息区的滚动主体（空态提示 + 工具面板 + 消息流 + 底部锚点）。
 *
 * 从 `chat-page-views.tsx` 抽成独立文件，只为给那个文件减行 —— 它原本把
 * 「面板 / 公告浮层 / 滚动区 / 导航」四种结构塞在一起，越过 400 行门禁。
 * 这里只管「滚动区里画什么」，与面板、公告浮层无关。
 *
 * 执行 / 流水线的「执行工作台」也画在这里、跟在最后一条消息之后（2026-12-02
 * 用户要求）：它讲的是这一轮在干什么，接在发言后读着才顺；钉在顶部会和正文割裂。
 */
import type { RefObject } from 'react';
import type { useChat } from './chat-logic';
import type { ChatMessage } from './chat-core';
import type { useT } from '../i18n';
import { MessageStream } from './MessageStream';
import { ExecuteWorkbench, TodoPanel, ToolTrace } from './ExecWorkbench';
import { useRoundLayout } from './use-round-layout';

type T = ReturnType<typeof useT>;

/**
 * 消息区空态提示。
 *
 * 要落在消息区正中，而不是顶部往下垫一段 padding：用户看到的第一屏
 * 应该就是「这里能干什么」，而不是一片空白加一句贴顶的话。
 * 成员编辑面板打开时不居中，提示留在面板下方（面板才是此刻的主角）。
 *
 * 参谋单聊（`solo`）走另一句：这里是个人参谋的一对一对话，不该出现
 * 「用 @ 指定由哪些 Agent 回答」这种面向群聊的引导。
 */function MessageEmptyHint({ centered, t, solo }: { centered: boolean; t: T; solo: boolean }) {
  return (
    <div
      className={
        centered
          ? 'flex-1 flex flex-col items-center justify-center text-center'
          : 'text-center py-12'
      }
    >
      {solo ? (
        /* 两行、分两级（2026-12-04 用户要求「按两行展示，不要挤在一行」）：
           结构照搬下面群聊空态的「主句 + 副句」，同一个位置两种空态长得一致。
           两行拆成两个 key 而不是在文案里塞 \n —— 换行交给布局，翻译侧不用管
           断行，窄屏也不会因为写死换行位置而多折一行。 */
        <>
          <p className="text-[15px] font-medium text-zh-ink m-0 max-w-[420px] leading-relaxed">
            {t('chat.staffEmptyHint')}
          </p>
          <p className="text-[12px] text-zh-ink-2 m-0 mt-2 max-w-[420px] leading-relaxed">
            {t('chat.staffEmptyHint2')}
          </p>
        </>
      ) : (
        <>
          <p className="text-[15px] font-medium text-zh-ink m-0 mb-2">{t('chat.emptyHint')}</p>
          <p className="text-[12px] text-zh-ink-2 m-0">{t('chat.emptyHint2')}</p>
        </>
      )}
    </div>
  );
}

/**
 * 历史轮次卡（`RoundCardList`）曾挂在这里 —— 2026-12-06 用户要求撤掉：
 * 「第几轮次数，不要在聊天记录下面记录，要在顶部导航栏的群管理后面显示
 * 一个当前为第几轮的标签」。数字改挂栏头 `AgentBar` 的轮次标签；
 * 卡片的逐轮明细随之不再有界面入口。
 *
 * 数据层（`useRoundCards` / `listRoundCards`）保留：切会话 / 重启后
 * `roundInfo` 会被清空，栏头标签的数字要靠库里最新一轮兜底。
 */

/**
 * 讨论档顶部的「待办 + 工具调用」两块。
 *
 * 只给讨论档：流水线的信息由下方工作台承载，这里再画一遍
 * 就是同一批调用出现两次（2026-11-28 截图中确认）。
 */
function DiscussionTrace({ chat }: { chat: ReturnType<typeof useChat> }) {
  if (chat.mode === 'pipeline') return null;
  return (
    <>
      <TodoPanel todos={chat.todos} running={chat.running} />
      <ToolTrace progress={chat.toolProgress} running={chat.running} />
    </>
  );
}

/**
 * 流水线的实时工作台槽位。
 *
 * 跟在最后一条消息下面，而不是钉在顶部：它描述的是「这一轮在干什么」，
 * 读起来本就该接在发言之后；置顶时它顶着聊天记录、和正文割裂
 * （用户 2026-12-02 的反馈）。参谋单聊一律不渲染：模式是应用级偏好，
 * 用户上次在项目群选了流水线时切回参谋仍会读到 `mode === 'pipeline'`，
 * 而主进程已把它回落成无模式 —— 留着会让参谋窗口凭空挂一块工作台。
 */
function WorkbenchSlot({ chat, solo }: { chat: ReturnType<typeof useChat>; solo: boolean }) {
  if (solo || chat.mode !== 'pipeline') return null;
  return (
    <div className="mt-3.5">
      <ExecuteWorkbench
        progress={chat.toolProgress}
        todos={chat.todos}
        running={chat.running}
        roundLabel={
          chat.roundInfo
            ? `第 ${chat.roundInfo.round} 步${chat.running ? '' : ' · 已结束'}`
            : undefined
        }
      />
    </div>
  );
}

export function MessageScrollBody({
  chat,
  empty,
  centered,
  withNav,
  t,
  solo = false,
  onEditMessage,
  onRetractMessage,
  actionsDisabledReason,
  scrollRef,
}: {
  chat: ReturnType<typeof useChat>;
  empty: boolean;
  centered: boolean;
  withNav: boolean;
  t: T;
  /** 参谋单聊：空态换成个人参谋的引导语 */
  solo?: boolean;
  onEditMessage?: (m: ChatMessage) => void;
  onRetractMessage?: (m: ChatMessage) => void;
  /** 这些按钮当前不可用的原因；有值时变灰并把它挂成悬停说明 */
  actionsDisabledReason?: string;
  scrollRef: RefObject<HTMLDivElement>;
}) {
  // 按轮排版的状态在 hook 里算：拉卡片 / 切轮次 / 造页脚 / 跳转，
  // 组件这边只负责把结果接到消息流和工作台上。
  const { roundOfMessage, renderFooter } = useRoundLayout({
    sessionId: solo ? null : chat.activeId,
    running: chat.running,
    messages: chat.messages,
    activeRound: chat.roundInfo?.round ?? null,
  });

  return (
    /* 只允许竖向滚动（2026-12-07 用户报障）：`overflow-auto` 时，聊天内容里
       任何一处比列宽更宽的横向溢出（如工具提示行里的长命令）都会让容器底部
       长出一条带薄荷色拇指的横向滚动条 —— 它正好压在输入框上方，看起来像
       一条进度条；且内容变宽时浏览器会自动调 `scrollLeft`，整片聊天区跟着
       拇指左右滑。横条一旦不存在，这两个症状都不会再有。内容侧的量宽源头
       同时收紧（`ToolTrace` 换行、`StepList` 禁横滚），不会因为这里藏了
       溢出而把字裁掉。 */
    <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col">
      <div className={`py-4 pl-5 flex-1 flex flex-col ${withNav ? 'pr-7' : 'pr-5'}`}>
        {empty && <MessageEmptyHint centered={centered} t={t} solo={solo} />}

        <DiscussionTrace chat={chat} />
        <MessageStream
          messages={chat.messages}
          streaming={chat.streaming}
          thinking={chat.thinking}
          agents={chat.agents}
          discussion={chat.discussion}
          onEditMessage={onEditMessage}
          onRetractMessage={onRetractMessage}
          actionsDisabledReason={actionsDisabledReason}
          roundOfMessage={solo ? undefined : roundOfMessage}
          roundFooter={solo ? undefined : renderFooter}
        />
        <WorkbenchSlot chat={chat} solo={solo} />
      </div>
    </div>
  );
}
