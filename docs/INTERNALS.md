# 实现细节与开发展笔记

这份文档面向**改这个插件的人**。普通使用请看 [README](../README.md)。

## 目录

- [源码结构](#源码结构)
- [为什么目录必须留下（关键约束）](#为什么目录必须留下关键约束)
- [与官方体验的对齐](#与官方体验的对齐)
- [实现要点与踩坑记录](#实现要点与踩坑记录)
- [测试](#测试)

## 源码结构

| 文件 | 作用 |
|---|---|
| `lib/index.js` | **宿主半区**（Node）。零依赖，只用 node 内建模块 —— 打包版 Desktop 的模块解析基准是 profile 目录，`@deepseek-ai/*` 在那里解析不到。负责：创建/登记工作区、启动自愈。 |
| `lib/client.js` | **浏览器半区**。手写的 Module Loader bundle（**没有构建步骤**）。负责整个侧栏 UI 与 Hero 选择器。 |
| `cordis.patch.yml` | 组合包层：把插件 `insert` 进 profile 的根树。 |
| `locale/*.json` | 插件页显示用的标题/描述（不是运行时文案；运行时文案在 `client.js` 的 `zh` / `en` 字典里）。 |
| `scripts/*.ps1` | 安装/卸载脚本。 |

浏览器半区只能 `require` 外壳静态模块表里的这 9 个模块：

```
react
react/jsx-runtime
react-dom
react-dom/client
@deepseek-ai/cordis
@deepseek-ai/dsh-client-store
@deepseek-ai/dsh-client-ui-slots
@deepseek-ai/dsh-client-ui-primitives
@deepseek-ai/dsh-client-ui-dockkit
```

多 require 一个就会在加载时炸（模块表里没有的解析不到）。

## 为什么目录必须留下（关键约束）

DSH 有两个硬约束，决定了「发送前磁盘上没有目录」和「新会话即可直接对话」**不可兼得**：

1. **会话必须在点「新会话」时就存在** —— 没有会话，composer 就是 inert 的，用户没地方打字。而宿主在创建会话时无条件执行 `mkdir(cwd, { recursive: true })`（`dsh-api-session-controller` 的 `createOrAdopt`）。
2. **会话必须属于一个已登记的工作区** —— 否则空白会话的 Hero 也不给输入。而工作区的成员资格是**派生**的：

   ```js
   // dsh-workspace 的 Workspace 实体
   get sessionIds() {
     return record.sessionIds.filter((id) => sessionPaths.get(id) === record.path);
   }
   ```

   `sessionPaths` 只在会话的 `cwd` 是**真实存在的目录**时才登记（`indexHeader` 做 realpath + stat）。目录不在 → 该会话被过滤掉 → 前端 `chipTitle` 为空 → 输入框禁用。

3. **落盘会二次过滤**：`WorkspaceRegistry.mutate` 写盘时会把 `sessionIds` 再按 `sessionPaths` 过滤一遍。所以目录只要一度不存在，下一次写入就会把这个会话**永久**从磁盘记录里抹掉 —— 目录回来了也不会自动长回来。

**结论**：目录必须在创建会话时就建好并登记，然后一直留着。插件为此做了两件兜底：

- **启动自愈**：启动 3 秒后**一次性**（不轮询）把记录里丢了成员的自动会话挂回去；
- **重启恢复**：在新会话里重启 DSH（没有任何主会话）时，自动把上次那个空白快速会话重新打开 —— 因为官方 Hero 的 `inert = sessionId === undefined || (hero && chipTitle === undefined)`，重启后没有会话被打开时输入框一律是灰的。

### 想改成「发送前不留目录」

设环境变量 `DSH_AUTO_WORKSPACE_DROP_RESERVED=1`。代价：发送前的会话在磁盘上没有目录，重启或任何一次索引重建都会要求重选工作区。**不推荐**。

## 与官方体验的对齐

### 切走清理（真删）

`AutoWorkspaceSidebar` 在 `mainSessionId` 变化时检查 `freshTaskTracker.current`：previous === 候选、现在换了会话、`row.blank === true`、`hasComposerDraft(sessionId) === false` → `actions.deleteWorkspace(workspaceId)`，然后客户端 `requestDeleteSession(sessionId)` 调 host 的 `POST /api/dsh-auto-workspace/delete-session`（exact / auth required / owner-only）。host 校验 `isAutoPath(session.cwd)` 后：`sessionPersistence.reserveDeletion(sessionId)` → 若报 SessionAlreadyOwnedError（活跃写句柄）就 `session.data.close()` 再重试 → `reservation.delete()` → `ctx.emit('api-session/removed', sessionId)`。DSH 官方 UI 没有删除会话（只归档）；这是 JSONL 持久化后端自带的 `reserveDeletion` 接口，删的是会话目录（改名 `<id>~deleting-<token>` 后删除），不是归档。

> **当前语义（0.4）：** 点「新会话」先按官方语义找可复用的空白快速会话（`blank === true`、非归档、非 subagent、`isTaskPath(row.cwd)`，且不在 `pendingTaskDeletion`）：有就 `uiWorkspace.openSession(id)` 回到它（它可能带着未发送的草稿，不能新建把草稿盖没）；没有才按点击时间创建 `YYYY-MM-DD_HH-mm-ss` 工作区（不做 pending 占位）。若用户随即切到别的会话且输入框没有草稿（读 ui-conversation 的 localStorage `dsh.conversation.<id>` draft），`freshTaskTracker` 记的空白新会话会被清理：`workspaces.delete(workspaceId)` 删工作区登记；`POST /api/dsh-auto-workspace/delete-session` → 宿主 `sessionPersistence.reserveDeletion(id).delete()` 真删该会话（先 `session.data.close()` 释放活跃写句柄，否则报 `already owned by an active write handle`）；再 `detachLiveSession` 摘掉 sessions/agents 的内存登记，`ctx.emit('api-session/removed', id)` 更新会话列表；启动自愈对 `sessionPersistence.stat(id) === undefined` 的会话只摘除、不重建。**不走归档**。

> 对齐基线：**DSH 0.4.0-alpha.1**。
>
> 0.4.0-alpha.1：`workspace` 存储域升 v3——`Workspace.path` / `status()` 移除，改为 `defaultEnvironmentId` + `environments`（`workspaceRegistry.environments.mainDirectory(id)` 读主目录；`WorkspaceView.path` 仍在，= 默认环境主目录）。成员归属不再看会话目录（`sessionIds` 只按 header 是否已索引过滤）。Cordis 关联服务键改冒号：`uiSession:sessionStatus`、`remote:desktopFiles`（属性访问不变）。新增 `workspace.dialogs.directoryFlow` 等 UI slot；`workspace.rename` → `workspace.edit`。本插件已改用冒号键；host 绑定沿用 `resolveByPath` / `create` / `attachSession`（0.4 语义兼容）。
>
> rc.2 → rc.4 实测：`ui-workspace` / `ui-conversation` / `ui-layout` / `ui-primitives` / `ui-session-status` 内容零变化；`ui-sidebar` 只有内嵌 build 号变化（`0.3.0-rc.2-7196f87` → `0.3.0-rc.4-63fc956`）；`dsh-cordis-host-runner` 的 api-catalog 新增 appCast overlay / question timeout 等 API，不涉及本插件。
>
> 0.3.0-rc.2 时期：client 模块导出改为 `/client` 子路径（`dsh-client-ui-primitives/client` 等）；官方 `ui-workspace` 新增已读/未读（`menu.markRead` / `menu.markUnread`）、归档所有会话（`menu.archiveAllSessions`）、工作区搜索（`picker.search`）。
>
> 0.3.0 的 `WorkspaceRegistry.indexHeader` 变成 private 两参 `(header, cwd)`（cwd: SessionCwd）——不要调它：只传 header 会抛 `Cannot read properties of undefined (reading 'status')`，导致新建会话不自动建工作区。`attachSession` 自己 `readSessionHeader` + `rememberSessionPath`；对已在 record 里的 id 要先 `detachSession` 再 attach 才能把失效索引修回来。
>
> 0.2.2-rc.2 → rc.5：外壳把侧栏改成**一个整体滚动区**（CSS 变量改名改值、`regionArea` 不再负外边距贴边、列表不再自建滚动），并给 `Menu` 换掉了定位 API（`getAnchorRect` → `anchorRef`）。

| 面 | 做法 |
|---|---|
| 侧栏 | 遮蔽官方 `sidebar.workspaces`（`priority: -1`，single 槽「小者渲染」；同优先级会直接抛错，不是覆盖）。**不按官方类名选择元素**（哈希每次发版都变），只用 `--dsh-sidebar-*` 变量与结构关系：0.2.2 的基准是 `inline-padding:8px` + `row-padding:12px` + `paint-inset:3px` + `label-gap:6px`，行内容靠 `padding-inline-start: calc(row-padding - paint-inset)` 落在 20px，与面板行图标列对齐 |
| 近期分区 | 候选池 = 最近 **10** 条 ∪ 全部进行中，按最近更新倒序；默认铺 **5** 条，剩下的（最多 5 条）进「查看更多」—— 即 **5 + 5**。进行中的行永远露在预览外面 |
| Hero 工作区选择器 | 遮蔽官方 `conversation.hero.workspace`（`priority: -2`），**过滤掉自动时间戳目录**，只留手动工作区 + 「添加工作区…」 |
| 会话行菜单 | 置顶 / 打开工作区 / 重命名 / 标为已读·未读 / 分叉 / 复制 Session ID / 归档会话（归档在最下面；归档行显示「取消归档」且不给置顶；空白会话不给分叉） |
| 新会话拦截 | 只拦「不带 workspaceId 且不带草稿语义」的 `startSession`；第二参可带 `prompt` / `whenDraftExists`，这类调用**原样交回官方**，避免把用户内容吞掉 |
| 重命名 | **双击会话标题**进入行内重命名（空白会话不给）。输入框的 `onKeyDown` 必须 `stopPropagation`，否则空格会被行级「空格=打开会话」吞掉 |
| 置顶 | 独立分区（分区头 + 计数 + 会话行），行上有实心图钉标记；**没有置顶时整段不渲染**；置顶行不再重复出现在「近期」里 |
| 搜索控件 | 挂在 `sidebar.footer.action` 槽（footArea，滚动区之外）。一行 28px 图标按钮；展开是同一容器的宽度过渡（180ms `width`/`padding` + 120ms `opacity`），图标用 CSS `scale` 缩放（**不换 SVG 尺寸**，否则会抖）；ESC / 清除 = 清空 + 收起；点侧栏以外时**有搜索词则保持展开**（官方 semantics） |
| 滚动模型 | 列表**不自建滚动器**（`.aw-scroll` 是 `overflow: visible`）：由外壳的 `scrollArea` 网格统一滚动 |
| 菜单锚定 | `Menu` 的 `getAnchorRect` 已移除，改用 `anchorRef`；拿不到 ref 时传空 ref（同官方 `absentAnchor`） |
| 归档行 | 标题/时间降为 caption 色、不画状态点；点击**不打开**并给提示；归档状态从官方 `archivedSessionIds` 派生（会话行本身**没有** `archived` 字段） |
| 按钮样式 | 所有自绘按钮类必须写 `appearance: none` 并有完整 CSS 规则 —— 缺了会用浏览器默认按钮外观，渲染成灰色方块 |
| 会话操作 | 一律走官方服务 `uiWorkspace.*`（它比裸控制器多做收尾：归档当前会话会清主视图、置顶会同步排序） |

## 实现要点与踩坑记录

### Cordis 服务访问

**取服务一律用 `ctx.get("名字")`，不要用属性访问**（`ctx.remote`）。Cordis 里没在 `inject` 里声明的服务，属性访问会当场抛：

```
cannot get property "remote" without inject
```

`ctx.get()` 拿不到只返回 `undefined`。本插件的 `inject` 只有 `slots` / `locale`，所以 `ctx.remote` 一定炸。两个测试里的假 ctx 也用 `Proxy` 复刻了这个行为，写错会当场拦下来。

### 槽位遮蔽

`SlotCore.register` 对 **single** 槽是「**同优先级即抛错**」，不是覆盖：

```js
const priority = options.priority ?? 0;
if (同优先级已有 occupant) throw new Error('already has a registration');
```

官方注册在 0，所以遮蔽者必须给一个**更小的** priority（「lowest renders」）。另外**不能**声明 `children`：目录流子槽官方已声明，重复声明同样抛错。

### 渲染位置必须有独立标识

同一条会话会**同时**出现在「近期」和「快速会话 / 工作区」里。所以行的渲染位置必须有独立标识（`renderSessionRow(id, indent, slot)` 的第三个参数）。内联重命名的 `isDraft` 与菜单归属的 `data-menu` 如果只按 `id` 判定，两处会同时挂载 `<input autoFocus>`：后挂载的抢走焦点 → 前一个立刻 `onBlur` → `setDraft(null)` → 编辑框瞬间消失，表现成「点重命名没反应」。

### 侧栏由两个槽位组成

列表区（`sidebar.workspaces`）和底部动作区（`sidebar.footer.action`）是**两棵独立的 DOM 子树**。「点击侧栏以外就收起搜索」的判据必须同时认这两个根节点 —— 只认列表区的话，点 footer 的搜索图标会被当成外部点击 → 收起 → 再展开 → **动画重播一次**。

### 「打开工作区」走官方 Remote

```js
remote.session.openWorkspacePath({ path })
```

宿主侧最终交给系统文件管理器。同一个命名空间属性也可能抛，所以取值包了 `try`，取不到就按「本机不支持」处理并给出提示文案。

### 路径处理

`normalizePath` / `joinPath` 是**分隔符无关**的：Windows 输入输出与旧实现逐字相同，POSIX 输入保留 `/`。用于比较「会话 cwd 是否在自动工作区根目录下」。

## 测试

测试脚本不随插件发布（在开发工作区）。覆盖：

| 脚本 | 验证什么 |
|---|---|
| `smoke.mjs` | 用假 React 把侧栏组件完整渲染一遍：分区、过滤、排序、折叠、`startSession` 拦截的行为、`$host.home` 兜底 |
| `host-smoke.mjs` | 在临时 `DSH_HOME` 里跑**真实文件系统**，配一个模仿 `dsh-workspace` 语义的注册表桩（`indexHeader` 的 realpath+stat、`attachSession` 的 sessionPaths 过滤） |
| `render.mjs` | 用**真的 react + react-dom/server** 渲染，验证不抛异常、无 React 警告、所有文案键都在字典里 |
| `archived-behavior.mjs` | 已归档会话：`data-archived`、`aria-description`、点击走提示而不打开 |
| `search-behavior.mjs` | 搜索：点外部判据、有词不收起、两层过渡结构、图标缩放 |
| `rename-behavior.mjs` | 重命名：空格不被行吞掉、双击标题进入、行级空格仍打开会话 |
| `check-official-contract.mjs` | **官方契约检查**：直读已安装的 `app.asar`，断言插件依赖的槽位 / 字段 / API / CSS 规格仍在 |

`check-official-contract.mjs` 是 DSH 升级后的第一道防线：

```powershell
node check-official-contract.mjs
```

它会打印当前 DSH 版本，并在任何依赖事实变化时精确报出是哪一条。
