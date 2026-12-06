/**
 * ★★★ **同档次内循环请求 —— 持久化守卫**（2026-12-06 用户第二次报障后补）。
 *
 * ## 用户原话
 *
 * > 「qwenworkintl跟raccoon的工作正常了，但是officeace、astudio跟qodercn的
 * >  同档循环开关点击开启后保存，又重新打开档次窗口后，没有保存成功」
 *
 * ## 根因：`anyFieldPresent` 判据漏了布尔字段
 *
 * `AccountPool.setCreditWindow` 用 `anyFieldPresent` 区分两种语义：
 *
 * | `anyFieldPresent` | 语义 |
 * |---|---|
 * | `true` | 合并写入（缺席字段从 `existing` 继承）|
 * | `false` | 「恢复默认」⇒ 该分支**只处理 `subagent`** |
 *
 * 我加 `sameTierRoundRobin` 时**没有把它算进这条判据** ⇒ 用户「只拨开关」时
 * `anyFieldPresent === false` ⇒ 走进「恢复默认」分支 ⇒ 开关被**静默丢弃**
 *（零报错、界面正常、重开就是关的）。
 *
 * ## ⚠️⚠️ 为什么只有三家坏、两家好（这个线索是破案关键）
 *
 * | 渠道 | state.json 里原有 | 只拨开关时的 `anyFieldPresent` | 结果 |
 * |---|---|---|---|
 * | `qwenworkintl` / `raccoon` | 有 `windowDays`/`imminentDays` | `true`（`validWindow`）| ✅ 走合并分支，开关被写入 |
 * | `qodercn` / `astudio` / `officeace` | **只有 `subagent`** | `false` | ❌ 走「恢复默认」分支，开关丢失 |
 *
 * ⇒ 「同样的代码有的渠道好有的坏」这种形态，**先去看两边数据的差异**，
 *   而不是怀疑渠道相关代码 —— 本次差异就是「有没有配过窗口天数」。
 *
 * ## 这条判据的纪律（本文件的核心）
 *
 * **`CreditWindowSetting` 的每一个字段都必须在 `anyFieldPresent` 里出现一次。**
 * 漏任何一个，那个字段就变成「只在别的字段同时有改动时才存得进去」——
 * 一种极难发现的半失效状态。
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '../..')

function stripComments(code: string): string {
  return code
    .replace(/(^|[^:])\/\/[^\n]*/g, (_, prefix: string) => prefix)
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

const POOL = stripComments(readFileSync(join(ROOT, 'src/account-pool.ts'), 'utf8'))
const STORE = stripComments(readFileSync(join(ROOT, 'src/jet-hub-store.ts'), 'utf8'))
const RPC = stripComments(readFileSync(join(ROOT, 'src/jet-hub-rpc.ts'), 'utf8'))

/**
 * `CreditWindowSetting` 的全部字段 + 它在 `anyFieldPresent` 里对应的**局部布尔名**。
 *
 * ⚠️ 两类命名并存，别按字段原名去硬匹配（我第一版就那样，`windowDays` 之类
 * 永远匹配不到，因为那里写的是 `validWindow`）：
 *
 * | 字段 | 判据里的名字 |
 * |---|---|
 * | `windowDays` | `validWindow` |
 * | `imminentDays` | `validImminent` |
 * | `imminentFloor` / `expiringFloor` / `longTermFloor` | `validImminentFloor` 等 |
 * | `sameTierRoundRobin` | `validRoundRobin` |
 *
 * ⚠️ 加字段时必须同步这张表 —— 它会强制去三处判据里找对应名字。
 */
const CREDIT_WINDOW_FIELDS: ReadonlyArray<readonly [field: string, local: string]> = [
  ['windowDays', 'validWindow'],
  ['imminentDays', 'validImminent'],
  ['imminentFloor', 'validImminentFloor'],
  ['expiringFloor', 'validExpiringFloor'],
  ['longTermFloor', 'validLongTermFloor'],
  ['sameTierRoundRobin', 'validRoundRobin'],
  /** ★ 从当前档积分最高开始（2026-12-07）：同类布尔字段，三处判据都必须覆盖。 */
  ['highestCreditFirst', 'validHighestFirst'],
]

describe('★★★ 判据完整性：`anyFieldPresent` 必须覆盖每个字段', () => {
  it('★★★ `CreditWindowSetting` 的每个字段都在 `anyFieldPresent` 里出现', () => {
    /**
     * ⚠️⚠️ 这条是本轮报障的**直接守卫**。判据取 `const anyFieldPresent = …`
     * 到 `const next:` 为止的那段表达式，逐个字段检查它的**局部布尔名**。
     *
     * 漏哪个字段 ⇒ 那个字段变成「只在别的字段同时有改动时才存得进去」。
     */
    const at = POOL.indexOf('const anyFieldPresent =')
    expect(at, '锚点失效（anyFieldPresent 改名了？）').toBeGreaterThan(0)
    const exprEnd = POOL.indexOf('const next: CreditWindowMap', at)
    expect(exprEnd, '找不到表达式结尾').toBeGreaterThan(at)
    const expr = POOL.slice(at, exprEnd)

    const missing: string[] = []
    for (const [field, local] of CREDIT_WINDOW_FIELDS) {
      if (!expr.includes(local)) missing.push(`${field}（应为 ${local}）`)
    }
    expect(
      missing,
      '★★★ 这些字段没进 anyFieldPresent ⇒ 「只改它们」会被判成「恢复默认」'
      + '⇒ 值存不进去（2026-12-06 officeace/astudio/qodercn 开关存不进去就是这个）',
    ).toEqual([])
  })

  it('★★★ RPC 层的 `hasAnyWindowField` 也必须覆盖每个字段', () => {
    /**
     * 同一语义的**第二处判据**（`credits.window.set` 里）。它漏字段的后果是
     * `next` 恒 `undefined` ⇒ 与「恢复默认」同形 ⇒ 值被静默丢弃。
     *
     * ⚠️ 这一处用的是**字段原名**（`windowDays !== undefined` 这种），
     * 与上一处的局部布尔名不同 —— 两处形态不同是既有实现，别强行统一。
     */
    const at = RPC.indexOf('const hasAnyWindowField =')
    expect(at, '锚点失效').toBeGreaterThan(0)
    const exprEnd = RPC.indexOf('const next = hasAnyWindowField', at)
    expect(exprEnd).toBeGreaterThan(at)
    const expr = RPC.slice(at, exprEnd)

    const missing: string[] = []
    for (const [field] of CREDIT_WINDOW_FIELDS) {
      if (!expr.includes(field)) missing.push(field)
    }
    expect(missing, '★★★ RPC 的 hasAnyWindowField 漏了字段').toEqual([])
  })

  it('★★★ 客户端 `hasWindowFields` 同样要覆盖（第三处同义判据）', () => {
    const HUB = stripComments(readFileSync(join(ROOT, 'plugin-src/client/jet-hub.js'), 'utf8'))
    const at = HUB.indexOf('const hasWindowFields =')
    expect(at, '锚点失效').toBeGreaterThan(0)
    /** 该表达式跨约 5 行 */
    const expr = HUB.slice(at, at + 700)
    const missing: string[] = []
    for (const [field] of CREDIT_WINDOW_FIELDS) {
      if (!expr.includes(field)) missing.push(field)
    }
    expect(
      missing,
      '★★★ 客户端漏字段 ⇒ `window.set` 根本不发（用户看到「保存了但没生效」）',
    ).toEqual([])
  })
})

describe('★★★ 存储层：布尔字段的三态与保留', () => {
  it('★★★ `sanitizeCreditWindows` 只保留 `true`（`false` = 回到默认）', () => {
    expect(STORE, '★ 必须用 === true 而不是真值判断').toContain('sameTierRoundRobin === true')
    /**
     * ⚠️ 反向：不得写成 `? { sameTierRoundRobin: source.sameTierRoundRobin }`
     *（那会把 `false` 也落盘，虽无害但与「默认就是关」的口径不一致）。
     */
    expect(STORE).toContain('...(sameTierRoundRobin ? { sameTierRoundRobin: true } : {})')
  })

  it('★★★ 「只配了开关」是合法状态，不得被 sanitize 整条丢弃', () => {
    /**
     * `sanitizeCreditWindows` 里「所有字段都缺席 ⇒ 整条丢弃」那条判据，
     * 也必须包含 `sameTierRoundRobin` —— 否则「只拨开关 + 恢复默认窗口」
     * 的用户重启后设置**静默消失**。
     */
    const at = STORE.indexOf('if (\n      windowDays === undefined')
    const at2 = STORE.indexOf('windowDays === undefined && imminentDays === undefined', 0)
    const seg = STORE.slice(at2 < 0 ? at : at2, (at2 < 0 ? at : at2) + 500)
    expect(seg, '★★ 整条丢弃的判据里必须包含 sameTierRoundRobin').toContain('sameTierRoundRobin')
  })

  it('★★★ `setCreditWindow` 的布尔分支不得复用 `isNonNeg` 的 keep', () => {
    const at = POOL.indexOf("...keep('longTermFloor'")
    expect(at).toBeGreaterThan(0)
    const seg = POOL.slice(at, at + 1800)
    expect(seg, '★ 布尔字段要自己写一条 validRoundRobin').toContain('validRoundRobin')
  })

  it('★★ 清子代理时保留开关', () => {
    const at = POOL.indexOf('const rest: CreditWindowSetting')
    expect(at).toBeGreaterThan(0)
    expect(POOL.slice(at, at + 1400)).toContain('sameTierRoundRobin')
  })
})
