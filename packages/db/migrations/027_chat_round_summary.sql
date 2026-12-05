-- 027_chat_round_summary.sql
-- 每一轮的「任务卡」摘要（2026-12-05，规格见 03-产品设计/25 号稿）。
--
-- ## 为什么单独一张表，而不是往 chat_message 加列
--
-- 卡的粒度是「轮」，消息的粒度是「条」。一轮里可能有四条发言（执行者 + 审查者 +
-- 失败占位 + 自动续跑那一轮的执行者），把轮级事实（状态、花费、待办快照、
-- 自报信号）重复写到每一条消息上，一份摘要就要写四遍，而且「哪一条算数」
-- 得让每个读取方自己判 —— 判据一旦分散，两处口径迟早对不上。
--
-- ## 为什么 round_id 与改动账本的 id 同值
--
-- 一轮里如果既改了文件又有摘要，两者指的是同一件事。共享一个 id 就不必再存
-- 一份「摘要 ↔ 账本」的对应关系；对应关系一多，就有一类「改了一边忘了另一边」
-- 的缺陷。反过来**不能**假设两者同生同灭：只读档、没改文件的轮次照样有摘要行，
-- 但 `chat_write_round` 里没有它。读取侧一律 LEFT JOIN。
--
-- ## 为什么 user_message_id 存锚点
--
-- 「撤回这一轮」删的是消息区间（用户发言 → 下一条用户发言之前，判据见
-- `deleteChatMessageWithReplies`）。摘要必须跟着一起删，否则界面上会留着一张
-- 描述已不存在发言的卡。按锚点（用户发言的 id）删是最省事且不会误删的判据。
--
-- 自动续跑的轮次没有自己的用户发言 —— 它们共用开轮那条消息的 id，这是刻意的：
-- 用户点「撤回」时的心智是「把整件事退掉」，而不是只退第一步。
--
-- ## 为什么 todos / signal_note 用 TEXT 而不是拆表
--
-- 待办是**全量快照**（执行者每次重写整份清单），只用于展示「最后一版」，
-- 不存在「查询所有待办」「跨轮复用」的用法。拆表要多一次 JOIN 与一套级联删除，
-- 换不来任何查询能力。与 019 把附件存成 JSON 列同一取舍。
--
-- ## 为什么 status 有四个值而不是布尔
--
-- 「没成功」有三种完全不同的成因，用户在卡片上要看到不同的话：
-- aborted（他自己点了停止）不能说成 all_failed（全员没反应），
-- 后者会让人以为要去查登录。unavailable（改动无法核对）更不是失败 ——
-- 这一轮跑完了，只是事后验不了。这与账本 status 的三态同一纪律。
--
-- ## 为什么行数记在 chat_write_file 上
--
-- 卡片头要显示合计 `+10 −35`（求和即可），展开要显示每个文件的明细。
-- 两处同源，才不会出现「合计与明细对不上」。与 024 把改动归属记在 file 行
-- 同一理由。

CREATE TABLE IF NOT EXISTS chat_round_summary (
  -- 与 chat_write_round.id 同值（见文件头）；只读轮次也有
  round_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  -- 第几轮 / 第几步（口径同 chat_session.round_seq）
  round_seq INTEGER NOT NULL,
  -- exchange / debate / rebut / execute / pipeline
  mode TEXT NOT NULL,
  -- done / aborted / all_failed / unavailable
  status TEXT NOT NULL DEFAULT 'done',
  -- 收尾结论：task_done / task_continue / verdict_pass / verdict_fail；
  -- NULL = 本轮没给出结论（解析失败也记 NULL，不记一个 unknown 值 ——
  -- 对用户来说「没有结论」和「结论未知」是同一件事）
  signal TEXT,
  -- 结论后面那句话（TASK 的下一步 / VERDICT 的失败理由），上限 200 字
  signal_note TEXT,
  -- 最后一份待办快照（JSON 数组）；'' = 本轮没报过待办
  todos TEXT NOT NULL DEFAULT '',
  -- 本轮改动了几个文件（与账本 file_count 同值；无账本时为 0）
  changed_files INTEGER NOT NULL DEFAULT 0,
  -- 本轮花费与 token，含收敛判定者那一笔
  cost_usd REAL NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  -- 撤回/删除时按它清理（见文件头）
  user_message_id INTEGER,
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  -- NULL = 这一轮没走完收尾（进程被杀 / 应用崩溃），卡上按「未收尾」显示
  ended_at DATETIME
);

CREATE INDEX IF NOT EXISTS idx_chat_round_summary_session
  ON chat_round_summary(session_id, round_seq DESC);

CREATE INDEX IF NOT EXISTS idx_chat_round_summary_anchor
  ON chat_round_summary(user_message_id);

-- 每个文件加了几行、删了几行。
-- NULL = 无法测量（二进制 / 超出备份上限 / 轮前没备份），留空比猜一个数诚实。
ALTER TABLE chat_write_file ADD COLUMN added_lines INTEGER;

ALTER TABLE chat_write_file ADD COLUMN removed_lines INTEGER;
