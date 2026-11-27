/**
 * 模型选择器（编辑表单用）。
 *
 * ## 交互形态
 *
 * 触发器就是当前选中的模型名（空值显示「跟随 CLI 默认」），点开是单选菜单：
 * 内置配套档位 + 末尾一个自定义输入框。语义是一次选择，不是开关。
 *
 * ## 为什么保留自定义输入
 *
 * 菜单里的清单是静态的（见 `model-catalog.ts`），而模型名迭代很快。
 * 没有自定义入口，用户遇上清单外的新模型就只能干瞪眼 —— 那是把
 * 「快捷入口」错当成「唯一入口」。故菜单恒定暴露一个输入框，
 * 填入即选中，清单只是替用户省打字。
 *
 * 菜单单独导出供 SSR 断言（触发后才有的面板，在静态渲染初始态里出不来）。
 */
import { useState } from 'react';
import { PickerMenu, PickerRow, PickerSelect } from './picker-shell';
import { displayModelName, MODEL_MENU_NOTE, modelOptionsFor } from './model-catalog';

const TRIGGER =
  'flex w-full items-center justify-between gap-2 mt-1 px-2 py-1.5 rounded border border-zh-line bg-zh-card text-[13px] text-zh-ink outline-none cursor-pointer transition-colors hover:border-brand-300 focus-visible:border-brand';
/**
 * 内嵌形态（compact）：模型选择器并进「Agent名」输入框，作为行尾一枚轻量下拉，
 * 不再自带边框/外边距。菜单改右对齐，避免从半宽的左列往右溢出面板。
 */
const COMPACT_TRIGGER =
  'inline-flex shrink-0 items-center gap-1 max-w-[120px] text-[12px] text-brand-700 cursor-pointer hover:underline';

/** 单行选项；选中项打勾 */
function ModelRow({
  value,
  label,
  hint,
  checked,
  onPick,
}: {
  value: string;
  label: string;
  hint: string;
  checked: boolean;
  onPick: (value: string) => void;
}) {
  return (
    <PickerRow
      checked={checked}
      onPick={() => onPick(value)}
      label={label}
      hint={hint}
      dataAttr={{ 'data-model-value': value }}
    />
  );
}

/** 单选面板（含自定义输入）。单独导出供 SSR 测「菜单里到底有哪几项」。 */
export function ModelMenu({
  provider,
  value,
  onPick,
  compact = false,
}: {
  provider: string;
  value: string;
  onPick: (value: string) => void;
  compact?: boolean;
}) {
  const [custom, setCustom] = useState('');
  const options = modelOptionsFor(provider);

  return (
    <PickerMenu
      label="选择模型"
      placement="down"
      widthClass={`max-h-72 min-w-[260px] overflow-y-auto ${compact ? 'right-0' : 'w-full'}`}
    >
      {options.map((o) => (
        <ModelRow
          key={o.value}
          value={o.value}
          label={o.label}
          hint={o.hint}
          checked={value === o.value}
          onPick={onPick}
        />
      ))}
      <span className="mt-0.5 border-t border-zh-line px-2 pt-1.5 pb-0.5">
        <span className="mb-1 block text-[11px] text-zh-ink-2">自定义模型名</span>
        <span className="flex items-center gap-1">
          <input
            aria-label="自定义模型名"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && custom.trim()) {
                e.preventDefault();
                onPick(custom.trim());
              }
            }}
            placeholder="如 gpt-6.1-sol"
            className="min-w-0 flex-1 rounded border border-zh-line bg-zh-card px-2 py-1 text-[12px] text-zh-ink outline-none focus:border-brand"
          />
          <button
            type="button"
            disabled={custom.trim() === ''}
            onClick={() => onPick(custom.trim())}
            className="rounded border border-brand-300 bg-brand-50 px-2 py-1 text-[11px] text-brand-700 cursor-pointer hover:bg-brand-100 disabled:opacity-40 disabled:cursor-default"
          >
            选用
          </button>
        </span>
        <span className="mt-1 block text-[11px] leading-snug text-zh-ink-2">{MODEL_MENU_NOTE}</span>
      </span>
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
  compact = false,
}: {
  provider: string;
  value: string;
  onChange: (value: string) => void;
  /** 内嵌进「Agent名」输入框时用轻量触发器；默认独立成格 */
  compact?: boolean;
}) {
  const pick = (next: string, close: () => void) => {
    onChange(next);
    close();
  };

  return (
    <PickerSelect
      ariaLabel={`模型：${displayModelName(provider, value)}，点击选择`}
      title="选择该 Agent 使用的模型"
      className={compact ? COMPACT_TRIGGER : TRIGGER}
      containerClass={compact ? 'relative inline-flex shrink-0' : 'relative block'}
      triggerContent={() => <span className="truncate">{displayModelName(provider, value)}</span>}
      menu={(close) => (
        <ModelMenu
          provider={provider}
          value={value}
          onPick={(next) => pick(next, close)}
          compact={compact}
        />
      )}
    />
  );
}
