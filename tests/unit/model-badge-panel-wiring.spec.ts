import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **徽标全链路透传到设置页**（2026-12-03 用户要求）。
 *
 * 用户原话：
 * > 「这些微标除了在模型选择列表会出现，也要在供应商的模型弹窗里面的列表出现呀」
 *
 * ## 改前的真缺陷
 *
 * 适配器**已经算好**徽标（`trae-adapter.ts` 的 `toCatalogEntry` 里
 * `promotionBadgeFor(...)`），但 RPC 的返回类型把它**丢掉了**：
 *
 * ```ts
 * models: Array<{ id: string; name: string; description?: string }>
 *                                     // ↑ 没有 badge
 * ```
 *
 * ⇒ 供应商弹窗（设置页）拿不到 data，永远画不出徽标。
 *
 * ## 现在三段全通
 *
 * ```
 * 适配器 toCatalogEntry → LlmModelInfo.badge   （宿主已有该字段）
 *      ↓  model.list 透传
 * RpcModelListEntry.badge                     （types.ts 新增）
 *      ↓  客户端渲染
 * .dim-jh-modelBadge 徽标                      （jet-hub.js）
 * ```
 */

const RPC = readFileSync(resolve(process.cwd(), 'src/jet-hub-rpc.ts'), 'utf8')
const TYPES = readFileSync(resolve(process.cwd(), 'src/types.ts'), 'utf8')
const CLIENT = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub.js'), 'utf8')
const STYLES = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub-styles.js'), 'utf8')
// 文案解析已收敛到共享格式化模块（行 title 与徽标共用 badgeTextOf）。
const FORMAT = readFileSync(resolve(process.cwd(), 'plugin-src/client/model-info-format.js'), 'utf8')

describe('★★★ 服务端：model.list 必须透传 badge', () => {
  it('★★★ RpcModelListEntry 必须有 badge 字段', () => {
    expect(
      TYPES,
      '★★★ 类型里没有 badge ⇒ 客户端拿不到、TS 也会拦',
    ).toMatch(/interface RpcModelListEntry[\s\S]{0,3000}badge\?:/)
  })

  it('★★★ model.list 的「缺失不落键」语义（不写 badge: undefined）', () => {
    /**
     * ⚠️ 写 `badge: undefined` 会让 `JSON.stringify` 丢键，与「明确没有徽标」
     * 同形 —— 仓内 `lobsterai-adapter.ts:1253` 记过同一个坑。
     */
    const hits = RPC.match(/model\.badge === undefined \? \{\} : \{ badge: model\.badge \}/g) ?? []
    expect(
      hits.length,
      '★★★ 两条目录分支（listAllModels 主路 / listModels 退化路）都必须透传，且必须是三元展开',
    ).toBeGreaterThanOrEqual(2)
  })

  it('★★ 不得直接写 `badge: model.badge`（那会落 undefined 键）', () => {
    expect(
      RPC,
      '★★ 必须用「缺失不落键」的展开形式',
    ).not.toMatch(/[^?]\s{2}badge: model\.badge,/)
  })

  it('★★★ 中间载体 catalog / models 的局部类型也必须带 badge', () => {
    /**
     * ⚠️ 这两处是**局部类型标注**（不是 RpcModelListEntry）。漏了它们，
     * `model.badge` 读不到 ⇒ TS 直接报 `TS2339 Property 'badge' does not exist`
     * （我第一版就是这么被咬的，改了三处才通）。
     */
    expect(RPC, '★★★ catalog 中间类型必须带 badge').toMatch(/let catalog: Array<\{[\s\S]{0,900}badge\?:/)
    expect(RPC, '★★★ models 中间类型必须带 badge').toMatch(/let models: Array<\{[\s\S]{0,900}badge\?:/)
  })
})

describe('★★★ 客户端：设置页必须渲染徽标', () => {
  it('★★★ 模型行必须渲染 .dim-jh-modelPromoBadge', () => {
    expect(CLIENT, '★★★ 不渲染 ⇒ 用户看不到（正是本次报障）').toContain("className: 'dim-jh-modelPromoBadge'")
  })

  it('★★★ 文案两种形状都要认（string 与 { en, zh }）', () => {
    /**
     * 宿主 `LlmModelBadge.text` 可能是 `string`（单语）或 `{ en, zh, ... }`（分语）。
     * 只认一种会漏掉一半 provider。
     *
     * ⚠️ **必须锚到「真的被调用」，不能只查字样存在**
     *（变异 M6 第一版无牙：我把分支改成 `if (false && ...)` 后，
     *  正则仍匹配到那段字样 ⇒ 用例照样全绿）。
     * ⇒ 断言 `if` 的开头**不得**被 `false &&` 短路。
     */
    expect(FORMAT, '★★ 必须认 string').toMatch(/if \(typeof raw === 'string'\) text = raw/)
    expect(FORMAT, '★★★ 必须认 { en, zh } 对象').toMatch(/if \(typeof raw\.zh === 'string' && raw\.zh\.length > 0\) text = raw\.zh/)
    expect(
      FORMAT,
      '★★★ 该分支不得被 `false &&` 之类短路禁用（变异 M6 的形态）',
    ).not.toMatch(/if \(false &&[^)]*typeof raw\.zh/)
    // 行 title 与徽标必须共用同一解析（单一实现），不许各写一套。
    expect(CLIENT, '★★ 客户端必须调用共享 badgeTextOf').toContain('badgeTextOf(')
  })

  it('★★★ 取不到文案 ⇒ 不画（不画 [object Object]）', () => {
    expect(CLIENT, '★★★ 空文案必须返回空数组').toMatch(/if \(trimmed\.length === 0\) return \[\]/)
  })

  it('★★ 徽标放在 id **之前**（避免被 ellipsis 裁掉）', () => {
    const badgeAt = CLIENT.indexOf("className: 'dim-jh-modelPromoBadge'")
    const idAt = CLIENT.indexOf("className: 'dim-jh-modelId'", badgeAt - 2000)
    expect(badgeAt, '徽标必须在文件里').toBeGreaterThan(0)
    expect(idAt, '模型 id 也必须找到').toBeGreaterThan(0)
    expect(
      badgeAt,
      '★★ 徽标必须在 id 之前 —— `dim-jh-modelId` 有 max-width 46% 与 ellipsis，挂后面会被裁',
    ).toBeLessThan(idAt)
  })

  it('★★ tone 四种都要有对应样式（含兜底 neutral）', () => {
    expect(STYLES, '★ 基础样式缺失').toContain('.dim-jh-modelPromoBadge {')
    for (const tone of ['success', 'warning', 'info']) {
      expect(STYLES, `★ tone=${tone} 需要专属配色`).toContain(`.dim-jh-modelPromoBadge[data-tone="${tone}"]`)
    }
  })

  it('★★★ 类名必须与既有 `dim-jh-modelBadge` **区分开**（本轮真踩的坑）', () => {
    /**
     * ⚠️⚠️ **2026-12-03 实际踩到的坑，必须留守卫**。
     *
     * 我第一版把新徽标也叫 `.dim-jh-modelBadge` —— 而那个类名**早就被占用**：
     * 网关弹窗用它画「图片能力 / 需对照」两枚标记（见 `jet-hub.js` 的
     * `GatewayEffortRow` / 模型能力行）。
     *
     * 后果不是编译错，而是**更难查的形态**：
     * - 用户看到「没微标」，而我查产物时 `dim-jh-modelBadge` **出现 6 次** ——
     *   全是旧用途，看上去「类名在、样式在」，实际新代码**一根都没进去**；
     * - 即便新代码进去了，旧规则（`background: success-light`）也会
     *   **覆盖**新规则配色 ⇒ 徽标画成错误颜色。
     *
     * ## ⚠️ 断言必须锚到 `key: 'promoBadge'`（变异 M1 第一版无牙）
     *
     * 只查 `className: 'dim-jh-modelBadge'` 会**误命中旧用途那两处**
     * （它们本来就是那个类名）⇒ 把新代码改回旧类名，用例照样全绿。
     * ⇒ 必须用**新代码独有的 `key`** 做锚点，再判它旁边的 className。
     */
    const promoBlock = CLIENT.match(/key: 'promoBadge',\s*\n\s*className: '([^']+)'/)
    expect(
      promoBlock,
      '★★★ 找不到 key=promoBadge 的渲染块 —— 新徽标的锚点丢了',
    ).not.toBeNull()
    expect(
      promoBlock![1],
      '★★★ 新徽标必须用独立类名 dim-jh-modelPromoBadge（撞用旧名会被旧样式覆盖且产物里难分辨）',
    ).toBe('dim-jh-modelPromoBadge')
  })

  it('★★★ 样式表里两套类名并存（旧用途不能被改名误伤）', () => {
    /**
     * ⚠️ 反向守卫：改名时**不能**把旧的 `.dim-jh-modelBadge` 规则一起改掉 ——
     * 那会让网关弹窗的「图片能力 / 需对照」标记失去样式。
     *
     * ⚠️ **必须锚到带旧用色的那条规则**（变异 M3 第一版无牙）：
     * 只查 `.dim-jh-modelBadge {` 字样会命中断言文件自身的字符串，
     * 或被新规则误命中 ⇒ 改成锚「旧规则特有的 success-light 背景」。
     */
    expect(
      STYLES,
      '★ 旧类名规则必须仍在，且保留它原有的 success-light 背景（网关弹窗用）',
    ).toMatch(/\.dim-jh-modelBadge \{[\s\S]{0,300}success-light/)
    expect(STYLES, '★★ 新类名规则也必须在').toContain('.dim-jh-modelPromoBadge {')
  })

  it('★★★ 样式块不得引入反引号（仓内红线）', () => {
    const count = (STYLES.match(/`/g) ?? []).length
    expect(
      count,
      '★★★ jet-hub-styles.js 只允许 STYLES 首尾 2 个反引号 —— 注释里多一个会提前闭合模板',
    ).toBe(2)
  })
})
