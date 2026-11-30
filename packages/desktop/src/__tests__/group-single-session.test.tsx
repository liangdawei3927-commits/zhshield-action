/**
 * 一个群 = 一个会话（2026-11-25）。
 *
 * 用户原话：「每个群组点进去就是一个聊天会话，所以把 + 号的添加新话题功能删除」。
 *
 * 这条用例锁五件事：
 *
 * 1. 群聊栏里没有「+ 新开话题」，也没有「组内话题」这层列表 —— 入口只剩点群名；
 * 2. 主区栏头的标题就是群名，不再是「本话题成员 / 话题标签页」那套；
 * 3. 栏头叫「管理Agent」，顺序固定为「+ → 管理Agent → 停止」；
 * 4. 栏头按钮是统一的 28px 胶囊、带图标；发言模式（并发/串行）已移到输入区工具行，
 *    栏头里一个字都不该再出现（这条用例负责守住「不搬回去」）；
 * 5. 判定「该开哪条会话」的规则是纯函数，历史数据里一个群挂多条会话时
 *    取最近更新的那条（`listChatSessions` 已按 updated_at 倒序）。
 *
 * node 环境无 DOM，前两条用 `renderToStaticMarkup` 做结构断言。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { GroupSidebar } from '../agent-chat/GroupSidebar';
import { AgentBar } from '../agent-chat/AgentBar';
import { resolveGroupSession } from '../agent-chat/chat-session-sync';
import type { ChatGroupSummary, SessionSummary } from '../agent-chat/chat-contract';

const GROUP: ChatGroupSummary = {
  id: 'g1',
  name: '前端开发群',
  project_id: '/tmp/p',
  sessionCount: 1,
  providers: ['claude', 'codex'],
  lastActiveAt: '2026-11-25T00:00:00.000Z',
  lastMessage: null,
  unread: false,
  created_at: '2026-11-25T00:00:00.000Z',
  updated_at: '2026-11-25T00:00:00.000Z',
};

function session(id: string, groupId: string | null, updatedAt: string): SessionSummary {
  return {
    id,
    title: '新话题',
    total_cost_usd: 0,
    group_id: groupId,
    created_at: updatedAt,
    updated_at: updatedAt,
  };
}

const sidebarHtml = renderToStaticMarkup(
  <GroupSidebar
    groups={[GROUP]}
    activeGroupId={GROUP.id}
    loading={false}
    onSelectGroup={() => {}}
    onCreateGroup={() => {}}
    onRemoveGroup={() => {}}
  />,
);

function renderBar(): string {
  return renderToStaticMarkup(
    <AgentBar
      title={GROUP.name}
      agents={[]}
      channels={[]}
      thinkKey={null}
      streaming={{}}
      running={false}
      onToggleManage={() => {}}
      onStop={() => {}}
    />,
  );
}

const barHtml = renderBar();

describe('群聊栏：一个群就是一个会话', () => {
  it('没有「+ 新开话题」，也没有组内话题列表的引导语', () => {
    expect(sidebarHtml).not.toContain('开一个新话题');
    expect(sidebarHtml).not.toContain('还没有话题');
    // 栏头那颗「+」是新建**群聊**，不是新话题。以前这里靠「svg 图标 vs 文本 +」
    // 做代理判据（+ 改成文本后失效），改成直接认 title + 认「话题」二字不出现
    expect(sidebarHtml).toContain('title="新建群聊"');
    expect(sidebarHtml).not.toContain('话题');
  });

  it('群行本身仍可点（唯一的开口入口），悬停动作只剩删除', () => {
    expect(sidebarHtml).toContain('前端开发群');
    // 2026-11-26：行尾铅笔（群设置入口）被用户要求删掉，只剩垃圾桶
    expect(sidebarHtml).not.toContain('编辑群');
    expect(sidebarHtml).toContain('title="删除这个群（连同它的聊天记录）"');
  });
});

describe('主区栏头：标题就是群名', () => {
  it('显示群名，不再有「本话题成员」的说法', () => {
    expect(barHtml).toContain('前端开发群');
    expect(barHtml).not.toContain('本话题成员');
  });

  it('栏头里没有「新开一个话题」入口', () => {
    expect(barHtml).not.toContain('新开一个话题');
  });
});

describe('主区栏头：Agent 管理入口的文案与顺序', () => {
  it('叫「群管理」，不再有「管理成员」或「+ 加一家」文字按钮', () => {
    expect(barHtml).toContain('群管理');
    expect(barHtml).not.toContain('管理成员');
    expect(barHtml).not.toContain('+ 加一家');
  });

  it('裸「+」已删除：加成员的入口收进「群管理」面板', () => {
    // 2026-11-26：用户要求用管理面板统一管理增删，栏头只留一个入口（今为「群管理」）
    expect(barHtml).not.toContain('aria-label="加一家 Agent"');
    expect(barHtml).not.toContain('>+<');
    expect(barHtml).toContain('群管理');
  });

  it('发言模式不再出现在栏头（已归入输入区工具行）', () => {
    expect(barHtml).not.toContain('并发（同时回答）');
    expect(barHtml).not.toContain('串行（互相反驳）');
    expect(barHtml).not.toContain('bg-warning-50');
  });
});

/**
 * 截出「新建群聊」那颗 + 按钮自己那一段 —— 拿整页断言会被旁边胶囊的
 * rounded-full 蒙过。2026-11-26 起只有群聊栏还有裸 +（主区那颗删掉了），
 * 所以按 `aria-label` 定位，不再用 `>+<` 这种会被 JSX 换行骗过的子串。
 */
function plusButtonTag(html: string): string {
  const at = html.indexOf('aria-label="新建群聊"');
  if (at < 0) return '';
  const start = html.lastIndexOf('<button', at);
  const end = html.indexOf('</button>', at);
  return html.slice(start, end + '</button>'.length);
}

/**
 * 按**类名 token** 判，不用子串：`hover:text-brand-600` 里含 `text-brand-600`，
 * 拿 `not.toContain` 判会把正常的悬浮反馈误判成违规（本轮真踩过）。
 * 变体前缀（`hover:` / `focus-visible:`）拆开看：基态是「黑 + 无边框」，
 * 变体只允许改色和描边环，不允许把圈加回来。
 */
function buttonClasses(tag: string): { all: string[]; base: string[]; variants: string[] } {
  const all = (tag.match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean);
  return {
    all,
    base: all.filter((t) => !t.includes(':')),
    variants: all.filter((t) => t.includes(':')),
  };
}

describe('栏头「+」：只剩群聊栏的新建群聊按钮，裸符号、黑色、不套圈', () => {
  const sideTag = plusButtonTag(sidebarHtml);

  it('主区栏头没有裸「+」（加 Agent 已收进管理面板）', () => {
    expect(plusButtonTag(barHtml)).toBe('');
  });

  it('群聊栏的新建群聊按钮仍在', () => {
    expect(sideTag).not.toBe('');
    expect(sideTag).toContain('新建群聊');
  });

  it('没有虚线边框、没有胶囊圈、基态没有边框色', () => {
    const { all, base, variants } = buttonClasses(sideTag);
    expect(all).not.toContain('border-dashed');
    expect(all).not.toContain('rounded-full');
    expect(base.filter((t) => t.startsWith('border') && t !== 'border-0')).toEqual([]);
    expect(base).not.toContain('bg-white');
    // 悬浮/聚焦也不许把圈画出来
    expect(variants.some((t) => t.includes('border-dashed') || t.includes('rounded-full'))).toBe(
      false,
    );
  });

  it('用前景色（浅色近黑 / 深色自动转浅），基态不是品牌蓝', () => {
    const { base } = buttonClasses(sideTag);
    expect(base).toContain('text-zh-ink');
    expect(base).not.toContain('text-brand-600');
  });

  it('盒子尺寸是 24px（栏头高度按它算）', () => {
    expect(buttonClasses(sideTag).base).toEqual(expect.arrayContaining(['h-6', 'w-6']));
  });

  /** 反向自检：判据别写空跑 —— 喂回两种旧写法都必须被抓住 */
  it('判据自检：旧的虚线圈写法、旧的灰色 svg 写法都会红', () => {
    const dashed = buttonClasses(
      '<button class="inline-flex h-7 w-7 items-center justify-center rounded-full border border-dashed border-brand-300 bg-white text-[16px] leading-none text-brand-600">+</button>',
    );
    expect(dashed.all).toContain('border-dashed');
    expect(dashed.all).toContain('rounded-full');
    expect(dashed.base).not.toContain('text-zh-ink');

    // 群聊栏旧写法：灰色 muted + 悬停底，也不是「黑」
    const muted = buttonClasses(
      '<button class="flex items-center justify-center w-6 h-6 rounded border-none cursor-pointer bg-transparent text-zh-muted hover:bg-zh-panel hover:text-zh-ink-2 transition-colors">+</button>',
    );
    expect(muted.base).not.toContain('text-zh-ink');
    expect(muted.base).toContain('text-zh-muted');
  });
});

describe('主区栏头：工具按钮的视觉规格', () => {
  it('统一 28px 胶囊，管理Agent 带图标与品牌浅底', () => {
    expect(barHtml).toContain('h-7');
    expect(barHtml).toContain('rounded-full');
    expect(barHtml).toContain('aria-hidden="true"');
    expect(barHtml).toContain('bg-brand-50');
    expect(barHtml).toContain('border-brand-200');
  });

  it('栏头不再有「停止」——唯一入口是输入框右下角的红色方块键', () => {
    /**
     * 这条曾是「运行态才出现『停止』，且是危险色」。
     *
     * 后来栏头的「停止」被**有意撤掉**（ChatViews 里 AgentBar 的注释写明了原因：
     * 输入框右下角的红色方块暂停键是唯一入口，避免同一个动作有两个按钮互相打架）。
     * 功能没有丢，入口搬了位置，所以断言跟着改设计意图，而不是删掉不管。
     */
    expect(barHtml).not.toContain('停止');
    const runningBar = renderToStaticMarkup(
      <AgentBar
        title={GROUP.name}
        agents={[]}
        channels={[]}
        thinkKey={null}
        streaming={{}}
        running
        onToggleManage={() => {}}
        onStop={() => {}}
      />,
    );
    expect(runningBar).not.toContain('停止');
  });
});

describe('会话判定：当前群该用哪条会话', () => {
  const sessions = [
    session('s-new', 'g1', '2026-11-25T10:00:00.000Z'),
    session('s-old', 'g1', '2026-11-20T10:00:00.000Z'),
    session('s-other', 'g2', '2026-11-24T10:00:00.000Z'),
  ];

  it('当前会话就属于这个群 → 什么都不做（幂等）', () => {
    expect(resolveGroupSession({ sessions, activeId: 's-old', groupId: 'g1' })).toEqual({
      kind: 'keep',
    });
  });

  it('当前会话属于别的群 → 切到本群最近更新的那条', () => {
    expect(resolveGroupSession({ sessions, activeId: 's-other', groupId: 'g1' })).toEqual({
      kind: 'open',
      sessionId: 's-new',
    });
  });

  it('本群还没有会话 → 建一个', () => {
    expect(resolveGroupSession({ sessions, activeId: null, groupId: 'g3' })).toEqual({
      kind: 'create',
    });
  });

  it('没选群且手上没有会话 → 什么都不做（避免建出不属于任何群的孤儿）', () => {
    expect(resolveGroupSession({ sessions, activeId: null, groupId: null })).toEqual({
      kind: 'keep',
    });
  });

  /**
   * 群删光之后 `groupId === null` 有第二种含义：没有任何会话该被显示。
   *
   * 2026-11-26 用户截图报障「群组删除了聊天记录还在」：库里 chat_group /
   * chat_session / chat_message 都已经是 0 行，但渲染层仍握着 activeId 与
   * messages，中间照旧渲染上一段对话。这条用例锁住「空群 ⇒ clear」。
   */
  it('没选群但还挂着会话 → 清掉（群删了，聊天记录不能留在屏幕上）', () => {
    expect(resolveGroupSession({ sessions, activeId: 's-new', groupId: null })).toEqual({
      kind: 'clear',
    });
  });
});

describe('删群后不留残影：清场接线', () => {
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const hooks = readFileSync(resolve(SRC, 'agent-chat/chat-page-hooks.ts'), 'utf-8');

  it('会话对齐 effect 真的处理 clear 分支，而不是只判了 keep/open/create', () => {
    expect(hooks).toContain("action.kind === 'clear'");
    // 判定与清理必须相连：只判不清 = 白判
    expect(hooks).toContain('clearSession()');
  });

  it('clearSession 只清渲染层，不对已删会话再发一次删除请求', () => {
    const logic = readFileSync(resolve(SRC, 'agent-chat/chat-logic.ts'), 'utf-8');
    const start = logic.indexOf('const clearSession = useCallback(');
    expect(start).toBeGreaterThan(-1);
    const body = logic.slice(start, logic.indexOf('}, [activeIdRef, resetSession, loadSessions])'));
    expect(body).toContain('resetSession()');
    expect(body).not.toContain('deleteSession');
  });
});
