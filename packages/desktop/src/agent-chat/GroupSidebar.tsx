/**
 * 二级侧边栏：群聊组列表（微信群聊式群行）。
 *
 * ## 一个群 = 一个会话（2026-11-25 起）
 *
 * 用户原话：「每个群组点进去就是一个聊天会话」。
 * 所以这一层只列群，不再有「组内话题」这层展开，也没有行尾的「+ 新开话题」。
 * 建群即建会话（`chat-page-hooks` 里把「当前会话」对齐到「当前群」），
 * 删群连带删会话；想换一个话题，就是再建一个群。
 *
 * 这样做把三个入口收成一个：以前「建群 + 开话题 + 选话题」是三次点击，
 * 且「这一句该在哪个话题里说」经常要停下来想一下；现在点群就直接开口。
 *
 * ## 群行为什么是这个形状（2026-11-25 晚）
 *
 * 用户给了微信的群聊列表截图：「前面群组成员，后面群标题、标题下面最后一次
 * 聊天记录，选中的群聊是品牌色，没有选中时白色」。于是每一行长这样：
 *
 *   ┌──────┬────────────────────────┬──────┐
 *   │ 成员 │ 群名                    │ 17:24│
 *   │ 拼图 │ 我：这条接口先别合并     │      │
 *   └──────┴────────────────────────┴──────┘
 *
 * 三件事都是「扫一眼就够」的信息，缺一件用户就得点进去确认：
 * 谁在这个群（拼图）、这个群叫什么（标题）、上次聊到哪（最后一条 + 时间）。
 *
 * ## 为什么头像用「官方 LOGO 拼图」
 *
 * 群成员是 Claude / Codex 这些 AI，没有头像文件。原先是「厂商色 + 首字母」，
 * 但一级 Agent 竖栏换成各家官方 LOGO 后，群行里还留着 C / X 字母徽标，
 * 同一家在两个地方长得不一样 —— 用户得重新认一遍。
 * 现在群行、成员条、发言气泡统一走 `ProviderLogo` / `ProviderBadge`，
 * 底色仍与消息流同源（OpenCode / Cursor 按官方品牌指南用黑色）。
 */
import type { ReactNode } from 'react';
import type { ChatGroupSummary } from './chat-contract';
import { providerColor, providerGlyph } from './provider-catalog';
import { ProviderLogo } from './ProviderLogo';
import { StaffAvatar } from './StaffMark';
import { PROVIDER_LOGO_SPECS, providerBrandColors } from './provider-logos';
import { formatGroupTime, groupPreview } from './group-list-format';
import { FrameSvg } from '../components/ui/Icons';
import { PANEL_HEADER } from './panel-header';

/** 头像边长（px）。群行总高 = 40 + 上下 py-2（8×2）= 56 */
const AVATAR = 40;

/** 成员拼图最多画 9 家：3×3 宫格 */
const MAX_TILES = 9;

/**
 * 拼图里的一格：品牌色底 + 官方 LOGO（多色官方符号背景透明，整块铺满）。
 *
 * 抽成独立组件是为了让 `GroupAvatar` 守住 long-method 门禁（80 行）——
 * 多一格分支就会超，且这一格的渲染口径与单成员格、侧栏格完全一致。
 */
function AvatarTile({
  provider,
  index,
  count,
  iconSize,
  fullColorSize,
}: {
  provider: string;
  index: number;
  /** 拼图总格数：3 家时首格跨两列，走「上一下二」 */
  count: number;
  /** 单色 LOGO 边长（px） */
  iconSize: number;
  /** 多色官方符号边长（px） */
  fullColorSize: number;
}) {
  const { background, foreground } = providerBrandColors(provider, providerColor(provider));
  const fullColorMark = !!PROVIDER_LOGO_SPECS[provider]?.rawSvg;
  return (
    <span
      className="flex items-center justify-center"
      style={{
        background: fullColorMark ? 'transparent' : background,
        gridColumn: count === 3 && index === 0 ? 'span 2' : undefined,
      }}
    >
      <ProviderLogo
        provider={provider}
        size={fullColorMark ? fullColorSize : iconSize}
        color={foreground}
        fallback={providerGlyph(provider)}
      />
    </span>
  );
}

/**
 * 多成员拼图：2 家一行铺满；3 家上一下二；4 家田字格；5 家以上 3 列（7–9 家三行）。
 *
 * 3×3 时每格约 12.7px：单色 LOGO 缩到 9px、多色官方符号按格铺满 12px ——
 * 认的是品牌色块，不是图形细节。
 */
function AvatarMosaic({ tiles }: { tiles: readonly string[] }) {
  const columns = tiles.length > 4 ? 3 : 2;
  const rowCount = tiles.length <= 2 ? 1 : Math.ceil(tiles.length / columns);
  const iconSize = columns === 3 ? 9 : 14;
  const fullColorSize = columns === 3 ? 12 : 20;
  return (
    <span
      className="shrink-0 grid gap-px overflow-hidden rounded-lg"
      style={{
        width: AVATAR,
        height: AVATAR,
        gridTemplateColumns: `repeat(${columns}, 1fr)`,
        gridTemplateRows: `repeat(${rowCount}, 1fr)`,
        // 缝隙颜色：拿分隔线色当拼图底，不必给每块描边，换肤也一致
        background: 'rgb(var(--zh-line))',
      }}
    >
      {tiles.map((p, index) => (
        <AvatarTile
          key={`${p}-${index}`}
          provider={p}
          index={index}
          count={tiles.length}
          iconSize={iconSize}
          fullColorSize={fullColorSize}
        />
      ))}
    </span>
  );
}

/**
 * 成员拼图：1 家铺满；2–9 家交给 `AvatarMosaic`（含 5 家以上的 3×3 宫格）。
 *
 * 2026-11-30 用户要求改 9 宫格：7 个 Agent 的群原先只画 4 块，剩下 3 家看不见。
 * 超过 9 家仍只画前 9 家，完整名单在左侧 Agent 栏与「管理Agent」里。
 *
 * ## `staff` 分支（2026-12-02）
 *
 * 参谋群只有一个成员，它的 provider 是 DeepSeek（16 号稿 §8.2）。若照旧按
 * provider 画，参谋群头像与「只装了 DeepSeek 的项目群」像素级一致 ——
 * 用户在侧栏里只能靠位置和名字认人。参谋不是厂商，它有独立的身份图形
 * （理由见 `staff-mark.ts`），所以这里按群类型分流，不看 providers。
 */
function GroupAvatar({
  providers,
  staff,
}: {
  providers: readonly string[];
  staff?: boolean;
}): JSX.Element {
  if (staff) return <StaffAvatar size={AVATAR} />;

  const tiles = providers.slice(0, MAX_TILES);

  if (tiles.length === 0) {
    return (
      <span
        className="shrink-0 flex items-center justify-center rounded-lg text-[11px] text-zh-muted"
        style={{ width: AVATAR, height: AVATAR, background: 'rgb(var(--zh-line))' }}
      >
        空群
      </span>
    );
  }

  if (tiles.length === 1) {
    const only = tiles[0] ?? '';
    const { background, foreground } = providerBrandColors(only, providerColor(only));
    // 多色官方符号（WorkBuddy）自带圆角容器：整块铺满，不再套一层底色缩成小图标
    // —— 群聊列表是唯一漏掉这条分支的 LOGO 呈现点，其他位置早已整块显示
    const fullColorMark = !!PROVIDER_LOGO_SPECS[only]?.rawSvg;
    return (
      <span
        className="shrink-0 flex items-center justify-center rounded-lg"
        style={{
          width: AVATAR,
          height: AVATAR,
          background: fullColorMark ? 'transparent' : background,
        }}
      >
        <ProviderLogo
          provider={only}
          size={fullColorMark ? AVATAR : 26}
          color={foreground}
          fallback={providerGlyph(only)}
        />
      </span>
    );
  }

  return <AvatarMosaic tiles={tiles} />;
}

/**
 * 图标外壳：13×13、currentColor、2 描边。
 *
 * 与项目列表的行内动作（`project-row-actions.tsx` › `SectionIcon`）同规格 ——
 * 同一个应用里两套描边粗细肉眼就能看出来，尤其是这两个动作在相邻列表里各出现一次。
 * 复用手写图标的公共外壳（25×25 viewBox 系的 `viewBox 24` 变体），只改尺寸与描边宽度。
 */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <FrameSvg size={13} strokeWidth={2}>
      {children}
    </FrameSvg>
  );
}

/** 删除 = 垃圾桶（连桶盖与桶身的两条竖线一起画，12px 下也能认出是「丢东西」） */
function TrashGlyph() {
  return (
    <Glyph>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6M14 11v6" />
    </Glyph>
  );
}

/**
 * 行尾动作：悬停才出现，浮在时间上面。
 *
 * 用 `absolute` 而不是占布局位置是有意的：这枚按钮只在「想删」时才有用，
 * 常驻会把「群名 + 最后一条」挤成两截，而后者是每看一眼都要读的。
 *
 * ## 为什么只剩垃圾桶（2026-11-26）
 *
 * 用户原话：「把群里后面的那个铅笔删除吧没用了」。
 * 铅笔是「群设置」（改群名 / 群公告 / 邀请 Agent）的入口，问题在它一直是
 * **隐形的**：不悬停看不到，看到了也得先猜它改的是什么。而这三件事都不常做，
 * 常做的是「进这个群说一句话」和「把这个群删掉」——
 * 一枚只在悬停时出现、点开要填三个字段的按钮，实际收益低于它带来的视觉噪音。
 * 去掉后行尾只剩一个**语义唯一**的破坏性动作，误触代价也更清楚。
 *
 * ## 为什么是图标而不是「×」
 *
 * 「×」是通用的「关闭」语义 —— 在群行上点它，用户以为只是关掉这个群的面板，
 * 实际会删掉整段聊天记录。垃圾桶没有第二种解读。
 */
function GroupRowActions({ active, onRemove }: { active: boolean; onRemove: () => void }) {
  // 图标按钮必须自己撑出可点面积：13px 的图形裸放只有 13×13
  const base =
    'flex items-center justify-center w-4 h-4 border-none bg-transparent cursor-pointer rounded-sm leading-none transition-colors';
  const danger = active ? 'text-white/80 hover:text-white' : 'text-zh-muted hover:text-red-600';
  return (
    <span
      className={`absolute right-1 top-1 hidden group-hover:flex items-center rounded px-0.5 py-0.5 ${
        /* 选中的行本身是 brand-600，动作条要更深一档才「浮」得出来。
           不能用 brand-700：深色主题里 700 是提亮档（#2DD4BF），
           白图标压在上面几乎看不见 —— 800 在两个主题里都比 600 深 */
        active ? 'bg-brand-800' : 'bg-zh-card'
      }`}
    >
      <button
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className={`${base} ${danger}`}
        title="删除这个群（连同它的聊天记录）"
        aria-label="删除这个群"
      >
        <TrashGlyph />
      </button>
    </span>
  );
}

/** 一个群（点击 = 进这个群的会话） */
function GroupRow({
  group,
  active,
  onSelect,
  onRemove,
  staff,
}: {
  group: ChatGroupSummary;
  active: boolean;
  onSelect: () => void;
  onRemove: () => void;
  /** 参谋群：头像走独立标识，见 `GroupAvatar` 的同名分支 */
  staff?: boolean;
}) {
  // 时间优先取「最后一条发言」的时间；一句话没说过时退回群自身的最近活动时间，
  // 这样新建/改过成员的群右上角也有时间，不会空一块
  const time = formatGroupTime(group.lastMessage?.createdAt ?? group.lastActiveAt);
  const preview = groupPreview(group.lastMessage, group.providers.length > 0);

  return (
    <div
      className={`group relative flex items-center gap-2.5 px-2.5 py-2 cursor-pointer transition-colors ${
        active ? 'bg-brand-600' : 'bg-zh-card hover:bg-zh-panel'
      }`}
      onClick={onSelect}
      data-active={active ? 'true' : 'false'}
    >
      <GroupAvatar providers={group.providers} staff={staff} />

      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-1.5">
          {/* 名字不做双击改名，也不再挂行尾编辑入口（2026-11-26 去掉铅笔）：
              整行是「点一下 = 进这个群的会话」，多一种点击语义就要多一次误触 */}
          <span
            className={`flex-1 min-w-0 truncate text-[13px] font-medium ${
              active ? 'text-white' : 'text-zh-ink'
            }`}
            title={group.name}
          >
            {group.name}
          </span>
          {/* 未读红点只标「没打开着的群」：当前正读的那个群亮红点没有意义。
              呼吸动画住在 `index.css`（.zh-unread-dot），系统开「减弱动态效果」时降级为静止 */}
          {group.unread && !active && (
            <span
              className="zh-unread-dot shrink-0 self-center w-1.5 h-1.5 rounded-full bg-red-500"
              role="img"
              aria-label="有新消息"
              title="有新消息"
            />
          )}
          <span className={`shrink-0 text-[11px] ${active ? 'text-white/70' : 'text-zh-muted'}`}>
            {time}
          </span>
        </div>
        <p
          className={`m-0 mt-0.5 truncate text-[12px] ${
            active ? 'text-white/85' : 'text-zh-ink-2'
          }`}
          title={preview}
        >
          {preview}
        </p>
      </div>

      {/* 参谋行不挂删除入口（2026-12-02）：它不是用户建的群，是应用的固定角色。
          删掉之后它不会自己回来，用户当场就没有恢复办法 —— 实测踩过。
          主进程的 `chatGroups:delete` 也一并拦了，这里只是不给误触机会。 */}
      {!staff && <GroupRowActions active={active} onRemove={onRemove} />}
    </div>
  );
}

export function GroupSidebar({
  groups,
  staff,
  activeGroupId,
  loading,
  onSelectGroup,
  onCreateGroup,
  onRemoveGroup,
}: {
  groups: readonly ChatGroupSummary[];
  /**
   * 参谋群（迁移 025）。与项目群**分开渲染**：它不属于任何项目，
   * 也不参与「按项目过滤」，混进列表会让用户以为它属于当前项目。
   */
  staff: ChatGroupSummary | null;
  activeGroupId: string | null;
  loading: boolean;
  onSelectGroup: (id: string) => void;
  onCreateGroup: () => void;
  onRemoveGroup: (group: ChatGroupSummary) => void;
}) {
  return (
    <aside
      className="flex flex-col shrink-0 border-r border-zh-line bg-zh-card"
      style={{ width: 248 }}
    >
      <div className={`${PANEL_HEADER} justify-between px-3`}>
        <span className="text-[12px] font-semibold text-zh-ink-2 uppercase tracking-wider">
          群聊（{groups.length}）
        </span>
        {/* 裸「+」：和主区栏头那颗同款（无圈、无边框、前景色近黑）。
            仍是 24px 的盒 —— 栏头那 44px 的高度里这行按 24px 算，改了会带歪线 */}
        <button
          onClick={onCreateGroup}
          className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 p-0 text-[18px] font-normal leading-none text-zh-ink cursor-pointer transition-colors hover:text-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
          title="新建群聊"
          aria-label="新建群聊"
        >
          +
        </button>
      </div>

      {/* divide-y：微信群列表那种细横线。没有分隔线时，两条白底群行会糊成一片 ——
          头像之间的空隙不足以说明「这是两行」，尤其群名长度差不多的时候 */}
      {/* 参谋固定在群列表之上、单独一段：它不属于任何项目，也永远只有这一个。
          与项目群之间用一条底线隔开，用户不会以为它属于当前项目。 */}
      {staff && (
        <div className="border-b border-zh-line">
          <GroupRow
            group={staff}
            active={staff.id === activeGroupId}
            onSelect={() => onSelectGroup(staff.id)}
            onRemove={() => onRemoveGroup(staff)}
            staff
          />
        </div>
      )}

      <div className="flex-1 overflow-auto py-1 divide-y divide-zh-line">
        {loading && groups.length === 0 && (
          <p className="px-3 py-2 text-[12px] text-zh-ink-2 m-0">加载中…</p>
        )}
        {!loading && groups.length === 0 && <EmptyGroups onCreate={onCreateGroup} />}
        {groups.map((g) => (
          <GroupRow
            key={g.id}
            group={g}
            active={g.id === activeGroupId}
            onSelect={() => onSelectGroup(g.id)}
            onRemove={() => onRemoveGroup(g)}
          />
        ))}
      </div>
    </aside>
  );
}

/**
 * 空态：直接给动作，不写两句引导语。
 *
 * 新群会用内置模板自动拉好成员（`chat-groups.ts` 里 name 缺省为「新群聊」
 * 并落默认成员），用户点一下就有可发言的群，比「先建群、再去左边拉人」少两步。
 */
function EmptyGroups({ onCreate }: { onCreate: () => void }): ReactNode {
  return (
    <div className="px-3 py-3">
      <button
        onClick={onCreate}
        className="w-full text-[13px] px-3 py-2 rounded-md border border-zh-line bg-zh-card text-zh-ink cursor-pointer transition-colors hover:border-brand-600 hover:text-brand-700"
      >
        创建Agent专家群组
      </button>
    </div>
  );
}
