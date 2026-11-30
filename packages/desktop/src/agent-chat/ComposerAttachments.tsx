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
import { BRAND_PILL_TONE } from './pill-tone';

/**
 * ＋ 号入口：24px 圆形，与工具行其它胶囊同高。
 *
 * 底色与描边**跟输入框那三颗胶囊（权限 / @ / 并发）一致**（`BRAND_PILL_TONE` 的品牌浅底
 * + 品牌描边）——用户 2026-11-30 要求「下面群里的输入框左下角的 + 号按钮改成和输入框其它
 * 三个按钮一样的背景色外圈」。原先它用中性底（`bg-zh-panel`）刻意区分「动作」与「状态」，
 * 但并排看就是一颗灰点与三颗浅底胶囊不一族；现在统一成同一套品牌浅底，整行读起来是一组。
 * 开合文件选择框仍只是普通悬停反馈，不改变「它是动作」这层语义。
 */
const ATTACH_BTN =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border cursor-pointer transition-colors ' +
  `${BRAND_PILL_TONE} ` +
  'disabled:cursor-not-allowed disabled:opacity-50 ' +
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

/**
 * 一枚已选附件：图片给缩略图，其它给文件名 + 尺寸
 *
 * ## 缩略图为什么必须可点
 *
 * 缩略图只有 32px，看不清「选的是不是那一张」；而草稿还没发出去，
 * 用户没法从消息区回头看。点开看大图是这一步唯一能自证的方式
 * （用户 2026-11-30 报「点击无法查看」）。
 *
 * 点的是**缩略图本身**，不是整枚 chip：chip 右侧还有「✕」，
 * 整块可点会让「想删却看起了图」变成常见误操作。
 */
function AttachmentChip({
  item,
  outsideProject,
  onRemove,
  onPreview,
}: {
  item: PendingAttachment;
  outsideProject: boolean;
  onRemove: () => void;
  /** 点缩略图：打开大图浮层（由页面层渲染，见 AttachmentPreview） */
  onPreview: (item: PendingAttachment) => void;
}) {
  const size = formatAttachmentSize(item.size);
  return (
    <span
      className="group inline-flex max-w-[220px] items-center gap-1.5 rounded-md border border-zh-line bg-zh-panel py-1 pl-1 pr-1.5"
      title={`${item.name}（${size}）${
        outsideProject ? '\n该文件在项目目录之外，Agent 可能读不到它' : ''
      }`}
    >
      {item.previewUrl ? (
        <button
          type="button"
          className="shrink-0 cursor-zoom-in overflow-hidden rounded border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
          aria-label={`预览附件 ${item.name}`}
          title={`${item.name}（${size}）· 点击看大图`}
          onClick={() => onPreview(item)}
        >
          <img src={item.previewUrl} alt="" className="block h-8 w-8 rounded object-cover" />
        </button>
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-zh-card text-zh-ink-2">
          <ComposerGlyph kind={item.kind === 'image' ? 'image' : 'file'} />
        </span>
      )}
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[11px] text-zh-ink">{item.name}</span>
        <span className="block text-[10px] text-zh-ink-2">
          {size}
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
  onPreview,
}: {
  attachments: readonly PendingAttachment[];
  projectPath?: string | null;
  onRemove: (path: string) => void;
  onPreview: (item: PendingAttachment) => void;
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
          onPreview={onPreview}
        />
      ))}
    </div>
  );
}
