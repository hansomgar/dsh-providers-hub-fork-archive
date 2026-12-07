/**
 * ★★★ **对话框模型选择器的 chip 必须与供应商模型弹窗逐字同色**
 * （2026-12-07 用户定案）。
 *
 * ## 用户原话
 *
 * > 「根本不对呀，之前 proonly 都不是这个绿色，红色也不是现在这个红色呀，
 * >  蓝色也不是现在这个蓝色呀，你能不能好好查找一下之前是如何显示颜色的，
 * >  **把之前显示颜色的抄过来**呀，你不要自己乱写了」
 *
 * ## 两次失败的历史（都记下来，别再走第三次）
 *
 * | 版本 | 做法 | 结果 |
 * |---|---|---|
 * | v1 | `var(--dsw-alias-status-success)` 等 | 宿主**没有**这些变量（asar 0 次）⇒ **四档全无颜色** |
 * | v2 | 改走宿主 `state-*` token | `state-warn-primary` 指向 `static-amber-500` **#f59e0b 琥珀** ⇒ 会员专属变橙、且与弹窗不同色 |
 * | **v3（现在）** | **直接抄弹窗的硬编码 hex** | ✅ 与弹窗逐字相同 |
 *
 * ## 判定基准 = 弹窗（`.dim-jh-modelPromoBadge`）
 *
 * 弹窗那套从上线起一直正常，是唯一的可信参照：
 *
 * | 档 | 色值 |
 * |---|---|
 * | success | `#009273` |
 * | warning | `#d93026` |
 * | info | `#2f7cf6` |
 *
 * ⚠️ 这偏离了本仓「语义色走主题变量」的一般纪律，但**用户明确要求与弹窗一致**，
 *    而弹窗本身就没走变量 ⇒ 两处必须同源，否则必然分叉（已分叉两次）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '../..')
const STYLES = readFileSync(join(ROOT, 'plugin-src/client/jet-hub-styles.js'), 'utf8')

/** 剥注释后的整份 CSS（注释里**故意**留着历史错误变量名用于记录）。 */
const CSS_NO_COMMENTS = STYLES
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

/** 取某条选择器的规则体（剥注释）。 */
function ruleOf(selector: string): string {
  const at = STYLES.indexOf(selector)
  expect(at, '锚点失效：' + selector).toBeGreaterThan(0)
  const end = STYLES.indexOf('}', at)
  return STYLES.slice(at, end).replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 规则里第一个 6 位 hex（小写）。 */
function hexOf(rule: string): string | undefined {
  return (/#[0-9a-f]{6}/i.exec(rule) ?? [])[0]?.toLowerCase()
}

const CHIP = "dim-jh-modelPromoChip[data-tone='"
const BADGE = 'dim-jh-modelPromoBadge[data-tone="'

describe('★★★ chip 与弹窗逐字同色（用户要求的唯一判据）', () => {
  for (const tone of ['success', 'warning', 'info']) {
    it('★★★ ' + tone + ' 档：chip 色值 === 弹窗色值', () => {
      const chip = hexOf(ruleOf(CHIP + tone + "']"))
      const badge = hexOf(ruleOf(BADGE + tone + '"]'))
      expect(badge, '弹窗缺 ' + tone + ' 色值（参照物没了）').toBeDefined()
      expect(
        chip,
        '★★★ ' + tone + ' 档必须与弹窗逐字同色（弹窗 = ' + badge + '）',
      ).toBe(badge)
    })
  }

  it('★★★ success = #009273 / warning = #d93026 / info = #2f7cf6', () => {
    /**
     * 把三个具体色值钉死：这是「抄过来」那三个值的回归防线。
     * ⚠️ 改色值必须同时改弹窗（否则上一条会红）—— 这正是想要的耦合。
     */
    expect(hexOf(ruleOf(CHIP + "success']")), 'success').toBe('#009273')
    expect(hexOf(ruleOf(CHIP + "warning']")), 'warning').toBe('#d93026')
    expect(hexOf(ruleOf(CHIP + "info']")), 'info').toBe('#2f7cf6')
  })
})

describe('★★★ 两次失败的做法都不得回潮', () => {
  it('★★★ 不得再用宿主不存在的 `--dsw-alias-status-*`（v1 缺陷）', () => {
    const offenders = CSS_NO_COMMENTS.match(/--dsw-alias-status-[a-z-]+/g) ?? []
    expect(
      offenders,
      '★★★ 宿主没有 --dsw-alias-status-*（asar 实测 0 次）⇒ 用了整条颜色失效',
    ).toEqual([])
  })

  it('★★★ chip 不得用 `state-warn-primary`（v2 缺陷：那是琥珀 #f59e0b）', () => {
    /**
     * ⚠️ `state-warn-primary` → `static-amber-500` = `#f59e0b`，是**橙色**。
     *    用户报障原话：「怎么有橙色了」。
     */
    const chipRules = CSS_NO_COMMENTS.split('}')
      .filter((r) => /modelPromoChip/.test(r))
      .join('}')
    expect(
      chipRules,
      '★★★ state-warn-primary 是琥珀橙，不是红',
    ).not.toContain('--dsw-alias-state-warn-primary')
  })

  it('★★★ chip 三档不得依赖任何 `state-*` token（必须纯 hex）', () => {
    /**
     * v3 的定案是**直接抄 hex**。若哪天有人把某档改回 token，就会再次与弹窗分叉
     * （弹窗是纯 hex，不受 token 改名影响）。
     */
    for (const tone of ['success', 'warning', 'info']) {
      const rule = ruleOf(CHIP + tone + "']")
      expect(
        rule,
        '★★★ ' + tone + ' 档必须直接写 hex（与弹窗同源），不得走 state-* token',
      ).not.toContain('--dsw-alias-state-')
    }
  })
})

describe('★★ neutral 档仍走 label-tertiary（与弹窗同款）', () => {
  it('★★ chip neutral 与 badge 默认色同源', () => {
    expect(ruleOf(CHIP + "neutral']")).toContain('--dsw-alias-label-tertiary')
    /** 弹窗基础规则用的也是它。 */
    expect(ruleOf('.dim-jh-modelPromoBadge {')).toContain('--dsw-alias-label-tertiary')
  })
})
