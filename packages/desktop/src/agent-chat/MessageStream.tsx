/**
 * 消息流：把消息按轮串起来，并在每轮末尾接任务卡。
 *
 * 气泡与消息行在 `MessageBubble.tsx`；这里只管顺序与流式尾部，
 * 免得两个职责合在一起越过文件行数门禁。
 */
import type { StreamingMap } from './chat-logic';
import { MessageRows, StreamTail, type MessageRowProps } from './MessageBubble';

export interface MessageStreamProps extends MessageRowProps {
  streaming: StreamingMap;
  thinking: { key: string; name: string } | null;
}

export function MessageStream({
  messages,
  streaming,
  thinking,
  agents,
  discussion,
  onEditMessage,
  onRetractMessage,
  actionsDisabledReason,
  roundOfMessage,
  roundFooter,
}: MessageStreamProps) {
  return (
    <div className="space-y-3.5">
      <MessageRows
        messages={messages}
        agents={agents}
        discussion={discussion}
        onEditMessage={onEditMessage}
        onRetractMessage={onRetractMessage}
        actionsDisabledReason={actionsDisabledReason}
        roundOfMessage={roundOfMessage}
        roundFooter={roundFooter}
      />

      <StreamTail streaming={streaming} thinking={thinking} agents={agents} />
    </div>
  );
}
