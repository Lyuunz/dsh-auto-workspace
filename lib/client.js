/**
 * dsh-auto-workspace — 自动时间工作区（浏览器半区）
 *
 * 这是一个手写的 Module Loader bundle（`window.__ModuleLoader__.load({id, factory})`，
 * CJS-lazy 形式），因为它没有构建步骤。它能 require 的模块只有外壳的静态模块表：
 *   react / react/jsx-runtime / react-dom / react-dom/client / @deepseek-ai/cordis /
 *   @deepseek-ai/dsh-client-store / @deepseek-ai/dsh-client-ui-slots /
 *   @deepseek-ai/dsh-client-ui-primitives / @deepseek-ai/dsh-client-ui-dockkit
 * （见 dsh-web-frontend/dist/assets/index-*.js 里的 PLATFORM_MODULES）。
 *
 * 本文件做两件事：
 *   1. 以 priority -1 注册进 `sidebar.workspaces`，遮蔽（shadow）官方 ui-workspace 的
 *      WorkspaceBrowser —— 单个 slot 的优先级是「数字小的渲染」，同优先级会抛错，
 *      所以 -1 是唯一合法且可逆的遮蔽方式。插件一停用，官方浏览器自动回来。
 *   2. 包装 `uiWorkspace.startSession`：外壳左上角的「新会话」按钮、品牌名点击和快捷键
 *      都走它；不带 workspaceId 调用时改为开一个快速会话 —— cwd 预留在
 *      `<DSH home>\workspaces\<YYYY-MM-DD_HH-mm-ss>`，目录由宿主半区建好并登记。
 *
 * 侧栏结构（三段）：
 *   进行中 (N)   需要关注的：待审批/待评审/待回答 · 运行中 · 已完成未读；
 *                只是把同样的行再列一遍，原分区里的位置不动
 *   快速会话 (N) 「新会话」开出来的会话（cwd 是自动生成的时间戳目录，没有项目归属），
 *                扁平、按时间倒序，默认 5 条 + 「查看更多 (N)」
 *   工作区 (N)   你手动添加的真实文件夹，按文件夹分组（文件夹行 + 缩进的会话行）
 *
 * 命名说明：「工作区」是 DSH 官方叫法（Hero 标签、「添加工作区」、设置页），
 * 这里不再用自造的同义词，免得同一个概念两种叫法。
 */

window.__ModuleLoader__.load({
	id: "dsh-auto-workspace",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives/client");
		const { relativeTime } = primitives;
		const h = React.createElement;

		/** 刚由「新会话」创建、还没发过消息的快速会话（切走且无草稿时的清理目标）。 */
		const freshTaskTracker = { current: null };

		/** 已发起「切走无草稿」清理（还没结果）的会话：新会话复用查找要跳过它。 */
		const pendingTaskDeletion = new Set();

		/** 读 ui-conversation 的 localStorage 草稿（dsh.conversation.<id>）判断输入框是否非空。 */
		/** 调宿主路由永久删除会话（sessionPersistence.reserveDeletion → delete，不是归档）。 */
		async function requestDeleteSession(sessionId) {
			try {
				const response = await fetch("/api/dsh-auto-workspace/delete-session", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ sessionId }),
				});
				if (!response.ok) {
					console.warn("[dsh-auto-workspace] 删除空白会话失败:", response.status, await response.text().catch(() => ""));
					return false;
				}
				return true;
			} catch (error) {
				console.warn("[dsh-auto-workspace] 删除空白会话失败:", error);
				return false;
			}
		}

		function hasComposerDraft(sessionId) {
			try {
				if (typeof localStorage === "undefined") return false;
				const raw = localStorage.getItem(`dsh.conversation.${sessionId}`);
				if (raw === null) return false;
				const stored = JSON.parse(raw);
				if (stored === null || typeof stored !== "object" || !("draft" in stored)) return false;
				const d = stored.draft;
				if (typeof d === "string") return d.trim().length > 0;
				if (d !== null && typeof d === "object") {
					if (typeof d.text === "string" && d.text.trim().length > 0) return true;
					if (Array.isArray(d.references) && d.references.length > 0) return true;
					if (Array.isArray(d.quotes) && d.quotes.length > 0) return true;
					if (Array.isArray(d.attachments) && d.attachments.length > 0) return true;
					if (d.command !== undefined) return true;
				}
				return false;
			} catch { return false; }
		}

		// ── 样式：与官方包同样的「幂等 style 标签」注入方式 ──────────────────────
		const CSS = `
/* ── 0.2.2 布局基准 ────────────────────────────────────────────────────────
   外壳把侧栏改成了「一个整体滚动区」（scrollArea 网格），regionArea 落在
   网格第 2 列，不再是 0.2.1 那种「负外边距贴边 + overflow:hidden」。

   于是几何变成（--dsh-sidebar-inline-padding = 8px）：
     root 内容区            [8, W-8]
     scrollArea 网格列      4px | 1fr | 6px
     regionArea（第 2 列）  [8, W-8]   ← 比 0.2.1 的 [12, W] 左移 4px、右缩 8px
   行的可视胶囊由 border-inline(paint-inset 3px, 透明) + background-clip: padding-box
   内缩而成，内容起点落在 8+3+9 = 20px，
   与官方 panelRow 的图标列完全对齐 —— 所以下面照抄官方 Rows.module.css 的写法，
   不要再手算右边距。 */
.aw-root { display: flex; flex-direction: column; min-height: 0; flex: none; max-height: 100cqh; color: var(--dsw-alias-label-primary); font-size: 13px; }
.aw-root[data-rail="true"] { flex: 1 1 auto; max-height: none; height: 100%; }

/* ── 侧栏调宽热区 ──────────────────────────────────────────────────────────
   滚动条交回官方样式（不改宽度/颜色）。真正的问题是官方 layout 的
   .BynINW_handle：width:8px; margin-left:-4px，绝对定位在侧栏右边缘上，
   有一半（4px）压在侧栏**内侧**，正好盖住滚动条 —— 想抓滚动条就变成拖侧栏宽度。
   把它整体右移 4px（margin-left 从 -4px 改到 0），热区就落到侧栏外面，
   滚动条整条归自己；侧栏照样能拖，只是在边缘外侧拖。
   改回去：删掉这条规则，或把 --aw-resize-shift 设回 -4px。 */
.BynINW_handle { margin-left: var(--aw-resize-shift, 0px) !important; }
.aw-rail { display: flex; flex-direction: column; align-items: center; gap: 4px; padding-top: 4px; }
/* 0.2.2：滚动由外壳的 scrollArea 统一负责（官方 .list / .listArea 都是
   overflow: visible），这里**不能**再自建滚动器 —— 否则侧栏出现内外两层滚动，
   滚轮到底后行为错乱。padding-bottom 16px 是给外壳底部渐隐留的余量。 */
.aw-scroll { flex: none; min-height: 0; overflow: visible; padding: 0 0 16px 0; }
.aw-section { margin-top: 10px; }
.aw-section:first-child { margin-top: 2px; }
/* 分组标题：左缘对齐行内容（8px 盒 + 12px = 20px），与 official row-padding 同源。 */
.aw-sectionHead { display: flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px 0 var(--dsh-sidebar-row-padding, 12px); color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 16px; user-select: none; }
.aw-sectionCount { color: var(--dsw-alias-label-tertiary); }
/* 会话行：照抄官方 Rows.module.css 的 .sessionRow / .projectRow
   （边框透明 + padding-box 裁剪出胶囊，左侧 9px 让内容落在 20px 上与面板行对齐）。 */
.aw-row { box-sizing: border-box; display: flex; align-items: center; gap: var(--dsh-sidebar-label-gap, 6px); height: 32px; width: 100%; padding: 0 8px; padding-inline-start: calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px)); border: 0; border-inline: var(--dsh-sidebar-paint-inset, 3px) solid transparent; background: transparent; background-clip: padding-box; border-radius: var(--dsw-radius-md); color: var(--dsw-alias-label-primary); cursor: pointer; text-align: left; font: inherit; user-select: none; }
.aw-row:hover { background-color: var(--dsw-alias-interactive-bg-hover); }
.aw-row[data-selected="true"] { background-color: var(--dsw-alias-interactive-bg-hover); }
/* 工作区组里的会话行：**不再额外缩进**。
   行内已经有 16px 的 leading 格子（.aw-lead，状态点/占位），它与组头的文件夹图标
   各占一格，所以文字自然落在同一条竖线上（官方 Rows.module.css 就是这么做的：
   projectRow 的 folder 图标 + sessionRow 的 slot 都是 16px + gap）。
   以前这里又加了一次 16+6，文字被推到 56px，比组头深了一格半（踩过）。 */
.aw-row[data-indent="true"] { padding-inline-start: calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px)); }
.aw-row[data-folder="true"] { height: 32px; color: var(--dsw-alias-label-primary); }
.aw-plus { flex: none; width: 16px; height: 16px; color: var(--dsw-alias-label-tertiary); display: inline-flex; align-items: center; justify-content: center; }
/* 图标列 16px：行已有 gap，所以这里不再加 margin-right（否则间隔翻倍） */
.aw-icon { flex: none; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary); }
/* leading slot 格子：与官方 .slot 完全一致（16×20，flex none） */
.aw-lead { flex: none; width: 16px; height: 20px; color: var(--dsw-alias-label-tertiary); display: inline-flex; align-items: center; justify-content: center; }
.aw-title { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 14px; line-height: 20px; margin: 0 6px 0 0; }
@media (hover: hover) {
	.aw-row:hover .aw-title, .aw-row[data-menu="true"] .aw-title { text-overflow: clip; }
}
.aw-title[data-scrolled] { mask-image: linear-gradient(90deg, #0000, #000 12px); }
.aw-title[data-clipped] { mask-image: linear-gradient(270deg, #0000, #000 12px); }
.aw-title[data-scrolled][data-clipped] { mask-image: linear-gradient(90deg, #0000, #000 12px calc(100% - 12px), #0000); }
.aw-tag { flex: 0 1 auto; min-width: 0; margin-inline-start: 6px; padding: 0 4px; height: 16px; line-height: 16px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-size: 11px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
/* 时间标签：官方 .time 是 10px/16px 且右移 -1px（挤压感更接近） */
.aw-time { flex: none; margin-inline-start: 8px; margin-inline-end: -1px; color: var(--dsw-alias-label-tertiary); font-size: 10px; line-height: 16px; white-space: nowrap; }
.aw-timePending { color: var(--dsw-alias-state-warn-primary); font-weight: 500; }
/* 已归档的行：官方把标题/时间降为 caption 色；点它不会打开（官方是弹 toast 提示），
   所以光标也不该给「可点」的暗示。菜单仍可用（里面有「取消归档」）。 */
.aw-row[data-archived="true"] { cursor: default; }
.aw-row[data-archived="true"] .aw-title,
.aw-row[data-archived="true"] .aw-time { color: var(--dsw-alias-label-caption); }
.aw-row:hover .aw-time, .aw-row[data-menu="true"] .aw-time { display: none; }
.aw-actions { flex: none; display: none; align-items: center; gap: 6px; margin-left: auto; }
/* 置顶标记：与官方 .pinIndicator 一致（16×20 格子、左侧 6px） */
.aw-pinIndicator { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 20px; margin-inline-start: 6px; color: var(--dsw-alias-label-caption); }
.aw-row:hover .aw-actions, .aw-row:focus-within .aw-actions, .aw-row[data-menu="true"] .aw-actions { display: inline-flex; }
.aw-iconButton { appearance: none; -webkit-appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: var(--dsw-radius-xs, 2px); background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; flex: none; }
.aw-iconButton:hover { background: transparent; color: var(--dsw-alias-label-primary); }
/* 「查看更多 / 收起」：内容左缘与行内容一致（9px + 3px 视觉内缩），
   工作区分组里再让出一个图标位。 */
.aw-more { box-sizing: border-box; display: block; width: 100%; height: 28px; margin: 0; padding: 0 12px 0 calc(var(--dsh-sidebar-row-padding, 12px) - var(--dsh-sidebar-paint-inset, 3px) + var(--dsh-sidebar-paint-inset, 3px)); border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 12px; cursor: pointer; text-align: left; }
.aw-more[data-indent="true"] { padding-left: calc(var(--dsh-sidebar-row-padding, 12px) + 16px + var(--dsh-sidebar-label-gap, 6px)); }
.aw-more:hover { background: transparent; color: var(--dsw-alias-label-secondary); }
.aw-visuallyHidden { clip: rect(0 0 0 0); white-space: nowrap; width: 1px; height: 1px; position: absolute; overflow: hidden; }
.aw-empty { padding: 8px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
/* 底部动作条：一行 28px（官方搜索胶囊也是 28px），无分隔线。
   ⚠️ 必须显式 flex:1 + width:100%：外壳结构是
        footArea > footerActions(display:flex) > 本组件
   不撑满的话宽度会塌陷成内容宽，展开搜索时输入框被挤成 0（踩过：只剩一个灰方块 + ×）。
   下移靠**减底部内边距**（2px），不加顶部 padding —— 那样总高反而变高。 */
.aw-foot { flex: 1 1 auto; width: 100%; box-sizing: border-box; display: flex; align-items: center; justify-content: flex-start; gap: 2px; padding: 0 var(--dsh-sidebar-paint-inset, 3px) 0; overflow: hidden; transition: padding 180ms var(--ds-ease-in-out); }
/* 三个按钮整体下移一点：用 transform（**不占布局空间**，总高不变）。
   不用 margin/padding 撑开 —— 那会让底部区域变高，又回到「太占空间」的老问题。
   底边留 2px 给下移后的按钮：transform 不改变盒子，视觉下移 3px 后离侧栏底边还有余量。 */
.aw-foot > * { transform: translateY(3px); }
/* 展开时铺满整行：左右内边距收到 paint-inset + 1px（官方 sectionHeader:has(.searchExpanded) 的做法） */
.aw-foot[data-search="open"] { padding-inline: calc(var(--dsh-sidebar-paint-inset, 3px) + 1px); }

/* 搜索：官方是**两层**结构 —— 外层 .searchSlot 只靠 max-width 过渡，
   内层 .search 永远 width:100%（被外层裁切显示）。

   ⚠️ 关键：**只能改 max-width，不能改 flex-grow / width**。
   flex-grow 是离散属性，一变就立即生效，宽度直接塌缩，
   max-width 的过渡会被绕过去 —— 表现就是「收起时没有动画」（踩过）。
   官方 .searchSlot 就是 flex:1 + max-width:28px→100%，只动后者。

   ⚠️ 之前点图标会重播一次动画，是另一个原因：footer 槽是独立的 DOM 子树，
   「点侧栏以外就收起」的判据漏了它 → 收起 → 再展开。现在两个根节点都认。
 */
/* 搜索：外层 slot 的 **width** 做过渡（width 是可过渡属性，收起时才有动画）。
   ⚠️ 之前用 flex-grow 控制展开，flex-grow 是**离散**属性，一变就立即生效，
   宽度直接塌缩 → 收起时没有动画（踩过）。现在宽度只由 width 决定：
     未展开 28px → 展开 100%，180ms 过渡。
   内层 .search 始终 width:100%（被外层裁切显示）。
   官方用 max-width + flex:1 的组合，靠外层 sectionHeader 的 justify-content 约束；
   我们这里 footer 里的布局不同，用 width 过渡更直接可靠。 */
.aw-searchSlot { flex: 0 0 auto; width: 28px; min-width: 0; display: flex; align-items: center; box-sizing: border-box; overflow: hidden; transition: width 180ms var(--ds-ease-in-out); }
.aw-searchSlot[data-open="true"] { width: 100%; }
/* 搜索容器：官方 .search 规格 —— 始终满宽（相对 slot），由 slot 裁切。
   容器**不能**有 hover 底色（官方把 hover 底色放在 .searchButton 上）；
   我之前加在容器上，鼠标一停就出现一整块 28×28 的深色方块（踩过）。 */
.aw-search { appearance: none; -webkit-appearance: none; box-sizing: border-box; flex: none; width: 100%; height: 32px; display: flex; align-items: center; justify-content: center; gap: 0; padding: 0; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; overflow: hidden; }
/* 展开态：官方 .search 规格。
   ⚠️ 边框用 box-shadow 画（inset），**不用 border + padding** ——
   border 会占布局空间，右 padding 把右边框顶到 slot 外面，被 overflow:hidden 裁掉，
   结果框只有左边和上/下边、右侧缺一截（踩过）。
   box-shadow 不占空间，四边齐全。 */
.aw-search[data-open="true"] { justify-content: flex-start; padding: 0 4px 0 0; border: 0; box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l4); color: var(--dsw-alias-label-caption); cursor: text; }
/* 搜索图标按钮（官方 .searchButton 规格）：28×28、透明背景、无边框。
   ⚠️ 这条规则**必须**有 —— 缺了它浏览器会用默认 <button> 样式，
   渲染成一个灰色填充方块（踩过，截图里那个灰块就是它）。
   hover 底色也在这（官方就是放这儿），并且只在未展开时显示。 */
.aw-searchButton { appearance: none; -webkit-appearance: none; flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: var(--dsw-radius-md); background: transparent; cursor: pointer; color: inherit; }
@media (hover: hover) {
	.aw-search:not([data-open="true"]) .aw-searchButton:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
/* 展开时按钮跟着容器变高（官方 .searchExpanded .searchButton { height: 32px }） */
.aw-search[data-open="true"] .aw-searchButton { height: 32px; color: var(--dsw-alias-label-secondary); }
/* 图标缩放用 transform（180ms，与宽度同步）——官方是直接换 SVG 尺寸（14→11），
   那会立刻重排导致「抖一下」；我们固定 SVG 尺寸、用 scale 缩放，既平滑又不会位移跳变。 */
.aw-searchButton > svg { transition: transform 180ms var(--ds-ease-in-out); transform-origin: center; }
.aw-search[data-open="true"] .aw-searchButton > svg { transform: scale(0.786); }
/* 输入框默认不可见/不可点，只在展开时淡入（官方 opacity 120ms）。
   ⚠️ 未展开时必须**完全不占宽度**（flex:0 + width:0 + padding:0）：官方是靠外层
   .searchSlot（max-width:28px）限制住它的；若输入框保持 flex:1，
   它会吃掉所有剩余空间，把右边两个按钮推到很远处（踩过）。 */
.aw-searchInput { flex: 0 1 auto; width: 0; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; background: transparent; opacity: 0; pointer-events: none; font: inherit; font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-primary); transition: opacity 120ms var(--ds-ease-in-out); }
.aw-search[data-open="true"] .aw-searchInput { flex: 1 1 auto; width: 0; min-width: 0; margin-left: -2px; padding: 0; opacity: 1; pointer-events: auto; }
.aw-searchInput::placeholder { color: var(--dsw-alias-label-tertiary); opacity: 1; }
.aw-searchClear { appearance: none; -webkit-appearance: none; flex: none; width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; opacity: 0; transition: opacity 120ms var(--ds-ease-in-out); }
.aw-search[data-open="true"] .aw-searchClear { opacity: 1; }
.aw-searchClear:hover { background-color: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }

/* 其它图标按钮（添加工作区 / 显示已归档）：展开时淡出并让出宽度。
   圆角统一用 --dsw-radius-md（与侧栏其它控件一致）：
   用 radius-md 会让三个按钮的悬停框看起来不是一套（踩过）。 */
.aw-footIcon { appearance: none; -webkit-appearance: none; flex: none; width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; position: relative; overflow: hidden; transition: opacity 120ms var(--ds-ease-in-out), width 180ms var(--ds-ease-in-out); }
.aw-footIcon:hover { background-color: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.aw-foot[data-search="open"] .aw-footIcon { width: 0; opacity: 0; pointer-events: none; }
/* 收起态（36px 宽）：两个图标按钮改成竖排，否则横排会溢出 */
.aw-foot[data-rail="true"] { flex-direction: column; gap: 2px; padding: 0 0 2px; justify-content: center; width: 100%; }
/* 归档计数：图标右下角的小徽标，不额外占宽度 */
.aw-footBadge { position: absolute; right: 0; bottom: 0; min-width: 13px; height: 13px; padding: 0 3px; box-sizing: border-box; border-radius: 7px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-size: 9px; line-height: 13px; text-align: center; }
.aw-input { flex: 1 1 auto; min-width: 0; height: 22px; box-sizing: border-box; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.aw-backdrop { position: fixed; inset: 0; z-index: 60; }
/* 菜单浮层：对齐官方 .panel 的配方（半透明底 + 背景模糊 + 官方阴影），不是纯色卡片 */
.aw-menu { position: fixed; z-index: 61; min-width: 148px; padding: 4px; border: .5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-lg, 10px); background: var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter); -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter); box-shadow: var(--dsw-elevation-prominent); display: flex; flex-direction: column; }
.aw-menuItem { display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 8px; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; cursor: pointer; text-align: left; }
.aw-menuItem:hover { background: var(--dsw-alias-interactive-bg-hover); }
.aw-menuItem:disabled { opacity: 0.45; cursor: default; }
.aw-menuItem[data-danger="true"] { color: var(--dsw-alias-state-error-primary); }
.aw-error { margin: 0 8px 4px; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
/* 轻量提示：官方 toast 的等价物（点已归档会话时说明原因）。信息性，不用错误色。 */
.aw-notice { margin: 0 8px 6px; padding: 6px 8px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 17px; }
/* 与官方「插件」面板行同一外观：min-height 36px、同圆角、同内边距、同字号。 */
.aw-pickerStatus { margin-top: 8px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.aw-pickerError { margin-top: 8px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary); }
/* 搜索展开态：整行就是一个输入胶囊（aw-footRow 已带胶囊底色与内边距）。 */
/* 官方原生搜索结果行外观（Rows_module_css 1:1 复刻） */
.aw-searchResultRow { box-sizing: border-box; border-radius: var(--dsw-radius-lg); cursor: pointer; text-align: left; width: 100%; min-height: 48px; color: var(--dsw-alias-label-primary); background: transparent; border: none; flex-direction: column; align-items: stretch; padding: 4px 8px; display: flex; }
.aw-searchResultRow:hover, .aw-searchResultRow[data-selected="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.aw-searchResultHeading { align-items: center; min-width: 0; display: flex; }
.aw-searchResultTitle { text-overflow: ellipsis; white-space: nowrap; flex: 0 auto; min-width: 0; margin-left: 4px; font-size: 14px; line-height: 20px; overflow: hidden; }
.aw-searchResultMeta { align-items: center; gap: 6px; min-width: 0; margin-left: 20px; display: flex; }
.aw-searchResultWorkspace, .aw-searchResultSnippet { text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 17px; overflow: hidden; }
.aw-searchResultWorkspace { max-width: 40%; color: var(--dsw-alias-label-tertiary); flex: none; }
.aw-searchResultWorkspace:only-child { max-width: 100%; }
.aw-searchResultSnippet { min-width: 0; color: var(--dsw-alias-label-secondary); flex: 1; }
/* 已归档的搜索结果：官方把标题/工作区/摘要一起降为 caption 色 */
.aw-searchResultRow[data-archived="true"] .aw-searchResultTitle,
.aw-searchResultRow[data-archived="true"] .aw-searchResultWorkspace,
.aw-searchResultRow[data-archived="true"] .aw-searchResultSnippet { color: var(--dsw-alias-label-caption); }
`;
		const CSS_TAG_ID = "dsh-auto-workspace/Sidebar.css";
		if (
			typeof document !== "undefined" &&
			document.querySelector("style[data-plugin-css=" + JSON.stringify(CSS_TAG_ID) + "]") === null
		) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-auto-workspace";
			tag.dataset.pluginCss = CSS_TAG_ID;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		// ── 文案 ────────────────────────────────────────────────────────────────
		const NS = "autoWorkspace";
		const zh = {
			"section.tasks": "快速会话",
			"section.spaces": "工作区",
			"section.recent": "近期",
			"section.pinned": "置顶",
			"empty.recent": "近期还没有对话",
			"section.ungrouped": "未分组",
			"row.newSession": "新会话",
			"row.untitled": "未命名",
			"action.more": "查看更多 ({n})",
			"action.less": "收起",
			"action.newSession": "新建快速会话",
			"action.newInWorkspace": "在此工作区新建会话",
			"action.addWorkspace": "添加工作区",
			"action.search": "搜索",
			"action.search.aria": "搜索会话",
			"action.search.clear": "清除搜索",
			"search.empty": "没有匹配「{query}」的会话",
			"action.openWorkspaceFolder": "打开工作区",
			"action.rename": "重命名",
			"action.archive": "归档会话",
			"action.unarchive": "取消归档",
			"action.pin": "置顶会话",
			"action.unpin": "取消置顶",
			"row.pinned": "已置顶",
			"action.fork": "分叉会话",
			"action.sessionMenu": "会话操作",
			"menu.sessionId": "复制 Session ID",
			"action.workspaceMenu": "工作区操作",
			"action.cancel": "取消",
			"action.delete": "删除",
			"confirm.deleteWorkspace.desc": "将把「{name}」从工作区列表中移除。文件夹与会话记录会保留，其会话将显示在「未分组」下。",
			"toast.archivedNotOpenable": "已归档对话暂时无法查看，请取消归档后查看",
			"action.deleteWorkspace": "删除工作区",
			"action.showArchived": "显示已归档 ({n})",
			"action.hideArchived": "隐藏已归档",
			"empty.tasks": "还没有快速会话",
			"empty.spaces": "还没有工作区。",
			"error.generic": "操作失败：{message}",
			"error.cannotOpenFolder": "打开工作区文件夹失败",
			"error.noHome": "拿不到 DSH 主目录，无法生成工作区目录。",
			"time.now": "刚刚",
			"time.minutes": "{n}分钟前",
			"time.hours": "{n}小时前",
			"time.days": "{n}天前",
			"status.running": "进行中",
			"status.completed": "已完成",
			"status.unread": "未读",
			"status.failed": "运行出错",
			"menu.markRead": "标为已读",
			"menu.markUnread": "标为未读",
			"menu.archiveAllSessions": "归档所有会话",
			"toast.workspaceSessionsArchived.one": "已归档 {n} 个会话",
			"toast.workspaceSessionsArchived.other": "已归档 {n} 个会话",
			"toast.workspaceSessionsActive.one": "有 {n} 个会话正在执行任务，请先停止后重试",
			"toast.workspaceSessionsActive.other": "有 {n} 个会话正在执行任务，请先停止后重试",
			"toast.workspaceSessionsArchiveFailed": "归档失败，请稍后重试",
			"toast.readingFailed": "未能确认阅读状态，请重试",
			"picker.search": "搜索工作区",
			"picker.noResults": "未找到匹配的工作区",
			"status.idle": "空闲",
			"status.waitingApproval": "等待审批",
			"status.compact.approval": "待审批",
			"status.planReview": "计划待审",
			"status.compact.planReview": "计划待审",
			"status.waitingAnswer": "等待回答",
			"status.compact.answer": "待回答",
			"status.subagentsRunning.one": "{n} 个子智能体运行中",
			"status.subagentsRunning.other": "{n} 个子智能体运行中",
		};
		const en = {
			"section.tasks": "Quick sessions",
			"section.spaces": "Workspaces",
			"section.recent": "Recent",
			"section.pinned": "Pinned",
			"empty.recent": "No recent conversations",
			"section.ungrouped": "Ungrouped",
			"row.newSession": "New session",
			"row.untitled": "Untitled",
			"action.more": "Show more ({n})",
			"action.less": "Show less",
			"action.newSession": "New quick session",
			"action.newInWorkspace": "New session in this workspace",
			"action.addWorkspace": "Add workspace",
			"action.search": "Search",
			"action.search.aria": "Search sessions",
			"action.search.clear": "Clear search",
			"search.empty": "No session matches \"{query}\"",
			"action.openWorkspaceFolder": "Open workspace folder",
			"action.rename": "Rename",
			"action.archive": "Archive session",
			"action.unarchive": "Unarchive",
			"action.pin": "Pin session",
			"action.unpin": "Unpin session",
			"row.pinned": "Pinned",
			"action.fork": "Fork session",
			"action.sessionMenu": "Session actions",
			"menu.sessionId": "Copy Session ID",
			"action.workspaceMenu": "Workspace actions",
			"action.cancel": "Cancel",
			"action.delete": "Delete",
			"confirm.deleteWorkspace.desc": "This removes “{name}” from the workspace list. The folder and its session logs stay; its sessions appear under “Ungrouped”.",
			"toast.archivedNotOpenable": "Archived conversations can’t be opened yet — unarchive it first.",
			"action.deleteWorkspace": "Delete workspace",
			"action.showArchived": "Show archived ({n})",
			"action.hideArchived": "Hide archived",
			"empty.tasks": "No quick sessions yet",
			"empty.spaces": "No workspaces yet.",
			"error.generic": "Action failed: {message}",
			"error.cannotOpenFolder": "Failed to open workspace folder",
			"error.noHome": "The DSH home directory is unavailable, so the workspace directory cannot be named.",
			"time.now": "now",
			"time.minutes": "{n}min",
			"time.hours": "{n}h",
			"time.days": "{n}d",
			"status.running": "Running",
			"status.completed": "Completed",
			"status.unread": "Unread",
			"status.failed": "Run failed",
			"menu.markRead": "Mark as read",
			"menu.markUnread": "Mark as unread",
			"menu.archiveAllSessions": "Archive all sessions",
			"toast.workspaceSessionsArchived.one": "Archived {n} session",
			"toast.workspaceSessionsArchived.other": "Archived {n} sessions",
			"toast.workspaceSessionsActive.one": "{n} session is still running. Stop it and try again.",
			"toast.workspaceSessionsActive.other": "{n} sessions are still running. Stop them and try again.",
			"toast.workspaceSessionsArchiveFailed": "Archive failed. Try again later.",
			"toast.readingFailed": "Could not confirm reading state. Try again.",
			"picker.search": "Search workspaces",
			"picker.noResults": "No matching workspaces",
			"status.idle": "Idle",
			"status.waitingApproval": "Waiting for approval",
			"status.compact.approval": "Approval",
			"status.planReview": "Plan awaiting review",
			"status.compact.planReview": "Plan review",
			"status.waitingAnswer": "Waiting for answer",
			"status.compact.answer": "Answer",
			"status.subagentsRunning.one": "{n} subagent running",
			"status.subagentsRunning.other": "{n} subagents running",
		};

		/**
		 * 定时器取值：浏览器里是 window.setTimeout，Node/测试环境里是全局。
		 * 直接用 window.setTimeout 会让测试桩炸掉（踩过），所以统一走这里。
		 */
		const setTimeoutFn =
			typeof window !== "undefined" && typeof window.setTimeout === "function"
				? window.setTimeout.bind(window)
				: setTimeout;
		const clearTimeoutFn =
			typeof window !== "undefined" && typeof window.clearTimeout === "function"
				? window.clearTimeout.bind(window)
				: clearTimeout;

		// ── 纯函数工具 ──────────────────────────────────────────────────────────
		const pad = (n) => String(n).padStart(2, "0");

		/** 预留文件夹名：YYYY-MM-DD_HH-mm-ss（Windows 文件名不能含冒号）。 */
		function folderStamp(date) {
			return (
				`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
				`_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
			);
		}

		/**
		 * 路径归一化：把混合分隔符统一成该路径**原本使用的**那种，去掉尾部分隔符并转小写。
		 * Windows 输入（反斜杠）的输出与旧实现逐字相同；POSIX 输入则保留 `/`，
		 * 这样插件在 macOS / Linux 版 DSH 上也能正确比较路径。
		 */
		function normalizePath(p) {
			const raw = String(p ?? "");
			const sep = raw.includes("\\") ? "\\" : "/";
			const body = raw.replace(/[\\/]+/g, sep).replace(sep === "\\" ? /\\+$/ : /\/+$/, "");
			return body.toLowerCase();
		}

		/** 拼接路径：分隔符跟着 root 走（root 用反斜杠就拼反斜杠，否则用 `/`）。 */
		function joinPath(root, leaf) {
			const rawRoot = String(root ?? "");
			const sep = rawRoot.includes("\\") && !rawRoot.includes("/") ? "\\" : rawRoot.includes("/") ? "/" : "\\";
			const trimmed = rawRoot.replace(/[\\/]+$/, "");
			return `${trimmed}${sep}${leaf}`;
		}

		/**
		 * 该不该收起搜索框：只有点在**整个侧栏之外**才算。
		 *
		 * 抽成纯函数是为了能被单独测到——「点搜索结果」这种交互在假 React 里点不出来，
		 * 而恰恰是这个场景把搜索弄坏过（pointerdown 捕获阶段先于结果行的 click，
		 * 当时按「搜索框以外」判定会先清空 query，结果列表当场卸载，会话再也打不开）。
		 */
		function shouldDismissSearch(event, ...roots) {
			if (!(event && event.target instanceof Node)) return false;
			// 侧栏由**两个槽位**组成：列表区（sidebar.workspaces）和底部动作区
			// （sidebar.footer.action），是两棵独立的 DOM 子树 —— 搜索框在 footer 里。
			// 只认列表区的话，点 footer 的搜索图标会被判成「侧栏以外」→ 收起搜索 →
			// 随后 click 又展开 → **动画重播一次**（踩过）。
			// 所以两个根节点都要算「侧栏内部」。
			for (const root of roots) {
				if (root === null || root === undefined) continue;
				if (root.contains(event.target)) return false;
			}
			// 一个根节点都还没挂上（首帧）时不要抢着收起：宁可等下一次点击再判断。
			if (roots.every((root) => root === null || root === undefined)) return false;
			return true;
		}

		function basename(p) {
			const parts = String(p ?? "").split(/[\\/]/).filter(Boolean);
			return parts.length > 0 ? parts[parts.length - 1] : String(p ?? "");
		}

		/** 会话行的排序：更新时间倒序，时间相同用 id 兜底（与官方 orderByRecency 一致）。 */
		function orderByRecency(ids, byId) {
			return ids
				.map((id) => ({ id, rank: byId[id]?.updatedAt ?? 0 }))
				.sort((a, b) => (a.rank !== b.rank ? b.rank - a.rank : a.id < b.id ? -1 : 1))
				.map((m) => m.id);
		}

		/**
		 * 置顶前置（官方 `sectionMembers` 1:1 复刻）：
		 *   空白占位行 → 置顶且未归档的行 → 其余（保持传入顺序）。
		 *
		 * 踩过：菜单里一直有「置顶会话」，但置顶后行不会跳到最前、行上也没有图标，
		 * 看起来像「没做」。官方是靠这一步把置顶行提到该分区最前面，
		 * 并在行上画一个 IconPinFillRegular 的标记。
		 */
		function pinnedFirst(ids, byId, pinned, archived) {
			const placeholders = [];
			const leading = [];
			const rest = [];
			for (const id of ids) {
				const row = byId?.[id];
				if (row?.blank === true) placeholders.push(id);
				else if (!archived.has(id) && pinned.has(id)) leading.push(id);
				else rest.push(id);
			}
			return [...placeholders, ...leading, ...rest];
		}

		function dateLabel(at) {
			const d = new Date(at);
			const sameYear = d.getFullYear() === new Date().getFullYear();
			return d.toLocaleDateString(undefined, {
				...(sameYear ? {} : { year: "numeric" }),
				month: "short",
				day: "numeric",
			});
		}

		function timeLabel(t, at, now) {
			if (!Number.isFinite(at) || at <= 0) return "";
			const bucket = relativeTime(at, now);
			switch (bucket.unit) {
				case "now":
					return t("time.now");
				case "minutes":
					return t("time.minutes", { n: bucket.n });
				case "hours":
					return t("time.hours", { n: bucket.n });
				case "days":
					return t("time.days", { n: bucket.n });
				default:
					return dateLabel(at);
			}
		}

		const MIN_TITLE_REVEAL_PX = 8;
		const TITLE_MARQUEE_PX_PER_MS = 0.03;

		function placeTitle(title, left, range) {
			if (typeof title.scrollTo === "function") {
				title.scrollTo({ left, behavior: "instant" });
			} else {
				title.scrollLeft = left;
			}
			if (left > 0) title.dataset.scrolled = "";
			else delete title.dataset.scrolled;
			if (left < range) title.dataset.clipped = "";
			else delete title.dataset.clipped;
		}

		function restTitle(title) {
			if (typeof title.scrollTo === "function") {
				title.scrollTo({ left: 0, behavior: "instant" });
			} else {
				title.scrollLeft = 0;
			}
			delete title.dataset.scrolled;
			delete title.dataset.clipped;
		}

		/**
		 * 官方同款标题跑马灯滚动：当鼠标悬停长标题会话时平滑横向滚动露出完整标题，离开时一拍复位。
		 */
		function useTitleMarquee(titleRef) {
			const frame = React.useRef(0);
			React.useEffect(() => () => cancelAnimationFrame(frame.current), []);
			return React.useMemo(
				() => ({
					enter: () => {
						if (!titleRef?.current) return;
						const element = titleRef.current;
						const range = element.scrollWidth - element.clientWidth;
						if (range <= MIN_TITLE_REVEAL_PX) return;
						if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
							placeTitle(element, range, range);
							return;
						}
						cancelAnimationFrame(frame.current);
						let previous;
						let position = 0;
						const step = (now) => {
							position += previous === undefined ? 0 : (now - previous) * TITLE_MARQUEE_PX_PER_MS;
							previous = now;
							placeTitle(element, Math.min(position, range), range);
							if (position < range) frame.current = requestAnimationFrame(step);
						};
						frame.current = requestAnimationFrame(step);
					},
					leave: () => {
						cancelAnimationFrame(frame.current);
						if (!titleRef?.current) return;
						restTitle(titleRef.current);
					},
				}),
				[titleRef],
			);
		}

		/** 每 30 秒重算一次相对时间。 */
		function useClock() {
			const [now, setNow] = React.useState(() => Date.now());
			React.useEffect(() => {
				const handle = window.setInterval(() => setNow(Date.now()), 30000);
				return () => window.clearInterval(handle);
			}, []);
			return now;
		}

		/** 展开状态：默认展开，用户折叠过就记住。 */
		function useExpansion() {
			const [collapsed, setCollapsed] = React.useState(() => ({}));
			const isExpanded = React.useCallback((key) => collapsed[key] !== true, [collapsed]);
			const toggle = React.useCallback((key) => {
				setCollapsed((prev) => ({ ...prev, [key]: prev[key] !== true }));
			}, []);
			return [isExpanded, toggle];
		}

		/** 每个分组各自的「查看更多」展开量：点击一次性全部展开（Infinity），点击收起恢复默认 5 条。 */
		function useGroupLimit() {
			const [limits, setLimits] = React.useState(() => ({}));
			const limitOf = React.useCallback((key, fallback) => limits[key] ?? fallback, [limits]);
			const expand = React.useCallback((key) => {
				setLimits((prev) => ({ ...prev, [key]: Infinity }));
			}, []);
			const reset = React.useCallback((key) => {
				setLimits((prev) => (prev[key] === undefined ? prev : { ...prev, [key]: undefined }));
			}, []);
			return [limitOf, expand, reset];
		}

				/**
			 * 侧栏 footer 的状态（搜索 / 归档开关）。
			 *
			 * 0.2.2 起外壳把侧栏做成**整体滚动区**：留在这块区域里的东西会跟着列表一起滚走，
			 * 所以官方把底部动作搬进了 `sidebar.footer.action` 槽（区域之外的固定区）。
			 * 我们跟着搬，但搜索输入框在 footer、结果显示在列表区，两个槽位是两棵渲染树，
			 * 状态必须放在组件之外 —— 就是这个极简 store。
			 */
		function createFooterStore() {
			let state = { query: "", expanded: false, showArchived: false, results: null, searching: false, archivedCount: 0 };
			const listeners = new Set();
			// footer 的 DOM 根节点：列表区要靠它判断「点击是否落在侧栏内部」
			// （搜索框在 footer 槽里，是另一棵 DOM 子树）。
			const footerRoot = { current: null };
			return {
				get: () => state,
				footerRoot,
				set: (patch) => {
					let changed = false;
					for (const key of Object.keys(patch)) {
						if (state[key] !== patch[key]) {
							changed = true;
							break;
						}
					}
					if (!changed) return;
					state = { ...state, ...patch };
					for (const listener of [...listeners]) {
						try {
							listener();
						} catch (error) {
							console.error("[dsh-auto-workspace] footer subscriber failed:", error);
						}
					}
				},
				subscribe: (listener) => {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
			};
		}

		/** footer store 的兜底空状态（组件被单独渲染、拿不到 store 时用）。 */
		const EMPTY_FOOTER_STATE = Object.freeze({
			query: "",
			expanded: false,
			showArchived: false,
			results: null,
			searching: false,
			archivedCount: 0,
		});

		/** 订阅 footer store。useSyncExternalStore 在 React 18+；拿不到就退回一次性快照。 */
		function useFooterState(store) {
			// store 没传（单独渲染组件做测试时）退回空状态，不能让整棵树崩。
			if (store === undefined || store === null) return EMPTY_FOOTER_STATE;
			if (typeof React.useSyncExternalStore === "function") {
				return React.useSyncExternalStore(store.subscribe, store.get, store.get);
			}
			return store.get();
		}

		/**
			 * 会话搜索：本地标题/目录即时匹配 + 250ms 防抖的全文检索（官方同一套交互）。
			 * sessions 是会话控制器（本地目录来源），searchRemote 是全文检索回调；拿不到时只做本地匹配。
			 * 查询词与结果都放 store，这样 footer 的输入框与列表区的结果能同步。
			 */
		function useSessionSearch(store, sessions, searchRemote, t) {
			const state = useFooterState(store);
			const query = state.query;
			const results = state.results;
			const searching = state.searching;
			const setQuery = React.useCallback((next) => store.set({ query: next }), [store]);

			const normalized = query.trim();
			React.useEffect(() => {
				if (normalized === "") {
					store.set({ results: null, searching: false });
					return undefined;
				}
				// 本地匹配立即出结果（官方：元数据匹配先显示）
				const snapshot = sessions.list.getSnapshot();
				const lower = normalized.toLowerCase();
				const local = snapshot.ids
					.map((id) => snapshot.byId[id])
					.filter(
						(row) =>
							row !== undefined &&
							row.origin !== "subagent" &&
							((row.displayTitle ?? "").toLowerCase().includes(lower) ||
								(row.cwd ?? "").toLowerCase().includes(lower)),
					)
					.slice(0, 20)
					.map((row) => ({ sessionId: row.id, snippet: "" }));
				store.set({ results: local });

				// 全文检索走防抖；失败时保留元数据结果，不额外报警（官方同样处理）
				const controller = new AbortController();
				store.set({ searching: true });
				const handle = setTimeoutFn(() => {
					if (typeof searchRemote !== "function") {
						store.set({ searching: false });
						return;
					}
					Promise.resolve(searchRemote(normalized, controller.signal))
						.then((result) => {
							if (controller.signal.aborted) return;
							store.set({ searching: false });
							if (result === undefined || result === null || result.ok !== true) return;
							const merged = [...result.value.items];
							for (const hit of local) {
								if (!merged.some((item) => item.sessionId === hit.sessionId)) merged.push(hit);
							}
							store.set({ results: merged.slice(0, 20) });
						})
						.catch(() => {
							if (!controller.signal.aborted) store.set({ searching: false });
						});
				}, 250);
				return () => {
					controller.abort();
					clearTimeoutFn(handle);
				};
			}, [normalized, sessions, searchRemote, store]);

			return { query, setQuery, results, searching, normalized };
		}

		/** 官方同款单条会话行组件：独立封装以正确挂载 titleRef 与跑马灯滚动生命周期 */
		function SessionItemRow({
			id,
			indent,
			slot,
			row,
			isSelected,
			isPinned,
			isArchived: isArchivedProp,
			menu,
			draft,
			now,
			t,
			actions,
			renderLeadingCell,
			sessionStatusOf,
			setDraft,
			setMenu,
			run,
			notifyArchived,
		}) {
			const titleRef = React.useRef(null);
			const marquee = useTitleMarquee(titleRef);
			/**
			 * `slot` 是**这一处渲染**的标识（"recent" / "tasks" / workspaceId / "__ungrouped__"）。
			 *
			 * 必须带上它：同一条会话会同时出现在「近期」和「快速会话/工作区」里（近期是
			 * 最近 5 条 ∪ 全部进行中的并集）。若只按 id 判定，两处会**同时**挂载内联输入框，
			 * 后挂载的那个 autoFocus 抢走焦点 → 前一个立刻 blur → `setDraft(null)`
			 * → 编辑框瞬间消失，表现成「点重命名没反应」（踩过）。
			 */
			const isDraft = draft?.kind === "session" && draft.id === id && draft.slot === slot;
			// 归档状态由上层用官方 `archivedSessionIds` 算好后传进来。
			const isArchived = isArchivedProp === true;
			const title =
				row.blank === true
					? t("row.newSession")
					: row.displayTitle || row.title || t("row.untitled");
			const { trailing } = sessionStatusOf(id);

			return h(
				"div",
				{
					key: id,
					className: "aw-row",
					role: "button",
					tabIndex: 0,
					"data-selected": String(isSelected),
					"data-indent": String(indent === true),
					"data-archived": String(isArchived),
					"data-menu": String(menu?.kind === "session" && menu.id === id && menu.slot === slot),
					// 官方对已归档的行也给同样的提示，并拒绝直接打开。
					title: isArchived ? t("toast.archivedNotOpenable") : (row.cwd ?? title),
					// 官方 0.2.1 用 aria-description 把「为什么点不开」告诉读屏用户。
					"aria-description": isArchived ? t("toast.archivedNotOpenable") : undefined,
					onClick: () => {
						if (isDraft) return;
						// 官方 guardedOpen：归档的会话不导航，但**必须给反馈**，
						// 否则点了什么都没发生，看着就像坏了（踩过）。
						if (isArchived) {
							notifyArchived();
							return;
						}
						actions.openSession(id);
					},
					onPointerEnter: marquee.enter,
					onPointerLeave: marquee.leave,
					onKeyDown: (event) => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							if (isArchived) {
								notifyArchived();
								return;
							}
							actions.openSession(id);
						}
					},
				},
				renderLeadingCell(id, row, indent),
				isDraft
					? h("input", {
							className: "aw-input",
							value: draft.value,
							autoFocus: true,
							onChange: (event) => setDraft({ ...draft, value: event.target.value }),
							onClick: (event) => event.stopPropagation(),
							onDoubleClick: (event) => event.stopPropagation(),
							onKeyDown: (event) => {
								/**
								 * ⚠️ 必须 stopPropagation：否则按键会冒泡到行的 onKeyDown，
								 * 那里把空格当成「打开会话」并 preventDefault —— 重命名时打不出空格，
								 * 回车还会同时提交重命名并打开会话（踩过）。
								 * 只拦冒泡，不 preventDefault（空格要正常输入）。
								 */
								event.stopPropagation();
								if (event.key === "Enter") {
									event.preventDefault();
									const next = draft.value.trim();
									setDraft(null);
									if (next !== "") run(actions.renameSession(id, next));
								} else if (event.key === "Escape") {
									event.preventDefault();
									setDraft(null);
								}
							},
							onBlur: () => setDraft(null),
						})
					: h(
							"span",
							{
								ref: titleRef,
								className: "aw-title",
								// 官方 0.2.1-rc.5：标题上 **双击** 进入重命名（空白会话不给）。
								onDoubleClick:
									row.blank === true
										? undefined
										: (event) => {
												event.stopPropagation();
												setDraft({
													kind: "session",
													id,
													slot,
													value: row.title ?? row.displayTitle ?? "",
												});
											},
							},
							title,
						),
				// 官方 PinnedIndicator：行内非交互的置顶标记（图标 + 屏读文案 + 悬浮提示）。
				// 已归档的行不画（置顶与归档互斥），空白占位行也不画。
				isPinned === true && isArchived !== true && row.blank !== true
					? h(
							"span",
							{
								className: "aw-pinIndicator",
								role: "img",
								"aria-label": t("row.pinned"),
								title: t("row.pinned"),
							},
							h(primitives.IconPinFillRegular, { size: 14 }),
						)
					: null,
				row.blank === true && row.cwd
					// 完整显示所属文件夹名：之前 slice(-8) 是为时间戳目录名设计的，
					// 普通工作区名（如「新建文件夹 (3)」）会被切掉第一个字（踩过）。
					// 过长时由 .aw-tag 所在行的 flex 布局自然收缩。
					? h("span", { className: "aw-tag", title: basename(row.cwd) }, basename(row.cwd))
					: null,
				h(
					"span",
					{ className: "aw-actions" },
					h(
						"button",
						{
							type: "button",
							className: "aw-iconButton",
							"aria-label": t("action.sessionMenu"),
							onClick: (event) => {
								event.stopPropagation();
								const rect = event.currentTarget.getBoundingClientRect();
								setMenu({ kind: "session", id, slot, x: rect.right, y: rect.bottom + 4 });
							},
						},
						h(primitives.IconEllipsisOutlineRegular, { size: 16 }),
					),
				),
				// 官方做法：有等待交互时，行尾的相对时间换成紧凑标签（审批/评审/回答）。
				h(
					"span",
					{ className: trailing === undefined ? "aw-time" : "aw-time aw-timePending" },
					trailing ?? timeLabel(t, row.updatedAt, now),
				),
			);
		}

		// ── 侧栏组件 ────────────────────────────────────────────────────────────
		function AutoWorkspaceSidebar(props) {
			const wide = props.wide === true;
			const expandSidebar = props.expandSidebar;
			const t = props.t;
			const useWorkspaces = props.useWorkspaces;
			const useSessions = props.useSessions;
			const useSessionStatus = props.useSessionStatus;
			const actions = props.actions;
			const useAutoWorkspaceError = props.useAutoWorkspaceError;

			const workspaceSnapshot = useWorkspaces((state) => state);
			const list = useSessions((state) => state);
			const statuses = useSessionStatus((state) => state);
			// 外壳按钮触发的失败也要显示出来，否则「新建会话没反应」就完全无声。
			const reportedError =
				typeof useAutoWorkspaceError === "function" ? useAutoWorkspaceError((value) => value) : null;

			const now = useClock();
			const [isExpanded, toggleExpanded] = useExpansion();
			const [limitOf, expandLimit, resetLimit] = useGroupLimit();
			// `props.initialShowArchived` 只用于测试/内嵌时直接以「已展开归档」渲染；
			// 正常使用永远是 false，点「显示已归档」才展开（开关在 footer 槽，状态在 store）。
			const footerState = useFooterState(props.footerStore);
			const showArchived = props.initialShowArchived === true || footerState.showArchived === true;
			/**
			 * 侧栏内的轻量提示（官方那种 toast 的等价物）。
			 *
			 * 官方点已归档会话会走 `guardedOpen` → `notifyArchivedNotOpenable()` 弹 toast；
			 * 我们阴影了整个侧栏，拿不到那个注入回调，所以自己实现一个：
			 * 优先用官方给的回调（如果这个槽位确实传了），否则在列表顶部显示一条自动消失的提示。
			 */
			const [notice, setNotice] = React.useState(null);
			const noticeTimer = React.useRef(null);
			const showNotice = React.useCallback((text) => {
				setNotice(text);
				if (noticeTimer.current !== null) clearTimeoutFn(noticeTimer.current);
				noticeTimer.current = setTimeoutFn(() => {
					noticeTimer.current = null;
					setNotice(null);
				}, 2600);
			}, []);
			React.useEffect(
				() => () => {
					if (noticeTimer.current !== null) clearTimeoutFn(noticeTimer.current);
					noticeTimer.current = null;
				},
				[],
			);
			const notifyArchived = React.useCallback(() => {
				const official = props.notifyArchivedNotOpenable;
				if (typeof official === "function") {
					try {
						official();
						return;
					} catch (error) {
						console.warn("[dsh-auto-workspace] official notify failed:", error);
					}
				}
				showNotice(t("toast.archivedNotOpenable"));
			}, [props.notifyArchivedNotOpenable, showNotice, t]);
			const [menu, setMenu] = React.useState(null);
			/** 待确认的「删除工作区」：官方在删除前有确认对话框，这里照做（避免误删）。 */
			const [deleting, setDeleting] = React.useState(null);
			const [draft, setDraft] = React.useState(null);
			const [error, setError] = React.useState(null);
			// 整个侧栏的根节点：判断「点击是否落在侧栏之外」的边界。
			const sidebarRootRef = React.useRef(null);
			// footer 槽的根节点（搜索框在那棵 DOM 子树里），也要算「侧栏内部」。
			// 用 store 里的那个（跨槽位共享），没有就退化成自己的 ref。
			const localFooterRootRef = React.useRef(null);
			const footerRootRef = props.footerStore?.footerRoot ?? localFooterRootRef;
			// 搜索框的展开态也在 store 里（输入框在 footer 槽，结果在列表区）。
			const searchExpanded = footerState.expanded === true;
			const setSearchExpanded = React.useCallback(
				(next) => {
					props.footerStore?.set({ expanded: next === true });
				},
				[props.footerStore],
			);

			// 官方同一套搜索：本地即时匹配 + 250ms 防抖全文检索。
			const search = useSessionSearch(props.footerStore, props.sessionsService, props.searchSessions, t);

			const archived = React.useMemo(
				() => new Set(workspaceSnapshot?.archivedSessionIds ?? []),
				[workspaceSnapshot],
			);

			/** 置顶集合：来自官方的 registry-global pinnedSessionIds（宿主持久化）。 */
			// 归档条数同步给 footer（开关按钮在另一个槽位里，读不到这里的快照）
			React.useEffect(() => {
				props.footerStore?.set({ archivedCount: (workspaceSnapshot?.archivedSessionIds ?? []).length });
			}, [workspaceSnapshot, props.footerStore]);

			const pinned = React.useMemo(
				() => new Set(workspaceSnapshot?.pinnedSessionIds ?? []),
				[workspaceSnapshot],
			);

			const mainSessionId = React.useMemo(() => {
				for (const id of list?.ids ?? []) {
					if ((list.byId[id]?.retainedBy?.mainView ?? 0) > 0) return id;
				}
				return undefined;
			}, [list]);

			// 用户从刚建的空白「新会话」切到别的会话、且输入框没有草稿 → 删掉它刚建的工作区和空白会话，
			// 下次按「新会话」再按点击时的时间新建一个。
			const prevMainSessionIdRef = React.useRef(mainSessionId);
			React.useEffect(() => {
				const previous = prevMainSessionIdRef.current;
				prevMainSessionIdRef.current = mainSessionId;
				const candidate = freshTaskTracker.current;
				if (candidate === null) return;
				if (previous !== candidate.sessionId || mainSessionId === candidate.sessionId) return;
				freshTaskTracker.current = null;
				const row = list?.byId?.[candidate.sessionId];
				if (row === undefined || row.blank !== true) return;
				if (hasComposerDraft(candidate.sessionId)) return;
				try {
					pendingTaskDeletion.add(candidate.sessionId);
					if (candidate.workspaceId !== undefined && typeof actions.deleteWorkspace === "function") {
						void Promise.resolve(actions.deleteWorkspace(candidate.workspaceId)).catch(() => {});
					}
					void requestDeleteSession(candidate.sessionId).then((ok) => {
						if (!ok) pendingTaskDeletion.delete(candidate.sessionId);
					});
				} catch {}
			}, [mainSessionId]);

			/** 与官方 sessionVisible 一样的过滤：子 agent、非当前空白会话、已归档。 */
			const isVisible = React.useCallback(
				(id) => {
					const row = list?.byId?.[id];
					if (row === undefined) return false;
					if (row.origin === "subagent") return false;
					if (row.blank === true && id !== mainSessionId) return false;
					if (!showArchived && archived.has(id)) return false;
					return true;
				},
				[list, mainSessionId, archived, showArchived],
			);

			const isTaskPath = actions.isTaskPath;

			/**
			 * 一次算出三段列表，保证**任何会话最多只出现一次**。
			 *
			 * 之前「快速会话」按会话的 cwd 归类、「工作区」按工作区认领归类，两条判据不同源，
			 * 万一某个会话的 cwd 在自动根目录下却挂在普通工作区里，就会同时出现在两处。
			 * 现在：先分「工作区」组并记账，再让「快速会话」只收那些没有被普通工作区认领的，
			 * 最后「未分组」收剩下的。
			 */
			const view = React.useMemo(() => {
				const items = workspaceSnapshot?.items ?? [];
				const byId = list?.byId ?? {};

				const ownerOf = new Map();
				for (const workspace of items) {
					for (const id of workspace.sessionIds ?? []) {
						if (!ownerOf.has(id)) ownerOf.set(id, workspace);
					}
				}

				const groups = [];
				const placed = new Set();
				for (const workspace of items) {
					if (isTaskPath(workspace.path)) continue;
					const ids = pinnedFirst(
						orderByRecency((workspace.sessionIds ?? []).filter((id) => isVisible(id)), byId),
						byId,
						pinned,
						archived,
					);
					for (const id of ids) placed.add(id);
					groups.push({ workspace, ids });
				}

				const taskIds = [];
				for (const id of list?.ids ?? []) {
					if (!isVisible(id) || placed.has(id)) continue;
					if (!isTaskPath(byId[id]?.cwd)) continue;
					const owner = ownerOf.get(id);
					if (owner !== undefined && !isTaskPath(owner.path)) continue;
					taskIds.push(id);
				}
				const orderedTasks = pinnedFirst(orderByRecency(taskIds, byId), byId, pinned, archived);
				for (const id of orderedTasks) placed.add(id);
				if (mainSessionId !== undefined && orderedTasks.includes(mainSessionId)) {
					orderedTasks.splice(orderedTasks.indexOf(mainSessionId), 1);
					orderedTasks.unshift(mainSessionId);
				}

				const ungroupedIds = pinnedFirst(
					orderByRecency(
						(list?.ids ?? []).filter((id) => isVisible(id) && !placed.has(id)),
						byId,
					),
					byId,
					pinned,
					archived,
				);

				return { taskIds: orderedTasks, groups, ungroupedIds };
			}, [workspaceSnapshot, list, isVisible, isTaskPath, mainSessionId, pinned, archived]);

			const taskIds = view.taskIds;
			const spaceGroups = view.groups;
			const ungroupedIds = view.ungroupedIds;



			const run = React.useCallback(
				(promise) => {
					setError(null);
					Promise.resolve(promise).catch((reason) => {
						setError(String(reason?.message ?? reason));
					});
				},
				[],
			);

			// ── 行 ──────────────────────────────────────────────────────────────

			/**
			 * 与官方 ui-workspace 完全一致的状态优先级（sessionStatuses + visiblePendingKind）：
			 *   等待交互（审批/计划评审/提问）→ 警告点
			 *   正在跑（含子 agent 在跑）    → ongoing（官方是一个旋转圈）
			 *   只有子 agent 在跑            → ongoing
			 *   跑完还没看                   → done
			 *   其余                         → idle（官方这时不画点，把 16px 格子让给插件装饰）
			 * 返回 { dots, trailing }；trailing 是官方在有等待交互时拿来替换相对时间的紧凑标签。
			 */
			const visiblePendingKind = (kind) =>
				kind === "approval" || kind === "plan-review" || kind === "question" ? kind : undefined;

			const runningChildCount = (parentId) => {
				const catalog = list?.projectionsBySession?.[parentId]?.values?.subagentCatalog;
				if (catalog === undefined) return 0;
				return catalog.reduce(
					(count, child) =>
						count + ((statuses?.get(child.id)?.running ?? list.byId[child.id]?.running) === true ? 1 : 0),
					0,
				);
			};

			const sessionStatusOf = (id) => {
				const row = list?.byId?.[id];
				if (row === undefined) return { dots: [], trailing: undefined };
				const status = statuses?.get?.(id);
				const pendingKind = visiblePendingKind(status?.pendingInteraction?.kind);
				const subagentCount = runningChildCount(id);
				const subagents =
					subagentCount === 0
						? undefined
						: {
								state: "ongoing",
								label: t(subagentCount === 1 ? "status.subagentsRunning.one" : "status.subagentsRunning.other", {
									n: subagentCount,
								}),
							};
				let pending;
				if (pendingKind === "approval") {
					pending = { state: "warning", label: t("status.waitingApproval"), trailing: t("status.compact.approval") };
				} else if (pendingKind === "plan-review") {
					pending = { state: "warning", label: t("status.planReview"), trailing: t("status.compact.planReview") };
				} else if (pendingKind === "question") {
					pending = { state: "warning", label: t("status.waitingAnswer"), trailing: t("status.compact.answer") };
				}
				if (pending !== undefined) {
					return { dots: subagents === undefined ? [pending] : [pending, subagents], trailing: pending.trailing };
				}
				const running = status?.running ?? row.running === true;
				const runningDot = { state: "ongoing", label: t("status.running") };
				if (running) return { dots: subagents === undefined ? [runningDot] : [runningDot, subagents] };
				if (subagents !== undefined) return { dots: [subagents] };
				if (status?.completionUnread === true) {
					return {
						dots: [
							status.completionFailed === true
								? { state: "error", label: t("status.failed") }
								: { state: "done", label: t("status.unread") },
						],
					};
				}
				return { dots: [] };
			};

			/**
			 * leading 图标（16px 宽的 slot 列）：
			 * - 工作区里的会话（indent=true）：上方有文件夹图标作对照列，所以**任何时候都要保留
			 *   这 16px 占位** —— 空白会话、归档行都算，否则它们的标题会顶到 8px、
			 *   跟同组其它会话（30px）错位（踩过两次）。
			 * - 快速会话（indent=false）：没有文件夹图标，默认不缩进直接顶头；只有出现状态指示时才渲染图标。
			 * - 归档行一律不画状态点（官方也不画）。
			 */
			const renderLeadingCell = (id, row, indent) => {
				// 归档状态只能从 `archivedSessionIds` 派生：DSH 的会话行里**没有** `archived`
				// 字段（官方 sessionNode 也是这么从集合里算的）。曾经写成 `row.archived`，
				// 结果恒为 undefined —— 归档行既不加灰也不拦点击（踩过）。
				const { dots } = archived.has(id) ? { dots: [] } : sessionStatusOf(id);
				if (indent !== true && dots.length === 0) return null;
				return h(
					"span",
					{ className: "aw-lead" },
					dots.map((dot, index) =>
						h(
							React.Fragment,
							{ key: index },
							h(primitives.StateDot, { state: dot.state, size: dot.state === "ongoing" ? 14 : 10 }),
							// 官方做法：状态点旁边跟一段屏读可见、视觉隐藏的文案，
							// 否则读屏用户完全拿不到「运行中 / 已完成」这些信息。
							dot.label === undefined
								? null
								: h("span", { className: "aw-visuallyHidden" }, dot.label),
						),
					),
				);
			};

			/** slot = 这一处渲染的标识（见 SessionItemRow 里 isDraft 的说明），必须逐处不同。 */
			const renderSessionRow = (id, indent, slot) => {
				const row = list?.byId?.[id];
				if (row === undefined) return null;
				return h(SessionItemRow, {
					key: id,
					id,
					indent,
					slot,
					row,
					isSelected: id === mainSessionId,
					isPinned: pinned.has(id),
					// 归档状态以官方 `archivedSessionIds` 为准（会话行本身没有 `archived` 字段）。
					isArchived: archived.has(id),
					menu,
					draft,
					now,
					t,
					actions,
					renderLeadingCell,
					sessionStatusOf,
					setDraft,
					setMenu,
					run,
					notifyArchived,
				});
			};

			// ── 搜索（与顶上「插件」、「自动化任务」按钮同外观同尺寸同间距，常驻输入框） ──

			// ── 底部搜索控件 ──────────────────────────────────────────────────
			const isSearchActive = searchExpanded || search.query !== "";

			/** 收起搜索：清空查询 + 回到未激活的「搜索」按钮。
			 *  输入框现在在 footer 槽里，收起时它自己卸载，不需要（也够不到）blur。 */
			const closeSearch = React.useCallback(() => {
				setSearchExpanded(false);
				search.setQuery("");
			}, [setSearchExpanded, search]);

			/**
			 * 点「侧栏以外」时收起搜索框 —— 但**有搜索词时不收起**（官方语义）：
			 * 官方 outside-click 是 `searchInput.blur(); if (normalizedQuery !== "") return; setSearchExpanded(false)`，
			 * 也就是「已经搜出东西了就让它留着，只是失焦」，空查询才收回按钮态。
			 *
			 * ⚠️ 判据必须是**整个侧栏根节点**，不是搜索框自己：这个监听在 pointerdown 的
			 * 捕获阶段跑，比搜索结果行上的 click **更早**。以前按「搜索框以外」判定，于是
			 * 点一条搜索结果 → 先把查询清空 → 结果列表当场卸载 → 那一次 click 再也打不开会话
			 * （表现就是「搜索功能是坏的」，踩过）。
			 * 侧栏内部的点击一律交给元素自己的 handler：结果行 openHit、会话行 onClick
			 * 都会先打开目标再把搜索收起。
			 */
			React.useEffect(() => {
				if (!isSearchActive) return;
				const onPointerDown = (event) => {
					// 侧栏有两个槽位（列表区 + 底部 footer），两棵 DOM 子树，都要算「内部」。
					if (!shouldDismissSearch(event, sidebarRootRef.current, footerRootRef.current)) return;
					// 官方：有查询词就保持展开（失焦由浏览器自己处理）
					if (search.normalized !== "") return;
					closeSearch();
				};
				document.addEventListener("pointerdown", onPointerDown, true);
				return () => {
					document.removeEventListener("pointerdown", onPointerDown, true);
				};
			}, [isSearchActive, closeSearch, search.normalized]);

			/** 官方原生搜索结果列表（标题 + 所属工作区 + 全文匹配内容摘要）。 */
			const renderSearchResults = () => {
				if (search.normalized === "") return null;
				const items = search.results ?? [];
				if (items.length === 0) {
					return h("div", { className: "aw-empty" }, t("search.empty", { query: search.normalized }));
				}
				const workspaces = workspaceSnapshot?.items ?? [];
				return items.map((item) => {
					const row = list?.byId?.[item.sessionId];
					const label =
						row === undefined
							? item.sessionId
							: row.blank === true
								? t("row.newSession")
								: row.displayTitle || row.title || t("row.untitled");
					const snippet = typeof item.snippet === "string" && item.snippet !== "" ? item.snippet : undefined;
					const ws = workspaces.find((w) => (w.sessionIds ?? []).includes(item.sessionId));
					const wsLabel = ws?.title || (isTaskPath(row?.cwd) ? t("section.tasks") : t("section.ungrouped"));
					// 官方：搜索结果里的已归档行不给打开（导航会 toast 提示），要先去归档。
					const archivedHit = archived.has(item.sessionId);
					const openHit = () => {
						if (archivedHit) {
							notifyArchived();
							return;
						}
						// 先打开会话（这一步会把主视图切过去），再收起搜索；
						// 顺序反过来会先卸载结果行自身，后续逻辑就丢了。
						actions.openSession(item.sessionId);
						closeSearch();
					};

					return h(
						"div",
						{
							key: `sr-${item.sessionId}`,
							className: "aw-searchResultRow",
							role: "button",
							tabIndex: 0,
							"data-selected": String(item.sessionId === mainSessionId),
							"data-archived": String(archivedHit),
							title: archivedHit ? t("toast.archivedNotOpenable") : (row?.cwd ?? label),
							"aria-description": archivedHit ? t("toast.archivedNotOpenable") : undefined,
							onClick: openHit,
							onKeyDown: (event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									openHit();
								}
							},
						},
						h(
							"span",
							{ className: "aw-searchResultHeading" },
							renderLeadingCell(item.sessionId, row ?? {}),
							h("span", { className: "aw-searchResultTitle" }, label),
						),
						h(
							"span",
							{ className: "aw-searchResultMeta" },
							h("span", { className: "aw-searchResultWorkspace" }, wsLabel),
							snippet !== undefined ? h("span", { className: "aw-searchResultSnippet" }, snippet) : null,
						),
					);
				});
			};

			const renderGroupRow = (key, label, count, expanded, onToggle, extra) =>
				h(
					"div",
					{
						key: `g-${key}`,
						className: "aw-row",
						role: "button",
						tabIndex: 0,
						"data-folder": "true",
						onClick: onToggle,
						onKeyDown: (event) => {
							if (event.key === "Enter" || event.key === " ") {
								event.preventDefault();
								onToggle();
							}
						},
					},
					h(
						"span",
						{ className: "aw-icon" },
						expanded
							? h(primitives.IconFolderOpenRegular, { size: 16 })
							: h(primitives.IconFolderCloseRegular, { size: 16 }),
					),
					h("span", { className: "aw-title" }, label),
					h("span", { className: "aw-tag" }, String(count)),
					extra ?? null,
				);

			// ── 分区头 ──────────────────────────────────────────────────────────
			// count 省略时只显示名字（「近期」不显示计数：那一段是拿来切会话的，计数碍眼）。
			const sectionHead = (key, label, count) =>
				h(
					"div",
					{ className: "aw-sectionHead", key: `h-${key}` },
					h("span", null, label),
					count === undefined ? null : h("span", { className: "aw-sectionCount" }, `(${count})`),
				);

			// ── 收起态：只留一个「新建快速会话」图标 ─────────────────────────────
			if (!wide) {
				return h(
					"div",
					{ className: "aw-root", "data-rail": "true" },
					h(
						"div",
						{ className: "aw-rail" },
						h(
							"button",
							{
								type: "button",
								className: "aw-iconButton",
								title: t("action.newSession"),
								onClick: () => {
									if (typeof expandSidebar === "function") expandSidebar();
									run(actions.startTaskSession());
								},
							},
							h(primitives.IconNewChatOutlineRegular, { size: 18 }),
						),
					),
				);
			}

			const GROUP_PREVIEW = 5;
			/**
			 * 「查看更多 (n)」/「收起」——官方叫 sessionOverflowButton。
			 * 一次展开全部（官方行为），收起时回到预览条数。
			 * 快速会话/工作区/未分组/近期四处共用；`preview` 是该分区的预览条数
			 * （「近期」是 10，其余是 5），决定「收起」按钮出现的时机。
			 */
			const renderOverflow = (key, shownAll, rest, limit, indent = true, preview = GROUP_PREVIEW) => {
				const indentAttr = String(indent === true);
				if (!shownAll) return null;
				if (rest > 0) {
					return h(
						"button",
						{
							key: `m-${key}`,
							type: "button",
							className: "aw-more",
							"data-indent": indentAttr,
							onClick: () => expandLimit(key),
						},
						t("action.more", { n: rest }),
					);
				}
				if (limit > preview) {
					return h(
						"button",
						{
							key: `l-${key}`,
							type: "button",
							className: "aw-more",
							"data-indent": indentAttr,
							onClick: () => resetLimit(key),
						},
						t("action.less"),
					);
				}
				return null;
			};

			// ── 近期分区（最上面）───────────────────────────────────────────────
			/**
			 * 「近期」= 两块**并集**，按最近更新倒序：
			 *   1) 最近更新的 10 条对话（候选池）；
			 *   2) 所有「进行中」的对话（待审批/待评审/待回答、运行中、跑完未读）——
			 *      并行跑好几摊时它们未必排在前面，但必须都能点到。
			 * 默认只铺 5 条，剩下的（最多 5 条）收进「查看更多」（一次展开全部，再点收起）。
			 * 分区头不显示计数：它就是个「最近聊过」的入口，数字没意义。
			 * 归档的行不进这里（归档 = 收起来了），即使打开了「显示已归档」。
			 * 置顶的行也不进这里 —— 它们下面有独立的「置顶」分区，避免同一条在相邻两段重复。
			 * `orderByRecency` 返回新数组，不会动 store 里那份 ids。
			 */
			const RECENT_POOL = 10;
			const RECENT_PREVIEW = 5;
			const rankedIds = orderByRecency(
				(list?.ids ?? []).filter((id) => isVisible(id) && !archived.has(id) && !pinned.has(id)),
				list?.byId ?? {},
			);
			/** 进行中的会话（待审批/待评审/待回答、运行中、跑完未读）。 */
			const inProgress = new Set();
			for (const id of rankedIds) {
				if (sessionStatusOf(id).dots.length > 0) inProgress.add(id);
			}
			const recentPool = (() => {
				const head = new Set(rankedIds.slice(0, RECENT_POOL));
				// 进行中的一律纳入，不管它排在第几
				for (const id of rankedIds) {
					if (inProgress.has(id)) head.add(id);
				}
				return rankedIds.filter((id) => head.has(id));
			})();
			const recentKey = "__recent__";
			const recentLimit = limitOf(recentKey, RECENT_PREVIEW);
			// 预览条数只管「空闲」的行；进行中的永远露在外面（否则跑到一半的会话被
			// 「查看更多」藏起来，就失去了「随时能切过去」的意义）。
			const visibleRecentIds = recentPool.filter((id, index) => index < recentLimit || inProgress.has(id));
			const hiddenRecentCount = recentPool.length - visibleRecentIds.length;

			const recentSection = h(
				"section",
				{ className: "aw-section", key: "recent" },
				sectionHead("recent", t("section.recent")),
				recentPool.length === 0
					? h("div", { className: "aw-empty" }, t("empty.recent"))
					: visibleRecentIds.map((id) => renderSessionRow(id, false, "recent")),
				renderOverflow(recentKey, true, hiddenRecentCount, recentLimit, false, RECENT_PREVIEW),
			);

			// ── 置顶分区（紧跟「近期」）─────────────────────────────────────────
			/**
			 * 与「快速会话」「工作区」同级的独立分区：分区头 + 计数 + 会话行。
			 * **没有任何置顶时整段不渲染**（不是显示「无置顶」占位）。
			 */
			const pinnedIds = orderByRecency(
				(list?.ids ?? []).filter((id) => isVisible(id) && !archived.has(id) && pinned.has(id)),
				list?.byId ?? {},
			);
			const pinnedSection =
				pinnedIds.length === 0
					? null
					: h(
							"section",
							{ className: "aw-section", key: "pinned" },
							sectionHead("pinned", t("section.pinned"), pinnedIds.length),
							pinnedIds.map((id) => renderSessionRow(id, false, "pinned")),
						);

			// ── 快速会话分区 ────────────────────────────────────────────────────
			// 与工作区分组共用同一套「查看更多/收起」（原来是一个单独的 showAllTasks 布尔，
			// 行为还不一致：快速会话能收起、分组不能）。这些行不缩进，所以按钮也不缩进。
			const taskKey = "__tasks__";
			const taskLimit = limitOf(taskKey, GROUP_PREVIEW);
			const visibleTaskIds = taskIds.slice(0, taskLimit);
			const hiddenTaskCount = taskIds.length - visibleTaskIds.length;

			const taskSection = h(
				"section",
				{ className: "aw-section", key: "tasks" },
				sectionHead("tasks", t("section.tasks"), taskIds.length),
				taskIds.length === 0
					? h("div", { className: "aw-empty" }, t("empty.tasks"))
					: visibleTaskIds.map((id) => renderSessionRow(id, false, "tasks")),
				renderOverflow(taskKey, true, hiddenTaskCount, taskLimit, false),
			);

			// ── 工作区分区 ──────────────────────────────────────────────────────
			const spaceChildren = [];

			for (const group of spaceGroups) {
				const workspace = group.workspace;
				const key = workspace.workspaceId;
				const expanded = isExpanded(key);
				const limit = limitOf(key, GROUP_PREVIEW);
				const shown = expanded ? group.ids.slice(0, limit) : [];
				const rest = group.ids.length - shown.length;
				const isDraft = draft?.kind === "workspace" && draft.id === key;

				spaceChildren.push(
					renderGroupRow(
						key,
						isDraft
							? h("input", {
									className: "aw-input",
									value: draft.value,
									autoFocus: true,
									onChange: (event) => setDraft({ ...draft, value: event.target.value }),
									onClick: (event) => event.stopPropagation(),
									onDoubleClick: (event) => event.stopPropagation(),
									onKeyDown: (event) => {
										// 同样要拦住冒泡：分组行把空格当「展开/收起」，
										// 不拦的话工作区重命名里也打不出空格。
										event.stopPropagation();
										if (event.key === "Enter") {
											event.preventDefault();
											const next = draft.value.trim();
											setDraft(null);
											if (next !== "") run(actions.renameWorkspace(key, next));
										} else if (event.key === "Escape") {
											event.preventDefault();
											setDraft(null);
										}
									},
									onBlur: () => setDraft(null),
								})
							: workspace.title || basename(workspace.path),
						group.ids.length,
						expanded,
						() => {
							if (expanded) resetLimit(key);
							toggleExpanded(key);
						},
						h(
							"span",
							{ className: "aw-actions" },
							h(
								"button",
								{
									type: "button",
									className: "aw-iconButton",
									title: t("action.newInWorkspace"),
									"aria-label": t("action.newInWorkspace"),
									onClick: (event) => {
										event.stopPropagation();
										run(actions.openWorkspace(key));
									},
								},
								h(primitives.IconPlusOutlineRegular, { size: 16 }),
							),
							h(
								"button",
								{
									type: "button",
									className: "aw-iconButton",
									"aria-label": t("action.workspaceMenu"),
									onClick: (event) => {
										event.stopPropagation();
										const rect = event.currentTarget.getBoundingClientRect();
										setMenu({ kind: "workspace", id: key, x: rect.right, y: rect.bottom + 4 });
									},
								},
								h(primitives.IconEllipsisOutlineRegular, { size: 16 }),
							),
						),
					),
				);

				for (const id of shown) spaceChildren.push(renderSessionRow(id, true, key));

				const groupOverflow = renderOverflow(key, expanded, rest, limit);
				if (groupOverflow !== null) spaceChildren.push(groupOverflow);
			}

			if (ungroupedIds.length > 0) {
				const key = "__ungrouped__";
				const expanded = isExpanded(key);
				const limit = limitOf(key, GROUP_PREVIEW);
				const shown = expanded ? ungroupedIds.slice(0, limit) : [];
				const rest = ungroupedIds.length - shown.length;
				spaceChildren.push(
					renderGroupRow(
						key,
						t("section.ungrouped"),
						ungroupedIds.length,
						expanded,
						() => {
							if (expanded) resetLimit(key);
							toggleExpanded(key);
						},
					),
				);
				for (const id of shown) spaceChildren.push(renderSessionRow(id, true, key));
				const ungroupedOverflow = renderOverflow(key, expanded, rest, limit);
				if (ungroupedOverflow !== null) spaceChildren.push(ungroupedOverflow);
			}

			const spaceSection = h(
				"section",
				{ className: "aw-section", key: "spaces" },
				sectionHead("spaces", t("section.spaces"), spaceGroups.length + (ungroupedIds.length > 0 ? 1 : 0)),
				spaceChildren.length === 0
					? h("div", { className: "aw-empty" }, t("empty.spaces"))
					: spaceChildren,
			);

			// ── 弹出菜单 ────────────────────────────────────────────────────────
			/**
			 * 会话行的「…」菜单，与官方同样的四行与顺序：
			 *   置顶(100) / 重命名(200) / 分叉(300) / 归档(400)
			 * 官方的取舍也照搬：
			 *   - 已归档的行不出现「置顶」（宿主里置顶与归档互斥）；
			 *   - 空白会话不出现「分叉」（没有已结束的轮次可fork）；
			 *   - 已归档的行把「归档」换成「取消归档」。
			 */
			const buildSessionMenuItems = (id, slot) => {
				const row = list?.byId?.[id];
				const isArchived = archived.has(id);
				const isPinned = (workspaceSnapshot?.pinnedSessionIds ?? []).includes(id);
				const unread = statuses?.get?.(id)?.completionUnread === true;
				const item = (key, onClick, icon, label) =>
					h(
						"button",
						{ key, type: "button", className: "aw-menuItem", onClick },
						icon,
						label,
					);
				return [
					isArchived
						? null
						: item(
								"pin",
								() => {
									setMenu(null);
									run(isPinned ? actions.unpinSession(id) : actions.pinSession(id));
								},
								h(isPinned ? primitives.IconPinFillRegular : primitives.IconPinOutlineRegular, {
									size: 16,
								}),
								t(isPinned ? "action.unpin" : "action.pin"),
							),
					row?.cwd
						? item(
								"openFolder",
								() => {
									const path = row.cwd;
									setMenu(null);
									if (path) {
										run(actions.openWorkspaceFolder(path));
									}
								},
								h(primitives.IconFolderOpenOutlineRegular, { size: 16 }),
								t("action.openWorkspaceFolder"),
							)
						: null,
					item(
						"rename",
						() => {
							setMenu(null);
							setDraft({
								kind: "session",
								id,
								slot,
								value: row?.title ?? row?.displayTitle ?? "",
							});
						},
						h(primitives.IconEditOutlineRegular, { size: 16 }),
						t("action.rename"),
					),
					isArchived
						? null
						: item(
								"markRead",
								() => {
									setMenu(null);
									Promise.resolve(actions.markSession(id, !unread)).catch(() => showNotice(t("toast.readingFailed")));
								},
								h(unread ? primitives.IconMailReadOutlineRegular : primitives.IconMailUnreadOutlineRegular, { size: 16 }),
								t(unread ? "menu.markRead" : "menu.markUnread"),
							),
					isArchived || row?.blank === true
						? null
						: item(
								"fork",
								() => {
									setMenu(null);
									run(actions.forkSession(id));
								},
								h(primitives.IconBranchOutlineRegular, { size: 16 }),
								t("action.fork"),
							),
					item(
						"sessionId",
						() => {
							setMenu(null);
							actions.copySessionId(id);
						},
						h(primitives.IconCopyOutlineRegular, { size: 16 }),
						t("menu.sessionId"),
					),
					// 归档放在最后一行：它是破坏性操作，官方也把「收起会话」类动作放末尾，
					// 这样「…」菜单从上到下是 只读/轻操作 → 复制 → 收起来。
					item(
						"archive",
						() => {
							setMenu(null);
							run(isArchived ? actions.unarchiveSession(id) : actions.archiveSession(id));
						},
						h(
							isArchived
								? primitives.IconUnarchiveOutlineRegular
								: primitives.IconArchiveOutlineRegular,
							{ size: 16 },
						),
						t(isArchived ? "action.unarchive" : "action.archive"),
					),
				];
			};

			const menuNode =
				menu === null
					? null
					: h(
							React.Fragment,
							null,
							h("div", { className: "aw-backdrop", onClick: () => setMenu(null) }),
							h(
								"div",
								{
									className: "aw-menu",
									style: {
										left: Math.max(8, menu.x - 148),
										// 贴近窗口底部时向上展开：原来把 top 夹到 innerHeight-120，
										// 7 项的会话菜单(~220px)仍会被窗口底裁掉，最下面的项点不到。
										...(menu.y + (menu.kind === "session" ? 7 : 4) * 30 + 16 > window.innerHeight - 8
											? { bottom: Math.max(8, window.innerHeight - menu.y) }
											: { top: menu.y }),
									},
								},
								menu.kind === "session"
									? buildSessionMenuItems(menu.id, menu.slot)
									: [
											h(
												"button",
												{
													key: "openFolder",
													type: "button",
													className: "aw-menuItem",
													onClick: () => {
														const workspace = (workspaceSnapshot?.items ?? []).find(
															(item) => item.workspaceId === menu.id,
														);
														setMenu(null);
														if (workspace?.path) {
															run(actions.openWorkspaceFolder(workspace.path));
														}
													},
												},
												h(primitives.IconFolderOpenOutlineRegular, { size: 16 }),
												t("action.openWorkspaceFolder"),
											),
											h(
												"button",
												{
													key: "rename",
													type: "button",
													className: "aw-menuItem",
													onClick: () => {
														const workspace = (workspaceSnapshot?.items ?? []).find(
															(item) => item.workspaceId === menu.id,
														);
														setMenu(null);
														setDraft({
															kind: "workspace",
															id: menu.id,
															value: workspace?.title ?? "",
														});
													},
												},
												h(primitives.IconEditOutlineRegular, { size: 16 }),
												t("action.rename"),
											),
											h(
												"button",
												{
													key: "archiveAll",
													type: "button",
													className: "aw-menuItem",
													disabled: ((workspaceSnapshot?.items ?? []).find((item) => item.workspaceId === menu.id)?.sessionIds ?? []).every((sid) => archived.has(sid)),
													onClick: () => {
														const id = menu.id;
														setMenu(null);
														Promise.resolve(actions.archiveAllSessions(id)).then(
															(result) => {
																const count = result?.count ?? 0;
																if (count > 0) showNotice(t(count === 1 ? "toast.workspaceSessionsArchived.one" : "toast.workspaceSessionsArchived.other", { n: count }));
															},
															(reason) => {
																if (reason?.code === "workspace/sessions-active") {
																	const count = reason.count ?? 0;
																	showNotice(t(count === 1 ? "toast.workspaceSessionsActive.one" : "toast.workspaceSessionsActive.other", { n: count }));
																} else {
																	showNotice(t("toast.workspaceSessionsArchiveFailed"));
																}
															},
														);
													},
												},
												h(primitives.IconArchiveOutlineRegular, { size: 16 }),
												t("menu.archiveAllSessions"),
											),
											h(
												"button",
												{
													key: "delete",
													type: "button",
													className: "aw-menuItem",
													"data-danger": "true",
													onClick: () => {
														const id = menu.id;
														const workspace = (workspaceSnapshot?.items ?? []).find(
															(item) => item.workspaceId === id,
														);
														setMenu(null);
														// 官方先确认再删，这里照做。
														setDeleting({
															id,
															name: workspace?.title || basename(workspace?.path ?? ""),
														});
													},
												},
												h(primitives.IconTrashOutlineRegular, { size: 16 }),
												t("action.deleteWorkspace"),
											),
										],
							),
						);

			// 「删除工作区」确认对话框（官方同款：标题 + 说明 + 取消/删除）
			const confirmNode =
				deleting === null
					? null
					: h(primitives.Modal, {
							open: true,
							onClose: () => setDeleting(null),
							closeLabel: t("action.cancel"),
							title: t("action.deleteWorkspace"),
							footer: h(
								React.Fragment,
								null,
								h(
									primitives.Button,
									{ variant: "outline", onClick: () => setDeleting(null) },
									t("action.cancel"),
								),
								h(
									primitives.Button,
									{
										variant: "primary",
										onClick: () => {
											const id = deleting.id;
											setDeleting(null);
											run(actions.deleteWorkspace(id));
										},
									},
									t("action.delete"),
								),
							),
						}, h("div", null, t("confirm.deleteWorkspace.desc", { name: deleting.name })));

			// ── 组装 ────────────────────────────────────────────────────────────
			// 0.2.2：底部动作（搜索 / 添加工作区 / 显示已归档）已迁到外壳的
			// `sidebar.footer.action` 槽 —— 那在滚动区之外，滚动时不会跟着跑掉。
			return h(
				"div",
				{ className: "aw-root", ref: sidebarRootRef },
				h(
					"div",
					{ className: "aw-scroll" },
					// 报错放在最上面：外壳「新建会话」按钮触发的失败这里也要看得见。
					error !== null || reportedError !== null
						? h(
								"div",
								{ className: "aw-error" },
								t("error.generic", { message: error ?? reportedError }),
							)
						: null,
					// 官方 toast 的等价物：点已归档会话时给一句「为什么点不开」，2.6 秒后自动消失。
					notice === null ? null : h("div", { className: "aw-notice", role: "status" }, notice),
					// 展开搜索时整个列表区换成结果列表（官方同一行为）
					renderSearchResults() ??
						[recentSection, pinnedSection, taskSection, spaceSection].filter(
							(section) => section !== null,
						),
				),
				menuNode,
				confirmNode,
			);
		}

		/** 「添加工作区…」菜单项的特殊 id（官方同名约定）。 */
		const ADD_WORKSPACE = "::add-workspace";

				/**
		 * 侧栏底部动作条：搜索 / 添加工作区 / 显示已归档。
		 *
		 * 0.2.2 起挂在 `sidebar.footer.action` 槽（外壳 footArea，滚动区之外），
		 * 而不是塞进 `sidebar.workspaces` 的区域里 —— 后者会跟着列表一起滚走。
		 * 与列表区共享的状态都在 footerStore 里。
		 */
		function AutoWorkspaceFooter(props) {
			const wide = props.wide === true;
			const t = props.t;
			const actions = props.actions;
			const store = props.footerStore;
			const state = useFooterState(store);
			const archivedCount = state.archivedCount ?? 0;
			const inputRef = React.useRef(null);
			// 官方语义：searchExpanded 才是「展开态」；query 有没有词不影响是否展开
			// （有词时点外部只 blur、不收起，见主组件里的 outside 监听）。
			const expanded = state.expanded === true;

			React.useEffect(() => {
				if (expanded) setTimeoutFn(() => inputRef.current?.focus(), 30);
			}, [expanded]);

			const setQuery = (value) => store.set({ query: value });
			/** 官方 Escape / 清除按钮：清空 + 收起（两步一起做）。 */
			const clearAndCollapse = () => store.set({ expanded: false, query: "" });

			// 搜索：官方是**两层**结构 —— 外层 slot 跑 max-width 过渡（动画在这层），
			// 内层 .search 切 width + 图标尺寸。这样图标从 14 变 11 时不会让宽度动画
			// 再跑一遍（之前只有一层，展开后再点图标会又放一次动画，踩过）。
			// 这里不 early-return —— DOM 保持连续，动画才连得上。
			const searchInner = h(
				"div",
				{
					className: "aw-search",
					"data-open": expanded ? "true" : "false",
					onClick: () => {
						if (!expanded) store.set({ expanded: true });
					},
				},
				h(
					"button",
					{
						type: "button",
						className: "aw-searchButton",
						title: t("action.search"),
						"aria-label": t("action.search"),
						"aria-expanded": expanded ? "true" : "false",
						onClick: (event) => {
							event.stopPropagation();
							if (expanded) inputRef.current?.focus();
							else store.set({ expanded: true });
						},
					},
					// 官方：展开时图标从 14 缩到 11（`<IconSearchOutlineRegular size={searchExpanded ? 11 : 14} />`）。
					// 但直接换 SVG 尺寸会**立刻**重排 → 展开瞬间图标「抖一下」。
					// 官方的 max-width 过渡把这个突变摊平了；我们用 width 过渡、slot 未展开只有 28px，
					// 突变无处可藏。所以改成：SVG 尺寸固定 14（不变 → 不重排），
					// 用 CSS transform: scale() 做缩放动画（可过渡，位置也不会跳）。
					h(primitives.IconSearchOutlineRegular, { size: 14 }),
				),
				h("input", {
					ref: inputRef,
					className: "aw-searchInput",
					value: state.query ?? "",
					placeholder: t("action.search"),
					"aria-label": t("action.search.aria"),
					tabIndex: expanded ? 0 : -1,
					onChange: (event) => setQuery(event.target.value),
					onKeyDown: (event) => {
						if (event.key !== "Escape") return;
						event.preventDefault();
						clearAndCollapse();
					},
				}),
				expanded
					? h(
							"button",
							{
								type: "button",
								className: "aw-searchClear",
								"aria-label": t("action.search.clear"),
								onClick: (event) => {
									event.stopPropagation();
									clearAndCollapse();
								},
							},
							h(primitives.IconCloseFillRegular, { size: 14 }),
						)
					: null,
			);
			// 外层槽位：宽度过渡在这层跑（官方 .searchSlot 的 max-width）。
			const searchNode = h(
				"div",
				{ className: "aw-searchSlot", "data-open": expanded ? "true" : "false" },
				searchInner,
			);

			// 收起态（36px 宽）：放不下文字，只留两个图标按钮。
			if (!wide) {
				return h(
					"div",
					{ className: "aw-foot", "data-rail": "true" },
					h(
						"button",
						{
							type: "button",
							className: "aw-iconButton",
							title: t("action.search"),
							"aria-label": t("action.search"),
							onClick: () => store.set({ expanded: true }),
						},
						h(primitives.IconSearchOutlineRegular, { size: 18 }),
					),
					h(
						"button",
						{
							type: "button",
							className: "aw-iconButton",
							title: t("action.addWorkspace"),
							"aria-label": t("action.addWorkspace"),
							onClick: () => actions.addWorkspace(),
						},
						h(primitives.IconProjectAddOutlineRegular, { size: 18 }),
					),
				);
			}

			return h(
				"div",
				{
					className: "aw-foot",
					"data-search": expanded ? "open" : "closed",
					// 登记 footer 的根节点：列表区靠它判断「点击是否落在侧栏内部」
					//（搜索框在这棵子树里，漏了它点图标会被当成外部点击 → 收起 → 动画重播）。
					ref: (node) => {
						if (store?.footerRoot) store.footerRoot.current = node;
					},
				},
				// 未激活态：三个图标按钮（搜索不再带文字），右对齐、一行 32px。
				searchNode,
				h(
					"button",
					{
						type: "button",
						className: "aw-footIcon",
						title: t("action.addWorkspace"),
						"aria-label": t("action.addWorkspace"),
						onClick: () => actions.addWorkspace(),
					},
					h(primitives.IconProjectAddOutlineRegular, { size: 16 }),
				),
				archivedCount > 0
					? h(
							"button",
							{
								type: "button",
								className: "aw-footIcon",
								title:
									state.showArchived === true
										? t("action.hideArchived")
										: t("action.showArchived", { n: archivedCount }),
								"aria-label":
									state.showArchived === true
										? t("action.hideArchived")
										: t("action.showArchived", { n: archivedCount }),
								"aria-pressed": state.showArchived === true ? "true" : "false",
								onClick: () => store.set({ showArchived: state.showArchived !== true }),
							},
							h(
								state.showArchived === true
									? primitives.IconArchiveOffOutlineRegular
									: primitives.IconArchiveOutlineRegular,
								{ size: 16 },
							),
							// 计数作为角标，不额外占宽度
							h("span", { className: "aw-footBadge" }, String(archivedCount)),
						)
					: null,
			);
		}

/**
		 * Hero「选择工作区」下拉：过滤掉插件自动创建的时间戳目录。
		 *
		 * 只使用这个槽**契约里保证存在**的 props（踩过坑，别再引入别的）：
		 *   owner props : open / anchorRef / selectedId / onPick / onClose
		 *   standard    : useWorkspaces
		 *   locale      : t
		 *   inject      : isTaskPath / addAndPick
		 * 不能用 `useDirectoryFlow` / `renderSlot`（那是官方注册自己的 inject 提供的，
		 * 我们的注册没有；调用它会直接抛错，槽位回退到官方组件，
		 * 表现就是「下拉又显示全部工作区」且 Hero 状态错乱）。
		 * 「添加工作区…」改成直接走 uiWorkspace.pickDirectory()：既能用，也不依赖目录流子槽。
		 */
		function FilteredWorkspacePicker({
			open,
			anchorRef,
			selectedId,
			onPick,
			onClose,
			useWorkspaces,
			isTaskPath,
			addAndPick,
			reportError,
			t,
		}) {
			const snapshot = useWorkspaces((state) => state);
			const [query, setQuery] = React.useState("");
			/**
			 * 0.2.2-alpha.2 起 `Menu` 用 CSS 锚点定位：`getAnchorRect` 已被移除，
			 * 改为传 `anchorRef`（指向触发元素）。没拿到 ref 时官方也传一个空 ref
			 * （`absentAnchor`），菜单便只按默认位置渲染。
			 * 用的是同一个 ref，所以「添加工作区…」按钮与菜单的相对位置由 CSS 接管。
			 */
			const absentAnchor = React.useRef(null);
			const manual = (snapshot?.items ?? []).filter((workspace) => !isTaskPath(workspace.path));
			// 官方 0.3.0：工作区超过 1 个时，picker 里出现「搜索工作区」输入；关闭时清空。
			const showSearch = manual.length > 1;
			if ((!open || !showSearch) && query !== "") setQuery("");
			const needle = query.trim().toLowerCase();
			const matching =
				needle === ""
					? manual
					: manual.filter(
							(workspace) =>
								String(workspace.title ?? "").toLowerCase().includes(needle) ||
								String(workspace.path ?? "").toLowerCase().includes(needle),
						);
			const entry = (workspace) => ({
				id: workspace.workspaceId,
				label: workspace.title,
				icon: h(primitives.IconFolderCloseRegular, { size: 16 }),
			});
			const addEntry = {
				id: ADD_WORKSPACE,
				label: t("action.addWorkspace"),
				icon: h(primitives.IconPlusOutlineRegular, { size: 16 }),
			};
			// 与官方一致：有手动工作区时把「添加工作区…」钉在底部，否则它就是唯一一项。
			const pinAdd = manual.length > 0;
			const items = pinAdd ? matching.map(entry) : [addEntry];
			const handleSelect = (id) => {
				if (id === ADD_WORKSPACE) {
					onClose();
					// 失败要让用户看得见：走侧栏那条错误提示，且不留未处理的 Promise 拒绝。
					void Promise.resolve(addAndPick())
						.then((workspaceId) => {
							if (workspaceId !== undefined) onPick(workspaceId);
						})
						.catch((reason) => {
							reportError?.(String(reason?.message ?? reason));
						});
					return;
				}
				onPick(id);
			};
			return h(primitives.Menu, {
				open,
				anchor: null,
				items,
				...(pinAdd ? { footer: [addEntry] } : {}),
				search: showSearch
					? {
							label: t("picker.search"),
							value: query,
							onChange: setQuery,
							emptyMessage: t("picker.noResults"),
							skipAutoFocusOnTouch: true,
						}
					: undefined,
				selectedId,
				onSelect: handleSelect,
				onClose,
				side: "bottom",
				portal: true,
				anchorRef: anchorRef ?? absentAnchor,
			});
		}

		// ── 插件本体 ────────────────────────────────────────────────────────────
		//
		// 只有 slots / locale 是 apply 当场就要用的。sessions / workspaces /
		// uiWorkspace 一律走 ctx.inject 等到就绪 —— 客户端插件的 apply 顺序**没有保证**
		// （ui-workspace 自己的 README 就写着 dsh.client.inject 只是加载/预取提示，
		// 「never apply sequencing」）。如果在这里直接 ctx.get 而服务还没 provide，
		// 拿到 undefined 之后所有动作都会静默失败：点会话打不开、点新会话没反应。
		const inject = ["slots", "locale"];

		/** 组件之外发生的失败也要能被界面看到，所以放一个最小的可订阅源。 */
		function createErrorSource() {
			let value = null;
			const listeners = new Set();
			return {
				getSnapshot: () => value,
				subscribe: (listener) => {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
				set: (next) => {
					if (value === next) return;
					value = next;
					for (const listener of [...listeners]) {
						try {
							listener();
						} catch (error) {
							console.error("[dsh-auto-workspace] error subscriber failed:", error);
						}
					}
				},
			};
		}

		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-auto-workspace: dictionaries");

			/**
			 * 组件之外（外壳按钮触发）也要能报错，所以自己绑一份翻译。
			 * 绑不上就退回一句中性文案。
			 */
			let translate = () => "DSH home unavailable";
			try {
				if (typeof ctx.locale.bind === "function") {
					const bound = ctx.locale.bind(NS);
					if (typeof bound === "function") translate = bound;
				}
			} catch {
				// 保持兜底文案
			}

			const errorSource = createErrorSource();
			// 侧栏列表槽与底部 footer 槽共享的状态；两边都在同一个 apply 里注册。
			const footerStore = createFooterStore();

			// 服务就绪之后再装一切。ui-workspace 可能比本插件晚 apply，等它。
			ctx.inject(["sessions", "workspaces", "uiWorkspace", "uiSession:sessionStatus"], (scoped) => {
				const sessions = scoped.get("sessions");
				const workspaces = scoped.get("workspaces");
				const uiWorkspace = scoped.get("uiWorkspace");
				const sessionStatus = scoped.get("uiSession:sessionStatus");
				if (sessions === undefined || workspaces === undefined || uiWorkspace === undefined || sessionStatus === undefined) {
					errorSource.set("dsh-auto-workspace: 会话/工作区服务未就绪");
					return;
				}

				/**
				 * `$host.home` 是**用户主目录**（比如 C:\Users\xxx），不是 DSH 数据目录 ——
				 * 这一点踩过坑：宿主按 dsh-home-paths 算的是 `~\.dsh\workspaces`，客户端
				 * 若直接拿 home 拼 workspaces，两边就对不上，宿主会拒绝登记。
				 * 所以这里照 dsh-home-paths 的同一条规则自己补上 `.dsh`：
				 *   $DSH_HOME 不可见于浏览器，按默认 `~\.dsh` 算；宿主那边同时兼容两个位置。
				 *
				 * 读到一次就缓存，连接重置也不丢。读不到时 `isTaskPath` 一律返回 false。
				 */
				let cachedRoot;
				const readHostHome = () => {
					const remote = ctx.get("remote");
					const home = remote?.$host?.home;
					return typeof home === "string" && home !== "" ? home : undefined;
				};
				const taskRoot = () => {
					const home = readHostHome();
					if (home !== undefined) {
						const next = joinPath(joinPath(home, ".dsh"), "workspaces");
						if (cachedRoot !== next) cachedRoot = next;
					}
					return cachedRoot;
				};
				const waitForTaskRoot = async (timeoutMs) => {
					const deadline = Date.now() + timeoutMs;
					for (;;) {
						const root = taskRoot();
						if (root !== undefined) return root;
						if (Date.now() >= deadline) return undefined;
						await new Promise((resolve) => {
							setTimeoutFn(resolve, 50);
						});
					}
				};

				const isTaskPath = (candidate) => {
					const root = taskRoot();
					if (root === undefined) return false;
					const normalized = normalizePath(candidate);
					if (normalized === "") return false;
					return normalized.startsWith(`${normalizePath(root)}\\`);
				};

				/** 下一个可用的时间戳路径：同秒冲突就往后顺延。 */
				const nextTaskPath = (root) => {
					const snapshot = sessions.list.getSnapshot();
					const used = new Set();
					for (const id of snapshot.ids) {
						const cwd = snapshot.byId[id]?.cwd;
						if (typeof cwd === "string") used.add(normalizePath(cwd));
					}
					const base = Date.now();
					for (let offset = 0; offset < 300; offset += 1) {
						const candidate = joinPath(root, folderStamp(new Date(base + offset * 1000)));
						if (!used.has(normalizePath(candidate))) return candidate;
					}
					return joinPath(root, `${folderStamp(new Date(base))}-${Math.random().toString(36).slice(2, 6)}`);
				};

				/**
				 * 等宿主半区把工作区登记好。
				 *
				 * 空白会话的 Hero 只在会话属于一个**已登记**工作区时才给输入
				 * （ui-conversation 的 `inert = sessionId === undefined || (hero && chipTitle === undefined)`）。
				 * 登记是宿主在 `session/created` 里做的、异步的，所以这里等一下，
				 * 免得刚点完「新建会话」有一瞬间输入框是灰的。
				 */
				const waitForWorkspace = async (sessionId, timeoutMs) => {
					const deadline = Date.now() + timeoutMs;
					for (;;) {
						const items = workspaces.list.getSnapshot().items;
						if (items.some((workspace) => (workspace.sessionIds ?? []).includes(sessionId))) return true;
						if (Date.now() >= deadline) return false;
						await new Promise((resolve) => {
							setTimeoutFn(resolve, 80);
						});
					}
				};

				/**
				 * 开一个快速会话：cwd 预留在自动根目录下。
				 * 已经有一个空白的快速会话时直接复用它，避免连点产生一堆空会话
				 * （与官方「New Session 复用当前空会话」的行为一致）。
				 */
				const startTaskSession = async (options) => {
					// 官方「New Session」会先找回可复用的空白会话 —— 它可能还带着没发送的草稿。
					// 有就 openSession 它；再新建一个会把带草稿的旧空白挤到看不见，像是草稿丢了。
					const snapshot = sessions.list.getSnapshot();
					const archived = new Set(workspaces.list.getSnapshot().archivedSessionIds ?? []);
					for (const id of snapshot.ids) {
						const row = snapshot.byId[id];
						if (row === undefined || row.origin === "subagent") continue;
						if (row.blank !== true || archived.has(id)) continue;
						if (!isTaskPath(row.cwd)) continue;
						if (pendingTaskDeletion.has(id)) continue;
						const ws = (workspaces.list.getSnapshot().items ?? []).find((w) => (w.sessionIds ?? []).includes(id));
						freshTaskTracker.current = { sessionId: id, workspaceId: ws?.workspaceId, at: Date.now() };
						uiWorkspace.openSession(id);
						return id;
					}
					const root = await waitForTaskRoot(1500);
					if (root === undefined) throw new Error(translate("error.noHome"));
					const cwd = nextTaskPath(root);
					const sessionId = await sessions.create({
						cwd,
						...(options?.agentPreset ? { agentPreset: options.agentPreset } : {}),
					});
					// 等待 WorkspaceController 收到 follow 流的增量或轮询超时
					await waitForWorkspace(sessionId, 2000);
					const createdWorkspace = (workspaces.list.getSnapshot().items ?? []).find((w) => (w.sessionIds ?? []).includes(sessionId));
					freshTaskTracker.current = { sessionId, workspaceId: createdWorkspace?.workspaceId, at: Date.now() };
					uiWorkspace.openSession(sessionId);
					return sessionId;
				};

				const addWorkspace = async () => {
					const picked = await uiWorkspace.pickDirectory();
					if (typeof picked !== "string" || picked === "") return;
					const workspace = await workspaces.create({ path: picked });
					if (workspace !== undefined) uiWorkspace.startSession(workspace.workspaceId);
				};

				// 外壳的「新会话」按钮 / 品牌名点击 / 快捷键都走 uiWorkspace.startSession()。
				// 不带 workspaceId（= 用户没有明确选工作区）时改成开快速会话；显式传了
				// workspaceId 就完全不动，保证「用户自己选工作区」的路径不受影响。
				//
				// ── 必须打**原型**，不能只给服务对象加自有属性（踩过）────────────────
				// 官方侧栏是这样拿服务并调用的：
				//     const workspaceNavigation = ctx.get("uiWorkspace");   // 自己的引用
				//     workspaceNavigation.startSession(workspaceId);        // 点击时再取属性
				// 如果 ctx.get 返回的是代理/包装对象，给「我拿到的那个对象」加自有属性
				// 不会影响侧栏持有的引用 —— 结果就是拦截静默失效：点「新会话」直接走官方
				// startSession()，而官方在没有当前/最近工作区时会 clearMain()，
				// 表现就是「新会话后仍然要求选择工作区」（踩过）。
				// 打在类的原型上则对任何引用都生效（代理也会转发到原型查找）。
				const patchStartSession = () => {
					const proto = Object.getPrototypeOf(uiWorkspace);
					const holder =
						proto !== null && typeof proto.startSession === "function" ? proto : uiWorkspace;
					const originalStartSession = holder.startSession;
					if (typeof originalStartSession !== "function") {
						errorSource.set("dsh-auto-workspace: uiWorkspace.startSession 不可用");
						return () => {};
					}
					const patched = function startSession(workspaceId, options) {
						if (workspaceId !== undefined) return originalStartSession.call(this, workspaceId, options);
						/**
						 * 官方 0.2.1-rc.3 起，`startSession` 的第二个参数除了 `agentPreset`
						 * 还带草稿语义（`prompt` / `whenDraftExists`，旧的 `clearPreviousDraft`
						 * 已被它取代）。这些是「把这段内容放进新会话草稿」的官方行为，
						 * 我们的快速会话路径做不到（`sessions.create` 不接草稿），
						 * 所以这类调用**原样交回官方**，别吞掉用户的内容。
						 * 只有「普通的点新建会话」（无参数/无草稿语义）才走我们的预留目录。
						 */
						const wantsDraft =
							options !== undefined &&
							options !== null &&
							(options.prompt !== undefined ||
								options.whenDraftExists !== undefined ||
								options.clearPreviousDraft !== undefined);
						if (wantsDraft) {
							try {
								return originalStartSession.call(this, workspaceId, options);
							} catch (error) {
								errorSource.set(String(error?.message ?? error));
								return undefined;
							}
						}
						let attempt;
						try {
							attempt = Promise.resolve(startTaskSession(options));
						} catch (error) {
							attempt = Promise.reject(error);
						}
						return attempt.then(
							(value) => {
								errorSource.set(null);
								return value;
							},
							(reason) => {
								// 失败要让用户看见，并且退回官方行为，至少给一个能用的会话。
								errorSource.set(String(reason?.message ?? reason));
								console.error("[dsh-auto-workspace] 新建快速会话失败，回退官方行为:", reason);
								try {
									return originalStartSession.call(this, workspaceId, options);
								} catch {
									return undefined;
								}
							},
						);
					};
					holder.startSession = patched;
					// 双保险：同时覆盖对象自身（某些包装对象不查原型链时也能命中）。
					if (holder !== uiWorkspace) uiWorkspace.startSession = patched;
					return () => {
						if (holder.startSession === patched) holder.startSession = originalStartSession;
						if (holder !== uiWorkspace && uiWorkspace.startSession === patched) {
							delete uiWorkspace.startSession;
						}
					};
				};
				ctx.effect(patchStartSession, "dsh-auto-workspace: New Session interception");

				// 侧栏：同样是 single 槽。动态注册拿到的 priority 一定比内置的低，
				// 所以直接注册即可稳赢（priority 字段会被运行时覆盖，留着只表达意图）。
				ctx.slots.inject("sidebar.workspaces", () =>
					ctx.slots.register(
						{
							name: "sidebar.workspaces",
							priority: -1,
							locale: NS,
							inject: () => ({
								actions: {
									isTaskPath,
									startTaskSession,
									addWorkspace,
									openSession: (sessionId) => uiWorkspace.openSession(sessionId),
									openWorkspace: (workspaceId) => uiWorkspace.openWorkspace(workspaceId),
									/**
									 * 在系统文件管理器里打开这个路径（会话的 cwd 或工作区目录）。
									 *
									 * ⚠️ 只能用 `ctx.get(...)` 取服务：Cordis 里**没在 inject 里声明**的服务，
									 * 属性访问（`ctx.remote`）会直接抛
									 *   cannot get property "remote" without inject
									 * ctx.get() 才是安全读法（拿不到返回 undefined）。
									 * 同一个道理，`remote.session` 这个命名空间属性也可能抛，所以包了 try。
									 */
									openWorkspaceFolder: async (path) => {
										// DSH 0.2.3-alpha.3 起 session/openWorkspacePath 迁到 desktopFiles/open：
										// 旧方法在 0.3.0 里已经不存在（调用必失败）。
										const desktopFiles = (() => {
											const direct = ctx.get("remote:desktopFiles");
											if (direct !== undefined) return direct;
											const remote = ctx.get("remote");
											if (remote === undefined) return undefined;
											try {
												return remote.desktopFiles;
											} catch {
												return undefined;
											}
										})();
										if (typeof desktopFiles?.open === "function") {
											const result = await desktopFiles.open({ path, action: "reveal" });
											if (result && result.ok === false) {
												throw new Error(result.error?.message ?? translate("error.cannotOpenFolder"));
											}
											return;
										}
										// 旧版（≤ 0.2.2）兜底。
										const sessionRemote = (() => {
											const direct = ctx.get("remote:session");
											if (direct !== undefined) return direct;
											const remote = ctx.get("remote");
											if (remote === undefined) return undefined;
											try {
												return remote.session;
											} catch {
												return undefined;
											}
										})();
										if (typeof sessionRemote?.openWorkspacePath !== "function") {
											throw new Error(translate("error.cannotOpenFolder"));
										}
										const result = await sessionRemote.openWorkspacePath({ path });
										if (result && result.ok === false) {
											throw new Error(result.error?.message ?? translate("error.cannotOpenFolder"));
										}
									},
									renameSession: (sessionId, title) =>
										sessions.using(sessionId, { source: "controllerOperation" }, (reference) =>
											reference.binding.session.rename(title),
										),
									archiveSession: (sessionId) => uiWorkspace.archiveSession(sessionId),
									unarchiveSession: (sessionId) => uiWorkspace.unarchiveSession(sessionId),
									pinSession: (sessionId) => uiWorkspace.pinSession(sessionId),
									unpinSession: (sessionId) => uiWorkspace.unpinSession(sessionId),
									forkSession: (sessionId) => uiWorkspace.forkSession(sessionId),
									markSession: (sessionId, unread) => sessionStatus.mark(sessionId, unread),
									archiveAllSessions: async (workspaceId) => {
										try {
											const archivedIds = await uiWorkspace.archiveAllSessions(workspaceId);
											return { count: Array.isArray(archivedIds) ? archivedIds.length : 0 };
										} catch (reason) {
											const failure = reason?.rpcError;
											if (failure?.code === "workspace/sessions-active") {
												const error = new Error(String(reason?.message ?? reason));
												error.code = "workspace/sessions-active";
												error.count = Array.isArray(failure.details?.sessions) ? failure.details.sessions.length : 0;
												throw error;
											}
											throw reason;
										}
									},
									renameWorkspace: (workspaceId, title) => workspaces.rename(workspaceId, title),
									deleteWorkspace: (workspaceId) => workspaces.delete(workspaceId),
									copySessionId: (sessionId) => {
										try {
											if (typeof primitives.writeClipboard === "function") {
												primitives.writeClipboard(sessionId);
											}
										} catch (e) {
											console.warn("[dsh-auto-workspace] copySessionId failed:", e);
										}
									},
								},
								// 搜索用：会话控制器（本地目录）与全文检索
								sessionsService: sessions,
								searchSessions: (query, signal) => sessions.search(query, signal),
								// footer 槽与本槽共享的状态（搜索词 / 展开态 / 归档开关）
								footerStore,
								hooks: { autoWorkspaceError: errorSource },
							}),
						},
						AutoWorkspaceSidebar,
					),
				);

				// 底部动作条：0.2.2 的外壳把侧栏做成整体滚动区，所以底部按钮必须挂到
				// `sidebar.footer.action`（footArea，滚动区之外），否则会跟着列表滚走。
				ctx.slots.inject("sidebar.footer.action", () =>
					ctx.slots.register(
						{
							name: "sidebar.footer.action",
							id: "dsh-auto-workspace",
							order: 10,
							locale: NS,
							inject: () => ({
								actions: { addWorkspace },
								footerStore,
								hooks: { autoWorkspaceError: errorSource },
							}),
						},
						AutoWorkspaceFooter,
					),
				);

				// Hero「选择工作区」下拉：注册一个过滤掉自动时间戳目录的版本。
				//
				// ── 遮蔽的唯一正确姿势（踩了三次坑，别再改）─────────────────────────
				// SlotCore.register 对 single 槽是**同优先级即抛错**，而不是覆盖：
				//     const priority = options.priority ?? 0;
				//     if (同优先级已有 occupant) throw new Error('already has a registration')
				// 官方 picker 在 priority 0，所以我们必须给一个**不同的、更小的** priority
				// ——「lowest renders」才叫遮蔽。（侧栏一直好用，正是因为它带着 -1。）
				// 上一版把这个 priority 删了 → 撞在 0 → register 抛错 → 注册整个失败：
				// 官方 picker 留下（所以还能看到自动目录），抛错还波及 Hero 渲染
				// （所以「点新会话又强制选工作区」）。
				// 另外**不能**声明 children：directoryFlow 子槽官方已声明，重复声明同样抛错。
				ctx.slots.inject("conversation.hero.workspace", () =>
					ctx.slots.register(
						{
							name: "conversation.hero.workspace",
							// 比官方的 0 更低 → 我们渲染。与侧栏的 -1 互不干扰（不同槽）。
							priority: -2,
							locale: NS,
							inject: () => ({
								isTaskPath,
								reportError: (message) => errorSource.set(message),
								addAndPick: async () => {
									const picked = await uiWorkspace.pickDirectory();
									if (typeof picked !== "string" || picked === "") return undefined;
									const workspace = await workspaces.create({ path: picked });
									return workspace?.workspaceId;
								},
							}),
						},
						FilteredWorkspacePicker,
					),
				);

				/**
				 * 启动后恢复「上次那个新会话」。
				 *
				 * 踩过：在新会话里重启 DSH，进来还是新会话界面，但 composer 变成
				 * 「请先选择工作区」——官方 Hero 的可用性是
				 * `inert = sessionId === undefined || (hero && chipTitle === undefined)`，
				 * 重启后没有任何会话被重新打开（sessionId === undefined）时输入框一律是灰的，
				 * 跟工作区是否登记无关。
				 *
				 * 所以启动稳定后检查一次：没有主会话、且存在空白快速会话时直接打开它，
				 * 用户看到的就是「还是刚才那个新会话」。只跑一次，有主会话时什么都不做。
				 */
				ctx.effect(() => {
					const timer = setTimeoutFn(() => {
						try {
							const snapshot = sessions.list.getSnapshot();
							const hasMain = snapshot.ids.some(
								(id) => (snapshot.byId[id]?.retainedBy?.mainView ?? 0) > 0,
							);
							if (hasMain) return;
							const archivedSet = new Set(workspaces.list.getSnapshot().archivedSessionIds ?? []);
							for (const id of snapshot.ids) {
								const row = snapshot.byId[id];
								if (row === undefined || row.origin === "subagent") continue;
								if (row.blank !== true || archivedSet.has(id)) continue;
								if (!isTaskPath(row.cwd)) continue;
								uiWorkspace.openSession(id);
								return;
							}
						} catch (error) {
							console.warn("[dsh-auto-workspace] 恢复空白会话失败:", error);
						}
					}, 1200);
					return () => clearTimeoutFn(timer);
				}, "dsh-auto-workspace: 启动后恢复空白快速会话");
			}, "dsh-auto-workspace: awaiting services");
		}

		exports.apply = apply;
		exports.inject = inject;
		// 只为测试导出（纯函数，不碰运行时状态）：搜索「点哪里才收起」的判据。
		// 它曾经写错过一次——按「搜索框以外」判定，导致搜索结果永远点不开。
		exports.shouldDismissSearch = shouldDismissSearch;
		exports.hasComposerDraft = hasComposerDraft;
		exports.requestDeleteSession = requestDeleteSession;
		return module.exports;
	},
});
