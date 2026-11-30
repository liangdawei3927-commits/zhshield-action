/**
 * WorkBuddy 官方 LOGO 回归锁。
 *
 * 由来：WorkBuddy 是第六家接入的 Agent，最初只登记了目录与 CLI 通道，
 * `provider-logos.ts` 没同步登记图形，界面一直显示字母 W 兜底。
 * 官方 design guide 明确「符号不得改色 / 不得整体反白」，所以不能用
 * simple-icons 式的单色剪影；这里锁住它走安装包自带的官方多色矢量。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderBadge, ProviderLogo } from '../agent-chat/ProviderLogo';
import { ProviderRail } from '../agent-chat/ProviderRail';
import { GroupSidebar } from '../agent-chat/GroupSidebar';
import { PROVIDER_LOGO_SPECS } from '../agent-chat/provider-logos';
import { providerColor } from '../agent-chat/provider-catalog';
import type { ChatGroupSummary } from '../agent-chat/chat-contract';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SYMBOL = resolve(SRC_DIR, 'agent-chat/assets/workbuddy-symbol.svg');

describe('WorkBuddy 官方 LOGO', () => {
  it('资源来自官方安装包：多色矢量、ID 加前缀、可随容器缩放', () => {
    const svg = readFileSync(SYMBOL, 'utf8');
    expect(svg).toContain('<svg');
    // XML 声明不能出现在 React 内联 HTML 里
    expect(svg).not.toContain('<?xml');
    expect(svg).toContain('width="100%" height="100%"');
    expect(svg).toContain('viewBox="0 0 48 48"');
    // 多实例并存时渐变 / clipPath 不会串色
    expect(svg).not.toMatch(/id="(?!wb-)/);
    expect(svg).not.toMatch(/url\(#(?!wb-)/);
    expect(svg).toContain('url(#wb-gradient_0)');
  });

  it('ProviderLogo 内联官方符号，不再走字母 W 兜底', () => {
    const html = renderToStaticMarkup(<ProviderLogo provider="workbuddy" size={24} />);
    expect(html).toContain('data-provider="workbuddy"');
    expect(html).toContain('url(#wb-gradient_0)');
    expect(html).toContain('width:24px');
    expect(html).not.toContain('>W</span>');
  });

  it('ProviderBadge 不套彩色圆：多色符号自带圆角容器', () => {
    const html = renderToStaticMarkup(<ProviderBadge provider="workbuddy" size={18} />);
    expect(html).toContain('url(#wb-gradient_0)');
    expect(html).not.toContain('rounded-full');
  });

  it('侧栏格子直接用整块官方符号，不再套一层底色缩成小图标', () => {
    const html = renderToStaticMarkup(
      <ProviderRail
        providersInGroup={[]}
        channels={[]}
        disabled={false}
        onAddProvider={() => {}}
      />,
    );
    const at = html.indexOf('data-provider="workbuddy"');
    expect(at).toBeGreaterThan(-1);
    const tile = html.slice(at, html.indexOf('</button>', at));
    expect(tile).toContain('url(#wb-gradient_0)');
    expect(tile).toContain('width:34px');
    expect(tile).toContain('background:transparent');
  });

  it('群聊列表头像：单 WorkBuddy 群整块铺满 40px 官方符号，不再套底缩成小图标', () => {
    const group: ChatGroupSummary = {
      id: 'g-wb',
      name: 'WorkBuddy 群',
      announcement: '',
      project_id: null,
      sessionCount: 1,
      providers: ['workbuddy'],
      lastActiveAt: '2026-11-26 23:41:00',
      lastMessage: null,
      unread: false,
      created_at: '2026-11-26 23:41:00',
      updated_at: '2026-11-26 23:41:00',
    };
    const html = renderToStaticMarkup(
      <GroupSidebar
        groups={[group]}
        activeGroupId={group.id}
        loading={false}
        onSelectGroup={() => {}}
        onCreateGroup={() => {}}
        onRemoveGroup={() => {}}
      />,
    );
    const at = html.indexOf('data-provider="workbuddy"');
    expect(at).toBeGreaterThan(-1);
    // 从 provider 标记往前切到外层头像 span，确认尺寸与底色
    const avatar = html.slice(html.lastIndexOf('<span', at), html.indexOf('data-provider', at));
    expect(avatar).toContain('width:40px');
    expect(html).toContain('width:40px;height:40px');
    expect(html).toContain('url(#wb-gradient_0)');
    // 官方符号自带圆角容器，外层不再是绿底套娃
    expect(avatar).not.toContain('background:#01C886');
  });

  it('群聊列表头像：WorkBuddy 与其他家拼图时按 20px 铺满，而非 14px 缩略', () => {
    const group: ChatGroupSummary = {
      id: 'g-mix',
      name: '混合群',
      announcement: '',
      project_id: null,
      sessionCount: 1,
      providers: ['claude', 'codex', 'cursor', 'workbuddy'],
      lastActiveAt: '2026-11-26 23:41:00',
      lastMessage: null,
      unread: false,
      created_at: '2026-11-26 23:41:00',
      updated_at: '2026-11-26 23:41:00',
    };
    const html = renderToStaticMarkup(
      <GroupSidebar
        groups={[group]}
        activeGroupId={group.id}
        loading={false}
        onSelectGroup={() => {}}
        onCreateGroup={() => {}}
        onRemoveGroup={() => {}}
      />,
    );
    // 官方符号块走内联 width:20px；其余三家单色 svg 走 width="14" 属性，口径不混
    expect(html).toContain('width:20px;height:20px');
    expect(html).toContain('url(#wb-gradient_0)');
    expect(html.split('width="14" height="14"').length - 1).toBeGreaterThanOrEqual(3);
  });

  it('单色厂商仍走原 path 体系，没有被多色分支带偏', () => {
    expect(PROVIDER_LOGO_SPECS.claude?.rawSvg).toBeUndefined();
    const html = renderToStaticMarkup(<ProviderLogo provider="claude" size={21} />);
    expect(html).toContain('<svg');
    expect(html).toContain('<path');
    expect(html).not.toContain('wb-gradient_0');
  });

  it('单色厂商徽标也统一成圆角方形，不再画成圆点', () => {
    const html = renderToStaticMarkup(<ProviderBadge provider="claude" size={18} />);
    expect(html).toContain('rounded-md');
    expect(html).not.toContain('rounded-full');
  });

  it('目录识别色用官方品牌主色，不是随手挑的蓝', () => {
    expect(providerColor('workbuddy')).toBe('#01C886');
  });
});
