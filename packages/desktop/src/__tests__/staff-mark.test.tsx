/**
 * 参谋标识回归锁（2026-12-02）。
 *
 * ## 为什么必须有这组测试
 *
 * 参谋成员的 provider 是 `deepseek`（16 号稿 §8.2），而头像渲染历来只认
 * provider —— 于是参谋群头像与「只装了 DeepSeek 的项目群」像素级一致，
 * 用户在侧栏里只能靠位置和名字认人，进对话后每句话旁边还挂着 DeepSeek 蓝鲸。
 *
 * 这类缺陷不会报错、不会白屏，只是「看起来哪里不对」，所以必须双向锁死：
 * 参谋要画出自己的标识，**同时**其余厂商不能被误伤。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaffAvatar, StaffMark } from '../agent-chat/StaffMark';
import { ProviderBadge } from '../agent-chat/ProviderLogo';
import { GroupSidebar } from '../agent-chat/GroupSidebar';
import { STAFF_MARK } from '../agent-chat/staff-mark';
import type { ChatGroupSummary } from '../agent-chat/chat-contract';

function group(over: Partial<ChatGroupSummary>): ChatGroupSummary {
  return {
    id: 'g',
    name: '群',
    announcement: '',
    project_id: null,
    sessionCount: 1,
    providers: ['deepseek'],
    lastActiveAt: '2026-12-02 10:00:00',
    lastMessage: null,
    unread: false,
    created_at: '2026-12-02 10:00:00',
    updated_at: '2026-12-02 10:00:00',
    ...over,
  };
}

describe('StaffMark 图形', () => {
  it('大尺寸画环 + 点，两者都跟随 currentColor', () => {
    const html = renderToStaticMarkup(<StaffMark size={32} />);
    expect(html).toContain('data-staff-mark');
    expect(html).toContain(STAFF_MARK.ring);
    expect(html).toContain(`r="${STAFF_MARK.dot.r}"`);
    // 图形颜色必须走 currentColor，由容器决定。写死一个值会让它无法随容器反相，
    // 也无法在「逾期未回填」时换成琥珀（staff-mark.ts 里预留的状态位）
    expect(html).not.toMatch(/#[0-9a-f]{6}/i);
    expect(html).toContain('currentColor');
  });

  it('低于阈值只画环，并把线宽补到 3.4 —— 否则 14px 下抗锯齿会把环糊断', () => {
    const html = renderToStaticMarkup(<StaffMark size={12} />);
    expect(html).toContain(STAFF_MARK.ring);
    expect(html).not.toContain('<circle');
    expect(html).toContain('stroke-width="3.4"');
  });

  it('阈值是 SVG 尺寸不是容器尺寸：18px 徽标的 14.4px 图形仍带点', () => {
    // 0.8 比例 ⇒ 18 × 0.8 = 14.4，刚过 dotMinSize(14)
    expect(Math.round(18 * 0.8)).toBeGreaterThanOrEqual(STAFF_MARK.dotMinSize);
    const html = renderToStaticMarkup(<StaffAvatar size={18} />);
    expect(html).toContain('<circle');
  });
});

describe('参谋头像容器：选中态是品牌青底，标识不能消失', () => {
  it('自带深墨底色 + 白色图形，不依赖父级背景', () => {
    const html = renderToStaticMarkup(<StaffAvatar size={40} />);
    expect(html).toContain('background:#0C211E');
    expect(html).toContain('color:#FFFFFF');
  });

  it('三档尺寸都自带底色 —— 只给 40px 加容器的话，成员条与气泡仍会消失', () => {
    for (const size of [40, 18, 16]) {
      const html = renderToStaticMarkup(<StaffAvatar size={size} />);
      expect(html, `${size}px`).toContain('background:#0C211E');
    }
  });

  it('底色不得回退到品牌青：选中态 bg-brand-600 与 --zh-brand 同值，同色叠加=消失', () => {
    const html = renderToStaticMarkup(<StaffAvatar size={40} />).toLowerCase();
    expect(html).not.toContain('--zh-brand');
    // 浅色主题品牌青 #0E8C7F 与深色主题 #2DD4BF 都不许出现在容器上
    expect(html).not.toContain('0e8c7f');
    expect(html).not.toContain('2dd4bf');
  });
});

describe('ProviderBadge 按身份分流', () => {
  it('agentKey=chief 时画参谋标识，不再挂 DeepSeek 的厂商图形', () => {
    const html = renderToStaticMarkup(
      <ProviderBadge provider="deepseek" size={18} agentKey="chief" />,
    );
    expect(html).toContain('data-staff-mark');
    expect(html).not.toContain('data-provider="deepseek"');
  });

  it('其余 agentKey 保持原样（防止身份分流误伤厂商）', () => {
    const html = renderToStaticMarkup(
      <ProviderBadge provider="deepseek" size={18} agentKey="deepseek" />,
    );
    expect(html).toContain('data-provider="deepseek"');
    expect(html).not.toContain('data-staff-mark');
  });

  it('不传 agentKey 的老调用方行为逐字不变', () => {
    const html = renderToStaticMarkup(<ProviderBadge provider="deepseek" size={18} />);
    expect(html).toContain('data-provider="deepseek"');
    expect(html).not.toContain('data-staff-mark');
  });
});

describe('群行头像：参谋与 DeepSeek 群必须分得开', () => {
  function sidebar(staff: ChatGroupSummary | null = null): string {
    return renderToStaticMarkup(
      <GroupSidebar
        groups={[group({ id: 'g-ds', name: '接口评审' })]}
        staff={staff}
        activeGroupId={null}
        loading={false}
        onSelectGroup={() => {}}
        onCreateGroup={() => {}}
        onRemoveGroup={() => {}}
      />,
    );
  }

  it('参谋群（provider 同为 deepseek）画参谋标识，不是蓝鲸方块', () => {
    const html = sidebar(group({ id: 'staff-group', name: '参谋' }));
    expect(html).toContain('data-staff-mark');
    // 参谋那一段之后不应再出现 deepseek 的厂商图形；项目群仍要有一个
    const staffAt = html.indexOf('data-staff-mark');
    const firstDeepSeek = html.indexOf('data-provider="deepseek"');
    expect(staffAt).toBeGreaterThan(-1);
    // 参谋渲染在群列表之上，所以 DeepSeek 图形只能出现在它之后
    expect(firstDeepSeek).toBeGreaterThan(staffAt);
  });

  it('没有参谋群时侧栏不出现任何参谋标识', () => {
    const html = sidebar(null);
    expect(html).not.toContain('data-staff-mark');
    expect(html).toContain('data-provider="deepseek"');
  });
});
