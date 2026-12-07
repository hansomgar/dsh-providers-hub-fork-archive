/**
 * **失败详情（C+B）**（2026-12-08，用户需求）。
 *
 * ## 用户原话
 *
 * > 「现在统计用量失败时，在失败处有一个tooltip，但是显示的信息太少了，
 * >  看不出来失败具体情况及原因，你重新设计一个可以看出完整上游返回情况
 * >  和失败原因的方案出来让我选择」
 *
 * ## 采纳的方案
 *
 * - **C**：结构化采集（code / HTTP 状态 / 请求号 / 重试等待 / cause 链）
 *   + 点开详情弹窗 + 一键复制
 * - **B**：在 fetch 层旁路捕获**上游原始错误响应体**
 * - 用户明确：**只存内存**，不写盘、不写日志
 *
 * ## 本文件守什么
 *
 * 1. 纯函数的分段/文案（缺字段降级、成功行空、复制文本自包含）
 * 2. `error-body-capture` 的三条硬边界：并发隔离、只留首条、限量读取
 * 3. 三层接线（记账 → 账本 → 展示）任一漏掉都不许静默
 */
import { describe, expect, it, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  failureDetailSections,
  failureDetailText,
} from '../../plugin-src/client/token-ledger-panel.js'
import {
  captureErrorBodyFromResponse,
  currentErrorBodyStore,
  MAX_CAPTURED_BODY_BYTES,
  withErrorBodyCapture,
  wrapFetchForErrorBody,
  type ErrorBodyStore,
} from '../../src/error-body-capture.js'
import {
  readTokenLedger,
  recordTokenUsage,
  resetTokenLedgerForTests,
} from '../../src/token-ledger.js'

const here = dirname(fileURLToPath(import.meta.url))
const client = readFileSync(resolve(here, '../../plugin-src/client/jet-hub.js'), 'utf8')

/** 构造一个带 body 的 Response。 */
function responseOf(status: number, body: string): Response {
  return new Response(body, { status })
}

describe('failureDetailSections：分段与缺字段降级', () => {
  const FULL = Object.freeze({
    ts: 1_765_000_000_000,
    channel: 'direct',
    provider: 'officeace',
    model: 'deepseek-v4',
    accountId: 'acc-1',
    error: 'officeace: upstream said no',
    errorCode: 'AUTH',
    httpStatus: 401,
    requestId: 'req-abc',
    retryAfterMs: 45_000,
    errorCause: 'fetch failed ← ECONNRESET',
    durationMs: 10_570,
    upstreamBody: '{"error":{"code":"11128"}}',
  })

  it('★★★ 全字段：五段齐全', () => {
    const titles = failureDetailSections(FULL).map((s) => s.title)
    expect(titles).toEqual([
      '失败原因',
      '上游信息',
      '底层原因（cause 链）',
      '请求上下文',
      '上游原始返回',
    ])
  })

  it('★★★ 只有 error（普通 Error / 老数据）：只出两段，不写占位符', () => {
    const sections = failureDetailSections({
      error: 'fetch failed',
      provider: 'trae',
      durationMs: 100,
      ts: FULL.ts,
    })
    expect(sections.map((s) => s.title)).toEqual(['失败原因', '请求上下文'])
    // ⚠️ 关键：缺的字段**不渲染那一行**，而不是显示「未知」/「-」
    const facts = sections.find((s) => s.title === '上游信息')
    expect(facts).toBeUndefined()
    const joined = JSON.stringify(sections)
    expect(joined).not.toContain('未知')
    expect(joined).not.toContain('"-"')
  })

  it('★★★ 成功行（没有 error）⇒ 零段落', () => {
    expect(failureDetailSections({ provider: 'x', inputTokens: 1 })).toEqual([])
    expect(failureDetailSections(null)).toEqual([])
    expect(failureDetailSections(undefined)).toEqual([])
  })

  /**
   * ⚠️ **空串也必须算「没有失败原因」**（变异实测 M8）：
   * 只判 `typeof === 'string'` 时，`error: ''` 会产出「原因: 」这样的空段落。
   * 正常路径不该出现空串（记账侧已判长度），但老缓存/第三方写入不能靠假设。
   */
  it('★★★ error 为空串 ⇒ 零段落（不当成有原因）', () => {
    expect(failureDetailSections({ error: '', provider: 'x' })).toEqual([])
  })

  it('★★ 截断标记会体现在标题上', () => {
    const titles = failureDetailSections({ ...FULL, upstreamBodyTruncated: true }).map((s) => s.title)
    expect(titles).toContain('上游原始返回（已截断）')
  })

  it('★★ 重试等待给人读形式（秒 / 分秒）', () => {
    const rowsOf = (ms: number) => failureDetailSections({ ...FULL, retryAfterMs: ms })
      .find((s) => s.title === '上游信息').rows
      .find((r) => r.label === '上游要求等待').value
    expect(rowsOf(45_000)).toBe('45 秒')
    expect(rowsOf(150_000)).toBe('2 分 30 秒')
    expect(rowsOf(120_000)).toBe('2 分钟')
  })

  it('★★ 账号缺失显示「未归属」（与面板其他地方同口径）', () => {
    const rows = failureDetailSections({ error: 'x', provider: 'p', durationMs: 1, ts: FULL.ts })[1].rows
    expect(rows.find((r) => r.label === '账号').value).toBe('未归属')
  })
})

describe('failureDetailText：复制文本必须自包含', () => {
  it('★★★ 含段落标题与所有关键值（贴给上游/维护者能独立看懂）', () => {
    const text = failureDetailText({
      error: 'boom',
      errorCode: 'QUOTA_EXCEEDED',
      httpStatus: 429,
      requestId: 'req-xyz',
      provider: 'qoder',
      model: 'm1',
      upstreamBody: '{"msg":"quota"}',
      ts: 1_765_000_000_000,
      durationMs: 1_000,
    })
    expect(text).toContain('## 失败原因')
    expect(text).toContain('原因: boom')
    expect(text).toContain('错误码: QUOTA_EXCEEDED')
    expect(text).toContain('HTTP 状态: 429')
    expect(text).toContain('上游请求号: req-xyz')
    expect(text).toContain('供应商: qoder')
    expect(text).toContain('上游原始返回')
    expect(text).toContain('{"msg":"quota"}')
  })

  it('★ 成功行复制出来是空串（按钮不该给出半截内容）', () => {
    expect(failureDetailText({ provider: 'x' })).toBe('')
  })
})

describe('★★★ error-body-capture：并发隔离 / 首条优先 / 限量', () => {
  it('★★★ 并发请求各持一槽，互不覆盖', async () => {
    /**
     * ⚠️ 这是本模块**唯一不可让步**的性质：模块级「最近一次 body」会把
     * A 的失败信息挂到 B 上，那比没有更糟（错误归因会误导排查方向）。
     */
    const runOne = (label: string, status: number, body: string, delayMs: number) => {
      const store: ErrorBodyStore = {}
      return withErrorBodyCapture(
        (async function* () {
          await new Promise((r) => setTimeout(r, delayMs))
          await captureErrorBodyFromResponse(responseOf(status, body))
          yield label
        })(),
        store,
      )[Symbol.asyncIterator]().next().then(() => store)
    }
    const [a, b] = await Promise.all([
      runOne('A', 401, 'body-of-A', 20),
      runOne('B', 429, 'body-of-B', 0),
    ])
    expect(a.body).toBe('body-of-A')
    expect(a.status).toBe(401)
    expect(b.body).toBe('body-of-B')
    expect(b.status).toBe(429)
  })

  it('★★★ 只留首条（换号多次不覆盖最初根因）', async () => {
    const store: ErrorBodyStore = {}
    await withErrorBodyCapture(
      (async function* () {
        await captureErrorBodyFromResponse(responseOf(429, 'first-429'))
        await captureErrorBodyFromResponse(responseOf(500, 'second-500'))
        yield 1
      })(),
      store,
    )[Symbol.asyncIterator]().next()
    expect(store.body).toBe('first-429')
    expect(store.status).toBe(429)
  })

  it('★★★ 超长 body 被截断并标记（防整页 HTML 撑爆内存）', async () => {
    /**
     * ⚠️⚠️ **这里必须用字面量 4096，不能用 `MAX_CAPTURED_BODY_BYTES`**
     * （变异实测 M3 无牙）：首版全用常量 ⇒ 把常量改成 9900 万，输入
     * `常量 × 3` 和期望 `常量` 一起变大，断言仍然通过 —— 同义反复。
     */
    expect(MAX_CAPTURED_BODY_BYTES).toBe(4096)
    const store: ErrorBodyStore = {}
    const huge = 'x'.repeat(20_000)
    await withErrorBodyCapture(
      (async function* () {
        await captureErrorBodyFromResponse(responseOf(502, huge))
        yield 1
      })(),
      store,
    )[Symbol.asyncIterator]().next()
    expect(store.body?.length).toBe(4096)
    expect(store.truncated).toBe(true)
  })

  it('★★ 成功响应不捕获（零噪音）', async () => {
    const store: ErrorBodyStore = {}
    await withErrorBodyCapture(
      (async function* () {
        await captureErrorBodyFromResponse(responseOf(200, 'ok'))
        yield 1
      })(),
      store,
    )[Symbol.asyncIterator]().next()
    expect(store.body).toBeUndefined()
  })

  it('★★ 空 body 不写（避免展示层出现空段落）', async () => {
    const store: ErrorBodyStore = {}
    await withErrorBodyCapture(
      (async function* () {
        await captureErrorBodyFromResponse(responseOf(500, '   '))
        yield 1
      })(),
      store,
    )[Symbol.asyncIterator]().next()
    expect(store.body).toBeUndefined()
  })

  it('★★ 没有大上下文时安全（不在 ALS 里 ⇒ 静默跳过，不抛）', async () => {
    // 不在 withErrorBodyCapture 内
    expect(currentErrorBodyStore()).toBeUndefined()
    await expect(captureErrorBodyFromResponse(responseOf(400, 'x'))).resolves.toBe(false)
  })
})

describe('★★★ wrapFetchForErrorBody：对适配器完全透明', () => {
  it('★★★ 成功响应原样返回、body 未被消费', async () => {
    const inner = async () => responseOf(200, 'hello')
    const wrapped = wrapFetchForErrorBody(inner as unknown as typeof fetch)
    const store: ErrorBodyStore = {}
    let bodySeenByCaller = ''
    await withErrorBodyCapture(
      (async function* () {
        const res = await wrapped('https://example.invalid')
        bodySeenByCaller = await res.text() // ⚠️ 调用方仍能读到 body
        yield 1
      })(),
      store,
    )[Symbol.asyncIterator]().next()
    expect(bodySeenByCaller).toBe('hello')
    expect(store.body).toBeUndefined()
  })

  it('★★★ 失败响应：调用方仍能读 body，同时槽里有副本', async () => {
    const inner = async () => responseOf(401, '{"error":"bad token"}')
    const wrapped = wrapFetchForErrorBody(inner as unknown as typeof fetch)
    const store: ErrorBodyStore = {}
    let seenByCaller = ''
    await withErrorBodyCapture(
      (async function* () {
        const res = await wrapped('https://example.invalid')
        seenByCaller = await res.text()
        yield 1
      })(),
      store,
    )[Symbol.asyncIterator]().next()
    expect(seenByCaller).toBe('{"error":"bad token"}')
    expect(store.body).toBe('{"error":"bad token"}')
    expect(store.status).toBe(401)
  })

  it('★★ 内层抛错时原样上抛（包装层不吞网络错误）', async () => {
    const inner = async () => { throw new TypeError('fetch failed') }
    const wrapped = wrapFetchForErrorBody(inner as unknown as typeof fetch)
    await expect(wrapped('https://example.invalid')).rejects.toThrow('fetch failed')
  })
})

describe('★★★ 账本透传：结构化字段 + 上游 body', () => {
  beforeEach(() => {
    resetTokenLedgerForTests()
  })

  it('★★★ 全部失败字段都能落进账本并被读出', () => {
    recordTokenUsage({
      ts: 1_765_000_000_000,
      channel: 'direct',
      provider: 'officeace',
      model: 'm',
      usageReported: false,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 10_000,
      error: 'officeace: boom',
      errorCode: 'AUTH',
      httpStatus: 401,
      requestId: 'req-1',
      retryAfterMs: 45_000,
      errorCause: 'fetch failed ← ECONNRESET',
      upstreamBody: '{"error":"x"}',
      upstreamBodyTruncated: true,
    })
    const [entry] = readTokenLedger().entries
    expect(entry.errorCode).toBe('AUTH')
    expect(entry.httpStatus).toBe(401)
    expect(entry.requestId).toBe('req-1')
    expect(entry.retryAfterMs).toBe(45_000)
    expect(entry.errorCause).toBe('fetch failed ← ECONNRESET')
    expect(entry.upstreamBody).toBe('{"error":"x"}')
    expect(entry.upstreamBodyTruncated).toBe(true)
  })

  /**
   * ⚠️⚠️ **零回归面**：老调用点只传 `error` 时，记录形状必须与改前一致
   * （这些新字段**全部缺席**，不是空串/0）。
   */
  it('★★★ 只传 error 时新字段全部缺席（不是空值）', () => {
    recordTokenUsage({
      ts: 1_765_000_000_000,
      channel: 'direct',
      provider: 'p',
      model: 'm',
      usageReported: false,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 1,
      error: 'only message',
    })
    const [entry] = readTokenLedger().entries
    expect(entry.error).toBe('only message')
    for (const key of ['errorCode', 'httpStatus', 'requestId', 'retryAfterMs', 'errorCause', 'upstreamBody']) {
      expect(Object.hasOwn(entry, key), `${key} 不该出现`).toBe(false)
    }
  })

  it('★★ 上游 body 超 4096 时被账本再次截断（双保险）', () => {
    recordTokenUsage({
      ts: 1_765_000_000_000,
      channel: 'direct',
      provider: 'p',
      model: 'm',
      usageReported: false,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 1,
      error: 'x',
      upstreamBody: 'y'.repeat(10_000),
    })
    expect(readTokenLedger().entries[0].upstreamBody?.length).toBe(4096)
  })
})

describe('★★★ 接线守卫（三层任一漏掉都静默失效）', () => {
  it('★★★ 记账点必须包 withErrorBodyCapture', () => {
    const src = readFileSync(resolve(here, '../../src/llm-register-compat.ts'), 'utf8')
    expect(src).toMatch(/withErrorBodyCapture\(/)
  })

  it('★★★ 记账点必须把结构化字段透传给 recordTokenUsage', () => {
    const src = readFileSync(resolve(here, '../../src/llm-register-compat.ts'), 'utf8')
    for (const key of ['errorCode', 'httpStatus', 'requestId', 'retryAfterMs', 'errorCause', 'upstreamBody']) {
      expect(src, `${key} 没透传`).toContain(`${key}:`)
    }
  })

  it('★★★ 推理适配器的 fetch 必须被包装（否则 B 对那家完全失效）', () => {
    /**
     * ⚠️⚠️ **每家的 `fetchImpl` 是各写一份的** —— 全仓没有统一基类
     * （`llm-adapter.ts` 只是 `CodeArtsAdapter`，不是公共基类）。
     * 只包一处是最容易犯的错：功能对一家生效、对其余全部静默无效。
     *
     * ⚠️ `qoder-adapter.ts` **刻意不在名单里**：它有
     * `hasInjectedFetchImpl`（`fetchImpl !== baselineFetch`）身份判据，
     * 包装会让它恒判「已注入」⇒ 跳过 per-账号出口代理。
     * 它另有 3 处 `errorDetail()` 已把上游报文写进 message，收益本就低。
     */
    const wrapped = [
      'llm-adapter.ts',
      'accio-adapter.ts',
      'astudio-adapter.ts',
      'buddy-adapter.ts',
      'cline-adapter.ts',
      'lobsterai-adapter.ts',
      'loomy-adapter.ts',
      'magicrew-adapter.ts',
      'raccoon-adapter.ts',
      'trae-adapter.ts',
      'zcode-adapter.ts',
    ]
    for (const file of wrapped) {
      const src = readFileSync(resolve(here, '../../src', file), 'utf8')
      expect(src, `${file} 没包 fetch`).toMatch(/this\.fetchImpl = wrapFetchForErrorBody\(/)
    }
  })

  /**
   * ⚠️ **qoder 必须保持不包装**（反向守卫）：它的身份判据是
   * `fetchImpl !== baselineFetch`，包装会让出口代理那条腿静默失效
   * （换号只换凭据、出口没换 —— 本仓有真实故障记录）。
   */
  it('★★★ qoder 必须保持不包装（身份判据会被包装破坏）', () => {
    const src = readFileSync(resolve(here, '../../src/qoder-adapter.ts'), 'utf8')
    expect(src).not.toMatch(/this\.fetchImpl = wrapFetchForErrorBody\(/)
    expect(src).toMatch(/this\.fetchImpl = options\.fetchImpl \?\? fetch/)
  })

  it('★★★ 失败格必须是可点按钮，且绑到 setFailureDetail', () => {
    /**
     * ⚠️ 必须同时断言**是 button 元素**（变异实测 M9）：
     * 只断言类名 `dim-jh-ledgerFailureBtn` 时，把 `createElement('button'`
     * 换成 `'span'` 仍然绿 —— 而 span 上的 onClick 在键盘上不可达，
     * 等于把「可点开」这个能力悄悄拿掉了。
     */
    expect(client).toMatch(
      /React\.createElement\('button',\s*\{\s*className: 'dim-jh-ledgerFailureBtn'/,
    )
    expect(client).toMatch(/onClick:\s*\(\)\s*=>\s*setFailureDetail\(entry\)/)
  })

  it('★★★ 弹窗必须有复制按钮（用户要能贴给别人）', () => {
    expect(client).toContain('复制全部')
    expect(client).toMatch(/writeText\(/)
  })

  /**
   * ⚠️ 弹窗必须挂在 `renderEntries` 里（两种外壳共用）。
   * 挂进 modal 分支会动
   * `token-ledger-panel.spec.ts` 的 `client.slice(modalIdx, ... 'dim-jh-modalBody')`
   * 窗口，让上游护栏变红。
   */
  it('★★★ 弹窗挂在 renderEntries 内（不动 modal 外壳窗口）', () => {
    const entriesAt = client.indexOf('const renderEntries = () =>')
    const dialogAt = client.indexOf("React.createElement(LedgerFailureDialog, {")
    const paneAt = client.indexOf("if (chrome === 'pane')")
    expect(entriesAt).toBeGreaterThan(-1)
    expect(dialogAt).toBeGreaterThan(entriesAt)
    expect(dialogAt, '弹窗不该落在 pane/modal 外壳分支里').toBeLessThan(paneAt)
  })
})