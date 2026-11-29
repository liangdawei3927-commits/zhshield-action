/**
 * 文档阅读区（中间内容区）。
 *
 * 2026-11-25 从右侧栏的「上下两段」搬来：侧栏只留目录，正文在这里显示。
 * 阅读宽度不该由侧栏宽度决定 —— 280px 的栏里排 Markdown，表格与代码块必然变形。
 *
 * ## 与对话流的关系
 *
 * 两者互斥：打开文档时中间显示正文，关掉（或点「返回对话」）就回到对话流。
 * 不做左右分栏，理由同上：对话流本身已经很窄，再切一半两边都不好用。
 *
 * ## 多份文档（2026-11-26）
 *
 * 栏头下面多了一条标签条（`DocTabs`）：可以同时开多篇、左右切换、每枚标签带
 * × 直接关掉。关掉最后一枚等于没有文档可读，顺手回对话流（见 `closeTab`）。
 * 栏头高度不动 —— 四栏栏头必须等高，标签条另起一行，不参与那套对齐。
 *
 * ## 「发给群聊」改成了「复制路径」（2026-11-26）
 *
 * 原来是预填群聊输入框。用户指出：群可以同时开好几个，而草稿是页面级的
 * **单一状态** —— 预填等于替他猜「发到哪个群」，猜错时表现为「消息出现在别的群」。
 * 现在只把 `路径[:起-止]` 放进剪贴板，贴到哪个窗口就是哪个群，一次复制可多处复用。
 *
 * ## 状态
 *
 * 全部来自父组件的 `DocsState`，本组件只负责画。失败要保留「返回对话」入口，
 * 不能把用户困在一篇读不出来的文档上。
 */
import { useRef } from 'react';
import { useT } from '../i18n';
import { MarkdownView } from './MarkdownView';
import { DocTabs } from './DocTabs';
import type { DocsState } from './docs-logic';
import { buildDocLocator, clipFindings, scanDocForInjection } from './doc-path-ref';
import { copyTextToClipboard } from '../utils/copyToAi';
import { SelectionToolbar } from './SelectionToolbar';
import type { LineSpan } from './selection-to-range';
import { ViewToggle } from '../components/ui/ViewToggle';
import { PANEL_GUTTER, PANEL_HEADER, VIEW_SLOT } from '../agent-chat/panel-header';

/** 正文最大宽度：约 90 个西文字符，长段落不会横跨整个窗口 */
const CONTENT_MAX_WIDTH = 880;

/** 复制结果：成功与否 + 落在范围内、需要一并口头提醒的可疑行 */
export interface CopyOutcome {
  ok: boolean;
  /** 收窄到本次复制范围后的可疑内容（空表示干净或未扫） */
  findings: readonly { line: number; kind: string; evidence: string }[];
}

/**
 * 顶部条：已打开文档的标签 + 回群聊的图标按钮。
 *
 * 栏头里的主体是**标签**（用户 2026-11-26 要求把文档排序搬到这一行），原来那行
 * 「完整路径」被它取代 —— 路径只对当前那一篇有意义，而标签的 `title` 里带着全路径。
 * 右侧那枚聊天图标是回群聊的唯一出口，失败态下也照常可点（不能把用户困在
 * 一篇读不出来的文档上）。
 */
function ReaderHeader({
  docs,
  onCloseTab,
  onBackToChat,
  onCopy,
}: {
  docs: DocsState;
  onCloseTab: (path: string) => void;
  onBackToChat: () => void;
  /** 复制当前这篇的定位串；null 表示没有可复制的文档（按钮不渲染） */
  onCopy: (() => void) | null;
}) {
  const t = useT();
  return (
    <div className={`${PANEL_HEADER} gap-2 ${PANEL_GUTTER}`}>
      <DocTabs
        paths={docs.openPaths}
        activePath={docs.activePath}
        onSelect={docs.selectFile}
        onClose={onCloseTab}
      />
      {/* 位置由 `VIEW_SLOT` 决定，与聊天栏头那枚共用同一条类名 —— 切换时要停在原地 */}
      <span className={VIEW_SLOT}>
        {onCopy && (
          <button
            onClick={onCopy}
            className="flex items-center gap-1 px-2 h-7 rounded-md border border-zh-line bg-zh-card text-zh-ink-2 text-[12px] cursor-pointer hover:text-zh-ink transition-colors"
            title={t('docs.copyPathHint')}
            aria-label={t('docs.copyPathHint')}
          >
            {/* 复制图标（两张叠放的纸）比对话气泡更贴「进剪贴板」这个动作 */}
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
            <span className="whitespace-nowrap">{t('docs.copyPath')}</span>
          </button>
        )}
        <ViewToggle to="chat" onToggle={onBackToChat} />
      </span>
    </div>
  );
}

/** 正文三态：加载 / 失败（可重试） / 内容 */
function ReaderBody({
  docs,
  hostRef,
  onCopyLines,
}: {
  docs: DocsState;
  hostRef: React.RefObject<HTMLDivElement>;
  onCopyLines: ((span: LineSpan) => void) | null;
}) {
  const t = useT();
  if (docs.contentLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <span className="text-[13px] text-zh-ink-2">{t('docs.loading')}</span>
      </div>
    );
  }
  if (docs.contentError) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-[13px] text-zh-ink m-0 leading-relaxed">{docs.contentError}</p>
        <button
          onClick={docs.retryContent}
          className="text-[12px] px-3 py-1.5 rounded-md border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer hover:text-zh-ink"
        >
          {t('docs.retry')}
        </button>
      </div>
    );
  }
  if (!docs.activePath || !docs.blocks) {
    return (
      <div className="flex-1 flex items-center justify-center px-6 text-center">
        <span className="text-[13px] text-zh-ink-2">{t('docs.selectHint')}</span>
      </div>
    );
  }
  return (
    <div ref={hostRef} className="relative flex-1 min-h-0 overflow-auto">
      <div className="mx-auto px-8 py-6" style={{ maxWidth: CONTENT_MAX_WIDTH }}>
        <MarkdownView blocks={docs.blocks} />
      </div>
      {onCopyLines && <SelectionToolbar hostRef={hostRef} onCopyLines={onCopyLines} />}
    </div>
  );
}

/**
 * 复制定位串：把「点按钮 / 选区 → 剪贴板 → 回执」这三步收在一处。
 *
 * 从 `DocReader` 主体拆出：那里的 JSX 已经占满了缩进，再放两条复制路径
 * （整篇 / 选中行）会让主体超过 80 行阈值，而这两条的分支判断本身是独立的。
 *
 * 两个回调都为 `null` 时有明确含义：**此时不该给复制入口**。缺 `onCopied`
 * 表示本页不提供该功能；`rawContent === null` 表示正文还没读到 —— 复制本身
 * 不需要正文，但注入检测需要，没扫过就不该让用户以为「这篇是干净的」。
 */
function useCopyLocator(
  docs: DocsState,
  onCopied: ((outcome: CopyOutcome, where: string) => void) | undefined,
): { copyPath: (() => void) | null; copyLines: ((span: LineSpan) => void) | null } {
  /**
   * 路径与检测结果在同一时刻取自 `docs`，所以「检测」与「复制」针对的一定是
   * 同一份内容 —— 分开取会让用户在两次读取之间切走标签，于是把 A 文档的行号
   * 配上 B 文档的检测结果。
   *
   * 检测用**原文**而不是解析后的 AST：`MarkdownView` 已经把原始 HTML 与零宽字符
   * 丢掉了，而那些正是 `scanMarkdownHiddenLinks` 要抓的隐蔽通道 ——
   * 拿 AST 去扫等于永远扫不出东西。
   *
   * 检测结果扫整篇、再按区间收窄（`clipFindings`）：扫片段会漏掉
   * `scanMarkdownHiddenLinks` 依赖的上下文，而那恰恰是最该抓的隐蔽通道。
   */
  const copyOf = async (range?: LineSpan): Promise<void> => {
    const { activePath, rawContent } = docs;
    if (!activePath || rawContent === null) return;
    const locator = buildDocLocator({ path: activePath, range });
    const ok = await copyTextToClipboard(locator);
    const findings = clipFindings(scanDocForInjection(rawContent, activePath), range);
    onCopied?.({ ok, findings }, locator);
  };

  if (!onCopied || !docs.activePath || docs.rawContent === null) {
    return { copyPath: null, copyLines: null };
  }
  return {
    copyPath: () => void copyOf(),
    // 行号来自块上的 `data-line-start`（见 `selection-to-range.ts`），是**原文件**
    // 行号 —— 与 Agent 用 Read 打开的那个文件同口径，front matter 也包含在内
    copyLines: (span: LineSpan) => void copyOf(span),
  };
}

export function DocReader({
  docs,
  onClose,
  onCopied,
}: {
  docs: DocsState;
  onClose: () => void;
  /**
   * 复制完成后的回调（用于弹提示）。`null` 表示本页不提供复制入口。
   *
   * 为什么把「弹提示」交给上层：本组件在若干用例里被**不带 Provider** 直接渲染，
   * 而 `useToast` 缺 Provider 会抛错 —— 把提示的落点放在页面层，阅读区就仍是
   * 一个只依赖 `docs` 的纯展示组件。
   */
  onCopied?: (outcome: CopyOutcome, where: string) => void;
}) {
  /**
   * 关掉一枚标签。
   *
   * 关的是**最后一篇**时顺手回对话流：中间区留一块「选择一篇文档」的空壳，
   * 用户还得再点一次「返回对话」才回到原来的讨论，而那才是他关文档的本意。
   * 只是切走的（还有别的标签开着）就留在阅读区，正文换成相邻那篇。
   */
  const closeTab = (path: string): void => {
    const last = docs.openPaths.length <= 1;
    docs.closeFile(path);
    if (last) onClose();
  };

  /** 正文滚动容器：选区工具条的定位基准 */
  const bodyRef = useRef<HTMLDivElement>(null);

  const { copyPath, copyLines } = useCopyLocator(docs, onCopied);

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 bg-zh-bg">
      {/* 标签条已经在栏头里了（不再单独占一行），栏头吃满 44px */}
      <ReaderHeader docs={docs} onCloseTab={closeTab} onBackToChat={onClose} onCopy={copyPath} />
      <ReaderBody docs={docs} hostRef={bodyRef} onCopyLines={copyLines} />
    </div>
  );
}
