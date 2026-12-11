/**
 * 消息气泡与消息行（一条发言长什么样、轮次页脚怎么接）。
 *
 * 从 `MessageStream.tsx` 拆出来：那个文件原本把「画气泡」和「串消息流」
 * 挤在一起，越过 400 行文件门禁；这里只管渲染，流式与等待态留在
 * `MessageStream.tsx`。
 */
/**
 * 消息流（发言气泡）。
 *
 * 跨厂商群聊里，**「这条是哪家说的」是首要信息**，所以配色按 provider 而不是
 * 按 agent：用户一眼就能看出「Claude 和 Codex 在哪一点上分歧」。
 * 同厂商多开（降级模式）时共用一色，靠名字区分。
 *
 * ## 署名后面那枚角标写的是「模型」，不是厂商标（2026-12-01）
 *
 * 原来那一格重复了厂商名：左边「Claude」、右边又是一枚「claude」角标 ——
 * 因为 Agent 名固定成厂商名之后（见 `AgentFormCard`），两处必然一模一样。
 * 用户原话：「这个多余了，把后面重复的那个名字改成当前 Agent 选择的模型，
 * 这样用户一眼就知道当前用的是哪个模型」。
 *
 * 于是角标换成该成员当前的模型（`displayModelName`，如 Opus / GPT 5.2 Codex）：
 * 厂商由徽标与颜色承载，模型由这一格承载，两件事不再互相复读。
 * 没指定模型时写「默认」，表示这一格由该 CLI 自己决定。
 *
 * 三种状态必须视觉可分：
 * - 正常发言
 * - **正在生成**（流式增量）—— 首个 token 约 20 秒才到，这期间必须让用户看到在动
 * - **失败**（红底 + 原因）—— 空台词 ≠ 没说话
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRestoreTimer, type RestoreTimer } from '../components/ui/restore-timer';
import type { ChatAgent, ChatMessage } from './chat-core';
import type { StreamingMap } from './chat-logic';
import { catalogEntry, providerColor, providerDisplayName } from './provider-catalog';
import { displayModelName } from './model-catalog';
import { modelDisplayName } from './model-vendor';
import { useProviderModels } from './use-provider-models';
import { formatClock } from './message-nav-logic';
import { ProviderBadge } from './ProviderLogo';
import { BubbleAttachments } from './MessageAttachments';
import { ComposerGlyph } from './composer-glyphs';
import type { DiscussionState } from './discussion-contract';
import { claimBadgeFor, type ClaimBadgeView } from './discussion-badge';
import { isEchoMessage } from './discussion-detect';
import { ClaimBadge, EchoBadge } from './ClaimBadge';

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

/**
 * 气泡左侧锚点：用户消息不画（整行 row-reverse 时它会落在时间尾巴上）。
 *
 * `agentKey` 只用于识别参谋：它的 provider 是 DeepSeek，但身份不是 DeepSeek，
 * 徽标要画参谋自己的图形（见 `ProviderBadge` 的说明）。
 */
function BubbleAnchor({
  isUser,
  provider,
  agentKey,
  color,
}: {
  isUser: boolean;
  provider?: string;
  agentKey?: string | null;
  color: string;
}) {
  if (isUser) return null;
  return provider ? (
    /**
     * 徽标必须和署名行**中线重合**，这里三个属性缺一不可：
     *
     * 1. `self-start` —— 气泡行是 `flex`，锚点作为 flex item 默认被拉伸到整条
     *    气泡的高度（实测 244px）。被拉高后里面的徽标按行内基线沉到顶部之下，
     *    这就是「LOGO 和 codex 不在一行」的根因：实测徽标比署名低 8.75px。
     * 2. `h-[19.5px]` —— 和署名文字的 `text-[13px]`（行高 19.5px）等高的行盒，
     *    徽标居中后中线才和那一行的中线对齐。写死 19.5 是因为署名行高正是它，
     *    两边不同步就会重新错开。
     * 3. `inline-flex items-center` —— 让徽标在行盒里按中线居中，而不是按基线。
     *
     * 改完在真实聊天记录上实测 delta = 0.00px（改前 8.75px）。`mt-*` 全部去掉：
     * 一旦保留任何 margin-top，居中的基准就变成「行盒顶部 + margin」，又会偏。
     */
    <span className="shrink-0 self-start inline-flex h-[19.5px] items-center">
      <ProviderBadge provider={provider} size={16} agentKey={agentKey} />
    </span>
  ) : (
    /* 无 provider 时的色点同样要贴住第一行：self-start + 行盒内居中，口径与徽标一致 */
    <span className="shrink-0 self-start inline-flex h-[19.5px] items-center">
      <span className="w-2 h-2 rounded-full" style={{ background: color }} />
    </span>
  );
}

/**
 * 该成员当前模型在角标里写什么。
 *
 * 2026-12-08 用户要求：不要再出现「默认」两个字 —— 用户看不到实际在用哪个
 * 模型，而且「自动＝跟随最新最强」这件事必须看得见。空值（自动档）直接解析成
 * 具体模型名（与菜单/发言时用的是同一份 `displayModelName` 口径，三处永远一致）。
 *
 * 本机读到、但不在清单里的档位（`claude-opus-5-5-low` 这类）走
 * `modelDisplayName` 现算：角标与菜单必须同一个写法，否则用户会以为
 * 「群里用的」和「菜单里选的」是两个模型。
 */
function badgeLabel(agent: ChatAgent, discovered: readonly string[]): string {
  const value = (agent.model ?? '').trim();
  // 自动档：解析结果就是「现在真会用到的模型」，直接回显
  if (value === '') return displayModelName(agent.provider, '', discovered);
  const known = displayModelName(agent.provider, value);
  if (known !== value) return known;
  return modelDisplayName(value, providerDisplayName(agent.provider));
}

/**
 * 模型角标：组件的意义是能在渲染期读一次本机模型清单
 * （`useProviderModels` 是 hook，`BubbleMeta` 里不能直接调）。
 * 清单有模块级缓存，几十条气泡重复挂载走的是同一次 IPC。
 */
function ModelBadge({ agent, color }: { agent: ChatAgent; color: string }) {
  const discovered = useProviderModels(agent.provider);
  const label = badgeLabel(agent, discovered);
  const auto = (agent.model ?? '').trim() === '';
  return (
    <span
      className="text-[12px] px-1.5 rounded"
      style={{ background: `${color}1a`, color }}
      title={auto ? `自动档：当前解析为 ${label}` : `当前模型：${label}`}
      /* 角标内容随成员换模型而变，给测试与排查留一个钩子 */
      data-model-badge={agent.model ?? ''}
    >
      {label}
    </span>
  );
}

/** 气泡顶部一行：署名 + 当前模型角标 + 时间 + 生成中/失败状态 */
function BubbleMeta({
  message,
  color,
  streaming,
  agent,
  isUser,
}: {
  message: ChatMessage;
  color: string;
  streaming?: boolean;
  agent?: ChatAgent;
  isUser: boolean;
}) {
  const modelBadge = !isUser && agent ? <ModelBadge agent={agent} color={color} /> : null;
  return (
    <div className={`flex items-center gap-1.5 mb-1 ${isUser ? 'justify-end' : ''}`}>
      <span className="text-[13px] font-medium text-zh-ink">
        {/* 自己说的话署「我」，不署「你」：读到「你」会以为在指对面 */}
        {isUser ? '我' : message.name}
      </span>
      {modelBadge}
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

/**
 * 用户气泡下方的一排动作按钮：复制 / 重新编辑发送 / 撤回（2026-06-16 用户要求）。
 *
 * ## 为什么要分开「复制」与「重新编辑」
 *
 * 复制是**取走一份**，原文还在；重新编辑是**把这条收回**，原文不再占位。
 * 用户把两件事描述成两颗按钮，说明他要的是两种不同的动作，不能让一颗按钮两头讨好。
 *
 * ## 为什么「撤回」单独一颗、且不复用「重新编辑」
 *
 * 撤回只是删掉；重新编辑除了删掉还要把正文带回输入框。共用一棵实现会让
 * 「只想收回、不想再改」的人被强行推进编辑态 —— 他其实只想把这句话抹掉。
 *
 * 三颗按钮都只在**用户自己发的、已落库的发言**上出现（见 `Bubble` 的判据）：
 * AI 发言本身不挂按钮 —— 撤回的粒度是**你发起的那一轮**，不是某一条回复。
 *
 * 2026-12-02 之前撤回只删用户这一行，Agent 的回复留着，屏上会剩下几条 AI
 * 在回答没人问过的问题。现在删整轮，按钮文案也一并说清它会带走什么。
 * 流式中的临时气泡还没有 id 可删，仍然不显示。
 */
function UserMessageActions({
  message,
  onEdit,
  onRetract,
  disabledReason,
}: {
  message: ChatMessage;
  onEdit?: (m: ChatMessage) => void;
  onRetract?: (m: ChatMessage) => void;
  /** 有值时整个按钮排变灰，悬停说明原因（如「等这一轮说完」） */
  disabledReason?: string;
}) {
  const [copied, setCopied] = useState(false);
  /**
   * 「已复制」1.5 秒后自己消失。
   *
   * 定时器的生命周期交给 `createRestoreTimer`：卸载要清（否则切会话后会对
   * 已卸载组件写 state）、连点要去重（否则第一个定时器会提前抹掉第二次提示）。
   * 消息列表里有几十条，每条都持有一个定时器，这两条都不是理论问题。
   */
  const restoreRef = useRef<RestoreTimer | null>(null);
  if (restoreRef.current === null) {
    restoreRef.current = createRestoreTimer(() => setCopied(false), 1500);
  }
  useEffect(() => () => restoreRef.current?.dispose(), []);

  /** 复制正文到系统剪贴板；Electron 渲染层有 `navigator.clipboard`，无则静默降级 */
  const copy = (): void => {
    const done = (): void => {
      setCopied(true);
      restoreRef.current?.schedule();
    };
    const clip = navigator.clipboard;
    if (clip?.writeText) void clip.writeText(message.content).then(done, done);
  };

  return (
    <div className="mt-1 flex items-center justify-end gap-0.5">
      <MessageActionButton
        label={copied ? '已复制' : '复制这条发言'}
        onClick={copy}
        active={copied}
        disabledReason={disabledReason}
      >
        <ComposerGlyph kind={copied ? 'check' : 'copy'} />
      </MessageActionButton>
      {onEdit && (
        <MessageActionButton
          label="重新编辑并发送"
          onClick={() => onEdit(message)}
          disabledReason={disabledReason}
        >
          <ComposerGlyph kind="pencil" />
        </MessageActionButton>
      )}
      {onRetract && (
        // 标签直接说「删除」而不是「撤回」：用户找的就是删除。
        // 括号里交代它会带走什么 —— 点下去之前就该知道本轮 AI 的回复也没了
        <MessageActionButton
          label="删除这一轮聊天记录（连同本轮 AI 的回复）"
          onClick={() => onRetract(message)}
          danger
          disabledReason={disabledReason}
        >
          <ComposerGlyph kind="trash" />
        </MessageActionButton>
      )}
    </div>
  );
}

/**
 * 单颗动作按钮（纯图标）。
 *
 * ## 交付过程里踩过的三条
 *
 * 2026-12-02 第一版只有图标、无边框、默认次级色，悬停才浮出墨色 —— 用户
 * 找不到：「在那删除呀？没找到啊？」。一个动作找不着，等于这个功能不存在。
 *
 * 第二版补了文字标签，用户随即要求「去掉文字，只要图标」。文字可以去掉，
 * 但**可见性不能跟着去掉** —— 所以按钮保留了边框与底色：
 *
 * - 默认：浅底 + 淡边框 + 次级墨色，静止状态下就是一颗看得见的按钮；
 * - 悬停：底色加深、图标转墨色，给出可点的反馈；
 * - 删除那颗走警示色，和复制不是同一量级，悬停变红也降低误触。
 *
 * 也就是说：靠**形状与边框**区别于正文，而不是靠文字。13px 图标装在
 * 24px 的浅色方块里，既能被认出来，也不会像一段文字那样抢正文的视觉权重；
 * 24px 同时也是这个尺寸下还算好点的最小点击区。
 */
function MessageActionButton({
  label,
  onClick,
  active,
  danger,
  disabledReason,
  children,
}: {
  label: string;
  onClick: () => void;
  /** 复制成功瞬间转成品牌色 + 对勾，给一次「已经进剪贴板」的确定反馈 */
  active?: boolean;
  /** 会删掉内容的动作（删除）：图标与悬停底色都走警示色，避免误触 */
  danger?: boolean;
  /** 不可用原因：有值时变灰、不可点，并把这句话挂成悬停说明 */
  disabledReason?: string;
  children: ReactNode;
}) {
  const disabled = Boolean(disabledReason);
  const tone = disabled
    ? 'text-zh-muted/50 border-zh-line/60 bg-transparent cursor-not-allowed'
    : active
      ? 'text-brand-700 border-brand-300 bg-brand-50'
      : danger
        ? 'text-zh-ink-2 border-zh-line bg-zh-panel hover:text-red-600 hover:border-red-300 hover:bg-red-50'
        : 'text-zh-ink-2 border-zh-line bg-zh-panel hover:text-zh-ink hover:border-zh-ink-2';
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      // 灰掉时 title 换成原因：用户最想知道的是「为什么点不了」
      title={disabledReason ?? label}
      aria-label={label}
      className={`inline-flex h-6 w-6 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 ${tone}`}
    >
      {children}
    </button>
  );
}

function Bubble({
  message,
  color,
  streaming,
  agent,
  claim,
  echo,
  onEditMessage,
  onRetractMessage,
  actionsDisabledReason,
}: {
  message: ChatMessage;
  color: string;
  streaming?: boolean;
  /** 该消息的参与者快照：徽标取它的厂商，角标取它当前的模型 */
  agent?: ChatAgent;
  /** 主张徽标（M1）：仅讨论中的主张气泡有，普通发言为 undefined */
  claim?: ClaimBadgeView | null;
  /** 是否「疑似附和」（M1）：由正文机器块判定，仅讨论气泡可能为真 */
  echo?: boolean;
  /** 「重新编辑发送」：把这条发言收回并带回输入框（页面层接线） */
  onEditMessage?: (m: ChatMessage) => void;
  /** 「删除」：删掉这条发言及本轮回复（页面层接线） */
  onRetractMessage?: (m: ChatMessage) => void;
  /** 有值时这几颗按钮变灰，并把这句话作为悬停说明 */
  actionsDisabledReason?: string;
}) {
  const isUser = message.kind === 'user';
  // `id` 是右侧发言导航的落点；`scroll-mt-4` 让跳过去的气泡不贴着栏头
  return (
    <div
      id={`msg-${message.id}`}
      className={`flex gap-2 scroll-mt-4 ${isUser ? 'flex-row-reverse' : ''}`}
    >
      <BubbleAnchor
        isUser={isUser}
        provider={agent?.provider}
        agentKey={agent?.key}
        color={color}
      />
      <div className={`min-w-0 max-w-[85%] ${isUser ? 'text-right' : ''}`}>
        <BubbleMeta
          message={message}
          color={color}
          streaming={streaming}
          agent={agent}
          isUser={isUser}
        />
        {!isUser && (claim || echo) ? (
          <div className="mb-1 flex items-center gap-1">
            {claim ? <ClaimBadge view={claim} /> : null}
            {echo ? <EchoBadge /> : null}
          </div>
        ) : null}
        <BubbleBody message={message} isUser={isUser} streaming={streaming} />
        {/* 附件在正文之下：用户先读到那句话，再决定要不要点开材料 */}
        <div className={isUser ? 'flex flex-col items-end' : ''}>
          <BubbleAttachments items={message.attachments} />
        </div>
        {/* 只有自己发的、且已落库的发言才带这三颗动作（AI 发言与流式中不显示） */}
        {isUser && !streaming && (
          <UserMessageActions
            message={message}
            onEdit={onEditMessage}
            onRetract={onRetractMessage}
            disabledReason={actionsDisabledReason}
          />
        )}
      </div>
    </div>
  );
}

/**
 * 消息行（含每轮末尾的任务卡）。
 *
 * 抽成独立组件只为把 `MessageStream` 压回门禁内：气泡、讨论徽标与
 * 轮次页脚的拼接本来就不该和流式 / 等待态挤在同一个函数里。
 */
export interface MessageRowProps {
  messages: readonly ChatMessage[];
  agents: readonly ChatAgent[];
  /** 讨论三态（M1）：给主张气泡挂「未校验/待判定」徽标；老调用方不传则不挂 */
  discussion?: DiscussionState;
  /** 「重新编辑发送」：把这条发言收回并带回输入框（页面层接线） */
  onEditMessage?: (m: ChatMessage) => void;
  /** 「删除」：删掉这条发言及本轮回复（页面层接线） */
  onRetractMessage?: (m: ChatMessage) => void;
  /** 有值时这几颗按钮变灰，并把这句话作为悬停说明 */
  actionsDisabledReason?: string;
  /** 这条发言属于第几轮；`null` = 认不出（历史消息）。不传则不分轮 */
  roundOfMessage?: (m: ChatMessage) => number | null;
  /**
   * 某轮最后一条消息之后画什么：目前是这一轮的任务卡。
   *
   * 由消息流负责「插在哪」，调用方只负责「画什么」——轮次边界在
   * `roundOfMessage` 的相邻差值里，放在这里不必再传一整套分段结构。
   */
  roundFooter?: (round: number) => ReactNode;
}

export function MessageRows({
  messages,
  agents,
  discussion,
  onEditMessage,
  onRetractMessage,
  actionsDisabledReason,
  roundOfMessage,
  roundFooter,
}: MessageRowProps) {
  const agentOf = (key: string | null): ChatAgent | undefined =>
    key ? agents.find((x) => x.key === key) : undefined;

  return (
    <>
      {messages.map((m, i) => {
        const round = roundOfMessage ? roundOfMessage(m) : null;
        const nextRound =
          roundOfMessage && i + 1 < messages.length ? roundOfMessage(messages[i + 1]!) : null;
        const footer =
          round !== null && round !== nextRound && roundFooter ? roundFooter(round) : null;
        // Fragment 让任务卡和气泡保持同级，`space-y-3.5` 才会把它算进间距
        return (
          <Fragment key={m.id}>
            <Bubble
              message={m}
              color={agentColor(agents, m.agentKey)}
              agent={agentOf(m.agentKey)}
              claim={claimBadgeFor(m.id, discussion)}
              echo={isEchoMessage(m.content)}
              onEditMessage={onEditMessage}
              onRetractMessage={onRetractMessage}
              actionsDisabledReason={actionsDisabledReason}
            />
            {footer}
          </Fragment>
        );
      })}
    </>
  );
}

/** 流式气泡与「正在思考」等待态：只在消息流尾部出现，抽出来给函数减行 */
export function StreamTail({
  streaming,
  thinking,
  agents,
}: {
  streaming: StreamingMap;
  thinking: { key: string; name: string } | null;
  agents: readonly ChatAgent[];
}) {
  return (
    <>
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
            agent={agent}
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
    </>
  );
}

