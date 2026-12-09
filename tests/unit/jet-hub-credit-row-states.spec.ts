/**
 * 账号卡片「积分」行的**四种状态**守卫（2026-12-09 用户报障的回归）。
 *
 * ## 缺陷形态
 *
 * `CreditBalanceRow` 原先把两种情况压成同一句「查询失败」：
 *
 * ```js
 * if (error || !balance) { ...error || '查询失败'... }
 * ```
 *
 * 而「`balance` 与 `error` 都为空」= **压根还没查过**（例如刚登录的账号，
 * 客户端 `credits` 映射里还没有它的键）。把它说成「查询失败」会把用户
 * 引去排查网络/上游，而实际上一次请求都没发生 —— 用户 2026-12-09 截图
 * （新登录的 pqww45/pqww46 显示「查询失败」）就是这一格。
 *
 * ## 判据为什么必须打在渲染结果上
 *
 * 「文案里有没有某个字面量」这种源码断言挡不住三元/短路写法（本仓库
 * `notice-shape.spec.ts` 已经踩过三次）。这里用 `__creditBalanceRowForTest`
 * 逃生口**真渲染**，断言 `dd` 的 children 与 `data-tone`。
 */
import { describe, expect, it, vi } from 'vitest'

/** 与 `jet-hub-panel-wiring.spec.ts` 同款 React 替身：记录 createElement 调用。 */
interface Element {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

const elements: Element[] = []

vi.mock('react', () => ({
  createElement: (type: unknown, props: unknown, ...children: unknown[]): null => {
    elements.push({ type, props: (props ?? {}) as Record<string, unknown>, children })
    return null
  },
  Fragment: 'Fragment',
  StrictMode: 'StrictMode',
  Component: class {},
}))

async function renderRow(props: Record<string, unknown>): Promise<Element[]> {
  elements.length = 0
  const mod = await import('../../plugin-src/client/jet-hub.js')
  const row = (mod as unknown as { __creditBalanceRowForTest?: (p: unknown) => unknown })
    .__creditBalanceRowForTest
  if (typeof row !== 'function') throw new Error('__creditBalanceRowForTest 未导出：守卫无法覆盖')
  row({ provider: 'qwenworkintl', actions: null, ...props })
  return [...elements]
}

/** 所有 `dd` 格（有读数时会渲染多个桶，故不能只取最后一个）。 */
interface Cell { text: string; tone: string; title: string }

function cells(list: Element[]): Cell[] {
  return list
    .filter((e) => e.type === 'dd')
    .map((e) => ({
      text: e.children.map((c) => (c === null || c === undefined ? '' : String(c))).join(''),
      tone: String(e.props['data-tone'] ?? ''),
      title: String(e.props.title ?? ''),
    }))
}

/** 取「余额」那一格（单值时是最后一个）。 */
function balanceCell(list: Element[]): Cell | undefined {
  const all = cells(list)
  return all[all.length - 1]
}

/**
 * 整个行拼起来的文本（**扫所有元素**，不只 dd）。
 *
 * ⚠️ 有读数时数字渲染在 `<strong>` 里、`dd` 的 children 全是 `null`
 *（实测：`dt`=积分 / `strong`=700 / `dd` children 全 null）⇒ 只看 dd 会漏。
 */
function allText(list: Element[]): string {
  return list
    .flatMap((e) => e.children.map((c) => (c === null || c === undefined || typeof c === 'object' ? '' : String(c)))
      .concat([String(e.type)])
      .concat(Object.values(e.props).map((v) => String(v)))
    )
    .join(' ')
}

describe('账号卡片积分行的状态区分', () => {
  it('★ 有 error ⇒ 显示**真实原因**（warn），而不是泛泛的「查询失败」', async () => {
    const cell = balanceCell(await renderRow({ balance: null, error: '凭据未配置' }))
    expect(cell?.text).toBe('凭据未配置')
    expect(cell?.tone).toBe('warn')
  })

  it('★ 没有读数（balance 与 error 都为空）⇒ 显示 `—`（muted），**绝不能**说成「查询失败」', async () => {
    const cell = balanceCell(await renderRow({ balance: undefined, error: undefined }))
    expect(cell?.text, '这一格是「还没查」，说成失败会误导用户去排查网络').toBe('—')
    expect(cell?.tone).toBe('muted')
    expect(cell?.text).not.toContain('查询失败')
  })

  it('★ 没有读数时 hover 文案要解释「尚未查询」', async () => {
    const cell = balanceCell(await renderRow({ balance: null, error: undefined }))
    expect(cell?.title).toContain('尚未查询')
  })

  it('★ 有读数 ⇒ 显示数字（不再走兜底）', async () => {
    const list = await renderRow({
      balance: {
        total: 700,
        packages: [{ name: '每日额度', unit: '积分', remaining: 700, total: 700, used: 0, active: true }],
      },
      error: undefined,
    })
    const text = allText(list)
    expect(text).toContain('700')
    /** ⚠️ 不能出现兜底文案（那说明又走了 error/!balance 分支）。 */
    expect(text).not.toContain('查询失败')
    expect(text).not.toBe('—')
  })

  it('★ 读取中 ⇒ 「读取中…」（与「没有读数」区分）', async () => {
    const cell = balanceCell(await renderRow({ balance: undefined, error: undefined, loading: true }))
    expect(cell?.text).toContain('读取中')
    expect(cell?.tone).toBe('muted')
  })
})

describe('登录成功后要补一次积分查询', () => {
  /**
   * ⚠️ **如实登记：这一条是「结构位置」断言，不是行为级断言。**
   *
   * 登录轮询跑在 `setInterval` 里，用点击回调 + 假时钟驱动整条流程代价很高，
   * 本轮未做（见提交说明的「无牙登记」）。这里只锁住「`loadAccounts()` 之后
   * 紧跟一次 `loadCredits(true)`」，防止被误删/误改；真正的端到端验证走真机。
   */
  it('源码位置：`await loadAccounts()` 之后紧跟 `await loadCredits(true)`（弱守卫，已登记）', async () => {
    const { readFileSync } = await import('node:fs')
    const text = readFileSync(new URL('../../plugin-src/client/jet-hub.js', import.meta.url), 'utf8')
    /** 取 login.poll 成功分支那一段（`done` 判据之后到 stopPoll 之前） */
    const at = text.indexOf("if (!pollRes?.done) return")
    expect(at, '找不到 login.poll 的成功分支').toBeGreaterThan(-1)
    const seg = text.slice(at, at + 2600)
    const order = /await loadAccounts\(\);\s*\n\s*[^\n]*\n\s*\n?[\s\S]*await loadCredits\(true\);\s*\n\s*stopPoll\(\);\s*\n\s*if \(onSettled\) onSettled\(\);/
    expect(order.test(seg), '登录成功后没有补 loadCredits(true) ⇒ 新账号积分会停在「—」').toBe(true)
  })
})
