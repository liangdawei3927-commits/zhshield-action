-- 018_chat_write_ledger.sql
-- 群聊写档的「改动账本」（2026-11-27）。
--
-- 为什么需要：`chat-write-audit.ts` 只做**事后检测**（轮前轮后 git 状态差集），
-- 它能告诉用户「越界了」，但改不回去 —— 用户唯一的退路是自己在终端里
-- `git checkout`，而他未必记得轮前那些文件本来是什么状态（有些本来就脏）。
--
-- 为什么这个表解锁了「文档编辑」：`docs-files.ts` 一直拒绝开放写口，理由写在
-- 文件头：写盘需要「备份 + 磁盘冲突比对 + 撤销」一整套闭环。文档编辑卡住的
-- 不是编辑器，是这套账本。账本落地后，人改文档与 Agent 改文件走同一套可回退路径。
--
-- 为什么两表而不是一张：
--   1. 一轮一行 `chat_write_round`：撤销是**按轮**的动作（用户心智是
--      「把刚才那一轮退掉」），一次点掉整轮比逐文件点更快。
--   2. 一文件一行 `chat_write_file`：诊断、界面展示、逐文件恢复都要按文件粒度。
--
-- base_commit 是轮前 HEAD 的 sha。它不在则说明仓库还没有提交（或 HEAD 不可读），
-- 此时只有「轮前已脏、已备份原文」的文件能撤回，其余明确标为不可撤销 ——
-- 不假装能撤。
--
-- dirty_before 是关键判据：轮前就脏的文件，撤销时原文只能从备份取
-- （HEAD 版本不是用户当时的状态）；轮前干净的文件则从 base_commit 取。

CREATE TABLE IF NOT EXISTS chat_write_round (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  project_path TEXT NOT NULL,
  -- 轮前 HEAD sha；NULL = 仓库无提交或不可读（该轮的干净文件不可撤销）
  base_commit TEXT,
  -- done / undone / unavailable
  status TEXT NOT NULL DEFAULT 'done',
  -- 整轮不可撤销的原因（不是 git 仓库 / 脏文件过多 / 备份写失败）
  unavailable_reason TEXT,
  file_count INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  undone_at DATETIME
);

CREATE INDEX IF NOT EXISTS idx_chat_write_round_session
  ON chat_write_round(session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chat_write_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id TEXT NOT NULL REFERENCES chat_write_round(id) ON DELETE CASCADE,
  -- 项目内相对 POSIX 路径（与 isPathAllowed / git status 同口径）
  path TEXT NOT NULL,
  -- created / modified / deleted
  change_kind TEXT NOT NULL,
  -- 轮前是否已有未提交改动：决定撤销时从备份还是从 base_commit 取原文
  dirty_before INTEGER NOT NULL DEFAULT 0,
  -- 备份文件名（.zhshield/chat-ledgers/<round>/files/ 下，已转义）；NULL 表示走 base_commit
  backup_rel TEXT,
  restored_at DATETIME
);

CREATE INDEX IF NOT EXISTS idx_chat_write_file_round ON chat_write_file(round_id);
