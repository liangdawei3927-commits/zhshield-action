/**
 * 工作区拆分的结构与行为守卫（码盾 / Agent 分成两个独立页面）。
 *
 * 用户要的是「把码盾和多 Agent 分成两个独立的功能页面，一个负责守护，一个负责讨论开发」，
 * 所以这里锁的不是「有个按钮能跳转」，而是**两侧壳层真的不同**：
 *
 * 1) 切换按钮在侧边栏按钮**前面**（同一行、右侧成组），且只写目的地（Agent / Shield）；
 * 2) Agent 侧不渲染第二行十域导航 —— 那些分类和讨论无关，留着等于告诉用户还在治理台；
 * 3) Agent 侧不渲染设置侧边栏开关 —— 那一侧没有设置侧边栏，留一个死按钮比没有更糟；
 * 4) 没有项目时给出回码盾的出口，而不是一片空白。
 *
 * node 环境无 DOM，用 `renderToStaticMarkup` 做结构断言（useEffect 不执行，
 * 故红绿灯占位按「全屏」保守值渲染，与本用例无关）。
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../i18n';
import { TitleBar, brandContentLeftInset } from '../components/layout/title-bar';
import { TRAFFIC_LIGHT_OFFSET } from '../hooks/useMacOSTrafficLightInset';
import { AgentWorkspace } from '../components/layout/agent-workspace';
import { navItems } from '../components/layout/nav-items';

vi.stubGlobal('navigator', { language: 'zh-Hans' });

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);
}

/** 只截切换按钮自身的 HTML，避免用全局断言误伤品牌 LOGO / 项目文件夹图标 */
function switchButtonHtml(html: string): string {
  const start = html.indexOf('data-workspace-switch');
  expect(start).toBeGreaterThan(-1);
  const close = html.indexOf('</button>', start) + '</button>'.length;
  return html.slice(start, close);
}

const PROJECTS = [
  { name: 'alpha', path: '/tmp/alpha' },
  { name: 'beta', path: '/tmp/beta' },
];

/** Agent 壳层的入参：文档栏折叠状态由 `AgentWorkspaceView` 持有，这里只验版式 */
function agentShell(
  children: React.ReactNode,
  opts: { projects?: typeof PROJECTS; index?: number; docsOpen?: boolean } = {},
): string {
  // 缺省跟随产品默认：进 Agent 侧时文档栏是**收起**的（2026-11-26 用户要求）
  const { projects = PROJECTS, index = 0, docsOpen = false } = opts;
  return render(
    <AgentWorkspace
      projects={projects}
      currentProjectIndex={index}
      onExit={() => {}}
      docsSidebarOpen={docsOpen}
      onToggleDocsSidebar={() => {}}
    >
      {children}
    </AgentWorkspace>,
  );
}

/** 取某个面板折叠按钮自身的 HTML（从 `<button` 起，别漏掉 marker 之前的属性） */
function panelButtonHtml(html: string, marker: string): string {
  const markerAt = html.indexOf(`data-panel-toggle="${marker}"`);
  expect(markerAt).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<button', markerAt);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</button>', markerAt) + '</button>'.length);
}

describe('品牌栏的工作区切换按钮', () => {
  it('守护侧按钮只写目的地 Agent，且按钮内不再有聊天图标', () => {
    const html = render(
      <TitleBar
        onOpenSettings={() => {}}
        sidebarOpen={false}
        workspace="shield"
        onToggleWorkspace={() => {}}
      />,
    );
    expect(html).toContain('data-workspace-switch="agent"');
    const button = switchButtonHtml(html);
    expect(button).toContain('>Agent<');
    expect(button).not.toContain('<svg');
    expect(button).not.toContain('Agent/Shield');
    expect(html).not.toContain('layout.workspace');
  });

  it('Agent 侧按钮只写目的地 Shield，去向仍是码盾', () => {
    const html = render(<TitleBar workspace="agent" onToggleWorkspace={() => {}} />);
    expect(html).toContain('data-workspace-switch="shield"');
    const button = switchButtonHtml(html);
    expect(button).toContain('>Shield<');
    expect(button).not.toContain('<svg');
    expect(button).not.toContain('Agent/Shield');
    expect(html).toContain('返回码盾守护');
    // 品牌文字默认沿用码盾主页，而不是「Agent」工作区名
    expect(html).toContain('智汇码盾');
  });

  it('切换按钮排在侧边栏按钮**前面**（同一行右侧，外层先切换后设置）', () => {
    const html = render(
      <TitleBar
        onOpenSettings={() => {}}
        sidebarOpen={false}
        workspace="shield"
        onToggleWorkspace={() => {}}
      />,
    );
    const switchAt = html.indexOf('data-workspace-switch');
    const settingsTitleAt = html.indexOf('title="展开侧边栏"');
    expect(switchAt).toBeGreaterThan(-1);
    expect(settingsTitleAt).toBeGreaterThan(-1);
    expect(switchAt, '工作区切换必须在侧边栏开关之前').toBeLessThan(settingsTitleAt);
  });

  it('没给切换回调就不渲染切换按钮（欢迎页等场景没有两个工作区可切）', () => {
    const html = render(<TitleBar onOpenSettings={() => {}} sidebarOpen={false} />);
    expect(html).not.toContain('data-workspace-switch');
  });
});

describe('Agent 工作区是独立壳层，不是盾侧的一个页面', () => {
  it('不渲染十域导航（第二行分类 nav）', () => {
    const html = agentShell(<div>chat-body</div>);
    expect(html).not.toContain('zh-nav-block');
    for (const item of navItems) {
      expect(html, `Agent 侧不该出现导航分类 ${item.id}`).not.toContain(`data-nav-icon="${item.id}"`);
    }
  });

  it('不渲染设置侧边栏开关（那一侧没有设置侧边栏）', () => {
    const html = agentShell(<div>chat-body</div>);
    expect(html).not.toContain('title="展开侧边栏"');
    expect(html).not.toContain('title="收回侧边栏"');
    // 但「回码盾」的出口必须在，否则用户被困在这一侧
    expect(html).toContain('data-workspace-switch="shield"');
  });

  it('不再渲染项目条：品牌栏中间显示当前项目，群聊上方不留多余一行', () => {
    const html = agentShell(<div>chat-body</div>, { index: 1 });
    // 2026-11-25：整条项目条（含 agent.projectLabel 与项目切换按钮）移除
    expect(html).not.toContain('讨论项目');
    expect(html).not.toContain('projectLabel');
    expect(html).not.toContain('aria-current');
    // 品牌文字与码盾主页一致；当前项目名仍要在品牌栏中间可见，群聊主体照常渲染
    expect(html).toContain('智汇码盾');
    expect(html).not.toContain('layout.workspaceAgent');
    expect(html).toContain('beta');
    expect(html).toContain('chat-body');
  });

  it('一个项目都没有时给出回码盾的出口，而不是空白页', () => {
    const html = agentShell(<div>chat-body</div>, { projects: [] });
    expect(html).toContain('还没有可讨论的项目');
    expect(html).toContain('回码盾添加项目');
    // 没有项目时不渲染群聊主体：它拿不到 projectPath，只会自己报接口错误
    expect(html).not.toContain('chat-body');
  });
});

describe('品牌栏只剩右侧文档栏折叠按钮', () => {
  /**
   * 用户要求（2026-11-25）：删掉左上角那枚折叠按钮，聊天栏不再折叠。
   * 所以这里锁的是**没有**左侧按钮，而不是「有两个对称的按钮」——
   * 留一个死了的入口比没有更糟，用户会一直去点它。
   */
  it('左键区不再有聊天栏折叠按钮，只留右侧文档栏那一枚', () => {
    const html = agentShell(<div>chat-body</div>);
    expect(html).not.toContain('data-panel-toggle="chat"');
    expect(html).not.toContain('收起聊天侧边栏');
    expect(html).not.toContain('展开聊天侧边栏');
    const docsAt = html.indexOf('data-panel-toggle="docs"');
    expect(docsAt).toBeGreaterThan(-1);
    // 文档栏按钮仍在切换按钮之后（贴着窗口右缘）
    expect(docsAt).toBeGreaterThan(html.indexOf('data-workspace-switch'));
    // 盾侧没有这两栏，不该出现文档栏按钮
    const shield = render(<TitleBar onOpenSettings={() => {}} sidebarOpen={false} workspace="shield" />);
    expect(shield).not.toContain('data-panel-toggle="chat"');
    expect(shield).not.toContain('data-panel-toggle="docs"');
  });

  it('展开时提示「收起…」、收起时提示「展开…」，并带 aria-pressed 表达状态', () => {
    const open = agentShell(<div>chat-body</div>, { docsOpen: true });
    expect(open).toContain('title="收起文档侧边栏"');
    expect(panelButtonHtml(open, 'docs')).toContain('aria-pressed="false"');

    // 缺省（不传 docsOpen）= 产品默认状态：收起
    const closed = agentShell(<div>chat-body</div>);
    expect(closed).toContain('title="展开文档侧边栏"');
    expect(panelButtonHtml(closed, 'docs')).toContain('aria-pressed="true"');
    // i18n 键没命中会直接显示键名
    expect(closed).not.toContain('layout.expandDocsSidebar');
  });

  /**
   * 用户要求（2026-11-26）：「进 Agent 页面时右侧边栏不该是打开状态，只有点击才打开」。
   * 结构断言只能证明「这个入参下没有」，真正的默认值在 `AgentWorkspaceView` 与
   * `ChatPage` 的形参默认值里 —— 源码级守卫防止有人把 `useState(false)` 改回 true。
   */
  it('默认收起：文档栏进页面时不占位，开与不开都由按钮决定', () => {
    const app = readFileSync(resolve(SRC_DIR, 'App.tsx'), 'utf-8');
    expect(app).toMatch(/const \[docsSidebarOpen, setDocsSidebarOpen\] = useState\(false\)/);

    const chatPage = readFileSync(resolve(SRC_DIR, 'pages/ChatPage.tsx'), 'utf-8');
    expect(chatPage).toMatch(/docsOpen = false/);

    // 收起态下不渲染目录栏本身（不留窄条）
    const closed = agentShell(<div>chat-body</div>);
    expect(closed).not.toContain('项目文档');
  });

  it('折叠按钮自身不含品牌/项目图标上的文字，也不写死英文', () => {
    const html = agentShell(<div>chat-body</div>);
    const docs = panelButtonHtml(html, 'docs');
    expect(docs).toContain('<svg');
    expect(docs).not.toContain('Agent');
    expect(docs).not.toContain('Shield');
  });

  /**
   * 源码级守卫：撤掉入口要撤干净。
   *
   * 结构断言只能证明「当前渲染里没有」，证明不了「以后没人把它加回来」。
   * 这两处是曾经把按钮和面板连起来的两根线 —— 只要它们回到源码里，
   * 就说明有人重新做了「聊天栏可折叠」，而产品语义已经明确不要它。
   */
  it('ChatPage 与品牌栏源码里不再有「聊天栏可折叠」的接线', () => {
    const chatPage = readFileSync(resolve(SRC_DIR, 'pages/ChatPage.tsx'), 'utf-8');
    const titleBar = readFileSync(resolve(SRC_DIR, 'components/layout/title-bar.tsx'), 'utf-8');
    expect(chatPage).not.toContain('chatPanesOpen');
    expect(titleBar).not.toContain('onToggleChatSidebar');
    // 左两栏无条件渲染：不能出现「左栏外面套一个条件」
    const leftPanesAt = chatPage.indexOf('<LeftPanes');
    expect(leftPanesAt).toBeGreaterThan(-1);
    expect(chatPage.slice(leftPanesAt - 60, leftPanesAt)).not.toContain('&&');
  });

  /**
   * 用户反馈（当时左按钮还在）：左侧空隙比右侧大（全屏下 16 + gap-2 = 24，右侧 pr-3 = 12）。
   * 左侧占位自己承担「到边缘的距离」，左侧块不加 gap，两侧都正好 12。
   * 左按钮撤掉后这条约束依然成立：现在 LOGO 直接接在占位块后面。
   */
  it('全屏时左侧留白与右侧 pr-3 一致（12），窗口态让开红绿灯', () => {
    expect(brandContentLeftInset(true)).toBe(12);
    expect(brandContentLeftInset(false)).toBe(TRAFFIC_LIGHT_OFFSET);
    // 占位宽度就是左侧起始 x：SSR 下 useMacOSTrafficLightInset 兜底为「全屏」
    expect(agentShell(<div>chat-body</div>)).toContain('width:12px;flex-shrink:0');
  });
});
