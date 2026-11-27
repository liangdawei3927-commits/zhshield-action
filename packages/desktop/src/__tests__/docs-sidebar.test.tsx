/**
 * Agent 右侧文档目录 + 中间阅读区的结构守卫（2026-11-25 拆分后的形态）。
 *
 * node 环境无 DOM，useEffect 不执行：列表停在「加载中」是预期状态，
 * 本用例锁的是「栏头 / 宽度 / 只读 / 正文在中间」这几件不依赖 IPC 返回的事。
 *
 * 分工：目录在右栏（280，与盾侧一致），正文在中间内容区 —— 若哪天正文又回到
 * 侧栏，这里的断言会先红。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../i18n';
import { DocsSidebar } from '../docs/DocsSidebar';
import { DocReader } from '../docs/DocReader';
import { useDocs, type DocsState } from '../docs/docs-logic';
import type { BlockNode } from '../docs/md-blocks';

vi.stubGlobal('navigator', { language: 'zh-Hans' });

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);
}

/** 侧栏要的是 useDocs 的真实返回，用一层壳组件取（hook 不能在用例体里调） */
function SidebarHarness({ open = true }: { open?: boolean }): JSX.Element {
  const docs = useDocs('/tmp/zh-docs-sidebar');
  return <DocsSidebar docs={docs} onOpenFile={() => {}} open={open} />;
}

/** 阅读区用假状态：只验渲染分支，不碰 IPC */
function fakeDocs(over: Partial<DocsState> = {}): DocsState {
  return {
    entries: [],
    listLoading: false,
    listError: null,
    activePath: null,
    // 默认「打开的就只有当前这篇」——多标签行为另有 `docs-tabs.test.tsx`
    openPaths: over.activePath ? [over.activePath] : [],
    blocks: null,
    contentLoading: false,
    contentError: null,
    expanded: new Set<string>(),
    fileCount: 0,
    tree: { name: '', path: '', kind: 'dir', children: [] },
    selectFile: () => {},
    closeFile: () => {},
    toggleDir: () => {},
    reload: () => {},
    retryContent: () => {},
    ...over,
  };
}

describe('Agent 右侧文档目录', () => {
  it('展开时显示栏头、篇数与刷新入口（默认收起由页面决定，见 workspace-shell 用例）', () => {
    const html = render(<SidebarHarness />);
    expect(html).toContain('项目文档');
    expect(html).toContain('正在读取文档列表');
    expect(html).toContain('刷新文档列表');
    // 折叠入口已移到品牌栏，栏内不再重复放一枚（否则同一动作两个按钮）
    expect(html).not.toContain('收起文档栏');
    // i18n 键没命中时会直接显示键名，这里守住这一条
    expect(html).not.toContain('docs.title');
  });

  it('宽度与盾侧侧边栏一致（280），且只放目录、不渲染正文', () => {
    const html = render(<SidebarHarness />);
    expect(html).toContain('width:280px');
    expect(html).not.toContain('width:380px');
    // 正文加载文案属于中间阅读区，不该出现在目录栏里
    expect(html).not.toContain('正在读取文档…');
  });

  it('折叠后整栏不渲染（开关在品牌栏右上角，不留窄条）', () => {
    const html = render(<SidebarHarness open={false} />);
    expect(html).toBe('');
  });

  it('保持只读（不出现编辑 / 保存入口）', () => {
    const html = render(<SidebarHarness />);
    expect(html).not.toContain('保存');
    expect(html).not.toContain('编辑');
  });
});

describe('中间文档阅读区', () => {
  const blocks: BlockNode[] = [{ type: 'heading', level: 1, nodes: [{ type: 'text', value: '设计说明' }] }];

  it('顶部写清当前文件并给出返回对话入口', () => {
    const html = render(
      <DocReader
        docs={fakeDocs({ activePath: 'docs/design.md', blocks })}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('docs/design.md');
    expect(html).toContain('返回对话');
    // 正文在这里渲染（标题文本来自 blocks）
    expect(html).toContain('设计说明');
  });

  it('读取失败时给出原因与重试，而不是空白', () => {
    const html = render(
      <DocReader docs={fakeDocs({ activePath: 'a.md', contentError: '打开失败：EACCES' })} onClose={() => {}} />,
    );
    expect(html).toContain('打开失败：EACCES');
    expect(html).toContain('重新读取');
    expect(html).toContain('返回对话');
  });

  it('未选中时提示去右侧目录选一篇', () => {
    const html = render(<DocReader docs={fakeDocs()} onClose={() => {}} />);
    expect(html).toContain('从右侧目录选择一篇文档查看');
  });
});
