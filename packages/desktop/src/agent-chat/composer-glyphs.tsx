/**
 * 输入区小图标（13px 线性、`viewBox 16`、随 currentColor 变色）。
 *
 * 从 `ChatViews.tsx` 抽出：输入区的选择器（`MentionPicker.tsx`）与输入卡片
 * 都用这套笔画，留在一处才不会出现「同一个 @ 在两个控件里粗细不同」。
 * 不引图标库，换肤时自动跟文字一起变。
 */
import type { ReactNode } from 'react';

export type ComposerGlyphKind = 'at' | 'all' | 'send' | 'info' | 'chevron' | 'check';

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
    </GlyphFrame>
  );
}
