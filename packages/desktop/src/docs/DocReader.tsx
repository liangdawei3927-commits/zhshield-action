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
 * ## 状态
 *
 * 全部来自父组件的 `DocsState`，本组件只负责画。失败要保留「返回对话」入口，
 * 不能把用户困在一篇读不出来的文档上。
 */
import { useT } from '../i18n';
import { MarkdownView } from './MarkdownView';
import { DocTabs } from './DocTabs';
import type { DocsState } from './docs-logic';
import { buildDocChatMessage, scanDocForInjection } from './doc-to-chat';
import { ViewToggle } from '../components/ui/ViewToggle';
import { PANEL_GUTTER, PANEL_HEADER, VIEW_SLOT } from '../agent-chat/panel-header';

/** 正文最大宽度：约 90 个西文字符，长段落不会横跨整个窗口 */
const CONTENT_MAX_WIDTH = 880;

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
  onSendToChat,
}: {
  docs: DocsState;
  onCloseTab: (path: string) => void;
  onBackToChat: () => void;
  /** 把当前这篇带进群聊输入框；null 表示没有可发的文档（按钮不渲染） */
  onSendToChat: (() => void) | null;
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
        {onSendToChat && (
          <button
            onClick={onSendToChat}
            className="flex items-center gap-1 px-2 h-7 rounded-md border border-zh-line bg-zh-card text-zh-ink-2 text-[12px] cursor-pointer hover:text-zh-ink transition-colors"
            title={t('docs.sendToChatHint')}
          >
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
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            <span className="whitespace-nowrap">{t('docs.sendToChat')}</span>
          </button>
        )}
        <ViewToggle to="chat" onToggle={onBackToChat} />
      </span>
    </div>
  );
}

/** 正文三态：加载 / 失败（可重试） / 内容 */
function ReaderBody({ docs }: { docs: DocsState }) {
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
    <div className="flex-1 min-h-0 overflow-auto">
      <div className="mx-auto px-8 py-6" style={{ maxWidth: CONTENT_MAX_WIDTH }}>
        <MarkdownView blocks={docs.blocks} />
      </div>
    </div>
  );
}

export function DocReader({
  docs,
  onClose,
  onSendToChat,
}: {
  docs: DocsState;
  onClose: () => void;
  /**
   * 把当前这篇交给群聊输入框（`null` 表示本页不提供该入口）。
   *
   * 只**预填草稿**、不直接发送：用户要能先看见「送进去的是什么」再补自己的
   * 问题。直接自动发送会让人事后翻记录才想起当时发了什么 ——
   * 而群聊里每条发言都是要留在记录里被回看的。
   */
  onSendToChat?: (message: string) => void;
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

  /**
   * 「发给群聊」。
   *
   * 检测用**原文**而不是解析后的 AST：`MarkdownView` 已经把原始 HTML 与零宽
   * 字符丢掉了，而那些正是 `scanMarkdownHiddenLinks` 要抓的隐蔽通道 ——
   * 拿 AST 去扫等于永远扫不出东西。
   *
   * 正文还没读完（`rawContent` 为 null）时不渲染按钮：发一条「请读某文件」
   * 而不带任何检测结果，等于告诉用户「这篇是干净的」，而其实根本没扫过。
   */
  const sendToChat =
    onSendToChat && docs.activePath && docs.rawContent !== null
      ? () =>
          onSendToChat(
            buildDocChatMessage({
              path: docs.activePath as string,
              findings: scanDocForInjection(docs.rawContent as string, docs.activePath as string),
            }),
          )
      : null;

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 bg-zh-bg">
      {/* 标签条已经在栏头里了（不再单独占一行），栏头吃满 44px */}
      <ReaderHeader
        docs={docs}
        onCloseTab={closeTab}
        onBackToChat={onClose}
        onSendToChat={sendToChat}
      />
      <ReaderBody docs={docs} />
    </div>
  );
}
