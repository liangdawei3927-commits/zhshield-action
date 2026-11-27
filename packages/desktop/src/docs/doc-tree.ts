/**
 * 文档文件树的构建与查找（纯函数，无 IO，可直接单测）。
 *
 * 输入主进程给的扁平相对路径列表（`a/b/c.md`），输出按目录分层的树。
 * 渲染层只负责画，不在组件里做路径切分 —— 那是可测的逻辑，放在组件里就得靠
 * 渲染才验得了，也会让「同名文件 / 深层目录」这类结构问题漏到界面上。
 */
import type { DocEntryData } from '../types/electron';

/** 树节点：目录带 children，文件带自身元信息 */
export interface DocTreeNode {
  /** 展示名（目录名或文件名） */
  name: string;
  /** 相对项目根的完整路径（目录也带，用于展开状态与唯一 key） */
  path: string;
  kind: 'dir' | 'file';
  children: DocTreeNode[];
  /** 仅文件有：文件系统 mtime（毫秒） */
  updatedAt?: number;
  /** 仅文件有：字节数 */
  size?: number;
}

function emptyDir(name: string, path: string): DocTreeNode {
  return { name, path, kind: 'dir', children: [] };
}

/**
 * 把扁平路径列表构建成目录树。
 *
 * 排序规则：目录在前、文件在后，同类按名称比较（`zh-Hans` 排序，中文目录名不会
 * 排到字母之后）。同一目录下的重复路径（主进程理论上不会给，但入参不可信）只保留首个。
 */
export function buildDocTree(entries: readonly DocEntryData[]): DocTreeNode {
  const root = emptyDir('', '');
  const dirCache = new Map<string, DocTreeNode>([['', root]]);

  /** 逐段下钻，缺失的目录节点按需创建 */
  function ensureDir(segments: string[]): DocTreeNode {
    let current = root;
    let acc = '';
    for (const seg of segments) {
      acc = acc ? `${acc}/${seg}` : seg;
      let node = dirCache.get(acc);
      if (!node) {
        node = emptyDir(seg, acc);
        dirCache.set(acc, node);
        current.children.push(node);
      }
      current = node;
    }
    return current;
  }

  for (const entry of entries) {
    const segments = entry.path.split('/').filter(Boolean);
    if (segments.length === 0) continue;
    const fileName = segments[segments.length - 1]!;
    const parent = ensureDir(segments.slice(0, -1));
    if (parent.children.some((c) => c.kind === 'file' && c.name === fileName)) continue;
    parent.children.push({
      name: fileName,
      path: entry.path,
      kind: 'file',
      children: [],
      updatedAt: entry.updatedAt,
      size: entry.size,
    });
  }

  sortTree(root);
  return root;
}

/** 递归排序：目录优先、同类按名称 */
function sortTree(node: DocTreeNode): void {
  node.children.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans');
  });
  for (const child of node.children) {
    if (child.kind === 'dir') sortTree(child);
  }
}

/**
 * 树里的文件总数与目录总数（用于「共 N 篇」这类说明文案）。
 *
 * 空树要说「0 篇」而不是「没有」，两者对用户是不同信息：前者是扫过但没找到，
 * 后者会让人怀疑功能没生效。
 */
export function countTree(node: DocTreeNode): { files: number; dirs: number } {
  let files = 0;
  let dirs = 0;
  for (const child of node.children) {
    if (child.kind === 'file') {
      files += 1;
    } else {
      dirs += 1;
      const sub = countTree(child);
      files += sub.files;
      dirs += sub.dirs;
    }
  }
  return { files, dirs };
}

/**
 * 在某目录节点下按相对路径找文件节点（用于「从树里定位当前打开的文件」）。
 *
 * 找不到返回 null —— 目录被折叠或文件被删时，调用方据此显示「文档不存在」，
 * 而不是把旧的预览内容继续挂着让人以为还存在。
 */
export function findDocNode(root: DocTreeNode, path: string): DocTreeNode | null {
  const segments = path.split('/').filter(Boolean);
  let current: DocTreeNode = root;
  for (const seg of segments) {
    const next = current.children.find((c) => c.name === seg);
    if (!next) return null;
    current = next;
  }
  return current === root ? null : current;
}

/**
 * 某路径所有祖先目录的相对路径（父在前、祖父在后）。
 *
 * 用于「从侧栏入口点进某个文件」时自动展开沿途目录 —— 否则文件在树里可见
 * 但被折叠的父目录挡着，用户会以为它没被选中。
 */
export function ancestorDirs(path: string): string[] {
  const segments = path.split('/').filter(Boolean);
  const result: string[] = [];
  let acc = '';
  for (const seg of segments.slice(0, -1)) {
    acc = acc ? `${acc}/${seg}` : seg;
    result.push(acc);
  }
  return result;
}
