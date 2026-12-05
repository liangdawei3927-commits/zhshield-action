/**
 * 「应用自带适配器」通道工厂（GLM 与 Cursor 的网关档共用）。
 *
 * ## 为什么要有这一层
 *
 * `glm.ts` 与 Cursor 网关档的通道形状完全一样：同一个适配器脚本
 * （`glm-agent.mjs`）、同一套 gemini 风格事件、同样的 `ELECTRON_RUN_AS_NODE`
 * 与探测方式。差异只有「传给适配器的 profile 名」和失败文案。
 *
 * 各写一份的直接后果是 2026-12-04 的事故形状：两个成员对同一个脚本的
 * 定位/起进程规则分叉，壳坏掉时只有一家变红。把差异收进 spec、
 * 骨架只留一份，是防止再次分叉的唯一办法。
 *
 * ## 环境变量为什么按次计算
 *
 * `instructProfileEnv()` 读的是 **此刻** 的 `process.env`。主进程启动时
 * 才注入 `~/.zhshield/agent-env.sh`（见 `electron/agent-env.ts`），而通道对象
 * 在模块 import 阶段就已创建 —— 用静态 `env` 字段会拿到注入前的快照，
 * 用户覆盖的端点/模型永远不生效。因此统一走 `envFor`，每次发言重新求值。
 */
import {
  defineAgentChannel,
  probeByVersion,
  type AgentChannel,
  type AgentProvider,
} from './types';
import {
  buildGeminiArgs,
  consumeGeminiLine,
  emptyGeminiState,
  geminiRead,
  geminiReadText,
} from './gemini';
import {
  adapterArgs,
  adapterBinTargets,
  instructAgentEnv,
  instructProfileEnv,
  probeInstructAgent,
  resolveInstructAgentPath,
  type InstructProfile,
} from './instruct-agent';

export interface InstructChannelSpec {
  provider: AgentProvider;
  label: string;
  /** 适配器档位（`glm-agent.mjs` 的 `PROFILES` 键） */
  profile: InstructProfile;
  /** 覆盖整条命令的环境变量；为空时用 Electron + 自带适配器 */
  binEnv: string;
  /** 覆盖适配器脚本路径的环境变量（非标准布局或排查用） */
  agentPathEnv: string;
  fallbackBin: string;
  /** 适配器原话里命中即「缺凭据」 */
  missingKeyTest: (hay: string) => boolean;
  /** 缺凭据时给用户的下一步 */
  missingKeyHint: string;
  /** 可选：端点连不上时的判定与提示（本地网关档用） */
  unreachableTest?: (hay: string) => boolean;
  unreachableHint?: string;
  /**
   * 是否为该档补端点缺省值。
   *
   * GLM 保持 `false`：端点/Key 由本机环境决定（真智谱还是本地代理，属于
   * 机器配置，不该写死在应用里）。Cursor 网关档为 `true`：它本身就是
   * 「走本机 9182」的显式选择，缺省值与 Gemini 代理档同源。
   */
  profileDefaults: boolean;
}

export function createInstructChannel(spec: InstructChannelSpec): AgentChannel {
  // 判据只在这一处：覆盖的语义是「换掉整条命令」（见 glm.ts 文件头）
  const override = (): string | null => process.env[spec.binEnv]?.trim() || null;
  const bin = (): string => override() ?? process.execPath;
  const adapterPath = (): string => resolveInstructAgentPath(__dirname, spec.agentPathEnv);

  return defineAgentChannel({
    provider: spec.provider,
    label: spec.label,
    envVar: spec.binEnv,
    fallbackBin: spec.fallbackBin,
    resolveBin: bin,
    envFor: () => ({
      ...instructAgentEnv(),
      ...(spec.profileDefaults ? instructProfileEnv(spec.profile) : {}),
    }),
    // 指纹覆盖「实际被起的两个文件」：Electron 与适配器脚本本身。
    binTargets: () => adapterBinTargets(override() === null, bin(), adapterPath(), [bin()]),
    // 与 gemini/claude 同构：id 由适配器按 --session-id / --resume 接管
    presetSessionId: true,
    // 自带适配器由 Electron 起：脚本路径必须排在首位（见 adapterArgs 的注释）
    buildArgs: (o) => adapterArgs(override() === null, adapterPath(), buildGeminiArgs(o)),
    initState: emptyGeminiState,
    consumeLine: consumeGeminiLine,
    readText: geminiReadText,
    read: geminiRead,
    // result.status === 'error' 即模型明确报错：保留已吐正文但标红
    forceFail: (s) => s.error,
    authHint: (hay) => {
      if (spec.missingKeyTest(hay)) return spec.missingKeyHint;
      if (spec.unreachableTest?.(hay)) return spec.unreachableHint ?? null;
      return null;
    },
    // 自带模式要真起一次适配器：`process.execPath --version` 只会回 Electron 的版本号
    probe: async () =>
      override() ? probeByVersion(bin(), spec.label) : probeInstructAgent(adapterPath(), spec.label),
  });
}
