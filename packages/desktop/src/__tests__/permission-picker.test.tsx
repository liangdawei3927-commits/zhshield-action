/**
 * 写权限下拉的视觉/结构规格（2026-11-25 晚）。
 *
 * 用户要的形态是「默认只讨论，点开后能选改文档 / 改代码 / 全允许」，
 * 不是两档 toggle。SSR 渲不出点击后的展开态，故把菜单与确认条单独导出测。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PermissionConfirm,
  PermissionMenu,
  PermissionPicker,
} from '../agent-chat/PermissionPicker';
import type { ChatPermission } from '../agent-chat/chat-permission';

const trigger = (permission: ChatPermission) =>
  renderToStaticMarkup(
    <PermissionPicker permission={permission} onChange={() => {}} onNeedConfirm={() => {}} />,
  );

const menu = (permission: ChatPermission) =>
  renderToStaticMarkup(<PermissionMenu permission={permission} onPick={() => {}} />);

const confirm = (target: ChatPermission) =>
  renderToStaticMarkup(
    <PermissionConfirm target={target} onCancel={() => {}} onConfirm={() => {}} />,
  );

describe('触发器：默认收起', () => {
  it('discuss 显示「只讨论」，不渲染菜单，也不是危险色', () => {
    const h = trigger('discuss');
    expect(h).toContain('写权限：只讨论，点击选择档位');
    expect(h).toContain('aria-haspopup="menu"');
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain('aria-pressed="false"');
    // 中性态不再是卡片同色底：与管理Agent同款品牌浅底（2026-11-26 用户要求）
    expect(h).toContain('border-brand-200 bg-brand-50 text-brand-700');
    expect(h).not.toContain('role="menu"');
    expect(h).not.toContain('bg-danger-50');
  });

  it('三档写档都换成危险色常亮、aria-pressed=true', () => {
    for (const [p, label] of [
      ['docs', '改文档'],
      ['code', '改代码'],
      ['all', '全允许'],
    ] as const) {
      const h = trigger(p);
      expect(h).toContain(`写权限：${label}，点击选择档位`);
      expect(h).toContain('aria-pressed="true"');
      expect(h).toContain('bg-danger-50');
      expect(h).not.toContain('border-zh-line bg-white');
    }
  });
});

describe('菜单：四档单选、说明与诚实边界', () => {
  it('恰好四个 menuitemradio，标题与一行范围说明齐全', () => {
    const h = menu('discuss');
    expect(h).toContain('role="menu"');
    expect(h).toContain('aria-label="写权限档位"');
    expect(h.match(/role="menuitemradio"/g)).toHaveLength(4);
    for (const label of ['只讨论', '改文档', '改代码', '全允许']) {
      expect(h).toContain(label);
    }
    expect(h).toContain('仅 .md 等文档与 docs/ 目录');
    expect(h).toContain('项目内任意文件，可跑本地命令');
  });

  it('只有当前档被 aria-checked=true', () => {
    expect(menu('discuss').match(/aria-checked="true"/g)).toHaveLength(1);
    const code = menu('code');
    expect(code.match(/aria-checked="true"/g)).toHaveLength(1);
    // 选中项附近必须是「改代码」，而不是把勾打在第一项
    const checkedAt = code.indexOf('aria-checked="true"');
    expect(code.slice(checkedAt, checkedAt + 260)).toContain('改代码');
  });

  it('底部如实说明「系统无法强制阻止写入」，不宣称拦截', () => {
    const h = menu('all');
    expect(h).toContain('范围由提示词约束，本轮结束后核对实际改动');
    expect(h).toContain('系统无法强制阻止写入');
    expect(h).not.toContain('系统已阻止');
  });
});

describe('升档确认条：文案随目标档位变化', () => {
  it('是 role=alert，带取消与确认两个按钮', () => {
    const h = confirm('docs');
    expect(h).toContain('role="alert"');
    expect(h).toContain('取消');
    expect(h).toContain('我已了解，切到「改文档」');
    expect(h).toContain('建议先提交或备份');
    expect(h).toContain('本轮结束后会核对实际改动');
  });

  it('全允许档的确认文案不会串成改文档', () => {
    const h = confirm('all');
    expect(h).toContain('切到「全允许」');
    expect(h).toContain('我已了解，切到「全允许」');
    expect(h).not.toContain('切到「改文档」');
  });
});
