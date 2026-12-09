/**
 * Windows 标题栏菜单的 **Jet Hub 注入项**（2026-12-04）。
 *
 * ## ⚠️⚠️ 这里为什么是 DOM 注入而不是槽位
 *
 * 宿主**没有**给标题栏菜单（那排「应用 / 编辑 / 重启」）开任何 slot ——
 * 我扫遍 asar 里 122 个槽位名，`shell.leading` 是**单例**且已被宿主的
 * `HeaderLeadingControls` 占着，其余没有任何一个落在窗口菜单条上。
 *
 * 那排菜单是 **Electron 原生菜单**（`/lib/main.js` 的
 * `Menu.setApplicationMenu(Menu.buildFromTemplate(...))`）**在渲染进程里的
 * Shadow DOM 投影**：
 *
 * ```html
 * <div data-windows-menu>          ← 宿主节点（document 层）
 *   #shadow-root
 *     <div role="menubar">         ← 真正的菜单条
 *       <button role="menuitem">应用</button>
 *       <button role="menuitem">编辑</button>
 *       ...
 * ```
 *
 * ## 蓝本：`dsh-restart-now` v1.3.1（本机已装，注释原话）
 *
 * > ⑥ Windows 标题栏菜单「重启」项（v1.3.1：**shadow DOM 注入**，落在
 * >    「应用 编辑」后面；官方出正式槽位后迁移）
 *
 * 本模块照抄它的做法（同样的 `[data-windows-menu]` → `shadowRoot` →
 * `[role="menubar"]` 三级查找、`MutationObserver` 补挂、注销时移除节点）。
 *
 * ## ⚠️ 四条必须守住的边界
 *
 * 1. **只在 Windows 生效**：`[data-windows-menu]` 只在 win32 的窗口镶边上存在。
 *    查不到就**静默不动**（不是报错）—— macOS / Linux 上本就该没有这一项。
 * 2. **失败绝不影响插件其余功能**：整段包在 `try/catch` 里。标题栏项只是
 *    一个「快捷入口」，它挂不上不该让 Jet Hub 面板/设置页出问题。
 * 3. **必须可撤销**：宿主会重建菜单条（语言切换 / 主题切换 / 重新
 *    `setApplicationMenu`）⇒ 用 `MutationObserver` 盯 `documentElement` 的
 *    `childList + subtree` 补挂；注销时断开 observer 并移除节点。
 * 4. **`pointerdown` / `mousedown` 必须 `preventDefault`**：与宿主自家的
 *    caption 按钮一致 —— 否则按下会把焦点从编辑器抢走（蓝本注释原话：
 *    「与 preload 自家 caption 按钮一致：按下不抢编辑器焦点」）。
 *
 * ⚠️ **这是一处「非官方接口」的依赖**：宿主改版（改 `data-windows-menu` /
 *   `role="menubar"` 任一处）就会静默失效。届时**不会报错、只是那一项没了**，
 *   这是刻意选的降级形态（比抛错砸掉整个客户端插件好）。
 */

/** 标记属性：用它认领「这一项是我们插的」（宿主重建后据此找回，也用于防重复插）。 */
const TITLEBAR_ATTR = 'data-jet-hub-titlebar';

/**
 * ★ **「本模块版本已给该节点绑过监听器」的标记**（2026-12-07）。
 *
 * 为什么需要第二个属性而不复用上面那个：
 * - `TITLEBAR_ATTR` 表示「这是我们的按钮」（用于认领 / 防重复插）；
 * - 本属性表示「**当前这份模块代码**已绑过事件」。
 *
 * 插件热重载后，节点还在（`TITLEBAR_ATTR` 也在），但绑定是**旧模块**的
 * ⇒ 用本属性判断「要不要补绑」。
 *
 * 值取一个变化过的字符串（`v2`）：这样从旧版本升级上来时，
 * 旧节点上的 `v1` 标记不匹配 ⇒ 会自动补绑一次。
 */
const TITLEBAR_WIRED_ATTR = 'data-jet-hub-wired';
const WIRED_MARK = 'v2';

/** 菜单项文案（与侧栏行、设置节保持同一个名字）。 */
const TITLEBAR_LABEL = 'JetHub';

/** 注入项的模块级状态。 */
const state = {
  /** 是否已武装（`start` 之后、`stop` 之前）。 */
  mounted: false,
  /** 我们插入的那个 `<button>`（`null` = 当前没插着）。 */
  button: null,
  /** `MutationObserver` 句柄（盯 `documentElement`，覆盖「宿主节点整体被换掉」）。 */
  observer: null,
  /**
   * ★★★ **第二个 observer：盯 `[role="menubar"]` 本身**（2026-12-07 修复）。
   *
   * ## 为什么光有第一个不够（实测根因）
   *
   * 第一个 observer 盯的是 `document.documentElement`，但
   * **`subtree: true` 不穿越 Shadow 边界**（DOM 规范硬约束）。浏览器实测：
   *
   * ```
   * document 层插入元素    ⇒ observer 触发 1 次  ✅
   * shadow 内部 innerHTML  ⇒ observer 触发 0 次  ❌
   * ```
   *
   * 而我们插入的按钮就在 `[data-windows-menu]` 的 **shadowRoot 内部**。
   * ⇒ 宿主若只重建 shadowRoot 内部，按钮被丢弃且**收不到任何通知**
   * ⇒ 顶部入口消失。这就是「时不时失灵」的机制（取决于宿主走哪条重建路径）。
   *
   * ⇒ 必须**直接 observe 菜单条本体**：它就在 shadow 里，对它的改动
   *   是本 observer 能看到的。
   */
  innerObserver: null,
  /** 当前 innerObserver 观察的那个 `[role="menubar"]`（用于校验目标是否已被换掉）。 */
  innerTarget: null,
};

/**
 * 找到菜单条并确保我们的按钮在里面（幂等）。
 *
 * ⚠️ **三级查找任一失败就 return**（不是抛错）：非 Windows、宿主改版、
 *   菜单条还没挂载 —— 三种情况都该「安静地什么都不做」。
 */
function mount() {
  if (typeof document === 'undefined' || !state.mounted) return;
  let host;
  let root;
  let bar;
  try {
    host = document.querySelector('[data-windows-menu]');
    /** ⚠️ Shadow DOM 是**闭合还是开放**由宿主决定；`shadowRoot` 为 null 就放弃。 */
    root = host !== null && host.shadowRoot !== null ? host.shadowRoot : null;
    bar = root === null ? null : root.querySelector('[role="menubar"]');
  } catch {
    return;
  }
  if (bar === null) {
    /** 宿主节点消失（改版 / 非 Windows）⇒ 清引用，等下次 DOM 变化再试。 */
    if (state.button !== null && state.button.parentNode === null) state.button = null;
    return;
  }
  /** 已经插过（宿主没重建）⇒ 认领回来即可，不重复插。 */
  const existing = bar.querySelector('[' + TITLEBAR_ATTR + ']');
  if (existing !== null) {
    /**
     * ★★★ **认领后必须确保监听器还在**（2026-12-07）。
     *
     * 认领分支原先只做 `state.button = existing; return`，**不绑监听器**。
     * 单模块内安全（事件仍在节点上），但**插件热重载 / 模块重新求值后**，
     * 新模块会认领旧模块创建的节点 —— 旧闭包指向旧模块的 `openPanel`
     * （旧模块已卸载）⇒ 点击静默无操作。
     *
     * ⇒ 用 `TITLEBAR_WIRED_ATTR` 标记「已被本模块绑过」：没绑过就补绑。
     */
    if (existing.getAttribute(TITLEBAR_WIRED_ATTR) !== WIRED_MARK) {
      wireButton(existing);
    }
    state.button = existing;
    ensureInnerObserver(bar);
    return;
  }
  try {
    const node = document.createElement('button');
    node.setAttribute('role', 'menuitem');
    node.setAttribute(TITLEBAR_ATTR, '');
    node.textContent = TITLEBAR_LABEL;
    wireButton(node);
    bar.appendChild(node);
    state.button = node;
    ensureInnerObserver(bar);
  } catch {
    /* 插入失败（宿主把 menubar 冻住了 / 只读）：放弃本次，等下次 DOM 变化 */
  }
}

/**
 * 给按钮绑事件（**幂等**，可对已有节点重复调用）。
 *
 * ⚠️ `pointerdown` / `mousedown` 的 `preventDefault` **必须保留**：
 *    与宿主自家 caption 按钮一致（按下不抢编辑器焦点）。
 *    ✅ 已实测确认这两行**不会**抑制 click（无 preventDefault 的对照组
 *    在「按下后移动」时同样丢 click，那是浏览器通用行为，与本插件无关）。
 */
function wireButton(node) {
  try {
    node.type = 'button';
    node.addEventListener('pointerdown', (event) => { event.preventDefault(); });
    node.addEventListener('mousedown', (event) => { event.preventDefault(); });
    node.addEventListener('click', () => { openJetHubPanel(); });
    node.setAttribute(TITLEBAR_WIRED_ATTR, WIRED_MARK);
  } catch {
    /* 绑定失败不影响按钮存在；下一次 mount 会再试 */
  }
}

/**
 * ★★★ **确保「盯菜单条本体」的 observer 存在且挂对了目标**（2026-12-07 修复）。
 *
 * ## 为什么必须再加一个（实测根因）
 *
 * 外层 observer 盯 `document.documentElement`，但 **`subtree: true` 不穿越
 * Shadow 边界**（DOM 规范硬约束）。浏览器实测：
 *
 * ```
 * document 层插入元素    ⇒ observer 触发 1 次  ✅
 * shadow 内部 innerHTML  ⇒ observer 触发 0 次  ❌
 * ```
 *
 * 我们的按钮就在 `[data-windows-menu]` 的 shadowRoot 内部 ⇒ 宿主若只重建
 * shadowRoot 内容，按钮被丢弃且**收不到任何通知** ⇒ 顶部入口消失。
 * 这就是「时不时失灵」的机制（取决于宿主走哪条重建路径）。
 *
 * ⇒ 直接 observe 菜单条本体（它就在 shadow 里，对它的改动看得到）。
 *
 * ⚠️ 每次 `mount()` 都校验目标是否是当前那个 bar：宿主可能把
 *    `[role="menubar"]` 节点本身换掉，那时旧 observer 的目标已脱离文档树、
 *    永不再触发 ⇒ 必须重建。
 * ⚠️ 只看 `childList`（不递归）：菜单条是扁平的，递归会被我们自己的
 *    `appendChild` 引发额外回调。
 */
function ensureInnerObserver(bar) {
  if (typeof MutationObserver === 'undefined') return;
  if (state.innerObserver !== null && state.innerTarget === bar) return;
  try {
    if (state.innerObserver !== null) state.innerObserver.disconnect();
    state.innerObserver = new MutationObserver(() => {
      if (!state.mounted) return;
      mount();
    });
    state.innerObserver.observe(bar, { childList: true });
    state.innerTarget = bar;
  } catch {
    /* 观察失败（节点只读等）不影响主流程；外层 observer 仍可能兜到 */
  }
}

/**
 * ★★★ **共享的「打开面板」holder**（2026-12-09 修复「更新后顶部入口点不动」）。
 *
 * ## 旧写法的根因
 *
 * 旧版把 opener 存成**模块级 `let openPanel`**，`wireButton` 的 click 闭包
 * 捕获的是**当时那份模块**的 `openJetHubPanel` → 它读**当时那份模块**的
 * `openPanel`。插件热重载 / 更新后：
 *   - DOM 按钮还在（`TITLEBAR_ATTR` 在），`WIRED_MARK` 是常量 `'v2'` 不变
 *     ⇒ `mount()` 认领分支**不补绑**；
 *   - 于是 click 仍走**旧模块**闭包 → 旧 `openPanel` = 旧 `openJetHubPanelByKey`
 *     → 旧模块的 `panelOpener` 已随旧 layout 作用域注销 ⇒ **点击静默无操作**。
 * 侧栏是槽位、每次加载重新注册新闭包，所以侧栏永远好 —— 顶部是 DOM 闭包，故坏。
 *
 * ## 修法：opener 解析改成「点击时读共享 holder」
 *
 * holder 放在 `globalThis`（渲染进程 window），**不随模块重载而失效**。
 * 每次加载 `setJetHubTitlebarOpener(fn)` 覆盖它；任何版本绑的 click 都在
 * **点击那一刻**读 holder ⇒ 永远调到**当前模块**的 opener。
 * 这样即使旧按钮 / 旧监听器残留，也照样能打开当前面板。
 */
const OPENER_KEY = '__dshJetHubTitlebarOpener';

/** 本模块这次注入的 opener（仅用于 stop 时「只清自己那份」的身份比对）。 */
let injectedOpener;

/** 读「当下」的 opener（点击时调用，绝不缓存）。 */
function currentOpener() {
  try {
    const fn = globalThis[OPENER_KEY];
    return typeof fn === 'function' ? fn : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 注入「打开 Jet Hub 面板」的回调（写入共享 holder）。
 *
 * @param {(() => void) | undefined} fn
 */
export function setJetHubTitlebarOpener(fn) {
  injectedOpener = typeof fn === 'function' ? fn : undefined;
  try {
    globalThis[OPENER_KEY] = injectedOpener;
  } catch {
    /* 写不进 holder（极端沙箱）⇒ 点击静默无操作，不影响其余功能 */
  }
}

/**
 * 点击后做的事：打开 Jet Hub 面板。
 *
 * ⚠️ **不能直接 throw**：这是 DOM 事件回调，未捕获异常会冒到全局
 *   （宿主会显示一条「渲染错误」横幅）。故整段 try/catch。
 * ⚠️ **必须在点击时读 holder**（见 {@link currentOpener}），不能捕获模块闭包。
 */
function openJetHubPanel() {
  const fn = currentOpener();
  if (fn === undefined) return;
  try {
    fn();
  } catch {
    /* 打不开面板不影响其余功能；用户仍可从侧栏进入 */
  }
}

/**
 * 开始注入（幂等）。
 *
 * ⚠️ **必须自己重建 observer**：宿主会重建菜单条，observer 断了就再也不补挂。
 */
export function startJetHubTitlebarEntry() {
  state.mounted = true;
  mount();
  if (typeof MutationObserver === 'undefined' || state.observer !== null) return;
  try {
    state.observer = new MutationObserver(() => {
      if (!state.mounted) return;
      mount();
    });
    /**
     * ⚠️ 盯**整个 documentElement 子树**（不是只盯菜单条本体）：
     *   宿主重建的是 `[data-windows-menu]` 那个宿主节点本身，
     *   盯它自己的 childList 抓不到「自己被换掉」。
     */
    state.observer.observe(document.documentElement, { childList: true, subtree: true });
  } catch {
    state.observer = null;
  }
}

/**
 * 撤销注入（幂等）。
 *
 * ⚠️ 顺序：**先断开 observer 再移除节点** —— 反过来的话移除动作本身
 *   会触发 observer，又去 `mount()` 把按钮插回来。
 */
export function stopJetHubTitlebarEntry() {
  state.mounted = false;
  /**
   * ★ 只清「自己注入的那份」opener（2026-12-09）。
   *
   * ⚠️ 身份比对不可省：热重载时**新模块可能已先写入 holder**，若旧模块 stop
   *   无条件清空，会把新模块的 opener 抹掉 ⇒ 又回到「点不动」。
   *   只有 holder 仍等于本模块注入的那份时才清。
   */
  try {
    if (globalThis[OPENER_KEY] === injectedOpener) globalThis[OPENER_KEY] = undefined;
  } catch {
    /* ignore */
  }
  injectedOpener = undefined;
  if (state.observer !== null) {
    try {
      state.observer.disconnect();
    } catch {
      /* ignore */
    }
    state.observer = null;
  }
  /** ★ 内层 observer 同样必须断开（2026-12-07），否则会留着对旧 bar 的引用。 */
  if (state.innerObserver !== null) {
    try {
      state.innerObserver.disconnect();
    } catch {
      /* ignore */
    }
    state.innerObserver = null;
    state.innerTarget = null;
  }
  const button = state.button;
  state.button = null;
  if (button !== null && button.parentNode !== null) {
    try {
      button.parentNode.removeChild(button);
    } catch {
      /* ignore */
    }
  }
}

/** 供单测断言用（不参与运行时逻辑）。 */
export const JET_HUB_TITLEBAR_ATTR = TITLEBAR_ATTR;
