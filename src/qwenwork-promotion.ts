/**
 * ★★★ **QwenWork 国际版的徽标解析**（2026-12-08 用户要求接入）。
 *
 * ## 上游事实（实测取证）
 *
 * `GET https://qwenwork.ai/api/chat-modes`（12 个模型）里，
 * **只有 1 个**带徽标：
 *
 * ```json
 * {
 *   "mode": "minimax-m4",
 *   "names": { "zh": "MiniMax-M4", ... },
 *   "badges": [{ "kind": "promotion", "labels": { "en": "Now Live", "zh": "首发上线" } }],
 *   "frontier": true,
 *   "cost_factor": 0.72
 * }
 * ```
 *
 * ## ⚠️ 与 astudio 的结构差异（三处，都别混用）
 *
 * | 维度 | astudio | qwenworkintl |
 * |---|---|---|
 * | 字段名 | `badge`（单数） | **`badges`（数组）** |
 * | 文案位置 | `badge.text['zh-CN']` | `badges[].labels.zh` |
 * | 分类 | 无 | **`kind`**（`promotion` 等）|
 *
 * ## ⚠️⚠️ 只做「翻译」，不自己定色
 *
 * 颜色统一由 `model-promotions.ts` 的 `TONE_BY_LABEL` 决定（全局表）。
 * 「首发上线」不命中任何一类 ⇒ 落 ⚪ neutral（灰）。
 *
 * ## ⚠️ 哪些字段**刻意不接**（用户 2026-12-08 明确「不需要」）
 *
 * - `frontier: true`（前沿模型标记）—— 不是徽标，是能力字段
 * - `cost_factor` / `show_zero_price_factor` —— 是倍率，已在展示名里体现
 *
 * ⇒ 本模块**只**读 `badges`。
 */

import type { ModelPromotion } from './model-promotions.js'

/** 上游 `badges[]` 单项的宽松形状。 */
export interface QwenworkBadgeInput {
  readonly kind?: unknown
  readonly labels?: unknown
}

/** 从多语言表里取一段文案：优先中文，其次英文。 */
function pickLabel(labels: unknown): { zh?: string; en?: string } {
  if (labels === null || typeof labels !== 'object') return {}
  const record = labels as Record<string, unknown>
  const zh = firstNonEmpty([record.zh, record['zh-CN'], record['zh-Hans'], record['zh-HK'], record['zh-TW']])
  const en = firstNonEmpty([record.en, record['en-US']])
  return {
    ...zh === undefined ? {} : { zh },
    ...en === undefined ? {} : { en },
  }
}

function firstNonEmpty(values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

/**
 * 上游一条模型的 `badges` 数组 → `ModelPromotion` 候选列表。
 *
 * @returns 空数组 ⇒ 该模型没有徽标（无 `badges` / 全部读不出）。
 *
 * ## 三条口径
 *
 * 1. **常驻**（`standingEligible: true`, `timeDeclared: false`）：
 *    上游没给时间窗 ⇒ 长期标记。
 * 2. **不填 `color`**：颜色交给全局 `TONE_BY_LABEL`。
 * 3. **`kind` 只用于排序**：`promotion` 优先于其它（与 buddy 的
 *    `sortPromotions` 同语义），**不**参与颜色判定。
 */
export function qwenworkPromotionCandidates(
  badges: unknown,
  modelId: string,
): ModelPromotion[] {
  if (typeof modelId !== 'string' || modelId.length === 0) return []
  if (!Array.isArray(badges)) return []
  const out: ModelPromotion[] = []
  /** 同一模型可能出现多条（上游数组），逐条翻译。 */
  for (let i = 0; i < badges.length; i += 1) {
    const entry = badges[i]
    if (entry === null || typeof entry !== 'object') continue
    const badge = entry as QwenworkBadgeInput
    const label = pickLabel(badge.labels)
    /** ⚠️ 文案读不出 ⇒ 跳过这一条（不产空徽标）。 */
    if (label.zh === undefined && label.en === undefined) continue
    const kind = typeof badge.kind === 'string' ? badge.kind.trim() : ''
    out.push({
      id: 'qwenwork:' + (kind === '' ? 'badge' : kind) + ':' + modelId + ':' + i,
      source: kind === 'promotion' ? 'promotion' : 'tier',
      modelIds: [modelId],
      badge: {
        label: label.zh ?? label.en as string,
        ...label.en === undefined ? {} : { labelEn: label.en },
      },
      timeDeclared: false,
      standingEligible: true,
      /** `promotion` 优先（与 buddy 的同分规则一致）。 */
      priority: kind === 'promotion' ? 100 : 0,
    })
  }
  return out
}
