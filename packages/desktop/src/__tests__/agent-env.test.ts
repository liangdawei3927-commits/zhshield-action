/**
 * `~/.zhshield/agent-env.sh` 的解析与注入（2026-12-05）。
 *
 * ## 锁的是什么
 *
 * 打包版从 Finder / Dock 启动不经过 shell，这个文件里的凭据必须由主进程
 * 自己读进 `process.env`。两条硬约束：
 *
 * 1. **只读不执行**：手写 shell 文件里可能有 `${X:-默认值}`、命令替换、
 *    `if` 分支 —— 解析器必须跳过，绝不能 eval。
 * 2. **只填空缺**：终端里显式设置的值优先，文件不能反过来覆盖它。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAgentEnv, parseAgentEnv, unquoteEnvValue } from '../../electron/agent-env';

const TMP_ROOTS: string[] = [];

afterEach(async () => {
  for (const dir of TMP_ROOTS.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function writeTempEnv(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'zh-agent-env-'));
  TMP_ROOTS.push(dir);
  const file = join(dir, 'agent-env.sh');
  await writeFile(file, content, 'utf8');
  return file;
}

describe('unquoteEnvValue：只接受能安全注入的字面量', () => {
  it('单引号原样保留（shell 里本来就是字面量）', () => {
    expect(unquoteEnvValue("'http://127.0.0.1:9182/v1'")).toBe('http://127.0.0.1:9182/v1');
  });

  it('双引号与无引号的普通值去壳', () => {
    expect(unquoteEnvValue('"sk-local-placeholder"')).toBe('sk-local-placeholder');
    expect(unquoteEnvValue('sk-local-placeholder')).toBe('sk-local-placeholder');
  });

  it('双引号里的 $ / 反引号需要 shell 展开，跳过而不是注入半个值', () => {
    expect(unquoteEnvValue('"${ZHIPU_KEY:-fallback}"')).toBeNull();
    expect(unquoteEnvValue('"`keychain-find`"')).toBeNull();
    expect(unquoteEnvValue('$HOME/secret')).toBeNull();
  });

  it('无引号且含空白 ⇒ 后面跟了命令，不是纯赋值', () => {
    expect(unquoteEnvValue('value node x.mjs')).toBeNull();
  });
});

describe('parseAgentEnv：注释、条件、命令混写一律跳过', () => {
  it('读取 export 与纯赋值', () => {
    const env = parseAgentEnv(
      ["# 注释", "export CURSOR_API_KEY='crsr_test'", 'ZHIPU_MODEL=glm-5p3-max', ''].join('\n'),
    );
    expect(env).toEqual({ CURSOR_API_KEY: 'crsr_test', ZHIPU_MODEL: 'glm-5p3-max' });
  });

  it('跳过无法安全求值的行', () => {
    const env = parseAgentEnv(
      [
        'export A="${B:-x}"',
        'if [ -f /x ]; then A=1; fi',
        'export B=$(security find-generic-password)',
        'export C=',
      ].join('\n'),
    );
    expect(env).toEqual({});
  });
});

describe('loadAgentEnv：只填 GUI 启动缺失的那部分', () => {
  it('已有环境变量优先，文件不覆盖', async () => {
    process.env.ZH_TEST_AGENT_ENV_KEY = 'from-shell';
    const file = await writeTempEnv("export ZH_TEST_AGENT_ENV_KEY='from-file'");
    const result = await loadAgentEnv(file);
    expect(result.applied).toEqual([]);
    expect(process.env.ZH_TEST_AGENT_ENV_KEY).toBe('from-shell');
    delete process.env.ZH_TEST_AGENT_ENV_KEY;
  });

  it('缺失时注入，并回报变量名（不回报值）', async () => {
    delete process.env.ZH_TEST_AGENT_ENV_KEY;
    const file = await writeTempEnv("export ZH_TEST_AGENT_ENV_KEY='from-file'");
    const result = await loadAgentEnv(file);
    expect(result.applied).toEqual(['ZH_TEST_AGENT_ENV_KEY']);
    expect(result.path).toBe(file);
    expect(process.env.ZH_TEST_AGENT_ENV_KEY).toBe('from-file');
    delete process.env.ZH_TEST_AGENT_ENV_KEY;
  });

  it('文件不存在是正常情形：返回空结果，不抛错', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zh-agent-env-'));
    TMP_ROOTS.push(dir);
    const result = await loadAgentEnv(join(dir, 'missing.sh'));
    expect(result.applied).toEqual([]);
  });
});
