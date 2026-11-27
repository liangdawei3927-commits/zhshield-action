/**
 * 群聊页面的子视图（从 ChatPage 拆出）。
 *
 * ChatPage 原本 300+ 行、被门禁判为 oversized-component。
 * 拆出的边界是**成员条**与**输入区**：两者都是自成一体的控件，
 * 与主区的消息流只有回调关系，不需要共享内部状态。
 *
 * 「会话列表」已不在本文件：016 起由 `GroupSidebar.tsx`（二级侧边栏）
 * 与 `ProviderRail.tsx`（一级侧边栏）承担，那一层要显示组摘要与厂商徽标，
 * 尺寸与职责都不同，继续挤在这里会让本文件变成第二个巨型组件。
 */
import { useState } from 'react';
import type { ChatAgent, ChatPermission } from './chat-core';
import { canWriteFiles } from './chat-permission';
import type { ChannelProbeInfo } from './chat-contract';
import type { StreamingMap } from './chat-logic';
import { ProviderBadge } from './ProviderLogo';
import { ComposerGlyph, GlyphFrame } from './composer-glyphs';
import { MentionPicker } from './MentionPicker';
import { PermissionConfirm, PermissionPicker } from './PermissionPicker';
import { PANEL_GUTTER, PANEL_HEADER_WRAP, VIEW_SLOT } from './panel-header';
import { BRAND_PILL_TONE } from './pill-tone';
import { ViewToggle } from '../components/ui/ViewToggle';
import { Bounce } from '../components/ui/Bounce';

/**
 * 输入卡片的统一容器。
 *
 * 之前 textarea 是一个带边框的白色方块，右侧并排一个 220×56 的全站 CTA 按钮，
 * 上面再叠一行筛选器、下面再挂一行免责声明 —— 四个元素三种圆角、互不同框。
 * 现在收进一张圆角卡片：上半是裸输入，下半是工具行，焦点态整卡泛品牌浅光。
 */
const COMPOSER_CARD =
  'rounded-xl border border-brand-200 bg-zh-card shadow-sm transition-colors duration-150 focus-within:border-brand-400 focus-within:ring-2 focus-within:ring-brand-100';
/** 写档（改文档 / 改代码 / 全允许）：整卡换危险色，让高权限在余光里也能看见 */
const COMPOSER_CARD_WRITE =
  'rounded-xl border border-danger-300 bg-zh-card shadow-sm transition-colors duration-150 focus-within:border-danger-400 focus-within:ring-2 focus-within:ring-danger-100';
const SEND_BTN =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-brand-600 to-brand-800 px-3 text-[12px] font-semibold text-white shadow-sm cursor-pointer transition-all duration-150 hover:brightness-110 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 disabled:cursor-not-allowed disabled:opacity-50';

/**
 * 发言模式开关归输入区：决定「这一条消息怎么发」；24px 与选人胶囊同高。
 * 并发（中性态）用与管理Agent同款的品牌浅底，串行用暖色。
 */
const MODE_BTN =
  'inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 text-[11px] font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 disabled:cursor-not-allowed disabled:opacity-60';
const MODE_PARALLEL_BTN = `${MODE_BTN} ${BRAND_PILL_TONE}`;
const MODE_SERIAL_BTN = `${MODE_BTN} border-warning-200 bg-warning-50 text-warning-700 hover:border-warning-400`;

/**
 * 发言模式的悬停说明。
 *
 * 三条文案对应三种状态，写成函数是因为它同时被 `aria-pressed` 与 tooltip 用，
 * 塞在 JSX 里会变成三元套三元（可读性差，也很容易在改一处时猜错另一种状态）。
 */
function modeHint(writing: boolean, serial: boolean): string {
  if (writing) return '允许修改文件时自动串行：避免多家同时改同一工作区';
  return serial
    ? '当前串行：后发言者能看到前者并反驳，但一轮更慢'
    : '当前并发：各家同时回答，一轮耗时取决于最慢那家';
}

/** 发言模式开关：写权限下强制串行，按钮置灰（点了也不该生效） */
function ModeSwitch({
  writing,
  serial,
  onToggle,
}: {
  writing: boolean;
  serial: boolean;
  onToggle: () => void;
}) {
  const forced = writing || serial;
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={writing}
      aria-pressed={forced}
      className={forced ? MODE_SERIAL_BTN : MODE_PARALLEL_BTN}
      title={modeHint(writing, serial)}
    >
      <ToolGlyph kind={forced ? 'serial' : 'parallel'} />
      {writing ? '串行（写权限固定）' : serial ? '串行（互相反驳）' : '并发（同时回答）'}
    </button>
  );
}

/** 发送按钮：讨论中换成「讨论中…」，不可发送时置灰 */
function SendButton({
  canSend,
  running,
  onSend,
}: {
  canSend: boolean;
  running: boolean;
  onSend: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSend}
      disabled={!canSend}
      title="发送（Enter）"
      aria-label="发送"
      className={SEND_BTN}
    >
      <ComposerGlyph kind="send" />
      {running ? '讨论中…' : '发送'}
    </button>
  );
}

/** 输入框本体：Enter 发送、Shift+Enter 换行（群聊里换行是次要需求） */
function ComposerInput({
  draft,
  disabled,
  placeholder,
  onDraft,
  onSend,
}: {
  draft: string;
  disabled: boolean;
  placeholder?: string;
  onDraft: (v: string) => void;
  onSend: () => void;
}) {
  return (
    <textarea
      value={draft}
      onChange={(e) => onDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          onSend();
        }
      }}
      rows={2}
      aria-label="消息内容"
      placeholder={placeholder ?? '说点什么…'}
      disabled={disabled}
      className="block w-full resize-none border-0 bg-transparent px-4 pt-3 pb-2 text-[13px] leading-relaxed text-zh-ink outline-none placeholder:text-zh-ink-2/70 disabled:cursor-not-allowed"
    />
  );
}

/** 底部范围提示：只讨论档为空串，整行不渲染（不占高度） */
function ComposerDisclaimer({ text, writing }: { text: string; writing: boolean }) {
  if (text.trim() === '') return null;
  return (
    <p
      className={`m-0 mt-2 flex items-center gap-1.5 text-[11px] leading-relaxed ${
        writing ? 'text-danger-700' : 'text-zh-ink-2'
      }`}
    >
      <ComposerGlyph kind="info" />
      {text}
    </p>
  );
}

/** 工具行：权限 → 让谁回答 → 怎么答 → 发送；窄窗口右侧整组换行 */
function ComposerToolbar({
  agents,
  mention,
  permission,
  writing,
  serial,
  canSend,
  running,
  onPermission,
  onNeedConfirm,
  onMention,
  onToggleSerial,
  onSend,
}: {
  agents: readonly ChatAgent[];
  mention: readonly string[];
  permission: ChatPermission;
  writing: boolean;
  serial: boolean;
  canSend: boolean;
  running: boolean;
  onPermission: (p: ChatPermission) => void;
  onNeedConfirm: (p: ChatPermission) => void;
  onMention: (keys: string[]) => void;
  onToggleSerial: () => void;
  onSend: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pt-1 pb-2">
      <PermissionPicker
        permission={permission}
        onChange={onPermission}
        onNeedConfirm={onNeedConfirm}
      />
      <MentionPicker agents={agents} mention={mention} onChange={onMention} />
      <span className="ml-auto inline-flex max-w-full flex-wrap items-center justify-end gap-2">
        <ModeSwitch writing={writing} serial={serial} onToggle={onToggleSerial} />
        <SendButton canSend={canSend} running={running} onSend={onSend} />
      </span>
    </div>
  );
}

/** 输入区的对外契约（单独声明：函数体里的解构因此能压到两三行） */
export interface ChatComposerProps {
  agents: readonly ChatAgent[];
  draft: string;
  mention: readonly string[];
  running: boolean;
  disabled: boolean;
  serial: boolean;
  permission: ChatPermission;
  /** 当前档位对应的说明文案；空串表示不渲染说明行（默认只讨论档） */
  disclaimer: string;
  placeholder?: string;
  onDraft: (v: string) => void;
  onMention: (keys: string[]) => void;
  onToggleSerial: () => void;
  onPermission: (p: ChatPermission) => void;
  onSend: () => void;
}

/** 底部输入区：权限档位 + @ 指定发言人 + 发言模式 + 文本框，全部收进一张卡片 */
export function ChatComposer(props: ChatComposerProps) {
  const { agents, draft, mention, running, disabled, serial, permission } = props;
  const { disclaimer, placeholder, onDraft, onMention } = props;
  const { onToggleSerial, onPermission, onSend } = props;

  const canSend = !disabled && !running && draft.trim() !== '';
  const writing = canWriteFiles(permission);
  // 升档的二次确认状态放这里：确认条要占整行、渲染在输入卡片外
  const [pending, setPending] = useState<ChatPermission | null>(null);
  return (
    // 输入区不定上边框：消息流与输入卡片靠留白区分（用户要求去掉那条横线）
    <div className="shrink-0 px-4 py-3">
      {/* 与侧边栏 LOGO 共用主页 Bounce：入场弹一次 + 按压回弹，动画 keyframes 只有一份 */}
      <Bounce
        as="div"
        className={`${writing ? COMPOSER_CARD_WRITE : COMPOSER_CARD} zh-composer-breathe`}
      >
        <ComposerInput
          draft={draft}
          disabled={disabled}
          placeholder={placeholder}
          onDraft={onDraft}
          onSend={onSend}
        />

        {/* 工具行：权限 → 让谁回答 → 怎么答 → 发送；窄窗口右侧整组换行 */}
        <ComposerToolbar
          agents={agents}
          mention={mention}
          permission={permission}
          writing={writing}
          serial={serial}
          canSend={canSend}
          running={running}
          onPermission={(p) => {
            setPending(null);
            onPermission(p);
          }}
          onNeedConfirm={setPending}
          onMention={onMention}
          onToggleSerial={onToggleSerial}
          onSend={onSend}
        />
      </Bounce>

      {pending !== null && (
        <PermissionConfirm
          target={pending}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            onPermission(pending);
            setPending(null);
          }}
        />
      )}

      {/* 只讨论档不占这一行；只有放开写权限时才提示该档范围与核对方式 */}
      <ComposerDisclaimer text={disclaimer} writing={writing} />
    </div>
  );
}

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
        const unavailable = channels.find((c) => c.provider === a.provider)?.available === false;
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
              style={{ color: unavailable ? 'rgb(var(--zh-warning-700))' : 'rgb(var(--zh-ink-2))' }}
            >
              {a.name}
            </span>
            {unavailable && (
              <span className="text-[12px]" style={{ color: 'rgb(var(--zh-warning-700))' }}>
                未装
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
const STOP_BTN = `${TOOL_BTN} border-danger-200 bg-danger-50 text-danger-700 hover:border-danger-400`;

/**
 * 13px 线性图标：不引图标库，随 currentColor 变色。
 * 滑块 = 配置（栏头）；两条并行箭头 = 并发、折返箭头 = 串行（输入区模式开关）。
 */
function ToolGlyph({ kind }: { kind: 'manage' | 'parallel' | 'serial' }) {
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
      {kind === 'parallel' && (
        <>
          <path d="M2 5h9M2 11h9" />
          <path d="M9 3l2 2-2 2M9 9l2 2-2 2" />
        </>
      )}
      {kind === 'serial' && (
        <>
          <path d="M2 4.5h10" />
          <path d="M10 2.5l2 2-2 2" />
          <path d="M13 7v2.5a2 2 0 0 1-2 2H5" />
          <path d="M7 9.5l-2 2 2 2" />
        </>
      )}
    </GlyphFrame>
  );
}

/**
 * 群成员条：群名 + 成员状态 + 成员管理入口。
 * 发言模式归输入区工具行，这里只留运行态的「停止」。
 */
export function AgentBar({
  title,
  agents,
  channels,
  thinkKey,
  streaming,
  running,
  openDocs = 0,
  onOpenDocs,
  onToggleManage,
  onStop,
}: {
  /** 当前群名 —— 一个群就是一个会话，这里就是这段会话的标题 */
  title: string;
  agents: readonly ChatAgent[];
  channels: readonly ChannelProbeInfo[];
  thinkKey: string | null;
  streaming: StreamingMap;
  running: boolean;
  /** 已打开的文档数：为 0 时不显示「去文档」按钮（点过去只有一片空白） */
  openDocs?: number;
  onOpenDocs?: () => void;
  onToggleManage: () => void;
  onStop: () => void;
}) {
  return (
    <div className={`${PANEL_HEADER_WRAP} gap-2 ${PANEL_GUTTER} flex-wrap`}>
      <span className="text-[13px] font-medium text-zh-ink truncate max-w-[220px]" title={title}>
        {title}
      </span>
      <span className="w-px h-3.5 shrink-0" style={{ background: 'rgb(var(--zh-line))' }} />
      <AgentChips agents={agents} channels={channels} thinkKey={thinkKey} streaming={streaming} />

      {/* 工具按钮成组：窄窗口换行时一起走，不会散落到成员徽标之间。
          加成员的入口已收进「管理Agent」面板（用户 2026-11-26 要求删掉栏头裸「+」） */}
      <span className="inline-flex items-center gap-2">
        <button type="button" onClick={onToggleManage} title="管理Agent" className={MANAGE_BTN}>
          <ToolGlyph kind="manage" />
          管理Agent
        </button>

        {running && (
          <button type="button" onClick={onStop} className={STOP_BTN}>
            停止
          </button>
        )}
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
