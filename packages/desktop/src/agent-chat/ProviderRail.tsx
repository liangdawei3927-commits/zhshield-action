/**
 * 一级侧边栏：Agent 竖栏（Claude / Codex / Gemini / OpenCode / Cursor）。
 *
 * 栏头文案是 **Agent**（2026-11-25 由「厂商」改）：这一栏列的就是可以拉进群干活的
 * 各个 Agent；「厂商」是供应链视角的叫法，用户在这一侧关心的是「还有哪些 Agent 没进群」。
 *
 * ## 它回答什么问题
 *
 * 「这个群里有哪几家、还有哪几家没拉进来」。
 *
 * 点击行为是**把该厂商加进当前群**（已加入则提示已存在），而不是筛选会话 ——
 * 用户的原始需求是「我可以拉一级侧边栏里任何一个创建群聊」，
 * 所以这一栏是可点选的「成员候选池」，不是导航。
 *
 * ## 为什么不做成「点一下切换厂商视角」
 *
 * 群聊的价值在于多家同时在场。若点一下就只看一家，那就退化成单个 AI 对话，
 * 用户完全可以直接用那个 CLI，不需要这个界面。所以点击的语义只能是「拉进群」。
 *
 * ## 视觉（常亮模式，2026-11-25）
 *
 * 栏头「Agent」加粗、用主墨色（比次级灰更黑），不随任何状态变淡。
 * 每家显示自己的官方品牌 LOGO（见 `provider-logos.ts`），**全部恒亮**：
 * 品牌实色底 + 官方浅色图形、不描边、不降透明；整栏也不因「未选中群」而整体变灰。
 * 其中 OpenCode / Cursor 按官方 /brand 指南用**黑色**实底（原先用紫 / 粉是错的）。
 * 「已在当前群」只由 title / aria 文案与「点击无效」表达 —— 2026-11-30 用户要求
 * 删掉 LOGO 右下角的小勾角标（视觉噪声，状态说明已经在悬停提示里）。
 * 未检测到 CLI 的橙色角标仍保留。
 *
 * ## 两套动效如何共存（2026-11-26）
 *
 * `Bounce`（主页同款：入场弹一次 + 按压回弹）挂在**格子根 button** 上，
 * Dock 放大挂在**图标的孙级** `.zh-dock-icon` 上。两者都改 transform，
 * 若落在同一元素就会互相覆盖 —— 尤其 `.zh-bounce > *` /
 * `.zh-bounce-pressed > *` 会重写直接子级的 transform。分属不同元素后
 * 是叠加关系：入场照旧弹、按压照旧缩、hover 照旧放大，互不干扰。
 */
import type { CSSProperties, DragEvent as ReactDragEvent } from 'react';
import type { ChannelProbeInfo } from './chat-contract';
import { channelAvailability, channelProbeReason, type ChannelAvailability } from './channel-availability';
import { useProviderOrder } from './provider-order-context';
import { ProviderLogo } from './ProviderLogo';
import { PROVIDER_LOGO_SPECS, providerBrandColors } from './provider-logos';
import type { ProviderCatalogEntry } from './provider-catalog';
import { PANEL_HEADER } from './panel-header';
import { Bounce } from '../components/ui/Bounce';
import { useDockMagnify } from './use-dock-magnify';
import { useDragReorder } from './use-drag-reorder';

/** 未装的厂商角标：一枚小黄点，否则用户会反复点、反复失败 */
function UnavailableDot() {
  return (
    <span
      className="absolute rounded-full"
      style={{
        top: 10,
        right: 13,
        width: 6,
        height: 6,
        background: 'rgb(var(--zh-warning-700))',
      }}
      aria-hidden
    />
  );
}

/**
 * 格子里的 34px 品牌图标块。
 *
 * 常亮：品牌实色底 + 官方浅色 LOGO，任何状态都不降透明。
 * slot 只是 Bounce 的直接子级（承接入场内层弹跳）；Dock 缩放放在孙级，
 * 否则 `.zh-bounce > *` / `-pressed > *` 会把它自己的 transform 重写掉。
 */
function CellIcon({
  provider,
  glyph,
  background,
  foreground,
  fullColorMark,
}: {
  provider: string;
  glyph: string;
  background: string;
  foreground: string;
  fullColorMark: boolean;
}) {
  return (
    <span className="flex items-center justify-center" style={{ width: 34, height: 34 }}>
      <span
        className="zh-dock-icon relative flex items-center justify-center rounded-lg"
        style={{ width: 34, height: 34, background: fullColorMark ? 'transparent' : background }}
      >
        <ProviderLogo
          provider={provider}
          size={fullColorMark ? 34 : 21}
          color={foreground}
          fallback={glyph}
        />
      </span>
    </span>
  );
}

/** 单个厂商格子 */
/** 格子的静态展示数据（来自厂商目录） */
interface CellData {
  provider: string;
  label: string;
  color: string;
  glyph: string;
  duty: string;
}

/** 拖拽处理器组：由 useDragReorder 提供，单个格子只关心自己那份 */
interface CellDragHandlers {
  onDragStart: (e: ReactDragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onDragOver: (e: ReactDragEvent<HTMLButtonElement>) => void;
  onDragLeave: () => void;
  onDrop: (e: ReactDragEvent<HTMLButtonElement>) => void;
}

/**
 * 标题文案：把「在不在群里 / 装没装 / 能不能加」都说清。
 * 这三件事用户分不清，但原因完全不同，混成一句就会出现「点了没反应」的困惑。
 */
function cellTitle(
  label: string,
  duty: string,
  status: {
    disabled: boolean;
    inGroup: boolean;
    availability: ChannelAvailability;
    /** 「为什么点不动」的前半句；缺省是「还没选群」 */
    disabledHint?: string;
    /** 探测给的原话（stderr 首行）：不可用时带上，别让用户去猜 */
    reason?: string | null;
  },
): string {
  const why = status.disabled
    ? (status.disabledHint ?? '请先选择或新建群聊')
    : status.inGroup
      ? '已在当前群（点击无效果）'
      : '点击加入当前群';
  // 「未装」与「没探准」要说两句话：后者让用户去重装一个本来装好的东西，
  // 而它真正的原因是这份 CLI 的 --version 自己就要几十秒
  const install =
    status.availability === 'missing'
      ? ' · 未检测到命令行'
      : status.availability === 'unknown'
        ? ' · 探测超时，未确认是否已装（可重开本页重试）'
        : '';
  // 原话排在结论之后：先说「不能用」，再说「为什么不能用」。
  // 缺了后半句，「壳脚本指向已删除的适配器」与「真没装」在界面上没有区别。
  const reason =
    status.availability !== 'available' && status.reason ? `\n${status.reason}` : '';
  return `${label} — ${duty}\n${why}${install}${reason}\n按住拖动可调整顺序`;
}

/**
 * 格子的内联样式。
 *
 * 抽出来是为了让 `ProviderCell` 守住 long-method 门禁（80 行）——
 * 这段只讲「拖拽状态怎么表现」，与格子的语义（点它=加入群）无关。
 * 落点高亮用内联样式而不是 ring-*：不依赖那套令牌是否存在，深浅色主题都可读。
 */
function cellStyle(dragging: boolean, dropTarget: boolean, inert: boolean): CSSProperties {
  return {
    width: 64,
    height: 62,
    cursor: dragging ? 'grabbing' : inert ? 'default' : 'grab',
    boxShadow: dropTarget ? '0 0 0 2px rgb(var(--zh-brand))' : undefined,
    borderRadius: dropTarget ? 10 : undefined,
  };
}

function ProviderCell({
  data,
  inGroup,
  availability,
  probeReason,
  disabled,
  disabledHint,
  dragging,
  dropTarget,
  drag,
  onClick,
}: {
  data: CellData;
  inGroup: boolean;
  /** `unprobed` = 还没探测完（不显示「未装」以免闪烁误导） */
  availability: ChannelAvailability;
  /** 探测给的原话；仅在不可用时用得上（进 title） */
  probeReason?: string | null;
  /** 没有选中群：仍常亮，只是点击不生效并在提示里说明原因 */
  disabled: boolean;
  /** 同上，但把「为什么点不动」说成当前场景的那一句（参谋单聊与未选群不同） */
  disabledHint?: string;
  dragging: boolean;
  dropTarget: boolean;
  drag: CellDragHandlers;
  onClick: () => void;
}) {
  const { provider, label, color, glyph, duty } = data;
  const { onDragStart, onDragEnd, onDragOver, onDragLeave, onDrop } = drag;
  // 官方品牌色优先；catalog 的产品识别色只作未登记厂商的回落（消息流仍用那份）
  const { background, foreground } = providerBrandColors(provider, color);
  // 多色官方符号自带圆角容器：整块直接当格子，不再套一层底色缩成小图标
  const fullColorMark = !!PROVIDER_LOGO_SPECS[provider]?.rawSvg;
  // 复用主页 TopNav 同款弹跳：入场弹一次 + 按压快缩回弹，不另写一套动画
  return (
    <Bounce
      as="button"
      data-dock-item=""
      data-provider={provider}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onClick={onClick}
      title={cellTitle(label, duty, { disabled, inGroup, availability, disabledHint, reason: probeReason })}
      aria-label={`${label}${disabled ? '（当前不可加入）' : inGroup ? '（已在群）' : '（点击加入）'}`}
      aria-disabled={disabled || inGroup}
      className={`relative flex flex-col items-center justify-center border-none bg-transparent select-none ${
        dragging ? 'opacity-40' : ''
      }`}
      style={cellStyle(dragging, dropTarget, disabled || inGroup)}
    >
      <CellIcon
        provider={provider}
        glyph={glyph}
        background={background}
        foreground={foreground}
        fullColorMark={fullColorMark}
      />
      <span
        className="mt-1 text-[12px] truncate max-w-full px-0.5"
        style={{ color: 'rgb(var(--zh-ink))' }}
      >
        {label}
      </span>
      {/* 未装的那几家加一个角标：否则用户会反复点、反复失败。
          「没探准」不打角标 —— 那会给一个没有依据的结论，且下一次探测就可能变。
          它只在 title 里说明。 */}
      {availability === 'missing' && <UnavailableDot />}
    </Bounce>
  );
}

/** 可拖动排序的厂商格子列表 */
function ProviderList({
  providers,
  providersInGroup,
  disabled,
  disabledHint,
  availabilityOf,
  reasonOf,
  onAddProvider,
  drag,
  dock,
}: {
  providers: readonly ProviderCatalogEntry[];
  providersInGroup: readonly string[];
  disabled: boolean;
  disabledHint?: string;
  availabilityOf: (id: string) => ChannelAvailability;
  /** 探测原话（不可用时才有值），进 title */
  reasonOf: (id: string) => string | null;
  onAddProvider: (provider: string) => void;
  drag: ReturnType<typeof useDragReorder>;
  dock: ReturnType<typeof useDockMagnify>;
}) {
  return (
    <div
      ref={dock.listRef}
      className="relative flex flex-col items-center gap-0.5 w-full py-1 overflow-y-auto flex-1 min-h-0"
      onPointerEnter={dock.onPointerIn}
      onPointerMove={(e) => {
        // 拖排序时暂停 Dock 跟手：拖动中图标正在移位，再叠加缩放会看成「拖不动/跳位」
        if (drag.draggingRef.current) return;
        dock.onPointerMove(e);
      }}
      onPointerLeave={dock.resetDock}
      onFocusCapture={dock.onFocusIn}
      onBlurCapture={dock.onFocusOut}
    >
      {/* 顺序来自应用级偏好（可拖动），不再是目录常量；点击语义不变 */}
      {providers.map((p) => (
        <ProviderCell
          key={p.id}
          data={{
            provider: p.id,
            label: p.label,
            color: p.color,
            glyph: p.glyph,
            duty: p.duty,
          }}
          inGroup={providersInGroup.includes(p.id)}
          availability={availabilityOf(p.id)}
          probeReason={reasonOf(p.id)}
          disabled={disabled}
          disabledHint={disabledHint}
          dragging={drag.dragId === p.id}
          dropTarget={drag.overId === p.id && drag.dragId !== p.id}
          drag={{
            onDragStart: (e) => drag.onCellDragStart(e, p.id),
            onDragEnd: drag.clearDrag,
            onDragOver: (e) => drag.onCellDragOver(e, p.id),
            onDragLeave: () => drag.onCellDragLeave(p.id),
            onDrop: (e) => drag.onCellDrop(e, p.id),
          }}
          onClick={() => {
            if (disabled || providersInGroup.includes(p.id)) return;
            onAddProvider(p.id);
          }}
        />
      ))}
    </div>
  );
}

export function ProviderRail({
  providersInGroup,
  channels,
  disabled,
  disabledHint,
  onAddProvider,
}: {
  /** 当前群已有哪些 provider（决定哪些格子点击不再加入、标题写明「已在当前群」） */
  providersInGroup: readonly string[];
  channels: readonly ChannelProbeInfo[];
  /** 没有选中群时禁用（加了也没地方放）——只禁点击，不降亮度 */
  disabled: boolean;
  /** 覆盖「请先选择或新建群聊」那句：参谋单聊里点了不是「放不进去」而是「不允许」 */
  disabledHint?: string;
  onAddProvider: (provider: string) => void;
}) {
  const { order, providers, reorder } = useProviderOrder();
  const availabilityOf = (id: string): ChannelAvailability =>
    channelAvailability(channels, id);

  const dock = useDockMagnify(order.length);
  const drag = useDragReorder({ reorder, onDragStart: dock.resetDock });

  return (
    <nav
      className="flex flex-col items-center shrink-0"
      style={{
        width: 72,
        background: 'rgb(var(--zh-bg-tertiary))',
        borderRight: '1px solid rgb(var(--zh-line))',
      }}
      aria-label="Agent"
    >
      {/* 栏头高度来自 `panel-header`：四栏共用一条 `h-11`，底边线才在同一条水平线上 */}
      <div className={`${PANEL_HEADER} justify-center px-3 w-full`}>
        <span className="flex items-center h-6 text-[13px] font-bold text-zh-ink select-none">
          Agent
        </span>
      </div>

      <ProviderList
        providers={providers}
        providersInGroup={providersInGroup}
        disabled={disabled}
        disabledHint={disabledHint}
        availabilityOf={availabilityOf}
        reasonOf={(id) => channelProbeReason(channels, id)}
        onAddProvider={onAddProvider}
        drag={drag}
        dock={dock}
      />
    </nav>
  );
}
