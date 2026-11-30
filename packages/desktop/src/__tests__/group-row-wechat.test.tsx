/**
 * 群行按「微信群聊模式」渲染（2026-11-25 晚）。
 *
 * 用户给了微信截图并给了三条要求：
 *
 *   「前面群组成员，后面群标题、标题下面最后一次聊天记录，
 *     选中的群聊是品牌色，没有选中时白色」
 *
 * 于是这里锁四件事 —— 每一条都是「看起来像微信群列表」的必要条件，
 * 少一条就得点进去才能确认，而侧边栏存在的意义正是「不用点进去」：
 *
 * 1. 左边是成员拼图（官方 LOGO + 品牌色，与消息流同色系）
 * 2. 右边第一行群名 + 时间，第二行「谁：最后一句」
 * 3. 选中行是品牌色实底 + 白字；未选中是白底 + 正文色
 * 4. 5 家以上走 3×3 宫格，最多画 9 块（7 个 Agent 的群要能一屏看全）
 *
 * 时间格式化单独测（`formatGroupTime`）：SQLite 的 `CURRENT_TIMESTAMP` 是
 * 无时区标记的 UTC，直接喂 `new Date()` 会被当本地时间 ⇒ 东八区显示早 8 小时。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GroupSidebar } from '../agent-chat/GroupSidebar';
import { formatGroupTime, groupPreview, parseDbTime } from '../agent-chat/group-list-format';
import type { ChatGroupSummary } from '../agent-chat/chat-contract';

function group(over: Partial<ChatGroupSummary> & { id: string }): ChatGroupSummary {
  return {
    name: '前端开发群',
    project_id: '/tmp/p',
    sessionCount: 1,
    providers: ['claude', 'codex'],
    lastActiveAt: '2026-11-25 09:24:00',
    lastMessage: {
      authorName: 'Claude',
      text: '这条接口先别合并，类型对不上',
      createdAt: '2026-11-25 09:24:00',
    },
    unread: false,
    created_at: '2026-11-20 10:00:00',
    updated_at: '2026-11-25 09:24:00',
    ...over,
  };
}

const ACTIVE = group({ id: 'g1', name: '前端开发群' });
const IDLE = group({
  id: 'g2',
  name: '后端开发群',
  providers: ['gemini'],
  lastMessage: { authorName: '我', text: '晚上的部署我来', createdAt: '2026-11-24 21:10:00' },
});

const html = renderToStaticMarkup(
  <GroupSidebar
    groups={[ACTIVE, IDLE]}
    activeGroupId={ACTIVE.id}
    loading={false}
    onSelectGroup={() => {}}
    onCreateGroup={() => {}}
    onRemoveGroup={() => {}}
  />,
);

/**
 * 按行切开：群行的起始 tag 是 `class="group relative ..."`。
 * 不能按 `data-active` 切 —— 属性排在 class 之后，那样会把整行的 class 切掉，
 * 于是「选中行是不是品牌色」这条断言永远看不到背景类名（第一版就是这么假红的）。
 */
function rows(source: string): { active: string; idle: string } {
  const parts = source.split('class="group relative');
  expect(parts.length, '没找到两行群组').toBe(3);
  return { active: parts[1] ?? '', idle: parts[2] ?? '' };
}

describe('群行：微信群聊布局', () => {
  it('左边成员拼图 + 右边群名，拼图按官方 LOGO 分成两格', () => {
    const row = rows(html).active;
    // 2 家 → 一行两格
    expect(row).toContain('grid-template-columns:repeat(2, 1fr)');
    expect(row).toContain('background:#d97706'); // claude
    expect(row).toContain('background:#10b981'); // codex
    expect(row).toContain('data-provider="claude"');
    expect(row).toContain('data-provider="codex"');
    expect(row).not.toContain('>C<'); // 不再是单字符徽标
    expect(row).toContain('前端开发群');
  });

  it('群名下面第二行是「谁：最后一句」', () => {
    const { active, idle } = rows(html);
    expect(active).toContain('Claude：这条接口先别合并，类型对不上');
    expect(idle).toContain('我：晚上的部署我来');
  });

  it('选中行是品牌色实底 + 白字，未选中是白底 + 正文色', () => {
    const { active, idle } = rows(html);
    expect(active).toContain('bg-brand-600');
    expect(active).toContain('text-white');
    expect(active).not.toContain('bg-zh-card');

    expect(idle).toContain('bg-zh-card');
    expect(idle).toContain('text-zh-ink');
    expect(idle).not.toContain('bg-brand-600');
  });

  it('5 家以上走 3×3 宫格：7 个 Agent 全部画出，一个都不裁', () => {
    // 2026-11-30 用户截图：「7 个 Agent 全在群里面的时候只能显示 4 个不正常」
    const seven = [
      'claude',
      'codex',
      'cursor',
      'opencode',
      'gemini',
      'workbuddy',
      'deepseek',
    ] as const;
    const many = renderToStaticMarkup(
      <GroupSidebar
        groups={[group({ id: 'g7', providers: seven })]}
        activeGroupId="g7"
        loading={false}
        onSelectGroup={() => {}}
        onCreateGroup={() => {}}
        onRemoveGroup={() => {}}
      />,
    );
    // 3 列 × 3 行（7 家占 3 行，ceil(7/3)=3）
    expect(many).toContain('grid-template-columns:repeat(3, 1fr)');
    expect(many).toContain('grid-template-rows:repeat(3, 1fr)');
    for (const id of seven) {
      expect(many).toContain(`data-provider="${id}"`);
    }
    expect(many).toContain('background:#000000'); // opencode 按官方品牌指南用黑色
  });

  it('最多画 9 块：第 10 家的格子不进拼图（完整名单在 Agent 栏与管理面板）', () => {
    // 第 10 位放 gemini：它在第 5 位已出现一次，被裁掉就只剩 1 次
    const ten = [
      'claude',
      'codex',
      'cursor',
      'opencode',
      'gemini',
      'workbuddy',
      'deepseek',
      'claude',
      'codex',
      'gemini',
    ];
    const html9 = renderToStaticMarkup(
      <GroupSidebar
        groups={[group({ id: 'g10', providers: ten })]}
        activeGroupId="g10"
        loading={false}
        onSelectGroup={() => {}}
        onCreateGroup={() => {}}
        onRemoveGroup={() => {}}
      />,
    );
    expect(html9.split('data-provider="gemini"').length - 1).toBe(1);
    expect(html9).toContain('grid-template-rows:repeat(3, 1fr)');
  });

  it('一句话没说过时给空态提示，而不是空白第二行', () => {
    expect(groupPreview(null, true)).toBe('还没有消息');
    expect(groupPreview(null, false)).toBe('空群 · 从左侧 Agent 栏拉人');
  });

  /**
   * 行尾动作是图标，不是「改」「×」两个字符。
   *
   * 「×」在别处一律是「关掉这块面板」，而在群行上它会删掉整段聊天记录 ——
   * 语义错位比不好看危险得多，所以这条要锁住：图形只剩垃圾桶，且字符版本不再出现。
   *
   * 铅笔（群设置：名称 / 公告 / 邀请 Agent）在 2026-11-26 被用户要求删除 ——
   * 「把群里后面的那个铅笔删除吧没用了」。所以这里同时断言它**不会长回来**：
   * 一枚只在不悬停就看不见、点开要填三个字段的按钮，收益低于它带来的噪音。
   */
  it('行尾动作只剩垃圾桶图标，不再用「改」「×」字符，也不再挂铅笔', () => {
    expect(html).not.toContain('>改<');
    expect(html).not.toContain('>×<');

    // 垃圾桶（删除）
    expect(html).toContain('M3 6h18');
    expect(html).toContain('M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6');

    // 铅笔已移除：斜笔杆那段 path 与它的可读名都不该再出现
    expect(html).not.toContain('M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z');
    expect(html).not.toContain('aria-label="编辑群设置"');

    // 图标按钮没有可见文字，必须自带可读名（hover 才有 tooltip，读屏与自动化靠 aria-label）
    expect(html).toContain('aria-label="删除这个群"');
  });
});

describe('群行时间：SQLite 的 UTC 串按本地时区显示', () => {
  const now = new Date(2026, 10, 25, 18, 0, 0); // 2026-11-25 18:00 本地

  it('无时区标记的 DATETIME 按 UTC 解析（否则会早 8 小时）', () => {
    const parsed = parseDbTime('2026-11-25 09:24:00');
    expect(parsed?.toISOString()).toBe('2026-11-25T09:24:00.000Z');
  });

  it('今天给 HH:mm，昨天给「昨天」，今年给月日，跨年给完整日期', () => {
    const today = new Date(2026, 10, 25, 17, 24, 0);
    const iso = today.toISOString().replace('T', ' ').slice(0, 19);
    expect(formatGroupTime(iso, now)).toBe(`${String(today.getHours()).padStart(2, '0')}:24`);
    const yesterday = new Date(2026, 10, 24, 21, 10, 0);
    expect(formatGroupTime(yesterday.toISOString().replace('T', ' ').slice(0, 19), now)).toBe(
      '昨天',
    );
    expect(formatGroupTime('2026-08-12 02:00:00', now)).toBe('8月12日');
    expect(formatGroupTime('2025-08-12 02:00:00', now)).toBe('2025/8/12');
  });

  it('解析不了的串返回空串（不显示 NaN:NaN）', () => {
    expect(formatGroupTime('', now)).toBe('');
    expect(formatGroupTime('not-a-date', now)).toBe('');
  });
});

/**
 * 未读红点（2026-11-30）。
 *
 * 用户原话：「为啥我没看到红色的点闪烁，点进去群里面已经有好几条 Agent 的
 * 聊天信息了，我就不知道群里面有聊天信息」。查证结论是当时列表里根本没有
 * 未读通道（不是渲染坏了），这一组用例锁三点：
 *
 * 1. `unread` 且**不在当前群**的行才有红点；
 * 2. 当前群即使后端算成未读也不画（正读着的群亮红点没有意义）；
 * 3. 红点必须带可读名与呼吸动画类，且动画在 `prefers-reduced-motion` 下可停。
 */
describe('群行：未读红点', () => {
  const UNREAD = group({ id: 'g9', name: '后端开发群', unread: true });
  const ACTIVE_UNREAD = group({ id: 'g10', name: '当前群', unread: true });

  const unreadHtml = renderToStaticMarkup(
    <GroupSidebar
      groups={[UNREAD, ACTIVE_UNREAD]}
      activeGroupId={ACTIVE_UNREAD.id}
      loading={false}
      onSelectGroup={() => {}}
      onCreateGroup={() => {}}
      onRemoveGroup={() => {}}
    />,
  );

  it('未读且不在当前群的行画红点，当前群不画', () => {
    const parts = unreadHtml.split('class="group relative');
    expect(parts[1]).toContain('zh-unread-dot');
    expect(parts[2]).not.toContain('zh-unread-dot');
  });

  it('已读的行没有红点', () => {
    expect(rows(html).idle).not.toContain('zh-unread-dot');
    expect(rows(html).active).not.toContain('zh-unread-dot');
  });

  it('红点带可读名，动画类由 index.css 提供（减弱动态效果时停掉）', () => {
    expect(unreadHtml).toContain('aria-label="有新消息"');
    expect(unreadHtml).toContain('bg-red-500');
  });
});
