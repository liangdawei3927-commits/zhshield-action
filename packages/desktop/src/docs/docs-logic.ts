/**
 * 文档页的数据状态（列表 / 当前文件 / 加载与错误）。
 *
 * 与页面组件分开的两个原因：
 *   1) 状态流转（加载中 → 有内容 / 失败 / 空）是可在 node 环境单测的逻辑；
 *   2) 页面组件只负责画，避免长方法超 80 行门禁。
 *
 * 一条纪律：**失败必须说清楚**。读文件失败时保留树可见、只把失败原因放在阅读区，
 * 不能整页变白 —— 用户会以为是应用挂了而不是这篇文档读不了。
 *
 * ## 为什么列表加载后不自动选中首篇（2026-11-25 改）
 *
 * 文档正文已经改到**中间内容区**打开，与对话流互斥。若进页面就自动选中首篇，
 * 用户切到 Agent 侧会直接看到一篇文档而不是刚才的对话 —— 打开文档必须是一次
 * 显式点击。这里只预先展开一级目录，让文件在树里可见。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DocEntryData } from '../types/electron';
import { buildDocTree, ancestorDirs, countTree, type DocTreeNode } from './doc-tree';
import { closeDoc, openDoc } from './doc-tabs-logic';
import { parseMarkdown, type BlockNode } from './md-blocks';

/** 文档 API（preload 注入；缺省视为能力未启用） */
interface DocsApi {
  list: (projectPath: string) => Promise<DocEntryData[]>;
  read: (projectPath: string, relPath: string) => Promise<{
    path: string;
    content: string;
    updatedAt: number;
    size: number;
  }>;
}

function getDocsApi(): DocsApi | undefined {
  return (window.electronAPI as unknown as { docs?: DocsApi } | undefined)?.docs;
}

/** 页面状态机：列表加载 / 选中文件 / 内容加载 各自独立，互不覆盖错误 */
export interface DocsState {
  entries: DocEntryData[];
  listLoading: boolean;
  listError: string | null;
  /** 正文正在显示哪一篇（标签条里的高亮项），null = 没有打开任何文档 */
  activePath: string | null;
  /** 已打开的文档，按打开顺序 —— 正文区的标签条直接渲染这个（2026-11-26 多文档） */
  openPaths: readonly string[];
  blocks: BlockNode[] | null;
  /**
   * 当前这篇的原文（未解析）。
   *
   * 只给「发给群聊」用：注入检测必须扫**原文** —— 解析后的 AST 丢掉了原始
   * HTML 与零宽字符，而那一类内容恰恰是 `scanMarkdownHiddenLinks` 要抓的东西。
   * 渲染仍然只用 `blocks`，不把原文交给 `MarkdownView`（那条零 HTML 通路不能破）。
   */
  rawContent: string | null;
  contentLoading: boolean;
  contentError: string | null;
  expanded: Set<string>;
  /** 树里的文件总数（用于「共 N 篇」文案） */
  fileCount: number;
  /** 构建好的目录树（页面直接渲染，不再二次切分路径） */
  tree: DocTreeNode;
  selectFile: (path: string) => void;
  /** 关掉一篇（连同它的标签）；关的是当前这篇时自动改选中相邻那篇 */
  closeFile: (path: string) => void;
  toggleDir: (path: string) => void;
  reload: () => void;
  /** 重新读取当前这篇（IPC 抖动或文件在盘上被改过时不必先切走再切回） */
  retryContent: () => void;
}

/**
 * 列表加载：项目切换或手动刷新时重来一次，切走时丢弃旧结果
 * （避免旧项目的文档列表串到新项目上）。
 *
 * 刷新会**清空已打开的标签** —— 列表可能已经变了，继续挂着旧路径会读到
 * 一篇不在树里的文档，而标签条又让人以为它还开着。
 */
function useDocList(
  projectPath: string,
  reloadToken: number,
  resetTabs: () => void,
  setExpanded: (dirs: Set<string>) => void,
): { entries: DocEntryData[]; loading: boolean; error: string | null } {
  const [entries, setEntries] = useState<DocEntryData[]>([]);
  // loading 与 error 合一个 state：两者互斥，合并后每次只触发一次重渲染
  const [status, setStatus] = useState<{ loading: boolean; error: string | null }>({
    loading: true,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;
    setStatus({ loading: true, error: null });
    resetTabs();

    const api = getDocsApi();
    if (!api?.list) {
      setStatus({ loading: false, error: '当前版本未启用文档接口，请重启应用。' });
      return;
    }

    void api
      .list(projectPath)
      .then((list) => {
        if (cancelled) return;
        const safe = Array.isArray(list) ? list : [];
        setEntries(safe);
        setStatus({ loading: false, error: null });
        // 只展开一级目录：文件在树里可见，但不替用户选中任何一篇
        // （选中即打开正文，会顶掉中间的对话流）
        const topDirs = new Set<string>();
        for (const entry of safe) {
          const segments = entry.path.split('/').filter(Boolean);
          if (segments.length > 1) topDirs.add(segments[0]!);
        }
        setExpanded(topDirs);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setEntries([]);
        setStatus({
          loading: false,
          error: `读取文档列表失败：${e instanceof Error ? e.message : String(e)}`,
        });
      });

    return () => {
      cancelled = true;
    };
    // 依赖只取 projectPath / reloadToken：resetTabs 与 setExpanded 都是稳定的
    // 包装（useCallback / setState），不该触发重新拉取。
  }, [projectPath, reloadToken]);

  return { entries, loading: status.loading, error: status.error };
}

/**
 * 内容加载：只依赖当前路径。
 *
 * 失败时**清空旧内容**：留着上一篇的 blocks 会让人以为读到的就是当前文件。
 *
 * ## 为什么带一份解析缓存（2026-11-26 多文档起）
 *
 * 单文档时每个路径只读一次，无所谓。有了标签条之后，来回切两次就得重读重解析，
 * 表现为「点一下标签 → 闪一下加载中」。缓存让切回已读过的文档时**首帧就有正文**，
 * 同时后台仍然重读一次（这些文件常被 Agent 正在改，缓存不能当真相），
 * 所以拿到的永远是最新内容，只是不必再等一帧空白。
 */
function useDocContent(
  projectPath: string,
  activePath: string | null,
  contentToken: number,
  cache: Map<string, { blocks: BlockNode[]; raw: string }>,
): {
  blocks: BlockNode[] | null;
  rawContent: string | null;
  loading: boolean;
  error: string | null;
} {
  const [blocks, setBlocks] = useState<BlockNode[] | null>(null);
  const [rawContent, setRawContent] = useState<string | null>(null);
  const [status, setStatus] = useState<{ loading: boolean; error: string | null }>({
    loading: false,
    error: null,
  });

  useEffect(() => {
    if (!activePath) {
      setBlocks(null);
      setRawContent(null);
      setStatus({ loading: false, error: null });
      return;
    }
    let cancelled = false;
    // 切回读过的文档：先把上次解析结果放出去，再后台重读（见函数头注释）
    const cached = cache.get(activePath);
    setBlocks(cached?.blocks ?? null);
    setRawContent(cached?.raw ?? null);
    setStatus({ loading: cached === undefined, error: null });

    const api = getDocsApi();
    if (!api?.read) {
      setStatus({ loading: false, error: '当前版本未启用文档接口，请重启应用。' });
      return;
    }

    void api
      .read(projectPath, activePath)
      .then((file) => {
        if (cancelled) return;
        const parsed = parseMarkdown(file.content);
        // 原文与解析结果一起缓存：注入检测要扫原文（AST 已丢掉隐藏字符）
        cache.set(activePath, { blocks: parsed, raw: file.content });
        setBlocks(parsed);
        setRawContent(file.content);
        setStatus({ loading: false, error: null });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        // 读失败就别再拿旧缓存糊过去：盘上那篇可能已经没了或没权限
        cache.delete(activePath);
        setBlocks(null);
        setRawContent(null);
        setStatus({
          loading: false,
          error: `打开失败：${e instanceof Error ? e.message : String(e)}`,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [projectPath, activePath, contentToken, cache]);

  return { blocks, rawContent, loading: status.loading, error: status.error };
}

/**
 * 载入列表；选中某一篇的动作由用户点击触发（`selectFile`），不自动选。
 *
 * ## 「打开的多篇」与「正在看的一篇」合成一个 state
 *
 * 两者必须**同时**变（关掉中间某篇时选中项要换人），拆成两个 state 就会出现
 * 「列表里已经没了、选中还指着它」的中间态，那正是正文显示上一篇内容的经典来源。
 */
export function useDocs(projectPath: string): DocsState {
  const [tabs, setTabs] = useState<{ paths: string[]; active: string | null }>({
    paths: [],
    active: null,
  });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [reloadToken, setReloadToken] = useState(0);
  const [contentToken, setContentToken] = useState(0);
  // 解析缓存 + 原文缓存：切回读过的文档时首帧就有正文（见 useDocContent 头注释）；
  // 原文另存一份供「发给群聊」前的注入检测使用
  const cache = useRef(new Map<string, { blocks: BlockNode[]; raw: string }>());

  const resetTabs = useCallback(() => {
    cache.current.clear();
    setTabs({ paths: [], active: null });
  }, []);
  const activePath = tabs.active;

  const list = useDocList(projectPath, reloadToken, resetTabs, setExpanded);
  const content = useDocContent(projectPath, activePath, contentToken, cache.current);

  const tree = useMemo(() => buildDocTree(list.entries), [list.entries]);
  const fileCount = useMemo(() => countTree(tree).files, [tree]);

  const selectFile = useCallback((path: string) => {
    setTabs((prev) => ({ paths: openDoc(prev.paths, path), active: path }));
    // 点文件时把沿途目录展开，否则从树外进来（如默认选中）时它可能被折叠挡住
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const dir of ancestorDirs(path)) next.add(dir);
      return next;
    });
  }, []);

  const closeFile = useCallback((path: string) => {
    setTabs((prev) => closeDoc(prev.paths, prev.active, path));
  }, []);

  const toggleDir = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const reload = useCallback(() => setReloadToken((n) => n + 1), []);
  const retryContent = useCallback(() => setContentToken((n) => n + 1), []);

  return {
    entries: list.entries,
    listLoading: list.loading,
    listError: list.error,
    activePath,
    openPaths: tabs.paths,
    blocks: content.blocks,
    rawContent: content.rawContent,
    contentLoading: content.loading,
    contentError: content.error,
    expanded,
    fileCount,
    tree,
    selectFile,
    closeFile,
    toggleDir,
    reload,
    retryContent,
  };
}
