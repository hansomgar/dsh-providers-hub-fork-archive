import { describe, expect, it } from 'vitest'
import { QwenworkAdapter } from '../../src/qwenwork-adapter.js'

/**
 * ★★★ **换票与本地处理并行**（首字优化）。
 *
 * 旧顺序：读图 → 序列化 → `await mintTicket` → 发请求，换票 RTT 完全串行。
 * 新顺序：先发起换票，再做读图/序列化/payload，最后才 await。
 *
 * 本用例是**行为级**判据：`mintTicket` 必须在 `readImage` 之前被调用；
 * 改回旧顺序时第一条精确变红。图片形状必须是 `{type:'image',attachment:{attachmentId}}`
 * （`collectImages` 只认这个，写错会收集到 0 张图、测试失去意义）。
 */

const SSE = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
const ticket = () => ({ token: 'm', baseUrl: 'https://api1.example.fake', expiresAtMs: Date.now() + 3_600_000 })

describe('qwenworkintl 换票与本地处理并行', () => {
  it('★★★ mintTicket 在 readImage 之前发起（与本地工作重叠）', async () => {
    const order: string[] = []
    const ad = new QwenworkAdapter({
      slots: async () => [{ id: 'a1', accessToken: 't' }],
      mintTicket: async () => {
        order.push('mintTicket:start')
        return ticket()
      },
      readImage: async () => {
        order.push('readImage:start')
        await new Promise((r) => setTimeout(r, 5))
        order.push('readImage:end')
        return { mediaType: 'image/png', data: new Uint8Array([1, 2, 3]) }
      },
      fetchImpl: async (url) => {
        // 目录请求与推理请求都走 fetchImpl，必须用 URL 区分。
        order.push(`fetch:${String(url)}`)
        return new Response(SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    for await (const _chunk of ad.stream({
      model: 'qwen4-max',
      messages: [{ role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'a1' } }] }],
    })) { /* 消费 */ }
    expect(order, '必须先收集到图片（否则判据无意义）').toContain('readImage:start')
    expect(order.some((x) => x.includes('/v1/chat/completions')), '必须真的发出推理请求').toBe(true)
    expect(
      order.indexOf('mintTicket:start'),
      `换票必须先于读图发起（实际顺序：${order.join(' → ')}）`,
    ).toBeLessThan(order.indexOf('readImage:start'))
  })

  it('★★★ 滚动预热：A 用时预热 B；A 失败换 B 时继续预热 C', async () => {
    const events: string[] = []
    let inferenceCalls = 0
    const ad = new QwenworkAdapter({
      slots: async () => [
        { id: 'A', accessToken: 'ta' },
        { id: 'B', accessToken: 'tb' },
        { id: 'C', accessToken: 'tc' },
      ],
      mintTicket: async (slot) => {
        events.push(`mint:${slot.id}`)
        return ticket()
      },
      fetchImpl: async () => {
        events.push('infer')
        inferenceCalls += 1
        // A 第一次推理失败 → 换 B；B 成功。
        return inferenceCalls === 1
          ? new Response('server error', { status: 500 })
          : new Response(SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    for await (const _chunk of ad.stream({ model: 'flash', messages: [{ role: 'user', content: 'hi' }] })) { /* 消费 */ }
    expect(events, 'A 选定后先预热 B，再使用 A；换到 B 后又预热 C，再使用 B').toEqual([
      'mint:B', 'mint:A', 'infer',
      'mint:C', 'mint:B', 'infer',
    ])
  })

  it('★★ 单账号没有下一个槽，不预热', async () => {
    const events: string[] = []
    const ad = new QwenworkAdapter({
      slots: async () => [{ id: 'A', accessToken: 'ta' }],
      mintTicket: async (slot) => {
        events.push(`mint:${slot.id}`)
        return ticket()
      },
      fetchImpl: async () => {
        events.push('infer')
        return new Response(SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    for await (const _chunk of ad.stream({ model: 'flash', messages: [{ role: 'user', content: 'hi' }] })) { /* 消费 */ }
    expect(events).toEqual(['mint:A', 'infer'])
  })

  it('★★ 下一个槽预热失败不影响当前槽成功', async () => {
    const events: string[] = []
    const ad = new QwenworkAdapter({
      slots: async () => [
        { id: 'A', accessToken: 'ta' },
        { id: 'B', accessToken: 'tb' },
      ],
      mintTicket: async (slot) => {
        events.push(`mint:${slot.id}`)
        if (slot.id === 'B') throw new Error('prewarm-failed-must-not-affect-A')
        return ticket()
      },
      fetchImpl: async () => {
        events.push('infer')
        return new Response(SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    let msg = ''
    try {
      for await (const _chunk of ad.stream({ model: 'flash', messages: [{ role: 'user', content: 'hi' }] })) { /* 消费 */ }
    } catch (e) {
      msg = String(e)
    }
    expect(msg, '预热失败不得让主请求失败').toBe('')
    expect(events).toEqual(['mint:B', 'mint:A', 'infer'])
  })
  it('★★ 读图先失败时不发请求，换票的拒绝不会反噬为未处理异常', async () => {
    const order: string[] = []
    const ad = new QwenworkAdapter({
      slots: async () => [{ id: 'a1', accessToken: 't' }],
      mintTicket: async () => {
        order.push('mintTicket:start')
        throw new Error('ticket-should-not-mask-image-error')
      },
      readImage: async () => {
        order.push('readImage:start')
        throw new Error('image-read-failed')
      },
      fetchImpl: async (url) => {
        order.push(`fetch:${String(url)}`)
        return new Response(SSE, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    let msg = ''
    try {
      for await (const _chunk of ad.stream({
        model: 'qwen4-max',
        messages: [{ role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'a1' } }] }],
      })) { /* 消费 */ }
    } catch (e) {
      msg = String(e)
    }
    // 读图失败被 resolveImageUrls 转成 LlmError 或直接抛出；关键是**不得**发出推理请求。
    // 注意：目录请求允许存在（resolveModel 可能拉目录），只能禁 `/v1/chat/completions`。
    expect(order.some((x) => x.includes('/v1/chat/completions')), '不得发出推理请求').toBe(false)
    expect(msg, '错误不应被换票的拒绝掩盖').not.toContain('ticket-should-not-mask-image-error')
  })
})
