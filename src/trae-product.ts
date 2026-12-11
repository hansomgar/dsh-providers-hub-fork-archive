/**
 * TRAE（字节跳动 TRAE IDE）产品配置。
 *
 * ## 数据来源
 *
 * 基于对 `E:\Workplace\APP\Golang\trae2api` 的逆向分析（2026-08），
 * 以及上游项目 `Sliverkiss/traework2api` 的实测结果。
 *
 * - API 端点：`trae2api/internal/upstream/constants.go`（实测可用的 SOLO 免费通道）；
 * - 客户端常量：同一文件，版本号 `0.1.52` / `20260811` 为实测可获取 glm-5.3 的最低版本；
 * - 兜底模型表：`trae2api/internal/server/handler.go:247-280` 的 staticModels；
 * - 登录 URL 格式：`trae2api/internal/server/login.go` 的 `BuildLoginURL`。
 *
 * ## 为什么是独立接口而非复用 BuddyProduct/LobsteraiProduct
 *
 * TRAE 与二者都不同源：
 * - 与 BuddyProduct 差异：认证用 ExchangeToken（轮换 refreshToken）而非 external-link 轮询；
 *   请求头用 `Cloud-IDE-JWT` 而非 `Bearer`；chat 端点需要 payload 格式转换；
 *   SSE 格式自定（非 OpenAI 标准），需独立解析。
 * - 与 LobsteraiProduct 差异：chat 端点使用 POST + JSON body + 自定义 SSE；
 *   认证协议不同（OAuth code + ExchangeToken，non-localhost 可回调）；
 *   凭据中需持久化 machine_id/device_id 等设备指纹。
 *
 * 因此这里定义**平行**的 `TraeProduct`：共用的是架构模式（产品差异收敛到单一真相源），
 * 不是那个类型。
 */

/**
 * 兜底模型目录中的一个条目（对齐 Go 端 staticModels 格式）。
 *
 * 数据来源：`handler.go:247-280`（2026-08 实测快照）。
 * 远端 `batch_get_detail_param` 拉取失败时用此表回退。
 *
 * ⚠️ **数值是估值**（采信实测主流值 `contextWindow=200000`），远端可用时
 * **完全采信远端**的 `context_window_tokens` 与 `max_tokens`。旧的 `131072` /
 * `maxOutputTokens: 128000` 是 2026-08 的估值，已被实测推翻（见 `AGENTS.md`）。
 */
export interface TraeFallbackModel {
  id: string
  name: string
  contextWindow: number
  /** 已知的上游内部/隐藏条目（远端不可用时也不该出现在目录里）。 */
  isHidden?: boolean
  /**
   * ★ **思考强度档位（静态兜底）**，2026-12-03 按上游真实返回值固化。
   *
   * ## 为什么需要它
   *
   * 档位本来**完全动态**（上游 `reasoning_effort_config` → `readReasoningEffortConfig`），
   * 但 `reasoningFor()` 只查 `remoteMeta`：
   *
   * ```ts
   * const config = this.remoteMeta.get(model)?.reasoningConfig
   * if (config === undefined) return undefined   // ← 冷启动/离线时档位全没了
   * ```
   *
   * ⇒ **冷缓存（首屏还没拉到目录）或离线**时，所有模型的思考强度选择器**消失**，
   *   用户看到「这个模型不支持思考」。这与 `contextWindow` / `maxTokens` 走
   *   兜底表是同一个缺口 —— 本字段就是补这一格。
   *
   * ## 数据来源（真机快照，2026-12-03）
   *
   * 拉 `batch_get_detail_param` 全量目录（609 条），取 `parseTraeBatchModelList`
   * 的产物里带 `reasoningConfig` 的 **22 个模型**逐条落表。
   *
   * ⚠️ **`options` 的顺序 = 强度序（弱 → 强）**，与宿主 `reasoning.efforts` 的
   *   展示约定一致。上游给的就是 `light → high → extra_high`，不要重排。
   *
   * ⚠️ **`supportThinking: false` 的模型也要落表**（`Doubao-Seed-Evolving` /
   *   `mimo-v2.6-flash` / `mimo-v2.6-pro` / `minimax-m3` / `multimodal_image_kimi-k2.5`）：
   *   它们的意思是「上游明确说不支持思考」，与「我们不知道」是**两件事** ——
   *   落表后 `reasoningFor` 会正确返回 `undefined`（不画选择器），
   *   而不落表也返回 `undefined`，两者在界面上同形但**语义不同**。
   *   ⚠️ 这正是「不知道 ≠ 明确没有」那条纪律：将来上游改成支持思考时，
   *      有表项才看得出「是我们没更新」还是「上游就没给」。
   *
   * ⚠️ **本表必然腐坏**（上游随时改档位）—— 它只在**远端不可用**时生效，
   *   远端可用时逐字节以远端为准（见 `reasoningFor` 的三级查找）。
   */
  reasoning?: TraeFallbackReasoning
}

/**
 * ★ 静态兜底表里的思考强度声明（2026-12-03 真机快照）。
 *
 * 形状与 `TraeReasoningConfig` **逐字同构**，但不复用那个类型是为了让
 * 「兜底表的数据」与「上游解析的产物」在类型层面可分（后者带更多上游痕迹）。
 */
export interface TraeFallbackReasoning {
  /** 档位 id 列表，**顺序 = 强度序（弱 → 强）**。 */
  options: readonly string[]
  /** 上游自己选的默认档。 */
  defaultLevel?: string
  /** 上游声明是否支持思考。`false` ⇒ 不画选择器。 */
  supportThinking?: boolean
}

/**
 * TRAE 产品配置。
 *
 * 与 `LobsteraiProduct` / `BuddyProduct` 平行，字段全部为 TRAE 实际需要的。
 */
export interface TraeProduct {
  /** provider 标识：注册到 `ctx.llm` 的路由名，也是账号列表的 provider 字段值。 */
  id: 'trae'
  /** 设置页 / 模型选择器展示名。 */
  displayName: string
  /** 上游 API 基址（Agent 服务：对话 + 模型列表）。 */
  agentHost: string
  /** 签到/积分/Ug 基址。 */
  ugHost: string
  /** OAuth/认证基址（ExchangeToken / GetUserInfo）。 */
  oauthHost: string
  /** 登录门户基址。 */
  consoleHost: string
  /** 客户端 ID（OAuth2 的 client_id）。 */
  clientId: string
  /** App ID（请求头 X-App-Id）。 */
  appId: string
  /**
   * IDE 版本号（控制模型可用性：0.1.52 才能用 glm-5.3）。
   *
   * 版本号是「模型可用的准入条件」—— 上游按 `X-Ide-Version` / `X-App-Version-Code`
   * 决定哪些模型可以返回，版本过低时 glm-5.3 等新模型会报 `4001 param is invalid`。
   */
  ideVersion: string
  /** IDE 版本号代码（日期式，如 `20260811`）。 */
  ideVersionCode: string
  /** 设备品牌（请求头 X-Device-Brand）。 */
  deviceBrand: string
  /** 操作系统版本（请求头 X-OS-Version）。 */
  osVersion: string
  /**
   * **默认**对话通道（`function`），模型未标明所属通道时使用。
   *
   * ⚠️ 它不是「唯一的通道」——各通道模型集不同，真正的通道归属由远端目录
   * 的每条 `function` 决定（见 {@link channels}）。
   */
  function: string
  /**
   * **可调用通道白名单**，**顺序即优先级**。
   *
   * 真实 CN IDE 用 `batch_get_detail_param` 一次查 22 个 function，每个
   * function 各自一套模型目录；同一条目在不同通道的可用性（`is_custom_model`
   * / `is_invisible_to_user` / `config_switch`）**可以不同**，而且
   * **模型只在列出它的通道里可调用**（发错通道 → 流内错误码）。
   *
   * ⚠️ **本表是白名单，不只是排序表**（Issue IKJOZ7）：上游下发的 22 个
   * function 里，**只有一部分**在本插件的推理端点
   * （`/api/agent/v3/llm_utils_chat`）下真正可调用。此前实现让 `parseTraeBatchModelList`
   * 「目录声明了什么通道就照着发什么通道」，于是 38 条目录里有 **19 条（50%）**
   * 带着不可调用的 `function`（`chat` / `builder` / `inline_chat` / `git_ai` …），
   * 用户一选中就稳定失败 —— 而报错文案（`the model is unknown` /
   * `param is invalid`）指向**模型**，极易误判成「这个模型坏了」。
   *
   * 逐通道实测（2026-10-04，真实凭据，每个 function 各发一次最小请求；
   * 脚本 `scripts/probe-trae-channel-callable.mjs`）：
   *
   * | 结果 | function |
   * |---|---|
   * | ✅ 可调用（**本表内容，15 个**） | `solo_agent` / `solo_work_lite` / `solo_agent_remote` / `solo_work_remote` / `solo_agent_lite` / `solo_design_lite` / `solo_design_remote` / `solo_coder` / `chat_v3` / `builder_v3` / `git_ai` / `code_reviewer` / `code_review_summary` / `multimodal` / `system_diagnosis` |
   * | ❌ 稳定被拒 | `chat`（`code=4023 the model is unknown`）/ `builder`（`4001 param is invalid`）/ `inline_chat`（`3003 model service is unavailable`） |
   * | ⚪️ 目录恒空 | `ui_builder_v2` / `solo_builder` / `custom_agent_generation` / `utils` |
   *
   * ⚠️ 与 issue 原文的两处差异（都以上表实测为准，别照抄 issue 的推测）：
   * - **`chat_v3` 是可调用的**，不要与 `chat` 混为一谈（issue 把二者并列怀疑）；
   * - **`solo_coder` 首测超时、复测 4/4 成功** ⇒ 归为可调用；其独有模型
   *   （`minimax-m2.7` 等）因此得以保留。
   *
   * ⚠️ **顺序即优先级**：同一模型被多个白名单通道列出时，取更靠前者
   * （见 `parseTraeBatchModelList` 的规则 2）。`solo_agent` 排首位是对齐官方
   * Auto Mode 选择器；`solo_work_lite` 紧随其后以保既有模型的通道尽量不变。
   * 专用通道（`multimodal` / `git_ai` / `code_reviewer` …）排末尾：只有当某个
   * 模型**不在**任何通用通道里时，才会落到它们上面（如
   * `multimodal_image_kimi-k2.5`）。
   *
   * 可用 `DSH_TRAE_CHANNELS`（逗号分隔）覆盖以试验其它通道 —— ⚠️ 覆盖的是
   * **整张白名单**，写错即过滤掉全部模型（这是有意的：宁可空目录，也不要
   * 再让不可调用的通道流出去）。
   */
  channels: readonly string[]
  /**
   * 远端不可用时的兜底输出上限（`max_tokens`）。
   *
   * 实测主流模型在远端声明的即为此值；远端可用时**以远端为准**。
   * 不放进 `fallbackModels` 逐条声明是因为各模型真实值并不一致
   * （4000 ~ 384000），逐条填只会编造出更细的假数据。
   */
  fallbackMaxOutputTokens?: number
  /**
   * 是否启用 **Max 模式**（1M 上下文）。**默认开启**，显式设 `DSH_TRAE_MAX_MODE=0` 关闭。
   *
   * 默认开的原因（用户要求）：上下文应当用**最大的那一档**。开启后只有远端
   * `display_config.max_mode === true` 的模型才会走 1M —— 未标记的模型即便
   * 开关为开也仍走常规 `dev`(200K)，见 `TraeAdapter.maxModeFor`，所以开启
   * 不会让任何模型失败。
   *
   * ⚠️ Max 会话向 1M 窗口里塞入远超常规的上下文，**计费倍率与常规会话不同**
   * （远端按 `strategy=max` 单独计价）。需要省额度时设 `DSH_TRAE_MAX_MODE=0`。
   *
   * 与 `Trae2api-cn` 的 `TRAE_REMOTE_MAX_MODE` 同名（但那边默认 `0`，本插件
   * 按用户要求改为默认开）。
   */
  maxMode?: boolean
  /**
   * Max 模式白名单（逗号分隔，`DSH_TRAE_MAX_MODELS`）。留空 = 所有
   * `max_mode=true` 的模型都生效；含 `*` 亦表示全部。
   *
   * 对齐 `Trae2api-cn` 的 `TRAE_REMOTE_MAX_MODELS`。
   */
  maxModeModels?: readonly string[]
  /**
   * @deprecated **不再生效**。`is_invisible_to_user` 过滤已移至
   * `parseTraeBatchModelList` 作为硬性过滤执行，不再由本开关控制。保留字段
   * 仅为避免破坏现有 profile 配置中显式设置了该值的用户。
   */
  hideInternalModels?: boolean
  /**
   * 登录 URL 的 `plugin_version` 参数（**不是** IDE 版本号）。
   *
   * 实测值 `2.3.62834`（`login.sh:54`）—— 与 `ideVersion` 是两个独立字段：
   * 前者是登录门户认的插件版本，后者是 chat 端点的模型准入版本。
   */
  pluginVersion: string
  /** 默认凭据 ref（无账号池时的单凭据回退）。 */
  defaultCredentialRef: string
  /** User-Agent。 */
  userAgent: string
  /** 远端模型列表不可用时的兜底模型目录。 */
  fallbackModels: readonly TraeFallbackModel[]
  /**
   * 单张请求图片的像素预算。**当前刻意不赋值** —— 见下。
   *
   * ## ⚠️ 这里为什么是「声明了但不赋值」
   *
   * TRAE 撞的是**请求体体积**（不是腾讯系那道图片 token 预算）：Gitee issue
   * IKKX0T 的独立实测给出边界 **`(21, 24]` 张** 2560×1600 原图，
   * 形态是流内 `code=4006 content is too large for AI to understand`。
   *
   * 但**本仓库尚未用自己的账号与 fixture 复测过这个边界**，而 issue 的 fixture
   * 是 3.45 MiB/张、本仓库的是 2.87 MiB/张 —— **量纲不同，不能直接套用**。
   * 按本仓库既定规矩（「拿不到阈值就不定值」「别为了统一塞一个猜出来的预算」），
   * 定值前必须先复测：`pnpm test:e2e:image-bisect`
   * （`tests/e2e/image-limit-bisect.e2e.spec.ts`，会二分到 ≤3 张并打印
   * 「张数 → 请求体 MiB」的换算）。
   *
   * ⚠️ **不要**照抄别家的 1 MiB：那个值是按**各自实测边界**推出来的
   * （见 `src/image-budget.ts` 的算术），照抄等于把一个没验证的猜测写进产品配置。
   * ⚠️ 也**不要**因为「字段存在但没人用」就删掉它 —— 它是复测后定值的落点，
   * 且与其余按体积设限的家形状一致（`LoomyProduct` 有同名字段）。
   */
  imagePixelBudget?: number
  /**
   * 单张请求图片的**编码字节目标**（base64 展开前）。**当前刻意不赋值** —— 理由同上。
   *
   * ⚠️ 复测出边界后**必须显式赋值**（不能靠 `requestImageTargetFor` 的默认参数兜底）：
   * 那个默认是 2 MiB，为腾讯系的**图片 token 预算**准备的，而 TRAE 撞的是体积 ——
   * 同款缺陷与后果（越过上游硬限）见 `src/image-budget.ts` 的
   * `DEFAULT_BODY_LIMITED_IMAGE_MAX_BYTES` 与 `tests/unit/image-budget.spec.ts`
   * 的「按体积设限的家必须显式给 imageMaxBytes」段。
   */
  imageMaxBytes?: number
}

/** 上游 API 基址（Agent 服务）。 */
export const TRAE_AGENT_HOST = 'https://trae-api-cn.mchost.guru'
/** 签到/积分/Ug 基址。 */
export const TRAE_UG_HOST = 'https://api.trae.cn'
/** OAuth/认证基址。 */
export const TRAE_OAUTH_HOST = 'https://api.trae.com.cn'
/** 登录门户基址。 */
export const TRAE_CONSOLE_HOST = 'https://www.trae.cn'

/**
 * 兜底模型目录（32 个，对齐 Go 端 staticModels）。
 *
 * 来源：`handler.go:247-280`，2026-08 实测快照。
 * 顺序照抄 Go 端，不重排。远端可用时完全采信远端，本表只在远端整体失败时顶替。
 */
const TRAE_FALLBACK_MODELS: readonly TraeFallbackModel[] = [
  { id: 'code-review-judge', name: 'DeepSeek-V3.1-Terminus', contextWindow: 112_000 },
  { id: 'deepseek-V3', name: 'DeepSeek-V3', contextWindow: 34_096 },
  { id: 'deepseek-V3.1', name: 'DeepSeek-V3.1-Terminus', contextWindow: 136_192 },
  { id: 'DeepSeek-V4-Flash', name: 'DeepSeek-V4-Flash', contextWindow: 200_000 },
  { id: 'DeepSeek-V4-Pro', name: 'DeepSeek-V4-Pro', contextWindow: 200_000 },
  { id: 'DeepSeek-V4-Pro-Official', name: 'DeepSeek-V4-Pro', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'doubao-2.0-mini', name: 'doubao-2.0-mini', contextWindow: 34_096 },
  { id: 'Doubao-Seed-2.0-Code', name: 'Doubao-Seed-2.0-Code', contextWindow: 184_000 },
  { id: 'Doubao-Seed-2.1-Pro', name: 'Seed-2.1-Pro-0915', contextWindow: 256_000, reasoning: { options: ['light', 'high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'Doubao-Seed-2.1-Turbo', name: 'Seed-2.1-Turbo', contextWindow: 256_000, reasoning: { options: ['light', 'high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'Doubao-Seed-Code', name: 'Seed-Code', contextWindow: 256_000, reasoning: { options: ['light', 'high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'Doubao-Seed-Evolving', name: 'Seed-Evolving', contextWindow: 256_000, reasoning: { options: [], supportThinking: false } },
  { id: 'glm-4.7', name: 'GLM-4.7', contextWindow: 116_000 },
  { id: 'glm-5', name: 'GLM-5', contextWindow: 200_000 },
  { id: 'glm-5.1', name: 'GLM-5.1', contextWindow: 200_000 },
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'glm-5.3-flashx', name: 'GLM-5.3-FlashX', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'glm-5.4', name: 'GLM-5.4', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'glm-5v-turbo', name: 'GLM-5V-Turbo', contextWindow: 200_000 },
  { id: 'kimi-k2.5', name: 'Kimi-K2.5', contextWindow: 200_000 },
  { id: 'kimi-k2.6', name: 'Kimi-K2.6', contextWindow: 200_000 },
  { id: 'kimi-k3', name: 'Kimi-K3', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'kimi-k3.1-pro', name: 'Kimi-K3.1-Pro', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi-K3.1-Pro-Highspeed', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'mimo-v2.6-flash', name: 'MiMo-V2.6-Flash', contextWindow: 200_000, reasoning: { options: [], supportThinking: false } },
  { id: 'mimo-v2.6-pro', name: 'MiMo-V2.6-Pro', contextWindow: 200_000, reasoning: { options: [], supportThinking: false } },
  { id: 'minimax-m2.7', name: 'MiniMax-M2.7', contextWindow: 116_000 },
  { id: 'minimax-m3', name: 'MiniMax-M3', contextWindow: 200_000, reasoning: { options: [], supportThinking: false } },
  { id: 'minimax-m3.1-flash', name: 'MiniMax-M3.1-Flash', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'extra_high', supportThinking: true } },
  { id: 'multimodal_image_kimi-k2.5', name: 'Kimi-K2.5', contextWindow: 200_000, reasoning: { options: [], supportThinking: false } },
  { id: 'qwen-3.5', name: 'Qwen3.5-Plus', contextWindow: 200_000 },
  { id: 'qwen-3.6-plus', name: 'Qwen3.6-Plus', contextWindow: 116_000 },
  { id: 'qwen3.8-flash', name: 'Qwen3.8-Flash', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'qwen3.8-max', name: 'Qwen3.8-Max', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'qwen4-max', name: 'Qwen4-Max', contextWindow: 200_000, reasoning: { options: ['light', 'high', 'extra_high'], defaultLevel: 'high', supportThinking: true } },
  { id: 'step-5-preview', name: 'Step-5', contextWindow: 200_000, reasoning: { options: ['light', 'high'], defaultLevel: 'high', supportThinking: true } },
]

/**
 * **可调用通道白名单**（顺序即优先级，详见 `TraeProduct.channels` 的注释）。
 *
 * 内容来自逐通道实测（2026-10-04）：只放行在
 * `/api/agent/v3/llm_utils_chat` 下真正可调用的 15 个 function。
 * `chat` / `builder` / `inline_chat` 实测稳定被拒，**不得**放入；
 * `ui_builder_v2` / `solo_builder` / `custom_agent_generation` / `utils`
 * 目录恒空，放进来也无意义。
 *
 * 前三条是通用通道（官方 Auto Mode 用的就是它们），其余为专用通道：
 * - `solo_agent`：**首位**，对应 Auto Mode 的模型列表，包含最多的模型
 *   （实测 18 条）与 `display_contact_config` / `reasoning_effort_config`。
 * - `solo_work_lite`：本项目既有通道。⚠️ 历史注释说 `glm-5-turbo` / `sagitta`
 *   在此可用 —— 那两个模型**已从目录下架**（2026-10-04 实测不在任何通道里），
 *   该说法是过期快照，不要据此断言。
 * - `solo_agent_remote`：补上 agent 专有模型（`glm-5.1` / `kimi-k2.7-code` 等）。
 *
 * 可用 `DSH_TRAE_CHANNELS`（逗号分隔）覆盖。
 */
export const TRAE_CHANNELS: readonly string[] = resolveChannelList(
  process.env.DSH_TRAE_CHANNELS,
)

/** 解析 `DSH_TRAE_CHANNELS`；空/非法时回退默认通道列表。 */
function resolveChannelList(raw: string | undefined): readonly string[] {
  const fallback: readonly string[] = [
    // ── 通用通道（顺序即优先级）──
    'solo_agent',
    'solo_work_lite',
    'solo_agent_remote',
    'solo_work_remote',
    'solo_agent_lite',
    // ── 专用通道（只有通用通道都不含某模型时才会命中）──
    'chat_v3',
    'builder_v3',
    'solo_coder',
    'solo_design_lite',
    'solo_design_remote',
    'git_ai',
    'code_reviewer',
    'code_review_summary',
    'multimodal',
    'system_diagnosis',
  ]
  if (raw === undefined) return fallback
  const parsed = raw.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
  return parsed.length > 0 ? parsed : fallback
}

/** 解析布尔型开关环境变量；只有显式真值才算开启。 */
function isTruthyFlag(raw: string | undefined): boolean {
  if (raw === undefined) return false
  const value = raw.trim().toLowerCase()
  return value === '1' || value === 'true' || value === 'yes'
}

/**
 * 解析 `DSH_TRAE_MAX_MODE`；**默认开启**（用户要求「上下文用最大的那一档」）。
 *
 * 只有显式假值（`0` / `false` / `no` / `off`）才关闭 —— 与
 * `isTruthyFlag` 的「默认关」语义相反，故单列一个函数，不要混用。
 */
function resolveMaxModeFlag(raw: string | undefined): boolean {
  if (raw === undefined) return true
  const value = raw.trim().toLowerCase()
  return !(value === '0' || value === 'false' || value === 'no' || value === 'off')
}

/**
 * 解析 `DSH_TRAE_MAX_MODELS` 白名单。
 *
 * 留空返回 `undefined`（而非空数组）：空数组在下游是「白名单存在但什么都不匹配」
 * 的语义，会把 Max 模式**全部**关掉，与「留空 = 全部生效」相反。
 */
function resolveMaxModeModels(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) return undefined
  const parsed = raw.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
  return parsed.length > 0 ? parsed : undefined
}

/**
 * TRAE provider 配置。
 */
export const TRAE: TraeProduct = {
  id: 'trae',
  displayName: 'TRAE (字节)',
  agentHost: TRAE_AGENT_HOST,
  ugHost: TRAE_UG_HOST,
  oauthHost: TRAE_OAUTH_HOST,
  consoleHost: TRAE_CONSOLE_HOST,
  clientId: 'en1oxy7wnw8j9n',
  appId: '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
  ideVersion: '0.1.69',
  // ⚠️ version-code 门控模型目录（2026-12-11 实测）：须随官方 build 更新。
  // 20260212→111 模型（缺新模型）；20261209（官方 build 2026-12-09）→131 含全部新模型。
  ideVersionCode: '20261209',
  deviceBrand: 'Apple',
  osVersion: 'macOS 15.7.4',
  function: 'solo_work_lite',
  channels: TRAE_CHANNELS,
  fallbackMaxOutputTokens: 32_000,
  maxMode: resolveMaxModeFlag(process.env.DSH_TRAE_MAX_MODE),
  maxModeModels: resolveMaxModeModels(process.env.DSH_TRAE_MAX_MODELS),
  hideInternalModels: isTruthyFlag(process.env.DSH_TRAE_HIDE_INTERNAL),
  pluginVersion: '2.3.62834',
  defaultCredentialRef: 'TRAE_ACCESS_TOKEN',
  userAgent: 'Trae/0.1.69',
  fallbackModels: TRAE_FALLBACK_MODELS,
}
