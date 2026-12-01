import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { ContentInterpreter } from '../runner';
import { SopRegistry } from '../sop/_meta/sop-registry';
import { SopLoader } from '../sop/_meta/sop-loader';
import type { SopRule } from '../sop/_meta/sop-types';

/**
 * cli 发布产物（cli/dist/sop）的「可加载 + 可解释」守卫（2026-10-25 建立）
 *
 * 为什么需要这条：`pnpm --filter zhshield-cli verify:sop` 只做**字节比对**
 * （dist/sop 与 kernel/src/sop 逐文件 hash），它能证明"两份拷贝一样"，
 * 却完全看不见"内核加载器能不能把这份拷贝读成规则"。技能文档原话：
 * hash 一致但加载 0 条是可能的。而 CLI 启动时 `resolveBundledSopDir()` 指的
 * 正是这个 dist 目录 —— 一旦它加载为 0，引擎进入盲检、所有检查默认通过。
 *
 * 实测口径（2026-10-29，内核 dist + 本文件的两份资产；本轮把 sentinel/evolve 域
 * 5 条无执行路径的引擎内部能力规则由 active 降为 draft）：
 *   dist(cli 发布产物) 加载 43 / 活跃 24 / unresolved 0
 *   src (内核源码)     加载 43 / 活跃 24 / unresolved 0
 *
 * 故本文件锁三件事，且**不写死条数**（避免数字过期）：
 *   ① dist 能被同一个内核加载器读出非 0 条规则；
 *   ② dist 与源码的规则 id 集合、活跃条数逐项一致（缺文件/域目录漏拷必红）；
 *   ③ dist 里每条 active 规则都解释为可执行指令，不落 unresolved 兜底。
 * 另配三段自证，证明上述判据**真的会红**（不是恒绿的门禁）。
 *
 * 2026-12-01 补 `kernel/dist` 一侧：原用例只比 `cli/dist`，而打包运行时
 * `resolveDefaultSopRulesDir()`（pipeline/src/sop-rules-dir.ts）指向的是
 * **kernel/dist**。当时 kernel/dist 里留着 2026-10-31 已删除的
 * `garbage.scan.cleanup.duplicate-code`（copy-sop-rules.cjs 只增不减），
 * 于是源码 48 条 / 打包 49 条，本该停止上报的规则在发布包里继续上报，
 * 而本文件全绿 —— 因为比的是不漂的那一侧。
 */
const CLI_DIST_SOP_DIR = path.resolve(__dirname, '../../../cli/dist/sop/presets/sop-templates');
const KERNEL_DIST_SOP_DIR = path.resolve(__dirname, '../../dist/sop/presets/sop-templates');
const SRC_SOP_DIR = path.resolve(__dirname, '../sop/presets/sop-templates');

/** 两侧产物目录 + 标签；`kernel/dist` 是打包运行时的实际来源 */
const ARTIFACT_DIRS = [
  { label: 'cli/dist', dir: CLI_DIST_SOP_DIR },
  { label: 'kernel/dist', dir: KERNEL_DIST_SOP_DIR },
] as const;

/** 用与产品完全相同的加载器读一个规则目录 */
async function loadDir(dir: string): Promise<{
  loaded: number;
  all: SopRule[];
  active: SopRule[];
}> {
  const registry = new SopRegistry();
  const loader = new SopLoader(registry, { rulesDir: dir });
  const loaded = await loader.loadFromFileSystem();
  return { loaded, all: registry.getAll(), active: registry.getActive() };
}

/** 只有 metadata、没有任何执行指令的坏规则：解释器无从解释，必落 unresolved */
const ORPHAN_RULE = `apiVersion: sop/v1
kind: InspectRule
metadata:
  id: "inspect.scan.test.orphan"
  name: "坏样本（无 check 段）"
  version: "0.0.0"
  status: "active"
  source: "internal"
governance:
  domain: "inspect"
  action: "scan"
`;

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function tryRemove(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 沙箱可能拦 unlink；临时目录残留不影响判定，不让清理失败伪装成用例失败
  }
}

describe.each(ARTIFACT_DIRS)('$label sop 目录 — 可加载守卫', ({ label, dir }) => {
  it(`发布产物能被内核加载器读出规则（"hash 一致但加载 0 条"是本用例要拦的）`, async () => {
    expect(
      fs.existsSync(dir),
      `缺少产物目录 ${dir}（${label}）。缺该目录即对应运行形态的规则链路断裂，不可跳过`,
    ).toBe(true);

    const { loaded, all, active } = await loadDir(dir);

    // 绿的时候也要看得见查了多少条，否则"读空"与"真加载"在输出上无从分辨
    console.log(
      `[sop-dist-artifact] ${label} 加载 ${loaded} 条 / 全部 ${all.length} 条 / 活跃 ${active.length} 条`,
    );

    expect(loaded).toBeGreaterThan(0);
    expect(active.length).toBeGreaterThan(0);
  });

  it('dist 与内核源码的规则 id 集合、活跃条数逐项一致', async () => {
    const dist = await loadDir(dir);
    const src = await loadDir(SRC_SOP_DIR);

    // 两侧同时读空时 id 集合会"相等"——先排除这个假绿
    expect(src.loaded, '内核源码 presets 应能加载出规则（否则比较本身失效）').toBeGreaterThan(0);

    const idsOf = (rules: SopRule[]): string[] => rules.map((r) => r.id).sort();
    // 差集点名而不是只报数组不相等：多出来的通常是"源已删、dist 没清"，缺的是"没重建"
    expect(idsOf(dist.all)).toEqual(idsOf(src.all));
    expect(dist.active.length).toBe(src.active.length);
  });

  it('dist 中每条 active 规则都解释为可执行指令（不落 unresolved 兜底）', async () => {
    const { active } = await loadDir(dir);
    expect(active.length).toBeGreaterThan(0);

    const interpreter = new ContentInterpreter();
    const unresolved = active
      .map((rule) => ({ id: rule.id, instr: interpreter.interpret(rule) }))
      .filter(({ instr }) => instr.type === 'unresolved')
      .map(({ id, instr }) => (instr.type === 'unresolved' ? `${id} → ${instr.reason}` : id));

    expect(unresolved).toEqual([]);
  });
});

describe('产物 sop 目录 — 判据自证（证明上面的断言会红）', () => {
  it('空目录 → 加载 0 条，故"加载非 0"的断言必红', async () => {
    const empty = makeTmpDir('zhshield-sop-empty-proof-');
    try {
      const { loaded, active } = await loadDir(empty);
      expect(loaded).toBe(0);
      expect(active.length).toBe(0);
    } finally {
      tryRemove(empty);
    }
  });

  it('缺执行指令的规则 → 必落 unresolved，故"不落兜底"的断言必红', async () => {
    const root = makeTmpDir('zhshield-sop-orphan-proof-');
    const ruleDir = path.join(root, 'inspect', 'scan');
    try {
      fs.mkdirSync(ruleDir, { recursive: true });
      fs.writeFileSync(path.join(ruleDir, 'orphan.yml'), ORPHAN_RULE, 'utf8');

      const { loaded, active } = await loadDir(root);
      expect(loaded).toBe(1);
      expect(active.length).toBe(1);
      expect(new ContentInterpreter().interpret(active[0]).type).toBe('unresolved');

      // 同时证明"id 集合一致"那条对差异敏感：坏样本目录 ≠ 空目录
      const empty = makeTmpDir('zhshield-sop-empty-cmp-');
      try {
        const emptyLoaded = await loadDir(empty);
        expect(loaded === emptyLoaded.all.length).toBe(false);
      } finally {
        tryRemove(empty);
      }
    } finally {
      tryRemove(root);
    }
  });

  it('源已删但 dist 残留一条 → "id 集合一致"必红（kernel/dist 那次漂移的复现）', async () => {
    const src = makeTmpDir('zhshield-sop-stale-src-');
    const dist = makeTmpDir('zhshield-sop-stale-dist-');
    const validRule = (id: string): string => `apiVersion: sop/v1
kind: GarbageRule
metadata:
  id: "${id}"
  name: "样本"
  version: "0.0.0"
  status: "active"
  source: "internal"
governance:
  domain: "garbage"
  action: "scan"
check:
  tool: "ts-prune"
  severity: "low"
`;
    try {
      for (const [root, names] of [
        [src, ['dead-code']],
        [dist, ['dead-code', 'duplicate-code']],
      ] as const) {
        const dir = path.join(root, 'garbage', 'scan');
        fs.mkdirSync(dir, { recursive: true });
        for (const name of names) {
          fs.writeFileSync(
            path.join(dir, `${name}.yml`),
            validRule(`garbage.scan.cleanup.${name}`),
            'utf8',
          );
        }
      }

      const srcResult = await loadDir(src);
      const distResult = await loadDir(dist);

      const idsOf = (rules: SopRule[]): string[] => rules.map((r) => r.id).sort();
      // 残留项只在 dist 一侧：这正是 copy-sop-rules.cjs 只增不减时留下的形状
      expect(idsOf(distResult.all)).not.toEqual(idsOf(srcResult.all));
      expect(idsOf(distResult.all).filter((id) => !idsOf(srcResult.all).includes(id))).toEqual([
        'garbage.scan.cleanup.duplicate-code',
      ]);
    } finally {
      tryRemove(src);
      tryRemove(dist);
    }
  });
});
