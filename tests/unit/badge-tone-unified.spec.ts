/**
 * ★★★ **全局统一的徽标配色**（2026-12-07 用户定案，方案 A）。
 *
 * ## 判定维度 = 「免费账号能不能用 / 该不该现在用」
 *
 * 用户原话：
 * > 「我基本都是免费账号使用的，所以红用于订阅优先 / 会员专属 / Pro Only 等
 * >  warning，绿色用于限时免费 / 免费 / Free now / 限免等提醒我优先使用，
 * >  蓝色用于夜间折扣 / 闲时折扣 / 限时折扣 / 折扣 / 错峰使用等提示，
 * >  其他无法分类就使用灰」
 *
 * | 颜色 | tone | 语义 | 用户动作 |
 * |---|---|---|---|
 * | 🔴 | `warning` | 等级门槛，**我用不了** | 忽略 / 换号 |
 * | 🟢 | `success` | **现在免费用** | 立刻优先用 |
 * | 🔵 | `info` | 有折扣，值得留意 | 有需要时用 |
 * | ⚪ | `neutral` | 无法分类 | 无提示 |
 *
 * ## 本文件守的三件事
 *
 * | # | 不变量 |
 * |---|---|
 * | 1 | 三类文案 → 三色，方向互斥（红=别选、绿=快选、蓝=打折）|
 * | 2 | **对话框选择器与模型弹窗共用同一个入口**（颜色一致）|
 * | 3 | 认不出的文案落灰，**不替上游发明** |
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  promotionTone,
  toneByLabel,
  type ModelPromotion,
} from '../../src/model-promotions.js'

const ROOT = join(import.meta.dirname, '../..')
const LABEL = readFileSync(join(ROOT, 'plugin-src/client/model-label.js'), 'utf8')
const TOOLTIP = readFileSync(join(ROOT, 'src/promotion-tooltip.ts'), 'utf8')
const ADAPTER = readFileSync(join(ROOT, 'src/buddy-adapter.ts'), 'utf8')

const promo = (label: string, color?: string): ModelPromotion => ({
  id: 'x',
  source: 'promotion',
  modelIds: ['x'],
  badge: color === undefined ? { label } : { label, color },
  timeDeclared: false,
  standingEligible: true,
  priority: 0,
})

describe('★★★ 三类文案 → 三色（免费账号视角）', () => {
  it('★★★ 等级门槛 → **红（warning）**：免费账号用不了', () => {
    for (const label of ['订阅优先', '会员专属', 'Pro Only', '会员限时折扣']) {
      expect(promotionTone(promo(label)), label + ' 应落 warning').toBe('warning')
    }
    /** 反向对照：等级必须**不是**绿（那是免费的意思，会误导用户去选）。 */
    for (const label of ['订阅优先', '会员专属']) {
      expect(promotionTone(promo(label)), label + ' 绝不能是绿').not.toBe('success')
    }
  })

  it('★★★ 免费类 → **绿（success）**：最该冲的', () => {
    for (const label of ['限时免费', '免费', 'Free now', '限免']) {
      expect(promotionTone(promo(label)), label + ' 应落 success').toBe('success')
    }
  })

  it('★★★ 折扣类 → **蓝（info）**：打折值得留意', () => {
    for (const label of ['夜间折扣', '闲时折扣', '限时折扣', '限时折扣至11月22日', '折扣', '错峰使用']) {
      expect(promotionTone(promo(label)), label + ' 应落 info').toBe('info')
    }
  })

  it('★★★ 认不出的文案 + 无 color ⇒ 灰（不替上游发明）', () => {
    /**
     * ⚠️ **2026-12-08 改样本**：原来这里用「全新上线」当「认不出」的样本，
     *    但用户同日新增了**「上新类」**（`accent: 'fresh'` → 橙色）⇒
     *    「全新上线」现在**认得出**（归上新类），不能再当反例。
     *    ⇒ 换成真正无分类痕迹的文案。
     */
    expect(promotionTone(promo('系统维护'))).toBe('neutral')
    expect(toneByLabel(promo('系统维护'))).toBeUndefined()
  })

  it('★★★ 语义优先于上游 hex（同一文案不受 hex 漂移影响）', () => {
    /**
     * 实测：同一「夜间折扣」官方快照给绿 `#009273`、当前 live 给蓝 `#1E90FF`。
     * 按 hex 判会一个绿一个蓝 ⇒ 必须语义优先。
     */
    expect(promotionTone(promo('夜间折扣', '#009273'))).toBe('info')
    expect(promotionTone(promo('夜间折扣', '#1E90FF'))).toBe('info')
    expect(promotionTone(promo('限时免费', '#009273'))).toBe('success')
    expect(promotionTone(promo('限时免费', '#FF0000'))).toBe('success')
  })

  it('★★★ 「会员限时折扣」这类混合文案 → **红**（先报「我用不了」）', () => {
    /**
     * ⚠️ 这条守**规则顺序**：等级判据必须在折扣之前。若顺序反了，
     *    混合文案会落蓝（「有折扣」），用户会以为自己能用。
     */
    expect(toneByLabel(promo('会员限时折扣'))).toBe('warning')
  })
})

describe('★★★ 两处渲染点共用同一入口（颜色一致）', () => {
  it('★★★ 对话框模型选择器用 `promotionTone`，不再内联上游 hex', () => {
    /**
     * ⚠️ 改前是 `data-tone: 'upstream'` + `style: { color: promotionChipColor(...) }`
     * ⇒ 与模型弹窗的 tone 枚举不一致（用户报障「两者颜色不一致」）。
     */
    expect(LABEL, '★★★ 必须用语义 tone').toContain('promotionTone(selected)')
    expect(LABEL, '★★ 不得再内联上游 hex 上色').not.toContain('style: { color, borderColor: color }')
    expect(LABEL, '★★ 不得再画 untolerated 的 upstream tone').not.toMatch(/'data-tone':\s*'upstream'/)
  })

  it('★★★ 模型弹窗用的后端 tone 来自同一个 `promotionTone`', () => {
    /** 弹窗的 tone 由服务端算（`buddyModelBadge` → `promotionBadgeFor` → `promotionTone`）。 */
    expect(ADAPTER, '★ 装配层必须走 promotionBadgeFor').toContain('buddyModelBadge')
    expect(
      TOOLTIP,
      '★★ promotion-tooltip 必须把同一个 promotionTone 透出给客户端',
    ).toMatch(/export \{ promotionTone \} from '\.\/model-promotions\.js'/)
  })
})
