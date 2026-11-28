/**
 * 消息气泡里的附件（历史消息，已落盘）。
 *
 * ## 为什么缩略图要「按需异步读」，而不是直接写 `<img src={path}>`
 *
 * 生产 CSP 是 `img-src 'self' data:`（见 `electron/main.ts`），`file://` 会被拦；
 * 而且把文件系统路径直接交给渲染层当 URL 用，等于开了一个不受控的本地读口。
 * 所以图片统一走 `chat:attachmentPreview`：主进程先验「这是本应用管理的附件」，
 * 再读成 `data:` URL 回来。
 *
 * ## 为什么读失败不报错
 *
 * 三种失败都是正常的：不是图片、超过预览上限、文件被用户在 Finder 里删了。
 * 界面退回「只显示文件名 + 尺寸」那一档即可 —— 弹一条红色横幅只会让用户
 * 以为整条消息坏了，而正文其实好好的。
 *
 * ## 每条只读一次
 *
 * `useEffect` 的依赖是 `path`，`loaded` 用 ref 挡住重复请求：
 * 消息流每次有新发言就会整列重渲，没有这道闸门时，一屏十几张图会
 * 每轮重读一遍磁盘（表现为「AI 说话时磁盘灯常亮」）。
 */
import { useEffect, useRef, useState } from 'react';
import type { ChatAttachmentRef } from '@zh/db';
import { getBridge } from './chat-bridge-types';
import { MAX_PREVIEW_BYTES, formatAttachmentSize } from './chat-attachments';
import { ComposerGlyph } from './composer-glyphs';

/** 一张历史图片：先占位，读到 data URL 后替换 */
function HistoryImage({ item }: { item: ChatAttachmentRef }) {
  const [url, setUrl] = useState<string | null>(null);
  const requested = useRef(false);

  useEffect(() => {
    if (requested.current) return;
    requested.current = true;
    // 超上限的图不请求：主进程也会拒，省一次 IPC 往返
    if (item.size > MAX_PREVIEW_BYTES) return;
    const bridge = getBridge();
    if (!bridge) return;
    let alive = true;
    void bridge.attachmentPreview({ path: item.path }).then((res) => {
      if (alive && typeof res === 'string') setUrl(res);
    });
    return () => {
      alive = false;
    };
  }, [item.path, item.size]);

  if (url) {
    return (
      <button
        type="button"
        className="block cursor-zoom-in rounded-md border border-zh-line bg-zh-card p-0 overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        title={`${item.name}（${formatAttachmentSize(item.size)}）· 点击用系统应用打开`}
        onClick={() => void getBridge()?.openAttachment({ path: item.path })}
      >
        <img src={url} alt={item.name} className="block max-h-56 max-w-full object-contain" />
      </button>
    );
  }

  // 无预览：与普通文件同一档展示（不区分「图但读不到」与「本来就不是图」）
  return <FileChip item={item} />;
}

/** 一个附件条目（非图片，或图片但没有预览） */
function FileChip({ item }: { item: ChatAttachmentRef }) {
  return (
    <button
      type="button"
      className="inline-flex max-w-[240px] items-center gap-1.5 rounded-md border border-zh-line bg-zh-card px-2 py-1.5 text-left cursor-pointer transition-colors hover:border-zh-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
      title={`${item.path}\n点击用系统应用打开`}
      onClick={() => void getBridge()?.openAttachment({ path: item.path })}
    >
      <ComposerGlyph kind={item.kind === 'image' ? 'image' : 'file'} />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[12px] text-zh-ink">{item.name}</span>
        <span className="block text-[10px] text-zh-ink-2">{formatAttachmentSize(item.size)}</span>
      </span>
    </button>
  );
}

/**
 * 一条消息下方的附件区。
 *
 * 没有附件时返回 null（**连容器都不渲染**）：`space-y` 的兄弟间距会把空的
 * flex 容器也算进去，凭空多出一段留白，整列消息会显得松垮。
 */
export function BubbleAttachments({ items }: { items: readonly ChatAttachmentRef[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {items.map((item) =>
        item.kind === 'image' ? (
          <HistoryImage key={item.path} item={item} />
        ) : (
          <FileChip key={item.path} item={item} />
        ),
      )}
    </div>
  );
}
