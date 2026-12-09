import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **qwenworkintl / codearts / raccoon 选号必须走共享余额缓存**（首字延迟优化）。
 *
 * ## 缺陷（2026-12-08 排查实测）
 *
 * 这三家的 `BuddyBalanceSelector` 原先各自直连上游取余额：
 * - codearts：`fetchCodeArtsAccountInfoDetailed`；
 * - raccoon：`fetchRaccoonCreditBalance(..., { includeExpiry: true })`；
 * - qwenworkintl：`fetchQwenworkBalanceForLock` → `GET /user/wallets`。
 *
 * 选择器内部缓存（60s TTL）一过期，`select()` 就在**请求路径**上
 * `Promise.all(candidates.map(balanceOf))` 并发打 N 个余额请求（本机 qwenworkintl
 * 35 个启用账号 ⇒ 35 个境外 RTT，等最慢一个才选号）⇒ 直接加在首字时间上。
 *
 * 而共享 `balanceCache` 的后台刷新器本就逐账号覆盖全池（含这三家）⇒ 数据早就
 * 在被每 60s 焐热。修法 = 读侧接进同一个实例（与 buddy/workbuddy 2026-12-02 同款），
 * 复用 `buddyBalanceFetch(providerId)`：**命中即返（陈旧值照用）、只有真冷启动才回源**。
 *
 * ⚠️ 本用例是**源码级接线守卫**（装配层 `src/index.ts` 不能被单测 import）：
 * `buddyBalanceFetch` 的 SWR 行为本身由 `balance-cache-selection-wiring.spec.ts`
 * 与 `balance-cache.spec.ts` 覆盖，这里只锁「三家确实接了它」。任何人把某家改回
 * 直连上游（`fetchCodeArtsAccountInfoDetailed` / `fetchRaccoonCreditBalance` /
 * `fetchQwenworkBalanceForLock`）⇒ 对应用例立刻变红。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/index.ts'), 'utf8')

/** 取出某 provider 的 `new BuddyBalanceSelector…` 构造块（容忍泛型实参与大段注释）。 */
function selectorBlock(productConst: string): string {
  const re = new RegExp(
    `new BuddyBalanceSelector(?:<[^;{]*?>)?\\(\\{\\s*product: ${productConst},[\\s\\S]{0,1600}?\\n  \\}\\)`,
  )
  const m = SRC.match(re)
  return m === null ? '' : m[0]
}

describe('★★★ 三家选号必须复用共享余额缓存（不再直连上游）', () => {
  const cases = [
    { productConst: 'CODEARTS_PROVIDER', providerId: 'codearts', legacy: 'fetchCodeArtsAccountInfoDetailed' },
    { productConst: 'RACCOON', providerId: 'raccoon', legacy: 'fetchRaccoonCreditBalance' },
    { productConst: 'QWENWORK_INTL', providerId: 'qwenworkintl', legacy: 'fetchQwenworkBalanceForLock' },
  ] as const

  for (const { productConst, providerId, legacy } of cases) {
    it(`★★★ ${providerId}：fetchBalance 必须是 buddyBalanceFetch('${providerId}')`, () => {
      const block = selectorBlock(productConst)
      expect(block, `${productConst} 的构造块没找到（正则/泛型失配也会假红，先查切片）`).not.toBe('')
      expect(
        block,
        `★★★ ${providerId} 必须经 buddyBalanceFetch 读共享 balanceCache（SWR + 60s 后台刷新），`
          + '否则缓存过期即在请求路径并发打 N 个余额请求、加首字延迟',
      ).toContain(`fetchBalance: buddyBalanceFetch('${providerId}')`)
      // ⚠️ 剥掉注释再判「不得直连」：装配层的解释性注释会提到旧函数名，
      // 不剥就是本仓反复踩过的「注释含目标串」假红（与 balance-cache-selection-wiring 同策）。
      const code = block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      expect(
        code,
        `★★★ ${providerId} 不得回退成直连上游 ${legacy}（那会重新引入请求路径余额 RTT）`,
      ).not.toContain(legacy)
    })
  }
})
