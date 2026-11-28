/**
 * 消息流（发言气泡）。
 *
 * 跨厂商群聊里，**「这条是哪家说的」是首要信息**，所以配色按 provider 而不是
 * 按 agent：用户一眼就能看出「Claude 和 Codex 在哪一点上分歧」。
 * 同厂商多开（降级模式）时共用一色，靠名字区分。
 *
 * 三种状态必须视觉可分：
 * - 正常发言
 * - **正在生成**（流式增量）—— 首个 token 约 20 秒才到，这期间必须让用户看到在动
 * - **失败**（红底 + 原因）—— 空台词 ≠ 没说话
 */
import type { ChatAgent, ChatMessage } from './chat-core';
import type { StreamingMap } from './chat-logic';
import { catalogEntry, providerColor } from './provider-catalog';
import { formatClock } from './message-nav-logic';
import { ProviderBadge } from './ProviderLogo';
import { BubbleAttachments } from './MessageAttachments';

/**
 * 厂商配色：与一级侧边栏共用 `provider-catalog` 这一真源。
 *
 * 曾经这里单独维护一份 PROVIDER_COLORS（只有三家）。加第四家时侧边栏与
 * 消息流会不同色 —— 用户得重新建立「颜色 ↔ 厂商」的对应关系，
 * 而那个对应关系的唯一用处就是让人不用读字就能扫视。
 *
 * 颜色值在此转成 `rgb()` 字面量：下面多处要拼 `${color}1a` 做半透明底色，
 * 十六进制写法才能这么拼，`rgb()` 函数写法拼不了。
 */
function toRgbLiteral(provider: string): string {
  const hex = providerColor(provider).replace('#', '');
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgb(${r} ${g} ${b})`;
}

/** 同厂商多开时的兜底色 */
const FALLBACK_COLORS = [
  'rgb(139 92 246)',
  'rgb(236 72 153)',
  'rgb(14 165 233)',
  'rgb(107 114 128)',
];

/** 取某参与者的颜色：已知厂商用品牌色，未知厂商按序号轮转 */
export function agentColor(agents: readonly ChatAgent[], key: string | null): string {
  if (!key) return 'rgb(107 114 128)';
  const agent = agents.find((a) => a.key === key);
  if (agent && catalogEntry(agent.provider)) return toRgbLiteral(agent.provider);
  const idx = agents.findIndex((a) => a.key === key);
  return FALLBACK_COLORS[(idx === -1 ? 0 : idx) % FALLBACK_COLORS.length] ?? FALLBACK_COLORS[0]!;
}

/**
 * 时间与右侧导航栏共用 `formatClock`：两处显示同一条消息的时间，
 * 各自实现一次必然出现「气泡上写 21:07、tooltip 里写 21:08」这种对不上的情况。
 */

/** 气泡左侧锚点：用户消息不画（整行 row-reverse 时它会落在时间尾巴上） */
function BubbleAnchor({
  isUser,
  providerLabel,
  color,
}: {
  isUser: boolean;
  providerLabel?: string;
  color: string;
}) {
  if (isUser) return null;
  return providerLabel ? (
    <span className="shrink-0 mt-1.5">
      <ProviderBadge provider={providerLabel} size={16} />
    </span>
  ) : (
    <span className="shrink-0 w-2 h-2 rounded-full mt-2" style={{ background: color }} />
  );
}

/** 气泡顶部一行：署名 + 来源徽标 + 时间 + 生成中/失败状态 */
function BubbleMeta({
  message,
  color,
  streaming,
  providerLabel,
  isUser,
}: {
  message: ChatMessage;
  color: string;
  streaming?: boolean;
  providerLabel?: string;
  isUser: boolean;
}) {
  return (
    <div className={`flex items-center gap-1.5 mb-1 ${isUser ? 'justify-end' : ''}`}>
      <span className="text-[13px] font-medium text-zh-ink">
        {/* 自己说的话署「我」，不署「你」：读到「你」会以为在指对面 */}
        {isUser ? '我' : message.name}
      </span>
      {providerLabel && !isUser && (
        <span
          className="text-[12px] px-1.5 rounded"
          style={{ background: `${color}1a`, color }}
          title={`来自 ${providerLabel}`}
        >
          {providerLabel}
        </span>
      )}
      <span className="text-[12px] text-zh-muted">{formatClock(message.createdAt)}</span>
      {streaming && <span className="text-[12px] text-zh-muted">生成中…</span>}
      {message.failed && (
        <span className="text-[12px]" style={{ color: 'rgb(var(--zh-danger-700))' }}>
          未给出回应
        </span>
      )}
    </div>
  );
}

/** 气泡正文容器：底色 / 描边 / 文字色都随「是否失败」变化 */
function BubbleBody({
  message,
  isUser,
  streaming,
}: {
  message: ChatMessage;
  isUser: boolean;
  streaming?: boolean;
}) {
  return (
    <div
      className="rounded-lg px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words text-left"
      style={{
        background: isUser
          ? 'rgb(var(--zh-bg-secondary))'
          : message.failed
            ? 'rgb(var(--zh-danger-50))'
            : 'rgb(var(--zh-bg-tertiary))',
        border: `1px solid ${message.failed ? 'rgb(var(--zh-danger-300))' : 'rgb(var(--zh-line))'}`,
        /* 发言正文用墨（VI §5.3：正文不得用次级色 —— 次级只给摘要与时间戳） */
        color: message.failed ? 'rgb(var(--zh-danger-700))' : 'rgb(var(--zh-ink))',
      }}
    >
      {message.content}
      {streaming && (
        <span className="inline-block w-1 h-3.5 ml-0.5 align-text-bottom bg-brand animate-pulse" />
      )}
    </div>
  );
}

function Bubble({
  message,
  color,
  streaming,
  providerLabel,
}: {
  message: ChatMessage;
  color: string;
  streaming?: boolean;
  providerLabel?: string;
}) {
  const isUser = message.kind === 'user';
  // `id` 是右侧发言导航的落点；`scroll-mt-4` 让跳过去的气泡不贴着栏头
  return (
    <div
      id={`msg-${message.id}`}
      className={`flex gap-2 scroll-mt-4 ${isUser ? 'flex-row-reverse' : ''}`}
    >
      <BubbleAnchor isUser={isUser} providerLabel={providerLabel} color={color} />
      <div className={`min-w-0 max-w-[85%] ${isUser ? 'text-right' : ''}`}>
        <BubbleMeta
          message={message}
          color={color}
          streaming={streaming}
          providerLabel={providerLabel}
          isUser={isUser}
        />
        <BubbleBody message={message} isUser={isUser} streaming={streaming} />
        {/* 附件在正文之下：用户先读到那句话，再决定要不要点开材料 */}
        <div className={isUser ? 'flex flex-col items-end' : ''}>
          <BubbleAttachments items={message.attachments} />
        </div>
      </div>
    </div>
  );
}

export function MessageStream({
  messages,
  streaming,
  thinking,
  agents,
}: {
  messages: readonly ChatMessage[];
  streaming: StreamingMap;
  thinking: { key: string; name: string } | null;
  agents: readonly ChatAgent[];
}) {
  const labelOf = (key: string): string | undefined => {
    const a = agents.find((x) => x.key === key);
    return a?.provider ? String(a.provider) : undefined;
  };

  return (
    <div className="space-y-3.5">
      {messages.map((m) => (
        <Bubble
          key={m.id}
          message={m}
          color={agentColor(agents, m.agentKey)}
          providerLabel={m.agentKey ? labelOf(m.agentKey) : undefined}
        />
      ))}

      {/* 流式生成中的气泡：内容随增量增长 */}
      {Object.entries(streaming).map(([key, text]) => {
        const agent = agents.find((a) => a.key === key);
        return (
          <Bubble
            key={`stream_${key}`}
            message={{
              id: `stream_${key}`,
              kind: 'agent',
              agentKey: key,
              name: agent?.name ?? key,
              content: text,
              failed: false,
              createdAt: Date.now(),
              // 流式气泡是 AI 正在说的话，附件只属于用户发言
              attachments: [],
            }}
            color={agentColor(agents, key)}
            providerLabel={labelOf(key)}
            streaming
          />
        );
      })}

      {/* 还没出第一个字时的等待态：实测首个 token 约 20 秒 */}
      {thinking && streaming[thinking.key] === undefined && (
        <div className="flex items-center gap-2 px-1 py-1 text-[12px] text-zh-ink-2">
          <span className="inline-block w-2 h-2 rounded-full bg-brand animate-pulse" />
          {thinking.name} 正在思考…
        </div>
      )}
    </div>
  );
}
