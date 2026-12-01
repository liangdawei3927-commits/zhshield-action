import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useTheme, type ThemeMode } from '../hooks/useTheme';

// ---------------------------------------------------------------------------
// Theme context —— 主题是**应用级**能力，不是某个页面的局部状态。
//
// 为什么必须提到根部：主题靠 `<html data-theme>` 上的 CSS 变量换肤，而子弹只在
// 顶层挂一次才保证「任何一块界面渲染时，换肤已经生效」。2026-12 的报障正是它
// 当时挂在设置侧栏的「外观」分区里 —— Agent 工作区、项目引导页、无项目欢迎页都
// 不渲染盾侧壳层，那些界面拿到的永远是 `:root` 的浅色 token，切一次盾侧再切回
// Agent 才「变回来」。教训：**主题这类全局副作用不能由「谁恰好渲染了设置面板」触发**。
//
// 因此这里采用严格钩子（对齐 useNotification）：漏挂 Provider 是接线错误，
// 早失败好过静默退化成浅色。
// ---------------------------------------------------------------------------

export interface ThemeContextValue {
  readonly mode: ThemeMode;
  readonly setMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { mode, setMode } = useTheme();
  // useMemo 固定引用：换肤时子树的消费者不必跟着父级每次渲染重建
  const value = useMemo<ThemeContextValue>(() => ({ mode, setMode }), [mode, setMode]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** 取主题模式与切换动作；必须在 `<ThemeProvider>` 内使用 */
export function useThemeMode(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (value === null) throw new Error('useThemeMode 必须在 <ThemeProvider> 内使用');
  return value;
}
