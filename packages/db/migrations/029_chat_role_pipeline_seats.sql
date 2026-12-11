-- 角色从「常驻属性」改成「流水线席位」（2026-12-08）。
--
-- ## 为什么改语义
--
-- 022 把角色定义成「执行者 / 审查者 / 顾问」，默认 executor，并在**所有模式**
-- 下生效：审查者 / 顾问即使在辩论档也被强制只读、提示词也会说「你是审查者」。
-- 用户 2026-12-08 的要求是：群里不管多少个 Agent，交流 / 辩论 / 反驳三档
-- 全员平等；只有方案收敛、进入流水线时，才由 Codex（执行者）、Claude（审查者）、
-- Cursor（顾问）三家接管，其余成员休眠。
--
-- 所以角色现在只是**流水线席位**：`none` = 只参加讨论，其余三档 = 有席位。
-- 讨论档不再看角色，流水线只收有席位的成员。
--
-- ## 存量数据怎么落
--
-- 全部先归零成 `none` —— 这是最保守的一步：宁可让流水线暂时缺人（界面会提示
-- 缺哪个席位），也不能让一批存量成员在升级后悄悄进入修复阶段、带着写权限动工作区。
-- 再按厂商把三家扶回席位：Codex 执行者、Claude 审查者、Cursor 顾问。
--
-- ## 为什么不改列默认值
--
-- SQLite 改不了列默认值，要重建表；而写入路径（`upsertChatAgent` /
-- `upsertChatGroupMember` / `toSessionAgents`）现在都会显式给 role，
-- 默认值只在「有人绕过这些函数直接 INSERT」时才会用到，不值得为它重建带 FK 的表。

-- ─── 组内成员 ─────────────────────────────────────────────
UPDATE chat_group_member SET role = 'none';
UPDATE chat_group_member SET role = 'executor' WHERE provider = 'codex';
UPDATE chat_group_member SET role = 'reviewer' WHERE provider = 'claude';
UPDATE chat_group_member SET role = 'advisor' WHERE provider = 'cursor';

-- ─── 会话内快照（chat_agent 是建会话时从组复制的一份拷贝）──────
UPDATE chat_agent SET role = 'none';
UPDATE chat_agent SET role = 'executor' WHERE provider = 'codex';
UPDATE chat_agent SET role = 'reviewer' WHERE provider = 'claude';
UPDATE chat_agent SET role = 'advisor' WHERE provider = 'cursor';
