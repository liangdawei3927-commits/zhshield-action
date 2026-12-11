import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveVitestMaxWorkers } from '@zh/shared';

const maxWorkers = resolveVitestMaxWorkers();

/**
 * 与 `vite.config.ts` 保持同一注入口径：`__APP_VERSION__` 在测试里也要有值。
 *
 * 否则「侧边栏版本号」这类用例会因常量未定义而报 ReferenceError，或者被迫
 * 在测试里另造一个版本号 —— 那等于又开了一个真源，正好是本次要消灭的问题。
 */
const desktopPkg = JSON.parse(
  readFileSync(path.join(__dirname, 'package.json'), 'utf-8'),
) as { version?: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(desktopPkg.version ?? '0.0.0'),
  },
  test: {
    globals: true,
    include: ['src/__tests__/**/*.{test,spec}.{ts,tsx}'],
    // 「自动」档发言前会解析模型名 → 真跑 `opencode models`（本机 15 秒）。
    // 这一层把它换成常量桩，否则每个走 `runRound` 的文件都要白等一次（见文件头注释）
    setupFiles: ['src/__tests__/setup-model-discovery.ts'],
    environment: 'node',
    pool: 'forks',
    maxWorkers,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.{ts,tsx}', 'electron/**/*.ts'],
      exclude: ['src/__tests__/**', 'src/main.tsx'],
    },
  },
});
