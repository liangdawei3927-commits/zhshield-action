/**
 * 模型选择器（编辑表单 / 群成员行共用）。
 *
 * ## 交互形态
 *
 * 触发器就是当前选中的模型名（空值 = 「自动」档，显示该家最新最强的具体模型名，
 * 如「Fable 5.2 MAX Fast」，而不是「默认」两个字），点开是一列**单选**档位：
 * 只有该 Agent 本家的那几个（2026-12-01 用户要求「各家展示各家的最新几个，
 * 别把所有模型混在一起」）。语义是一次选择，不是开关。
 *
 * ## 菜单里只有档位
 *
 * 2026-12-01 又删了一轮：段标题（「Claude 本家」）、底部自定义输入框、「选用」按钮
 * 以及两行说明文字全部下线（用户原话就是「这些也要删除」）。
 * 只剩一段时标题确实多余，而说明文字挤在一个七个条目的菜单里更像噪音。
 * 清单外的模型名不再从这里输入 —— 模型的真源是该 CLI 自己的配置，
 * 本应用只负责把读到的名字摆出来。
 *
 * ## 清单从哪来
 *
 * 1. 本机读到的（`useProviderModels` → 主进程读各家配置 / `opencode models`），
 *    排在最前，带「本机」角标；
 * 2. 读不到时的内置兜底，照样能选。
 *
 * 于是「装了新版本自动出现」不需要改代码：只要本机 CLI 的配置里有它，
 * 重开菜单就能看到。
 *
 * ## 为什么保留搜索框
 *
 * WorkBuddy 的国产档位一次可能读回十几条（上限 8），靠滚动找 `deepseek-v3.2`
 * 是折磨。搜索框按显示名 / 模型名 / 说明过滤，命中为空时如实说「没有匹配」。
 *
 * 菜单与搜索框单独导出供 SSR 断言（触发后才有的面板，在静态渲染初始态里出不来）。
 */
import { useState } from 'react';
import { PickerMenu, PickerRow, PickerSelect } from './picker-shell';
import {
  displayModelName,
  modelOptionsFor,
  type ModelOption,
} from './model-catalog';
import { useProviderModels } from './use-provider-models';

const TRIGGER =
  'flex w-full items-center justify-between gap-2 mt-1 px-2 py-1.5 rounded border border-zh-line bg-zh-card text-[13px] text-zh-ink outline-none cursor-pointer transition-colors hover:border-brand-300 focus-visible:border-brand';
/**
 * 内嵌形态（inline）：模型选择器并进「Agent名」那一格，作为分割线右侧的一枚轻量下拉。
 *
 * 2026-12-01 用户截图反馈：「分割线前面那么宽、后面选的模型放不下」。
 * 现在名称是固定短文本、分割线紧贴其后，这一侧拿到的是**剩余全部宽度**，
 * 所以不再设 120px 上限（那正是把「自动 · Fable 5.2 MAX Fast」挤成省略号的原因），
 * 只在真的超出时才 truncate。
 */
const INLINE_TRIGGER =
  'flex w-full min-w-0 items-center justify-end gap-1 text-[12px] text-brand-700 cursor-pointer hover:underline';
/**
 * 群成员行形态（chip）：行上要能一眼看出「这个 Agent 现在用哪个模型」，
 * 所以做成带边框的小胶囊，而不是行内文字链接。
 */
const CHIP_TRIGGER =
  'inline-flex shrink-0 items-center gap-1 max-w-[132px] rounded-full border border-zh-line bg-zh-card px-2 py-0.5 text-[11px] text-zh-ink-2 cursor-pointer transition-colors hover:border-brand-300 hover:text-brand-700';

/** 触发器的三种形态：表单整格 / 表单内嵌 / 群成员行胶囊 */
export type ModelPickerVariant = 'panel' | 'inline' | 'chip';

/**
 * 行尾角标：免费档标「免费」，本机读到的标「本机」。
 *
 * 这两个角标回答两种完全不同的问题 ——「要不要花钱」与「这条是不是真能跑」。
 * 跨家档位已经不再出现在菜单里（菜单只列本家的几个），故不标厂商名。
 */
function badgeOf(option: ModelOption): string | undefined {
  if (option.free === true) return '免费';
  return option.local === true ? '本机' : undefined;
}

/** 单行选项；选中项打勾，免费 / 本机档带角标 */
function ModelRow({
  option,
  checked,
  onPick,
}: {
  option: ModelOption;
  checked: boolean;
  onPick: (value: string) => void;
}) {
  return (
    <PickerRow
      checked={checked}
      onPick={() => onPick(option.value)}
      label={option.label}
      hint={option.hint}
      badge={badgeOf(option)}
      dataAttr={{ 'data-model-value': option.value }}
    />
  );
}

/** 搜索框：按显示名 / 模型名 / 说明过滤，空串 = 不过滤 */
function ModelSearch({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  return (
    <span className="px-1 pb-1">
      <input
        aria-label="搜索模型"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="搜索模型"
        className="w-full rounded border border-zh-line bg-zh-card px-2 py-1 text-[12px] text-zh-ink outline-none focus:border-brand"
      />
    </span>
  );
}

/** 搜索过滤：一个都不剩时返回空数组，菜单据此显示「没有匹配」而不是全量 */
function filterOptions(options: readonly ModelOption[], query: string): readonly ModelOption[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return options;
  return options.filter((option) =>
    `${option.label} ${option.value} ${option.hint}`.toLowerCase().includes(needle),
  );
}

/** 单选面板（本家档位 + 搜索）。单独导出供 SSR 测「菜单里到底有哪几项」。 */
export function ModelMenu({
  provider,
  value,
  onPick,
  variant = 'panel',
  discovered = [],
}: {
  provider: string;
  value: string;
  onPick: (value: string) => void;
  variant?: ModelPickerVariant;
  /** 本机读到的模型名（新→旧由 catalog 排）；缺省 = 只用内置兜底清单 */
  discovered?: readonly string[];
}) {
  const [query, setQuery] = useState('');
  const options = filterOptions(modelOptionsFor(provider, discovered), query);

  return (
    <PickerMenu
      label="选择模型"
      placement="down"
      /* 非整格形态（内嵌 / 胶囊）贴着右侧邻接元素，左对齐会朝右溢出被窗口裁掉 */
      align={variant === 'panel' ? 'left' : 'right'}
      widthClass={`max-h-72 min-w-[220px] overflow-y-auto ${variant === 'panel' ? 'w-full' : ''}`}
    >
      <ModelSearch value={query} onChange={setQuery} />
      {options.map((option) => (
        <ModelRow
          key={option.value}
          option={option}
          checked={value === option.value}
          onPick={onPick}
        />
      ))}
      {options.length === 0 && (
        <span className="px-2 py-1 text-[11px] leading-snug text-zh-ink-2">没有匹配的模型。</span>
      )}
    </PickerMenu>
  );
}

/**
 * 触发器 + 下拉。选中一项即关闭；点面板外、按 Esc 也关闭。
 */
export function ModelPicker({
  provider,
  value,
  onChange,
  variant = 'panel',
}: {
  provider: string;
  value: string;
  onChange: (value: string) => void;
  /** panel = 表单整格；inline = 嵌进 Agent名 输入框；chip = 群成员行胶囊 */
  variant?: ModelPickerVariant;
}) {
  const pick = (next: string, close: () => void) => {
    onChange(next);
    close();
  };
  const trigger =
    variant === 'panel' ? TRIGGER : variant === 'inline' ? INLINE_TRIGGER : CHIP_TRIGGER;
  // 本机读到的清单：读不到时是空数组，菜单与触发器都退回内置清单
  const discovered = useProviderModels(provider);

  return (
    <PickerSelect
      ariaLabel={`模型：${displayModelName(provider, value, discovered)}，点击选择`}
      title="选择该 Agent 使用的模型"
      className={trigger}
      containerClass={
        variant === 'panel'
          ? 'relative block'
          : variant === 'inline'
            ? 'relative flex min-w-0 flex-1 justify-end'
            : 'relative inline-flex shrink-0'
      }
      triggerContent={() => (
        <span className="truncate">{displayModelName(provider, value, discovered)}</span>
      )}
      menu={(close) => (
        <ModelMenu
          provider={provider}
          value={value}
          onPick={(next) => pick(next, close)}
          variant={variant}
          discovered={discovered}
        />
      )}
    />
  );
}
