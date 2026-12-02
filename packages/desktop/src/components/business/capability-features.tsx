/**
 * 按能力注册表渲染「本域能做什么」清单。
 *
 * ## 为什么需要这个组件
 *
 * 空态页的 `features` 数组原本是**手写的 i18n key 列表**，与真实能力无任何关联：
 *   · 性能页宣称 4 项（复杂度 / ReDoS / 现代化 API / 定时器优化），
 *     实际只有 1 项有探测器 —— ReDoS 依赖的规则文件不存在，另两项无实现。
 *   · 安全页宣称「规范检查」，全仓无实现。
 *   · 垃圾页宣称「重复代码」，但按《07》O1 已唯一归重构域。
 *
 * 用户看到的能力清单与真实能力不符，且**没有任何异常提示** —— 这是信任级缺陷。
 *
 * ## 本组件的做法
 *
 * 「渲染哪几项」来自 `@zh/shared` 的 `CAPABILITY_REGISTRY`（单一事实源），
 * 且**只渲染 `status === 'implemented'` 的能力**。渲染层不做判断：判断在注册表里。
 *
 * 「每项写什么」走 i18n：标题/说明的键由能力 id 派生
 * （`capability.<id>.label` / `capability.<id>.summary`，见 shared 的
 * `capabilityLabelKey` / `capabilitySummaryKey`）。注册表里的 `label` / `summary`
 * 只是 zh-Hans 源文案，在缺键时作为 defaultValue 兜底。
 *
 * ## 为什么改回 i18n（2026-12-02 用户反馈）
 *
 * 2026-11-14 曾把两行文案直接渲染注册表中文，理由是「宣称没实现比没翻译严重」。
 * 取舍本身没错，但把两件事绑在一起是错的：英文界面里这四页只剩底部能力卡是中文
 * （标题、副标题、按钮都翻了），看上去像漏翻译的残页 —— 用户直接发了截图反馈。
 * 正确做法是「能力清单照旧由注册表裁决，正文照旧进五语种目录」：
 * 两行同源仍然成立（键从同一个 id 派生），跨语种也成立（五语种目录由
 * locale-parity 测试锁键集合）。
 */

import type { ReactNode } from 'react';

import { capabilityLabelKey, capabilitySummaryKey, implementedCapabilities } from '@zh/shared';
import type { CapabilityDeclaration, DomainId } from '@zh/shared';
import { t as processT } from '@zh/i18n';

/** 翻译函数（由调用方传入页面自己的 i18n 上下文，语言切换时随之重渲染） */
export type CapabilityTranslate = (key: string, params?: Record<string, unknown>) => string;

/** 单个能力的展示项（icon 由调用方提供 —— 图标是纯视觉，不进注册表） */
export interface CapabilityFeatureItem {
  /** 能力 id */
  id: string;
  /** 能力名（已翻译） */
  title: string;
  /** 能力说明（已翻译） */
  desc: string;
  /** 能力图标 */
  icon: ReactNode;
}

/** 能力注册表里的能力 → 展示项（图标与翻译函数由调用方提供） */
export interface CapabilityFeatureSource {
  /** 能力 id → 图标 */
  icons: Readonly<Record<string, ReactNode>>;
  /**
   * 翻译函数；缺省用进程级 `t`（同一 i18next 实例，语言切换后值随之变化）。
   * 页面请显式传入自己的 `t`，这样组件随语言上下文重渲染，不依赖全局状态。
   */
  t?: CapabilityTranslate;
}

/**
 * 取某域已实现的能力，并组装成展示项。
 *
 * 两行文案都走同源的 i18n 键（由能力 id 派生），`defaultValue` 取注册表的 zh-Hans
 * 源文案 —— 万一某语种漏键，退化到中文而不是把原始 key 印到页面上。
 *
 * @param domain  治理域
 * @param source  图标与翻译函数
 */
export function buildCapabilityFeatures(
  domain: DomainId,
  source: CapabilityFeatureSource,
): CapabilityFeatureItem[] {
  const translate: CapabilityTranslate = source.t ?? ((key, params) => processT(key, params));
  const caps: readonly CapabilityDeclaration[] = implementedCapabilities(domain);
  return caps.map((cap) => ({
    id: cap.id,
    title: translate(capabilityLabelKey(cap.id), { defaultValue: cap.label }),
    desc: translate(capabilitySummaryKey(cap.id), { defaultValue: cap.summary }),
    icon: source.icons[cap.id] ?? <span key={cap.id} />,
  }));
}
