/**
 * 主题必须挂在应用根部，不能挂在盾侧壳层里（2026-12 报障的回归锁）。
 *
 * ## 用户原话
 *
 * 「主题选的是跟随系统，但是 Agent 页面是浅色，只有右上角的 Shield 切回码盾页面、
 * 再点 Agent 进来才会变成深色模式。」
 *
 * ## 根因（当时的长相）
 *
 * 换肤只由设置侧栏「外观」分区里的 `useTheme()` 驱动，而那个分区只存在于盾侧壳层
 * （`AppShell → Sidebar → SidebarBody → ThemeSection`）。于是：
 *
 * - 冷启动落在 Agent 工作区（`zh:workspace` 持久化为 agent）时，盾侧壳层不渲染，
 *   **没有任何代码往 `<html>` 写 `data-theme`**，页面拿 `:root` 的浅色 token → 一片浅色；
 * - 进一次盾侧 → 侧栏挂载 → 属性被写上 → 再回 Agent 才「变回来」（属性残留在 `<html>` 上）；
 * - `system` 模式依赖的 matchMedia 监听也只在那段时间活着，离开盾侧就不再跟随系统；
 * - 项目引导页、无项目欢迎页同样不渲染盾侧壳层，同病。
 *
 * ## 这个文件锁三件事
 *
 * 1. 入口在 `render()` 之前就把主题落到 `<html>`（管首帧）；
 * 2. `ThemeProvider` 在根部包住 `App`（管两个工作区 + 首屏各页）；
 * 3. `documentElement.dataset.theme` 全仓只有一处写入点，且设置分区不再碰它。
 *
 * node 环境无 DOM，行为测试用 `vi.stubGlobal` 造最小 window/document；
 * 结构测试读源码 —— 与 `theme-dark-mode.test.tsx` 同一套口径。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  THEME_STORAGE_KEY,
  applyStoredTheme,
  applyTheme,
  readSavedMode,
  resolveTheme,
  saveThemeMode,
  watchSystemTheme,
} from '../hooks/useTheme';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 剥注释：注释里出现的 `documentElement.dataset.theme` 不该被算成第二处写入点 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/**
 * 造一个「只具备本模块用到的能力」的浏览器环境。
 *
 * - `dataset` 就是 `document.documentElement.dataset`，断言直接读它；
 * - `setDark` 模拟系统外观切换：改 `matches` 并触发已注册的 change 监听，
 *   这是验证「system 模式真的跟随系统」的唯一可靠办法；
 * - `listeners` / `store` 暴露出来供 `watchSystemTheme`、`saveThemeMode` 断言。
 */
function stubBrowser(options: { dark: boolean; saved?: string | null }) {
  const state = { dark: options.dark };
  const store = new Map<string, string>();
  if (options.saved !== undefined && options.saved !== null) {
    store.set(THEME_STORAGE_KEY, options.saved);
  }
  const listeners = new Set<() => void>();
  const dataset: Record<string, string> = {};
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
    matchMedia: () => ({
      get matches() {
        return state.dark;
      },
      addEventListener: (_type: string, cb: () => void) => void listeners.add(cb),
      removeEventListener: (_type: string, cb: () => void) => void listeners.delete(cb),
    }),
  });
  vi.stubGlobal('document', { documentElement: { dataset } });
  const setDark = (dark: boolean) => {
    state.dark = dark;
    for (const cb of listeners) cb();
  };
  return { dataset, listeners, store, setDark };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('模式读取：缺省 / 旧值 / 非法值', () => {
  it('没存过 → system', () => {
    stubBrowser({ dark: false, saved: null });
    expect(readSavedMode()).toBe('system');
  });

  it('旧版存的 teal / dracula 映射到 light / dark', () => {
    stubBrowser({ dark: false, saved: 'teal' });
    expect(readSavedMode()).toBe('light');
    stubBrowser({ dark: false, saved: 'dracula' });
    expect(readSavedMode()).toBe('dark');
  });

  it('非法值回退 system（不把脏数据当成主题名）', () => {
    stubBrowser({ dark: false, saved: 'solarized' });
    expect(readSavedMode()).toBe('system');
  });

  it('localStorage 抛错时不炸，回退 system', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('privacy mode');
        },
        setItem: () => {
          throw new Error('privacy mode');
        },
      },
      matchMedia: () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    expect(readSavedMode()).toBe('system');
    // 写失败也必须静默（本次会话仍按内存里的模式跑）
    expect(() => saveThemeMode('dark')).not.toThrow();
  });
});

describe('system 模式按系统深浅解析', () => {
  it('系统深色 → dracula，系统浅色 → teal', () => {
    stubBrowser({ dark: true });
    expect(resolveTheme('system')).toBe('dracula');
    stubBrowser({ dark: false });
    expect(resolveTheme('system')).toBe('teal');
  });

  it('显式 light / dark 不看系统', () => {
    stubBrowser({ dark: true });
    expect(resolveTheme('light')).toBe('teal');
    stubBrowser({ dark: false });
    expect(resolveTheme('dark')).toBe('dracula');
  });
});

describe('首帧前套主题（applyStoredTheme）', () => {
  it('存储是 system + 系统深色 → 立刻写 dracula', () => {
    const { dataset } = stubBrowser({ dark: true, saved: 'system' });
    applyStoredTheme();
    expect(dataset.theme).toBe('dracula');
  });

  it('存储是 light → 写 teal；存储是 dark → 写 dracula', () => {
    const light = stubBrowser({ dark: true, saved: 'light' });
    applyStoredTheme();
    expect(light.dataset.theme).toBe('teal');

    const dark = stubBrowser({ dark: false, saved: 'dark' });
    applyStoredTheme();
    expect(dark.dataset.theme).toBe('dracula');
  });

  it('无 DOM（例如在 node 里误调）时静默跳过，不抛异常', () => {
    expect(() => applyTheme('dark')).not.toThrow();
  });
});

describe('系统偏好监听：能挂上、能跟随、能退订', () => {
  it('watchSystemTheme 注册一个 change 监听，调用返回值后退订干净', () => {
    const { listeners } = stubBrowser({ dark: false });
    const unwatch = watchSystemTheme(() => undefined);
    expect(listeners.size).toBe(1);
    unwatch();
    expect(listeners.size).toBe(0);
  });

  it('系统从深色切浅色，system 模式跟着换成 teal（离开盾侧也跟得上）', () => {
    const env = stubBrowser({ dark: true, saved: 'system' });
    applyStoredTheme();
    expect(env.dataset.theme).toBe('dracula');

    // 组件里用的是同一个回调：系统变一次、重解析一次
    const unwatch = watchSystemTheme(() => applyTheme('system'));
    env.setDark(false);
    expect(env.dataset.theme).toBe('teal');

    env.setDark(true);
    expect(env.dataset.theme).toBe('dracula');
    unwatch();
  });
});

describe('接线：主题在应用根部，不在盾侧壳层', () => {
  const MAIN = stripComments(readFileSync(join(SRC_DIR, 'main.tsx'), 'utf-8'));
  const HOOK = stripComments(readFileSync(join(SRC_DIR, 'hooks/useTheme.ts'), 'utf-8'));
  const ABOUT = stripComments(
    readFileSync(join(SRC_DIR, 'components/layout/sidebar-about.tsx'), 'utf-8'),
  );

  it('main.tsx 在 createRoot().render() 之前调用 applyStoredTheme()', () => {
    const applyAt = MAIN.indexOf('applyStoredTheme()');
    const renderAt = MAIN.indexOf('createRoot');
    expect(applyAt, 'main.tsx 没有调用 applyStoredTheme()').toBeGreaterThan(-1);
    expect(renderAt, '找不到 createRoot 调用点').toBeGreaterThan(-1);
    expect(applyAt, '主题必须早于渲染，否则深色系统下首帧是浅色').toBeLessThan(renderAt);
  });

  it('main.tsx 用 ThemeProvider 包住 App（两个工作区共用一份）', () => {
    const providerAt = MAIN.indexOf('<ThemeProvider>');
    const appAt = MAIN.indexOf('<App />');
    expect(providerAt, 'main.tsx 没有挂 ThemeProvider').toBeGreaterThan(-1);
    expect(appAt).toBeGreaterThan(-1);
    expect(appAt, 'ThemeProvider 必须在 App 之外，否则 Agent 侧拿不到主题').toBeGreaterThan(
      providerAt,
    );
  });

  it('写 data-theme 的地方全仓只有一处（applyTheme）', () => {
    const writes = HOOK.match(/dataset\.theme/g) ?? [];
    expect(writes).toHaveLength(1);
  });

  it('设置分区不再自己应用主题（这是报障的根因形状）', () => {
    expect(ABOUT).not.toMatch(/dataset\.theme|matchMedia|documentElement/);
    // 模式从根部 context 取，而不是自己持有
    expect(ABOUT).toContain('useThemeMode');
  });
});
