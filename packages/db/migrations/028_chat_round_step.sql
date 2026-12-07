-- 028_chat_round_step.sql
-- 每一轮的工具步骤流（2026-12-07，规格见 03-产品设计/27 号稿）。
--
-- ## 为什么单独一张表，而不是塞进 chat_round_summary 的 JSON 列
--
-- 步骤是「有序的细粒度事实」：一轮动辄几十到两百条，跨轮回看还要按
-- round_seq 过滤。塞进摘要行会让每次追加都重写整行（写放大），
-- 也无法按轮裁剪；单独成表才能加索引、批量写、按保留期删除。
-- 与 027 把「待办快照」留在摘要里不冲突：待办是轮级最终态，步骤是过程。
--
-- ## 为什么 status 是四值里的三态而不是布尔
--
-- Codex 的 file_change 不报成败，部分通道连工具事件都不发。把「不知道」
-- 记成成功，界面上就是一个假的绿点 —— 本仓反复拒绝的「假绿」。
-- unknown 在界面上画中性灰点，读的人一眼知道「这条没有结论」。
--
-- ## 为什么 step_id 用 TEXT 主键
--
-- Claude 的 tool_use / tool_result 靠原生 id 配对；没有原生 id 的通道
-- （Codex 的 item.id 可能缺省）由解析层合成 `通道-序号`。主键保证
-- 「开始」与「结果」合并成一行，不会因为共用 round 而互相覆盖。
--
-- ## 为什么保留期是 30 轮 / 每轮 200 步
--
-- 这是进度流，不是审计日志。最坏估算 30 × 200 × ~3KB ≈ 18MB/会话，
-- 在 8GB 本机上可接受；再长的历史对「它刚才在干什么」没有帮助，
-- 真正的长期凭证是改动账本与轮次摘要。

CREATE TABLE IF NOT EXISTS chat_round_step (
  step_id TEXT PRIMARY KEY,
  -- 与 chat_round_summary.round_id 同值；只读轮次也有
  round_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  -- 第几轮 / round 内顺序（1 起）
  round_seq INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  agent_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  -- read / edit / run / search / other
  kind TEXT NOT NULL,
  -- 原生工具名（排查「它到底调了什么」）
  tool_raw TEXT,
  detail TEXT NOT NULL,
  -- ok / fail / unknown（理由见文件头）
  status TEXT NOT NULL DEFAULT 'unknown',
  -- NULL = 通道不提供（不是 0）
  exit_code INTEGER,
  -- NULL = 无法配对开始与结束
  duration_ms INTEGER,
  added_lines INTEGER,
  removed_lines INTEGER,
  -- 本次动作涉及的文件数（Codex file_change 的 changes[] 长度等）
  file_count INTEGER,
  -- 已脱敏 + 截断的输出尾；'' = 通道不提供
  output_tail TEXT NOT NULL DEFAULT '',
  -- old / new 片段（TOOL_DIFF_SEPARATOR 分隔）；'' = 非编辑类
  diff_excerpt TEXT NOT NULL DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_round_step_round
  ON chat_round_step(round_id, seq);

CREATE INDEX IF NOT EXISTS idx_chat_round_step_session
  ON chat_round_step(session_id, round_seq DESC);
