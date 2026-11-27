import { defineConfig } from 'vitest/config';

/**
 * 只跑纯逻辑层测试（src/__tests__），不含 extension.ts。
 * extension.ts 依赖 vscode 运行时，无法在 node 环境加载；它的正确性靠手动装扩展验证。
 */
export default defineConfig({
  test: {
    include: ['src/__tests__/**/*.test.ts'],
    environment: 'node',
  },
});
