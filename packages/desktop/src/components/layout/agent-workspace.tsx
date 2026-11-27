/**
 * Agent 工作区外壳（独立页面，不是盾侧壳层里的一个页面）。
 *
 * ## 为什么必须单独成壳
 *
 * 群聊页需要的版式是「厂商栏 / 群聊栏 / 对话流」三栏满屏。塞进盾侧壳层里的话，
 * 上面压着 40px 品牌栏 + 60px 十宫格导航，右侧还挂着设置侧边栏 —— 十宫格里
 * 没有任何一项和群聊有关，它们的存在本身就在告诉用户「你现在在治理台里」。
 *
 * 所以这一侧**整块换壳**：只保留品牌栏（窗口拖动与红绿灯靠它），去掉第二行导航、
 * 去掉设置侧边栏。退出这一侧的唯一入口是品牌栏右上角的工作区切换按钮（显示 Shield）。
 * 品牌栏左侧文字沿用码盾主页的 `layout.brandName`，两侧保持一致
 * （2026-11-25 起不再单独显示工作区名）。
 *
 * ## 左侧聊天栏不折叠
 *
 * 品牌栏左上角曾有一枚折叠按钮收「厂商栏 + 群聊栏」。2026-11-25 按用户要求去掉：
 * 这一侧的主线就是「选哪个 AI、在哪个群说」，两栏收起后正文会变成一片不知道在跟谁
 * 说话的空白，而窗口变窄本来就该由正文自适应，不该让用户先点按钮腾地方。
 * 右侧文档栏的折叠保留 —— 它是讨论时随手查的旁路，收起来的收益是实打实的。
 *
 * ## 项目信息只留在品牌栏中间
 *
 * 群聊数据仍按项目存放（会话、群、成员都带 projectPath），当前项目名由品牌栏中间
 * 显示。2026-11-25 起不再额外占一行项目条：它对讨论本身没有作用，多项目切换请
 * 回码盾侧进行。
 */
import type { ReactNode } from 'react';
import { TitleBar } from './title-bar';
import { useT } from '../../i18n';
import type { ProjectInfo } from '../../app-logic-types';

/** 没有项目时的引导：Agent 侧的一切讨论都要挂在某个项目上 */
function NoProjectHint({ onBack }: { onBack: () => void }) {
  const t = useT();
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
      <p className="text-base text-zh-ink-2 m-0 mb-2">{t('agent.noProjectTitle')}</p>
      <p className="text-[13px] text-zh-ink m-0 mb-4 max-w-[400px] leading-relaxed">
        {t('agent.noProjectHint')}
      </p>
      <button
        onClick={onBack}
        className="text-[13px] px-4 py-1.5 rounded-md border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer hover:text-zh-ink"
      >
        {t('agent.backToShield')}
      </button>
    </div>
  );
}

export interface AgentWorkspaceProps {
  projects: readonly ProjectInfo[];
  currentProjectIndex: number;
  onExit: () => void;
  /** 右侧文档栏是否展开（品牌栏右上角按钮的状态） */
  docsSidebarOpen: boolean;
  onToggleDocsSidebar: () => void;
  /** 群聊主体由调用方传入（本外壳只负责版式，不碰 IPC） */
  children: ReactNode;
}

export function AgentWorkspace({
  projects,
  currentProjectIndex,
  onExit,
  docsSidebarOpen,
  onToggleDocsSidebar,
  children,
}: AgentWorkspaceProps) {
  const activeProject = projects[currentProjectIndex] ?? projects[0];

  return (
    <div className="flex flex-col h-full min-h-0 bg-zh-bg">
      {/* 品牌栏保留：窗口拖动、红绿灯占位与「回码盾」出口都在这一行。
          不传 onOpenSettings —— Agent 侧没有设置侧边栏，按钮不该出现。
          只传右侧文档栏的折叠开关：左侧聊天栏常驻，见文件头「左侧聊天栏不折叠」 */}
      <TitleBar
        projectName={activeProject?.name}
        workspace="agent"
        onToggleWorkspace={onExit}
        onToggleDocsSidebar={onToggleDocsSidebar}
        docsSidebarOpen={docsSidebarOpen}
      />
      {activeProject ? (
        <div className="flex-1 flex min-h-0">{children}</div>
      ) : (
        <NoProjectHint onBack={onExit} />
      )}
    </div>
  );
}
