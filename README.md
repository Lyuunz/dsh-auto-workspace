# dsh-auto-workspace

> 给 **DSH（DeepSeek Harness）桌面端**用的组合包插件：每个新会话自动获得一个以时间命名的独立工作区文件夹，并把侧栏改成「近期 / 置顶 / 快速会话 / 工作区」四段式。

一个新建会话本该配一个独立的目录，否则所有零散对话都挤在同一个 `cwd` 里，文件互相覆盖、找不回来。这个插件把这件事自动化：点「新会话」就得到一个 `2026-11-23_02-19-56` 这样的时间戳工作区，落盘、登记、可直接开始对话，全程不需要选目录。

## 界面

![侧栏界面](docs/preview.png)

<sub>图中会话与工作区均为示例数据。</sub>

侧栏从上到下分四段。**分区只是一个视图，不会移动你的会话** —— 同一条会话可以同时出现在「近期」和它原本所属的分组里。

| 分区 | 里面是什么 | 什么时候出现 |
|---|---|---|
| **近期** | 最近聊过的 5 条 ∪ 所有「进行中」的会话（待审批 / 运行中 / 跑完还没看）。进行中的行不会被折叠藏起来 | 一直有 |
| **置顶** | 你手动置顶的会话，带图钉标记 | 有置顶时才出现，没有就整段消失 |
| **快速会话** | 点「新会话」开出来的会话 —— 它们的目录是自动生成的时间戳文件夹，所以单独归一组，扁平按时间倒序 | 有过快速会话时 |
| **工作区** | 你自己添加的真实文件夹，按文件夹分组，会话挂在各自文件夹下 | 添加过工作区时 |
| 底部图标栏 | 🔍 搜索　＋ 添加工作区　📦 显示已归档（角标数字 = 归档会话数） | 一直有 |

分区标题括号里的数字是该组的会话总数。「近期」和「快速会话」底部都有「查看更多」：点一次全部展开，再点收起。

## 功能

| 功能 | 说明 |
|---|---|
| **自动时间工作区** | 点「新会话」时，会话的 `cwd` 预留为 `<DSH 数据目录>\workspaces\<YYYY-MM-DD_HH-mm-ss>`，目录立刻建好并登记，Hero 上直接可见、能马上打字 |
| **四段式侧栏** | 「近期」= 最近 10 条候选里的前 5 条 ∪ 全部进行中（其余进「查看更多」）；「快速会话」= 自动目录下的会话；「工作区」= 手动添加的真实文件夹 |
| **独立「置顶」分区** | 置顶的会话单独成段（与「快速会话」同款样式），没有置顶时整段不渲染 |
| **搜索** | 底部图标按钮，点击后整行展开成搜索框（180ms 过渡，同官方），支持标题/目录即时匹配 + 全文检索；ESC 或点侧栏外收起 |
| **会话菜单** | 置顶 / 打开工作区 / 重命名 / 分叉 / 复制会话 ID / 归档 —— 与官方一致 |
| **双击标题重命名** | 与官方一致：双击会话标题进入行内重命名 |
| **打开工作区** | 在系统文件管理器里打开该会话/工作区的目录 |
| **重启不丢** | 在空白新会话里重启 DSH，会自动回到那个会话；启动时自愈补回被误删的工作区成员 |

## 环境要求

- **DSH 桌面端**，`0.2.2-rc.5`（对齐基线；更早的 0.2.1 系列未验证）
- **Windows**（`dsh-desktop` 当前只发布 win-x64）

## 安装

> **前提**：机器上要有 [Git](https://git-scm.com/download/win)。从 GitHub 安装时 pnpm 需要一个可用的 `git` 命令，没有会报 `ERR_PNPM_GIT_RESOLVE_FAILED`。

### 方式一：一条命令（推荐）

```powershell
dsh plugin --profile desktop add github:Lyuunz/dsh-auto-workspace
```

`dsh` 在 DSH 安装目录的 `resources\runtime\cli\bin\` 下（没在 PATH 里就用完整路径）。它会把这个包装进 profile 的依赖，**并自动登记到 `dsh.profile.bundles`**（因为本包的 `package.json` 声明了 `dsh.bundle.patch`），不需要再手改配置。

`--profile` 填你实际用的那个：**桌面版一般是 `desktop`，Web 版是 `web`**（本机装了多个 profile 时按需选）。

装完**完全退出并重启 DSH**。

### 方式二：插件页安装

DSH → 设置 → 插件 → 搜索 `dsh-auto-workspace`（发布到 npm 后可用），或点「从文件/GitHub 安装」填入：

```
github:Lyuunz/dsh-auto-workspace
```

### 方式三：脚本安装（离线 / 不用 CLI）

```powershell
git clone https://github.com/Lyuunz/dsh-auto-workspace.git
cd dsh-auto-workspace
pwsh -File scripts/install.ps1
```

可选参数：

```powershell
pwsh -File scripts/install.ps1 -Profile desktop   # 指定 profile（默认 desktop）
pwsh -File scripts/install.ps1 -DshHome D:\my-dsh # 指定 DSH 数据目录
pwsh -File scripts/install.ps1 -DryRun            # 只看计划，不改任何文件
```

### 方式四：完全不装 Git 的手动安装

1. 下载仓库压缩包并解压
2. 把整个目录复制到 `<DSH 数据目录>\local-plugins\dsh-auto-workspace`
3. 编辑 `<DSH 数据目录>\profiles\<profile>\package.json`：
   - `dependencies` 里加 `"dsh-auto-workspace": "link:../../local-plugins/dsh-auto-workspace"`
   - `dsh.profile.bundles` 数组里加 `"dsh-auto-workspace"`
4. 在该 profile 目录跑一次 `pnpm install`
5. 重启 DSH

### 安装后

重启 DSH → 插件页「已安装」里能看到本插件 → 点「新会话」应当直接出现时间戳工作区文件夹。

## 卸载

```powershell
pwsh -File scripts/uninstall.ps1
```

或在插件页里直接停用/卸载。手动卸载：把 `"dsh-auto-workspace"` 从 profile 的 `dsh.profile.bundles` 与 `dependencies` 里移除，再 `pnpm install`。

## 已知取舍

- **自动工作区按路径前缀判定**（`<DSH 数据目录>\workspaces\` 之下）。如果你手工把别的工作区加进这个目录，它也会被算作「快速会话」。
- 既没有工作区认领、路径也不在自动根目录下的会话，会落到「工作区」底部的「未分组」分组里 —— 保证不会丢。
- 插件**遮蔽**（shadow）官方侧栏浏览器，不是修改它。停用插件，官方侧栏立刻回来。
- 相对时间粒度：1 分钟内「刚刚」、1 小时内 N 分钟前、24 小时内 N 小时前、30 天内 N 天前、再往前显示日期。

## 工作原理（简述）

DSH 有两个硬约束，决定了「发送前磁盘上没有目录」和「新会话即可直接对话」不可兼得：

1. 会话必须在点「新会话」时就存在 —— 否则输入框是 inert 的；
2. 会话必须属于一个已登记的工作区 —— 而工作区成员资格是按「该会话的 `cwd` 是否为真实目录」实时过滤的。

所以本插件**在创建会话时就建好并登记目录**（而不是等发送时）。由此带来的重启/索引时序问题，用「启动一次性自愈 + 重启恢复空白会话」兜住。

更深入的实现细节、踩坑记录和测试方法见 [docs/INTERNALS.md](docs/INTERNALS.md)。

## 开发与测试

源码结构与测试脚本见 [docs/INTERNALS.md](docs/INTERNALS.md)。仓库内测试覆盖：侧栏渲染、宿主文件系统行为、真实 React 渲染、已归档行为、搜索行为、重命名行为，以及**官方契约检查**（直读已安装的 `app.asar`，断言插件依赖的槽位/字段/CSS 规格仍在 —— DSH 升级后先跑它）。

## 许可

[MIT](LICENSE)
