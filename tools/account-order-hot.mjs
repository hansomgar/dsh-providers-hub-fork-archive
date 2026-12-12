#!/usr/bin/env node
/**
 * 账号池「热」改序工具 —— 不重启、不开面板、不碰 HTTP API 的认证。
 *
 * ## 它解决什么问题
 *
 * 面板上的账号顺序**不是纯粹的展示**：它就是 `AccountPool` 数组的物理顺序，
 * 自动选号 / 限流换号都按这个顺序取「第一个可用账号」（见 `account-pool.ts` 的
 * `reorderAccounts` 注释）。所以「把某几个号挪到最前」= 让它们优先被选中。
 *
 * 三条改动路径的对比（踩过的坑，别重走）：
 *
 * | 路径 | 结果 |
 * |---|---|
 * | 手改 `~/.dsh/jet-hub/state.json` | ❌ **会被覆盖**：池子在内存里持有权威副本，任何一次账号变动（续期 / 限流标记）都把**整份文档**从内存写回磁盘 |
 * | HTTP `POST /api/jet-hub` `{method:'account.reorder'}` | ❌ 裸请求恒 **401**：`/api` 前缀在 `dsh-client-connection` 的 `admit()` 后面，要浏览器会话 cookie 或 `dsh web` 打印的启动令牌 |
 * | 本工具：宿主 inspector 进程内调 `pool.reorderAccounts()` | ✅ 与界面拖拽**同一条代码路径**：内存 + 磁盘同时改，无需重启，无竞态 |
 *
 * ## 原理（为什么能拿到池子）
 *
 * DSH 宿主进程（`ELECTRON_RUN_AS_NODE` 跑的那个）带一个 experimental inspector
 * （`/json/version` 里 `Browser` 为 `dsh-experimental-inspector/0`，realm 名 `Host`）。
 * 它的 `[[Scopes]]` 支持 CDP `Runtime.getProperties`，所以可以：
 *   1. `Runtime.evaluate` 取到进程内的 http `Server` 对象 → `listeners('request')[0]`（一个闭包函数）；
 *   2. 在它的闭包作用域里找**任意**能指向插件的对象（网关闭包里的 `options` 最稳，`options.ctx` 就是插件 ctx）；
 *   3. `Runtime.callFunctionOn` 在该对象上取 `ctx.accountPool`（`ctx.provide('accountPool', pool)`，见 `src/index.ts`）；
 *   4. 直接 `await pool.reorderAccounts(provider, orderedIds)`。
 *
 * ⚠️ 走的是**私有运行时面**（experimental inspector）。只用于本机运维；
 *    真正的对外契约仍是 RPC `account.reorder`（`src/jet-hub-rpc.ts`），不要拿本工具替代它。
 *
 * ## 用法
 *
 * ```
 * node tools/account-order-hot.mjs list   <provider>              # 看顺序（含限流标记）
 * node tools/account-order-hot.mjs top    <provider> <名字或 id>... # 挪到最前（保持给定次序）
 * node tools/account-order-hot.mjs order  <provider> <id>...       # 直接给定完整顺序
 * node tools/account-order-hot.mjs disk   [provider]               # 只读 state.json（不连宿主）
 * ```
 *
 * 选项：`--port <n>` 指定 inspector 端口；`--dry-run` 只打印将要写入的顺序；`--json` 机器可读。
 *
 * 需要 Node ≥ 22（全局 `WebSocket`）。本机可用
 * `C:\Cinstall\ProgramTools\DSH\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH_HOME = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? '', '.dsh')
const STATE_PATH = join(DSH_HOME, 'jet-hub', 'state.json')
/** inspector 端口候选：本机实测 9230；其余为常见 devtools/inspect 端口与一段扫描区间。 */
const PORT_CANDIDATES = [9230, 9229, 9333, 5858]
const PORT_SCAN = { from: 9200, to: 9400 }

// ────────────────────────────── CLI 解析 ──────────────────────────────
const argv = process.argv.slice(2)
const flags = new Set(argv.filter((a) => a.startsWith('--') && !a.startsWith('--port')))
const portFlagIndex = argv.findIndex((a) => a === '--port')
const explicitPort = portFlagIndex >= 0 ? Number(argv[portFlagIndex + 1]) : undefined
const positional = argv.filter((a, i) => !a.startsWith('--') && (portFlagIndex < 0 || i !== portFlagIndex + 1))
const [command, ...rest] = positional
const jsonOut = flags.has('--json')
const dryRun = flags.has('--dry-run')

if (!command || command === 'help' || command === '--help') {
  console.log('usage: account-order-hot.mjs <list|top|order|disk> <provider> [args] [--port n] [--dry-run] [--json]')
  process.exit(command ? 0 : 2)
}

// ─────────────────────────── 只读：磁盘顺序 ───────────────────────────
function readDiskOrder(provider) {
  const doc = JSON.parse(readFileSync(STATE_PATH, 'utf8'))
  const accounts = Array.isArray(doc.accounts) ? doc.accounts : []
  const rows = accounts
    .filter((a) => typeof a?.provider === 'string')
    .map((a) => ({ id: a.id, provider: a.provider, nickname: a.nickname ?? null, enabled: a.enabled !== false }))
  return provider ? rows.filter((r) => r.provider === provider) : rows
}

if (command === 'disk') {
  const rows = readDiskOrder(rest[0])
  printRows(rows, rest[0])
  process.exit(0)
}

// ─────────────────────── inspector 发现 + CDP 小客户端 ───────────────────────
async function probePort(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(400),
    })
    if (!response.ok) return undefined
    const text = await response.text()
    if (!/dsh|host/i.test(text)) return undefined
    const targets = JSON.parse(text)
    const target = Array.isArray(targets) ? targets[0] : targets
    return target?.webSocketDebuggerUrl
  } catch {
    return undefined
  }
}

async function findInspector() {
  if (explicitPort) {
    const url = await probePort(explicitPort)
    if (!url) throw new Error(`127.0.0.1:${explicitPort} 不是 DSH 宿主 inspector`)
    return url
  }
  for (const port of PORT_CANDIDATES) {
    const url = await probePort(port)
    if (url) return url
  }
  // 兜底：小范围并行扫描
  const ports = []
  for (let p = PORT_SCAN.from; p <= PORT_SCAN.to; p++) ports.push(p)
  const found = await Promise.all(ports.map(async (p) => ({ p, url: await probePort(p) })))
  const hit = found.find((x) => x.url)
  if (!hit) throw new Error('未找到 DSH 宿主 inspector（用 --port 指定端口）')
  return hit.url
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))
      const settle = this.pending.get(msg.id)
      if (!settle) return
      this.pending.delete(msg.id)
      msg.error ? settle.reject(new Error(JSON.stringify(msg.error))) : settle.resolve(msg.result)
    })
  }

  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', () => reject(new Error('inspector websocket 连接失败')), { once: true })
    })
    return new Cdp(ws)
  }

  send(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method} 超时`))
      }, timeoutMs)
    })
  }

  /** 求值并返回 objectId（不取回值）。 */
  async evalRef(expression) {
    const out = await this.send('Runtime.evaluate', { expression, returnByValue: false, awaitPromise: true })
    if (out.exceptionDetails) throw new Error(`求值失败: ${out.exceptionDetails.exception?.description ?? out.exceptionDetails.text}`)
    return out.result?.objectId ?? (out.result?.value !== undefined ? out.result.value : undefined)
  }

  async callOn(objectId, functionDeclaration, { byValue = true, timeoutMs = 30000 } = {}) {
    const out = await this.send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration,
      awaitPromise: true,
      returnByValue: byValue,
      silent: false,
    }, timeoutMs)
    if (out.exceptionDetails) {
      throw new Error(`调用失败: ${out.exceptionDetails.exception?.description ?? out.exceptionDetails.text}`)
    }
    // byValue=false 时调用方需要 objectId（见 locatePoolHolder），故整块返回。
    return byValue ? out.result?.value : out.result
  }
}

// ───────────── 在宿主里定位「能拿到 accountPool 的对象」 ─────────────
/**
 * 同一条探测逻辑在 probe 与正式调用里各用一次 —— 两处必须逐字一致，
 * 否则「探测到的是 A、实际用的是 B」。
 */
const POOL_PICKER = `
  const candidates = [this.ctx, this, this.options?.ctx, this.root, this.connection, this.service]
  for (const candidate of candidates) {
    try {
      if (candidate && typeof candidate === 'object' && candidate.accountPool) return candidate.accountPool
    } catch {}
  }
  return null
`

/** 取宿主进程里所有 http Server 的 request 监听函数（闭包）作为探针入口。 */
const LISTENERS_EXPR = `
  (() => {
    const out = []
    for (const handle of process._getActiveHandles()) {
      if (!handle || handle.constructor?.name !== 'Server') continue
      let port = null
      try { const address = handle.address(); port = address && typeof address === 'object' ? address.port : address } catch {}
      for (const listener of handle.listeners('request')) out.push({ port, listener })
    }
    return out
  })()
`

async function walkScopeObjects(cdp, fnObjectId, limit = 40) {
  const fnProps = await cdp.send('Runtime.getProperties', { objectId: fnObjectId, ownProperties: false })
  const scopesRef = (fnProps.internalProperties ?? []).find((p) => p.name === '[[Scopes]]')
  if (!scopesRef?.value?.objectId) return []
  const scopes = await cdp.send('Runtime.getProperties', { objectId: scopesRef.value.objectId, ownProperties: true })
  const found = []
  for (const entry of scopes.result) {
    if (!/^\d+$/.test(entry.name) || !entry.value?.objectId) continue
    const vars = await cdp.send('Runtime.getProperties', { objectId: entry.value.objectId, ownProperties: true })
    for (const variable of vars.result) {
      const value = variable.value
      if (!value?.objectId) continue
      // 跳过函数：闭包里绝大多数变量是函数，它们不会直接挂着 ctx。
      if (/=>|^(async )?function/.test(value.description ?? '')) continue
      found.push({ name: variable.name, objectId: value.objectId, description: value.description ?? '' })
      if (found.length >= limit) return found
    }
  }
  return found
}

/** 返回 { objectId, via } —— via 只是给人看的说明。 */
async function locatePoolHolder(cdp) {
  const listenersArrayId = await cdp.evalRef(LISTENERS_EXPR)
  if (!listenersArrayId) throw new Error('未找到 http Server（宿主里的 web/gateway 均未监听？）')
  const arrayProps = await cdp.send('Runtime.getProperties', { objectId: listenersArrayId, ownProperties: true })
  const entries = arrayProps.result.filter((p) => /^\d+$/.test(p.name) && p.value?.objectId)
  const tried = []
  for (const entry of entries) {
    const element = await cdp.send('Runtime.getProperties', { objectId: entry.value.objectId, ownProperties: true })
    const listener = element.result.find((p) => p.name === 'listener' && p.value?.objectId)
    if (!listener) continue
    for (const candidate of await walkScopeObjects(cdp, listener.value.objectId)) {
      const result = await cdp.callOn(
        candidate.objectId,
        `function () { ${POOL_PICKER} }`,
        { byValue: false },
      ).catch(() => undefined)
      // accountPool 是对象 ⇒ byValue=false 时以「有没有 objectId」为命中判据。
      if (result?.objectId) return { objectId: candidate.objectId, via: candidate.name }
      tried.push(candidate.name)
    }
  }
  throw new Error(`未能从闭包里定位 accountPool（试过: ${[...new Set(tried)].slice(0, 12).join(', ')}）`)
}

/** 在 holder 上执行一段能拿到 pool 的异步函数体。 */
async function runWithPool(cdp, holderObjectId, body) {
  return cdp.callOn(
    holderObjectId,
    `async function () { const pool = (() => { ${POOL_PICKER} })(); if (!pool) throw new Error('accountPool 不可达'); ${body} }`,
    { byValue: true, timeoutMs: 60000 },
  )
}

// ───────────────────────────── 各命令实现 ─────────────────────────────
const provider = rest[0]
if (command !== 'disk' && !provider) {
  console.error('缺少 provider 参数')
  process.exit(2)
}

const wsUrl = await findInspector()
const cdp = await Cdp.connect(wsUrl)
try {
  const holder = await locatePoolHolder(cdp)

  if (command === 'list') {
    const payload = await runWithPool(cdp, holder.objectId, `
      const all = await pool.listAllAccounts()
      const view = await pool.listAccounts(${JSON.stringify(provider)})
      const now = Date.now()
      const limitedOf = new Map(view.map((a) => [a.id, Object.values(a.modelRateLimits ?? {}).filter((t) => t > now).length]))
      const rows = all.filter((a) => a.provider === ${JSON.stringify(provider)}).map((a, index) => ({
        pos: index + 1,
        id: a.id,
        nickname: a.nickname ?? null,
        enabled: a.enabled !== false,
        rateLimited: limitedOf.get(a.id) ?? 0,
      }))
      return JSON.stringify({ rows, total: rows.length })
    `)
    const parsed = JSON.parse(payload)
    if (jsonOut) console.log(JSON.stringify(parsed, null, 2))
    else printRows(parsed.rows, provider)
  }

  else if (command === 'top' || command === 'order') {
    const keys = rest.slice(1)
    if (keys.length === 0) {
      console.error(`${command} 需要至少一个「名字或 id」`)
      process.exit(2)
    }
    const payload = await runWithPool(cdp, holder.objectId, `
      const rows = (await pool.listAllAccounts()).filter((a) => a.provider === ${JSON.stringify(provider)})
      const currentIds = rows.map((a) => a.id)
      const match = (key) => {
        const byId = rows.find((a) => a.id === key)
        if (byId) return byId.id
        const hits = rows.filter((a) => a.nickname === key)
        if (hits.length === 1) return hits[0].id
        return null
      }
      const wanted = ${JSON.stringify(keys)}.map((key) => match(key))
      const unknown = ${JSON.stringify(keys)}.filter((key, index) => wanted[index] === null)
      const mode = ${JSON.stringify(command)}
      let orderedIds
      if (mode === 'top') {
        const prefix = [...new Set(wanted.filter(Boolean))]
        orderedIds = [...prefix, ...currentIds.filter((id) => !prefix.includes(id))]
      } else {
        orderedIds = wanted.filter(Boolean)
      }
      const sameSet = orderedIds.length === currentIds.length && new Set(orderedIds).size === orderedIds.length
        && orderedIds.every((id) => currentIds.includes(id))
      const before = currentIds.slice(0, 6)
      if (${dryRun ? 'true' : 'false'}) {
        return JSON.stringify({ dryRun: true, unknown, sameSet, before, planned: orderedIds.slice(0, 10) })
      }
      if (unknown.length > 0) return JSON.stringify({ ok: false, reason: 'unknown keys', unknown })
      if (!sameSet) return JSON.stringify({ ok: false, reason: '顺序集合与池内账号不一致（mode=order 必须给全）' })
      await pool.reorderAccounts(${JSON.stringify(provider)}, orderedIds)
      const after = (await pool.listAllAccounts()).filter((a) => a.provider === ${JSON.stringify(provider)})
      return JSON.stringify({
        ok: true,
        before,
        after: after.slice(0, 10).map((a, index) => ({ pos: index + 1, id: a.id, nickname: a.nickname ?? null })),
        total: after.length,
      })
    `)
    const parsed = JSON.parse(payload)
    if (jsonOut) console.log(JSON.stringify(parsed, null, 2))
    else if (parsed.dryRun) {
      console.log(`[dry-run] ${provider} 计划顺序前 10：\n  ${parsed.planned.join('\n  ')}`)
      if (parsed.unknown?.length) console.log(`⚠️ 未匹配到：${parsed.unknown.join(', ')}`)
      if (!parsed.sameSet) console.log('⚠️ 集合校验未通过（order 模式必须给全量）')
    } else if (parsed.ok) {
      console.log(`✅ ${provider} 已改序（共 ${parsed.total} 个，内存+磁盘同时生效）`)
      for (const row of parsed.after) console.log(`  ${row.pos}. ${row.nickname ?? row.id}`)
    } else {
      console.error(`❌ ${parsed.reason}: ${JSON.stringify(parsed.unknown ?? '')}`)
      process.exitCode = 1
    }
  } else {
    console.error(`未知命令: ${command}`)
    process.exitCode = 2
  }
} finally {
  cdp.ws.close()
}

function printRows(rows, providerLabel) {
  if (jsonOut) {
    console.log(JSON.stringify({ provider: providerLabel ?? null, rows }, null, 2))
    return
  }
  console.log(`${providerLabel ?? '全部'} 共 ${rows.length} 个账号${providerLabel ? '' : '（state.json 磁盘顺序，按 provider 混排）'}`)
  for (const row of rows) {
    const tags = []
    if (row.enabled === false) tags.push('已禁用')
    if (row.rateLimited) tags.push(`限流中×${row.rateLimited}`)
    console.log(`  ${row.pos ?? ''}${row.pos ? '. ' : ''}${row.nickname ?? row.id}${tags.length ? ' [' + tags.join(', ') + ']' : ''}`)
  }
}