import { describe, expect, it } from 'vitest'
import {
  RACCOON_DEFAULT_EFFORT,
  RACCOON_EFFORT_NAMES,
  RACCOON_EFFORT_OFF,
  RACCOON_EFFORT_ON,
  RACCOON_REASONING_EFFORTS,
} from '../../src/raccoon-product.js'
import { RaccoonAdapter, raccoonDefaultEffort, raccoonReasoningInfo, raccoonThinkingExtraBody } from '../../src/raccoon-adapter.js'
import type { RaccoonCredential } from '../../src/raccoon.js'

/**
 * 小浣熊的思考档位（**两态：开 / 关**）。
 *
 * ## 为什么不是「high / 关闭」
 *
 * 用户的要求：「如果参数指定 high 和 enable 同时 = 只有 enable，
 * 那就显示 high 和关闭 2 档；如果不能指定 high、只能指定 enable，
 * 那就显示开和关 2 档。」
 *
 * 实测结论是**后者**：`reasoning_effort` 虽被服务端 JSON schema 接受
 *（8 个枚举值 `none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`ultra`/`max`），
 * 但**不产生任何可观测效果** —— 8 轮配对实验（`temperature=0`）里
 * `max - minimal` 的差值**正 4 次 / 负 4 次**（纯随机）。
 *
 * 唯一有效的是 `extra_body.thinking.type`（枚举 `adaptive`/`enabled`/`disabled`），
 * 实测 `disabled` 8/8 次 `reasoning_tokens` 全为 0。
 *
 * ⚠️ 本文件的用例锁的是**上述实测结论**。若哪天服务端让 `reasoning_effort`
 * 生效了，应重新做配对实验再改这里，**不要**凭直觉加档位。
 */
describe('raccoonThinkingExtraBody', () => {
  it('档位 off → thinking.type = disabled（唯一能真正关闭的写法）', () => {
    expect(raccoonThinkingExtraBody(RACCOON_EFFORT_OFF))
      .toEqual({ thinking: { type: 'disabled' } })
  })

  it('档位 on → thinking.type = enabled', () => {
    expect(raccoonThinkingExtraBody(RACCOON_EFFORT_ON))
      .toEqual({ thinking: { type: 'enabled' } })
  })

  it('不传档位 → undefined（不发该字段，保持服务端默认）', () => {
    expect(raccoonThinkingExtraBody(undefined)).toBeUndefined()
    expect(raccoonThinkingExtraBody('')).toBeUndefined()
  })

  /**
   * ⚠️ 未知档位一律按**开启**处理。
   *
   * 方向取保守：多思考最多费点额度；**静默关掉**会让用户看到模型突然不思考了
   * 却没有任何提示，比多花额度难排查得多。
   */
  it('未知档位按开启处理（不静默关闭思考）', () => {
    expect(raccoonThinkingExtraBody('high'))
      .toEqual({ thinking: { type: 'enabled' } })
    expect(raccoonThinkingExtraBody('zzz'))
      .toEqual({ thinking: { type: 'enabled' } })
  })

  it('**不产生 reasoning_effort**（实测无效，不得写进请求体）', () => {
    const result = raccoonThinkingExtraBody(RACCOON_EFFORT_ON)
    expect(JSON.stringify(result)).not.toContain('reasoning_effort')
    const off = raccoonThinkingExtraBody(RACCOON_EFFORT_OFF)
    expect(JSON.stringify(off)).not.toContain('reasoning_effort')
  })

  it('**不产生 enable_thinking**（实测无效的另一种写法）', () => {
    for (const effort of [RACCOON_EFFORT_ON, RACCOON_EFFORT_OFF]) {
      expect(JSON.stringify(raccoonThinkingExtraBody(effort))).not.toContain('enable_thinking')
    }
  })

  it('不产生双层 extra_body（实测双层不生效）', () => {
    const result = raccoonThinkingExtraBody(RACCOON_EFFORT_OFF)
    expect(result).not.toHaveProperty('extra_body')
  })
})

describe('raccoonReasoningInfo', () => {
  it('⚠️ **目录缺席时的兜底档位**：关闭 + 三档强度（弱 → 强）', () => {
    /**
     * ⚠️ 2026-12-09 抓包**推翻**了「恰好两档」那条旧结论：
     * 真字段是顶层 `raccoon_thinking_level`（`off`/`level_1..5`），且档位集合
     * **逐模型不同**（实测 10 个模型：5 档 4 个 / 4 档 1 个 / 3 档 5 个）。
     * 这里测的是**拿不到目录时**的兜底（不声称能关以外的任何能力）。
     *
     * ⚠️ 顺序仍必须是**强度序（弱 → 强）**（Issue IKLIDV）：DSH 把它当展示顺序。
     */
    const info = raccoonReasoningInfo()
    expect(info.efforts.map((e) => String(e.id)))
      .toEqual([RACCOON_EFFORT_OFF, 'level_1', 'level_3', RACCOON_EFFORT_ON])
  })

  it('档位 id 不含 high（避免让用户以为能选强度）', () => {
    expect(RACCOON_REASONING_EFFORTS).not.toContain('high')
    expect(JSON.stringify(raccoonReasoningInfo())).not.toContain('"high"')
  })

  it('展示名：关闭 + 官方英文等级名（Minimal/Medium/Max）', () => {
    const info = raccoonReasoningInfo()
    expect(info.efforts[0]?.name).toBe('关闭')
    expect(info.efforts[1]?.name).toBe('Minimal')
    for (const e of info.efforts) {
      expect(e.name).toBe(RACCOON_EFFORT_NAMES[String(e.id)])
    }
  })

  /**
   * ★ 有目录时**按模型**声明 —— 这是本次改造的核心。
   * 用一个「可关 + 三档」的能力表，断言 efforts 与 defaultEffort 都来自它。
   */
  it('★ 有目录时按模型声明：可关 ⇒ 出现 off，且 default 取自 defaultLevel', () => {
    const cap = {
      managed: true,
      supported: true,
      canDisable: true,
      levels: [
        { value: 'level_1', label: 'Minimal' },
        { value: 'level_3', label: 'Medium' },
        { value: 'level_5', label: 'Max' },
      ],
      defaultLevel: 'off',
    }
    const info = raccoonReasoningInfo(cap)
    expect(info.efforts.map((e) => String(e.id)))
      .toEqual([RACCOON_EFFORT_OFF, 'level_1', 'level_3', 'level_5'])
    // 标签用上游下发的 label，不是我们的兜底表
    expect(info.efforts[2]?.name).toBe('Medium')
    expect(String(info.defaultEffort)).toBe(RACCOON_EFFORT_OFF)
  })

  it('★ 有目录但 can_disable=false ⇒ **不出现 off**，default 是 level_1', () => {
    const cap = {
      managed: true,
      supported: true,
      canDisable: false,
      levels: [
        { value: 'level_1', label: 'Minimal' },
        { value: 'level_5', label: 'Max' },
      ],
      defaultLevel: 'level_1',
    }
    const info = raccoonReasoningInfo(cap)
    expect(info.efforts.map((e) => String(e.id))).toEqual(['level_1', 'level_5'])
    expect(info.efforts.map((e) => String(e.id))).not.toContain(RACCOON_EFFORT_OFF)
    expect(String(info.defaultEffort)).toBe('level_1')
  })

  it('兜底默认档是 level_1（目录缺席时不假设服务端默认）', () => {
    const info = raccoonReasoningInfo()
    expect(String(info.defaultEffort)).toBe(RACCOON_DEFAULT_EFFORT)
    expect(RACCOON_DEFAULT_EFFORT).toBe('level_1')
  })

  /**
   * ⚠️ **默认档与数组位置必须解耦**（Issue IKLIDV 审计发现的「方向取反」）。
   *
   * `raccoonReasoningInfo()` 的兜底分支原先是 `RACCOON_REASONING_EFFORTS[0]`
   * —— 把「数组首项」当成了「默认档」。那个等价关系**只在旧顺序下偶然成立**
   *（`['on','off']` 的首项恰是 `on`）。顺序规整成 `['off','on']` 后，若不改它，
   * 就会静默回退成 **`off`（关闭思考）**，与「实测服务端默认即开启」相反。
   *
   * ⚠️⚠️ **该分支在生产里不可达**（`RACCOON_DEFAULT_EFFORT` 恒在列表内）
   * ⇒ 我第一版写的「断言 `defaultEffort` 是 `on` 且不等于 `[0]`」是**恒真的
   * 同义反复**：实测把实现改回 `[0]` 后它**照样全绿**（反向验证当场证伪）。
   * 故改用**入参化的纯函数** `raccoonDefaultEffort` 直接构造那一格：
   * 只有真能构造出「首选档不在列表里」，这条断言才有判别力。
   */
  it('⚠️ 首选档未被声明时取**已声明里最强的一档**，不许取反成 off', () => {
    // 首项是 off：若实现取「首项」，下面第一条会得到 off 而变红。
    expect(raccoonDefaultEffort([RACCOON_EFFORT_OFF, 'level_1', RACCOON_EFFORT_ON], 'not-declared'))
      .toBe(RACCOON_EFFORT_ON)
    expect(raccoonDefaultEffort([RACCOON_EFFORT_OFF, 'level_1', RACCOON_EFFORT_ON], 'not-declared'))
      .not.toBe(RACCOON_EFFORT_OFF)
    // 空列表也必须给一个合法值（不许崩、不许返回 undefined）。
    expect(raccoonDefaultEffort([], 'whatever')).toBe(RACCOON_EFFORT_OFF)
    /**
     * ⚠️⚠️ **「首选档被采纳」必须用一个 ≠ 兜底值的首选档来验**（审计发现的假绿）。
     *
     * 原先这条写的是 `(RACCOON_REASONING_EFFORTS, RACCOON_DEFAULT_EFFORT)`
     * —— 而 `RACCOON_DEFAULT_EFFORT` **恰好就是** `RACCOON_EFFORT_ON`，
     * 即兜底值本身 ⇒ 把函数体换成 `return RACCOON_EFFORT_ON`（**完全忽略入参**）
     * 它**照样全绿**。那正是「恒真断言」的教科书形态。
     * 故这里改用 `off` 作为首选档（它 ≠ 兜底值 `on`），才真正锁住主路径。
     */
    expect(raccoonDefaultEffort([RACCOON_EFFORT_OFF, RACCOON_EFFORT_ON], RACCOON_EFFORT_OFF))
      .toBe(RACCOON_EFFORT_OFF)
    expect(raccoonDefaultEffort(['low', 'on'], 'low')).toBe('low')
    // 首选档**在**列表里 ⇒ 原样采纳（生产路径的常规情形）。
    expect(raccoonDefaultEffort(RACCOON_REASONING_EFFORTS, RACCOON_DEFAULT_EFFORT))
      .toBe(RACCOON_DEFAULT_EFFORT)
    // 生产路径仍然自洽：默认档必须落在声明内（DSH 会拿它直接发请求）。
    const info = raccoonReasoningInfo()
    expect(String(info.defaultEffort)).toBe(RACCOON_DEFAULT_EFFORT)
    expect(info.efforts.map((e) => String(e.id))).toContain(String(info.defaultEffort))
  })

  /**
   * ⚠️ `defaultEffort` **必须落在 `efforts` 内** —— DSH 会直接拿它发请求，
   * 给一个不存在的档位会抛 `UNSUPPORTED_REASONING_EFFORT`（整轮对话起不来）。
   * 这是 `trae-adapter.ts` 记录过的教训。
   */
  it('⚠️ defaultEffort 必须落在 efforts 内（否则 DSH 抛错）', () => {
    const info = raccoonReasoningInfo()
    const ids = info.efforts.map((e) => String(e.id))
    expect(ids).toContain(String(info.defaultEffort))
    expect(ids).toContain(RACCOON_DEFAULT_EFFORT)
  })

  it('每次调用返回独立数组（调用方改动不污染常量）', () => {
    const a = raccoonReasoningInfo()
    const b = raccoonReasoningInfo()
    expect(a.efforts).not.toBe(b.efforts)
    expect(a.efforts).toEqual(b.efforts)
  })
})

/**
 * 端到端：档位真的写进了**请求体**（不是只声明了 `reasoning`）。
 *
 * ⚠️ 只测纯函数不够 —— 声明了 `reasoning` 但 `stream()` 忘了用它，
 * 用户选了档位却毫无作用，而纯函数测试**全绿**。
 * 这正是 Qoder 那条缺陷的形态（声明与 wire 脱节）。
 */
describe('raccoon 档位写入请求体（端到端）', () => {
  const CRED = {
    access_token: 'a.b.c',
    refresh_token: 'r',
  } as unknown as RaccoonCredential

  /** 造一个能抓到请求体的 adapter。 */
  function makeAdapter(captured: { body?: Record<string, unknown> }): RaccoonAdapter {
    const fetcher = (async (_url: string, init?: { body?: string }) => {
      captured.body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>
      return new Response('data: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch
    return new RaccoonAdapter({
      credentialRef: 'RACCOON_ACCESS_TOKEN' as never,
      resolveCredential: async () => CRED,
      refresh: async () => {},
      fetchRemoteModels: async () => [],
      fetchImpl: fetcher,
    })
  }

  /** 消费一次 stream（触发请求）。 */
  async function consume(adapter: RaccoonAdapter, reasoningEffort?: string): Promise<void> {
    const stream = adapter.stream({
      provider: 'raccoon',
      model: 'sn-deepseek-v4-1-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      ...reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as never },
    } as never)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    for await (const _ of stream) { /* 消费到底 */ }
  }

  it('★ 档位 off → 请求体**顶层** `raccoon_thinking_level: "off"`', async () => {
    /**
     * ⚠️⚠️ 旧断言是 `extra_body.thinking.type === 'disabled'` —— **那个写法从未生效**。
     * 实测：把 `raccoon_thinking_level` 放进 `extra_body` 会被上游
     * **HTTP 400 `param raccoon_thinking_level invalid`** 直接拒绝；
     * 放**顶层**才生效（`reasoning_tokens`: 0 → 574 的实测阶梯）。
     */
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = makeAdapter(captured)
    await consume(adapter, RACCOON_EFFORT_OFF)
    expect(captured.body?.raccoon_thinking_level).toBe('off')
    expect(captured.body).not.toHaveProperty('extra_body')
  })

  it('档位 level_5 → 请求体顶层 `raccoon_thinking_level: "level_5"`', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = makeAdapter(captured)
    await consume(adapter, RACCOON_EFFORT_ON)
    expect(captured.body?.raccoon_thinking_level).toBe(RACCOON_EFFORT_ON)
  })

  it('不传档位 → 请求体**没有** extra_body 字段（保持服务端默认）', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = makeAdapter(captured)
    await consume(adapter)
    expect(captured.body).not.toHaveProperty('extra_body')
  })

  it('⚠️ 请求体**不含** reasoning_effort / enable_thinking（实测无效的字段）', async () => {
    for (const effort of [RACCOON_EFFORT_ON, RACCOON_EFFORT_OFF]) {
      const captured: { body?: Record<string, unknown> } = {}
      const adapter = makeAdapter(captured)
      await consume(adapter, effort)
      const wire = JSON.stringify(captured.body)
      expect(wire, `档位 ${effort} 不应发出 reasoning_effort`).not.toContain('reasoning_effort')
      expect(wire, `档位 ${effort} 不应发出 enable_thinking`).not.toContain('enable_thinking')
    }
  })

  it('⚠️ 档位**必须是顶层字段**，且不得以 extra_body/thinking 形态出现', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = makeAdapter(captured)
    await consume(adapter, RACCOON_EFFORT_OFF)
    expect(captured.body).toHaveProperty('raccoon_thinking_level')
    // 旧形态必须彻底消失（那条腿从未生效）
    expect(captured.body).not.toHaveProperty('extra_body')
    expect(captured.body).not.toHaveProperty('thinking')
    expect(JSON.stringify(captured.body)).not.toContain('extra_body')
  })

  it('★ 请求体带官方 `stream_options.include_usage`（否则拿不到 reasoning_tokens）', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = makeAdapter(captured)
    await consume(adapter)
    expect(captured.body?.stream_options).toEqual({ include_usage: true })
  })

  it('★ 官方**不发** temperature / stop / max_completion_tokens', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = makeAdapter(captured)
    const stream = adapter.stream({
      provider: 'raccoon',
      model: 'sn-deepseek-v4-1-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      temperature: 0.3,
      stop: ['STOP'],
      maxTokens: 1000,
    } as never)
    /* eslint-disable-next-line @typescript-eslint/no-unused-vars */
    for await (const _ of stream) { /* 消费到底 */ }
    expect(captured.body).not.toHaveProperty('temperature')
    expect(captured.body).not.toHaveProperty('stop')
    expect(captured.body).not.toHaveProperty('max_completion_tokens')
    expect(captured.body).toHaveProperty('max_tokens')
  })

  it('声明与 wire 一致：声明的每个档位发出去的都是**官方合法值**', async () => {
    const captured: { body?: Record<string, unknown> } = {}
    const adapter = makeAdapter(captured)
    const resolved = await adapter.resolveModel('raccoon', 'sn-deepseek-v4-1-flash-1017')
    const ids = (resolved.reasoning?.efforts ?? []).map((e) => String(e.id))
    expect(ids.length).toBeGreaterThan(0)
    /** 官方取值域（逐字取自抓包）：off / level_1..level_5 */
    const LEGAL = ['off', 'level_1', 'level_2', 'level_3', 'level_4', 'level_5']
    for (const id of ids) {
      const c: { body?: Record<string, unknown> } = {}
      const a = makeAdapter(c)
      await expect(consume(a, id)).resolves.toBeUndefined()
      const wire = c.body?.raccoon_thinking_level
      expect(LEGAL, `档位 ${id} 发出的 wire 值必须是官方合法值，实得 ${String(wire)}`)
        .toContain(String(wire))
    }
  })

  /**
   * ⚠️ 上游 2026-11-17 已把 `sn-deepseek-v4-1-flash` 换成 `-1017`（旧 id 不在目录里），
   * 但**用户会话/黑名单里可能还存着旧 id**（DSH 会把历史里选过的 id 原样交回来）。
   * 那种引用必须**不抛错**，且 —— 关键 —— **图片能力不许回退**。
   *
   * ⚠⚠ 2026-11-17 对抗审计 P0：这一格原先断言的是 `['text']`，那是把
   * **升级带来的能力回退**写成了契约。master 上该 id 声明 `['text','image']`
   * （真机 5/5 读对随机数字、4 色实测）；上游改 id 后我们的兜底表若删掉旧 id，
   * `inputModalitiesFor()` 就拿到 `undefined` ⇒ `['text']` ⇒ 用户发图被
   * 静默换成占位符。故兜底表**保留旧 id 别名**（`supportsImage: true`），
   * 这一格改断言 `['text','image']`，并把它当**回归用例**钉住。
   */
  it('★ 目录已下架的旧 id（`-1017` 的基础 id）仍可 resolve 且**仍能看图**（升级不许静默降级）', async () => {
    const adapter = makeAdapter({})
    const resolved = await adapter.resolveModel('raccoon', 'sn-deepseek-v4-1-flash')
    expect(resolved.inputModalities).toEqual(['text', 'image'])
  })
})
