/**
 * 输入区的写权限选择器（2026-11-25 晚）。
 *
 * ## 交互形态
 *
 * 默认一枚「只讨论」按钮（收起、只读）；点开是四档单选菜单：
 * 只讨论 / 改文档 / 改代码 / 全允许。这是**一次选择**，不是开关 ——
 * 之前的两档 toggle 只能表达「放开 / 收回」，装不下「放开到什么程度」。
 *
 * ## 三条安全纪律
 *
 * 1. 升档要二次确认，降档不用：把写权限放出去是单向高风险动作。
 * 2. 菜单底部如实写明「范围由提示词约束 + 事后核对」，不宣称系统能强制阻止。
 * 3. 档位不持久化：`chat-store` 换话题 / 重载一律回到 `discuss`。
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

/** 四档各一枚 13px 线性图标：锁 / 文档 / 代码 / 开锁，随 currentColor 变色 */
function PermissionGlyph({ kind }: { kind: ChatPermission }) {
  return (
    <GlyphFrame>
      {kind === 'discuss' && (
        <>
          <rect x="3.2" y="7" width="9.6" height="6.6" rx="1.4" />
          <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7" />
        </>
      )}
      {kind === 'docs' && (
        <>
          <path d="M4 2.5h5.2L12 5.3v8.2H4z" />
          <path d="M9 2.5v3h3M6 8.5h4M6 10.8h4" />
        </>
      )}
      {kind === 'code' && (
        <>
          <path d="M5.8 5.2 2.5 8l3.3 2.8M10.2 5.2 13.5 8l-3.3 2.8M9.2 3.2 6.8 12.8" />
        </>
      )}
      {kind === 'all' && (
        <>
          <rect x="3.2" y="7" width="9.6" height="6.6" rx="1.4" />
          <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.6-.9" />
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

/** 四档单选面板。单独导出供 SSR 测「菜单里到底有哪几档」。 */
export function PermissionMenu({
  permission,
  onPick,
}: {
  permission: ChatPermission;
  onPick: (p: ChatPermission) => void;
}) {
  return (
    <PickerMenu label="写权限档位" widthClass="min-w-[230px]">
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

/** 升档二次确认条。文案随目标档位变化，不把「改文档」说成「全允许」。 */
export function PermissionConfirm({
  target,
  onCancel,
  onConfirm,
}: {
  target: ChatPermission;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <DangerConfirm
      message={
        <>
          切到「{chatPermissionLabel(target)}」后，Agent 可修改该范围内的项目文件，发言会自动改为串行。
          建议先提交或备份；范围由提示词约束，本轮结束后会核对实际改动。
        </>
      }
      confirmLabel={`我已了解，切到「${chatPermissionLabel(target)}」`}
      handlers={{ onConfirm, onCancel }}
    />
  );
}

/**
 * 触发器 + 下拉。默认「只讨论」，点开四档单选。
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
  /** 降档 / 切回只讨论：立即生效 */
  onChange: (p: ChatPermission) => void;
  /** 升档：先过二次确认 */
  onNeedConfirm: (p: ChatPermission) => void;
}) {
  const writing = canWriteFiles(permission);
  const label = chatPermissionLabel(permission);

  return (
    <PickerSelect
      ariaLabel={`写权限：${label}，点击选择档位`}
      title={writing ? `当前${label}；点这里可收回权限或调整范围` : '只读讨论；点这里可放开写权限'}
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
