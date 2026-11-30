/**
 * 消息区的滚动主体（空态提示 + 工具面板 + 消息流 + 底部锚点）。
 *
 * 从 `chat-page-views.tsx` 抽成独立文件，只为给那个文件减行 —— 它原本把
 * 「面板 / 公告浮层 / 滚动区 / 导航」四种结构塞在一起，越过 400 行门禁。
 * 这里只管「滚动区里画什么」，与面板、公告浮层无关。
 */
import type { RefObject } from 'react';
import type { useChat } from './chat-logic';
import type { ChatMessage } from './chat-core';
import type { useT } from '../i18n';
import { MessageStream } from './MessageStream';
import { TodoPanel, ToolTrace } from './ExecWorkbench';

type T = ReturnType<typeof useT>;

/**
 * 消息区空态提示。
 *
 * 要落在消息区正中，而不是顶部往下垫一段 padding：用户看到的第一屏
 * 应该就是「这里能干什么」，而不是一片空白加一句贴顶的话。
 * 成员编辑面板打开时不居中，提示留在面板下方（面板才是此刻的主角）。
 */
function MessageEmptyHint({ centered, t }: { centered: boolean; t: T }) {
  return (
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
  );
}

export function MessageScrollBody({
  chat,
  empty,
  centered,
  withNav,
  t,
  onEditMessage,
  onRetractMessage,
  bottomRef,
}: {
  chat: ReturnType<typeof useChat>;
  empty: boolean;
  centered: boolean;
  withNav: boolean;
  t: T;
  onEditMessage?: (m: ChatMessage) => void;
  onRetractMessage?: (m: ChatMessage) => void;
  bottomRef: RefObject<HTMLDivElement>;
}) {
  return (
    <div className="flex-1 min-h-0 overflow-auto flex flex-col">
      <div className={`py-4 pl-5 flex-1 flex flex-col ${withNav ? 'pr-7' : 'pr-5'}`}>
        {empty && <MessageEmptyHint centered={centered} t={t} />}

        {/* 只给讨论档：执行档 / 流水线的信息已经在栏头那块工作台里了，
            这里再画一遍就是同一批调用出现两次（2026-11-28 截图中确认） */}
        {chat.mode !== 'execute' && chat.mode !== 'pipeline' && (
          <>
            <TodoPanel todos={chat.todos} running={chat.running} />
            <ToolTrace progress={chat.toolProgress} running={chat.running} />
          </>
        )}
        <MessageStream
          messages={chat.messages}
          streaming={chat.streaming}
          thinking={chat.thinking}
          agents={chat.agents}
          onEditMessage={onEditMessage}
          onRetractMessage={onRetractMessage}
        />
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
