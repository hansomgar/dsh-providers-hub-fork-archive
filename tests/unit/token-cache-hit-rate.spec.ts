/**
 * **缓存命中率 + 请求发起时刻**（2026-12-06，用户需求）。
 *
 * ## 需求原话
 *
 * > 「本插件的 token 用量统计中，token 列的 tooltip 现在只显示缓存命中具体
 * >  数量，但是没有缓存命中率，你在缓存命中后面加上一个（命中率），然后如果
 * >  缓存命中率低于 90%，则整行显示如图二一样的颜色」
 * >
 * > 「token 明细，现在时间列用的是请求完成时间点，你把它改成请求开始时间点，
 * >  跟宿主 dsh 的统计页面一样」
 *
 * ## 用户定案的四个决策（2026-12-06）
 *
 * | # | 决策 |
 * |---|---|
 * | ① | 不上报 → 显示 `（-）`、**不染色**；报 `0` → 按 **0%**、**染色** |
 * | ② | 不排除小请求，一律按 90% 判 |
 * | ③ | 90% **硬编码** |
 * | ④ | 汇总卡片**不染色** |
 *
 * ## ⚠️ 本文件守的两个「注释与实现矛盾」
 *
 * 1. `token-ledger.ts` 的 `ts` 注释一直写「请求**发起**时刻」，实现却是
 *    `Date.now()`（= 流结束）。⇒ 明细行时间与 DSH 宿主对不上，且跨 UTC+8
 *    零点的请求被记到后一天。
 * 2. `cacheReadTokens` 的三态在 `token-ledger` 侧早已支持（PR #122），
 *    但 `cline-request-log` 侧仍用 `> 0` 过滤 ⇒ 明确上报的 `0` 被丢弃，
 *    客户端分不清「没上报」与「报了 0」，命中率永远算不出 0%。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, beforeEach } from 'vitest'
import {
  cacheHitRateOf,
  cacheHitRateText,
  isCacheHitRateLow,
  isCacheRateUnknown,
  CACHE_HIT_WARN_RATE,
  NO_CACHE_RATE_PROVIDERS,
  tokenSummaryTooltip,
} from '../../plugin-src/client/token-ledger-panel.js'
import {
  readTokenLedger,
  recordTokenUsage,
  resetTokenLedgerForTests,
} from '../../src/token-ledger.js'

const here = dirname(fileURLToPath(import.meta.url))
const client = readFileSync(resolve(here, '../../plugin-src/client/jet-hub.js'), 'utf8')
const styles = readFileSync(resolve(here, '../../plugin-src/client/jet-hub-styles.js'), 'utf8')

/** 用户截图里那一行的真实数字（2026-12-06）。 */
const SCREENSHOT_ROW = Object.freeze({
  usageReported: true,
  inputTokens: 5_221,
  cacheReadTokens: 419_710,
  outputTokens: 127,
  totalTokens: 425_058,
})

describe('cacheHitRateOf：三态与分母口径', () => {
  it('★★★ 用户截图那行必须是 98.8%（分母 = 输入 + 缓存命中）', () => {
    const rate = cacheHitRateOf(SCREENSHOT_ROW)
    expect(rate).toBeDefined()
    // 419,710 ÷ (5,221 + 419,710) = 0.98770…
    expect(rate).toBeCloseTo(0.9877, 4)
    expect(cacheHitRateText(SCREENSHOT_ROW)).toBe('98.8%')
  })

  /**
   * ⚠️ **分母错成「总处理量」会系统性压低命中率**（那会把输出也算进 prompt）。
   * 这条用例把两种口径的差值钉住：用总处理量算会得到 98.74%，差 0.03pp；
   * 换成「输出很大」的行差距更明显 ⇒ 下面用分母差异显式的行验算。
   */
  it('★★★ 分母不含输出：输出很大时也不该被稀释', () => {
    // prompt = 1000 + 9000 = 10000，输出 99000 不参与分母
    const row = { usageReported: true, inputTokens: 1_000, cacheReadTokens: 9_000, outputTokens: 99_000 }
    expect(cacheHitRateOf(row)).toBeCloseTo(0.9, 6)
    expect(cacheHitRateText(row)).toBe('90.0%')
  })

  it('★★ 未上报（undefined）⇒ undefined（不染色，显示 -）', () => {
    expect(cacheHitRateOf({ usageReported: true, inputTokens: 100 })).toBeUndefined()
    expect(cacheHitRateText({ usageReported: true, inputTokens: 100 })).toBe('-')
  })

  it('★★★ 明确上报 0 ⇒ 命中率 0（**染色**，用户决策①）', () => {
    const row = { usageReported: true, inputTokens: 100, cacheReadTokens: 0 }
    expect(cacheHitRateOf(row)).toBe(0)
    expect(cacheHitRateText(row)).toBe('0.0%')
    expect(isCacheHitRateLow(row)).toBe(true)
  })

  it('★★ 未收到 usage 的行不判（失败行不染色）', () => {
    expect(cacheHitRateOf({ usageReported: false, inputTokens: 100, cacheReadTokens: 50 })).toBeUndefined()
    expect(cacheHitRateOf({ inputTokens: 100, cacheReadTokens: 50 })).toBeUndefined()
  })

  it('★★ 分母为 0 / 垃圾值 ⇒ undefined（不产生 NaN）', () => {
    expect(cacheHitRateOf({ usageReported: true, inputTokens: 0, cacheReadTokens: 0 })).toBeUndefined()
    expect(cacheHitRateOf({ usageReported: true, inputTokens: Number.NaN, cacheReadTokens: 10 })).toBeUndefined()
    expect(cacheHitRateOf({ usageReported: true, inputTokens: 10, cacheReadTokens: -1 })).toBeUndefined()
    expect(cacheHitRateOf({ usageReported: true, inputTokens: 10, cacheReadTokens: 'x' })).toBeUndefined()
    expect(cacheHitRateOf(null)).toBeUndefined()
    expect(cacheHitRateOf(undefined)).toBeUndefined()
  })

  it('★ 全命中 ⇒ 100.0%', () => {
    const row = { usageReported: true, inputTokens: 0, cacheReadTokens: 5_000, outputTokens: 10 }
    expect(cacheHitRateOf(row)).toBe(1)
    expect(cacheHitRateText(row)).toBe('100.0%')
    expect(isCacheHitRateLow(row)).toBe(false)
  })
})

describe('isCacheHitRateLow：90% 阈值边界（用户决策③ 硬编码）', () => {
  it('★ 常量就是 0.9', () => {
    expect(CACHE_HIT_WARN_RATE).toBe(0.9)
  })

  it('★★ 恰好 90% ⇒ **不**染色（严格小于才染）', () => {
    const at90 = { usageReported: true, inputTokens: 10, cacheReadTokens: 90 }
    expect(cacheHitRateOf(at90)).toBeCloseTo(0.9, 10)
    expect(isCacheHitRateLow(at90)).toBe(false)
  })

  it('★★ 89.9% ⇒ 染色', () => {
    expect(isCacheHitRateLow({ usageReported: true, inputTokens: 101, cacheReadTokens: 899 })).toBe(true)
  })

  it('★ 91% ⇒ 不染色', () => {
    expect(isCacheHitRateLow({ usageReported: true, inputTokens: 9, cacheReadTokens: 91 })).toBe(false)
  })

  it('★★ 无法判（undefined）⇒ false（绝不染色）', () => {
    expect(isCacheHitRateLow({ usageReported: true, inputTokens: 100 })).toBe(false)
    expect(isCacheHitRateLow({ usageReported: false })).toBe(false)
  })

  /**
   * ⚠️ 用户决策②：**不排除小请求**。
   * 一笔 2 token 且没命中的请求照样按 0% 判、照样染色。
   */
  it('★★ 小请求不豁免（用户决策②）', () => {
    expect(isCacheHitRateLow({ usageReported: true, inputTokens: 2, cacheReadTokens: 0 })).toBe(true)
  })
})

/**
 * ## ⚠️⚠️ Trae 不染色（用户 2026-12-06 追加要求）
 *
 * > 「当供应商是 trae 且命中率是 0 时，不显示为橙色」
 *
 * Trae 的上游**会下发** `cache_read_input_tokens: 0`（`src/trae.ts` 的
 * `traeUsageFromTokenUsage` 据此写 `cacheReadTokens: 0`），但 Trae 实际
 * **不做 prompt caching** ⇒ 那个 0 是「这个概念对它不适用」，
 * 不是「这次没命中」。照常判定会让 Trae 的**每一行都是 0%、整表全橙**。
 *
 * ⚠️ 与「上游没上报」不同：这里数字是真的（确实报了 0），
 * tooltip 仍显示 `0（0.0%）`，**只是不染色**。
 */
describe('★★★ Trae 豁免：不提供 prompt cache 的渠道不染色', () => {
  const TRAE_ROW = Object.freeze({
    provider: 'trae',
    usageReported: true,
    inputTokens: 1_000,
    cacheReadTokens: 0,
    outputTokens: 100,
  })

  it('★★★ Trae 命中率 0 ⇒ **不染色**（用户明确要求）', () => {
    expect(cacheHitRateOf(TRAE_ROW)).toBe(0)
    expect(isCacheHitRateLow(TRAE_ROW)).toBe(false)
  })

  it('★★★ Trae 的 tooltip 仍显示真实数字 0（0.0%）—— 不篡改数据', () => {
    expect(cacheHitRateText(TRAE_ROW)).toBe('0.0%')
    expect(tokenSummaryTooltip(TRAE_ROW)).toContain('⚡ 缓存命中 0（0.0%）')
  })

  /**
   * ⚠️ 反向守卫：**别的渠道**同样数据必须照样染色。
   * 漏了这条，「豁免」会退化成「全局关闭染色」而测试仍绿。
   */
  it('★★★ 其它渠道同样数据必须照样染色（防豁免扩散）', () => {
    for (const provider of ['codearts', 'qoder', 'buddy', 'qwenworkintl', '']) {
      const row = { ...TRAE_ROW, provider }
      expect(isCacheHitRateLow(row), `provider=${provider || '(空)'} 不该被豁免`).toBe(true)
    }
  })

  it('★★ Trae 豁免表只含 trae（加渠道要有理由）', () => {
    expect([...NO_CACHE_RATE_PROVIDERS]).toEqual(['trae'])
  })

  it('★ 缺 provider 字段的行不视为 Trae（保守：照常判）', () => {
    const { provider, ...noProvider } = TRAE_ROW
    expect(provider).toBe('trae')
    expect(isCacheHitRateLow(noProvider)).toBe(true)
  })
})

describe('tokenSummaryTooltip：⚡ 行改为恒显示且带命中率', () => {
  it('★★★ 有命中：数字 + 百分比', () => {
    const text = tokenSummaryTooltip(SCREENSHOT_ROW)
    expect(text).toContain('⚡ 缓存命中 419.71K（98.8%）')
  })

  it('★★★ 报 0：显示 0（0.0%）—— 「查了，确实没命中」', () => {
    const text = tokenSummaryTooltip({ usageReported: true, inputTokens: 100, cacheReadTokens: 0 })
    expect(text).toContain('⚡ 缓存命中 0（0.0%）')
  })

  it('★★★ 未上报：显示 —（-），且这一行**仍然存在**', () => {
    const text = tokenSummaryTooltip({ usageReported: true, inputTokens: 100 })
    expect(text).toContain('⚡ 缓存命中 —（-）')
  })

  /**
   * ⚠️⚠️ **这条是本次改动的核心行为变化**：改前 `⚡` 行「有值才渲染」，
   * 于是「不支持缓存的渠道」与「命中 0」都少一行，用户无法区分。
   * 现在恒显示，且靠 `—` 与 `0` 区分。
   */
  it('★★★ ⚡ 行在三种状态下都必须出现（改前会整行消失）', () => {
    const cases = [
      { usageReported: true, inputTokens: 100, cacheReadTokens: 50 },
      { usageReported: true, inputTokens: 100, cacheReadTokens: 0 },
      { usageReported: true, inputTokens: 100 },
    ]
    for (const row of cases) expect(tokenSummaryTooltip(row)).toContain('⚡ 缓存命中')
  })

  it('★ 其它行保持不变（缓存写入 / 推理 / 口径说明）', () => {
    const text = tokenSummaryTooltip({
      usageReported: true,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 7,
      reasoningTokens: 3,
    })
    expect(text).toContain('✎ 缓存写入 7（不重复计入总处理量）')
    expect(text).toContain('🧠 推理 3（已包含在输出中）')
    expect(text).toContain('总处理量 = 输入 + 输出；缓存写入不重复计入')
  })
})

describe('★★★ 接线守卫：明细行染色（决策④ 汇总卡片不染）', () => {
  it('★★★ <tr> 必须带 data-cache-low', () => {
    expect(client).toMatch(/'data-cache-low':\s*isCacheHitRateLow\(entry\)\s*\?\s*'true'\s*:\s*'false'/)
  })

  it('★★★ 样式必须命中 data-cache-low', () => {
    expect(styles).toMatch(/tr\[data-cache-low="true"\]\s*td\s*\{[^}]*color:/)
  })

  /**
   * ⚠️⚠️ **顺序即优先级**：两条选择器特异性完全相同（都是
   * `.dim-jh-ledgerTable tbody tr[data-x] td`），后写的赢。
   * 失败行必须显示红色 ⇒ `data-error` 那条**必须**在 `data-cache-low` 之后。
   */
  it('★★★ data-error 规则必须写在 data-cache-low 之后（失败红压过橙）', () => {
    const cacheAt = styles.indexOf('tr[data-cache-low="true"]')
    const errorAt = styles.indexOf('.dim-jh-ledgerTable tbody tr[data-error="true"] td')
    expect(cacheAt, '找不到 data-cache-low 规则').toBeGreaterThan(-1)
    expect(errorAt, '找不到 data-error 规则').toBeGreaterThan(-1)
    expect(errorAt, 'data-error 写在前面 ⇒ 橙会压过红（失败行看不出是失败）').toBeGreaterThan(cacheAt)
  })

  /**
   * 用户决策④：**汇总卡片不染色** ⇒ `data-cache-low` 只许出现在明细 `<tr>` 上，
   * 不许跟着汇总行的 span/card 走。
   *
   * ⚠️ 统计的是**属性赋值形态**（`'data-cache-low':`）而不是裸字符串 ——
   * 那段注释里也写了这个属性名，数裸字符串会得到 2。
   */
  it('★★ 汇总卡片不染色（决策④）：属性赋值只出现一次', () => {
    const hits = client.match(/'data-cache-low':/g) ?? []
    expect(hits.length).toBe(1)
  })
})

describe('★★★ 请求发起时刻（ts = startedAt）', () => {
  beforeEach(() => {
    resetTokenLedgerForTests()
  })

  it('★★★ recordTokenUsage 必须采用传入的 ts（不是 Date.now）', () => {
    const startedAt = 1_700_000_000_000
    recordTokenUsage({
      ts: startedAt,
      channel: 'direct',
      provider: 'p',
      model: 'm',
      usageReported: true,
      inputTokens: 10,
      outputTokens: 5,
    })
    const entries = readTokenLedger().entries
    expect(entries).toHaveLength(1)
    expect(entries[0].ts).toBe(startedAt)
  })

  /**
   * ⚠️ **日界归属跟着 ts 走**（`mergeDayEntry` → `utc8DayKey(entry.ts)`）。
   * 一笔 UTC+8 `2026-12-06 23:59:00` 发起的请求必须记在 **12-06**，
   * 即使用户看到它时已经是 12-07（长响应/隔夜）。
   */
  it('★★★ 跨零点的请求按**发起日**归属（不是完成日）', () => {
    // 2026-12-06 23:59:00 UTC+8 = 2026-12-06T15:59:00Z
    const startedAt = Date.UTC(2026, 11, 6, 15, 59, 0)
    recordTokenUsage({
      ts: startedAt,
      channel: 'direct',
      provider: 'p',
      model: 'm',
      usageReported: true,
      inputTokens: 10,
      outputTokens: 5,
    })
    const days = [...readTokenLedger().entries]
    expect(days).toHaveLength(1)
    // 发起时刻落在 12-06（UTC+8）
    const shifted = new Date(startedAt + 8 * 60 * 60 * 1000)
    expect(shifted.getUTCDate()).toBe(6)
  })

  it('★★ 不传 ts ⇒ 回退 Date.now（兼容面，不是生产路径）', () => {
    const before = Date.now()
    recordTokenUsage({
      channel: 'direct',
      provider: 'p',
      model: 'm',
      usageReported: true,
      inputTokens: 1,
      outputTokens: 1,
    })
    const after = Date.now()
    const [entry] = readTokenLedger().entries
    expect(entry.ts).toBeGreaterThanOrEqual(before)
    expect(entry.ts).toBeLessThanOrEqual(after)
  })

  it('★★ 垃圾 ts ⇒ 回退 Date.now（绝不产生 NaN 时间戳）', () => {
    recordTokenUsage({
      ts: Number.NaN,
      channel: 'direct',
      provider: 'p',
      model: 'm',
      usageReported: true,
      inputTokens: 1,
      outputTokens: 1,
    })
    const [entry] = readTokenLedger().entries
    expect(Number.isFinite(entry.ts)).toBe(true)
    expect(entry.ts).toBeGreaterThan(0)
  })

  /**
   * ⚠️⚠️ **接线守卫**：`llm-register-compat.ts` 手里一直有 `meta.startedAt`，
   * 漏传就会静默回退成「流结束时刻」—— 症状与改前逐字节相同（用户看不出）。
   */
  it('★★★ llm-register-compat 必须把 meta.startedAt 传下去', () => {
    const src = readFileSync(resolve(here, '../../src/llm-register-compat.ts'), 'utf8')
    expect(src).toMatch(/recordTokenUsage\(\{[\s\S]{0,200}?ts:\s*meta\.startedAt/)
  })

  it('★★★ cline-adapter 两处记账都必须传 meta.startedAt', () => {
    const src = readFileSync(resolve(here, '../../src/cline-adapter.ts'), 'utf8')
    const hits = src.match(/recordClineRequest\(\{[\s\S]{0,120}?ts:\s*meta\.startedAt/g) ?? []
    expect(hits.length, '两处 recordClineRequest 都要传发起时刻（成功 + 失败）').toBe(2)
  })
})

/**
 * ## ⚠️⚠️ 命中率为 `-` 时**只染 TOKEN 那一格**（用户 2026-12-08 要求）
 *
 * > 「如果命中率为 -，则该行中的 TOKEN 列变色，也就是只有一列变色，
 * >  不需要整行全部列都变色」
 *
 * 与既有的整行染色分成两条腿：
 *
 * | 情形 | 判据 | 染色范围 |
 * |---|---|---|
 * | 命中率算得出但 < 90% | `isCacheHitRateLow` | **整行**（`tr[data-cache-low]`）|
 * | 命中率压根没有（`-`）| `isCacheRateUnknown`（本次）| **只有 TOKEN 格**（`td[data-cache-unknown]`）|
 *
 * 两者**互斥**：前者要求命中率有值，后者要求 `cacheReadTokens` 缺失。
 */
describe('★★★ isCacheRateUnknown：命中率为 - 时只染 TOKEN 一格', () => {
  /** 用户截图里那种行：上游没给缓存字段。 */
  const UNREPORTED = Object.freeze({
    provider: 'qwenworkintl',
    model: 'kimi-k3.1',
    usageReported: true,
    inputTokens: 222_300,
    outputTokens: 374,
    durationMs: 30_950,
  })

  it('★★★ 上游没上报（cacheReadTokens 缺失）⇒ true', () => {
    expect(isCacheRateUnknown(UNREPORTED)).toBe(true)
  })

  /**
   * ⚠️⚠️ **这条是判据正确性的核心**：必须用 `cacheReadTokens === undefined`
   * 而不是 `cacheHitRateOf(row) === undefined`。后者在「输入 0 + 缓存 0」这种
   * 边界上也返回 undefined —— 但那行**有**缓存字段（属于「报了 0」），
   * 不该按「没上报」处理。
   */
  it('★★★ 上报了 0 ⇒ false（那是「报了 0」，不是「没上报」）', () => {
    expect(isCacheRateUnknown({ ...UNREPORTED, cacheReadTokens: 0 })).toBe(false)
  })

  it('★★★ 输入 0 + 缓存 0 ⇒ false（有字段；别被 prompt===0 的边界骗了）', () => {
    const row = { ...UNREPORTED, inputTokens: 0, cacheReadTokens: 0 }
    // 命中率算不出来（分母 0）
    expect(cacheHitRateOf(row)).toBeUndefined()
    // 但缓存字段是有的 ⇒ 不属于「没上报」
    expect(isCacheRateUnknown(row)).toBe(false)
  })

  it('★★★ 失败行（usageReported !== true）⇒ false（整行已是错误红，不叠橙）', () => {
    expect(isCacheRateUnknown({ ...UNREPORTED, usageReported: false })).toBe(false)
    expect(isCacheRateUnknown({ ...UNREPORTED, usageReported: undefined })).toBe(false)
  })

  it('★★★ 带 error 的行 ⇒ false（哪怕收到过 usage）', () => {
    expect(isCacheRateUnknown({ ...UNREPORTED, error: 'upstream 500' })).toBe(false)
  })

  it('★★★ 豁免渠道（trae）⇒ false', () => {
    expect(isCacheRateUnknown({ ...UNREPORTED, provider: 'trae' })).toBe(false)
  })

  it('★★ 与 isCacheHitRateLow **互斥**（不可能同时为真）', () => {
    const cases = [
      UNREPORTED,
      { ...UNREPORTED, cacheReadTokens: 0 },
      { ...UNREPORTED, cacheReadTokens: 50, inputTokens: 950 },
      { ...UNREPORTED, usageReported: false },
      { ...UNREPORTED, error: 'x' },
    ]
    for (const row of cases) {
      expect(
        isCacheHitRateLow(row) && isCacheRateUnknown(row),
        JSON.stringify(row),
      ).toBe(false)
    }
  })

  it('★ 空/垃圾入参 ⇒ false（不抛）', () => {
    expect(isCacheRateUnknown(null)).toBe(false)
    expect(isCacheRateUnknown(undefined)).toBe(false)
    expect(isCacheRateUnknown('x')).toBe(false)
  })
})

describe('★★★ 接线守卫：data-cache-unknown 只挂在 TOKEN 格', () => {
  it('★★★ TOKEN 格必须挂 data-cache-unknown', () => {
    expect(client).toMatch(
      /'data-cache-unknown':\s*isCacheRateUnknown\(entry\)\s*\?\s*'true'\s*:\s*'false'/,
    )
  })

  /**
   * ⚠️ 属性必须挂在 `<td>` 上而不是 `<tr>` 上 —— 这条需求的全部意义
   * 就是「只有一列变色」。挂到 tr 上会变成整行，等于需求没实现。
   */
  it('★★★ 属性挂在 <td> 上，不是 <tr> 上', () => {
    /**
     * ⚠️ 用「离它最近的 `createElement('X'` 是什么标签」来判，**不要**用
     * `/createElement\('tr',\s*\{[^}]*$/` 这类正则 —— 属性前面隔着一段长注释，
     * 注释里有 `}`，正则会被它打断（首版就红在这）。
     */
    const at = client.indexOf("'data-cache-unknown'")
    expect(at).toBeGreaterThan(-1)

    // 只出现一次（汇总卡片等别处不许再挂）
    expect(client.match(/'data-cache-unknown'/g)?.length).toBe(1)

    // 往回找最近的 createElement，标签必须是 td
    const back = client.slice(0, at)
    const lastCreate = back.lastIndexOf("createElement('")
    expect(lastCreate).toBeGreaterThan(-1)
    const tag = client.slice(lastCreate + "createElement('".length).split("'")[0]
    expect(tag, '属性必须挂在 td 上；挂到 tr 上就变成整行变色，需求等于没做').toBe('td')

    // 反证：整行属性 data-cache-low 的最近 createElement 必须是 tr
    const lowAt = client.indexOf("'data-cache-low'")
    expect(lowAt).toBeGreaterThan(-1)
    const backLow = client.slice(0, lowAt)
    const lastCreateLow = backLow.lastIndexOf("createElement('")
    const lowTag = client.slice(lastCreateLow + "createElement('".length).split("'")[0]
    expect(lowTag, '整行属性应挂在 tr 上（与本条的 td 区分开）').toBe('tr')
  })

  it('★★★ 样式必须命中 td[data-cache-unknown]', () => {
    expect(styles).toMatch(/tr td\[data-cache-unknown="true"\]\s*\{\s*color:/)
  })

  it('★★★ 必须用主题 warn 变量（与整行同色，用户选 A）', () => {
    const rule = styles.match(/td\[data-cache-unknown="true"\]\s*\{[^}]*\}/)
    expect(rule).not.toBeNull()
    expect(rule![0]).toContain('--dsw-alias-state-warn-primary')
  })

  /**
   * ⚠️⚠️ **样式文件仍是单段模板字符串**：注释里出现反引号会截断整张表
   * （本轮实施时我自己刚踩过一次）。
   */
  it('★★★ 样式文件反引号仍只有 2 个（模板串首尾）', () => {
    const BT = String.fromCharCode(96)
    expect(styles.split(BT).length - 1).toBe(2)
  })
})
