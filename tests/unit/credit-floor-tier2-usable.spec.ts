/**
 * ★★★ **临期/短期「二档」必须可用**（2026-12-07 用户报障修复）。
 *
 * ## 用户原话
 *
 * > 「像积分里面没有短期积分，只有临期和长期的，当临期低于阈值后降档到临期二档，
 * >  现状是把它当成无临短积分了，这是不对，应该是有临期二档的」
 *
 * 截图实证：`临期 23.34 / 纯短期 0 / 长期 500`，`imminentFloor = 24`
 * ⇒ 面板显示「（无短临积分）」并禁选，而选号层 `buddyTierRank` 判 `[0,1]`（可用）。
 *
 * ## 根因
 *
 * `expiringUsableOf` 原来只认「一档」（`> floor`），漏了 `> 0`（二档）；
 * 而 `buddyTierRank` 前四档是 `> floor` **或** `> 0`。
 * ⇒ 两套判据分叉（违反仓库红线）。
 *
 * ## 本文件与 `buddy-balance-rank.ts` 的 `buddyTierRank` **逐格对拍**
 *
 * 同一批余额分别喂给两侧，**可用性结论必须完全一致** —— 这是最强的守卫形态：
 * 将来任一边改了判据而另一边没跟上，都会红。
 */
import { describe, expect, it } from 'vitest'
import { expiringUsableOf } from '../../plugin-src/client/credit-floor-pure.js'
import { buddyTierRank, buddyTierUsable } from '../../src/buddy-balance-rank.js'

/** 造一个「N 天后到期、剩余 R」的资源包。 */
function pkg(remaining: number, daysLeft: number): Record<string, unknown> {
  return {
    name: 'p',
    unit: 'credit',
    remaining,
    total: remaining,
    used: 0,
    active: true,
    cycleStartTime: '',
    cycleEndTime: '',
    expiredTime: '',
    deductionEndTime: Date.now() + daysLeft * 86_400_000,
  }
}

const NOW = Date.now()
const WINDOW_DAYS = 15
const IMMINENT_DAYS = 5

/**
 * 一次「两侧对拍」：返回 `{ panel, selector }` 两个布尔。
 *
 * ⚠️ 面板侧 `expiringUsableOf` 的参数是 `{windowDays, imminentDays, imminentFloor, expiringFloor}`；
 * 选号侧 `buddyTierRank` 的输入是**四桶余额**（字段名必须带 `Balance` 后缀）。
 */
function compare(
  pkgs: readonly Record<string, unknown>[],
  imminent: number,
  shortTerm: number,
  longTerm: number,
  permanent: number,
  imminentFloor: number,
  expiringFloor: number,
): { panel: boolean; selector: boolean } {
  const panelValue = expiringUsableOf(
    pkgs,
    { windowDays: WINDOW_DAYS, imminentDays: IMMINENT_DAYS, imminentFloor, expiringFloor },
    NOW,
  )
  /** `undefined` = 读不到 ⇒ 面板倒向可用（既有语义），这里只比较明确读到的情形。 */
  const panel = panelValue === undefined ? true : panelValue > 0
  const rank = buddyTierRank(
    {
      imminentBalance: imminent,
      expiringBalance: imminent + shortTerm,
      longTermBalance: longTerm,
      permanentBalance: permanent,
    },
    { allowPermanent: false, imminentFloor, expiringFloor, longTermFloor: 0 },
  )
  const selector = buddyTierUsable(rank[0])
  return { panel, selector }
}

describe('★★★ 临期二档可用（一档不存在时才用二档）', () => {
  /** 临期 23.34、无纯短期、长期 500 —— 用户截图里的那个号。 */
  const PKGS = [pkg(23.34, 1), pkg(500, 400)]

  it('★★★ 阈值 24 > 临期 23.34 ⇒ **可用**（不是「无短临积分」）', () => {
    const r = compare(PKGS, 23.34, 0, 500, 0, 24, 0)
    expect(r.panel, '★★★ 面板必须判可用（用户报障的核心）').toBe(true)
    expect(r.selector, '★ 选号层也应判可用').toBe(true)
    expect(r.panel, '★★ 两侧必须一致').toBe(r.selector)
  })

  it('★★★ 阈值 0（未设）⇒ 同样可用（零回归）', () => {
    const r = compare(PKGS, 23.34, 0, 500, 0, 0, 0)
    expect(r.panel).toBe(true)
    expect(r.panel).toBe(r.selector)
  })

  it('★★★ 临期 5 / 阈值 5（等于阈值）⇒ 二档，仍可用', () => {
    const pkgs = [pkg(5, 0.5), pkg(300, 400)]
    const r = compare(pkgs, 5, 0, 300, 0, 5, 0)
    expect(r.panel, '★★ `> floor` 不成立但 `> 0` 成立 ⇒ 二档可用').toBe(true)
    expect(r.panel).toBe(r.selector)
  })

  it('★★★ 临期 200 / 阈值 24 ⇒ 一档，可用', () => {
    const pkgs = [pkg(200, 1), pkg(500, 400)]
    const r = compare(pkgs, 200, 0, 500, 0, 24, 0)
    expect(r.panel).toBe(true)
    expect(r.panel).toBe(r.selector)
  })
})

describe('★★★ 短期二档同样可用', () => {
  it('★★★ 纯短期 3 / 阈值 10 ⇒ 二档，可用', () => {
    const pkgs = [pkg(3, 10), pkg(500, 400)]
    const r = compare(pkgs, 0, 3, 500, 0, 0, 10)
    expect(r.panel, '★★ 短期二档也必须可用').toBe(true)
    expect(r.panel).toBe(r.selector)
  })
})

describe('★★★ 真·无短临仍然不可用（别把可用性放宽过头）', () => {
  it('★★★ 临期 0 + 纯短期 0 + 长期 500 ⇒ 不可用', () => {
    const pkgs = [pkg(500, 400)]
    const r = compare(pkgs, 0, 0, 500, 0, 24, 0)
    expect(r.panel, '★★ 只有长期 ⇒ 锁定态确实不能用').toBe(false)
    expect(r.panel).toBe(r.selector)
  })

  it('★★★ **非空包数组**且全为长期 ⇒ 必须返回 0（不是"恒可用"）', () => {
    /**
     * ⚠️ 上一格的对照组用的是**空数组**（`pkgs` 为空时函数提前返回 undefined）；
     * 变异「恒返回 expiring」在那里打不中 ⇒ 无牙。
     * ⇒ 必须专门造一个**非空**、但全部落在长期桶的包数组。
     */
    const pkgs = [pkg(500, 400), pkg(300, 200)]
    expect(
      expiringUsableOf(pkgs, { windowDays: WINDOW_DAYS, imminentDays: IMMINENT_DAYS, imminentFloor: 24, expiringFloor: 0 }, NOW),
      '★★ 非空但只有长期 ⇒ 必须 0',
    ).toBe(0)
  })

  it('★★ 已作废的包不算数（`expired` 独立桶）', () => {
    const expiredPkg = { ...pkg(999, 1), active: false, deductionEndTime: NOW - 86_400_000 }
    const v = expiringUsableOf(
      [expiredPkg, pkg(500, 400)],
      { windowDays: WINDOW_DAYS, imminentDays: IMMINENT_DAYS, imminentFloor: 24, expiringFloor: 0 },
      NOW,
    )
    expect(v, '★ 作废包不得把账号撑成可用').toBe(0)
  })
})

describe('★★★ 两侧判据逐格对拍（防止将来再分叉）', () => {
  it('★★★ 12 组余额 × 4 组阈值，面板与选号层结论必须**完全一致**', () => {
    const balances: Array<{ label: string; imminent: number; short: number; long: number; perm: number }> = [
      { label: '临期 23.34 / 无短 / 长 500', imminent: 23.34, short: 0, long: 500, perm: 0 },
      { label: '临期 5 / 无短 / 长 300', imminent: 5, short: 0, long: 300, perm: 0 },
      { label: '临期 200 / 无短 / 长 500', imminent: 200, short: 0, long: 500, perm: 0 },
      { label: '无临 / 短 3 / 长 500', imminent: 0, short: 3, long: 500, perm: 0 },
      { label: '无临 / 短 50 / 长 500', imminent: 0, short: 50, long: 500, perm: 0 },
      { label: '临期 10 / 短 20 / 长 500', imminent: 10, short: 20, long: 500, perm: 0 },
      { label: '无临 / 无短 / 长 500', imminent: 0, short: 0, long: 500, perm: 0 },
      { label: '无临 / 无短 / 无长 / 永久 900', imminent: 0, short: 0, long: 0, perm: 900 },
      { label: '全部为 0', imminent: 0, short: 0, long: 0, perm: 0 },
      { label: '临期 1 / 无短 / 长 1', imminent: 1, short: 0, long: 1, perm: 0 },
      { label: '临期 24 / 无短 / 长 500（等于阈值）', imminent: 24, short: 0, long: 500, perm: 0 },
      { label: '临期 25 / 无短 / 长 500（超阈值）', imminent: 25, short: 0, long: 500, perm: 0 },
    ]
    const floors: Array<[number, number]> = [[0, 0], [24, 0], [0, 10], [24, 10]]
    const mismatches: string[] = []
    for (const b of balances) {
      /** 构造与四桶一致的包：临期包 / 短期包（15 天内）/ 长期包。 */
      const pkgs: Record<string, unknown>[] = []
      if (b.imminent > 0) pkgs.push(pkg(b.imminent, 1))
      if (b.short > 0) pkgs.push(pkg(b.short, 10))
      if (b.long > 0) pkgs.push(pkg(b.long, 400))
      if (b.perm > 0) pkgs.push({ ...pkg(b.perm, 0), deductionEndTime: undefined })
      for (const [iF, eF] of floors) {
        const r = compare(pkgs, b.imminent, b.short, b.long, b.perm, iF, eF)
        if (r.panel !== r.selector) {
          mismatches.push(`${b.label} @ floor(${iF},${eF}): 面板=${r.panel} 选号=${r.selector}`)
        }
      }
    }
    expect(
      mismatches,
      '★★★ 面板与选号层的「能不能用」结论必须逐格一致'
      + '（分叉意味着用户看到禁用的号其实会被选，或反之）',
    ).toEqual([])
  })
})
