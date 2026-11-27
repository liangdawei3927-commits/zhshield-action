/**
 * `app-logic` 的共享类型与常量（拆分后各子模块的公共依赖）。
 *
 * 从 `app-logic.ts` 拆出：三个子模块（开关 / 项目 / 应用状态）都要用这些定义，
 * 单独成模块可避免它们之间互相引用形成环。
 */

import type { AiToolConfigData } from './types/electron';

/** 应用页面路由标识：欢迎页 + 各治理域页面 + 报告/备份/画像等汇总页 */
export type Page =
  | 'welcome'
  | 'security'
  | 'deps'
  | 'techdebt'
  | 'secrets'
  | 'garbage'
  | 'performance'
  | 'guard'
  | 'inspect'
  | 'sentinel'
  | 'refactor'
  | 'evolve'
  | 'reports'
  | 'backup'
  | 'profile';

/**
 * 顶层工作区：两个**并列**的独立页面，不是同一个壳里的两个 tab。
 *
 * - `shield`：码盾守护（十域治理 + 设置侧边栏），日常巡检与拦截的主场；
 * - `agent`：多 Agent 讨论开发。进这一侧后顶部十域导航与设置侧边栏整块不渲染，
 *   窗口全部让给「厂商栏 / 群聊栏 / 对话流」三栏 —— 那才是它需要的版式。
 *
 * 为什么不沿用 `Page` 路由：`Page` 是**同一个壳内**的内容区切换（顶栏与侧边栏不变）；
 * 工作区切换的是壳本身。混进 `Page` 会让「隐藏顶栏」变成路由的一个特例分支，
 * 而它其实是两种版式，不是两个页面。
 */
export type WorkspaceMode = 'shield' | 'agent';

/** 已添加项目的基本信息：展示名 + 绝对路径 */
export interface ProjectInfo {
  name: string;
  path: string;
}

export const STORAGE_KEY = 'zh:projects';
export const ONBOARDED_KEY = 'zh:onboarded-projects';

export const DEFAULT_AI_TOOL: AiToolConfigData = {
  id: 'opencode',
  name: 'OpenCode',
  enabled: false,
  mode: 'linter',
  configFile: '.opencode/command/zhshield.md',
};
