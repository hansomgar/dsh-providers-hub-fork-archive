import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * **上游错误响应体的按请求捕获**（2026-12-08，用户需求）。
 *
 * ## 要解决的问题
 *
 * 「Token 用量」明细里失败行只显示一句 `error.message`。而多数适配器
 * 拿到非 2xx 响应时**根本不读 body**（全仓 438 处 `throw new Error`、
 * 263 处 `throw new LlmError`，只有 10 个文件用了 `errorDetail()`），
 * ⇒ 用户看到「失败 ⓘ」却拿不到上游的原话，无法判断是风控、额度、
 * 参数还是上游故障。
 *
 * ## 为什么用 AsyncLocalStorage 而不是模块级变量
 *
 * ⚠️⚠️ **并发请求会串**。同一时刻可能有多笔请求（多会话、子代理、网关），
 * 模块级「最近一次 body」会被后到的请求覆盖，把 A 的失败信息挂到 B 上 ——
 * 那比没有更糟（错误归因会误导排查方向）。
 *
 * ALS 按异步上下文隔离：每笔请求一个 store，互不干扰。
 * 与本仓 `token-ledger.ts` 的 `requestAccount`（账号归属）**同一范式**。
 *
 * ## 为什么挂在 fetch 层而不是各适配器
 *
 * 适配器侧有 400+ 处抛错点，逐处补 `await response.text()` 既不可能
 * 一次性做对，也会让「读了 body 的站点」与「没读的站点」分成两套行为。
 * 挂在 `fetchImpl` 上则是**一处覆盖全部**，且对适配器完全透明
 * （它拿到的仍是原始 `Response`，body 未被消费）。
 *
 * ## ⚠️ 覆盖边界（如实登记）
 *
 * - **覆盖**：所有经基类 `this.fetchImpl` 发请求的适配器（生产路径绝大多数）。
 * - **不覆盖**：`undici.request` 直连（monkeycode 的反指纹通道）、
 *   以及**测试里构造后覆写** `adapter.fetchImpl` 的替身 —— 后者绕过构造函数
 *   包装，故单测不会走到本模块；本模块自身有独立用例覆盖。
 * - **不覆盖**：`opaque` 响应（`clone()` 不可用）或 `clone()` 抛错的场景，
 *   静默跳过（失败信息退化成只有 message，不影响推理）。
 */

/** 捕获体的字节上限：足够看清上游原话，又不会被巨型 HTML 页面撑爆内存。 */
export const MAX_CAPTURED_BODY_BYTES = 4_096

/** 一次请求的捕获槽。 */
export interface ErrorBodyStore {
  /** 首个非 2xx 响应的 HTTP 状态码。 */
  status?: number
  /** 该响应的 body 文本（已按 {@link MAX_CAPTURED_BODY_BYTES} 截断）。 */
  body?: string
  /** body 是否因超长被截断（展示层据此加省略号提示）。 */
  truncated?: boolean
}

/**
 * ⚠️ **槽位按异步上下文隔离**。
 *
 * `safe` 说明：某些环境（浏览器打包产物）没有 `AsyncLocalStorage`，
 * 那时退化成「没有捕获」而不是崩 —— 捕获是**诊断增强**，绝不能反噬推理。
 */
const storage: AsyncLocalStorage<ErrorBodyStore> | undefined = (() => {
  try {
    return new AsyncLocalStorage<ErrorBodyStore>()
  } catch {
    return undefined
  }
})()

/** 当前异步上下文里的捕获槽（没有则 `undefined`）。 */
export function currentErrorBodyStore(): ErrorBodyStore | undefined {
  return storage?.getStore()
}

/**
 * 把捕获槽绑到一个异步迭代器上（与 `withTokenLedgerAccountContext` 同范式）。
 *
 * ⚠️ `storage.run(store, () => iterator.next())` **逐块**进入上下文：适配器的
 * 工作发生在 `next()` 内部（惰性生成器），只有在那里 run 才能让它内部的
 * `fetch` 看见本请求的槽。
 *
 * ⚠️ 同样必须转发 `return()` / `throw()`（理由见
 * `token-ledger.ts` 的 `withTokenLedgerAccountContext` 长注释：不转发会让
 * 上游 `finally` 的清理永不执行，连接与定时器一起泄漏）。
 */
export async function* withErrorBodyCapture<T>(
  iterable: AsyncIterable<T>,
  store: ErrorBodyStore,
): AsyncIterable<T> {
  const iterator = iterable[Symbol.asyncIterator]()
  const enter = <R>(fn: () => Promise<R>): Promise<R> =>
    storage === undefined ? fn() : storage.run(store, fn)
  let completed = false
  try {
    while (true) {
      const result = await enter(() => iterator.next())
      if (result.done) {
        completed = true
        return
      }
      yield result.value
    }
  } finally {
    if (!completed) {
      try {
        await enter(() => Promise.resolve(iterator.return?.()))
      } catch {
        // 关闭内层失败不得覆盖调用方已得到的错误/结果。
      }
    }
  }
}

/**
 * 有界读取一个 `Response` 的 body 文本。
 *
 * ⚠️ **必须限量**：错误体偶尔是一整页 HTML（网关 502 页可达数 MB），
 * 无界 `text()` 会把整页读进内存并塞进账本，几十条失败就能把面板拖垮。
 * 这里按块累加、一超上限立刻停并 `cancel()` 剩余流。
 *
 * @returns 文本 + 是否截断；读失败（流已坏 / 不支持）时 `undefined`。
 */
async function readBoundedText(
  response: Response,
  limit: number,
): Promise<{ text: string; truncated: boolean } | undefined> {
  const body = response.body
  if (body === null || body === undefined) {
    // 无流（例如 204 或被构造出来的空响应）：退回 text()，通常立刻完成。
    try {
      const text = await response.text()
      return { text: text.slice(0, limit), truncated: text.length > limit }
    } catch {
      return undefined
    }
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined || value.length === 0) continue
      const room = limit - total
      if (value.length >= room) {
        chunks.push(value.subarray(0, room))
        total += room
        truncated = true
        break
      }
      chunks.push(value)
      total += value.length
    }
  } catch {
    // 读到一半断了：已读部分仍有诊断价值，不整体丢弃。
  } finally {
    /**
     * ⚠️⚠️ **`cancel()` 绝不能 `await`**（2026-12-08 实测）。
     *
     * 首版写 `await reader.cancel()`：读到上限后抛出的那次 read 仍挂着，
     * `cancel()` 的 promise 可能**永不 resolve** ⇒ 本函数挂死，
     * 而它位于 fetch 包装层 ⇒ **整个请求卡住**（单测里表现为 5s 超时）。
     *
     * 取消只是「别再读了」的尽力而为：不 await、失败不管。
     * `releaseLock()` 同理 —— 正在读时它会抛，忽略即可。
     */
    if (truncated) {
      try {
        void reader.cancel().catch(() => {})
      } catch {
        // 见上：取消失败不影响已读内容。
      }
    }
    try {
      reader.releaseLock()
    } catch {
      // 已释放或已分离。
    }
  }
  if (total === 0) return undefined
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(merged)
    return { text, truncated }
  } catch {
    return undefined
  }
}

/**
 * 从一个**非 2xx** 响应里捕获 body 进当前槽。
 *
 * ⚠️ 必须 `clone()` 后再读：原 `Response` 的 body 归适配器所有，
 * 这里消费掉会让适配器拿不到错误详情（甚至读到空流）。
 *
 * ⚠️ **只留第一条**：一次请求可能经过多轮换号（429 → 换号 → 又 429），
 * 后到的覆盖会丢掉**最初那条**根因。与「首因优先」的排查直觉一致。
 *
 * @returns 是否真的写入了槽（供测试断言）。
 */
export async function captureErrorBodyFromResponse(response: Response): Promise<boolean> {
  const store = currentErrorBodyStore()
  if (store === undefined) return false
  if (store.body !== undefined) return false
  if (response.ok) return false
  let clone: Response
  try {
    clone = response.clone()
  } catch {
    // opaque / 已被消费 / 环境不支持 clone：静默跳过。
    return false
  }
  const read = await readBoundedText(clone, MAX_CAPTURED_BODY_BYTES)
  if (read === undefined) return false
  const text = read.text.trim()
  if (text.length === 0) return false
  store.status = response.status
  store.body = text
  if (read.truncated) store.truncated = true
  return true
}

/**
 * 包一层 `fetch`：**非 2xx 时**捕获 body 进当前槽，成功响应零额外开销。
 *
 * ⚠️ 包装器必须对适配器**完全透明**：
 * - 返回值就是内层那个 `Response`（body 未被消费）
 * - 任何捕获异常都吞掉（诊断增强绝不能反噬推理）
 * - 不改变 `fetch` 的调用签名（含 `Request` 入参形态）
 */
export function wrapFetchForErrorBody(inner: typeof fetch): typeof fetch {
  const wrapped = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const response = await inner(input, init)
    try {
      if (!response.ok) await captureErrorBodyFromResponse(response)
    } catch {
      // 见上：捕获失败不影响本次请求。
    }
    return response
  }
  return wrapped as typeof fetch
}

/** 测试专用：清空槽（槽是按上下文隔离的，这里只用于同上下文的用例隔离）。 */
export function resetErrorBodyStoreForTests(store: ErrorBodyStore): void {
  delete store.status
  delete store.body
  delete store.truncated
}