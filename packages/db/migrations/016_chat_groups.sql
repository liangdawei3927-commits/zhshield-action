-- 016_chat_groups.sql
-- 群聊「组」与「组内成员」，会话归属，并把 chat_agent 归一到跨厂商 schema（2026-06-16）。
--
-- ## 为什么需要「组」这一层
--
-- 015 的模型是「一个会话 = 一群人」。但真实用法是：
--
--   我先把 Claude / Codex / OpenCode 拉进一个群（团队是稳定的）
--   然后在这个群里为不同的事各开一次会话（话题是一次性的）
--
-- 把两层压成一层，用户每开一个新话题都得重新拉一遍成员；而成员的职责与
-- 人格提示词本该只维护一份。所以拆成：
--
--   chat_group        群聊组（成员表的容器）
--   chat_group_member 组的成员（provider + 模型 + 人格，稳定配置）
--   chat_session      一次会话任务，通过 group_id 归属某个组
--   chat_agent        会话内的发言者快照（含各自 CLI 的续聊钥匙）
--
-- ## 为什么 chat_agent 不直接读 chat_group_member
--
-- `agent_session_id` 是各家 CLI 的会话钥匙，**每个会话各有一份**：
-- 同一个 Claude 在两个话题里必须是两个独立的 CLI 会话，否则两个话题的
-- 上下文会串味（这正是 015 里「每家独立会话」纪律的延伸）。
-- 所以建会话时从成员表复制一份快照，之后两者的生命周期互不相干：
-- 改组不影响已开的会话，改会话里的名字也不该反写回组（那是两个意图）。
--
-- ## 为什么本迁移要重建 chat_agent（而不是只 ALTER）
--
-- 015 在开发过程中改过一次结构（从「单厂商多角色」改为「跨厂商多模型」，
-- 加了 provider / model）。**已经跑过旧版 015 的库不会自动获得这两列** ——
-- 迁移只按文件名记录已应用，不会重跑。
--
-- 后果是这类库上任何写入参与者行的语句都会报 `no such column: provider`，
-- 而报错位置在 INSERT，看不出真正原因。
--
-- SQLite 没有 `ADD COLUMN IF NOT EXISTS`，故用「建新表 → 拷贝 → 换名」：
-- 只拷贝两版 schema 都存在的列，缺失的 provider/model 给默认值。
-- 默认 provider='claude' 对存量数据是**事实准确**的 —— 那些行产生于
-- 跨厂商改造之前，确实都是 claude 通道的。
--
-- 安全性：本迁移在单个事务内执行（DbConnection.migrate 的实现），
-- 且在应用能写入任何群聊数据之前跑完，故不存在「覆盖真实 provider」的窗口。

-- ─── 1. chat_agent 归一到跨厂商 schema ─────────────────────

CREATE TABLE chat_agent_canonical (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES chat_session(id) ON DELETE CASCADE,
  agent_key TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'claude',
  model TEXT,
  name TEXT NOT NULL,
  duty TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  agent_session_id TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 只拷贝两版都有的列；provider / model 走新表的默认值（NULL 表示交给 CLI 决定）
INSERT INTO chat_agent_canonical
  (id, session_id, agent_key, name, duty, system_prompt, agent_session_id, sort_order, created_at)
SELECT id, session_id, agent_key, name, duty, system_prompt, agent_session_id, sort_order, created_at
FROM chat_agent;

DROP TABLE chat_agent;
ALTER TABLE chat_agent_canonical RENAME TO chat_agent;

CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_agent_key ON chat_agent(session_id, agent_key);

-- ─── 2. 群聊组 ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS chat_group (
  id TEXT PRIMARY KEY,
  -- 所属项目；NULL 表示不属于任何项目的临时群（与 chat_session 同口径）
  project_id TEXT,
  -- 群名：用户自取，默认「新群聊」
  name TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_group_project ON chat_group(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_group_member (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL REFERENCES chat_group(id) ON DELETE CASCADE,
  -- 成员 key：内置用厂商名（claude/codex/...），自定义用 custom_<n>
  agent_key TEXT NOT NULL,
  -- 走哪个厂商通道：claude / codex / cursor / opencode / gemini
  provider TEXT NOT NULL DEFAULT 'claude',
  -- 厂商内具体模型；NULL 交给该 CLI 决定（模型名会过期，不写死）
  model TEXT,
  name TEXT NOT NULL,
  duty TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 同一组内同一 key 只能有一个成员：否则界面上会出现两个同名成员，
-- 各自被 @ 一半、各自持有半份上下文。
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_group_member_key
  ON chat_group_member(group_id, agent_key);

-- ─── 3. 会话归属 ────────────────────────────────────────────

ALTER TABLE chat_session ADD COLUMN group_id TEXT;

CREATE INDEX IF NOT EXISTS idx_chat_session_group ON chat_session(group_id, updated_at DESC);

-- ─── 4. 存量会话归档进「默认群聊」────────────────────────────
-- 015 期间建的会话没有 group_id。若不管，它们在新的二级侧边栏里会**看不见**
-- （侧边栏只列组），用户会以为历史记录丢了。
-- 按项目各建一个「默认群聊」，把该项目的存量会话挂进去，成员取会话里的并集。
--
-- 用拼接的确定性 id 而非随机 id：迁移是纯 SQL，拿不到 uuid 生成器；
-- 确定性 id 也让「重跑一次」保持幂等（虽然 _migrations 已挡住重跑）。
INSERT INTO chat_group (id, project_id, name)
SELECT 'grp_default_' || COALESCE(project_id, 'none'), project_id, '默认群聊'
FROM chat_session
GROUP BY COALESCE(project_id, 'none');

UPDATE chat_session
SET group_id = 'grp_default_' || COALESCE(project_id, 'none')
WHERE group_id IS NULL;

INSERT OR IGNORE INTO chat_group_member
  (group_id, agent_key, provider, model, name, duty, system_prompt, sort_order)
SELECT
  s.group_id,
  a.agent_key,
  a.provider,
  a.model,
  a.name,
  a.duty,
  a.system_prompt,
  a.sort_order
FROM chat_agent a
JOIN chat_session s ON s.id = a.session_id
WHERE s.group_id IS NOT NULL;
