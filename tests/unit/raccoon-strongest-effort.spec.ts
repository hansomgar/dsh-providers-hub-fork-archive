/**
 * ★ 「默认取最强思考档」对**商汤**生效的守卫（2026-12-09 用户报障的回归）。
 *
 * ## 缺陷形态
 *
 * 商汤档位从 `on/off` 改成官方 `level_1..level_5` 后，强度表没跟着登记 ⇒
 * `strongestDeclaredEffort` 恒返回 `undefined` ⇒ `withStrongestDefaultEffort`
 * **原样返回**（不提档）⇒ 模型默认档停在上游目录给的 `off` ⇒ 默认**不思考**。
 * 全程零报错、界面也看不出异常 —— 只能靠行为级用例钉住。
 *
 * ⚠️ 本文件同时锁「开关关掉时必须逐字节回到原声明」：那是用户可关闭的功能，
 * 关掉后仍被提档就是无视用户意图。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configureStrongestReasoningEnabled,
  withStrongestDefaultEffort,
  strongestDeclaredEffort,
} from '../../src/reasoning-default.js'
import { raccoonReasoningInfo } from '../../src/raccoon-adapter.js'

afterEach(() => {
  configureStrongestReasoningEnabled(undefined)
})

/** 造一份商汤模型的元数据（形状与 `resolveModel` 返回值一致）。 */
function raccoonModelInfo(defaultEffort: string | undefined) {
  const info = raccoonReasoningInfo({
    managed: true,
    supported: true,
    canDisable: true,
    levels: [
      { value: 'level_1', label: 'Minimal' },
      { value: 'level_3', label: 'Medium' },
      { value: 'level_5', label: 'Max' },
    ],
    defaultLevel: 'off',
  })
  return {
    id: 'sn-deepseek-v4-1-flash-1017',
    reasoning: {
      efforts: info.efforts.map((effort) => ({ id: String(effort.id), name: effort.name })),
      defaultEffort,
    },
  }
}

describe('商汤档位参与「默认取最强思考档」', () => {
  it('★ strongestDeclaredEffort(off,level_1,level_3,level_5) === "level_5"', () => {
    expect(strongestDeclaredEffort(['off', 'level_1', 'level_3', 'level_5'])).toBe('level_5')
  })

  it('★ 上游 4 档 / 5 档形态同样取到 level_5', () => {
    expect(strongestDeclaredEffort(['off', 'level_1', 'level_2', 'level_4', 'level_5'])).toBe('level_5')
    expect(strongestDeclaredEffort(['level_1', 'level_2', 'level_3', 'level_4', 'level_5'])).toBe('level_5')
  })

  it('★ off 永不被当成「最强」', () => {
    expect(strongestDeclaredEffort(['off'])).toBeUndefined()
  })

  it('★ 开关开（默认）⇒ defaultEffort 由 off 提为 level_5，且对象被改写', () => {
    configureStrongestReasoningEnabled(() => true)
    const info = raccoonModelInfo('off')
    const after = withStrongestDefaultEffort(info)
    expect(after, '必须真的改写（返回同一引用 = 未提档）').not.toBe(info)
    expect(after.reasoning?.defaultEffort).toBe('level_5')
    /** 提档结果必须落在声明内（否则宿主会抛 INVALID_MODEL_REASONING）。 */
    expect(after.reasoning?.efforts.map((e) => String(e.id))).toContain('level_5')
  })

  it('★ 开关关 ⇒ 逐字节回到原声明（原样返回同一引用）', () => {
    configureStrongestReasoningEnabled(() => false)
    const info = raccoonModelInfo('off')
    expect(withStrongestDefaultEffort(info)).toBe(info)
    expect(info.reasoning.defaultEffort).toBe('off')
  })

  it('★ 已是最强档时不做无意义改写（同一引用）', () => {
    configureStrongestReasoningEnabled(() => true)
    const info = raccoonModelInfo('level_5')
    expect(withStrongestDefaultEffort(info)).toBe(info)
  })

  it('★ 打开开关后的完整链路：resolveModel → defaultEffort → 下发的 wire 值 = level_5', async () => {
    const { RaccoonAdapter, raccoonWireThinkingLevel } = await import('../../src/raccoon-adapter.js')
    const { withStrongestReasoningDefault } = await import('../../src/reasoning-default.js')
    const adapter = new RaccoonAdapter({
      credentialRef: 'RACCOON_ACCESS_TOKEN',
      resolveCredential: async () => ({ access_token: 't', refresh_token: 'r' }),
      refresh: async () => {},
      fetchRemoteModels: async () => ([{
        id: 'sn-deepseek-v4-1-flash-1017',
        name: 'DeepSeek V4.1 Flash',
        contextWindow: 1_000_000,
        maxTokens: 100_000,
        supportsImage: false,
        thinking: {
          managed: true, supported: true, canDisable: true,
          levels: [
            { value: 'level_1', label: 'Minimal' },
            { value: 'level_3', label: 'Medium' },
            { value: 'level_5', label: 'Max' },
          ],
          defaultLevel: 'off',
        },
      }]),
    })
    const wrapped = withStrongestReasoningDefault(['raccoon'], adapter)
    configureStrongestReasoningEnabled(() => true)
    const resolved = await wrapped.resolveModel('raccoon', 'sn-deepseek-v4-1-flash-1017')
    const effort = resolved.reasoning?.defaultEffort
    expect(String(effort), '注册漏斗包完之后默认档必须是最强档').toBe('level_5')
    /** 该档位能合法落到官方 wire 值（否则发不出去）。 */
    expect(raccoonWireThinkingLevel(String(effort))).toBe('level_5')
    vi.restoreAllMocks()
  })
})
