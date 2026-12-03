import {
  useMacOSTrafficLightInset,
  TRAFFIC_LIGHT_OFFSET,
} from '../../hooks/useMacOSTrafficLightInset';
import { ShieldLogo } from '../ui/Icons';
import { WorkspaceSwitchButton } from './workspace-switch';
import type { WorkspaceMode } from '../../app-logic-types';
import { useT } from '../../i18n';

interface TitleBarProps {
  /** 打开/收起设置侧边栏；缺省时**不渲染**该按钮（Agent 工作区没有设置侧边栏） */
  onOpenSettings?: () => void;
  projectName?: string;
  sidebarOpen?: boolean;
  /** 当前顶层工作区（决定切换按钮上的目的地文字） */
  workspace?: WorkspaceMode;
  /** 切到另一个工作区 */
  onToggleWorkspace?: () => void;
  /** 左侧品牌区显示的文字；缺省为产品名（Agent 侧改为该工作区名） */
  brandLabel?: string;
  /** 折叠/展开**右侧文档栏**；缺省不渲染该按钮 */
  onToggleDocsSidebar?: () => void;
  docsSidebarOpen?: boolean;
}

/** 品牌栏内容距窗口左右边缘的距离（右块是 Tailwind 的 `pr-3`，这里对齐它） */
const EDGE_INSET = 12;

/** 品牌栏左侧内容的起始位置：全屏时与右侧对称，窗口态下要让开红绿灯按钮组 */
export function brandContentLeftInset(maximized: boolean): number {
  return maximized ? EDGE_INSET : TRAFFIC_LIGHT_OFFSET;
}

/** 折叠按钮的统一外观：品牌栏上的一组同尺寸小方块 */
const TOGGLE_STYLE = {
  width: 28,
  height: 24,
  borderRadius: 'var(--zh-radius-sm)',
  background: 'rgba(255,255,255,0.15)',
  color: 'rgb(var(--zh-text-on-brand))',
} as const;

/**
 * 面板折叠按钮：一个方框 + 一条分隔线 + 方向箭头。
 *
 * 目前只剩右侧（文档栏 / 设置栏）在用，所以图形固定为「分隔线在右、箭头指向右侧面板」：
 * 按钮图形和它控制的面板方向一致，用户不会误以为它在收左边那块。
 * 左侧聊天栏自 2026-11-25 起常驻不折叠，`side` 参数随之取消。
 */
function SidebarToggleButton({
  open,
  onClick,
  title,
  marker,
}: {
  open: boolean;
  onClick: () => void;
  title: string;
  /** `data-panel-toggle` 的取值，供测试与自动化定位具体是哪一个 */
  marker: string;
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      aria-pressed={open ? 'false' : 'true'}
      data-panel-toggle={marker}
      className="flex items-center justify-center border-none cursor-pointer transition-colors hover:bg-white/20"
      style={TOGGLE_STYLE}
      title={title}
      aria-label={title}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <path d="M15 3v18" />
        <path d={open ? 'M8 9l3 3-3 3' : 'M10 9l-3 3 3 3'} />
      </svg>
    </button>
  );
}

/**
 * 顶部统一品牌栏 — 360 风格：LOGO+名称居左，项目文件夹居中，工作区切换+侧边栏开关居右。
 *
 * 工作区切换按钮与侧边栏开关**同一行相邻**：两者都是「换一个视角看项目」的动作，
 * 放一起比各占一头更容易被理解为同一类操作；而护盾/Agent 的切换是更外层的，
 * 所以排在侧边栏开关**前面**（从左到右：越靠右越靠内层/越常用）。
 *
 * Agent 侧只有一枚面板折叠按钮（右：文档栏）。左侧聊天栏常驻不折叠 ——
 * 「选哪个 AI / 哪个群」是这一侧的主线，收起来就只剩一片不知道在跟谁说话的正文，
 * 而这一侧本来也没有第二条进入群聊的路。
 */
export function TitleBar({
  onOpenSettings,
  projectName,
  sidebarOpen,
  workspace = 'shield',
  onToggleWorkspace,
  brandLabel,
  onToggleDocsSidebar,
  docsSidebarOpen = false,
}: TitleBarProps) {
  const maximized = useMacOSTrafficLightInset();
  const t = useT();

  return (
    <div
      className="relative flex items-center shrink-0"
      style={{
        height: 'var(--zh-header-title-h)',
        background: 'rgb(var(--zh-bg-brand))',
        color: 'rgb(var(--zh-text-on-brand))',
        WebkitAppRegion: 'drag' as const,
      }}
    >
      {/* 左：红绿灯占位 + LOGO + 名称。
          这里不用 `gap`：占位块自己就承担了「内容到边缘的距离」，加 gap 会让左边的空隙
          比右侧的 pr-3 大出一截（曾实测 24 vs 12），左右看着不对称。
          LOGO 走 `textAligned`：盾牌墨迹在视框里偏下，不补偿会比名称低半个像素 */}
      <div className="flex items-center" style={{ WebkitAppRegion: 'drag' }}>
        <div style={{ width: brandContentLeftInset(maximized), flexShrink: 0 }} />
        <ShieldLogo size={18} textAligned />
        <span
          style={{ fontSize: 'var(--zh-font-md)', fontWeight: 600, letterSpacing: 0.5, marginLeft: 8 }}
        >
          {brandLabel ?? t('layout.brandName')}
        </span>
      </div>

      {/* 中：项目文件夹（绝对定位，相对窗口中心线真居中，不受左右块宽度影响） */}
      <TitleBarProject projectName={projectName} t={t} />

      {/* 右：工作区切换 + 文档栏折叠 + 侧边栏开关（备份中心已归入下方分类导航栏，不再占顶行）。
          中块 absolute 脱离文档流后，右块需 margin-left:auto 保持在行尾。
          文档栏折叠排在切换之后：它控制的是最右侧那块面板，按钮就该贴着窗口右边缘 */}
      <div
        className="flex items-center gap-2 pr-3"
        style={{ WebkitAppRegion: 'no-drag' as const, marginLeft: 'auto' }}
      >
        {onToggleWorkspace && (
          <WorkspaceSwitchButton current={workspace} onSwitch={onToggleWorkspace} />
        )}
        {onToggleDocsSidebar && (
          <SidebarToggleButton
            open={docsSidebarOpen}
            onClick={onToggleDocsSidebar}
            title={docsSidebarOpen ? t('layout.collapseDocsSidebar') : t('layout.expandDocsSidebar')}
            marker="docs"
          />
        )}
        {onOpenSettings && (
          <SidebarToggleButton
            open={sidebarOpen ?? false}
            onClick={onOpenSettings}
            title={sidebarOpen ? t('layout.collapseSidebar') : t('layout.expandSidebar')}
            marker="settings"
          />
        )}
      </div>
    </div>
  );
}

function TitleBarProject({ projectName, t }: { projectName?: string; t: ReturnType<typeof useT> }) {
  return (
    <div
      className="flex items-center justify-center gap-2"
      style={{
        position: 'absolute',
        left: '50%',
        transform: 'translateX(-50%)',
        maxWidth: '45%',
        overflow: 'hidden',
        WebkitAppRegion: 'drag',
      }}
    >
      {projectName ? (
        <>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ flexShrink: 0 }}
          >
            <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
          </svg>
          <span
            style={{
              fontSize: 'var(--zh-font-sm)',
              opacity: 0.95,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {projectName}
          </span>
        </>
      ) : (
        <span style={{ fontSize: 'var(--zh-font-sm)', opacity: 0.75, whiteSpace: 'nowrap' }}>
          {t('layout.noProject')}
        </span>
      )}
    </div>
  );
}
