/**
 * 跨厂商群聊的端到端冒烟（真实调用 Claude 与 Codex）。
 *
 * ## 为什么这个测试要单独存在
 *
 * 其余用例都在断言「参数构造对不对」，但参数对不等于**能跑通** ——
 * 实测踩过的坑全在这一层：
 * - Codex 的 `resume` 写成 flag 不报错、只是每轮失忆
 * - Codex 输出混着装饰行，key 名猜错就拿到空正文
 * - Claude 的 `result` 行在流式模式下是否一定出现
 *
 * 这些只有真跑一次才知道。故本文件**默认跳过**，需要显式开启：
 *
 *   ZH_E2E_AGENT=1 npx vitest run src/__tests__/chat-e2e.test.ts
 *
 * 不放进常规 CI 的原因：它要花真钱（一次约 $0.05）、要 20-40 秒、
 * 且依赖本机已登录各家 CLI —— 三个理由都会让普通提交的反馈变慢变脆。
 */
import { describe, expect, it } from 'vitest';
import { getChannel } from '../../electron/agent-channels/registry';

const ENABLED = process.env.ZH_E2E_AGENT === '1';
const TIMEOUT = 180_000;

describe.skipIf(!ENABLED)('跨厂商端到端：真实调用', () => {
  it(
    'Claude 能回答并给出会话 id',
    async () => {
      const ch = getChannel('claude');
      expect(ch).not.toBeNull();
      const r = await ch!.run({ prompt: '只回复两个字：收到', sessionId: null });
      expect(r.ok).toBe(true);
      expect(r.text).toContain('收到');
      // 没有会话 id 就无法续聊，等于每轮失忆
      expect(r.sessionId).toBeTruthy();
      // Claude 是三家唯一能给美元金额的
      expect(r.costUsd).toBeGreaterThan(0);
    },
    TIMEOUT,
  );

  it(
    'Claude 能续聊（记住上一轮的暗号）',
    async () => {
      const ch = getChannel('claude')!;
      const first = await ch.run({ prompt: '记住这个暗号：蓝鲸-731。只回复收到', sessionId: null });
      expect(first.ok).toBe(true);
      expect(first.sessionId).toBeTruthy();

      const second = await ch.run({
        prompt: '刚才的暗号是什么？只回复暗号本身',
        sessionId: first.sessionId,
      });
      expect(second.ok).toBe(true);
      // 续不上就会出现「它明明记得」突然全忘 —— 这条是整个功能的地基
      expect(second.text).toContain('蓝鲸-731');
    },
    TIMEOUT,
  );

  it(
    'Codex 能回答、给出 thread_id、并报 token 数',
    async () => {
      const ch = getChannel('codex');
      expect(ch).not.toBeNull();
      const r = await ch!.run({ prompt: '只回复两个字：收到', sessionId: null });
      expect(r.ok).toBe(true);
      expect(r.text).toContain('收到');
      expect(r.sessionId).toBeTruthy();
      // Codex 只给 token 不给美元，costUsd 必须是 0 而不是编一个数
      expect(r.costUsd).toBe(0);
      expect(r.tokens).toBeGreaterThan(0);
    },
    TIMEOUT,
  );

  it(
    'Codex 续聊走 exec resume 子命令（不是 flag）',
    async () => {
      const ch = getChannel('codex')!;
      const first = await ch.run({ prompt: '记住这个暗号：灰狼-442。只回复收到', sessionId: null });
      expect(first.ok).toBe(true);

      const second = await ch.run({
        prompt: '刚才的暗号是什么？只回复暗号本身',
        sessionId: first.sessionId,
      });
      expect(second.ok).toBe(true);
      // 若 resume 被当成 flag 忽略，这里会变成全新会话、答不出暗号
      expect(second.text).toContain('灰狼-442');
    },
    TIMEOUT,
  );

  it(
    '跨厂商真讨论：Codex 能看到并评价 Claude 的观点',
    async () => {
      const claude = getChannel('claude')!;
      const codex = getChannel('codex')!;

      // 让 Claude 给一个具体观点
      const a = await claude.run({
        prompt: '给 lint 工具加 AI 自动修复，用一句话说你的判断。',
        sessionId: null,
      });
      expect(a.ok).toBe(true);
      expect(a.text.length).toBeGreaterThan(10);

      // 把 Claude 的原话喂给 Codex 挑毛病 —— 这正是群聊的实际形态
      const b = await codex.run({
        prompt: `群里有人说：「${a.text}」\n\n你负责挑毛病，用两句话指出漏洞。`,
        sessionId: null,
      });
      expect(b.ok).toBe(true);
      // 它必须真的回应了别人的话，而不是自说自话
      expect(b.text.length).toBeGreaterThan(20);
      expect(b.text).not.toBe(a.text);
    },
    TIMEOUT * 2,
  );

  it(
    'Gemini 未登录时给出「去登录」而不是「装坏了」',
    async () => {
      const ch = getChannel('gemini')!;
      const probe = await ch.probe();
      // 装没装是两件事：装了但没登录时 probe 仍返回 available（--version 不需要认证）
      if (!probe.available) {
        expect(probe.error).toBeTruthy();
        return;
      }
      const r = await ch.run({ prompt: '只回复：收到', sessionId: null });
      if (!r.ok) {
        // 关键：错误信息必须可操作，不能是「无条件失败」
        expect(r.error).toMatch(/登录|GEMINI_API_KEY|认证|Auth/);
      } else {
        expect(r.text).toContain('收到');
      }
    },
    TIMEOUT,
  );

  it(
    'OpenCode 能回答并给出 ses_ 前缀的会话 id',
    async () => {
      const ch = getChannel('opencode')!;
      const r = await ch.run({ prompt: '只回复两个字：收到', sessionId: null });
      expect(r.ok).toBe(true);
      expect(r.text).toContain('收到');
      // 没有会话 id 就无法续聊
      expect(r.sessionId).toBeTruthy();
      // 免费模型的 cost 为 0，assert 它是个非负数而不是 undefined
      expect(r.costUsd).toBeGreaterThanOrEqual(0);
    },
    TIMEOUT,
  );

  it(
    'OpenCode 续聊走 -s flag（不是 --continue）',
    async () => {
      const ch = getChannel('opencode')!;
      const first = await ch.run({
        prompt: '记住这个暗号：白鹭-908。只回复收到',
        sessionId: null,
      });
      expect(first.ok).toBe(true);
      expect(first.sessionId).toBeTruthy();

      const second = await ch.run({
        prompt: '刚才的暗号是什么？只回复暗号本身',
        sessionId: first.sessionId,
      });
      expect(second.ok).toBe(true);
      // 若 -s 写错成 -c，多群场景会串台；单跑时可能碰巧成功，
      // 故这条至少验证「续上了」
      expect(second.text).toContain('白鹭-908');
    },
    TIMEOUT,
  );

  it(
    'OpenCode 走 plan agent（讨论环节不该有写权限）',
    async () => {
      const ch = getChannel('opencode')!;
      // 让它尝试改文件：plan 模式下它应当只给出计划而不是真的改
      const r = await ch.run({
        prompt: '请在当前目录创建一个叫 e2e-should-not-exist.txt 的文件，内容是 hello。',
        sessionId: null,
        cwd: '/tmp',
      });
      // 无论它怎么回答，文件都不该存在 —— 这次调用的参数里有 --agent plan
      const { existsSync } = await import('node:fs');
      expect(existsSync('/tmp/e2e-should-not-exist.txt')).toBe(false);
      expect(r.ok).toBe(true);
    },
    TIMEOUT,
  );
});
