import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTraeMemberOnly, readIdentityList, TRAE_FREE_IDENTITY } from '../../src/trae.js'
import { traeMemberOnlyCandidate, traePromotionCandidate, BADGE_COLOR_DISCOUNT, BADGE_COLOR_FREE, BADGE_COLOR_TIER, promotionTone } from '../../src/model-promotions.js'

/**
 * ★★★ **TRAE「会员专属」徽标**（2026-12-03）。
 *
 * ## 判据来源（真机取证，双向成立）
 *
 * 上游 `display_contact_config.access.data.identity_list` 是「哪些身份能用」。
 * 实测本机目录 609 条 / 114 个不同 `config_name`，只有三种取值：
 *
 * | `identity_list` | 条目数 | 官方客户端表现 |
 * |---|---|---|
 * | `[0,5,1,2,3,100]` | **582** | 普通，无锁 |
 * | `[5,1,2,3,100]` | **26** | **带🔒「会员专属」** |
 * | `[1,2,3,100]` | 1 | （样本不足）|
 *
 * `0` = 免费/普通用户 ⇒ **缺 `0` 即会员专属**。
 *
 * 用户提供的官方桌面端截图里带🔒的模型：
 * `kimi-k3.1-pro-highspeed` / `kimi-k3.1-pro` / `qwen4-max` / `glm-5.4`
 * —— 与实测判据**完全吻合**（这 4 个全部是 `[5,1,2,3,100]`）。
 *
 * ## ⚠️ 刻意不编造会员等级
 *
 * 官网确认付费档是 Lite ¥39 / Pro ¥69 / Pro+ ¥219 / Ultra ¥629，
 * 但 `1/2/3/5/100` 到这几档的**映射未取证**（3 个同源 GitHub 项目都没解析该字段）。
 * ⇒ 徽标只写「会员专属」，hover 只陈述判据，**不写具体等级名**。
 */

/** 造一个带 identity_list 的条目。 */
function entryWith(identityList: unknown): Record<string, unknown> {
  return {
    config_name: 'test-model',
    display_contact_config: JSON.stringify({
      access: { data: { identity_list: identityList } },
      cost: { enable: true, data: { manual_usage: 1 } },
    }),
  }
}

describe('★★★ readIdentityList 解析', () => {
  it('★★★ 解析普通模型的六项列表', () => {
    expect(readIdentityList(entryWith([0, 5, 1, 2, 3, 100]))).toEqual([0, 5, 1, 2, 3, 100])
  })

  it('★★★ 解析会员专属的五项列表（缺 0）', () => {
    expect(readIdentityList(entryWith([5, 1, 2, 3, 100]))).toEqual([5, 1, 2, 3, 100])
  })

  it('★★ 剔除非法元素（非整数 / 字符串 / NaN）', () => {
    expect(readIdentityList(entryWith([0, 1.5, 'x', null, 2, Number.NaN]))).toEqual([0, 2])
  })

  it('★★ 去重', () => {
    expect(readIdentityList(entryWith([0, 0, 1, 1, 2]))).toEqual([0, 1, 2])
  })

  it('★★★ 缺失 / 非数组 ⇒ undefined（「没声明」与「声明为空」是两件事）', () => {
    expect(readIdentityList({})).toBeUndefined()
    expect(readIdentityList({ display_contact_config: '{}' })).toBeUndefined()
    expect(readIdentityList({ display_contact_config: 'not json' })).toBeUndefined()
    expect(readIdentityList(entryWith(undefined))).toBeUndefined()
    expect(readIdentityList(entryWith('oops'))).toBeUndefined()
  })

  it('★★ 空数组 ⇒ [] （不是 undefined）', () => {
    expect(readIdentityList(entryWith([]))).toEqual([])
  })
})

describe('★★★ isTraeMemberOnly 判据', () => {
  it('★★★ 含 0 ⇒ 不是会员专属（582 条的形态）', () => {
    expect(isTraeMemberOnly([0, 5, 1, 2, 3, 100])).toBe(false)
  })

  it('★★★ 缺 0 ⇒ 是会员专属（26 条的形态）', () => {
    expect(isTraeMemberOnly([5, 1, 2, 3, 100])).toBe(true)
    expect(isTraeMemberOnly([1, 2, 3, 100])).toBe(true)
  })

  it('★★★ undefined（上游没声明）⇒ false，不画徽标', () => {
    /**
     * ⚠️ 缺字段是「不知道」。把未知画成「会员专属」会误导免费用户
     * 放弃一个本来能用的模型 —— 这是本仓「不知道就不要说」的既有纪律。
     */
    expect(isTraeMemberOnly(undefined)).toBe(false)
  })

  it('★★ 空数组（上游说谁都不给）⇒ true', () => {
    expect(isTraeMemberOnly([])).toBe(true)
  })

  it('★★ 判据锚的是 0 这个常量，不是硬编码字面量', () => {
    expect(TRAE_FREE_IDENTITY).toBe(0)
    expect(isTraeMemberOnly([TRAE_FREE_IDENTITY])).toBe(false)
  })
})

describe('★★★ traeMemberOnlyCandidate 徽标', () => {
  it('★★★ 会员专属产出徽标且 tone 必须是 **warning（红）**', () => {
    /**
     * ★★★ **2026-12-07 用户改判（方案 A，推翻 2026-12-03 的「绿」）**
     *
     * 用户原话：
     * > 「我基本都是免费账号使用的，所以红用于订阅优先 / 会员专属 / Pro Only
     * >  等 warning，绿色用于限时免费 / 免费 / Free now / 限免等提醒我优先使用，
     * >  蓝色用于夜间折扣 / 闲时折扣 / 限时折扣 / 折扣 / 错峰使用」
     *
     * ⇒ 判据从「活动类型」改成「**我这个免费账号能不能用**」：
     *   会员专属**用不了** ⇒ 必须最刺眼（红红），不是绿。
     *
     * ⚠️ 宿主 `LlmModelBadge` **只有 text + tone，没有 color** ⇒ 颜色完全由
     *   tone 决定，且**没有橙色档位**。
     */
    const p = traeMemberOnlyCandidate([5, 1, 2, 3, 100], 'kimi-k3.1-pro', isTraeMemberOnly)
    expect(p).toBeDefined()
    expect(p!.badge.label).toBe('会员专属')
    expect(p!.modelIds).toEqual(['kimi-k3.1-pro'])
    expect(
      promotionTone(p!),
      '★★★ 会员专属必须是 warning（红）—— 免费账号用不了，用户 2026-12-07 改判',
    ).toBe('warning')
  })

  it('★★★ 配色方案四档必须按用户 2026-12-07 的新定案（红/绿/蓝/灰）', () => {
    /**
     * ★★★ **用户 2026-12-07 改判（方案 A）**，原话：
     * > 「我基本都是免费账号使用的，所以红用于订阅优先 / 会员专属 / Pro Only
     * >  等 warning，绿色用于限时免费 / 免费 / Free now / 限免等提醒我优先使用，
     * >  蓝色用于夜间折扣 / 闲时折扣 / 限时折扣 / 折扣 / 错峰使用等提示，
     * >  其他无法分类就使用灰」
     *
     * 判据从「活动类型」改成「**我这个免费账号能不能用 / 该不该现在用**」。
     *
     * ⚠️ 注意本用例用 `label: 'x'`（认不出来的文案）⇒ 走 **hex 兜底**，
     *    所以仍然验的是三个常量到 tone 的映射。语义表的用例见
     *    `badge-tone-unified.spec.ts`。
     */
    const map: Record<string, string> = { success: '绿', warning: '红', info: '蓝', neutral: '灰' }
    expect(
      promotionTone({ badge: { label: 'x', color: BADGE_COLOR_TIER } }),
      '★★ 绿 hex 落 success（文案认不出时按 hex 兜底）',
    ).toBe('success')
    expect(
      promotionTone({ badge: { label: 'x', color: BADGE_COLOR_FREE } }),
      '★★ 红 hex 落 warning',
    ).toBe('warning')
    expect(
      promotionTone({ badge: { label: 'x', color: BADGE_COLOR_DISCOUNT } }),
      '★★ 蓝 hex 落 info',
    ).toBe('info')
    expect(
      promotionTone({ badge: { label: 'x' } }),
      '★★ 一般（无 color、认不出文案）→ 灰',
    ).toBe('neutral')
    /** 自证四个 tone 都在映射表里 */
    for (const t of ['success', 'warning', 'info', 'neutral']) expect(map[t]).toBeDefined()
  })

  it('★★★ 闲时折扣的真实候选必须产 info（蓝）—— 不得回退成无 color（灰）', () => {
    /**
     * ⚠️ 变异 M4 第一版无牙（如实登记）：把 `traePromotionCandidate` 里的
     *   `color: BADGE_COLOR_DISCOUNT` 删掉后**没有任何用例变红** ——
     *   因为上一条只测**常量本身**，没测**真实候选的产出**。
     *
     * ⇒ 必须跑真实生成器，用它的产物断言 tone。
     */
    const cand = traePromotionCandidate(
      {
        beforeRate: 0.12,
        rate: 0.06,
        discountPercent: 50,
        timeZone: 'Asia/Shanghai',
        windows: [{ startMinute: 0, endMinute: 540, weekdays: [1, 2, 3, 4, 5] }],
        windowsDeclared: true,
      },
      'deepseek-v4.1-flash',
      'Asia/Shanghai',
    )
    expect(cand, '闲时折扣候选必须生成').toBeDefined()
    expect(
      promotionTone(cand!),
      '★★★ 闲时折扣必须是 info（蓝）—— 不给 color 会落灰，与「一般」撞色',
    ).toBe('info')
  })

  it('★★★ hover 不得出现具体会员等级名（映射未取证）', () => {
    const p = traeMemberOnlyCandidate([5, 1, 2, 3, 100], 'x', isTraeMemberOnly)
    const hover = JSON.stringify(p!.hover ?? {})
    for (const tier of ['Lite', 'Pro', 'Ultra', 'Pro+', 'Express']) {
      expect(
        hover,
        `★★★ hover 不得写「${tier}」—— identity 数字到等级的映射未取证，编了会误导用户升级错档`,
      ).not.toContain(tier)
    }
  })

  it('★★ 含 0 的模型不产候选', () => {
    expect(traeMemberOnlyCandidate([0, 5, 1, 2, 3, 100], 'x', isTraeMemberOnly)).toBeUndefined()
  })

  it('★★ undefined / 空 modelId 不产候选', () => {
    expect(traeMemberOnlyCandidate(undefined, 'x', isTraeMemberOnly)).toBeUndefined()
    expect(traeMemberOnlyCandidate([5], '', isTraeMemberOnly)).toBeUndefined()
  })

  it('★★ 是常驻属性，不是时间窗口活动', () => {
    const p = traeMemberOnlyCandidate([5], 'x', isTraeMemberOnly)
    expect(p!.timeDeclared).toBe(false)
    expect(p!.standingEligible).toBe(true)
  })
})

describe('★★★ 接线守卫（源码级）', () => {
  const SRC = readFileSync(resolve(process.cwd(), 'src/trae-adapter.ts'), 'utf8')
  const TRAE_SRC = readFileSync(resolve(process.cwd(), 'src/trae.ts'), 'utf8')

  it('★★★ 目录解析必须把 identityList 带进 TraeRemoteModel', () => {
    expect(TRAE_SRC, '★★★ readIdentityList 必须被调用并落进模型条目').toMatch(
      /identityList\s*=\s*readIdentityList\(entry\)/,
    )
    expect(TRAE_SRC, '★★ 必须以可选字段形式挂上').toMatch(/identityList === undefined \? \{\} : \{ identityList \}/)
  })

  it('★★★ 候选索引必须同时处理两类徽标', () => {
    expect(SRC, '★★★ traeMemberOnlyCandidate 必须接线').toContain('traeMemberOnlyCandidate(')
    expect(SRC, '★★ 必须传 isTraeMemberOnly 判据').toContain('isTraeMemberOnly')
  })

  it('★★★ 解除 member/subsidy 屏蔽（官方客户端会显示这类折扣）', () => {
    /**
     * ⚠️ 改前这里 `return undefined`，把 `off_peak_member_discount_18_9`（6 条）
     * 整支丢掉。而用户截图里 `DeepSeek-V4.1-Flash 闲时折扣 0.06x` **正常显示**，
     * 该模型正是这一支 ⇒ 屏蔽导致确定的信息缺失。
     */
    expect(
      TRAE_SRC,
      '★★★ 不得再把 member/subsidy 子键直接 return undefined',
    ).not.toMatch(/if \(subKey !== undefined && \/member\|subsidy\/i\.test\(subKey\)\) return undefined/)
  })
})
