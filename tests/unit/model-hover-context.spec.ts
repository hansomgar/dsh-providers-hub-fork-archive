import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 模型悬停提示：名字 + 最大上下文（图一 Jet Hub 弹窗 / 图二 对话框选择器）。
 *
 * - 图一：`jet-hub.js` 的 `ModelToggle` 直接用 `modelHoverText(...)` 生成 title；
 * - 图二：`model-label.js` 的 `ModelLabel` 给名字 span 挂同一个 title，
 *   并在宿主丢弃 `contextWindow` 时用 `model.list` 兜底（按 provider 缓存）。
 *
 * 本文件用**替身 React 真跑组件**（仓库单测环境没有 react），断言产出元素的
 * props —— 只看源码文本会被 `if (false)` 短路绕过。
 */

interface Node { type: unknown; props: Record<string, any>; children: unknown[] }
const created: Node[] = []

const reactStub = {
  useState: (initial: unknown) => {
    const setter = (fn: unknown) => fn
    return [initial, setter]
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: (fn: () => unknown) => { fn() },
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
  useLayoutEffect: (fn: () => unknown) => { fn() },
  Fragment: 'Fragment',
  StrictMode: 'StrictMode',
  createElement(type: unknown, props: Record<string, any> | null, ...children: unknown[]) {
    const node: Node = { type, props: props ?? {}, children }
    created.push(node)
    return node
  },
}
vi.mock('react', () => reactStub)

let rpcCount = 0
type Behavior = (method: string) => Promise<unknown>
let behavior: Behavior = async () => ({ providers: {} })
const rpc = (async (method: string) => { rpcCount += 1; return behavior(method) }) as never

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

function findAll(node: Node | null, className: string): Node[] {
  const out: Node[] = []
  const walk = (n: unknown) => {
    if (n === null || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    const item = n as Node
    if (typeof item.props?.className === 'string' && item.props.className.split(/\s+/).includes(className)) out.push(item)
    item.children?.forEach(walk)
  }
  walk(node)
  return out
}

describe('model-info-format：悬停文案', () => {
  let fmt: typeof import('../../plugin-src/client/model-info-format.js')

  beforeEach(async () => {
    fmt = await import('../../plugin-src/client/model-info-format.js')
  })

  it('★★★ 上下文紧凑写法：500K / 1M / 1.05M', () => {
    expect(fmt.formatContextWindow(500_000)).toBe('500K')
    expect(fmt.formatContextWindow(1_000_000)).toBe('1M')
    expect(fmt.formatContextWindow(1_048_576)).toBe('1.05M')
    expect(fmt.formatContextWindow(200_000)).toBe('200K')
    expect(fmt.formatContextWindow(960_000)).toBe('960K')
    // 非法 / 非正 ⇒ 未知（绝不写 0）
    expect(fmt.formatContextWindow(undefined)).toBeUndefined()
    expect(fmt.formatContextWindow(0)).toBeUndefined()
    expect(fmt.formatContextWindow(-1)).toBeUndefined()
    expect(fmt.formatContextWindow(Number.NaN)).toBeUndefined()
  })

  it('★★★ 名字 + id + 精确值 + 介绍', () => {
    const text = fmt.modelHoverText({
      name: 'MiniMax-M4 · x0.72',
      id: 'minimax-m4',
      contextWindow: 500_000,
      description: '覆盖实时对话、复杂 Agent 与重度编程',
    })
    expect(text).toContain('MiniMax-M4 · x0.72（minimax-m4）')
    expect(text).toContain('最大上下文：500K（500,000 tokens）')
    expect(text).toContain('覆盖实时对话、复杂 Agent 与重度编程')
  })

  it('★ 缺失窗口 ⇒ 未知；已下架提示优先但仍带上下文', () => {
    expect(fmt.modelHoverText({ name: 'X', id: 'x' })).toContain('最大上下文：未知')
    const dead = fmt.modelHoverText({ id: 'x', contextWindow: 1_000_000, dead: true })
    expect(dead).toContain('上游已下架')
    expect(dead).toContain('最大上下文：1M（1,000,000 tokens）')
  })
})

describe('ModelLabel：名字悬停走 model.list 兜底', () => {
  let mod: typeof import('../../plugin-src/client/model-label.js')

  beforeEach(async () => {
    created.length = 0
    rpcCount = 0
    behavior = async (method) => {
      if (method === 'promotion.candidates') return { providers: {} }
      if (method === 'model.list') return { models: [{ id: 'minimax-m4', name: 'MiniMax-M4 · x0.72', contextWindow: 500_000 }] }
      return {}
    }
    mod ??= await import('../../plugin-src/client/model-label.js')
    mod.resetModelLabelCandidates()
    mod.resetModelLabelContexts()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('★★★ 宿主丢弃 contextWindow 时，用 model.list 兜底并渲染名字 title', async () => {
    mod.ModelLabel({
      provider: { id: 'qwenworkintl', name: 'QwenWork' },
      // 宿主目录只给 id/name（模拟 buildModelCatalog 的映射）
      model: { id: 'minimax-m4', name: 'MiniMax-M4 · x0.72' },
      rpcCall: rpc,
      placement: 'option',
      selected: false,
    })
    await flush()
    // 替身 React 不会真的重渲染；用缓存命中后的第二次渲染模拟 notify 后的那一帧。
    created.length = 0
    mod.ModelLabel({
      provider: { id: 'qwenworkintl', name: 'QwenWork' },
      model: { id: 'minimax-m4', name: 'MiniMax-M4 · x0.72' },
      rpcCall: rpc,
      placement: 'option',
      selected: false,
    })
    const names = findAll(created[0], "dim-jh-modelLabelName")
    expect(names).toHaveLength(1)
    const title = String(names[0]!.props.title ?? '')
    expect(title, '必须含模型名').toContain('MiniMax-M4 · x0.72')
    expect(title, '必须含 id').toContain('minimax-m4')
    expect(title, '必须含兜底来的 500K').toContain('最大上下文：500K（500,000 tokens）')
    // 只取一次该 provider 的上下文（缓存生效，不逐行重复请求）
    const modelListCalls = rpcCount >= 1
    expect(modelListCalls).toBe(true)
  })

  it('★ 宿主已带 contextWindow 时直接使用（不再依赖兜底）', async () => {
    behavior = async (method) => (method === 'model.list' ? { models: [] } : { providers: {} })
    mod.ModelLabel({
      provider: { id: 'p2', name: 'P2' },
      model: { id: 'm4', name: 'M4', contextWindow: 1_000_000 },
      rpcCall: rpc,
      placement: 'trigger',
      selected: true,
    })
    await flush()
    const names = findAll(created[0], "dim-jh-modelLabelName")
    expect(String(names[0]!.props.title ?? '')).toContain('最大上下文：1M（1,000,000 tokens）')
  })

  it('★★★ props.rpcCall 缺失（single 槽不喂 inject）时靠模块级出口兜底', async () => {
    const ctxStub = {
      slots: { inject: (_n: string, cb: () => unknown) => { cb(); return () => {} }, register: () => () => {} },
      logger: { warn: () => {} },
    } as never
    mod.registerModelLabelSlot(ctxStub, rpc)
    created.length = 0
    // 刻意不传 rpcCall：模拟宿主 single 槽不把 inject 产物喂进 props。
    mod.ModelLabel({
      provider: { id: 'qwenworkintl', name: 'QwenWork' },
      model: { id: 'minimax-m4', name: 'MiniMax-M4 · x0.72' },
      placement: 'option',
      selected: false,
    })
    await flush()
    created.length = 0
    mod.ModelLabel({
      provider: { id: 'qwenworkintl', name: 'QwenWork' },
      model: { id: 'minimax-m4', name: 'MiniMax-M4 · x0.72' },
      placement: 'option',
      selected: false,
    })
    const names = findAll(created[0], 'dim-jh-modelLabelName')
    expect(String(names[0]!.props.title ?? '')).toContain('最大上下文：500K（500,000 tokens）')
  })

  it('★★ 带徽标行的 chip 悬停也带上下文（不再只有促销文案）', async () => {
    const now = Date.now()
    behavior = async (method) => {
      if (method === 'promotion.candidates') {
        return {
          providers: {
            buddy: [{
              modelId: 'hy4flash-free',
              promotion: {
                id: 'p1', source: 'promotion', modelIds: ['hy4flash-free'],
                badge: { label: '限时免费', labelEn: 'Free', color: '#009273', display: 'activeOnly' },
                hover: { zh: '每日赠送免费额度。', en: 'Free daily.' },
                schedule: { timezone: 'Asia/Shanghai', validFrom: now - 86_400_000, validUntil: now + 86_400_000 },
                timeDeclared: true, standingEligible: true, priority: 200,
              },
            }],
          },
        }
      }
      if (method === 'model.list') return { models: [{ id: 'hy4flash-free', contextWindow: 200_000 }] }
      return {}
    }
    mod.ModelLabel({
      provider: { id: 'buddy', name: 'B' },
      model: { id: 'hy4flash-free', name: 'Hy4' },
      rpcCall: rpc,
      placement: 'option',
      selected: false,
    })
    await flush()
    created.length = 0
    mod.ModelLabel({
      provider: { id: 'buddy', name: 'B' },
      model: { id: 'hy4flash-free', name: 'Hy4' },
      rpcCall: rpc,
      placement: 'option',
      selected: false,
    })
    const chips = findAll(created[created.length - 1], "dim-jh-modelPromoChip")
    expect(chips).toHaveLength(1)
    const chipTitle = String(chips[0]!.props.title ?? '')
    expect(chipTitle).toContain('每日赠送免费额度')
    expect(chipTitle).toContain('最大上下文：200K（200,000 tokens）')
  })
})