/**
 * Agent 竖栏（72px）栏头的底边线，必须与右面群聊栏「群聊（n）」那行的底边线**在同一条水平线**上。
 *
 * 用户原话：「在 Agent 下面加一条横线和右面群组的横线对齐」。
 * 对齐不是靠写死一个像素值，而是两栏栏头由**同一个常量**推导高度：
 * `agent-chat/panel-header.ts` 的 `PANEL_HEADER`（定高 `h-11` + `border-b`）。
 *
 * ⚠️ 规格已变更（2026-11-25）：上一版契约是「上下各一份 py-* + 24px 内容行」，
 * 那个方案在四栏一起看时算出了 48/44/44/40 四种高度，已整体换成定高常量。
 * 本文件跟着改成锁「同一个 h-11 token，且都不自带 py-*」，否则会留下一条
 * 永远红的旧断言（红着的守卫等于没有守卫）。
 *
 * node 环境无 DOM，用 `renderToStaticMarkup` 做结构断言。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderRail } from '../agent-chat/ProviderRail';
import { GroupSidebar } from '../agent-chat/GroupSidebar';

const railHtml = renderToStaticMarkup(
  <ProviderRail providersInGroup={[]} channels={[]} disabled={false} onAddProvider={() => {}} />,
);

const groupHtml = renderToStaticMarkup(
  <GroupSidebar
    groups={[]}
    activeGroupId={null}
    loading={false}
    onSelectGroup={() => {}}
    onCreateGroup={() => {}}
    onRemoveGroup={() => {}}
  />,
);

/** 取第一个带底边线的元素 class —— 两栏的栏头都是「一行内容 + border-b」 */
function headerClass(html: string): string {
  const m = html.match(/class="([^"]*border-b[^"]*)"/);
  expect(m, '栏头缺少 border-b，两条横线无从对齐').not.toBeNull();
  return m![1]!;
}

describe('Agent 栏头与群聊栏头对齐', () => {
  it('Agent 栏自己有一条底边线（不是靠右栏的线延伸过来）', () => {
    expect(headerClass(railHtml)).toContain('border-b');
    expect(railHtml).toContain('>Agent<');
  });

  it('两栏栏头都用定高 token h-11，且都不自带 py-*', () => {
    for (const [where, html] of [
      ['Agent 栏', railHtml],
      ['群聊栏', groupHtml],
    ] as const) {
      const cls = headerClass(html);
      expect(cls, `${where}栏头没走 PANEL_HEADER 的定高`).toMatch(/\bh-11\b/);
      // 自带 py-* 会把 h-11 撑开（content-box），两栏就算同一常量也会错位
      expect(cls, `${where}栏头仍自带上下内边距`).not.toMatch(/\bpy-[\w.]/);
    }
  });

  it('两栏栏头的内容行都是 24px（h-6），总高度自然相同', () => {
    // Agent 栏：label 自身撑 24px；群聊栏：那行 24px 来自「新建群聊」按钮（w-6 h-6）
    expect(railHtml).toMatch(/class="[^"]*\bh-6\b[^"]*"[^>]*>Agent</);
    expect(groupHtml).toMatch(/class="[^"]*\bw-6 h-6\b[^"]*"/);
  });

  it('列表在独立滚动容器里，栏头不跟着内容滚走', () => {
    const scrollAt = railHtml.indexOf('overflow-y-auto');
    expect(scrollAt).toBeGreaterThan(-1);
    // 栏头（含 border-b）必须排在滚动容器之前，否则滚动时横线会一起消失
    expect(railHtml.indexOf('border-b')).toBeLessThan(scrollAt);
  });
});
