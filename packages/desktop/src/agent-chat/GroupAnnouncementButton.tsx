/**
 * 群公告的两个零件：栏头那颗小喇叭开关 + 浮在聊天页顶部的公告卡片。
 *
 * ## 用户要的形状（2026-11-30 第二次调整）
 *
 * 原话：「群公告卡片不用改，还是原来的样子，在聊天页面顶部，只是不是常显示，
 * 而是通过点击按钮才弹出，向现在一样点击其他时收回」。
 *
 * 所以卡片**外观不动**（品牌浅底 + 「群公告」标签 + `line-clamp-3`，和最早那条
 * 常驻横幅一模一样），只是从「常驻占位」改成「点击才浮出来」：
 *   - 开关是群名后、成员条前那颗小喇叭（`GroupAnnouncementToggle`）；
 *   - 卡片（`GroupAnnouncementCard`）绝对定位在消息区顶部，浮在消息之上、不占布局；
 *   - 点外部收回：由 `TopicPane` 用 `document` 的 `mousedown` 判命中
 *     `[data-announcement-toggle]` / `[data-announcement-card]` 决定收不收，
 *     所以点按钮=关、点别处=关，而点卡片本身=留着继续读。
 *
 * 卡片外壳 `pointer-events-none` + 卡片本体 `pointer-events-auto`：卡片两侧的
 * 空白区不拦截点击，滚读消息时不会被一层透明层挡手。
 */
import { useEffect, useState } from 'react';
import { GlyphFrame } from './composer-glyphs';

/** 小喇叭（含一道声波）：13px 线性、随 currentColor 变色，与栏头其它工具图标同规格 */
function MegaphoneGlyph() {
  return (
    <GlyphFrame>
      <path d="M3 6.3v3.4h2.3L10 13V3L5.3 6.3H3z" />
      <path d="M12 5.4a3.4 3.4 0 0 1 0 5.2" />
    </GlyphFrame>
  );
}

/**
 * 栏头里的小喇叭开关（受控）：`open` 只用来驱动 `aria-expanded` 与高亮，
 * 开合由外部 `onToggle` 决定 —— 展开的卡片要浮到消息区顶部，状态必须挂在
 * 两者共同的祖先（`TopicPane`）上，不能留在这个按钮里。
 *
 * 没有公告（`text` 为空）就不画：一颗点开是空白的图标是假入口。
 */
export function GroupAnnouncementToggle({
  text,
  open,
  onToggle,
}: {
  text: string;
  open: boolean;
  onToggle: () => void;
}) {
  if (text.trim() === '') return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      title="群公告"
      aria-label="查看群公告"
      aria-expanded={open}
      data-announcement-toggle
      data-testid="announcement-toggle"
      className="inline-flex h-7 items-center justify-center rounded-full border px-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
      style={{
        background: open ? 'rgb(var(--zh-brand-100))' : 'rgb(var(--zh-brand-50))',
        borderColor: 'rgb(var(--zh-brand-200))',
        color: 'rgb(var(--zh-brand-700))',
      }}
    >
      <MegaphoneGlyph />
    </button>
  );
}

/**
 * 群公告卡片：与原先那条常驻横幅**同一套外观**，只把定位换成浮层。
 *
 * 绝对定位在消息区顶部（`inset-x-0 top-2`），不占任何布局高度 ——
 * 这就是用户要的「不占用聊天页面」。空公告 / 未展开时整块不渲染。
 */
export function GroupAnnouncementCard({ text, open }: { text: string; open: boolean }) {
  const body = (text ?? '').trim();
  // 没有公告就没有可浮出的内容：整块不渲染。
  // 有关闭时**保留挂载**（只淡出、不卸载）——只有常驻 DOM 才有退场动画；
  // 关闭态用 `opacity-0 + pointer-events-none` 保证既不挡消息点击、也看不见。
  if (body === '') return null;
  return (
    <div
      data-announcement-card
      className={`pointer-events-none absolute inset-x-0 top-2 z-30 px-4 transition-all duration-200 ease-out ${
        open ? 'translate-y-0 opacity-100' : '-translate-y-2 opacity-0'
      }`}
    >
      {/* 卡片本体：底色 / 圆角 / 描边 / 「群公告」标签 / 三行截断 —— 全部照原样；
          `shadow-lg` 让它明确浮在消息之上，关闭态不吃事件 */}
      <div
        className={`flex gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 shadow-lg ${
          open ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
      >
        <span className="shrink-0 text-[11px] font-semibold leading-relaxed text-brand-700">
          群公告
        </span>
        <span
          className="min-w-0 text-[12px] leading-relaxed text-zh-ink whitespace-pre-line line-clamp-3"
          title={body}
        >
          {body}
        </span>
      </div>
    </div>
  );
}

/**
 * 公告卡片的开合状态 + 「点外部收回」。
 *
 * 抽成 hook 是因为这段 `useState + document.mousedown` 挂在 `TopicPane` 上会把
 * 那个组件顶过 80 行门禁；而开关（栏头）与卡片（消息区顶部）本来就只是共用这点状态，
 * 逻辑归到公告这一块最贴切。命中的两个标记 `[data-announcement-toggle]` /
 * `[data-announcement-card]` 分别对应按钮与卡片本身 —— 点它们不收回，点别处收回。
 */
export function useAnnouncementToggle() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e: MouseEvent): void => {
      const target = e.target;
      if (
        target instanceof Element &&
        target.closest('[data-announcement-toggle],[data-announcement-card]')
      ) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  return [open, () => setOpen((v) => !v)] as const;
}
