/**
 * 凭据续期的**统一编排**：三态判据 + 单飞 + 临期后台续期。
 *
 * ## 为什么需要这个模块（真实问题）
 *
 * 九家（buddy/workbuddy、qoder/qodercn、trae、cline、lobsterai、loomy、
 * raccoon、gemini、zcode）的适配器里原本各自写着同一段：
 *
 * ```ts
 * let credential = await resolveCredential(model, sessionId)
 * if (credential === undefined || isXxxExpired(credential)) {
 *   await this.options.refresh()          // ← 零边际、无单飞、同步阻塞
 *   credential = await resolveCredential(model, sessionId)
 * }
 * ```
 *
 * 三个叠加缺陷：
 *
 * 1. **零边际**：只有「已经过期」才续期。后台预刷新一旦漏掉（进程刚起 /
 *    失败重试窗口 / expiry 元数据不准），第一笔请求必然吃完整刷新 RTT。
 * 2. **无单飞**：DSH 会并发发「主回复 + 会话标题 + 上下文压缩」三条请求，
 *    同时撞过期或 401 时**各自** `await refresh()` ⇒ N 次网络往返 + N 次
 *    凭据写盘。对一次性 `refresh_token` 的家，并发刷新还会把刚轮换的
 *    token 再烧一次（本仓 2026-10-27 两次同型事故）。
 * 3. **阻塞过宽**：临期（还没过期、但马上到期）时旧 token 仍然合法，
 *    没必要让当前请求停下来等刷新。
 *
 * ## 三态（唯一的过期判据定义）
 *
 * | 状态 | 判据 | 请求路径行为 |
 * |---|---|---|
 * | `valid` | 距过期 > `leadMs` | 直接用 |
 * | `near` | 未过期，但 ≤ `leadMs` | **当前请求照常用旧 token**，后台单飞续期 |
 * | `expired` | 已过期 / 无凭据 / 无到期时间 | 必须 `await` 单飞续期后再发 |
 *
 * ⚠️ **`leadMs` 必须远小于后台调度的 lead**（本仓后台是 1 小时 / codearts 7 天保活）：
 * 取 5 分钟只是「兜住后台还没轮到的那一小段」，不是替代后台续期。
 * 取太大（例如 1 小时）会让每个账号每轮都被无谓续期一次，白烧一次性 token。
 *
 * ## 单飞键
 *
 * **必须按 `provider + credentialRef`（或 accountId）**，不能 provider 全局 ——
 * 后者会把 A 账号的续期结果当成 B 的，直接续错账号。
 *
 * ## 绝不形成单向门
 *
 * 无论成功失败都清表：失败留着会让下一次调用拿到**已拒绝的 Promise**，
 * 该账号从此永久续不上（本仓 `qwenwork-auth.ts` 的 `mintTicket` 记为单向门）。
 *
 * @module src/credential-refresh-policy
 */

/** 默认临期窗口：距过期 5 分钟内即视为 `near`。 */
export const NEAR_EXPIRY_LEAD_MS = 5 * 60 * 1000

/** 凭据相对「现在」的三态。 */
export type CredentialFreshness = 'valid' | 'near' | 'expired'

/**
 * 判定凭据新鲜度（**本仓唯一的过期判据**）。
 *
 * @param expiresAtMs 到期时刻（毫秒）。`undefined` / 非有限值 = 读不到或不会过期。
 * @param nowMs       当前时刻（注入以便单测）。
 * @param leadMs      临期窗口（毫秒）。
 * @returns `valid` / `near` / `expired`
 *
 * ⚠️ **`undefined` 必须判 `expired`**（与各家既有 `isXxxExpired` 的「读不到 =
 * 不可用」一致）：把读不到当成「永远有效」会让过期 token 一路打到上游，
 * 每次都被 401 拒绝后才自愈 —— 那正是本模块要消灭的往返。
 * ⚠️ 若某家确实存在「无到期时间且永远有效」的凭据形态，调用方应显式跳过本判据
 * （见 {@link loadCredentialForCall} 的 `hasExplicitExpiry` 说明），而不是
 * 把安全的方向反过来。
 */
export function credentialFreshness(
  expiresAtMs: number | undefined,
  nowMs: number = Date.now(),
  leadMs: number = NEAR_EXPIRY_LEAD_MS,
): CredentialFreshness {
  if (expiresAtMs === undefined || !Number.isFinite(expiresAtMs)) return 'expired'
  const remaining = expiresAtMs - nowMs
  if (remaining <= 0) return 'expired'
  if (remaining <= leadMs) return 'near'
  return 'valid'
}

/** 一次单飞表的形态（key → 在飞 Promise）。 */
export type SingleFlightTable = Map<string, Promise<unknown>>

/**
 * 进程级共享的单飞表（**按复合键隔离**）。
 *
 * 各适配器共用这一张表即可：键里已经带了 provider 与账号标识，不会互相误命中。
 * 用模块级共享而不是每个适配器实例一个，是为了让「同一账号」在**不同实例**
 * （fiber 重启交错、多适配器实例共存）之间也不并发续期。
 */
export const adapterRefreshInflight: SingleFlightTable = new Map()

/**
 * 单飞：同一 `key` 的并发调用共享**同一个** Promise。
 *
 * - 命中在飞任务 ⇒ 等它并返回同一结果（**不再发起第二份**）；
 * - 无论成功失败都清表（失败留着 = 单向门，该账号永久续不上）。
 *
 * ⚠️ 用「任务结束后按身份清除」而不是无条件 `delete(key)`：否则一个**新**
 * 任务可能被**旧**任务的 finally 清掉（`remote-catalog-gate.ts` 记过同型缺陷）。
 *
 * @param table 调用方持有的单飞表（按 provider 各一张，或全局按复合键隔离）
 * @param key   单飞键（`provider\0ref`）
 * @param task  真正执行工作的工厂
 */
export async function singleFlight<T>(
  table: SingleFlightTable,
  key: string,
  task: () => Promise<T>,
): Promise<T> {
  const existing = table.get(key)
  if (existing !== undefined) return await (existing as Promise<T>)

  const created = task()
  table.set(key, created as Promise<unknown>)
  try {
    return await created
  } finally {
    if (table.get(key) === created) table.delete(key)
  }
}

/** {@link loadCredentialForCall} 的入参。 */
export interface CredentialRefreshPolicyOptions<TCredential> {
  /** provider id（只用于拼单飞键，避免跨 provider 误命中）。 */
  provider: string
  /**
   * 从**已解析的凭据**算出单飞键的账号部分（`undefined` = 无法识别）。
   *
   * ⚠️ **必须按账号，不能 provider 全局**：否则 A 账号的续期结果会被当成 B 的。
   * ⚠️ 返回 `undefined`（凭据缺失）时不走单飞 —— 没有「哪个账号」可言。
   */
  keyOf: (credential: TCredential | undefined) => string | undefined
  /** 单飞表（缺省用进程级共享表 {@link adapterRefreshInflight}）。 */
  inflight?: SingleFlightTable
  /** 重新解析凭据（续期后必须重新读，不能用旧快照）。 */
  resolve: () => Promise<TCredential | undefined>
  /** 取该凭据的到期时刻；`undefined` = 无到期时间。 */
  expiresAtOf: (credential: TCredential) => number | undefined
  /**
   * 真正的续期动作（必须**按账号**：续的是刚解析出的那个账号）。
   * ⚠️ 由调用方注入，本模块不知道各家协议。
   */
  refresh: () => Promise<void>
  /** 临期窗口；缺省 {@link NEAR_EXPIRY_LEAD_MS}。 */
  leadMs?: number
  /** 当前时刻（注入以便单测）。 */
  now?: () => number
  /** 日志出口（后台续期失败必须留痕，否则完全静默）。 */
  warn?: (message: string) => void
  /**
   * 该凭据**没有**到期时间时是否视为「永远有效」。
   *
   * ⚠️ 缺省 `false`（安全方向：当作过期，先续期或报错）。为 `true` 的家必须
   * 确认自己的凭据形态确实不带过期时间（例如 buddy 的 `isCredentialExpired`
   * 对读不到到期时间判「不过期」）。
   */
  treatMissingExpiryAsValid?: boolean
}

/** {@link loadCredentialForCall} 的结果。 */
export interface CredentialRefreshOutcome<TCredential> {
  credential: TCredential | undefined
  /** 本次判定出的新鲜度（续期前的判定；续期后视为 `valid`）。 */
  freshness: CredentialFreshness
  /** 本次是否 `await` 了续期（供度量 / 日志）。 */
  waitedForRefresh: boolean
}

/**
 * 请求路径的凭据装载：三态 + 单飞 + 临期后台续期。
 *
 * 行为：
 * - `valid`：直接返回，零额外动作。
 * - `near`：**返回旧凭据立即发请求**，同时后台 `void` 一次单飞续期；
 *   后台失败只记日志，绝不影响本请求。
 * - `expired`：`await` 单飞续期，然后**重新解析**凭据返回。
 *
 * ⚠️ **续期后必须重新 `resolve`**：各家的续期写的是凭据库，手里那份旧快照
 * 不会自动更新（`qwenwork-adapter.ts` 的 E-1 用例记录过这个缺陷）。
 *
 * ⚠️ 本函数**不抛错**：续期失败时返回 `undefined` 凭据，由调用方按自己那家的
 * 文案报 `MISSING_CREDENTIAL` / `AUTH`，避免把九家的错误语义压成一句。
 */
export async function loadCredentialForCall<TCredential>(
  options: CredentialRefreshPolicyOptions<TCredential>,
): Promise<CredentialRefreshOutcome<TCredential>> {
  const now = options.now ?? (() => Date.now())
  const leadMs = options.leadMs ?? NEAR_EXPIRY_LEAD_MS
  const table = options.inflight ?? adapterRefreshInflight

  const credential = await options.resolve()
  const freshness = credential === undefined
    ? 'expired'
    : options.treatMissingExpiryAsValid === true && options.expiresAtOf(credential) === undefined
      ? 'valid'
      : credentialFreshness(options.expiresAtOf(credential), now(), leadMs)

  if (freshness === 'valid') {
    return { credential, freshness, waitedForRefresh: false }
  }

  /**
   * 单飞键：`provider\0账号标识`。
   * ⚠️ 拿不到账号标识时**不做单飞**（直接发一次续期）：没有「哪个账号」可共享，
   * 若退化成 provider 全局键，会把 A 的续期结果错当成 B 的。
   */
  const accountKey = options.keyOf(credential)
  const key = accountKey === undefined ? undefined : `${options.provider}\u0000${accountKey}`
  const runRefresh = (): Promise<void> => key === undefined
    ? options.refresh()
    : singleFlight(table, key, options.refresh)

  if (freshness === 'near') {
    /**
     * ⚠️ **不 await**：临期时旧 token 仍合法，当前请求没有理由停下来等。
     * 用 `void` + `catch` 保证后台任务不会变成 unhandled rejection，
     * 也保证它失败时不影响本次请求。
     */
    void runRefresh().catch((error: unknown) => {
      options.warn?.(
        `[credential-refresh] 临期后台续期失败（本请求继续用旧凭据）：`
        + `${error instanceof Error ? error.message : String(error)}`,
      )
    })
    return { credential, freshness, waitedForRefresh: false }
  }

  // expired：必须等待。失败不抛错，交给调用方按各家文案报错。
  try {
    await runRefresh()
  } catch (error) {
    options.warn?.(
      `[credential-refresh] 续期失败：${error instanceof Error ? error.message : String(error)}`,
    )
    return { credential: undefined, freshness: 'expired', waitedForRefresh: true }
  }
  const renewed = await options.resolve()
  return { credential: renewed, freshness: 'valid', waitedForRefresh: true }
}
