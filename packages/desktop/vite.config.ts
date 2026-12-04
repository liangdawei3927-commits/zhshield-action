import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'path';

/**
 * 应用版本号的唯一真源：`packages/desktop/package.json` 的 `version`。
 *
 * 编译期注入 `__APP_VERSION__` 给渲染进程用，好处是「改版本只改 package.json 一处」：
 * - electron-builder 从同一字段写 Info.plist 的 `CFBundleShortVersionString`；
 * - 运行时 `app.getVersion()` 读的也是它。
 * 三者同源，所以侧边栏、Finder 显示、更新比对不会各说各话。
 *
 * 历史上 UI 里写死过 `'v0.1.0'`，package.json 已到 0.2.0 而界面还报 0.1.0 —— 正是
 * 「同一事实存多份」导致的漂移，故改为单一来源注入。
 */
const desktopPkg = JSON.parse(
  readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'),
) as { version?: string };
const APP_VERSION = desktopPkg.version ?? '0.0.0';

/**
 * 五个 Electron 入口（main / preload / 两个 worker / mcp）**共用** `dist-electron`。
 *
 * 共用是必须的：`electron-builder` 的 `files` 只收 `dist-electron/**`，
 * 拆成五个子目录会让主进程里的相对路径（`path.join(__dirname, 'preload.js')`）
 * 全部失效。代价是 vite 的「自动清空输出目录」在这里**不能用** ——
 * 五个入口并行构建，任何一方清空都会删掉另外四方的产物。
 *
 * 于是改为**禁用 hash 的稳定文件名**：rollup 默认给共享 chunk 取
 * `main--58VDb9-.js` 这种名字，每次构建 hash 都变，旧文件永远留在目录里不删。
 * 实测累积到 **254MB / 697 个文件**（其中 347 个是 `main-*.js` 变体），
 * 全被打进 .app，是打包从数十秒劣化到数分钟的主因之一。
 *
 * 去掉 hash 后同名文件直接被覆盖，目录不会再膨胀。
 * 不能用 `emptyOutDir` + `manualChunks: undefined` 绕：Electron 主进程的 chunk
 * 必须稳定可预测，否则 `main.js` 会去 require 一个已经变了名的文件。
 */
function buildEntry() {
  return {
    build: {
      outDir: 'dist-electron',
      // 五个入口共用目录 → 每个入口都不能清空它（会删掉其余入口的产物）
      emptyOutDir: false,
      rollupOptions: {
        // pipeline-host / protocol 随 main 打包；@zh/* 运行时从 node_modules 加载
        external: ['electron', /^@zh\//],
        output: {
          // 稳定文件名：同一次构建重复执行只覆盖、不新增
          entryFileNames: '[name].js',
          chunkFileNames: '[name].js',
        },
      },
    },
  };
}

/**
 * 把自带适配器脚本搬进 `dist-electron/`。
 *
 * ## 为什么必须有这一步（2026-12-04 实测：GLM / Gemini 全线不出声）
 *
 * 运行态的 `__dirname` 指向 `dist-electron/`（五个入口共用它，`main.js` 也
 * require 那里的 `main2.js`），而 `resolveInstructAgentPath` 按「非打包态就在
 * `__dirname` 同目录」推导。[`electron/agent-channels/glm-agent.mjs`] 是源码，
 * `tsc` 与 rollup 都**不会**搬它 —— 于是开发态的每一次发言都是：
 *
 *     Error: Cannot find module '…/dist-electron/glm-agent.mjs'
 *
 * 它不会在启动时报出来：探测（`probeInstructAgent`）走的是同一条路径，探到
 * 失败也只把成员标成橙点；用户发出消息后才收到「所有参与者均未返回结果」，
 * 而那句提示与「模型没登录」「额度用完」完全同形，真因被彻底藏住。
 *
 * ## 为什么不是改推导函数
 *
 * 推导函数刻意不读盘（`no-fs-sync` 门禁 + 「存亡交给 spawn 来判」），
 * 加一次 `existsSync` 试错就把这条纪律破了。构建期搬文件是纯配置行为，
 * 不碰主进程，也不改变运行时语义。
 *
 * 打包态另有 `extraResources` 把适配器放到 `Contents/Resources/`，与本拷贝
 * 不冲突：`resolveInstructAgentPath` 命中 `app.asar` 前缀时走的是那条分支。
 */
function copyInstructAgent(): Plugin {
  return {
    name: 'copy-instruct-agent',
    buildStart() {
      const from = path.resolve(__dirname, 'electron/agent-channels/glm-agent.mjs');
      const to = path.resolve(__dirname, 'dist-electron/glm-agent.mjs');
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(from, to);
    },
  };
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [
    react(),
    // 与 electron 入口无关的纯拷贝：放在顶层，任何一次构建都先落地适配器
    copyInstructAgent(),
    electron([
      {
        entry: 'electron/main.ts',
        onstart(options) {
          // main 变更时重启 Electron；初始构建若最后一个完成也由此拉起
          options.startup();
        },
        vite: buildEntry(),
      },
      {
        entry: 'electron/preload.ts',
        onstart(options) {
          options.reload();
        },
        vite: buildEntry(),
      },
      {
        // 体检子进程：独立入口，由 pipeline-host fork
        entry: 'electron/pipeline-worker.ts',
        onstart(options) {
          // 不重启 Electron 主进程；初始构建若最后完成则由此拉起
          options.reload();
        },
        vite: buildEntry(),
      },
      {
        // 画像 worker 线程：独立入口，由 profile-host 以 worker_threads 启动
        entry: 'electron/profile-worker.ts',
        onstart(options) {
          // 不重启 Electron 主进程；初始构建若最后完成则由此拉起
          options.reload();
        },
        vite: buildEntry(),
      },
      {
        // OpenCode MCP server：独立入口，由 OpenCode 以 node 启动（stdio）
        entry: 'electron/zhshield-mcp.ts',
        onstart(options) {
          // 不重启 Electron 主进程；初始构建若最后完成则由此拉起
          options.reload();
        },
        vite: buildEntry(),
      },
    ]),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // 渲染进程为沙箱环境（nodeIntegration:false）：@zh 包必须解析到浏览器安全入口，
      // 不能落到 CommonJS + Node 内置模块的 dist 产物（会导致 ESM 链接失败 → 白屏）
      '@zh/kernel': path.resolve(__dirname, '../kernel/src/browser.ts'),
      // 同 kernel：@zh/shared 根入口会把 Node 专属实现（tool-exec 的 promisify 等）
      // 打进浏览器包，沙箱里初始化即抛错 → 整页白屏。渲染进程只能走 browser 入口。
      '@zh/shared': path.resolve(__dirname, '../shared/src/browser.ts'),
      // 同 kernel / shared：@zh/security 根入口会连带 InjectionGuard 的 node:fs/path/crypto
      // 一起进来，且它被 optimizeDeps.exclude 排除后浏览器拿到的是 CommonJS 原文 ——
      // 命名导出不可见，`docs/doc-to-chat.ts` 一 import 就整页白屏（2026-11-27 实锤）。
      '@zh/security': path.resolve(__dirname, '../security/src/browser.ts'),
      '@zh/reporter': path.resolve(__dirname, '../reporter/src/index.ts'),
      '@zh/fingerprint': path.resolve(__dirname, '../fingerprint/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: [
        '**/node_modules/**',
        '**/.git/**',
        '**/dist/**',
        '**/dist-electron/**',
        // 翻译目录由 merge-fragments 等脚本批量写入（一次写 5 个 JSON）。
        // 若不忽略：每次写入都会触发 HMR 风暴 → i18n.tsx 无法 Fast Refresh
        // （导出 useI18n hook）被 invalidate → 整页 reload 竞态中新旧模块并存,
        // 旧 I18nProvider + 新 useI18n 的 context 引用断裂 → “useI18n 必须在
        // I18nProvider 内使用” 白屏。翻译变更低频，改后手动刷新页面生效（可接受）。
        '**/packages/i18n/locales/**',
      ],
      followSymlinks: false,
    },
  },
  optimizeDeps: {
    exclude: [
      'electron',
      '@zh/kernel',
      '@zh/guard',
      '@zh/inspect',
      '@zh/security',
      '@zh/refactor',
      '@zh/pipeline',
      '@zh/sentinel',
      '@zh/evolve',
    ],
  },
  build: {
    outDir: 'dist',
    commonjsOptions: {
      include: [/node_modules/, /[\\/]packages[\\/][^\\/]+[\\/]dist[\\/]/],
    },
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom'],
        },
      },
    },
  },
});
