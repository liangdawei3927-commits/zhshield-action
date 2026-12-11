/**
 * 输入区的会话模式选择器：**一枚触发器回显当前档 + 点开五档单选**。
 *
 * ## 为什么从「强度三段常驻 + 执行小下拉」收回成一枚（2026-12-08 用户决定）
 *
 * 三段常驻是 2026-12-07 按「按钮要变」做的：把交流 / 辩论 / 反驳摆成一段
 * 常驻分段开关。实际用下来有两个问题：一是输入行里已经有 ＋附件 / 写权限 /
 * 让谁回答三枚同形态的「触发器 + 菜单」，模式这块是唯一的形状例外，四次
 * 常驻元素在那排里造成视觉疲劳；二是手动切档本来就是低频兜底动作 ——
 * 自动升级（`discussion-escalate` 的 debate→rebut）与收敛后转流水线覆盖了
 * 常见路径，常驻三段是在为一个很少手动碰的开关长期占位。
 *
 * 收回成一枚后，**当前档由触发器文字回显**（「辩论」「流水线」），比
 * 「三段里哪一段高亮」更直接；五档说明也从只挂在 `title` 悬停上，变成菜单里
 * 常显的副标题 —— 触屏与不悬停时也读得到。
 *
 * ## 五档分两组
 *
 * 交流 / 辩论 / 反驳 是同一条「讨论强度」轴，执行 / 流水线 是另一条轴
 * （会改文件、要抬写权限）。放进同一个菜单必须用分隔线与小标题隔开：
 * 误点「执行」的代价不是换个说话方式，是改工作区。
 *
 * ## 复用 picker-shell
 *
 * 触发器外观、`menuitemradio` 行、勾号、点面板外 / Esc 关闭，全部来自
 * `picker-shell`，与写权限 / 让谁回答同一手感。
 *
 * 单独导出 `SessionModeMenu` 供 SSR 断言「菜单里到底有哪几档」—— 展开态在
 * 静态渲染里渲不出来。
 */
import { PickerMenu, PickerRow, PickerSelect } from './picker-shell';
import { BRAND_PILL_TONE } from './pill-tone';
import { chatModeHint, chatModeLabel, type ChatSessionMode } from './chat-session-mode';

/** 讨论三档（常驻菜单第一组）：交流 → 辩论 → 反驳，越往后越苛 */
const DISCUSSION: readonly ChatSessionMode[] = ['exchange', 'debate', 'rebut'];
/** 流水线（第二组）：会改文件，与讨论不同轴 */
const WRITING: readonly ChatSessionMode[] = ['pipeline'];

/** 触发器：与写权限 / 让谁回答同高 24px 胶囊 */
const TRIGGER =
  'inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 text-[11px] font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300';

/** 组标题：菜单内的小字分组，避免讨论档与写档混成一个列表 */
const GROUP_LABEL = 'px-2 pt-1 pb-0.5 text-[10px] font-medium text-zh-ink-2';

/** 悬停说明：写档额外交代「本轮串行执行」，因为它改变的是耗时而不是结论 */
function modeHintText(mode: ChatSessionMode, writing: boolean): string {
  return writing ? `${chatModeHint(mode)}（允许修改文件时本轮强制串行执行）` : chatModeHint(mode);
}

/** 一组单选行 */
function ModeRows({
  modes,
  mode,
  writing,
  onPick,
}: {
  modes: readonly ChatSessionMode[];
  mode: ChatSessionMode;
  writing: boolean;
  onPick: (m: ChatSessionMode) => void;
}) {
  return (
    <>
      {modes.map((m) => (
        <PickerRow
          key={m}
          checked={m === mode}
          onPick={() => onPick(m)}
          label={chatModeLabel(m)}
          hint={modeHintText(m, writing)}
          // 说明本身就以档名开头（「辩论：各自立论…」），默认拼法会读成「辩论：辩论：…」
          ariaLabel={modeHintText(m, writing)}
        />
      ))}
    </>
  );
}

/** 四档单选面板：讨论三档 + 分隔线 + 流水线。单独导出供 SSR 测「菜单里有哪几档」。 */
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
    <PickerMenu label="会话模式" align="right" widthClass="min-w-[260px]">
      <span className={GROUP_LABEL}>讨论（只出结论，不改文件）</span>
      <ModeRows modes={DISCUSSION} mode={mode} writing={writing} onPick={onPick} />
      <span className="my-0.5 h-px bg-zh-line" role="separator" />
      <span className={GROUP_LABEL}>流水线（会修改文件）</span>
      <ModeRows modes={WRITING} mode={mode} writing={writing} onPick={onPick} />
    </PickerMenu>
  );
}

/**
 * 会话模式：一枚触发器回显当前档，点开是五档单选。
 *
 * 触发器在写档（执行 / 流水线）时点亮品牌色 —— 那两档会改文件，和写权限
 * 胶囊的着色纪律一致：能改文件这件事要在余光里看得见。讨论三档走中性色。
 *
 * 本组件只负责把选择经 `onMode` 抛出去；抬权限等副作用在 `onMode` 里做。
 */
export function SessionModePicker({
  mode,
  writing,
  onMode,
}: {
  mode: ChatSessionMode;
  /** 是否已放开写权限：只影响菜单里的「本轮串行」提示 */
  writing: boolean;
  onMode: (m: ChatSessionMode) => void;
}) {
  const isWriting = WRITING.includes(mode);
  return (
    <PickerSelect
      ariaLabel={`会话模式：${chatModeLabel(mode)}，点击选择`}
      title={modeHintText(mode, writing)}
      className={`${TRIGGER} ${isWriting ? BRAND_PILL_TONE : 'border-zh-line text-zh-ink-2 hover:bg-zh-panel'}`}
      triggerContent={() => <>{chatModeLabel(mode)}</>}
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
