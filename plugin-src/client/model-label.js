/**
 * 模型选择器每一行的名字与徽标（`conversation.input.model.label`）。
 *
 * ## 为什么本插件要占这个槽位（方案 A，用户 2026-11-17 选定）
 *
 * 上游活动的**短标签**走宿主数据面（`LlmModelInfo.badge`）已经能画出来，但那句
 * 活动说明 + 有效期 + 每日时段在宿主契约里**没有格子可放**：0.2.2-rc.3 的 badge
 * 只有 `{ text, tone }`（实测 dsh-llm 的 listModels 白名单只写这两格，`hover` /
 * `tooltip` / `title` 在该文件里各 0 次命中），而宿主自己的回落渲染
 * `jsx(Tag, { tone, children: resolveText(text) })` **不带 title**。
 * ⇒ 症状是「界面上只有一枚『限时免费』，用户不知道它哪天过期」。
 *
 * 宿主文档给的唯一出口就是本槽位：「A contribution replaces both and receives
 * the badge in its owner props」。占位者自己画名字 + 徽标 + 悬停，长文案才有落点。
 *
 * ## ⚠️⚠️ 本槽位是 `single`（宿主声明实测于 app.asar：kind 'single'、scope 'session'）
 *
 * 一个格子只有一个赢家，而赢家要替**所有** provider 画行 —— 不是只画自己家的。
 * 所以本组件必须两条腿都在：
 *
 * 1. 本插件有候选的渠道 ⇒ 按**此刻**挑一枚、画 chip + 悬停（长文案）；
 * 2. 其余每一行 ⇒ 画 `model.name` + **该模型自己的** `model.badge`（宿主目录字段,
 *    由发布它的那个适配器填，本组件不认识也不必认识它是谁）。
 *
 * 腿 2 不是礼貌：宿主只在格子**没有占位者**时才跑它自己的徽标回落。占住格子却
 * 只画裸名字，兄弟插件的徽标会**在界面上彻底消失**（dsh-connect-workbuddy 的
 * issue #138 就是这个形状，只是方向相反）。读的是宿主给的 props.model.badge,
 * 不读槽位账本、不渲染别人的组件、输出与装了谁无关 —— 与插件间协调无关。
 *
 * ## ⚠️ 时钟每次渲染都重读，取数完成后必须让行重渲染
 *
 * 徽标是墙钟的函数（夜间窗口会开关、活动会到期）。在取数时挑定并持有 = 白天还
 * 挂着「夜间折扣」，正是 issue #101 要修的形态。⇒ 候选表取一次、缓存 60 秒,
 * **挑哪一枚**每次渲染现算。
 *
 * 另一条同样致命：**取数完成不会自己触发重渲染**。槽位在 `conversation.input.model`
 * 挂载时注册，那一刻 RPC 还没回来；若没有「快照更新 ⇒ 通知所有已挂载行」这条,
 * 首屏永远画不出徽标，直到下一次心跳（60 秒）—— 用户看到的就是「装完插件没变化」。
 * 共享 ticker 只负责跨过窗口边界，不负责首次落地。
 *
 * ## 判定实现**不在本文件重写**
 *
 * 挑哪一枚、说什么话、什么颜色，全部 import `src/model-promotions.js` 与
 * `src/promotion-tooltip.js` —— 与宿主侧 `toCatalogEntry` 同一条实现。同一个
 * schema 写两套判据是本仓的复发缺陷形态（`build.mjs` 会把这两个模块内联进
 * 产物，实测产物里无残留 require）。
 */

import * as React from 'react';

import { modelHoverText } from './model-info-format.js';

import { selectPromotionAt } from '../../src/model-promotions.js';
import {
  promotionTooltip,
  promotionBadgeLabel,
  promotionReaderLanguage,
  /**
   * ★★★ **语义 tone**（2026-12-07 用户定案，方案 A）。
   *
   * ⚠️⚠️ 这里**曾经**用 `promotionChipColor`（上游原始 hex）直接上色，
   * 而供应商的模型弹窗用的是 `tone` 枚举 ⇒ **两处颜色不一致**：
   *
   * | 文案 | 对话框选择器（旧）| 弹窗 |
   * |---|---|---|
   * | 夜间折扣（live 给蓝）| 蓝（hex 直上）| 绿（tone）|
   *
   * 用户要求「两者颜色一致」⇒ 统一到语义 tone，两处共用同一张表
   * （`model-promotions.ts` 的 `TONE_BY_LABEL`）。
   */
  promotionTone,
  /**
   * ★★★ **五档视觉色阶**（2026-12-08）：新增橙色「上新类」。
   * ⚠️ 与 `promotionTone` **同源**（同一张 `ACCENT_BY_LABEL` 表），
   *    tone 只是 accent 的投影 —— 别在这里自拼第二套判据。
   */
  promotionAccent,
  /** 腿 2 只有文案、没有候选对象 ⇒ 用文案入口（同一张表）。 */
  accentByLabelText,
} from '../../src/promotion-tooltip.js';

/**
 * 注册优先级。
 *
 * ⚠️ **必须低于本机所有已装的兄弟插件**，否则本插件永远画不出来：
 * 宿主按 priority 升序取首个 live 条目（小者渲染）。实测本机 ——
 * dsh-connect-workbuddy 的 `MODEL_LABEL_PRIORITY = -105`、
 * dsh-connect-qoder 的注册 `priority: -1`。
 *
 * 取 -200 而不是 -106：留足余量给兄弟插件将来继续下调（它们下调一次就把我们
 * 顶回去，而我们上调要改这里）。同 priority 会**抛错**（`single slot … already
 * has a registration at priority N`），所以这个值也必须与它们**不相等**。
 */
export const MODEL_LABEL_PRIORITY = -200;

/** 候选表被信任多久（毫秒）。与参考实现的 usage 快照同量级。 */
const CANDIDATES_CACHE_MS = 60_000;

/** 已挂载的行重读时钟的间隔（毫秒）。一条共享定时器，不是每行一条。 */
const CLOCK_TICK_MS = 60_000;

/**
 * provider id → modelId → 该模型的未决候选。
 *
 * ⚠️ 缺席 = 「本插件没有这家的活动数据」，**不是**「这家没有活动」。两者对
 * 渲染的后果不同：前者要回落到宿主数据面（腿 2），后者什么都不画。
 * 判据只看「这张表里有没有这个 provider」，由服务端 `promotion.candidates`
 * 决定（实现了 `promotionCandidates()` 的家才出现在表里）。
 */
let candidatesSnapshot = null;
/** 上一次**成功**取数的时刻。 */
let candidatesAt = 0;
/** 单飞闸门：一次取数没结束就不再发第二次。 */
let candidatesInflight = null;

/**
 * provider → { at, byModel: id → contextWindow }（`model.list` 兜底缓存）。
 *
 * ## 为什么必须兜底
 *
 * 宿主 `buildModelCatalog` 只把 `id/name/description/reasoning/badge` 交给
 * 选择器（实测 `dsh-api-session-controller` 的映射），**会丢掉**适配器附加的
 * `contextWindow` ⇒ `props.model.contextWindow` 在生产里通常拿不到。
 * 而插件自己的 `model.list` 已透传该字段（同一份适配器目录）⇒ 按 provider
 * 取一次并缓存即可，不逐行发请求。
 *
 * ⚠️ 宿主在菜单加载时已经对**所有 provider** 调过 `listModels()`（它的目录
 * 就是这么做出来的）⇒ 这里再取一次是**内存命中**，不会重新打上游。
 */
const CONTEXTS_CACHE_MS = 5 * 60_000;
const contextsByProvider = new Map();
const contextsInflight = new Map();

/**
 * 取某 provider 的 id → contextWindow 表（缓存 + 单飞）。
 *
 * 失败时保留上一次成功值，不把「取不到」写成 0/未知以外的猜测。
 */
async function loadContexts(rpcCall, providerId) {
  if (typeof providerId !== 'string' || providerId.length === 0) return undefined;
  const cached = contextsByProvider.get(providerId);
  if (cached !== undefined && Date.now() - cached.at < CONTEXTS_CACHE_MS) return cached.byModel;
  if (contextsInflight.has(providerId)) return contextsInflight.get(providerId);
  const run = (async () => {
    try {
      const value = await rpcCall('model.list', { provider: providerId });
      const list = value !== null && typeof value === 'object' && Array.isArray(value.models) ? value.models : [];
      const byModel = {};
      for (const model of list) {
        if (model === null || typeof model !== 'object') continue;
        const id = typeof model.id === 'string' ? model.id : '';
        if (id.length === 0) continue;
        if (typeof model.contextWindow !== 'number' || !Number.isFinite(model.contextWindow) || model.contextWindow <= 0) continue;
        byModel[id] = model.contextWindow;
      }
      contextsByProvider.set(providerId, { at: Date.now(), byModel });
      // 取数完成后叫醒已挂载的行（否则首屏永远显示「未知」）。
      notify();
      return byModel;
    } catch {
      return cached?.byModel;
    } finally {
      contextsInflight.delete(providerId);
    }
  })();
  contextsInflight.set(providerId, run);
  return run;
}

/** 单测/诊断用：清掉上下文缓存。 */
export function resetModelLabelContexts() {
  contextsByProvider.clear();
  contextsInflight.clear();
}

/**
 * 把**唯一**的悬停文案写回「宿主行元素」的 title，返回恢复函数。
 *
 * ## 为什么必须写回宿主行，而不是在我们自己的 span 上加 title
 *
 * 宿主的候选行/触发器**自己就带 title**（只有模型名）。若我们再在内部 span 上加
 * title，就形成**嵌套双 tooltip**：鼠标在名字边缘命中宿主行（只有名字）、在名字
 * 中间命中我们的 span（名字+上下文）—— 用户报障「两个 tooltip」。
 * ⇒ 正确做法是**覆盖宿主行的 title** 为组合文案，并**不在**内部任何节点加 title，
 * 全行只有一个 tooltip。
 *
 * 目标元素：自根节点向上，第一个**带 title** 的祖先（宿主行）；若都没有 title，
 * 则第一个行级元素（button/li/role=option/menuitem）；再没有就落到根节点自身。
 *
 * @param {object|null} rootNode 我们渲染的根 DOM 节点
 * @param {string} title 组合文案
 * @returns {() => void} 卸载/变更时恢复原 title
 */
export function setSingleRowTitle(rootNode, title) {
  if (rootNode === null || typeof rootNode !== 'object') return () => {};
  let el = rootNode.parentElement;
  let target = null;
  while (el !== null && typeof el === 'object') {
    if (typeof el.hasAttribute === 'function' && el.hasAttribute('title')) { target = el; break; }
    if (typeof el.matches === 'function' && el.matches('button, li, [role="option"], [role="menuitem"]')) { target = el; break; }
    el = el.parentElement;
  }
  if (target === null) target = rootNode;
  const prev = typeof target.getAttribute === 'function' ? target.getAttribute('title') : null;
  if (typeof target.setAttribute === 'function') target.setAttribute('title', title);
  return () => {
    if (typeof target.setAttribute !== 'function') return;
    if (prev === null) {
      if (typeof target.removeAttribute === 'function') target.removeAttribute('title');
    } else {
      target.setAttribute('title', prev);
    }
  };
}

/** 某一行此刻能拿到的窗口值（宿主字段优先，其次兜底缓存）。 */
function contextWindowOf(model, providerId) {
  if (model !== null && typeof model === 'object'
    && typeof model.contextWindow === 'number' && Number.isFinite(model.contextWindow) && model.contextWindow > 0) {
    return model.contextWindow;
  }
  const byModel = contextsByProvider.get(providerId)?.byModel;
  const id = model !== null && typeof model === 'object' ? model.id : undefined;
  return typeof id === 'string' && byModel !== null && typeof byModel === 'object'
    ? byModel[id]
    : undefined;
}
/**
 * 注册时绑定的取数出口。
 *
 * ⚠️ 取数**不依赖**宿主把 `register({ inject })` 的产物喂进组件 props：那条路
 * 对 `single` 槽是否生效无法从本机产物证实（宿主文档只在 keyed/chain 语境里写
 * 过 inject）。把出口存在模块级、由共享定时器驱动 ⇒ 组件 props 里有没有
 * `rpcCall` 都不影响数据新鲜度，少一个未验证的前提。
 */
let boundRpcCall = null;

/** 需要重渲染的已挂载行。 */
const listeners = new Set();
let tickTimer = null;

/**
 * 通知所有已挂载的行重渲染。
 *
 * ⚠️ 一行的异常不许带走整个菜单 ⇒ 逐个 try。
 */
function notify() {
  for (const fn of [...listeners]) {
    try { fn(); } catch { /* 单行渲染失败不影响其余行 */ }
  }
}

/**
 * 共享时钟定时器：至少每 60 秒让已挂载的行重渲染一次（跨过窗口边界那一分钟
 * 自己会变），并且**快照落地时立刻**叫醒一次。
 *
 * ⚠️ 必须是**一条**、按订阅者计数回收：一次菜单里可能同时挂着二十行,
 * 每行一条定时器会让长期开着的页面攒出一堆没人清的表。
 */
function subscribeTick(listener) {
  listeners.add(listener);
  if (tickTimer === null) {
    // 心跳做两件事：缓存过期就重新取数（loadCandidates 内部短路），
    // 以及**无论如何**都让已挂载的行重读时钟 —— 后者是窗口边界生效的路径。
    tickTimer = setInterval(() => {
      if (boundRpcCall !== null) void loadCandidates(boundRpcCall);
      notify();
    }, CLOCK_TICK_MS);
    // Node（单测环境）里也要能被回收；浏览器忽略这个调用。
    if (typeof tickTimer.unref === 'function') tickTimer.unref();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };
}

/**
 * 取一次全部渠道的未决候选（缓存 + 单飞）。
 *
 * ⚠️ 失败 ⇒ 保留**上一次**的快照并照常返回，不写 `candidatesAt`（下次渲染会
 * 重试）。一次 RPC 抖动不该让界面上的徽标整片消失 —— 与宿主「刷新失败保留
 * 上一次显示选择」同取向。
 *
 * ⚠️ 成功后**必须 notify()**：没有这一步，首屏要等到下一次心跳才画得出徽标。
 */
async function loadCandidates(rpcCall) {
  if (candidatesSnapshot !== null && Date.now() - candidatesAt < CANDIDATES_CACHE_MS) {
    return candidatesSnapshot;
  }
  if (candidatesInflight !== null) return candidatesInflight;
  const run = async () => {
    try {
      const value = await rpcCall('promotion.candidates', {});
      const providers = value !== null && typeof value === 'object' ? value.providers : undefined;
      if (providers === null || typeof providers !== 'object') return candidatesSnapshot;
      candidatesSnapshot = providers;
      candidatesAt = Date.now();
      notify();
      return candidatesSnapshot;
    } catch {
      return candidatesSnapshot;
    }
  };
  candidatesInflight = run().finally(() => { candidatesInflight = null; });
  return candidatesInflight;
}

/** 单测与诊断用：清掉缓存，让下一次渲染重新取数。 */
export function resetModelLabelCandidates() {
  candidatesSnapshot = null;
  candidatesAt = 0;
  candidatesInflight = null;
}

/**
 * 宿主目录里那枚徽标的文本（`LlmModelInfo.badge.text`）→ 一句可读的话。
 *
 * ⚠️ 本地声明、不 import 宿主类型名：本包 peer 下界 `^0.1.2-rc.1` 里它还不存在。
 * `text` 可能是裸字符串，也可能是按语言小写键的表（宿主 LocalizedText）。
 *
 * ⚠️ 这一句**不许抛**：它跑在替所有 provider 画行的通路上，抛出会让整格装饰
 * 消失（参考实现为此把 `uiLanguage()` 收成恒返回字符串）。
 */
export function resolveHostBadgeText(text, languageOverride) {
  if (typeof text === 'string') return text;
  if (text === null || typeof text !== 'object') return undefined;
  // 语言可注入：渲染路径读 navigator，单测必须能钉住「读者是谁」,
  // 否则断言会随跑测试的机器 locale 翻脸（本仓踩过：断言写成中文文案,
  // 英文机器上整组变红 —— 那不是缺陷，是夹具没有把变量独立出来）。
  const language = (languageOverride ?? promotionReaderLanguage()).toLowerCase();
  const table = text;
  if (language !== '' && !language.startsWith('en')) {
    const native = table[language];
    if (typeof native === 'string' && native.length > 0) return native;
    const zh = table.zh;
    if (typeof zh === 'string' && zh.length > 0) return zh;
  }
  const en = table.en;
  if (typeof en === 'string' && en.length > 0) return en;
  return undefined;
}

/** 宿主四档语义色（与宿主 Tag 的 tone 同名同数）。 */
const HOST_TONES = Object.freeze(['neutral', 'info', 'success', 'warning']);

/** 单测与诊断用：判据本体（渲染分支与它共用一份，避免两处口径）。 */
export function hostBadgeToneOf(tone) {
  return HOST_TONES.indexOf(String(tone)) >= 0 ? String(tone) : 'neutral';
}

/**
 * 一行：名字 + 徽标（+ 悬停）。
 *
 * @param props.provider - 宿主给的 `{ id, name }`。
 * @param props.model - 宿主目录里的那一条（`id` / `name` / 可选 `badge`）。
 * @param props.rpcCall - 注册时 inject 进来的 Jet Hub RPC 通道。
 * @returns 一个**非交互**的行内片段：点击、焦点、勾选、档位仍归宿主。
 */
export function ModelLabel(props) {
  const provider = props.provider;
  const model = props.model;
  const rpcCall = props.rpcCall;
  const [, setTick] = React.useState(0);

  React.useEffect(() => subscribeTick(() => setTick((n) => n + 1)), []);
  // 快照缺席时自己补一次（注册时机早于 RPC 返回；也覆盖「兄弟插件先取过但失败」）。
  React.useEffect(() => {
    if (typeof rpcCall === 'function') void loadCandidates(rpcCall);
  }, [rpcCall]);

  const language = promotionReaderLanguage();
  const providerId = provider !== null && typeof provider === 'object' ? String(provider.id ?? '') : '';
  const modelId = model !== null && typeof model === 'object' ? model.id : undefined;

  /**
   * 兜底取该 provider 的上下文窗口（宿主目录会丢弃 `contextWindow`，见
   * `loadContexts` 的注释）。取数完成后 `notify()` ⇒ 已挂载行自动重渲染。
   *
   * ⚠️ **必须回落到模块级 `boundRpcCall`**：`register({ inject })` 的产物对
   * `single` 槽是否喂进 props 无法从宿主产物证实（本文件头注释），生产里
   * `props.rpcCall` 可能是 undefined ⇒ 只信 props 会让兜底永不触发、全显「未知」。
   */
  React.useEffect(() => {
    const call = typeof rpcCall === 'function' ? rpcCall : boundRpcCall;
    if (typeof call === 'function' && providerId.length > 0) void loadContexts(call, providerId);
  }, [rpcCall, providerId]);

  /** 名字悬停：模型名（含 id）+ 最大上下文。 */
  const nameTitle = modelHoverText({
    name: model !== null && typeof model === 'object' ? model.name : undefined,
    id: modelId,
    contextWindow: contextWindowOf(model, providerId),
  });

  // 腿 1：本插件有候选 ⇒ 按此刻挑一枚，画 chip + 长悬停。
  const rows = candidatesSnapshot !== null && typeof candidatesSnapshot === 'object'
    ? candidatesSnapshot[providerId]
    : undefined;
    const list = Array.isArray(rows)
    ? rows.filter((row) => row !== null && typeof row === 'object' && row.modelId === modelId)
    : [];
  /**
   * ⚠️ 判据打在**这一行有没有我们的数据**，不是「这家在不在表里」：
   * provider 级判据有一个真实的误伤面 —— 若某个路由的注册被幂等包装跳过
   * （撞名让给兄弟插件），目录里那枚 badge 是**它**按自己账号算的,
   * 而我们的候选表来自本插件自己的缓存 ⇒ 按 provider 压掉它 = 抹掉别人的徽标。
   * 按 model id 判：我们没这一行的候选 ⇒ 一律照画宿主给的 badge。
   */
  const weOwnThisRow = list.length > 0;
  const selected = selectPromotionAt(list.map((row) => row.promotion), Date.now());

  // 宿主 badge 提前算（供统一 rowTitle；只有外来渠道才画）。
  const badge = weOwnThisRow || model === null || typeof model !== 'object' ? undefined : model.badge;
  const hostText = badge === null || typeof badge !== 'object'
    ? undefined
    : resolveHostBadgeText(badge.text);

  const promoHover = selected !== undefined
    ? promotionTooltip(selected, language)
    : (weOwnThisRow ? undefined : hostText);
  /**
   * ★★★ **单一悬停文案**：名字 + 上下文（+ 促销长句）。
   * 经 `setSingleRowTitle` 写回**宿主行**的 title；内部节点一律不加 title，
   * 避免「边缘一个 tooltip、中间另一个 tooltip」的嵌套双提示。
   */
  const rowTitle = promoHover !== undefined && promoHover.length > 0
    ? `${nameTitle}\n${promoHover}`
    : nameTitle;

  const rootRef = React.useRef(null);
  React.useEffect(() => setSingleRowTitle(rootRef.current, rowTitle), [rowTitle]);

  if (selected !== undefined) {
    const label = promotionBadgeLabel(selected, language);
    /**
     * ★★★ **与模型弹窗共用同一套语义 tone**（2026-12-07 用户要求「两者颜色一致」）。
     *
     * ⚠️⚠️ 改前这里是 `data-tone: 'upstream'` + 内联 `style.color` = 上游 hex。
     * 而弹窗用 `tone` 枚举 ⇒ 同一文案两处不同色（实测「夜间折扣」live 给蓝
     * `#1E90FF`，选择器画蓝、弹窗画绿）。
     * ⇒ 现在统一走 `promotionTone`（语义优先、RGB 兜底），不再内联 hex。
     */
    /**
     * ⚠️⚠️ **必须走 `orderBadgeParts`**（2026-12-07 修复「徽标位置不一致」）。
     *
     * 改前这里是**硬编码** `[名字, chip]`，而腿 2 走 `orderBadgeParts` ——
     * 两条腿各有一套顺序规则 ⇒ 同一个列表里徽标时左时右（用户报障）。
     * ⇒ 现在两条腿**同源**调用同一个排序函数，将来改顺序只需改那一处。
     */
    /**
     * ★★★ **`data-accent`：五档视觉色阶**（2026-12-08 用户定案）。
     *
     * ⚠️ 宿主的 `tone` 只有四值，而我们要画**五种**颜色（多一个橙色「上新」）。
     * ⇒ `data-tone` 继续给宿主那四档（兼容外来渠道 / 兜底），
     *   `data-accent` 才是我们自己的上色依据。两个属性**同源**：
     *   都来自 `promotionAccent` 那一张表（tone 是它的投影）。
     *
     * ⚠️ accent 为 `undefined`（文案认不出）时**不写该属性** ——
     *    让 CSS 回落到 `data-tone` 那组（灰），不给一个假的分类。
     */
    const accent = promotionAccent(selected);
    return React.createElement('span', { className: 'dim-jh-modelLabel', ref: rootRef, 'data-row-title': rowTitle }, ...orderBadgeParts(props.placement,
      React.createElement('span', { className: 'dim-jh-modelLabelName' }, String(model.name ?? '')),
      React.createElement('span', {
        className: 'dim-jh-modelPromoChip',
        'data-tone': hostBadgeToneOf(promotionTone(selected)),
        ...(accent === undefined ? {} : { 'data-accent': accent }),
      }, label)));
  }

  // 腿 2：宿主 badge（外来渠道）。单一 title 写回宿主行，内部不嵌套。
  if (hostText === undefined) {
    // 没有徽标的普通行（绝大多数）：同样只靠宿主行的单一 title。
    return React.createElement('span', { ref: rootRef, 'data-row-title': rowTitle },
      React.createElement('span', { className: 'dim-jh-modelLabelName' }, String(model.name ?? '')));
  }
  /**
   * ★ **腿 2 也要 accent**（2026-12-08）：这里只有宿主给的 `badge.text`，
   * 没有候选对象 ⇒ 用**文案**入口（`accentByLabelText`），与腿 1 共用同一张表。
   *
   * ⚠️ 不写这个属性的话，同一枚「首发上线」在腿 1 是橙色、在腿 2 是灰色 ——
   *    正是「两处颜色不一致」那个老缺陷的形态。
   */
  const hostAccent = accentByLabelText(hostText);
  return React.createElement('span', { className: 'dim-jh-modelLabel', ref: rootRef, 'data-row-title': rowTitle }, ...orderBadgeParts(props.placement,
    React.createElement('span', { className: 'dim-jh-modelLabelName' }, String(model.name ?? '')),
    React.createElement('span', {
      className: 'dim-jh-modelPromoChip',
      'data-tone': hostBadgeToneOf(badge.tone),
      ...(hostAccent === undefined ? {} : { 'data-accent': hostAccent }),
    }, hostText)));
}

/**
 * 名字与徽标的**先后顺序**：**一律「名字 → 徽标」**（2026-12-07 用户定案）。
 *
 * ## ⚠️⚠️ 这里推翻了 PR #110 审计 P1-1 的旧约定
 *
 * 旧约定是「跟随宿主」：宿主 `@deepseek-ai/dsh-client-ui-model-selection`
 * 在 `placement: 'trigger'`（输入框上方那行）把**徽标放在名字前面**，
 * `placement: 'option'`（下拉候选行）则在后面 ⇒ 我们跟随以避免视觉漂移。
 *
 * ## 为什么必须改（用户报障）
 *
 * > 「为什么 codebuddy 的 deepseek 模型徽标是在左边，其他供应商跟模型都是在右边。
 * >  把它统一到右边来」
 *
 * 根因不只是「跟不跟宿主」，而是本文件**两条渲染腿的顺序处理不一致**：
 *
 * | 腿 | 触发 | 旧顺序 |
 * |---|---|---|
 * | 腿 1（自家 live 候选）| 本插件对该 modelId 有候选 | **硬编码** `[名字, chip]` ⇒ 右 |
 * | 腿 2（宿主 badge）| 本插件没候选 | 按 placement ⇒ trigger 时 **左** |
 *
 * ⇒ 同一个 CodeBuddy 列表里：`hy4flash-free`（live 有活动）徽标在**右**、
 *   `deepseek-v4.1-flash`（活动来自官方补充表 ⇒ 进宿主 badge）徽标在**左**。
 *   同一行类型、同一 provider，位置却不同 —— 用户一眼就看出不对。
 *
 * ## 现在的规则
 *
 * **无论 placement，一律 `[名字, 徽标]`**。两条腿同源，位置稳定。
 *
 * ⚠️ 已知代价：输入框上方那行（trigger）与宿主**原生外部渠道**的排法不同
 *   （宿主原生是徽标在前）。这是用户明确要求的取舍 —— 一致性优先于「跟宿主」。
 * ⚠️ `placement` 参数**保留**（调用方仍在传），但不再影响顺序：将来若要恢复
 *   「跟随宿主」，改这一处即可，不必再翻两条腿。
 *
 * @returns 顺序排好的 children 数组。
 */
export function orderBadgeParts(placement, nameNode, chipNode) {
  void placement;
  return [nameNode, chipNode];
}

/**
 * 注册本槽位。
 *
 * ⚠️⚠️ **try/catch 必须在 inject 回调里面**（参考实现的教训）：`inject()` 的回调
 * 可能**稍后**才跑（槽位尚未声明时它会订阅），那时抛出会被渲染器的
 * `queueMicrotask` 重新抛出 ⇒ 用户在重启后的首屏看到一条渲染错误横幅,
 * 而不是「徽标没了」。放外面等于没放。
 *
 * ⚠️ 回调的契约是**返回一个 disposer**，不能返回 undefined —— 上层要靠它回收。
 */
export function registerModelLabelSlot(ctx, rpcCall) {
  const refuse = (error) => {
    try {
      ctx.logger.warn(`[jet-hub] 模型名槽位注册失败（宿主与其余功能不受影响）: ${String(error)}`);
    } catch { /* 日志出口本身坏掉时不升级成异常 */ }
  };
  boundRpcCall = typeof rpcCall === 'function' ? rpcCall : null;
  try {
    return ctx.slots.inject('conversation.input.model.label', () => {
      // 注册时机即取数时机：比组件挂载更早，首屏能少等一个往返。
      void loadCandidates(rpcCall);
      try {
        return ctx.slots.register({
          name: 'conversation.input.model.label',
          priority: MODEL_LABEL_PRIORITY,
          inject: () => ({ rpcCall }),
        }, ModelLabel);
      } catch (error) {
        refuse(error);
        return () => {};
      }
    });
  } catch (error) {
    // 只有 inject() 自己抛出才走到这里（该宿主根本没声明这个槽）。
    refuse(error);
    return undefined;
  }
}
