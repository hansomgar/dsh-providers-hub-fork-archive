/**
 * Raccoon 官方协议对齐的守卫（2026-12-09 抓包实证，app v1.3.0）。
 *
 * 覆盖四块，每块都有**反向钉住**（防止有人改回旧形态）：
 *
 *  1. `readRaccoonThinking` —— 官方 `params.raccoon_thinking` 的六条校验；
 *  2. `raccoonWireThinkingLevel` —— DSH 档位 id → 官方合法值 + 降级规则；
 *  3. 两套指纹（Profile A 业务 / Profile B 目录）与「官方从不发的头」；
 *  4. 每日积分 v1.3.0 改为手动领取（插件不得声称自动领到）。
 */
import { describe, expect, it, vi } from 'vitest'
import { readRaccoonThinking, RACCOON_THINKING_LEVEL_IDS } from '../../src/raccoon-auth.js'
import { raccoonWireThinkingLevel } from '../../src/raccoon-adapter.js'
import { RACCOON_BROWSER_IDENTITY, RACCOON_CHAT_IDENTITY } from '../../src/raccoon-fingerprint.js'
import { raccoonHeaders } from '../../src/raccoon.js'
import { claimRaccoonDailyCheckin } from '../../src/raccoon-credits.js'
import { exchangeRaccoonAuthorizationCode, refreshRaccoonCredential } from '../../src/raccoon-oauth.js'
import { RACCOON } from '../../src/raccoon-product.js'
import type { RaccoonCredential } from '../../src/raccoon.js'

const CRED = { access_token: 'tok', refresh_token: 'r' } as unknown as RaccoonCredential

/** 合法能力表（可关 + 三档），后续用例基于它做单点破坏。 */
const GOOD = {
  managed: true,
  supported: true,
  can_disable: true,
  display_levels: [
    { value: 'level_1', label: 'Minimal' },
    { value: 'level_3', label: 'Medium' },
    { value: 'level_5', label: 'Max' },
  ],
  default_level: 'off',
}

describe('readRaccoonThinking：官方六条校验', () => {
  it('合法表 ⇒ 归一成 cap（levels 按强度序、不含 off）', () => {
    const cap = readRaccoonThinking(GOOD)
    expect(cap).toBeDefined()
    expect(cap?.canDisable).toBe(true)
    expect(cap?.levels.map((l) => l.value)).toEqual(['level_1', 'level_3', 'level_5'])
    expect(cap?.defaultLevel).toBe('off')
  })

  it('规则1：三个布尔/数组字段类型不对 ⇒ 丢弃', () => {
    expect(readRaccoonThinking({ ...GOOD, managed: 'yes' })).toBeUndefined()
    expect(readRaccoonThinking({ ...GOOD, supported: 1 })).toBeUndefined()
    expect(readRaccoonThinking({ ...GOOD, can_disable: null })).toBeUndefined()
    expect(readRaccoonThinking({ ...GOOD, display_levels: {} })).toBeUndefined()
    expect(readRaccoonThinking(null)).toBeUndefined()
    expect(readRaccoonThinking([])).toBeUndefined()
  })

  it('规则2：managed=false ⇒ 其余必须全空', () => {
    expect(readRaccoonThinking({ managed: false, supported: false, can_disable: false, display_levels: [] }))
      .toBeDefined()
    // 带了 default_level 就不合法
    expect(readRaccoonThinking({
      managed: false, supported: false, can_disable: false, display_levels: [], default_level: 'off',
    })).toBeUndefined()
    // 带了 levels 也不合法
    expect(readRaccoonThinking({ managed: false, supported: false, can_disable: false, display_levels: [{ value: 'level_1', label: 'a' }] }))
      .toBeUndefined()
  })

  it('规则3：managed && !supported ⇒ can_disable 必须假、levels 空、default=off', () => {
    expect(readRaccoonThinking({ managed: true, supported: false, can_disable: false, display_levels: [], default_level: 'off' }))
      .toBeDefined()
    expect(readRaccoonThinking({ managed: true, supported: false, can_disable: true, display_levels: [], default_level: 'off' }))
      .toBeUndefined()
    expect(readRaccoonThinking({ managed: true, supported: false, can_disable: false, display_levels: [], default_level: 'level_1' }))
      .toBeUndefined()
  })

  it('规则4：level 的 value 不得为 off、不得越界；label 非空', () => {
    expect(readRaccoonThinking({ ...GOOD, display_levels: [{ value: 'off', label: 'x' }] })).toBeUndefined()
    expect(readRaccoonThinking({ ...GOOD, display_levels: [{ value: 'level_9', label: 'x' }] })).toBeUndefined()
    expect(readRaccoonThinking({ ...GOOD, display_levels: [{ value: 'level_1', label: '  ' }] })).toBeUndefined()
  })

  it('规则5：下标必须严格递增 + 首项 level_1 + 多项时末项 level_5', () => {
    // 乱序
    expect(readRaccoonThinking({
      ...GOOD,
      display_levels: [{ value: 'level_3', label: 'a' }, { value: 'level_1', label: 'b' }],
    })).toBeUndefined()
    // 首项不是 level_1
    expect(readRaccoonThinking({
      ...GOOD, can_disable: false, default_level: 'level_1',
      display_levels: [{ value: 'level_3', label: 'a' }],
    })).toBeUndefined()
    // 多项但末项不是 level_5
    expect(readRaccoonThinking({
      ...GOOD,
      display_levels: [{ value: 'level_1', label: 'a' }, { value: 'level_3', label: 'b' }],
    })).toBeUndefined()
  })

  it('规则6：default_level 必须 = can_disable ? off : level_1', () => {
    expect(readRaccoonThinking({ ...GOOD, default_level: 'level_1' })).toBeUndefined()
    expect(readRaccoonThinking({ ...GOOD, can_disable: false, default_level: 'off' })).toBeUndefined()
    expect(readRaccoonThinking({ ...GOOD, can_disable: false, default_level: 'level_1' })).toBeDefined()
  })
})

describe('raccoonWireThinkingLevel：只发官方合法值', () => {
  it('合法值原样透传', () => {
    for (const id of RACCOON_THINKING_LEVEL_IDS) {
      if (id === 'off') continue
      expect(raccoonWireThinkingLevel(id)).toBe(id)
    }
  })

  it('⚠️ 认不出的 id ⇒ undefined（不发该字段，避免 400 invalid）', () => {
    expect(raccoonWireThinkingLevel('on')).toBeUndefined()
    expect(raccoonWireThinkingLevel('high')).toBeUndefined()
    expect(raccoonWireThinkingLevel('')).toBeUndefined()
    expect(raccoonWireThinkingLevel(undefined)).toBeUndefined()
  })

  it('★ 想发 off 但 can_disable=false ⇒ 降级 level_1（官方 minimum 规则）', () => {
    const cap = {
      managed: true, supported: true, canDisable: false,
      levels: [{ value: 'level_1', label: 'Minimal' }], defaultLevel: 'level_1',
    }
    expect(raccoonWireThinkingLevel('off', cap)).toBe('level_1')
    expect(raccoonWireThinkingLevel('off', { ...cap, canDisable: true })).toBe('off')
  })
})

describe('两套指纹：官方从不发的头必须缺席', () => {
  it('★ Profile A（业务端点）19 头、UA 含中文且是 Browser UA', () => {
    const headers = raccoonHeaders(CRED)
    // 中文品牌名在 UA 里（fetch 要求 latin1 承载 ⇒ 解回来必须等于原串）
    const ua = Buffer.from(String(headers['User-Agent']), 'latin1').toString('utf8')
    expect(ua).toContain('商汤小浣熊/1.3.0')
    expect(ua).toContain('Electron/')
    expect(headers['X-Client-Name']).toBe('raccoon-work')
    expect(headers['X-Client-Version']).toBe('1.3.0')
    expect(headers['X-Client-Platform']).toBe('desktop-windows')
    expect(headers['X-Client-Page']).toBe('local-agent')
    expect(headers.Accept).toBe('*/*')
    expect(headers.Origin).toBe('raccoon-desktop://shell')
    expect(headers['Sec-Fetch-Mode']).toBe('cors')
    expect(headers['sec-ch-ua-platform']).toBe('"Windows"')
  })

  it('★ 两个官方**从不发**的头必须缺席（抓包 167+452 条 0 次）', () => {
    const headers = raccoonHeaders(CRED)
    expect(headers['X-Org-Code']).toBeUndefined()
    expect(headers['X-Raccoon-Language']).toBeUndefined()
    expect(headers['X-Client-Device-ID']).toBeUndefined()
  })

  it('★ Profile C 与 Profile A 是**两套不同 UA**（用错就露馅）', () => {
    expect(RACCOON_CHAT_IDENTITY.userAgent).toBe('AsyncOpenAI/Python 2.8.0')
    expect(RACCOON_BROWSER_IDENTITY.userAgent).toContain('商汤小浣熊')
    expect(RACCOON_CHAT_IDENTITY.userAgent).not.toBe(RACCOON_BROWSER_IDENTITY.userAgent)
    // 版本前缀也不同：对话 v1.3.0 / 浏览器 1.3.0
    expect(RACCOON_CHAT_IDENTITY.clientVersion).toBe('v1.3.0')
    expect(RACCOON_BROWSER_IDENTITY.clientVersion).toBe('1.3.0')
  })

  it('★ Profile C 的怪异值必须逐字保留（Arch=other:amd64 / Accept=application/json）', () => {
    expect(RACCOON_CHAT_IDENTITY.stainlessArch).toBe('other:amd64')
    // ⚠️ 官方 LLM 请求的 Accept 是 application/json，**不是** text/event-stream
    expect(RACCOON_CHAT_IDENTITY.accept).toBe('application/json')
    expect(RACCOON_CHAT_IDENTITY.stainlessReadTimeout).toBe('1200.0')
  })
})

describe('每日积分：v1.3.0 起改为手动领取', () => {
  function routedFetch(routes: { match: string; reply: () => Response }[]) {
    const seen: string[] = []
    const fetcher = (async (url: string) => {
      seen.push(url)
      const route = routes.find((r) => url.includes(r.match))
      return route === undefined ? new Response('{}', { status: 404 }) : route.reply()
    }) as unknown as typeof fetch
    return { fetcher, seen }
  }

  it('★ status=claimable ⇒ inactive + actionRequired（**不得**声称已领取）', async () => {
    const { fetcher } = routedFetch([{
      match: '/office/v3/setting_info',
      reply: () => new Response(JSON.stringify({
        code: 0,
        data: { daily_point_claim: { enabled: true, status: 'claimable', points: 300 } },
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    }])
    const outcome = await claimRaccoonDailyCheckin(RACCOON, CRED, fetcher)
    expect(outcome.kind).toBe('inactive')
    if (outcome.kind === 'inactive') {
      expect(outcome.actionRequired).toBe(true)
      expect(outcome.message).toContain('手动领取')
      expect(outcome.message).toContain('300')
    }
    // ⚠️ 绝不能谎报「今天已处理」—— 否则自动签到的当日轮次会被永久跳过
    expect(outcome.coversToday).toBe(false)
  })

  it('★ status=claimed ⇒ already-claimed 且 coversToday', async () => {
    const { fetcher } = routedFetch([{
      match: '/office/v3/setting_info',
      reply: () => new Response(JSON.stringify({
        code: 0,
        data: { daily_point_claim: { enabled: true, status: 'claimed', points: 300 } },
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    }])
    const outcome = await claimRaccoonDailyCheckin(RACCOON, CRED, fetcher)
    expect(outcome.kind).toBe('already-claimed')
    expect(outcome.coversToday).toBe(true)
  })

  it('⚠️ 探测失败（无该字段）不得阻断老路径', async () => {
    // 只有余额、没有 setting_info ⇒ 探测返回 undefined ⇒ 继续老流程（最终 failed，但不是 inactive）
    const { fetcher } = routedFetch([{
      match: '/points/v1/balance',
      reply: () => new Response(JSON.stringify({ code: 0, data: { available_points: 100 } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    }])
    const outcome = await claimRaccoonDailyCheckin(RACCOON, CRED, fetcher)
    expect(outcome.kind).not.toBe('inactive')
  })
})

describe('⚠️ 尚未对齐官方的两条腿：刻意保留旧传输', () => {
  /**
   * 这两条（续期 / 登录授权换码）的官方真实报文**两次抓包都没拿到**
   * （都是新登录、token 未过期；浏览器只到 `authorization_code` 那一步）。
   *
   * ⇒ 2026-12-09 决定**先保持旧实现**（全局 `fetch`）。
   *
   * ⚠️ 这里的守卫是**反向**的：如果有人为了「统一」把它们也切到
   * `raccoonOfficialFetch`（raw TLS），全局 `fetch` 就不会被调用 ⇒ 立刻变红。
   * 那时应当**先补抓**、拿到真实头集再改这两个用例，而不是直接改实现。
   */
  it('★ 续期默认仍走全局 fetch（未对齐，不得被统一到 raw TLS）', async () => {
    const spy = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ code: 0, data: { access_token: 'new-at', refresh_token: 'new-rt' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', spy)
    try {
      const next = await refreshRaccoonCredential(RACCOON, CRED)
      expect(next.access_token).toBe('new-at')
      expect(spy, '续期尚未对齐官方 ⇒ 必须仍用全局 fetch').toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('★ 登录授权换码默认仍走全局 fetch（未对齐，不得被统一到 raw TLS）', async () => {
    const spy = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ code: 0, data: { access_token: 'ac-at', refresh_token: 'ac-rt' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', spy)
    try {
      const next = await exchangeRaccoonAuthorizationCode(RACCOON, 'ac_code_123')
      expect(next.access_token).toBe('ac-at')
      expect(spy, '登录授权换码尚未对齐官方 ⇒ 必须仍用全局 fetch').toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
