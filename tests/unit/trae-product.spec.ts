/**
 * TRAE 产品配置单元测试。
 *
 * 重点锁住两类事实：
 * 1. 配置里的字面量与 `trae2api` 逆向结果一致（改错端点/版本号会让请求静默失败）；
 * 2. **不**含其它 product 类型的专有字段 —— 避免被误当成 BuddyProduct /
 *    LobsteraiProduct 使用（三个类型刻意是平级而非继承）。
 */

import { describe, expect, it } from 'vitest'
import {
  TRAE,
  TRAE_AGENT_HOST,
  TRAE_CONSOLE_HOST,
  TRAE_OAUTH_HOST,
  TRAE_UG_HOST,
} from '../../src/trae-product.js'

describe('TRAE 产品配置', () => {
  it('基础字段与实测值一致', () => {
    expect(TRAE).toMatchObject({
      id: 'trae',
      displayName: 'TRAE (字节)',
      defaultCredentialRef: 'TRAE_ACCESS_TOKEN',
      function: 'solo_work_lite',
    })
  })

  it('四个 host 与 trae2api/internal/upstream/constants.go 一致', () => {
    // 这些是不同区域的独立服务，混用会让请求打到错误的端点。
    expect(TRAE.agentHost).toBe('https://trae-api-cn.mchost.guru')
    expect(TRAE.ugHost).toBe('https://api.trae.cn')
    expect(TRAE.oauthHost).toBe('https://api.trae.com.cn')
    expect(TRAE.consoleHost).toBe('https://www.trae.cn')
  })

  it('导出的 host 常量与配置字段一致', () => {
    expect(TRAE_AGENT_HOST).toBe(TRAE.agentHost)
    expect(TRAE_UG_HOST).toBe(TRAE.ugHost)
    expect(TRAE_OAUTH_HOST).toBe(TRAE.oauthHost)
    expect(TRAE_CONSOLE_HOST).toBe(TRAE.consoleHost)
  })

  it('agent / ug / oauth 是三个**不同**的域名（这是关键配置差异）', () => {
    // 腾讯系登录与 API 共用一个 endpoint；TRAE 则是三套独立服务。
    const hosts = new Set([
      new URL(TRAE.agentHost).hostname,
      new URL(TRAE.ugHost).hostname,
      new URL(TRAE.oauthHost).hostname,
    ])
    expect(hosts.size).toBe(3)
  })

  it('所有 host 都是 HTTPS 且无尾斜杠（拼接路径不能出现双斜杠）', () => {
    for (const host of [TRAE.agentHost, TRAE.ugHost, TRAE.oauthHost, TRAE.consoleHost]) {
      expect(host.startsWith('https://'), host).toBe(true)
      expect(host.endsWith('/'), host).toBe(false)
    }
  })

  /**
   * ## ★★★ 版本常量已上调到 0.1.69 / 20260917（2026-12-10 方案 A）
   *
   * ### 为什么改
   *
   * 用户报障 `4011 ABNORMAL_ACCOUNT_LIMIT`（上游判客户端异常），同一账号在
   * 官方客户端正常。我们的旧身份是 `0.1.52 / 20260811`（2026-08-11，落后 4 个月），
   * 而社区活参考 magpie 在 2026-12-09 实测：
   *
   * > 同一个 `batch_get_detail_param`，**只改 `x-app-version`、`x-app-version-code`、
   * > `x-ide-version`、`x-ide-version-code` 四项**，模型列表从 88 个变成 101 个。
   *
   * ⇒ 这四个版本号**直接决定服务端是否放行**，旧值等于自报「过期客户端」。
   *
   * ### 为什么取 0.1.69 / 20260917 而不是 IDE 的 3.4.30 / 20261201
   *
   * 本渠道走的是 **SOLO 身份**（`function: solo_work_lite` + SOLO 的 chat 端点）。
   * magpie 记录：以 SOLO 身份取目录得 88 个模型，以 IDE 3.4.30 得 101 个
   * —— 换成 IDE 身份能多拿 7 个模型（Kuka-T 等），但那是一次**独立**的改动
   * （要同时换 function 与 chat 端点身份，否则 Kuka-T 会回 4001）。
   * 本轮只做「把同一个身份类升到当前版本」，风险最小、可归因。
   *
   * ⚠️ 旧注释（「0.1.52 是实测可获取 glm-5.3 的最低版本」）仍是**历史事实**，
   * 只是「最低可调用版本」不等于「当前客户端版本」—— 4011 判的是后者。
   */
  it('客户端常量与实测一致', () => {
    expect(TRAE.clientId).toBe('en1oxy7wnw8j9n')
    expect(TRAE.appId).toBe('6eefa01c-1036-4c7e-9ca5-d891f63bfcd8')
    expect(TRAE.ideVersion).toBe('0.1.69')
    // 2026-12-11：version-code 门控目录，20260212→111（缺新模型）/20261209→131（含 V4.1/GLM-5.3/M4/K3）。
    // 须随官方 build 更新；4011 修复曾误降到 20260212 致目录降级。
    expect(TRAE.ideVersionCode).toBe('20261209')
    expect(TRAE.deviceBrand).toBe('Apple')
    expect(TRAE.osVersion).toBe('macOS 15.7.4')
  })

  it('pluginVersion 是登录门户的插件版本（≠ ideVersion）', () => {
    // 对齐 login.sh:54。两者是独立字段：前者用于登录 URL 的 plugin_version，
    // 后者是 chat 端点的模型准入版本。混用会让登录 URL 发错版本号。
    expect(TRAE.pluginVersion).toBe('2.3.62834')
    expect(TRAE.pluginVersion).not.toBe(TRAE.ideVersion)
  })

  it('UA 含真实 IDE 版本号', () => {
    expect(TRAE.userAgent).toBe(`Trae/${TRAE.ideVersion}`)
  })

  it('**不**含 CodeBuddy / LobsterAI 系专有字段', () => {
    // 三个 product 类型刻意平级而非继承：带上别的类型的字段会让调用方
    // 误以为可以互换使用。
    //
    // 注意 `pluginVersion` **不**在此列：`TraeProduct` 自己也有该字段
    // （登录 URL 的 plugin_version，对齐 login.sh:54），与 BuddyProduct 的
    // 同名同义但来源不同，是合法字段。
    for (const banned of [
      'apiDomain', 'productCode', 'attributionName', 'platform',
      'appendSessionParams', 'userAgentByModelFamily', 'cliVersion', 'endpoint',
      'portalBase', 'apiBase', 'clientVersionApi', 'fallbackClientVersion', 'clientCapabilities',
    ]) {
      expect(TRAE, banned).not.toHaveProperty(banned)
    }
  })
})

describe('TRAE 兜底模型目录', () => {
  it('★★★ 含 38 个模型（2026-12-03 按上游真实快照重建）', () => {
    /**
     * ⚠️ **这条断言方向变过，如实登记**。
     *
     * - **旧（对齐 Go 端 `handler.go:247-280` 的 `staticModels`）**：32 条。
     * - **2026-12-03 用户要求「把思考强度按上游返回做静态兜底」时发现**：
     *   那 32 条是**更早版本的快照**，与上游现役 38 个模型**大面积不匹配** ——
     *   18 个上游模型**不在表里**（`glm-5.4` / `glm-5.3` / `deepseek-v4.1-flash` /
     *   `kimi-k3.1-pro` / `qwen4-max` / `step-5-preview` … 全是主力），
     *   而表里 10+ 条上游**已经没有了**（`glm-5.2` / `glm-5-turbo` / `kimi-k2.7-code` …）。
     *
     * ⇒ 整表按上游 `batch_get_detail_param` 的真实返回**重建为 38 条**，
     *   并给其中 22 个带上 `reasoning`（思考强度档位）。
     *
     * ⚠️ 这条会随上游腐坏 —— 它是「我们与上游对齐了」的证据，
     *   不是永恒不变量。上游增删模型时**应当**跟着改。
     */
    expect(TRAE.fallbackModels).toHaveLength(38)
  })

  it('每个条目的 id / name / contextWindow 均完整有效', () => {
    for (const model of TRAE.fallbackModels) {
      expect(typeof model.id).toBe('string')
      expect(model.id.length).toBeGreaterThan(0)
      expect(typeof model.name).toBe('string')
      expect(model.name.length).toBeGreaterThan(0)
      expect(model.contextWindow).toBeGreaterThan(0)
    }
  })

  it('模型 id 唯一（重复会让选择器出现两个同名条目）', () => {
    const ids = TRAE.fallbackModels.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('★★★ 覆盖上游现役的关键模型（2026-12-03 快照）', () => {
    /**
     * ⚠️ 名单方向变过：旧的名单里有 `glm-5.2`（上游已无），
     *   而缺 `glm-5.4` / `glm-5.3` / `deepseek-v4.1-flash` 等现役主力。
     *   这里是**上游真实返回**的抽样。
     */
    const ids = new Set(TRAE.fallbackModels.map((m) => m.id))
    for (const id of [
      'glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx',
      'deepseek-v4.1-flash', 'DeepSeek-V4-Pro-Official', 'DeepSeek-V4-Pro', 'DeepSeek-V4-Flash',
      'kimi-k3', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k2.6',
      'qwen4-max', 'qwen3.8-max', 'qwen3.8-flash',
      'Doubao-Seed-2.1-Pro', 'Doubao-Seed-2.1-Turbo', 'Doubao-Seed-Code',
      'minimax-m3', 'minimax-m3.1-flash', 'step-5-preview',
    ]) {
      expect(ids.has(id), id).toBe(true)
    }
  })

  it('★★★ 顺序按 id 字母序（重建时统一排过，便于人工对账）', () => {
    /**
     * ⚠️ 旧的「顺序照抄 Go 原表」已无意义（那张表本身过时了）。
     * 现按 id 字母序，好处是新增/删除模型时 diff 稳定、与上游对账时好找。
     */
    const ids = TRAE.fallbackModels.map((m) => m.id)
    expect(ids[0]).toBe('code-review-judge')
    expect(ids[ids.length - 1]).toBe('step-5-preview')
    /** 自证整体有序（局部抽查会漏，这里全量校验） */
    expect([...ids].sort((a, b) => a.localeCompare(b))).toEqual(ids)
  })

  it('★★★ contextWindow 用上游真实值（不再一律 200000）', () => {
    /**
     * ⚠️ 旧断言「全部 200_000」是**估值**，已被上游真实返回推翻：
     *   `deepseek-V3` 是 34,096、`glm-4.7` 是 116,000、`Doubao-Seed-2.0-Code` 是 184,000。
     *   一律写 200_000 会让这些模型的上下文占用条算错（分母虚高）。
     */
    const byId = new Map(TRAE.fallbackModels.map((m) => [m.id, m]))
    expect(byId.get('deepseek-V3')!.contextWindow).toBe(34_096)
    expect(byId.get('glm-4.7')!.contextWindow).toBe(116_000)
    expect(byId.get('Doubao-Seed-2.0-Code')!.contextWindow).toBe(184_000)
    expect(byId.get('glm-5.4')!.contextWindow).toBe(200_000)
    /** 所有条目都必须是有限正数 */
    for (const model of TRAE.fallbackModels) {
      expect(model.contextWindow, model.id).toBeGreaterThan(0)
      expect(Number.isFinite(model.contextWindow), model.id).toBe(true)
    }
  })

  it('★★ 上游内部条目已不在表里（重建后只留可调用的）', () => {
    /**
     * ⚠️ 旧表有 4 条 `isHidden: true`（`browser_use_subagent` / `explore_sub_agent_v13` /
     *   `explore_sub_agent_v2` / `summary`）—— 它们是**更早版本**的内部条目。
     *   重建后的表取自上游 `batch_get_detail_param` 的**可调用**产物，
     *   内部条目本来就被 `parseTraeBatchModelList` 过滤掉了。
     */
    const hidden = TRAE.fallbackModels.filter((model) => model.isHidden === true)
    expect(hidden, '重建后不含内部条目').toHaveLength(0)
    const ids = new Set(TRAE.fallbackModels.map((m) => m.id))
    for (const old of ['browser_use_subagent', 'explore_sub_agent_v13', 'explore_sub_agent_v2', 'summary']) {
      expect(ids.has(old), `${old} 是旧版本的内部条目，上游现役目录里没有`).toBe(false)
    }
  })

  it('channels 首位是 solo_agent（对齐截图 Auto Mode），含 work_lite 与 agent_remote', () => {
    expect(TRAE.channels.length).toBeGreaterThan(0)
    // solo_agent 现在排首位，对应截图 Auto Mode 模型列表
    expect(TRAE.channels[0]).toBe('solo_agent')
    // 仍然含 work_lite（既有模型的 channel 不变）与 agent_remote（专有模型）
    expect(TRAE.channels).toContain('solo_work_lite')
    expect(TRAE.channels).toContain('solo_agent_remote')
  })

  it('⚠️ channels 是**可调用通道白名单**，不得含实测被拒的三个通道（Issue IKJOZ7）', () => {
    // 逐通道实测（2026-10-04，scripts/probe-trae-channel-callable.mjs）：
    //   chat        → 4023 the model is unknown
    //   builder     → 4001 param is invalid
    //   inline_chat → 3003 model service is unavailable
    // 它们进了白名单就等于放行「能选中、一发必失败」的条目。
    for (const bad of ['chat', 'builder', 'inline_chat']) {
      expect(TRAE.channels, bad).not.toContain(bad)
    }
    // 目录恒空的通道放进来也无意义（避免有人"补全 22 个"）。
    for (const empty of ['ui_builder_v2', 'solo_builder', 'custom_agent_generation', 'utils']) {
      expect(TRAE.channels, empty).not.toContain(empty)
    }
  })

  it('⚠️ 实测可调用的通道必须都在白名单内（漏一个 = 独有模型从目录消失）', () => {
    // 反向保护：这 15 个是逐通道实发验证过 OK 的集合（`solo_coder` 首测超时、
    // 换 4 个模型复测全 OK，故计入）。少任何一条都意味着某个模型
    // （如 multimodal_image_kimi-k2.5 → multimodal；deepseek-V3 → git_ai）
    // 会因「非白名单」被剔除，而它本来是能用的。
    expect([...TRAE.channels].sort()).toEqual([
      'builder_v3',
      'chat_v3',
      'code_review_summary',
      'code_reviewer',
      'git_ai',
      'multimodal',
      'solo_agent',
      'solo_agent_lite',
      'solo_agent_remote',
      'solo_coder',
      'solo_design_lite',
      'solo_design_remote',
      'solo_work_lite',
      'solo_work_remote',
      'system_diagnosis',
    ])
  })

  it('产品级兜底输出上限取实测主流值 32000（不是旧的 128000）', () => {
    expect(TRAE.fallbackMaxOutputTokens).toBe(32_000)
  })
})
