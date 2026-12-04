/**
 * 参谋索引条目的稳定 ID 迁移（R8 C5）。
 *
 * ## 为什么需要它
 *
 * 索引指针目前是 `judgment-log#2026-12-01`，同一天四条条目无法唯一定位。
 * 档案检索、结果回填与矛盾提示都需要「指向哪一条」的确定答案；等档案变厚
 * 再改，迁移成本会随条目数一起涨。
 *
 * ## ID 规则
 *
 * 优先用索引行里已有的反引号 tag：`judgment-log#<日期>-<tag>`。
 * tag 缺失时才退回同日序号（`<日期>-<序号>`）。同日同 tag 重复时追加
 * `-2`、`-3`，保证全文唯一。
 *
 * 迁移是**追加式**的：已有 `日期-tag` 形态的指针原样保留，重复执行是空操作。
 */

const TAGGED_RE = /judgment-log#\d{4}-\d{2}-\d{2}-/;
const POINTER_RE = /→\s*judgment-log#(\d{4}-\d{2}-\d{2})(?=\s|$)/;

/** 把 tag 收敛成稳定的 slug：小写、空白与标点变连字符，去掉首尾连字符 */
export function slugTag(raw) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * 迁移整份索引文本。
 *
 * 返回 `{ text, changes }`：`changes` 是逐行 before/after，供干跑输出。
 * 不读写文件，纯函数，便于测试。
 */
export function migrateIndexText(text) {
  const lines = text.split('\n');
  const used = new Set();
  const ordinals = new Map();

  // 第一遍先收集已迁移的 ID：新 ID 不能与它们撞车
  for (const line of lines) {
    const match = line.match(/judgment-log#(\d{4}-\d{2}-\d{2}-[^\s【]+)/);
    if (match) used.add(match[1]);
  }

  const changes = [];
  const out = lines.map((line, index) => {
    if (!line.includes('judgment-log#')) return line;
    if (TAGGED_RE.test(line)) return line; // 已迁移：重复执行空操作
    const pointer = line.match(POINTER_RE);
    if (!pointer) return line;

    const date = pointer[1];
    const beforeArrow = line.slice(0, line.indexOf('→'));
    const tags = [...beforeArrow.matchAll(/`([^`]+)`/g)]
      .map((m) => slugTag(m[1]))
      .filter((tag) => tag !== '');

    let id;
    if (tags.length > 0) {
      const base = `${date}-${tags[tags.length - 1]}`;
      id = base;
      let n = 2;
      while (used.has(id)) id = `${base}-${n++}`;
    } else {
      const next = (ordinals.get(date) ?? 0) + 1;
      ordinals.set(date, next);
      id = `${date}-${next}`;
      let n = 2;
      while (used.has(id)) id = `${date}-${next}-${n++}`;
    }
    used.add(id);

    const after = line.replace(POINTER_RE, `→ judgment-log#${id}`);
    changes.push({ line: index + 1, before: line, after });
    return after;
  });

  return { text: out.join('\n'), changes };
}
