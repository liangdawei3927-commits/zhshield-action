-- 交接链落库（2026-11-30）。
--
-- ## 为什么不能只放在主进程内存里
--
-- 交接链现在同时承担三件事：防环（A→B→A）、深度上限（≤2）、次数上限（≤3）。
-- 内存态在应用重启后清零，等于**上限可以靠重启重置**——防环本该是硬边界，
-- 却成了一次「关掉再开」就能绕过的软约束（需求稿 4.3 要求这条链可审计）。
--
-- ## 为什么记 key 而不是名字
--
-- 名字用户随时可改；交接链是审计记录，要能对上当时的参与者行（key 稳定）。
-- 展示时再查 `chat_agent` 换名字，查不到就退回显示 key，不因改名丢历史。
--
-- ## 为什么不存进 chat_session 的 JSON 列
--
-- 链是**追加**结构，每确认一次加一条边；写成 JSON 每次都要读-改-写整列，
-- 并发确认时容易互相覆盖。一行一条边，追加即完，也便于按会话建索引。

CREATE TABLE IF NOT EXISTS chat_handoff_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  -- 发起交接的参与者 key
  from_key TEXT NOT NULL,
  -- 接手的目标参与者 key
  to_key TEXT NOT NULL,
  -- 毫秒时间戳：审计时要能排出先后
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_handoff_link_session
  ON chat_handoff_link (session_id, id);
