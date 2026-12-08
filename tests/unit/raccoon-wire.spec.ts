/**
 * `src/raccoon-wire.ts` 的传输层守卫。
 *
 * 用**普通 TCP 本地服务端**驱动整条解析链（不需要伪造 TLS 证书）——
 * 这正是把 `raccoonWireExchange` 单独导出的原因。
 *
 * ⚠️ 其中「正文随响应头一起到达」那条是**真实缺陷的回归**：
 * 旧实现的 `received` 从 0 起算、没把 `head.rest` 计入 ⇒ 小响应的
 * `content-length` 判据永不成立 ⇒ 循环一直等下一块数据，业务端点表现为
 * 「状态 200 但读不出 body，读体抛 abort（靠调用方 timeout 才断开）」。
 */
import { describe, expect, it } from 'vitest'
import { createServer, connect, type Socket } from 'node:net'
import { createGzip, createBrotliCompress } from 'node:zlib'
import { raccoonWireExchange } from '../../src/raccoon-wire.js'

/** 起一个只回一次的本地服务端；`handler` 拿到客户端 socket，自行写响应。 */
async function serveOnce(handler: (sock: Socket) => void): Promise<{ port: number; close: () => void }> {
  const server = createServer((sock) => {
    /** 收完请求头就交给 handler（不解析内容，够用）。 */
    let buf = ''
    const onData = (c: Buffer): void => {
      buf += c.toString('latin1')
      if (buf.includes('\r\n\r\n')) {
        sock.removeListener('data', onData)
        handler(sock)
      }
    }
    sock.on('data', onData)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return { port, close: () => server.close() }
}

/** 在给定端口上跑一次交换，返回完整响应文本。 */
async function exchange(port: number, opts: { readIdleTimeoutMs?: number } = {}): Promise<{ status: number; text: string; headers: ReadonlyMap<string, string> }> {
  const sock = connect(port, '127.0.0.1')
  await new Promise<void>((r) => sock.once('connect', r))
  const res = await raccoonWireExchange(sock, {
    host: '127.0.0.1',
    path: '/probe',
    method: 'GET',
    headers: [['Host', '127.0.0.1']],
    ...opts.readIdleTimeoutMs === undefined ? {} : { readIdleTimeoutMs: opts.readIdleTimeoutMs },
  })
  let text = ''
  for await (const part of res.stream) text += part
  return { status: res.status, text, headers: res.headers }
}

describe('raccoonWireExchange 正文解析', () => {
  it('★ 回归：正文随响应头**一起**到达（Content-Length）⇒ 必须立刻读完，不许挂住', async () => {
    const { port, close } = await serveOnce((sock) => {
      /** 响应头与正文**同一次 write** —— 就是线上小响应的形态。 */
      sock.write('HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nhello world')
      /** ⚠️ 故意**不关连接**：旧实现会在这里一直等下一块数据。 */
    })
    try {
      const t0 = Date.now()
      const out = await exchange(port, { readIdleTimeoutMs: 5000 })
      const ms = Date.now() - t0
      expect(out.status).toBe(200)
      expect(out.text).toBe('hello world')
      expect(ms, '必须立刻返回，而不是等到读空闲超时').toBeLessThan(2000)
    } finally { close() }
  })

  it('Content-Length 分两段到达 ⇒ 拼起来完整', async () => {
    const { port, close } = await serveOnce((sock) => {
      sock.write('HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nhel')
      setTimeout(() => { sock.write('lo world'); }, 30)
    })
    try {
      const out = await exchange(port)
      expect(out.text).toBe('hello world')
    } finally { close() }
  })

  it('chunked 分块（含被切断的块边界）⇒ 正确拼接', async () => {
    const { port, close } = await serveOnce((sock) => {
      sock.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n')
      setTimeout(() => {
        sock.write('6\r\n world\r\n')
        sock.write('0\r\n\r\n')
      }, 30)
    })
    try {
      const out = await exchange(port)
      expect(out.text).toBe('hello world')
    } finally { close() }
  })

  it('gzip 正文 ⇒ 自动解压', async () => {
    const { port, close } = await serveOnce((sock) => {
      const gz = createGzip()
      const chunks: Buffer[] = []
      gz.on('data', (c: Buffer) => chunks.push(c))
      gz.on('end', () => {
        const body = Buffer.concat(chunks)
        sock.write(`HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: ${body.length}\r\n\r\n`)
        sock.write(body)
      })
      gz.end('gzip payload')
    })
    try {
      const out = await exchange(port)
      expect(out.text).toBe('gzip payload')
    } finally { close() }
  })

  it('★ brotli 正文 ⇒ 自动解压（官方业务端点会回 br，必须支持）', async () => {
    const { port, close } = await serveOnce((sock) => {
      const br = createBrotliCompress()
      const chunks: Buffer[] = []
      br.on('data', (c: Buffer) => chunks.push(c))
      br.on('end', () => {
        const body = Buffer.concat(chunks)
        sock.write(`HTTP/1.1 200 OK\r\nContent-Encoding: br\r\nContent-Length: ${body.length}\r\n\r\n`)
        sock.write(body)
      })
      br.end('brotli payload')
    })
    try {
      const out = await exchange(port)
      expect(out.text).toBe('brotli payload')
    } finally { close() }
  })

  it('★ 响应头原样可读（大小写不敏感查找）', async () => {
    const { port, close } = await serveOnce((sock) => {
      sock.write('HTTP/1.1 200 OK\r\nX-Raccoon-Request-Id: abc\r\nContent-Length: 2\r\n\r\nok')
    })
    try {
      const out = await exchange(port)
      expect(out.headers.get('x-raccoon-request-id')).toBe('abc')
    } finally { close() }
  })

  it('★ 读空闲超时：服务端只发头不发正文 ⇒ 抛 timeout（不是无限等）', async () => {
    const { port, close } = await serveOnce((sock) => {
      sock.write('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nab')
      /** 之后再也不发 —— 模拟卡死。 */
    })
    try {
      await expect(exchange(port, { readIdleTimeoutMs: 120 })).rejects.toThrow(/read idle timeout/)
    } finally { close() }
  })
})