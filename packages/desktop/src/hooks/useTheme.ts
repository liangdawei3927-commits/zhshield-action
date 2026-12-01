import { useEffect, useState } from 'react';

/** 用户可选的主题模式：浅色 / 深色 / 跟随系统 */
export type ThemeMode = 'light' | 'dark' | 'system';

/** 实际应用到 <html data-theme> 的主题（light→teal 青蓝 / dark→dracula 深墨青） */
export type ThemeName = 'teal' | 'dracula';

/** storage 里存的是**模式**而不是解析后的主题名 —— 跟随系统时若存成固定主题名，
 *  用户下次改变系统外观就再也不会生效 */
export const THEME_STORAGE_KEY = 'zhshield.theme';

const MODES: readonly ThemeMode[] = ['light', 'dark', 'system'];

/** 旧版主题存储值 → 新版模式，兼容历史设置（此前直接存 teal/dracula） */
const LEGACY_MODE_MAP: Record<string, ThemeMode> = {
  teal: 'light',
  dracula: 'dark',
};

/** 系统深浅偏好的媒体查询 —— `system` 模式的唯一判据 */
const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

/** 无 DOM 环境（node 测试 / SSR）下的安全判定 */
function hasMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

/** 系统当前是否为深色外观 */
export function systemPrefersDark(): boolean {
  return hasMatchMedia() ? window.matchMedia(SYSTEM_DARK_QUERY).matches : false;
}

/** 读取本地持久化的模式；缺省/非法/旧版值一律映射或回退到默认 */
export function readSavedMode(): ThemeMode {
  try {
    const saved =
      typeof window === 'undefined' ? null : window.localStorage.getItem(THEME_STORAGE_KEY);
    if ((MODES as readonly string[]).includes(saved as string)) {
      return saved as ThemeMode;
    }
    if (saved !== null && saved in LEGACY_MODE_MAP) {
      return LEGACY_MODE_MAP[saved];
    }
    return 'system';
  } catch {
    // localStorage 不可用（隐私模式等）时使用默认模式
    return 'system';
  }
}

/** 持久化模式；写失败（配额满 / 隐私模式）静默，不影响本次会话 */
export function saveThemeMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // localStorage 不可用（隐私模式等）时仅内存生效
  }
}

/** system 模式下按系统深浅偏好解析主题 */
export function resolveTheme(mode: ThemeMode): ThemeName {
  if (mode === 'system') return systemPrefersDark() ? 'dracula' : 'teal';
  return mode === 'dark' ? 'dracula' : 'teal';
}

/**
 * 把模式解析成主题名并写到 `<html data-theme>`。
 *
 * **全仓唯一**的主题落地点：只有这里碰 `documentElement.dataset.theme`。
 * 无 DOM 时静默跳过（node 测试直接 import 本模块不该炸）。
 */
export function applyTheme(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = resolveTheme(mode);
}

/**
 * 首帧前套用一次已保存的主题，由 `main.tsx` 在 `createRoot().render()` 之前调用。
 *
 * 主题晚一步落到 `<html>`，深色系统下就会先画出一帧浅色 —— 这一步是给「窗口刚出现
 * 时那一帧」用的，`useTheme` 的 effect 在这之后才跑，管不到首帧。
 */
export function applyStoredTheme(): void {
  applyTheme(readSavedMode());
}

/**
 * 订阅系统深浅偏好变化，返回退订函数。
 *
 * 只有 `system` 模式需要：另外两种模式与系统无关，挂监听只会制造无效重绘。
 */
export function watchSystemTheme(onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => undefined;
  const media = window.matchMedia(SYSTEM_DARK_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/**
 * 主题模式状态：读写 localStorage、把解析后的主题写入 `<html data-theme>`、
 * `system` 模式下实时跟随系统深浅偏好。
 *
 * ## 必须挂在应用根部（`contexts/ThemeContext.tsx`），不要在页面 / 侧栏里直接调
 *
 * 2026-12 报障的根因就是这一点没守住：当时它只被设置侧栏「外观」分区里的
 * `ThemeSection` 调用，而 Agent 工作区、项目引导页、无项目欢迎页都不渲染盾侧壳层
 * —— 那些界面**从来没有代码往 `<html>` 写 `data-theme`**，只能拿到 `:root` 的浅色
 * token，于是「系统是深色、Agent 页是浅色；切一次盾侧再切回来才正常」。
 * 同样地，`system` 的 matchMedia 监听也只在那段时间活着，离开盾侧就不再跟随系统。
 */
export function useTheme(): { mode: ThemeMode; setMode: (mode: ThemeMode) => void } {
  const [mode, setMode] = useState<ThemeMode>(readSavedMode);

  useEffect(() => {
    applyTheme(mode);
    saveThemeMode(mode);
    if (mode !== 'system') return undefined;
    return watchSystemTheme(() => applyTheme('system'));
  }, [mode]);

  return { mode, setMode };
}
