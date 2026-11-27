-- 015_chat_sessions.sql
-- 跨厂商多模型群聊的会话与消息（2026-11-24）。
--
-- 为什么必须落库：群聊的价值在于「接着上次聊」。每个参与者的 CLI 会话
-- 靠 `--session-id` / `--resume`（Codex 是 `exec resume`）维持上下文，
-- 那个 id 只存在内存里的话，重启应用后每家都失忆。
-- 所以 agent_session_id 是这张表的核心字段，不是可选优化。
--
-- why provider 字段：这个功能的要点是让 Claude / Codex / Gemini 这些
-- **真实不同的模型**在同一个群里对话，而不是同一个模型扮多个角色。
-- 没有 provider 就无法表达「这条发言来自哪一家」，也就退化成伪多模型。
--
-- project_id 用 TEXT 并与 projects.id 对齐（沿用仓库既有键控口径），
-- 不设外键：群聊属于「会议记录」，项目被软删后记录仍有留存价值，
-- 且 008_relax_fk.sql 已确立本项目不在业务表上滥用外键的取向。

CREATE TABLE IF NOT EXISTS chat_session (
  id TEXT PRIMARY KEY,
  -- 所属项目（可为 NULL：不属于任何项目的临时讨论）
  project_id TEXT,
  -- 会话标题：取首个用户发言的前若干字，便于在列表里辨认
  title TEXT NOT NULL,
  -- 累计花费（美元）。用户明确要求「不设上限但要看得到」，故逐次累加
  total_cost_usd REAL NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_session_project ON chat_session(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_message (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES chat_session(id) ON DELETE CASCADE,
  -- 发言者类型：user（人类） / agent（AI 角色）
  author_kind TEXT NOT NULL,
  -- agent 时的角色 key（如 architect）；user 时为 NULL
  author_key TEXT,
  -- 该 Agent 在本条消息时使用的 claude 会话 uuid，续聊靠它
  agent_session_id TEXT,
  -- 发言正文（原样保存，保留模型输出的 Markdown）
  content TEXT NOT NULL,
  -- 本条发言的花费（美元）；失败发言记 0
  cost_usd REAL NOT NULL DEFAULT 0,
  -- 失败标记：空台词不等于「AI 没说话」，界面要能区分（沿用 roundtable 的纪律）
  failed INTEGER NOT NULL DEFAULT 0,
  -- 发言顺序的稳定排序键：同一秒内的多条消息靠它定序，不能只靠 created_at
  seq INTEGER NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_message_session ON chat_message(session_id, seq);

CREATE TABLE IF NOT EXISTS chat_agent (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES chat_session(id) ON DELETE CASCADE,
  -- 参与者 key：内置用厂商名（claude/codex/gemini），自定义用 custom_<n>
  agent_key TEXT NOT NULL,
  -- 走哪个厂商通道：claude / codex / gemini。跨厂商群聊的核心字段
  provider TEXT NOT NULL DEFAULT 'claude',
  -- 厂商内的具体模型；NULL 表示交给该 CLI 自己决定（避免模型名过期写死）
  model TEXT,
  name TEXT NOT NULL,
  -- 一句话职责，界面直接显示
  duty TEXT NOT NULL,
  -- 人格提示词；可为空串（只靠该厂商默认风格）
  system_prompt TEXT NOT NULL,
  -- 该参与者的 CLI 会话 id（claude/gemini 是 uuid，codex 是 thread_id）
  agent_session_id TEXT,
  -- 展示顺序：用户调整顺序后要能持久
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_agent_key ON chat_agent(session_id, agent_key);
