/**
 * 聊天 ⇄ 文档 的图标切换（2026-11-26 用户要求）。
 *
 * 原话：「把返回对话按钮改成聊天和文档两种图标按钮，在聊天页显示文档图标按钮
 * 点击进入已经打开的文档，在文档页面点击聊天图标按钮返回群聊页面」。
 *
 * 守住四件事：
 *   1) 按钮图标画的是**目标**（去文档 = 纸，回聊天 = 气泡），可读名跟着目标走；
 *   2) 聊天页那枚只在确实开着文档时出现（点过去不能是一片空白）；
 *   3) 两边的入口都真的接到 `setDocOpen(true/false)` 上，不是画了不接；
 *   4) 两栏里这枚图标落在**同一个像素**上：同一条 `VIEW_SLOT`（贴右端）+
 *      同一条 `PANEL_GUTTER`（右内边距）。2026-11-26 用户两次提：
 *      「文档按钮的图标应该也在最后边，群聊按钮图标一样」→「两个图标的位置
 *      没有完全对接，点击切换有点错位」（后者是 px-4 / px-2 差 8px）。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { I18nProvider } from '../i18n';
import { ViewToggle } from '../components/ui/ViewToggle';
import { AgentBar } from '../agent-chat/ChatViews';

vi.stubGlobal('navigator', { language: 'zh-Hans' });

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);
}

/** 栏头里的其它东西都无关，这里只给「去文档」相关的两个 prop 值 */
function bar(openDocs: number, running = false): string {
  return render(
    <AgentBar
      title="前端开发群"
      agents={[]}
      channels={[]}
      thinkKey={null}
      streaming={{}}
      running={running}
      openDocs={openDocs}
      onOpenDocs={() => {}}
      onToggleManage={() => {}}
      onStop={() => {}}
    />,
  );
}

describe('图标按钮：画目标，不画现状', () => {
  it('去文档：纸页图标 + 「查看文档」', () => {
    const html = render(<ViewToggle to="docs" onToggle={() => {}} />);
    expect(html).toContain('查看文档');
    // 折角纸：这两段 path 是文件图标本体
    expect(html).toContain('M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z');
    // 不画对话气泡
    expect(html).not.toContain('M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z');
  });

  it('回聊天：对话气泡 + 「返回对话」', () => {
    const html = render(<ViewToggle to="chat" onToggle={() => {}} />);
    expect(html).toContain('返回对话');
    expect(html).toContain('M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z');
    expect(html).not.toContain('M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z');
  });

  it('纯图形按钮必须自带可读名（读屏与自动化只认 aria-label）', () => {
    expect(render(<ViewToggle to="docs" onToggle={() => {}} />)).toContain('aria-label="查看文档"');
    expect(render(<ViewToggle to="chat" onToggle={() => {}} />)).toContain('aria-label="返回对话"');
  });

  it('按钮尺寸与栏头其它工具按钮同基线（24px，不把 44px 栏头顶高）', () => {
    const html = render(<ViewToggle to="docs" onToggle={() => {}} />);
    expect(html).toContain('w-6 h-6');
  });
});

describe('聊天页栏头：只在开着文档时给入口', () => {
  it('开着 2 篇 → 出现文档图标', () => {
    const html = bar(2);
    expect(html).toContain('aria-label="查看文档"');
  });

  it('一篇都没开 → 不出现（点过去只有一片空白，是假入口）', () => {
    const html = bar(0);
    expect(html).not.toContain('aria-label="查看文档"');
    // 群名与其它工具仍在，说明整栏没被误删
    expect(html).toContain('前端开发群');
    expect(html).toContain('管理Agent');
  });
});

describe('位置：两栏的切换图标落在同一个像素上（切换时不许跳）', () => {
  it('聊天页：图标排在「管理Agent」与「停止」之后，且靠右（ml-auto）', () => {
    const html = bar(2, true);
    const manage = html.indexOf('管理Agent');
    const stop = html.indexOf('停止');
    const docs = html.indexOf('aria-label="查看文档"');
    expect(manage).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(manage);
    expect(docs).toBeGreaterThan(stop);
    // 靠右必须由 ml-auto 承担：塞进工具组里会跟着成员徽标的长短左右漂
    expect(html).toContain('ml-auto inline-flex items-center shrink-0');
  });

  it('两栏的图标用同一条 VIEW_SLOT，不各写一套类名', () => {
    const chat = readFileSync(resolve(SRC, 'agent-chat/ChatViews.tsx'), 'utf-8');
    const reader = readFileSync(resolve(SRC, 'docs/DocReader.tsx'), 'utf-8');
    expect(chat).toContain('className={VIEW_SLOT}');
    expect(reader).toContain('className={VIEW_SLOT}');
    // 常量本身得真的吸右
    const header = readFileSync(resolve(SRC, 'agent-chat/panel-header.ts'), 'utf-8');
    expect(header).toMatch(/export const VIEW_SLOT = '[^']*ml-auto/);
  });

  /**
   * 2026-11-26 第二次报障：「两个图标的位置没有完全对接，点击切换有点错位」。
   * 原因是两栏各写内边距：聊天 `px-4`、阅读区 `px-2`，同一枚图标左右跳 8px。
   * 现在都引用 `PANEL_GUTTER` —— 这条用例防的是「谁又手写一个 px-*」。
   */
  it('两栏栏头共用同一条右内边距（这是那 8px 错位的根因）', () => {
    const chat = readFileSync(resolve(SRC, 'agent-chat/ChatViews.tsx'), 'utf-8');
    const reader = readFileSync(resolve(SRC, 'docs/DocReader.tsx'), 'utf-8');
    const chatHeader = chat.split('\n').find((l) => l.includes('PANEL_HEADER_WRAP}')) ?? '';
    const readerHeader = reader.split('\n').find((l) => l.includes('PANEL_HEADER}')) ?? '';
    expect(chatHeader).toContain('gap-2 ${PANEL_GUTTER}');
    expect(readerHeader).toContain('gap-2 ${PANEL_GUTTER}');
    // 栏头自己再写一遍横向内边距就会把 gutter 覆盖掉，且两栏各写各的必然漂
    expect(chatHeader).not.toMatch(/\bpx-\d/);
    expect(readerHeader).not.toMatch(/\bpx-\d/);
  });
});

describe('接线：两个方向都真接到 docOpen 上', () => {
  it('聊天页的文档入口打开文档视图', () => {
    const center = readFileSync(resolve(SRC, 'agent-chat/chat-page-center.tsx'), 'utf-8');
    expect(center).toContain('count: vm.docs.openPaths.length');
    expect(center).toContain('open: () => vm.setDocOpen(true)');
  });

  it('文档页的聊天入口退回群聊', () => {
    const page = readFileSync(resolve(SRC, 'pages/ChatPage.tsx'), 'utf-8');
    expect(page).toContain('<DocsSidebar');
    const center = readFileSync(resolve(SRC, 'agent-chat/chat-page-center.tsx'), 'utf-8');
    expect(center).toContain('onClose={() => vm.setDocOpen(false)}');
  });

  it('入口文案走 i18n，不写死中文（五语种都要有）', () => {
    const toggle = readFileSync(resolve(SRC, 'components/ui/ViewToggle.tsx'), 'utf-8');
    expect(toggle).toContain("t('docs.viewDocs')");
    expect(toggle).toContain("t('docs.backToChat')");

    const dir = resolve(SRC, '..', '..', 'i18n', 'locales');
    for (const lang of ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko']) {
      const json = JSON.parse(readFileSync(resolve(dir, `${lang}.json`), 'utf-8')) as {
        docs: { viewDocs?: string; backToChat?: string };
      };
      expect(json.docs.viewDocs, `${lang}.docs.viewDocs`).toBeTruthy();
      expect(json.docs.backToChat, `${lang}.docs.backToChat`).toBeTruthy();
    }
  });
});
