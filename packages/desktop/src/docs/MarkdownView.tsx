/**
 * Markdown 渲染组件（解析树 → React 元素）。
 *
 * 关键安全性质：**全程不产生 `dangerouslySetInnerHTML`**，也不解析原始 HTML。
 * 文档里写 `<img src=x onerror=alert(1)>` 会被当成普通文字显示。这是本仓把
 * Markdown 定义为攻击面（security 域 `scanMarkdownHiddenLinks`）的前提下，
 * 客户端渲染侧必须守住的边界。
 *
 * 外链一律交给主进程的 `app:openExternal`（只放行 https），且不在应用内导航
 * —— 主进程的 `will-navigate` 本就拦截外部跳转，这里给出可理解的降级。
 */
import type { ReactNode } from 'react';
import type { BlockNode, ListItem, SourceLines, TableCell } from './md-blocks';
import type { InlineNode } from './md-inline';
import { LINE_END_ATTR, LINE_START_ATTR } from './selection-to-range';

/** 外链点击：交给主进程打开默认浏览器（失败静默，不阻断阅读） */
function openExternal(href: string): void {
  void window.electronAPI?.openExternal?.(href);
}

/** 行内节点 → React 元素 */
function renderInline(nodes: readonly InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, idx): ReactNode => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return node.value;
      case 'code':
        return (
          <code
            key={key}
            className="px-1 py-0.5 rounded text-[0.9em] font-mono text-zh-ink"
            style={{ background: 'rgb(var(--zh-bg-secondary))' }}
          >
            {node.value}
          </code>
        );
      case 'strong':
        return (
          <strong key={key} className="font-semibold text-zh-ink">
            {renderInline(node.children, key)}
          </strong>
        );
      case 'em':
        return <em key={key}>{renderInline(node.children, key)}</em>;
      case 'del':
        return (
          <del key={key} className="opacity-70">
            {renderInline(node.children, key)}
          </del>
        );
      case 'link': {
        const isExternal = /^https?:/i.test(node.href);
        // 页内锚点不跳转也不打开浏览器：本页没有锚点体系，点了只会让人以为坏了
        if (node.href.startsWith('#')) {
          return (
            <span key={key} className="underline decoration-dotted">
              {renderInline(node.children, key)}
            </span>
          );
        }
        return (
          <a
            key={key}
            href={node.href}
            className="text-zh-brand underline cursor-pointer"
            onClick={(e) => {
              // 一律阻止默认导航：Electron 内点击不该把应用窗口带到外部页面
              e.preventDefault();
              if (isExternal) openExternal(node.href);
            }}
          >
            {renderInline(node.children, key)}
          </a>
        );
      }
      default:
        return null;
    }
  });
}

/** 标题字号阶梯（h1 最大，h6 与正文同字号但加粗） */
const HEADING_CLASS: Record<number, string> = {
  1: 'text-2xl font-bold mt-6 mb-3 pb-2 border-b border-zh-line',
  2: 'text-xl font-bold mt-6 mb-3 pb-1.5 border-b border-zh-line',
  3: 'text-lg font-semibold mt-5 mb-2',
  4: 'text-base font-semibold mt-4 mb-2',
  5: 'text-[15px] font-semibold mt-3 mb-1.5',
  6: 'text-[15px] font-semibold mt-3 mb-1.5 opacity-80',
};

function renderCell(cell: TableCell, key: string): ReactNode {
  const align = cell.align ?? undefined;
  return (
    <td
      key={key}
      className="px-2.5 py-1.5 border border-zh-line align-top"
      style={{ textAlign: align }}
    >
      {renderInline(cell.nodes, key)}
    </td>
  );
}

/**
 * 行号属性：挂在块元素上，供「选中发送行」反查（见 `selection-to-range.ts`）。
 *
 * 没有行号的块（手工构造）就不挂属性，于是它内部的选区向上找不到标记 ——
 * 那正好是我们要的：宁可没有入口，也不猜一个行号发给 Agent。
 */
function lineAttrs(source: SourceLines | undefined): Record<string, string | number> {
  if (!source) return {};
  return { [LINE_START_ATTR]: source.start, [LINE_END_ATTR]: source.end };
}

function renderListItem(item: ListItem, key: string): ReactNode {
  return (
    <li key={key} className="mb-1 leading-relaxed" {...lineAttrs(item.source)}>
      {item.checked !== null && (
        <input
          type="checkbox"
          checked={item.checked}
          readOnly
          className="mr-1.5 align-middle"
          aria-label={item.checked ? '已完成' : '未完成'}
        />
      )}
      {renderInline(item.nodes, key)}
      {/* 列表项内的子块（嵌套列表 / 代码块 / 引用）：不渲染就会把它们压平成同级文字 */}
      {item.children.length > 0 && renderBlockList(item.children, `${key}-c`)}
    </li>
  );
}

/** 表格渲染（从 renderBlock 拆出：合并写会让它超过 80 行阈值） */
function renderTable(block: Extract<BlockNode, { type: 'table' }>, key: string): ReactNode {
  return (
    <div key={key} className="my-3 overflow-x-auto" {...lineAttrs(block.source)}>
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr style={{ background: 'rgb(var(--zh-bg-secondary))' }}>
            {block.header.map((cell, idx) => (
              <th
                key={`${key}-h-${idx}`}
                className="px-2.5 py-1.5 border border-zh-line font-semibold"
                style={{ textAlign: cell.align ?? undefined }}
              >
                {renderInline(cell.nodes, `${key}-h-${idx}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, rIdx) => (
            <tr key={`${key}-r-${rIdx}`}>
              {row.map((cell, cIdx) => renderCell(cell, `${key}-r-${rIdx}-${cIdx}`))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 列表渲染（有序 / 无序与任务列表共用） */
function renderList(block: Extract<BlockNode, { type: 'list' }>, key: string): ReactNode {
  const Tag = block.ordered ? 'ol' : 'ul';
  return (
    <Tag
      key={key}
      className={`my-2.5 pl-5 ${block.ordered ? 'list-decimal' : 'list-disc'}`}
      start={block.ordered ? block.start : undefined}
      {...lineAttrs(block.source)}
    >
      {block.items.map((item, idx) => renderListItem(item, `${key}-${idx}`))}
    </Tag>
  );
}

function renderBlock(block: BlockNode, key: string): ReactNode {
  switch (block.type) {
    case 'heading': {
      const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return (
        <Tag key={key} className={HEADING_CLASS[block.level] ?? ''} {...lineAttrs(block.source)}>
          {renderInline(block.nodes, key)}
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p key={key} className="my-2.5 leading-relaxed" {...lineAttrs(block.source)}>
          {renderInline(block.nodes, key)}
        </p>
      );
    case 'code':
      return (
        // 行号挂在最外层容器上：代码块的语言标签与 <pre> 都属于同一段原文
        <div key={key} className="my-3" {...lineAttrs(block.source)}>
          {block.lang && (
            <div className="text-[12px] uppercase tracking-wider text-zh-muted mb-1">
              {block.lang}
            </div>
          )}
          <pre
            className="m-0 p-3 rounded-md overflow-x-auto text-[13px] leading-relaxed font-mono"
            style={{ background: 'rgb(var(--zh-bg-secondary))' }}
          >
            <code>{block.value}</code>
          </pre>
        </div>
      );
    case 'quote':
      return (
        <blockquote
          key={key}
          className="my-3 pl-3 border-l-2 text-zh-ink opacity-90"
          style={{ borderColor: 'rgb(var(--zh-brand))' }}
          {...lineAttrs(block.source)}
        >
          {renderBlockList(block.children, key)}
        </blockquote>
      );
    case 'list':
      return renderList(block, key);
    case 'table':
      return renderTable(block, key);
    case 'hr':
      return <hr key={key} className="my-5 border-0 border-t border-zh-line" {...lineAttrs(block.source)} />;
    default:
      return null;
  }
}

function renderBlockList(blocks: readonly BlockNode[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, idx) => renderBlock(block, `${keyPrefix}-${idx}`));
}

/** Markdown 预览：接收已解析的块数组，渲染为只读文档流 */
export function MarkdownView({ blocks }: { blocks: readonly BlockNode[] }) {
  return (
    /* 正文用墨而不是次级（VI §5.3）：15px 的长段落配 #4B5E5C 在浅底上偏灰，
       读久了疲劳；次级色留给内联代码、引用、说明文字这些真正的次要信息。 */
    <div className="text-[15px] leading-[1.75] text-zh-ink zh-md">
      {renderBlockList(blocks, 'b')}
    </div>
  );
}
