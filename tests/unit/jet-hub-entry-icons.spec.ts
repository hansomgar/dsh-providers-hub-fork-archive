import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **Windows 标题栏菜单项**（2026-12-04）。
 *
 * ## 用户要求（最终版）
 *
 * > 「图三是 dsh 的顶部菜单栏，你帮我把本插件的 JetHub 按钮及图标做到图三的红框位置」
 * > 「你把改图标的地方撤销回退，前面一轮你只需要改顶部菜单插入就行」
 *
 * ⇒ 本轮**只保留标题栏插入**；设置页左栏图标已按用户要求**回退**
 *   （那部分断言在下面的「①」组里，方向是「**不得**注册」）。
 *
 * ## 图三 = Windows 标题栏菜单 → **DOM 注入**（没有官方槽位）
 *
 * 那排「应用 / 编辑 / 重启」是 Electron 原生菜单在渲染进程里的 Shadow DOM 投影：
 *
 * ```html
 * <div data-windows-menu><#shadow-root><div role="menubar">…
 * ```
 *
 * 我扫遍 asar 里 **122 个槽位名**，`shell.leading` 是**单例**且已被宿主的
 * `HeaderLeadingControls` 占着，其余没有任何一个落在窗口菜单条上。
 *
 * 蓝本是本机已装的 `dsh-restart-now` v1.3.1（注释原话：「shadow DOM 注入，
 * 落在『应用 编辑』后面；官方出正式槽位后迁移」）。
 */

const PANEL_ENTRY = readFileSync(resolve(process.cwd(), 'plugin-src/client/panel-entry.js'), 'utf8')
const TITLEBAR = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub-titlebar.js'), 'utf8')
const INDEX = readFileSync(resolve(process.cwd(), 'plugin-src/client/index.js'), 'utf8')

describe('★★★ ① 设置页图标已**按用户要求回退**（不再注册）', () => {
  it('★★★ 不得再注册 settings.section.icon', () => {
    /**
     * ⚠️ **方向变更，如实登记**（2026-12-04）。
     *
     * - 上一轮我加了 `settings.section.icon` 注册（让设置页左栏显示六边形图标）。
     * - 用户随后要求：「你把改图标的地方撤销回退，前面一轮你只需要改顶部菜单插入就行」
     *   ⇒ 本断言从「必须注册」**翻转为「不得注册」**。
     *
     * ⚠️ 这是**用户的产品决定**，不是缺陷：设置页左栏继续用宿主的 fallback 方块图标。
     *   保留这条断言是为了防止将来有人「顺手再加回去」而与用户意图冲突。
     */
    expect(
      PANEL_ENTRY,
      '★★★ 用户要求回退：设置页左栏不注册自定义图标',
    ).not.toContain("name: 'settings.section.icon'")
  })

  it('★★★ 回退后不得留下孤立的 disposer / 注释残骸', () => {
    expect(PANEL_ENTRY, '★★ 变量已删').not.toContain('stopSectionIcon')
    expect(
      PANEL_ENTRY,
      '★★ 注释也一并清掉（残留的说明会误导后来人以为这里有图标）',
    ).not.toMatch(/设置节\*\*导航图标\*\*/)
  })

  it('★★★ 设置节的注册本身必须**原样保留**（回退只删图标，不删节）', () => {
    expect(PANEL_ENTRY, '★★ 节还在').toContain("name: 'settings.section'")
    expect(PANEL_ENTRY, '★ 撤销路径还在').toMatch(/if \(!visible && stopSection !== undefined\)/)
  })
})

describe('★★★ ② 标题栏菜单项（DOM 注入）', () => {
  it('★★★ 必须按三级查找定位菜单条（宿主节点 → shadowRoot → menubar）', () => {
    /**
     * ⚠️ 缺任一级都会失效，且失效形态是**静默没有这一项**（非 Windows / 宿主改版）。
     */
    expect(TITLEBAR, "★★★ 宿主节点").toContain("document.querySelector('[data-windows-menu]')")
    expect(TITLEBAR, '★★★ 穿透 Shadow DOM').toContain('host.shadowRoot')
    expect(TITLEBAR, '★★★ 菜单条').toContain("[role=\"menubar\"]")
  })

  it('★★★ 必须用 data 属性认领自己（防重复插 + 宿主重建后找回）', () => {
    expect(TITLEBAR, '★★★ 缺这个属性 ⇒ 宿主每次重建都多插一个').toContain('data-jet-hub-titlebar')
    expect(TITLEBAR, '★ 已存在时认领而不是再插').toMatch(/const existing = bar\.querySelector/)
  })

  it('★★★ 按下必须 preventDefault（不抢编辑器焦点）', () => {
    /**
     * ⚠️ 蓝本注释原话：「与 preload 自家 caption 按钮一致：按下不抢编辑器焦点」。
     *   少了这两行，点一下标题栏会先把焦点从编辑器挪走。
     */
    expect(TITLEBAR, '★★★ pointerdown').toMatch(/addEventListener\('pointerdown', \(event\) => \{ event\.preventDefault\(\); \}\)/)
    expect(TITLEBAR, '★★★ mousedown').toMatch(/addEventListener\('mousedown', \(event\) => \{ event\.preventDefault\(\); \}\)/)
  })

  it('★★★ 必须用 MutationObserver 补挂（宿主会重建菜单条）', () => {
    expect(TITLEBAR, '★★★ 缺 observer ⇒ 语言/主题切换后按钮永久消失').toContain('new MutationObserver')
    expect(TITLEBAR, '★ 必须盯整个 documentElement 子树').toMatch(/observe\(document\.documentElement, \{ childList: true, subtree: true \}\)/)
  })

  it('★★★ 撤销顺序：先断 observer 再移除节点', () => {
    /**
     * ⚠️ 反过来的话，移除动作本身会触发 observer，又去 mount() 把按钮插回来
     *   —— 表现为「插件卸载了按钮还在」。
     */
    const stopBody = TITLEBAR.slice(TITLEBAR.indexOf('export function stopJetHubTitlebarEntry'))
    const observerAt = stopBody.indexOf('state.observer.disconnect()')
    const removeAt = stopBody.indexOf('button.parentNode.removeChild(button)')
    expect(observerAt, '找得到 disconnect').toBeGreaterThan(0)
    expect(removeAt, '找得到 removeChild').toBeGreaterThan(0)
    expect(observerAt, '★★★ disconnect 必须在 removeChild 之前').toBeLessThan(removeAt)
  })

  it('★★★ 不得直接 import panel-entry（循环依赖会拿到 TDZ 绑定）', () => {
    /**
     * ⚠️ 第一版我写的是 `await import('./panel-entry.js')`，而
     *   `index.js` 又 import 本文件 ⇒ ESM 环里求值会拿到**未初始化的绑定**
     *   ⇒ 表现为「刷新后第一次点击无效、第二次才好」。
     *   ⇒ 改为由 `index.js` 注入回调（`setJetHubTitlebarOpener`）。
     */
    expect(
      TITLEBAR,
      '★★★ 不得 import 任何本地模块（保持零依赖、无环）',
    ).not.toMatch(/from '\.\//)
    expect(TITLEBAR, '★★ 必须有注入点').toContain('export function setJetHubTitlebarOpener')
  })

  it('★★★ 必须在 ctx.effect 里启动，且**返回 cleanup 调 stop**（卸载/热替换要能清理）', () => {
    /**
     * ⚠️ 2026-12-09 更新：旧断言锁的是 `ctx.effect(() => startJetHubTitlebarEntry(), …)`
     *   —— 那个回调返回 `undefined` ⇒ cordis **没有 disposer** ⇒ 热重载后旧按钮 /
     *   旧 observer / 旧 click 闭包残留，正是「更新后顶部入口点不动」的一半根因。
     * ⇒ 现在必须返回一个调用 `stopJetHubTitlebarEntry` 的清理函数。
     */
    expect(
      INDEX,
      '★★★ 持有 MutationObserver + 真实 DOM 节点，effect 必须返回 cleanup',
    ).toMatch(/ctx\.effect\(\(\) => \{\s*startJetHubTitlebarEntry\(\)\s*return \(\) => stopJetHubTitlebarEntry\(\)\s*\}, 'jet-hub: 标题栏菜单项'\)/)
    expect(INDEX, '★★★ 必须 import stop（否则 cleanup 调不到）').toMatch(/stopJetHubTitlebarEntry\s*\}\s*from '\.\/jet-hub-titlebar\.js'/)
  })

  it('★★★ opener 必须在启动前注入', () => {
    const injectAt = INDEX.indexOf('setJetHubTitlebarOpener(openJetHubPanelByKey)')
    const startAt = INDEX.indexOf('startJetHubTitlebarEntry()')
    expect(injectAt, '找得到注入').toBeGreaterThan(0)
    expect(startAt, '找得到启动').toBeGreaterThan(0)
    expect(injectAt, '★★ 先注入再启动（保证第一次点击就有效）').toBeLessThan(startAt)
  })

  it('★★ 每一步都要 try/catch（失败静默，不外溢）', () => {
    const catches = (TITLEBAR.match(/catch \{/g) ?? []).length
    expect(
      catches,
      '★★ 非 Windows / 宿主改版 / 插入被拒都必须安静降级，不能砸掉整个客户端插件',
    ).toBeGreaterThanOrEqual(4)
  })
})

describe('★★★ 打开面板的句柄（避免循环依赖的关键）', () => {
  it('★★★ panel-entry 必须导出 openJetHubPanelByKey', () => {
    expect(PANEL_ENTRY, '★★ 供非槽位入口调用').toContain('export function openJetHubPanelByKey')
  })

  it('★★★ 句柄必须走 layout.selectPanel（不是自己造一个）', () => {
    expect(PANEL_ENTRY, '★★ 与侧栏行同一个入口语义').toMatch(/layout\?\.selectPanel\?\.\(JET_HUB_PANEL_KEY\)/)
  })

  it('★★ layout 注销时必须一起清掉句柄', () => {
    expect(PANEL_ENTRY, '★ 否则拿到失效引用').toMatch(/panelOpener = undefined/)
  })

  it('★★ openJetHubPanelByKey 必须容错（DOM 回调里抛错会冒到全局）', () => {
    const body = PANEL_ENTRY.slice(PANEL_ENTRY.indexOf('export function openJetHubPanelByKey'))
    expect(body.slice(0, 400), '★★ 必须 try/catch').toContain('catch {')
  })
})
