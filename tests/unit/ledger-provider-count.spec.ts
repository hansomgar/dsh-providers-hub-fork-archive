/**
 * ★★★ Token 用量页：供应商行「账号数 + 总请求次数」（2026-12-07）。
 *
 * ## 用户需求
 *
 * - 供应商名字后面显示**账号个数**，样式选**方案 A**（中性灰底小胶囊）；
 * - 同一行右侧统计文字里加上**总请求次数**。
 *
 * ## 口径（用户确认）
 *
 * 账号数 = **本统计周期内有用量记录的账号数**（= `providerRow.accounts.length`，
 * 也正是该行下方展开的账号行数），不是账号池里的启用总数。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  providerAccountCountText,
  providerRequestCountText,
} from '../../plugin-src/client/token-ledger-panel.js'

const ROOT = join(import.meta.dirname, '../..')
const HUB = readFileSync(join(ROOT, 'plugin-src/client/jet-hub.js'), 'utf8')
const STYLES = readFileSync(join(ROOT, 'plugin-src/client/jet-hub-styles.js'), 'utf8')

describe('★★★ providerAccountCountText：账号数文案', () => {
  it('★★★ 按 accounts.length 计数（本期有用量的账号）', () => {
    expect(providerAccountCountText({ accounts: [{}, {}, {}, {}] })).toBe('4 个账号')
    expect(providerAccountCountText({ accounts: [{}] })).toBe('1 个账号')
  })

  it('★★ 0 个账号 ⇒ 空串（不渲染胶囊）', () => {
    expect(providerAccountCountText({ accounts: [] })).toBe('')
    expect(providerAccountCountText({})).toBe('')
    expect(providerAccountCountText(undefined)).toBe('')
  })

  it('★★ 脏数据不得抛错', () => {
    expect(providerAccountCountText({ accounts: null })).toBe('')
    expect(providerAccountCountText({ accounts: 'abc' })).toBe('')
  })
})

describe('★★★ providerRequestCountText：总请求次数文案', () => {
  it('★★★ 读 totals.requests（provider 级合计）', () => {
    expect(providerRequestCountText({ totals: { requests: 11 } })).toBe('11 次')
    expect(providerRequestCountText({ totals: { requests: 1 } })).toBe('1 次')
  })

  it('★★ 0 / 缺失 / 非法 ⇒ 0 次（不出现 NaN）', () => {
    expect(providerRequestCountText({ totals: { requests: 0 } })).toBe('0 次')
    expect(providerRequestCountText({ totals: {} })).toBe('0 次')
    expect(providerRequestCountText({})).toBe('0 次')
    expect(providerRequestCountText({ totals: { requests: 'abc' } })).toBe('0 次')
    expect(providerRequestCountText({ totals: { requests: Number.NaN } })).toBe('0 次')
  })

  it('★★ 小数向下取整（请求数必须是整数）', () => {
    expect(providerRequestCountText({ totals: { requests: 11.9 } })).toBe('11 次')
  })
})

describe('★★★ 接线：两处 provider 渲染点都要有', () => {
  it('★★★ 实时汇总卡 + 历史日树都渲染账号数胶囊与请求次数', () => {
    /**
     * ⚠️ 本仓有**两处** providerHead 渲染（实时汇总 / 历史日树），
     *    历史上多次分叉（类名、单账号判据都各错过一次）⇒ 必须都查。
     */
    const count = (HUB.match(/dim-jh-ledgerProviderCount/g) ?? []).length
    const req = (HUB.match(/dim-jh-ledgerProviderReq/g) ?? []).length
    expect(count, '★★ 两处渲染点都要有账号数胶囊').toBe(2)
    expect(req, '★★ 两处渲染点都要有请求次数').toBe(2)
  })

  it('★★★ 必须用纯函数取文案（不许在 JSX 里手写）', () => {
    expect(HUB).toContain('providerAccountCountText(providerRow)')
    expect(HUB).toContain('providerRequestCountText(providerRow)')
  })

  it('★★★ 样式：方案 A 的中性胶囊 + 请求次数 tertiary', () => {
    expect(STYLES).toContain('.dim-jh-ledgerProviderCount')
    expect(STYLES).toContain('.dim-jh-ledgerProviderReq')
    /** 胶囊必须是灰底（label-primary 混色），不能用蓝色 —— 会与账号层抢层级。 */
    const at = STYLES.indexOf('.dim-jh-ledgerProviderCount {')
    const body = STYLES.slice(at, STYLES.indexOf('}', at) + 1)
    expect(body, '★★ 用 label-primary 混色（中性灰）').toContain('--dsw-alias-label-primary')
    expect(body, '★★ 不得用深蓝（账号层语义）').not.toContain('--dsw-static-deepseek-450')
    expect(body, '★★ 必须白底不换行').toContain('white-space: nowrap')
  })
})
