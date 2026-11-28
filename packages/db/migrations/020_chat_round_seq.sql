-- 020_chat_round_seq.sql
-- 自动续跑的轮次计数（2026-11-28）。
--
-- 为什么必须落库：自动轮没有用户发言，用 `chat_message` 里的 user 行推不出
-- 真实轮次。重启或换话题回来若从用户发言重数，一个已经跑到第 9 轮的会话
-- 会被当成第 1 轮重来，「10 轮封顶」就成了摆设。
--
-- 语义：`round_seq` = 本会话**已经跑完**的轮次数（用户触发与自动续跑都算）。
-- 只有「本轮全员发言均已落库」才写入一次，且是绝对赋值
-- （见 queries-chat.ts 的 `setChatSessionRound`）——重试、超时、失败都不重计、不漏计。

ALTER TABLE chat_session ADD COLUMN round_seq INTEGER NOT NULL DEFAULT 0;
