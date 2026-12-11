/**
 * 会话模式选择器（2026-12-08 从「强度三段常驻 + 执行小下拉」收回成
 * 「一枚触发器回显当前档 + 四档单选菜单」）。
 *
 * 这里锁四件事：
 * 1. 收起态只有一枚触发器，触发器文字就是当前档名（不再有四段常驻元素）；
 * 2. 点开的菜单里四档齐全，讨论三档与流水线用分隔线 + 分组标题隔开；
 * 3. 当前档恰好一个 `aria-checked`，流水线触发器点亮品牌色、讨论档走中性；
 * 4. 放开写权限时说明追加「本轮强制串行」—— 四档都加，因为
 *    `shouldRunSerial` 是「串行 或 允许写文件」，写权限一开所有档都串行。
 *
 * SSR 渲不出「点开」这个动作，所以菜单拆成可独立渲染的 `SessionModeMenu`。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionModePicker, SessionModeMenu } from '../agent-chat/SessionModePicker';
import type { ChatSessionMode } from '../agent-chat/chat-session-mode';
import { BRAND_PILL_TONE } from '../agent-chat/pill-tone';

const picker = (mode: ChatSessionMode, writing = false) =>
  renderToStaticMarkup(<SessionModePicker mode={mode} writing={writing} onMode={() => {}} />);

const menu = (mode: ChatSessionMode, writing = false) =>
  renderToStaticMarkup(<SessionModeMenu mode={mode} writing={writing} onPick={() => {}} />);

/** 取标记位置所在的整行 `<button>…</button>`：行内含长副标题，按字符窗口截不准 */
function rowAt(h: string, idx: number): string {
  const start = h.lastIndexOf('<button', idx);
  return h.slice(start, h.indexOf('</button>', idx));
}

const LABELS: readonly [ChatSessionMode, string][] = [
  ['exchange', '交流'],
  ['debate', '辩论'],
  ['rebut', '反驳'],
  ['pipeline', '流水线'],
];

describe('触发器：一枚胶囊回显当前档', () => {
  it('四档各自回显档名，收起态不渲染菜单', () => {
    for (const [mode, label] of LABELS) {
      const h = picker(mode);
      expect(h).toContain(`aria-label="会话模式：${label}，点击选择"`);
      expect(h).toContain(`>${label}<`);
      // 展开态才有的菜单不在初始渲染里
      expect(h).not.toContain('role="menu"');
    }
  });

  it('写档点亮品牌色，讨论档走中性边', () => {
    expect(picker('pipeline')).toContain(BRAND_PILL_TONE);
    for (const m of ['exchange', 'debate', 'rebut'] as const) {
      const h = picker(m);
      expect(h).not.toContain(BRAND_PILL_TONE);
      expect(h).toContain('border-zh-line');
    }
  });

  it('触发器悬停说明写着这一档允许做什么', () => {
    expect(picker('debate')).toContain('挑对方漏洞');
    expect(picker('rebut')).toContain('只找问题和证伪路径');
    expect(picker('exchange')).toContain('不互相挑毛病');
  });
});

describe('菜单：四档分两组', () => {
  it('四档齐全，讨论三档在前、流水线在后', () => {
    const h = menu('exchange');
    expect(h).toContain('role="menu"');
    expect(h.match(/role="menuitemradio"/g) ?? []).toHaveLength(4);

    const order = ['交流', '辩论', '反驳', '流水线'].map((l) => h.indexOf(`>${l}<`));
    for (let i = 1; i < order.length; i += 1) expect(order[i - 1]).toBeLessThan(order[i]);
  });

  it('两组之间有分组标题与分隔线：误点「流水线」不能和切说话方式混为一谈', () => {
    const h = menu('exchange');
    expect(h).toContain('讨论（只出结论，不改文件）');
    expect(h).toContain('流水线（会修改文件）');
    expect(h).toContain('role="separator"');
    // 分隔线在讨论档之后、流水线之前
    expect(h.indexOf('role="separator"')).toBeLessThan(h.indexOf('>流水线<'));
    expect(h.indexOf('>反驳<')).toBeLessThan(h.indexOf('role="separator"'));
  });

  it('当前档恰好一个勾选，且落在那档所在行', () => {
    for (const [mode, label] of LABELS) {
      const h = menu(mode);
      expect(h.match(/aria-checked="true"/g) ?? []).toHaveLength(1);
      const at = h.indexOf('aria-checked="true"');
      expect(rowAt(h, at)).toContain(`>${label}<`);
    }
  });

  it('每档的说明在菜单里常显，不只挂在悬停上', () => {
    const h = menu('exchange');
    expect(h).toContain('只出结论和下一步，不互相挑毛病');
    expect(h).toContain('执行者干完 → 交接给审查者只读验收');
  });
});

describe('写权限放开时：说明追加「本轮强制串行」', () => {
  it('四档都加：shouldRunSerial 是「串行 或 允许写文件」，与档位无关', () => {
    const h = menu('exchange', true);
    expect(h).toContain('（允许修改文件时本轮强制串行执行）');
  });

  it('只在允许写文件时出现', () => {
    expect(menu('debate', false)).not.toContain('强制串行');
    expect(picker('debate', false)).not.toContain('强制串行');
  });
});
