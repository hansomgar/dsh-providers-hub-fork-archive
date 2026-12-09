
/**
 * ★ 商汤 `level_1..level_5` 的强度登记（2026-12-09，方案 A）。
 *
 * ## 这是真实缺陷的回归守卫
 *
 * 用户报障：「商汤没接入『默认取最强思考档』」。根因不是漏包装，而是
 * `REASONING_EFFORT_RANK` 里**没有** `level_1..level_5`：
 * `strongestDeclaredEffort` 只认登记过的 id，未登记一律跳过（不猜强度）
 * ⇒ 恒返回 `undefined` ⇒ 提档静默失效，模型默认档停在官方目录给的 `off`（不思考）。
 *
 * ⚠️ 档位 id 以后若再改（例如上游换成别的前缀），**必须同时更新强度表**，
 * 否则本组用例会红 —— 这正是它们存在的意义。
 */
import { describe, expect, it } from 'vitest'
import {
  canonicalReasoningEffortFor,
  isKnownReasoningEffort,
  reasoningRankOf,
  translateReasoningEffort,
} from '../../src/reasoning-ladder.js'

/** 上游目录给的三种真实档位形态（2026-12-09 抓包实测）。 */
const THREE_LEVEL = ['off', 'level_1', 'level_3', 'level_5']            // deepseek-v4-1-flash-1017 等
const FOUR_LEVEL = ['off', 'level_1', 'level_2', 'level_4', 'level_5']  // sensenova-6-8-flash-lite
const FIVE_LEVEL = ['level_1', 'level_2', 'level_3', 'level_4', 'level_5'] // sensenova-6-8-flash（关不掉）

describe('商汤 level_* 档位的强度登记', () => {
  it('★ 五个档位全部登记，且强度单调递增', () => {
    const ranks = ['level_1', 'level_2', 'level_3', 'level_4', 'level_5'].map((e) => reasoningRankOf(e))
    for (const r of ranks) expect(r, 'level_* 必须登记（未登记 ⇒ 提档失效）').toBeDefined()
    expect(ranks).toEqual([...ranks].sort((a, b) => (a ?? 0) - (b ?? 0)))
    expect(ranks[ranks.length - 1]).toBeGreaterThan(ranks[0] ?? 0)
  })

  it('★ 强度对齐**上游 label 语义**（level_1=Minimal … level_5=Max）', () => {
    expect(reasoningRankOf('level_1')).toBe(reasoningRankOf('minimal'))
    expect(reasoningRankOf('level_2')).toBe(reasoningRankOf('low'))
    expect(reasoningRankOf('level_3')).toBe(reasoningRankOf('medium'))
    expect(reasoningRankOf('level_4')).toBe(reasoningRankOf('high'))
    expect(reasoningRankOf('level_5')).toBe(reasoningRankOf('max'))
  })

  it('isKnownReasoningEffort 认得它们', () => {
    for (const e of ['level_1', 'level_5']) expect(isKnownReasoningEffort(e)).toBe(true)
  })

  it('★ 跨渠道翻译：聚合把 max/minimal 转发给商汤时精确落到 level_5 / level_1', () => {
    expect(translateReasoningEffort('max', THREE_LEVEL)).toEqual({
      kind: 'mapped', effort: 'level_5', requested: 'max', rank: reasoningRankOf('max'),
    })
    expect(translateReasoningEffort('minimal', THREE_LEVEL)).toEqual({
      kind: 'mapped', effort: 'level_1', requested: 'minimal', rank: reasoningRankOf('minimal'),
    })
    /** 精确命中优先（客户端直接说 level_3 时原样下发）。 */
    expect(translateReasoningEffort('level_3', THREE_LEVEL)).toEqual({ kind: 'exact', effort: 'level_3' })
  })

  it('★ 反查：level_5 → max、level_3 → medium（网关 /v1/models 的 openai_efforts）', () => {
    expect(canonicalReasoningEffortFor('level_5')).toBe('max')
    expect(canonicalReasoningEffortFor('level_3')).toBe('medium')
    expect(canonicalReasoningEffortFor('level_1')).toBe('minimal')
  })

  it('⚠️ 关闭档自成族：off 不会被翻译到 level_*，反之亦然', () => {
    expect(translateReasoningEffort('off', THREE_LEVEL)).toEqual({ kind: 'exact', effort: 'off' })
    /** 只有 level_*（关不掉思考的模型）时，要 off 是「表达不出来」，不能静默降档。 */
    expect(translateReasoningEffort('off', FIVE_LEVEL)).toEqual({ kind: 'unexpressible' })
  })

  it('4 档 / 5 档形态同样能翻译', () => {
    expect(translateReasoningEffort('high', FOUR_LEVEL).kind).toBe('mapped')
    expect(translateReasoningEffort('max', FIVE_LEVEL).kind).toBe('mapped')
  })
})
