import { afterEach, describe, expect, it } from 'vitest'
import { recordThroughStream } from '../../src/llm-register-compat.js'
import {
  createTokenLedgerAccountContext,
  markLedgerDispatch,
  mergeDayEntry,
  readTokenLedger,
  recordTokenUsage,
  resetLedgerAccountsForTests,
  resetTokenLedgerForTests,
  type TokenLedgerDayMap,
} from '../../src/token-ledger.js'

/**
 * ★★★ **首字用时的相位拆分**（preflightMs / upstreamTtftMs）。
 *
 * 目标：让 `ttftMs ≈ upstreamTtftMs`（剥掉插件前置后 = 真实的上游首个 token 返回时间）。
 * - `preflightMs = 首发 fetch − startedAt`（选号/余额/凭据/换票/序列化/签名等插件侧工作）。
 * - `upstreamTtftMs = 首内容帧 − 末发 fetch`（网络 RTT + 上游排队/prefill/首 token）。
 *
 * 各适配器在真正 `fetch` 前调 `markLedgerDispatch()` 打点；包装层
 * `recordThroughStream` 据此拆段。未接打点的适配器两字段都缺省（不可测 ≠ 0ms）。
 */

async function collect(it: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = []
  for await (const chunk of it) out.push(chunk)
  return out
}

afterEach(() => {
  resetTokenLedgerForTests()
  resetLedgerAccountsForTests()
})

describe('recordThroughStream：相位拆分', () => {
  it('★★★ 打点适配器：preflightMs = 首发 − 发起，upstreamTtftMs = 首内容帧 − 末发', async () => {
    resetTokenLedgerForTests()
    const accountContext = createTokenLedgerAccountContext()
    const startedAt = Date.now() - 500
    await collect(recordThroughStream(
      async function* () {
        // 适配器在真正 fetch 前打点；首内容帧紧跟其后。
        markLedgerDispatch()
        yield { type: 'text', text: 'hi' }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
      },
      { channel: 'direct', provider: 'qwenworkintl', model: 'qwen4-max', startedAt },
      accountContext,
    ))
    const snap = readTokenLedger()
    expect(snap.entries.length).toBe(1)
    const e = snap.entries[0]!
    // 打点已落进 accountContext（证明 ALS 把流体包进了 run()）。
    expect(accountContext.firstDispatchAt).toBeTypeOf('number')
    expect(accountContext.lastDispatchAt).toBeTypeOf('number')
    // preflightMs = 首发 − 发起（>0，且与 startedAt 同源）。
    expect(e.preflightMs).toBe(accountContext.firstDispatchAt! - startedAt)
    // upstreamTtftMs = 首内容帧 − 末发（>=0；同毫秒 = 0 是合法实测值，不是不可测）。
    expect(e.upstreamTtftMs).toBeGreaterThanOrEqual(0)
    // 恒等式：ttftMs ≈ preflightMs + upstreamTtftMs（同一次首发=末发时严格相等）。
    expect(e.ttftMs).toBe(e.preflightMs! + e.upstreamTtftMs!)
    // 均值（单样本）：finalizeAverages 的除法。
    expect(snap.totals.avgPreflightMs).toBe(e.preflightMs)
    expect(snap.totals.avgUpstreamTtftMs).toBe(e.upstreamTtftMs)
  })

  it('★★★ 未打点适配器：两字段都缺省（不可测 ≠ 0ms），ttftMs 仍在', async () => {
    resetTokenLedgerForTests()
    await collect(recordThroughStream(
      async function* () {
        yield { type: 'text', text: 'hi' }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
      },
      { channel: 'direct', provider: 'codearts', model: 'GLM-5.2', startedAt: Date.now() - 300 },
      createTokenLedgerAccountContext(),
    ))
    const e = readTokenLedger().entries[0]!
    expect(e.preflightMs).toBeUndefined()
    expect(e.upstreamTtftMs).toBeUndefined()
    expect(e.ttftMs).toBeGreaterThan(0)
  })
})

describe('mergeDayEntry：相位字段的日聚合', () => {
  const base = {
    ts: Date.now(),
    channel: 'direct' as const,
    provider: 'qwenworkintl',
    model: 'qwen4-max',
    usageReported: true,
    inputTokens: 10,
    outputTokens: 5,
    durationMs: 1000,
  }

  it('★★★ 有点位：累加 preflightSumMs/Count 与 upstreamTtftSumMs/Count', () => {
    const days: TokenLedgerDayMap = new Map()
    mergeDayEntry(days, { ...base, ttftMs: 800, preflightMs: 300, upstreamTtftMs: 500 })
    mergeDayEntry(days, { ...base, ttftMs: 600, preflightMs: 200, upstreamTtftMs: 400 })
    const bucket = [...days.values()][0]!.get('direct|qwenworkintl||qwen4-max')!
    expect(bucket.preflightSumMs).toBe(500)
    expect(bucket.preflightCount).toBe(2)
    expect(bucket.upstreamTtftSumMs).toBe(900)
    expect(bucket.upstreamTtftCount).toBe(2)
    // 旧字段不受影响。
    expect(bucket.ttftSumMs).toBe(1400)
    expect(bucket.ttftCount).toBe(2)
  })

  it('★★★ 无点位（旧数据/未接打点）：新字段保持 0，不伪造样本', () => {
    const days: TokenLedgerDayMap = new Map()
    mergeDayEntry(days, { ...base, ttftMs: 800 })
    const bucket = [...days.values()][0]!.get('direct|qwenworkintl||qwen4-max')!
    expect(bucket.preflightSumMs).toBe(0)
    expect(bucket.preflightCount).toBe(0)
    expect(bucket.upstreamTtftSumMs).toBe(0)
    expect(bucket.upstreamTtftCount).toBe(0)
    expect(bucket.ttftSumMs).toBe(800)
  })
})

describe('recordTokenUsage：相位字段进入明细', () => {
  it('★★★ preflightMs/upstreamTtftMs 透传进明细；缺省时省略', () => {
    resetTokenLedgerForTests()
    recordTokenUsage({
      ts: Date.now(), channel: 'direct', provider: 'qwenworkintl', model: 'qwen4-max',
      usageReported: true, inputTokens: 1, outputTokens: 1, durationMs: 900,
      ttftMs: 700, preflightMs: 250, upstreamTtftMs: 450,
    })
    recordTokenUsage({
      ts: Date.now(), channel: 'direct', provider: 'codearts', model: 'GLM-5.2',
      usageReported: true, inputTokens: 1, outputTokens: 1, durationMs: 900, ttftMs: 700,
    })
    const entries = readTokenLedger().entries
    // unshift ⇒ 最新在前：entries[0] = 第二笔（codearts，无点位），entries[1] = 第一笔（qwenworkintl）。
    expect(entries[0]!.preflightMs).toBeUndefined()
    expect(entries[0]!.upstreamTtftMs).toBeUndefined()
    expect(entries[1]!.preflightMs).toBe(250)
    expect(entries[1]!.upstreamTtftMs).toBe(450)
  })
})
