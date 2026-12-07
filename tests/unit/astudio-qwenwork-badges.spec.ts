/**
 * ★★★ **astudio / qwenworkintl 徽标接入**（2026-12-08 用户要求）。
 *
 * ## 背景：全量排查发现的 2 家漏接
 *
 * 用户要求「排查全部已启用供应商，看哪些上游支持徽标但插件没加」。
 * 实测 11 家里有 **2 家**上游确实下发徽标、而插件完全没读：
 *
 * | 供应商 | 上游字段 | 实测样本 |
 * |---|---|---|
 * | astudio | `badge`（**单数**，`{text:{en,'zh-CN'}}`）| `Spark-X2.6` = 官方推荐；`Spark-X2.6-Lite` = 限免 |
 * | qwenworkintl | `badges`（**数组**，`[{kind,labels}]`）| `MiniMax-M4` = 首发上线 |
 *
 * ## 本文件守的不变量
 *
 * | # | 不变量 |
 * |---|---|
 * | 1 | 两家都能把上游原文翻成 `ModelPromotion`（不丢文案、不编文案）|
 * | 2 | **颜色由全局 `TONE_BY_LABEL` 决定**，两家模块都**不自己定色** |
 * | 3 | 「官方推荐」「首发上线」落 **neutral 灰**（用户 2026-12-08 指定）|
 * | 4 | 「限免」落 **success 绿**（免费类，全局表既有规则）|
 * | 5 | 上游字段畸形/缺失 ⇒ **不抛、不产空徽标** |
 */
import { describe, expect, it } from 'vitest'
import {
  astudioPromotionCandidate,
} from '../../src/astudio-promotion.js'
import {
  qwenworkPromotionCandidates,
} from '../../src/qwenwork-promotion.js'
import { promotionBadgeFor, promotionTone } from '../../src/model-promotions.js'
/** ★ `raw` 缺失那一组用例直接测真实的转换函数（不只是纯函数）。 */
import { astudioCatalogToFallback } from '../../src/astudio.js'

/** 固定时刻（无时间窗的徽标不受它影响，但显式传更稳）。 */
const NOW = Date.parse('2026-12-08T12:00:00+08:00')

describe('★★★ astudio：「上游说了什么就画什么」', () => {
  it('★★★ 官方推荐（Exclusive）→ 文案双语保真，tone = neutral 灰', () => {
    /**
     * ⚠️ 用户 2026-12-08 明确指定：「官方推荐」用**灰色**。
     *    它不命中全局表的免费/折扣/等级任一类 ⇒ 落 neutral。
     */
    const p = astudioPromotionCandidate(
      { text: { en: 'Exclusive', 'zh-CN': '官方推荐' } },
      'spark-x2.6',
    )
    expect(p).toBeDefined()
    const badge = promotionBadgeFor([p!], NOW)
    expect(badge).toBeDefined()
    expect(badge!.text).toEqual({ en: 'Exclusive', zh: '官方推荐' })
    expect(badge!.tone, '★★★ 官方推荐 = 灰（用户指定）').toBe('neutral')
  })

  it('★★★ 限免（Free）→ tone = success 绿（免费类）', () => {
    const p = astudioPromotionCandidate(
      { text: { en: 'Free', 'zh-CN': '限免' } },
      'spark-x2.6-4b',
    )
    expect(p).toBeDefined()
    expect(promotionBadgeFor([p!], NOW)?.tone, '★★★ 限免 = 绿').toBe('success')
  })

  it('★★ 无 badge（上游给 null）⇒ 不产徽标', () => {
    expect(astudioPromotionCandidate(null, 'xopglm52')).toBeUndefined()
    expect(astudioPromotionCandidate(undefined, 'xopglm52')).toBeUndefined()
  })

  it('★★★ 文案读不出 ⇒ 丢弃，**不产空徽标**', () => {
    /**
     * ⚠️ 空文案会让宿主画一个**空胶囊**（比不画更难看，且用户无法归因）。
     */
    for (const bad of [{}, { text: null }, { text: {} }, { text: { zh: '   ' } }, { text: 42 }]) {
      expect(astudioPromotionCandidate(bad, 'm'), JSON.stringify(bad)).toBeUndefined()
    }
  })

  it('★★★ 上游形状畸形 ⇒ 不抛（丢一枚徽标远好过整轮目录报错）', () => {
    for (const weird of ['str', 42, true, [], [{ text: {} }]]) {
      expect(() => astudioPromotionCandidate(weird, 'm')).not.toThrow()
      expect(astudioPromotionCandidate(weird, 'm')).toBeUndefined()
    }
  })

  it('★★ modelId 为空 ⇒ 不产（没有归属的徽标无处可挂）', () => {
    expect(astudioPromotionCandidate({ text: { 'zh-CN': '限免' } }, '')).toBeUndefined()
  })
})

describe('★★★ qwenworkintl：数组形态', () => {
  it('★★★ 首发上线（Now Live）→ 双语保真，tone = neutral 灰', () => {
    const ps = qwenworkPromotionCandidates(
      [{ kind: 'promotion', labels: { en: 'Now Live', zh: '首发上线' } }],
      'minimax-m4',
    )
    expect(ps).toHaveLength(1)
    const badge = promotionBadgeFor(ps, NOW)
    expect(badge).toBeDefined()
    expect(badge!.text).toEqual({ en: 'Now Live', zh: '首发上线' })
    expect(badge!.tone, '★★★ 首发上线 = 灰').toBe('neutral')
  })

  it('★★ 无 badges / 空数组 / 非数组 ⇒ 空结果', () => {
    expect(qwenworkPromotionCandidates(undefined, 'm')).toEqual([])
    expect(qwenworkPromotionCandidates([], 'm')).toEqual([])
    expect(qwenworkPromotionCandidates('nope', 'm')).toEqual([])
    expect(qwenworkPromotionCandidates({ badges: [] }, 'm')).toEqual([])
  })

  it('★★★ **字符串**必须整体拒绝（数组校验不能退化成「只查 undefined」）', () => {
    /**
     * ⚠️ 这条是变异实测补的：把 `if (!Array.isArray(badges)) return []`
     *    弱化成 `if (badges === undefined) return []` 后，**原有 4 条全绿** ——
     *    因为后续 `for (let i = 0; i < badges.length; i++)` 对字符串也能跑，
     *    而 `'nope'[0]` 是字符 `'n'`（对象判断失败）⇒ 静默返回 `[]`。
     *
     * ⇒ 必须用**能被逐字符迭代出对象**的输入才抓得住？不能 —— 逐字符永远不是
     *    对象。所以这里改为**直接断言「字符串长度>0 时没有被当数组遍历」**
     *    这一语义无法从输出区分，只能靠**跨类型**的反向对照：
     *    用 `'{"length":1}'` 这类**有 length 且像数组**的输入
     *    （`String` 的 `length` 天生存在，故用**带 length 的对象**验证真数组判定）。
     */
    expect(qwenworkPromotionCandidates('nope', 'm')).toEqual([])
    expect(qwenworkPromotionCandidates('', 'm')).toEqual([])
    /** 带 `length` 的**非数组对象**必须被拒（`Array.isArray` 才挡得住它）。 */
    expect(qwenworkPromotionCandidates({ length: 1, 0: { labels: { zh: 'A' } } }, 'm')).toEqual([])
    /** 有 `length` 且 `length` 为数字的**伪数组**同样拒绝。 */
    expect(
      qwenworkPromotionCandidates(
        Object.assign(Object.create(null), { length: 1, 0: { labels: { zh: 'B' } } }),
        'm',
      ),
    ).toEqual([])
  })

  it('★★★ 数组里逐条翻译，文案读不出的那几条被跳过', () => {
    const ps = qwenworkPromotionCandidates(
      [
        { kind: 'promotion', labels: { zh: '首发上线' } },
        { kind: 'promotion', labels: {} },
        null,
        'str',
        { kind: 'tier', labels: { zh: '会员' } },
      ],
      'm',
    )
    expect(ps.map((p) => p.badge.label)).toEqual(['首发上线', '会员'])
  })

  it('★★★ 真实形状：`kind: promotion` 的优先级高于其它 kind', () => {
    /**
     * ⚠️ 与 buddy 的 `sortPromotions` 同语义：同类活动里 `promotion` 排前面。
     *    颜色**不受** kind 影响（那是文案的事）。
     */
    const ps = qwenworkPromotionCandidates(
      [
        { kind: 'tier', labels: { zh: '会员' } },
        { kind: 'promotion', labels: { zh: '首发上线' } },
      ],
      'm',
    )
    const promo = ps.find((p) => p.badge.label === '首发上线')!
    const tier = ps.find((p) => p.badge.label === '会员')!
    expect(promo.priority).toBeGreaterThan(tier.priority)
  })

  it('★★★ 每条的 id 唯一（同模型多条活动不得撞 id）', () => {
    const ps = qwenworkPromotionCandidates(
      [
        { kind: 'promotion', labels: { zh: 'A' } },
        { kind: 'promotion', labels: { zh: 'B' } },
      ],
      'm',
    )
    expect(new Set(ps.map((p) => p.id)).size).toBe(ps.length)
  })
})

describe('★★★ 两家都**不自己定色**（颜色统一由全局表决定）', () => {
  it('★★★ 产出的 ModelPromotion 里不得带 badge.color', () => {
    /**
     * ⚠️ 这是本仓复发过三次的缺陷形态（buddy 的 chip 因自定色与弹窗分叉）。
     *    ⇒ 断言「上游原文 → tone」的结果与 `promotionTone` 一致，
     *      而不是断言某个写死的 tone。
     */
    const cases: readonly { p: ReturnType<typeof astudioPromotionCandidate> | undefined }[] = [
      { p: astudioPromotionCandidate({ text: { 'zh-CN': '限免' } }, 'a') },
      { p: astudioPromotionCandidate({ text: { 'zh-CN': '官方推荐' } }, 'b') },
    ]
    for (const { p } of cases) {
      expect(p).toBeDefined()
      expect(p!.badge.color, '★★★ 不得自带 color').toBeUndefined()
      /** tone 必须能由全局表从**文案**推出来（证明走的是同一条路）。 */
      expect(promotionTone(p!), 'tone 必须与全局表同源').toBe(
        p!.badge.label.includes('免') ? 'success' : 'neutral',
      )
    }
  })

  it('★★ qwenwork 同样不带 color', () => {
    const ps = qwenworkPromotionCandidates(
      [{ kind: 'promotion', labels: { zh: '首发上线' } }],
      'm',
    )
    expect(ps[0]!.badge.color).toBeUndefined()
  })
})

describe('★★★ astudio：`raw` 缺失不得炸（这条曾让目录整个冻结）', () => {
  /**
   * ## 真实事故（2026-12-08，我自己的改动引入）
   *
   * 第一版 `astudioCatalogToFallback` 直接读 `model.raw.badge`。
   * 而单测替身 `remoteModel()` 构造的 `AstudioCatalogModel` **没有 `raw`**
   * ⇒ `TypeError` 被 `listModels` 外层的 `catch` 吞成「目录拉取失败」
   * ⇒ **静默回退兜底表**。
   *
   * 症状：`astudio-catalog-effort` 4 条 + `ikp8of-astudio-blacklist` 3 条
   * 共 **7 条用例变红**，报的都是「模型列表恒为 6 条兜底表」。
   *
   * ⚠️ 这正是本仓最怕的形态：**目录整个冻结、全仓零日志**。
   * ⇒ 本用例把「`raw` 缺失 / 非对象」这一格钉住。
   */
  it('★★★ raw 缺失 ⇒ 不抛，且不产生 badge 键', () => {
    /** 复刻单测替身的最小形状（**无 raw**）。 */
    const noRaw = {
      id: 'x',
      name: 'X',
      visibility: 'list',
      contextWindow: 1_000_000,
      inputModalities: ['text'],
    } as unknown as Parameters<typeof astudioCatalogToFallback>[0]
    expect(() => astudioCatalogToFallback(noRaw), '★★★ 不得抛（抛了目录会静默冻结）').not.toThrow()
    expect('badge' in astudioCatalogToFallback(noRaw), '★★ 无 raw ⇒ 不写 badge 键').toBe(false)
  })

  it('★★★ raw 非对象 / badge 缺失 ⇒ 同样不炸', () => {
    for (const raw of [null, undefined, 'str', 42, {}]) {
      const model = {
        id: 'x',
        name: 'X',
        visibility: 'list',
        contextWindow: 1,
        inputModalities: ['text'],
        raw,
      } as unknown as Parameters<typeof astudioCatalogToFallback>[0]
      expect(() => astudioCatalogToFallback(model), String(raw)).not.toThrow()
      expect('badge' in astudioCatalogToFallback(model), String(raw)).toBe(false)
    }
  })

  it('★★★ raw.badge 真的存在 ⇒ 必须透传（对照：不能一律丢掉）', () => {
    /**
     * ⚠️ 反向对照：只写「不抛」的用例是**无牙**的 —— 把整个 badge 透传
     *    删掉也全绿。必须同时断言「有 badge 时确实带出来」。
     */
    const withBadge = {
      id: 'spark-x2.6-4b',
      name: 'Spark-X2.6-Lite',
      visibility: 'list',
      contextWindow: 1,
      inputModalities: ['text'],
      raw: { badge: { text: { en: 'Free', 'zh-CN': '限免' } } },
    } as unknown as Parameters<typeof astudioCatalogToFallback>[0]
    const out = astudioCatalogToFallback(withBadge)
    expect(out.badge, '★★★ 上游真给了 badge ⇒ 必须带出来').toEqual({
      text: { en: 'Free', 'zh-CN': '限免' },
    })
  })
})

describe('★★ 常驻语义（无时间窗 ⇒ 不该被窗口判掉）', () => {
  it('★★★ 两家产出的都是常驻候选，任意时刻都在', () => {
    /**
     * ⚠️ 上游这两家都没给 `validUntil` ⇒ 不能按「活动窗口」处理，
     *    否则 `promotionBadgeFor` 会在窗口外把徽标判掉（凭空消失）。
     */
    const a = astudioPromotionCandidate({ text: { 'zh-CN': '限免' } }, 'x')!
    expect(a.timeDeclared).toBe(false)
    expect(a.standingEligible).toBe(true)
    /** 三个相差很远的时刻都必须在。 */
    for (const t of [0, NOW, NOW + 365 * 86_400_000]) {
      expect(promotionBadgeFor([a], t), new Date(t).toISOString()).toBeDefined()
    }
    const q = qwenworkPromotionCandidates([{ labels: { zh: '首发上线' } }], 'y')[0]!
    expect(q.timeDeclared).toBe(false)
    expect(q.standingEligible).toBe(true)
  })
})
