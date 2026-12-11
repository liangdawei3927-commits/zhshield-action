/**
 * 内置工具元数据预设（tool-meta-presets.ts）
 *
 * inspect 与 security 各有一个 semgrep 适配器，两者的 id / name / priority /
 * installMode / cliCommand / homepage / license 曾经逐字段复制，只有 category
 * 与 description 属于各自域。收拢共用部分，避免两处元数据漂移。
 */
import type { ToolMeta } from './types';

/** semgrep 适配器共用元数据；调用方补 category 与 description */
export const SEMGREP_TOOL_META_BASE: Pick<
  ToolMeta,
  'id' | 'name' | 'priority' | 'installMode' | 'cliCommand' | 'homepage' | 'license'
> = {
  id: 'semgrep',
  name: 'Semgrep',
  priority: 'P0',
  installMode: 'builtin',
  cliCommand: 'semgrep',
  homepage: 'https://semgrep.dev',
  license: 'LGPL-2.1',
};
