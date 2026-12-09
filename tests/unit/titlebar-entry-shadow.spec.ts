/**
 * ★★★ 顶部菜单入口「时不时失灵」的回归守卫（2026-12-07）。
 *
 * ## 实测根因
 *
 * 外层 `MutationObserver` 盯 `document.documentElement`，但 **`subtree: true`
 * 不穿越 Shadow 边界**（DOM 规范硬约束）。真实浏览器实测：
 *
 * ```
 * document 层插入元素    ⇒ observer 触发 1 次  ✅
 * shadow 内部 innerHTML  ⇒ observer 触发 0 次  ❌
 * ```
 *
 * 我们的按钮在 `[data-windows-menu]` 的 shadowRoot 内 ⇒ 宿主只重建 shadow
 * 内部时按钮丢失且收不到通知 ⇒ 入口消失（「时不时失灵」）。
 *
 * ## 为什么用手写替身而不是 happy-dom / jsdom
 *
 * 本项目**没有装**这两个包（`package.json` 里只有 vitest）。为一条用例引入
 * 一整个 DOM 实现不划算 ⇒ 用最小替身，只实现本模块真正用到的 API
 * （`querySelector` / `createElement` / `addEventListener` /
 * `attachShadow` / `MutationObserver`）。
 *
 * ⚠️ 替身必须**忠实模拟两条关键语义**，否则守卫无牙：
 *   ① `observe(documentElement, {subtree:true})` **收不到** shadow 内部改动；
 *   ② `observe(bar)` **收得到** bar 的 childList 改动。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

/* ─────────────────────────── 最小 DOM 替身 ─────────────────────────── */

interface FakeNode {
  tagName: string
  textContent: string
  parentNode: FakeNode | null
  children: FakeNode[]
  attrs: Map<string, string>
  listeners: Map<string, Array<(e: unknown) => void>>
  shadowRoot: FakeShadow | null
  setAttribute(k: string, v: string): void
  getAttribute(k: string): string | null
  removeChild(c: FakeNode): void
  appendChild(c: FakeNode): void
  addEventListener(type: string, fn: (e: unknown) => void): void
  dispatchEvent(e: unknown): void
  querySelector(sel: string): FakeNode | null
}

interface FakeShadow {
  innerHTML: string
  children: FakeNode[]
  querySelector(sel: string): FakeNode | null
  appendChild(c: FakeNode): void
}

/** 极简选择器匹配：只支持 `[attr]` 与 `[attr="v"]` 与 tag 名。 */
function matches(node: FakeNode, sel: string): boolean {
  const attrEq = /^\[([\w-]+)="([^"]*)"\]$/.exec(sel)
  if (attrEq !== null) return node.getAttribute(attrEq[1]!) === attrEq[2]
  const attrOnly = /^\[([\w-]+)\]$/.exec(sel)
  if (attrOnly !== null) return node.getAttribute(attrOnly[1]!) !== null
  return node.tagName.toLowerCase() === sel.toLowerCase()
}

function makeNode(tagName: string): FakeNode {
  const node: FakeNode = {
    tagName,
    textContent: '',
    parentNode: null,
    children: [],
    attrs: new Map(),
    listeners: new Map(),
    shadowRoot: null,
    setAttribute(k, v) { node.attrs.set(k, v) },
    getAttribute(k) { return node.attrs.has(k) ? node.attrs.get(k)! : null },
    removeChild(c) {
      const i = node.children.indexOf(c)
      if (i >= 0) node.children.splice(i, 1)
      c.parentNode = null
    },
    appendChild(c) {
      node.children.push(c)
      c.parentNode = node
      shadowWatchers.forEach((w) => { if (w.target === node) w.fn() })
    },
    addEventListener(type, fn) {
      const list = node.listeners.get(type) ?? []
      list.push(fn)
      node.listeners.set(type, list)
    },
    dispatchEvent(e) {
      for (const fn of node.listeners.get((e as { type?: string }).type ?? '') ?? []) fn(e)
    },
    querySelector(sel) {
      for (const c of node.children) {
        if (matches(c, sel)) return c
        const deep = c.querySelector(sel)
        if (deep !== null) return deep
      }
      return null
    },
  }
  return node
}

/** 记录所有 `observe` 调用，供断言「内层 observer 挂在 bar 上」。 */
const shadowWatchers: Array<{ target: FakeNode; fn: () => void }> = []
let observedTargets: FakeNode[] = []

function makeShadow(): FakeShadow {
  const shadow: FakeShadow = {
    innerHTML: '',
    children: [],
    appendChild(c) {
      shadow.children.push(c)
      c.parentNode = makeNode('shadow-root-owner')
      /** ⚠️ shadow 内部改动**只**通知挂在 shadow 内部元素上的 observer。 */
      shadowWatchers.forEach((w) => { if (w.target === c.parentNode) w.fn() })
    },
    querySelector(sel) {
      for (const c of shadow.children) {
        if (matches(c, sel)) return c
        const deep = c.querySelector(sel)
        if (deep !== null) return deep
      }
      return null
    },
  }
  return shadow
}

/** 一套完整世界：documentElement → body → host(带 shadow) → menubar */
function makeWorld() {
  shadowWatchers.length = 0
  observedTargets = []

  const documentElement = makeNode('html')
  const body = makeNode('body')
  documentElement.appendChild(body)

  const host = makeNode('div')
  host.setAttribute('data-windows-menu', '')
  body.appendChild(host)

  const shadow = makeShadow()
  host.shadowRoot = shadow

  const menubar = makeNode('div')
  menubar.setAttribute('role', 'menubar')
  shadow.children.push(menubar)

  const doc = {
    documentElement,
    createElement: (tag: string) => makeNode(tag),
    querySelector: (sel: string) => documentElement.querySelector(sel),
  }

  class FakeMutationObserver {
    private fn: () => void
    constructor(fn: () => void) { this.fn = fn }
    observe(target: FakeNode) {
      observedTargets.push(target)
      shadowWatchers.push({ target, fn: this.fn })
    }
    disconnect() {
      for (let i = shadowWatchers.length - 1; i >= 0; i -= 1) {
        if (shadowWatchers[i]!.fn === this.fn) shadowWatchers.splice(i, 1)
      }
    }
  }

  return { doc, documentElement, body, host, shadow, menubar, FakeMutationObserver }
}

/* ─────────────────────────── 用例 ─────────────────────────── */

/** 用给定世界加载模块（模块用裸 `document` / `MutationObserver`）。 */
async function loadTitlebar(world: ReturnType<typeof makeWorld>) {
  const g = globalThis as unknown as Record<string, unknown>
  const saved = {
    document: g.document,
    MutationObserver: g.MutationObserver,
  }
  g.document = world.doc
  g.MutationObserver = world.FakeMutationObserver
  vi.resetModules()
  const mod = await import('../../plugin-src/client/jet-hub-titlebar.js')
  const restore = () => {
    g.document = saved.document
    g.MutationObserver = saved.MutationObserver
  }
  return { mod, restore }
}

let restoreFn: (() => void) | undefined
beforeEach(() => {
  restoreFn?.()
  restoreFn = undefined
})

describe('★★★ 顶部菜单 JetHub 入口（Shadow DOM 补挂）', () => {
  it('★★★ 首次 start ⇒ 按钮插进 menubar', async () => {
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore
    mod.startJetHubTitlebarEntry()
    const btn = world.menubar.querySelector('[data-jet-hub-titlebar]')
    expect(btn, '★ 必须插进 shadowRoot 内的 menubar').not.toBeNull()
    expect(btn?.textContent).toBe('JetHub')
    mod.stopJetHubTitlebarEntry()
  })

  it('★★★ 必须把 observer **也挂到 menubar 本体**上（本次修复的核心）', async () => {
    /**
     * 只挂 `documentElement` 时，shadow 内部重建收不到通知 ⇒ 按钮永久消失。
     * 本用例断言「观察目标里包含 menubar」，这是修复的直接证据。
     */
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore
    mod.startJetHubTitlebarEntry()
    expect(
      observedTargets.includes(world.menubar),
      '★★★ 内层 observer 必须 observe(menubar)，否则 shadow 内重建丢失按钮',
    ).toBe(true)
    mod.stopJetHubTitlebarEntry()
  })

  it('★★★ **认领路径**也必须挂内层 observer（不只是新建路径）', async () => {
    /**
     * ⚠️ 只断言「某处调了 ensureInnerObserver」是**无牙**的（变异实测）：
     *    新建与认领是两条独立分支，删掉任一条另一条仍会挂上。
     * ⇒ 必须专门走**认领路径**（预置节点 ⇒ mount 走 existing 分支）
     *    然后断言 menubar 被 observe 了。
     */
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore

    /** 预置一个已有标记的节点 ⇒ mount 一定走认领分支。 */
    const pre = makeNode('button')
    pre.setAttribute('data-jet-hub-titlebar', '')
    pre.setAttribute('data-jet-hub-wired', 'v2')
    world.menubar.appendChild(pre)

    mod.startJetHubTitlebarEntry()
    expect(
      observedTargets.includes(world.menubar),
      '★★★ 认领分支也必须挂内层 observer（否则热重载后 shadow 重建就丢失）',
    ).toBe(true)
    mod.stopJetHubTitlebarEntry()
  })

  it('★★★ shadow 内部重建 ⇒ 按钮自动补挂', async () => {
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore
    mod.startJetHubTitlebarEntry()
    expect(world.menubar.querySelector('[data-jet-hub-titlebar]')).not.toBeNull()

    /** 模拟宿主重建菜单条内部：按钮被整体丢弃。 */
    world.menubar.children.length = 0
    /** 触发内层 observer（模拟 childList 变化）。 */
    for (const w of [...shadowWatchers]) if (w.target === world.menubar) w.fn()

    expect(
      world.menubar.querySelector('[data-jet-hub-titlebar]'),
      '★★★ shadow 内重建后必须自动补挂',
    ).not.toBeNull()
    mod.stopJetHubTitlebarEntry()
  })

  it('★★★ 认领已有节点时必须补绑监听器（热重载后仍可点击）', async () => {
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore

    /** 造一个「属性在、但没绑过本模块监听器」的节点（旧模块留下的）。 */
    const stale = makeNode('button')
    stale.setAttribute('data-jet-hub-titlebar', '')
    stale.textContent = 'JetHub'
    world.menubar.appendChild(stale)

    const opened = vi.fn()
    mod.setJetHubTitlebarOpener(opened)
    mod.startJetHubTitlebarEntry()

    stale.dispatchEvent({ type: 'click' })
    expect(opened, '★★ 认领的节点必须补绑 click').toHaveBeenCalledTimes(1)
    mod.stopJetHubTitlebarEntry()
  })

  it('★★★ 已有本模块标记的节点不得重复绑（幂等）', async () => {
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore
    const opened = vi.fn()
    mod.setJetHubTitlebarOpener(opened)
    mod.startJetHubTitlebarEntry()

    const btn = world.menubar.querySelector('[data-jet-hub-titlebar]')!
    /** 反复触发 mount（模拟 observer 多次回调）。 */
    for (const w of [...shadowWatchers]) if (w.target === world.menubar) w.fn()
    for (const w of [...shadowWatchers]) if (w.target === world.menubar) w.fn()

    btn.dispatchEvent({ type: 'click' })
    expect(opened, '★★ 多次 mount 后点击只能触发一次（不得重复绑）').toHaveBeenCalledTimes(1)
    mod.stopJetHubTitlebarEntry()
  })

  it('★★★ stop 必须移除节点', async () => {
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore
    mod.startJetHubTitlebarEntry()
    expect(world.menubar.querySelector('[data-jet-hub-titlebar]')).not.toBeNull()
    mod.stopJetHubTitlebarEntry()
    expect(
      world.menubar.querySelector('[data-jet-hub-titlebar]'),
      '★ 卸载后不得残留',
    ).toBeNull()
  })

  it('★★ stop 后 shadow 再变化不得把按钮插回来', async () => {
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore
    mod.startJetHubTitlebarEntry()
    mod.stopJetHubTitlebarEntry()
    world.menubar.children.length = 0
    for (const w of [...shadowWatchers]) if (w.target === world.menubar) w.fn()
    expect(
      world.menubar.querySelector('[data-jet-hub-titlebar]'),
      '★★ 已 stop ⇒ observer 必须已断开',
    ).toBeNull()
  })

  it('★★★ stop 必须**真的断开**内层 observer（不得靠 mounted 兜底）', async () => {
    /**
     * ⚠️ 上一格**够不着**这条：`mount()` 开头有 `if (!state.mounted) return`
     *    兜底，所以就算 observer 没 disconnect，按钮也插不回来 ⇒ 变异无牙。
     *
     * ⇒ 直接断言「观察表里已没有指向 menubar 的 watcher」：
     *    `disconnect` 必须真的把回调摘掉。
     */
    const world = makeWorld()
    const { mod, restore } = await loadTitlebar(world)
    restoreFn = restore
    mod.startJetHubTitlebarEntry()
    const before = shadowWatchers.filter((w) => w.target === world.menubar).length
    expect(before, '★ 启动后应有内层 watcher').toBeGreaterThan(0)

    mod.stopJetHubTitlebarEntry()
    expect(
      shadowWatchers.filter((w) => w.target === world.menubar).length,
      '★★★ stop 必须 disconnect 内层 observer（否则留着对旧 bar 的引用）',
    ).toBe(0)
  })
})

/**
 * ★★★ 「更新 / 热重载后顶部入口点不动」的回归（2026-12-09）。
 *
 * 根因：旧版 click 闭包捕获**当时模块**的 opener；重载后 DOM 按钮残留、
 * `WIRED_MARK` 常量不变 ⇒ 不补绑 ⇒ 点击走旧模块（已注销）⇒ 静默无操作。
 * 修法：opener 存 `globalThis` 共享 holder，**点击时**读取 ⇒ 任何版本的
 * 监听器都调到当前模块。这里用 `vi.resetModules()` 模拟两次加载来钉住它。
 */
describe('★★★ 热重载后顶部入口仍有效（共享 holder）', () => {
  const OPENER_KEY = '__dshJetHubTitlebarOpener'

  it('★★★ 旧按钮残留 + 新模块注入 ⇒ 点击走**新** opener', async () => {
    const world = makeWorld()
    const openedA = vi.fn()
    const openedB = vi.fn()

    /** 第一次加载：建按钮、绑 A。 */
    const a = await loadTitlebar(world)
    a.mod.setJetHubTitlebarOpener(openedA)
    a.mod.startJetHubTitlebarEntry()
    const btn = world.menubar.querySelector('[data-jet-hub-titlebar]')!
    expect(btn).not.toBeNull()

    /** 模拟热重载：**不 stop**（旧按钮/旧监听器残留），重新求值模块并注入 B。 */
    const b = await loadTitlebar(world)
    b.mod.setJetHubTitlebarOpener(openedB)
    b.mod.startJetHubTitlebarEntry()

    btn.dispatchEvent({ type: 'click' })
    expect(openedB, '★★★ 点击必须调到当前模块的 opener').toHaveBeenCalledTimes(1)
    expect(openedA, '★★★ 不得再调旧模块的 opener').not.toHaveBeenCalled()

    b.mod.stopJetHubTitlebarEntry()
    b.restore()
    a.restore()
  })

  it('★★★ 旧模块 stop 不得抹掉新模块已注入的 holder（身份比对）', async () => {
    const world = makeWorld()
    const openedA = vi.fn()
    const openedB = vi.fn()

    const a = await loadTitlebar(world)
    a.mod.setJetHubTitlebarOpener(openedA)
    a.mod.startJetHubTitlebarEntry()

    const b = await loadTitlebar(world)
    b.mod.setJetHubTitlebarOpener(openedB)

    /** 旧模块此时才 stop（真实重载顺序可能如此）⇒ 不得清掉 B 的 holder。 */
    a.mod.stopJetHubTitlebarEntry()
    const g = globalThis as unknown as Record<string, unknown>
    expect(g[OPENER_KEY], '★★★ 旧 stop 只能清自己那份，不能抹掉新的').toBe(openedB)

    b.mod.startJetHubTitlebarEntry()
    const btn = world.menubar.querySelector('[data-jet-hub-titlebar]')!
    btn.dispatchEvent({ type: 'click' })
    expect(openedB).toHaveBeenCalledTimes(1)

    b.mod.stopJetHubTitlebarEntry()
    b.restore()
    a.restore()
  })
})
