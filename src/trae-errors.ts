/**
 * TRAE 上游错误分类。
 *
 * 移植自 `trae2api/internal/upstream/client.go:19-92`（Go）的 `Classify()`
 * 与 `solosse.go:60-68` 的 `Kind()`。
 *
 * ## 与 Go 版的差异：只移植分类，不移植自动冷却状态机
 *
 * 与 `lobsterai-errors.ts` 的 D2 设计哲学一致：只把 HTTP 状态码 + 响应体
 * 判定为有限几类，供上层决定「该换号还是该报错」。不在这里引入自动冷却
 * 或账号禁用——那属于 `AccountPool` 的 `modelRateLimits` + Jet Hub UI 的
 * 「重测/重置」按钮的职责范围。
 *
 * ## 限流标记的落点
 *
 * 换号循环中，调用方本模块外处理，在发现 `hard-plan` / `soft-rate` 时
 * 调用 `accountPool.updateModelRateLimit(...)` 写入限流标记。
 *
 * ## 两个入口，别混用
 *
 * - {@link classifyTraeError}（HTTP 层）：输入是**响应体原文** ⇒ 只能做子串
 *   匹配 —— 正文里恰好出现 `1005` 不算证据，故 `hard-plan` 还要求 `plan` 关键词。
 * - {@link classifyTraeStreamCode}（流内 `event:error`）：输入是**结构化码**
 *   ⇒ 码本身就是证据，不要求 `plan`（`message` 可能为空）。
 */

/**
 * TRAE 上游错误类别。
 */
export type TraeErrorKind =
  /** 成功（HTTP < 400）。 */
  | 'none'
  /** Plan 权益不足（1005） → 长冷却（12h）。 */
  | 'hard-plan'
  /** 429 软限流 → 短冷却（60s）。 */
  | 'soft-rate'
  /**
   * **上游把当前客户端判定为异常客户端**（业务码 `4011`）。
   *
   * ## ⚠️⚠️ 2026-12-10 更正：4011 **不是**「频率超限」
   *
   * 本仓原先把它归成 `soft-rate`（60s 冷却 + 换号重试）。读了本机 Trae CN
   * `1.107.1` 的客户端 bundle，它的错误码枚举原文是：
   *
   * ```js
   * ABNORMAL_ACCOUNT_LOGOUT = 4010
   * ABNORMAL_ACCOUNT_LIMIT  = 4011   ← 就是这个
   * REQUEST_DOWNGRADE       = 4012
   * REQUEST_ABNORMAL        = 4013
   * ACCOUNT_DELETED         = 4014
   * ```
   *
   * ⇒ 4011 的官方语义是 **「异常账号限制」**，与「请求太快」是两件事。
   *
   * ## 为什么必须单独一类（不并入 soft-rate）
   *
   * 判据是**客户端身份**（版本头 / 设备指纹），不是账号、也不是频率
   * ⇒ 换号**无益**（8 个账号轮着撞同一个身份），60 秒冷却**也无效**
   * （标记到点解除、请求又撞同一个限制 —— 实测 8 个账号的标记全部已过期却仍失败）。
   *
   * 若继续按 soft-rate 处理，会「每 60 秒 × 换号预算」向上游重发，
   * 把临时限制刷成永久封禁。故本类：
   * - **不换号**（见 {@link shouldRotateTraeAccount}）
   * - **长冷却**（2 小时，见 `trae-cooldown-table.ts`）
   * - **文案讲真因**（见 {@link traeAbnormalAccountHint}）
   *
   * ⚠️ 同一账号在**官方 Trae 客户端**可正常使用，是这条判定的关键旁证。
   */
  | 'abnormal-account'
  /** 会话终止：refresh_token / access_token 失效 → 需重新登录。 */
  | 'session-dead'
  /** 配额超限（4008：ide_credits 耗尽）→ 等每日重置或签到。 */
  | 'quota-exceeded'
  /** 404 → 短冷却且不累计 errCount。 */
  | 'not-found'
  /** 5xx 上游故障。 */
  | 'server'
  /** 其他 4xx / 业务错误。 */
  | 'client'

/**
 * 会话死亡标记。
 *
 * 对齐 Go 端 `sessionDeadMarkers`（`client.go:61`）。
 */
const SESSION_DEAD_MARKERS: readonly string[] = [
  'login', 'token 失效', 'token invalid', 'session', 'unauthorized', '401',
]

/**
 * Plan 权益不足标记。
 *
 * 对齐 Go 端 `Classify` 中 `"code":1005` + `plan` 关键词的判定。
 */
const PLAN_LIMIT_MARKERS: readonly string[] = ['"code":1005', '1005']

/**
 * 配额超限标记（ide_credits 耗尽）。
 */
const QUOTA_EXCEEDED_MARKERS: readonly string[] = ['4008', '"code":4008', 'quota', 'exceeded the quota']

/**
 * 按 HTTP 状态码 + 响应体判定错误类别。
 *
 * 判定顺序（对齐 Go 端 `Classify` + `SOLOStreamError.Kind`）：
 *
 * 1. body 含 1005 + plan → hard-plan
 * 2. body 含 4008 → quota-exceeded（**先于 4011**，见实现处说明）
 * 3. body 含 4011 → **abnormal-account**（上游判当前客户端异常，2026-12-10 更正）
 * 4. HTTP 401 + body 含 session-dead 标记 → session-dead（或直接 401）
 * 5. HTTP 429 → soft-rate
 * 6. HTTP 404 → not-found
 * 7. >= 500 → server
 * 8. >= 400 → client
 * 9. 否则 none
 *
 * @param status HTTP 状态码
 * @param body 响应体原文（JSON 或纯文本均可，只做子串匹配）
 */
export function classifyTraeError(status: number, body: string): TraeErrorKind {
  const lower = body.toLowerCase()

  // 1. Plan 权益不足
  for (const marker of PLAN_LIMIT_MARKERS) {
    if (body.includes(marker) && (body.includes('plan') || lower.includes('plan'))) {
      return 'hard-plan'
    }
  }

  // 2. 配额超限（4008，ide_credits 耗尽）
  //
  // ⚠️ **必须排在 4011 之前**：两者可能同时出现在一个响应体里（网关把多个
  // 错误码拼在 msg 中）。`quota-exceeded` 需长冷却，`soft-rate` 只需短冷却 ——
  // 让较轻的类别抢先命中，会让一个已耗尽额度的账号在 60 秒后被反复重试，
  // 用户看到的却是「稍后再试」。更严重的分类必须优先。
  for (const marker of QUOTA_EXCEEDED_MARKERS) {
    if (body.includes(marker)) return 'quota-exceeded'
  }

  // 3. 上游判当前客户端异常（4011 = `ABNORMAL_ACCOUNT_LIMIT`）
  //
  // ⚠️⚠️ 2026-12-10 更正：**不是** frequency/soft-rate。判据是客户端身份
  // （版本头 + 设备指纹），换号与短冷却都无效 —— 详见 `TraeErrorKind` 里
  // `abnormal-account` 的长注释。
  if (body.includes('4011') || body.includes('"code":4011')) {
    return 'abnormal-account'
  }

  // 4. Session 失效
  if (status === 401) {
    for (const marker of SESSION_DEAD_MARKERS) {
      if (lower.includes(marker.toLowerCase())) return 'session-dead'
    }
    return 'session-dead'
  }

  // 5. 429 软限流
  if (status === 429) return 'soft-rate'

  // 6. 404
  if (status === 404) return 'not-found'

  // 7. 5xx 上游故障
  if (status >= 500) return 'server'

  // 8. 其他 4xx
  if (status >= 400) return 'client'

  return 'none'
}

/**
 * 流内结构化码 → 类别（**全仓唯一一份**）。
 *
 * ⚠️ 这张表**同时**是「哪些流内错误值得换号」的唯一依据
 * （见 {@link isRotatableTraeStreamCode}）：两处各写一份必然漂移，本仓库已因
 * 「同一张判据表的两个实现」复发多次（PR !62 / IKJW33 / IKLBSH A1）。
 */
const TRAE_STREAM_ERROR_KINDS: Readonly<Record<number, TraeErrorKind>> = {
  /** 套餐权益不足 ⇒ 长冷却 12h（与 `trae-credits.ts` 的 `PlanLimit` 同值）。 */
  1005: 'hard-plan',
  /** `ide_credits` 日配额耗尽 ⇒ 24h。 */
  4008: 'quota-exceeded',
  /**
   * 上游判当前客户端异常（`ABNORMAL_ACCOUNT_LIMIT`）⇒ **不换号 + 长冷却**。
   * ⚠️ 2026-12-10 更正（原为 `soft-rate`）：见 `TraeErrorKind` 的长注释。
   */
  4011: 'abnormal-account',
}

/**
 * 按流内 `event:error` 的**结构化码**判定类别（**只查表，不猜文案**）。
 *
 * ## 为什么必须单独开一个入口，不能直接把它喂给 `classifyTraeError`
 *
 * 上面的 `classifyTraeError` 是**文案（子串）匹配**表：它的 `hard-plan` 判定
 * 要求 body 里**同时**出现 `1005` 与 `plan` 关键词（对齐 Go 端 `Classify`，
 * 且 `tests/unit/trae-errors.spec.ts` 显式锁死「仅 `{"code":1005}` 不判
 * hard-plan」）。那条限制是有理由的 —— 正文里**恰好出现**的数字 `1005` 不该
 * 被当成权益不足（同仓 `zcode-adapter.ts` 的裸子串判据就因此把两个可用账号
 * 换掉过，见其注释）。**故本函数不动那张文案表。**
 *
 * 但流内 `event:error` 给的是**上游明确下发的枚举码**（`code` 字段），不是
 * 正文里偶然出现的数字；而同一个事件里的 `message` **可能是空字符串**
 * —— 此时文案腿永远不满足，于是：
 *
 * - 判成 `'none'` ⇒ `traeCooldownFor` 取 **0ms** ⇒ 限流标记写在失败那一瞬间
 *   ⇒ 下次选号**立刻又选回同一个号**（换号形同虚设）；
 * - 池里所有账号都被该模型拒时（2026-10-24 真实报障：两个账号同被
 *   `kimi-k3.1-pro` 拒），外层如实抛 `trae:  (code=1005)`
 *   （`message` 为空 ⇒ 冒号后**两个空格**）并带 `'QUOTA_EXCEEDED'`，
 *   用户只看到「本轮运行失败」，而插件侧**一点退避都没有**。
 *
 * 故这里**只认这张表**：{@link TRAE_STREAM_ERROR_KINDS} 登记过的码直接给出
 * 类别（不要求 `plan` 关键词，也不看 `message`）。与本仓 `trae-credits.ts` 的
 * `200 + code === 1005` ⇒ `PlanLimit(12h)` 逐格一致 —— 那里同样**不要求**
 * `plan` 关键词。
 *
 * ## ⚠️ 表外码为什么返回 `undefined` 而不是回落文案表（2026-10-25 审计 F-02）
 *
 * 旧实现有「表外码 ⇒ `classifyTraeError(0, JSON.stringify({code,message}))`」
 * 的回落腿，它有两个问题：
 *
 * 1. **在生成路径上不可达** —— 唯一的调用点（`trae-adapter.ts` 的换号循环）
 *    前面已经用 {@link isRotatableTraeStreamCode}（**同一张表**）过滤过，
 *    能走到分类的码必然在表内；
 * 2. **它复活的正是本次要消灭的形态** —— 把 `{code,message}` 序列化成 JSON
 *    再喂**文案表**，那个「JSON 里没有 `plan` 字样 ⇒ 判 `none` ⇒ 冷却 0ms」
 *    的缺陷就是它造成的。
 *
 * ⇒ 死代码 + 复活旧缺陷形态，删掉。表外码由调用方决定兜底冷却
 * （`trae-adapter.ts` 用 `TRAE_RATE_LIMIT_FALLBACK_MS`）。本函数也因此
 * **不再需要 `message` 参数** —— 留着它只会让人以为文案仍参与判据。
 *
 * @param code 流内事件的 `code` 字段（结构化数值，**不做子串匹配**）
 * @returns 表内码的类别；**表外码返回 `undefined`**
 */
export function classifyTraeStreamCode(code: number): TraeErrorKind | undefined {
  return TRAE_STREAM_ERROR_KINDS[code]
}

/**
 * 该流内错误码是否**值得换号**。
 *
 * 表内三个码（1005 / 4008 / 4011）都换号。`4001`（模型不可调用）**刻意不在
 * 表内** ⇒ 不换号：换账号也是同一个模型被拒，直接如实报错更省事。
 * `4006`（体积超限）同理不换号 —— 它另有专用出口
 * （`streamErrorCode` 归 `CONTEXT_WINDOW_EXCEEDED` 以触发溢出压缩）。
 */
export function isRotatableTraeStreamCode(code: number): boolean {
  const kind = TRAE_STREAM_ERROR_KINDS[code]
  /**
   * ⚠️ **必须复用 `shouldRotateTraeAccount`，不要在这里另写一张表**
   * （2026-12-10）：旧实现是 `TRAE_STREAM_ERROR_KINDS[code] !== undefined`，
   * 即「在表里 ⇒ 可换号」。而 `4011` 改成 `abnormal-account` 之后**仍在表里**
   * （它需要被分类），若不改这里，流内 4011 仍会被包成可换号哨兵 ⇒ 继续
   * 8 账号轮番撞同一个客户端身份。
   */
  if (kind === undefined) return false
  return shouldRotateTraeAccount(kind)
}

/**
 * 该类别是否应当触发「换下一个账号」。
 *
 * 除 `none` 外每一类都换号，对齐 Go 端 handler 的每个分支都以 `continue` 结尾。
 *
 * ⚠️⚠️ **`abnormal-account`（4011）是唯一例外**（2026-12-10）：
 * 它的判据是**客户端身份**（版本头 / 设备指纹），与账号无关 ——
 * 换账号之后同一个客户端身份仍然被判异常，只会让 8 个账号**轮番撞**同一个限制，
 * 把临时限制刷成永久封禁（真机实测：8 个账号的标记全部已过期，请求却仍失败）。
 * ⇒ 这一类**不换号**，直接如实抛出并长冷却。
 */
export function shouldRotateTraeAccount(kind: TraeErrorKind): boolean {
  // 2026-12-11：4011 改回换号。实测同客户端身份 8 账号全 200，剩余 4011 多为
  // 「账号/时间窗口」瞬时闸门（issue #239 两道闸门模型），换号即绕过；
  // 不换号+长冷却会把瞬时窗口刷成全池长时间锁号（用户重启后报障形态）。
  return kind !== 'none'
}

/**
 * 该类别的失败是否应记为该模型的限流标记。
 *
 * 只包含真正需要冷却的类别：
 * - `hard-plan`：权益不足（可视为限流）
 * - `soft-rate`：短冷却
 * - `not-found`：短冷却
 * - `quota-exceeded`：配额超限（长冷却）
 * - **`abnormal-account`（4011）**：长冷却 —— 必须记，否则**每一次用户请求都会
 *   再撞一次上游**。记了之后该账号在冷却期内被选号排除，用户第 2 次重试就换到
 *   另一个账号（只多打 1 次上游，而不是现在的「每 60 秒 × 换号预算」风暴）。
 *
 * `session-dead` 与 `server` / `client` 不记限流标记——它们不是限流。
 */
export function recordsTraeRateLimit(kind: TraeErrorKind): boolean {
  return kind === 'hard-plan' || kind === 'soft-rate' || kind === 'not-found'
    || kind === 'quota-exceeded' || kind === 'abnormal-account'
}

/**
 * 4011（上游判当前客户端异常）的**用户可读解释**。
 *
 * ⚠️ 这条文案的目的很具体：让用户**不要**去重登账号、也不要去签到/充值
 * —— 真因不在账号侧（同一账号在官方 Trae 客户端可正常使用）。
 *
 * @returns 追加在错误消息末尾的一段中文说明（含上游原文语义与本仓处置）
 */
export function traeAbnormalAccountHint(): string {
  return '（上游把当前客户端判定为「异常账号」（4011 ABNORMAL_ACCOUNT_LIMIT），'
    + '不是你的账号问题：同一账号在官方 Trae 客户端可正常使用。'
    + '本渠道已进入长冷却并且**不再自动换号**，以免把临时限制刷成永久封禁。'
    + '如需继续使用该渠道，请等冷却结束后重试，或先用其它供应商。）'
}

/**
 * 该类别是否属于终态（重试无意义，只能重新登录）。
 */
export function isTraeTerminalError(kind: TraeErrorKind): boolean {
  return kind === 'session-dead'
}
