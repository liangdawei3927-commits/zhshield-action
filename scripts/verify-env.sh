#!/usr/bin/env bash
# ============================================================
#  verify-env.sh — 本地一键验证脚本（复刻 CI ci.yml 关键路径）
#
#  用途：node_modules 损坏 / 环境不可复现时，一条命令回到 CI 同等状态。
#  链路：clean 依赖 → 冻结安装 → 构建(排除 desktop) → 刷新 desktop 副本 →
#        副本一致性检查 → SOP 同步校验 → 全量 typecheck → 全量 test。
#  与 .github/workflows/ci.yml 的 `build-and-test` job 逐步骤对应。
#
#  用法:
#    bash scripts/verify-env.sh          # 全量验证
#    bash scripts/verify-env.sh --fix    # 先移除 node_modules 再干净安装（彻底重建）
#  别名: pnpm verify   /   ./start.sh verify
# ============================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

# ── 颜色 ──────────────────────────────────────────
RED='\033[0;31m' GREEN='\033[0;32m' YELLOW='\033[1;33m'
BLUE='\033[0;34m' CYAN='\033[0;36m' BOLD='\033[1m' NC='\033[0m'

step() { echo -e "${CYAN}▶${NC} $*"; }
ok()   { echo -e "${GREEN}✓${NC} $*"; }
warn() { echo -e "${YELLOW}!${NC} $*"; }
err()  { echo -e "${RED}✗${NC} $*"; }

# 可选 --fix：先移除可能导致损坏的 node_modules，做真正干净的安装
if [[ "${1:-}" == "--fix" ]]; then
  step "清理现有 node_modules（干净重建）..."
  rm -rf node_modules packages/*/node_modules
  ok "已移除顶层与各包 node_modules"
fi

# ── 0. 环境检查 ───────────────────────────────────
step "环境检查..."
if ! command -v node &>/dev/null; then err "未找到 Node.js (需 >= 22.13)"; exit 1; fi
if ! command -v pnpm &>/dev/null; then err "未找到 pnpm (需 >= 9, 建议 11)"; exit 1; fi
# better-sqlite3@13 要求 node >= 22：低版本加载原生模块会直接段错误（exit 139），
# 表现为 vitest worker 无输出崩溃，极易误判成代码缺陷。这里显式拦下。
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
NODE_MINOR=$(node -p 'process.versions.node.split(".")[1]')
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 13 ]; }; then
  err "Node $(node -v) 过低（需 >= 22.13）：better-sqlite3@13 会段错误；请 nvm use 24（见 .nvmrc）"
  exit 1
fi
ok "node $(node -v) / pnpm $(pnpm -v)"

# ── 1. 冻结安装 ───────────────────────────────────
# 与 CI 一致：--frozen-lockfile 保证 lockfile 被严格遵守，
# node_modules 损坏时这一步会完整重建符号链接/副本。
step "pnpm install --frozen-lockfile ..."
pnpm install --frozen-lockfile
ok "依赖安装完成（遵循 pnpm-lock.yaml）"

# ── 2. 构建（排除 desktop）────────────────────────
step "构建全部包 (排除 @zh/desktop) ..."
pnpm turbo run build --filter='!@zh/desktop'
ok "构建完成"

# ── 3. 刷新 desktop injected 依赖副本 ─────────────
# CI 注释: desktop 的 injected 依赖副本在 install 时快照（早于构建，副本内无 dist），
# 删除后重装让副本带上构建产物，desktop 类型检查才能解析 @zh/* 声明。
step "刷新 desktop injected 依赖副本 ..."
rm -rf packages/desktop/node_modules
pnpm install --frozen-lockfile
ok "desktop 副本已刷新"

# ── 3.5 注入副本 dist 一致性检查 ─────────────────
# pnpm 对 file: 目录依赖生成的是「实体副本」而非符号链接：
# 已存在的文件随源码更新，但新增的文件永远不会自动出现（install / install --force 均无效）。
# 因此任何「新建 / 删除 .ts 源文件」的重构后，副本都会静默缺文件，下游报
# "Cannot find module './xxx'"，极易误判为代码缺陷。此处主动比对，提前暴露。
step "检查 pnpm 注入副本与源 dist 一致性 ..."
node scripts/check-injected-copies.mjs
ok "注入副本与源 dist 一致"

# ── 4. SOP 同步校验 ───────────────────────────────
step "校验 dist/sop 与 kernel 源同步 ..."
pnpm --filter zhshield-cli verify:sop
ok "SOP 同步"

# ── 4.5 终端壳与仓库适配器路径一致 ────────────────
# 2026-12-04 事故：适配器随包迁进仓库后，~/.local/bin/gemini-proxy 里的绝对路径
# 留在了已删除的 tools/zh-glm-agent/ 上。于是每次探测都是 MODULE_NOT_FOUND →
# 退出码 1，界面上显示「Gemini 未装」，用户去重装了一个本来就装好的 CLI。
# 应用内现在已不走这些壳，但它们仍可能在终端里被使用；更重要的是这条检查把
# 「仓库里的事实源」与「机器上实际存在的东西」对齐成一件可断言的事。
# 未装（不存在）只警告不失败：干净机器上本来就没有，不该挡住全量验证。
step "检查终端壳（glm / gemini-proxy）是否与仓库模板一致 ..."
if node scripts/install-agent-shims.mjs --check; then
  ok "终端壳一致"
else
  warn "终端壳缺失或已漂移 —— 运行 pnpm shims:install 重新生成（不阻断本次验证）"
fi

# ── 5. 全量 typecheck ─────────────────────────────
step "全量 typecheck (15 packages) ..."
pnpm typecheck
ok "typecheck 通过"

# ── 6. 全量测试 ───────────────────────────────────
step "运行全部测试 (turbo run test) ..."
pnpm test
ok "测试全部通过"

echo
echo -e "${BOLD}${GREEN}═══ 环境验证通过 — 本地与 CI 处于同等可复现状态 ═══${NC}"
