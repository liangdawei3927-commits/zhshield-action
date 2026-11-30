/**
 * 输入区的会话模式选择器（交流 / 辩论 / 反驳 / 执行）。
 *
 * ## 为什么从「一排胶囊」改成「一个按钮 + 下拉」
 *
 * 原先四档并排成四颗 24px 胶囊（`ModeSwitch`），常驻占位。用户 2026-11-28 的
 * 要求是「改成和左边按钮组一样的模式，点击展开选择」—— 也就是和写权限、
 * 让谁回答同一种交互：一枚触发器显示当前档，点开才浮出单选菜单。
 *
 * 四档并排在窄窗口会折行把输入卡片顶高，而「切模式」本身是低频动作；
 * 收敛成下拉后工具行更整齐，也和旁边两个选择器的手感一致。
 *
 * ## 复用 picker-shell
 *
 * 浮层外观、`menuitemradio` 行、勾号、点面板外 / Esc 关闭，全部来自
 * `picker-shell`：三个选择器共用一份，改一处三处一起变，不会被重构巡检判成重复区。
 *
 * 单独导出 `SessionModeMenu` 供 SSR 断言「菜单里到底有哪几档」——展开态
 * 在静态渲染里渲不出来。
 */
import { PickerMenu, PickerRow, PickerSelect } from './picker-shell';
import { BRAND_PILL_TONE } from './pill-tone';
import {
  CHAT_SESSION_MODES,
  chatModeHint,
  chatModeLabel,
  type ChatSessionMode,
} from './chat-session-mode';

/** 触发器：与写权限 / 让谁回答同高 24px 胶囊；当前档常亮品牌浅底 */
const TRIGGER =
  'inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 text-[11px] font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300';

/** 悬停说明：写档额外交代「本轮串行执行」，因为它改变的是耗时而不是结论 */
function modeHintText(mode: ChatSessionMode, writing: boolean): string {
  return writing ? `${chatModeHint(mode)}（允许修改文件时本轮强制串行执行）` : chatModeHint(mode);
}

/** 五档单选面板。单独导出供 SSR 测「菜单里到底有哪几档」。 */
export function SessionModeMenu({
  mode,
  writing,
  onPick,
}: {
  mode: ChatSessionMode;
  writing: boolean;
  onPick: (m: ChatSessionMode) => void;
}) {
  return (
    <PickerMenu label="会话模式" align="right" widthClass="min-w-[210px]">
      {CHAT_SESSION_MODES.map((m) => (
        <PickerRow
          key={m}
          checked={m === mode}
          onPick={() => onPick(m)}
          label={chatModeLabel(m)}
          hint={modeHintText(m, writing)}
        />
      ))}
    </PickerMenu>
  );
}

/**
 * 触发器 + 下拉。默认交流，点开五档单选。
 *
 * 选中一项即收起；升档到执行时把「抬权限」交给上层（`onMode` 里做），
 * 本组件只负责把选择抛出去。
 */
export function SessionModePicker({
  mode,
  writing,
  onMode,
}: {
  mode: ChatSessionMode;
  /** 是否已放开写权限：只影响悬停说明里的「本轮串行」提示 */
  writing: boolean;
  onMode: (m: ChatSessionMode) => void;
}) {
  const label = chatModeLabel(mode);
  return (
    <PickerSelect
      ariaLabel={`会话模式：${label}，点击选择`}
      title={`当前${label}；点这里切换交流 / 辩论 / 反驳 / 执行`}
      className={`${TRIGGER} ${BRAND_PILL_TONE}`}
      triggerContent={() => <>{label}</>}
      menu={(close) => (
        <SessionModeMenu
          mode={mode}
          writing={writing}
          onPick={(m) => {
            close();
            onMode(m);
          }}
        />
      )}
    />
  );
}
