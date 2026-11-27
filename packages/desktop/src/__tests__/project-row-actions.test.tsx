/**
 * 侧边栏「项目管理」里项目行的行内动作（2026-11-26，2026-12 修订）。
 *
 * 用户原话（第一轮）：「把侧边栏的项目管理里面的『切换到 Agent 多模型讨论』按钮删除，
 * 应该顶部导航栏已经有了 Agent 页面切换按钮了」。
 * 用户原话（第二轮）：「那个多 Agent 圆桌功能其实是有问题的，需要删除」。
 *
 * 守着四件事：
 *   1) 行内只剩三枚：画像 / 报告 / 删除 —— 第 4 个「切到 Agent 工作区」不许复活，
 *      「多 Agent 圆桌」也不许复活（它已被结果页的「多Agent核实」取代）；
 *   2) 每枚按钮的可读名都是**真文案**，不是漏翻的键名
 *      （`t('nav.roundtable')` 这句话曾经连键都不存在，界面上直接显示 "nav.roundtable"）；
 *   3) 顶部栏那枚工作区切换仍在（删的是重复入口，不是删功能）；
 *   4) `onOpenAgent` 这条 props 链整条拔掉，不留「类型里有、界面没有」的死参数。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { I18nProvider } from '../i18n';
import { ProjectRowActions } from '../components/layout/project-row-actions';

vi.stubGlobal('navigator', { language: 'zh-Hans' });

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function render(): string {
  return renderToStaticMarkup(
    <I18nProvider>
      <ProjectRowActions
        project={{ name: '演示项目', path: '/tmp/demo' }}
        index={0}
        onClose={() => {}}
        onRequestDelete={() => {}}
        onOpenProjectProfile={() => {}}
        onOpenProjectReports={() => {}}
      />
    </I18nProvider>,
  );
}

describe('项目行内动作只剩三枚', () => {
  it('画像 / 报告 / 删除 都在', () => {
    const html = render();
    expect(html).toContain('aria-label="项目画像"');
    expect(html).toContain('aria-label="报告中心"');
    expect(html).toContain('aria-label="删除项目 演示项目"');
  });

  it('按钮总数是 3：多一枚就说明有人把 Agent 入口或圆桌加回来了', () => {
    expect(render().match(/<button /g) ?? []).toHaveLength(3);
  });

  it('不再有「切到 Agent 工作区」那枚（它和顶栏切换按钮是同一个动作）', () => {
    const html = render();
    expect(html).not.toContain('切换到 Agent 多模型讨论');
    // 那枚按钮独有的图标路径（两个重叠对话气泡）也不该再出现
    expect(html).not.toContain('M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z');
  });

  it('「多 Agent 圆桌」入口已下线（功能迁去结果页的「多Agent核实」）', () => {
    const html = render();
    expect(html).not.toContain('多 Agent 圆桌');
    // 圆桌图标（单气泡 + 三个点）独有路径也不该再出现
    expect(html).not.toContain('M21 11.5a8.4 8.4 0 0 1-9 8.4');
  });

  /**
   * 可读名必须是人话。漏翻时 i18next 原样返回键名，界面上就是
   * `nav.roundtable`（2026-11-26 实测：这条键在五个语种里都不存在）。
   * 用「点号 + 小写」判键名，不会误伤「多 Agent 圆桌」这类正常文案。
   */
  it('每枚按钮的 aria-label 都是文案，不是漏翻的键名', () => {
    const labels = [...render().matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]!);
    expect(labels.length).toBe(3);
    expect(labels.filter((l) => /^[a-z][\w]*\.[\w.]+$/.test(l))).toEqual([]);
  });
});

describe('接线：重复入口删干净、功能入口没删错', () => {
  const actions = readFileSync(resolve(SRC, 'components/layout/project-row-actions.tsx'), 'utf-8');
  const projects = readFileSync(resolve(SRC, 'components/layout/sidebar-projects.tsx'), 'utf-8');
  const sidebar = readFileSync(resolve(SRC, 'components/layout/Sidebar.tsx'), 'utf-8');

  it('onOpenAgent 这条 props 链整条拔掉（含类型定义）', () => {
    for (const [name, src] of [
      ['project-row-actions', actions],
      ['sidebar-projects', projects],
      ['Sidebar', sidebar],
    ] as const) {
      expect(src, `${name} 仍留着 onOpenAgent`).not.toContain('onOpenAgent');
    }
  });

  it('顶部栏的工作区切换没被误删：它才是唯一入口', () => {
    const titleBar = readFileSync(resolve(SRC, 'components/layout/title-bar.tsx'), 'utf-8');
    expect(titleBar).toContain('<WorkspaceSwitchButton');
    const switcher = readFileSync(resolve(SRC, 'components/layout/workspace-switch.tsx'), 'utf-8');
    expect(switcher).toContain("t('layout.switchToAgent')");
  });
});
