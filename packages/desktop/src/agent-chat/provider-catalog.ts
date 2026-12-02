/**
 * 厂商目录（一级侧边栏的数据源）。
 *
 * ## 为什么单独成模块
 *
 * 「一级侧边栏有哪几家」是**产品约定**，与它出现在哪个组件里无关。
 * 内联在组件里的话，测试想断言「Claude 必须在第一位」「新增一家必须配色」
 * 就得整棵加载 React；而且界面与 IPC 校验会各写一份厂商清单，
 * 必然漂移 —— 表现是「侧边栏有 OpenCode，但建群时它报不支持的厂商」。
 *
 * ## 与主进程 registry 的关系
 *
 * 主进程的 `agent-channels/registry.ts` 是**能力真源**（谁能真正跑），
 * 本文件是**展示真源**（侧边栏怎么画）。两者都是纯数据、都按同一次序排列，
 * 但不互相 import：渲染层不该依赖 electron 目录（会被打进渲染 bundle）。
 *
 * 因此新增一家厂商要改两处，这是刻意的代价 —— 主进程那份决定「能不能发言」，
 * 渲染层这份决定「画成什么样」，两者的变更动机本就不同。
 */

/** 一级侧边栏的一个厂商条目 */
export interface ProviderCatalogEntry {
  /** 与主进程 provider id 严格一致 */
  id: string;
  /** 侧边栏显示名 */
  label: string;
  /** 悬停提示：这家偏什么，帮用户决定拉谁进群 */
  duty: string;
  /**
   * 品牌色（rgb 三元组的十六进制写法，便于叠加透明度）。
   *
   * 与 `MessageStream.tsx` 的 PROVIDER_COLORS 同色系 —— 群聊里谁说的、
   * 侧边栏里选了谁，必须是同一个颜色，否则用户要重新建立对应关系。
   */
  color: string;
  /** 单字符徽标：没有图标资源时用它撑起视觉锚点 */
  glyph: string;
}

/**
 * 全部厂商，**顺序即侧边栏顺序**。
 *
 * 前三家是实测跑通过的（见《跨厂商多模型群聊-设计与实测》）；
 * 后两家排在后面不是地位问题，而是稳定性递减：
 * OpenCode 的会话续聊实测可用但计费恒为 0，Cursor 在本机尚未装过。
 * 新用户先拉稳的，遇到问题更容易判断是自己配错还是工具本身没通。
 */
export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    id: 'claude',
    label: 'Claude',
    duty: 'Anthropic · 长链条推理与结构化拆解',
    color: '#d97706',
    glyph: 'C',
  },
  {
    id: 'codex',
    label: 'Codex',
    duty: 'OpenAI · 工程实现与代码细节',
    color: '#10b981',
    glyph: 'X',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    duty: 'Google · 多角度权衡与边界条件',
    // Google Blue #4285f4（渐变起点）；消息流里「谁说的」小圆点跟随官方色
    color: '#4285f4',
    glyph: 'G',
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    duty: '开源多模型 · 本地 CLI，可在其内切换模型',
    color: '#8b5cf6',
    glyph: 'O',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    duty: 'Cursor Agent CLI · 需安装官方 CLI 并登录',
    color: '#ec4899',
    glyph: '⌘',
  },
  {
    id: 'workbuddy',
    label: 'WorkBuddy',
    duty: '腾讯 CodeBuddy · 需 WorkBuddy 应用已登录',
    // 官方 design guide 的品牌主色 Teal #01C886（不是随手挑的蓝）
    color: '#01C886',
    glyph: 'W',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    duty: '深度求索 · DeepSeek Harness CLI，模型由本地 profile 决定',
    // 官方品牌蓝 #4D6BFE；与其余六家都无撞色
    color: '#4d6bfe',
    glyph: 'D',
  },
  {
    id: 'glm',
    label: 'GLM',
    duty: '智谱 · GLM 直连 OpenAI 兼容端点（本地代理 / 真端点可切）',
    // 取一个与其余七家都不同的青蓝，避免撞色（deepseek 是 #4d6bfe）
    color: '#0891b2',
    glyph: 'Z',
  },
];

/** 按 id 取目录条目；未知 id 返回 undefined（调用方据此回落到中性显示） */
export function catalogEntry(provider: string): ProviderCatalogEntry | undefined {
  return PROVIDER_CATALOG.find((p) => p.id === provider);
}

/** 取厂商展示名；未知 id 原样返回（便于将来扩展而不白屏） */
export function providerDisplayName(provider: string): string {
  return catalogEntry(provider)?.label ?? provider;
}

/** 取厂商品牌色；未知 id 给中性灰（不随机取色：同一未知厂商应稳定同色） */
export function providerColor(provider: string): string {
  return catalogEntry(provider)?.color ?? '#6b7280';
}

/** 取厂商单字符徽标；未知 id 取 id 首字母大写 */
export function providerGlyph(provider: string): string {
  const known = catalogEntry(provider)?.glyph;
  if (known) return known;
  const first = provider.trim().charAt(0);
  return first === '' ? '?' : first.toUpperCase();
}

/**
 * 新群聊默认拉哪几家。
 *
 * 全拉会让新群第一次发言就撞上未登录/未安装的那几家（一轮 20 秒 × 失败数）。
 * 只拉 Claude + Codex：这两家在实测环境都登录可用，且跨了两家厂商，
 * 立刻就能体现「真实模型之间的分歧」这个核心价值。
 * 其余厂商由用户在侧边栏点一下加进来。
 */
export const DEFAULT_GROUP_PROVIDERS: readonly string[] = ['claude', 'codex'];
