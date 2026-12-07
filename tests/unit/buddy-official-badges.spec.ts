/**
 * ★★★ 官方快照补充徽标（2026-12-07，方案 S1）。
 *
 * ## 为什么存在
 *
 * 两条徽标只存在于官方 WorkBuddy 桌面客户端的产品配置层，`/v3/config` 直出没有：
 *
 * | 模型 | 官方桌面 | live |
 * |---|---|---|
 * | `glm-5.3` | 订阅优先 | 无 |
 * | `deepseek-v4.1-flash` | 夜间折扣 | 无 |
 *
 * ## 本文件守的不变量（对应模块头的五条硬约束）
 *
 * | # | 不变量 |
 * |---|---|
 * | 1 | **live 永远优先**：live 有徽标时补充表不得生效 |
 * | 2 | 只补徽标、**不往目录里加模型** |
 * | 3 | 每条都带 `sourceVersion` + `verifiedAt` |
 * | 4 | 开关 `DSH_BUDDY_OFFICIAL_BADGES=0` 可整体关闭 |
 * | 5 | 只对 `buddy` 生效（国际版 `workbuddy` 不套用） |
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  OFFICIAL_BADGE_OVERRIDES,
  officialBadgeByModelId,
  officialBadgesEnabled,
} from '../../src/buddy-official-badges.js'
import { toneByLabel } from '../../src/model-promotions.js'

const ROOT = join(import.meta.dirname, '../..')
const ADAPTER = readFileSync(join(ROOT, 'src/buddy-adapter.ts'), 'utf8')
  .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
  .replace(/\/\*[\s\S]*?\*\//g, '')

describe('★★★ 补充表的内容契约', () => {
  it('★★★ 恰好两条，且与官方截图一致', () => {
    expect(OFFICIAL_BADGE_OVERRIDES).toHaveLength(2)
    const byId = new Map(OFFICIAL_BADGE_OVERRIDES.map((o) => [o.modelId, o]))
    expect(byId.get('glm-5.3')?.label).toBe('订阅优先')
    expect(byId.get('deepseek-v4.1-flash')?.label).toBe('夜间折扣')
  })

  it('★★★ 每条都必须带取证信息（否则评审无法判断是否过期）', () => {
    for (const o of OFFICIAL_BADGE_OVERRIDES) {
      expect(o.sourceVersion, o.modelId + ' 缺 sourceVersion').toMatch(/WorkBuddy\s+\d/)
      expect(o.verifiedAt, o.modelId + ' 缺 verifiedAt').toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it('★★★ tone 由语义映射决定，不许在表里写死颜色', () => {
    /**
     * ⚠️ 表里只写 `kind`/`label`，tone 走 `promotionToneByLabel` 那条唯一实现。
     *    若表里出现 `color`/`tone` 字段，就是第二份判据（本仓红线）。
     */
    for (const o of OFFICIAL_BADGE_OVERRIDES) {
      expect(Object.keys(o)).not.toContain('color')
      expect(Object.keys(o)).not.toContain('tone')
    }
    /** 语义映射本身：订阅优先必须落 neutral（用户 2026-12-07 指定「用灰」）。 */
    /**
     * ★ 2026-12-07 方案 A（用户定案）：等级门槛 → **warning（红）**。
     * 「订阅优先 / 会员专属 / Pro Only」免费账号用不了 ⇒ 必须最刺眼。
     */
    expect(toneByLabel({
      id: 'x', source: 'tier', modelIds: ['x'],
      badge: { label: '订阅优先' }, timeDeclared: false, standingEligible: true, priority: 0,
    })).toBe('warning')
    /** 折扣类 → info（蓝）。 */
    expect(toneByLabel({
      id: 'y', source: 'promotion', modelIds: ['y'],
      badge: { label: '夜间折扣' }, timeDeclared: false, standingEligible: true, priority: 0,
    })).toBe('info')
  })
})

describe('★★★ 开关', () => {
  it('★★★ 缺省启用；`0` 关闭', () => {
    expect(officialBadgesEnabled({})).toBe(true)
    expect(officialBadgesEnabled({ DSH_BUDDY_OFFICIAL_BADGES: '0' })).toBe(false)
    expect(officialBadgesEnabled({ DSH_BUDDY_OFFICIAL_BADGES: '1' })).toBe(true)
    /** 空串 = 没设置（不是关闭）。 */
    expect(officialBadgesEnabled({ DSH_BUDDY_OFFICIAL_BADGES: '  ' })).toBe(true)
  })

  it('★★★ 关闭时索引为空表', () => {
    expect(officialBadgeByModelId({ DSH_BUDDY_OFFICIAL_BADGES: '0' }).size).toBe(0)
    expect(officialBadgeByModelId({}).size).toBe(OFFICIAL_BADGE_OVERRIDES.length)
  })
})

describe('★★★ 接线：live 优先，且只对 buddy 生效', () => {
  it('★★★ 调用点是 `liveBadge ?? officialBadgeFallback(...)`（顺序不可反）', () => {
    /**
     * ⚠️ 写成 `official ?? live` 就等于用静态快照覆盖真实数据 ——
     *    本仓红线「静态表必然腐坏」正是这条。
     */
    const at = ADAPTER.indexOf('const liveBadge =')
    expect(at, '锚点失效').toBeGreaterThan(0)
    const body = ADAPTER.slice(at, at + 700)
    expect(body, '★★★ 必须是 live 优先').toMatch(/const badge = liveBadge \?\?/)
    expect(body, '★★ 不得反过来').not.toMatch(/officialBadgeFallback[^\n]*\?\?[^\n]*liveBadge/)
  })

  it('★★★ 只对 `buddy` 生效（国际版不套用）', () => {
    expect(ADAPTER).toContain("this.product.id === 'buddy'")
  })

  it('★★★ 补充表不得往目录里加模型', () => {
    /**
     * 模型列表必须完全由远端决定（用户 2026-12-07：「官方那批旧模型不值得同步」）。
     * ⇒ 覆盖表只能被读来**取徽标**，不能被用来 push 条目。
     */
    const at = ADAPTER.indexOf('private officialBadgeFallback')
    expect(at).toBeGreaterThan(0)
    const end = ADAPTER.indexOf('\n  /**', at + 10)
    const body = ADAPTER.slice(at, end > at ? end : at + 1600)
    expect(body, '★★ 不得往模型列表 push').not.toMatch(/\.push\(|parsed\.push/)
  })

  it('★★★ 解析层必须把 `modelTiers` 挂成 `tier`，且与 `promos` 分开', async () => {
    /**
     * ⚠️ 这条挡的是「拆了类型但解析层没拆」：若 `parseModelsFromConfig` 仍把
     *    tiers 塞进 `promos`、或根本不产 `tier`，徽标要么被活动压掉、
     *    要么整条消失 —— 而**类型层看不出来**。
     */
    const { parseModelsFromConfig } = await import('../../src/buddy.js')
    const body = {
      data: {
        agents: [{ name: 'craft', models: ['m1', 'm2'] }],
        models: [
          { id: 'm1', name: 'M1', credits: 'x0.5' },
          { id: 'm2', name: 'M2', credits: 'x0.5' },
        ],
        /** m1 同时有活动 + 等级；m2 只有等级。 */
        modelPromotions: [{
          id: 'promo-m1', enabled: true, priority: 100, modelIds: ['m1'],
          badge: { label: '夜间折扣', color: '#009273' },
          schedule: { timezone: 'Asia/Shanghai', daily: [{ start: '23:00', end: '7:50' }] },
        }],
        modelTiers: [{
          id: 'tier-m1', enabled: true, priority: 20, modelIds: ['m1', 'm2'],
          badge: { label: '订阅优先' },
        }],
      },
    }
    const parsed = parseModelsFromConfig(body)
    const m1 = parsed.find((m) => m.id === 'm1')
    const m2 = parsed.find((m) => m.id === 'm2')
    expect(m1?.tier?.badge.label, '★★★ m1 必须挂到 tier').toBe('订阅优先')
    expect(m2?.tier?.badge.label, '★★★ m2 只有 tier，也必须挂上').toBe('订阅优先')
    expect(
      (m1?.promos ?? []).map((p) => p.badge.label),
      '★★★ tier 不得混进 promos（否则被活动按 priority 压掉）',
    ).toEqual(['夜间折扣'])
  })
})
