/**
 * 已打开文档的标签条（2026-11-26 第二版：**并入阅读区栏头那一行**）。
 *
 * ## 为什么并进栏头
 *
 * 用户原话：「把文档排序移到顶部导航栏，就是返回对话那一行」。上一版自己占了
 * 一行（栏头下面再来一条 32px），中间区实际可读高度白少一截，而这一条 90% 的
 * 时候只有两三个标签。并进栏头后，栏头里原来那行「完整路径」被标签取代 ——
 * 路径本来也只对当前那一篇有意义，标签的 `title` 里还留着全路径。
 *
 * 栏头高度仍是 44px（`agent-chat/panel-header.ts`，四栏对齐的基准），所以这里的
 * 标签一律 24px 高、不写 py-*，也不自带 border-b。
 *
 * ## 为什么 × 单独是按钮
 *
 * 标签本身是「切过去」，× 是「关掉」，两个动作方向相反。合成一个按钮就只能
 * 靠「点标签中间 vs 点角落」区分，误触代价是文档直接消失。拆开后 × 有自己的
 * `aria-label`（带上文件名），读屏与自动化都能指名关哪一篇。
 */
import { useT } from '../i18n';
import { tabLabel } from './doc-tabs-logic';

/** 单枚标签的最大宽度：够显示「001-架构总览.md」这类长名，再长就省略 */
const TAB_MAX_WIDTH = 180;

export function DocTabs({
  paths,
  activePath,
  onSelect,
  onClose,
}: {
  /** 打开顺序，标签从左到右就是这个顺序 */
  paths: readonly string[];
  activePath: string | null;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
}) {
  const t = useT();
  if (paths.length === 0) return null;

  return (
    // min-w-0 + overflow-x-auto：标签多了横向滚，不把右边的切换按钮挤出栏头。
    // zh-no-scrollbar 去掉滚出来的横条 —— 6px 的槽在 44px 的栏头里很显眼。
    <div
      role="tablist"
      aria-label={t('docs.opened')}
      className="zh-no-scrollbar flex items-center gap-1 flex-1 min-w-0 overflow-x-auto"
    >
      {paths.map((path) => {
        const active = path === activePath;
        const label = tabLabel(path, paths);
        return (
          <div
            key={path}
            className={`flex items-center gap-1 shrink-0 h-6 rounded-md border pl-2 pr-1 transition-colors ${
              active ? 'border-brand-200 bg-brand-50' : 'border-transparent hover:bg-zh-panel'
            }`}
            style={{ maxWidth: TAB_MAX_WIDTH }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              title={path}
              onClick={() => onSelect(path)}
              className={`min-w-0 text-[12px] truncate bg-transparent border-none p-0 cursor-pointer ${
                active ? 'text-brand-700 font-medium' : 'text-zh-ink-2 hover:text-zh-ink'
              }`}
            >
              {label}
            </button>
            <button
              type="button"
              onClick={() => onClose(path)}
              title={`${t('docs.closeTab')}：${label}`}
              aria-label={`${t('docs.closeTab')}：${label}`}
              className="flex items-center justify-center w-4 h-4 shrink-0 rounded-sm border-none bg-transparent cursor-pointer text-zh-muted hover:text-zh-ink hover:bg-zh-line transition-colors"
            >
              <svg
                width="9"
                height="9"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}
