-- 017_chat_group_announcement.sql
--
-- 群公告：一段由群主（用户）写的固定说明，进群就能看到。
--
-- ## 为什么加在 chat_group 而不是 chat_session
--
-- 公告属于**团队配置**（与群名、成员同级），不属于某一次话题。
-- 挂到会话上会出现「新建会话后公告消失」，用户得每开一次群重写一遍。
--
-- ## 为什么是 NOT NULL DEFAULT ''
--
-- 空字符串 = 没写公告，与 NULL 在 UI 上要表达的东西相同；用单一口径，
-- 渲染层就不必同时处理 `null` 和 `''` 两种「空」（这类双空值是漏判的高发区）。
-- SQLite 的 ADD COLUMN 带非空默认值是合法的（存量行直接取默认值）。

ALTER TABLE chat_group ADD COLUMN announcement TEXT NOT NULL DEFAULT '';
