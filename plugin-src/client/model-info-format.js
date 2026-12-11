/**
 * 模型悬停文案的统一格式化（**只有一份实现**）。
 *
 * 两个渲染点共用它，否则「同一个模型在两处悬停显示成 500K / 500000 / 0.5M」
 * 只是时间问题：
 * - Jet Hub 供应商模型弹窗的每一行（`jet-hub.js` 的 `ModelToggle`）；
 * - 对话框模型选择器的每一行（`model-label.js` 的 `ModelLabel`）。
 *
 * ## 取舍
 *
 * - 上下文窗口是**输入上限**，文案写「最大上下文」；
 * - 数字既给紧凑单位（500K / 1M）也给精确值（500,000 tokens）——
 *   紧凑值便于扫读，精确值便于核对（避免 1.05M 这种四舍五入歧义）；
 * - 缺失 / 非法值写「未知」，**绝不写 0**（0 会被读成「没有上下文」）。
 *
 * @module plugin-src/client/model-info-format
 */

/**
 * 上下文窗口的紧凑写法：`500000 → 500K`、`1000000 → 1M`、`1048576 → 1.05M`。
 *
 * @param {unknown} value 令牌数
 * @returns {string | undefined} 非法 / 非正值返回 `undefined`
 */
export function formatContextWindow(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const tokens = Math.trunc(value)
  const scaled = tokens >= 1_000_000 ? tokens / 1_000_000 : tokens / 1_000
  const unit = tokens >= 1_000_000 ? 'M' : 'K'
  // 整百以上不再保留小数（500K 而不是 500.00K）；小值最多两位、去掉尾零。
  const rounded = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 100) / 100
  return `${rounded}${unit}`
}

/** 精确令牌数的千分位写法：`500000 → 500,000`。 */
export function formatTokenCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * 单独一行「最大上下文：…」（供徽标 chip 的悬停追加，保证带徽标的行也有上下文）。
 *
 * @param {unknown} contextWindow 令牌数
 * @returns {string} 缺失/非法 ⇒ 「最大上下文：未知」
 */
export function contextLine(contextWindow) {
  const compact = formatContextWindow(contextWindow)
  const exact = formatTokenCount(contextWindow)
  return compact === undefined
    ? '最大上下文：未知'
    : `最大上下文：${compact}（${exact} tokens）`
}

/**
 * 宿主/上游徽标文案（`badge.text` 可能是单语字符串或分语表）。
 * 取 zh 优先 → en → 第一个字符串值；都没有返回 ''（调用方据此不画）。
 *
 * @param {unknown} badge 形如 `{ text, tone, color }`
 * @returns {string} 修剪后的文案；无可用文案返回 ''
 */
export function badgeTextOf(badge) {
  if (badge === null || typeof badge !== 'object') return ''
  const raw = badge.text
  let text = ''
  if (typeof raw === 'string') text = raw
  else if (raw !== null && typeof raw === 'object') {
    if (typeof raw.zh === 'string' && raw.zh.length > 0) text = raw.zh
    else if (typeof raw.en === 'string' && raw.en.length > 0) text = raw.en
    else {
      for (const v of Object.values(raw)) {
        if (typeof v === 'string' && v.length > 0) { text = v; break }
      }
    }
  }
  return text.trim()
}

/**
 * 一行模型提示文案（名字 + id + 最大上下文 + 可选介绍）。
 *
 * @param {object} input
 * @param {string} [input.name]        展示名（可能含倍率）
 * @param {string} [input.id]          模型 id
 * @param {number} [input.contextWindow] 最大输入令牌数
 * @param {string} [input.description] 上游介绍（可选）
 * @param {boolean} [input.dead]       是否已下架（优先提示不可用）
 * @returns {string} 多行文本
 */
export function modelHoverText({ name, id, contextWindow, description, dead } = {}) {
  const displayName = typeof name === 'string' && name.trim().length > 0 ? name.trim() : undefined
  const modelId = typeof id === 'string' && id.trim().length > 0 ? id.trim() : undefined
  const head = displayName === undefined
    ? (modelId ?? '')
    : (modelId === undefined || modelId === displayName ? displayName : `${displayName}（${modelId}）`)

  const lines = []
  if (head.length > 0) lines.push(dead === true ? `${head}（上游已下架，点击「重新显示」可恢复）` : head)

  lines.push(contextLine(contextWindow))

  if (typeof description === 'string' && description.trim().length > 0) {
    lines.push(description.trim())
  }
  return lines.join('\n')
}