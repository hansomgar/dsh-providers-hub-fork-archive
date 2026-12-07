/**
 * ★★★ **官方客户端专属徽标的补充表**（2026-12-07 用户定案，方案 S1）。
 *
 * ## 为什么需要它
 *
 * 有两条徽标**只存在于官方 WorkBuddy 桌面客户端的产品配置层**，`/v3/config`
 * 直出里没有：
 *
 * | 模型 | 官方桌面（截图）| 当前 `/v3/config` |
 * |---|---|---|
 * | `glm-5.3` | 订阅优先 | `modelTiers` 里没有它 |
 * | `deepseek-v4.1-flash` | 夜间折扣 | `modelPromotions` 里没有它 |
 *
 * 取证来源：本机官方客户端 v5.11.3 的产品配置快照
 * `~/.workbuddy/cache/acc-product-config-v3-*.json`
 * （`modelTiers[0].modelIds` 含 `glm-5.3`；
 *  `modelPromotions` 的 `ds-discount-daytime-badge-202608` 的 `modelIds` 含
 *  `deepseek-v4.1-flash`）。
 *
 * ## ⚠️⚠️ 五条硬约束（任何一条写错都会比不补更糟）
 *
 * 1. **live 永远优先**：只有当该模型**没有任何生效中的 live 徽标**时才用它。
 *    上游一旦自己下发，本表立刻让位 —— 绝不覆盖真实数据。
 * 2. **只补徽标，不补模型**：本表**不往目录里加模型**。模型列表必须完全由
 *    远端决定（用户 2026-12-07 明确：官方那批旧模型不值得同步）。
 * 3. **必须带来源与复核时间**：`sourceVersion` / `verifiedAt` 是这张表的
 *    「保质期声明」。官方改版后这些值会过期，届时人工复核。
 * 4. **UI 显示不可区分**：宿主徽标契约只有 `{text, tone}`，无法标注
 *    「这条来自本地快照」。⇒ 本表的价值在于**短期对齐**，不是长期真相。
 * 5. **可整体关闭**：`DSH_BUDDY_OFFICIAL_BADGES=0` 时完全不用本表
 *    （给「只要纯远端数据」的用户一个开关）。
 *
 * ## ⚠️ 为什么不做成「读本机快照文件」
 *
 * 官方快照路径含 PID 与 UUID、格式随版本变、且只有装了 WorkBuddy 的机器才有。
 * 依赖它会让插件在别的机器上行为不同，且官方一改格式就静默失效。
 * 静态表 + 复核时间更诚实：失效时是「过期数据」，而不是「随机失效」。
 */

/** 一条补充徽标。 */
export interface OfficialBadgeOverride {
  /** 目标模型 id（必须与远端 id 逐字一致）。 */
  readonly modelId: string
  /** 徽标文案（与官方客户端显示的完全一致）。 */
  readonly label: string
  /**
   * 语义类别：决定 tone。
   *
   * ⚠️ 用类别而不是直接写 tone/color：tone 的映射规则只有一份
   * （`promotionToneByLabel`），这里再写一遍 hex/tone 就是第二份判据。
   */
  readonly kind: 'tier' | 'discount' | 'free'
  /** 取证时的官方客户端版本（改版后需复核）。 */
  readonly sourceVersion: string
  /** 取证日期（ISO，`YYYY-MM-DD`）。 */
  readonly verifiedAt: string
}

/**
 * 表体。
 *
 * ⚠️ **加条目必须同时填 `sourceVersion` 与 `verifiedAt`**：没有取证信息的
 * 条目在评审时无法判断是否已过期。
 * ⚠️ 只收录「官方桌面能看到、而 live 确实没有」的项。live 已有的不要加
 * （加了也不生效，但会误导后来人以为它在起作用）。
 */
export const OFFICIAL_BADGE_OVERRIDES: readonly OfficialBadgeOverride[] = [
  {
    modelId: 'glm-5.3',
    label: '订阅优先',
    kind: 'tier',
    sourceVersion: 'WorkBuddy 5.11.3',
    verifiedAt: '2026-12-05',
  },
  {
    modelId: 'deepseek-v4.1-flash',
    label: '夜间折扣',
    kind: 'discount',
    sourceVersion: 'WorkBuddy 5.11.3',
    verifiedAt: '2026-12-05',
  },
]

/** 覆盖表是否启用（默认启用；`DSH_BUDDY_OFFICIAL_BADGES=0` 关闭）。 */
export function officialBadgesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.DSH_BUDDY_OFFICIAL_BADGES
  if (raw === undefined || raw.trim() === '') return true
  return raw.trim() !== '0'
}

/** 按模型 id 索引（启用时才构建；关闭时返回空表）。 */
export function officialBadgeByModelId(
  env: NodeJS.ProcessEnv = process.env,
): ReadonlyMap<string, OfficialBadgeOverride> {
  const map = new Map<string, OfficialBadgeOverride>()
  if (!officialBadgesEnabled(env)) return map
  for (const entry of OFFICIAL_BADGE_OVERRIDES) map.set(entry.modelId, entry)
  return map
}
