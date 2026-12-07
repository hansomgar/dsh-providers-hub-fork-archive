/**
 * ★★★ 入口条件守卫：三家自建选号在「未锁定 + 开关开」时都必须进入八档编排。
 *
 * codearts 曾因 `if (permanentLocked)` 导致循环开关成为死代码。
 * 本文件把三家的入口判据**逐字钉住**，任何人把条件写回「只在锁定时」都会红。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../..')
const INDEX = readFileSync(join(ROOT, 'src/index.ts'), 'utf8')
  .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
  .replace(/\/\*[\s\S]*?\*\//g, '')

describe('★★★ 自建选号腿的入口条件', () => {
  it('★★★ codearts：锁定 OR 开关开（不得只写 permanentLocked）', () => {
    const at = INDEX.indexOf('const codeartsUseTieredSelection')
    expect(at, '锚点失效').toBeGreaterThan(0)
    const rhs = INDEX.slice(at, at + 300)
    expect(rhs, '★ 必须包含锁定判据').toContain("pool.permanentLocked('codearts')")
    expect(rhs, '★★★ 必须 OR 上循环开关（否则未锁定时开关成为死代码）').toMatch(
      /sameTierRoundRobin\?\.\('codearts'\)\s*===\s*true/,
    )
  })

  it('★★★ codearts：未锁定必须允许永久档', () => {
    /**
     * ⚠️ 不能全仓搜 `allowPermanent: !pool.permanentLocked` —— 它在 index.ts 里
     * 有 5 处（qwenworkintl 等），任一存在就让断言恒真（变异实测无牙）。
     * ⇒ 必须锚定在 **codearts 那一处**（`codeartsUseTieredSelection` 之后）。
     */
    const at = INDEX.indexOf('const codeartsUseTieredSelection')
    expect(at, '锚点失效').toBeGreaterThan(0)
    const body = INDEX.slice(at, at + 3000)
    expect(
      body,
      '★★ 未锁定时 allowPermanent 不能恒 false（否则长期/永久账号被误判不可用）',
    ).toContain('allowPermanent: !pool.permanentLocked')
    expect(
      body,
      '★★ 不得在 codearts 这一处写死 allowPermanent: false',
    ).not.toMatch(/allowPermanent:\s*false/)
  })

  it('★★★ officeace：八档选号不受 permanentLocked 单条件限制', () => {
    /**
     * officeace 的两条腿：
     * - 未锁定走 `resolveOfficeAceCredential`（直接 pickBuddyAccount）；
     * - 锁定走 `officeace-lock.ts` 的 `resolveByTier`（已修）。
     * 故 index.ts 里的 pickBuddyAccount **不能被 permanentLocked 罩住**。
     */
    const at = INDEX.indexOf('const resolveOfficeAceCredential')
    const end = INDEX.indexOf('const officeAceAdapter', at)
    expect(at).toBeGreaterThan(0)
    const body = INDEX.slice(at, end > at ? end : at + 14000)
    expect(body, '★ 必须有八档选号').toContain('officeaceBalanceSelector')
    /**
     * ⚠️ 反向：该函数体内**不得**存在「以 permanentLocked 为唯一条件」包裹
     *    pickBuddyAccount 的写法。
     */
    expect(
      /if\s*\(\s*pool\.permanentLocked\(OFFICEACE\.id\)\s*\)\s*\{[\s\S]{0,4000}pickBuddyAccount/.test(body),
      '★★★ 未锁定时也必须能进入八档选号（不得像 codearts 那样只在锁定时进入）',
    ).toBe(false)
  })

  it('★★★ qwenworkintl：同样不得只在锁定时进入', () => {
    const at = INDEX.indexOf('const slotsFor = async')
    const end = INDEX.indexOf('qwenworkintlAdapter', at)
    expect(at).toBeGreaterThan(0)
    const body = INDEX.slice(at, end > at ? end : at + 14000)
    expect(body, '★ 必须有八档选号').toContain('qwenworkintlBalanceSelector')
    expect(
      /if\s*\(\s*pool\.permanentLocked\(QWENWORK_INTL\.id\)\s*\)\s*\{[\s\S]{0,4000}pickBuddyAccount/.test(body),
      '★★★ 未锁定时也必须能进入八档选号',
    ).toBe(false)
  })

  it('★★★ resolver 腿：roundRobinEnabled 只看开关，不带锁定门槛', () => {
    const r = readFileSync(join(ROOT, 'src/credential-resolver.ts'), 'utf8')
      .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
      .replace(/\/\*[\s\S]*?\*\//g, '')
    const rrAt = r.indexOf('const roundRobinEnabled =')
    expect(rrAt).toBeGreaterThan(0)
    const line = r.slice(rrAt, r.indexOf('\n', rrAt))
    expect(line, '★★ 判据只能是开关 + 无显式起点').toContain('sameTierRoundRobin')
    expect(line, '★★★ 不得掺入 permanentLocked（那会让未锁定时失效）').not.toContain('permanentLocked')
  })

  it('★★★ 免费模型分支也必须传 sameTierRoundRobin（否则免费路径静默失效）', () => {
    /**
     * 2026-12-07 排查补漏：`plan.selector.select(freeCandidates, {...})` 原先
     * 只传 allowPermanent / strictManualOrder / 起点，**完全没传循环开关**
     * ⇒ 只要模型被判为免费，17 家 resolver 渠道的循环开关全部失效。
     */
    const r = readFileSync(join(ROOT, 'src/credential-resolver.ts'), 'utf8')
      .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
      .replace(/\/\*[\s\S]*?\*\//g, '')
    const at = r.indexOf('plan.selector.select(freeCandidates')
    expect(at, '免费分支锚点失效').toBeGreaterThan(0)
    const body = r.slice(at, at + 3400)
    expect(body, '★★★ 免费分支必须传 sameTierRoundRobin').toContain('sameTierRoundRobin: true')
    expect(body, '★★ 免费分支也要传 highestCreditFirst').toContain('highestCreditFirst: true')
  })

  it('★★★ 免费模型分支必须**推进游标**（否则固定同一个号）', () => {
    /**
     * 用户定案（2026-12-07）：
     * > 「免费模型在开启循环请求开关后，也是要循环换号的」
     *
     * ⚠️ 只传开关而不写游标 ⇒ `select()` 永远读不到上次用了谁
     * ⇒ 每次取档首 ⇒ 实测 A→A→A（固定）。
     * 实测对照：推进游标后 A→B→C→A。
     */
    const r = readFileSync(join(ROOT, 'src/credential-resolver.ts'), 'utf8')
      .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
      .replace(/\/\*[\s\S]*?\*\//g, '')
    const at = r.indexOf('plan.selector.select(freeCandidates')
    expect(at, '免费分支锚点失效').toBeGreaterThan(0)
    const body = r.slice(at, at + 3400)
    expect(
      body,
      '★★★ 免费分支选中后必须 setTierRoundRobinCursor 推进游标',
    ).toContain('setTierRoundRobinCursor')
    expect(body, '★ 必须用同一个 tier key').toContain('ROUND_ROBIN_TIER_KEY')
  })
})
