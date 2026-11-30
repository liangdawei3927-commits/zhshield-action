/**
 * 输入区小图标（13px 线性、`viewBox 16`、随 currentColor 变色）。
 *
 * 从 `ChatViews.tsx` 抽出：输入区的选择器（`MentionPicker.tsx`）与输入卡片
 * 都用这套笔画，留在一处才不会出现「同一个 @ 在两个控件里粗细不同」。
 * 不引图标库，换肤时自动跟文字一起变。
 */
import type { ReactNode } from 'react';

export type ComposerGlyphKind =
  | 'at'
  | 'all'
  | 'send'
  /** 讨论进行中的「暂停」：与 send 同尺寸同笔画，只换形状（同一颗按钮的两个状态） */
  | 'pause'
  | 'info'
  | 'chevron'
  | 'check'
  /** 附件入口的「+」、附件 chip 上的「✕」，以及缩略图/文件条目用的两个图标 */
  | 'plus'
  | 'image'
  | 'file'
  | 'close'
  /** 用户气泡下方三颗动作：复制 / 重新编辑 / 撤回（返回箭头） */
  | 'copy'
  | 'pencil'
  | 'undo';

/**
 * 13px 线性图标的公共外壳（`viewBox 16`、随 currentColor 变色）。
 *
 * 全项目所有手绘小图标都套这一层：`ComposerGlyph`、`PermissionGlyph`、
 * `ToolGlyph` 原本各写一份同样的 `<svg>` 属性，一改粗细就得改三处，
 * 且会被重复代码巡检判成 10 行重复区。只留骨架，笔画由调用方给。
 */
export function GlyphFrame({ children }: { children: ReactNode }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export function ComposerGlyph({ kind }: { kind: ComposerGlyphKind }) {
  return (
    <GlyphFrame>
      {kind === 'at' && (
        <>
          <circle cx="8" cy="8" r="2.3" />
          <path d="M10.3 8v1.4a2 2 0 0 0 3.9 0V8a6.2 6.2 0 1 0-2.5 5" />
        </>
      )}
      {kind === 'all' && (
        <>
          <circle cx="6" cy="5.5" r="1.9" />
          <path d="M2.6 12.4a3.4 3.4 0 0 1 6.8 0" />
          <circle cx="11.8" cy="6.2" r="1.4" />
          <path d="M10.6 10.4a2.9 2.9 0 0 1 4.1 2" />
        </>
      )}
      {kind === 'send' && (
        <>
          <path d="M14 2 7.2 8.8" />
          <path d="M14 2 9.4 14 7.2 8.8 2 6.6 14 2Z" />
        </>
      )}
      {kind === 'info' && (
        <>
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 7.3v3.8M8 4.9h.01" />
        </>
      )}
      {kind === 'chevron' && <path d="M4 6.5 8 10.5 12 6.5" />}
      {kind === 'check' && <path d="M3.2 8.6 6.4 11.8 12.8 4.6" />}
      {kind === 'image' && (
        <>
          <rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.4" />
          <circle cx="6.2" cy="6.6" r="1.1" />
          <path d="M3.2 11.6 6.8 8.9 9.4 10.6 11.2 9.2 13 10.8" />
        </>
      )}
      {kind === 'file' && (
        <>
          <path d="M9.2 2.6H4.6a1.2 1.2 0 0 0-1.2 1.2v8.4a1.2 1.2 0 0 0 1.2 1.2h6.8a1.2 1.2 0 0 0 1.2-1.2V5.4Z" />
          <path d="M9.2 2.6v2.8h2.8" />
        </>
      )}
      {kind === 'close' && <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />}
      {kind === 'plus' && (
        <>
          <path d="M8 3.4v9.2" />
          <path d="M3.4 8h9.2" />
        </>
      )}
      {/* 复制：前后两张叠在一起的文稿 */}
      {kind === 'copy' && (
        <>
          <rect x="5.6" y="5.6" width="7.6" height="7.6" rx="1.5" />
          <path d="M10.4 5.6V4.2A1.5 1.5 0 0 0 8.9 2.7H4.2A1.5 1.5 0 0 0 2.7 4.2v5.1a1.5 1.5 0 0 0 1.5 1.5h1.4" />
        </>
      )}
      {/* 铅笔：斜置的笔杆 + 笔尖收口，「重新编辑」的通用符号 */}
      {kind === 'pencil' && (
        <>
          <path d="M11.3 2.4a1.6 1.6 0 0 1 2.3 2.3L4.9 13.4 2.2 14l.6-2.7Z" />
          <path d="M9.9 3.8 12.2 6.1" />
        </>
      )}
      {/* 撤回：往左回的箭头，读作「把这句话收回来」 */}
      {kind === 'undo' && (
        <>
          <path d="M6.2 3.2 2.6 6.7 6.2 10.2" />
          <path d="M2.8 6.7h6.1a3.6 3.6 0 0 1 3.6 3.6v.3a3.6 3.6 0 0 1-3.6 3.6H6.4" />
        </>
      )}
      {/* 暂停：两根竖条，实心 —— 它是「现在停下」的动作，比线框更笃定 */}
      {kind === 'pause' && (
        <>
          <rect x="5" y="3.4" width="2.2" height="9.2" rx="0.8" fill="currentColor" stroke="none" />
          <rect
            x="8.8"
            y="3.4"
            width="2.2"
            height="9.2"
            rx="0.8"
            fill="currentColor"
            stroke="none"
          />
        </>
      )}
    </GlyphFrame>
  );
}
