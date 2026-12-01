-- 026_chat_round_cap_extra.sql
-- 讨论区的轮次上限可以被用户手动解除（2026-12-01）。
--
-- 为什么必须落库：10 轮是「别吵不完」的硬顶，但真实场景里一个话题聊到第 10 轮
-- 常常正好是还没收敛的时刻。此前唯一的出路是新开话题 —— 代价是各家的 CLI
-- 会话全部失忆，用户得把背景重讲一遍，等于用更高的成本换同一段讨论。
-- 让用户点一下「再续 10 轮」继续，比逼他重开话题划算得多。
--
-- 语义：`round_cap_extra` = 本会话**额外获得**的轮次数，有效上限 =
-- CHAT_MAX_ROUNDS + round_cap_extra。每次手动解除累加一个步长（见
-- `chat-session-mode.ts` 的 `CHAT_ROUND_EXTEND_STEP`），而不是一次放开成无上限：
-- 资产是「按步续费」还是「一解除就无限」是两种产品形态，后者等于把成本
-- 护栏永久拆掉，与 `chat-budget.ts` 的取向冲突。
--
-- 附带好处：读的是会话行，不需要额外的内存表，重启/换机器后仍然记着
-- 「这个话题用户已经续过两次」。

ALTER TABLE chat_session ADD COLUMN round_cap_extra INTEGER NOT NULL DEFAULT 0;
