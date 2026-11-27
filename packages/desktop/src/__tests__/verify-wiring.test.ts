/**
 * 「多Agent核实」的接线守卫（verify-wiring.test.ts）
 *
 * ## 为什么用读源码而不是渲染
 *
 * 这条链路的关键约束是**时序**与**接线**：种子取走一次、建群只发一次、
 * 提示词只发一次、以及「带核实任务进来时不许再建默认群」。它们全在 effect 里，
 * 而本仓库没有 DOM 测试环境（无 jsdom / testing-library），`react-dom/server`
 * 又不执行 effect —— 假装测了反而给出虚假的安全感。
 *
 * 于是改测两件能确定查出问题的事实：
 * 1. 这些一次性标记**确实存在且是 ref**（改成 state 会让同一帧内重复触发）；
 * 2. 十个结果页**都**摆了核实入口（漏一页在界面上完全看不出来，只能靠静态检查）。
 *
 * 与 `project-row-actions.test.tsx` 里「读源码钉接线」是同一手法。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel: string): string {
  return readFileSync(resolve(SRC, rel), 'utf-8');
}

describe('核实落地：一次性标记必须是 ref', () => {
  const launch = read('agent-verify/use-verify-launch.ts');

  it('取过的种子不会再次消费（取种子只发生一次）', () => {
    expect(launch).toContain('consumedRef');
    expect(launch).toContain('if (consumedRef.current || !seedApi) return');
  });

  it('建群只发一次请求（loading 反复翻转不会连建两个群）', () => {
    expect(launch).toContain('attemptedRef');
    expect(launch).toContain('if (!request || attemptedRef.current || loading) return');
  });

  it('提示词只发一次（否则同一批问题会发给 Agent 三遍）', () => {
    expect(launch).toContain('sentRef');
    expect(launch).toContain('if (!request || sentRef.current || !group) return');
  });

  it('「这次是来核实的」用 ref 传给首次建群逻辑（state 在同一帧内还看不到）', () => {
    expect(launch).toContain('pendingRef');
    expect(launch).toMatch(/readonly pending: React\.MutableRefObject<boolean>/);
  });

  it('只往刚建的那个群发：用户切走后不许乱塞清单', () => {
    expect(launch).toContain('chat.activeGroupId !== group');
  });
});

describe('核实落地：首次建群要给核实任务让路', () => {
  const hooks = read('agent-chat/chat-page-hooks.ts');

  it('带着核实任务进来时不建「默认群聊」（否则一次点击冒出两个群）', () => {
    expect(hooks).toContain('verifyPending');
    expect(hooks).toContain('bootedRef.current || verifyPending.current');
  });
});

describe('入口接线：十个结果页都要有核实入口', () => {
  const pages: { file: string; label: string }[] = [
    { file: 'pages/refactor-panel.tsx', label: '重构' },
    { file: 'pages/performance-parts.tsx', label: '性能' },
    { file: 'pages/security-parts.tsx', label: '安全' },
    { file: 'pages/secrets-parts.tsx', label: '密钥' },
    { file: 'pages/tech-debt-parts.tsx', label: '技术债' },
    { file: 'pages/dependency-cards.tsx', label: '依赖' },
    { file: 'pages/sentinel-event-parts.tsx', label: '哨兵' },
    { file: 'pages/inspect-parts.tsx', label: '巡检' },
    { file: 'pages/guard-table-parts.tsx', label: '门禁' },
    { file: 'pages/GarbagePage.tsx', label: '垃圾清理' },
  ];

  for (const { file, label } of pages) {
    it(`${label} 页有「多Agent核实」入口`, () => {
      const code = read(file);
      // 整组核实走 VerifyActionsRow（它内部带核实按钮），单条走 VerifySingleIssueButton
      expect(
        code.includes('VerifyActionsRow') || code.includes('VerifySingleIssueButton'),
        `${file} 没有任何核实入口`,
      ).toBe(true);
    });
  }

  it('老的「讨论」按钮已全部下线（它的语义是「要不要改」，而用户要先判真伪）', () => {
    for (const { file } of pages) {
      const code = read(file);
      expect(code, `${file} 仍留着 DiscussButton`).not.toContain('DiscussButton');
      expect(code, `${file} 仍留着 DiscussAllButton`).not.toContain('DiscussAllButton');
    }
  });
});

describe('入口接线：圆桌相关模块彻底删除', () => {
  it('App 不再挂 RoundtableSeedProvider / 路由表里没有 roundtable', () => {
    const app = read('App.tsx');
    expect(app).not.toContain('RoundtableSeedProvider');
    expect(app).not.toContain('RoundtablePage');
  });

  it('Page 联合类型里没有 roundtable', () => {
    const types = read('app-logic-types.ts');
    expect(types).not.toContain("'roundtable'");
  });

  it('preload 不再暴露 roundtable 桥（主进程也没有对应 handler）', () => {
    // SRC 是 src/，electron/ 与它同级
    const root = resolve(SRC, '..');
    const preload = readFileSync(resolve(root, 'electron/preload.ts'), 'utf-8');
    expect(preload).not.toContain('roundtable:');
    const main = readFileSync(resolve(root, 'electron/main.ts'), 'utf-8');
    expect(main).not.toContain('registerRoundtableIpc');
  });
});
