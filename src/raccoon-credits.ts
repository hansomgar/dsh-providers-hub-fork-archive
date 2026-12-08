/**
 * Raccoon Work 积分（余额 + 每日签到 + 一次性登录奖励）。
 *
 * ## 三个来源的语义（2026-11-15 修正）
 *
 * | 来源 | 金额 | 触发方式 | 本模块 |
 * |---|---|---|---|
 * | 新人注册礼包 | 3000 | 注册时服务端自动发放（`reward_grant`） | 不涉及（用户注册即有） |
 * | 桌面端登录奖励 | 3000 | `POST …/desktop/v1/login/points/grant`（幂等一次性） | ✅ `claimRaccoonLoginReward` |
 * | 每日赠送积分 | 300/日 | **`GET …/office/v3/setting_info`**（按天幂等） | ✅ `claimRaccoonDailyCheckin` |
 *
 * ## ⚠️⚠️ 旧结论「每日 300 没有签到端点」已作废（2026-11-15 真实账号复验）
 *
 * 原注释的依据是「`/points/v1|v2` 下 `sign_in` / `check_in` / `daily` / `claim`
 * 全 404」，那条**仍然成立**（本次逐个复验，仍是 HTML 无关的纯文本
 * `404 page not found`）—— 但结论下早了：每日积分的触发器不在 points 前缀下，
 * 而在**办公端**的 `GET /api/web/office/v3/setting_info`。
 *
 * 实测（2026-11-16 00:14 UTC+8，跨日后第一次调用，3 个真实账号各一次）：
 * - `available_points` 三个账号**全部 +300**，`daily_points` 同步 +300；
 * - 响应带 `point_grant_popups: [{source:'daily', points:300,
 *   expire_at:'2026-11-22T23:59:59+08:00'}]`；
 * - 紧接着再调一次 ⇒ `popups: []` + 余额不变 ⇒ **按天幂等**，重复调用不会多发。
 *
 * ## 成功判据：以**余额前后差**为准，账单只作兜底
 *
 * ⚠️ 触发成功后**立刻**拉账单有时看不到当天那笔（积分记录同步有延迟，官方文档
 * 也写了这一点）。只用账单会把「刚发放成功」误报成「今天早就发过了」——
 * 用户看到「已领」而实际未记账，逐日累计就差一整笔。故顺序是：
 * 余额(before) → 触发 → 余额(after) → 差额 > 0 判 `claimed`；差额为 0 才查账单
 * 区分「今天早些时候已到账」与「确实没发」。
 *
 * ## 账单必须走 v2 + `type=income`
 *
 * v1 的 `/bills` 按时间倒序返回全部记录（消耗也在内）。2026-11-15 实测三个
 * 账号的 `paging.limit=50` 全被 `daily_grant` + `desktop` 占满，
 * `reward_grant` **零命中** ⇒ 登录奖励状态恒报「未领取」。见
 * {@link RACCOON_POINTS_V2_PREFIX}。
 *
 * ## ⚠️ 登录奖励仍是「一次性」，不登记为每日签到
 *
 * 它幂等一次性（已领过返回 `granted:false`），语义与 Loomy 的新手任务同构，
 * 故登记为 `onboardingTasks`；`dailyCheckin` 归的是每天的 `setting_info` 那条。
 *
 * ## 只读优先
 *
 * 余额查询用 `GET /points/v1/balance`（**只读**）。在「打开面板」这类
 * 高频路径上**绝不**触碰触发端点（Loomy 的 `first-login` 就踩过这个坑：
 * 打开面板即意外触发签到）。
 */

import {
  RACCOON_POINTS_PREFIX,
  RACCOON_POINTS_V2_PREFIX,
  RACCOON_DESKTOP_PREFIX,
  RACCOON_OFFICE_PREFIX,
  RACCOON_REQUEST_TIMEOUT_MS,
  raccoonHeaders,
} from './raccoon.js'
import { ensureRaccoonSessionConfirmed } from './raccoon-iam-confirm.js'
import { raccoonOfficialFetch } from './raccoon-wire.js'
import {
  type RaccoonCredential,
} from './raccoon.js'
import { RACCOON, type RaccoonProduct } from './raccoon-product.js'
import { roundCredits, type ClaimOutcome, type CreditBalance, type CreditPackage } from './credits.js'

/** 登录奖励的默认额度（服务端未在 popup 里给出时兜底）。 */
export const RACCOON_LOGIN_REWARD_POINTS = 3000

/** 登录奖励在账单里的 `event_name`（用于判定是否已领）。 */
export const RACCOON_LOGIN_REWARD_EVENT_NAME = '桌面端登录奖励'

/**
 * 每日积分在账单里的 `event_name` 与 `biz_type`。
 *
 * 实测三个账号逐条一致（`biz_type: 'daily_grant'`、`event_name: '每日积分发放'`）。
 * ⚠️ 判据**只用 `biz_type`**：`event_name` 是展示文案、上游随时可能改字，
 * 而 `biz_type` 是机器码。`event_name` 留在这里只为 README/排查时对得上。
 */
export const RACCOON_DAILY_GRANT_BIZ_TYPE = 'daily_grant'
export const RACCOON_DAILY_GRANT_EVENT_NAME = '每日积分发放'

/**
 * `fetchRaccoonCreditBalance` 的可选开关。
 *
 * `includeExpiry` 决定是否**额外拉一次账单**来给「每日积分」拆出逐笔到期：
 *
 * | 调用者 | 取值 | 理由 |
 * |---|---|---|
 * | 展示路径（`raccoon-auth.fetchCreditBalance` → 账号卡片/徽标）| `true` | 要显示「距到期 N 天」 |
 * | 签到对账（`claimRaccoonDailyCheckin` 的前后余额）| `false` | 只读 `.total`，不该多打一次上游 |
 *
 * ⚠️ 默认 `false`：保持这条函数的**请求数不变**（1 次），
 *   既有调用方逐字节不受影响（签到链路的 URL 顺序有用例锁着）。
 */
export interface RaccoonBalanceOptions {
  readonly includeExpiry?: boolean
}

/** 业务响应信封。 */
interface Envelope {
  ok: boolean
  code: number
  message: string
  data: Record<string, unknown> | undefined
  /**
   * ★ **HTTP 状态码**（2026-12-03 补，为账单退避重试所需）。
   *
   * ⚠️ 与 `code` 是**两件事**，不得混用：
   * - `code` 是**业务码**（上游信封里的 `code`，`0` = 成功）；
   * - `status` 是**传输层状态码**（200 / 500 / …；`-1` = 没拿到响应）。
   *
   * 缺了它就无法区分「上游 500 瞬时故障（该重试）」与
   * 「404 请求写错（重试只会白打）」—— 这两者在旧结构里**同形**
   * （都是 `ok: false` + 一个大数字）。
   */
  status: number
}

/** 解析信封；`code === 0` 为成功。 */
function parseEnvelope(payload: unknown, status: number): Envelope {
  const record = typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {}
  const code = typeof record.code === 'number' ? record.code : (status >= 400 ? status : 0)
  const message = typeof record.message === 'string' && record.message.length > 0
    ? record.message
    : (typeof record.details === 'string' ? record.details : '')
  const data = typeof record.data === 'object' && record.data !== null && !Array.isArray(record.data)
    ? record.data as Record<string, unknown>
    : undefined
  return { ok: code === 0, code, message, data, status }
}

/** 读成有限数字；非法返回 undefined（**不编造 0**）。 */
function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 发一次业务请求并拆信封。
 *
 * ⚠️ 不抛错 —— 调用方按 `ok` 分支处理。积分查询/领取属「尽力而为」，
 * 批量操作时单个账号失败不应中断其余账号。
 */
async function requestJson(
  url: string,
  credential: RaccoonCredential,
  product: RaccoonProduct,
  init: { method: string; body?: string },
  fetcher: typeof fetch,
): Promise<Envelope> {
  /**
   * ★★★ **IAM 业务会话确认**（issue #147）。
   *
   * 2026-11-14 起扫码登录换回的是 **IAM 令牌**，它**不能直接调业务 API** ——
   * 必须先打一次 `POST /api/web/auth/v1/iam/confirm` 建立业务会话，否则本文件
   * 的三个端点（余额 / 账单 / 登录奖励）一律回
   * `400 {"code":200901,"message":"iam_confirm_required"}`，账号看起来「登录成功但完全不可用」。
   *
   * ⚠️ **忽略返回值**：确认失败时下面这次业务请求会拿到 `200901` + `details`，
   *    那个错误比这里编的准。本调用只是**尽力前置**。
   * ⚠️ 幂等：`ensureRaccoonSessionConfirmed` 按令牌去重，重复调零额外请求。
   */
  await ensureRaccoonSessionConfirmed(product, credential, fetcher)
  try {
    const response = await fetcher(url, {
      method: init.method,
      headers: raccoonHeaders(credential, {
        platform: product.clientPlatform,
        version: product.clientVersion,
      }),
      ...init.body === undefined ? {} : { body: init.body },
      signal: AbortSignal.timeout(RACCOON_REQUEST_TIMEOUT_MS),
    })
    const parsed: unknown = await response.json()
    return parseEnvelope(parsed, response.status)
  } catch (error) {
    return {
      ok: false,
      code: -1,
      message: error instanceof Error ? error.message : String(error),
      data: undefined,
      /** ★ `-1` = **没拿到响应**（网络/超时）。重试判据把它当瞬时故障。 */
      status: -1,
    }
  }
}

/**
 * ★ **账单接口的退避重试参数**（2026-12-03 用户要求）。
 *
 * ⚠️ **常量必须声明在 `requestJsonWithRetry` 之前**：那是 `const`（不提升），
 *   而函数体内直接读它们。虽然函数在模块初始化后才被调用（不会真触发 TDZ），
 *   但把常量放在使用点**之后**是纯陷阱 —— 本仓记录过 TDZ 白屏事故
 *   （`renderSplitNote` 那次），同类形态一律按「声明在使用之前」写。
 *
 * ## 为什么需要重试（真机取证）
 *
 * 上游账单端点（`/api/web/points/v2/bills`）的 ClickHouse 后端会**间歇性**
 * 内存超限。同一个账号在不同时刻打，会交替拿到：
 *
 * ```
 * HTTP 500 {"biz_code":"COMMON_INTERNAL_ERROR","code":999999,
 *   "details":"... Memory limit (for user) exceeded: would use 2.20 TiB,
 *              maximum: 9.10 GiB ... table sensecode.point_bills_local ...
 *              SQLSTATE: 53000"}
 * ```
 *
 * 也见过另一种形态（ClickHouse 节点拒绝连接）：
 * `dial tcp 192.18.0.20:9000: connect: connection refused`
 *
 * ⇒ 瞬时服务端故障，隔一两秒重发通常就好。不重试的后果：那一次查询
 *   直接降级成「每日积分（到期未知）」—— 而**积分总额仍准**（走 `/balance`），
 *   用户会以为「到期日丢了」。
 *
 * ## 判据（**只重试服务端瞬时故障**）
 *
 * | 情形 | 重试？ | 理由 |
 * |---|---|---|
 * | HTTP **5xx** | ✅ | 服务端故障，重发可能成功 |
 * | HTTP **429** | ✅ | 限流，退避后可能放行 |
 * | 传输异常（`status: -1`）| ✅ | 网络/超时，同上 |
 * | HTTP **4xx**（401/403/404…）| ❌ | **确定性**拒绝，重试只会白打 |
 * | 业务码非 0 且 HTTP 2xx | ❌ | 业务层明确表态 |
 *
 * ⚠️ **不带 `type=income` 时上游回 `404 page not found`**（实测）——
 *   那是请求写错，不是上游故障。按 4xx 不重试 ⇒ 配置错误不会变成
 *   「重试 3 次再失败」，诊断信息不丢。
 *
 * ## 退避量
 *
 * 基数 300ms、指数翻倍（300 / 600），共 **3 次尝试**（2 次重试）。
 * 最坏额外延时 `300 + 600 = 900ms`（不含请求本身耗时）。
 * ⚠️ 面板打开是**同步等待**路径，不允许无限拖；取 3 次是因为上游故障
 *   要么一两秒内恢复、要么持续很久（持续时重试 10 次只是让面板卡 5 秒）。
 */
const RACCOON_BILLS_RETRY_BASE_MS = 300
const RACCOON_BILLS_ATTEMPTS = 3

/** 该 HTTP 状态 / 传输异常是否属于「值得重试的瞬时故障」。 */
function isRaccoonBillsTransient(status: number): boolean {
  /** `status < 0` = 传输异常（`requestJson` 用 `status: -1` 表示）。 */
  if (status < 0) return true
  if (status === 429) return true
  return status >= 500 && status <= 599
}

/** 可注入的睡眠（单测靠它跳过真实等待）。 */
type RaccoonSleep = (ms: number) => Promise<void>

const raccoonDefaultSleep: RaccoonSleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms)
})

/**
 * ★ **带退避重试的 `requestJson`**（2026-12-03，目前只给账单端点用）。
 *
 * ## 为什么不直接改 `requestJson`
 *
 * 其余端点（`/balance`、签到、登录奖励、onboarding）**实测稳定**，
 * 给它们加重试是纯粹的额外往返与延迟。上游那个间歇性故障**只出现在账单**上
 * （ClickHouse 的 `point_bills_local` 表内存超限）。
 *
 * ⚠️ 但要留一条后路：若哪天别的端点也开始抖，判据与循环可直接复用，
 *    只需把调用点换成这个函数。
 *
 * ## 为什么在**每一页**都重试，而不是只重试第一页
 *
 * 翻页途中某一页失败时，原实现返回「已拿到的部分」。那对「判定奖励是否已领」
 * 够用，但对**逐笔到期**是错的：少一页就少几笔批次 ⇒ 金额算少 ⇒
 * 差额落进「到期未知」包（正是用户报障的形态）。
 * 每一页各自重试能把这类**静默少算**压到最低。
 */
async function requestJsonWithRetry(
  url: string,
  credential: RaccoonCredential,
  product: RaccoonProduct,
  init: { method: string; body?: string },
  fetcher: typeof fetch,
  sleep: RaccoonSleep,
): Promise<Envelope> {
  let last: Envelope = { ok: false, code: -1, message: '未发起请求', data: undefined, status: -1 }
  for (let attempt = 0; attempt < RACCOON_BILLS_ATTEMPTS; attempt += 1) {
    last = await requestJson(url, credential, product, init, fetcher)
    if (last.ok) return last
    /** 非瞬时故障 ⇒ **立刻返回**（4xx / 业务码拒绝，重试只会白打）。 */
    if (!isRaccoonBillsTransient(last.status)) return last
    /** 已是最后一次 ⇒ 不再睡（省掉最后一次无意义的等待）。 */
    if (attempt === RACCOON_BILLS_ATTEMPTS - 1) break
    await sleep(RACCOON_BILLS_RETRY_BASE_MS * 2 ** attempt)
  }
  return last
}

/** 构造一个资源包条目。 */
function makePackage(name: string, remaining: number): CreditPackage {
  return {
    name,
    unit: '积分',
    remaining,
    total: remaining,
    used: 0,
    active: true,
    cycleStartTime: '',
    cycleEndTime: '',
    expiredTime: '',
  }
}

/**
 * ★★★ **构造一个带真实到期的资源包**（2026-12-01，照 buddy 系形态）。
 *
 * @param name 包名（含到期日，便于弹窗里区分多笔）。
 * @param remaining 该笔的余额（**FEFO 夹取后的值**，见 `dailyPackagesOf`）。
 * @param expireAt 上游 `expire_at` 原文（ISO-8601）。
 * @param grantAt 上游 `grant_at` 原文（ISO-8601，可空）。
 */
function makeExpiringPackage(
  name: string,
  remaining: number,
  expireAt: string,
  grantAt: string,
): CreditPackage {
  const expireMs = Date.parse(expireAt)
  return {
    name,
    unit: '积分',
    remaining,
    total: remaining,
    used: 0,
    active: true,
    cycleStartTime: grantAt,
    cycleEndTime: expireAt,
    expiredTime: '',
    /** ★ 分档/展示的**唯一**到期判据（与 buddy 系同名字段、同语义）。 */
    ...Number.isFinite(expireMs) && expireMs > 0 ? { deductionEndTime: expireMs } : {},
  }
}

/**
 * ★★★ **把「每日积分」拆成逐笔资源包**（2026-12-01，用户要求「真实到期 + 分笔到期」）。
 *
 * ## 上游给什么、不给什么（真机取证，2026-12-01）
 *
 * | 数据 | 上游 | 用途 |
 * |---|---|---|
 * | 每笔发放额 | ✅ `points` | 该笔的 `total` |
 * | 每笔到期时刻 | ✅ `expire_at` | 该笔的 `deductionEndTime` |
 * | **每日池总剩余** | ✅ `daily_points` | **分配上限（权威）** |
 * | **每笔剩余** | ❌ 不给 | 只能**FEFO 夹取** |
 *
 * ## 为什么必须夹取（实测证据）
 *
 * 日常消耗（`biz_type: desktop`）的 `group_id` 是 `task_*`，与发放的
 * `bill_*` **零交集** ⇒ 无法把消耗扣到具体批次。
 *
 * 两个真实账号实测：
 * - 账号 1：`daily_points 1800` === Σ未过期 `1800`（无消耗）⇒ 逐笔原值；
 * - 账号 2：`daily_points 2036` vs Σ未过期 `2100`（差 64 = 已消耗）
 *   ⇒ 必须按某个顺序扣掉 64。
 *
 * ## 夹取规则：**FEFO（最早到期先扣）**
 *
 * 按 `expire_at` 升序，逐笔取 `min(该笔发放额, 剩余待分配)`。
 *
 * ⚠️ **这不是编造**：`daily_points` 是上游权威总额，逐笔发放额也是上游给的，
 *   夹取只决定「64 分从哪笔扣」。而「最早到期的先被消耗」与上游自己的
 *   `daily_expire` 记录**互相印证**：实测 11-24 那批到期时只清零了 43
 *   （= 300 − 257 已被消耗）⇒ 早期批次确实先被消耗。
 *
 * ⚠️ 反向（最晚到期先扣）会让「最早到期的那笔」被高估，临期档虚高 ⇒
 *   用户按那个数字去抢救会扑空。FEFO 是保守端。
 *
 * @param bills 全量 income 账单（已按游标翻页取全）。
 * @param dailyPoints 上游给的**每日池剩余**（`daily_points`），`undefined` = 读不到。
 * @param nowMs 当前时刻（判定哪些批次已过期）。
 * @returns 逐笔包；**不合格时返回 `null`**（调用方回退到聚合包，绝不编造）。
 */
function dailyPackagesOf(
  bills: readonly RaccoonBillItem[],
  dailyPoints: number | undefined,
  nowMs: number,
): CreditPackage[] | null {
  /** 只取「有到期时刻」的每日发放 —— 无 `expire_at` 的不属于这个池。 */
  const grants = bills
    .filter((b) => b.bizType === RACCOON_DAILY_GRANT_BIZ_TYPE)
    .filter((b) => b.expireAt.length > 0 && b.points > 0)
    .map((b) => ({ ...b, expireMs: Date.parse(b.expireAt) }))
    .filter((b) => Number.isFinite(b.expireMs) && b.expireMs > 0)
    /** ⚠️ 已过期的批次不计入（上游 `daily_points` 也已把它们剔除）。 */
    .filter((b) => b.expireMs > nowMs)
    .sort((a, b) => a.expireMs - b.expireMs || a.createdAt.localeCompare(b.createdAt))

  if (grants.length === 0) return null

  /**
   * 分配上限：上游 `daily_points`；读不到时退化为「Σ发放额」
   * （此时等于假设无消耗 —— 仍是上游数据，不是猜的）。
   */
  const grantedSum = grants.reduce((sum, b) => sum + b.points, 0)
  let budget = dailyPoints === undefined
    ? grantedSum
    : Math.max(0, roundCredits(dailyPoints))

  /**
   * ⚠️⚠️ **必须从「最晚到期」往「最早到期」分配**（2026-12-01 修正我的第一版）。
   *
   * FEFO 的含义是「最早到期的先被消耗」⇒ **剩余集中在最晚到期的批次**，
   * 而缺口应由**最早到期的那批**承担。
   *
   * ```
   * 7 批 × 300 发放、剩余 2036（缺口 64）
   *   正确（FEFO）：12-01 那批 236，其余各 300          ← 缺口落在最早
   *   我第一版：    12-07 那批 236，其余各 300          ← ❌ 缺口落在最晚
   * ```
   *
   * ⚠️ 方向写反的后果不是「数字小 64」而是**紧急度信号被倒置**：
   *   最该抢救的那批（12-01）显示满额、最不急的（12-07）反而显示不足
   *   ⇒ 用户会优先去用错的批次。这是本仓最恨的「显示与真实相反」形态。
   *
   * 实测佐证：11-24 那批到期时上游只清零了 43（= 300 − 257 已被消耗），
   * 而更晚的批次仍有全额 ⇒ 早期批次确实先被消耗。
   */
  const byNewest = [...grants].reverse()
  /** 按**索引**记账（`createdAt` 可能重复，用它当键会互相覆盖）。 */
  const taken = new Array<number>(grants.length).fill(0)
  for (let i = grants.length - 1; i >= 0; i -= 1) {
    const grant = grants[i]!
    if (budget <= 0) break
    const take = Math.min(grant.points, budget)
    budget = roundCredits(budget - take)
    taken[i] = take
  }

  const packages: CreditPackage[] = []
  for (let i = 0; i < grants.length; i += 1) {
    const grant = grants[i]!
    const take = taken[i]!
    if (take <= 0) continue
    /** 包名带上到期日，弹窗里多笔「每日积分」才分得清（buddy 系也是逐笔一行）。 */
    const label = `每日积分（${monthDayOf(grant.expireMs)} 到期）`
    packages.push(makeExpiringPackage(label, take, grant.expireAt, grant.grantAt))
  }

  /**
   * ⚠️ 仍有余额未分配（只可能出现在「账单窗口截断」或「消耗超过已知批次」）。
   * ⇒ 单独一个包标明「到期未知」，**不并进上面任何一笔**（否则等于编日期）。
   */
  if (budget > 0) {
    packages.push({
      ...makePackage('每日积分（到期未知）', budget),
      expiryUnknown: true,
    })
  }
  return packages
}

/** 把毫秒时刻格式化成 `M月D日`（弹窗窄，只放得下这个粒度）。 */
function monthDayOf(ms: number): string {
  const d = new Date(ms + 8 * 60 * 60 * 1000)
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`
}

/**
 * 查询积分余额（映射成既有的 `CreditBalance` 形状）。
 *
 * ⚠️ 各池**分开作 package**，让用户看出「注册礼包 / 每日 / 充值」是独立来源
 * —— 它们的有效期与回补规则都不同（每日积分每日刷新、充值积分长期有效）。
 *
 * @returns 查不到时返回 `null`（卡片显示原因，**不是** 0）。
 */
export async function fetchRaccoonCreditBalance(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  /**
   * ⚠️ 默认走 **raw TLS**（`raccoonOfficialFetch`）而不是全局 `fetch`：
   * 业务端点官方是 Electron 渲染层发的，头序/大小写/中文 UA 只有 raw socket 能做到。
   * 调用方显式注入的 fetcher（单测桩）不受影响。
   */
  fetcher: typeof fetch = raccoonOfficialFetch,
  options: RaccoonBalanceOptions = {},
): Promise<CreditBalance | null> {
  const envelope = await requestJson(
    `${product.apiBase}${RACCOON_POINTS_PREFIX}/balance`,
    credential,
    product,
    { method: 'GET' },
    fetcher,
  )
  if (!envelope.ok || envelope.data === undefined) return null

  const available = readNumber(envelope.data.available_points)
  // `available_points` 是核心字段：没有它就说明响应形状不对，不编造数字。
  if (available === undefined) return null

  const packages: CreditPackage[] = []
  const reward = readNumber(envelope.data.reward_points)
  const daily = readNumber(envelope.data.daily_points)
  const topup = readNumber(envelope.data.topup_points)
  const monthly = readNumber(envelope.data.monthly_points)

  /**
   * ★★★ **每日积分改成「逐笔到期」**（2026-12-01，用户要求照 buddy 系）。
   *
   * 上游 `daily_points` 只是总额，逐笔的**真实到期时刻**在账单里
   *（`GET /points/v2/bills?type=income` 每条的 `expire_at`，见
   * {@link RaccoonBillItem} 的取证表）。
   *
   * ⚠️ 账单拉取失败 ⇒ 退回聚合包并标 `expiryUnknown: true`（显示「到期未知」）——
   *   **绝不**退回「无日期 = 永久」，那正是 Qoder issue IKTLMX 的错误形态：
   *   用户看到「永久」就不去抢救，而这批积分 7 天后真的会清零。
   */
  let dailyHandled = false
  if (options.includeExpiry === true && daily !== undefined && daily > 0) {
    const bills = await fetchRaccoonIncomeBills(product, credential, fetcher)
    const perBatch = bills === null ? null : dailyPackagesOf(bills, daily, Date.now())
    if (perBatch !== null && perBatch.length > 0) {
      packages.push(...perBatch)
      dailyHandled = true
    }
  }

  if (reward !== undefined) packages.push(makePackage('奖励积分', reward))
  if (!dailyHandled && daily !== undefined) {
    /**
     * 拿不到账单、或没有可用的逐笔批次 ⇒ 聚合包。
     *
     * ## 两种调用者，两种口径
     *
     * | 调用者 | `includeExpiry` | 包名 |
     * |---|---|---|
     * | 展示（账号卡片 / 徽标）| `true` | `每日积分（到期未知）` + `expiryUnknown` |
     * | 签到对账（只读 `.total`）| `false` | `每日积分`（不声称任何到期语义）|
     *
     * ⚠️ 展示路径的包名**必须带后缀**：客户端的 `DAILY_POOL_NAMES`
     *   （`['每日赠送','每日积分']`）会把它当「当日池」走 `formatPoolSplitLine`
     *   ⇒ 渲染成一行 `长 X · 每日 Y`，于是「到期未知」这个信号**被吞掉**，
     *   用户仍会以为可以慢慢用。
     *   ⚠️ 刻意**不改** `findDailyPool` 的判据：那是 loomy 与 raccoon 共用的
     *   契约，改它会牵动 Loomy 的既有行为（实测其 fixture 默认带
     *   `deductionEndTime`，按到期判据会让 Loomy 的池行整段消失）。
     *
     * ⚠️ 只有 `daily > 0` 时才需要这个标记（0 分没有「什么时候过期」可言）。
     */
    if (options.includeExpiry === true && daily > 0) {
      packages.push({ ...makePackage('每日积分（到期未知）', daily), expiryUnknown: true })
    } else {
      packages.push(makePackage('每日积分', daily))
    }
  }
  if (monthly !== undefined && monthly > 0) packages.push(makePackage('会员积分', monthly))
  if (topup !== undefined) packages.push(makePackage('充值积分', topup))

  return {
    total: available,
    // 极端情形（服务端只给 total 不给分项）也要有至少一个包，否则 UI 空列表
    packages: packages.length > 0 ? packages : [makePackage('可用积分', available)],
    expiredTotal: 0,
  }
}

/**
 * 领取「桌面端登录奖励」（一次性，幂等）。
 *
 * ⚠️ **不是每日签到**：实测该端点是幂等一次性的（已领过返回 `granted:false`
 * 且账单里能看到上一次的记录）。映射到 `onboardingTasks` 能力。
 *
 * ⚠️ 需要 `X-Client-Platform` 头（值见 `product.clientPlatform`）——
 * 它标识「来自桌面端」，缺了会被拒。见 `raccoonHeaders`。
 *
 * 本函数**不抛错**（失败也返回 `failed`），保证批量领取不会因单个账号中断。
 */
export async function claimRaccoonLoginReward(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  /**
   * ⚠️ 默认走 **raw TLS**（`raccoonOfficialFetch`）而不是全局 `fetch`：
   * 业务端点官方是 Electron 渲染层发的，头序/大小写/中文 UA 只有 raw socket 能做到。
   * 调用方显式注入的 fetcher（单测桩）不受影响。
   */
  fetcher: typeof fetch = raccoonOfficialFetch,
): Promise<ClaimOutcome> {
  const envelope = await requestJson(
    `${product.apiBase}${RACCOON_DESKTOP_PREFIX}/login/points/grant`,
    credential,
    product,
    { method: 'POST' },
    fetcher,
  )

  if (!envelope.ok) {
    return {
      kind: 'failed',
      code: envelope.code,
      message: envelope.message.length > 0 ? envelope.message : '领取登录奖励失败',
    }
  }

  // ⚠️ 幂等判据是 `granted`（重复领取同样返回 HTTP 200 + `granted:false`），
  // 故映射成 `already-claimed` 而**不是** `claimed` ——
  // 后者会让用户以为每天都真的加了额度。
  if (envelope.data?.granted !== true) {
    return {
      kind: 'already-claimed',
      message: '该账号已领取过桌面端登录奖励（每号一次）',
    }
  }

  const popup = typeof envelope.data.popup === 'object' && envelope.data.popup !== null
    ? envelope.data.popup as Record<string, unknown>
    : undefined
  const points = readNumber(popup?.points) ?? RACCOON_LOGIN_REWARD_POINTS
  return { kind: 'claimed', credit: points, streakDays: 0, isStreakDay: false }
}

/**
 * 账单里的一条入账记录。
 *
 * ## ★★★ 2026-12-01 真机取证补充了三个**到期**字段
 *
 * 实测 `GET /points/v2/bills?type=income` 每条记录的真实形状：
 *
 * ```json
 * {"bill_id":"bill_ed8c345d-…","event_name":"每日积分发放","biz_type":"daily_grant",
 *  "points":300,
 *  "created_at":"2026-12-01T10:07:23+08:00",   // 记账时刻
 *  "grant_at":"2026-12-01T00:00:00+08:00",     // ★ 发放日（当日 00:00）
 *  "expire_at":"2026-12-07T23:59:59+08:00"}    // ★ 该笔的**真实到期时刻**
 * ```
 *
 * ### 两条实测判据（8 笔 daily_grant 逐笔一致）
 *
 * | 判据 | 证据 |
 * |---|---|
 * | `expire_at` = `grant_at` 当日 **+6 天** 的 `23:59:59`（含头含尾 7 天）| 12-01→12-07、11-30→12-06、11-29→12-05… 全部吻合 |
 * | **没有 `expire_at` ⇒ 上游没说会过期** | `reward_grant`（7 日活跃奖励 1000 / 邀请奖励 500）**均无** `grant_at`、无 `expire_at` |
 *
 * ⇒ 「有 `expire_at` 才过期」是**上游自己给的判据**，不是本仓推断 —— 这满足
 * 红线「绝不编造日期」：日期全部照抄上游，无日期的就**不产生**到期时刻。
 */
interface RaccoonBillItem {
  readonly bizType: string
  readonly eventName: string
  readonly points: number
  readonly createdAt: string
  /** ★ 发放日（当日 `00:00:00+08:00`）；`''` = 上游没给（如 `reward_grant`）。 */
  readonly grantAt: string
  /** ★ 该笔的**真实到期时刻**；`''` = 上游没说会过期 ⇒ 按「长期/永久」处理。 */
  readonly expireAt: string
  /** ★ 记账分组 id（`daily_expire` 能与发放批次对上，日常消耗对不上）。 */
  readonly groupId: string
}

/**
 * 拉「收入」账单（只含发放记录，不含消耗）。
 *
 * ⚠️ **必须走 v2 + `type=income`**，理由见 {@link RACCOON_POINTS_V2_PREFIX}：
 * v1 的前 50 条实测已被 `daily_grant` + `desktop` 占满，
 * `reward_grant` 零命中 ⇒ 领过的账号也会被判成「未领取」。
 *
 * ## ★ 2026-12-01：补**游标翻页**
 *
 * 上游响应带 `has_more` + `next_cursor`（真机实测）。原先只取第一页
 * （`paging.limit=100`）—— 对「判定登录奖励是否已领」够用（那笔在最前面），
 * 但对**逐笔到期**不够：每日积分每天 +1 笔，100 笔≈3.4 个月，
 * 老批次会被挤出窗口 ⇒ 那几笔的到期时刻**静默消失**、金额也会算少。
 *
 * ⚠️ 页数上限 `RACCOON_BILLS_MAX_PAGES`：翻页是**只读**的，但没有上限
 *   意味着上游异常（`has_more` 恒 true）会把面板打开拖成无限请求。
 *
 * @returns `null` 表示查不到（调用方不得编造 0）。
 */
const RACCOON_BILLS_MAX_PAGES = 10

async function fetchRaccoonIncomeBills(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  fetcher: typeof fetch,
  sleep: RaccoonSleep = raccoonDefaultSleep,
): Promise<RaccoonBillItem[] | null> {
  const items: RaccoonBillItem[] = []
  let cursor: string | undefined
  for (let page = 0; page < RACCOON_BILLS_MAX_PAGES; page += 1) {
    const query = `${RACCOON_POINTS_V2_PREFIX}/bills?paging.limit=100&type=income`
      + (cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`)
    const envelope = await requestJsonWithRetry(
      `${product.apiBase}${query}`,
      credential,
      product,
      { method: 'GET' },
      fetcher,
      sleep,
    )
    if (!envelope.ok || envelope.data === undefined) {
      /** 第一页就失败 ⇒ 查不到；后续页失败 ⇒ 保留已拿到的（部分数据仍可用）。 */
      return page === 0 ? null : items
    }
    // ⚠️⚠️ 形状不对必须回 `null`（= 查不到），**不能**回空数组。
    //
    // 两种「没有」在语义上是两件事：`items: []` 是「上游明确说这段时间没记录」，
    // `items` 缺失/不是数组是「上游改了响应形状（协议漂移）」—— 后者是最该报
    // 异常的时刻，读成「今天没发」会让调用方（`fetchRaccoonTodayDailyGrants` /
    // `fetchRaccoonOnboardingStatus`）静默得出错误结论。同文件
    // `fetchRaccoonCreditBalance` 对形状异常就是 `return null`，两条路径必须同口径。
    if (!Array.isArray(envelope.data.items)) return page === 0 ? null : items
    const raw: readonly unknown[] = envelope.data.items
    for (const entry of raw) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
      const record = entry as Record<string, unknown>
      // ⚠️⚠️ `points` 读不出来 **不得丢整行**（PR #88 对抗审计 C4 的回归）：
      // 旧实现把 `points` 只用于**金额**，行的存在本身就等于「这条发放发生过」；
      // 改成丢行后，「上游把 points 写成字符串」或「上游不返回 points」这两种
      // 纯展示性问题，会让 `onboarding` 的 `claimed` 由 true 翻成 false ——
      // 用户被告知「登录奖励还能领」，点一次又白跑三轮请求。
      // ⇒ 金额读不出时记 0，行照样保留；需要金额的地方自己按 `> 0` 过滤。
      const points = readNumber(record.points) ?? 0
      items.push({
        bizType: typeof record.biz_type === 'string' ? record.biz_type : '',
        eventName: typeof record.event_name === 'string' ? record.event_name : '',
        points,
        createdAt: typeof record.created_at === 'string' ? record.created_at : '',
        /**
         * ★ 三个到期相关字段（2026-12-01 真机取证）。
         * ⚠️ 一律 `''` 兜底而**不编造**：上游没给就是没有。
         */
        grantAt: typeof record.grant_at === 'string' ? record.grant_at : '',
        expireAt: typeof record.expire_at === 'string' ? record.expire_at : '',
        groupId: typeof record.group_id === 'string' ? record.group_id : '',
      })
    }
    /** 只有上游明确「还有下一页」且给了游标才继续。 */
    if (envelope.data.has_more !== true || typeof envelope.data.next_cursor !== 'string') break
    if (envelope.data.next_cursor.length === 0) break
    cursor = envelope.data.next_cursor
  }
  return items
}

/**
 * 查询「桌面端登录奖励」是否已领（供 `onboarding.status` 用）。
 *
 * 判据：收入账单里存在 `biz_type === 'reward_grant'` 且
 * `event_name === '桌面端登录奖励'` 的记录。
 *
 * ⚠️⚠️ **这里是「判据只用 `biz_type`」那条纪律的唯一例外，且是刻意的**：
 * 「新人注册礼包」也是 `reward_grant`（实测），只按 `biz_type` 判会让新用户
 * 一打开面板就显示「登录奖励已领取」。⇒ 必须再叠一层 `event_name` 才能区分。
 * 代价是**上游改文案就会翻成未领**（对抗审计 F7/C6 实测：把「桌面端登录奖励」
 * 改成「…发放」⇒ `claimed` 由 true 变 false），这是一个**已知的取舍**：
 * 宁可让老用户偶尔多点一次（服务端幂等，无害），也不要让新用户一开始就错过。
 *
 * ⚠️ **不能靠 `balance` 推断** —— 余额是多个来源（注册礼包/每日/充值）的
 * 合计，无法区分某一项是否已领。
 * ⚠️ **不能只按 `biz_type === 'reward_grant'` 判定** —— 「新人注册礼包」
 * 也是 `reward_grant`，把它算作登录奖励会让新用户一开始就显示「已领取」。
 * ⚠️ **服务端没有单独的奖励状态端点**（实测），故只能查账单明细。
 * ⚠️ 查询失败时保守返回 `claimed: false` —— 宁可让用户多点一次
 * （服务端幂等，无害），也不要误报「已领」而让他真的错过。
 */
export async function fetchRaccoonOnboardingStatus(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  /**
   * ⚠️ 默认走 **raw TLS**（`raccoonOfficialFetch`）而不是全局 `fetch`：
   * 业务端点官方是 Electron 渲染层发的，头序/大小写/中文 UA 只有 raw socket 能做到。
   * 调用方显式注入的 fetcher（单测桩）不受影响。
   */
  fetcher: typeof fetch = raccoonOfficialFetch,
): Promise<{ claimed: boolean; points: number }> {
  const items = await fetchRaccoonIncomeBills(product, credential, fetcher)
  if (items === null) {
    return { claimed: false, points: RACCOON_LOGIN_REWARD_POINTS }
  }

  let claimed = false
  let points = RACCOON_LOGIN_REWARD_POINTS
  for (const item of items) {
    if (item.bizType !== 'reward_grant') continue
    if (item.eventName !== RACCOON_LOGIN_REWARD_EVENT_NAME) continue
    claimed = true
    if (item.points > 0) points = item.points
    break
  }
  return { claimed, points }
}

/* ────────────────────── 每日签到（办公端结算触发器） ──────────────────────
 *
 * 「签到」在本渠道 = **打一次只读的 `GET /office/v3/setting_info`** + 用余额差
 * 核对。触发请求本身没有请求体、没有写语义（它本职是拉设置），重复调用只会
 * 返回「今天已经结算过了」—— 故它天然幂等，可以每天无脑调。
 *
 * ⚠️ 与 Loomy 的 `POST /points/first-login` 形态不同，**不要照抄那个**：
 * 那边是显式写端点，这边是「读端点顺带结算」。
 */

/**
 * UTC+8 的当天日期（`YYYY-MM-DD`）—— 上游每日积分按北京零点切日。
 *
 * ⚠️ 必须用**算术平移**而不是本机时区：日界归服务端（UTC+8），用本机时区
 * 会在用户出差 / 改系统时区时得到错的「今天」。
 */
export function raccoonUtc8Date(nowMs: number = Date.now()): string {
  return new Date(nowMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** 触发结果：成功时带上游自带的发放提示（已结算过则为空）。 */
export interface RaccoonDailyGrantResult {
  readonly ok: boolean
  readonly message: string
  readonly toast: string
  readonly popups: ReadonlyArray<{ displayName: string; points: number; expireAt: string }>
}

/**
 * 触发一次「每日积分结算」（按天幂等）。
 *
 * @returns `ok: false` 表示上游拒绝 / 网络失败（`message` 带原因）；
 *          `ok: true` 时 `toast` / `popups` 是上游自带的发放提示，**可能为空**
 *          （为空只说明「今天此前已经结算过」，不代表失败）。
 */
export async function triggerRaccoonDailyGrant(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  /**
   * ⚠️ 默认走 **raw TLS**（`raccoonOfficialFetch`）而不是全局 `fetch`：
   * 业务端点官方是 Electron 渲染层发的，头序/大小写/中文 UA 只有 raw socket 能做到。
   * 调用方显式注入的 fetcher（单测桩）不受影响。
   */
  fetcher: typeof fetch = raccoonOfficialFetch,
): Promise<RaccoonDailyGrantResult> {
  const envelope = await requestJson(
    `${product.apiBase}${RACCOON_OFFICE_PREFIX}/setting_info`,
    credential,
    product,
    { method: 'GET' },
    fetcher,
  )
  if (!envelope.ok) {
    const reason = envelope.message.length > 0 ? envelope.message : `HTTP ${envelope.code}`
    return { ok: false, message: `每日积分结算失败：${reason}`, toast: '', popups: [] }
  }
  const data = envelope.data ?? {}
  const toast = typeof data.point_grant_toast === 'string' ? data.point_grant_toast : ''
  const popups: Array<{ displayName: string; points: number; expireAt: string }> = []
  for (const raw of Array.isArray(data.point_grant_popups) ? data.point_grant_popups : []) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    const record = raw as Record<string, unknown>
    popups.push({
      displayName: typeof record.display_name === 'string' ? record.display_name : '积分发放',
      points: readNumber(record.points) ?? 0,
      expireAt: typeof record.expire_at === 'string' ? record.expire_at : '',
    })
  }
  return { ok: true, message: '', toast, popups }
}

/**
 * 读账单，汇总「今天（UTC+8）到账的每日积分」。
 *
 * @returns `null` 表示账单查不到（调用方必须当成失败，不能编造 0）。
 */
export async function fetchRaccoonTodayDailyGrants(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  /**
   * ⚠️ 默认走 **raw TLS**（`raccoonOfficialFetch`）而不是全局 `fetch`：
   * 业务端点官方是 Electron 渲染层发的，头序/大小写/中文 UA 只有 raw socket 能做到。
   * 调用方显式注入的 fetcher（单测桩）不受影响。
   */
  fetcher: typeof fetch = raccoonOfficialFetch,
  nowMs: number = Date.now(),
): Promise<{ total: number; entries: ReadonlyArray<{ name: string; points: number }> } | null> {
  const items = await fetchRaccoonIncomeBills(product, credential, fetcher)
  if (items === null) return null
  const today = raccoonUtc8Date(nowMs)
  const entries: Array<{ name: string; points: number }> = []
  for (const item of items) {
    if (item.bizType !== RACCOON_DAILY_GRANT_BIZ_TYPE) continue
    if (item.points <= 0) continue
    // ⚠️⚠️ 必须按**绝对时刻**归到北京日，不能截 `created_at` 的前 10 个字符。
    //
    // 上游当前发的是 `2026-11-16T00:14:0x+08:00` 形态，截前 10 位恰好等于北京日；
    // 但这个等式**只在偏移为 `+08:00` 时成立**。若上游改成 `Z`（UTC），
    // `2026-11-15T20:00:00Z` = 北京 `2026-11-16 04:00`，截出来却是 `2026-11-15`
    // ⇒ 北京 00:00~08:00 这八小时的记录**全部跨日判错**（约 1/3），
    // 而这条账单正是「差额为 0 时」唯一能救回正确结论的兜底腿。
    // `Date.parse` 对 `+08:00` 与 `Z` 都返回正确的毫秒数，两种形态一起覆盖。
    const stamp = Date.parse(item.createdAt)
    if (!Number.isFinite(stamp)) continue
    if (raccoonUtc8Date(stamp) !== today) continue
    entries.push({ name: item.eventName.length > 0 ? item.eventName : RACCOON_DAILY_GRANT_EVENT_NAME, points: item.points })
  }
  return { total: roundCredits(entries.reduce((sum, entry) => sum + entry.points, 0)), entries }
}

/**
 * 每日签到：触发办公端结算，再用**余额前后差**核对。
 *
 * 三条返回分支：
 * - 余额差额 > 0 ⇒ `claimed`（`credit` = 差额，含上游顺带补发的历史缺额）；
 * - 差额为 0 且今日账单已有 `daily_grant` ⇒ `already-claimed`（今天早些时候到过账）；
 * - 触发或两次余额查询都失败 ⇒ `failed`（带原因，**不虚报成功**）。
 *
 * ⚠️ `coversToday` **不再恒为 `true`**：只有在「差额 > 0」或「账单/弹窗给出了
 * 今天的凭证」时才声明今天已处理；**三者都拿不到证据时回 `false`**
 * （让自动签到下一轮重试，而不是把真失败锁成当天不再尝试）。
 *
 * ⚠️ 余额查询失败（`null`）**不直接判失败**：差额判据要求两次都读得到，
 * 读不到就退到账单判据 —— 账单也说没有时才算「今天没发」。这条短路顺序
 * 是刻意的：余额端点偶尔 5xx 时不该让用户看到「签到失败」。
 */
/**
 * ★★★ 读 `GET /office/v3/setting_info` 里的 `daily_point_claim`（v1.3.0 新增）。
 *
 * 官方字段形状（2026-12-09 抓包）：
 *
 * ```json
 * {"enabled":true,"status":"claimable","points":300,
 *  "business_date_timestamp":1796745600000}
 * ```
 *
 * `status` 实测两态：`claimable`（今天还没领）/ `claimed`（今天已领）。
 *
 * ⚠️ 取不到时返回 `undefined`（**不是**「没有这件事」）—— 与 null 语义一致。
 */
export async function fetchRaccoonDailyClaimState(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  /**
   * ⚠️ 默认走 **raw TLS**（`raccoonOfficialFetch`）而不是全局 `fetch`：
   * 业务端点官方是 Electron 渲染层发的，头序/大小写/中文 UA 只有 raw socket 能做到。
   * 调用方显式注入的 fetcher（单测桩）不受影响。
   */
  fetcher: typeof fetch = raccoonOfficialFetch,
): Promise<{ status: string; points: number } | undefined> {
  try {
    const response = await fetcher(`${product.apiBase}${RACCOON_OFFICE_PREFIX}/setting_info`, {
      headers: raccoonHeaders(credential),
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) return undefined
    const payload = await response.json() as { data?: { daily_point_claim?: unknown } }
    const raw = payload.data?.daily_point_claim
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const claim = raw as Record<string, unknown>
    if (typeof claim.status !== 'string') return undefined
    return { status: claim.status, points: typeof claim.points === 'number' ? claim.points : 0 }
  } catch {
    return undefined
  }
}

export async function claimRaccoonDailyCheckin(
  product: RaccoonProduct,
  credential: RaccoonCredential,
  /**
   * ⚠️ 默认走 **raw TLS**（`raccoonOfficialFetch`）而不是全局 `fetch`：
   * 业务端点官方是 Electron 渲染层发的，头序/大小写/中文 UA 只有 raw socket 能做到。
   * 调用方显式注入的 fetcher（单测桩）不受影响。
   */
  fetcher: typeof fetch = raccoonOfficialFetch,
): Promise<ClaimOutcome> {
  /**
   * ★★★ **v1.3.0 起「每日积分」改为手动领取**（2026-12-09 抓包实测）。
   *
   * 官方公告原文（`office/v3/messages`）：
   * > 「12 月 9 日起，每日积分调整为**手动领取**，额度及使用有效期不变。」
   *
   * 机制变化（三条都有抓包证据）：
   *
   * | 版本 | 每日 300 的到账方式 |
   * |---|---|
   * | ≤ v1.2.9 | 调 `GET /office/v3/setting_info` 即自动发放（按天幂等） |
   * | **v1.3.0** | `POST /points/v2/daily-claim/prepare` 拿 `claim_token`，再 `POST /points/v2/daily-claim` **带 `captcha_param`** |
   *
   * ⚠️⚠️ 第 2 步的 `captcha_param` 是**阿里云无痕验证**载荷（`sceneId`/`certifyId`/
   * `deviceToken`/`data`，约 4 KB）。用户界面**看不到任何验证码交互**，
   * 但服务端真的校验 —— 实测三组对照：
   *
   * | 请求体 | 结果 |
   * |---|---|
   * | `{claim_token}`（缺该字段） | 400 `COMMON_REQUEST_BODY_INVALID`「body empty or json invalid」（**误导性错误**）|
   * | `{claim_token, captcha_param:"{}"}` | 400 **`POINTS_DAILY_CLAIM_CAPTCHA_INVALID`**「验证失败，请重新验证」|
   *
   * ⇒ **插件不做自动领取**（绕过验证码 = 绕过风控）。改为如实告知用户去官方客户端领。
   */
  const claimState = await fetchRaccoonDailyClaimState(product, credential, fetcher)
  if (claimState !== undefined && claimState.status === 'claimed') {
    return {
      kind: 'already-claimed',
      message: `今日每日积分（${claimState.points}）已领取`,
      coversToday: true,
    }
  }
  if (claimState !== undefined && claimState.status === 'claimable') {
    return {
      kind: 'inactive',
      actionRequired: true,
      coversToday: false,
      message: `每日 ${claimState.points} 积分自 v1.3.0 起改为**手动领取**（需阿里云无痕验证，插件无法自动完成）：`
        + '请打开「商汤小浣熊」桌面客户端，在积分面板点一下领取今日积分。',
    }
  }
  const before = await fetchRaccoonCreditBalance(product, credential, fetcher)
  const triggered = await triggerRaccoonDailyGrant(product, credential, fetcher)
  if (!triggered.ok) {
    return { kind: 'failed', code: -1, message: triggered.message, coversToday: true }
  }
  const after = await fetchRaccoonCreditBalance(product, credential, fetcher)
  // 账单无论走哪条分支都要用（差额分支拿它对账，兜底分支拿它判「今天到过没」），
  // 故只查一次。注意它可能为 `null`（= 查不到，与「没有记录」是两件事）。
  const today = await fetchRaccoonTodayDailyGrants(product, credential, fetcher)
  const todayDaily = today !== null && today.total > 0 ? today.total : 0
  if (before !== null && after !== null) {
    const gained = roundCredits(after.total - before.total)
    if (gained > 0) {
      // ⚠️⚠️ 余额差**不能直接当成签到金额**（PR #88 对抗审计 F1 / 正向 P1-1）。
      //
      // `total` 是 `available_points` —— 全部来源的合计（注册礼包 / 每日 /
      // 登录奖励 / 充值）。用户在「before 与 after 之间」领了桌面端登录奖励
      // （3000，按钮就渲染在同一个面板上）或充值，差额就是 3300，而这里原本
      // 会回「今天签到领了 3300」—— 日额只有 300。
      //
      // ⇒ 金额以**账单里今天的 `daily_grant` 合计**为准；账单查不到/为空时
      // 退回余额差，但必须在 message 里讲清「可能含同期其它入账」。
      const credit = todayDaily > 0 ? todayDaily : gained
      return {
        kind: 'claimed',
        credit,
        streakDays: 0,
        isStreakDay: false,
        coversToday: true,
        ...todayDaily > 0
          ? {}
          : {
              message: `余额增加 ${gained}，但账单里今天的每日积分合计为 0 —— 该金额可能包含同期其它入账（登录奖励 / 充值），签到日额以余额实际到账为准`,
            },
      }
    }
  }
  // 余额差为 0（或余额读不到）时再问账单：今天早些时候真的到过账吗？
  if (today !== null && today.total > 0) {
    const detail = today.entries.slice(0, 3).map((entry) => `${entry.name}+${entry.points}`).join('，')
    return {
      kind: 'already-claimed',
      message: `今日每日积分已到账 ${today.total}（${detail}）`,
      coversToday: true,
    }
  }
  // 触发成功、余额没变、账单也没有 ⇒ 上游认为今天已经结算过，但没有可展示的凭证。
  // 如实报「已处理」而不是 `claimed`：编一个金额就是报假账。
  const popupPoints = triggered.popups.reduce((sum, popup) => sum + popup.points, 0)
  // ⚠️⚠️ **零证据时不得声明「今天已处理」**（PR #88 双向审计的 P1）。
  //
  // 走到这里意味着三件事都没给出答案：两次余额读不到 / 没变化，账单也查不到，
  // popup 与 toast 都是空的。此时原来的写法回 `already-claimed` +
  // `coversToday: true` —— 而 `computeClaimSummary` 会把它计进 `coversToday`、
  // `auto-checkin` 据此 `proven.add(provider)` ⇒ **当天第二个时段（21:00）
  // 不再重试**，真失败（网关抖动 / 上游结算延迟）被永久伪装成「已结算」。
  //
  // 修法：`coversToday: false` ⇒ 自动签到下一轮会再问一次。
  // **不改判 `failed`**：上游很可能真的发了、只是我们看不到（余额端点 5xx），
  // 报 `failed` 会让这类用户每天看到「签到失败」而无处可修。
  //
  // popup 里**有**积分时反而是有证据的（上游明确说「今天发了 N」）⇒ 保持 true。
  const hasPopupEvidence = popupPoints > 0 || triggered.toast.length > 0
  return {
    kind: 'already-claimed',
    message: triggered.toast.length > 0
      ? triggered.toast
      : popupPoints > 0
        ? `今日每日积分已发放 ${popupPoints}（账单同步有延迟，稍后可在余额看到）`
        : '每日积分结算已触发，但余额与账单都读不到，无法确认是否到账（稍后自动重试）',
    coversToday: hasPopupEvidence,
  }
}

/** 默认产品配置下的便捷包装（供 `RaccoonAuth` 调用）。 */
export const raccoonCreditsForDefaultProduct = {
  fetchBalance: (credential: RaccoonCredential, fetcher?: typeof fetch) =>
    fetchRaccoonCreditBalance(RACCOON, credential, fetcher),
  claimLoginReward: (credential: RaccoonCredential, fetcher?: typeof fetch) =>
    claimRaccoonLoginReward(RACCOON, credential, fetcher),
  fetchOnboardingStatus: (credential: RaccoonCredential, fetcher?: typeof fetch) =>
    fetchRaccoonOnboardingStatus(RACCOON, credential, fetcher),
  claimDailyCheckin: (credential: RaccoonCredential, fetcher?: typeof fetch) =>
    claimRaccoonDailyCheckin(RACCOON, credential, fetcher),
  triggerDailyGrant: (credential: RaccoonCredential, fetcher?: typeof fetch) =>
    triggerRaccoonDailyGrant(RACCOON, credential, fetcher),
}
