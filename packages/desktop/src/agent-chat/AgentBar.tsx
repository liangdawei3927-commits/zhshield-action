/**
 * 主区栏头：群名 + 成员状态 + 轮次徽标 + 管理入口 + 去文档。
 *
 * 从 `ChatViews.tsx` 拆出（那个文件 550 行，被门禁判为 oversized-file）。
 * 拆分边界是**栏头整块**：它只读群与成员状态、只往外抛两个回调，
 * 与输入框没有任何共享状态 —— 与当初把成员条从 ChatPage 拆出来是同一条理由。
 */
import type { ChatAgent } from './chat-core';
import type { ChannelProbeInfo, RoundInfo } from './chat-contract';
import { channelAvailability, channelAvailabilityNote, channelProbeReason } from './channel-availability';
import { ProviderBadge } from './ProviderLogo';
import { GlyphFrame } from './composer-glyphs';
import { PANEL_GUTTER, PANEL_HEADER_WRAP, VIEW_SLOT } from './panel-header';
import { BRAND_PILL_TONE } from './pill-tone';
import { chatModeLabel } from './chat-session-mode';
import {
  agentStatusLabel,
  agentStatusPulses,
  agentStatusTone,
  type AgentRunStatus,
  type AgentStatusMap,
} from './agent-status';
import { ViewToggle } from '../components/ui/ViewToggle';
import { GroupAnnouncementToggle } from './GroupAnnouncementButton';

/**
 * 徽标包裹层的类。
 *
 * 单独成函数只为让「对齐结构」与「状态样式」分开可读：`inline-flex shrink-0`
 * 是视觉中线对齐的前提（见 file 头与 agent-chip-align 用例），状态只在此之上
 * 叠加色调与动画，绝不能把对齐那两项挤掉。
 */
function badgeWrapperClass(state: AgentRunStatus): string {
  const parts = ['inline-flex', 'shrink-0', 'rounded-full', agentStatusTone(state)];
  // stalled 不闪：一直闪等于谎报「还在工作」（13 号稿 2.3）
  if (agentStatusPulses(state)) parts.push('animate-pulse', 'motion-reduce:animate-none');
  return parts.filter(Boolean).join(' ');
}

/**
 * 成员列表：按厂商着色 + 五态状态（13 号稿 2.1）。
 *
 * ## 为什么状态文字只在 stalled / failed 时出现
 *
 * 闪烁与颜色已经能表达「在工作 / 已完成 / 空闲」，再给每家挂一句「已完成」
 * 会让六个名字变成六行标签，横向空间也不够。但 `stalled` 与 `failed` 不同：
 * 它们是**用户需要采取行动**的两种状态（要不要中止、要不要重试），
 * 必须给出文字，不能只靠一个琥珀点让人猜（13 号稿 2.5：不能仅靠颜色）。
 *
 * ## 为什么闪烁只挂在 LOGO 上
 *
 * 名称闪烁影响阅读，多家同时工作时视觉噪声也过大（13 号稿 2.4）。
 * 名称保持静止，状态靠 LOGO 外环 + 文字表达。
 */
function AgentChips({
  agents,
  channels,
  status,
}: {
  agents: readonly ChatAgent[];
  channels: readonly ChannelProbeInfo[];
  status: AgentStatusMap;
}) {
  return (
    <>
      {agents.map((a) => {
        const entry = status[a.key];
        const state = entry?.state ?? 'idle';
        const availability = channelAvailability(channels, a.provider);
        // 「未装」是结论，「未探准」只是没测出来：两者都说成「未装」会让人去重装
        // 一个本来装好的 CLI（实测 gemini / workbuddy 的 --version 要 30–50 秒）。
        const warning = channelAvailabilityNote(availability);
        // 状态提示与安装警告都要显示时，状态在前：它是这一刻正在发生的事
        const statusText = state === 'stalled' || state === 'failed' ? agentStatusLabel(state) : '';
        // 灰色只留给「需要用户做点什么」的两态。休眠 / 工作中 / 已完成都用主墨色：
        // 常态被压成次级灰，与「未安装 / 不可用」在视觉上无法区分（2026-12-01 用户报障）。
        const toneColor =
          warning !== ''
            ? 'rgb(var(--zh-warning-700))'
            : state === 'failed'
              ? 'rgb(var(--zh-danger-700, 220 38 38))'
              : state === 'stalled'
                ? 'rgb(var(--zh-warning-700))'
                : 'rgb(var(--zh-ink))';
        // 探测给的原话（stderr 首行）：栏头不铺开显示，但悬停必须能看到。
        // 少了它，「装了但壳脚本坏了」与「真没装」在界面上长得一模一样。
        const reason = channelProbeReason(channels, a.provider);
        const tip = [
          a.duty ? `${a.duty}（${agentStatusLabel(state)}）` : agentStatusLabel(state),
          warning !== '' ? reason ?? warning : null,
        ]
          .filter((s): s is string => s !== null)
          .join('\n');
        return (
          <span
            key={a.key}
            className="inline-flex items-center gap-1.5"
            title={tip}
            data-agent-status={state}
            data-agent-availability={availability}
          >
            {/* 徽标与名称要在同一条中线：包裹层必须是 inline-flex（普通 inline span
                在 flex 行里按基线对齐 ⇒ LOGO 比文字略高，肉眼就是「不在一个水平线」）。
                文字给固定行高 leading-5，视觉中线才和 18px 圆徽标重合。 */}
            <span className={badgeWrapperClass(state)}>
              <ProviderBadge provider={a.provider} size={18} agentKey={a.key} />
            </span>
            <span className="text-[12px] leading-5" style={{ color: toneColor }}>
              {a.name}
            </span>
            {statusText !== '' && (
              <span className="text-[12px] leading-5" style={{ color: toneColor }}>
                {statusText}
              </span>
            )}
            {warning !== '' && (
              <span className="text-[12px] leading-5" style={{ color: 'rgb(var(--zh-warning-700))' }}>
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
            ? '流水线：执行者干完交接给审查者验收；结束于验收通过或你点停止（不限步数）'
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
 * 空闲态的轮次标签：本会话打到第几轮。
 *
 * 2026-12-06 用户要求：轮次数字不再记在聊天记录下方（历史轮次卡整排撤掉），
 * 收成一枚标签贴在「群管理」后面。运行中由 `RoundBadge` 带上限与阶段；
 * 这里只回答「现在到第几轮」，不再带阶段词 —— 停着的轮次没有阶段可言。
 */
function IdleRoundBadge({ round, mode }: { round: number; mode: RoundInfo['mode'] }) {
  const stepping = mode === 'execute' || mode === 'pipeline';
  return (
    <span
      className={ROUND_BADGE}
      title="本会话已打到这一轮；新的一轮开始后，这里的数字会前进"
      data-testid="round-badge"
    >
      {stepping ? `第 ${round} 步` : `第 ${round} 轮`}
      {' · '}
      {chatModeLabel(mode)}
    </span>
  );
}

/**
 * 轮次标签：两副面孔的取舍只在这里 —— 运行中带阶段与上限（自动续跑时
 * 用户没有输入，必须能看出还在自己跑、跑到第几轮）；空档时退化为静态的
 * 「到第几轮」，不挂阶段词，免得让人以为还在跑。
 *
 * 数字来源：本轮 `roundInfo` 优先；切会话 / 重启后它被清空，退回库里
 * 最新一轮（`lastRound`，由 TopicHeader 从轮次摘要拉取）。什么都不知道
 * （全新会话还没跑过一轮）时整枚不画。
 */
function RoundLabel({
  running,
  roundInfo,
  lastRound,
}: {
  running: boolean;
  roundInfo?: RoundInfo | null;
  lastRound?: { round: number; mode: RoundInfo['mode'] } | null;
}) {
  if (running && roundInfo) return <RoundBadge info={roundInfo} />;
  const round = roundInfo?.round ?? lastRound?.round;
  const mode = roundInfo?.mode ?? lastRound?.mode;
  if (round === undefined || mode === undefined) return null;
  return <IdleRoundBadge round={round} mode={mode} />;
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
 * 栏头右端的「群管理」按钮。
 *
 * 抽出来是为了让 `AgentBar` 守住 long-method 门禁（80 行）：参谋单聊新增的
 * `solo` 分支让函数体越线，而这条门禁的口径是「一个函数只讲一件事」——
 * 这颗按钮的显隐规则（参谋单聊不画）本来就与栏头其余部分无关。
 */
function ManageButton({ onClick }: { onClick: () => void }) {
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" onClick={onClick} title="群管理" className={MANAGE_BTN}>
        <ToolGlyph kind="manage" />
        群管理
      </button>
    </span>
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
  status,
  running,
  roundInfo,
  lastRound,
  openDocs = 0,
  onOpenDocs,
  onToggleManage,
  solo = false,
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
  /** 各参与者的运行状态（13 号稿五态）；缺项按 idle 处理 */
  status: AgentStatusMap;
  running: boolean;
  /** 轮次指示（第 N/10 轮 + 阶段）；null 时不显示 */
  roundInfo?: RoundInfo | null;
  /** 库里最近一轮：roundInfo 被清空（切会话/重启）时标签数字靠它兜底 */
  lastRound?: { round: number; mode: RoundInfo['mode'] } | null;
  /** 已打开的文档数：为 0 时不显示「去文档」按钮（点过去只有一片空白） */
  openDocs?: number;
  onOpenDocs?: () => void;
  onToggleManage: () => void;
  /** 参谋单聊：栏头收起一切群动作（公告、成员管理），见下方 `solo` 的用法 */
  solo?: boolean;
}) {
  return (
    <div className={`${PANEL_HEADER_WRAP} gap-2 ${PANEL_GUTTER} flex-wrap`}>
      <span className="text-[13px] font-medium text-zh-ink truncate max-w-[220px]" title={title}>
        {title}
      </span>
      {/* 参谋单聊收起「群公告」：它没有群公告，点了只会弹出一张空卡片 */}
      {!solo && (
        <>
          <GroupAnnouncementToggle
            text={announcement}
            open={announcementOpen}
            onToggle={onToggleAnnouncement ?? (() => {})}
          />
          <span className="w-px h-3.5 shrink-0" style={{ background: 'rgb(var(--zh-line))' }} />
        </>
      )}
      <AgentChips agents={agents} channels={channels} status={status} />

      {/* 参谋单聊整颗不画：这颗按钮唯一的用途就是邀请/移出 Agent */}
      {!solo && <ManageButton onClick={onToggleManage} />}

      {/* 第几轮标签：贴在「群管理」后面（2026-12-06 用户要求）。运行中带
          阶段与上限；空档时退化为静态「到第几轮」，取舍见 RoundLabel。 */}
      <RoundLabel running={running} roundInfo={roundInfo} lastRound={lastRound} />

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
