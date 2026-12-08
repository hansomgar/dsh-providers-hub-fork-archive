/**
 * ★★★ **商汤小浣熊官方客户端的 wire 指纹**（2026-12-09 抓包实测，app v1.3.0）。
 *
 * ## 官方是**两套客户端**，不是一套
 *
 * | 档案 | 发出者 | 覆盖端点 | 头数 |
 * |---|---|---|---|
 * | **C. Python OpenAI SDK** | `box-agent-acp.exe` | `POST /api/web/llm/v2/chat/completions` | **26** |
 * | **A. Electron 渲染层** | `商汤小浣熊.exe` | `/api/web/auth/*`、`/points/*`、`/office/*` | **19** |
 * | **B. Python httpx 裸请求** | `box-agent-acp.exe` | `GET /api/web/llm/v2/model_catalog` | **5–6** |
 *
 * ⇒ **用一套头打所有端点，本身就是「不像官方」的特征**。
 *
 * ⚠️ 本模块**刻意不 import 任何业务模块**（`raccoon.ts` / `raccoon-product.ts`）：
 * 那两家互相依赖（`raccoon-product.ts` 在**模块顶层**用 `RACCOON_API_BASE` 构造
 * `RACCOON`），把指纹塞进去会形成 ESM 循环 ⇒ 循环下读到 `undefined`
 * （TDZ 静默坑，运行期才炸）。抽成无依赖的独立模块即可彻底避开。
 *
 * @module src/raccoon-fingerprint
 */
import { release as osRelease } from 'node:os'

/**
 * ★★★ **官方对话端点的 wire 指纹**（Profile C，2026-12-09 抓包实测）。
 *
 * 官方 `box-agent-acp.exe` 用 **Python httpx + OpenAI SDK**，抓包（app v1.3.0）逐字节取证：
 * 26 个头、混用大小写（`X-Stainless-*` 大写 / `x-client-*` 小写）、顺序固定。
 *
 * ⚠️ **这些值必须整体一致**：官方 v1.2.9 → v1.3.0 只改了 `clientVersion`，
 * SDK 2.8.0 / CPython 3.12.13 / `other:amd64` / read-timeout 全都没动。
 * ⇒ 单独把某一项改成「更新」的值，会让指纹自相矛盾（比"旧版本"更可疑）。
 *
 * ⚠️ `stainlessArch` 的 `other:amd64` 不是笔误 —— 官方在 Windows 上
 * Python `platform.machine()` 返回 `AMD64`，Stainless 认不出于是回落
 * `other:` + 原值。**必须逐字照抄**。
 */
export const RACCOON_CHAT_IDENTITY = Object.freeze({
  acceptEncoding: 'gzip, deflate',
  connection: 'keep-alive',
  accept: 'application/json',
  contentType: 'application/json',
  userAgent: 'AsyncOpenAI/Python 2.8.0',
  stainlessLang: 'python',
  stainlessPackageVersion: '2.8.0',
  stainlessOs: 'Windows',
  stainlessArch: 'other:amd64',
  stainlessRuntime: 'CPython',
  stainlessRuntimeVersion: '3.12.13',
  stainlessAsync: 'async:asyncio',
  stainlessRawResponse: 'true',
  stainlessRetryCount: '0',
  stainlessReadTimeout: '1200.0',
  clientName: '@raccoon/office-desktop',
  clientPlatform: 'desktop-windows-x64',
  clientVersion: 'v1.3.0',
  clientChannel: 'official',
})

/**
 * ★★★ **官方渲染层（Electron）的浏览器指纹**（Profile A，2026-12-09 抓包实测）。
 *
 * 用于**业务端点**（`/auth/*`、`/points/*`、`/office/*`）—— 这些请求官方是
 * `商汤小浣熊.exe`（Electron）发的，带 `sec-ch-ua*` / `Origin` / `Sec-Fetch-*`。
 *
 * ⚠️ 浏览器层与对话层是**两套不同 UA**：
 *  - 这里：`Mozilla/5.0 … 商汤小浣熊/1.3.0 Chrome/146…Electron/41.0.1`（含**中文**）
 *  - 对话层：`AsyncOpenAI/Python 2.8.0`
 * 用错就露馅。
 *
 * ⚠️ `clientVersion` 在此层**没有 v 前缀**（`1.3.0`），而对话层是 `v1.3.0`。
 */
export const RACCOON_BROWSER_IDENTITY = Object.freeze({
  /**
   * ⚠️ 官方原值含 `zstd`（`gzip, deflate, br, zstd`），我们**故意去掉 zstd**：
   * Node 22 的 `zlib` 没有 zstd 解压（Node 24 才有），声明了却解不开会让
   * 业务端点整个读不到（实测 `response.json()` 直接抛）。**声明与实现必须一致** ——
   * 这比「多一个和官方一致的 token 却收不到有效响应」划算得多。
   */
  acceptEncoding: 'gzip, deflate, br',
  connection: 'keep-alive',
  accept: '*/*',
  contentType: 'application/json',
  acceptLanguage: 'zh-CN',
  secChUa: '"Not-A.Brand";v="24", "Chromium";v="146"',
  secChUaPlatform: '"Windows"',
  secChUaMobile: '?0',
  origin: 'raccoon-desktop://shell',
  secFetchSite: 'cross-site',
  secFetchMode: 'cors',
  secFetchDest: 'empty',
  /** ⚠️ 含中文品牌名，必须按 UTF-8 字节发（raw socket，或 fetch 的 latin1 承载）。 */
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
    + '商汤小浣熊/1.3.0 Chrome/146.0.7680.72 Electron/41.0.1 Safari/537.36',
  clientName: 'raccoon-work',
  clientPlatform: 'desktop-windows',
  clientVersion: '1.3.0',
  /** 主界面。设置页·资源页用 `settings.resource`（积分账单在那拉）。 */
  clientPageMain: 'local-agent',
  clientPageResource: 'settings.resource',
})

/**
 * 本机 Windows 版本串（官方 `x-client-os-version` 的取值，实测 `10.0.26100`）。
 *
 * ⚠️ 这是**唯一该动态取**的指纹项 —— 它和机器强相关，写死反而错。
 * 非 Windows 回落到抓包快照值。
 */
export function raccoonOsVersion(): string {
  if (process.platform !== 'win32') return '10.0.26100'
  return osRelease()
}