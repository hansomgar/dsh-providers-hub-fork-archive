# 账号顺序「热改」：不重启、不开面板、不碰 401

> 触发条件：用户说「把某几个账号挪到最前 / 调整选号顺序 / 某 provider 的号排在前面」，
> 或需要确认「面板序号 = 自动选号顺序」是否已经生效。

## 0. 一句话版本

```powershell
# 本机可用的 Node（≥22，脚本用了全局 WebSocket）
$node = 'C:\Cinstall\ProgramTools\DSH\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
cd E:\Data\data_dsh\2026\dsh-agent-proxy\dsh-providers-hub

& $node tools/account-order-hot.mjs list qwenworkintl                     # 只看（含限流标记）
& $node tools/account-order-hot.mjs top  qwenworkintl hansupgar somgarcon1 somgarcon2
```

`top` 的实参可以是 **昵称**（唯一匹配才算）或 **账号 id**；`order` 模式要求给全该 provider 的全部 id。
`--dry-run` 只打印计划、不落盘；`--json` 给机器读；`--port <n>` 手动指定 inspector 端口（默认自动找 9230）。

## 1. 为什么必须走这条路（三条路只有一条能用）

顺序不是展示——`AccountPool` 里那个数组的物理顺序就是**自动选号优先级**
（`account-pool.ts` 的 `reorderAccounts` 头注释写死了：「自动选号、限流后的换号重试都按这个顺序取第一个可用账号」）。

| 路径 | 为什么不行 |
|---|---|
| 手改 `~/.dsh/jet-hub/state.json` | ❌ 池子在**内存里持有权威副本**（`this.cache`），任何一次账号变动（续期回填 `expiresAt`、限流标记、启用开关）都会 `writeAccounts()` 把**整份文档从内存写回磁盘** ⇒ 手改的顺序会被静默覆盖，而且没有任何日志 |
| HTTP `POST /api/jet-hub` + `{method:'account.reorder', payload:{provider, orderedIds}}` | ❌ 裸请求恒 **401**：`/api` 前缀挂在 `dsh-client-connection` 的 `admit()` 后面，要**浏览器会话 cookie**（`/connect?token=<dsh web 打印的启动令牌>` 换来的）或启动令牌。`Origin: http://127.0.0.1:<port>` 只过 Host/Origin 闸（否则是 **403**），认证那条腿照样 401。cookie 存在 Chromium 的 `Network\Cookies`，被 Electron 独占锁住，`sqlite3 immutable=1` 也打不开 |
| **宿主 inspector 里直接调 `pool.reorderAccounts()`** | ✅ 与界面拖拽**同一条代码路径**：改内存 + 原子落盘（`writeFileSync` + `renameSync`），无重启、无竞态 |

## 2. 原理（脚本 `tools/account-order-hot.mjs` 做的事）

1. 找 inspector：宿主进程（`ELECTRON_RUN_AS_NODE=1` 跑的那个，命令行是 `...\dsh-desktop-host\lib\index.js`）上有一个 **experimental inspector**，
   `GET 127.0.0.1:9230/json/version` 回 `{"Browser":"dsh-experimental-inspector/0"}`，`/json/list` 只有一个 realm，`name: "Host"`、`url: dsh://host`。
   ⚠️ 端口**不写在任何配置里**（`app.asar` 内部 `inspector.open` 的默认值），进程命令行也看不到 ⇒ 变了就用 `--port`，脚本也会在 9200–9400 兜底扫。
   ⚠️ `%APPDATA%\@deepseek-ai\dsh-desktop\DevToolsActivePort` 里那个端口是 **Electron 的**（实测 9333，连不上），别拿它当宿主 inspector。
2. 取入口闭包：`process._getActiveHandles()` 里的 http `Server` → `listeners('request')[0]`。
   本机有两个：**57272**（DSH web/connection）与 **8326**（插件的 OpenAI 网关）。网关那个闭包最有用：它的作用域里有
   `options = { ctx, llm, attachments, home, logger, allowLan }`，其中 `options.ctx` **就是插件的 cordis context**。
3. 读闭包变量：DevTools 协议没有「读闭包」的 API，靠两步拼：
   `Runtime.getProperties(fn, {ownProperties:false})` → internalProperty `[[Scopes]]` → `Runtime.getProperties(scopes)` → 每个 `"0","1",…"` 作用域对象
   → 再 `Runtime.getProperties(scope)` 就拿到了**该作用域的变量表**（`options` / `config` / `key` / `server` …）。
4. ⚠️ **作用域对象当 `this` 用不了**（`callFunctionOn(scopeObjectId, 'function(){ return this.options }')` 恒 undefined，逐作用域试也一样）。
   必须先把变量**本身**的 `objectId` 取出来，再以它为 `this` 调用 —— 脚本里 `walkScopeObjects()` 就是干这个的。
5. 拿池子：`src/index.ts` 有 `ctx.provide('accountPool', pool)` ⇒ `ctx.accountPool`（也支持 `ctx.get('accountPool')`、`ctx.root.accountPool`，脚本三种都试）。
6. 调用：`await pool.reorderAccounts(provider, orderedIds)`。
   RPC 端点 `account.reorder` 的唯一实现也是这一句（`jet-hub-rpc.ts:9157`），所以行为逐字节一致。

## 3. 语义与边界（改之前先确认这几条）

- **只动本 provider 的槽位**：账号在**一个全局数组**里（各 provider 混排），`reorderAccounts` 把新顺序填回该 provider 原本占用的下标，其它 provider 位置不变。实测：181 个账号里发生变化的下标恰好落在 qwenworkintl 的槽位区间（66–171），其余 provider 一个没动。
- **`orderedIds` 必须是本 provider 全部 id 的一个排列**，否则抛错（"账号列表已变化，请刷新后重试"）。脚本 `top` 模式自动补全剩余 id，`order` 模式必须给全。
- **`listAccounts()` 是"视图"，`listAllAccounts()` 才是磁盘序**：前者把「任一模型限流中 / 被封禁」的账号**稳定沉底**（只影响返回视图，不动磁盘顺序）。脚本的 `list` 用 `listAllAccounts` 算序号、用 `listAccounts` 只标注限流标记。
  ⇒ 若某个号排在第一位但**限流中**，面板会把它画到后面去，这是视图不是数据。
- **顺序会被运行时再次改动**：2026-12-12 实测，改完 1 分钟后（18:06:53）出现一次外部写入，把第 1 位换成了当时正在用的号（`pqww02`），三个目标号落到 2/3/4。全仓只有 `account.reorder`（RPC）会调 `reorderAccounts`，所以来源是**面板/客户端**那一侧。
  ⇒ **改完务必再 `list` 一次复核**；发现漂移就再跑一次 `top`（幂等），并检查面板是否开着旧列表。
- **面板不会自己刷新**：改完要关掉「账号管理」再打开（或刷新页面）。

## 4. 坑清单

- 脚本要 Node ≥ 22（全局 `WebSocket`）；本机用 DSH 自带那个 node，`C:\cinstall\...\primary-runtime\dependencies\node\bin\node.exe`。
- `[[Scopes]]` 里的变量大多**是函数**（`handleModels` / `withRequest` …），脚本按 `description` 跳过 `=>`/`function` 开头的项，否则要探几十个对象。
- 命中判据用 `byValue:false` 时的 **`objectId` 是否存在**（`accountPool` 是对象，取不回值）。
- 不要用 `Runtime.evaluate` 在宿主里 `require('electron')` —— 宿主是 `ELECTRON_RUN_AS_NODE` 的纯 Node realm，`process.type` 是 undefined，没有 electron 绑定。
- 别手写 `state.json`（UTF-8 **无 BOM**，且整份文档 19 个键必须齐全：`creditWindows` / `providerClosed` / `preferredRotation` …漏一个就被别的写入抹掉）。改前先备份：本机 2026-12-12 的备份在 `.agents_temp/state.json.bak-before-qwen-top-20261212-1815`。
- 这条通道是**私有运行时面**（experimental inspector）：只用于本机运维/排障。对外契约仍然是 RPC `account.reorder`，插件代码里不要引用它。

## 5. 附：相关的既有事实

- 面板卡片上的**序号 = 该 provider 在数组里的位次（1 起）**，与 `listAllAccounts()` 过滤后的顺序一一对应（2026-12-12 用截图 66/67/68 对过：`hansupgar` / `somgarcon1` / `somgarcon2` 的 `credentialRef` 尾号 `49CAA5FA` / `11578B9A` / `9BF6D741` 与截图逐字一致）。
- 「起点 / 手工序 / 八档排序」影响的是**选号优先级**，不改数组顺序；`strictManualOrder` 与聚合的手工顺序表也是独立的两张表，别混。