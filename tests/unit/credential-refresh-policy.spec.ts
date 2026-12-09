import { describe, expect, it, vi } from 'vitest'
import {
  NEAR_EXPIRY_LEAD_MS,
  adapterRefreshInflight,
  credentialFreshness,
  loadCredentialForCall,
  singleFlight,
} from '../../src/credential-refresh-policy.js'

/**
 * ★★★ **凭据续期编排**（A 单飞 + B 临期后台续期）的行为级守卫。
 *
 * 覆盖：三态判据、单飞去重（并发只发一次）、失败不形成单向门、
 * 临期不阻塞当前请求、过期必须等待、续期后重新解析凭据。
 */

const MIN = 60_000

describe('credentialFreshness：三态判据', () => {
  const now = 1_000_000

  it('★★★ 距过期很远 ⇒ valid；临期 ⇒ near；已过期/读不到 ⇒ expired', () => {
    expect(credentialFreshness(now + 10 * MIN, now)).toBe('valid')
    expect(credentialFreshness(now + 1 * MIN, now)).toBe('near')
    expect(credentialFreshness(now, now)).toBe('expired')
    expect(credentialFreshness(now - 1, now)).toBe('expired')
    // ⚠️ 读不到到期时间 ⇒ 安全方向：expired（不是「永远有效」）
    expect(credentialFreshness(undefined, now)).toBe('expired')
    expect(credentialFreshness(Number.NaN, now)).toBe('expired')
  })

  it('★ 临期边界：恰好等于 lead 视为 near', () => {
    expect(credentialFreshness(now + NEAR_EXPIRY_LEAD_MS, now)).toBe('near')
    expect(credentialFreshness(now + NEAR_EXPIRY_LEAD_MS + 1, now)).toBe('valid')
  })
})

describe('singleFlight：并发去重与单向门', () => {
  it('★★★ 同一 key 并发 N 次只执行 1 次', async () => {
    const table = new Map<string, Promise<unknown>>()
    let calls = 0
    const task = async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 10))
      return 'v'
    }
    const results = await Promise.all([
      singleFlight(table, 'k', task),
      singleFlight(table, 'k', task),
      singleFlight(table, 'k', task),
    ])
    expect(calls, '并发三次必须只执行一次').toBe(1)
    expect(results).toEqual(['v', 'v', 'v'])
  })

  it('★★★ 失败后清表，下一次能重新执行（不是单向门）', async () => {
    const table = new Map<string, Promise<unknown>>()
    let calls = 0
    const failing = async () => {
      calls += 1
      throw new Error('boom')
    }
    await expect(singleFlight(table, 'k', failing)).rejects.toThrow('boom')
    let calls2 = 0
    const ok = async () => { calls2 += 1; return 'ok' }
    await expect(singleFlight(table, 'k', ok)).resolves.toBe('ok')
    expect(calls2, '失败后下一次必须能重新执行').toBe(1)
    expect(table.size, '结束后表必须清空').toBe(0)
  })

  it('★ 不同 key 互不影响', async () => {
    const table = new Map<string, Promise<unknown>>()
    let a = 0
    let b = 0
    await Promise.all([
      singleFlight(table, 'A', async () => { a += 1 }),
      singleFlight(table, 'B', async () => { b += 1 }),
    ])
    expect([a, b]).toEqual([1, 1])
  })
})

describe('loadCredentialForCall：请求路径编排', () => {
  const now = () => 1_000_000

  it('★★★ valid：直接返回，不触发续期', async () => {
    const refresh = vi.fn(async () => {})
    const out = await loadCredentialForCall<{ tok: string; exp: number }>({
      provider: 'p',
      keyOf: (c) => c?.tok,
      resolve: async () => ({ tok: 'T', exp: now() + 60 * MIN }),
      expiresAtOf: (c) => c.exp,
      refresh,
      now,
    })
    expect(out.freshness).toBe('valid')
    expect(out.waitedForRefresh).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('★★★ near：当前请求拿旧凭据立即返回，后台只续期一次', async () => {
    adapterRefreshInflight.clear()
    let resolveCalls = 0
    const refresh = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5))
    })
    // 三条并发请求（模拟主回复+标题+压缩）
    const results = await Promise.all([
      loadCredentialForCall<{ tok: string; exp: number }>({
        provider: 'p-near',
        keyOf: (c) => c?.tok,
        resolve: async () => { resolveCalls += 1; return { tok: 'OLD', exp: now() + 1 * MIN } },
        expiresAtOf: (c) => c.exp,
        refresh,
        now,
      }),
      loadCredentialForCall<{ tok: string; exp: number }>({
        provider: 'p-near',
        keyOf: (c) => c?.tok,
        resolve: async () => { resolveCalls += 1; return { tok: 'OLD', exp: now() + 1 * MIN } },
        expiresAtOf: (c) => c.exp,
        refresh,
        now,
      }),
      loadCredentialForCall<{ tok: string; exp: number }>({
        provider: 'p-near',
        keyOf: (c) => c?.tok,
        resolve: async () => { resolveCalls += 1; return { tok: 'OLD', exp: now() + 1 * MIN } },
        expiresAtOf: (c) => c.exp,
        refresh,
        now,
      }),
    ])
    // 当前请求必须立刻拿到旧凭据（不等刷新）
    for (const r of results) {
      expect(r.freshness).toBe('near')
      expect(r.waitedForRefresh).toBe(false)
      expect(r.credential?.tok).toBe('OLD')
    }
    // 后台刷新稍后才落地
    await new Promise((r) => setTimeout(r, 30))
    expect(refresh, '三条并发 near 只应触发一次后台续期').toHaveBeenCalledTimes(1)
  })

  it('★★★ expired：必须等待续期，并重新解析拿新凭据', async () => {
    adapterRefreshInflight.clear()
    let stored = 'OLD'
    const out = await loadCredentialForCall<{ tok: string; exp: number }>({
      provider: 'p-exp',
      keyOf: (c) => c?.tok,
      resolve: async () => ({ tok: stored, exp: stored === 'OLD' ? now() - 1 : now() + 60 * MIN }),
      expiresAtOf: (c) => c.exp,
      refresh: async () => { stored = 'NEW' },
      now,
    })
    expect(out.freshness).toBe('valid')
    expect(out.waitedForRefresh, '过期必须等续期').toBe(true)
    expect(out.credential?.tok, '续期后必须重新解析出新凭据').toBe('NEW')
  })

  it('★★★ expired 且续期失败：返回 undefined 而不是抛错（交给各家文案）', async () => {
    adapterRefreshInflight.clear()
    const warn = vi.fn()
    const out = await loadCredentialForCall<{ tok: string; exp: number }>({
      provider: 'p-fail',
      keyOf: (c) => c?.tok,
      resolve: async () => ({ tok: 'OLD', exp: now() - 1 }),
      expiresAtOf: (c) => c.exp,
      refresh: async () => { throw new Error('refresh blew up') },
      now,
      warn,
    })
    expect(out.credential).toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })

  it('★★ 无账号标识（凭据 undefined）时不走单飞，直接发一次续期', async () => {
    adapterRefreshInflight.clear()
    const refresh = vi.fn(async () => {})
    const out = await loadCredentialForCall<{ tok: string; exp: number }>({
      provider: 'p-nokey',
      keyOf: (c) => c?.tok,
      resolve: async () => undefined,
      expiresAtOf: (c) => c.exp,
      refresh,
      now,
    })
    expect(out.credential).toBeUndefined()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(adapterRefreshInflight.size, '无 key 不应写单飞表').toBe(0)
  })

  it('★★ treatMissingExpiryAsValid：无到期时间时视为有效（保持 buddy 等原语义）', async () => {
    const refresh = vi.fn(async () => {})
    const out = await loadCredentialForCall<{ tok: string; exp?: number }>({
      provider: 'p-noexp',
      keyOf: (c) => c?.tok,
      resolve: async () => ({ tok: 'T' }),
      expiresAtOf: (c) => c.exp,
      refresh,
      now,
      treatMissingExpiryAsValid: true,
    })
    expect(out.freshness).toBe('valid')
    expect(refresh).not.toHaveBeenCalled()
  })
})
