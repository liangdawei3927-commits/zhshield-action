import { useState } from 'react';
import { useAppState } from './app-logic';
import type { Page, ProjectInfo } from './app-logic';
import { FEATURE_EVOLVE_ENABLED } from './feature-flags';
import { WelcomePage } from './pages/WelcomePage';
import { GuardPage } from './pages/GuardPage';
import { SentinelPage } from './pages/SentinelPage';
import { InspectPage } from './pages/InspectPage';
import { ChatPage } from './pages/ChatPage';
import { SecurityPage } from './pages/SecurityPage';
import { DependencyPage } from './pages/DependencyPage';
import { TechDebtPage } from './pages/TechDebtPage';
import { GarbagePage } from './pages/GarbagePage';
import { PerformancePage } from './pages/PerformancePage';
import { RefactorPage } from './pages/RefactorPage';
import { BackupPage } from './pages/BackupPage';
import { EvolvePage } from './pages/EvolvePage';
import { ReportsPage } from './pages/ReportsPage';
import { ProfilePage } from './pages/ProfilePage';
import { TopNav } from './components/layout/TopNav';
import { Sidebar } from './components/layout/Sidebar';
import { AgentWorkspace } from './components/layout/agent-workspace';
import { ScreensaverPage } from './pages/ScreensaverPage';
import { ProjectOnboardingPage } from './components/onboarding/ProjectOnboardingPage';
import { useInactivityTimer } from './hooks/useInactivityTimer';
import { useAppDailyCheck } from './hooks/useAppDailyCheck';
import { NavigationProvider } from './contexts/NavigationContext';
import { VerifySeedProvider } from './contexts/VerifySeedContext';

/** 根据当前页面渲染对应内容区（欢迎页 / 各功能页） */
function PageView({
  currentPage,
  projects,
  activeProjectPath,
  onNavigate,
  onAddProject,
}: {
  currentPage: Page;
  projects: ProjectInfo[];
  activeProjectPath?: string;
  onNavigate: (page: string) => void;
  onAddProject: () => void;
}) {
  if (projects.length === 0 && currentPage === 'welcome') {
    return <WelcomePage onAddProject={onAddProject} />;
  }
  const projectPath = activeProjectPath || projects[0]?.path || '';
  return (
    <ProjectPageView currentPage={currentPage} projectPath={projectPath} onNavigate={onNavigate} />
  );
}

/**
 * 功能页路由表：页面键 → 渲染函数。
 *
 * 用表而不是 switch：页面键会随着辅助页增加而变多，switch 的分支数
 * 会一路推高圈复杂度（实测已越过阈值 15）。查表之后，增删一个页面只是增删一行数据，
 * 不动任何控制流。
 *
 * 表里**故意不放** `evolve`：它要先过功能开关，属于有条件的路由，见 `EvolveRoute`。
 * 也**不放** `chat`：群聊已迁出为独立的 Agent 工作区，不再是本壳的任何页面。
 */
const PAGE_RENDERERS: Partial<
  Record<Page, (ctx: { projectPath: string; onNavigate: (page: string) => void }) => JSX.Element>
> = {
  guard: ({ projectPath }) => <GuardPage projectPath={projectPath} />,
  sentinel: ({ projectPath }) => <SentinelPage projectPath={projectPath} />,
  inspect: ({ projectPath }) => <InspectPage projectPath={projectPath} />,
  security: ({ projectPath }) => <SecurityPage projectPath={projectPath} />,
  deps: ({ projectPath }) => <DependencyPage projectPath={projectPath} />,
  techdebt: ({ projectPath }) => <TechDebtPage projectPath={projectPath} />,
  garbage: ({ projectPath }) => <GarbagePage projectPath={projectPath} />,
  performance: ({ projectPath }) => <PerformancePage projectPath={projectPath} />,
  refactor: ({ projectPath }) => <RefactorPage projectPath={projectPath} />,
  reports: ({ projectPath }) => <ReportsPage projectPath={projectPath} />,
  backup: ({ projectPath, onNavigate }) => (
    <BackupPage projectPath={projectPath} onNavigate={onNavigate} />
  ),
  profile: ({ projectPath }) => <ProfilePage projectPath={projectPath} />,
};

/**
 * 盾侧功能页路由：查表分发，兜底「项目体检」。
 *
 * `welcome` 与 `chat` 不在这张表里 —— 前者只在没有项目时由外层单独渲染，
 * 后者已迁出为独立的 Agent 工作区，不再属于本壳的任何页面。
 */
function ProjectPageView({
  currentPage,
  projectPath,
  onNavigate,
}: {
  currentPage: Page;
  projectPath: string;
  onNavigate: (page: string) => void;
}) {
  if (currentPage === 'evolve') return <EvolveRoute projectPath={projectPath} />;
  const render = PAGE_RENDERERS[currentPage];
  // 兜底落到「项目体检」：导航首项，也是全站唯一发起源码检查的入口
  return render ? render({ projectPath, onNavigate }) : <InspectPage projectPath={projectPath} />;
}

/** 规则进化路由：功能未达门槛时回退到「项目体检」 */
function EvolveRoute({ projectPath }: { projectPath: string }) {
  // ⛔ 规则进化暂下线：用户规模未达门槛（见 feature-flags.ts）。保持关闭，勿直接改回 EvolvePage
  return FEATURE_EVOLVE_ENABLED ? (
    <EvolvePage projectPath={projectPath} />
  ) : (
    <InspectPage projectPath={projectPath} />
  );
}

function AppLoadingView() {
  return <div className="h-screen" style={{ background: 'rgb(var(--zh-bg-tertiary))' }} />;
}

/** 盾侧壳层所需的应用级能力：直接取整个 `useAppState` 结果，不再逐字段透传 */
type ShieldShellState = Pick<
  ReturnType<typeof useAppState>,
  | 'sidebarOpen'
  | 'setSidebarOpen'
  | 'projects'
  | 'currentProjectIndex'
  | 'switchCurrentProject'
  | 'currentPage'
  | 'setCurrentPage'
  | 'openFolderAndAddProject'
  | 'removeProject'
  | 'aiTool'
  | 'aiApplying'
  | 'toggleAiTool'
  | 'intelligentEnabled'
  | 'setIntelligentEnabled'
  | 'intelligentLoading'
>;

/**
 * 盾侧壳层：设置侧边栏 + 品牌栏 + 十域导航 + 内容区。
 *
 * 参数收敛成「整份 state + 三个只属于壳层的回调」而不是逐字段透传：
 * 曾经是 15 个独立 props，每加一个能力都要同时改签名、类型、调用点三处
 * （工作区切换就是这么涨出来的第 16 个）。
 */
function AppShell({
  state,
  activeProject,
  onOpenProjectProfile,
  onToggleWorkspace,
  viewProps,
}: {
  state: ShieldShellState;
  activeProject?: ProjectInfo;
  onOpenProjectProfile: (project: ProjectInfo, index: number) => void;
  onToggleWorkspace: () => void;
  viewProps: {
    currentPage: Page;
    projects: ProjectInfo[];
    activeProjectPath?: string;
    onNavigate: (page: string) => void;
    onAddProject: () => void;
  };
}) {
  const navigate = (p: string) => state.setCurrentPage(p as Page);
  return (
    <>
      <Sidebar
        open={state.sidebarOpen}
        onClose={() => state.setSidebarOpen(false)}
        projects={state.projects}
        currentProjectIndex={state.currentProjectIndex}
        onSwitchProject={state.switchCurrentProject}
        currentPage={state.currentPage}
        onNavigate={navigate}
        onAddProject={state.openFolderAndAddProject}
        onRemoveProject={state.removeProject}
        onOpenProjectProfile={onOpenProjectProfile}
        aiTool={state.aiTool}
        aiApplying={state.aiApplying}
        onToggleAiTool={state.toggleAiTool}
        intelligentEnabled={state.intelligentEnabled}
        setIntelligentEnabled={state.setIntelligentEnabled}
        intelligentLoading={state.intelligentLoading}
      />
      <TopNav
        currentPage={state.currentPage}
        onNavigate={navigate}
        onOpenSettings={() => state.setSidebarOpen((v) => !v)}
        projectName={activeProject?.name}
        sidebarOpen={state.sidebarOpen}
        workspace="shield"
        onToggleWorkspace={onToggleWorkspace}
      />
      <main className="flex-1 overflow-auto bg-zh-bg">
        <PageView {...viewProps} />
      </main>
    </>
  );
}

/**
 * Agent 工作区：整块换壳（无十域导航、无设置侧边栏）。
 *
 * 群聊主体固定是 `ChatPage`。这一侧有两条进入路径：顶部的工作区切换按钮
 * （自己挑群聊），以及结果页的「多Agent核实」（带着一类问题过来、自动建群）。
 * 后者的落点在 `chat-page-core` 的 `useVerifyLaunch`，本组件不参与。
 * 这一侧只回答一个问题：「这些结论对不对、这件功能怎么拆」。
 */
function AgentWorkspaceView({
  projects,
  currentProjectIndex,
  onExit,
}: {
  projects: ProjectInfo[];
  currentProjectIndex: number;
  onExit: () => void;
}) {
  const activeProject = projects[currentProjectIndex] ?? projects[0];
  // 文档栏的折叠状态落在这一层：品牌栏（按钮）与 ChatPage（面板）分处两棵树，
  // 状态只能放在它们共同的父级，否则按钮点下去面板不动。
  // 左侧聊天栏不折叠（2026-11-25 按用户要求去掉左上角按钮），故它没有对应状态。
  //
  // 初始**收起**（2026-11-26 用户要求）：这一侧进页面就该先看到对话流，
  // 文档是讨论时的旁路，要看时点品牌栏右上角那枚按钮展开。
  // 不持久化 —— 每次进 Agent 侧都回到「只有对话」的干净版式。
  const [docsSidebarOpen, setDocsSidebarOpen] = useState(false);
  return (
    <AgentWorkspace
      projects={projects}
      currentProjectIndex={currentProjectIndex}
      onExit={onExit}
      docsSidebarOpen={docsSidebarOpen}
      onToggleDocsSidebar={() => setDocsSidebarOpen((v) => !v)}
    >
      {/* key 跟随项目：切项目时整个群聊状态重建，避免拿旧 projectPath 去聊新项目 */}
      {activeProject && (
        <ChatPage
          key={activeProject.path}
          projectPath={activeProject.path}
          docsOpen={docsSidebarOpen}
        />
      )}
    </AgentWorkspace>
  );
}

function App() {
  const appState = useAppState();
  const { idle, reset: resetInactivity } = useInactivityTimer(7 * 60 * 1000);
  if (!appState.loaded) return <AppLoadingView />;

  return (
    <NavigationProvider
      navigate={(p) => appState.setCurrentPage(p as Page)}
      currentPage={appState.currentPage}
    >
      {/* 「多Agent核实」把结果页的一类问题带去 Agent 群聊：
          launch = 写入请求 + 切工作区，两件事必须是一个动作（见 VerifySeedContext） */}
      <VerifySeedProvider onEnterAgent={() => appState.setWorkspace('agent')}>
        <div className="flex flex-col h-screen bg-zh-bg font-sans">
          <MainContent appState={appState} />
          {idle && appState.projects.length > 0 && !appState.onboardingProject && (
            <ScreensaverPage
              onDismiss={resetInactivity}
              intelligentEnabled={appState.intelligentEnabled}
            />
          )}
        </div>
      </VerifySeedProvider>
    </NavigationProvider>
  );
}

/** 主内容区：项目引导 / 欢迎页 / 应用壳层三态切换 */
function MainContent({ appState }: { appState: ReturnType<typeof useAppState> }) {
  const {
    currentPage,
    setCurrentPage,
    projects,
    openFolderAndAddProject,
    onboardingProject,
    currentProjectIndex,
    workspace,
    setWorkspace,
  } = appState;
  const activeProject = projects[currentProjectIndex] ?? projects[0];
  // App 级每日巡检：打开客户端 / 切换项目 / 首次添加（切为当前项目）→
  // 当日首次系统空闲自动跑一次体检流水线。空串由 hook 内部守卫跳过。
  useAppDailyCheck(activeProject?.path ?? '');
  const viewProps = {
    currentPage,
    projects,
    activeProjectPath: activeProject?.path,
    onNavigate: (p: string) => setCurrentPage(p as Page),
    onAddProject: openFolderAndAddProject,
  } as const;

  if (onboardingProject) {
    return <OnboardingView projectName={onboardingProject} appState={appState} />;
  }
  if (workspace === 'agent') {
    return (
      <AgentWorkspaceView
        projects={projects}
        currentProjectIndex={currentProjectIndex}
        onExit={() => setWorkspace('shield')}
      />
    );
  }
  if (projects.length === 0 && currentPage === 'welcome') {
    return <PageView {...viewProps} />;
  }
  return (
    <AppShell
      state={appState}
      activeProject={activeProject}
      onOpenProjectProfile={handleOpenProjectProfile(appState)}
      onToggleWorkspace={() => setWorkspace('agent')}
      viewProps={viewProps}
    />
  );
}

/**
 * 项目画像入口：已引导过的直接进画像页，否则先走一次添加后诊断引导。
 *
 * 提成模块级工厂而非组件内箭头函数，是为了让 `MainContent` 只剩「选哪个壳」这一件事。
 */
function handleOpenProjectProfile(
  appState: ReturnType<typeof useAppState>,
): (project: ProjectInfo, index: number) => void {
  const { switchCurrentProject, onboardedPaths, setCurrentPage, setOnboardingProject } = appState;
  return (project, index) => {
    switchCurrentProject(index);
    if (onboardedPaths.has(project.path)) setCurrentPage('profile');
    else setOnboardingProject(project.name);
  };
}

/** 项目引导页：完成后标记已引导并跳转「项目体检」 */
function OnboardingView({
  projectName,
  appState,
}: {
  projectName: string;
  appState: ReturnType<typeof useAppState>;
}) {
  const { projects, markOnboarded, setOnboardingProject, setCurrentPage, intelligentEnabled } =
    appState;
  const handleOnboardingComplete = () => {
    const path = projects.find((p) => p.name === projectName)?.path;
    if (path) markOnboarded(path);
    setOnboardingProject(null);
    setCurrentPage('inspect');
  };
  return (
    <ProjectOnboardingPage
      projectName={projectName}
      projectPath={projects.find((p) => p.name === projectName)?.path ?? ''}
      onComplete={handleOnboardingComplete}
      onClose={() => setOnboardingProject(null)}
      intelligentEnabled={intelligentEnabled}
    />
  );
}

export default App;
