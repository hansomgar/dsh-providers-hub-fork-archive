/**
 * ★★★ **徽标位置统一在名字右边**（2026-12-07 用户定案）。
 *
 * ## 用户报障
 *
 * > 「为什么 codebuddy 的 deepseek 模型徽标是在左边，见图一，其他供应商跟模型
 * >  都是在右边，见图二。把它统一到右边来」
 *
 * ## 根因：同一个函数里**两条渲染腿**各有一套顺序规则
 *
 * `ModelLabel` 有两条腿，对「名字 / 徽标」的先后处理**不一致**：
 *
 * | 腿 | 触发条件 | 旧顺序 | 后果 |
 * |---|---|---|---|
 * | 腿 1（自家 live 候选）| 本插件对该 modelId **有候选** | **硬编码** `[名字, chip]` | 永远在**右** |
 * | 腿 2（宿主 badge）| 本插件**没候选** | `orderBadgeParts(placement, …)` | trigger 时在**左** |
 *
 * ## 为什么同一个 provider 会同时命中两条腿
 *
 * CodeBuddy 的模型里：
 *  - `hy4flash-free`（限时免费）→ live `modelPromotions` 有 ⇒ **腿 1** ⇒ 右；
 *  - `deepseek-v4.1-flash`（夜间折扣）→ live **没有**，来自官方补充表
 *    （`officialBadgeFallback` 写进宿主 `model.badge`）⇒ **腿 2** ⇒ 左。
 *
 * ⇒ 同一个列表、同一个 provider，徽标时左时右。
 *
 * ## 本文件守的不变量
 *
 * | # | 不变量 |
 * |---|---|
 * | 1 | `orderBadgeParts` **无论 placement** 都返回 `[名字, 徽标]` |
 * | 2 | **两条腿都调用** `orderBadgeParts`（不许任何一条硬编码顺序）|
 * | 3 | 腿 1 的实际渲染子节点顺序 = 名字在前 |
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '../..')
const SRC = readFileSync(join(ROOT, 'plugin-src/client/model-label.js'), 'utf8')

/**
 * ⚠️ **不能直接 import `model-label.js`**：它 `import * as React from 'react'`，
 * 而本仓的单测环境**没有** react 包（`model-label-promo.spec.ts` 是靠
 * `vi.stubGlobal` + 动态 import 绕的，代价很高）。
 *
 * ⇒ 这里改为**从源码里提取 `orderBadgeParts` 的函数体并求值**：
 *    它只依赖两个参数、零闭包、零 import ⇒ 提取出来跑是安全的，
 *    而且比正则断言强得多（能真跑、能比对返回值）。
 */
function extractOrderBadgeParts(): (placement: unknown, nameNode: unknown, chipNode: unknown) => unknown[] {
  const at = SRC.indexOf('export function orderBadgeParts(')
  expect(at, 'orderBadgeParts 锚点失效').toBeGreaterThan(0)
  const bodyStart = SRC.indexOf('{', at)
  /** 函数体只有一行 return，抓到下一个 `}` 即可。 */
  const bodyEnd = SRC.indexOf('\n}', bodyStart)
  const body = SRC.slice(bodyStart, bodyEnd + 2)
  /** eslint-disable-next-line no-new-func */
  const factory = new Function('placement', 'nameNode', 'chipNode', body.replace(/^\{/, '').replace(/\}$/, ''))
  return factory as never
}

/** 极简节点替身：只要能读出 className 即可。 */
function node(className: string): { props: { className: string } } {
  return { props: { className } }
}

describe('★★★ orderBadgeParts：一律名字在前', () => {
  /** 从源码提取并求值后的实际实现（零 import，可安全跑）。 */
  const orderBadgeParts = extractOrderBadgeParts();
  it('★★★ trigger 也返回 [名字, 徽标]（推翻 PR #110 P1-1 的「徽标在前」）', () => {
    const name = node('name')
    const chip = node('chip')
    expect(orderBadgeParts('trigger', name, chip)).toEqual([name, chip])
  })

  it('★★★ option 同样 [名字, 徽标](与 trigger 一致)', () => {
    const name = node('name')
    const chip = node('chip')
    expect(orderBadgeParts('option', name, chip)).toEqual([name, chip])
  })

  it('★★★ placement 缺省 / 未知值也不影响顺序', () => {
    const name = node('name')
    const chip = node('chip')
    for (const placement of [undefined, null, '', 'nope', 42]) {
      expect(orderBadgeParts(placement, name, chip), String(placement)).toEqual([name, chip])
    }
  })
})

describe('★★★ 两条腿必须同源（不许任何一条硬编码顺序）', () => {
  it('★★★ 腿 1（自家 live 候选）必须调用 orderBadgeParts', () => {
    /**
     * ⚠️ 改前它硬编码 `[名字, chip]` —— 与腿 2 的 placement 规则分叉，
     *    正是「徽标时左时右」的根因。
     */
    const leg1At = SRC.indexOf('if (selected !== undefined) {')
    expect(leg1At).toBeGreaterThan(0)
    const leg1End = SRC.indexOf('// 腿 2', leg1At)
    expect(leg1End).toBeGreaterThan(leg1At)
    const leg1 = SRC.slice(leg1At, leg1End)
    expect(leg1, '★★★ 腿 1 必须走 orderBadgeParts，不许硬编码顺序').toContain('orderBadgeParts(')
  })

  it('★★★ 腿 2（宿主 badge）也必须调用 orderBadgeParts', () => {
    const at = SRC.indexOf("// 腿 2")
    expect(at).toBeGreaterThan(0)
    const leg2 = SRC.slice(at, at + 1200)
    expect(leg2).toContain('orderBadgeParts(')
  })

  it('★★★ 整个文件里 orderBadgeParts 至少被调用 2 次（两条腿各一）', () => {
    const calls = (SRC.match(/orderBadgeParts\(/g) ?? []).length
    /** 1 次是 `export function orderBadgeParts(` 定义本身。 */
    expect(calls, '★★ 两条腿都调用 ⇒ 至少 3 次出现（1 定义 + 2 调用）').toBeGreaterThanOrEqual(3)
  })
})

describe('★★★ 两个徽标来源都必须落在「名字右边」', () => {
  const orderBadgeParts = extractOrderBadgeParts();
  /**
   * 行为级验证：把两种来源都渲染一遍，断言子节点顺序。
   * ⚠️ 直接复用 `ModelLabel` 需要整套 React 替身，这里改为验证**排序函数**
   *    被两条腿共用 + 纯函数语义，等价性由上面几组保证。
   */
  it('★★★ 纯函数自证：名字节点永远是第 0 个', () => {
    for (const placement of ['trigger', 'option']) {
      const kids = orderBadgeParts(placement, node('dim-jh-modelLabelName'), node('dim-jh-modelPromoChip'))
      expect((kids[0] as { props: { className: string } }).props.className).toBe('dim-jh-modelLabelName')
      expect((kids[1] as { props: { className: string } }).props.className).toBe('dim-jh-modelPromoChip')
    }
  })
})
