/**
 * 草稿附件的看图浮层（输入框缩略图点开后的大图）。
 *
 * ## 为什么需要这一层，而气泡里的图不需要
 *
 * 气泡里的图已经发出去了，点它想看的是「用系统应用打开原图」——
 * 那是 `openAttachment`（`MessageAttachments.tsx`）。
 * 但**草稿态**的图还没发，用户点它是为了核对「我选的这张对不对」：
 * 发送前既要看清内容，又不想离开页面、更不想先发出去。
 * 直接调 `openAttachment` 满足不了这点 —— 它把图甩给系统预览程序，
 * 焦点跑到别的应用上，回来还得关掉，核对成本极高。
 *
 * ## 为什么贴页面顶部而不是居中
 *
 * 看图的目的常常是「对照上面的内容再改下面的字」。居中会正好压住消息区
 * 与输入框，等于逼用户先关掉弹层再动笔；贴顶则留住了下方全部上下文。
 * 遮罩仍铺满全屏（点空白处关闭），只是面板靠上。
 *
 * ## 为什么挂在页面根节点
 *
 * 输入卡片是 `Bounce`，带 `transform` —— `fixed` 后代会被它当成新的包含块，
 * 于是「全屏遮罩」只盖住那张卡片。与 `GroupEditorDialog` 同一条约束
 * （见 `chat-page-center.tsx` 的注释），故本组件由页面层渲染。
 *
 * ## 为什么没有大图时只给文件名
 *
 * 超过 `MAX_PREVIEW_BYTES` 的图主进程就不出预览了（base64 后会把渲染进程压垮），
 * 这不是错误。此时退回「文件条目」那一档，并说明可以发送后用系统应用打开。
 */
import type { PendingAttachment } from './chat-attachments';
import { MAX_PREVIEW_BYTES, formatAttachmentSize } from './chat-attachments';
import { ComposerGlyph } from './composer-glyphs';
import { ModalShell } from '../components/ui/ModalShell';

export interface AttachmentPreviewProps {
  /** 正在看的那一枚；null = 不显示（整块不渲染） */
  item: PendingAttachment | null;
  onClose: () => void;
}

/**
 * 面板往下让开页面顶部（标题栏 40px + 分类导航 60px）。
 *
 * 遮罩仍铺满整窗（`fixed inset-0`），但面板要落在**内容区**的上方正中心 ——
 * 顶在最上沿会正好压住导航栏，用户一边看图一边想换页面时会发现自己点不到。
 * 高度取自 `index.css` 里的两个变量，导航栏改高时这里自动跟上。
 */
const TOP_OFFSET =
  'mt-[calc(var(--zh-header-title-h)+var(--zh-header-nav-h)+8px)]';

export function AttachmentPreview({ item, onClose }: AttachmentPreviewProps) {
  if (!item) return null;
  const size = formatAttachmentSize(item.size);
  return (
    <ModalShell
      ariaLabel={`预览附件 ${item.name}`}
      align="top"
      onDismiss={onClose}
      // 大图浮层的面板本身不设底色内边距：看图时任何多余边框都是在挤像素
      panelClass={`w-auto max-w-[min(92vw,1100px)] bg-transparent p-0 shadow-none ${TOP_OFFSET}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <figure className="m-0 flex flex-col items-center gap-2">
        {item.previewUrl ? (
          <img
            src={item.previewUrl}
            alt={item.name}
            className="block max-h-[70vh] max-w-full rounded-xl border border-zh-line bg-zh-card object-contain shadow-2xl"
          />
        ) : (
          <div className="flex max-w-[520px] flex-col items-center gap-2 rounded-xl border border-zh-line bg-zh-card px-6 py-8 text-center">
            <ComposerGlyph kind={item.kind === 'image' ? 'image' : 'file'} />
            <p className="m-0 text-[13px] text-zh-ink">这张图太大，无法在这里预览</p>
            <p className="m-0 text-[12px] text-zh-ink-2">
              超过 {formatAttachmentSize(MAX_PREVIEW_BYTES)} 的图片不出预览（会把界面拖卡）。
              发送之后可以在消息里点开，用系统应用看原图。
            </p>
          </div>
        )}

        {/* 文件名与尺寸落在图下方而不是叠在图上：叠字在浅色截图上根本读不出来 */}
        <figcaption className="flex max-w-full items-center gap-2 rounded-full bg-zh-card/95 px-3 py-1.5 shadow-lg">
          <span className="truncate text-[12px] text-zh-ink">{item.name}</span>
          <span className="shrink-0 text-[11px] text-zh-ink-2">{size}</span>
          <button
            type="button"
            className="shrink-0 cursor-pointer rounded-full p-1 text-zh-ink-2 hover:bg-zh-line hover:text-zh-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
            aria-label="关闭预览"
            onClick={onClose}
          >
            <ComposerGlyph kind="close" />
          </button>
        </figcaption>
      </figure>
    </ModalShell>
  );
}
