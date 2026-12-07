/**
 * ★★★ **全部弹窗必须有明显的窗体边界**（2026-12-08 用户定案，方案 A）。
 *
 * ## 用户原话
 *
 * > 「给供应商卡片中的全部弹窗（如模型弹窗）加上类似档位弹窗（已有）的窗体
 * >  边界描边效果，让它可以跟背景有一个明显的边界」
 *
 * ## 改前的状态：三处声明、两套值
 *
 * | 类 | border | box-shadow | 覆盖弹窗 |
 * |---|---|---|---|
 * | `.dim-jh-modal`（基类，14 个弹窗都用）| **无** | `0 16px 48px rgba(0,0,0,0.22)` | 14 |
 * | `.dim-jh-windowModal`（档位）| `1px border-l2` | `inset` 白 8% + `.38` | 1 |
 * | `.dim-jh-settingsModal`（设置）| `1px border-l2` | `inset` 白 8% + `.38` | 1 |
 *
 * ⇒ **12 个弹窗没有任何边界**（模型列表 / Token 用量 / 网关 / 分流设置 /
 *   订阅额度 / 导入 / 各种登录 / 供应商开关 / 百智云 / 豆包）。
 *
 * 浏览器实测（改前）：那些弹窗 `border-width: 0px`、`inset` 缺席，
 * 而 `--dsw-alias-bg-layer-1` 与面板背景色差极小 ⇒ 视觉上糊成一片。
 *
 * ## 方案 A 的做法
 *
 * 把「实边框 + 内描边 + 深阴影」**上提到基类声明一次**，并删掉
 * `windowModal` / `settingsModal` 里的重复声明。
 *
 * ## 本文件守的三件事
 *
 * | # | 不变量 |
 * |---|---|
 * | 1 | `.dim-jh-modal` 有 `1px border-l2` + `inset` 内描边 + `0.38` 外阴影 |
 * | 2 | **全仓只有一处**声明 inset 描边（防「三处声明」回潮）|
 * | 3 | 所有弹窗变体类**不覆盖** border / box-shadow（否则各自分叉）|
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '../..')
const STYLES = readFileSync(join(ROOT, 'plugin-src/client/jet-hub-styles.js'), 'utf8')

/**
 * ⚠️ **必须剥注释**：注释里**故意**引用了旧做法（含 `inset` / `border-l2`
 * 字样）用于记录根因；不剥会让「只有一处声明」那条断言假红。
 */
const CSS = STYLES
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

/** 取某选择器的规则体（剥注释）。 */
function ruleOf(selector: string): string {
  const at = CSS.indexOf(selector + ' {')
  expect(at, '锚点失效：' + selector).toBeGreaterThan(0)
  const open = CSS.indexOf('{', at)
  const close = CSS.indexOf('}', open)
  return CSS.slice(at, close + 1)
}

/** 所有「选择器 → 规则体」对（只看单层规则，够用）。 */
function allRules(): readonly { selector: string; body: string }[] {
  const out: { selector: string; body: string }[] = []
  for (const m of CSS.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    out.push({ selector: (m[1] ?? '').trim(), body: m[2] ?? '' })
  }
  return out
}

describe('★★★ 弹窗基类必须带三道边界保险', () => {
  it('★★★ `.dim-jh-modal` 有 1px 实边框（border-l2）', () => {
    /**
     * ⚠️ `border-l2` 是宿主真实 token（asar 实测 287 次），暗色主题下最可靠。
     */
    const rule = ruleOf('.dim-jh-modal')
    expect(rule).toMatch(/border:\s*1px solid var\(--dsw-alias-border-l2\)/)
  })

  it('★★★ `.dim-jh-modal` 有 inset 内描边（浅色主题的第二道保险）', () => {
    const rule = ruleOf('.dim-jh-modal')
    expect(rule, '★★ 必须有 inset 描边').toMatch(/box-shadow:[^;]*inset/)
    expect(rule, '★★ 内描边用 label-primary 8%').toMatch(
      /inset 0 0 0 1px color-mix\(in srgb, var\(--dsw-alias-label-primary, #fff\) 8%, transparent\)/,
    )
  })

  it('★★★ 外阴影必须是加深后的 0.38（与档位弹窗原值一致）', () => {
    /**
     * ⚠️ 改前基类是 `0.22`、档位弹窗是 `0.38`。方案 A 统一到 `0.38` ——
     *    阴影深浅也是「弹窗浮起」的信号，不统一就是「同一语义两套值」。
     */
    const rule = ruleOf('.dim-jh-modal')
    expect(rule).toMatch(/0 16px 48px rgba\(0, 0, 0, 0\.38\)/)
    expect(rule, '★ 不得残留旧的 0.22').not.toMatch(/rgba\(0, 0, 0, 0\.22\)/)
  })
})

describe('★★★ 只有一处声明（防「三处声明」回潮）', () => {
  it('★★★ 全仓含 inset 描边的弹窗规则**只能有一个**', () => {
    /**
     * ⚠️⚠️ 改前有三个候选（基类没有、windowModal 有、settingsModal 有）。
     *    本仓明令「同一语义多处声明」是失效形态 —— 漏一处就是
     *    「别人有边界、这个没有」。⇒ 必须收敛成 1 处。
     */
    const sites = allRules()
      .filter((r) => /modal/i.test(r.selector))
      .filter((r) => /box-shadow\s*:[^;]*inset/.test(r.body))
      .map((r) => r.selector)
    expect(sites, '★★★ inset 描边只能声明在一处（当前应为 .dim-jh-modal）').toEqual([
      '.dim-jh-modal',
    ])
  })

  it('★★★ 全仓声明 `border: 1px solid …border-l2` 的弹窗规则也只能有一个', () => {
    const sites = allRules()
      .filter((r) => /modal/i.test(r.selector))
      .filter((r) => /border\s*:\s*1px solid var\(--dsw-alias-border-l2\)/.test(r.body))
      .map((r) => r.selector)
    expect(sites, '★★★ 弹窗实边框只能声明在一处').toEqual(['.dim-jh-modal'])
  })

  it('★★★ 档位弹窗 / 设置弹窗**不得**再各写一份（已上提基类）', () => {
    /**
     * ⚠️ 这两处是改前的重复点。它们现在只该管「高度上限」等自身差异。
     */
    for (const sel of ['.dim-jh-windowModal', '.dim-jh-settingsModal']) {
      const rule = ruleOf(sel)
      expect(rule, sel + ' 不得再写 border').not.toMatch(/border\s*:\s*1px/)
      expect(rule, sel + ' 不得再写 inset 描边').not.toMatch(/inset/)
    }
  })
})

describe('★★★ 变体类不得覆盖边界（否则各自分叉）', () => {
  it('★★★ --ledger / gatewayModal / windowModal / settingsModal 都没覆盖 box-shadow 或 border', () => {
    /**
     * ⚠️ 变体类的职责是**宽高/内边距**，不是边界。覆盖了就又回到「逐个弹窗
     *    各写一份」的老路 —— 将来新变体漏了就是没边界。
     */
    for (const sel of [
      '.dim-jh-modal--ledger',
      '.dim-jh-gatewayModal',
      '.dim-jh-windowModal',
      '.dim-jh-settingsModal',
    ]) {
      /** 有些变体没有独立规则（gatewayModal），跳过而不是失败。 */
      if (!CSS.includes(sel + ' {')) continue
      const rule = ruleOf(sel)
      expect(rule, sel + ' 不得覆盖 box-shadow').not.toMatch(/box-shadow/)
      expect(rule, sel + ' 不得覆盖 border 简写').not.toMatch(/border\s*:\s*(?!0\b)/)
    }
  })
})

describe('★★★ 记录：改前那些弹窗确实没有边界（反证）', () => {
  it('★★ 档位弹窗的遮罩加深仍保留（它只对档位弹窗生效，不在本次范围）', () => {
    /**
     * ⚠️ 方案 A 只统一**窗体边界**，不动 `.dim-jh-modalOverlay:has(> .dim-jh-windowModal)`
     *    那条「更深的遮罩」—— 那是档位弹窗「全屏焦点」性质特有的。
     */
    expect(CSS).toMatch(/\.dim-jh-modalOverlay:has\(> \.dim-jh-windowModal\)/)
  })
})