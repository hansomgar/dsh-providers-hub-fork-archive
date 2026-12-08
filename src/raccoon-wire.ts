/**
 * ★★★ **Raccoon 的原始 TLS 传输层**（2026-12-09 用户要求「严格对齐官方桌面端」）。
 *
 * ## 为什么不能用 `fetch` / `node:http`
 *
 * 官方 `box-agent-acp.exe` 用 **Python httpx + OpenAI SDK**，它的请求头有三个特征
 * 是 Node 标准客户端**做不到**的（全部实测，见 `docs/agent-notes/providers-raccoon-wire-alignment.md`）：
 *
 * | 传输层 | 头名大小写 | 头顺序 | 多余头 | 中文头值 |
 * |---|---|---|---|---|
 * | `fetch`（undici）| `Connection` 被降级 | Host/Connection 位置乱 | **多发** `accept-language: *`、`sec-fetch-mode: cors` | 需 latin1 转码 |
 * | `node:http` | ✅ 全保留 | ❌ Host 与 Content-Length 被排到末尾 | ✅ 无 | ❌ 二次编码 / `ERR_INVALID_CHAR` |
 * | **本模块（raw tls）** | ✅ | ✅ | ✅ | ✅ 原始 UTF-8 字节 |
 *
 * ## 关键点
 *
 * 1. **头是有序数组**，本模块**原样按序写出**，不排序、不改大小写；
 * 2. **头值可以是 `Buffer`** —— 官方 `X-RACCOON-Title: 你好` 与
 *    `User-Agent: … 商汤小浣熊/1.3.0 …` 都是**中文**，只有按字节写才正确；
 * 3. `Content-Length` 由本模块按 body **字节数**补（调用方不必填）；
 * 4. 上游对话端点是 `Transfer-Encoding: chunked` 的 SSE ⇒ 必须自己解 chunked；
 * 5. 官方 `x-stainless-read-timeout: 1200.0` 的语义是**两次字节之间的间隔**
 *    （不是总时长）⇒ 本模块的 `readIdleTimeoutMs` 每次收到数据就重置。
 *
 * @module src/raccoon-wire
 */
import { connect, type TLSSocket } from 'node:tls'
import { gunzipSync, inflateSync, brotliDecompressSync, createGunzip, createInflate, createBrotliDecompress } from 'node:zlib'
import { Readable } from 'node:stream'
import type { Transform } from 'node:stream'

/** 一条请求头：名字保持调用方给的大小写，值可以是字符串或原始字节。 */
export type RaccoonWireHeader = readonly [name: string, value: string | Buffer]

export interface RaccoonWireRequest {
  /** 目标主机（同时用作 TLS SNI）。 */
  readonly host: string
  /** 请求路径，含 query（如 `/api/web/llm/v2/chat/completions`）。 */
  readonly path: string
  readonly method?: 'GET' | 'POST'
  /** **有序**头列表；`Host` 建议放第一位（官方就是），`Content-Length` 由本模块补。 */
  readonly headers: readonly RaccoonWireHeader[]
  /** 请求体（字符串，按 UTF-8 落字节）。 */
  readonly body?: string
  /** 中止信号：触发即销毁连接并抛 `AbortError`。 */
  readonly signal?: AbortSignal
  /**
   * **读空闲**超时（两次 data 之间的最大间隔），缺省 1200s（= 官方
   * `x-stainless-read-timeout` 的值）。⚠️ 不是总时长。
   */
  readonly readIdleTimeoutMs?: number
  /** 建连超时，缺省 30s。 */
  readonly connectTimeoutMs?: number
}

export interface RaccoonWireResponse {
  readonly status: number
  readonly statusText: string
  /** 响应头（**键一律小写**，便于查找；重复头用 `, ` 合并）。 */
  readonly headers: ReadonlyMap<string, string>
  /** 已解 chunked、已解 gzip/deflate 的文本流。 */
  readonly stream: AsyncIterable<string>
}

const DEFAULT_READ_IDLE_MS = 1_200_000
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000
/** 响应头最大字节数（防止上游异常时无限累积）。 */
const MAX_HEAD_BYTES = 64 * 1024

/** 把一条头写进缓冲（值按字节拼接，保 UTF-8 原样）。 */
function pushHeader(parts: Buffer[], name: string, value: string | Buffer): void {
  parts.push(Buffer.from(name + ': ', 'latin1'))
  parts.push(typeof value === 'string' ? Buffer.from(value, 'utf8') : value)
  parts.push(Buffer.from('\r\n', 'latin1'))
}

/**
 * 组装请求头块。
 *
 * ⚠️ `Content-Length` 只在**调用方没给**且**有 body** 时补 —— 补在**最后**，
 *    与官方（`Content-Length` 恒在末位）一致。
 */
function buildHead(req: RaccoonWireRequest, bodyBytes: Buffer): Buffer {
  const parts: Buffer[] = []
  parts.push(Buffer.from(`${req.method ?? 'POST'} ${req.path} HTTP/1.1\r\n`, 'latin1'))
  let hasLength = false
  for (const [name, value] of req.headers) {
    if (name.toLowerCase() === 'content-length') hasLength = true
    pushHeader(parts, name, value)
  }
  if (!hasLength && bodyBytes.length > 0) pushHeader(parts, 'Content-Length', String(bodyBytes.length))
  parts.push(Buffer.from('\r\n', 'latin1'))
  return Buffer.concat(parts)
}

/** 解析状态行与响应头。 */
function parseHead(text: string): { status: number; statusText: string; headers: Map<string, string> } {
  const lines = text.split('\r\n')
  const statusLine = lines.shift() ?? ''
  const m = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\s*(.*)$/i.exec(statusLine)
  const status = m === null ? 0 : Number(m[1])
  const statusText = m === null ? '' : (m[2] ?? '')
  const headers = new Map<string, string>()
  for (const line of lines) {
    if (line === '') continue
    const i = line.indexOf(':')
    if (i <= 0) continue
    const k = line.slice(0, i).trim().toLowerCase()
    const v = line.slice(i + 1).trim()
    const prev = headers.get(k)
    headers.set(k, prev === undefined ? v : prev + ', ' + v)
  }
  return { status, statusText, headers }
}

/** 增量 chunked 解码器（能处理被切断的块）。 */
class ChunkedDecoder {
  private buf: Buffer = Buffer.alloc(0)
  private remaining = 0
  private done = false

  /** 喂入原始字节，返回本次能解析出的正文块。 */
  push(chunk: Buffer): Buffer[] {
    if (this.done) return []
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk])
    const out: Buffer[] = []
    for (;;) {
      if (this.remaining > 0) {
        if (this.buf.length === 0) break
        const take = Math.min(this.remaining, this.buf.length)
        out.push(this.buf.subarray(0, take))
        this.buf = this.buf.subarray(take)
        this.remaining -= take
        if (this.remaining > 0) break
        /** 块尾的 CRLF */
        if (this.buf.length < 2) break
        this.buf = this.buf.subarray(2)
        continue
      }
      const eol = this.buf.indexOf('\r\n')
      if (eol < 0) break
      const sizeLine = this.buf.subarray(0, eol).toString('latin1')
      const size = Number.parseInt(sizeLine.split(';')[0] ?? '', 16)
      this.buf = this.buf.subarray(eol + 2)
      if (!Number.isFinite(size)) { this.done = true; break }
      if (size === 0) { this.done = true; break }
      this.remaining = size
    }
    return out
  }

  get finished(): boolean { return this.done }
}

/** 建连（带 connect 超时与 abort）。 */
function dial(req: RaccoonWireRequest): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: req.host, port: 443, servername: req.host })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      sock.destroy()
      reject(new Error('raccoon-wire: connect timeout'))
    }, req.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS)
    const onAbort = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      reject(abortError())
    }
    req.signal?.addEventListener('abort', onAbort, { once: true })
    sock.once('secureConnect', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.signal?.removeEventListener('abort', onAbort)
      resolve(sock)
    })
    sock.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
  })
}

/** 与宿主 `AbortSignal` 语义一致的错误（上层按 `name === 'AbortError'` 判断）。 */
function abortError(): Error {
  const e = new Error('raccoon-wire: aborted')
  e.name = 'AbortError'
  return e
}

/**
 * 发一次请求，返回**已解析头 + 正文流**。
 *
 * ⚠️ 正文流是**惰性**的：调用方不消费就不会继续读 socket（背压友好）。
 */
export async function raccoonWireRequest(req: RaccoonWireRequest): Promise<RaccoonWireResponse> {
  return await raccoonWireExchange(await dial(req), req)
}

/**
 * 在**已连好的 socket** 上做一次完整 HTTP/1.1 交换（写请求 → 解析头 → 返回正文流）。
 *
 * ⚠️ 单独导出是为了**可测**：单测可以用普通 `net` 的本地服务端驱动整条解析链
 * （chunked / gzip / brotli / Content-Length / 读空闲 / abort），
 * 而不必伪造 TLS 证书。生产路径由 {@link raccoonWireRequest} 建连后调用它。
 */
export async function raccoonWireExchange(
  sock: import('node:net').Socket,
  req: RaccoonWireRequest,
): Promise<RaccoonWireResponse> {
  const bodyBytes = req.body === undefined ? Buffer.alloc(0) : Buffer.from(req.body, 'utf8')
  sock.write(buildHead(req, bodyBytes))
  if (bodyBytes.length > 0) sock.write(bodyBytes)

  /** 先把响应头收全。 */
  const head = await new Promise<{ status: number; statusText: string; headers: Map<string, string>; rest: Buffer }>(
    (resolve, reject) => {
      let buf = Buffer.alloc(0)
      let idle: NodeJS.Timeout | undefined
      const armIdle = (): void => {
        if (idle !== undefined) clearTimeout(idle)
        idle = setTimeout(() => {
          cleanup()
          sock.destroy()
          reject(new Error('raccoon-wire: read idle timeout'))
        }, req.readIdleTimeoutMs ?? DEFAULT_READ_IDLE_MS)
      }
      const onAbort = (): void => { cleanup(); sock.destroy(); reject(abortError()) }
      const cleanup = (): void => {
        if (idle !== undefined) clearTimeout(idle)
        sock.removeListener('data', onData)
        sock.removeListener('error', onError)
        sock.removeListener('close', onClose)
        req.signal?.removeEventListener('abort', onAbort)
      }
      const onData = (chunk: Buffer): void => {
        armIdle()
        buf = Buffer.concat([buf, chunk])
        const sep = buf.indexOf('\r\n\r\n')
        if (sep < 0) {
          if (buf.length > MAX_HEAD_BYTES) {
            cleanup()
            sock.destroy()
            reject(new Error('raccoon-wire: response head too large'))
          }
          return
        }
        const parsed = parseHead(buf.subarray(0, sep).toString('latin1'))
        const rest = buf.subarray(sep + 4)
        cleanup()
        resolve({ ...parsed, rest })
      }
      const onError = (err: Error): void => { cleanup(); reject(err) }
      const onClose = (): void => { cleanup(); reject(new Error('raccoon-wire: socket closed before response head')) }
      req.signal?.addEventListener('abort', onAbort, { once: true })
      sock.on('data', onData)
      sock.once('error', onError)
      sock.once('close', onClose)
      armIdle()
    },
  )

  const decoder = new ChunkedDecoder()
  const chunked = (head.headers.get('transfer-encoding') ?? '').toLowerCase().includes('chunked')
  const encoding = (head.headers.get('content-encoding') ?? '').toLowerCase()
  const declaredLength = head.headers.get('content-length')

  /** 正文解压链（gzip / deflate / br；zstd 不支持 ⇒ 请求头里也不声明它）。 */
  let inflate: Transform | undefined
  if (encoding.includes('gzip')) inflate = createGunzip()
  else if (encoding.includes('deflate')) inflate = createInflate()
  /**
   * ★ **brotli 必须支持**：官方业务端点的 `Accept-Encoding` 含 `br`，
   * 而网关**真的**会回 brotli（实测：不解压时 `response.json()` 抛
   *  `Unexpected token`，业务端点整体读不到）。Node 自带。
   */
  else if (encoding.includes('br')) inflate = createBrotliDecompress()
  /**
   * ⚠️ **zstd 不支持**：Node 22 的 `zlib` 没有 `createZstdDecompress`
   * （Node 24 才有）⇒ 我们**不在请求头里声明 zstd**（见 `RACCOON_BROWSER_IDENTITY`），
   * 否则网关可能回一个我们解不开的响应体。声明与实现必须一致。
   */

  async function* textStream(): AsyncGenerator<string> {
    /**
     * ★★ **必须把「随响应头一起到达的那部分正文」计入 `received`**。
     *
     * 曾经的缺陷：`received` 从 0 起算、只在循环里累加，而小响应（余额 / 设置信息）
     * 的整个 body 常常和响应头**同一个 TCP 段**到达 ⇒ 全在 `head.rest` 里
     * ⇒ `received` 永远是 0 ⇒ `received >= content-length` 永不成立
     * ⇒ 循环**一直等下一块数据**，靠调用方的 timeout 才断开
     * （症状：业务端点「状态 200 但读不出 body」，读体抛 abort）。
     */
    let received = head.rest.length
    let pending: Buffer[] = head.rest.length > 0 ? (chunked ? decoder.push(head.rest) : [head.rest]) : []

    /** 把「原始正文块」转成文本（必要时先解压）。 */
    const toText = async (blocks: Buffer[]): Promise<string[]> => {
      if (blocks.length === 0) return []
      const raw = Buffer.concat(blocks)
      if (inflate === undefined) return [raw.toString('utf8')]
      /** 流式解压：把当前块推进 transform，收多少拿多少。 */
      return await new Promise<string[]>((resolve, reject) => {
        const outs: Buffer[] = []
        const onData = (d: Buffer): void => { outs.push(d) }
        inflate.on('data', onData)
        inflate.once('error', reject)
        inflate.write(raw, () => {
          inflate.removeListener('data', onData)
          inflate.removeListener('error', reject)
          resolve(outs.length === 0 ? [] : [Buffer.concat(outs).toString('utf8')])
        })
      })
    }

    const emit = async function* (blocks: Buffer[]): AsyncGenerator<string> {
      for (const t of await toText(blocks)) if (t.length > 0) yield t
    }

    yield* emit(pending)
    pending = []
    /** ★ 同上：head.rest 已收全时不能再进循环等数据。 */
    if (chunked && decoder.finished) { sock.destroy(); return }
    if (!chunked && declaredLength !== undefined && received >= Number(declaredLength)) {
      sock.destroy()
      return
    }

    for (;;) {
      const chunk = await new Promise<Buffer | null>((resolve, reject) => {
        let idle: NodeJS.Timeout | undefined
        const armIdle = (): void => {
          if (idle !== undefined) clearTimeout(idle)
          idle = setTimeout(() => { cleanup(); sock.destroy(); reject(new Error('raccoon-wire: read idle timeout')) }, req.readIdleTimeoutMs ?? DEFAULT_READ_IDLE_MS)
        }
        const onAbort = (): void => { cleanup(); sock.destroy(); reject(abortError()) }
        const cleanup = (): void => {
          if (idle !== undefined) clearTimeout(idle)
          sock.removeListener('data', onData)
          sock.removeListener('end', onEnd)
          sock.removeListener('close', onEnd)
          sock.removeListener('error', onError)
          req.signal?.removeEventListener('abort', onAbort)
        }
        const onData = (d: Buffer): void => { armIdle(); cleanup(); resolve(d) }
        const onEnd = (): void => { cleanup(); resolve(null) }
        const onError = (err: Error): void => { cleanup(); reject(err) }
        req.signal?.addEventListener('abort', onAbort, { once: true })
        sock.on('data', onData)
        sock.once('end', onEnd)
        sock.once('close', onEnd)
        sock.once('error', onError)
        armIdle()
      })
      if (chunk === null) break
      received += chunk.length
      const blocks = chunked ? decoder.push(chunk) : [chunk]
      yield* emit(blocks)
      if (chunked && decoder.finished) break
      if (!chunked && declaredLength !== undefined && received >= Number(declaredLength)) break
    }
    sock.destroy()
  }

  return { status: head.status, statusText: head.statusText, headers: head.headers, stream: textStream() }
}

/**
 * 把 {@link raccoonWireRequest} 包装成**标准 `Response`**。
 *
 * ⚠️ 这样 adapter 里既有的 `response.body.getReader()` / `response.ok` /
 *    错误分类逻辑**完全不用改**（迁移面最小）。
 */
export async function raccoonWireFetch(req: RaccoonWireRequest): Promise<Response> {
  const res = await raccoonWireRequest(req)
  const nodeStream = Readable.from(
    (async function* (): AsyncGenerator<Buffer> {
      for await (const text of res.stream) yield Buffer.from(text, 'utf8')
    })(),
  )
  const body = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>
  const headers = new Headers()
  for (const [k, v] of res.headers) headers.set(k, v)
  return new Response(body, { status: res.status, statusText: res.statusText, headers })
}

/** 一次性读完整个响应体（业务端点用；对话不要用这个）。 */
export async function raccoonWireText(req: RaccoonWireRequest): Promise<{ status: number; text: string; headers: ReadonlyMap<string, string> }> {
  const res = await raccoonWireRequest(req)
  let text = ''
  for await (const part of res.stream) text += part
  return { status: res.status, text, headers: res.headers }
}

/**
 * 把 `text` 里的 gzip/deflate 手动解开（**仅供单测**：验证解压链路）。
 * ⚠️ 运行期不用它 —— 解压已在 {@link raccoonWireRequest} 的流里做过。
 */
export function decodeForTest(raw: Buffer, encoding: string): string {
  const e = encoding.toLowerCase()
  if (e.includes('gzip')) return gunzipSync(raw).toString('utf8')
  if (e.includes('deflate')) return inflateSync(raw).toString('utf8')
  if (e.includes('br')) return brotliDecompressSync(raw).toString('utf8')
  return raw.toString('utf8')
}

/** 官方**业务端点**（Electron 渲染层）的 19 头顺序，逐字符照 2026-12-09 抓包。 */
const BUSINESS_HEADER_ORDER: readonly string[] = [
  'Connection',
  'sec-ch-ua-platform',
  'Authorization',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'X-Client-Page',
  'User-Agent',
  'X-Client-Version',
  'X-Client-Name',
  'Content-Type',
  'X-Client-Platform',
  'Accept',
  'Origin',
  'Sec-Fetch-Site',
  'Sec-Fetch-Mode',
  'Sec-Fetch-Dest',
  'Accept-Encoding',
  'Accept-Language',
]

/** 从 `RequestInit.headers` 里取出一张大小写不敏感的表。 */
function headerEntriesOf(init: RequestInit | undefined): Map<string, string> {
  const out = new Map<string, string>()
  const raw = init?.headers
  if (raw === undefined || raw === null) return out
  if (Array.isArray(raw)) {
    for (const [k, v] of raw) out.set(String(k).toLowerCase(), String(v))
    return out
  }
  if (typeof (raw as Headers).forEach === 'function' && !(raw instanceof Map)) {
    ;(raw as Headers).forEach((v, k) => out.set(k.toLowerCase(), v))
    return out
  }
  for (const [k, v] of Object.entries(raw as Record<string, string>)) out.set(k.toLowerCase(), String(v))
  return out
}

/**
 * ★★★ **业务端点的 fetch 替身**：走 raw TLS 复刻官方 Profile A 的头序与字节。
 *
 * ## 为什么业务端点也要走 raw socket
 *
 * 官方业务请求是 **Electron 渲染层**发的，头序固定、`Connection` 首字母大写、
 * `User-Agent` 含**中文**（`商汤小浣熊`）。`fetch` 三者都做不到：
 *  - 它会**多发** `accept-language: *` / `sec-fetch-mode: cors`；
 *  - `Connection` 被降级成小写并挪位；
 *  - 中文头值只能靠 latin1 承载（本模块直接用 `Buffer` 落字节，无需那层技巧）。
 *
 * ## 与 `fetch` 的差异（刻意）
 *
 * - **不跟随 3xx**：业务端点全是 JSON API，正常不会重定向。真遇到 3xx 时
 *   本函数会**回落到全局 `fetch`**（保留重定向语义，避免行为突变）。
 * - 只支持 `string` / `URL` / `Request` 的第一参，与 `init.body` 为字符串的形态
 *   —— 这正是本仓所有业务调用点的形状。
 *
 * ⚠️ 头值一律按 **latin1 取字节**（`Buffer.from(v, 'latin1')`）：
 * `raccoonHeaders()` 已把中文 UA 编码成「UTF-8 字节的 latin1 承载」，
 * 这样反解回去正好是原始 UTF-8 字节；纯 ASCII 值则恒等。
 */
export async function raccoonOfficialFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string'
    ? input
    : input instanceof URL ? input.toString() : input.url
  const parsed = new URL(url)
  const method = (init?.method ?? 'GET').toUpperCase()
  const body = typeof init?.body === 'string' ? init.body : undefined
  const provided = headerEntriesOf(init)

  const headers: RaccoonWireHeader[] = [['Host', parsed.host]]
  for (const name of BUSINESS_HEADER_ORDER) {
    const value = provided.get(name.toLowerCase())
    if (value === undefined) continue
    headers.push([name, Buffer.from(value, 'latin1')])
  }

  const response = await raccoonWireFetch({
    host: parsed.hostname,
    path: parsed.pathname + parsed.search,
    method: method === 'GET' ? 'GET' : 'POST',
    headers,
    ...body === undefined ? {} : { body },
    ...init?.signal === undefined || init.signal === null ? {} : { signal: init.signal },
  })

  /** ⚠️ 业务端点正常不重定向；真遇到就交回全局 fetch，避免语义突变。 */
  if (response.status >= 300 && response.status < 400) {
    return await fetch(input as Parameters<typeof fetch>[0], init)
  }
  return response
}