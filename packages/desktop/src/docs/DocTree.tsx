/**
 * 文档页的左侧文件树（纯展示，展开状态由父组件持有）。
 *
 * 递归渲染 `DocTreeNode`：目录可折叠、文件可选中。深度用缩进表达，
 * 不画连接线 —— 缩进在深目录里已足够辨识，线会让窄栏显得嘈杂。
 */
import { type DocTreeNode } from './doc-tree';

interface DocTreeProps {
  root: DocTreeNode;
  /** 已展开的目录路径集合 */
  expanded: ReadonlySet<string>;
  /** 当前选中的文件相对路径 */
  activePath: string | null;
  onToggleDir: (path: string) => void;
  onSelectFile: (path: string) => void;
}

/** 单个节点的行高与缩进：与侧栏项目行保持同一密度 */
const ROW_CLASS =
  'w-full flex items-center gap-1.5 px-2 py-1 rounded-md border-none cursor-pointer text-left bg-transparent transition-colors';

function DirRow({
  node,
  depth,
  open,
  onToggle,
}: {
  node: DocTreeNode;
  depth: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      className={`${ROW_CLASS} hover:bg-zh-panel text-zh-ink`}
      style={{ paddingLeft: 8 + depth * 12 }}
      aria-expanded={open}
      title={node.path}
    >
      {/* 折叠箭头：与文件图标共用视觉重量 */}
      <svg
        width="10"
        height="10"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{
          flexShrink: 0,
          transform: open ? 'rotate(90deg)' : 'none',
          transition: 'transform 120ms ease-out',
        }}
      >
        <path d="M9 6l6 6-6 6" />
      </svg>
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flexShrink: 0 }}
      >
        <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
      </svg>
      <span className="text-[13px] truncate">{node.name}</span>
    </button>
  );
}

function FileRow({
  node,
  depth,
  active,
  onSelect,
}: {
  node: DocTreeNode;
  depth: number;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      className={`${ROW_CLASS} hover:bg-zh-panel text-zh-ink ${active ? 'bg-zh-panel font-medium' : ''}`}
      style={{ paddingLeft: 8 + depth * 12 + 16 }}
      aria-current={active ? 'true' : undefined}
      title={node.path}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={active ? 'text-zh-brand' : ''}
        style={{ flexShrink: 0 }}
      >
        <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
        <path d="M14 2v6h6" />
      </svg>
      <span className="text-[13px] truncate">{node.name}</span>
    </button>
  );
}

/** 递归渲染一层节点 */
function renderLevel(
  nodes: readonly DocTreeNode[],
  depth: number,
  props: DocTreeProps,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'dir') {
      const open = props.expanded.has(node.path);
      out.push(
        <DirRow
          key={`d:${node.path}`}
          node={node}
          depth={depth}
          open={open}
          onToggle={() => props.onToggleDir(node.path)}
        />,
      );
      if (open) {
        out.push(...renderLevel(node.children, depth + 1, props));
      }
    } else {
      out.push(
        <FileRow
          key={`f:${node.path}`}
          node={node}
          depth={depth}
          active={props.activePath === node.path}
          onSelect={() => props.onSelectFile(node.path)}
        />,
      );
    }
  }
  return out;
}

/** 文档树：根节点自身不渲染，只渲染其子节点 */
export function DocTree(props: DocTreeProps) {
  return <div className="py-1">{renderLevel(props.root.children, 0, props)}</div>;
}
