/**
 * Raccoon Work LLM 适配器。
 *
 * ## 为什么复用 `openai-compat.ts`
 *
 * 实测 `POST /api/web/llm/v2/chat/completions` 是**标准 OpenAI 兼容 + 标准 SSE**
 * （`chat.completion.chunk` + `data: [DONE]`，无加密、无信封、无格式转换），
 * 与 Qoder / Loomy 同形，正是 `openai-compat.ts` 的适用场景。
 *
 * ⚠️ **不改 `openai-compat.ts` 的内部逻辑** —— 它当前服务 qoder 与 loomy；
 * raccoon 是第三个消费者。若实测发现字段形态不符，应在**本文件**内做局部适配，
 * 而不是改共享层（那会影响另外两个 provider 的既有行为）。
 *
 * ## 两个必须真的做到的点
 *
 * 1. **`tools` 必须下发到请求体顶层** —— Qoder 与 TRAE 都因漏发而让模型
 *    在正文里臆造 XML 工具调用、harness 认不出 → 任务终止。
 * 2. **`listAllModels()` 必须实现** —— 设置页要显示被关闭的模型及其倍率；
 *    缺了它会退化为裸 id（AGENTS.md 记录的真实缺陷）。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import { LlmAdapter, LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { AccountPool } from './account-pool.js'
import { createModelCatalog, isCatalogFresh, isCatalogFreshFor, type CatalogEntry, type ModelCatalog } from './model-catalog.js'
import { ensureRaccoonSessionConfirmed } from './raccoon-iam-confirm.js'
import { RemoteCatalogGate } from './remote-catalog-gate.js'
import { broadcastCatalogChanged } from './catalog-broadcast.js'
import { looksLikeUpstreamProviderError } from './upstream-error.js'
import { randomUUID } from 'node:crypto'
import { isRaccoonExpired, type RaccoonCredential } from './raccoon.js'
import {
  RACCOON,
  RACCOON_CHAT_IDENTITY,
  RACCOON_DEFAULT_EFFORT,
  RACCOON_EFFORT_NAMES,
  RACCOON_EFFORT_OFF,
  RACCOON_EFFORT_ON,
  RACCOON_REASONING_EFFORTS,
  raccoonOsVersion,
  type RaccoonFallbackModel,
  type RaccoonProduct,
} from './raccoon-product.js'
/**
 * ⚠️ **对话端点用全局 `fetch`**（2026-12-09 用户决定，与其余 provider 一致）。
 *
 * 曾有自写 raw TLS 的版本（能复刻官方 26 头的顺序/大小写/中文头值），
 * 但因**自维护 HTTP 层不稳**（出过「正文随响应头到达读不出」的真缺陷）已移除。
 * 现在明确接受的偏差：
 *  - `fetch` 会多发 `accept-language: *` / `sec-fetch-mode: cors`
 *    （undici 的 fetch 层按 Fetch 规范强制添加，源码级关不掉）；
 *  - 头名大小写与顺序不保证。
 * 证据与决策记录见 `docs/agent-notes/providers-raccoon-wire-alignment.md`。
 */
import { projectRequestImage, type ImageRequestTarget } from './image-budget.js'
import { planSessionTitleThinking } from './session-title.js'
import { nextPromotionEdgeMs, promotionBadgeFor, raccoonPromotionCandidate } from './model-promotions.js'
import type { PromotionCandidateRow } from './promotion-tooltip.js'
import {
  registerAdapterIdempotent,
} from './llm-register-compat.js'
import {
  collectImages,
  consumeOpenAiSse,
  errorDetail,
  httpErrorCode,
  isTransportError,
  serializeMessages,
} from './openai-compat.js'
import { wrapFetchForErrorBody } from './error-body-capture.js'

/** 本适配器注册的 provider 路由名（等价于 `RACCOON.id`）。 */
export const PROVIDER = 'raccoon'

/**
 * 把 DSH 的档位 id 映射成请求体的 `extra_body.thinking` 字段。
 *
 * ## 为什么是这个形态（实测确证，别改）
 *
 * 唯一**有效**的思考控制通道是 **`extra_body.thinking`**（Anthropic 风格对象），
 * 服务端报错原文确认其枚举：``expected one of `adaptive`, `enabled`, `disabled` ``。
 *
 * 实测（判据为服务端上报的 `reasoning_tokens`）：
 *
 * | 请求 | 结果 |
 * |---|---|
 * | `extra_body.thinking={type:'disabled'}` | **6/6、8/8 全为 0** → 真关闭 |
 * | `extra_body.thinking={type:'enabled'}` | 均值 218 ≈ 基线 222 → 与默认等价 |
 *
 * ⚠️ **`reasoning_effort` 虽然被服务端接受（8 个枚举值），但实测无效果** ——
 * 8 轮配对实验里 `max - minimal` 正差 4 次 / 负差 4 次（纯随机），
 * 且 `none` 不关闭思考（均值 301 vs `disabled` 的 0）。
 * 故**不用它**表达档位，详见 `raccoon-product.ts` 的常量注释。
 *
 * ⚠️ **无效的写法**（都实测过）：`extra_body.enable_thinking`、
 * 双层 `extra_body.extra_body.*`、把 `thinking` 放**顶层**（不在 `extra_body` 内）、
 * `thinking.budget_tokens`（仅被格式校验）。
 *
 * ## 语义
 *
 * - 档位为 `off` → `{ thinking: { type: 'disabled' } }`（真的不产生思考内容）
 * - 其余（含 `on`）→ `{ thinking: { type: 'enabled' } }`
 *
 * ⚠️ **不传档位时返回 `undefined`**（不发该字段），保持服务端默认行为 ——
 * 实测默认就是开启，故与 `on` 等价，但**少发一个字段**更稳。
 *
 * @returns 要写进 `extra_body` 的对象；`undefined` 表示不发该字段。
 */
export function raccoonThinkingExtraBody(
  effort: string | undefined,
): { thinking: { type: 'enabled' | 'disabled' } } | undefined {
  if (effort === undefined || effort.length === 0) return undefined
  // 只有明确的「关闭」才关；未知档位一律按开启处理（宁可多思考，不可静默关掉
  // —— 用户看不到思考内容会以为模型坏了）。
  const type = effort === RACCOON_EFFORT_OFF ? 'disabled' : 'enabled'
  return { thinking: { type } }
}

/**
 * 从「已声明的档位」里挑出**默认档**（Issue IKLIDV 的方向取反修复）。
 *
 * ## 为什么单独抽成入参化的纯函数
 *
 * 原实现的兜底分支是 `RACCOON_REASONING_EFFORTS[0] ?? RACCOON_EFFORT_ON`
 * —— 把「数组第一项」当成了「默认档」。那个等价关系**只在旧顺序下偶然成立**
 *（`['on','off']` 的首项恰是 `on`）。顺序按强度序规整成 `['off','on']` 后，
 * 该分支会静默回退成 **`off`（关闭思考）**：与「实测服务端默认即开启」相反，
 * 且是无人察觉的行为变更。
 *
 * ⚠️ **该分支在生产里不可达**（`RACCOON_DEFAULT_EFFORT` 恒在列表内）
 * ⇒ 任何「喂真实常量」的断言都**恒真**，抓不到它。
 * 故这里把 `declared` / `preferred` 都做成**入参**，让用例能构造
 * 「首选档不在列表里」这一格，从而真正锁住兜底方向。
 *
 * ⚠️ 兜底值是**语义上正确的「开启」**，与顺序彻底解耦：
 * 有序数组的下标表达位置，不表达语义。
 *
 * ⚠️⚠️ **取舍（已实测，审计登记）**：兜底值 `RACCOON_EFFORT_ON` 可能**不在
 * `declared` 里**（若将来有人把该常量删掉）。那一刻新旧两种写法的失败形态不同：
 * - 旧式 `declared[0]`：返回值**恒在列表内**，但会静默给出 `off`（**错档**）；
 * - 本式：返回列表外的 `on` ⇒ `dsh-llm` 的 `normalizeModelInfo` 抛
 *   **`INVALID_MODEL_REASONING`**（**响亮报错**，实测确认）。
 *
 * 本函数**刻意选后者**：这是「静默给错档」与「响亮的配置错误」之间的取舍，
 * 而后者更容易被发现。⚠️ 又因该分支**生产不可达**（`RACCOON_DEFAULT_EFFORT`
 * 恒在列表内），这个取舍当前无任何现实影响 —— 记在这里是为了避免下一个人
 * 看到「返回值可能不在列表内」时误以为是漏了防御而改回去。
 *
 * @param declared - 该模型声明的档位 id。
 * @param preferred - 期望的默认档。
 * @returns `preferred`（若它确实被声明），否则为 `RACCOON_EFFORT_ON`（**可能不在
 *   `declared` 内** —— 见上方取舍）。
 */
export function raccoonDefaultEffort(
  declared: readonly string[],
  preferred: string,
): string {
  if (declared.includes(preferred)) return preferred
  /**
   * 兜底取**已声明里最强的一档**（数组末项 = 强度最大）。
   * ⚠️ 不写死字面量：上限目录一旦变了，字面量可能落在声明之外 ⇒ DSH 发请求时
   *    会拿一个模型不认识的档位上去。
   */
  return declared.length > 0 ? declared[declared.length - 1]! : RACCOON_EFFORT_OFF
}

/**
 * 该模型在 UI 上可选的思考档位。
 *
 * ⚠️ **所有模型都返回同样两档** —— 实测 `extra_body.thinking` 是 **provider 级
 * 方言**，与模型无关。故不做 per-model 分派（那会是凭空猜测）。
 *
 * ⚠️ `defaultEffort` 必须落在 `efforts` 内 —— DSH 会直接拿它发请求，
 * 给一个不存在的档位会抛 `UNSUPPORTED_REASONING_EFFORT`。
 */
export function raccoonReasoningInfo(thinking?: RaccoonThinkingCap): {
  efforts: Array<{ id: ReturnType<typeof ReasoningEffortId>; name: string }>
  defaultEffort: ReturnType<typeof ReasoningEffortId>
} {
  /**
   * ★★★ **按模型声明档位**（2026-12-09 抓包实测）。
   *
   * 上游 `params.raccoon_thinking` 给每个模型一份能力表，**档位集合因模型而异**
   *（实测 10 个模型：5 档 4 个 / 4 档 1 个 / 3 档 5 个），且 `can_disable` 决定
   * 能不能出现「关闭」。
   *
   * ⚠️ 上一版写成「所有模型恒两档（开/关）」，理由是当时以为 `extra_body.thinking`
   *    是 provider 级方言 —— **那个前提是错的**：真字段是顶层
   *    `raccoon_thinking_level`（取值 `off`/`level_1..5`），且逐模型不同。
   *
   * ⚠️ 目录缺席时（冷启动）走 {@link RACCOON_REASONING_EFFORTS} 兜底，
   *    **不声称能关**（不知道 `can_disable` 时发 `off` 会被上游语义拒绝/忽略）。
   */
  const declared: Array<{ id: string; name: string }> = []
  if (thinking !== undefined && thinking.supported) {
    if (thinking.canDisable) declared.push({ id: RACCOON_EFFORT_OFF, name: RACCOON_EFFORT_NAMES[RACCOON_EFFORT_OFF] ?? '关闭' })
    for (const level of thinking.levels) {
      declared.push({ id: level.value, name: level.label })
    }
  }
  for (const id of RACCOON_REASONING_EFFORTS) {
    if (thinking !== undefined && thinking.supported) break
    declared.push({ id, name: RACCOON_EFFORT_NAMES[id] ?? id })
  }
  if (declared.length === 0) {
    declared.push({ id: RACCOON_DEFAULT_EFFORT, name: RACCOON_EFFORT_NAMES[RACCOON_DEFAULT_EFFORT] ?? RACCOON_DEFAULT_EFFORT })
  }
  const ids = declared.map((item) => item.id)
  const preferred = thinking !== undefined && thinking.supported
    ? thinking.defaultLevel
    : RACCOON_DEFAULT_EFFORT
  return {
    efforts: declared.map((item) => ({ id: ReasoningEffortId(item.id), name: item.name })),
    defaultEffort: ReasoningEffortId(raccoonDefaultEffort(ids, preferred)),
  }
}

/**
 * ★★★ DSH 的档位 id → 官方 wire 字段 `raccoon_thinking_level` 的值。
 *
 * 官方取值域只有 `off` / `level_1`..`level_5`（见 {@link RACCOON_THINKING_LEVEL_IDS}）。
 *
 * ⚠️ 两条降级规则（照官方 `deriveRaccoonThinking`）：
 *  1. 想发 `off` 但该模型 `can_disable === false` ⇒ **降级成 `level_1`**
 *    （官方原话：minimum strength）；不能直接发 `off`。
 *  2. 认不出的 id ⇒ 返回 `undefined` = **不发该字段**（宁可用服务端默认，
 *    也不发一个非法值 —— 实测非法值会 **400 `param raccoon_thinking_level invalid`**）。
 */
export function raccoonWireThinkingLevel(
  effort: string | undefined,
  thinking?: RaccoonThinkingCap,
): string | undefined {
  if (effort === undefined || effort.length === 0) return undefined
  if (effort === RACCOON_EFFORT_OFF) {
    if (thinking === undefined) return RACCOON_EFFORT_OFF
    return thinking.canDisable ? RACCOON_EFFORT_OFF : 'level_1'
  }
  return RACCOON_THINKING_LEVEL_IDS.includes(effort) ? effort : undefined
}

/**
 * ★ **`X-RACCOON-Title` 的取值**：本轮**用户真输入**的提问，按**显示宽度**截断。
 *
 * ## ⚠️ 刻意偏离官方语义（用户 2026-12-09 确认接受）
 *
 * 官方那个头装的是**会话标题**：同一会话内**稳定**，首轮≈首条用户消息原文
 *（实测 `你好`），之后换成它自己生成的标题（实测 `模型介绍与功能咨询`）。
 * 本函数取的是**本轮**提问 ⇒ **每轮都会变**。
 *
 * ## 判据：`source.kind === 'user'`（不是猜 `role`，也不是猜内容前缀）
 *
 * DSH 的每条消息都带 `MessageBase.source`（类型见 `dsh-llm` 的 `MessageSourceMap`，
 * 共 26 种 kind），而且它**真的会传到适配器**——宿主自己在
 * `forAdapter()` 里就读 `message.source.replayState`。
 *
 * 只有两种 kind 代表**人类真的敲进去的输入**（两者 `kind` 同为 `'user'`）：
 *  - `user`      —— 普通用户消息；
 *  - `user-rpc`  —— GUI 经 RPC 送进来的用户消息（`{ kind: 'user', rpcId }`）。
 *
 * ⚠️ 下面这些**同样是 `role: 'user'`**，但都**不是**用户提问 ⇒ 必须排除：
 * `runtime-context`（运行上下文）、`user-approval`（批准工具调用）、
 * `user-question-reply`（回答 agent 的提问）、`retry`（用户点重试）、
 * `action-cards`、`model-selection`、`tool-registry`、`plan-mode`、`goal`、
 * `schedule`、`webhook`、`session-reference`、`skill-invocation`、`ptc-mode`、
 * `cordis-host-runner`、`compact-checkpoint`、`working-directory`、
 * `team-message`、`agent-message`、`subagent-settled`。
 * 工具结果是 `role:'tool'`、助手是 `role:'model'`、系统提示是 `system-prompt`。
 *
 * ⚠️ 上一版用「最后一条 `role==='user'` + 跳过 `[` 开头」——那是**猜**：
 * `user-approval` / `user-question-reply` / `retry` 等都会被误取，而用户真打了
 * `[` 开头的提问又会被误跳过。改用 `source.kind` 后这层启发式已删除。
 *
 * ## 宽度规则：40 **显示列**（等价于「20 个汉字」或「40 个英文字母」）
 *
 * 用户要求「中文 20 个字、英文 40 个字」⇒ 本质是**显示宽度**：
 * CJK / 全角 / emoji 占 **2 列**，ASCII 等占 1 列，组合符 0 列。
 * 逐**码点**累加，超预算就停 —— 绝不切半个码点（保护 emoji 代理对）。
 *
 * ⚠️ 宽度表是**实用近似**（覆盖 CJK/全角/emoji 的常见区段），不是完整的
 * Unicode East-Asian-Width 数据表；本场景只服务中英文标题，近似足够。
 *
 * ## 兜底
 *
 * 拿不到任何 `kind==='user'` 的文本 ⇒ 返回 `undefined` ⇒ 调用方**整条头不发**
 *（不发空值 —— 空头比不发更像异常）。
 */
export function raccoonTurnTitle(
  messages: readonly RaccoonTitleMessage[] | undefined,
  options: { readonly maxWidth?: number } = {},
): string | undefined {
  const maxWidth = options.maxWidth ?? 40
  if (messages === undefined) return undefined
  /** ⚠️ 从末尾往前找**最后一条**用户真输入。 */
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message === undefined) continue
    const source = message.source
    if (source === null || typeof source !== 'object') continue
    if ((source as { kind?: unknown }).kind !== 'user') continue
    const text = raccoonTextOf(message.content)
    if (text.length === 0) continue
    return raccoonTruncateByWidth(text, maxWidth)
  }
  return undefined
}

/**
 * 一条消息（**结构宽松**，好让 `GenerateOptions.messages` 直接传进来）。
 *
 * ⚠️ `role` / `content` / `source` 都写成可选：`RequestMessage` 是
 * `Message | RequestUserInput` 的联合，后者没有完整字段 ⇒ 收紧就会类型不兼容。
 */
export interface RaccoonTitleMessage {
  readonly role?: unknown
  readonly content?: unknown
  readonly source?: unknown
}

/** 把一条消息的 `content` 归一成纯文本（只取 `type === 'text'` 的片段）。 */
function raccoonTextOf(content: unknown): string {
  if (typeof content === 'string') return raccoonCollapseSpace(content)
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (part === null || typeof part !== 'object') continue
    const record = part as Record<string, unknown>
    if (record.type !== 'text') continue
    if (typeof record.text === 'string') parts.push(record.text)
  }
  return raccoonCollapseSpace(parts.join(' '))
}

/** 换行与连续空白压成单空格并 trimmed。 */
function raccoonCollapseSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * 一个码点的**显示宽度**（近似 East-Asian-Width）：
 * 组合符 / 零宽 = 0，CJK / 全角 / emoji = 2，其余 = 1。
 */
export function raccoonCodePointWidth(codePoint: number): number {
  /** 零宽与组合符：不占位（避免「重音字母」被算成 2 列） */
  if (codePoint === 0x200b || codePoint === 0x200c || codePoint === 0x200d || codePoint === 0xfeff) return 0
  if (codePoint >= 0x0300 && codePoint <= 0x036f) return 0
  if (codePoint >= 0x1ab0 && codePoint <= 0x1aff) return 0
  if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) return 0
  /** 谚文字母 */
  if (codePoint >= 0x1100 && codePoint <= 0x115f) return 2
  if (codePoint >= 0x2e80 && codePoint <= 0x303e) return 2
  if (codePoint >= 0x3041 && codePoint <= 0x33ff) return 2
  if (codePoint >= 0x3400 && codePoint <= 0x4dbf) return 2
  if (codePoint >= 0x4e00 && codePoint <= 0x9fff) return 2
  if (codePoint >= 0xa000 && codePoint <= 0xa4cf) return 2
  if (codePoint >= 0xa960 && codePoint <= 0xa97f) return 2
  if (codePoint >= 0xac00 && codePoint <= 0xd7a3) return 2
  if (codePoint >= 0xf900 && codePoint <= 0xfaff) return 2
  if (codePoint >= 0xfe10 && codePoint <= 0xfe19) return 2
  if (codePoint >= 0xfe30 && codePoint <= 0xfe6f) return 2
  if (codePoint >= 0xff00 && codePoint <= 0xff60) return 2
  if (codePoint >= 0xffe0 && codePoint <= 0xffe6) return 2
  /** emoji 区段（含常见符号区块） */
  if (codePoint >= 0x1f000 && codePoint <= 0x1f9ff) return 2
  if (codePoint >= 0x1fa70 && codePoint <= 0x1faff) return 2
  /** CJK 扩展平面 */
  if (codePoint >= 0x20000 && codePoint <= 0x3fffd) return 2
  return 1
}

/**
 * 按**显示宽度**截断（逐码点累加，超预算即停，**绝不切半个码点**）。
 */
export function raccoonTruncateByWidth(text: string, maxWidth: number): string {
  let width = 0
  let out = ''
  for (const character of text) {
    const w = raccoonCodePointWidth(character.codePointAt(0) ?? 0)
    if (width + w > maxWidth) break
    width += w
    out += character
  }
  return out
}
/**
 * 远端模型条目（已归一）。
 *
 * ⚠️ **单一来源**在 `src/raccoon-auth.ts`（归一发生在那里）。本文件此前**另立**了一份
 * 同名同形接口 —— 两套声明放一起，只要有人给一侧加字段，另一侧就静默看不到
 * （`promotion` 字段本次就是这么漏的：类型检查直接报「Property 不存在」，
 * 因为 adapter 用的是自己那份）。故改为 re-export，不保留第二份。
 */
export type { RaccoonRemoteModel } from './raccoon-auth.js'
import type { RaccoonRemoteModel } from './raccoon-auth.js'
export { RACCOON_THINKING_LEVEL_IDS } from './raccoon-auth.js'
import { RACCOON_THINKING_LEVEL_IDS, type RaccoonThinkingCap } from './raccoon-auth.js'

/**
 * 只放行**安全正整数**。
 *
 * ⚠️ 远端是外部输入：`0` / 负数 / `NaN` 会让 DSH 在
 * `defaultMaxTokens` 的硬校验上抛 `INVALID_MODEL_MAX_TOKENS`，
 * **整轮对话起不来**（不是降级，是崩）。
 */
function positiveMaxTokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * 上游网关对 `max_tokens` 的**硬校验上限**（issue IKS1L5）。
 *
 * 实测报错原文：`max_tokens must be 1..65536`（`litellm.BadRequestError`,
 * `type: invalid_request_error`），且该 model group **没有配 fallback**
 * ⇒ 一旦命中就是**整轮对话直接失败**，没有任何重试机会。
 *
 * ⚠️ 为什么必须夹**两处**（只夹一处会漏）：
 * 1. **声明值**（`toCatalogEntry` 的 `maxTokens` → DSH 的 `defaultMaxTokens`）：
 *    DSH 每轮都会把这个声明值**回传**进请求，所以只夹请求体的话，第二轮及以后
 *    照样会带上 100000；
 * 2. **请求体**（`buildBody` 的 `max_tokens`）：它来自 `titlePlan.maxTokens`，
 *    非标题请求时是**原样透传调用方**的值（用户/网关都可以塞 999999）。
 *
 * 与 cline（`CLINE_MAX_OUTPUT_TOKENS`）/ trae（`clampTraeMaxTokens`）/
 * codearts（`CODEARTS_MAX_OUTPUT_TOKENS = 65_536`）同款 —— raccoon 是**唯一
 * 没有夹子的一家**，这就是那个漏网。
 */
export const RACCOON_MAX_OUTPUT_TOKENS = 65_536

/**
 * 把 `max_tokens` 收敛进上游硬校验上限。
 *
 * ⚠️ 非法值（0 / 负数 / 非整数 / `NaN`）仍按 `undefined` 处理（**不下发**该字段），
 * 不能用 `Math.min` 把它们变成「合法的小数字」——那会把「调用方没要求上限」
 * 静默改写成「上限 0」。
 */
export function clampRaccoonMaxTokens(value: unknown): number | undefined {
  const positive = positiveMaxTokens(value)
  return positive === undefined ? undefined : Math.min(positive, RACCOON_MAX_OUTPUT_TOKENS)
}

/** 兜底表条目转远端形状。 */
function fallbackToRemote(model: RaccoonFallbackModel): RaccoonRemoteModel {
  return {
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    // 兜底表**声明**图片能力（它有该字段）；与 loomy 不同（那边兜底表没有该信息）。
    supportsImage: model.supportsImage,
  }
}

/** {@link RaccoonAdapter} 的构造选项。 */
export interface RaccoonAdapterOptions {
  /** 单凭据回退 ref（无账号池时）。 */
  credentialRef: CredentialRef
  /** 解析当前可用凭据。 */
  resolveCredential: (modelId?: string, sessionId?: string) => Promise<RaccoonCredential | undefined>
  /** 凭据失效时的处理（raccoon 有 refresh 端点，会真续期）。 */
  refresh: () => Promise<void>
  /** 拉取远端模型目录；失败时适配器回退兜底表。 */
  fetchRemoteModels?: () => Promise<RaccoonRemoteModel[]>
  /**
   * 「现在」的注入点（**只供单测**推进 TTL；生产缺省 `Date.now()`）。
   *
   * ⚠️ 为何要注入：TTL 是本 Task 的核心判据，而真实时间无法在用例里推进 ——
   *    只能靠 `sleep` 的用例会 flaky 且慢。既有同形态先例：`auto-adapter` 的 `now`。
   */
  now?(): number
  /** 读取图片附件的原始字节（内联为 data URL 用）。 */
  readImage?: (attachment: unknown) => Promise<{ data: Uint8Array; mediaType: string } | undefined>
  /**
   * 读取图片附件的**请求版本**（按字节目标缩放后的字节）。
   *
   * ⚠️ 与 {@link readImage} 的错误契约相反：**不可用时要返回 `undefined`**
   * 而不是抛错，适配器据此回退原图。理由与桥接实现见
   * `src/index.ts` 的 `makeReadImageRequest`、`src/image-budget.ts` 的
   * `projectRequestImage`。
   *
   * 背景（issue !IKITT9 的 raccoon 变体）：该网关按**请求体字节**设限，
   * 实测 `HTTP_413: request body exceeds 10MB` —— 两张 2560×1600 的截图
   *（base64 后各 ≈3.9 MB）再加别的内容就可能被拒。
   */
  readImageRequest?: (
    attachment: unknown,
    target: ImageRequestTarget,
  ) => Promise<{ data: Uint8Array; mediaType: string } | undefined>
  /** 账号池（目录门控与黑名单）。 */
  accountPool?: AccountPool
  /** 产品配置；默认 {@link RACCOON}。 */
  product?: RaccoonProduct
  /** 注入的 fetch（测试用）。 */
  fetchImpl?: typeof fetch
/** 注入的 fetch（测试用）。与其余 provider 完全一致。 */
  /**
   * 远端目录**落地后**的通知回调（issue IKJVTF）。
   *
   * 由 `registerRaccoonLlm` 注入为 `broadcastCatalogChanged(ctx)`。适配器本身
   * 拿不到 `ctx`，故必须由接线层桥接（与 `readImage` 等回调同一模式）。
   *
   * ⚠️ 必要性：客户端 `ModelCatalogDirectory` 在 `status === 'ready'` 时**短路
   * 返回缓存**，只在宿主事件上 `refresh()`。没有本回调时，冷启动首拉失败
   * 缓存的**兜底表**会永久留在对话框里，远端目录真的落地也不重读。
   */
  onCatalogLoaded?: () => void
  /**
   * 日志出口（诊断用），目前只被**活动徽标**使用。
   *
   * ⚠️ 为什么必须有：上游一旦改 `billing_discounts` 的日期格式，症状就是
   * 「徽标消失、全仓零日志」—— 那正是 issue #101 里最难查的形态
   * （`hostedModelPresentation` 的解析层吞掉异常，客户端只是不画）。
   */
  warn?(message: string): void
}

// ── 请求级账号轮换（2026-10-05，用户报障「余额用完一个号就卡死」）────────

/** 单次用户请求最多尝试的账号数（含首号）。与 buddy 的全池遍历同语义，设上限只为防病态池。 */
const RACCOON_MAX_ROTATE = 8
/** 额度耗尽的冷却兜底：raccoon 的额度错误没有可靠重置字段（与 trae 4008 同形），按日配额记 24h。 */
const RACCOON_QUOTA_COOLDOWN_MS = 24 * 3_600_000
/** 429 限流冷却：1 小时（与 trae soft-rate 同档）。 */
/**
 * ★ `X-RACCOON-Title` 的宽度预算：**40 显示列**。
 *
 * 用户要求「中文 20 个字、英文 40 个字」—— 这正好是显示宽度：
 * 汉字/全角/emoji 各占 2 列 ⇒ 20 个汉字 = 40 列；英文字母 1 列 ⇒ 40 个 = 40 列。
 */
const RACCOON_TITLE_MAX_WIDTH = 40
const RACCOON_RATE_LIMIT_COOLDOWN_MS = 3_600_000

/**
 * raccoon 的失败类别。**「要不要换号」与「要不要写冷却」是两件事**，
 * 由本分类分别决定（混为一谈曾酿成事故，见下）。
 *
 * | 类别 | 判据 | 换号？ | 写冷却？ |
 * |---|---|---|---|
 * | `quota` | `14018` / `Credits exhausted` / `insufficient` / 「积分·额度·余额 + 不足·耗尽」/ `quota exceeded`；HTTP 402 | ✅ | ✅ 24h（日配额） |
 * | `rate` | HTTP 429 | ✅ | ✅ 1h |
 * | `auth` | HTTP 401 / 403（如 `code=200003 authorization_verify_error`） | ✅ | ❌ **绝不写** |
 * | `other` | 其余 4xx（400 参数错等） | ❌ | ❌ |
 *
 * ## 为什么 `auth` 必须「换号但不写冷却」（真实事故，2026-10-06 凌晨）
 *
 * 上游网关对**全池**回 `401 + authorization_verify_error`（网关侧授权校验故障，
 * 与某个号的额度无关）。当时的实现把 401 也当「可换号」，且冷却时长写成
 * `status === 429 ? 1h : 24h` ⇒ 401 落到 **24h**，于是一次请求内的换号循环
 * 连试 6 个号、给每个都写了 24 小时 ⇒ 池内候选筛空 ⇒
 * **整个 provider 被封一天**（下一次请求报 `no usable credential; log in first`）。
 *
 * buddy 的既有实现正是分开的：只有限流类写标记，认证类只 `continue` 换号。
 * 认证失败是**账号态**（凭据失效），不是「该模型冷却」；写标记会让池把无辜
 * 账号长期排除，且把网关侧故障放大成全池不可用。
 */
export type RaccoonFailureClass = 'quota' | 'rate' | 'auth' | 'upstream' | 'other'

/**
 * 判定失败类别（文案 + 状态码双通道，与 `isRateLimited` 同构）。
 *
 * ## ⚠️ 401/403 **必须先判**（PR !71 审计）
 *
 * 早期实现把文案判定放在状态码之前，于是 `403 + "insufficient permissions to
 * access this resource"` 被判成 `quota` ⇒ **给一个只是没权限的账号写 24 小时
 * 冷却**。这与 {@link RaccoonFailureClass} 记的 2026-10-06「全池被封」事故
 * **同型**（那次触发词是 `authorization_verify_error`，这次是
 * `insufficient permissions`）：认证类只换号、绝不写标记，是那次事故换来的
 * 不变式，不能被文案判据绕过。
 *
 * ⚠️ 顺序不能调换回去：把「先按文案判门禁、再解析」当通则会静默误伤 ——
 * 401/403 与额度文案并存时（网关侧故障常在报文里带余额提示）必须以状态码为准。
 *
 * ⚠️ **本函数与 `classifyLoomyFailure`（`src/loomy-adapter.ts`）是同一张判据表的
 * 两个实现，必须逐格同构**。真实教训（2026-10-06，**同型复发**）：本函数在
 * `7b524ff` 收窄后 loomy 那份**未同步**，于是同一报文
 * （`403 + insufficient permissions` / `403 + 积分不足` / `401 + 余额不足`）
 * 在 loomy 上仍判 `quota` ⇒ **给无辜账号写 24h 冷却**，在 raccoon 上判 `auth`。
 * 改动任一侧都必须同步另一侧，并跑 `tests/unit/loomy-adapter.spec.ts` 的
 * 「与 raccoon 对拍」段（同一批真实报文喂两个分类器，分叉即红）。
 */
export function classifyRaccoonFailure(errorText: string, status: number): RaccoonFailureClass {
  // 认证类先判：403 可能只是权限/授权问题，绝不能落到 quota 而被写 24h 冷却。
  if (status === 401 || status === 403) return 'auth'
  const lower = errorText.toLowerCase()
  const quotaText = lower.includes('14018')
    || lower.includes('credits exhausted')
    // ⚠️ `insufficient` 单独出现**过宽**（PR !71 审计实测误伤 5 类），必须与
    // 邻近的「钱」义词共现才算额度：上下文窗口超长（"context window is
    // insufficient for this model"）、数据不足等都与额度无关。
    // 方向仍是「宁可漏判不可误伤」—— 漏判只是不换号，误判会封可用账号 24h。
    || (lower.includes('insufficient')
      && ['point', 'credit', 'balance', 'quota', 'token'].some((w) => lower.includes(w)))
    || (lower.includes('积分') && (lower.includes('不足') || lower.includes('耗尽')))
    || (lower.includes('额度') && (lower.includes('不足') || lower.includes('耗尽')))
    || (lower.includes('余额') && (lower.includes('不足') || lower.includes('耗尽')))
    || (lower.includes('quota') && (lower.includes('exceeded') || lower.includes('exhausted')))
  if (quotaText || status === 402) return 'quota'
  if (status === 429) return 'rate'
  /**
   * ★ **上游网关 5xx**（2026-11-21 随 loomy issue #130 一并同构补齐）。
   *
   * loomy 侧有实测证据（单会话 51 次调用里 23 次网关 5xx：504 HTML 5 次 +
   * 503 中文文案 18 次），raccoon 侧**本机没有 5xx 样本** —— 这一格是为守住
   * 「`classifyLoomyFailure` 与 `classifyRaccoonFailure` **必须逐格同构**」
   * 这条仓库红线（`loomy-adapter.spec.ts` 的「与 raccoon 对拍」用例逐条守着）
   * 而**同步对齐**的，不是 raccoon 的独立发现。如实标注，别把它当成实测结论。
   *
   * 判据与 loomy **共用同一份实现** `src/upstream-error.ts`，且同样只多一道
   * `status >= 500` 闸门（泛化会连 400 参数错一起收进来，白烧整池）。
   * ⚠️ `upstream` **不写冷却** —— 见 {@link recordsRaccoonRateLimit}（只认
   * `quota`/`rate`）：网关抖动不是「这个号坏了」。
   */
  if (status >= 500 && looksLikeUpstreamProviderError(errorText)) return 'upstream'
  return 'other'
}

/**
 * 该失败是否值得「换下一个账号」重试。
 *
 * 可换：额度耗尽、限流、认证（另一号的 token 可能有效）。
 * 不可换：其余 4xx（400 参数错、404 路由错等）——换号无益，请求本身有问题，
 * 换谁都会失败；按原错误抛，避免吞成「均不可用」。
 */
export function shouldRotateRaccoonAccount(errorText: string, status: number): boolean {
  return classifyRaccoonFailure(errorText, status) !== 'other'
}

/**
 * ★★ **是否值得「换下一个账号」** —— `upstream`（上游网关 5xx）**不换号**。
 *
 * 与 loomy 同款、同理由（2026-11-21 正向审计用数据推翻我第一版的「参与换号」）：
 * 主形态 `该模型服务暂时不可用` 是**模型级**故障，换账号大概率无效；
 * 而换号的代价是「最坏 N 发全量 prompt」，比「同一个号 + 宿主重试」更贵。
 *
 * ⚠️ raccoon 侧**本机零 5xx 实测样本** —— 这一格是为守住
 * 「`classifyLoomyFailure` 与 `classifyRaccoonFailure` **逐格同构**」而同步的，
 * 不是 raccoon 的独立发现（同 {@link RaccoonFailureClass} 里那句标注）。
 */
export function rotatesRaccoonAccount(cls: RaccoonFailureClass): boolean {
  return cls !== 'other' && cls !== 'upstream'
}

/**
 * 499「客户端断开」口径的统一抛出：归 aborted 形态，而非普通错误。
 *
 * 🔴 实测（2026-10-11，本会话多次）：raccoon 网关返回 **HTTP 499 + body
 * `client has aborted request`**（nginx「client closed request」＝ 连接在响应
 * 完成前被断开，多为**请求体过大/网关超时**）。旧路径把它包成普通
 * `LlmError`（code=httpErrorCode(499)）⇒ agent loop 按 name/code 归
 * `kind:'error'` ⇒ 终端显示「本轮运行失败」，用户误以为 provider 坏了。
 *
 * 归 **aborted** 的语义收益：
 * - 终端显示「已中止」而非「运行失败」（如实：请求没跑完，重发即可）；
 * - **不改道**：499 的真实成因多为请求体过大（长上下文），换号重发**照样 499**
 *   —— 改道只会烧光轮换预算；真正的恢复是压缩上下文（pressure-lane 的
 *   预警/compaction 兜底正是干这个的）。
 * ⚠️ 与 `aggregate-adapter.ts` 的 `isAbortLike` 第四条判据同口径（aborted
 * request|HTTP_?499）—— aggregate 侧判「要不要原样重抛」，本侧判「直接抛
 * 什么形态」，两处覆盖不同的到达路径（raccoon 是直接 provider，不经 aggregate）。
 *
 * ## ⚠️⚠️ 已知缺口：**只覆盖 HTTP 状态码路径，不覆盖 SSE 内嵌错误帧**
 *（2026-10-12 审计实测登记）
 *
 * 本函数只在**两个 HTTP 非 ok 的抛出点**被调用。而本文件末尾自己写着
 * 「业务失败也可能以 **HTTP 200 + SSE 内嵌错误帧**返回，由 `consumeOpenAiSse`
 * 处理」—— 那条路径**不经过这里**：
 *
 * ```
 * SSE 帧 {statusCodeValue:499, message:'client has aborted request'}（HTTP 200）
 *   → consumeOpenAiSse 抛 LlmError(code='SERVER')，name ≠ 'AbortError'
 *   → 外层判据 (signal.aborted || code==='ABORTED') === false
 *   → kind:'error' ⇒ 终端仍显示「本轮运行失败」
 * ```
 *
 * ⇒ 即**本修复的语义收益在 SSE 路径上没拿到**，两条路径口径不一致。
 *
 * ⚠️ **本分支不擅自扩大改动面**：修它要动 `src/openai-compat.ts` 的
 * `consumeOpenAiSse`（**所有 provider 共享**的错误归类层），影响面远超本次
 * 范围。故此处**如实登记**，留给维护者决定是否统一。
 * 若要修，正确的做法是在那一层也识别 499/`aborted request` 并抛 `ABORTED`
 *（而不是在 adapter 里再兜一层）。
 */
function abortLikeOrNormal(errorText: string, status: number): LlmError {
  const message = `raccoon: ${errorDetail(errorText)}`
  if (status === 499 || /aborted request|HTTP_?499/i.test(errorText)) {
    const e = new LlmError(message, 'ABORTED', { status })
    e.name = 'AbortError'
    return e
  }
  return new LlmError(message, httpErrorCode(status), { status })
}

/**
 * 该类别是否要写冷却标记。
 *
 * ⚠️ `auth` 不在其中 —— 见 {@link RaccoonFailureClass} 的事故说明。
 */
export function recordsRaccoonRateLimit(cls: RaccoonFailureClass): boolean {
  return cls === 'quota' || cls === 'rate'
}

/** Raccoon Work 模型适配器。 */
export class RaccoonAdapter extends LlmAdapter {
  private readonly product: RaccoonProduct
  private readonly fetchImpl: typeof fetch
  /**
   * 本适配器实例的**固定**会话 id（`options.sessionId` 缺席时兜底）。
   *
   * ⚠️ 每请求换 uuid 会让上游看到「每句话都是新会话」⇒ 必须实例级固定。
   */
  private readonly fallbackSessionId: string = randomUUID()
  /** 兜底模型索引（id → 条目）。 */
  private readonly fallbackIndex: ReadonlyMap<string, RaccoonFallbackModel>
  /** 远端模型缓存；未拉取时为 undefined。 */
  private remoteModels: RaccoonRemoteModel[] | undefined
  /**
   * ⚠️ 上次**成功**读到远端目录的时刻（0 = 从未成功过）。
   *
   * ⚠️ 与 `remoteModels` **并存**、不是替代：`remoteModels` 存「有哪些模型」，
   *    本字段存「何时读到的」。两者缺一都会坏：只有 `remoteModels` 则目录永不更新
   *    （现状）；只有 `catalogAt` 则无内容可展示。
   */
  private catalogAt = 0
  /** 目录加载闸门：并发去重 + 失败/空结果冷却（见 `remote-catalog-gate.ts`）。 */
  private readonly catalogGate: RemoteCatalogGate
  /**
   * ⚠️ **2026-10-08 Task 7a：三个方法收敛到共享骨架** `createModelCatalog`。
   * 原先 `listModels` / `resolveModel` / `listAllModels` 各写一遍骨架
   * （实测与 `loomy` / `minimax` 归一化后逐字相同），现在只剩 `toCatalogEntry`。
   */
  private readonly catalog: ModelCatalog

  constructor(private readonly options: RaccoonAdapterOptions) {
    super()
    this.product = options.product ?? RACCOON
    this.fetchImpl = wrapFetchForErrorBody(options.fetchImpl ?? fetch)
    this.fallbackIndex = new Map(this.product.fallbackModels.map((model) => [model.id, model]))
    // 目录落地后通知客户端重读（issue IKJVTF 的缺陷①）。
    this.catalogGate = new RemoteCatalogGate(
      options.onCatalogLoaded === undefined ? {} : { onLoaded: options.onCatalogLoaded },
    )
    // ⚠️ 共享骨架（Task 7a）：门控 → 读目录 → 黑名单 → 回填 → 三态。
    this.catalog = createModelCatalog(
      { accountPool: options.accountPool },
      {
        product: this.product,
        loadCatalog: () => this.loadCatalogEntries(),
        // ⚠️ 未知 id 保守报 ['text']（宁可少报能力，也不报服务端可能不认的模态）。
        unknownModelInputModalities: () => ['text'] as const,
        syncCatalog: () => this.syncCatalogEntries(),
        /**
         * ★ **强制重拉**（供后台 20 分钟刷新器与「用户改设置」）。
         *
         * ⚠️ 与 `loadCatalog` 的差别：后者内部有 `isCatalogFresh` 判据 ⇒ 新鲜时**不拉**。
         * 本回调要的是「无视新鲜度，强制拉一次」，故先清时刻再调同一个方法 ——
         * **不另写一份拉取逻辑**（那会让两条路的上游行为分叉）。
         */
        refresh: async () => {
          this.catalogAt = 0
          await this.loadModels()
        },
      },
    )
  }

  /**
   * 描述本适配器拥有的 provider 路由。
   *
   * 对入参做防御性归一化：DSH 会强制校验 `info.id === provider`，而模型设置页
   * 会用该 id 计算 `deriveKeyRef(provider)`（内部调 `provider.toUpperCase()`）。
   * 一旦 provider 不是字符串，直接回退到本产品的 id。
   */
  providerInfo(provider: string): LlmProviderInfo {
    const id = typeof provider === 'string' && provider.length > 0 ? provider : this.product.id
    return { id, name: this.product.displayName }
  }

  /**
   * 完整目录（**不套黑名单**），带最终展示名。
   *
   * 设置页需要它渲染被关闭的模型 —— 否则那些条目只能凭 `disabledMap` 的 key
   * 补回，而那条路径拿不到展示名，会退化成裸 id（倍率与模型名随之丢失）。
   *
   * ⚠️ **2026-10-08 Task 7a**：骨架（含上面这条理由）已上移到共享实现
   * `src/model-catalog.ts`，此处只剩委托。
   */
  /**
   * ★ **后台目录刷新器入口**（`src/index.ts` 的 `refreshOf` 调 `adapter.refresh?.()`）。
   *
   * ⚠️⚠️ 必须由适配器**显式转发** `catalog.refresh`：`ModelCatalog`（`model-catalog.ts`）
   *    上的这个成员**不会**自动变成适配器的成员 —— `pruned()` 的 Proxy 只透传
   *    **适配器自己的**成员（`dead-model-store.ts:748-749`）。
   *    漏转发 ⇒ 刷新器「已武装」却对这家**空转**，且**零日志**（`refreshOf` 返回
   *    `undefined` 时静默跳过 —— `index.ts` 的装配注释写着这件事）。
   *    ⚠️ 与 `options.refresh`（HTTP 401 后的**凭据**重取）**不是同一件事**，
   *    两者同名纯属巧合，**不得合并**。
   */
  async refresh(): Promise<void> {
    await this.catalog.refresh?.()
  }

  /**
   * 取某模型的思考档位能力（来自远端目录；缓存未就绪时 undefined）。
   *
   * ⚠️ 只查**远端**：档位是上游能力表的一部分，兜底表里没有这项信息
   * ⇒ 冷启动时如实「不知道」，不要编。
   */
  private thinkingCapFor(modelId: string): RaccoonThinkingCap | undefined {
    return this.remoteModels?.find((model) => model.id === modelId)?.thinking
  }

  listAllModels(): readonly { id: string; name: string }[] {
    return this.catalog.listAllModels()
  }

  /**
   * 把本家私有条目转成共享骨架的中间结构。
   *
   * ⚠️ 这里是**唯一**还认识「倍率格式」与 `supportsImage` 的地方 ——
   * 骨架不认识它们（各家格式不同）。
   */
  private toCatalogEntry(
    model: RaccoonRemoteModel,
    fallback: RaccoonFallbackModel | undefined,
  ): CatalogEntry {
    const contextWindow = model.contextWindow ?? fallback?.contextWindow
    // ⚠️ 必须走夹子（issue IKS1L5）：兜底表/远端都可能声明 100_000，而上游硬校验
    // 1..65536 ⇒ 声明值会被 DSH 原样回传进每一轮请求，命中就整轮 400。
    const maxTokens = clampRaccoonMaxTokens(model.maxTokens ?? fallback?.maxTokens)
    // ★ 徽标（issue #101）：上游的计费活动（`billing_status`/`billing_discounts`）。
    // ⚠️ 时钟必须在**装配时刻**读（与目录新鲜度同一个注入时钟）：目录是 20 分钟一份的
    // 快照，把徽标在解析时挑定并缓存正是 issue #101 要修的形态
    // （「活动 11月22日结束，22 日之后还挂着一枚限时折扣」）。
    // ⚠️ 窗口外**什么都不画**（`standingEligible: false`）：宿主徽标契约只有 text+tone，
    // 没有悬停位去说「还没到点」。
    const promotion = raccoonPromotionCandidate(
      model.promotion, model.id, 'Asia/Shanghai', this.promotionWarn,
    )
    const badge = promotionBadgeFor(
      promotion === undefined ? undefined : [promotion], this.nowMs(),
    )
    return {
      id: model.id,
      name: model.name,
      // ⚠️ `resolveModel` 用**裸名**（与 qoder/trae/loomy 一致）：
      // 价格只属于选择列表语境。本家原本用 `replace(/ · .*$/, '')`。
      bareName: model.name.replace(/ · .*$/, ''),
      // ⚠️ 三态：本家远端条目**总是**带 `supportsImage` 布尔 ⇒ 恒为数组。
      inputModalities: model.supportsImage === true ? ['text', 'image'] : ['text'],
      ...contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {},
      ...maxTokens !== undefined ? { maxTokens } : {},
      // 思考档位：**按模型**的能力表（`params.raccoon_thinking`），见 `raccoonReasoningInfo`。
      // ⚠️ 上一版写「所有模型一致」—— 那是基于「`extra_body.thinking` 是 provider 级方言」
      //    的错误前提；真字段是顶层 `raccoon_thinking_level`，且档位集合逐模型不同。
      reasoning: raccoonReasoningInfo(model.thinking),
      // ⚠️ 省略即「本家没有活动可画」（宿主据此回落到裸 name + 倍率）；不写空值。
      ...badge === undefined ? {} : { badge },
    }
  }

  /** 注入时钟（与目录 TTL 同一个 `options.now`，单测可推进）。 */
  private nowMs(): number {
    return this.options.now?.() ?? Date.now()
  }

  /**
   * ★ 本家目录里的**未决**活动候选（方案 A：选择器悬停的数据来源）。
   *
   * ⚠️ 与 buddy 家**刻意不同**的一处：本家远端条目里**本来就带** `billing_discounts`
   * 的原料，故在线路径有候选；而兜底表是编译期快照（红线「静态表必然腐坏」），
   * **不带**活动 ⇒ 离线路径返回空，与「上游没有活动」同形（与 buddy 一致）。
   *
   * ⚠️ 逐条走 `raccoonPromotionCandidate`（与 `toCatalogEntry` **同一个**构造函数），
   * 不另写一份解析：同一 schema 两套判据是本仓的复发缺陷形态。
   *
   * ⚠️ 交出去的是**未决候选**：徽标在装配时刻挑定并缓存正是 issue #101 要修的形态；
   * 悬停侧（`plugin-src/client/model-label.js`）每次渲染重读时钟。
   */
  promotionCandidates(): readonly PromotionCandidateRow[] {
    const rows: PromotionCandidateRow[] = []
    for (const model of this.remoteModels ?? []) {
      const promotion = raccoonPromotionCandidate(
        model.promotion, model.id, 'Asia/Shanghai', this.promotionWarn,
      )
      if (promotion !== undefined) rows.push({ modelId: model.id, promotion })
    }
    return rows
  }

  /**
   * ★ 本家的下一次活动边界（epoch ms），供 `promotion-edge-broadcast` 定时重算徽标。
   *
   * ⚠️⚠️ 不接这个 getter 的后果（2026-11-18 我实测）：raccoon 的 `start_at`/`end_at` 是
   * 「绝对时刻窗口」，而目录缓存 20 分钟一轮 —— 边界时刻不触发重算 ⇒ 8:00 结束的活动
   * 要在行上**多挂最长 20 分钟**，正是 issue #101 点名的那格（「活动过期而用户仍按优惠
   * 期选择」）。同批接上这个 getter 的 lobsterai（PR #114）就是同型。
   *
   * ⚠️ **零网络**：只读 `remoteModels` 里已解析好的候选，不触发 `fetchRemoteModels`。
   * 返回 `undefined` 是安全值 —— `nearestPromotionEdge` 逐源 try/catch、非有限数即跳过。
   */
  nextPromotionEdgeAt(nowMs: number = this.nowMs()): number | undefined {
    const rows = this.promotionCandidates()
    if (rows.length === 0) return undefined
    return nextPromotionEdgeMs(rows.map((row) => row.promotion), nowMs)
  }

  /**
   * 徽标解析的日志出口（与 `options.warn` 同一个通道），**按消息去重**。
   *
   * ⚠️ 必须去重：本回调挂在 `toCatalogEntry` 上，对**目录里每一条**、每次 `listModels`
   * 都跑；不去重就是「每次打开选择器 × 每个坏条目」一行。
   * ⚠️ 上限 64 条：长期运行的进程不该攒出一张没人读的字典；封顶后不再播，
   * 也不清空（宁可少一条日志，也不要一个会自己长大的内存）。
   */
  private readonly promotionWarned = new Set<string>()

  private readonly promotionWarn = (message: string): void => {
    if (this.promotionWarned.has(message)) return
    if (this.promotionWarned.size >= 64) return
    this.promotionWarned.add(message)
    this.options.warn?.(message)
  }

  private async loadCatalogEntries(): Promise<readonly CatalogEntry[]> {
    const all = await this.loadModels()
    return all.map((model) => this.toCatalogEntry(model, this.fallbackIndex.get(model.id)))
  }

  private syncCatalogEntries(): readonly CatalogEntry[] {
    const source = this.remoteModels ?? this.product.fallbackModels.map(fallbackToRemote)
    return source.map((model) => this.toCatalogEntry(model, this.fallbackIndex.get(model.id)))
  }

  /**
   * 取远端模型目录；**失败时不把兜底表写进缓存**。
   *
   * ⚠ 原实现是 `this.remoteModels = fallback; return fallback` —— 把兜底表当成
   * 「已加载」记下，于是一次瞬时失败会让该 provider **整个进程生命周期**都只剩
   * 兜底模型（用户看不到自己的模型，且无从触发重试，只能重启）。
   * 改为：只缓存**真实远端目录**，兜底表每次现算（纯本地、零成本），
   * 并用 {@link RemoteCatalogGate} 的冷却挡住「每模型重试一次」的放大。
   */
  private async loadModels(): Promise<RaccoonRemoteModel[]> {
    // ⚠️⚠️ **两处判据都要改**（方法入口 + gate 后复查）。只改入口的话，
    //    第二次复查会把「刚拉到的」当成陈旧而再拉一次（放大成每轮两次上游请求）。
    //
    // ⚠️ 判据来源：`isCatalogFresh`（`model-catalog.ts` 的**唯一**实现）；聚合
    //    那条缓存短路（`aggregate-adapter.ts` 的 `refreshCatalog`）也走它。
    //    ⚠️ **不是「逐字相同」**：那边另有两处本家没有的前提（`force` 与
    //    `options.catalogTtlMs` 覆盖的 60s TTL），本家用的是 20 分钟默认周期。
    //
    // ⚠️ 第 ① 处（方法入口）用 `isCatalogFreshFor`：用户在 Jet Hub 改开关后要
    //    **立即**重拉（规格 §6 的正确性要求，见 `invalidateCatalogCache`）。
    //    ⚠️ 第 ② 处（gate 之后复查）**刻意仍用 `isCatalogFresh`**：那里问的是
    //    「手上这份旧读数还能不能用」—— 若也判失效，一次失败的拉取会把**完整旧
    //    目录**判成不可用 ⇒ 回落兜底表（子集）⇒ 用户看到「模型反而变少」。
    if (this.remoteModels !== undefined
      && isCatalogFreshFor(this.product.id, this.catalogAt, this.options.now?.() ?? Date.now())) {
      return this.remoteModels
    }
    const fetchRemote = this.options.fetchRemoteModels
    if (fetchRemote !== undefined) {
      await this.catalogGate.run(async () => {
        const fetched = await fetchRemote()
        if (fetched.length === 0) return false
        this.remoteModels = fetched
        // ⚠️ **只在成功时**记时刻：失败不写，否则一次抖动会把上界刷新掉、
        //    下轮还要等满 20 分钟才发现上游没恢复。
        this.catalogAt = this.options.now?.() ?? Date.now()
        /**
         * ★ **落盘（SWR 写盘那一半）** —— 2026-11-21。
         *
         * ⚠️ 本家**只有一个目录来源**（`fetchRemoteModels` 注入）⇒「拿到非空目录」
         * 即 `complete`（与 `RemoteCatalogGate` 对裸布尔的归一化口径一致）。
         *
         * ⚠️ 用 `syncCatalogEntries()` 而不是 `catalogEntries()`：后者是 async
         * 且内部会 `await ensureRemoteModels()` ⇒ 在此处调用会重入闸门。
         */
        this.catalog.rememberForDisk?.(this.syncCatalogEntries())
        return true
      })
      if (this.remoteModels !== undefined
        && isCatalogFresh(this.catalogAt, this.options.now?.() ?? Date.now())) {
        return this.remoteModels
      }
    }
    return this.product.fallbackModels.map(fallbackToRemote)
  }

  private inputModalitiesFor(model: RaccoonRemoteModel | undefined): readonly ('text' | 'image')[] {
    return model?.supportsImage === true ? ['text', 'image'] : ['text']
  }

  async listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    return this.catalog.listModels(_provider)
  }

  async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return this.catalog.resolveModel(provider, model, signal)
  }

  /**
   * 兼容 0.1.1-rc.2：新版 `LlmRuntime.prepareCall()` 会调用
   * `registration.adapter.prepareCall(...)`，而本仓库链接的 dsh-llm 副本
   * 基类尚未提供该方法。与其余适配器同款 shim。
   */
  async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<{ model: LlmResolvedModelInfo; stream: (options: GenerateOptions) => AsyncIterable<StreamChunk> }> {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: (options: GenerateOptions) => this.stream(options),
    }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    // 图片能力按**模型**判定。不能放宽成「总是接受」：DSH 在 LlmRuntime 里
    // 按适配器播报的 `inputModalities` 决定要不要把图片投影成文本占位符，
    // 声明支持就必须真支持。
    const imageRefs = new Map<string, unknown>()
    for (const message of options.messages) {
      if (Array.isArray(message.content)) collectImages(message.content, imageRefs)
    }
    const all = await this.loadModels()
    const entry = all.find((item) => item.id === options.model)
    let imageUrls: Map<string, string> | undefined
    if (imageRefs.size > 0) {
      if (!this.inputModalitiesFor(entry).includes('image')) {
        throw new LlmError(`raccoon: 模型 "${options.model}" 不支持图片输入`, 'UNSUPPORTED_CONTENT')
      }
      if (this.options.readImage === undefined) {
        throw new LlmError('raccoon: 图片输入需要附件服务', 'UNSUPPORTED_CONTENT')
      }
      // 保留**空 Map**（而非降级为 undefined）：图片存在但全部读取失败时，
      // 空 Map 仍会让 userContentParts 产出 [image unavailable] 占位符。
      imageUrls = new Map()
      const readImage = this.options.readImage
      for (const [id, ref] of imageRefs) {
        // ⚠️ 先试**请求版本**：这家网关按请求体字节设限（实测
        // `HTTP_413: request body exceeds 10MB`），原图直发时两张大截图
        // 就能把配额吃掉大半。拿不到（老宿主 / 拒绝投影 / 缺尺寸）就回退原图。
        const projected = await projectRequestImage(ref, {
          readImageRequest: this.options.readImageRequest,
          pixelBudget: this.product.imagePixelBudget,
          maxBytes: this.product.imageMaxBytes,
        })
        const image = projected ?? await readImage(ref)
        if (image === undefined) continue
        imageUrls.set(id, `data:${image.mediaType};base64,${Buffer.from(image.data).toString('base64')}`)
      }
    }

    // 1. 取凭据（过期则先续期）
    let credential = await this.options.resolveCredential(options.model, options.sessionId)
    if (credential === undefined || isRaccoonExpired(credential)) {
      await this.options.refresh()
      credential = await this.options.resolveCredential(options.model, options.sessionId)
    }
    if (credential === undefined || credential.access_token.length === 0) {
      throw new LlmError('raccoon: no usable credential; log in first', 'MISSING_CREDENTIAL')
    }
    /**
     * ★★★ **IAM 业务会话确认**（issue #147，本入口最关键）。
     *
     * 2026-11-14 起扫码登录换回的是 **IAM 令牌**，它不能直接调业务 API ——
     * 不先打 `POST /api/web/auth/v1/iam/confirm`，`chat/completions` 会回
     * `400 {"code":200901,"message":"iam_confirm_required"}`，用户看到的是
     * 「登录成功但**完全没法发消息**」。
     *
     * ⚠️ **忽略返回值**：确认失败时下面那次对话请求会拿到 `200901` + `details`，
     *    那个错误比这里编的准（issue 报告里也是这么建议的）。
     * ⚠️ 幂等：按 `access_token` 去重 ⇒ 轮换到新号 / 续期后 token 变化会自动重新确认，
     *    而同一令牌只发一次。
     * ⚠️ 放在**凭据解析之后**（不是之前）：它需要 `access_token`。
     */
    await ensureRaccoonSessionConfirmed(
      this.product, credential, this.options.fetchImpl ?? fetch, options.signal,
    )
    /**
     * 当前请求实际使用的账号 id（请求级轮换的记账键）。
     *
     * ⚠️ 语义与 buddy 的 `currentAccountId` 同款：凭据来自池时按
     * `findAccountIdByCredential` 反查；来自单凭据兜底（池空/旧安装）时
     * 保持空串——此时轮换自然失效（没有池就没有「下一个号」），行为与
     * 旧版一致，不会误标。
     */
    let activeAccountId = ''
    if (this.options.accountPool) {
      try {
        // 第二参是「凭据唯一标识」字段值（raccoon 用 access_token，与 buddy 系同键）。
        activeAccountId = await this.options.accountPool.findAccountIdByCredential(
          this.product.id, credential.access_token,
        ) ?? ''
      } catch { /* 反查失败不阻断主路径：轮换退化为「不标记」 */ }
    }

    const messages = serializeMessages(options.messages, imageUrls)

    /**
     * 前置 system 消息（若有）。
     *
     * ⚠️ 必须**先拼再放进对象**，不要在对象字面量里写两次 `messages` ——
     * 后者依赖「后面的键覆盖前面」这一隐式行为，读者极易误判成漏了 system。
     */
    const wireMessages = options.system !== undefined && options.system.length > 0
      ? [{ role: 'system', content: options.system }, ...messages]
      : messages

    /**
     * 思考档位 → `extra_body` 内容。
     *
     * ⚠️ 在 `buildBody` **之外**算一次：`buildBody` 会在重试时被多次调用，
     * 每次重算虽无害但没必要。
     *
     * ⚠️ **会话自动命名（`purpose: 'session-title'`）必须关闭思考**（issue
     * IKKVDH）：DSH 用 **64 token** 发标题请求且**不传 `reasoningEffort`**，
     * 而宿主会把本模型的默认档（本家恒为 `'on'`）注入进来
     * （`effective = requested ?? reasoning.defaultEffort`）。照常开思考时实测
     * 均值约 222 个思考 token，必然顶穿 64 ⇒ 正文 0 字符、
     * `finish_reason:'length'` ⇒ DSH 直接拒绝、标题永远停在 fallback。
     *
     * 本家的档位表是**恒声明的两档**（`on`/`off`，与模型无关，见
     * `raccoon-product.ts`）⇒ 任何模型都**关得掉**，故不需要抬预算。
     */
    /** ★ 该模型真实声明的档位能力（目录未就绪时 undefined）。 */
    const optionsModelThinking = this.thinkingCapFor(options.model)
    const titlePlan = planSessionTitleThinking({
      purpose: options.purpose,
      requestedEffort: options.reasoningEffort === undefined ? undefined : String(options.reasoningEffort),
      /** ⚠️ 按该模型真实能力表；目录缺席时才用兜底常量。 */
      declaredEfforts: optionsModelThinking?.supported === true
        ? [...optionsModelThinking.canDisable ? [RACCOON_EFFORT_OFF] : [], ...optionsModelThinking.levels.map((level) => level.value)]
        : RACCOON_REASONING_EFFORTS,
      maxTokens: options.maxTokens,
    })
    /**
     * 思考档位 → 官方 wire 的**顶层** `raccoon_thinking_level`（2026-12-09 抓包实测）。
     *
     * ⚠️⚠️ **这是本家最容易被写错的一处**：插件原先把 `thinking:{type}` 放进
     * `extra_body`，而官方是**顶层** `raccoon_thinking_level: 'level_N'`。实测：
     *
     * | 形状 | 结果 |
     * |---|---|
     * | `extra_body.raccoon_thinking_level` | **HTTP 400 `param raccoon_thinking_level invalid`** |
     * | 顶层 `raccoon_thinking_level: 'level_5'` | 200，`reasoning_tokens` 0 → **574** |
     *
     * ⇒ 老写法（含 `extra_body.thinking:{type}`）**从未生效过**。
     */
    const thinkingLevel = raccoonWireThinkingLevel(titlePlan.effort, optionsModelThinking)
    // ⚠️ **请求体这一腿也必须夹**（issue IKS1L5）：`titlePlan.maxTokens` 对非标题
    // 请求是原样透传调用方的 `maxTokens` 的（用户 / OpenAI 兼容网关都能塞 999999），
    // 上游会把整轮打成 400 且该 model group 没有 fallback。
    const requestMaxTokens = clampRaccoonMaxTokens(titlePlan.maxTokens)

    /**
     * `X-RACCOON-Session-ID` / `X-RACCOON-Turn-ID`（官方每个对话请求都带）。
     *
     * - **Session**：用 DSH 的 `sessionId`（同一会话内稳定）；拿不到时用本适配器
     *   实例的固定 uuid（不要每次请求都换 —— 那会让上游看到「每句话都是新会话」）。
     * - **Turn**：**每轮一个新 uuid**（`stream()` 一次 = 一轮）；重试复用同一个，
     *   与官方「同一 turn 内 retry 不改 Turn-ID」一致。
     */
    const sessionKey = options.sessionId ?? this.fallbackSessionId
    const turnKey = randomUUID()

    /**
     * 构造请求体。
     *
     * ⚠️ **键顺序照官方抓包**：`messages → model → max_tokens → stream →
     * stream_options → tools → raccoon_thinking_level`。
     * ⚠️ 官方**不发** `temperature` / `stop` / `max_completion_tokens`
     *   （实测：官方用 `max_tokens`，不是 `max_completion_tokens`）。
     */
    const buildBody = (): string => JSON.stringify({
      messages: wireMessages,
      model: options.model,
      ...requestMaxTokens !== undefined ? { max_tokens: requestMaxTokens } : {},
      stream: true,
      /** 官方恒发：让流式响应带 usage（否则拿不到 reasoning_tokens）。 */
      stream_options: { include_usage: true },
      // ⚠️ tools 必须真的下发到请求体**顶层**：Qoder/TRAE 都因漏发而让模型
      // 在正文里臆造 XML 工具调用，harness 认不出 → 任务终止。
      ...options.tools !== undefined && options.tools.length > 0
        ? {
            tools: options.tools.map((tool) => ({
              type: 'function',
              function: {
                name: tool.name,
                ...tool.description.length > 0 ? { description: tool.description } : {},
                ...tool.parameters === undefined ? {} : { parameters: tool.parameters },
              },
            })),
          }
        : {},
      ...thinkingLevel !== undefined ? { raccoon_thinking_level: thinkingLevel } : {},
    })

    /**
     * 官方头集（内容照 2026-12-09 抓包）。
     *
     * ⚠️ 走 **全局 `fetch`** 之后的已知偏差（用户明确接受）：
     *   - `fetch` 会**多发** `accept-language: *` / `sec-fetch-mode: cors`
     *     （undici 的 fetch 层按 Fetch 规范强制添加，**源码级无法关闭**）；
     *   - `host` / `connection` / `content-length` 会被降成小写，头顺序不保证；
     *   - `Host` 交给 `fetch` 从 URL 推导，不再手填。
     *
     * ⚠️ 中文头值必须用 **latin1 承载**（`Buffer.from(s,'utf8').toString('latin1')`）：
     *   直接传中文会抛 `Cannot convert argument to a ByteString`。
     *   实测承载后线上字节正确。**本函数有中文值**：`X-RACCOON-Title`
     *   取的是用户提问原文（中文），必须走这条承载。
     *
     * ⚠️ 官方**从不发** `X-Org-Code`（两次抓包 167+452 条里 0 次）与
     *   `X-Raccoon-Language` ⇒ 前者仅在确有组织码时补上，后者整条删除。
     */
    const wireHeaders = (): Record<string, string> => {
      const I = RACCOON_CHAT_IDENTITY
      /**
       * ★ 官方第 17 个头 `X-RACCOON-Title`。
       * ⚠️ 取的是**本轮提问前 20 字**（用户要求）⇒ 逐轮变化，
       *    与官方「会话标题」语义不同，已在 `raccoonTurnTitle` 里说明。
       * ⚠️ 中文必须走 **latin1 承载**：`fetch` 的头值是 ByteString，
       *    直接传中文会抛 `Cannot convert argument to a ByteString`。
       */
      const title = raccoonTurnTitle(options.messages, { maxWidth: RACCOON_TITLE_MAX_WIDTH })
      const headers: Record<string, string> = {
        'Accept-Encoding': I.acceptEncoding,
        Connection: I.connection,
        Accept: I.accept,
        'Content-Type': I.contentType,
        'User-Agent': I.userAgent,
        'X-Stainless-Lang': I.stainlessLang,
        'X-Stainless-Package-Version': I.stainlessPackageVersion,
        'X-Stainless-OS': I.stainlessOs,
        'X-Stainless-Arch': I.stainlessArch,
        'X-Stainless-Runtime': I.stainlessRuntime,
        'X-Stainless-Runtime-Version': I.stainlessRuntimeVersion,
        Authorization: `Bearer ${credential?.access_token ?? ''}`,
        'X-Stainless-Async': I.stainlessAsync,
        'X-RACCOON-Session-ID': sessionKey,
        'X-RACCOON-Turn-ID': turnKey,
        ...(title === undefined ? {} : { 'X-RACCOON-Title': Buffer.from(title, 'utf8').toString('latin1') }),
        'x-client-name': I.clientName,
        'x-client-platform': I.clientPlatform,
        'x-client-version': I.clientVersion,
        'x-client-os-version': raccoonOsVersion(),
        'x-client-channel': I.clientChannel,
        'X-Stainless-Raw-Response': I.stainlessRawResponse,
        'x-stainless-retry-count': I.stainlessRetryCount,
        'x-stainless-read-timeout': I.stainlessReadTimeout,
      }
      const orgCode = credential?.office_identity ?? ''
      if (orgCode.length > 0 && orgCode !== 'personal') headers['X-Org-Code'] = orgCode
      return headers
    }

    /** 发送一次 chat 请求（**全局 `fetch`**，与其余 provider 一致）。 */
    const send = async (): Promise<Response> => {
      try {
        return await this.fetchImpl(
          `${this.product.apiBase}${this.product.llmApiPrefix}/chat/completions`,
          {
            method: 'POST',
            headers: wireHeaders(),
            body: buildBody(),
            ...options.signal === undefined ? {} : { signal: options.signal },
          },
        )
      } catch (error) {
        if (options.signal?.aborted) throw error
        if (isTransportError(error)) {
          throw new LlmError(
            `raccoon: transport error: ${error instanceof Error ? error.message : String(error)}`,
            'TRANSPORT',
            { cause: error as Error },
          )
        }
        throw error
      }
    }

    let response = await send()
    // 401/403 时续期一次并重试（raccoon 有 refresh_token 轮换）。
    if (response.status === 401 || response.status === 403) {
      await this.options.refresh()
      const refreshed = await this.options.resolveCredential(options.model, options.sessionId)
      if (refreshed === undefined || refreshed.access_token.length === 0) {
        throw new LlmError('raccoon: credential expired and refresh failed', 'AUTH', { status: response.status })
      }
      credential = refreshed
      /**
       * ★★★ **续期换了 token ⇒ 必须对新令牌重新确认**（2026-11-23，正向审计④）。
       *
       * 第一版只在 `stream()` 入口确认一次。但**续期会换 `access_token`**
       *（`refresh_token` 轮换）⇒ 新令牌没确认过 ⇒ 接下来这次重发仍然 `200901`。
       *
       * ⚠️ 我的第一版 commit 写「含轮换到新号时的补确认」——**那句话对这个入口不实**，
       *    审计实测：`iam/confirm` 只对 A 号发过，续期/换号后的 B 号**从未确认**。
       */
      await ensureRaccoonSessionConfirmed(
      this.product, credential, this.options.fetchImpl ?? fetch, options.signal,
    )
      // ⚠️ **必须跟着重新反查账号 id**（PR !71 审计发现）：`resolveCredential`
      // 是「池优先」的（`src/index.ts` 的 raccoon 分支先 `getAvailableAccount`
      // 再回退单凭据 ref），而 `refresh()` 续期的是**默认单凭据 ref**。
      // ⇒ 续期后取回的凭据**可能属于另一个账号**，但 `activeAccountId` 还停在
      // 刷新前的那个号上。
      // 后果（实测可复现）：A 的 token 过期 → 刷新后拿到 B 的凭据 → B 随后
      // 返回额度耗尽，而冷却标记却**记在 A 头上** ⇒ 没耗尽的 A 被封 24h，
      // 真该封的 B 下次仍被选中（本段要修的「卡死在一个号上」照旧）。
      // 这与 AGENTS.md 记的 Qoder「标记用了会变的回调导致标错账号」同型。
      if (this.options.accountPool) {
        try {
          activeAccountId = await this.options.accountPool.findAccountIdByCredential(
            this.product.id, refreshed.access_token,
          ) ?? ''
        } catch { /* 反查失败不阻断主路径：轮换退化为「不标记」 */ }
      }
      response = await send()
    }

    if (!response.ok) {
      let errorText = await response.text().catch(() => '')
      let status = response.status
      /**
       * 请求级账号轮换（2026-10-05，用户报障「余额用完一个号就卡死」）。
       *
       * ## 为什么必须有这一段
       *
       * `resolveCredential` 从池里取号按**手动顺序**（`getAvailableAccount`
       * 的既有语义），失败类别不写标记时，下次请求取回的**仍是同一个号**。
       * 首号余额耗尽（`14018 Credits exhausted`）→ 错误抛给 harness →
       * 下次请求还是它 ⇒ 用户看到的是「卡死在一个号上」，池里其余账号
       * 完好却永远轮不到。
       *
       * ## 语义对齐 buddy（本项目无感换号的基准实现）
       *
       * - **可换号**的失败类别：余额/额度耗尽（14018 / Credits / quota /
       *   积分不足等）、限流（429）、认证（401/403——单号凭据失效时池里
       *   可能有别的好号）；**非额度且非限流**（400 参数错等）换号无益，
       *   按原错误抛（避免把「请求本身有问题」吞成「均不可用」）。
       * - **每个账号只试一次**：`tried` 传给 `getAvailableAccount`——不排除
       *   会拿回同一个号（池排序不因失败而变），换号形同虚设。
       * - **只有配额 / 限流类才写冷却**（`recordsRaccoonRateLimit`）：
       *   认证类（401/403）**只换号、绝不写标记** —— 详见
       *   {@link RaccoonFailureClass} 记的 2026-10-06 全池被封事故。
       * - **全部试完才报错**，且带**最后一次**的真实原因——笼统的
       *   「所有账号均不可用」会丢掉服务端真正说的东西（buddy 上同款教训）。
       * - **冷却时长按类别**：`quota` 记 24 小时（日配额；无可靠重置字段，
       *   与 trae 4008 同形）、`rate` 记 1 小时。
       */
      let failureClass = classifyRaccoonFailure(errorText, status)
      const accountPool = this.options.accountPool
      if (accountPool && rotatesRaccoonAccount(failureClass)) {
        const tried = new Set<string>()
        if (activeAccountId) tried.add(activeAccountId)
        const markCurrentAccount = async (): Promise<void> => {
          // 每次失败后立即记账，包括轮换预算用尽的最后一个账号。
          // 认证错误只换号，不写模型冷却。
          if (!activeAccountId || !recordsRaccoonRateLimit(failureClass)) return
          await accountPool.updateModelRateLimit(
            activeAccountId,
            options.model,
            Date.now() + (failureClass === 'rate'
              ? RACCOON_RATE_LIMIT_COOLDOWN_MS
              : RACCOON_QUOTA_COOLDOWN_MS),
          )
        }
        await markCurrentAccount()
        const maxRotate = RACCOON_MAX_ROTATE - 1
        for (let round = 0; round < maxRotate; round++) {
          const next = await accountPool.getAvailableAccount<RaccoonCredential>(
            this.product.id, options.model, tried,
          )
          if (!next || tried.has(next.entry.id)) break
          tried.add(next.entry.id)
          credential = next.credential
          // ★ 换成**另一个账号** ⇒ 它的令牌从没确认过（见上一条同因）。
          await ensureRaccoonSessionConfirmed(
      this.product, credential, this.options.fetchImpl ?? fetch, options.signal,
    )
          activeAccountId = next.entry.id
          response = await send()
          if (response.ok) {
            // ⚠️ 业务失败也可能以 HTTP 200 + SSE 内嵌错误帧返回（既有说明见下）。
            yield* consumeOpenAiSse(response, { signal: options.signal }, {
              label: 'raccoon',
              firstTokenTimeoutMs: resolveFirstTokenTimeoutMs(),
              chunkTimeoutMs: resolveChunkTimeoutMs(),
              ...options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens },
            })
            return
          }
          errorText = await response.text().catch(() => '')
          status = response.status
          failureClass = classifyRaccoonFailure(errorText, status)
          await markCurrentAccount()
          if (failureClass === 'other') {
            // 新账号失败但不是可换号类别：按原错误分类抛出（buddy 同款）。
            throw abortLikeOrNormal(errorText, status)
          }
        }
        throw new LlmError(
          `raccoon: 模型 ${options.model} 所有账号均不可用（${errorDetail(errorText)}）`,
          failureClass === 'rate' ? 'RATE_LIMIT'
            : failureClass === 'auth' ? 'AUTH'
              // ⚠️ 上游故障用 UPSTREAM（不在宿主可重试集合里 ⇒ 不被白重试 5 次；
              //    也不是假原因 QUOTA_EXCEEDED）。详细理由见 loomy 同位置的注释。
              : failureClass === 'upstream' ? 'UPSTREAM'
                : 'QUOTA_EXCEEDED',
          { status },
        )
      }
      throw abortLikeOrNormal(errorText, status)
    }

    // ⚠️ 业务失败也可能以 HTTP 200 + SSE 内嵌错误帧返回，由 consumeOpenAiSse 处理。
    yield* consumeOpenAiSse(response, { signal: options.signal }, {
      label: 'raccoon',
      firstTokenTimeoutMs: resolveFirstTokenTimeoutMs(),
      chunkTimeoutMs: resolveChunkTimeoutMs(),
      ...options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens },
    })
  }
}

/** 首 token 超时（毫秒）；可用环境变量覆盖（与其余适配器同约定）。 */
function resolveFirstTokenTimeoutMs(): number {
  const raw = Number(process.env.DSH_RACCOON_FIRST_TOKEN_TIMEOUT_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 120_000
}

/** chunk 间隔超时（毫秒）。 */
function resolveChunkTimeoutMs(): number {
  const raw = Number(process.env.DSH_RACCOON_CHUNK_TIMEOUT_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 120_000
}

/**
 * 在 `ctx.llm` 上注册 raccoon provider 路由与适配器。
 *
 * 返回适配器实例：Jet Hub「显示列表」需要 `listAllModels()`
 * （不受黑名单影响、带最终展示名）。`ctx.llm` 不透传自定义方法，
 * 故须由调用方持有引用并在 `index.ts` 的 `modelAdapters` 里登记。
 */
export function registerRaccoonLlm(ctx: Context, options: RaccoonAdapterOptions): RaccoonAdapter {
  const product = options.product ?? RACCOON
  const adapter = new RaccoonAdapter({
    ...options,
    // ⚠️ 注入**唯一**的广播实现（`src/catalog-broadcast.ts`），不要在这里
    // 另写一份 emit —— 两份实现必然漂移（issue IKJVTF 的缺陷① 就是「十处全漏」）。
    onCatalogLoaded: () => broadcastCatalogChanged(ctx),
  })
  registerAdapterIdempotent(ctx.llm, [product.id], adapter)
  return adapter
}
