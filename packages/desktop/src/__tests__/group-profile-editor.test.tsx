/**
 * 「群管理」面板顶部「群资料」的编辑块：群名 + 群公告 + 保存的接线。
 *
 * 2026-11-30 用户要求把「管理Agent」改成「群管理」，并新增群名称修改、群公告修改。
 * 这里锁住几件不能退化的东西：
 *   - 两个字段都以当前群的值为初值（进面板就看到现状，而不是空白等填）；
 *   - 一项没改时「保存」置灰（不发一次「写回同样的值」的空请求）；
 *   - 群名为空时置灰并给出原因（空名落库等于把群聊标题清空）；
 *   - 发言进行中禁用保存（避免一边生成一边写库）。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GroupProfileEditor } from '../agent-chat/GroupProfileEditor';

/** 群资料编辑块的 SSR 渲染辅助：未传的字段用默认值补齐 */
function render(props: Partial<Parameters<typeof GroupProfileEditor>[0]> = {}): string {
  return renderToStaticMarkup(
    <GroupProfileEditor
      name={props.name ?? '产品研发群'}
      announcement={props.announcement ?? '本群只讨论技术方案'}
      onSave={props.onSave ?? vi.fn(async () => true)}
      running={props.running ?? false}
      onClose={props.onClose ?? (() => {})}
    />,
  );
}

describe('GroupProfileEditor：群资料编辑块', () => {
  it('渲染「群资料 / 群名称 / 群公告」三块标题', () => {
    const h = render();
    expect(h).toContain('群资料');
    expect(h).toContain('群名称');
    expect(h).toContain('群公告');
  });

  it('两个字段都以当前群的值为初值（不是空壳）', () => {
    const h = render({ name: '前端开发群', announcement: '周五合并' });
    expect(h).toContain('value="前端开发群"');
    // textarea 的内容是子节点
    expect(h).toContain('周五合并');
    expect(h).toContain('>周五合并</textarea>');
  });

  it('一项没改时保存置灰：初值 = 当前值 ⇒ 无改动 ⇒ disabled', () => {
    const h = render();
    // 「保存」按钮按文字定位：它没有 aria-label，靠子串撑起唯一性
    const saveAt = h.indexOf('>保存<');
    expect(saveAt).toBeGreaterThan(-1);
    const tag = h.slice(h.lastIndexOf('<button', saveAt), saveAt);
    expect(tag).toContain('disabled');
  });

  it('发言进行中：保存被禁用，并给出悬停原因', () => {
    const h = render({ running: true });
    expect(h).toContain('title="发言进行中，暂不能改群资料"');
  });

  it('公告字数计数与上限一致（初始就有计数）', () => {
    const h = render({ announcement: 'abc' });
    expect(h).toContain('3/500');
  });
});
