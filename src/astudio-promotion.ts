/**
 * ★★★ **AStudio（讯飞星火）的徽标解析**（2026-12-08 用户要求接入）。
 *
 * ## 上游事实（实测取证）
 *
 * `GET https://astronstudio-api-volces-prod.xf-yun.com/api/v1/model-manager/models`
 * （6 个模型，凭据用 `model_bearer_token`）实测返回：
 *
 * | 模型 slug | display_name | `badge` |
 * |---|---|---|
 * | `spark-x2.6` | Spark-X2.6 | `{"text":{"en":"Exclusive","zh-CN":"官方推荐"}}` |
 * | `spark-x2.6-4b` | Spark-X2.6-Lite | `{"text":{"en":"Free","zh-CN":"限免"}}` |
 * | 其余 4 个 | — | `null` |
 *
 * ## ⚠️ 好处：结构**恰好就是宿主契约的形状**
 *
 * 上游给的是 `{ text: { en, 'zh-CN' } }`，与宿主 `LlmModelBadge.text`
 * （双语表）同形 ⇒ 几乎零转换成本。
 *
 * ## ⚠️⚠️ 只做「翻译」，不自己定色
 *
 * 本模块**不产出 tone / color**：颜色统一由 `model-promotions.ts` 的
 * `TONE_BY_LABEL` 按文案语义决定（用户 2026-12-08 定案的全表配色）。
 *
 * | 文案 | 落到哪一类 | tone |
 * |---|---|---|
 * | 限免 / Free | 免费类 | 🟢 success |
 * | 官方推荐 / Exclusive | **无法分类** | ⚪ neutral（用户指定：用灰）|
 *
 * ⚠️ **不要给它编一个 color**：编了就绕开全局表，两处配色会再次分叉
 *    （本仓在 buddy 的 chip 上已经犯过两次）。
 */

import type { ModelPromotion } from './model-promotions.js'

/**
 * 上游 `badge` 字段的形状（宽松解析：任一侧缺失都能用）。
 *
 * ⚠️ 用 `unknown` 而不是精确类型：上游可能加字段或改形状，
 *    解析函数必须能容忍而不抛（丢一枚徽标远好过整轮目录报错）。
 */
export interface AstudioBadgeInput {
  readonly text?: unknown
}

/** 从双语表里取一段文案：优先中文，其次英文。 */
function pickLabel(text: unknown): { zh?: string; en?: string } {
  if (text === null || typeof text !== 'object') return {}
  const record = text as Record<string, unknown>
  const zh = firstNonEmpty([record['zh-CN'], record.zh, record['zh-Hans']])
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
 * 上游一条模型的 `badge` → `ModelPromotion` 候选。
 *
 * @returns `undefined` ⇒ 该模型没有徽标（上游给 `null` / 缺字段 / 文案读不出）。
 *
 * ## 三条口径
 *
 * 1. **常驻**（`standingEligible: true`, `timeDeclared: false`）：
 *    上游没给任何时间窗 ⇒ 这是一枚「长期标记」，不是限时活动。
 * 2. **不填 `color`**：颜色交给全局 `TONE_BY_LABEL`（见模块头）。
 * 3. **文案读不出就整条丢弃**：不给空徽标（宿主会画一个空胶囊）。
 */
export function astudioPromotionCandidate(
  /**
   * ⚠️ 用 `unknown` 收：上游把 `badge` 直接挂在 `raw` 上，类型到这里是 `unknown`。
   *    函数内部先做 `asRecord` 式的窄化，不做「调用方保证类型」的假设 ——
   *    否则上游形状一变就是编译期通过、运行期 `TypeError`。
   */
  badge: unknown,
  modelId: string,
): ModelPromotion | undefined {
  if (typeof modelId !== 'string' || modelId.length === 0) return undefined
  if (badge === null || typeof badge !== 'object' || Array.isArray(badge)) return undefined
  const record = badge as Record<string, unknown>
  const label = pickLabel(record.text)
  /** ⚠️ 中英都没有 ⇒ 读不出，丢弃（不要产出空文案徽标）。 */
  if (label.zh === undefined && label.en === undefined) return undefined
  return {
    id: 'astudio:badge:' + modelId,
    source: 'promotion',
    modelIds: [modelId],
    badge: {
      /** `label` 是**必填**：中英都缺时已在上面早退。 */
      label: label.zh ?? label.en as string,
      ...label.en === undefined ? {} : { labelEn: label.en },
    },
    timeDeclared: false,
    standingEligible: true,
    priority: 0,
  }
}
