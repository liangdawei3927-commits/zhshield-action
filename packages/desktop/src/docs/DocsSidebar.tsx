/**
 * Agent 工作区右侧文档栏（2026-11-25 从盾侧「项目管理 → 文档」迁入）。
 *
 * ## 为什么放在 Agent 侧
 *
 * Agent 侧讨论的是「这个功能怎么拆、这段代码怎么写」，设计文档就是讨论上下文
 * 的一部分。为了看一篇 README 切回盾侧，会把正在进行的讨论打断。
 *
 * ## 这里只放目录，正文在中间内容区（2026-11-25 改）
 *
 * 上一版把「目录 + 预览」上下摞在 380px 的侧栏里，正文被挤到不足 30 个汉字一行，
 * 表格和代码块直接变形。现在侧栏退化成**目录**：宽度收到 280（与盾侧侧边栏一致），
 * 点一篇文档就把正文放进中间内容区，宽度交给阅读而不是列表。
 *
 * 状态（列表 / 选中 / 正文）由父组件 `ChatPage` 持有 —— 侧栏与中间的阅读区
 * 要读同一份选中状态，两侧各持一份必然会不一致。**展开与否也由父组件控制**
 * （2026-11-25 起折叠按钮在品牌栏上，左右各一枚，栏内不再自带收起按钮）。
 *
 * ## 只读
 *
 * 沿用 `electron/ipc/docs-files.ts` 的只读边界：第一版不做编辑与保存，
 * 写盘需要的备份 / 冲突比对 / 撤销闭环尚未建立，此时开放写口会静默覆盖用户内容。
 */
import { useT } from '../i18n';
import { DocTree } from './DocTree';
import type { DocsState } from './docs-logic';
import { PANEL_HEADER } from '../agent-chat/panel-header';

/** 侧栏宽度：与盾侧侧边栏（280）一致，够放下缩进后的文件名 */
const PANEL_WIDTH = 280;

/** 空态 / 错误的统一外观：一条提示 + 可选的重试 */
function Notice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const t = useT();
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 px-4 text-center">
      <p className="text-[13px] text-zh-ink m-0 leading-relaxed">{text}</p>
      {onRetry && (
        <button
          onClick={onRetry}
          className="text-[12px] px-3 py-1.5 rounded-md border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer hover:text-zh-ink"
        >
          {t('docs.retry')}
        </button>
      )}
    </div>
  );
}

function BookGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
      <path d="M9 7h7M9 11h5" />
    </svg>
  );
}

/** 栏头：标题 + 篇数 + 刷新（折叠入口在品牌栏右上角，这里不再重复放一枚） */
function DocsHeader({ fileCount, onReload }: { fileCount: number; onReload: () => void }) {
  const t = useT();
  return (
    <div className={`${PANEL_HEADER} gap-2 px-3`}>
      <span className="text-zh-ink-2">
        <BookGlyph />
      </span>
      <span className="text-[13px] font-semibold text-zh-ink shrink-0">{t('docs.title')}</span>
      <span className="text-[11px] text-zh-muted truncate">
        {t('docs.count', { count: fileCount })}
      </span>
      <div className="flex items-center gap-0.5" style={{ marginLeft: 'auto' }}>
        <button
          onClick={onReload}
          className="flex items-center justify-center w-6 h-6 rounded border-none cursor-pointer bg-transparent text-zh-muted hover:bg-zh-panel hover:text-zh-ink-2 transition-colors"
          title={t('docs.refresh')}
          aria-label={t('docs.refresh')}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 12a9 9 0 019-9 9.75 9.75 0 016.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
            <path d="M21 12a9 9 0 01-9 9 9.75 9.75 0 01-6.74-2.74L3 16" />
            <path d="M3 21v-5h5" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/** 列表三态：加载中 / 读取失败 / 没有文档 */
function DocsListStates({ docs }: { docs: DocsState }) {
  const t = useT();
  if (docs.listLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <span className="text-[13px] text-zh-ink-2">{t('docs.loadingList')}</span>
      </div>
    );
  }
  if (docs.listError) return <Notice text={docs.listError} onRetry={docs.reload} />;
  if (docs.fileCount === 0) return <Notice text={t('docs.empty')} onRetry={docs.reload} />;
  return (
    <div className="flex-1 min-h-0 overflow-auto">
      <DocTree
        root={docs.tree}
        expanded={docs.expanded}
        activePath={docs.activePath}
        onToggleDir={docs.toggleDir}
        onSelectFile={docs.selectFile}
      />
    </div>
  );
}

export interface DocsSidebarProps {
  /** 文档状态由 ChatPage 持有：侧栏与中间阅读区必须读同一份 */
  docs: DocsState;
  /** 点文件 = 在中间内容区打开这篇 */
  onOpenFile: (path: string) => void;
  /** 是否展开：由品牌栏右侧的折叠按钮控制（**整栏收起，不留窄条**） */
  open: boolean;
}

export function DocsSidebar({ docs, onOpenFile, open }: DocsSidebarProps) {
  const t = useT();
  if (!open) return null;
  return (
    <aside
      aria-label={t('docs.title')}
      className="flex flex-col shrink-0 min-h-0 bg-zh-card border-l border-zh-line"
      style={{ width: PANEL_WIDTH }}
    >
      <DocsHeader fileCount={docs.fileCount} onReload={docs.reload} />
      <DocsListStates docs={{ ...docs, selectFile: onOpenFile }} />
    </aside>
  );
}
