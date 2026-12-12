/**
 * 「Token 用量」弹窗的**取值与聚合展示逻辑**（纯函数，可单测）。
 *
 * ## 为什么单独成文件
 *
 * 与 `model-filter.js` / `tokens-per-second.js` 同理：本仓库单测环境里 react
 * 不在依赖内，组件无法渲染；聚合树的折叠/汇总/格式化判据抽成纯函数后才能
 * 用**真实断言**覆盖（组件只负责把算好的形状画出来）。
 *
 * ## 数据源
 *
 * RPC `usage.tokenLedger` → `TokenLedgerSnapshot`（`src/token-ledger.ts`）：
 * `channels[]`（渠道 → provider → 模型三级聚合）+ `totals`（全局小计）+
 * `entries[]`（最近明细，最新在前）。账本是**进程内存**，重启即丢 ——
 * 弹窗副标题必须讲清这一点，不能伪装成历史报表。
 */

/** token 数格式化：千分位；≥ 1M 用 M 单位、≥ 10K 用 K 单位（对齐 badge 口径的紧凑倾向）。 */
export function formatTokenCount(value) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
  if (n >= 1_000_000) return trimZeros(n / 1_000_000) + 'M';
  if (n >= 10_000) return trimZeros(n / 1_000) + 'K';
  return n.toLocaleString('en-US');
}

/** 去掉小数尾随 0（2.50 → 2.5、2.00 → 2）。 */
function trimZeros(n) {
  return String(Math.round(n * 100) / 100);
}

/** 渠道显示名（`direct` = DSH 直连；`gateway` = OpenAI 网关）。 */
export function channelLabel(channel) {
  return channel === 'gateway' ? '网关' : '直连';
}

/**
 * 供应商明细折叠状态（用户 2026-12-12 要求）：纯函数，便于单测。
 *
 * 键粒度 = **日期 + 供应商**（历史树 `<day>:<provider>`；实时卡无日期，
 * 用 `live:<provider>`）。状态住在组件 state，**不随刷新重置**。
 *
 * @param {string[]} ids 当前折叠键列表
 * @param {string} key 要切换的键
 * @returns {string[]} 新列表（不原地改）
 */
export function toggleCollapsedIds(ids, key) {
  const list = Array.isArray(ids) ? ids : [];
  return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
}

/** 该键是否处于折叠态。 */
export function isProviderCollapsed(ids, key) {
  return Array.isArray(ids) && ids.includes(key);
}

/** 渠道排序：直连在前（它是 DSH 用户的主路径），网关在后。 */
export function channelOrder(a, b) {
  return (a === 'direct' ? 0 : 1) - (b === 'direct' ? 0 : 1);
}

/**
 * 一行 token 汇总的紧凑文本，明确给出处理量及输入/输出/缓存拆分。
 *
 * ⚠️ 与 Cline 请求表同款约定：只渲染**有值**的段 —— 缓存/推理为 0 时整段
 * 省略，避免一排恒 0 的装饰性数字稀释真正有用的读数。
 */
export function tokenSummaryText(row) {
  if (!row || typeof row !== 'object') return '—';
  return '总处理 ' + formatTokenCount(totalTokensOf(row));
}

/** 统一客户端 fallback 口径：缓存命中输入计入处理量，缓存写入不重复计入。 */
export function totalTokensOf(row) {
  if (!row || typeof row !== 'object') return 0;
  const total = Number(row.totalTokens);
  if (Number.isFinite(total) && total >= 0) return total;
  const count = (value) => {
    const n = Number(value ?? 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  return count(row.inputTokens) + count(row.cacheReadTokens) + count(row.outputTokens);
}

/**
 * **缓存命中率告警阈值**（用户 2026-12-06 定案，先硬编码）。
 *
 * 低于它 ⇒ 明细行整行变橙（见 `jet-hub-styles.js` 的 `tr[data-cache-low]`）。
 * ⚠️ **汇总卡片不染色**（用户明确要求）：阈值只作用于明细行，
 * 汇总行的 tooltip 仍显示命中率，但没有任何颜色标记。
 */
export const CACHE_HIT_WARN_RATE = 0.9

/**
 * **不做缓存命中率判定的渠道**（用户 2026-12-06 指定）。
 *
 * ## 为什么需要这张表
 *
 * Trae 的上游**会下发** `cache_read_input_tokens: 0`（`src/trae.ts` 的
 * `traeUsageFromTokenUsage` 据此写 `cacheReadTokens: 0`），但 Trae 实际
 * **不做 prompt caching** ⇒ 那个 0 是「这个概念对它不适用」，不是
 * 「这次没命中」。
 *
 * ⇒ 若照常算命中率，Trae 的**每一行都是 0%**、整表全橙 —— 那是噪音，
 * 而且会掩盖真正有缓存却不理想的渠道。
 *
 * ⚠️ 与「上游没上报」（`cacheReadTokens === undefined`）**不同**：
 * 那种情况本来就不染色（tooltip 显示 `—`）。这里是「报了 0，但这个 0
 * 不代表一次未命中」，故 tooltip 仍显示 `0（0.0%）`（数字是真的，别篡改），
 * **只是不给整行上色**。
 *
 * ## 怎么加新渠道
 *
 * 只加**明确不提供 prompt cache** 的渠道。有缓存的渠道必须留在外面
 * —— 否则用户永远看不到它的低命中告警。
 */
export const NO_CACHE_RATE_PROVIDERS = Object.freeze(['trae'])

/** 该行的渠道是否跳过命中率判定（不染色）。 */
function skipsCacheRate(row) {
  const provider = typeof row?.provider === 'string' ? row.provider : ''
  return NO_CACHE_RATE_PROVIDERS.includes(provider)
}

/**
 * 缓存命中率 = 缓存命中输入 ÷ **总 prompt token**。
 *
 * ## 三态（与 `token-ledger.ts` 的 PR #122 落盘口径一一对应）
 *
 * | `cacheReadTokens` | 含义 | 返回值 |
 * |---|---|---|
 * | `undefined` | 上游**没上报**缓存字段 | `undefined` ⇒ tooltip 显示 `（-）`，**不染色** |
 * | `0` | 上游明确报了 0（这次没命中）| `0` ⇒ 显示 `0.0%`，**染色** |
 * | `> 0` | 命中量 | 命中比例 |
 *
 * ## ⚠️ 分母为什么是「输入 + 缓存命中」而不是「总处理量」
 *
 * 本仓的 `inputTokens` 是**未命中缓存的输入**（`totalTokens` 才把三段加起来：
 * `输入 + 缓存命中 + 输出`）。用总处理量当分母会把**输出**也算进 prompt，
 * 命中率被系统性压低。
 *
 * 用真实数据验算（用户 2026-12-06 截图那行）：
 * ```
 * 输入 5,221 + 缓存命中 419,710 + 输出 127 = 425,058（≈ 截图的 425.06K ✅）
 * 命中率 = 419,710 ÷ (5,221 + 419,710) = 98.77% → 98.8%
 * ```
 *
 * ## ⚠️ 未收到 usage 的行**不判**
 *
 * `usageReported !== true`（失败 / 中断 / 上游没发 usage）时该行 token 全是
 * 占位 0，据此算命中率会把每一笔失败都染成「缓存差」，与「没花 token」
 * 混成一谈（`token-ledger.ts` 同纪律：`—` 不等于 0）。
 *
 * @returns `undefined` = 无法判（不染色）; `number` = 0~1 的命中比例
 */
export function cacheHitRateOf(row) {
  if (!row || typeof row !== 'object') return undefined
  if (row.usageReported !== true) return undefined
  if (row.cacheReadTokens === undefined) return undefined
  const cacheRead = Number(row.cacheReadTokens)
  if (!Number.isFinite(cacheRead) || cacheRead < 0) return undefined
  const prompt = cacheRead + Number(row.inputTokens ?? 0)
  if (!Number.isFinite(prompt) || prompt <= 0) return undefined
  return cacheRead / prompt
}

/** 命中率的展示文本：`98.8%` / `0.0%` / `-`（无法判）。 */
export function cacheHitRateText(row) {
  const rate = cacheHitRateOf(row)
  return rate === undefined ? '-' : (rate * 100).toFixed(1) + '%'
}

/**
 * 该行是否「命中率低于阈值」（明细行据此染色；汇总卡片不调它）。
 *
 * ⚠️ `NO_CACHE_RATE_PROVIDERS` 里的渠道**恒返回 false** —— 它们上报的 0
 * 是「这个渠道不提供缓存」，不是一次未命中（见该常量的注释）。
 * 命中率本身仍照常计算（tooltip 要显示真实数字），只是不染色。
 */
export function isCacheHitRateLow(row) {
  if (skipsCacheRate(row)) return false
  const rate = cacheHitRateOf(row)
  return rate !== undefined && rate < CACHE_HIT_WARN_RATE
}

/**
 * 该行是否「**上游没上报**缓存命中量」（tooltip 里显示 `-`）。
 *
 * ## 为什么单独一个判据（用户 2026-12-08 要求）
 *
 * > 「如果命中率为 -，则该行中的 TOKEN 列变色，也就是只有一列变色，
 * >  不需要整行全部列都变色」
 *
 * 「**算得出但很低**」与「**压根没这个数**」是两件事，视觉上要分开：
 *
 * | 情形 | 染色范围 | 理由 |
 * |---|---|---|
 * | 有命中率且 < 90% | **整行** | 这行有明确问题，值得整行标记 |
 * | 命中率 `-`（没上报）| **只有 TOKEN 列** | 不是「差」是「未知」；整行染色会把「未知」误读成「有问题」 |
 *
 * ## 三条排除（缺任一条都会误染）
 *
 * 1. **`usageReported !== true`**（失败行 / 中断行）⇒ 不染：那些行整行已经是
 *    错误红，再叠一层橙只会更乱，且它们的 token 本来就是占位 0。
 * 2. **`error !== undefined`** ⇒ 不染：既用了 usage 帧又最终失败的行同因。
 * 3. **`NO_CACHE_RATE_PROVIDERS`** ⇒ 不染：豁免渠道整体不判缓存
 *    （Trae 报 `0` 而非 `undefined`，本就到不了这里；这条是防将来新增的渠道）。
 *
 * ⚠️ 判据只认 `cacheReadTokens === undefined`，**不**用
 * `cacheHitRateOf(row) === undefined` —— 后者在「输入 0 + 缓存 0」「prompt 为 0」
 * 等边界上也返回 undefined，而那些行**有**缓存字段（属于「报了 0」而不是
 * 「没上报」），染了就是误报。
 */
export function isCacheRateUnknown(row) {
  if (!row || typeof row !== 'object') return false
  if (row.usageReported !== true) return false
  if (row.error !== undefined) return false
  if (skipsCacheRate(row)) return false
  return row.cacheReadTokens === undefined
}

/** 汇总格的悬浮详情：紧凑行保留总量，悬浮窗给出完整输入/输出拆分。 */
export function tokenSummaryTooltip(row) {
  if (!row || typeof row !== 'object') return '暂无 Token 用量';
  const lines = [
    tokenSummaryText(row),
    '↓ 输入 ' + formatTokenCount(row.inputTokens ?? 0),
    '↑ 输出 ' + formatTokenCount(row.outputTokens ?? 0),
  ];
  /**
   * ⚠️ **⚡ 行从「有值才渲染」改为「总是渲染」**（用户 2026-12-06 要求）。
   *
   * 理由：用户要看的正是**命中率**，而「这一行不存在」与「命中率 100%」
   * 在视觉上无法区分 —— 不支持缓存的渠道（`codearts` 等）与「完美命中」
   * 的渠道都会少这一行。改成恒显示后：
   *
   * ```
   * ⚡ 缓存命中 419.71K（98.8%）   ← 有命中
   * ⚡ 缓存命中 0（0.0%）          ← 明确没命中（会染色）
   * ⚡ 缓存命中 —（-）             ← 上游没上报（**不**染色）
   * ```
   *
   * ⚠️ 计数用 `—`（破折号）而不是 `0`：与 `token-ledger.ts` 的
   * 「未知 ≠ 0」同纪律，0 会被读成「查了，确实没命中」。
   */
  lines.push(
    '⚡ 缓存命中 '
    + (row.cacheReadTokens === undefined ? '—' : formatTokenCount(row.cacheReadTokens))
    + '（' + cacheHitRateText(row) + '）',
  );
  if ((row.cacheWriteTokens ?? 0) > 0) lines.push('✎ 缓存写入 ' + formatTokenCount(row.cacheWriteTokens) + '（不重复计入总处理量）');
  if ((row.reasoningTokens ?? 0) > 0) lines.push('🧠 推理 ' + formatTokenCount(row.reasoningTokens) + '（已包含在输出中）');
  lines.push('总处理量 = 输入 + 输出；缓存写入不重复计入');
  return lines.join('\n');
}

/**
 * 明细行的 token 格（**单行紧凑**：整数K · 整数命中率）。
 *
 * 用户 2026-12-12 定案（二次收紧）：列内数字要干净 ——
 * token 只显**整数 K**（`425K`），命中率只显**整数百分比**（`99%`）。
 * 总token 用**全量口径**（输入+缓存命中+输出，与 `totalTokensOf` 同值）。
 * 精确值与完整拆分保留在悬停 tooltip（`tokenSummaryTooltip`，**不改**）。
 *
 * ⚠️ 「没收到 usage」与「用了 0」必须区分：失败行/中断行显示 `—`
 * （0 会被读成「瞬间完成、没花 token」，`cline-request-log` 同约定）。
 */
export function entryTokenText(entry) {
  if (entry?.usageReported !== true) return '—';
  const kilo = Math.round(totalTokensOf(entry) / 1000);
  const rate = cacheHitRateOf(entry);
  const rateText = rate === undefined ? '-' : Math.round(rate * 100) + '%';
  // ⚠️ 用不换行空格（\u00A0）撑间隔：HTML 会折叠连续普通空格，
  //    写两个普通空格在界面上仍是一个空格（用户要「隔开一点」）。
  return kilo + 'K\u00A0\u00A0·\u00A0\u00A0' + rateText;
}

/** 耗时格式化：<1s 显示毫秒，否则一位小数的秒。 */
export function formatDuration(ms) {
  const n = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  if (n === 0) return '—';
  if (n < 1000) return n + 'ms';
  return trimZeros(n / 1000) + 's';
}

/**
 * 首字用时（明细行）：`0.9s` / `850ms`；**缺失（字段省略）= 不可测** → `—`。
 *
 * ⚠️ 0 与「没测到」必须区分：失败/秒回空的请求 ttft 字段**省略**，
 * 显示 `—`（0ms 会被读成「模型秒回」，是误导）。
 */
export function formatTtft(entry) {
  const n = typeof entry?.ttftMs === 'number' && Number.isFinite(entry.ttftMs) && entry.ttftMs > 0
    ? Math.round(entry.ttftMs)
    : 0;
  if (n === 0) return '—';
  return formatDuration(n);
}

/**
 * 输出速率（明细行）：`52.3 tok/s`；字段省略（不可测）→ `—`。
 * 精度由记账层定（1 位小数），这里只做单位拼接。
 */
export function formatTps(entry) {
  const v = entry?.tps;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return '—';
  return v + ' tok/s';
}

/**
 * 速率格的悬浮详情：**当前速率** + **折算速率**（用户 2026-12-12 要求）。
 *
 * - 当前速率 = 记账层 `tps`（官方口径：输出 ÷ **首字之后**的解码用时）；
 * - 折算速率 = **输出 token ÷ 总用时**（`durationMs`，含首字等待），
 *   反映「整笔请求平均每秒产出多少输出 token」，比解码速率更贴近体感。
 *
 * ⚠️ 没收到 usage / 总用时不可测 ⇒ 折算显示 `—`（不编造 0）；
 *    输出为 0 但 usage 已报 ⇒ 折算 0 tok/s（是真的没产出）。
 */
export function tpsTooltip(entry) {
  if (!entry || typeof entry !== 'object') return '暂无速率数据';
  const cur = entry.tps;
  const curText = typeof cur === 'number' && Number.isFinite(cur) && cur > 0 ? cur + ' tok/s' : '—';
  const out = Number(entry.outputTokens ?? 0);
  const dur = Number(entry.durationMs ?? 0);
  const eff = entry.usageReported === true && Number.isFinite(out) && out >= 0 && Number.isFinite(dur) && dur > 0
    ? Math.round((out / (dur / 1000)) * 10) / 10
    : undefined;
  const effText = eff === undefined ? '—' : eff + ' tok/s';
  return '当前速率 ' + curText + '（输出 ÷ 首字后用时）\n'
    + '折算速率 ' + effText + '（输出 ÷ 总用时）';
}

/**
 * 性能格显示均值与稳健分位数；没有完整分布样本时只显示均值。
 *
 * ⚠️ 速率是**算术均值**，对离群样本敏感（用户 2026-10-07 报障「982.5 tok/s」）。
 * 服务端已丢弃 `decodeMs` 过短（分母塌缩）的样本，但混合分布下均值仍可能
 * 偏高/偏低；正式口径说明见 {@link avgPerfTooltip}。
 */
export function avgPerfText(row) {
  const ttft = typeof row?.avgTtftMs === 'number' && row.avgTtftMs > 0 ? formatDuration(row.avgTtftMs) : null;
  const speed = typeof row?.p50Tps === 'number' && row.p50Tps > 0
    ? 'P50 ' + row.p50Tps
    : typeof row?.avgTps === 'number' && row.avgTps > 0 ? '均值 ' + row.avgTps : null;
  if (ttft === null && speed === null) return '—';
  return (ttft === null ? '' : '首字 ' + ttft) + (speed === null ? '' : (ttft === null ? '' : ' · ') + speed + ' tok/s');
}

/**
 * 均值格的**口径说明**（tooltip）。
 *
 * ⚠️ 必须显式说明「均值对离群样本敏感」：用户看到 lobsterai「982.5 tok/s」
 * 时合理怀疑是算错了，而不给口径说明就无从判断。分成两条：
 * 首字用时可测条件较宽；速率额外要求「解码时长 ≥ 100ms」——
 * 否则首块与结束贴在一起时分母塌缩，会算出几十万 tok/s 的假值
 * （已实测：单笔 decode=1ms 的样本能把均值从 184 拉到 634592）。
 */
export function avgPerfTooltip() {
  return '性能统计：首字时间取可测请求的算术平均；输出速率均值对离群样本敏感。'
    + '完整样本的 P50/P90 使用对数直方图估算，桶宽约 9%。'
    + '「首字」= 首个内容 chunk 到达前的耗时；'
    + '「速率」= 全部输出 token ÷（首块之后 → 结束）的时长，'
    + '要求解码时长 ≥ 100ms（过短视为不可测、不计入）。'
    + '算术均值对离群样本敏感；旧版日账本没有分布数据，完成升级后新累计的完整日期才显示 P50/P90。';
}

/** 汇总性能悬浮详情：把均值和 P90 等次要读数收进鼠标提示。 */
export function avgPerfDetailTooltip(row) {
  return avgPerfTooltip() + '\n均值 ' + (row?.avgTps ?? '—') + ' tok/s'
    + ' · P50 ' + (row?.p50Tps ?? '—') + ' tok/s'
    + ' · P90 ' + (row?.p90Tps ?? '—') + ' tok/s';
}

// ───────────────────── 历史视图（第 4 期）─────────────────────

/** 历史窗口选项（与服务端 RPC 约定一致；0 = 全部）。 */
export const HISTORY_RANGES = [
  { key: 'today', label: '今日', days: 1 },
  { key: '7d', label: '近 7 天', days: 7 },
  { key: '30d', label: '近 30 天', days: 30 },
  { key: 'all', label: '全部', days: 0 },
];

/** 窗口 key → sinceDays（0 = 全部历史）。未知 key 回退全部。 */
export function rangeDaysOf(key) {
  const hit = HISTORY_RANGES.find((r) => r.key === key);
  return hit === undefined ? 0 : hit.days;
}

/**
 * ★★★ **供应商行的账号数文案**（2026-12-07 用户要求，方案 A）。
 *
 * 口径（用户确认）＝**当前统计周期内有用量记录的账号数**
 *（= `providerRow.accounts.length`，也正是该行下方展开的账号行数）。
 *
 * ⚠️ 不用「账号池启用总数」：这一行是**用量汇总**，
 *    显示「有几个账号贡献了这些用量」比「池里共有几个号」更贴合语义，
 *    且与下方真正列出的账号行数一致（否则用户会数不对）。
 * ⚠️ 0 个账号不产文案（该 provider 行本身只在有用量时渲染）。
 */
export function providerAccountCountText(row) {
  const accounts = Array.isArray(row?.accounts) ? row.accounts : [];
  const n = accounts.length;
  return n > 0 ? n + ' 个账号' : '';
}

/**
 * ★★★ **供应商行的总请求次数文案**（2026-12-07 用户要求）。
 *
 * ⚠️ 字段是 `row.totals.requests`（服务端聚合，含失败请求）；
 *    与模型行的 `row.requests` **不是同一层**：模型行是单模型计数，
 *    这里是该 provider 下全部账号/模型的合计。
 * ⚠️ 非法值一律归 0（`Number.isFinite` 守卫），不显示 `NaN 次`。
 */
export function providerRequestCountText(row) {
  const raw = Number(row?.totals?.requests);
  const n = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
  return n + ' 次';
}

/** 今日的 UTC+8 日键（与服务端 utc8DayKey 同算法；用于高亮热力图当前日）。 */
export function todayDayKey() {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const pad = (x) => String(x).padStart(2, '0');
  return shifted.getUTCFullYear() + '-' + pad(shifted.getUTCMonth() + 1) + '-' + pad(shifted.getUTCDate());
}

/**
 * GitHub 风格的每日用量格。缺失日期补 0，按 UTC+8 日期顺序排列，
 * level 0–4 按当前窗口的最大日用量分档。
 */
export function historyHeatmapCells(historyDays, days = 30, endDay = todayDayKey()) {
  const count = Math.max(1, Math.min(90, Math.trunc(Number(days) || 30)));
  const [year, month, date] = String(endDay).slice(0, 10).split('-').map(Number);
  const end = new Date(Date.UTC(year, month - 1, date));
  const today = todayDayKey();
  const totalsByDay = new Map((Array.isArray(historyDays) ? historyDays : [])
    .filter((row) => typeof row?.day === 'string')
    .map((row) => [row.day, row]));
  const rows = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const d = new Date(end.getTime() - offset * 86400000);
    const day = d.toISOString().slice(0, 10);
    const row = totalsByDay.get(day);
    rows.push({
      day,
      isToday: day === today,
      requests: row?.totals?.requests ?? 0,
      tokens: totalTokensOf(row?.totals),
      level: 0,
    });
  }
  const maxTokens = rows.reduce((max, row) => Math.max(max, row.tokens), 0);
  for (const row of rows) {
    if (row.tokens > 0 && maxTokens > 0) {
      row.level = Math.min(4, Math.max(1, Math.ceil((row.tokens / maxTokens) * 4)));
    }
  }
  return rows;
}

/** 历史窗口标题（弹窗内小节标题）。 */
export function historyTitle(rangeKey) {
  const hit = HISTORY_RANGES.find((r) => r.key === rangeKey);
  return '历史用量 · ' + (hit === undefined ? '全部' : hit.label);
}

/** 时间格式化（HH:MM:SS）：明细表不需要日期（流水只覆盖最近 500 笔）。 */
export function formatEntryTime(ts) {
  const d = typeof ts === 'number' && Number.isFinite(ts) ? new Date(ts) : null;
  if (d === null || Number.isNaN(d.getTime())) return '—';
  const pad = (x) => String(x).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/**
 * 弹窗副标题：说明账本的存在形态。
 *
 * ⚠️ 第 2 期起**日聚合已落盘**（`token-ledger.json`）——「重启后清空」只对
 * **明细表**成立。副标题必须把两者说清，不能笼统说「重启清空」误导用户
 * 以为历史总量也丢了。
 */
export function ledgerSubtitle() {
  return '本机流水 · 明细重启清空 · 日累计已存盘';
}

/**
 * 账号显示名。
 *
 * 优先级：`nickname`（用户在 Jet Hub 面板自填的备注）→ `accountName`（上游真实
 * 用户名，如 `mylzscy4`）→ **内部 id**。`nameMap` 由调用方从 `account.list` 建好
 * 再传进来 —— 账本（`src/token-ledger.ts`）本身只存 `accountId`，**不碰凭据**，
 * 拿不到 `accountName`。
 *
 * @param accountId 账号池条目 id；空串 = 「未归属」（凭据解析没回报的请求）。
 * @param nameMap 可选的 id → 显示名映射（`Map` 或普通对象都认）。
 *   ⚠️ **必须可选**：不传时**除 `'-'` 这一格之外**与加参数前**逐字节相同**
 *   （既有 32 条测试里的 `accountLabel('qoder-bb211a53') === 'qoder-bb211a53'`
 *   就是这条契约的守卫）。
 *   ⚠️⚠️ **`'-'` 是唯一的例外，而且是本 PR 的修复目标**：加参数前它原样返回
 *   `'-'`（界面上凭空出现一行叫 `-` 的账号），现在返回 `（未知帐号）`。
 *   2026-11-13 PR #69 正向审计 P2 实测：把 JSDoc 写成「**逐字节**相同」是假话，
 *   而被点名当守卫的那 32 条用例**恰恰全部绕开 `'-'`** ⇒ 别再把这句话写回去。
 * @returns 显示名；**任何一步取不到都回落 id**，绝不返回空串。
 *
 * ⚠️ **查不到时必须回落 id**（不是空、也不是「已删除」）：账本是**日聚合**，
 * 账号删掉以后它过去的用量还留在账本里，用户要看得到「有个账号用了多少」。
 * 而「这次没读到名字」与「账号真被删了」在客户端**无法区分**，所以不能加任何
 * 类似「（已删除）」的后缀 —— 那会把「凭据坏了一次」误标成「账号没了」。
 *
 * ⚠️ **`nameMap` 里是空串也不能用**：`account.list` 的 `nickname` / `accountName`
 * 偶尔会是空串（老凭据没有 `account_name`），直接采纳会渲染出一个**空白账号行**，
 * 比显示裸 id 更让人困惑。
 */
export function accountLabel(accountId, nameMap) {
  if (typeof accountId !== 'string' || accountId.length === 0) return '未归属';
  /**
   * ⚠️⚠️ **`'-'` 是服务端的「空账号」哨兵，不是真账号 id**（用户 2026-11-11 报障：
   * 界面上出现了一行账号叫 `-`）。
   *
   * 来源（`src/token-ledger.ts` 两处，内存聚合与落盘日聚合各一份）：
   *
   * ```ts
   * const accountKey = entry.accountId !== undefined && entry.accountId.length > 0
   *   ? entry.accountId : '-'        // ← Map 键不能缺失，故用 '-' 占位
   * ```
   *
   * 然后 `TokenLedgerAccountRow.accountId` 就原样带着这个 `'-'` 传给客户端。
   * ⚠️ 而**明细**（`TokenLedgerEntry.accountId`）在同样情形下是**空串** ——
   * 两条数据路径的空值形态不同，`accountLabel` 必须**同时认这两种**。
   */
  /**
   * ⚠️ 文案是**「（未知帐号）」带全角括号**（用户 2026-11-11 最终定稿）。
   *
   * 沿革：`-`（裸哨兵）→ `未归属` → `（无账号）` → **`（未知帐号）`**。
   *
   * 为什么最终选「未知帐号」而不是「无账号」：
   * - 「无账号」读起来像「这个 provider 一个账号都没有」，但它实际讲的是
   *   **这一笔请求的账号没记录到**（凭据解析没回报），provider 底下往往还有别的号；
   * - 「未知帐号」与既有术语一致：账本注释里对空 accountId 的措辞就是
   *   「未知账号与『没有账号体系』不能混成一个假 id」。
   *
   * 括号的意义：它是**占位符**而不是真实账号名。不加括号时用户会以为
   * 「未知帐号」是某个账号的昵称（真实报障：那行看起来像个正常账号）。
   * ⚠️ 用**全角括号**（`（）`）而不是半角：界面其余占位文案都用全角。
   */
  if (accountId === '-') return '（未知帐号）';
  const mapped = nameMap instanceof Map ? nameMap.get(accountId) : nameMap?.[accountId];
  // ⚠️⚠️ 判据必须是 **`trim()` 之后非空**，不能只判 `length > 0`
  //    （2026-11-13 PR #69 对抗审计 P2 / B-1 实测）：`'   '` 的 `length` 是 3，
  //    只判长度会把它原样采纳 ⇒ 界面上出现一行**纯空白**的账号名，
  //    比显示裸 id 更让人困惑（而本函数上方的注释恰恰写着「空串也不能用」——
  //    注释对、实现只挡了空串这一种形态）。
  //    `account.list` 的 `nickname` 允许用户手填，一个空格也是合法输入。
  if (typeof mapped === 'string' && mapped.trim().length > 0) return mapped;
  return accountId;
}

/**
 * 从 `account.list` 的返回里建「账号 id → 显示名」映射。
 *
 * 名字优先级与 {@link accountLabel} 一致：`nickname` → `accountName`。
 * 两者都取不到的账号**不进映射**（不是塞空串）—— 这样 `accountLabel` 会回落 id，
 * 而不是渲染空白。
 *
 * ⚠️ **纯函数、不读凭据**：`accountName` 是宿主 `account.list` 现从各账号自己的
 * credential ref 里读出来的派生值（见 `ProviderAccountStatus.accountName` 的注释），
 * 客户端只消费、不重算 —— 两端各写一份必然漂移。
 * ⚠️ 参数形态宽容（`undefined` / 非数组 / 元素非对象都跳过）：这个函数的失败会让
 * 整个 Token 面板报销，而它只是「锦上添花的名字」。
 */
export function buildAccountNameMap(accounts) {
  const map = new Map();
  if (!Array.isArray(accounts)) return map;
  for (const account of accounts) {
    if (account === null || typeof account !== 'object') continue;
    if (typeof account.id !== 'string' || account.id.length === 0) continue;
    const nickname = typeof account.nickname === 'string' ? account.nickname : '';
    const accountName = typeof account.accountName === 'string' ? account.accountName : '';
    // ⚠️ 与 `accountLabel` 同一条判据：**`trim()` 之后**非空才算有名字
    //    （纯空格昵称必须让位给 `accountName`，否则一个手滑的空格会把上游真实用户名盖掉）。
    const label = nickname.trim().length > 0
      ? nickname
      : (accountName.trim().length > 0 ? accountName : '');
    if (label.trim().length > 0) map.set(account.id, label);
  }
  return map;
}

/**
 * 「最近请求」表里模型格的显示文本：`provider/model`。
 *
 * ⚠️ 用户 2026-11-11 要求「模型显示应该是 provider/模型名的格式，跟上游原来的一样」。
 * 上游明细表原本只显示**裸模型 id**（`entry.model`），不是我们改坏的 ——
 * 本函数是**新增**的展示口径。`TokenLedgerEntry.provider` 一直都在，故服务端零改动。
 *
 * ⚠️ 缺 provider 时**只回模型名**，不拼出 `undefined/model` 或 `/model` 这种脏串：
 * 账本里的 `provider` 恒有值，但这条判据要挡住「字段被截断 / 旧数据」的形态。
 *
 * ⚠️ 本函数住在这里（而不是 `jet-hub.js`）是因为它是**纯取值口径**，放本文件能被
 * 单测**直接**导入、不必先拉起 react 替身（本仓的 react 替身有 6 个 hook 要挨个打桩，
 * 且每个 spec 各写一份 —— 见 `tests/unit/ledger-entry-search.spec.ts` 顶部）。
 *
 * ⚠️⚠️ 但**不要**把理由写成「`jet-hub.js` 依赖 react、单测环境导入不了」——
 * 那是假话，2026-11-13 PR #69 正向审计 P2 用两条实证打穿：
 *   ① 本 PR 自己的 `tests/unit/token-ledger-account-wiring.spec.ts:252` 就
 *      `const mod = await import('../../plugin-src/client/jet-hub.js')`；
 *   ② `tests/unit/jet-hub-tdz.spec.ts` 的 `:85` / `:88` / `:99` / `:129` 更是四次
 *      导入并真渲染 `JetHubPage`（该文件的全部意义就是证明它能被导入）。
 * 而且 `AGENTS.md` 的 client-ui 节**已记录**这句被证伪过 —— 属**复发**，别再写回去。
 */
export function ledgerEntryModelText(entry) {
  const model = typeof entry?.model === 'string' ? entry.model : '';
  const provider = typeof entry?.provider === 'string' ? entry.provider : '';
  if (model.length === 0) return '';
  if (provider.length === 0) return model;
  return provider + '/' + model;
}

/**
 * 汇总卡片头：渠道名 + 请求计数。
 *
 * 0 请求的渠道不显示卡片（空状态由调用方整体处理，见 `hasAnyData`）。
 */
export function channelCardTitle(channelRow) {
  const requests = channelRow?.totals?.requests ?? 0;
  return channelLabel(channelRow?.channel) + ' · ' + requests + ' 次请求';
}

/** 全账本是否没有任何数据（空状态判据：一条明细都没有）。 */
export function hasAnyData(snapshot) {
  return (snapshot?.entries?.length ?? 0) > 0;
}

/**
 * 按当前选择的渠道过滤聚合树。
 *
 * `selected` 为 `null`（= 「全部」）时原样返回；否则只留匹配的渠道。
 * ⚠️ 过滤在**渠道级**进行（provider/模型树保持完整），弹窗的第二层浏览
 * 就是聚合树本身，不需要更细的筛选器。
 */
export function filterChannelsBySelection(channels, selected) {
  if (selected === null) return channels ?? [];
  return (channels ?? []).filter((c) => c?.channel === selected);
}

/**
 * **失败详情**的分段构造（2026-12-08，用户需求）。
 *
 * ## 为什么单独抽成纯函数
 *
 * 详情弹窗是本仓第一处「要展示任意长、任意结构文本」的地方，
 * 判据（哪些行该出现 / 缺字段怎么降级 / 长文本怎么截）一旦写在组件里，
 * 就再也测不动（本仓单测环境没有 react）。这里全部返回**数据结构**，
 * 组件只负责把结构画出来。
 *
 * ## ⚠️ 缺字段的降级原则
 *
 * 每一行**各判各的**：缺哪个就**不渲染那一行**，绝不写「未知」/「-」
 * 占位。理由与 token 的 `—` 同纪律 —— 占位符会让用户以为「查了，是空」，
 * 而真相是「这个渠道/这条老数据没有该项」。
 *
 * @param entry 账本明细行
 * @returns 段落数组；每段 { title, rows }，row 为 { label, value, mono?, wrap?, pre? }
 */
export function failureDetailSections(entry) {
  if (!entry || typeof entry !== 'object') return []
  /** 没有 error 字段 = 成功行，没有详情可看。 */
  if (typeof entry.error !== 'string' || entry.error.length === 0) return []

  const sections = []

  /** ① 结论：一句话原因（最能回答「为什么失败」）。 */
  sections.push({
    title: '失败原因',
    rows: [{ label: '原因', value: entry.error, wrap: true }],
  })

  /** ② 结构化事实：各判各的，缺的不出现。 */
  const facts = []
  if (typeof entry.errorCode === 'string' && entry.errorCode.length > 0) {
    facts.push({ label: '错误码', value: entry.errorCode, mono: true })
  }
  if (typeof entry.httpStatus === 'number' && Number.isFinite(entry.httpStatus)) {
    facts.push({ label: 'HTTP 状态', value: String(entry.httpStatus), mono: true })
  }
  if (typeof entry.requestId === 'string' && entry.requestId.length > 0) {
    facts.push({ label: '上游请求号', value: entry.requestId, mono: true, wrap: true })
  }
  if (typeof entry.retryAfterMs === 'number' && Number.isFinite(entry.retryAfterMs)
    && entry.retryAfterMs >= 0) {
    facts.push({ label: '上游要求等待', value: formatRetryAfter(entry.retryAfterMs) })
  }
  if (facts.length > 0) sections.push({ title: '上游信息', rows: facts })

  /** ③ cause 链：fetch failed 的真因只在这里。 */
  if (typeof entry.errorCause === 'string' && entry.errorCause.length > 0) {
    sections.push({
      title: '底层原因（cause 链）',
      rows: [{ label: '链路', value: entry.errorCause, wrap: true }],
    })
  }

  /** ④ 请求上下文：定位「哪家、哪个号、多久」。 */
  const context = []
  if (typeof entry.provider === 'string' && entry.provider.length > 0) {
    context.push({ label: '供应商', value: entry.provider, mono: true })
  }
  if (typeof entry.model === 'string' && entry.model.length > 0) {
    context.push({ label: '模型', value: entry.model, mono: true, wrap: true })
  }
  context.push({
    label: '账号',
    value: typeof entry.accountId === 'string' && entry.accountId.length > 0
      ? entry.accountId
      : '未归属',
    mono: true,
    wrap: true,
  })
  if (typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs)) {
    context.push({ label: '耗时', value: formatDuration(entry.durationMs) })
  }
  if (typeof entry.ts === 'number' && Number.isFinite(entry.ts) && entry.ts > 0) {
    context.push({ label: '发起时刻', value: formatEntryTime(entry.ts) })
  }
  sections.push({ title: '请求上下文', rows: context })

  /** ⑤ 上游原始响应体（可能没有 —— 多数适配器不读 body）。 */
  if (typeof entry.upstreamBody === 'string' && entry.upstreamBody.length > 0) {
    sections.push({
      title: entry.upstreamBodyTruncated === true
        ? '上游原始返回（已截断）'
        : '上游原始返回',
      rows: [{ label: '', value: entry.upstreamBody, pre: true }],
    })
  }

  return sections
}

/** 重试等待的人类可读形式：45 秒 / 2 分 30 秒。 */
function formatRetryAfter(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return seconds + ' 秒'
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest === 0 ? minutes + ' 分钟' : minutes + ' 分 ' + rest + ' 秒'
}

/**
 * 详情全文（供「复制」按钮用）：把分段结构摊平成可粘贴的纯文本。
 *
 * ⚠️ 复制内容要**自包含** —— 用户通常是把这段贴给上游或贴给维护者，
 * 少了渠道/时间就无从对照。
 */
export function failureDetailText(entry) {
  const sections = failureDetailSections(entry)
  if (sections.length === 0) return ''
  const out = []
  for (const section of sections) {
    out.push('## ' + section.title)
    for (const row of section.rows) {
      const label = typeof row.label === 'string' ? row.label.trim() : ''
      out.push(label.length > 0 ? label + ': ' + row.value : row.value)
    }
    out.push('')
  }
  return out.join(String.fromCharCode(10)).trim()
}
