/**
 * 群聊的输入区（从 ChatPage 拆出，栏头与工作台已各自成文件）。
 *
 * `ChatComposer` 是自成一体的控件：与主区的消息流只有回调关系，不需要共享内部状态。
 * 成员条在 `AgentBar.tsx`，执行工作台在 `ExecWorkbench.tsx` —— 那两块各自只吃
 * 一两份只读数据，与输入框无关，继续挤在这里会让本文件变成第二个巨型组件。
 *
 * 「会话列表」也不在本文件：016 起由 `GroupSidebar.tsx`（二级侧边栏）
 * 与 `ProviderRail.tsx`（一级侧边栏）承担，那一层要显示组摘要与厂商徽标，
 * 尺寸与职责都不同。
 */
import { useState } from 'react';
import type { ChatAgent, ChatPermission } from './chat-core';
import { canWriteFiles } from './chat-permission';
import { ComposerGlyph } from './composer-glyphs';
import { MentionPicker } from './MentionPicker';
import { PermissionConfirm, PermissionPicker } from './PermissionPicker';
import { AttachButton, AttachmentStrip } from './ComposerAttachments';
import type { PendingAttachment } from './chat-attachments';
import type { ChatSessionMode } from './chat-session-mode';
import { SessionModePicker } from './SessionModePicker';
import { Bounce } from '../components/ui/Bounce';

/**
 * 输入卡片的统一容器。
 *
 * 之前 textarea 是一个带边框的白色方块，右侧并排一个 220×56 的全站 CTA 按钮，
 * 上面再叠一行筛选器、下面再挂一行免责声明 —— 四个元素三种圆角、互不同框。
 * 现在收进一张圆角卡片：上半是裸输入，下半是工具行。
 *
 * 全站通用的 `focus-within:ring-2` 浅色焦点环在这里**不能要**：卡片自己就是一整圈
 * 呼吸边框，外面再套一层 ring 会在呼吸圈外侧压出 2px 浅色带。暗色主题里 brand-100
 * 是 (24,55,50) 的灰绿，看着像一圈脏边，还把里面的呼吸圈衬得发闷。
 * 聚焦只靠边框提亮表达：常态 brand-200 → 聚焦 brand-400，一圈就是一圈。
 */
const COMPOSER_CARD =
  'rounded-xl border border-brand-200 bg-zh-card shadow-sm transition-colors duration-150 focus-within:border-brand-400';
/** 可写档（手动 / 自动）：整卡换危险色，让高权限在余光里也能看见 */
const COMPOSER_CARD_WRITE =
  'rounded-xl border border-danger-300 bg-zh-card shadow-sm transition-colors duration-150 focus-within:border-danger-400';
/**
 * 发送：32×32 方块，只有图标没有字。
 *
 * 留出 `w-8` 而不是跟着文字宽度走：圆角方块在两种状态下尺寸必须一致，
 * 否则「发送 ↔ 暂停」切换时整行工具会左右抖一下 —— 而切换恰恰发生在
 * 用户盯着这一格看的时候。
 */
const SEND_BTN =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-r from-brand-600 to-brand-800 text-white shadow-sm cursor-pointer transition-all duration-150 hover:brightness-110 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 disabled:cursor-not-allowed disabled:opacity-50';
/** 收束：次于中止的轻量胶囊 —— 它不打断当前轮，不该长得像危险操作 */
const CONCLUDE_BTN =
  'inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-zh-line bg-zh-card px-2.5 text-[12px] font-medium text-zh-ink cursor-pointer transition-colors hover:border-brand-300 hover:text-brand-700 disabled:cursor-not-allowed disabled:opacity-50';
/**
 * 暂停：和发送**同形的 32×32 方块**，只把品牌渐变换成实心红 —— 两种状态在同一格里
 * 切换时，形状与尺寸逐像素一致，工具行不会左右抖，用户的准星也不回连点。
 * 实心红（而非原来的浅红描边）让「停下」在余光里就是一颗明确的红块，不必凑近看。
 */
const PAUSE_BTN =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-danger-600 text-white shadow-sm cursor-pointer transition-all duration-150 hover:bg-danger-700 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger-300 disabled:cursor-not-allowed disabled:opacity-50';

/**
 * 发送 / 暂停：**同一颗方块按钮的两个状态**。
 *
 * ## 为什么不写字
 *
 * 这颗按钮的位置、形状、图标在两种状态下完全不变，只换图标与配色 ——
 * 用户的视线本来就在输入框右下角，多看两个字反而每次都要重新读一遍。
 * 而且「发送」是自己写的字，而旁边那一排（权限 / @ / 并发）是状态胶囊，
 * 一颗带字的实心块混在里面会显得像一个不同的东西。
 *
 * ## 为什么合到一颗，而不是发送 + 另设一颗停止
 *
 * 「正在讨论」时用户想做的事只有一件：停下来。此刻这一格里放「发送」
 * 是没有任何用处的（`chat.running` 时发送本身就被守卫挡住）。这一格本该
 * 「停下」和「发送」在同一处切换，而不是让用户去栏头另找一颗按钮。
 *
 * ## 为什么暂停用实心红方块
 *
 * 与发送**同形同尺寸**（32×32 方块），只把品牌渐变换成实心红：两种状态
 * 在同一格里切换时形状尺寸逐像素一致，工具行不会左右抖；实心红（而非浅红
 * 描边）让「停下」在余光里就是一颗明确的红块。栏头的文字「停止」已撤掉，
 * 这颗方块是唯一的暂停入口（用户 2026-11-28 要求）。
 */
function SendPauseButton({
  canSend,
  running,
  disabled,
  solo,
  onSend,
  onStop,
  onConclude,
}: {
  canSend: boolean;
  running: boolean;
  /** 没有活跃会话时为 true：两种状态都不可点（不是「讨论中」那种可暂停） */
  disabled: boolean;
  /** 参谋单聊：没有「多方论证」可收束，只留中止 */
  solo: boolean;
  onSend: () => void;
  onStop: () => void;
  onConclude: () => void;
}) {
  if (running) {
    return (
      <span className="inline-flex items-center gap-1">
        {/* 收束与中止必须分开：前者保住已等到的内容并出三项结论，后者直接丢半截。
            只给一颗按钮的话，用户想「别再吵了、给我结论」时只能点暂停，结论就没了。
            参谋单聊没有多方分歧可收，收束对它只会产出一份凭空捏的三项结论。 */}
        {!solo && (
          <button
            type="button"
            onClick={onConclude}
            disabled={disabled}
            title="收束（停下论证，产出结论 / 分歧清单 / 下一步）"
            aria-label="收束本轮讨论"
            className={CONCLUDE_BTN}
          >
            收束
          </button>
        )}
        <button
          type="button"
          onClick={onStop}
          disabled={disabled}
          title="中止（立刻停，不出结论）"
          aria-label="中止本轮讨论"
          className={PAUSE_BTN}
        >
          <ComposerGlyph kind="pause" />
        </button>
      </span>
    );
  }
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

/** 底部范围提示：规划档为空串，整行不渲染（不占高度） */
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

/** 工具行：附件 ＋ → 权限 → 让谁回答 → 怎么答 → 发送；窄窗口右侧整组换行 */
function ComposerToolbar({
  agents,
  mention,
  permission,
  writing,
  mode,
  solo,
  canSend,
  running,
  picking,
  disabled,
  onPermission,
  onNeedConfirm,
  onMention,
  onMode,
  onSend,
  onStop,
  onConclude,
  onPickAttachment,
}: {
  agents: readonly ChatAgent[];
  mention: readonly string[];
  permission: ChatPermission;
  writing: boolean;
  mode: ChatSessionMode;
  /** 参谋单聊：一对一没有「这一轮在干什么」，模式胶囊与收束都不适用 */
  solo: boolean;
  canSend: boolean;
  running: boolean;
  picking: boolean;
  disabled: boolean;
  onPermission: (p: ChatPermission) => void;
  onNeedConfirm: (p: ChatPermission) => void;
  onMention: (keys: string[]) => void;
  onMode: (m: ChatSessionMode) => void;
  onSend: () => void;
  onStop: () => void;
  onConclude: () => void;
  onPickAttachment: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pt-1 pb-2">
      {/* ＋ 在最左：它是「这一条要带什么」的入口，比权限档位更靠近输入本身 */}
      <AttachButton picking={picking} disabled={disabled} onPick={onPickAttachment} />
      <PermissionPicker
        permission={permission}
        onChange={onPermission}
        onNeedConfirm={onNeedConfirm}
      />
      <MentionPicker agents={agents} mention={mention} onChange={onMention} />
      <span className="ml-auto inline-flex max-w-full flex-wrap items-center justify-end gap-2">
        {/* 模式胶囊只属于多模型讨论。参谋会话在它上面选出来的「辩论 / 反驳」
            主进程一律回落成无模式（`normalizeStaffMode`），留着它等于给用户
            一个点了不生效的开关。 */}
        {!solo && <SessionModePicker mode={mode} writing={writing} onMode={onMode} />}
        <SendPauseButton
          canSend={canSend}
          running={running}
          disabled={disabled}
          solo={solo}
          onSend={onSend}
          onStop={onStop}
          onConclude={onConclude}
        />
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
  mode: ChatSessionMode;
  /** 参谋单聊：隐藏模式胶囊与收束（两者都只适用于多模型讨论） */
  solo?: boolean;
  permission: ChatPermission;
  /** 当前档位对应的说明文案；空串表示不渲染说明行（默认规划档） */
  disclaimer: string;
  placeholder?: string;
  /**
   * 已选附件（草稿态）。附件与正文同属一份草稿，所以两者放在同一张卡片里；
   * 有附件时即使正文为空也能发送（「发张图给你看」是真实用法）。
   */
  attachments?: readonly PendingAttachment[];
  /** 光标项目目录：只用来提示「这个附件在项目外，Agent 可能读不到」 */
  projectPath?: string | null;
  /** 原生对话框正在打开（期间 ＋ 置灰） */
  picking?: boolean;
  onDraft: (v: string) => void;
  onMention: (keys: string[]) => void;
  onMode: (m: ChatSessionMode) => void;
  onPermission: (p: ChatPermission) => void;
  onSend: () => void;
  /** 中止本轮讨论：与发送共用同一颗方块按钮（`running` 时换成暂停图标） */
  onStop: () => void;
  /** 收束：停下论证并产出三项结论（不打断当前轮） */
  onConclude: () => void;
  /** 打开原生文件选择框（桌面 / 下载 / 文稿，任意文件） */
  onPickAttachment: () => void;
  onRemoveAttachment: (path: string) => void;
  /** 点缩略图看大图：浮层由页面层渲染（输入卡片有 transform，会裁掉 fixed） */
  onPreviewAttachment: (item: PendingAttachment) => void;
}

/** 底部输入区：权限档位 + @ 指定发言人 + 发言模式 + 附件 + 文本框，全部收进一张卡片 */
export function ChatComposer(props: ChatComposerProps) {
  const { agents, draft, mention, running, disabled, mode, solo = false, permission } = props;
  const { disclaimer, placeholder, onDraft, onMention } = props;
  const { onMode, onPermission, onSend, onStop, onConclude } = props;
  const { attachments = [], projectPath, picking = false } = props;
  const { onPickAttachment, onRemoveAttachment, onPreviewAttachment } = props;

  // 只带附件也能发：用户「拍张图问这是什么」时不会先打一句正文
  const canSend = !disabled && !running && (draft.trim() !== '' || attachments.length > 0);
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
        <AttachmentStrip
          attachments={attachments}
          projectPath={projectPath}
          onRemove={onRemoveAttachment}
          onPreview={onPreviewAttachment}
        />

        <ComposerInput
          draft={draft}
          disabled={disabled}
          placeholder={placeholder}
          onDraft={onDraft}
          onSend={onSend}
        />

        {/* 工具行：＋ → 权限 → 让谁回答 → 怎么答 → 发送/暂停；窄窗口右侧整组换行 */}
        <ComposerToolbar
          agents={agents}
          mention={mention}
          permission={permission}
          writing={writing}
          mode={mode}
          solo={solo}
          canSend={canSend}
          running={running}
          picking={picking}
          disabled={disabled}
          onPermission={(p) => {
            setPending(null);
            onPermission(p);
          }}
          onNeedConfirm={setPending}
          onMention={onMention}
          onMode={onMode}
          onSend={onSend}
          onStop={onStop}
          onConclude={onConclude}
          onPickAttachment={onPickAttachment}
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

      {/* 规划档不占这一行；只有放开写权限时才提示该档范围与核对方式 */}
      <ComposerDisclaimer text={disclaimer} writing={writing} />
    </div>
  );
}
