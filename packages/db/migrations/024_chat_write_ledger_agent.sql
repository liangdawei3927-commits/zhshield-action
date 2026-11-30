-- 改动账本按人归属（2026-11-30）。
--
-- ## 为什么要记在 file 行上，而不是 round 行
--
-- 一轮里可能有两个执行者先后改文件（写档强制串行，一轮内多个人各改一部分是
-- 常态）。记在 round 行只能得到「这一轮是 Codex 和 Claude 一起改的」，
-- 用户想知道的是「这个文件是谁动的」——那正是 file 粒度。
--
-- ## 为什么允许 NULL
--
-- 旧账本没有这一列，迁移补出来的行天然没有归属；而不可能归属的情况也要能表达：
-- 并发档（只读）本来就没有改动，多执行者同轮又没存下逐人快照时，
-- 宁可留空也不能猜一个名字 —— 账本是审计记录，猜错比留空更糟。
--
-- ## 不记审查者的原因
--
-- 审查者 / 顾问在调度层被强制只读（`chat-role.ts` `speakerPermission`），
-- 它们不可能产生改动。若这一列里出现审查者，说明只读边界漏了，
-- 那正是这张表要帮忙暴露的事。

ALTER TABLE chat_write_file ADD COLUMN agent_key TEXT;

CREATE INDEX IF NOT EXISTS idx_chat_write_file_agent
  ON chat_write_file (round_id, agent_key);
