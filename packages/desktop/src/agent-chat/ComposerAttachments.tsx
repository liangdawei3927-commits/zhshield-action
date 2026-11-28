/**
 * 输入框的附件区（＋ 号入口 + 已选附件条）。
 *
 * ## 为什么单独成文件而不是塞进 `ChatViews.tsx`
 *
 * `ChatViews.tsx` 已经是 440 行的「消息区长什么样」，再加两块附件 UI 会把它推过
 * 重构门禁的文件阈值；而这两块（选文件入口 + 已选附件条）的变更动机是
 * 「附件怎么选、怎么显示」，与消息气泡、栏头无关。
 *
 * ## 只有一个「＋」，不分图片 / 文件
 *
 * 分成「图片」「文件」两枚按钮要用户先做一次分类判断，而分类的结果对程序
 * 毫无影响 —— 图片与文件走的是同一条链路（拷副本、给路径、Agent 自己读）。
 * 用户点 ＋ 时想的是「我要发个东西」，不是「我要发的是哪一类」。
 * 对话框因此也不加类型过滤：桌面、下载、文稿都在左侧栏，任何文件都能选。
 *
 * ## 已选附件为什么在文本框**上方**
 *
 * 输入框是「还没发出去的内容」，附件与正文同属这份草稿，所以同框；
 * 放在文本框上方是因为正文可能很长，下方会被工具行挤成看不见的角落。
 */
import type { PendingAttachment } from './chat-attachments';
import { formatAttachmentSize, isOutsideProject } from './chat-attachments';
import { ComposerGlyph } from './composer-glyphs';

/**
 * ＋ 号入口：24px 圆形，与工具行其它胶囊同高。
 *
 * 底色用**中性色**（`bg-zh-panel`），不用品牌浅底：它是**动作**（打开文件选择框），
 * 不是「当前选了什么」的状态。状态类胶囊（权限 / @ / 并发）都是品牌浅底 + `aria-pressed`，
 * 两者的语义差别不该靠颜色去猜 —— 但也不能真的留白：白底描边圆点在整行浅底胶囊里
 * 看着像「禁用项」，给一层中性填充才读得出它是可点的。
 */
const ATTACH_BTN =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-zh-line ' +
  'bg-zh-panel text-zh-ink-2 cursor-pointer transition-colors ' +
  'hover:border-zh-strong hover:bg-zh-line hover:text-zh-ink disabled:cursor-not-allowed disabled:opacity-50 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300';

/**
 * 「＋」入口。
 *
 * 选择期间置灰（`picking`）：原生对话框是模态的，用户连点两次会叠出两个对话框，
 * 而第二次选完的结果会把第一次的挤掉 —— 表现为「我明明选了两批，只剩一批」。
 */
export function AttachButton({
  picking,
  disabled,
  onPick,
}: {
  picking: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={ATTACH_BTN}
      disabled={disabled || picking}
      title="添加附件（图片或文件，Agent 会按路径自己读取）"
      aria-label="添加附件"
      onClick={onPick}
    >
      <ComposerGlyph kind="plus" />
    </button>
  );
}

/** 一枚已选附件：图片给缩略图，其它给文件名 + 尺寸 */
function AttachmentChip({
  item,
  outsideProject,
  onRemove,
}: {
  item: PendingAttachment;
  outsideProject: boolean;
  onRemove: () => void;
}) {
  return (
    <span
      className="group inline-flex max-w-[220px] items-center gap-1.5 rounded-md border border-zh-line bg-zh-panel py-1 pl-1 pr-1.5"
      title={`${item.name}（${formatAttachmentSize(item.size)}）${
        outsideProject ? '\n该文件在项目目录之外，Agent 可能读不到它' : ''
      }`}
    >
      {item.previewUrl ? (
        <img src={item.previewUrl} alt="" className="h-8 w-8 shrink-0 rounded object-cover" />
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-zh-card text-zh-ink-2">
          <ComposerGlyph kind={item.kind === 'image' ? 'image' : 'file'} />
        </span>
      )}
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[11px] text-zh-ink">{item.name}</span>
        <span className="block text-[10px] text-zh-ink-2">
          {formatAttachmentSize(item.size)}
          {outsideProject ? ' · 项目外' : ''}
        </span>
      </span>
      <button
        type="button"
        className="ml-0.5 shrink-0 rounded p-0.5 text-zh-ink-2 hover:bg-zh-card hover:text-danger-700 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        aria-label={`移除附件 ${item.name}`}
        onClick={onRemove}
      >
        <ComposerGlyph kind="close" />
      </button>
    </span>
  );
}

/**
 * 已选附件条（草稿态）。
 *
 * 没有附件时**整块不渲染**：留一条空行会把输入卡片凭空顶高 40px，
 * 而附件是低频动作，平时不该占位。
 */
export function AttachmentStrip({
  attachments,
  projectPath,
  onRemove,
}: {
  attachments: readonly PendingAttachment[];
  projectPath?: string | null;
  onRemove: (path: string) => void;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 px-3 pt-2" aria-label="待发送附件">
      {attachments.map((item) => (
        <AttachmentChip
          key={item.path}
          item={item}
          outsideProject={isOutsideProject(item.path, projectPath)}
          onRemove={() => onRemove(item.path)}
        />
      ))}
    </div>
  );
}
