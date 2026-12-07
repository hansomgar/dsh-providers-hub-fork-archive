/**
 * ★★★ **对话框模型选择器徽标的颜色必须真的生效**（2026-12-07 用户报障修复）。
 *
 * ## 用户报障
 *
 * > 「好好排查验证一下，现在列表根本没有颜色呀」
 *
 * 截图：chip 有边框占位，但文字与背景**都没有颜色**。
 *
 * ## 根因：CSS 变量名写错（宿主没有那三个变量）
 *
 * `.dim-jh-modelPromoChip[data-tone='...']` 写的是
 * `--dsw-alias-status-info / -success / -warning`，而宿主 asar 实测：
 *
 * | 变量 | 宿主出现次数 |
 * |---|---|
 * | `--dsw-alias-status-success` | **0** ❌ |
 * | `--dsw-alias-state-success-primary` | 101 ✅ |
 *
 * ⇒ `var()` 解析不到 ⇒ 属性整条失效 ⇒ 回落继承色（与父元素同色 = 看不见）。
 *
 * ⚠️ 为什么 `neutral` 一直正常：它用 `--dsw-alias-label-secondary`，宿主**有**。
 *    这也是「只坏三档」的原因 —— 容易误判成「CSS 没加载」。
 *
 * ## 为什么两处颜色不一致过
 *
 * | 位置 | 类 | 颜色来源 |
 * |---|---|---|
 * | 供应商模型弹窗 | `.dim-jh-modelPromoBadge` | **硬编码 hex** ⇒ 一直正常 |
 * | 对话框选择器 | `.dim-jh-modelPromoChip` | **变量**（写错名）⇒ 全失效 |
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '../..')
const STYLES = readFileSync(join(ROOT, 'plugin-src/client/jet-hub-styles.js'), 'utf8')

/**
 * 取某条选择器的规则体。
 * ⚠️ 必须剥注释：本文件是 JS 模板字符串，注释里**故意**引用了错误变量名
 *    （用于记录根因），不剥会让「不得出现 status-*」那条断言假红。
 */
function ruleOf(selector: string): string {
  const at = STYLES.indexOf(selector)
  expect(at, '锚点失效：' + selector).toBeGreaterThan(0)
  const end = STYLES.indexOf('}', at)
  return STYLES.slice(at, end)
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 去掉所有注释后的整份 CSS（用于全局断言）。 */
const CSS_NO_COMMENTS = STYLES
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

describe('★★★ chip 四档颜色必须真的生效', () => {
  it('★★★ 不得出现宿主不存在的 `--dsw-alias-status-*` 变量', () => {
    /**
     * ⚠️⚠️ 这条是本次缺陷的直接守卫：宿主里那三个变量**出现 0 次**，
     *    写它们等于把整条颜色属性作废。
     */
    const offenders = CSS_NO_COMMENTS.match(/--dsw-alias-status-[a-z-]+/g) ?? []
    expect(
      offenders,
      '★★★ 宿主没有 --dsw-alias-status-* 变量（实测 0 次）⇒ 用了就整条颜色失效',
    ).toEqual([])
  })

  it('★★★ 四档都必须有**具体颜色值**（不接受只有变量名）', () => {
    /**
     * ⚠️ 只写 `var(--x)` 而没有兜底：变量一旦缺失就整条作废。
     *    ⇒ 每档的 `color` 必须是 `var(..., #hex)` 形式。
     */
    for (const tone of ['neutral', 'success', 'warning', 'info']) {
      const rule = ruleOf(`.dim-jh-modelPromoChip[data-tone='${tone}']`)
      expect(rule, `★★ ${tone} 档必须有 color`).toContain('color:')
      expect(
        rule,
        `★★★ ${tone} 档的 color 必须带 hex 兜底（变量缺失时仍可见）`,
      ).toMatch(/color:\s*var\([^)]*,\s*#[0-9a-f]{3,8}\)/i)
    }
  })

  it('★★★ 与供应商弹窗用**同一组色值**（用户要求两处一致）', () => {
    /**
     * 弹窗 `.dim-jh-modelPromoBadge` 用硬编码 hex，一直是正常的参照物。
     * 选择器必须与它同色，否则「两处颜色不一致」会重现。
     */
    const badge = {
      success: ruleOf('.dim-jh-modelPromoBadge[data-tone="success"]'),
      warning: ruleOf('.dim-jh-modelPromoBadge[data-tone="warning"]'),
      info: ruleOf('.dim-jh-modelPromoBadge[data-tone="info"]'),
    }
    const chip = {
      success: ruleOf(".dim-jh-modelPromoChip[data-tone='success']"),
      warning: ruleOf(".dim-jh-modelPromoChip[data-tone='warning']"),
      info: ruleOf(".dim-jh-modelPromoChip[data-tone='info']"),
    }
    const hexOf = (s: string): string | undefined => (/#[0-9a-f]{6}/i.exec(s) ?? [])[0]?.toLowerCase()
    for (const tone of ['success', 'warning', 'info'] as const) {
      expect(
        hexOf(chip[tone]),
        '★★★ chip 与 badge 的 ' + tone + ' 档必须同色（' + hexOf(badge[tone]) + '）',
      ).toBe(hexOf(badge[tone]))
    }
  })

  it('★★ neutral 档用 label-secondary（宿主确有的变量）', () => {
    const rule = ruleOf(".dim-jh-modelPromoChip[data-tone='neutral']")
    expect(rule).toContain('--dsw-alias-label-secondary')
  })
})

describe('★★★ token 选择必须对（不能只看「有颜色」）', () => {
  /**
   * ## 用户第二次报障
   *
   * > 「怎么颜色不对呀？你之前不是说宿主不支持橙色吗？现在怎么有橙色了。
   * >  然后颜色也不是红色跟蓝色呀」
   *
   * 根因：**变量名对了，但 token 选错了**。宿主 asar 里的真实指向：
   *
   * | token | 指向 | 色值 | 视觉 |
   * |---|---|---|---|
   * | state-success-primary | static-green-500 | #22c55e | 绿 |
   * | **state-warn-primary** | **static-amber-500** | **#f59e0b** | **琥珀橙** |
   * | state-error-primary | static-red-600 | #ec1313 | 红 |
   * | state-business-primary | static-deepseek-500 | #4176e6 | 蓝 |
   *
   * ⇒ 「有颜色」不等于「颜色对」：`state-warn-primary` 名字像警告色，
   *   实际是**琥珀橙**。红色必须用 `state-error-primary`。
   */
  it('★★★ warning 档必须用 state-error-primary（红），不得用 state-warn-primary（琥珀）', () => {
    const rule = ruleOf(".dim-jh-modelPromoChip[data-tone='warning']")
    expect(
      rule,
      '★★★ state-warn-primary = static-amber-500 #f59e0b，是橙色不是红色（用户报障）',
    ).not.toContain('--dsw-alias-state-warn-primary')
    expect(
      rule,
      '★★★ 红色必须用 state-error-primary（= static-red-600 #ec1313）',
    ).toContain('--dsw-alias-state-error-primary')
  })

  it('★★★ info 档必须用 state-business-primary（蓝）', () => {
    const rule = ruleOf(".dim-jh-modelPromoChip[data-tone='info']")
    expect(rule).toContain('--dsw-alias-state-business-primary')
    /** 反向：不得用琥珀（那是 warning 的坑）。 */
    expect(rule).not.toContain('--dsw-alias-state-warn')
  })

  it('★★★ success 档必须用 state-success-primary（绿）', () => {
    const rule = ruleOf(".dim-jh-modelPromoChip[data-tone='success']")
    expect(rule).toContain('--dsw-alias-state-success-primary')
    /**
     * ⚠️ **反向断言必留**：只断言「含正确的 token」是**无牙**的 ——
     *    把 token 换成红色而**保留**原字符串里的 success 字样时打不中（变异实测）。
     *    ⇒ 必须同时断言「不含其它三色 token」。
     */
    for (const wrong of ['state-error-primary', 'state-warn-primary', 'state-business-primary']) {
      expect(rule, '★★ success 档不得用 ' + wrong).not.toContain(wrong)
    }
  })

  it('★★★ 全部 chip 规则里不得出现 state-warn-primary（那会画成橙色）', () => {
    /**
     * ⚠️ 这条是**全局**判据：只要 chip 相关规则里出现 state-warn-primary，
     *    就一定有某一档会画成琥珀橙。
     */
    const chipRules = CSS_NO_COMMENTS.split('\n')
      .filter((l) => /modelPromoChip/.test(l))
      .join('\n')
    expect(
      chipRules,
      '★★★ chip 不得用 state-warn-primary（= static-amber-500 #f59e0b 琥珀橙）',
    ).not.toContain('--dsw-alias-state-warn-primary')
  })
})

describe('★★★ 反证：记录「为什么只坏三档」', () => {
  it('★★★ neutral 用的变量宿主有，其余三个没有（这是缺陷被误判的原因）', () => {
    /**
     * 这条不是在测代码，是把**诊断结论**钉在测试里：
     * `neutral` 正常 ⇒ 很容易误判成「CSS 没加载」，从而去查别的地方。
     */
    expect(ruleOf(".dim-jh-modelPromoChip[data-tone='neutral']")).toContain('--dsw-alias-label-secondary')
    for (const tone of ['success', 'warning', 'info']) {
      expect(
        ruleOf(`.dim-jh-modelPromoChip[data-tone='${tone}']`),
        '★ 这三档曾用宿主不存在的 status-* 变量',
      ).not.toContain('--dsw-alias-status-')
    }
  })
})
