import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 门禁入口「同源装配」结构性守卫（T13 口径统一）
 *
 * 背景：`runGuardJob`（门禁页）曾自建 GuardEngine 并自注册 6 个适配器，但**没有**
 * `useSopEngine` 连线 —— `GuardEngine.run()` 于是落到 runTraditional 分支读
 * `guard/config/checks.json`（4 项），而体检流水线的门禁阶段走 SOP 规则集。
 * 同一个「门禁」两套规则集，条目数与结论都不一致，而代码里看不出问题
 * （两边都"正常"，只是规则源不同）。
 *
 * 这类分叉无法靠单元测试发现（要跑起整个 Electron 才能观察），所以在这里用
 * 结构断言把它钉死：任务入口**不得**自建引擎，必须经装配工厂拿 runner。
 * 巡检单引擎通道（runInspect）同理不得复活 —— 它曾是与 SOP 并行的第二套规则集。
 */
const ELECTRON_DIR = path.resolve(__dirname, '../../electron');

function read(rel: string): string {
  return fs.readFileSync(path.join(ELECTRON_DIR, rel), 'utf-8');
}

describe('门禁 / 巡检入口 — 装配同源', () => {
  it('pipeline-jobs 不自建引擎（必须经 createLoadedRunner）', () => {
    const src = read('pipeline-jobs.ts');
    expect(src).toContain('createLoadedRunner');
    expect(src, '任务入口出现 new GuardEngine( → 规则集又将与流水线分叉').not.toContain(
      'new GuardEngine(',
    );
    expect(src, '任务入口出现 new InspectEngine( → 规则集又将与流水线分叉').not.toContain(
      'new InspectEngine(',
    );
    expect(src, '任务入口不得自注册适配器（装配归 PipelineRunner）').not.toContain(
      'registerAdapter(',
    );
  });

  it('巡检单引擎通道不得复活（渲染层无调用方，会制造第三份规则集）', () => {
    // 断言「接线形态」而非裸名字：文档注释里提到历史实现是允许的，
    // 真正要拦的是定义与分派重新出现。
    expect(read('pipeline-jobs.ts'), '巡检任务定义不得复活').not.toMatch(
      /export async function runInspectJob\b/,
    );
    expect(read('pipeline-worker.ts'), 'worker 不应再分派 runInspect').not.toMatch(
      /case 'runInspect':/,
    );
    expect(read('pipeline-protocol.ts'), '协议不应再有 runInspect 消息').not.toMatch(
      /type: 'runInspect'/,
    );
    expect(read('task-manager.ts'), '不应再有巡检 worker 分派器').not.toContain(
      'runInspectInWorker',
    );
    expect(read('task-manager.ts'), "TaskKind 不应再含 'inspect'").not.toMatch(/\|\s*'inspect'/);
  });

  it('流水线与门禁页共用同一个装配工厂与规则装载顺序', () => {
    const worker = read('pipeline-worker.ts');
    const factory = read('pipeline-runner-factory.ts');
    expect(worker).toContain("from './pipeline-runner-factory'");
    // 规则装载只允许出现在工厂里：任何入口自己 loadSopRules 都会重新造出分叉
    expect(worker).not.toContain('loadSopRules(');
    expect(factory).toContain('loadSopRules()');
    expect(factory, '必须同时合并云同步规则，否则内置口径 ≠ 云端口径').toContain(
      'loadSopRulesFromCache',
    );
  });

  it('安全任务必须接通引擎事件（P1-A：emit 丢弃 = 5 分钟扫描零进度反馈）', () => {
    const src = read('pipeline-jobs.ts');
    expect(
      src,
      'runSecurityJob 不得用 noop emit 丢弃引擎事件（用户会重新失去进度反馈）',
    ).not.toContain('emit: () => undefined');
    // 进度接线形态：tool:scan-started / tool:executed 必须映射到 progress 通道
    expect(src).toContain("event.kind === 'tool:scan-started'");
    expect(src).toContain("event.kind === 'tool:executed'");
  });

  it('扫描失败不得返回空报告伪装满分（P1-B：宁可红不可假绿）', () => {
    // security：空报告 = 0 问题 = 满分 100，主进程侧已改为抛错
    expect(
      read('ipc/engines-scanners.ts'),
      'security 失败路径不得再返回 emptySecurityScanReportData',
    ).not.toContain('emptySecurityScanReportData');
    // performance / garbage：空报告字面量不得在失败 catch 里复活
    const engines = read('ipc/engines.ts');
    expect(engines, 'performance 失败不得返回 0 问题空报告').not.toContain(
      'summary: { total: 0, autoFixable: 0 }',
    );
    expect(engines, 'garbage 失败不得返回 0 垃圾空报告').not.toContain(
      'summary: { total: 0, size: 0, byType: {} }',
    );
    // 渲染层 engineApi-security：引擎通道缺失同样必须显式失败（mock 兜底也是伪装满分）
    const apiSecurity = read('../src/services/engineApi-security.ts');
    expect(apiSecurity, 'engineApi-security 不得复活空报告兜底').not.toContain(
      'emptySecurityScanReportData',
    );
    expect(apiSecurity, '引擎通道缺失必须显式 throw').toContain('throw new Error');
  });

  it('安全进度按工具状态诚实分支（error/unavailable/skipped 不得显示「完成：0 项发现」）', () => {
    const src = read('pipeline-jobs.ts');
    expect(src, '必须存在失败/跳过文案分支 toolFailed').toContain('toolFailed');
    expect(src).toContain("status === 'error'");
    expect(src).toContain("status === 'unavailable'");
    expect(src).toContain("status === 'skipped'");
  });

  it('自动流水线的交接收口必须走自动循环（不能只跑一轮就收工）', () => {
    // 2026-12-08 现场：讨论收敛后自动开了流水线，执行者交接给审查者后
    // `handleConfirmHandoff` 只跑一轮就 run-end，用户以为修复完了，
    // 实际执行者连一行代码都没改。自动档必须接力到验收通过或打转刹车。
    const src = read('ipc/chat-handoff-ipc.ts');
    expect(src, '必须识别「流水线 + 自动档」的交接').toContain(
      "c.mode === 'pipeline' && c.permission === 'auto'",
    );
    expect(src, '自动交接必须交给自动循环驱动').toContain('runAutoPipelineLoop');
    expect(src, '自动循环复用 runAutoDiscussion（预算/打转/验收三条收尾）').toContain(
      'runAutoDiscussion',
    );
  });

  it('自动转流水线的任务必须显式撤销核实轮的只读约束', () => {
    // 核实群的首条用户提示词写着「只核实，不改文件」，它会一直留在会话上下文里；
    // 只追加「自动转修复」而不说旧约束失效，执行者会继续按只读办（2026-12-08 现场）
    const src = read('ipc/chat-send-round.ts');
    expect(src).toContain('只核实，不改文件');
    expect(src).toContain('现已失效');
    // 验收范围也要写死：提交 / 推送不属于自动流水线的验收条件
    expect(src).toContain('提交、推送、安装依赖等仓库状态操作');
  });
});
