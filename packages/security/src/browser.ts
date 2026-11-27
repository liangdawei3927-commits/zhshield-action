/**
 * 渲染进程安全入口（browser.ts）
 *
 * 为什么需要它：渲染进程是沙箱（`nodeIntegration: false`），而 `@zh/security` 的根入口
 * 会连带 `InjectionGuard` 一起进来 —— 后者 import `node:fs` / `node:path` /
 * `node:crypto`。2026-11-27 实测的白屏形态：desktop 的 vite 把 `@zh/security` 排除在
 * 预打包之外，于是浏览器拿到的是 CommonJS 的 `dist/index.js` 原文，ESM 链接看不到
 * `exports.xxx`，`docs/doc-to-chat.ts` 一 import 就抛
 * `does not provide an export named 'scanCommentInstructions'`：
 * 整个 React 树挂载失败，窗口只剩白底（控制台只有一行看不懂的报错）。
 *
 * 与 `@zh/kernel` 的 `src/browser.ts`、`@zh/shared` 的 `src/browser.ts` 同构，由 desktop
 * 的 vite alias 把 `@zh/security` 指到本文件。
 *
 * **安全边界以「模块」为单位，不逐符号挑选**：这里 `export *` 的每个模块都必须整份
 * 无 Node 依赖。要新增一个模块进来，先确认它不 import `node:*` / `fs` / `path` /
 * `child_process` —— 否则等于把白屏换个位置藏起来。`injection-guard.ts`（带目录遍历
 * 与文件读取）**不得**加进这里，它只属于主进程。
 *
 * 现状：只放纯判定层 —— 注入检出器，供「把文档带进群聊」前的检查使用（只标注，不阻断）。
 */
export * from './injection-detectors';
