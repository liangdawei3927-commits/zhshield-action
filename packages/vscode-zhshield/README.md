# 智汇码盾 · VSCode / Cursor 扩展

在编辑器里查看智汇码盾的扫描结果，并让 **Claude Code** 通过 MCP 直接读取问题、验证修复是否真的生效。

## 这个扩展解决什么

之前的 AI 集成只是**写了一个配置文件**，AI 拿不到项目上下文，用户每次仍要手动把问题搬运到外部工具。
本扩展改走 MCP 通道 —— 智汇码盾的检测能力（430 条问题、223 个文件）能被 Claude Code 直接读取，
不需要重写任何检测逻辑。

## 三个功能

### 1. 编辑器诊断

扫描结果以波浪线 + 问题面板呈现，点击可跳到 `文件:行:列`。

数据源与桌面端、MCP 完全同源：`<项目>/.zhshield/diagnostics/latest.json`。

### 2. Claude Code 接入（MCP）

命令面板 → `智汇码盾: 为 Claude Code 注册 MCP`

会在项目根写入/更新 `.mcp.json`。之后 Claude Code 会话即可使用：

| 工具 | 作用 |
|---|---|
| `getDiagnostics` | 读取完整体检报告 |
| `getIssues` | 按严重度/类别/来源过滤问题 |
| `getIntegration` | 读取集成配置 |
| `runInspect` / `runGuard` | 触发巡检 / 门禁 |
| `beginAcceptance` | 记录改动前的基线 |
| `verifyAcceptance` | **判定改动是否真的消除了问题** |

**配置合并是安全的**：已有其他 MCP server 会原样保留，停用时也只摘掉 `zhshield` 一项。

### 3. 真人 + AI 同会话协作

核心不是「让 AI 自动修」，而是**人始终是决策者**：

1. 扫描出问题
2. 人逐条选择「接受修复」或「跳过（附理由）」
3. AI 只被允许改人批准的部分 —— 跳过的条目会明确写进任务说明并要求不要动
4. 用 `verifyAcceptance` 判定真实结果

第 4 步是关键：AI「说改好了」不作数，只有按 `(文件, 规则)` 计数比对才算数。
**只挪行号或重命名函数不算修复。**

## 开发

```bash
pnpm --filter zhshield-vscode build      # 编译
pnpm --filter zhshield-vscode test       # 26 个逻辑单测
```

## 分层说明

| 文件 | 职责 | 可单测 |
|---|---|---|
| `src/diagnostics.ts` | 解析 latest.json、分组、生成 AI 文本 | 是 |
| `src/mcp-config.ts` | MCP 配置合并/移除 | 是 |
| `src/collaboration.ts` | 协作会话、人工决策、验收汇总 | 是 |
| `src/extension.ts` | 仅接线（读文件/调 CLI/注册命令） | 否（需 vscode 运行时） |

判断逻辑全部放在前三层，因为它们才是会出错的地方；
`extension.ts` 只做 I/O 编排，靠手动装扩展验证。

## 已知边界

- **未在本仓库做过端到端 UI 验证**：扩展需在 VSCode/Cursor 里实际安装后才可见（`vsce package` 后安装）。
- 诊断范围取决于上次扫描结果，需先运行一次「扫描当前项目」。
- `showAcceptance` 目前只报告历史条数；完整逐条判定请用 MCP 的 `verifyAcceptance`。
