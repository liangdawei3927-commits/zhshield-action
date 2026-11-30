/**
 * 运行模式下拉的视觉/结构规格（2026-11-25 晚，2026-11-30 改三档）。
 *
 * 用户要的形态是「默认规划模式，点开后能选手动 / 自动」，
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
  it('plan 显示「规划模式」，不渲染菜单，也不是危险色', () => {
    const h = trigger('plan');
    expect(h).toContain('运行模式：规划模式，点击选择档位');
    expect(h).toContain('aria-haspopup="menu"');
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain('aria-pressed="false"');
    // 中性态不再是卡片同色底：与管理Agent同款品牌浅底（2026-11-26 用户要求）
    expect(h).toContain('border-brand-200 bg-brand-50 text-brand-700');
    expect(h).not.toContain('role="menu"');
    expect(h).not.toContain('bg-danger-50');
  });

  it('两档可写档都换成危险色常亮、aria-pressed=true', () => {
    for (const [p, label] of [
      ['manual', '手动模式'],
      ['auto', '自动模式'],
    ] as const) {
      const h = trigger(p);
      expect(h).toContain(`运行模式：${label}，点击选择档位`);
      expect(h).toContain('aria-pressed="true"');
      expect(h).toContain('bg-danger-50');
      expect(h).not.toContain('border-zh-line bg-white');
    }
  });
});

describe('菜单：三档单选、说明与诚实边界', () => {
  it('恰好三个 menuitemradio，标题与一行范围说明齐全', () => {
    const h = menu('plan');
    expect(h).toContain('role="menu"');
    expect(h).toContain('aria-label="Agent 运行模式"');
    expect(h.match(/role="menuitemradio"/g)).toHaveLength(3);
    for (const label of ['规划模式', '手动模式', '自动模式']) {
      expect(h).toContain(label);
    }
    expect(h).toContain('只读，只给方案，不改任何文件');
    expect(h).toContain('每次改文件/跑命令都先问你');
    expect(h).toContain('由 Agent 自行决定，拿不准时才来找你确认');
  });

  it('只有当前档被 aria-checked=true', () => {
    expect(menu('plan').match(/aria-checked="true"/g)).toHaveLength(1);
    const auto = menu('auto');
    expect(auto.match(/aria-checked="true"/g)).toHaveLength(1);
    // 选中项附近必须是「自动模式」，而不是把勾打在第一项
    const checkedAt = auto.indexOf('aria-checked="true"');
    expect(auto.slice(checkedAt, checkedAt + 260)).toContain('自动模式');
  });

  it('底部如实说明「系统无法强制阻止写入」，不宣称拦截', () => {
    const h = menu('auto');
    expect(h).toContain('范围由提示词约束，本轮结束后核对实际改动');
    expect(h).toContain('系统无法强制阻止写入');
    expect(h).not.toContain('系统已阻止');
  });
});

describe('升档确认条：文案随目标档位变化', () => {
  it('手动档讲清「每次都得先问你」，带取消与确认两个按钮', () => {
    const h = confirm('manual');
    expect(h).toContain('role="alert"');
    expect(h).toContain('取消');
    expect(h).toContain('我已了解，切到「手动模式」');
    expect(h).toContain('每次要改文件都得先问你');
    expect(h).toContain('建议先提交或备份');
    expect(h).toContain('本轮结束后会核对实际改动');
  });

  it('自动档的确认文案不会串成手动档', () => {
    const h = confirm('auto');
    expect(h).toContain('切到「自动模式」');
    expect(h).toContain('我已了解，切到「自动模式」');
    expect(h).toContain('自行判断改哪些文件');
    expect(h).not.toContain('切到「手动模式」');
  });
});
