/**
 * 「聊天 ⇄ 文档」视图切换：一枚图标按钮，图标画的是**点下去会去的地方**。
 *
 * 2026-11-26 用户要求：把阅读区栏头那枚文字版「返回对话」换成图标，并且两个方向
 * 都要有 —— 聊天页上点文档图标进入已打开的文档，文档页上点聊天图标回群聊。
 *
 * ## 为什么图标表示「目标」而不是「当前」
 *
 * 按钮表达动作，不表达状态。若显示当前视图的图标，用户会读成「已经在这里了，
 * 点一下大概是刷新」；显示目标图标则是「点我，去那边」。这也是它不写文字的原因：
 * 栏头只有 44px，写「返回对话」四个字会把文档标签条挤掉一半。
 * 可读名交给 `title` + `aria-label`（纯图形按钮必须自带）。
 */
import { useT } from '../../i18n';

const BTN_CLASS =
  'flex items-center justify-center w-6 h-6 shrink-0 rounded border-none bg-transparent cursor-pointer text-zh-ink-2 hover:bg-zh-panel hover:text-brand-600 transition-colors';

/** 文档 = 一页纸（折角），与目录树里的文件图标同形，认得出来是同一类东西 */
function DocsGlyph() {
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
    >
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8M8 17h5" />
    </svg>
  );
}

/** 聊天 = 对话气泡 */
function ChatGlyph() {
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
    >
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

export function ViewToggle({
  to,
  onToggle,
}: {
  /** 点下去要去哪边：`docs` = 去文档，`chat` = 回群聊 */
  to: 'docs' | 'chat';
  onToggle: () => void;
}) {
  const t = useT();
  const label = to === 'docs' ? t('docs.viewDocs') : t('docs.backToChat');
  return (
    <button type="button" onClick={onToggle} title={label} aria-label={label} className={BTN_CLASS}>
      {to === 'docs' ? <DocsGlyph /> : <ChatGlyph />}
    </button>
  );
}
