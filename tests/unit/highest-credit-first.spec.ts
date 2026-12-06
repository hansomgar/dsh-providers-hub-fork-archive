/**
 * ★★★ **「从积分最高开始」子开关**（2026-12-07 用户要求）。
 *
 * ## 定案（用户逐条确认）
 *
 * 1. **比较口径 = 当前档次的那类积分**，不是总积分；
 * 2. **只决定首次起点**，之后仍按游标在同档循环；
 * 3. **子代理仍走随机**，不受本子开关影响。
 *
 * 本文件分别钉住：纯函数、四处接线、存储、UI 与子代理隔离。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buddyTierCreditOf,
  rankTopTierByCreditDesc,
  rotateWithinTopTier,
  type BuddyAccountBalance,
} from '../../src/buddy-balance-rank.js'

const ROOT = join(import.meta.dirname, '../..')
function strip(code: string): string {
  return code.replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p).replace(/\/\*[\s\S]*?\*\//g, '')
}
const INDEX = strip(readFileSync(join(ROOT, 'src/index.ts'), 'utf8'))
const RESOLVER = strip(readFileSync(join(ROOT, 'src/credential-resolver.ts'), 'utf8'))
const SELECTOR = strip(readFileSync(join(ROOT, 'src/buddy-balance-selector.ts'), 'utf8'))
const STORE = strip(readFileSync(join(ROOT, 'src/jet-hub-store.ts'), 'utf8'))
const POOL = strip(readFileSync(join(ROOT, 'src/account-pool.ts'), 'utf8'))
const RPC = strip(readFileSync(join(ROOT, 'src/jet-hub-rpc.ts'), 'utf8'))
const HUB = strip(readFileSync(join(ROOT, 'plugin-src/client/jet-hub.js'), 'utf8'))
const DIRTY = strip(readFileSync(join(ROOT, 'plugin-src/client/credit-window-ui.js'), 'utf8'))
const STYLES = readFileSync(join(ROOT, 'plugin-src/client/jet-hub-styles.js'), 'utf8')

type Account = BuddyAccountBalance & { id: string }
const acc = (
  id: string,
  b: { imminent?: number; expiring?: number; longTerm?: number; permanent?: number } = {},
): Account => ({
  id,
  expiringBalance: b.expiring ?? 0,
  imminentBalance: b.imminent ?? 0,
  longTermBalance: b.longTerm ?? 0,
  permanentBalance: b.permanent ?? 0,
}) as Account

const OPTS = { allowPermanent: true }

describe('★★★ 当前档次积分口径', () => {
  it('★★★ 临期档只比 imminent，不看永久积分', () => {
    expect(buddyTierCreditOf(acc('A', { imminent: 100, permanent: 9999 }), OPTS)).toBe(100)
    expect(buddyTierCreditOf(acc('B', { imminent: 200, permanent: 1 }), OPTS)).toBe(200)
  })

  it('★★★ 短期档比「纯短期」= expiring - imminent（母量含临期，必须减掉）', () => {
    /**
     * ⚠️ 用 imminent=0 才能落在短期档：`imminent > 0` 时 rank 是临期一/二档，
     * 不会到短期档（我第一版 imminent=5 + floor=10 实测返回 5 而非 95，
     * 正是这个原因）。
     */
    const opts = { ...OPTS, imminentFloor: 10 }
    expect(buddyTierCreditOf(acc('A', { expiring: 100, imminent: 0 }), opts)).toBe(100)
    /** 反向佐证：有临期时应按临期档计，而不是按短期计。 */
    expect(buddyTierCreditOf(acc('B', { expiring: 100, imminent: 5 }), opts)).toBe(5)
  })

  it('★★★ 长期档比 longTerm；永久档比 permanent', () => {
    expect(buddyTierCreditOf(acc('L', { longTerm: 300 }), OPTS)).toBe(300)
    expect(buddyTierCreditOf(acc('P', { permanent: 900 }), OPTS)).toBe(900)
  })

  it('★★ 不可用档返回 0，NaN/负数不污染比较', () => {
    expect(buddyTierCreditOf(acc('空'), OPTS)).toBe(0)
    expect(buddyTierCreditOf(acc('脏', { imminent: -10 }), OPTS)).toBe(0)
  })
})

describe('★★★ 首次从当前档积分最高起步，之后循环', () => {
  const POOL = [
    acc('A', { imminent: 100 }),
    acc('B', { imminent: 300 }),
    acc('C', { imminent: 200 }),
    acc('永久多', { permanent: 9999 }),
  ]

  it('★★★ 只把最高档按积分降序：B → C → A；永久多仍排最后', () => {
    expect(rankTopTierByCreditDesc(POOL, OPTS).map((x) => x.id)).toEqual([
      'B', 'C', 'A', '永久多',
    ])
  })

  it('★★★ 并列最高时保持手动顺序（稳定排序）', () => {
    const tied = [acc('先', { imminent: 300 }), acc('后', { imminent: 300 })]
    expect(rankTopTierByCreditDesc(tied, OPTS).map((x) => x.id)).toEqual(['先', '后'])
  })

  it('★★★ 首次最高之后，第二次按游标正常轮转（不是再选最高）', () => {
    const first = rankTopTierByCreditDesc(POOL, OPTS)
    expect(first[0]!.id).toBe('B')
    /** 游标记为 B；下一发从 B 的下一个（C）继续，与主代理默认策略一致。 */
    const second = rotateWithinTopTier(POOL, OPTS, 'B')
    expect(second[0]!.id, '★★ 第二发必须从 B 的下一个 C 开始').toBe('C')
  })

  it('★★★ 临期档积分低但永久档积分高 ⇒ 仍不跨档', () => {
    const pool = [acc('临期少', { imminent: 1 }), acc('永久巨多', { permanent: 999999 })]
    expect(rankTopTierByCreditDesc(pool, OPTS)[0]!.id).toBe('临期少')
  })

  it('★★ 最高档只有一个账号 ⇒ 原样返回', () => {
    const pool = [acc('独苗', { imminent: 10 }), acc('永久', { permanent: 100 })]
    expect(rankTopTierByCreditDesc(pool, OPTS).map((x) => x.id)).toEqual(['独苗', '永久'])
  })

  it('★★ 全部不可用 ⇒ 原样返回，不抛错', () => {
    const pool = [acc('空A'), acc('空B')]
    expect(rankTopTierByCreditDesc(pool, OPTS).map((x) => x.id)).toEqual(['空A', '空B'])
  })

  it('★★ 不修改入参', () => {
    const pool = [...POOL]
    const before = pool.map((x) => x.id)
    rankTopTierByCreditDesc(pool, OPTS)
    expect(pool.map((x) => x.id)).toEqual(before)
  })
})

describe('★★★ 接线：四处都必须透传子开关', () => {
  it('★★★ pickBuddyAccount 类型声明与 select() 透传都含 highestCreditFirst', () => {
    const typeAt = SELECTOR.indexOf('export async function pickBuddyAccount')
    expect(typeAt).toBeGreaterThan(0)
    expect(SELECTOR.slice(typeAt, typeAt + 8000), '★★★ 类型里必须声明').toContain(
      'highestCreditFirst?: boolean',
    )
    const callAt = SELECTOR.indexOf('selector.select(')
    expect(callAt).toBeGreaterThan(0)
    expect(
      SELECTOR.slice(callAt, callAt + 3200),
      '★★★ 只声明不透传 = 子开关静默失效（本函数第三次同型缺陷）',
    ).toContain('highestCreditFirst')
  })

  it('★★★ 四处调用方都传 highestCreditFirst', () => {
    expect(RESOLVER, 'resolver（qodercn/raccoon/astudio/trae）').toContain('highestCreditFirst')
    const n = (INDEX.match(/highestCreditFirst/g) ?? []).length
    expect(n, '★★ qwenworkintl / officeace / codearts 三处自建选号都接上').toBeGreaterThanOrEqual(3)
  })

  it('★★★ select() 只在「游标为空」时调用最高积分排序', () => {
    const at = SELECTOR.indexOf('const highestFirst =')
    expect(at).toBeGreaterThan(0)
    const body = SELECTOR.slice(at, at + 800)
    expect(body, '★★ 必须含游标为空判据').toContain('cursorId === undefined')
    expect(body, '★★ 有游标时必须继续走 rotateWithinTopTier').toContain('rotateWithinTopTier')
    expect(body, '★★ 必须调用 rankTopTierByCreditDesc').toContain('rankTopTierByCreditDesc')
  })

  it('★★★ 子代理随机起点**不受子开关影响**', () => {
    /**
     * 用户明确：「子代理还是用随机」。故 pickRandomInTopTier 里不得引用
     * highestCreditFirst（否则随机被改成最高积分）。
     */
    const at = SELECTOR.indexOf('async pickRandomInTopTier')
    expect(at).toBeGreaterThan(0)
    const end = SELECTOR.indexOf('\n}', at)
    const body = SELECTOR.slice(at, end > at ? end : at + 2600)
    expect(body, '★★★ 子代理随机函数不得引用 highestCreditFirst').not.toContain('highestCreditFirst')
    expect(body, '★ 仍必须 random()').toContain('random()')
  })
})

describe('★★★ 存储与 RPC：子开关可保存、可关闭、可清子代理', () => {
  it('★★★ anyFieldPresent / hasAnyWindowField 都必须含新字段', () => {
    const at = POOL.indexOf('const anyFieldPresent =')
    const end = POOL.indexOf('const next: CreditWindowMap', at)
    expect(POOL.slice(at, end), '★★ 只拨子开关不能被判成恢复默认').toContain('validHighestFirst')
    const rAt = RPC.indexOf('const hasAnyWindowField =')
    const rEnd = RPC.indexOf('const next = hasAnyWindowField', rAt)
    expect(RPC.slice(rAt, rEnd), '★★ RPC 侧同样必须含新字段').toContain('highestCreditFirst')
  })

  it('★★★ sanitize 只保留 true；写入侧单独处理布尔', () => {
    expect(STORE).toContain('source.highestCreditFirst === true')
    expect(STORE).toContain('...(highestCreditFirst ? { highestCreditFirst: true } : {})')
    expect(POOL, '★★ 不能复用 isNonNeg keep（否则永远关不掉）').toContain('validHighestFirst')
  })

  it('★★ 清子代理时必须保留子开关', () => {
    const at = POOL.indexOf('const rest: CreditWindowSetting')
    expect(POOL.slice(at, at + 1400)).toContain('highestCreditFirst')
  })

  it('★★ RPC get 回传、set 校验与合并都在', () => {
    expect(RPC).toContain('pool.creditWindow(req.provider)?.highestCreditFirst')
    expect(RPC).toContain('highestCreditFirst 必须是布尔值')
  })
})

describe('★★★ UI：主开关右侧，主开关关时置灰', () => {
  it('★★★ 有 draftHighestFirst、回填、payload 与 dirty 判据', () => {
    expect(HUB).toContain('const [draftHighestFirst, setDraftHighestFirst]')
    expect(HUB).toContain('setDraftHighestFirst(res.highestCreditFirst === true)')
    expect(HUB).toContain('payload.highestCreditFirst = draftHighestFirst')
    expect(DIRTY, '★★ 漏了它保存按钮不亮').toContain('draftHighestFirst')
  })

  it('★★★ 子开关在主开关**框内**，主开关关闭时禁用', () => {
    expect(HUB).toContain('dim-jh-highestFirst')
    /** 主开关关闭时必须禁用，并提示先开主开关。 */
    expect(HUB).toContain('disabled: !draftRoundRobin || busy')
    expect(HUB).toContain('先开启「同档次内循环请求」')
    /** 必须在 switchText 内（框内），不能只是框外右侧的独立 label。 */
    const textAt = HUB.indexOf("className: 'dim-jh-switchText'")
    const noteAt = HUB.indexOf('dim-jh-switchNote', textAt)
    expect(textAt).toBeGreaterThan(0)
    expect(noteAt).toBeGreaterThan(textAt)
    expect(
      HUB.slice(textAt, noteAt),
      '★★★ 子开关必须位于主开关 switchText 内（框内）',
    ).toContain('dim-jh-highestFirst')
    /** 防嵌套 label 连动：必须 stopPropagation。 */
    expect(HUB, '★★ 点击子开关不得连动主开关').toContain('event.stopPropagation()')
    expect(STYLES).toContain('.dim-jh-highestFirst[data-disabled="true"]')
  })

  it('★★ 默认关：不依赖 highestCreditFirst 的真值开启', () => {
    expect(HUB, '★ 默认 state 必须 false').toContain('React.useState(false)')
  })
})
