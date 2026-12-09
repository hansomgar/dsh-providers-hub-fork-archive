# Raccoon（商汤小浣熊）官方协议对齐方案

> 状态：**方案已定，尚未实施**
> 取证：官方桌面端 app **v1.3.0**（2026-12-09 第二次抓包，452 条）+ 首轮 **v1.2.9**（167 条）+ `app.asar` 解包 + `box-agent-acp.exe` PYZ 解压
> 本文只记录方案与证据，不含实现代码。
> ★ **传输层最终决定（2026-12-09 晚）：已回退到全局 `fetch`**，自写 raw TLS 已删除。
> 本文第 1.4 / 10.1 节记录的是**当时**的 raw TLS 实现与理由，仅作历史证据；
> 最终结论与代价见**第 12 章**。正文其余部分（头集、body、思考档位）仍然有效。
>
> ⚠️ 版本差异见**第 8 章**：v1.2.9 → v1.3.0 只改了 `x-client-version`，指纹其余部分不变。

---

## 0. 一句话结论

上游**不是**「一个客户端」，而是**两套客户端形态并存**，插件必须**按端点分别对齐**：

| 档案 | 发出者 | 覆盖端点 | 头数 |
|---|---|---|---|
| **A. Electron 渲染层** | `商汤小浣熊.exe` | `/api/web/auth/*`、`/api/web/points/*`、`/api/web/office/*`、`/api/iam/*`、`/api/web/desktop/*` | **19–20** |
| **B. Python httpx 裸请求** | `box-agent-acp.exe` | `GET /api/web/llm/v2/model_catalog` | **5–6** |
| **C. Python OpenAI SDK** | `box-agent-acp.exe` | `POST /api/web/llm/v2/chat/completions`、MCP | **26–28** |

⇒ 用**一套头**打所有端点，本身就是「不像官方」的特征。

---

## 1. 档案 C：对话（chat/completions）—— 已定方案

### 1.1 官方 26 头（HAR idx=132，逐条照抄，顺序有意义）

```
 1. Host: xiaohuanxiong.com
 2. Accept-Encoding: gzip, deflate
 3. Connection: keep-alive
 4. Accept: application/json
 5. Content-Type: application/json
 6. User-Agent: AsyncOpenAI/Python 2.8.0
 7. X-Stainless-Lang: python
 8. X-Stainless-Package-Version: 2.8.0
 9. X-Stainless-OS: Windows
10. X-Stainless-Arch: other:amd64
11. X-Stainless-Runtime: CPython
12. X-Stainless-Runtime-Version: 3.12.13
13. Authorization: Bearer <JWT>
14. X-Stainless-Async: async:asyncio
15. X-RACCOON-Session-ID: <uuid>
16. X-RACCOON-Turn-ID: <uuid>
17. X-RACCOON-Title: <会话标题，中文>
18. x-client-name: @raccoon/office-desktop
19. x-client-platform: desktop-windows-x64
20. x-client-version: v1.3.0
21. x-client-os-version: 10.0.26100
22. x-client-channel: official
23. X-Stainless-Raw-Response: true
24. x-stainless-retry-count: 0
25. x-stainless-read-timeout: 1200.0
26. Content-Length: <n>
```

⚠️ 大小写**混用**：`X-Stainless-*` / `X-RACCOON-*` 大写；`x-client-*` / `x-stainless-*` 小写。这是官方原样。

### 1.2 官方 body（键顺序）

```json
{"messages":[...], "model":"sn-deepseek-v4-1-flash-1017",
 "max_tokens":100000, "stream":true,
 "stream_options":{"include_usage":true},
 "tools":[...], "raccoon_thinking_level":"level_5"}
```

- `tools[]` = `{type:'function', function:{name, description, parameters}}`（**无** `strict`）
- **没有** `temperature` / `top_p` / `stop` / `max_completion_tokens` / `reasoning_effort` / `tool_choice`
- ⚠️ 用 **`max_tokens`**，不是 `max_completion_tokens`（早前从二进制推断为后者，已被抓包纠正）

### 1.3 官方辅助调用（DSH 不涉及，不实现）

| Call-Kind | stream | max_tokens | thinking | tools |
|---|---|---|---|---|
| `title_generate` | ✗ | 8000 | ✗ | 0 |
| `utility` | ✗ | 8192 | ✗ | 0 |
| `memory_experience` | ✗ | 8192 | ✗ | 0 |

主对话**不带** `X-RACCOON-Call-Kind` ⇒ 插件永不发送。

### 1.4 传输层：必须换成原始 TLS socket

实测三种传输层的保真度：

| 传输层 | 头名大小写 | 头顺序 | 多余头 | 中文头值 | 判定 |
|---|---|---|---|---|---|
| `fetch`（undici）| ⚠️ `Connection` 降级 | ❌ 乱序 | ❌ 多发 `accept-language: *`、`sec-fetch-mode: cors` | ✅（latin1 转码可行）| ❌ 不可用 |
| `node:http` | ✅ 26/26 | ❌ Host 与 Content-Length 排到末尾 | ✅ 无 | ❌ 二次编码 / `ERR_INVALID_CHAR` | ❌ 不够 |
| **原始 TLS socket** | ✅ **26/26** | ✅ **26/26** | ✅ **零** | ✅ 原始字节 | ✅ **100%** |

真实上游验证（raw socket + 26 头 + DSH 风格 ID）：

```
Session-ID: dsh-session-<uuid>
Turn-ID   : <uuid>
Title     : 你好
→ HTTP/1.1 200 OK
  usage: {"completion_tokens":21, ..., "completion_tokens_details":{"reasoning_tokens":18}}
  ✅ 完整收到 [DONE]   1965ms
```

### 1.5 三项取值决定

| 项 | 决定 | 理由 |
|---|---|---|
| `X-RACCOON-Title` | 取 DSH 会话标题；**拿不到就整条不发** | DSH `GenerateOptions` 不暴露标题（已确认）⇒ 默认省缺，预留 `raccoonSessionTitle?()` 注入点 |
| `X-RACCOON-Session-ID` | `options.sessionId` | adapter 已在用（`raccoon-adapter.ts` L821）|
| `X-RACCOON-Turn-ID` | 每轮 `randomUUID()` | 实测上游接受任意 uuid |
| `x-stainless-read-timeout` | 头 `1200.0`；本地 1200s **读空闲**（非总时长）| 官方语义是「两次字节间隔」；太小会误杀深度思考（实测 level_5 单次可 >200s）|

### 1.6 要删掉的两个头

| 头 | 证据 |
|---|---|
| `X-Org-Code` | 全 167 条抓包**出现 0 次**（个人号）；改为**仅组织号**发送（`office_identity` 非空且 ≠ `personal`）|
| `X-Raccoon-Language` | 全 167 条**出现 0 次** ⇒ 整条删除 |

### 1.7 新增模块设计

`src/raccoon-wire.ts`：**返回标准 `Response`**，从而 adapter 现有 `response.body.getReader()` / 错误分类逻辑**零改动**。

```ts
export interface WireHeader { readonly name: string; readonly value: string | Buffer }

export interface RaccoonWireRequest {
  readonly host: string
  readonly path: string
  readonly headers: readonly WireHeader[]   // 有序；Host 第 1、Content-Length 由 wire 补在末位
  readonly body: string
  readonly signal?: AbortSignal
  readonly readIdleTimeoutMs?: number       // 默认 1_200_000
}

export async function raccoonWireFetch(req: RaccoonWireRequest): Promise<Response>
```

内部：`tls.connect` → 写 head+body → 解析状态行/响应头 → chunked 增量解码 → `content-encoding: gzip|deflate` 解压 → 组装 `ReadableStream` → `new Response(stream, {status, headers})`。
读空闲定时器每次 `data` 重置；`signal` 触发即销毁 socket。

### 1.8 改动清单

| 文件 | 内容 | 规模 |
|---|---|---|
| **`src/raccoon-wire.ts`（新）** | raw TLS + 有序头 + chunked + gzip + 读空闲 + Response 适配 | ~220 行 |
| `src/raccoon-product.ts` | `RACCOON_WIRE_IDENTITY` 常量 + `raccoonWireOsVersion()` | ~40 行 |
| `src/raccoon-adapter.ts` | `wireHeaders()`；改用 wire 发送；删 2 头；body 4 处 | ~90 行 |
| `tests/unit/raccoon-wire.spec.ts`（新） | 传输层单测（chunked / gzip / 空闲超时 / abort）| ~12 条 |
| `tests/unit/raccoon-wire-headers.spec.ts`（新） | 头/体夹具比对 | ~12 条 |

### 1.9 变异验证清单（必须变红）

头顺序改一位 / `X-Stainless-Arch` 改成 `x64` / 加回 `X-Org-Code`（个人号）/ 加回 `X-Raccoon-Language` / `raccoon_thinking_level` 放回 `extra_body` / 改用 `max_completion_tokens` / 读超时改成总时长。

---

## 2. 档案 A：业务端点（积分 / 用户 / 设置）

### 2.1 官方 19 头（`GET /api/web/points/v1/balance`、`/auth/v1/user_info`、`/office/v3/*`）

```
Host
Connection
sec-ch-ua-platform: "Windows"
sec-ch-ua: "Not-A.Brand";v="24", "Chromium";v="146"
sec-ch-ua-mobile: ?0
X-Client-Page: local-agent
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) 商汤小浣熊/1.3.0 Chrome/146.0.7680.72 Electron/41.0.1 Safari/537.36
X-Client-Version: 1.3.0            ← ⚠️ 无 v 前缀
X-Client-Name: raccoon-work
Content-Type: application/json
X-Client-Platform: desktop-windows
Accept: */*                        ← ⚠️ 不是 application/json
Origin: raccoon-desktop://shell
Sec-Fetch-Site: cross-site
Sec-Fetch-Mode: cors
Sec-Fetch-Dest: empty
Accept-Encoding: gzip, deflate, br, zstd   ← ⚠️ 比对话多 br/zstd
Accept-Language: zh-CN
Authorization: Bearer <JWT>
```

POST 时额外有 `Content-Length`。

⚠️ `User-Agent` 与 `Origin` 含**中文字符**（`商汤小浣熊`）⇒ 同样只有 raw socket 能字节级发出。

### 2.2 插件现状

`src/raccoon.ts` 的 `raccoonHeaders()`：

```
Accept: application/json
Content-Type: application/json
Authorization: Bearer
X-Org-Code: ''              ← 官方从不发
X-Raccoon-Language: zh      ← 官方从不发
X-Client-Platform (conditional)
X-Client-Version (conditional)
X-Client-Device-ID (conditional)
```

### 2.3 差距

| # | 差异 | 动作 |
|---|---|---|
| 1 | `Accept` 应为 `*/*` | 改 |
| 2 | `User-Agent` 应为 Electron UA（含中文）| 加 |
| 3 | 缺 `X-Client-Name: raccoon-work` | 加 |
| 4 | 缺 `X-Client-Page: local-agent` | 加 |
| 5 | 缺 `sec-ch-ua` / `-platform` / `-mobile` | 加 |
| 6 | 缺 `Origin: raccoon-desktop://shell` | 加 |
| 7 | 缺 `Sec-Fetch-Site/Mode/Dest` | 加 |
| 8 | 缺 `Accept-Language: zh-CN` | 加 |
| 9 | `Accept-Encoding` 应为 `gzip, deflate, br, zstd` | 加 |
| 10 | `X-Client-Version` 值应为 `1.3.0`（无 v）| 改 |
| 11 | `X-Org-Code` 恒发 | 改条件发 |
| 12 | `X-Raccoon-Language` 多发 | 删 |

### 2.4 `POST /api/web/desktop/v1/login/points/grant`（积分领取/登录赠分）

- 20 头，与上面同档案
- ⚠️ **例外**：`X-Client-Version: v1.3.0`（**带 v**，与其它 Profile A 端点相反）
- ⚠️ `X-Client-Platform` 该端点**必需**（插件注释已记录）
- 响应：`{"biz_code":"OK","code":0,"data":{"granted":false,"popup":null}}`

---

## 3. 档案 B：模型目录

### 3.1 官方 5 头（未登录时实测）

```
Host
Accept: */*
Accept-Encoding: (httpx 默认 gzip, deflate)
Connection
User-Agent: python-httpx/0.28.1     ← ⚠️ 不是 AsyncOpenAI
```

401 响应：`{"biz_code":"AUTH_ACCESS_TOKEN_MISSING","code":200001,"message":"authorization_empty_error","details":"authorization empty"}`

⇒ 目录请求**不走 OpenAI SDK**，是 httpx 裸请求。带 token 时应再加 `Authorization`。

### 3.2 插件现状

`raccoon-auth.ts` L593-601：`fetch` + `Authorization` + `X-Raccoon-Language` + （`X-Client-Platform` 等）。

### 3.3 差距

| # | 差异 | 动作 |
|---|---|---|
| 1 | `User-Agent` 应为 `python-httpx/0.28.1` | 改 |
| 2 | `Accept` 应为 `*/*` | 改 |
| 3 | `X-Raccoon-Language` 多发 | 删 |
| 4 | 头数应压到 5–6 条 | 改 |
| 5 | `Content-Type` 官方这条 GET 没有 | 删 |

⚠️ 该端点**每 20 分钟 × 每账号**调用一次，是**最高频**的业务请求 ⇒ 对齐收益最大。

---

## 4. 未取证（两次抓包后仍未拿到）

| # | 项 | 说明 |
|---|---|---|
| 1 | **凭据续期 `refresh`** | 两次抓包都**没有** refresh（都是新登录，token 未过期）。插件当前用 `/api/web/auth/v1/refresh`；社区文档称桌面用 `/api/electron/auth/v1/refresh` ⇒ **仍未验证** |
| 2 | **`login_with_authorization_code`** | 浏览器侧只走到「拿 `authorization_code`」；**桌面端用该 code 换 token 的请求未捕获** |
| 3 | `X-RACCOON-Title` 无标题时的行为 | 未观察到「无标题」的样本 |

已由 v1.3.0 抓包解决的两项：**每日积分领取端点**（§8.2）、**登录授权（浏览器侧）**（§8.5）。

---

## 5. 实施优先级建议

| 优先级 | 端点 | 理由 |
|---|---|---|
| **P1** | 对话 `chat/completions` | 核心功能 + 已实测通过 |
| **P2** | 模型目录 `model_catalog` | **最高频**（20min × 每账号），档案差异最大 |
| **P3** | 积分查询 / 设置 / 用户信息（Profile A）| 面板打开时批量调用 |
| **P4** | 积分账单 `points/v2/bills` | 可修「积分有效期未知」（§8.3）|
| **P5** | 每日领取 `points/v2/daily-claim` | ⚠️ **被阿里云验证码阻断**（§8.4）|
| **P6** | 续期 / 登录换 token | **仍未取证**，无法对齐 |

---

## 6. 风险登记

| # | 风险 | 对策 |
|---|---|---|
| 1 | raw socket 不支持代理（raccoon 现在本来也没有代理支持，已 grep 确认）| 将来要加需自实现 CONNECT 隧道 |
| 2 | 自写 chunked / gzip 有 bug | 单测覆盖分片边界、空 chunk、多 chunk、gzip |
| 3 | `os.release()` 非 Windows 时格式不同 | 非 win32 回落到快照值并 warn |
| 4 | Profile A 需要伪造 Chromium 头（`sec-ch-ua` / `Sec-Fetch-*`）| 官方确实发这些；但这是「冒充浏览器」，需确认是否接受 |
| 5 | 版本类值写死后官方升级会「变旧」| 旧版本是正常状态；**一致性**比新鲜度重要（新版本号 + 旧 SDK 更可疑）|
| 6 | 每日领取需阿里云验证码 | **不做自动化**；改为提示用户去官方客户端手动领取（§8.4）|

---

## 7. 附：诊断记录（踩过的坑）

1. **`fetch`/undici 会多发头**：`accept-language: *`、`sec-fetch-mode: cors` —— 官方 LLM 请求**没有**这两个。
2. **`node:http` 无法发中文头值**：latin1 串会被二次编码成 `C3A6...`，Buffer 值直接 `ERR_INVALID_CHAR`。
3. **`X-RACCOON-Title: 你好` 是 UTF-8 字节**（`E4BDA0E5A5BD`）⇒ 只有 raw socket 能正确发出。
4. **二进制 strings 搜不到 `X-Client`**：因为官方是**小写** `x-client-*`；搜索时须大小写都试。
5. **`max_completion_tokens` 是误判**：二进制里两个字符串都有，实际 wire 用 `max_tokens`。
6. **`X-Org-Code` 全抓包 0 次**：个人号不发；但 `raccoonHeaders()` 恒发空串。
7. **HAR 里中文头显示成 `?????`**：HAR 导出把非 ASCII 头值丢了，需按「原始 UTF-8 字节」理解（`商汤小浣熊/1.3.0`）。

---

# 8. v1.3.0 二次抓包（2026-12-09，452 条）

## 8.1 版本差异：**只有一处**

主对话 26 头与 v1.2.9 **逐条一致**，唯一区别：

```
x-client-version: v1.3.0      （v1.2.9 → v1.3.0）
```

SDK `AsyncOpenAI/Python 2.8.0`、`X-Stainless-Runtime-Version: 3.12.13`、
`X-Stainless-Arch: other:amd64`、`x-stainless-read-timeout: 1200.0` **全部不变**。

⇒ **指纹快照只需改一个值**，其余照抄。

## 8.2 新增端点（v1.3.0 首次出现）

| 端点 | 用途 | 关键证据 |
|---|---|---|
| `POST /api/web/points/v2/daily-claim/prepare` | 领每日积分·第一步 | idx 301，body `{}`（2 字节）→ 返回 `claim_token` / `points:300` / `business_date` |
| `POST /api/web/points/v2/daily-claim` | 领每日积分·第二步 | idx 304，body `{claim_token, captcha_param}` → `{status:"claimed", granted_points:300, expire_at}` |
| `GET /api/web/points/v2/bills?paging.limit=20&type=all\|income\|expense` | 积分账单 | idx 323 / 349 / 382 |
| `POST /api/web/auth/v1/authorization_code` | 浏览器端换授权码 | idx 191 |

## 8.3 积分有效期终于有数据源

`GET /api/web/points/v2/bills` 每条含：

```json
{"event_name":"每日积分发放","biz_type":"daily_grant","points":300,
 "grant_at":"2026-12-09T00:00:00+08:00",
 "expire_at":"2026-12-15T23:59:59+08:00",
 "subtitle":"2026-12-09 01:38 · 有效期 7 天"}
```

⇒ 可把「到期未知」升级为**真实有效期**（呼应 `IKTLMX` 那条红线：不得反推日期）。

## 8.4 ⚠️ 关键：每日 300 分改为「手动领取」，且**必须带阿里云验证码**

官方公告原文（从 `office/v3/messages` 抓到）：

> 「12 月 9 日起，每日积分调整为**手动领取**，额度及使用有效期不变。」

### 两步流程

```
1. POST /points/v2/daily-claim/prepare   body: {}
   → {"claim_token":"acdd…","business_date":"2026-12-09","points":300}

2. POST /points/v2/daily-claim           body: {claim_token, captcha_param}
   → {"status":"claimed","granted_points":300,"expire_at":"…","available_points":28588}
```

### ⚠️⚠️ 实测证明：`captcha_param` **是必需的，且服务端真校验**

用户视角「没看到验证码」是**对的** —— 那是阿里云**无痕验证**（invisible captcha），
没有滑块/点选交互。但服务端确实要求并校验该字段：

| 请求体 | HTTP | 错误码 | message |
|---|---|---|---|
| `{claim_token}`（**缺** captcha_param）| 400 | `COMMON_REQUEST_BODY_INVALID` / 100000 | 「request body empty or json invalid」← **误导性错误** |
| `{claim_token, captcha_param:"{}"}` | 400 | **`POINTS_DAILY_CLAIM_CAPTCHA_INVALID`** / 1000201 | **`captcha_invalid`** / 「验证失败，请重新验证」 |
| `{claim_token, captcha_param:"{sceneId,certifyId,deviceToken,data}"}`（假值）| 400 | 同上 | 同上 |

⇒ 字段缺失时报的是「body 非法」，容易误判成格式问题；**带上任何 captcha_param 就会暴露真实原因**。

### HAR 时间线印证

| 事实 | 证据 |
|---|---|
| claim 引用的 `certifyId=zhbiAk5gbw` 来自 **8 秒前**那次验证码会话 | idx 264 / 267（captcha-open / upload）|
| 验证码流量在 claim **之后**继续出现（305/306/311）| 说明是**后台常驻**的无痕验证 SDK，不是提交时才弹 |
| APP 全程持续调 `cloudauth-device-dualstack`（设备指纹）+ `captcha-open` | 47/51/56/57、162/163/174/175、261/264/265/267 等 |

`captcha_param` 内部结构：`{sceneId:"1pkmy0x3", certifyId, deviceToken(1332B), data(2696B)}`。

### 结论与建议

| 项 | 结论 |
|---|---|
| 无人值守自动领取 | **不可行**（需绕过阿里云验证码 = 绕过风控，不做）|
| 可以做的 | ① `prepare` 拿 `claim_token`（**无需**验证码）；② 读 `bills` 判断今天领没领；③ **提示用户去官方客户端点一下** |
| 插件现状 | `claimRaccoonDailyCheckin` 调 `desktop/v1/login/points/grant`，该端点现在**恒返回** `{"granted":false}`（v1.3.0 抓包 idx 49/262）⇒ **已失效，应改为提示而非静默失败** |

## 8.5 登录流程（浏览器侧已取证）

```
浏览器打开 https://xiaohuanxiong.com/authorize              idx 75
  → 阿里云验证码（captcha-open / cloudauth aliyuncs）        idx 162–175
  → POST /api/web/auth/v1/authorization_code                idx 191
      请求头是**浏览器**的（Edge 148 UA / Origin: https://xiaohuanxiong.com / Cookie）
      body: {"captcha_param":"<阿里云验证码 JSON 字符串>"}
      resp: {"captcha_result":true,"authorization_code":"ac_…","expires_in":300}
  → （桌面端用该 code 换 token：login_with_authorization_code —— **未捕获**）
```

⚠️ `authorization_code` 只有 **300 秒**有效期。
⚠️ 该端点由**浏览器**发出，不是桌面端 —— 插件的本地登录页若模拟它，需要**浏览器 UA + Referer/Origin** 且**过验证码**。

## 8.6 `X-Client-Page` 的全部取值

| 值 | 次数 | 场景 |
|---|---|---|
| `local-agent` | 56 | 主界面（含主对话、积分查询、每日领取）|
| `settings.resource` | 11 | 设置页·资源（**积分账单在这里拉**）|

## 8.7 辅助调用新增 `raccoon_thinking_level: "off"`

| 版本 | utility / memory_experience |
|---|---|
| v1.2.9 | **不带**该字段 |
| v1.3.0 | **带** `"off"` |

DSH 只发主对话 ⇒ 可忽略。

## 8.8 主对话体结构不变

`messages` 21 条（含 `role: assistant` 与 `role: tool`），`tools` 21 个，
`function` 键仍是 `name, description, parameters`。
⇒ 与 v1.2.9 一致；**DSH 的 messages 组织属应用层，不需强对齐**（强行压成「1 system + N user」会破坏工具调用）。

---

# 9. 实施记录（2026-12-09）

## 9.1 已落地（两个提交）

| 提交 | 内容 |
|---|---|
| `4c083592` | 对话端点：raw TLS 传输层 + 官方 26 头 + 顶层 `raccoon_thinking_level` + `stream_options` + 档位按模型声明 |
| `d6b86981` | 模型目录（Profile B）+ 业务端点（Profile A）+ 每日积分改手动领取 |

## 9.2 新增/改动文件

| 文件 | 作用 |
|---|---|
| `src/raccoon-wire.ts`（新） | raw TLS HTTP/1.1：有序头、chunked 增量解码、gzip/deflate、读空闲超时、abort；返回标准 `Response` |
| `src/raccoon-fingerprint.ts`（新） | 两份指纹快照 + `raccoonOsVersion()`；**无业务依赖**（避开 ESM 循环） |
| `src/raccoon-adapter.ts` | 26 头组装、body 改造、`raccoonWireThinkingLevel()`、`raccoonReasoningInfo(thinking)` |
| `src/raccoon-auth.ts` | `readRaccoonThinking()`（六条校验）、目录改 Profile B |
| `src/raccoon.ts` | `raccoonHeaders()` 改 Profile A 19 头（中文 UA 走 latin1 承载） |
| `src/raccoon-credits.ts` | `fetchRaccoonDailyClaimState()` + 签到前置判据（改手动领取） |

## 9.3 验证

- 全量 `16891 passed / 0 failed / 26 skipped`（基线 16809 ⇒ +82 为新守卫）
- 真机：对话 200 + `reasoning_tokens`；目录 200；积分/设置/账单 200
- **变异 7/7 有牙**（Accept、Arch、对话 UA、两个「官方从不发」的头、规则3 方向、业务 UA）
- 新守卫抓出实现真 bug：`readRaccoonThinking` 规则3 的 `can_disable` 判断方向写反

## 9.4 仍未做（如实登记）

| # | 项 | 说明 |
|---|---|---|
| 1 | **积分有效期（P4）** | `GET /points/v2/bills` 的 `expire_at` / `subtitle`（「有效期 7 天」）尚未接入展示层。⚠️ 落地时必须遵守红线：**不得反推日期**，只显示上游真值 |
| 2 | **业务端点的传输层** | Profile A 走的是 `fetch` + latin1 承载（不是 raw TLS）⇒ 仍会带 undici 自发的 `Connection` 小写与头序差异（对话端点已用 raw TLS 彻底解决）。若要 100% 逐字节，需把业务端点也迁到 wire |
| 3 | **续期 `refresh` 端点** | 两次抓包都没捕获（都是新登录，token 未过期）⇒ `/api/web/auth/v1/refresh` 仍未验证 |
| 4 | **`login_with_authorization_code`** | 只抓到浏览器拿 `authorization_code` 那一步，桌面端换 token 那一步未捕获 |
| 5 | **自动领取积分** | 需阿里云无痕验证码 ⇒ 不做（绕过验证码 = 绕过风控）。若将来要做，正确形态是像登录页那样用官方 `AliyunCaptcha.js` 渲染一个领取页（复用既有 `aliyunCaptcha.sceneId`），而非服务端破解 |


---

# 10. 第二轮实施（2026-12-09 稍晚）

## 10.1 业务端点也迁到 raw TLS（补齐最后一点头序差异）

新增 `raccoonOfficialFetch`（wire 版 fetch 替身），按官方 **19 头顺序**上线；
`raccoon-credits.ts` / `raccoon-oauth.ts` 的默认 fetcher、`RaccoonAuth.fetchImpl`、
`RaccoonAdapter.fetchImpl` 默认值一并切换。**显式注入的桩不受影响**。

⇒ 至此**两条腿都是 raw socket**：对话（Profile C，26 头）与业务（Profile A，19 头）。

## 10.2 ★ 真缺陷：正文随响应头一起到达时读不出 body

`received` 从 0 起算、**没把 `head.rest` 计入**。小响应（余额 / 设置信息）的整个
body 常与响应头**同一个 TCP 段**到达 ⇒ `received >= content-length` 永不成立
⇒ 一直等下一块数据 ⇒ 「状态 200 却读不出 body」，读体抛 abort，
**靠调用方 timeout 才断开**（实测 199ms vs 挂到 20s）。

修法：`received` 以 `head.rest.length` 起算，并在发完 pending 后立刻判一次「已收全」。
回归守卫在 `tests/unit/raccoon-wire.spec.ts`（变异「回到 0」必红）。

## 10.3 brotli 支持 + 不再声明 zstd

官方业务端点 `Accept-Encoding` 含 `br`，网关**真的**会回 brotli；不解压则
`response.json()` 直接抛。Node 的 `zlib` 没有 zstd 解压（Node 24 才有）
⇒ 请求头**去掉 zstd**。**声明与实现必须一致**。

## 10.4 积分有效期（原 P4）已于 2026-12-01 实现，本轮仅验证

先前那次「未接入」的判断是**错的**。实际早已实现：`dailyPackagesOf` 解析
`biz_type: daily_grant` 的 `expire_at`，按 **FEFO（最早到期先扣）** 夹取
`daily_points`，产出逐笔到期包。本轮真机验证输出：

```
每日积分（12月9日 到期）  余= 258  到期=2026-12-09
每日积分（12月12日 到期） 余= 300  到期=2026-12-12
奖励积分                 余=7000  到期=(无到期)
```

## 10.5 仍未做

| # | 项 | 说明 |
|---|---|---|
| 1 | **续期 `refresh` 端点** | 两次抓包都未捕获（token 未过期）⇒ 仍未验证 |
| 2 | **`login_with_authorization_code`** | 只抓到浏览器换 `authorization_code`，桌面端换 token 未捕获 |
| 3 | **自动领取积分** | 需阿里云无痕验证 ⇒ 不做；若要，正解是像登录页那样用官方 `AliyunCaptcha.js` 渲染领取页 |

## 10.6 验证汇总

- 全量 `16898 passed / 0 failed / 26 skipped`
- 真机：对话 200 + reasoning、目录 200、积分（含到期）/设置/用户信息 200
- 变异：首轮 7/7、次轮 3/3 全红


---

# 11. 决定记录：续期 / 登录授权**暂不对齐**（2026-12-09）

## 11.1 决定

用户明确：「续期跟登录授权先暂时用之前的，记录一下，后面再（补）抓包对齐。」

⇒ 这两条**保留旧实现**（全局 `fetch`），**不**随业务端点一起切到 raw TLS。

## 11.2 为什么必须**显式**退回（而不是「什么都不做」）

业务端点的默认传输已改成 `raccoonOfficialFetch`（raw TLS）。而这两条走的是
`postJson()`，它**只带 `Content-Type` 一个头**：

```ts
headers: { 'Content-Type': 'application/json', ...headers }
```

⇒ 若不显式退回，它们会经 wire 发出一个**连 `User-Agent` / `Accept` 都没有**的
裸请求 —— 比改用 wire **之前**（全局 `fetch` 至少自带默认 UA/Accept）**更裸**、
更不像官方客户端。所以「保持旧行为」必须写成**显式**的传输选择。

## 11.3 落地形态

| 位置 | 形态 |
|---|---|
| `raccoon-oauth.ts` | `refreshRaccoonCredential` / `exchangeRaccoonAuthorizationCode` 的默认 fetcher **改回** `fetch`，函数文档写明「未对齐官方」+ 待办 |
| `raccoon-auth.ts` | 新增 `private get legacyFetchImpl()` = `options.fetcher ?? fetch`；**两个**续期调用点改用它 |

## 11.4 反向守卫（防止「顺手统一」）

| 用例 | 变异验证 |
|---|---|
| `raccoon-protocol-alignment.spec.ts`：续期默认仍走全局 fetch | 改成 `raccoonOfficialFetch` ⇒ **红** |
| `raccoon-protocol-alignment.spec.ts`：登录授权换码默认仍走全局 fetch | — |
| `raccoon-auth.spec.ts`：续期调用点走 legacy 传输 | 改回 `fetchImpl` ⇒ **红**；`legacyFetchImpl` 返回 raw TLS ⇒ **红** |

⚠️ 这些守卫是**反向**的：它们锁的是「**尚未**对齐」。将来补抓到真实报文要改实现时，
**必须先改这些用例**（用真实头集重写），而不是直接改实现 —— 那正是设计意图。

## 11.5 待办（补抓清单）

| # | 要抓什么 | 触发方式 |
|---|---|---|
| 1 | `refresh` 真实请求 | 让 `access_token` **自然过期**（约 2 小时）后再操作一次，让客户端自己续期 |
| 2 | `login_with_authorization_code` 真实请求 | 走**完整**登录授权：浏览器侧拿到 `authorization_code` 后，**桌面端**用它换 token 的那一步必须在抓包里 |

拿到后要做的事：
1. 按真实头集把这两条对齐（大概率分别属于 Profile B/C 之外的第三套形态）；
2. 改掉上面 4 条反向守卫；
3. 删掉 `legacyFetchImpl` getter；
4. 若续期真的走 `/api/electron/auth/v1/refresh`（社区说法），同时修正路径。


---

# 12. ★ 传输层最终决定：回退到全局 `fetch`（2026-12-09 晚）

## 12.1 决定

用户原话：「还是使用全局 `fetch` 吧，大小写和顺序倒是没事。」

⇒ **删除自写 raw TLS**（`src/raccoon-wire.ts` 及 `tests/unit/raccoon-wire.spec.ts`），
对话与业务端点**全部改回全局 `fetch`**，与其余 118 个文件的做法一致。

## 12.2 为什么放弃 raw TLS

| 原因 | 说明 |
|---|---|
| **稳定性** | 自维护 HTTP 层出过**真缺陷**：正文与响应头同一 TCP 段到达时 `received` 未计入 ⇒ 200 却读不出 body、靠调用方超时才断开 |
| **边际收益变小** | TLS 层本就无法对齐（Node OpenSSL ≠ Python ssl），头层 26/26 的价值被削弱 |
| **仓库惯例** | 出站请求以 `fetch` 为主（118 个文件）；`undici.request` 仅 4 处、raw 出站仅 2 处 |
| **白拿的能力** | `fetch` 自带解压 / chunked / 连接池 / 代理 / 重定向 |

## 12.3 明确接受的偏差（用户已确认）

| 偏差 | 来源 | 能否消除 |
|---|---|---|
| 多发 `accept-language: *` | undici **fetch 层**按 Fetch 规范补（`index.js:537-542`，缺则 append）| ❌ 源码级强制 |
| 多发 `sec-fetch-mode: cors` | 同上（`util.js:248-251`，**无条件 set**）| ❌ 源码级强制 |
| 头名大小写降级（`host`/`connection`/`content-length`）| undici 规范化 | ❌ |
| 头顺序不保证 | undici 内部 header list | ❌ |
| `X-RACCOON-Title` 缺席 | DSH 不暴露会话标题 | 是（启发式派生），但**未做** |

⚠️ 实测过三种「强制不带」的写法（显式值 / 空值 / `Headers` 对象）**全部失败**：
`accept-language` 可改值但去不掉；`sec-fetch-mode` 会被覆盖回 `cors`。

## 12.4 中文头值：`fetch` 能正确处理（需 latin1 承载）

| 写法 | 结果 |
|---|---|
| 直接传中文 | ❌ 抛 `Cannot convert argument to a ByteString`（char 20320 > 255）|
| `Buffer.from(s,'utf8').toString('latin1')` | ✅ 线上字节 = 原始 UTF-8 |

实测字节（hexdump 级）：

```
X-RACCOON-Title: "你好"        → E4BDA0E5A5BD            ✅
业务 UA（含"商汤小浣熊"）       → 与 UTF-8 逐字节一致      ✅
含 emoji（代理对）"会话标题🦝"  → E4BC9AE8AF9DE6A087E9A298F09FA69D ✅
```

⇒ 业务端点的 `raccoonHeaders()` 一直用这个承载，未受影响。

## 12.5 保留不变的部分

传输层换了，但**协议内容一字未动**：

| 项 | 状态 |
|---|---|
| 官方头集（23 条固定 + 条件 `X-Org-Code`）| ✅ 内容与取值照抓包 |
| body 键顺序 `messages→model→max_tokens→stream→stream_options→tools→raccoon_thinking_level` | ✅ |
| 思考档位按模型声明（含 `can_disable` 降级）| ✅ |
| 不含 `extra_body` / `temperature` / `stop` | ✅ |
| 不吃 `X-Org-Code`（个人号）/ 不发 `X-Raccoon-Language` | ✅ |

## 12.6 真机验证（改成 fetch 之后）

真实适配器路径 + 捕获型 fetch（捕获后仍真的发出去）：

```
URL   https://xiaohuanxiong.com/api/web/llm/v2/chat/completions
头数  23
body  messages → model → max_tokens → stream → stream_options → raccoon_thinking_level
      raccoon_thinking_level = "level_3"
      stream_options = {"include_usage":true}
      含 extra_body ? 否 ✅   含 temperature/stop ? 否 ✅
响应  正文 "391"（17×23，正确）  reasoning 56 字符
```

全量测试：**16894 通过 / 0 失败 / 26 跳过**
（比 raw TLS 时少 7 条 —— 那 7 条是 `raccoon-wire.spec.ts` 的传输层用例，已随模块删除。）

---

# 13. `X-RACCOON-Title`：**已回退为「不发」**（2026-12-09 晚，记录）

## 13.1 现状

`X-RACCOON-Title` **不再发送**。对话请求固定 **23 个头条目**
（`Host` 由 `fetch` 从 URL 推导、`Content-Length` 由库自动补，均不计入这 23）。

⇒ 与官方 26 头的差异 = 少 `X-RACCOON-Title`（`X-Org-Code` 仅在组织号时补）。

## 13.2 为什么回退（两次尝试都放弃了）

| 尝试 | 做法 | 为什么不采用 |
|---|---|---|
| 第一次 | 取「最后一条 `role:'user'`」+ 跳过 `[` 开头 | **判据是猜的**：`user-approval`（内容常是「允许」）、`user-question-reply`、`retry`、`goal` 等**同样是 `role:'user'`** ⇒ 会把标题写错；而用户真打 `[` 开头又被误跳过 |
| 第二次 | 改认 `source.kind === 'user'` + 40 显示列 | 判据正确了，但**语义仍偏离官方**：官方这个头是**会话标题**（同一会话内稳定，首轮≈首条消息，之后是它生成的标题），我们取「本轮提问」⇒ **每轮都变**。用户判断：宁可**不发**，也不发一个语义不对、逐轮抖动的值 |

## 13.3 留下的可复用取证（将来真要用时直接抄）

DSH 每条消息都带 `MessageBase.source`（`GenerateOptions.messages: RequestMessage[]`，
`RequestMessage = Message | RequestUserInput`），且 **`source` 真的会传到适配器** ——
宿主自己在 `dsh-llm` 的 `forAdapter()` 里读 `message.source.replayState`。

`MessageSourceMap` 共 **26 种** kind，其中**只有两种**代表人类真输入
（两者 `kind` 同为 `'user'`）：
- `user` —— 普通用户消息
- `user-rpc` —— `{ kind:'user', rpcId, clientTimeZone?, principal? }`（GUI 经 RPC 送入）

⚠️ 下列 22 种**同样是 `role:'user'`** 但不是用户提问，必须排除：
`runtime-context`、`user-approval`、`user-question-reply`、`retry`、
`action-cards`、`model-selection`、`tool-registry`、`plan-mode`、`goal`、
`schedule`、`webhook`、`session-reference`、`skill-invocation`、`ptc-mode`、
`cordis-host-runner`、`compact-checkpoint`、`working-directory`、
`team-message`、`agent-message`、`subagent-settled`、`system-prompt`、`tool`。

运行时注入的源码（`dsh-agent-loop` 的 `preStep`）：

```js
const claimed = this.inbox.claim(target, position.turn)   // 用户真输入
const context = this.runtimeContext.project(sections)     // 注入的运行上下文
messages = context === undefined ? claimed : [...claimed, context]
```

注入那条是 `createUserMessage({ content:[{type:'text', text:'<system-reminder>…'}],
source:{ kind:'runtime-context', form:'snapshot' } })` —— `role:'user'` 但 kind 不同。
DSH 自己也用 `message.source.kind === 'runtime-context'` 判（`agent-loop/index.js:874`）。

⇒ 将来若要恢复这个头，**判据直接用 `source.kind === 'user'`**，不要再从 `role` 或内容前缀猜。

## 13.4 回退方式

用 `git revert` 逆序回退两个提交（保留历史，将来可再 revert 回来）：
`d4dfec48`（source.kind + 40 列）与 `42d2d751`（首次加上该头）。
`tests/unit/raccoon-turn-title.spec.ts` 整文件删除（18 条用例）。
---

# 14. 修「默认取最强思考档」对商汤失效（2026-12-09）

## 14.1 用户报障

「现在商汤没接入全局设置的默认模型自动选择最大思考强度吗？」

## 14.2 排查结论：不是漏包装，是**强度表没登记**

链路：插件设置「默认取最强思考档」（`reasoningDefault.getEnabled/setEnabled`，
**默认开**，只有显式 `false` 才算关）→ `withStrongestReasoningDefault`
（`llm-register-compat.ts:585` **统一漏斗**包所有适配器）→ 把
`reasoning.defaultEffort` 改写为 `strongestDeclaredEffort(efforts)`。

`strongestDeclaredEffort` 只认 `REASONING_EFFORT_RANK` 里**登记过**的 id
（未登记一律跳过，不猜强度）。而商汤档位改成官方 `level_1..level_5` 后**没同步登记**：

```
rank:  off=0  level_1=undefined  level_3=undefined  level_5=undefined
strongestDeclaredEffort([off,level_1,level_3,level_5]) = undefined
⇒ withStrongestDefaultEffort 原样返回，defaultEffort 仍是 off ⇒ 默认不思考
对照：老的 [off,on] ⇒ "on"（以前能提档）
```

⇒ 这是把档位从 `on/off` 换成 `level_1..level_5` 时引入的**回归**
（`reasoning-default.ts` 的旧注释里还写着「它让 codearts/raccoon 的
`['off','on']` 稳定落到 `on`」）。

## 14.3 修法（方案 A）：按上游 label 语义登记强度

上游 `params.raccoon_thinking.display_levels` 自己给的 label 就是强度序：
`level_1=Minimal` / `level_2=Low` / `level_3=Medium` / `level_4=High` / `level_5=Max`。
⇒ 与同名规范档**同 rank**：

```ts
minimal: 1,  level_1: 1,
low: 3,      level_2: 3,
medium: 4,   level_3: 4,
high: 5,     level_4: 5,
max: 8,      level_5: 8,
```

⚠️ **刻意不用「简单递增 1..5」**：那样 `level_5` 只有 rank 5（= `high`），
一个 `max` 请求转发给商汤会退到 `level_3`（Medium），跨渠道映射差一档。

## 14.4 顺带修好的两处（同一个根因）

| 位置 | 修前 | 修后 |
|---|---|---|
| 聚合 / auto 渠道把 `max` 转发给商汤 | `unknown` 或 `unexpressible` | `mapped → level_5`（精确） |
| `/v1/models` 的 `openai_efforts` | 对商汤模型 `undefined` | `max` / `medium` / `minimal` |

## 14.5 验证

- 新增守卫 **14 条**（`raccoon-thinking-rank.spec.ts` 7 + `raccoon-strongest-effort.spec.ts` 7）
- **变异 4/4 有牙**：删 `level_5` 登记 / 删 `level_1` 登记 / `level_5` 改 5 / `level_3` 改乱序
- 真机（走完注册漏斗包装 + 真实上游）：

```
上游目录: can_disable=true  default_level=off  levels=[level_1,level_3,level_5]
[jet-hub] 思考档位默认取最强：raccoon/sn-deepseek-v4-1-flash-1017 off → level_5

A 开关开（默认）  选择器默认档=level_5 ⇒ wire raccoon_thinking_level="level_5"  ✅
B 开关关          选择器默认档=off      ⇒ wire raccoon_thinking_level="off"      ✅（逐字节回退）
```

- 全量 **16908 通过 / 0 失败 / 26 跳过**

## 14.6 ⚠️ 副作用（用户应在意的）

`level_5`（最大思考）会让**思考 token 与正文共享 `max_tokens`**：
实测用 `max_tokens: 100` 时，`level_5` 的思考把预算吃光，**正文为空**
（开关关的 `off` 则正常出正文）。DSH 正常请求的 `max_tokens` 很大
（目录声明 100000），一般不会撞到；但**手工压小预算调试时**会遇到。

若哪天不想要这个行为，把设置页的「默认取最强思考档」关掉即可
（关掉后逐字节回到各家自己的默认档，商汤即 `off`）。