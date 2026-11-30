/**
 * 输入区的模式选择器（2026-11-25 晚，2026-11-30 改三档）。
 *
 * ## 交互形态
 *
 * 默认一枚「规划模式」按钮；点开是三档单选菜单：
 * 规划模式 / 手动模式 / 自动模式。这是**一次选择**，不是开关 ——
 * 两档 toggle 只能表达「放开 / 收回」，装不下「放开到什么程度」。
 *
 * ## 三条安全纪律
 *
 * 1. 升档要二次确认，降档不用：把写权限放出去是单向高风险动作。
 * 2. 菜单底部如实写明「范围由提示词约束 + 事后核对」，不宣称系统能强制阻止。
 * 3. 档位是应用级偏好（`chat-prefs`）：用户选过就记住，换群 / 重开沿用。
 *
 * 单独导出 `PermissionMenu` / `PermissionConfirm` 是为了能直接 SSR 断言：
 * 触发后才有的面板，在 `renderToStaticMarkup` 的初始态里渲不出来。
 *
 * 确认条由 `ChatComposer` 渲染在输入卡片**外**（要占整行），故本组件只把
 * 「升档请求」抛给上层，不自己持有 pending 状态 —— 两个组件各存一份必然打架。
 */
import {
  CHAT_PERMISSION_SPECS,
  canWriteFiles,
  chatPermissionLabel,
  needsPermissionConfirm,
  type ChatPermission,
} from './chat-permission';
import { DangerConfirm } from './danger-confirm';
import { GlyphFrame } from './composer-glyphs';
import { PickerMenu, PickerNote, PickerRow, PickerSelect } from './picker-shell';
import { BRAND_PILL_TONE } from './pill-tone';

/** 触发器与「让谁回答」选择器同高 24px；写档换成危险色常亮 */
const TRIGGER =
  'inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 text-[11px] font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300';
const TRIGGER_READ = `${TRIGGER} ${BRAND_PILL_TONE}`;
const TRIGGER_WRITE = `${TRIGGER} border-danger-300 bg-danger-50 text-danger-700 hover:border-danger-400`;

/** 三档各一枚 13px 线性图标：清单（规划）/ 手（手动）/ 闪电（自动），随 currentColor 变色 */
function PermissionGlyph({ kind }: { kind: ChatPermission }) {
  return (
    <GlyphFrame>
      {kind === 'plan' && (
        <>
          <path d="M4 3.2h8M4 6.4h8M4 9.6h5.2" />
          <path d="M3 12.4h7.4" />
        </>
      )}
      {kind === 'manual' && (
        <>
          <path d="M5.4 7.4V4.9a1.15 1.15 0 0 1 2.3 0v2.2" />
          <path d="M7.7 7.1V3.9a1.15 1.15 0 0 1 2.3 0v3" />
          <path d="M10 7.4V5.4a1.15 1.15 0 0 1 2.3 0v4.8a3.6 3.6 0 0 1-3.6 3.6H7.4a3.4 3.4 0 0 1-2.9-1.6L3 9.9a1.1 1.1 0 0 1 1.9-1.1l.5.8" />
        </>
      )}
      {kind === 'auto' && (
        <>
          <path d="M7.5 2.5 4 8.2h2.9L5.9 13.5 10.5 7H7.4z" />
        </>
      )}
    </GlyphFrame>
  );
}

/** 菜单行：标题 + 一行范围说明，选中项打勾 */
function MenuRow({
  spec,
  checked,
  onPick,
}: {
  spec: (typeof CHAT_PERMISSION_SPECS)[number];
  checked: boolean;
  onPick: () => void;
}) {
  return (
    <PickerRow
      checked={checked}
      onPick={onPick}
      icon={<PermissionGlyph kind={spec.id} />}
      label={spec.label}
      hint={spec.hint}
    />
  );
}

/** 三档单选面板。单独导出供 SSR 测「菜单里到底有哪几档」。 */
export function PermissionMenu({
  permission,
  onPick,
}: {
  permission: ChatPermission;
  onPick: (p: ChatPermission) => void;
}) {
  return (
    <PickerMenu label="Agent 运行模式" widthClass="min-w-[240px]">
      {CHAT_PERMISSION_SPECS.map((spec) => (
        <MenuRow
          key={spec.id}
          spec={spec}
          checked={permission === spec.id}
          onPick={() => onPick(spec.id)}
        />
      ))}
      <PickerNote>范围由提示词约束，本轮结束后核对实际改动；系统无法强制阻止写入。</PickerNote>
    </PickerMenu>
  );
}

/** 升档二次确认条。文案随目标档位变化，不把「手动」说成「自动」。 */
export function PermissionConfirm({
  target,
  onCancel,
  onConfirm,
}: {
  target: ChatPermission;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const how =
    target === 'auto'
      ? '由 Agent 自行判断改哪些文件、跑哪些命令，只有它拿不准时才回来问你'
      : 'Agent 每次要改文件都得先问你，你点了才动手';
  return (
    <DangerConfirm
      message={
        <>
          切到「{chatPermissionLabel(target)}」后，{how}；发言会自动改为串行。
          建议先提交或备份；范围由提示词约束，本轮结束后会核对实际改动。
        </>
      }
      confirmLabel={`我已了解，切到「${chatPermissionLabel(target)}」`}
      handlers={{ onConfirm, onCancel }}
    />
  );
}

/**
 * 触发器 + 下拉。默认「规划模式」，点开三档单选。
 *
 * 关闭时机：选中一项、点面板外、按 Esc。升档交给 `onNeedConfirm`，
 * 由上层在卡片外弹确认条，避免浮层叠在一起挡住消息流。
 */
export function PermissionPicker({
  permission,
  onChange,
  onNeedConfirm,
}: {
  permission: ChatPermission;
  /** 降档 / 切回规划模式：立即生效 */
  onChange: (p: ChatPermission) => void;
  /** 升档：先过二次确认 */
  onNeedConfirm: (p: ChatPermission) => void;
}) {
  const writing = canWriteFiles(permission);
  const label = chatPermissionLabel(permission);

  return (
    <PickerSelect
      ariaLabel={`运行模式：${label}，点击选择档位`}
      title={
        writing
          ? `当前${label}；点这里可收回权限或调整范围`
          : '规划模式：只出方案；点这里可放开写权限'
      }
      className={writing ? TRIGGER_WRITE : TRIGGER_READ}
      extraProps={{ 'aria-pressed': writing }}
      triggerContent={() => (
        <>
          <PermissionGlyph kind={permission} />
          {label}
        </>
      )}
      menu={(close) => (
        <PermissionMenu
          permission={permission}
          onPick={(next) => {
            close();
            if (needsPermissionConfirm(permission, next)) onNeedConfirm(next);
            else onChange(next);
          }}
        />
      )}
    />
  );
}
