/**
 * ★★★ **「上新类」= 橙色**（2026-12-08 用户定案，方案 A：accent 投影）。
 *
 * ## 用户原话
 *
 * > 「把 qwenwork 的首发上线这种类型的徽标做成橙色的」
 * > 「我希望有一个上新类，就是橙色」
 *
 * ## 为什么不能只加一个 tone
 *
 * 宿主 `LlmModelBadgeTone` 是**闭合四值**（neutral / info / success / warning），
 * 已经全部占满：
 *
 * | 槽位 | 语义 | 颜色 |
 * |---|---|---|
 * | success | 免费 | 绿 |
 * | warning | 等级门槛 | 红 |
 * | info | 折扣 | 蓝 |
 * | neutral | 无法分类 | 灰 |
 *
 * ⇒ 橙色没有空位。而**改 warning 为橙色**会立刻回到「会员专属变橙色」那个报障。
 *
 * ## 方案：accent 是真相，tone 是投影
 *
 * ```
 * ACCENT_BY_LABEL（唯一判据，5 档）
 *    ├─→ CSS 用 data-accent 上色（含橙色）
 *    └─→ tone = toneForAccent(accent) 投影成宿主四值
 * ```
 *
 * ⇒ 拿到第 5 种颜色，**零 cast、不篡改宿主契约**。
 *
 * ## 本文件守的不变量
 *
 * | # | 不变量 |
 * |---|---|
 * | 1 | 「首发上线 / Now Live / 上新 / 新品」→ accent `fresh` → tone `neutral` |
 * | 2 | accent 是**唯一判据**：`toneByLabel` 必须是 accent 的投影（不自带表）|
 * | 3 | 前四类语义**不被染橙**（尤其 warning 仍是红）|
 * | 4 | 两处渲染点（选择器 chip / 弹窗 badge）都输出 `data-accent` |
 * | 5 | CSS 里 `fresh` 必须是橙色 `#f59e0b`，且规则在**样式表末尾**（顺序保证）|
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  accentByLabelText,
  promotionAccent,
  promotionTone,
  toneByLabel,
  toneForAccent,
  type ModelPromotion,
} from '../../src/model-promotions.js'

const ROOT = join(import.meta.dirname, '../..')
const STYLES = readFileSync(join(ROOT, 'plugin-src/client/jet-hub-styles.js'), 'utf8')
const LABEL = readFileSync(join(ROOT, 'plugin-src/client/model-label.js'), 'utf8')
const HUB = readFileSync(join(ROOT, 'plugin-src/client/jet-hub.js'), 'utf8')

const CSS = STYLES.replace(/\/\*[\s\S]*?\*\//g, '')

const promo = (label: string, labelEn?: string): ModelPromotion => ({
  id: 'x',
  source: 'promotion',
  modelIds: ['x'],
  badge: labelEn === undefined ? { label } : { label, labelEn },
  timeDeclared: false,
  standingEligible: true,
  priority: 0,
})

describe('★★★ 上新类 → accent fresh → tone neutral', () => {
  it('★★★ 「首发上线」（qwenwork 实测真实文案）→ fresh', () => {
    expect(promotionAccent(promo('首发上线'))).toBe('fresh')
  })

  it('★★★ 英文「Now Live」→ fresh', () => {
    expect(promotionAccent(promo('Now Live', 'Now Live'))).toBe('fresh')
    /** 只有 en 侧带 Now Live 也要认出（国际站形状）。 */
    expect(promotionAccent(promo('首发上线', 'Now Live'))).toBe('fresh')
    expect(accentByLabelText('Now Live')).toBe('fresh')
  })

  it('★★★ 「上新 / 新品 / 全新 / 新上线」都归 fresh（这才能叫「类」）', () => {
    for (const label of ['上新', '新品首发', '全新上架', '新上线', '首发']) {
      expect(promotionAccent(promo(label)), label).toBe('fresh')
    }
  })

  it('★★★ fresh 投影成 tone `neutral`（**不是** warning）', () => {
    /**
     * ⚠️ 若投影成 warning，宿主侧（将来若消费 tone）会把「上新」读成「警告」；
     *    而且我们的 warning 是红色，语义会串。
     */
    expect(toneForAccent('fresh')).toBe('neutral')
    expect(promotionTone(promo('首发上线'))).toBe('neutral')
  })
})

describe('★★★ accent 是唯一判据（tone 只是投影）', () => {
  it('★★★ 四档 accent 到 tone 的投影表逐条正确', () => {
    expect(toneForAccent('gate')).toBe('warning')
    expect(toneForAccent('free')).toBe('success')
    expect(toneForAccent('discount')).toBe('info')
    expect(toneForAccent('fresh')).toBe('neutral')
    expect(toneForAccent(undefined)).toBe('neutral')
  })

  it('★★★ `toneByLabel` 必须与「accent 再投影」逐格一致（不许自带第二张表）', () => {
    /**
     * ⚠️ 这是防「同一语义两套判据」的核心断言：如果哪天有人往
     *    `toneByLabel` 里又塞一个独立的正则表，这条就会抓到不一致。
     */
    const samples = [
      '订阅优先', '会员专属', 'Pro Only', '限时免费', '免费', 'Free now',
      '夜间折扣', '闲时折扣', '限时折扣', '错峰使用', '首发上线', 'Now Live',
      '上新', '官方推荐', '全新功能', '',
    ]
    for (const label of samples) {
      const viaAccent = (() => {
        const a = promotionAccent(promo(label))
        return a === undefined ? undefined : toneForAccent(a)
      })()
      expect(toneByLabel(promo(label)), label).toBe(viaAccent)
    }
  })

  it('★★★ 前四类语义不被染橙（warning 仍是红那档）', () => {
    /**
     * ⚠️ 回归防线：「会员专属变橙色」是本仓 2026-12-07 的真实报障。
     */
    expect(promotionAccent(promo('会员专属'))).toBe('gate')
    expect(promotionAccent(promo('订阅优先'))).toBe('gate')
    expect(promotionAccent(promo('限时免费'))).toBe('free')
    expect(promotionAccent(promo('夜间折扣'))).toBe('discount')
    /** 认不出的**不得**被判成 fresh（否则「官方推荐」也会变橙）。 */
    expect(promotionAccent(promo('官方推荐'))).toBeUndefined()
  })

  it('★★★ 混合文案优先报「可操作」的那一类（上新是兜底语义）', () => {
    /**
     * 上新放在表尾：前三类都是「该做点什么」，上新只是告知。
     */
    expect(promotionAccent(promo('首发限时折扣')), '折扣优先于上新').toBe('discount')
    expect(promotionAccent(promo('新用户限时免费')), '免费优先于上新').toBe('free')
    expect(promotionAccent(promo('会员新品专享')), '等级优先于上新').toBe('gate')
  })
})

describe('★★★ 两处渲染点都必须输出 data-accent', () => {
  it('★★★ 对话框选择器：腿 1（自家候选）带 data-accent', () => {
    expect(LABEL, '腿 1 必须写 data-accent').toMatch(/'data-accent':\s*accent/)
    expect(LABEL, '腿 1 用 promotionAccent（有候选对象）').toContain('promotionAccent(selected)')
  })

  it('★★★ 对话框选择器：腿 2（宿主 badge）也必须带 data-accent', () => {
    /**
     * ⚠️ 腿 2 只有 `badge.text`、没有候选对象 ⇒ 用文案入口。
     *    漏了它同一枚「首发上线」会在腿 1 橙、腿 2 灰。
     */
    expect(LABEL, '腿 2 必须写 data-accent').toMatch(/'data-accent':\s*hostAccent/)
    expect(LABEL, '腿 2 用文案入口').toContain('accentByLabelText(hostText)')
  })

  it('★★★ 模型弹窗（jet-hub.js）也带 data-accent', () => {
    expect(HUB, '弹窗徽标必须写 data-accent').toMatch(/'data-accent':\s*accent/)
    expect(HUB, '弹窗用文案入口').toContain('accentByLabelText(trimmed)')
  })
})

describe('★★★ CSS：fresh = 橙色，且顺序保证能覆盖 tone', () => {
  it('★★★ 两处都有 fresh 规则且**color 声明**是 #f59e0b', () => {
    /**
     * ⚠️⚠️ **必须取 `color:` 那一条**，不能只断言「规则里含 #f59e0b」——
     *    变异实测：把 `color: #f59e0b` 改成灰、保留 background 里的
     *    `#f59e0b`，弱断言**全绿**（那条无牙，已修）。
     */
    const bodyOf = (re: RegExp): string =>
      CSS.split('}').filter((r) => re.test(r)).join('}')
    const colorOf = (body: string): string | undefined =>
      (/color:\s*(#[0-9a-f]{6})/i.exec(body) ?? [])[1]?.toLowerCase()

    expect(colorOf(bodyOf(/modelPromoBadge\[data-accent=["']fresh["']\]/)), '弹窗徽标 color')
      .toBe('#f59e0b')
    expect(colorOf(bodyOf(/modelPromoChip\[data-accent=["']fresh["']\]/)), '对话框 chip color')
      .toBe('#f59e0b')
  })

  it('★★★ fresh 规则必须在**样式表末尾**（否则被同优先级的 data-tone 覆盖）', () => {
    /**
     * ## ⚠️ 这是实测抓到的真缺陷
     *
     * 第一版把 fresh 规则插在 badge 规则旁边（L1191），而 chip 的
     * `[data-tone='neutral']` 在 L4209 —— 同优先级（1 类 + 1 属性），
     * **后者胜** ⇒ chip 的橙色不生效（实测 chip 显示灰 #8f959e）。
     *
     * ⇒ 修法是把 accent 块搬到样式表末尾（所有 tone 规则之后）。
     *    本用例钉住这个**位置约束**，防止将来「顺手挪回去」。
     */
    const at = (sel: string): number => CSS.indexOf(sel)
    const freshChip = at(".dim-jh-modelPromoChip[data-accent='fresh']")
    const neutralChip = at(".dim-jh-modelPromoChip[data-tone='neutral']")
    expect(freshChip, 'fresh chip 规则必须存在').toBeGreaterThan(0)
    expect(neutralChip, 'neutral chip 规则必须存在').toBeGreaterThan(0)
    expect(freshChip, '★★★ fresh 必须在 neutral 之后（同优先级靠顺序取胜）')
      .toBeGreaterThan(neutralChip)

    const freshBadge = at('.dim-jh-modelPromoBadge[data-accent="fresh"]')
    const neutralBadge = at('.dim-jh-modelPromoBadge {')
    expect(freshBadge, 'fresh badge 规则必须存在').toBeGreaterThan(0)
    expect(freshBadge, '★★★ fresh badge 必须在基类之后').toBeGreaterThan(neutralBadge)
  })

  it('★★★ warning 仍是红（未被染橙）', () => {
    const rule = CSS.slice(
      CSS.indexOf(".dim-jh-modelPromoChip[data-tone='warning']"),
      CSS.indexOf('}', CSS.indexOf(".dim-jh-modelPromoChip[data-tone='warning']")),
    )
    expect(rule, '★★★ warning 必须还是红 #d93026，不能是橙').toMatch(/#d93026/i)
    expect(rule, '★★★ warning 不得是橙 #f59e0b').not.toMatch(/#f59e0b/i)
  })
})