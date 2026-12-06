/**
 * 参谋档案目录的冷启动与一次性迁移（24 号稿 R5）。
 *
 * ## 为什么需要「冷启动」
 *
 * 全新安装时档案目录是空的：参谋能正常回话，但每句判断都是「档案里没有依据」。
 * 新用户第一次打开参谋就撞上这个，合理结论是「这功能是坏的」——而它其实只是
 * 还没有内容。工程上这叫「新装可用」，属于 DoD，不是优化。
 *
 * 骨架只补**结构与格式说明**，不写任何身份 / 偏好内容：那些属于用户，
 * 凭空写入等同于伪造档案，比空白更糟。
 *
 * ## 为什么同时做迁移
 *
 * `chiefOfStaffDir()` 每轮都在用 `existsSync` 猜「旧位置有就用旧的」。
 * 这条兼容给了开发期档案一个安全网，但也让路径判定永远悬着：一旦哪天
 * 判定条件微调，参谋就会静默读不到档案（不报错，只是变笨）。
 *
 * 改成**迁移一次**：旧位置有档案、当前位置没有 → 复制过来；此后判据只剩
 * 当前位置，简单且可测。旧目录**不删**：迁移是单向的保险动作，删用户数据
 * 不该由一次启动顺带完成。
 *
 * ## 为什么全部异步
 *
 * 主进程同步 IO 会阻塞主线程（`no-fs-sync` 门禁）。本模块跑在启动路径上，
 * 同步复制一个含 `archive/` 的档案目录会在启动时卡住窗口 —— 正是那条门禁
 * 要防的情形。
 */
import { cp, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { DEFAULT_INDEX_MAX_LINES, pathExists } from './staff-config';
import { archivePaths } from './staff-session-opts';

/** 档案目录的四个子目录：正文 / 历史归档 / 待办投递 / 回执 */
const SUBDIRS = ['profile', 'archive', 'inbox', 'outbox'] as const;

/**
 * 迁移时**不复制**的东西。
 *
 * - `*.log`：注入日志逐轮追加、会无限增长，且只对当时那台机器有意义
 * - `kit-tmp/`：回测用的档案副本，`derive.py` 现生成，删了能重建
 *
 * `archive/` 不在排除之列：它是用户的归档正文，虽然体积大，但迁移是本地
 * 一次复制，丢掉才是不可逆的。备份脚本排除它是另一回事（体积 / 保留期）。
 */
const MIGRATE_EXCLUDES = new Set(['injection.log', 'kit-tmp']);

/**
 * 骨架索引模板。
 *
 * 写的是**怎么用**，不是内容：条目格式、来源标记的含义、每行一句话的约束。
 * 这三样决定了参谋能不能正确分级引用（【亲口】可直接引用、【回溯】不得
 * 冒充用户原话），也是 `buildChatPrompt` 里那段档案说明的前提。
 */
const INDEX_TEMPLATE = `# 判断档案索引

> 每轮注入给参谋的就是这一份。一行一条、每条一句话，具体依据写在 profile/ 里。
> 行数上限见 config.json 的 ledger.indexMaxLines。

## 条目格式

\`\`\`
- MM-DD 一句话结论 【亲口】或【回溯】
\`\`\`

- **【亲口】**：你本人在对话里说过的判断，参谋可以直接引用
- **【回溯】**：从更早的材料里整理出来的，参谋不得说成「你说过」

## 条目

（还没有条目。第一次和参谋聊完之后，把值得长期记住的判断补在这里。）
`;

/** 最小配置：只写真的会被读取的那些字段 */
function configTemplate(): string {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      ledger: { indexMaxLines: DEFAULT_INDEX_MAX_LINES },
      // maxEntries / maxTokens 已由 A1 检索消费；intervention 仍未消费，
      // 见 staff-config.ts 的登记。
      injection: { maxEntries: 5, maxTokens: 1200 },
      // S1.5：态势卡开关。false 时参谋与 S1 之前逐字一致（不注入项目摘要）
      situation: { enabled: true },
      intervention: { enabled: true },
    },
    null,
    2,
  )}\n`;
}

/**
 * 补建目录骨架与模板文件；已存在的文件一律不覆盖。
 *
 * 返回 `created` 表示「这次真的建了东西」，供测试与日志判断是否首次运行。
 */
export async function ensureStaffArchive(): Promise<{ created: boolean }> {
  const paths = await archivePaths();
  let created = false;

  // 四个子目录互不依赖：并行建，别串行 await 四次（perf-no-serial-await）
  const missing = await Promise.all(
    SUBDIRS.map(async (dir) => ((await pathExists(join(paths.root, dir))) ? null : dir)),
  );
  await Promise.all(
    missing.filter((dir): dir is (typeof SUBDIRS)[number] => dir !== null).map((dir) =>
      mkdir(join(paths.root, dir), { recursive: true }),
    ),
  );
  if (missing.some((dir) => dir !== null)) created = true;

  if (!(await pathExists(paths.index))) {
    await mkdir(paths.root, { recursive: true });
    await writeFile(paths.index, INDEX_TEMPLATE, 'utf8');
    created = true;
  }

  const configPath = join(paths.root, 'config.json');
  if (!(await pathExists(configPath))) {
    await mkdir(paths.root, { recursive: true });
    await writeFile(configPath, configTemplate(), 'utf8');
    created = true;
  }

  return { created };
}

/**
 * 把旧位置（开发期 userData）的档案搬到当前位置，**只搬一次**。
 *
 * ## 为什么必须自己算「当前位置」，不能直接用 `archivePaths().root`
 *
 * `archivePaths().root` 走 `chiefOfStaffDir()`，而后者在「旧位置有档案」时
 * **返回旧路径**（那是给尚未迁移的机器兜底用的兼容分支）。照搬它会让
 * `current === legacy`，迁移永远被自己跳过——档案于是永远留在旧位置，
 * 打包版看起来也没有档案。24 号稿 R5 的作用正是把这条兼容变成一次性动作，
 * 所以这里必须按「当前位置」的字面定义去算：`userData/chief-of-staff`。
 *
 * ## 判据
 *
 * 当前位置已有 `index.md` 就什么都不做。两者同时存在时以当前位置为准——
 * 用户已经在打包版里积累过判断了，拿开发期的旧档案覆盖它是数据丢失。
 *
 * 单测环境里 `appData` 与 `userData` 可能指向同一处，此时直接跳过：
 * 自我复制没有意义，还会把目录复制进自己。
 */
export async function migrateStaffArchiveOnce(): Promise<{ migrated: boolean }> {
  const current = join(app.getPath('userData'), 'chief-of-staff');
  const legacy = join(app.getPath('appData'), '@zh', 'desktop', 'chief-of-staff');

  if (legacy === current) return { migrated: false };
  if (await pathExists(join(current, 'index.md'))) return { migrated: false };
  if (!(await pathExists(join(legacy, 'index.md')))) return { migrated: false };
  // 旧位置存在但没有可迁移的正文（只有日志）：跳过，别把空目录搬过来
  if (!(await hasMigratableContent(legacy))) return { migrated: false };

  try {
    await mkdir(current, { recursive: true });
    await cp(legacy, current, {
      recursive: true,
      filter: (src) => {
        const name = src.split('/').pop() ?? '';
        if (MIGRATE_EXCLUDES.has(name)) return false;
        return !name.endsWith('.log');
      },
    });
    return { migrated: true };
  } catch {
    // 迁移失败不阻断启动：宁可继续用旧路径（`chiefOfStaffDir` 的兼容分支还在），
    // 也不要让一次复制异常把应用挡在启动之外
    return { migrated: false };
  }
}

/** 该名字是否属于「不该参与迁移判定」的条目 */
function isMigratableName(name: string): boolean {
  return !name.endsWith('.log') && !MIGRATE_EXCLUDES.has(name);
}

/** 单个条目是否是可迁移的正文（文件或目录都算） */
async function isMigratableEntry(dir: string, name: string): Promise<boolean> {
  try {
    const info = await stat(join(dir, name));
    return info.isFile() || info.isDirectory();
  } catch {
    // 单条读不到不影响判断其他条目
    return false;
  }
}

/**
 * 旧位置是否有值得迁移的文件（至少一个非日志条目）。
 *
 * 看第一层条目就够：有 index.md / profile/ / config.json 任一即算有档案。
 * 递归统计会让启动路径变慢，而这几个正是「有档案」的判据。
 */
async function hasMigratableContent(dir: string): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return false;
  }
  // 并行探测：条目之间互不依赖，串行 await 在含 archive/ 的档案上会拖慢启动
  const flags = await Promise.all(
    names.filter(isMigratableName).map((name) => isMigratableEntry(dir, name)),
  );
  return flags.some(Boolean);
}

/** 骨架模板导出给测试比对（不 export 变量本身，避免被当成可改的文案） */
export function staffArchiveTemplates(): { index: string; config: string } {
  return { index: INDEX_TEMPLATE, config: configTemplate() };
}
