/**
 * GLM 官方 LOGO 回归锁。
 *
 * 由来：GLM 是接入时唯一「没有官方 CLI、只有自研适配器」的一家。最初只登记了
 * 目录（glyph `Z`）、`provider-logos.ts` 没同步图形，侧栏会落到字母 `Z` 兜底，
 * 与其它七家的官方图形不一致。
 *
 * 官方 logo（z.ai / chatglm.cn 的 favicon `logo.svg`）是「深灰圆角方底 + 白色 Z」，
 * 原文件是 Illustrator 导出的多边形拼图；这里抽出真正的三块白色笔画，按仓库口径
 * 登记为单色 path（随主题改色）。本测试锁住这条，避免又退回字母兜底。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderBadge, ProviderLogo } from '../agent-chat/ProviderLogo';
import { PROVIDER_LOGO_SPECS } from '../agent-chat/provider-logos';

describe('GLM 官方 LOGO', () => {
  it('登记了官方图形（深灰底 + 白色 Z 三块笔画），不是字母兜底', () => {
    const spec = PROVIDER_LOGO_SPECS.glm;
    expect(spec).toBeDefined();
    expect(spec?.viewBox).toBe('0 0 30 30');
    // 官方主色深灰；LOGO 白色
    expect(spec?.background?.toLowerCase()).toBe('#2d2d2d');
    expect(spec?.foreground?.toLowerCase()).toBe('#ffffff');
    // 三块白色笔画（上横条 / 下横条 / 对角斜条）合成一条 path
    expect(spec?.paths).toHaveLength(1);
    const d = spec?.paths[0] ?? '';
    // 对角斜条是 Z 的身份：polygon 折线必须在这里
    expect(d).toContain('M24.3 7.1');
    expect(d).toContain('L13.14 22.91');
  });

  it('ProviderLogo 内联官方图形，不再显示字母 Z', () => {
    const html = renderToStaticMarkup(<ProviderLogo provider="glm" size={21} />);
    expect(html).toContain('data-provider="glm"');
    expect(html).toContain('viewBox="0 0 30 30"');
    // 不再走「字母 Z」兜底
    expect(html).not.toContain('>Z</span>');
  });

  it('ProviderBadge 用官方深灰作品牌底', () => {
    const html = renderToStaticMarkup(<ProviderBadge provider="glm" size={14} />);
    expect(html.toLowerCase()).toContain('background:#2d2d2d');
  });
});
