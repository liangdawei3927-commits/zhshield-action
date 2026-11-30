/**
 * Gemini 官方 LOGO 回归锁。
 *
 * 由来：用户对着截图问「Gemini LOGO 颜色是不是不正常」——原来用的是
 * simple-icons 单色四角星 + 随手挑的蓝底 #3b82f6，而 Google Gemini 的
 * 品牌身份就是蓝→紫→珊瑚粉的渐变星，单色化等于把品牌特征丢了。
 *
 * 修法：path 复用同一个四角星，在 svg 内挂 linearGradient 上官方三色；
 * 底色改跟随主题的中性浅底；角标勾号走独立 accent，避免浅底上隐形。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderBadge, ProviderLogo } from '../agent-chat/ProviderLogo';
import { ProviderRail } from '../agent-chat/ProviderRail';
import { PROVIDER_LOGO_SPECS, providerBrandColors } from '../agent-chat/provider-logos';
import { providerColor } from '../agent-chat/provider-catalog';

describe('Gemini 官方渐变四角星', () => {
  it('四角星用官方三色渐变，不是单色白星', () => {
    const html = renderToStaticMarkup(<ProviderLogo provider="gemini" size={21} />);
    expect(html).toContain('<linearGradient');
    expect(html).toContain('id="zh-gemini-spark"');
    expect(html).toContain('stop-color="#4285f4"');
    expect(html).toContain('stop-color="#9b72cb"');
    expect(html).toContain('stop-color="#d96570"');
    expect(html).toContain('fill="url(#zh-gemini-spark)"');
  });

  it('目录色与渐变起点一致，都是官方 Google Blue', () => {
    expect(providerColor('gemini')).toBe('#4285f4');
    const stops = PROVIDER_LOGO_SPECS.gemini?.gradient?.stops ?? [];
    expect(stops[0]?.color).toBe(providerColor('gemini'));
  });

  it('底色是可见的淡蓝方底，不是与侧栏融为一体的透明底', () => {
    const { background } = providerBrandColors('gemini', '#fff');
    // 早先用主题 tertiary 底（浅色主题=白），在白色侧栏上等于隐形，
    // 只剩一颗裸紫星，和其余五家的方形实底冲突。改成官方 Google Blue 透明档。
    expect(background).toBe('rgba(66, 133, 244, 0.12)');
    const badge = renderToStaticMarkup(<ProviderBadge provider="gemini" size={18} />);
    expect(badge).toContain('rgba(66, 133, 244, 0.12)');
    expect(badge).toContain('stop-color="#9b72cb"');
  });

  it('侧栏 Gemini 格子带方底，不再是裸星', () => {
    const html = renderToStaticMarkup(
      <ProviderRail
        providersInGroup={[]}
        channels={[]}
        disabled={false}
        onAddProvider={() => {}}
      />,
    );
    const at = html.indexOf('data-provider="gemini"');
    expect(at).toBeGreaterThan(-1);
    const tile = html.slice(at, html.indexOf('</button>', at));
    // zh-dock-icon 外壳有淡蓝底；其余厂商的方底是实色
    expect(tile).toContain('background:rgba(66, 133, 244, 0.12)');
  });

  it('「已在群」不再画对勾角标，只靠 title / aria 表达', () => {
    // 2026-11-30 用户要求删掉右下角小勾（太吵），InGroupBadge 一并移除。
    // 这条从「勾号用 accent 不隐形」改过来：角标既然没了，就锁住它**别再回来**。
    const { accent } = providerBrandColors('gemini', '#fff');
    expect(accent).toBe('#4285f4');
    const html = renderToStaticMarkup(
      <ProviderRail
        providersInGroup={['gemini']}
        channels={[]}
        disabled={false}
        onAddProvider={() => {}}
      />,
    );
    const at = html.indexOf('data-provider="gemini"');
    const tile = html.slice(at, html.indexOf('</button>', at));
    expect(tile).toContain('aria-label="Gemini（已在群）"');
    expect(tile).toContain('已在当前群');
    // 没有勾号：不画 path 勾、也不留 accent 描边的角标外圈
    expect(tile).not.toContain('box-shadow:0 0 0 1px');
    expect(tile).not.toContain('stroke="#4285f4"');
  });

  it('其他单色厂商不受影响：没有渐变 defs', () => {
    for (const id of ['claude', 'codex', 'cursor', 'opencode']) {
      expect(PROVIDER_LOGO_SPECS[id]?.gradient).toBeUndefined();
      const html = renderToStaticMarkup(<ProviderLogo provider={id} size={21} />);
      expect(html).not.toContain('<linearGradient');
    }
  });
});
