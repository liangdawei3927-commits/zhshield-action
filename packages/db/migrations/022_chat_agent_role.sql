-- 参与者角色：执行者 / 审查者 / 顾问（2026-11-30）。
--
-- ## 为什么角色要是枚举，而不是复用 duty 文本
--
-- 「Codex 写、Claude 验」需要调度知道谁接什么活。duty 是给模型和用户看的
-- 一句话介绍，用户随时可改；拿它做匹配，改一个字分工就失效，而且无法
-- 在代码里可靠地约束「审查者不能写文件」。
--
-- ## 为什么默认 executor
--
-- 存量参与者过去都按「本轮统一权限」运行：用户选 manual / auto 时全员可写。
-- 默认 executor 保持这一行为不变；审查者 / 顾问需要用户显式选择，
-- 不能靠迁移替用户做决定。
--
-- ## 与权限的关系
--
-- 角色只决定**默认权限**的推导（审查者 / 顾问强制只读，见 chat-role.ts），
-- 不改变 CLI 层的权限参数本身。真正的硬边界仍是主进程按发言人下发的档位。

ALTER TABLE chat_agent ADD COLUMN role TEXT NOT NULL DEFAULT 'executor';
ALTER TABLE chat_group_member ADD COLUMN role TEXT NOT NULL DEFAULT 'executor';
