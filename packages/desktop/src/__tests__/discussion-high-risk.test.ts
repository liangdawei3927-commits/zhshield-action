/**
 * 「高风险」确定性谓词（discussion-high-risk）单测。
 *
 * 重点两条：① 四类各能命中；② 普通讨论不误伤（fail-safe 只朝「多判」，不朝「乱判」）。
 */
import { describe, expect, it } from 'vitest';
import { highRiskReasons, isHighRisk } from '../agent-chat/discussion-high-risk';

describe('isHighRisk / highRiskReasons', () => {
  it('不可逆动作命中，并能说出是哪一类', () => {
    expect(isHighRisk('把生产库的旧表删除')).toBe(true);
    expect(highRiskReasons('把生产库的旧表删除')).toContain('不可逆动作');
  });

  it('安全 / 凭据 / 合规命中', () => {
    expect(isHighRisk('把 API key 写进配置文件')).toBe(true);
  });

  it('对外交付命中', () => {
    expect(isHighRisk('导出报表发给客户')).toBe(true);
  });

  it('数据结构变更命中', () => {
    expect(isHighRisk('新增一次数据库迁移')).toBe(true);
  });

  it('普通讨论不误伤', () => {
    expect(isHighRisk('我们讨论一下这个方案的优缺点')).toBe(false);
    expect(isHighRisk('把按钮文案改得更清楚一点')).toBe(false);
  });
});
