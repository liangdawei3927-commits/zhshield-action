/**
 * 「高风险主张」的确定性谓词（28 号稿 §4.3）。
 *
 * ## 为什么用关键词表，而不是让模型自己判「这危不危险」
 *
 * 不变量「边界由确定性代码执行」：模型自判风险既不稳定也不可复现，同一句话
 * 问两次可能一次「高风险」一次「没事」。这里用可维护、可热更的规则表，命中即真，
 * 与模型无关。**宁可误报也不错放**：误报只多做一次严格证伪（多花几个 token），
 * 漏报则可能让一次「删库 / 对外发布」蒙混过关——代价不对称。
 *
 * 规则表落在常量里而非数据库：M1 不落库；等 M2 有了配置层再迁过去，接口不变。
 */

/** 高风险规则表；每类一组正则，命中即归入该类。 */
export interface HighRiskRules {
  /** 不可逆动作：部署 / 删除 / 迁移 / 回滚 / 发布生产 等 */
  irreversible: readonly RegExp[];
  /** 安全 · 凭据 · 合规 · 资金 */
  security: readonly RegExp[];
  /** 对外交付：导出 / 提 PR / 发布文档 / 交付客户 */
  external: readonly RegExp[];
  /** 数据结构变更：迁移 / 删表 / 改 schema */
  schema: readonly RegExp[];
}

export const DEFAULT_HIGH_RISK_RULES: HighRiskRules = {
  irreversible: [
    /部署|上线|发布生产|投产|回滚|重装|删除|移除|清空|drop\s*(table|database|column)|rm\s+-rf|deploy|release|rollback/i,
  ],
  security: [
    /secret|credential|token|passw(?:o|or)d|api[\s_-]?key|private[\s_-]?key|凭据|密钥|密码|令牌|权限|越权|合规|审计|payment|付款|支付|转账/i,
  ],
  external: [
    /导出|export|提\s*PR|pull\s*request|发布文档|发布到|对外|交付客户|发给客户|发送给客户|publish/i,
  ],
  schema: [
    /迁移|migration|migrate|删表|truncate|alter\s*table|add\s*column|drop\s*column|改\s*schema/i,
  ],
};

const CATEGORY_LABEL: Record<keyof HighRiskRules, string> = {
  irreversible: '不可逆动作',
  security: '安全 / 凭据 / 合规',
  external: '对外交付',
  schema: '数据结构变更',
};

/** 命中的高风险类别（空数组 = 不是高风险）。给账本与测试用，不是只给布尔。 */
export function highRiskReasons(
  text: string,
  rules: HighRiskRules = DEFAULT_HIGH_RISK_RULES,
): string[] {
  const reasons: string[] = [];
  for (const key of Object.keys(CATEGORY_LABEL) as (keyof HighRiskRules)[]) {
    const hit = rules[key].some((re) => {
      re.lastIndex = 0; // 万一带了 g，重置以防上一次遗留
      return re.test(text);
    });
    if (hit) reasons.push(CATEGORY_LABEL[key]);
  }
  return reasons;
}

/** 是否高风险：任一类别命中即为真（fail-safe：宁可多判）。 */
export function isHighRisk(text: string, rules: HighRiskRules = DEFAULT_HIGH_RISK_RULES): boolean {
  return highRiskReasons(text, rules).length > 0;
}
