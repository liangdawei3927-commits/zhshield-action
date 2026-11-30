/**
 * 草稿附件的大图浮层（用户 2026-11-30：「点击无法查看」）。
 *
 * ## 锁的是什么
 *
 * 缩略图只有 32px，选图时根本看不出「是不是那一张」；而草稿还没发出去，
 * 也没法从消息区回看。所以点开大图是这一步**唯一**能自证的方式。
 * 原来那枚缩略图是个裸 `<img>`（没有 onClick、也不是按钮），点它毫无反应 ——
 * 这类「看着像能点、点了没动静」的缺陷不会被类型检查抓到，只能靠断言。
 *
 * ## 为什么在 node 环境用 SSR 断言
 *
 * 本仓没有 jsdom / testing-library（vitest environment 全局是 `node`），
 * 所以这里验的是**可点性结构**（是 `<button>`、带 aria-label、带放大光标）
 * 与浮层里的内容，而不是真实点击。真实点击的手感由 e2e 覆盖。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AttachmentPreview } from '../agent-chat/AttachmentPreview';
import type { PendingAttachment } from '../agent-chat/chat-attachments';

const IMAGE: PendingAttachment = {
  name: '设计稿.png',
  path: '/Users/me/Desktop/设计稿.png',
  size: 3 * 1024 * 1024,
  kind: 'image',
  previewUrl: 'data:image/png;base64,AAA',
};

/** 超过 4 MB：主进程不出预览，浮层要退回「说明为什么看不到」 */
const NO_PREVIEW: PendingAttachment = {
  name: '超清原图.png',
  path: '/Users/me/Desktop/超清原图.png',
  size: 30 * 1024 * 1024,
  kind: 'image',
};

function html(item: PendingAttachment | null): string {
  return renderToStaticMarkup(<AttachmentPreview item={item} onClose={() => {}} />);
}

/**
 * 最外层容器（全屏遮罩那一层）的 class。
 *
 * 不能对全文搜 `items-center`：内层 `figure` / `figcaption` 本来就该水平居中，
 * 那样断言会把「图注居中」误判成「浮层居中」。
 */
function outerClasses(h: string): string {
  return /<div class="([^"]*)"/.exec(h)?.[1] ?? '';
}

describe('草稿附件：大图浮层', () => {
  it('没有选中任何附件时整块不渲染', () => {
    expect(html(null)).toBe('');
  });

  it('有大图时把 data URL 铺出来，并标明是对话框', () => {
    const h = html(IMAGE);
    expect(h).toContain('role="dialog"');
    expect(h).toContain('aria-label="预览附件 设计稿.png"');
    expect(h).toContain('src="data:image/png;base64,AAA"');
    // 大图要能看清细节：限定高度但不裁切（object-contain，不是 cover）
    expect(h).toContain('object-contain');
    expect(h).toContain('max-h-[70vh]');
  });

  it('贴页面上方而不是居中（看图时要留住下方输入框的上下文）', () => {
    const outer = outerClasses(html(IMAGE));
    expect(outer).toContain('items-start');
    expect(outer).not.toContain('items-center');
    // 遮罩仍要铺满全屏：贴顶不等于缩成一条
    expect(outer).toContain('fixed');
    expect(outer).toContain('inset-0');
  });

  it('面板让开页头（标题栏 + 分类导航），不压住导航栏', () => {
    const h = html(IMAGE);
    // 高度从 index.css 的两个变量来，导航栏改高时这里自动跟随
    expect(h).toContain('--zh-header-title-h');
    expect(h).toContain('--zh-header-nav-h');
  });

  it('给出文件名、尺寸与关闭入口', () => {
    const h = html(IMAGE);
    expect(h).toContain('设计稿.png');
    expect(h).toContain('3.0 MB');
    expect(h).toContain('aria-label="关闭预览"');
  });

  it('图太大没有预览时，说明原因而不是留一片空白', () => {
    const h = html(NO_PREVIEW);
    expect(h).toContain('无法在这里预览');
    // 不能把「没有大图」渲染成一张裂图
    expect(h).not.toContain('<img');
    // 仍要给出后续可行的办法
    expect(h).toContain('系统应用');
  });
});
