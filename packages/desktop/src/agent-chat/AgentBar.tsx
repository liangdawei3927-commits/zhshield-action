/**
 * 主区栏头：群名 + 成员状态 + 轮次徽标 + 管理入口 + 去文档。
 *
 * 从 `ChatViews.tsx` 拆出（那个文件 550 行，被门禁判为 oversized-file）。
 * 拆分边界是**栏头整块**：它只读群与成员状态、只往外抛两个回调，
 * 与输入框没有任何共享状态 —— 与当初把成员条从 ChatPage 拆出来是同一条理由。
 */
import type { ChatAgent } from './chat-core';
import type { ChannelProbeInfo, RoundInfo } from './chat-contract';
import { channelAvailability, channelAvailabilityNote } from './channel-availability';
import type { StreamingMap } from './chat-logic';
import { ProviderBadge } from './ProviderLogo';
import { GlyphFrame } from './composer-glyphs';
import { PANEL_GUTTER, PANEL_HEADER_WRAP, VIEW_SLOT } from './panel-header';
import { BRAND_PILL_TONE } from './pill-tone';
import { chatModeLabel } from './chat-session-mode';
import { ViewToggle } from '../components/ui/ViewToggle';
import { GroupAnnouncementToggle } from './GroupAnnouncementButton';

/** 成员列表：按厂商着色，标注可用性 */
function AgentChips({
  agents,
  channels,
  thinkKey,
  streaming,
}: {
  agents: readonly ChatAgent[];
  channels: readonly ChannelProbeInfo[];
  thinkKey: string | null;
  streaming: StreamingMap;
}) {
  return (
    <>
      {agents.map((a) => {
        const busy = streaming[a.key] !== undefined || thinkKey === a.key;
        const availability = channelAvailability(channels, a.provider);
        // 「未装」是结论，「未探准」只是没测出来：两者都说成「未装」会让人去重装
        // 一个本来装好的 CLI（实测 gemini / workbuddy 的 --version 要 30–50 秒）。
        const warning = channelAvailabilityNote(availability);
        // 徽标与名称要在同一条中线：包裹层必须是 inline-flex（普通 inline span
        // 在 flex 行里按基线对齐 ⇒ LOGO 比文字略高，肉眼就是「不在一个水平线」）。
        // 文字给固定行高 leading-5，视觉中线才和 18px 圆徽标重合。
        return (
          <span key={a.key} className="inline-flex items-center gap-1.5" title={a.duty}>
            <span className={`inline-flex shrink-0 ${busy ? 'animate-pulse' : ''}`}>
              <ProviderBadge provider={a.provider} size={18} />
            </span>
            <span
              className="text-[12px] leading-5"
              style={{ color: warning ? 'rgb(var(--zh-warning-700))' : 'rgb(var(--zh-ink-2))' }}
            >
              {a.name}
            </span>
            {warning !== '' && (
              <span className="text-[12px]" style={{ color: 'rgb(var(--zh-warning-700))' }}>
                {warning}
              </span>
            )}
          </span>
        );
      })}
    </>
  );
}

/**
 * 栏头工具按钮的统一基线。
 *
 * 之前每个按钮各写一套 `text-[12px] px-2 py-0.5 rounded border`，
 * 高度、内边距、hover 反馈都不一致，挤在群名后面像一串灰色标签。
 * 现在统一成 28px 胶囊（rounded-full），颜色只表达「主操作 / 状态 / 危险」。
 * 发言模式在输入区另有 24px 变体（`MODE_*_BTN`），同一行不混高度。
 */
const TOOL_BTN =
  'inline-flex h-7 items-center justify-center gap-1.5 rounded-full border px-3 text-[12px] font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300';
const MANAGE_BTN = `${TOOL_BTN} ${BRAND_PILL_TONE}`;

/**
 * 轮次徽标：第 N/10 轮 + 当前档位 + 阶段。
 *
 * 为什么要显示「阶段」而不只是数字：第 6 轮之后模型按提示词只补新论据，
 * 用户看不出差别会以为它在偷懒重复；「只补新论据 / 收束轮」把规则写在界面上，
 * 就不必再翻需求稿。
 */
const ROUND_BADGE =
  'inline-flex h-6 shrink-0 items-center rounded-full border border-zh-line bg-zh-panel px-2 text-[11px] text-zh-ink-2';

function RoundBadge({ info }: { info: RoundInfo }) {
  // 执行档与流水线都说「步」：它们没有 10 轮封顶，写「第 3/10 轮」会让用户以为快结束了
  const stepping = info.mode === 'execute' || info.mode === 'pipeline';
  const phaseText = stepping
    ? info.phase === 'overdue'
      ? ' · 已超建议步数'
      : ''
    : info.phase === 'closing'
      ? ' · 收束轮'
      : info.phase === 'overdue'
        ? ' · 只补新论据'
        : '';
  return (
    <span
      className={ROUND_BADGE}
      title={
        info.note ??
        (info.mode === 'execute'
          ? '执行档：一直干到它自报完成或你点停止；连续两步没有改动会先停下'
          : info.mode === 'pipeline'
            ? '流水线：执行者干完交接给审查者验收；结束于验收通过、步数用尽，或你点停止'
            : '自动续跑中：到第 10 轮、连续两轮无新增，或你点停止才结束')
      }
      data-testid="round-badge"
    >
      {stepping ? `第 ${info.round} 步` : `第 ${info.round}/${info.cap} 轮`}
      {' · '}
      {chatModeLabel(info.mode)}
      {phaseText}
    </span>
  );
}

/**
 * 13px 线性图标：不引图标库，随 currentColor 变色。
 *
 * 只剩「滑块 = 配置」一种。原先的并行箭头 / 折返箭头随「并发 / 串行」开关
 * 一起下线 —— 三种会话模式改用文字胶囊，不再需要调度方式的图标。
 */
function ToolGlyph({ kind }: { kind: 'manage' }) {
  return (
    <GlyphFrame>
      {kind === 'manage' && (
        <>
          <path d="M2 4.5h12M2 8h12M2 11.5h12" />
          <circle cx="5.5" cy="4.5" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="10.5" cy="8" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="6.5" cy="11.5" r="1.6" fill="currentColor" stroke="none" />
        </>
      )}
    </GlyphFrame>
  );
}

/**
 * 群成员条：群名 + 成员状态 + 成员管理入口。
 * 运行态的「停止」不再放这里 —— 输入框右下角那颗红色方块暂停键是唯一入口，
 * 两处并存会让用户以为是两件不同的事（用户 2026-11-28 要求删掉栏头文字按钮）。
 */
export function AgentBar({
  title,
  announcement = '',
  announcementOpen = false,
  onToggleAnnouncement,
  agents,
  channels,
  thinkKey,
  streaming,
  running,
  roundInfo,
  openDocs = 0,
  onOpenDocs,
  onToggleManage,
}: {
  /** 当前群名 —— 一个群就是一个会话，这里就是这段会话的标题 */
  title: string;
  /** 群公告；空串 = 没写（栏头不摆图标）。收成图标贴在群名后、成员条前 */
  announcement?: string;
  /** 公告卡片是否展开（受控）：只驱动图标高亮与 aria，卡片本体在消息区顶部 */
  announcementOpen?: boolean;
  /** 点小喇叭开合公告卡片 */
  onToggleAnnouncement?: () => void;
  agents: readonly ChatAgent[];
  channels: readonly ChannelProbeInfo[];
  thinkKey: string | null;
  streaming: StreamingMap;
  running: boolean;
  /** 轮次指示（第 N/10 轮 + 阶段）；null 时不显示 */
  roundInfo?: RoundInfo | null;
  /** 已打开的文档数：为 0 时不显示「去文档」按钮（点过去只有一片空白） */
  openDocs?: number;
  onOpenDocs?: () => void;
  onToggleManage: () => void;
}) {
  return (
    <div className={`${PANEL_HEADER_WRAP} gap-2 ${PANEL_GUTTER} flex-wrap`}>
      <span className="text-[13px] font-medium text-zh-ink truncate max-w-[220px]" title={title}>
        {title}
      </span>
      {/* 群公告收成一颗小喇叭：贴在群名后、成员条前。点开让卡片浮到消息区顶部，
          不再占聊天高度（卡片本体在 MessageArea 里，状态挂在 TopicPane） */}
      <GroupAnnouncementToggle
        text={announcement}
        open={announcementOpen}
        onToggle={onToggleAnnouncement ?? (() => {})}
      />
      <span className="w-px h-3.5 shrink-0" style={{ background: 'rgb(var(--zh-line))' }} />
      <AgentChips agents={agents} channels={channels} thinkKey={thinkKey} streaming={streaming} />

      {/* 轮次指示：自动续跑时用户没有输入，必须能看出「还在自己跑、跑到第几轮」。
          只在运行中出现；轮次结束后留着会让人以为还在跑。 */}
      {running && roundInfo && (
        <RoundBadge info={roundInfo} />
      )}

      {/* 工具按钮成组：窄窗口换行时一起走，不会散落到成员徽标之间。
          加成员的入口已收进「群管理」面板（用户 2026-11-26 要求删掉栏头裸「+」）。
          「停止」也一并撤掉：输入框右下角的红色方块暂停键是唯一入口。 */}
      <span className="inline-flex items-center gap-2">
        <button type="button" onClick={onToggleManage} title="群管理" className={MANAGE_BTN}>
          <ToolGlyph kind="manage" />
          群管理
        </button>
      </span>

      {/* 去文档：只在确实开着文档时出现，点过去就是那几篇（不是一片空白）。
          位置与阅读区那枚回聊天图标**逐像素相同**：同一条 `VIEW_SLOT`（贴右端）
          + 同一条 `PANEL_GUTTER`（右内边距一致）。它本质上是同一个按钮的两个
          状态，切换时不能左右跳（2026-11-26 用户报「点击切换有点错位」）。
          放进工具组会跟着成员徽标的长短漂移，所以独立成栏头最后一个子元素 */}
      {openDocs > 0 && onOpenDocs && (
        <span data-testid="docs-entry" className={VIEW_SLOT}>
          <ViewToggle to="docs" onToggle={onOpenDocs} />
        </span>
      )}
    </div>
  );
}
