window.__ModuleLoader__.load({
	id: "dsh-plugin-kanban",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const h = react.createElement;
		const useIsomorphicLayoutEffect = typeof document === "undefined" ? react.useEffect : react.useLayoutEffect;

		/** Sidebar panel id: also the `main` slot key that shows this board. */
		const PANEL_ID = "kanban";
		/** Locale namespace owned by this plugin. */
		const NS = "kanban";
		/** Host route registered by lib/index.js. */
		const BOARD_ENDPOINT = "/dsh-kanban/api/board";
		/** Host route that answers live status for the PRs linked from notes. */
		const PRS_ENDPOINT = "/dsh-kanban/api/prs";
		/** Linked PRs refresh on this cycle while the board is open: every 2 hours. */
		const PR_REFRESH_MS = 2 * 60 * 60 * 1000;
		/** While the host refreshes cached statuses behind the page, check back. */
		const PR_REFRESH_POLL_MS = 5000;
		/** Minute tick that keeps "Xm ago" labels and open-day counts fresh. */
		const PR_TICK_MS = 60 * 1000;
		/** Most distinct PRs one board fetches; extra markers stay unrendered. */
		const MAX_PRS_TOTAL = 60;
		const SAVE_DEBOUNCE_MS = 400;
		const BOARD_VERSION = 2;
		/** Browser-side mirror of the board while the host stores an older version. */
		const MIRROR_KEY = "dsh-kanban.board.v2";

		const MAX_GROUPS = 8;
		/** Upper bound for the automatic per-group column count. */
		const MAX_AUTO_COLUMNS = 4;
		const MAX_GROUP_TITLE = 40;
		/**
		 * Minimum tile width, in px. Automatic columns are never allowed to squeeze
		 * a tile below a comfortable wide-tile width, so adding columns shortens a
		 * group without making its tiles cramped.
		 */
		const MIN_COLUMN_WIDTH = 320;
		/**
		 * Maximum tile width, in px. Wide windows stop widening the tiles instead
		 * of stretching every card into a wall of text; the spare width simply
		 * stays unused on the right of the group row.
		 */
		const MAX_COLUMN_WIDTH = 480;
		/**
		 * Tile width floor when groups stack below the fit breakpoint: each group
		 * becomes a full-width band whose tiles wrap into as many columns of at
		 * least this width as the band allows, instead of stretching a single
		 * tile across the whole window.
		 */
		const STACK_COLUMN_WIDTH = 300;
		const FIT_BREAKPOINT = 1100;
		const GROUP_HEAD_ALLOWANCE = 40;
		const PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
		const GROUP_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

		/** Groups a board starts with; titles are user data and stay editable. */
		const DEFAULT_GROUPS = [
			{ id: "work", title: "Work" },
			{ id: "learn", title: "Learn" },
			{ id: "others", title: "Others" },
		];

		const STATUSES = [
			{ id: "idea", label: "idea" },
			{ id: "active", label: "active" },
			{ id: "paused", label: "paused" },
			{ id: "done", label: "done" },
		];
		const STATUS_BY_ID = new Map(STATUSES.map((status) => [status.id, status]));

		/** Next entry of a cyclic list, wrapping around; unknown ids start at the first entry. */
		function nextInCycle(items, id) {
			const index = items.findIndex((item) => item.id === id);
			return items[(index + 1) % items.length];
		}

		const DICTIONARIES = {
			en: {
				panel: "Kanban",
				title: "Projects",
				newProject: "New project",
				filterLabel: "Filter projects by status",
				all: "All",
				idea: "Idea",
				active: "Active",
				paused: "Paused",
				done: "Done",
				groups: "Groups",
				group: "Group",
				groupColumnsAuto: "Columns auto-fit to keep groups short",
				addGroup: "Add group",
				newGroup: "New group",
				untitledGroup: "Untitled group",
				groupOverflow: "This group needs more room than the window height; the board scrolls.",
				emptyTitle: "No projects yet",
				emptyHint: "Add your first project tile to start the board.",
				emptyFiltered: "No projects match this filter.",
				untitled: "Untitled project",
				noNotes: "No notes yet — click to write markdown.",
				addTask: "Add task",
				addTaskHint: "Append a task to this tile",
				taskInputLabel: "Task text",
				taskEditHint: "Enter adds the next task · Tab / Shift+Tab indent · drag the row to reorder",
				edit: "Edit",
				delete: "Delete",
				confirmDelete: "Click again to delete",
				save: "Save",
				cancel: "Cancel",
				doneEditing: "Done",
				status: "Status",
				cycleStatus: "Click to change status",
				cycleGroup: "Click to change group",
				notes: "Notes",
				write: "Write",
				preview: "Preview",
				clickToEdit: "Click a block to edit it",
				bold: "Bold",
				italic: "Italic",
				code: "Inline code",
				link: "Link",
				list: "Bullet list",
				heading: "Heading",
				codeBlock: "Code block",
				titlePlaceholder: "Project name",
				notesPlaceholder: "Write markdown…",
				saving: "Saving…",
				saved: "All changes saved",
				saveFailed: "Could not save — your edits are still here.",
				loadFailed: "Could not load the board.",
				retry: "Retry",
				recovered: "The board file was corrupt and has been reset.",
				restartHost: "The running Host half is the previous board version. Your grouped board is kept in this window; restart DeepSeek Harness to persist groups.",
				updated: "Updated",
				countOne: "{count} project",
				countMany: "{count} projects",
				editorHint: "Tab / Shift+Tab indent · Alt+↑/↓ reorder · Ctrl+B, I, E, K format · Ctrl+Enter save",
				prs: "Pull requests",
				prRefresh: "Refresh PR status",
				prOpen: "open",
				prDraft: "draft",
				prMerged: "merged",
				prClosed: "closed",
				prLoading: "Loading PR status…",
				prNotFound: "not found or no access",
				prGhMissing: "GitHub CLI (gh) not found — install it to see PR status.",
				prGhAuth: "gh is signed out — run gh auth login.",
				prDisabled: "GitHub integration is turned off.",
				prFailed: "Could not load PR status.",
				prAgoNow: "just now",
				prAgoMin: "{n}m ago",
				prAgoHour: "{n}h ago",
				prUpdatedAt: "Updated {time}",
				prCiPassed: "CI: {count} checks passed",
				prCiFailed: "CI failed:\n{names}",
				prCiFailedGeneric: "CI failed",
				prCiPending: "CI: {count} checks running",
				prCiNone: "No CI checks",
				prCiOpen: "Open the checks on GitHub",
				prAgeToday: "today",
				prAgeOpen: "Open for {days} days · opened {date}",
				prAgeMerged: "Open for {days} days until merged · opened {date}",
				prAgeClosed: "Open for {days} days until closed · opened {date}",
				prUnresolved: "{count} unresolved review threads",
				prUnresolvedNone: "No unresolved review threads",
				prApproved: "Review: approved",
				prChangesRequested: "Review: changes requested",
				prBranchTitle: "Branch {branch} on {repo}",
				prDiffTitle: "{additions} additions, {deletions} deletions",
				prOpenInGithub: "Open on GitHub",
				linkPr: "Link PR",
				linkPrHint: "Insert a PR marker comment: <!-- pr: owner/repo#123 -->",
				prInputPlaceholder: "owner/repo#123 or GitHub PR URL",
				prInvalid: "Enter owner/repo#123 or a GitHub PR URL.",
				prDuplicate: "This PR is already linked.",
			},
			zh: {
				panel: "项目看板",
				title: "项目",
				newProject: "新建项目",
				filterLabel: "按状态筛选项目",
				all: "全部",
				idea: "想法",
				active: "进行中",
				paused: "已暂停",
				done: "已完成",
				groups: "分组",
				group: "分组",
				groupColumnsAuto: "列数自适应，尽量缩短分组",
				addGroup: "添加分组",
				newGroup: "新分组",
				untitledGroup: "未命名分组",
				groupOverflow: "该分组所需高度超过窗口，页面将出现滚动。",
				emptyTitle: "还没有项目",
				emptyHint: "创建第一张项目卡片，开始你的看板。",
				emptyFiltered: "没有符合该筛选条件的项目。",
				untitled: "未命名项目",
				noNotes: "暂无笔记 —— 点击即可写 Markdown。",
				addTask: "添加任务",
				addTaskHint: "在这张卡片末尾追加一条任务",
				taskInputLabel: "任务内容",
				taskEditHint: "Enter 新增下一条 · Tab / Shift+Tab 缩进 · 拖动整行排序",
				edit: "编辑",
				delete: "删除",
				confirmDelete: "再次点击以删除",
				save: "保存",
				cancel: "取消",
				doneEditing: "完成",
				status: "状态",
				cycleStatus: "点击切换状态",
				cycleGroup: "点击切换分组",
				notes: "笔记",
				write: "编辑",
				preview: "预览",
				clickToEdit: "点击内容块开始编辑",
				bold: "加粗",
				italic: "斜体",
				code: "行内代码",
				link: "链接",
				list: "无序列表",
				heading: "标题",
				codeBlock: "代码块",
				titlePlaceholder: "项目名称",
				notesPlaceholder: "输入 Markdown…",
				saving: "保存中…",
				saved: "所有更改已保存",
				saveFailed: "保存失败 —— 你的编辑仍在。",
				loadFailed: "加载看板失败。",
				retry: "重试",
				recovered: "看板文件损坏，已重置为空看板。",
				restartHost: "当前运行的宿主仍是旧版看板结构。分组数据暂时保存在本窗口中；重启 DeepSeek Harness 后即可持久化。",
				updated: "更新于",
				countOne: "{count} 个项目",
				countMany: "{count} 个项目",
				editorHint: "Tab / Shift+Tab 缩进 · Alt+↑/↓ 调序 · Ctrl+B、I、E、K 格式 · Ctrl+Enter 保存",
				prs: "拉取请求",
				prRefresh: "刷新 PR 状态",
				prOpen: "开启",
				prDraft: "草稿",
				prMerged: "已合并",
				prClosed: "已关闭",
				prLoading: "正在加载 PR 状态…",
				prNotFound: "未找到或无权限",
				prGhMissing: "未找到 GitHub CLI（gh）——安装后即可显示 PR 状态。",
				prGhAuth: "gh 未登录——请运行 gh auth login。",
				prDisabled: "GitHub 集成已关闭。",
				prFailed: "无法加载 PR 状态。",
				prAgoNow: "刚刚",
				prAgoMin: "{n} 分钟前",
				prAgoHour: "{n} 小时前",
				prUpdatedAt: "更新于 {time}",
				prCiPassed: "CI：{count} 项检查通过",
				prCiFailed: "CI 失败：\n{names}",
				prCiFailedGeneric: "CI 失败",
				prCiPending: "CI：{count} 项检查运行中",
				prCiNone: "无 CI 检查",
				prCiOpen: "在 GitHub 中查看检查",
				prAgeToday: "今天",
				prAgeOpen: "已开放 {days} 天 · 创建于 {date}",
				prAgeMerged: "开放 {days} 天后合并 · 创建于 {date}",
				prAgeClosed: "开放 {days} 天后关闭 · 创建于 {date}",
				prUnresolved: "{count} 条未解决的评审评论",
				prUnresolvedNone: "没有未解决的评审评论",
				prApproved: "评审：已通过",
				prChangesRequested: "评审：要求修改",
				prBranchTitle: "分支 {branch}（{repo}）",
				prDiffTitle: "新增 {additions} 行，删除 {deletions} 行",
				prOpenInGithub: "在 GitHub 中打开",
				linkPr: "关联 PR",
				linkPrHint: "插入 PR 标记注释：<!-- pr: owner/repo#123 -->",
				prInputPlaceholder: "owner/repo#123 或 GitHub PR 链接",
				prInvalid: "请输入 owner/repo#123 或 GitHub PR 链接。",
				prDuplicate: "这个 PR 已关联。",
			},
		};

		const CSS = `
.dsh-kanban-root {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  box-sizing: border-box;
  padding: 18px 24px 0;
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 14px;
}
.dsh-kanban-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 10px;
}
.dsh-kanban-heading { min-width: 0; }
.dsh-kanban-title {
  margin: 0;
  font-size: 22px;
  line-height: 28px;
  font-weight: 660;
  letter-spacing: -0.022em;
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.dsh-kanban-count {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.dsh-kanban-header-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; flex: none; }
.dsh-kanban-header-actions .dsh-kanban-save { margin-right: 4px; }
.dsh-kanban-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  /* the font's ascent sits the label low, so the bottom padding optically centers it */
  padding: 0 12px 4px;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.14));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-button-elevated-fill, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-kanban-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06)); }
.dsh-kanban-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: -2px; }
.dsh-kanban-btn-primary { border-color: transparent; background: var(--dsw-alias-label-primary, #111827); color: var(--dsw-alias-bg-base, #ffffff); }
.dsh-kanban-btn-primary:hover { background: var(--dsw-alias-label-primary, #111827); opacity: 0.88; }
.dsh-kanban-icon-btn {
  width: 28px; height: 28px; padding: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  border: none; background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  flex: none;
}
.dsh-kanban-icon-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06)); color: var(--dsw-alias-label-primary, #1f2328); }
.dsh-kanban-icon-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: -2px; }
.dsh-kanban-icon-btn.is-danger:hover { color: #dc2626; }
.dsh-kanban-icon-btn.is-armed { color: #dc2626; background: rgba(220, 38, 38, 0.1); }
.dsh-kanban-icon-btn:disabled { opacity: 0.4; cursor: default; }

.dsh-kanban-filters {
  flex: none;
  align-self: flex-start;
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  margin-bottom: 12px;
  padding: 3px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.08));
  border-radius: 10px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.035));
}
.dsh-kanban-chip {
  height: 26px; padding: 0 10px;
  border-radius: 999px; border: 0.5px solid transparent;
  background: transparent; color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit; font-size: 12.5px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 5px;
}
.dsh-kanban-chip:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06)); color: var(--dsw-alias-label-primary, #1f2328); }
.dsh-kanban-chip[aria-pressed="true"] {
  border-color: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.14));
  background: var(--dsw-alias-button-elevated-fill, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dsh-kanban-chip:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: 0; }
/* The status tabs carry their status colour, and the selected one is tinted in
   it, so the filter row reads like the board's own legend. */
.dsh-kanban-chip:has(.dsh-kanban-dot.is-idea) { color: #0969da; }
.dsh-kanban-chip:has(.dsh-kanban-dot.is-active) { color: #1a7f37; }
.dsh-kanban-chip:has(.dsh-kanban-dot.is-paused) { color: #9a6700; }
.dsh-kanban-chip:has(.dsh-kanban-dot.is-done) { color: #8250df; }
.dsh-kanban-chip:has(.dsh-kanban-dot.is-idea)[aria-pressed="true"] { background: rgba(9, 105, 218, 0.1); border-color: rgba(9, 105, 218, 0.3); }
.dsh-kanban-chip:has(.dsh-kanban-dot.is-active)[aria-pressed="true"] { background: rgba(31, 136, 61, 0.12); border-color: rgba(26, 127, 55, 0.3); }
.dsh-kanban-chip:has(.dsh-kanban-dot.is-paused)[aria-pressed="true"] { background: rgba(154, 103, 0, 0.12); border-color: rgba(154, 103, 0, 0.32); }
.dsh-kanban-chip:has(.dsh-kanban-dot.is-done)[aria-pressed="true"] { background: rgba(130, 80, 223, 0.12); border-color: rgba(130, 80, 223, 0.32); }
.dsh-kanban-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; display: inline-block; }

.dsh-kanban-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 2px 24px;
}
.dsh-kanban-groups-row { display: flex; align-items: flex-start; gap: 16px; width: 100%; }
.dsh-kanban-groups-stack { display: flex; flex-direction: column; gap: 24px; width: 100%; }
.dsh-kanban-group { display: flex; flex-direction: column; min-width: 0; }
.dsh-kanban-groups-row > .dsh-kanban-group { min-width: 220px; }
.dsh-kanban-group-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  margin-bottom: 8px;
  padding: 0 2px;
  min-width: 0;
}
.dsh-kanban-group-title {
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0;
  color: var(--dsw-alias-label-primary, #1f2328);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-kanban-group-count {
  font-size: 11.5px;
  font-weight: 550;
  color: var(--dsw-alias-label-tertiary, #8b949e);
  background: transparent;
  border-radius: 0;
  padding: 0;
  height: auto;
  display: inline-flex;
  align-items: center;
  flex: none;
  font-variant-numeric: tabular-nums;
}
.dsh-kanban-group-flag { font-size: 12px; color: var(--dsw-alias-state-warn-primary, #b45309); flex: none; cursor: help; }
.dsh-kanban-group-add {
  margin-left: auto;
  width: 22px; height: 22px;
  border: none; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary, #6b7280);
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; flex: none; opacity: 0;
  transition: opacity 0.12s ease;
}
.dsh-kanban-group:hover .dsh-kanban-group-add, .dsh-kanban-group:focus-within .dsh-kanban-group-add { opacity: 1; }
.dsh-kanban-group-add:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06)); color: var(--dsw-alias-label-primary, #1f2328); }
@media (hover: none) { .dsh-kanban-group-add { opacity: 1; } }

.dsh-kanban-group-content { min-width: 0; column-gap: 16px; }
/* Stacked groups wrap their tiles with an inline grid (see GroupSection);
   the grid gap replaces the column-flow bottom margin. */
.dsh-kanban-group-content.is-stack > .dsh-kanban-card,
.dsh-kanban-group-content.is-stack > .dsh-kanban-editor { margin-bottom: 0; }
.dsh-kanban-card,
.dsh-kanban-editor {
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
  page-break-inside: avoid;
  width: 100%;
  box-sizing: border-box;
  margin: 0 0 14px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.1));
  border-radius: 12px;
  /* The tile's status colour reaches the page as a hint in its shadow, set per
     status below; without a status the extra layer stays invisible. */
  --tile-glow: transparent;
  background: var(--dsw-alias-button-elevated-fill, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.035), 0 12px 24px -22px var(--tile-glow);
  overflow: hidden;
  transition: border-color 0.14s ease, box-shadow 0.14s ease, transform 0.14s ease;
}
.dsh-kanban-card:hover {
  border-color: var(--dsw-alias-border-l4, rgba(15, 23, 42, 0.22));
  box-shadow: 0 2px 5px rgba(15, 23, 42, 0.05), 0 16px 30px -22px var(--tile-glow);
  transform: translateY(-1px);
}
/* Each tile carries a whisper of its status colour: a very light background tint
   under the theme's tile fill, and the same hue in its drop shadow. */
.dsh-kanban-card:has(.dsh-kanban-status.is-idea) {
  --tile-glow: rgba(9, 105, 218, 0.3);
  background-image: linear-gradient(rgba(9, 105, 218, 0.028), rgba(9, 105, 218, 0.028));
}
.dsh-kanban-card:has(.dsh-kanban-status.is-active) {
  --tile-glow: rgba(26, 127, 55, 0.28);
  background-image: linear-gradient(rgba(26, 127, 55, 0.026), rgba(26, 127, 55, 0.026));
}
.dsh-kanban-card:has(.dsh-kanban-status.is-paused) {
  --tile-glow: rgba(212, 167, 44, 0.34);
  background-image: linear-gradient(rgba(212, 167, 44, 0.034), rgba(212, 167, 44, 0.034));
}
.dsh-kanban-card:has(.dsh-kanban-status.is-done) {
  --tile-glow: rgba(130, 80, 223, 0.3);
  background-image: linear-gradient(rgba(130, 80, 223, 0.026), rgba(130, 80, 223, 0.026));
}
@media (prefers-reduced-motion: reduce) {
  .dsh-kanban-card { transition: none; }
  .dsh-kanban-card:hover { transform: none; }
}
.dsh-kanban-card-head { display: flex; align-items: flex-start; gap: 8px; padding: 14px 14px 0; }
.dsh-kanban-status { display: inline-flex; vertical-align: middle; margin-right: 6px; }
.dsh-kanban-status-btn {
  display: inline-flex; align-items: center; gap: 5px;
  height: 22px; padding: 0 8px;
  border-radius: 999px; border: 0.5px solid transparent;
  background: rgba(15, 23, 42, 0.04);
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit; font-size: 11.5px; font-weight: 550;
  cursor: pointer;
}
.dsh-kanban-status-btn:hover { border-color: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.14)); }
.dsh-kanban-status-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: 0; }
.dsh-kanban-card-title { flex: 1; min-width: 0; margin: 0; font-size: 15.5px; line-height: 22px; font-weight: 650; letter-spacing: -0.01em; overflow-wrap: anywhere; }
.dsh-kanban-card-actions { position: relative; flex: none; display: flex; gap: 2px; margin: -3px -5px 0 0; opacity: 0.45; transition: opacity 0.12s ease; }
.dsh-kanban-card:hover .dsh-kanban-card-actions, .dsh-kanban-card:focus-within .dsh-kanban-card-actions { opacity: 1; }
.dsh-kanban-card:has(.dsh-kanban-pr-popover) { position: relative; z-index: 30; overflow: visible; }
.dsh-kanban-pr-popover {
  position: absolute;
  top: 32px;
  right: 0;
  z-index: 31;
  width: 260px;
  max-width: calc(100vw - 40px);
  box-sizing: border-box;
  padding: 8px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.16));
  border-radius: 10px;
  background: var(--dsw-alias-button-elevated-fill, #ffffff);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16);
}
.dsh-kanban-pr-form { display: flex; align-items: center; gap: 6px; }
.dsh-kanban-pr-input { flex: 1; min-width: 0; height: 30px; padding: 0 8px; font-size: 12px; }
.dsh-kanban-pr-form .dsh-kanban-icon-btn { width: 30px; height: 30px; }
.dsh-kanban-pr-error { margin: 6px 2px 0; color: #dc2626; font-size: 11.5px; line-height: 1.4; }
@media (hover: none) { .dsh-kanban-card-actions { opacity: 1; } }

.dsh-kanban-md {
  padding: 8px 14px 12px; font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary, #1f2328);
  /* The checkbox column — box plus the gap to its text — and the step one
     nested level takes. The step is narrower than the column, so a child row
     tucks its checkbox under the parent's text instead of starting a whole
     column further right; see the task-list rules below. */
  --dsh-kanban-task-column: 23px;
  --dsh-kanban-task-step: 15px;
}
.dsh-kanban-md > :first-child { margin-top: 0; }
.dsh-kanban-md > :last-child { margin-bottom: 0; }
.dsh-kanban-md p { margin: 0 0 8px; }
.dsh-kanban-md h1, .dsh-kanban-md h2, .dsh-kanban-md h3, .dsh-kanban-md h4, .dsh-kanban-md h5, .dsh-kanban-md h6 { margin: 14px 0 6px; font-weight: 650; line-height: 1.3; }
.dsh-kanban-md .dsh-kanban-sec-head { display: flex; align-items: center; gap: 6px; margin: 14px 0 6px; }
.dsh-kanban-md .dsh-kanban-sec-head[data-fold-index] { cursor: pointer; border-radius: 4px; user-select: none; }
.dsh-kanban-md .dsh-kanban-sec-head[data-fold-index]:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.04)); }
.dsh-kanban-md .dsh-kanban-sec-head[data-fold-index]:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: 0; }
.dsh-kanban-md .dsh-kanban-sec-head > h1, .dsh-kanban-md .dsh-kanban-sec-head > h2, .dsh-kanban-md .dsh-kanban-sec-head > h3, .dsh-kanban-md .dsh-kanban-sec-head > h4, .dsh-kanban-md .dsh-kanban-sec-head > h5, .dsh-kanban-md .dsh-kanban-sec-head > h6 { margin: 0; flex: 1; min-width: 0; }
.dsh-kanban-md .dsh-kanban-fold-toggle { flex: none; width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-kanban-md .dsh-kanban-fold-toggle svg { transition: transform 0.12s ease; }
.dsh-kanban-md .dsh-kanban-sec-head[data-fold-index]:hover .dsh-kanban-fold-toggle { color: var(--dsw-alias-label-primary, #1f2328); }
.dsh-kanban-task-done { text-decoration: line-through; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-kanban-section, .dsh-kanban-md-body { display: contents; }
.dsh-kanban-md > .dsh-kanban-section:first-child > .dsh-kanban-sec-head { margin-top: 0; }
.dsh-kanban-md h1 { font-size: 17px; }
.dsh-kanban-md h2 { font-size: 15.5px; }
.dsh-kanban-md h3 { font-size: 14.5px; }
.dsh-kanban-md h4, .dsh-kanban-md h5, .dsh-kanban-md h6 { font-size: 13.5px; }
.dsh-kanban-md a { color: var(--dsw-alias-state-business-primary, #2563eb); text-decoration: none; }
.dsh-kanban-md a:hover { text-decoration: underline; }
.dsh-kanban-md code {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 0.92em; padding: 1px 4px; border-radius: 4px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.07));
}
.dsh-kanban-md pre { margin: 8px 0; padding: 10px 12px; border-radius: 8px; overflow-x: auto; background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.07)); }
.dsh-kanban-md pre code { padding: 0; background: transparent; font-size: 12px; }
.dsh-kanban-md ul, .dsh-kanban-md ol { margin: 0 0 8px; padding-left: 20px; }
.dsh-kanban-md ul ul, .dsh-kanban-md ul ol, .dsh-kanban-md ol ul, .dsh-kanban-md ol ol { margin: 2px 0 2px 2px; padding-left: 18px; }
.dsh-kanban-md ul ul { list-style-type: circle; }
.dsh-kanban-md li { margin: 2px 0; }
.dsh-kanban-md li.dsh-kanban-task { list-style: none; }
/* Task lists are the default shape: no bullet marker, the checkbox sits inline
   with its text, and every open-task spelling renders the same way. */
.dsh-kanban-md .dsh-kanban-tasks { padding-left: 2px; }
/* Task rows keep the checkbox on the text line: it hangs in the row's left
   padding, so wrapped text lines up under the text instead of under the box,
   and a sub-list is a block of its own, so it starts on a new line. */
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task {
  padding-left: var(--dsh-kanban-task-column, 23px);
  text-indent: calc(-1 * var(--dsh-kanban-task-column, 23px));
  margin: 2px 0;
}
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task > input[type="checkbox"] {
  width: 15px; height: 15px;
  margin: 3px 8px 0 0;
  text-indent: 0;
  vertical-align: top;
  cursor: pointer;
  accent-color: var(--dsw-alias-state-business-primary, #3b82f6);
}
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task > ul, .dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task > ol {
  margin: 2px 0 0;
  text-indent: 0;
}
/* A sub-list shifts back by the difference between the column and the step:
   each level nests by one step, while every row still hangs its checkbox in a
   full column, so wrapped text keeps lining up under its own text. */
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task > ul.dsh-kanban-tasks,
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task > ol.dsh-kanban-tasks {
  padding-left: 0;
  margin-left: calc(var(--dsh-kanban-task-step, 15px) - var(--dsh-kanban-task-column, 23px));
}
/* Inline task editing: the whole row carries a quiet tint, including its checkbox.
   The field itself stays transparent, and the outer spread adds breathing room
   without changing the row's layout or moving the glyphs. */
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task.is-editing {
  border-radius: 6px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.04));
  box-shadow: 0 0 0 2px var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.04));
}
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task > .dsh-kanban-task-input {
  display: inline-block; vertical-align: top;
  width: 100%; box-sizing: border-box;
  margin: 0 0 0 -2px; padding: 0 2px;
  border: 0; border-radius: 4px;
  background: transparent;
  color: inherit; font: inherit;
  text-indent: 0; resize: none; overflow: hidden;
  outline: none; box-shadow: none;
}
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task.is-dragging { opacity: 0.45; }
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task.is-drop-before {
  box-shadow: inset 0 2px 0 0 var(--dsw-alias-state-business-primary, #3b82f6);
}
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task.is-drop-after {
  box-shadow: inset 0 -2px 0 0 var(--dsw-alias-state-business-primary, #3b82f6);
}
/* Dropping on the middle of a row nests the dragged row inside it. The marker is
   the same thin line as a reorder, only indented by one step: the line starts at
   the child level and runs to the row's edge, so the indicator keeps one shape
   while the drop changes level. */
.dsh-kanban-md .dsh-kanban-tasks > li.dsh-kanban-task.is-drop-inside {
  background-image: linear-gradient(
    var(--dsw-alias-state-business-primary, #3b82f6),
    var(--dsw-alias-state-business-primary, #3b82f6)
  );
  background-repeat: no-repeat;
  background-position: var(--dsh-kanban-task-step, 15px) 100%;
  background-size: calc(100% - var(--dsh-kanban-task-step, 15px)) 2px;
}
/* The add-task row only exists on a tile with nothing on it yet, where it is the
   tile's whole content, so it stays fully visible. */
.dsh-kanban-md-add { margin-top: 2px; }
.dsh-kanban-add-task {
  display: inline-flex; align-items: center; gap: 5px;
  height: 24px; padding: 0 8px;
  border: 1px dashed transparent; border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit; font-size: 12px; cursor: pointer;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}
.dsh-kanban-add-task:hover,
.dsh-kanban-add-task:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05));
  border-color: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.18));
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dsh-kanban-md-block { display: contents; }
.dsh-kanban-md li > input[type="checkbox"] { margin: 0 6px 0 -16px; vertical-align: middle; cursor: pointer; accent-color: var(--dsw-alias-state-business-primary, #3b82f6); }
.dsh-kanban-md blockquote { margin: 8px 0; padding: 2px 0 2px 12px; border-left: 3px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.2)); color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-kanban-md hr { margin: 12px 0; border: none; border-top: 1px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.14)); }
.dsh-kanban-md table { border-collapse: collapse; margin: 8px 0; font-size: 12.5px; display: block; overflow-x: auto; }
.dsh-kanban-md th, .dsh-kanban-md td { border: 1px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.14)); padding: 4px 8px; text-align: left; }
.dsh-kanban-md th { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05)); font-weight: 600; }
.dsh-kanban-md-empty { padding: 2px 14px 10px; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-kanban-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 14px 12px; font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-kanban-card-foot .dsh-kanban-status { height: 20px; padding: 0 7px; margin: 0; font-size: 10.5px; line-height: 20px; gap: 4px; }
.dsh-kanban-card-foot .dsh-kanban-status .dsh-kanban-dot { width: 5px; height: 5px; }
.dsh-kanban-meta { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* The editor keeps the read card's head, rendered body and status footer in
   place. Raw Markdown is an opt-in mode, not a second editing layout. */
.dsh-kanban-editor {
  display: flex; flex-direction: column; gap: 0;
  padding: 0;
  border-color: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.16));
  box-shadow: inset 3px 0 0 var(--dsw-alias-state-business-primary, #3b82f6), 0 4px 18px rgba(15, 23, 42, 0.06);
}
.dsh-kanban-editor-head { flex: none; }
.dsh-kanban-editor .dsh-kanban-title-input,
.dsh-kanban-card .dsh-kanban-title-input { min-height: 22px; padding: 0; border: 0; border-radius: 0; background: transparent; font-size: 15.5px; line-height: 22px; font-weight: 650; }
.dsh-kanban-editor .dsh-kanban-title-input:focus,
.dsh-kanban-card .dsh-kanban-title-input:focus { outline: none; box-shadow: inset 0 -1px 0 var(--dsw-alias-state-business-primary, #3b82f6); }
.dsh-kanban-editor-actions { opacity: 1; }
.dsh-kanban-editor-actions .dsh-kanban-icon-btn { width: 28px; height: 28px; }
.dsh-kanban-editor-actions .is-active, .dsh-kanban-editor-actions .is-save { color: var(--dsw-alias-state-business-primary, #3b82f6); }
.dsh-kanban-editor-source-icon { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11px; font-weight: 650; letter-spacing: -1px; }
.dsh-kanban-editor-body { min-width: 0; }
.dsh-kanban-editor-body .dsh-kanban-textarea { display: block; width: 100%; min-height: 220px; resize: vertical; padding: 8px 14px 12px; border: 0; border-radius: 0; font-size: 13px; line-height: 1.55; }
.dsh-kanban-editor-foot { flex-wrap: wrap; row-gap: 4px; }
.dsh-kanban-editor-meta, .dsh-kanban-editor-side { display: flex; align-items: center; gap: 5px; min-width: 0; }
.dsh-kanban-editor-meta .dsh-kanban-status { margin: 0; }
.dsh-kanban-group-chip { height: 20px; padding: 0 7px; color: var(--dsw-alias-label-primary, #1f2328); font-size: 10.5px; font-weight: 550; }
.dsh-kanban-editor-side { margin-left: auto; }
.dsh-kanban-editor-side .dsh-kanban-link-pr { width: 24px; height: 22px; padding: 0; }
.dsh-kanban-editor-hint { font-size: 10.5px; line-height: 20px; white-space: nowrap; color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-kanban-input, .dsh-kanban-textarea {
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.18));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-base, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 13px;
  padding: 6px 8px;
}
.dsh-kanban-input:focus, .dsh-kanban-textarea:focus { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: -1px; border-color: transparent; }
.dsh-kanban-title-input { width: 100%; font-size: 15px; font-weight: 600; }
.dsh-kanban-textarea {
  min-height: 132px;
  resize: vertical;
  tab-size: 2;
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace);
  font-size: 14px;
  line-height: 1.5;
  padding: 10px 12px;
}
.dsh-kanban-textarea::placeholder { color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-kanban-tabs { display: flex; gap: 2px; align-items: center; flex: none; padding: 2px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.045)); }
.dsh-kanban-tab {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.dsh-kanban-tab:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05)); }
.dsh-kanban-tab[aria-selected="true"] { background: var(--dsw-alias-button-elevated-fill, #ffffff); box-shadow: 0 1px 3px rgba(15, 23, 42, 0.1); color: var(--dsw-alias-label-primary, #1f2328); font-weight: 550; }
.dsh-kanban-preview {
  border: 0.5px dashed var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.18));
  border-radius: var(--dsw-radius-md, 8px);
  padding: 8px 10px;
  min-height: 80px;
  overflow: auto;
}
.dsh-kanban-preview .dsh-kanban-md { padding: 0; }
.dsh-kanban-editor-buttons { display: flex; gap: 8px; flex: none; }
@media (max-width: 640px) {
  .dsh-kanban-editor-hint { display: none; }
}

.dsh-kanban-banner {
  margin: 0 0 12px;
  padding: 9px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-state-warn-primary, #f59e0b);
  background: rgba(245, 158, 11, 0.1);
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 12.5px;
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
.dsh-kanban-banner.is-error { border-color: #dc2626; background: rgba(220, 38, 38, 0.08); }
.dsh-kanban-save { flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); min-height: 18px; }
.dsh-kanban-save.is-error { color: #dc2626; }
.dsh-kanban-empty {
  border: 1px dashed var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.2));
  border-radius: var(--dsw-radius-lg, 16px);
  padding: 56px 24px;
  text-align: center;
  color: var(--dsw-alias-label-secondary, #6b7280);
  background:
    radial-gradient(120% 90% at 50% 0%, rgba(59, 130, 246, 0.06), transparent 70%),
    var(--dsw-alias-bg-base, #ffffff);
}
.dsh-kanban-empty h2 { margin: 0 0 6px; font-size: 16px; color: var(--dsw-alias-label-primary, #1f2328); }
.dsh-kanban-empty p { margin: 0 0 14px; font-size: 13px; }
.dsh-kanban-loading { padding: 48px 0; text-align: center; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 13px; }

.dsh-kanban-popover-backdrop { position: absolute; inset: 0; z-index: 40; }
.dsh-kanban-popover {
  position: absolute;
  top: 58px;
  right: 24px;
  z-index: 41;
  width: 340px;
  max-width: calc(100% - 48px);
  box-sizing: border-box;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.16));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-button-elevated-fill, #ffffff);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18);
  display: flex; flex-direction: column; gap: 8px;
}
.dsh-kanban-popover-head { display: flex; align-items: center; justify-content: space-between; font-size: 13px; font-weight: 650; }
.dsh-kanban-popover-row { display: flex; align-items: center; gap: 6px; }
.dsh-kanban-popover-row .dsh-kanban-input { flex: 1; min-width: 0; }
.dsh-kanban-popover-foot { display: flex; flex-direction: column; align-items: stretch; gap: 8px; padding-top: 2px; }
.dsh-kanban-popover-foot .dsh-kanban-save { line-height: 1.45; }
.dsh-kanban-popover-foot .dsh-kanban-btn { align-self: flex-end; }

@media (max-width: 640px) {
  .dsh-kanban-root { padding: 14px 14px 0; }
  .dsh-kanban-header { align-items: flex-start; flex-direction: column; }
  .dsh-kanban-header-actions { width: 100%; justify-content: flex-start; }
  .dsh-kanban-header-actions .dsh-kanban-save { margin-right: auto; }
  .dsh-kanban-filters {
    width: 100%;
    box-sizing: border-box;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .dsh-kanban-filters::-webkit-scrollbar { display: none; }
  .dsh-kanban-chip { flex: none; }
  .dsh-kanban-popover { right: 14px; max-width: calc(100% - 28px); }
}

/* Project statuses follow GitHub's PR palette: active reads like Open
   (green), done like Merged (purple), idea like a new proposal (blue), and
   paused stays on GitHub's yellow. */
.dsh-kanban-status.is-idea { color: #0969da; background: rgba(9, 105, 218, 0.1); }
.dsh-kanban-status.is-active { color: #1a7f37; background: rgba(31, 136, 61, 0.12); }
.dsh-kanban-status.is-paused { color: #9a6700; background: rgba(154, 103, 0, 0.12); }
.dsh-kanban-status.is-done { color: #8250df; background: rgba(130, 80, 223, 0.12); }
.dsh-kanban-dot.is-idea { background: #0969da; }
.dsh-kanban-dot.is-active { background: #1a7f37; }
.dsh-kanban-dot.is-paused { background: #9a6700; }
.dsh-kanban-dot.is-done { background: #8250df; }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-idea) { color: #4493f8; }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-active) { color: #3fb950; }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-paused) { color: #d29922; }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-done) { color: #a371f7; }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-idea)[aria-pressed="true"] { background: rgba(68, 147, 248, 0.15); border-color: rgba(68, 147, 248, 0.4); }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-active)[aria-pressed="true"] { background: rgba(63, 185, 80, 0.15); border-color: rgba(63, 185, 80, 0.4); }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-paused)[aria-pressed="true"] { background: rgba(210, 153, 34, 0.15); border-color: rgba(210, 153, 34, 0.4); }
body[data-ds-dark-theme] .dsh-kanban-chip:has(.dsh-kanban-dot.is-done)[aria-pressed="true"] { background: rgba(163, 113, 247, 0.15); border-color: rgba(163, 113, 247, 0.4); }
body[data-ds-dark-theme] .dsh-kanban-status.is-idea { color: #4493f8; background: rgba(68, 147, 248, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-status.is-active { color: #3fb950; background: rgba(63, 185, 80, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-status.is-paused { color: #d29922; background: rgba(210, 153, 34, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-status.is-done { color: #a371f7; background: rgba(163, 113, 247, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-dot.is-idea { background: #4493f8; }
body[data-ds-dark-theme] .dsh-kanban-dot.is-active { background: #3fb950; }
body[data-ds-dark-theme] .dsh-kanban-dot.is-paused { background: #d29922; }
body[data-ds-dark-theme] .dsh-kanban-dot.is-done { background: #a371f7; }
/* A tint that reads on a light tile nearly vanishes on a dark one, so the dark
   palette gets a slightly stronger layer of the same hue, and a stronger glow. */
body[data-ds-dark-theme] .dsh-kanban-card:has(.dsh-kanban-status.is-idea) {
  --tile-glow: rgba(68, 147, 248, 0.34);
  background-image: linear-gradient(rgba(68, 147, 248, 0.058), rgba(68, 147, 248, 0.058));
}
body[data-ds-dark-theme] .dsh-kanban-card:has(.dsh-kanban-status.is-active) {
  --tile-glow: rgba(63, 185, 80, 0.32);
  background-image: linear-gradient(rgba(63, 185, 80, 0.05), rgba(63, 185, 80, 0.05));
}
body[data-ds-dark-theme] .dsh-kanban-card:has(.dsh-kanban-status.is-paused) {
  --tile-glow: rgba(210, 153, 34, 0.36);
  background-image: linear-gradient(rgba(210, 153, 34, 0.055), rgba(210, 153, 34, 0.055));
}
body[data-ds-dark-theme] .dsh-kanban-card:has(.dsh-kanban-status.is-done) {
  --tile-glow: rgba(163, 113, 247, 0.34);
  background-image: linear-gradient(rgba(163, 113, 247, 0.058), rgba(163, 113, 247, 0.058));
}

.dsh-kanban-scroll { scrollbar-width: thin; scrollbar-color: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.2)) transparent; }
.dsh-kanban-scroll::-webkit-scrollbar { width: 10px; height: 10px; }
.dsh-kanban-scroll::-webkit-scrollbar-track { background: transparent; }
.dsh-kanban-scroll::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.18));
  border: 3px solid transparent;
  background-clip: padding-box;
  border-radius: 999px;
}
.dsh-kanban-scroll::-webkit-scrollbar-thumb:hover { background: var(--dsw-alias-border-l4, rgba(15, 23, 42, 0.32)); background-clip: padding-box; }

/* Pull-request strip: the tile's linked PRs, pinned to the top of the card.
   A quiet wash and a bottom hairline set it apart from the title and notes. */
.dsh-kanban-prs {
  display: flex; flex-direction: column; gap: 4px;
  margin-top: 10px;
  padding: 8px 10px 9px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.08));
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.08));
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.025));
}
.dsh-kanban-prs-head { display: flex; align-items: center; gap: 6px; padding: 0 4px; min-height: 22px; }
.dsh-kanban-prs-label {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 11px; font-weight: 650; letter-spacing: 0.01em;
  color: var(--dsw-alias-label-secondary, #6b7280);
  min-width: 0;
}
.dsh-kanban-prs-count {
  font-size: 10px; font-weight: 600; font-variant-numeric: tabular-nums;
  height: 15px; padding: 0 5px; border-radius: 999px;
  display: inline-flex; align-items: center;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.07));
  color: var(--dsw-alias-label-secondary, #6b7280);
}
.dsh-kanban-prs-side { margin-left: auto; display: inline-flex; align-items: center; gap: 2px; flex: none; }
.dsh-kanban-prs-updated { font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b949e); font-variant-numeric: tabular-nums; white-space: nowrap; }
.dsh-kanban-prs-refresh { width: 22px; height: 22px; border-radius: 6px; }
.dsh-kanban-prs-refresh svg { transition: transform 0.15s ease; }
.dsh-kanban-prs-refresh.is-busy svg { animation: dsh-kanban-pr-spin 0.9s linear infinite; }
@keyframes dsh-kanban-pr-spin { to { transform: rotate(360deg); } }

.dsh-kanban-prs-note {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 5px 8px; border-radius: 8px;
  font-size: 11.5px; line-height: 1.45;
  color: var(--dsw-alias-label-secondary, #6b7280);
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.04));
}
.dsh-kanban-prs-note .dsh-kanban-btn { height: 22px; padding: 0 8px 2px; font-size: 11px; flex: none; }

.dsh-kanban-pr {
  display: flex; flex-direction: column; gap: 3px;
  padding: 5px 8px 6px;
  border-radius: 8px;
  border: 0.5px solid transparent;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dsh-kanban-pr:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.045)); border-color: var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.08)); }
.dsh-kanban-pr-main { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; line-height: 18px; }
.dsh-kanban-pr-state {
  display: inline-flex; align-items: center; gap: 4px; flex: none;
  height: 18px; padding: 0 7px; border-radius: 999px;
  font-size: 10.5px; font-weight: 600; white-space: nowrap;
}
.dsh-kanban-pr-state.is-open { color: #1a7f37; background: rgba(31, 136, 61, 0.12); }
.dsh-kanban-pr-state.is-draft { color: #57606a; background: rgba(87, 96, 106, 0.12); }
.dsh-kanban-pr-state.is-merged { color: #8250df; background: rgba(130, 80, 223, 0.12); }
.dsh-kanban-pr-state.is-closed { color: #cf222e; background: rgba(207, 34, 46, 0.1); }
.dsh-kanban-pr-ref {
  flex: none; font-weight: 600; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-primary, #1f2328);
  text-decoration: none; white-space: nowrap;
}
.dsh-kanban-pr-ref:hover { color: var(--dsw-alias-state-business-primary, #2563eb); text-decoration: underline; }
.dsh-kanban-pr-title {
  flex: 1 1 auto; min-width: 0;
  color: var(--dsw-alias-label-secondary, #6b7280);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dsh-kanban-pr-meta {
  display: flex; align-items: center; flex-wrap: wrap; gap: 3px 9px;
  font-size: 11px; line-height: 16px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-variant-numeric: tabular-nums;
}
.dsh-kanban-pr-meta > span, .dsh-kanban-pr-meta > a { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
.dsh-kanban-pr-branch {
  max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dsw-alias-label-secondary, #6b7280); text-decoration: none;
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 10.5px;
}
.dsh-kanban-pr-branch:hover { color: var(--dsw-alias-state-business-primary, #2563eb); text-decoration: underline; }
.dsh-kanban-pr-diff { gap: 4px; white-space: nowrap; }
.dsh-kanban-pr-diff .is-add { color: #1a7f37; font-weight: 600; }
.dsh-kanban-pr-diff .is-del { color: #cf222e; font-weight: 600; }
.dsh-kanban-pr-diffbar { display: inline-flex; gap: 2px; align-items: center; }
.dsh-kanban-pr-diffbar i { width: 6px; height: 6px; border-radius: 1.5px; background: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.18)); }
.dsh-kanban-pr-diffbar i.is-add { background: #2da44e; }
.dsh-kanban-pr-diffbar i.is-del { background: #cf222e; }
.dsh-kanban-pr-ci { cursor: help; text-decoration: none; white-space: nowrap; }
.dsh-kanban-pr-ci.is-success { color: #1a7f37; }
.dsh-kanban-pr-ci.is-failure { color: #cf222e; font-weight: 650; }
.dsh-kanban-pr-ci.is-pending { color: #9a6700; }
.dsh-kanban-pr-ci.is-none { color: var(--dsw-alias-label-tertiary, #8b949e); }
a.dsh-kanban-pr-ci:hover { text-decoration: underline; }
.dsh-kanban-pr-ci:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: 1px; border-radius: 4px; }
.dsh-kanban-pr-age { white-space: nowrap; }
.dsh-kanban-pr-comments.is-hot { color: #9a6700; font-weight: 650; }
.dsh-kanban-pr-review.is-approved { color: #1a7f37; }
.dsh-kanban-pr-review.is-changes { color: #cf222e; }
.dsh-kanban-pr.is-missing { flex-direction: row; align-items: center; gap: 6px; font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-kanban-pr.is-missing .dsh-kanban-pr-missing-ref { font-weight: 600; font-variant-numeric: tabular-nums; }

.dsh-kanban-pr.is-skeleton { gap: 5px; }
.dsh-kanban-pr-skel {
  height: 10px; border-radius: 5px;
  background: linear-gradient(90deg,
    var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06)) 25%,
    var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.12)) 50%,
    var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06)) 75%);
  background-size: 200% 100%;
  animation: dsh-kanban-pr-shimmer 1.3s ease-in-out infinite;
}
.dsh-kanban-pr-skel.is-short { width: 55%; }
@keyframes dsh-kanban-pr-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }

body[data-ds-dark-theme] .dsh-kanban-pr-state.is-open { color: #3fb950; background: rgba(63, 185, 80, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-pr-state.is-draft { color: #8b949e; background: rgba(139, 148, 158, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-pr-state.is-merged { color: #a371f7; background: rgba(163, 113, 247, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-pr-state.is-closed { color: #f85149; background: rgba(248, 81, 73, 0.15); }
body[data-ds-dark-theme] .dsh-kanban-pr-diff .is-add { color: #3fb950; }
body[data-ds-dark-theme] .dsh-kanban-pr-diff .is-del { color: #f85149; }
body[data-ds-dark-theme] .dsh-kanban-pr-diffbar i.is-add { background: #238636; }
body[data-ds-dark-theme] .dsh-kanban-pr-diffbar i.is-del { background: #da3633; }
body[data-ds-dark-theme] .dsh-kanban-pr-ci.is-success { color: #3fb950; }
body[data-ds-dark-theme] .dsh-kanban-pr-ci.is-failure { color: #f85149; }
body[data-ds-dark-theme] .dsh-kanban-pr-ci.is-pending { color: #d29922; }
body[data-ds-dark-theme] .dsh-kanban-pr-comments.is-hot { color: #d29922; }
body[data-ds-dark-theme] .dsh-kanban-pr-review.is-approved { color: #3fb950; }
body[data-ds-dark-theme] .dsh-kanban-pr-review.is-changes { color: #f85149; }

@media (prefers-reduced-motion: reduce) {
  .dsh-kanban-pr, .dsh-kanban-prs-refresh svg { transition: none; }
  .dsh-kanban-prs-refresh.is-busy svg { animation: none; }
  .dsh-kanban-pr-skel { animation: none; }
}
`;

		function injectStyles() {
			if (typeof document === "undefined") return () => {};
			const tagId = "dsh-plugin-kanban/styles.css";
			let tag = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]");
			if (tag !== null) return () => {};
			tag = document.createElement("style");
			tag.dataset.plugin = "dsh-plugin-kanban";
			tag.dataset.pluginCss = tagId;
			tag.textContent = CSS;
			document.head.appendChild(tag);
			return () => {
				tag.remove();
			};
		}

		/**
		 * Escape text for HTML context. Every text node the renderer emits goes
		 * through this, so raw HTML in notes is rendered as text, never markup.
		 * @param {string} text
		 * @returns {string}
		 */
		function escapeHtml(text) {
			return String(text).replace(/[&<>"']/g, (character) => {
				switch (character) {
					case "&": return "&amp;";
					case "<": return "&lt;";
					case ">": return "&gt;";
					case '"': return "&quot;";
					default: return "&#39;";
				}
			});
		}

				function safeUrl(url) {
			const trimmed = String(url).trim();
			if (/^https?:\/\//i.test(trimmed)) return trimmed;
			if (/^mailto:[^\s]+$/i.test(trimmed)) return trimmed;
			if (/^\/[^\s]*$/.test(trimmed)) return trimmed;
			if (/^#[^\s]*$/.test(trimmed)) return trimmed;
			return undefined;
		}

		/*
		 * Sticky inline token patterns. Sticky (`y`) means `exec` only matches at
		 * `lastIndex`, so the scanner can try a token at an index without slicing
		 * the remaining string — keeping inline rendering linear in input length.
		 * Every variable-length field is bounded: markdown delimiters are short in
		 * practice, and unbounded greedy fields would backtrack quadratically on
		 * pathological input.
		 */
		const INLINE_CODE = /(`{1,16})([\s\S]*?)\1/y;
		const INLINE_IMAGE = /!\[([^\]\n]{0,300})\]\(([^)\s]{1,2048})(?:\s+"([^"]{0,300})")?\)/y;
		const INLINE_LINK = /\[([^\]\n]{0,300})\]\(([^)\s]{1,2048})(?:\s+"([^"]{0,300})")?\)/y;
		const INLINE_STRONG = /\*\*([\s\S]+?)\*\*/y;
		const INLINE_STRONG_UNDERSCORE = /__([\s\S]+?)__/y;
		const INLINE_DEL = /~~([\s\S]+?)~~/y;
		const INLINE_EM = /\*([^*\s](?:[^*]*?[^*\s])?)\*/y;
		// CommonMark: `_` never opens/closes emphasis inside a word (snake_case).
		const INLINE_EM_UNDERSCORE = /(?<![\p{L}\p{N}_])_([^_\s](?:[^_]*?[^_\s])?)_(?![\p{L}\p{N}_])/uy;
		const INLINE_AUTOLINK = /https?:\/\/[^\s<>]+/y;
		const INLINE_ESCAPE = /\\([\\`*_{}\[\]()#+\-.!~>|])/y;

		/**
		 * Emit a matched token as HTML, or `undefined` when the token is not valid
		 * markdown (an unsafe link, an empty emphasis run, ...).
		 * @param {string} kind token kind from {@link INLINE_PATTERNS}
		 * @param {RegExpExecArray} match
		 * @param {number} depth
		 * @returns {{ html: string, length: number } | undefined}
		 */
		function inlineToken(kind, match, depth) {
			const pattern = match[0];
			if (kind === "code") return { html: "<code>" + escapeHtml(match[2].trim()) + "</code>", length: pattern.length };
			if (kind === "escape") return { html: escapeHtml(match[1]), length: pattern.length };
			if (kind === "image") {
				const href = safeUrl(match[2]);
				const label = renderInline(match[1], depth + 1);
				return {
					html: href === undefined ? label : '<a href="' + escapeHtml(href) + '" target="_blank" rel="noreferrer noopener">' + label + "</a>",
					length: pattern.length,
				};
			}
			if (kind === "link") {
				const href = safeUrl(match[2]);
				const label = renderInline(match[1], depth + 1);
				if (href === undefined) return { html: label, length: pattern.length };
				const title = match[3] === undefined ? "" : ' title="' + escapeHtml(match[3]) + '"';
				return {
					html: '<a href="' + escapeHtml(href) + '"' + title + ' target="_blank" rel="noreferrer noopener">' + label + "</a>",
					length: pattern.length,
				};
			}
			if (kind === "strong") return { html: "<strong>" + renderInline(match[1], depth + 1) + "</strong>", length: pattern.length };
			if (kind === "del") return { html: "<del>" + renderInline(match[1], depth + 1) + "</del>", length: pattern.length };
			if (kind === "em") return { html: "<em>" + renderInline(match[1], depth + 1) + "</em>", length: pattern.length };
			if (kind === "autolink") {
				const href = pattern.replace(/[.,;:!?)\]]+$/, "");
				if (href.length <= "https://".length) return undefined;
				return {
					html: '<a href="' + escapeHtml(href) + '" target="_blank" rel="noreferrer noopener">' + escapeHtml(href) + "</a>",
					length: href.length,
				};
			}
			return undefined;
		}

		/** Token patterns in precedence order; the scanner tries each at one index. */
		const INLINE_PATTERNS = [
			{ regex: INLINE_CODE, kind: "code" },
			{ regex: INLINE_ESCAPE, kind: "escape" },
			{ regex: INLINE_IMAGE, kind: "image" },
			{ regex: INLINE_LINK, kind: "link" },
			{ regex: INLINE_STRONG, kind: "strong" },
			{ regex: INLINE_STRONG_UNDERSCORE, kind: "strong" },
			{ regex: INLINE_DEL, kind: "del" },
			{ regex: INLINE_EM, kind: "em" },
			{ regex: INLINE_EM_UNDERSCORE, kind: "em" },
			{ regex: INLINE_AUTOLINK, kind: "autolink" },
		];

		/**
		 * Render inline markdown (emphasis, code, links, strikethrough) to HTML.
		 * @param {string} text
		 * @param {number} [depth]
		 * @returns {string}
		 */
		function renderInline(text, depth = 0) {
			if (depth > 8) return escapeHtml(text);
			let out = "";
			let plain = "";
			const flushPlain = () => {
				if (plain.length > 0) {
					out += escapeHtml(plain);
					plain = "";
				}
			};
			const length = text.length;
			let i = 0;
			while (i < length) {
				const character = text[i];
				const interesting =
					character === "\\" ||
					character === "`" ||
					character === "!" ||
					character === "[" ||
					character === "*" ||
					character === "_" ||
					character === "~" ||
					(character === "h" && (text.startsWith("http://", i) || text.startsWith("https://", i)));
				if (!interesting) {
					plain += character;
					i += 1;
					continue;
				}
				let token;
				for (const pattern of INLINE_PATTERNS) {
					pattern.regex.lastIndex = i;
					const match = pattern.regex.exec(text);
					if (match === null) continue;
					token = inlineToken(pattern.kind, match, depth);
					if (token === undefined) continue;
					break;
				}
				if (token === undefined) {
					plain += character;
					i += 1;
					continue;
				}
				flushPlain();
				out += token.html;
				i += token.length;
			}
			flushPlain();
			return out;
		}

		const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

		/**
		 * Well-formed HTML comment spans outside fenced code blocks. Comments are
		 * invisible in rendered markdown (standard markdown behaviour) and carry
		 * the board's PR markers, so the renderer, the task toggler and the marker
		 * parser all share this scanner. An unterminated `<!--` is left visible.
		 * @param {string} source
		 * @returns {Array<{ start: number, end: number, content: string }>}
		 */
		function scanComments(source) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const spans = [];
			const lines = text.split("\n");
			let fence = null;
			let open = null;
			let offset = 0;
			for (const line of lines) {
				const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
				if (open === null && fenceMatch !== null) {
					const marker = fenceMatch[1][0];
					if (fence === null) fence = marker;
					else if (fence === marker) fence = null;
				} else if (fence === null) {
					let cursor = 0;
					while (cursor < line.length) {
						if (open === null) {
							const start = line.indexOf("<!--", cursor);
							if (start === -1) break;
							open = { start: offset + start };
							cursor = start + 4;
						} else {
							const close = line.indexOf("-->", cursor);
							if (close === -1) break;
							spans.push({ start: open.start, end: offset + close + 3, content: text.slice(open.start + 4, offset + close) });
							open = null;
							cursor = close + 3;
						}
					}
				}
				offset += line.length + 1;
			}
			return spans;
		}

		/**
		 * The notes with every HTML comment removed, for rendering. Block splitting
		 * skips the blank lines a removed comment leaves behind.
		 * @param {string} source
		 * @returns {string}
		 */
		function stripComments(source) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const spans = scanComments(text);
			if (spans.length === 0) return text;
			let out = "";
			let cursor = 0;
			for (const span of spans) {
				out += text.slice(cursor, span.start);
				cursor = span.end;
			}
			return out + text.slice(cursor);
		}

		/** Most PRs one project tile lists; extra markers are ignored. */
		const MAX_PRS_PER_PROJECT = 8;
		/** Both marker spellings in one scanner, so refs keep their written order. */
		const PR_MARKER_TOKEN =
			/https?:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/pull\/(\d{1,7})|([A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100})#(\d{1,7})/gi;

		/** Normalize one complete PR ref or GitHub URL for the quick-add popover. */
		function normalizePrRef(input) {
			if (typeof input !== "string") return null;
			const text = input.trim();
			const matches = Array.from(text.matchAll(PR_MARKER_TOKEN));
			if (matches.length !== 1 || matches[0][0] !== text) return null;
			const match = matches[0];
			const repo = match[1] !== undefined ? match[1] + "/" + match[2] : match[4];
			const number = match[1] !== undefined ? match[3] : match[5];
			return repo + "#" + String(Number(number));
		}

		/** Append a hidden PR marker, leaving duplicate or invalid refs untouched. */
		function appendPrRef(notes, ref) {
			const normalized = normalizePrRef(ref);
			if (normalized === null) return notes;
			const duplicate = parsePrRefs(notes).some((item) => item.toLowerCase() === normalized.toLowerCase());
			if (duplicate) return notes;
			const marker = "<!-- pr: " + normalized + " -->";
			return notes.length === 0 ? marker : notes + (notes.endsWith("\n") ? "" : "\n") + marker;
		}

		/**
		 * Pull requests linked from a project's notes. A marker is an HTML comment
		 * whose content starts with `pr:` or `prs:`; the body lists refs as
		 * `owner/repo#number` or github.com PR URLs — one per line (a YAML-style
		 * list), comma-separated, or a single inline ref.
		 * @param {string} notes
		 * @returns {string[]} canonical refs in first-seen order, deduplicated.
		 */
		function parsePrRefs(notes) {
			const refs = [];
			const seen = new Set();
			const add = (repo, number) => {
				if (refs.length >= MAX_PRS_PER_PROJECT) return;
				const ref = repo + "#" + String(Number(number));
				const key = ref.toLowerCase();
				if (seen.has(key)) return;
				seen.add(key);
				refs.push(ref);
			};
			for (const span of scanComments(notes)) {
				const content = span.content.trim();
				if (!/^prs?\s*:/i.test(content)) continue;
				const body = content.replace(/^prs?\s*:/i, "");
				for (const match of body.matchAll(PR_MARKER_TOKEN)) {
					if (match[1] !== undefined) add(match[1] + "/" + match[2], match[3]);
					else add(match[4], match[5]);
				}
			}
			return refs;
		}

		/**
		 * Split markdown into editable blocks. Every block keeps its raw source, so
		 * the editor can swap one block between source and rendered form.
		 * @param {string} source
		 * @returns {Array<{ type: string, source: string }>}
		 */
		function splitBlocks(source) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const lines = text.split("\n");
			const blocks = [];
			let i = 0;
			const fenceStart = /^(\s*)(`{3,}|~{3,})\s*([\w+.-]*)\s*$/;
			const fenceClose = /^\s*(`{3,}|~{3,})\s*$/;
			const isListLine = (line) => /^(\s*)([-*+]|\d+[.)])\s+/.test(line);
			const isBlockStart = (line) =>
				/^\s*>/.test(line) ||
				fenceStart.test(line) ||
				/^#{1,6}\s+/.test(line) ||
				isListLine(line) ||
				/^\s*([-*_])(\s*\1){2,}\s*$/.test(line);
			while (i < lines.length) {
				const line = lines[i];
				if (/^\s*$/.test(line)) {
					i += 1;
					continue;
				}
				const fence = fenceStart.exec(line);
				if (fence !== null) {
					const marker = fence[2][0];
					const buffer = [line];
					i += 1;
					let closed = false;
					while (i < lines.length) {
						const candidate = lines[i];
						buffer.push(candidate);
						i += 1;
						if (fenceClose.test(candidate) && candidate.trim()[0] === marker) {
							closed = true;
							break;
						}
					}
					void closed;
					blocks.push({ type: "code", source: buffer.join("\n") });
					continue;
				}
				if (/^#{1,6}\s+/.test(line)) {
					blocks.push({ type: "heading", source: line });
					i += 1;
					continue;
				}
				if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
					blocks.push({ type: "hr", source: line });
					i += 1;
					continue;
				}
				if (/^\s*>/.test(line)) {
					const buffer = [];
					while (i < lines.length && /^\s*>/.test(lines[i])) {
						buffer.push(lines[i]);
						i += 1;
					}
					blocks.push({ type: "quote", source: buffer.join("\n") });
					continue;
				}
				if (line.includes("|") && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1])) {
					const buffer = [line, lines[i + 1]];
					i += 2;
					while (i < lines.length && lines[i].includes("|") && !/^\s*$/.test(lines[i])) {
						buffer.push(lines[i]);
						i += 1;
					}
					blocks.push({ type: "table", source: buffer.join("\n") });
					continue;
				}
				if (isListLine(line)) {
					const buffer = [];
					const blockOrdered = /^\s*\d+[.)]\s+/.test(line);
					while (i < lines.length) {
						const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
						if (item === null) break;
						buffer.push(lines[i]);
						i += 1;
						while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !isListLine(lines[i])) {
							buffer.push(lines[i]);
							i += 1;
						}
						// A blank line followed by an item of the same marker kind keeps
						// the list together (loose list), matching how GFM renders it.
						let lookahead = i;
						while (lookahead < lines.length && /^\s*$/.test(lines[lookahead])) lookahead += 1;
						if (
							lookahead > i &&
							lookahead < lines.length &&
							isListLine(lines[lookahead]) &&
							/^\s*\d+[.)]\s+/.test(lines[lookahead]) === blockOrdered
						) {
							buffer.push("");
							i = lookahead;
						}
					}
					blocks.push({ type: "list", source: buffer.join("\n") });
					continue;
				}
				const buffer = [line];
				i += 1;
				while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
					buffer.push(lines[i]);
					i += 1;
				}
				blocks.push({ type: "paragraph", source: buffer.join("\n") });
			}
			return blocks;
		}

		/**
		 * Render a fenced code block source (fence lines included).
		 * @param {string} source
		 * @returns {string}
		 */
		function renderCodeBlock(source) {
			const lines = source.split("\n");
			const fence = /^(\s*)(`{3,}|~{3,})\s*([\w+.-]*)\s*$/.exec(lines[0] ?? "");
			const marker = fence === null ? "`" : fence[2][0];
			const language = fence === null ? "" : fence[3];
			const closing = new RegExp("^\\s*" + (marker === "`" ? "`" : "~") + "{3,}\\s*$");
			const body = [];
			for (let index = 1; index < lines.length; index += 1) {
				if (closing.test(lines[index])) break;
				body.push(lines[index]);
			}
			const codeClass = language.length > 0 ? ' class="language-' + escapeHtml(language) + '"' : "";
			return "<pre><code" + codeClass + ">" + escapeHtml(body.join("\n")) + "</code></pre>";
		}

		/**
		 * Render a GFM table block source.
		 * @param {string} source
		 * @returns {string}
		 */
		function renderTable(source) {
			const lines = source.split("\n");
			const splitRow = (line) => {
				let row = line.trim();
				if (row.startsWith("|")) row = row.slice(1);
				if (row.endsWith("|")) row = row.slice(0, -1);
				const cells = [];
				let current = "";
				let escaped = false;
				for (const character of row) {
					if (escaped) {
						current += character;
						escaped = false;
						continue;
					}
					if (character === "\\") {
						escaped = true;
						continue;
					}
					if (character === "|") {
						cells.push(current.trim());
						current = "";
						continue;
					}
					current += character;
				}
				cells.push(current.trim());
				return cells;
			};
			const header = splitRow(lines[0] ?? "");
			const width = header.length;
			let table = "<table><thead><tr>";
			for (let column = 0; column < width; column += 1) table += "<th>" + renderInline(header[column] ?? "") + "</th>";
			table += "</tr></thead><tbody>";
			for (let rowIndex = 2; rowIndex < lines.length; rowIndex += 1) {
				const row = splitRow(lines[rowIndex]);
				table += "<tr>";
				for (let column = 0; column < width; column += 1) table += "<td>" + renderInline(row[column] ?? "") + "</td>";
				table += "</tr>";
			}
			return table + "</tbody></table>";
		}

		/**
		 * Read the task checkbox at the start of a list item's content. `[ ]` and
		 * `[x]` are the GFM spellings; a bare `[]` is accepted as an open task
		 * because it is a common hand-written shorthand. The marker must be
		 * followed by whitespace or the end of the line, so a list item that
		 * starts with a link (`- [](https://example.com)`) keeps its link.
		 * @param {string} content
		 * @returns {{ checked: boolean, rest: string } | null}
		 */
		function readTaskMarker(content) {
			const match = /^\[([ xX]?)\](?=[ \t]|$)/.exec(content);
			if (match === null) return null;
			return {
				checked: match[1].toLowerCase() === "x",
				rest: content.slice(match[0].length).replace(/^[ \t]+/, ""),
			};
		}

		/**
		 * Parse a list block into a node tree: indentation decides nesting, and a
		 * checkbox at the start of an item makes it a task. Parsing stays separate
		 * from rendering so one tree drives both the HTML view and the editable
		 * rows the card draws.
		 * @param {string} source
		 * @returns {Array<object>} root nodes; each node keeps its raw `content`
		 */
		function parseList(source) {
			const lines = source.split("\n");
			const indentWidth = (text) => text.replace(/\t/g, "    ").length;
			const root = { indent: -1, children: [], ordered: false };
			const stack = [root];
			for (const line of lines) {
				if (/^\s*$/.test(line)) continue;
				const match = /^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
				if (match === null) {
					// Non-list lines directly under the last item are a lazy continuation.
					if (stack.length > 1) {
						const parent = stack[stack.length - 1];
						parent.content += "\n" + line.trim();
					}
					continue;
				}
				const indent = indentWidth(match[1]);
				while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
				const parent = stack[stack.length - 1];
				let content = match[3];
				let checked = null;
				const task = readTaskMarker(content);
				if (task !== null) {
					checked = task.checked;
					content = task.rest;
				}
				const start = /\d/.test(match[2]) ? Number.parseInt(match[2], 10) : 1;
				const node = {
					indent,
					ordered: /\d/.test(match[2]),
					start: Number.isFinite(start) ? start : 1,
					content,
					checked,
					taskIndex: null,
					children: [],
				};
				parent.children.push(node);
				stack.push(node);
			}
			return root.children;
		}

		/**
		 * Number the task rows of a parsed list in document order — the same order a
		 * top-to-bottom scan of the markdown source finds them in.
		 * @param {object[]} nodes
		 * @param {{ next: number }} taskCounter
		 */
		function assignTaskIndexes(nodes, taskCounter) {
			for (const node of nodes) {
				if (node.checked !== null) {
					node.taskIndex = taskCounter.next;
					taskCounter.next += 1;
				}
				assignTaskIndexes(node.children, taskCounter);
			}
		}

		/**
		 * Group consecutive siblings into the list runs the renderer emits: an
		 * ordered run and an unordered run are separate lists, and any task in a
		 * run turns the whole run into the board's task-list shape.
		 * @param {object[]} nodes
		 * @returns {Array<{ ordered: boolean, tasks: boolean, nodes: object[] }>}
		 */
		function listRuns(nodes) {
			const runs = [];
			let index = 0;
			while (index < nodes.length) {
				const ordered = nodes[index].ordered;
				const run = { ordered, tasks: false, nodes: [] };
				while (index < nodes.length && nodes[index].ordered === ordered) {
					run.nodes.push(nodes[index]);
					index += 1;
				}
				run.tasks = run.nodes.some((node) => node.checked !== null);
				runs.push(run);
			}
			return runs;
		}

		/**
		 * Serialize a parsed list tree to the view's HTML.
		 * @param {object[]} nodes
		 * @returns {string}
		 */
		function listToHtml(nodes) {
			let html = "";
			for (const run of listRuns(nodes)) {
				const tag = run.ordered ? "ol" : "ul";
				const start = run.ordered && run.nodes[0].start !== 1 ? ' start="' + String(run.nodes[0].start) + '"' : "";
				let list = "<" + tag + start + (run.tasks ? ' class="dsh-kanban-tasks"' : "") + ">";
				for (const node of run.nodes) {
					let box = "";
					if (node.checked !== null) {
						if (node.taskIndex === null) {
							box = '<input type="checkbox" disabled' + (node.checked ? " checked" : "") + "> ";
						} else {
							box = '<input type="checkbox" data-task-index="' + String(node.taskIndex) + '"' + (node.checked ? " checked" : "") + "> ";
						}
					}
					const contentHtml = node.content.split("\n").map((part) => renderInline(part)).join("<br>");
					const renderedContent = node.checked === true ? '<span class="dsh-kanban-task-done">' + contentHtml + "</span>" : contentHtml;
					const nested = node.children.length > 0 ? listToHtml(node.children) : "";
					list += (node.checked === null ? "<li>" : '<li class="dsh-kanban-task">') + box + renderedContent + nested + "</li>";
				}
				html += list + "</" + tag + ">";
			}
			return html;
		}

		/**
		 * Render a list block source (ordered/unordered/task items).
		 * @param {string} source
		 * @param {{ next: number } | undefined} taskCounter when present, task checkboxes
		 *   become interactive and carry a document-order index.
		 * @returns {string}
		 */
		function renderList(source, taskCounter) {
			const nodes = parseList(source);
			if (taskCounter !== undefined) assignTaskIndexes(nodes, taskCounter);
			return listToHtml(nodes);
		}

		/**
		 * Render one parsed block to HTML.
		 * @param {{ type: string, source: string }} block
		 * @param {number} depth
		 * @param {{ next: number } | undefined} [taskCounter]
		 * @returns {string}
		 */
		function renderBlock(block, depth, taskCounter) {
			if (block.type === "code") return renderCodeBlock(block.source);
			if (block.type === "heading") {
				const heading = /^(#{1,6})\s+(.*)$/.exec(block.source);
				if (heading === null) return "<p>" + renderInline(block.source) + "</p>";
				const level = heading[1].length;
				return "<h" + level + ">" + renderInline(heading[2].trim()) + "</h" + level + ">";
			}
			if (block.type === "hr") return "<hr>";
			if (block.type === "quote") {
				const inner = block.source.split("\n").map((line) => line.replace(/^\s*>\s?/, "")).join("\n");
				return "<blockquote>" + renderMarkdown(inner, depth + 1) + "</blockquote>";
			}
			if (block.type === "table") return renderTable(block.source);
			if (block.type === "list") return renderList(block.source, taskCounter);
			return "<p>" + block.source.split("\n").map((line) => renderInline(line)).join("<br>") + "</p>";
		}

		/**
		 * Render a markdown document to sanitized HTML.
		 * @param {string} source
		 * @param {number} [depth]
		 * @returns {string}
		 */
		function renderMarkdown(source, depth = 0) {
			if (typeof source !== "string" || source.trim().length === 0) return "";
			// Blockquotes recurse; cap the nesting so pathological input (thousands
			// of `>` prefixes) degrades to escaped text instead of a stack overflow.
			if (depth > 12) return "<p>" + escapeHtml(source).replace(/\n/g, "<br>") + "</p>";
			const taskCounter = depth === 0 ? { next: 0 } : undefined;
			return splitBlocks(stripComments(source))
				.map((block) => renderBlock(block, depth, taskCounter))
				.join("\n");
		}

		/**
		 * Render one block for the read view. List blocks keep their parsed rows:
		 * the card draws those as React rows so a task can be edited, reordered and
		 * continued in place, while every other block is plain rendered HTML.
		 * @param {{ type: string, source: string }} block
		 * @param {{ next: number }} taskCounter
		 * @returns {{ kind: 'list', nodes: object[], html: string } | { kind: 'html', html: string }}
		 */
		function renderBlockView(block, taskCounter) {
			if (block.type !== "list") return { kind: "html", html: renderBlock(block, 0, undefined) };
			const nodes = parseList(block.source);
			assignTaskIndexes(nodes, taskCounter);
			return { kind: "list", nodes, html: listToHtml(nodes) };
		}

		/**
		 * Split a document into foldable sections: the blocks before the first
		 * heading, then one section per heading holding the blocks until the next
		 * heading. Task checkboxes keep a document-order index for click toggling,
		 * and the block list lets the view re-render one block on its own.
		 * @param {string} source
		 * @returns {Array<{ heading: { level: number, index: number, foldable: boolean, html: string } | null, blocks: object[], html: string }>}
		 */
		function buildSections(source) {
			const blocks = splitBlocks(stripComments(typeof source === "string" ? source : ""));
			const taskCounter = { next: 0 };
			const sections = [{ heading: null, blocks: [], html: "" }];
			let current = sections[0];
			let headingIndex = 0;
			for (const block of blocks) {
				if (block.type === "heading") {
					const match = /^(#{1,6})\s+(.*)$/.exec(block.source);
					const level = match === null ? 1 : match[1].length;
					current = {
						heading: {
							level,
							index: headingIndex,
							foldable: level <= 3,
							html: renderInline(match === null ? block.source : match[2].trim()),
						},
						blocks: [],
						html: "",
					};
					headingIndex += 1;
					sections.push(current);
					continue;
				}
				const view = renderBlockView(block, taskCounter);
				current.blocks.push(view);
				current.html = current.html.length > 0 ? current.html + "\n" + view.html : view.html;
			}
			return sections;
		}

		/**
		 * Toggle one task checkbox in the markdown source, addressing it by its
		 * document-order index (the same order the renderer assigns).
		 * @param {string} source
		 * @param {number} targetIndex
		 * @returns {string}
		 */
		function toggleTask(source, targetIndex) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const row = taskRows(text)[targetIndex];
			if (row === undefined) return source;
			const line = text.slice(row.lineStart, row.lineEnd);
			const prefix = line.slice(0, row.textStart - row.lineStart);
			const box = prefix.lastIndexOf("[");
			// A bare `[]` has an empty box slot; writing `x` fills it instead of
			// overwriting the closing bracket.
			const next = prefix.slice(0, box + 1) + (row.checked ? " " : "x") + prefix.slice(box + 1 + row.box.length) + line.slice(prefix.length);
			return text.slice(0, row.lineStart) + next + text.slice(row.lineEnd);
		}

		/** Two spaces per indent level, matching the markdown the renderer nests. */
		const INDENT_UNIT = "  ";
		const EMPTY_LIST_LINE = /^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]+\[[ xX]?\])?[ \t]*$/;
		const LINE_PREFIX = /^((?:[ \t]*>[ \t]?)*)([ \t]*)([-*+]|\d+[.)])([ \t]+)(\[[ xX]?\][ \t]+)?/;

		/** Index where the line that contains `index` starts. */
		function lineStartOf(value, index) {
			return value.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
		}

		/** Index of the newline that ends the line containing `index`, or the end. */
		function lineEndOf(value, index) {
			const end = value.indexOf("\n", index);
			return end < 0 ? value.length : end;
		}

		/** Replace `remove` characters at each `at` with `text`. */
		function applyEdits(value, edits) {
			let result = "";
			let cursor = 0;
			for (const edit of edits) {
				result += value.slice(cursor, edit.at) + edit.text;
				cursor = edit.at + (edit.remove ?? 0);
			}
			return result + value.slice(cursor);
		}

		/** Map an index through a sorted list of edits. */
		function mapIndex(index, edits) {
			let shift = 0;
			for (const edit of edits) {
				if (edit.at > index) break;
				const removed = edit.remove ?? 0;
				if (edit.at + removed <= index) shift += edit.text.length - removed;
				else return edit.at + shift + (index - edit.at);
			}
			return index + shift;
		}

		/**
		 * Renumber the ordered siblings after an edited list item, so inserting
		 * (`Enter`) or deleting an item keeps the visible numbers sequential.
		 * Deeper-indented nested items are skipped; a shallower item, an
		 * unordered sibling or a blank line ends the run. `edits` is appended to
		 * with offsets from the untouched source.
		 * @param {string} value
		 * @param {number} from offset of the first line after the edited item
		 * @param {{ indent: string }} shape indentation of the edited item
		 * @param {number} next number the first following sibling should carry
		 * @param {{ at: number, remove?: number, text: string }[]} edits
		 */
		function renumberOrderedSiblings(value, from, shape, next, edits) {
			let cursor = from;
			let expected = next;
			while (cursor < value.length) {
				const end = value.indexOf("\n", cursor);
				const lineEnd = end < 0 ? value.length : end;
				const text = value.slice(cursor, lineEnd);
				if (text.trim() === "") break;
				const match = /^([ \t]*)([-*+]|(\d+)([.)]))[ \t]/.exec(text);
				if (match === null) break;
				if (match[1] !== shape.indent) {
					// nested items keep their own numbering; a shallower item ends the run
					if (match[1].length < shape.indent.length) break;
					if (end < 0) break;
					cursor = lineEnd + 1;
					continue;
				}
				if (match[2] === "-" || match[2] === "*" || match[2] === "+") break;
				const digits = match[4];
				const nextText = String(expected);
				if (digits !== nextText) edits.push({ at: cursor + match[1].length, remove: digits.length, text: nextText });
				expected += 1;
				if (end < 0) break;
				cursor = lineEnd + 1;
			}
		}

		/**
		 * Continue a bullet list, ordered list, task list or blockquote when Enter
		 * is pressed; an empty item ends the list instead of continuing it.
		 * Ordered lists renumber the items below the edit so the source stays
		 * sequential.
		 * @returns {{value: string, start: number, end: number} | null} null keeps the browser's own newline
		 */
		function newlineContinuation(value, start, end) {
			if (start !== end) return null;
			const lineStart = lineStartOf(value, start);
			const lineEnd = lineEndOf(value, start);
			const line = value.slice(lineStart, start);
			const list = LINE_PREFIX.exec(line);
			const quote = /^((?:[ \t]*>[ \t]?)+)/.exec(line);
			if (list === null) {
				if (quote === null) return null;
				const rest = line.slice(quote[0].length);
				if (rest.trim() === "" && start === lineEnd) {
					return { value: value.slice(0, lineStart) + value.slice(start), start: lineStart, end: lineStart };
				}
				const insert = "\n" + quote[0];
				return { value: value.slice(0, start) + insert + value.slice(start), start: start + insert.length, end: start + insert.length };
			}
			const numbered = /^(\d+)([.)])$/.exec(list[3]);
			const afterLine = lineEnd < value.length ? lineEnd + 1 : value.length;
			const content = line.slice(list[0].length);
			if (content.trim() === "" && start === lineEnd) {
				// The empty item is removed; the items below close the gap.
				const edits = [{ at: lineStart, remove: lineEnd - lineStart, text: "" }];
				if (numbered !== null) renumberOrderedSiblings(value, afterLine, { indent: list[2] }, Number(numbered[1]), edits);
				return { value: applyEdits(value, edits), start: lineStart, end: lineStart };
			}
			const marker = numbered === null ? list[3] : String(Number(numbered[1]) + 1) + numbered[2];
			const insert = "\n" + list[1] + list[2] + marker + " " + (list[5] === undefined ? "" : "[ ] ");
			const edits = [{ at: start, text: insert }];
			if (numbered !== null) renumberOrderedSiblings(value, afterLine, { indent: list[2] }, Number(numbered[1]) + 2, edits);
			return { value: applyEdits(value, edits), start: start + insert.length, end: start + insert.length };
		}

		/**
		 * Indent or outdent every line the selection touches, or the caret's line.
		 * @returns {{value: string, start: number, end: number} | null} null when nothing changes
		 */
		function indentLines(value, start, end, outdent) {
			const first = lineStartOf(value, start);
			let last = lineStartOf(value, Math.max(start, end));
			if (end > start && end === last) last = lineStartOf(value, end - 1);
			const edits = [];
			let line = first;
			while (line <= last) {
				if (outdent) {
					let remove = 0;
					while (remove < INDENT_UNIT.length && value[line + remove] === " ") remove += 1;
					if (remove === 0 && value[line] === "\t") remove = 1;
					if (remove > 0) edits.push({ at: line, remove, text: "" });
					else {
						// A marker already at the left margin cannot outdent, so shift-tab clears it.
						const marker = value.slice(line, lineEndOf(value, line));
						if (EMPTY_LIST_LINE.test(marker)) edits.push({ at: line, remove: marker.length, text: "" });
					}
				} else if (start === end || value.slice(line, lineEndOf(value, line)).trim() !== "") {
					edits.push({ at: line, remove: 0, text: INDENT_UNIT });
				}
				const next = lineEndOf(value, line);
				if (next >= value.length) break;
				line = next + 1;
			}
			if (edits.length === 0) return null;
			return { value: applyEdits(value, edits), start: mapIndex(start, edits), end: mapIndex(end, edits) };
		}

		/**
		 * Toggle a symmetric markdown mark around the selection; with a caret it
		 * inserts the pair and leaves the caret between.
		 */
		function wrapInline(value, start, end, mark) {
			const selected = value.slice(start, end);
			if (selected.length === 0) {
				const insert = mark + mark;
				return { value: value.slice(0, start) + insert + value.slice(end), start: start + mark.length, end: start + mark.length };
			}
			if (selected.startsWith(mark) && selected.endsWith(mark) && selected.length >= mark.length * 2) {
				const inner = selected.slice(mark.length, selected.length - mark.length);
				return { value: value.slice(0, start) + inner + value.slice(end), start, end: start + inner.length };
			}
			const attached = value.slice(Math.max(0, start - mark.length), start) === mark && value.slice(end, end + mark.length) === mark;
			if (attached) {
				const from = start - mark.length;
				return { value: value.slice(0, from) + selected + value.slice(end + mark.length), start: from, end: from + selected.length };
			}
			return { value: value.slice(0, start) + mark + selected + mark + value.slice(end), start: start + mark.length, end: end + mark.length };
		}

		/** Wrap the selection as a link and select the placeholder URL. */
		function linkInline(value, start, end) {
			const insert = "[" + value.slice(start, end) + "](url)";
			const urlStart = start + insert.indexOf("url");
			return { value: value.slice(0, start) + insert + value.slice(end), start: urlStart, end: urlStart + 3 };
		}

		/** Backspace on a line that only holds an empty list marker removes the marker. */
		function backspaceListMarker(value, start, end) {
			if (start !== end || start !== lineEndOf(value, start)) return null;
			const lineStart = lineStartOf(value, start);
			if (!EMPTY_LIST_LINE.test(value.slice(lineStart, start))) return null;
			return { value: value.slice(0, lineStart) + value.slice(start), start: lineStart, end: lineStart };
		}

		/** Index of the line that contains `index`. */
		function lineIndexAt(value, index) {
			let line = 0;
			for (let at = 0; at < index && at < value.length; at += 1) if (value[at] === "\n") line += 1;
			return line;
		}

		/** Offset where each line starts, counting one newline after every line. */
		function lineOffsets(lines) {
			const offsets = [];
			let offset = 0;
			for (const line of lines) {
				offsets.push(offset);
				offset += line.length + 1;
			}
			return offsets;
		}

		/** Leading whitespace width of a line; a tab counts as one indent unit. */
		function lineIndentWidth(line) {
			let width = 0;
			for (const character of line) {
				if (character === " ") width += 1;
				else if (character === "\t") width += INDENT_UNIT.length;
				else break;
			}
			return width;
		}

		/**
		 * Lines a reorder must not split: HTML comments (the board's PR markers)
		 * and fenced code blocks. Moving a task into a comment would hide it, and
		 * swapping one line out of a comment would break the marker pair.
		 * @param {string} value
		 * @returns {boolean[]}
		 */
		function protectedLines(value) {
			const lines = value.split("\n");
			const guarded = lines.map(() => false);
			for (const span of scanComments(value)) {
				const from = lineIndexAt(value, span.start);
				const to = lineIndexAt(value, Math.max(span.start, span.end - 1));
				for (let line = from; line <= to; line += 1) guarded[line] = true;
			}
			let fence = null;
			for (let line = 0; line < lines.length; line += 1) {
				const match = /^\s*(`{3,}|~{3,})/.exec(lines[line]);
				if (match !== null) {
					const marker = match[1][0];
					if (fence === null) fence = marker;
					else if (fence === marker) fence = null;
					guarded[line] = true;
					continue;
				}
				if (fence !== null) guarded[line] = true;
			}
			return guarded;
		}

		/**
		 * Move the caret's line, or every line the selection touches, one sibling
		 * up or down. A line takes the lines indented below it along, so a task
		 * keeps its sub-tasks; it only swaps with a sibling of its own
		 * indentation, so the nesting never changes.
		 * @param {string} value
		 * @param {number} start
		 * @param {number} end
		 * @param {-1 | 1} direction
		 * @returns {{value: string, start: number, end: number} | null} null when there is no sibling to swap with
		 */
		function moveLines(value, start, end, direction) {
			const lines = value.split("\n");
			const offsets = lineOffsets(lines);
			const first = lineIndexAt(value, start);
			const last = end > start && end === lineStartOf(value, end) ? lineIndexAt(value, end - 1) : lineIndexAt(value, end);
			const base = lineIndentWidth(lines[first]);
			// An item owns every following line indented deeper than its own marker.
			let blockLast = last;
			for (let index = last + 1; index < lines.length; index += 1) {
				if (lines[index].trim() === "") continue;
				if (lineIndentWidth(lines[index]) <= base) break;
				blockLast = index;
			}
			const guarded = protectedLines(value);
			const splitsBlock = (from, to) => {
				for (let line = from; line <= to; line += 1) if (guarded[line]) return true;
				return false;
			};
			if (splitsBlock(first, blockLast)) return null;
			let mapLine = null;
			if (direction < 0) {
				let previousEnd = first - 1;
				while (previousEnd >= 0 && lines[previousEnd].trim() === "") previousEnd -= 1;
				if (previousEnd < 0) return null;
				// Climb out of the previous item's nested lines to its own marker.
				let previousStart = previousEnd;
				while (previousStart > 0 && lineIndentWidth(lines[previousStart]) > base) {
					previousStart -= 1;
					while (previousStart > 0 && lines[previousStart].trim() === "") previousStart -= 1;
				}
				if (lineIndentWidth(lines[previousStart]) !== base || splitsBlock(previousStart, previousEnd)) return null;
				const block = lines.slice(first, blockLast + 1);
				const gap = lines.slice(previousEnd + 1, first);
				const previous = lines.slice(previousStart, previousEnd + 1);
				const blockLength = block.length;
				const gapLength = gap.length;
				mapLine = (index) => {
					if (index >= first && index <= blockLast) return previousStart + (index - first);
					if (index > previousEnd && index < first) return previousStart + blockLength + (index - previousEnd - 1);
					if (index >= previousStart && index <= previousEnd) return previousStart + blockLength + gapLength + (index - previousStart);
					return index;
				};
				lines.splice(previousStart, blockLast + 1 - previousStart, ...block, ...gap, ...previous);
			} else {
				let next = blockLast + 1;
				while (next < lines.length && lines[next].trim() === "") next += 1;
				if (next >= lines.length || lineIndentWidth(lines[next]) !== base) return null;
				let nextLast = next;
				for (let index = next + 1; index < lines.length; index += 1) {
					if (lines[index].trim() === "") continue;
					if (lineIndentWidth(lines[index]) <= base) break;
					nextLast = index;
				}
				if (splitsBlock(next, nextLast)) return null;
				const block = lines.slice(first, blockLast + 1);
				const gap = lines.slice(blockLast + 1, next);
				const sibling = lines.slice(next, nextLast + 1);
				const moved = first + sibling.length + gap.length;
				mapLine = (index) => {
					if (index >= first && index <= blockLast) return moved + (index - first);
					if (index > blockLast && index < next) return first + sibling.length + (index - blockLast - 1);
					if (index >= next && index <= nextLast) return first + (index - next);
					return index;
				};
				lines.splice(first, nextLast + 1 - first, ...sibling, ...gap, ...block);
			}
			const result = lines.join("\n");
			const resultOffsets = lineOffsets(lines);
			const clamp = (offset) => Math.max(0, Math.min(result.length, offset));
			const movedStart = clamp(resultOffsets[mapLine(first)] + (start - offsets[first]));
			const movedEnd = clamp(resultOffsets[mapLine(last)] + (end - offsets[last]));
			return {
				value: result,
				start: Math.min(movedStart, movedEnd),
				end: Math.max(movedStart, movedEnd),
			};
		}

		const GROUP_ID_TITLE_FALLBACK = "Group";

		/**
		 * A task row line: indentation, list marker, checkbox and the text after
		 * it. The checkbox must be followed by whitespace or the end of the line,
		 * so an item that starts with a link (`- [](https://example.com)`) keeps
		 * its link — the same rule `readTaskMarker` applies when rendering.
		 */
		const TASK_ROW_LINE = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)\[([ xX]?)\](?=[ \t]|$)([ \t]*)/;

		/**
		 * Every task row of the notes in document order, with the markdown line it
		 * occupies. This is the one scanner behind toggling, inline editing and row
		 * moves, so all of them address the same row for a given index: fenced code,
		 * HTML comments (the PR markers) and quoted task lists are skipped exactly
		 * where the renderer skips them.
		 * @param {string} source
		 * @returns {Array<{ line: number, indent: string, marker: string, box: string, checked: boolean, text: string, lineStart: number, lineEnd: number, textStart: number }>}
		 */
		function taskRows(source) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const lines = text.split("\n");
			const offsets = lineOffsets(lines);
			const comments = scanComments(text);
			const inComment = (position) => comments.some((span) => position >= span.start && position < span.end);
			const rows = [];
			let fence = null;
			for (let line = 0; line < lines.length; line += 1) {
				const content = lines[line];
				const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(content);
				if (fenceMatch !== null) {
					const marker = fenceMatch[1][0];
					if (fence === null) fence = marker;
					else if (fence === marker) fence = null;
					continue;
				}
				if (fence !== null || inComment(offsets[line])) continue;
				const match = TASK_ROW_LINE.exec(content);
				if (match === null) continue;
				rows.push({
					line,
					indent: match[1],
					marker: match[2],
					box: match[4],
					checked: match[4].toLowerCase() === "x",
					text: content.slice(match[0].length).replace(/[ \t]+$/, ""),
					lineStart: offsets[line],
					lineEnd: offsets[line] + content.length,
					textStart: offsets[line] + match[0].length,
				});
			}
			return rows;
		}

		/** Last line of the block a list row owns: the lines indented deeper than it. */
		function taskBlockEnd(lines, line, baseWidth) {
			let end = line;
			for (let index = line + 1; index < lines.length; index += 1) {
				if (lines[index].trim() === "") continue;
				if (lineIndentWidth(lines[index]) <= baseWidth) break;
				end = index;
			}
			return end;
		}

		/** Shift one line's indentation by `delta` spaces; blank lines stay blank. */
		function reindentLine(line, delta) {
			if (delta === 0 || line.trim() === "") return line;
			if (delta > 0) return " ".repeat(delta) + line;
			let remove = 0;
			while (remove < -delta && line[remove] === " ") remove += 1;
			return line.slice(remove);
		}

		/**
		 * One draft line, without the trailing whitespace markdown would read as a
		 * hard break. Drafts are single rows: the row's continuation lines, if any,
		 * stay in the file untouched.
		 * @param {unknown} value
		 * @returns {string}
		 */
		function taskDraftText(value) {
			return String(value ?? "")
				.replace(/\r\n?/g, "\n")
				.replace(/[ \t]+$/gm, "")
				.trim();
		}

		/**
		 * Replace one row's text, keeping its indentation, marker and checkbox.
		 * @param {string} source
		 * @param {number} index
		 * @param {string} value the new text of the row
		 * @returns {{ value: string, index: number }} the row keeps its index
		 */
		function setTaskText(source, index, value) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const row = taskRows(text)[index];
			if (row === undefined) return { value: source, index };
			const next = taskDraftText(value);
			const prefix = text.slice(row.lineStart, row.textStart);
			// An emptied row loses the space after its marker instead of keeping a
			// trailing blank, and a bare `[]` row keeps its own spelling.
			const head = next.length === 0 ? prefix.replace(/[ \t]+$/, "") : prefix;
			const separator = next.length > 0 && row.textStart === row.lineEnd ? " " : "";
			const continuation = next.replace(/\n/g, "\n" + row.indent + INDENT_UNIT);
			return { value: text.slice(0, row.lineStart) + head + separator + continuation + text.slice(row.lineEnd), index };
		}

		/**
		 * Add a task row after the row at `index` and return its index, so the
		 * editor can continue the list at the new row. The row lands after the
		 * current row's sub-tasks, which keeps them attached to their parent, and
		 * new rows always start open.
		 * @param {string} source
		 * @param {number} index
		 * @param {string} [value]
		 * @returns {{ value: string, index: number }}
		 */
		function insertTaskAfter(source, index, value) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const row = taskRows(text)[index];
			if (row === undefined) return { value: source, index: -1 };
			const lines = text.split("\n");
			const end = taskBlockEnd(lines, row.line, lineIndentWidth(lines[row.line]));
			const numbered = /^(\d+)([.)])$/.exec(row.marker);
			const marker = numbered === null ? row.marker : String(Number(numbered[1]) + 1) + numbered[2];
			const body = taskDraftText(value);
			lines.splice(end + 1, 0, row.indent + marker + " [ ]" + (body.length > 0 ? " " + body : ""));
			const next = lines.join("\n");
			return { value: next, index: taskRows(next).findIndex((item) => item.line === end + 1) };
		}

		/**
		 * Append a task to the end of the notes: it continues a trailing list and
		 * starts a fresh one after any other block.
		 * @param {string} source
		 * @param {string} [value]
		 * @returns {{ value: string, index: number }}
		 */
		function appendTask(source, value) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const body = taskDraftText(value);
			const line = "- [ ]" + (body.length > 0 ? " " + body : "");
			const trimmed = text.replace(/\s+$/, "");
			if (trimmed.length === 0) return { value: line, index: 0 };
			const lastLineStart = trimmed.lastIndexOf("\n") + 1;
			const lastLine = trimmed.slice(lastLineStart);
			const guarded = protectedLines(trimmed);
			const continuesList = guarded[guarded.length - 1] !== true && /^[ \t]*([-*+]|\d+[.)])[ \t]+/.test(lastLine);
			const next = trimmed + (continuesList ? "\n" : "\n\n") + line;
			return { value: next, index: Math.max(0, taskRows(next).length - 1) };
		}

		/**
		 * Indent or outdent a task row and the sub-tasks written under it. Indenting
		 * needs a previous sibling to nest under; outdenting stops at the margin.
		 * @param {string} source
		 * @param {number} index
		 * @param {boolean} [outdent]
		 * @returns {{ value: string, index: number }}
		 */
		function indentTask(source, index, outdent) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const rows = taskRows(text);
			const row = rows[index];
			if (row === undefined) return { value: source, index };
			const lines = text.split("\n");
			const offsets = lineOffsets(lines);
			const base = lineIndentWidth(lines[row.line]);
			const end = taskBlockEnd(lines, row.line, base);
			const edits = [];
			if (outdent) {
				if (base === 0) return { value: source, index };
				for (let line = row.line; line <= end; line += 1) {
					if (lines[line].trim() === "") continue;
					if (lines[line].startsWith("\t")) {
						edits.push({ at: offsets[line], remove: 1, text: "" });
						continue;
					}
					const spaces = lines[line].length - lines[line].replace(/^[ ]+/, "").length;
					if (spaces > 0) edits.push({ at: offsets[line], remove: Math.min(INDENT_UNIT.length, spaces), text: "" });
				}
			} else {
				let previous = row.line - 1;
				while (previous >= 0 && lines[previous].trim() === "") previous -= 1;
				while (previous >= 0 && lineIndentWidth(lines[previous]) > base) {
					previous -= 1;
					while (previous >= 0 && lines[previous].trim() === "") previous -= 1;
				}
				if (previous < 0 || lineIndentWidth(lines[previous]) !== base) return { value: source, index };
				for (let line = row.line; line <= end; line += 1) {
					if (lines[line].trim() === "") continue;
					edits.push({ at: offsets[line], remove: 0, text: INDENT_UNIT });
				}
			}
			if (edits.length === 0) return { value: source, index };
			return { value: applyEdits(text, edits), index };
		}

		/**
		 * Move a task row, sub-tasks included, one sibling up or down.
		 * @param {string} source
		 * @param {number} index
		 * @param {-1 | 1} direction
		 * @returns {{ value: string, index: number }} the moved row's new index
		 */
		function moveTask(source, index, direction) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const row = taskRows(text)[index];
			if (row === undefined) return { value: source, index };
			const moved = moveLines(text, row.lineStart, row.lineEnd, direction < 0 ? -1 : 1);
			if (moved === null) return { value: source, index };
			const line = lineIndexAt(moved.value, moved.start);
			return { value: moved.value, index: taskRows(moved.value).findIndex((item) => item.line === line) };
		}

		/**
		 * Where a dragged row may land relative to another row:
		 * `before`/`after` put it beside the target on the target's level, and
		 * `inside` puts it at the end of the target's own sub-tasks so a drop can
		 * nest a task. A row never lands on itself or inside its own sub-tasks.
		 * @param {string} source
		 * @param {number} fromIndex
		 * @param {number} toIndex
		 * @returns {boolean}
		 */
		function canDropTask(source, fromIndex, toIndex) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const rows = taskRows(text);
			const from = rows[fromIndex];
			const to = rows[toIndex];
			if (from === undefined || to === undefined || fromIndex === toIndex) return false;
			const lines = text.split("\n");
			const end = taskBlockEnd(lines, from.line, lineIndentWidth(lines[from.line]));
			return !(to.line > from.line && to.line <= end);
		}

		/**
		 * Drop a task row, sub-tasks included, next to or inside another row. The
		 * moved row adopts the target row's indentation — one level deeper for
		 * `inside` — so a drop can nest, un-nest or reorder in one gesture.
		 * @param {string} source
		 * @param {number} fromIndex
		 * @param {number} toIndex
		 * @param {"before" | "after" | "inside"} [placement]
		 * @returns {{ value: string, index: number }}
		 */
		function moveTaskTo(source, fromIndex, toIndex, placement) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const rows = taskRows(text);
			const from = rows[fromIndex];
			const to = rows[toIndex];
			if (from === undefined || to === undefined || fromIndex === toIndex) return { value: source, index: fromIndex };
			const lines = text.split("\n");
			const fromBase = lineIndentWidth(lines[from.line]);
			const fromEnd = taskBlockEnd(lines, from.line, fromBase);
			// A row cannot be dropped inside its own sub-tasks.
			if (to.line > from.line && to.line <= fromEnd) return { value: source, index: fromIndex };
			const toBase = lineIndentWidth(lines[to.line]);
			const toEnd = taskBlockEnd(lines, to.line, toBase);
			const inside = placement === "inside";
			const before = placement === "before";
			const boundary = before ? to.line : toEnd + 1;
			const targetIndent = inside ? toBase + INDENT_UNIT.length : toBase;
			const block = lines.slice(from.line, fromEnd + 1).map((line) => reindentLine(line, targetIndent - fromBase));
			const rest = lines.slice();
			rest.splice(from.line, fromEnd - from.line + 1);
			const at = boundary > fromEnd ? boundary - block.length : boundary;
			rest.splice(at, 0, ...block);
			const value = rest.join("\n");
			return { value, index: taskRows(value).findIndex((item) => item.line === at) };
		}

		/**
		 * Remove a task row, keeping the sub-tasks written under it by moving them
		 * up one level. Used when an emptied row is dismissed.
		 * @param {string} source
		 * @param {number} index
		 * @returns {{ value: string, index: number }} index of the row now in its place, or -1
		 */
		function removeTask(source, index) {
			const text = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
			const row = taskRows(text)[index];
			if (row === undefined) return { value: source, index: -1 };
			const lines = text.split("\n");
			const end = taskBlockEnd(lines, row.line, lineIndentWidth(lines[row.line]));
			const promoted = lines.slice(row.line + 1, end + 1).map((line) => reindentLine(line, -INDENT_UNIT.length));
			lines.splice(row.line, end - row.line + 1, ...promoted);
			const value = lines.join("\n");
			return { value, index: taskRows(value).findIndex((item) => item.line === row.line) };
		}

		function newId() {
			try {
				if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
			} catch {
				// fall through to the Math.random id
			}
			return "p_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
		}

		function newGroupId() {
			return "g_" + Math.random().toString(36).slice(2, 10);
		}

				function formatTimestamp(iso) {
			const time = Date.parse(iso);
			if (!Number.isFinite(time)) return "";
			try {
				return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
			} catch {
				return new Date(time).toISOString();
			}
		}

		/**
		 * Normalize stored groups, filling in the starter set for a missing list.
		 * Column counts are computed by the layout engine, so a stored `maxColumns`
		 * is ignored.
		 * @param {unknown} value
		 * @returns {Array<{ id: string, title: string }>}
		 */
		function normalizeGroups(value) {
			if (!Array.isArray(value)) return DEFAULT_GROUPS.map((group) => ({ ...group }));
			const seen = new Set();
			const groups = [];
			for (const item of value.slice(0, MAX_GROUPS)) {
				if (!item || typeof item !== "object") continue;
				let id = typeof item.id === "string" && GROUP_ID_PATTERN.test(item.id) ? item.id : undefined;
				if (id !== undefined && seen.has(id)) continue;
				while (id === undefined || seen.has(id)) id = newGroupId();
				seen.add(id);
				const title = typeof item.title === "string" ? item.title.slice(0, MAX_GROUP_TITLE) : "";
				groups.push({ id, title });
			}
			return groups.length > 0 ? groups : DEFAULT_GROUPS.map((group) => ({ ...group }));
		}

		/**
		 * Rewrite list indentation to two spaces per nesting level, so notes written
		 * or imported with another width still line up in the editor and preview.
		 * @param {string} source
		 * @returns {string}
		 */
		function normalizeListIndent(source) {
			if (typeof source !== "string" || source.length === 0) return source;
			const lines = source.split("\n");
			const stack = [];
			let fence = null;
			let changed = false;
			for (let index = 0; index < lines.length; index += 1) {
				const line = lines[index];
				const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
				if (fenceMatch !== null) {
					const marker = fenceMatch[1][0];
					if (fence === null) fence = marker;
					else if (fence === marker) fence = null;
					continue;
				}
				if (fence !== null) continue;
				const match = /^([ \t]*)([-*+]|\d+[.)])(?:[ \t]+)(.*)$/.exec(line);
				if (match === null) continue;
				const indent = match[1].replace(/\t/g, "    ").length;
				while (stack.length > 0 && stack[stack.length - 1] >= indent) stack.pop();
				const level = stack.length;
				stack.push(indent);
				const nextIndent = "  ".repeat(level);
				if (nextIndent !== match[1]) {
					lines[index] = nextIndent + line.slice(match[1].length);
					changed = true;
				}
			}
			return changed ? lines.join("\n") : source;
		}

		/**
		 * Defensive normalization of a whole board: the host validates too, but the
		 * UI must never crash on a hand-edited file.
		 * @param {unknown} value
		 * @returns {{ version: number, groups: object[], projects: object[] }}
		 */
		function normalizeBoard(value) {
			const raw = value && typeof value === "object" ? value : {};
			const groups = normalizeGroups(raw.groups);
			const groupIds = new Set(groups.map((group) => group.id));
			const fallbackGroup = groupIds.has("others") ? "others" : groups[0].id;
			const projects = [];
			const now = new Date().toISOString();
			if (Array.isArray(raw.projects)) {
				for (const item of raw.projects) {
					if (!item || typeof item !== "object") continue;
					const id = typeof item.id === "string" && PROJECT_ID_PATTERN.test(item.id) ? item.id : newId();
					const status = typeof item.status === "string" && STATUS_BY_ID.has(item.status) ? item.status : "idea";
					const group = typeof item.group === "string" && groupIds.has(item.group) ? item.group : fallbackGroup;
					projects.push({
						id,
						title: typeof item.title === "string" ? item.title : "",
						notes: typeof item.notes === "string" ? normalizeListIndent(item.notes) : "",
						status,
						group,
						createdAt: typeof item.createdAt === "string" ? item.createdAt : now,
						updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : now,
					});
				}
			}
			return { version: BOARD_VERSION, groups, projects };
		}

				function statusOf(status) {
			return STATUS_BY_ID.get(status) ?? STATUSES[0];
		}

		/** Projects kept by the status filter; "all" keeps every status. */
		function filterByStatus(projects, filter) {
			if (filter === "all") return projects;
			return projects.filter((project) => project.status === filter);
		}

		/**
		 * Remove from the open board exactly the projects the host dropped from a
		 * save response — the tidy-up archived them. Projects added while
		 * that payload was in flight are not part of `sent`, so they survive.
		 * @param {{ projects: object[] }} board
		 * @param {object[] | undefined} sent projects in the saved payload
		 * @param {object[] | null} stored projects in the host's response board
		 * @returns {object} the same board when nothing was dropped
		 */
		function dropArchivedProjects(board, sent, stored) {
			if (!Array.isArray(sent) || !Array.isArray(stored)) return board;
			const kept = new Set(stored.map((item) => item.id));
			const dropped = new Set(sent.filter((item) => item && !kept.has(item.id)).map((item) => item.id));
			if (dropped.size === 0) return board;
			const projects = board.projects.filter((item) => !dropped.has(item.id));
			return projects.length === board.projects.length ? board : { ...board, projects };
		}

		/**
		 * Choose how many columns a group should use so its content fits the
		 * available height. `contentHeight` is measured at the current column
		 * count, so the total is estimated as `contentHeight * current`.
		 * @param {number} current
		 * @param {number} contentHeight
		 * @param {number} availableHeight
		 * @param {number} maxColumns
		 * @returns {number}
		 */
		function fitColumns(current, contentHeight, availableHeight, maxColumns) {
			if (!Number.isFinite(contentHeight) || contentHeight <= 0) return current;
			if (!Number.isFinite(availableHeight) || availableHeight <= 0) return current;
			const total = contentHeight * current;
			const estimated = Math.max(1, Math.ceil(total / availableHeight));
			const target = Math.min(maxColumns, estimated);
			if (target > current) return target;
			if (target < current) {
				// Only give up columns when the wider layout fits comfortably, so
				// measurement noise cannot make the column count flip-flop.
				return total / target <= availableHeight * 0.85 ? target : current;
			}
			return current;
		}

		/**
		 * Distribute a limited number of side-by-side columns across groups in
		 * proportion to how many columns each group wants. Every group keeps at
		 * least one column, and the total never exceeds the width budget, which
		 * guarantees the minimum tile width.
		 * @param {Record<string, number>} counts group id -> desired columns
		 * @param {number} maxTotal maximum columns that fit side by side
		 * @returns {Record<string, number>}
		 */
		function allocateColumns(counts, maxTotal) {
			const ids = Object.keys(counts);
			const desiredTotal = ids.reduce((sum, id) => sum + Math.max(1, counts[id]), 0);
			if (desiredTotal <= maxTotal) return { ...counts };
			const exact = new Map(ids.map((id) => [id, (Math.max(1, counts[id]) * maxTotal) / desiredTotal]));
			const next = {};
			let used = 0;
			for (const id of ids) {
				const value = Math.max(1, Math.floor(exact.get(id)));
				next[id] = value;
				used += value;
			}
			// hand out the remaining columns to the groups with the largest fractions
			while (used < maxTotal) {
				let best = null;
				for (const id of ids) {
					if (next[id] >= counts[id]) continue;
					const fraction = exact.get(id) - Math.floor(exact.get(id));
					if (best === null || fraction > exact.get(best) - Math.floor(exact.get(best))) best = id;
				}
				if (best === null) break;
				next[best] += 1;
				used += 1;
			}
			return next;
		}

		/**
		 * One grid track for a group: its columns share a readable width range, so
		 * a wide window only widens a tile up to {@link MAX_COLUMN_WIDTH} instead
		 * of stretching it across the whole row.
		 * @param {number} count columns in the group
		 * @returns {string}
		 */
		function groupTrack(count) {
			return "minmax(" + String(count * MIN_COLUMN_WIDTH) + "px, " + String(count * MAX_COLUMN_WIDTH) + "px)";
		}

		function readMirror() {
			try {
				if (typeof localStorage === "undefined") return null;
				const text = localStorage.getItem(MIRROR_KEY);
				if (typeof text !== "string" || text.length === 0) return null;
				const parsed = JSON.parse(text);
				if (!parsed || typeof parsed !== "object" || !parsed.board) return null;
				return { board: normalizeBoard(parsed.board), savedAt: Number(parsed.savedAt) || 0 };
			} catch {
				return null;
			}
		}

		function writeMirror(board) {
			try {
				if (typeof localStorage === "undefined") return;
				localStorage.setItem(MIRROR_KEY, JSON.stringify({ savedAt: Date.now(), board }));
			} catch {
				// best effort: the host file is still the primary store
			}
		}

		function clearMirror() {
			try {
				if (typeof localStorage !== "undefined") localStorage.removeItem(MIRROR_KEY);
			} catch {
				// ignore
			}
		}

		/**
		 * Choose the board a page boots from: the host's stored board, or the
		 * local mirror kept while the host board is outdated.
		 * @param {{ board?: unknown, savedAt?: unknown }} payload GET response
		 * @param {{ board: object, savedAt: number } | null} mirror
		 * @returns {{ board: object, hostOutdated: boolean, migrateMirror: boolean }}
		 */
		function resolveLoadedBoard(payload, mirror) {
			const raw = payload && payload.board && typeof payload.board === "object" ? payload.board : {};
			const hostVersion = Number(raw.version) || 1;
			const hostSavedAt = Number(Date.parse(typeof payload?.savedAt === "string" ? payload.savedAt : "")) || 0;
			const hostBoard = normalizeBoard(raw);
			if (hostVersion >= BOARD_VERSION) {
				if (mirror !== null && mirror.savedAt > hostSavedAt) {
					return { board: mirror.board, hostOutdated: false, migrateMirror: true };
				}
				return { board: hostBoard, hostOutdated: false, migrateMirror: false };
			}
			if (mirror !== null) return { board: mirror.board, hostOutdated: true, migrateMirror: false };
			return { board: hostBoard, hostOutdated: true, migrateMirror: false };
		}

		function svgIcon(paths, size, extra) {
			return h(
				"svg",
				Object.assign(
					{
						width: size,
						height: size,
						viewBox: "0 0 24 24",
						fill: "none",
						stroke: "currentColor",
						strokeWidth: 1.7,
						strokeLinecap: "round",
						strokeLinejoin: "round",
						"aria-hidden": "true",
						focusable: "false",
					},
					extra,
				),
				paths.map((d, index) => h("path", { key: index, d })),
			);
		}

		/** The sidebar panel glyph: three board columns. */
		function KanbanIcon({ size }) {
			const dimension = typeof size === "number" ? size : 16;
			return h(
				"svg",
				{
					width: dimension,
					height: dimension,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.7,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					focusable: "false",
				},
				h("rect", { key: "board", x: 3, y: 4, width: 18, height: 16, rx: 2.5 }),
				h("path", { key: "col-a", d: "M9 4v16" }),
				h("path", { key: "col-b", d: "M15 4v16" }),
				h("path", { key: "dot-a", d: "M5.2 8.5h1.6" }),
				h("path", { key: "dot-b", d: "M11.2 8.5h1.6" }),
				h("path", { key: "dot-c", d: "M17.2 8.5h1.6" }),
			);
		}

		function PlusIcon({ size }) {
			return svgIcon(["M12 5v14", "M5 12h14"], size ?? 15);
		}

		function PencilIcon({ size }) {
			return svgIcon(["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"], size ?? 15);
		}

		function TrashIcon({ size }) {
			return svgIcon(["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6", "M10 11v5", "M14 11v5"], size ?? 15);
		}

		function RefreshIcon({ size }) {
			return svgIcon(["M20 11a8 8 0 1 0-2.3 5.7", "M20 4v7h-7"], size ?? 14);
		}

		function CloseIcon({ size }) {
			return svgIcon(["M6 6l12 12", "M18 6L6 18"], size ?? 14);
		}

		/** Pull-request glyph: two dots on a line, one dot on a merging branch. */
		function PrIcon({ size }) {
			const dimension = size ?? 14;
			return h(
				"svg",
				{ width: dimension, height: dimension, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false" },
				h("circle", { key: "a", cx: 6, cy: 6, r: 2.4 }),
				h("circle", { key: "b", cx: 6, cy: 18, r: 2.4 }),
				h("circle", { key: "c", cx: 18, cy: 18, r: 2.4 }),
				h("path", { key: "d", d: "M6 8.4v7.2" }),
				h("path", { key: "e", d: "M18 15.6V9a3 3 0 0 0-3-3h-2.6" }),
				h("path", { key: "f", d: "M14.8 3.6 12.4 6l2.4 2.4" }),
			);
		}

		/** Merged glyph: the branch line joins the trunk. */
		function PrMergedIcon({ size }) {
			const dimension = size ?? 14;
			return h(
				"svg",
				{ width: dimension, height: dimension, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false" },
				h("circle", { key: "a", cx: 6, cy: 6, r: 2.4 }),
				h("circle", { key: "b", cx: 6, cy: 18, r: 2.4 }),
				h("circle", { key: "c", cx: 18, cy: 12, r: 2.4 }),
				h("path", { key: "d", d: "M6 8.4v7.2" }),
				h("path", { key: "e", d: "M6 9c0 3 4.5 3 9.6 3" }),
			);
		}

		/** Closed glyph: the branch ends in a cross instead of a dot. */
		function PrClosedIcon({ size }) {
			const dimension = size ?? 14;
			return h(
				"svg",
				{ width: dimension, height: dimension, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false" },
				h("circle", { key: "a", cx: 6, cy: 6, r: 2.4 }),
				h("circle", { key: "b", cx: 6, cy: 18, r: 2.4 }),
				h("path", { key: "c", d: "M6 8.4v7.2" }),
				h("path", { key: "d", d: "M18 15.6v-3" }),
				h("path", { key: "e", d: "M15.6 4.8l4.8 4.8" }),
				h("path", { key: "f", d: "M20.4 4.8l-4.8 4.8" }),
			);
		}

		function PrBranchIcon({ size }) {
			const dimension = size ?? 12;
			return h(
				"svg",
				{ width: dimension, height: dimension, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false" },
				h("circle", { key: "a", cx: 6, cy: 5, r: 2.2 }),
				h("circle", { key: "b", cx: 6, cy: 19, r: 2.2 }),
				h("circle", { key: "c", cx: 18, cy: 7, r: 2.2 }),
				h("path", { key: "d", d: "M6 7.2v9.6" }),
				h("path", { key: "e", d: "M18 9.2c0 6-12 2-12 7.6" }),
			);
		}

		function PrClockIcon({ size }) {
			const dimension = size ?? 12;
			return h(
				"svg",
				{ width: dimension, height: dimension, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false" },
				h("circle", { key: "a", cx: 12, cy: 12, r: 8.5 }),
				h("path", { key: "b", d: "M12 7.5V12l3 2" }),
			);
		}

		function PrCommentIcon({ size }) {
			return svgIcon(["M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"], size ?? 12);
		}

		function PrCheckIcon({ size }) {
			return svgIcon(["M4.5 12.5l5 5 10-11"], size ?? 12);
		}

		function PrWarningIcon({ size }) {
			return svgIcon(["M12 3 2.5 20h19L12 3Z", "M12 9.5v4.5", "M12 17.2v.1"], size ?? 13);
		}

		function PrMinusIcon({ size }) {
			return svgIcon(["M5 12h14"], size ?? 12);
		}

		/**
		 * Fold state for heading sections, remembered per project for the session.
		 * Keyed by `<project>#<heading index>`.
		 */
		const FOLD_MEMORY = new Map();

		/** Marks that make rendered row text differ from its markdown source. */
		const ROW_MARKUP = /[\\`*_[\]<>]|https?:\/\//;

		/**
		 * Caret offset of a click inside a rendered row, so clicking into the middle
		 * of a task starts typing there. Rendered text only maps one-to-one onto the
		 * source when the row carries no inline markup and no continuation lines;
		 * otherwise the caller falls back to the end of the text.
		 * @param {HTMLElement} element
		 * @param {number} x
		 * @param {number} y
		 * @param {string} rowText
		 * @returns {number | null}
		 */
		function caretOffsetIn(element, x, y, rowText) {
			if (typeof document === "undefined" || rowText.includes("\n") || ROW_MARKUP.test(rowText)) return null;
			try {
				const doc = element.ownerDocument;
				let range = null;
				if (typeof doc.caretPositionFromPoint === "function") {
					const position = doc.caretPositionFromPoint(x, y);
					if (position !== null && position !== undefined) {
						range = doc.createRange();
						range.setStart(position.offsetNode, position.offset);
					}
				} else if (typeof doc.caretRangeFromPoint === "function") {
					range = doc.caretRangeFromPoint(x, y);
				}
				if (range === null || !element.contains(range.startContainer)) return null;
				const measure = doc.createRange();
				measure.selectNodeContents(element);
				measure.setEnd(range.startContainer, range.startOffset);
				return measure.toString().length;
			} catch {
				return null;
			}
		}

		/**
		 * The inline field of one task row. It replaces the row's text inside the
		 * same line box, so starting an edit does not move the list, and it grows
		 * with wrapped text instead of scrolling.
		 * @param {{ draft: string, caret: number | null, session: number, onDraft: Function, onCommit: Function, onIndent: Function, onMove: Function, t: Function }} props
		 */
		function MarkdownTaskEditor({ draft, caret, session, onDraft, onCommit, onIndent, onMove, t }) {
			const ref = react.useRef(null);
			useIsomorphicLayoutEffect(() => {
				const element = ref.current;
				if (element === null) return;
				element.focus({ preventScroll: true });
				const at = caret === null || caret === undefined ? element.value.length : Math.min(caret, element.value.length);
				element.setSelectionRange(at, at);
			}, []);
			useIsomorphicLayoutEffect(() => {
				const element = ref.current;
				if (element === null) return;
				// scrollHeight covers the padding but not the border, and the field is
				// border-box, so add the border back before setting the height.
				const border = element.offsetHeight - element.clientHeight;
				element.style.height = "auto";
				element.style.height = String(element.scrollHeight + border) + "px";
			}, [draft]);
			const onKeyDown = (event) => {
				if (event.isComposing) return;
				const key = event.key;
				// Handled keys stop here: the surrounding editor and card listen for
				// Enter, Escape and Tab too, and must not act on the row's keys.
				const handled = () => {
					event.preventDefault();
					event.stopPropagation();
				};
				if (key === "Enter") {
					// Enter continues the list; with a modifier it only commits.
					handled();
					onCommit(event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ? "stay" : "next");
					return;
				}
				if (key === "Escape") {
					handled();
					onCommit("cancel");
					return;
				}
				if (key === "Tab") {
					handled();
					onIndent(event.shiftKey, event.currentTarget === null ? undefined : event.currentTarget.selectionStart);
					return;
				}
				if (key === "Backspace" && draft.length === 0) {
					handled();
					onCommit("remove");
					return;
				}
				if (event.altKey && (key === "ArrowUp" || key === "ArrowDown")) {
					handled();
					onMove(key === "ArrowUp" ? -1 : 1, event.currentTarget === null ? undefined : event.currentTarget.selectionStart);
				}
			};
			return h("textarea", {
				ref,
				className: "dsh-kanban-task-input",
				rows: 1,
				value: draft,
				spellCheck: false,
				"aria-label": t("taskInputLabel"),
				title: t("taskEditHint"),
				onChange: (event) => onDraft(event.target.value),
				onKeyDown,
				// A blur can arrive late, after Enter already moved on to the next row;
				// the session keeps that stale event from committing over the new row.
				onBlur: () => onCommit("blur", session),
			});
		}

		/**
		 * One rendered list row. A task row shows its checkbox; on an editable card
		 * its text opens the inline field, and the row can be dragged to reorder its
		 * siblings.
		 * @param {{ node: object, api: object }} props
		 */
		function MarkdownListItem({ node, api }) {
			const task = node.checked !== null;
			const editing = task && api.edit !== null && api.edit.index === node.taskIndex;
			const classes = [];
			if (task) classes.push("dsh-kanban-task");
			if (editing) classes.push("is-editing");
			if (api.drag !== null && api.drag.from === node.taskIndex) classes.push("is-dragging");
			if (api.drag !== null && api.drag.to === node.taskIndex && api.drag.placement !== null) {
				classes.push("is-drop-" + api.drag.placement);
			}
			const content = node.content.split("\n").map((part) => renderInline(part)).join("<br>");
			const box = task
				? h("input", {
						type: "checkbox",
						"data-task-index": String(node.taskIndex),
						checked: node.checked,
						disabled: api.onToggle === undefined ? true : undefined,
						onChange: () => {
							if (api.onToggle !== undefined) api.onToggle(node.taskIndex);
						},
					})
				: null;
			const body = editing
				? h(MarkdownTaskEditor, {
						key: "edit",
						draft: api.edit.draft,
						caret: api.edit.caret,
						session: api.edit.session,
						onDraft: api.onDraft,
						onCommit: api.onCommit,
						onIndent: api.onIndent,
						onMove: api.onMove,
						t: api.t,
					})
				: h("span", {
						key: "text",
						className: node.checked === true ? "dsh-kanban-task-done" : undefined,
						dangerouslySetInnerHTML: { __html: content },
					});
			const rowProps = { className: classes.length > 0 ? classes.join(" ") : undefined };
			if (task && api.editable && !editing) {
				rowProps.draggable = true;
				// The whole row opens the field, not only the glyphs: clicking the empty
				// space after a short task is what people do.
				rowProps.onClick = (event) => {
					const target = event.target;
					if (target === null || target === undefined || typeof target.closest !== "function") return;
					if (target.closest("input") !== null || target.closest("a") !== null) return;
					// A click inside a nested row belongs to that row.
					if (target.closest("li.dsh-kanban-task") !== event.currentTarget) return;
					api.onStart(node.taskIndex, event);
				};
				rowProps.onDragStart = (event) => {
					// A nested row's dragstart bubbles up through its ancestors' rows; only
					// the row the drag started on owns it.
					if (event.target !== event.currentTarget) return;
					api.onDragStart(node.taskIndex, event);
				};
				rowProps.onDragOver = (event) => api.onDragOver(node.taskIndex, event);
				rowProps.onDragLeave = (event) => api.onDragLeave(node.taskIndex, event);
				rowProps.onDrop = (event) => api.onDrop(event);
				rowProps.onDragEnd = () => api.onDragEnd();
			}
			return h(
				"li",
				rowProps,
				box,
				body,
				node.children.length > 0 ? h(MarkdownList, { nodes: node.children, api }) : null,
			);
		}

		/**
		 * A rendered list. Consecutive siblings with the same marker kind form one
		 * list, and a run holding any task takes the board's task-list shape.
		 * @param {{ nodes: object[], api: object }} props
		 */
		function MarkdownList({ nodes, api }) {
			return listRuns(nodes).map((run, order) => {
				const props = { key: "r" + String(order) };
				if (run.tasks) props.className = "dsh-kanban-tasks";
				if (run.ordered && run.nodes[0].start !== 1) props.start = run.nodes[0].start;
				return h(
					run.ordered ? "ol" : "ul",
					props,
					run.nodes.map((node, index) =>
						h(MarkdownListItem, {
							key: node.taskIndex === null ? "i" + String(index) : "t" + String(node.taskIndex),
							node,
							api,
						}),
					),
				);
			});
		}

		/**
		 * Rendered markdown with foldable headings (h1–h3), click-to-toggle task
		 * checkboxes, and — when the caller can write notes back — task rows edited
		 * in place: click a row to type, Enter continues the list, Tab indents or
		 * outdents, dragging reorders. Raw HTML stays escaped; only the renderer's
		 * own tags are interactive.
		 * @param {{ text: string, projectKey?: string, onToggleTask?: Function, onChangeNotes?: Function, onDraftNotes?: Function, onEditingChange?: Function, t?: Function }} props
		 */
		function MarkdownView({ text, projectKey, onToggleTask, onChangeNotes, onDraftNotes, onEditingChange, t }) {
			const label = typeof t === "function" ? t : (key) => key;
			const [, setFoldVersion] = react.useState(0);
			const [edit, setEdit] = react.useState(null);
			const [drag, setDrag] = react.useState(null);
			const editRef = react.useRef(null);
			const dragRef = react.useRef(null);
			const changeHandler = react.useRef(onEditingChange);
			changeHandler.current = onEditingChange;
			const sections = react.useMemo(() => buildSections(text), [text]);
			const foldBase = String(projectKey ?? "board");
			const editable = typeof onChangeNotes === "function";
			const liveDraft = typeof onDraftNotes === "function";

			const setEditState = (next) => {
				editRef.current = next;
				setEdit(next);
			};
			const setDragState = (next) => {
				dragRef.current = next;
				setDrag(next);
			};
			// Each open row is a session: an editor that unmounts after its session
			// ended (Enter moved on to the next row, a click opened another one) must
			// not commit anything on the way out.
			const sessionRef = react.useRef(0);
			const openRow = (index, draft, caret, original) => {
				sessionRef.current += 1;
				setEditState({ index, draft, caret, original: original === undefined ? draft : original, session: sessionRef.current });
			};

			// The board's columns are chosen from each group's measured height, so a
			// tile must not change column while a row inside it is being typed in.
			const editingOpen = edit !== null;
			react.useEffect(() => {
				if (!editingOpen || typeof changeHandler.current !== "function") return undefined;
				changeHandler.current(true);
				return () => {
					if (typeof changeHandler.current === "function") changeHandler.current(false);
				};
			}, [editingOpen]);

			// A tile can be replaced while its row is open (the full editor, a filter
			// switch). Keep whatever was typed instead of dropping the draft.
			const notesRef = react.useRef(text);
			notesRef.current = text;
			const writeRef = react.useRef(onChangeNotes);
			writeRef.current = onChangeNotes;
			react.useEffect(
				() => () => {
					const open = editRef.current;
					if (open === null) return;
					editRef.current = null;
					if (typeof writeRef.current !== "function") return;
					const source = notesRef.current;
					if (open.draft.length === 0) {
						const removed = removeTask(source, open.index);
						if (removed.value !== source) writeRef.current(removed.value);
						return;
					}
					const row = taskRows(source)[open.index];
					if (row === undefined || row.text === open.draft) return;
					writeRef.current(setTaskText(source, open.index, open.draft).value);
				},
				[],
			);

			// The full editor mirrors row drafts into its history. When undo/redo
			// changes the notes externally, keep the open row on the same draft.
			useIsomorphicLayoutEffect(() => {
				if (!liveDraft) return;
				const open = editRef.current;
				if (open === null) return;
				const row = taskRows(text)[open.index];
				if (row === undefined) {
					setEditState(null);
					return;
				}
				if (row.text !== open.draft) setEditState({ ...open, draft: row.text, caret: row.text.length });
			}, [text, liveDraft]);

			/**
			 * The notes after finishing one row edit, plus the row to open next.
			 * @param {string} source
			 * @param {{ index: number, draft: string }} open
			 * @param {"next" | "stay" | "remove" | "blur" | "cancel"} mode
			 * @returns {{ value: string, removed: boolean, edit: { index: number, draft: string, caret: null } | null }}
			 */
			const applyCommit = (source, open, mode) => {
				if (mode === "cancel") {
					// Cancelling a row that was never filled in leaves nothing behind.
					const row = taskRows(source)[open.index];
					if (liveDraft && row !== undefined) {
						const restored = open.original.length === 0 ? removeTask(source, open.index).value : setTaskText(source, open.index, open.original).value;
						return { value: restored, removed: restored !== source, edit: null };
					}
					if (row === undefined || open.draft.length > 0 || row.text.length > 0) return { value: source, removed: false, edit: null };
					const removed = removeTask(source, open.index);
					return { value: removed.value, removed: removed.value !== source, edit: null };
				}
				if (!editable) return { value: source, removed: false, edit: null };
				// An empty row is not a task: dismissing it removes the line instead of
				// leaving a blank checkbox, so Enter on an empty row ends the list.
				if (mode === "remove" || open.draft.length === 0) {
					const removed = removeTask(source, open.index);
					return { value: removed.value, removed: removed.value !== source, edit: null };
				}
				const row = taskRows(source)[open.index];
				if (row === undefined) return { value: source, removed: false, edit: null };
				const value = row.text === open.draft ? source : setTaskText(source, open.index, open.draft).value;
				if (mode !== "next") return { value, removed: false, edit: null };
				const inserted = insertTaskAfter(value, open.index, "");
				const created = taskRows(inserted.value)[inserted.index];
				return {
					value: inserted.value,
					removed: false,
					edit: created === undefined ? null : { index: inserted.index, draft: created.text, caret: null },
				};
			};

			/**
			 * Finish the open row without writing anything back yet. A row that is
			 * dismissed empty is removed, which renumbers the rows below it.
			 * @returns {{ value: string, changed: boolean, removed: boolean, index: number }}
			 */
			const settle = () => {
				const open = editRef.current;
				if (open === null) return { value: text, changed: false, removed: false, index: -1 };
				editRef.current = null;
				const result = applyCommit(text, open, "blur");
				return { value: result.value, changed: result.value !== text, removed: result.removed, index: open.index };
			};

			/**
			 * @param {"next" | "stay" | "remove" | "blur" | "cancel"} mode
			 * @param {number} [session] the editor asking, so a stale one cannot commit
			 */
			const commit = (mode, session) => {
				const open = editRef.current;
				if (open === null) return;
				if (session !== undefined && open.session !== session) return;
				editRef.current = null;
				const result = applyCommit(text, open, mode);
				if (result.edit === null) setEdit(null);
				else openRow(result.edit.index, result.edit.draft, result.edit.caret);
				if (result.value !== text) onChangeNotes(result.value);
			};

			const start = (index, event) => {
				if (!editable) return;
				let source = text;
				let target = index;
				if (editRef.current !== null && editRef.current.index !== index) {
					const settled = settle();
					source = settled.value;
					if (settled.removed && settled.index < target) target -= 1;
					if (settled.changed) onChangeNotes(source);
				}
				const row = taskRows(source)[target];
				if (row === undefined) {
					setEdit(null);
					return;
				}
				const caret = event === undefined || event === null || event.currentTarget === undefined ? null : caretOffsetIn(event.currentTarget, event.clientX, event.clientY, row.text);
				setDragState(null);
				openRow(target, row.text, caret);
			};

			const draft = (value) => {
				const open = editRef.current;
				if (open === null) return;
				setEditState({ ...open, draft: value });
				if (liveDraft) {
					const next = setTaskText(text, open.index, value).value;
					if (next !== text) onDraftNotes(next);
				}
			};

			const indent = (outdent, caret) => {
				const open = editRef.current;
				if (open === null) return;
				const result = indentTask(text, open.index, outdent);
				if (result.value === text) return;
				// The row can move to a nested list, which remounts the field; keep the
				// caret where the user left it.
				setEditState({ ...open, caret: typeof caret === "number" ? caret : open.caret });
				onChangeNotes(result.value);
			};

			const move = (direction, caret) => {
				const open = editRef.current;
				if (open === null) return;
				const result = moveTask(text, open.index, direction);
				if (result.value === text) return;
				onChangeNotes(result.value);
				if (result.index >= 0) openRow(result.index, open.draft, typeof caret === "number" ? caret : null, open.original);
			};

			const add = () => {
				if (!editable) return;
				const settled = settle();
				const appended = appendTask(settled.value);
				const created = taskRows(appended.value)[appended.index];
				if (created === undefined) setEdit(null);
				else openRow(appended.index, created.text, null);
				onChangeNotes(appended.value);
			};

			const beginDrag = (index, event) => {
				const transfer = event === undefined ? null : event.dataTransfer;
				if (transfer !== null && transfer !== undefined) {
					try {
						transfer.effectAllowed = "move";
						transfer.setData("text/plain", String(index));
						if (typeof transfer.setDragImage === "function" && event.currentTarget !== null) {
							transfer.setDragImage(event.currentTarget, 12, 10);
						}
					} catch {
						// A missing drag image only costs the ghost.
					}
				}
				const settled = settle();
				if (settled.changed) onChangeNotes(settled.value);
				const from = settled.removed && settled.index < index ? index - 1 : index;
				setDragState({ from, to: null, placement: null });
			};

			const dragOver = (index, event) => {
				const current = dragRef.current;
				if (current === null) return;
				if (!canDropTask(text, current.from, index)) {
					// No-drop cursor on the row itself and on its own sub-tasks.
					return;
				}
				event.preventDefault();
				event.stopPropagation();
				const rect = event.currentTarget.getBoundingClientRect();
				const height = rect.height;
				const offset = event.clientY - rect.top;
				// The outer thirds reorder next to the target; the middle drops the row
				// inside its sub-tasks, which is how a task gets nested.
				const zone = offset < height * 0.3 ? "before" : offset > height * 0.7 ? "after" : "inside";
				const depth =
					zone === "before"
						? height * 0.3 - offset
						: zone === "after"
							? offset - height * 0.7
							: Math.min(offset - height * 0.3, height * 0.7 - offset);
				// A pointer resting on a zone boundary would flip the marker every event;
				// it has to sit a couple of pixels inside the new zone to take effect.
				const wobbling = current.to === index && current.placement !== null && current.placement !== zone && depth < 2;
				const placement = wobbling ? current.placement : zone;
				if (current.to === index && current.placement === placement) return;
				setDragState({ ...current, to: index, placement });
			};

			const dragLeave = (index, event) => {
				const current = dragRef.current;
				if (current === null || current.to !== index) return;
				// dragleave also fires when the pointer moves between elements inside the
				// row (its checkbox, its text, a link, a nested row). Only a real exit
				// ends the highlight, otherwise the marker blinks non-stop.
				const next = event === undefined || event === null ? null : event.relatedTarget;
				if (next === null || next === undefined) return;
				const row = event.currentTarget;
				if (row !== null && row !== undefined && row.contains(next)) return;
				setDragState({ ...current, to: null, placement: null });
			};

			const drop = (event) => {
				event.preventDefault();
				event.stopPropagation();
				const current = dragRef.current;
				setDragState(null);
				if (current === null || current.to === null || current.placement === null) return;
				const result = moveTaskTo(text, current.from, current.to, current.placement);
				if (result.value !== text) onChangeNotes(result.value);
			};

			const endDrag = () => setDragState(null);

			const toggleFold = (index) => {
				const key = foldBase + "#" + String(index);
				if (FOLD_MEMORY.get(key) === true) FOLD_MEMORY.delete(key);
				else FOLD_MEMORY.set(key, true);
				setFoldVersion((value) => value + 1);
			};
			const onSectionClick = (event) => {
				const target = event.target;
				if (!target || typeof target.closest !== "function") return;
				const head = target.closest("[data-fold-index]");
				if (head !== null) toggleFold(Number(head.getAttribute("data-fold-index")));
			};

			const api = {
				editable,
				edit,
				drag,
				t: label,
				onToggle: typeof onToggleTask === "function" ? onToggleTask : undefined,
				onStart: start,
				onDraft: draft,
				onCommit: commit,
				onIndent: indent,
				onMove: move,
				onDragStart: beginDrag,
				onDragOver: dragOver,
				onDragLeave: dragLeave,
				onDrop: drop,
				onDragEnd: endDrag,
			};

			// Each block renders on its own: lists as React rows (so a row stays an
			// editable element), everything else as rendered HTML.
			const renderBlocks = (section) =>
				section.blocks.map((block, order) =>
					block.kind === "list"
						? h(MarkdownList, { key: "b" + String(order), nodes: block.nodes, api })
						: h("div", {
								key: "b" + String(order),
								className: "dsh-kanban-md-block",
								dangerouslySetInnerHTML: { __html: block.html },
							}),
				);

			// Notes that render nothing at all are an empty tile: it gets the add-task
			// row so it can start its list. A tile with content adds tasks by typing.
			const blank = sections.every((section) => section.heading === null && section.blocks.length === 0);

			return h(
				"div",
				{ className: "dsh-kanban-md", onClick: onSectionClick },
				sections.map((section, order) => {
					if (section.heading === null) {
						return section.blocks.length === 0
							? null
							: h("div", { key: "lead", className: "dsh-kanban-md-body" }, renderBlocks(section));
					}
					const foldKey = foldBase + "#" + String(section.heading.index);
					const folded = section.heading.foldable && FOLD_MEMORY.get(foldKey) === true;
					const tag = "h" + String(section.heading.level);
					return h(
						"section",
						{ key: "s" + String(order), className: "dsh-kanban-section" },
						h(
							"div",
							{
								className: "dsh-kanban-sec-head",
								"data-fold-index": section.heading.foldable ? section.heading.index : undefined,
								role: section.heading.foldable ? "button" : undefined,
								tabIndex: section.heading.foldable ? 0 : undefined,
								"aria-expanded": section.heading.foldable ? !folded : undefined,
								onKeyDown: section.heading.foldable
									? (event) => {
											if (event.key === "Enter" || event.key === " ") {
												event.preventDefault();
												toggleFold(section.heading.index);
											}
										}
									: undefined,
							},
							section.heading.foldable
								? h(
										"span",
										{ className: "dsh-kanban-fold-toggle", "aria-hidden": "true" },
										h(
											"svg",
											{
												width: 14,
												height: 14,
												viewBox: "0 0 16 16",
												fill: "currentColor",
												style: { transform: folded ? "rotate(0deg)" : "rotate(90deg)" },
											},
											h("path", { d: "M4.5 2.4 L13.2 8 L4.5 13.6 Z" }),
										),
									)
								: null,
							h(tag, { className: "dsh-kanban-sec-title", dangerouslySetInnerHTML: { __html: section.heading.html } }),
						),
						folded ? null : h("div", { className: "dsh-kanban-md-body" }, renderBlocks(section)),
					);
				}),
				editable && blank
					? h(
							"div",
							{ className: "dsh-kanban-md-add" },
							h(
								"button",
								{ type: "button", className: "dsh-kanban-add-task", title: label("addTaskHint"), onClick: add },
								h(PlusIcon, { size: 12 }),
								h("span", {}, label("addTask")),
							),
						)
					: null,
			);
		}

		/** Compact line counts: 1234 → 1.2k. */
		function prFormatCount(value) {
			const count = Number.isFinite(value) ? Math.max(0, value) : 0;
			if (count < 1000) return String(count);
			const thousands = (count / 1000).toFixed(1);
			return (thousands.endsWith(".0") ? thousands.slice(0, -2) : thousands) + "k";
		}

		/**
		 * GitHub-style five-square diff bar: green squares for additions, red for
		 * deletions, proportional to the line counts (each side keeps one square
		 * when it has any lines at all).
		 * @param {number} additions
		 * @param {number} deletions
		 * @returns {Array<'add' | 'del' | 'none'>}
		 */
		function prDiffSquares(additions, deletions) {
			const add = Number.isFinite(additions) ? Math.max(0, additions) : 0;
			const del = Number.isFinite(deletions) ? Math.max(0, deletions) : 0;
			const total = add + del;
			if (total === 0) return ["none", "none", "none", "none", "none"];
			let green = Math.round((add / total) * 5);
			if (add > 0 && del > 0) green = Math.min(4, Math.max(1, green));
			return Array.from({ length: 5 }, (_, index) => (index < green ? "add" : "del"));
		}

		const PR_DAY_MS = 24 * 60 * 60 * 1000;

		/**
		 * How long the PR has been open: until now for open/draft, until the
		 * merge/close for finished ones.
		 * @param {object} entry wire entry.
		 * @param {number} now epoch ms.
		 * @returns {{ days: number, date: string } | null}
		 */
		function prAgeOf(entry, now) {
			const created = Date.parse(entry.createdAt ?? "");
			if (!Number.isFinite(created)) return null;
			const end =
				entry.state === "merged" && Number.isFinite(Date.parse(entry.mergedAt ?? ""))
					? Date.parse(entry.mergedAt)
					: entry.state === "closed" && Number.isFinite(Date.parse(entry.closedAt ?? ""))
						? Date.parse(entry.closedAt)
						: now;
			return { days: Math.max(0, Math.floor((end - created) / PR_DAY_MS)), date: entry.createdAt.slice(0, 10) };
		}

		/** "just now / 3m ago / 2h ago" for the strip's last-fetch label. */
		function prRelativeTime(iso, now, t) {
			const at = Date.parse(iso ?? "");
			if (!Number.isFinite(at)) return "";
			const seconds = Math.max(0, (now - at) / 1000);
			if (seconds < 60) return t("prAgoNow");
			if (seconds < 3600) return t("prAgoMin", { n: String(Math.floor(seconds / 60)) });
			return t("prAgoHour", { n: String(Math.floor(seconds / 3600)) });
		}

		/** The CI badge tooltip: passed counts, or the failed check names. */
		function prCiTitleOf(entry, t) {
			const ci = entry.ci ?? { state: "none", total: 0, failed: [] };
			if (ci.state === "success") return t("prCiPassed", { count: String(ci.total) });
			if (ci.state === "pending") return t("prCiPending", { count: String(ci.total) });
			if (ci.state === "failure") {
				const names = (ci.failed ?? []).map((check) => check.name).filter((name) => typeof name === "string" && name.length > 0);
				return names.length > 0 ? t("prCiFailed", { names: names.join("\n") }) : t("prCiFailedGeneric");
			}
			return t("prCiNone");
		}

		const PR_STATE_META = {
			open: { icon: PrIcon, label: "prOpen" },
			draft: { icon: PrIcon, label: "prDraft" },
			merged: { icon: PrMergedIcon, label: "prMerged" },
			closed: { icon: PrClosedIcon, label: "prClosed" },
		};

		/**
		 * The linked pull requests pinned to the top of a project tile: one compact
		 * two-line row per PR — status, ref, title, then branch, diff, CI, age,
		 * unresolved threads and the review verdict. Refreshes with the board's
		 * 2-hour cycle or its own button.
		 * @param {{ refs: string[], entries: object, state: string, error: string | null, fetchedAt: string | null, busy: boolean, now: number, onRefresh?: Function, t: Function }} props
		 */
		function ProjectPrStrip({ refs, entries, state, error, fetchedAt, busy, now, onRefresh, t }) {
			const list = refs.map((ref) => ({ ref, entry: entries[ref.toLowerCase()] ?? null }));
			const settled = list.filter((item) => item.entry !== null).map((item) => item.entry);
			const ghErrors = settled.filter((entry) => entry.ok === false && entry.error !== "not-found");
			const stripError =
				error ?? (settled.length > 0 && ghErrors.length === settled.length ? ghErrors[0].error : null);
			const errorKey =
				stripError === null
					? null
					: stripError === "gh-missing"
						? "prGhMissing"
						: stripError === "gh-unauthenticated"
							? "prGhAuth"
							: stripError === "disabled"
								? "prDisabled"
								: "prFailed";
			const loading = state === "loading" || state === "idle";
			const updated = fetchedAt === null ? "" : prRelativeTime(fetchedAt, now, t);
			const updatedTitle =
				fetchedAt === null
					? undefined
					: t("prUpdatedAt", { time: new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
			const rows = list.map(({ ref, entry }) => {
				if (entry === null) {
					return loading
						? h(
								"div",
								{ key: ref, className: "dsh-kanban-pr is-skeleton", "aria-hidden": "true" },
								h("div", { className: "dsh-kanban-pr-skel" }),
								h("div", { className: "dsh-kanban-pr-skel is-short" }),
							)
						: null;
				}
				if (entry.ok === false) {
					if (entry.error !== "not-found" && errorKey !== null) return null;
					return h(
						"div",
						{ key: ref, className: "dsh-kanban-pr is-missing", title: entry.error === "not-found" ? t("prNotFound") : t("prFailed") },
						h(PrWarningIcon, {}),
						h("span", { className: "dsh-kanban-pr-missing-ref" }, ref),
						h("span", {}, entry.error === "not-found" ? t("prNotFound") : t("prFailed")),
					);
				}
				const meta = PR_STATE_META[entry.state] ?? PR_STATE_META.open;
				const stateIcon = meta.icon;
				const shortRepo = entry.repo.slice(entry.repo.indexOf("/") + 1);
				const ci = entry.ci ?? { state: "none", total: 0, failed: [] };
				const ciTitle = prCiTitleOf(entry, t);
				const ciIcon = ci.state === "success" ? PrCheckIcon : ci.state === "failure" ? CloseIcon : ci.state === "pending" ? PrClockIcon : PrMinusIcon;
				const age = prAgeOf(entry, now);
				const ageTitle =
					age === null
						? undefined
						: t(entry.state === "merged" ? "prAgeMerged" : entry.state === "closed" ? "prAgeClosed" : "prAgeOpen", {
								days: String(age.days),
								date: age.date,
							});
				const squares = prDiffSquares(entry.additions, entry.deletions);
				const unresolved = Number.isFinite(entry.unresolved) ? entry.unresolved : 0;
				return h(
					"div",
					{ key: ref, className: "dsh-kanban-pr", "data-state": entry.state },
					h(
						"div",
						{ className: "dsh-kanban-pr-main" },
						h("span", { className: "dsh-kanban-pr-state is-" + entry.state }, h(stateIcon, { size: 12 }), t(meta.label)),
						h(
							"a",
							{
								className: "dsh-kanban-pr-ref",
								href: entry.url,
								target: "_blank",
								rel: "noopener noreferrer",
								title: entry.repo + "#" + String(entry.number) + " — " + t("prOpenInGithub"),
							},
							shortRepo + "#" + String(entry.number),
						),
						entry.title.length > 0 ? h("span", { className: "dsh-kanban-pr-title", title: entry.title }, entry.title) : null,
					),
					h(
						"div",
						{ className: "dsh-kanban-pr-meta" },
						entry.branch.length > 0
							? entry.branchUrl !== null
								? h(
										"a",
										{
											className: "dsh-kanban-pr-branch",
											href: entry.branchUrl,
											target: "_blank",
											rel: "noopener noreferrer",
											title: t("prBranchTitle", { branch: entry.branch, repo: entry.headRepo }),
										},
										h(PrBranchIcon, {}),
										entry.branch,
									)
								: h("span", { className: "dsh-kanban-pr-branch", title: entry.branch }, h(PrBranchIcon, {}), entry.branch)
							: null,
						h(
							"span",
							{ className: "dsh-kanban-pr-diff", title: t("prDiffTitle", { additions: prFormatCount(entry.additions), deletions: prFormatCount(entry.deletions) }) },
							h("span", { className: "is-add" }, "+" + prFormatCount(entry.additions)),
							h("span", { className: "is-del" }, "−" + prFormatCount(entry.deletions)),
							h(
								"span",
								{ className: "dsh-kanban-pr-diffbar", "aria-hidden": "true" },
								squares.map((kind, index) => h("i", { key: index, className: kind === "none" ? undefined : "is-" + kind })),
							),
						),
						ci.state === "none"
							? h("span", { className: "dsh-kanban-pr-ci is-none", title: ciTitle, role: "img", "aria-label": ciTitle }, h(ciIcon, {}))
							: h(
									"a",
									{
										className: "dsh-kanban-pr-ci is-" + ci.state,
										href: entry.url + "/checks",
										target: "_blank",
										rel: "noopener noreferrer",
										title: ciTitle + "\n" + t("prCiOpen"),
										"aria-label": ciTitle,
									},
									h(ciIcon, {}),
									ci.state === "failure" && ci.failed.length > 0 ? h("span", {}, String(ci.failed.length)) : null,
								),
						entry.reviewDecision === "APPROVED"
							? h("span", { className: "dsh-kanban-pr-review is-approved", title: t("prApproved"), role: "img", "aria-label": t("prApproved") }, h(PrCheckIcon, {}))
							: entry.reviewDecision === "CHANGES_REQUESTED"
								? h("span", { className: "dsh-kanban-pr-review is-changes", title: t("prChangesRequested"), role: "img", "aria-label": t("prChangesRequested") }, h(CloseIcon, { size: 12 }))
								: null,
						age === null
							? null
							: h("span", { className: "dsh-kanban-pr-age", title: ageTitle }, h(PrClockIcon, {}), age.days === 0 ? t("prAgeToday") : age.days + "d"),
						h(
							"span",
							{
								className: "dsh-kanban-pr-comments" + (unresolved > 0 ? " is-hot" : ""),
								title: unresolved > 0 ? t("prUnresolved", { count: String(unresolved) }) : t("prUnresolvedNone"),
							},
							h(PrCommentIcon, {}),
							String(unresolved),
						),
					),
				);
			});
			return h(
				"section",
				{ className: "dsh-kanban-prs", "aria-label": t("prs") },
				h(
					"div",
					{ className: "dsh-kanban-prs-head" },
					h("span", { className: "dsh-kanban-prs-label" }, h(PrIcon, { size: 13 }), t("prs"), h("span", { className: "dsh-kanban-prs-count" }, String(refs.length))),
					h(
						"span",
						{ className: "dsh-kanban-prs-side" },
						updated.length > 0 ? h("span", { className: "dsh-kanban-prs-updated", title: updatedTitle }, updated) : null,
						h(
							"button",
							{
								type: "button",
								className: "dsh-kanban-icon-btn dsh-kanban-prs-refresh" + (busy ? " is-busy" : ""),
								title: t("prRefresh"),
								"aria-label": t("prRefresh"),
								disabled: busy || typeof onRefresh !== "function",
								onClick: onRefresh,
							},
							h(RefreshIcon, { size: 13 }),
						),
					),
				),
				errorKey === null
					? null
					: h(
							"div",
							{ className: "dsh-kanban-prs-note", role: "status" },
							h("span", {}, t(errorKey)),
							stripError === "disabled" || typeof onRefresh !== "function"
								? null
								: h("button", { type: "button", className: "dsh-kanban-btn", onClick: onRefresh }, t("retry")),
						),
				rows,
			);
		}

				function StatusBadge({ status, onClick, t }) {
			const meta = statusOf(status);
			const label = t(meta.label);
			const className = "dsh-kanban-status-btn dsh-kanban-status is-" + meta.id;
			if (typeof onClick !== "function") {
				return h("span", { className }, h("span", { className: "dsh-kanban-dot is-" + meta.id }), label);
			}
			return h(
				"button",
				{ type: "button", className, title: t("cycleStatus"), onClick },
				h("span", { className: "dsh-kanban-dot is-" + meta.id }),
				label,
			);
		}

		/**
		 * One project tile in read mode.
		 * @param {{ project: object, t: Function, onEdit: Function, onToggleTask: Function, onDelete: Function, onCycleStatus: Function, onTitleChange?: Function, onNotesChange?: Function, onEditingChange?: Function, editButtonRef?: Function, prs?: object | null }} props
		 */
		function ProjectCard({ project, t, onEdit, onToggleTask, onDelete, onCycleStatus, onTitleChange, onNotesChange, onEditingChange, editButtonRef, prs }) {
			const [armed, setArmed] = react.useState(false);
			const [prOpen, setPrOpen] = react.useState(false);
			const [prValue, setPrValue] = react.useState("");
			const [prError, setPrError] = react.useState(null);
			const prButtonRef = react.useRef(null);
			const prPopoverRef = react.useRef(null);
			const prInputRef = react.useRef(null);
			react.useEffect(() => {
				if (!armed) return undefined;
				const timer = setTimeout(() => setArmed(false), 2600);
				return () => clearTimeout(timer);
			}, [armed]);
			react.useEffect(() => {
				if (!prOpen) return undefined;
				if (prInputRef.current !== null) prInputRef.current.focus({ preventScroll: true });
				const dismiss = (event) => {
					const inPopover = prPopoverRef.current !== null && prPopoverRef.current.contains(event.target);
					const inButton = prButtonRef.current !== null && prButtonRef.current.contains(event.target);
					if (!inPopover && !inButton) setPrOpen(false);
				};
				document.addEventListener("mousedown", dismiss);
				return () => document.removeEventListener("mousedown", dismiss);
			}, [prOpen]);
			const updated = formatTimestamp(project.updatedAt);
			// Marker comments are invisible in the notes; a tile whose notes are
			// only markers shows its PR strip instead of an empty-notes hint.
			const visibleNotes = stripComments(project.notes).trim();
			// The tile edits its own task rows; without a write-back handler it stays
			// a plain read view.
			const notesEditable = typeof onNotesChange === "function";
			const titleEditable = typeof onTitleChange === "function";
			const hasPrs = prs !== null && prs !== undefined && Array.isArray(prs.refs) && prs.refs.length > 0;
			const closePr = (restoreFocus) => {
				setPrOpen(false);
				setPrError(null);
				if (restoreFocus && prButtonRef.current !== null) prButtonRef.current.focus({ preventScroll: true });
			};
			const submitPr = () => {
				const ref = normalizePrRef(prValue);
				if (ref === null) {
					setPrError(t("prInvalid"));
					return;
				}
				if (parsePrRefs(project.notes).some((item) => item.toLowerCase() === ref.toLowerCase())) {
					setPrError(t("prDuplicate"));
					return;
				}
				setPrValue("");
				onNotesChange(project, appendPrRef(project.notes, ref));
				closePr(true);
			};
			// Project identity leads; linked PR status follows the title and stays
			// ahead of the notes so the card reads from purpose to execution.
			const prStrip = hasPrs
				? h(ProjectPrStrip, {
						refs: prs.refs,
						entries: prs.entries ?? {},
						state: prs.state ?? "idle",
						error: prs.error ?? null,
						fetchedAt: prs.fetchedAt ?? null,
						busy: prs.busy === true,
						now: prs.now ?? Date.now(),
						onRefresh: prs.onRefresh,
						t,
					})
				: null;
			return h(
				"article",
				{ className: "dsh-kanban-card", "data-project-id": project.id, "data-status": project.status },
				h(
					"div",
					{ className: "dsh-kanban-card-head" },
					titleEditable
						? h("input", {
								className: "dsh-kanban-input dsh-kanban-title-input dsh-kanban-card-title",
								type: "text",
								value: project.title,
								maxLength: 200,
								placeholder: t("titlePlaceholder"),
								"aria-label": t("titlePlaceholder"),
								onChange: (event) => onTitleChange(project, event.target.value),
								onBlur: (event) => {
									const title = event.currentTarget.value.trim();
									onTitleChange(project, title.length > 0 ? title : t("untitled"));
								},
								onKeyDown: (event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										event.currentTarget.blur();
									}
								},
							})
						: h("h2", { className: "dsh-kanban-card-title" }, project.title.length > 0 ? project.title : t("untitled")),
					h(
						"div",
						{ className: "dsh-kanban-card-actions" },
						notesEditable
							? h(
									"button",
									{
										ref: prButtonRef,
										type: "button",
										className: "dsh-kanban-icon-btn" + (prOpen ? " is-active" : ""),
										title: t("linkPr"),
										"aria-label": t("linkPr"),
										"aria-expanded": prOpen,
										onClick: () => {
											setPrValue("");
											setPrError(null);
											setPrOpen((open) => !open);
										},
									},
									h(PrIcon, { size: 14 }),
								)
							: null,
						h(
							"button",
							{ ref: editButtonRef, type: "button", className: "dsh-kanban-icon-btn", title: t("edit"), "aria-label": t("edit"), onClick: () => onEdit(project) },
							h(PencilIcon, {}),
						),
						armed
							? h(
									"button",
									{
										type: "button",
										className: "dsh-kanban-btn",
										style: { height: "26px", padding: "0 8px", color: "#dc2626", borderColor: "#dc2626" },
										onClick: () => onDelete(project),
										onBlur: () => setArmed(false),
									},
									t("confirmDelete"),
								)
							: h(
									"button",
									{ type: "button", className: "dsh-kanban-icon-btn is-danger", title: t("delete"), "aria-label": t("delete"), onClick: () => setArmed(true) },
									h(TrashIcon, {}),
								),
						prOpen
							? h(
									"div",
									{ ref: prPopoverRef, className: "dsh-kanban-pr-popover", role: "dialog", "aria-label": t("linkPr") },
									h(
										"form",
										{
											className: "dsh-kanban-pr-form",
											onSubmit: (event) => {
												event.preventDefault();
												submitPr();
											},
										},
										h("input", {
											ref: prInputRef,
											className: "dsh-kanban-input dsh-kanban-pr-input",
											type: "text",
											value: prValue,
											placeholder: t("prInputPlaceholder"),
											"aria-label": t("linkPr"),
											"aria-invalid": prError !== null,
											"aria-describedby": prError !== null ? "pr-error-" + project.id : undefined,
											onChange: (event) => {
												setPrValue(event.target.value);
												setPrError(null);
											},
											onKeyDown: (event) => {
												if (event.key === "Escape") {
													event.preventDefault();
													event.stopPropagation();
													closePr(true);
												} else if (event.key === "Enter") {
													event.preventDefault();
													submitPr();
												}
											},
										}),
										h(
											"button",
											{ type: "submit", className: "dsh-kanban-icon-btn is-save", title: t("linkPr"), "aria-label": t("linkPr") },
											svgIcon(["M5 12l4 4L19 6"], 15),
										),
									),
									prError !== null ? h("div", { className: "dsh-kanban-pr-error", role: "alert", id: "pr-error-" + project.id }, prError) : null,
								)
							: null,
					),
				),
				prStrip,
				visibleNotes.length > 0 || notesEditable
					? h(MarkdownView, {
							text: project.notes,
							projectKey: project.id,
							onToggleTask: (index) => onToggleTask(project, index),
							onChangeNotes: notesEditable ? (notes) => onNotesChange(project, notes) : undefined,
							onEditingChange,
							t,
						})
					: hasPrs
						? null
						: h("div", { className: "dsh-kanban-md-empty" }, t("noNotes")),
				h(
					"div",
					{ className: "dsh-kanban-card-foot" },
					h(StatusBadge, { status: project.status, onClick: () => onCycleStatus(project), t }),
					h("span", { className: "dsh-kanban-meta" }, updated.length > 0 ? t("updated") + " " + updated : ""),
				),
			);
		}

		/**
		 * Project editor: the read card stays in place with an editable title and
		 * task rows. Raw Markdown is secondary; its checkboxes and shortcuts still
		 * update the same draft.
		 * @param {{ initial: object, groups: object[], t: Function, autoFocusTitle?: boolean, onSave: Function, onCancel: Function }} props
		 */
		function ProjectEditor({ initial, groups, t, autoFocusTitle, label, onSave, onCancel }) {
			const [title, setTitleState] = react.useState(initial.title);
			const [notes, setNotesState] = react.useState(initial.notes);
			const [status, setStatus] = react.useState(statusOf(initial.status).id);
			const [group, setGroup] = react.useState(initial.group);
			const [tab, setTab] = react.useState("preview");
			const titleRef = react.useRef(null);
			const textareaRef = react.useRef(null);
			const pendingSelection = react.useRef(null);
			const pendingTitleSelection = react.useRef(null);
			const draftRef = react.useRef({ title: initial.title, notes: initial.notes });
			const historyRef = react.useRef({ past: [], future: [] });

			// Focus the title where the read-mode heading was, without moving the board.
			react.useEffect(() => {
				if (titleRef.current !== null) titleRef.current.focus({ preventScroll: true });
			}, [autoFocusTitle]);

			useIsomorphicLayoutEffect(() => {
				const titlePending = pendingTitleSelection.current;
				pendingTitleSelection.current = null;
				const titleElement = titleRef.current;
				if (titlePending !== null && titleElement !== null) {
					titleElement.focus({ preventScroll: true });
					titleElement.setSelectionRange(titlePending.start, titlePending.end);
				}
				const pending = pendingSelection.current;
				pendingSelection.current = null;
				const element = textareaRef.current;
				if (pending === null || element === null) return;
				element.focus({ preventScroll: true });
				element.setSelectionRange(pending.start, pending.end);
			});

			/** Record one title/notes change; status, group and view state stay outside history. */
			const setDraftField = (field, value, selection) => {
				const current = draftRef.current;
				if (current[field] === value) return;
				const history = historyRef.current;
				history.past.push(current);
				history.future = [];
				draftRef.current = { ...current, [field]: value };
				if (field === "title") {
					if (selection !== undefined) pendingTitleSelection.current = selection;
					setTitleState(value);
				} else {
					if (selection !== undefined) pendingSelection.current = selection;
					setNotesState(value);
				}
			};

			const travelHistory = (direction, element) => {
				const history = historyRef.current;
				const stack = direction === "undo" ? history.past : history.future;
				if (stack.length === 0) return;
				const current = draftRef.current;
				const next = stack.pop();
				if (direction === "undo") history.future.push(current);
				else history.past.push(current);
				draftRef.current = next;
				if (element !== null && typeof element.selectionStart === "number") {
					const value = element === titleRef.current ? next.title : next.notes;
					const selection = {
						start: Math.min(element.selectionStart, value.length),
						end: Math.min(element.selectionEnd, value.length),
					};
					if (element === titleRef.current) pendingTitleSelection.current = selection;
					else if (element === textareaRef.current) pendingSelection.current = selection;
				}
				if (next.title !== current.title) setTitleState(next.title);
				if (next.notes !== current.notes) setNotesState(next.notes);
			};

			/** Apply a { value, start, end } edit, keeping the caret where the edit put it. */
			const applyEdit = (edit) => {
				if (edit === null) return;
				const element = textareaRef.current;
				if (edit.value === notes) {
					if (element !== null) element.setSelectionRange(edit.start, edit.end);
					return;
				}
				setDraftField("notes", edit.value, { start: edit.start, end: edit.end });
			};

			const onNotesKeyDown = (event) => {
				if (event.isComposing) return;
				const element = event.currentTarget;
				const value = notes;
				const start = element.selectionStart;
				const end = element.selectionEnd;
				if (event.key === "Tab") {
					event.preventDefault();
					applyEdit(indentLines(value, start, end, event.shiftKey));
					return;
				}
				if (event.key === "Backspace" && !event.ctrlKey && !event.metaKey && !event.altKey) {
					const edit = backspaceListMarker(value, start, end);
					if (edit !== null) {
						event.preventDefault();
						applyEdit(edit);
					}
					return;
				}
				if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
					const edit = newlineContinuation(value, start, end);
					if (edit !== null) {
						event.preventDefault();
						applyEdit(edit);
					}
					return;
				}
				if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
					event.preventDefault();
					applyEdit(moveLines(value, start, end, event.key === "ArrowUp" ? -1 : 1));
					return;
				}
				if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
				const key = event.key.toLowerCase();
				const mark = key === "b" ? "**" : key === "i" ? "*" : key === "e" ? "`" : null;
				if (mark !== null) {
					event.preventDefault();
					applyEdit(wrapInline(value, start, end, mark));
					return;
				}
				if (key === "k") {
					event.preventDefault();
					applyEdit(linkInline(value, start, end));
				}
			};

			const saveNow = () => onSave({ title: title.trim(), notes, status, group });
			const onKeyDown = (event) => {
				if (event.isComposing) return;
				if (event.key === "Escape") {
					event.preventDefault();
					onCancel();
					return;
				}
				const key = event.key.toLowerCase();
				if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === "z" || (key === "y" && !event.shiftKey))) {
					event.preventDefault();
					travelHistory(key === "y" || event.shiftKey ? "redo" : "undo", event.target);
					return;
				}
				if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && key === "s") {
					event.preventDefault();
					saveNow();
					return;
				}
				if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
					event.preventDefault();
					saveNow();
				}
			};
			const groupOptions = groups.length > 0 ? groups : [{ id: "default", title: t("group") }];
			const groupMeta = groupOptions.find((item) => item.id === group) ?? groupOptions[0];
			const groupLabel = groupMeta.title.length > 0 ? groupMeta.title : t("untitledGroup");

			const linkPr = () => {
				// Insert a marker comment at the caret and select the placeholder ref
				// so typing replaces it directly. Rendered mode appends at the end.
				const element = textareaRef.current;
				const start = element !== null ? element.selectionStart : notes.length;
				const end = element !== null ? element.selectionEnd : notes.length;
				const placeholder = "owner/repo#123";
				const head = "<!-- pr: ";
				const before = notes.slice(0, start);
				const after = notes.slice(end);
				const prefix = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
				const suffix = after.length > 0 && !after.startsWith("\n") ? "\n" : "";
				const selectStart = before.length + prefix.length + head.length;
				pendingSelection.current = { start: selectStart, end: selectStart + placeholder.length };
				setTab("write");
				setDraftField("notes", before + prefix + head + placeholder + " -->" + suffix + after);
			};

			return h(
				"div",
				{
					className: "dsh-kanban-editor",
					role: "form",
					"aria-label": label ?? t("edit"),
					onKeyDown,
				},
				h(
					"div",
					{ className: "dsh-kanban-card-head dsh-kanban-editor-head" },
					h("input", {
						ref: titleRef,
						className: "dsh-kanban-input dsh-kanban-title-input dsh-kanban-card-title",
						type: "text",
						value: title,
						maxLength: 200,
						placeholder: t("titlePlaceholder"),
						"aria-label": t("titlePlaceholder"),
						onChange: (event) => setDraftField("title", event.target.value, { start: event.target.selectionStart, end: event.target.selectionEnd }),
					}),
					h(
						"div",
						{ className: "dsh-kanban-card-actions dsh-kanban-editor-actions" },
						h(
							"button",
							{
								type: "button",
								className: "dsh-kanban-icon-btn" + (tab === "write" ? " is-active" : ""),
								title: t(tab === "write" ? "preview" : "write"),
								"aria-label": t(tab === "write" ? "preview" : "write"),
								"aria-pressed": tab === "write",
								onClick: () => setTab(tab === "write" ? "preview" : "write"),
							},
							h("span", { className: "dsh-kanban-editor-source-icon", "aria-hidden": "true" }, "</>"),
						),
						h(
							"button",
							{ type: "button", className: "dsh-kanban-icon-btn is-save", title: t("save"), "aria-label": t("save"), onClick: saveNow },
							svgIcon(["M5 12l4 4L19 6"], 15),
						),
						h(
							"button",
							{ type: "button", className: "dsh-kanban-icon-btn", title: t("cancel"), "aria-label": t("cancel"), onClick: onCancel },
							h(CloseIcon, {}),
						),
					),
				),
				h(
					"div",
					{ className: "dsh-kanban-editor-body" },
					tab === "write"
						? h("textarea", {
								ref: textareaRef,
								className: "dsh-kanban-textarea",
								value: notes,
								placeholder: t("notesPlaceholder"),
								"aria-label": t("notes"),
								onChange: (event) => setDraftField("notes", event.target.value, { start: event.target.selectionStart, end: event.target.selectionEnd }),
								onKeyDown: onNotesKeyDown,
							})
						: h(MarkdownView, {
								text: notes,
								projectKey: "draft",
								onToggleTask: (index) => setDraftField("notes", toggleTask(notes, index)),
								onChangeNotes: (next) => setDraftField("notes", next),
								onDraftNotes: (next) => setDraftField("notes", next),
								t,
							}),
				),
				h(
					"div",
					{ className: "dsh-kanban-card-foot dsh-kanban-editor-foot" },
					h(
						"div",
						{ className: "dsh-kanban-editor-meta" },
						h(StatusBadge, { status, onClick: () => setStatus(nextInCycle(STATUSES, status).id), t }),
						h(
							"button",
							{
								type: "button",
								className: "dsh-kanban-status-btn dsh-kanban-group-chip",
								title: t("cycleGroup"),
								"aria-label": t("group") + ": " + groupLabel,
								onClick: () => setGroup(nextInCycle(groupOptions, group).id),
							},
							groupLabel,
						),
					),
					h(
						"div",
						{ className: "dsh-kanban-editor-side" },
						h(
							"button",
							{
								type: "button",
								className: "dsh-kanban-icon-btn dsh-kanban-link-pr",
								title: t("linkPrHint"),
								"aria-label": t("linkPr"),
								onClick: linkPr,
							},
							h(PrIcon, { size: 13 }),
						),
						h("span", { className: "dsh-kanban-editor-hint", title: t("editorHint") }, "Ctrl+Enter · " + t("save")),
					),
				),
			);
		}

		/**
		 * One group band: header, fit indicator, and its tiles in measured columns.
		 * @param {{ group: object, projects: object[], mode: string, columns: number, overflow: boolean, t: Function, measure: Function, renderProject: Function, onNewProject: Function, newProjectEditor?: object }} props
		 */
		function GroupSection({ group, projects, mode, columns, overflow, t, measure, renderProject, onNewProject, newProjectEditor }) {
			const contentRef = react.useRef(null);
			useIsomorphicLayoutEffect(() => {
				const element = contentRef.current;
				if (element === null) return undefined;
				if (mode !== "fit") {
					measure(group.id, null);
					return undefined;
				}
				const report = () => measure(group.id, element.offsetHeight);
				const observer = new ResizeObserver(report);
				observer.observe(element);
				report();
				return () => observer.disconnect();
			}, [group.id, mode, columns, projects.length, measure]);
			// Fit groups flow tiles through measured CSS columns; stacked groups
			// wrap them in a grid so a narrow window never stretches one tile
			// across the whole band. `min()` keeps a single track when the band
			// itself is narrower than the tile floor.
			const contentStyle =
				mode === "fit"
					? { columnCount: columns }
					: {
							display: "grid",
							gridTemplateColumns: "repeat(auto-fill, minmax(min(" + String(STACK_COLUMN_WIDTH) + "px, 100%), 1fr))",
							gap: "16px",
							alignItems: "start",
						};
			return h(
				"section",
				{
					className: "dsh-kanban-group",
					"data-group": group.id,
				},
				h(
					"header",
					{ className: "dsh-kanban-group-head" },
					h("span", { className: "dsh-kanban-group-title", title: group.title }, group.title.length > 0 ? group.title : t("untitledGroup")),
					h("span", { className: "dsh-kanban-group-count" }, String(projects.length)),
					overflow ? h("span", { className: "dsh-kanban-group-flag", title: t("groupOverflow"), "aria-label": t("groupOverflow") }, "↕") : null,
					h(
						"button",
						{
							type: "button",
							className: "dsh-kanban-group-add",
							title: t("newProject"),
							"aria-label": t("newProject") + " — " + group.title,
							onClick: () => onNewProject(group.id),
						},
						h(PlusIcon, { size: 13 }),
					),
				),
				h("div", { className: "dsh-kanban-group-content" + (mode === "fit" ? "" : " is-stack"), ref: contentRef, style: contentStyle, "data-group-content": group.id },
					newProjectEditor ?? null,
					projects.map((project) => renderProject(project)),
				),
			);
		}

		function GroupsPopover({ groups, t, onChange, onClose }) {
			const update = (index, patch) => onChange(groups.map((group, groupIndex) => (groupIndex === index ? { ...group, ...patch } : group)));
			return h(
				"div",
				{ className: "dsh-kanban-popover-backdrop", onMouseDown: onClose },
				h(
					"div",
					{ className: "dsh-kanban-popover", onMouseDown: (event) => event.stopPropagation(), role: "dialog", "aria-label": t("groups") },
					h(
						"div",
						{ className: "dsh-kanban-popover-head" },
						h("span", {}, t("groups")),
						h("button", { type: "button", className: "dsh-kanban-icon-btn", onClick: onClose, "aria-label": t("cancel") }, h(CloseIcon, {})),
					),
					groups.map((group, index) =>
						h(
							"div",
							{ className: "dsh-kanban-popover-row", key: group.id },
							h("input", {
								className: "dsh-kanban-input",
								type: "text",
								value: group.title,
								maxLength: MAX_GROUP_TITLE,
								placeholder: t("untitledGroup"),
								"aria-label": t("group"),
								onChange: (event) => update(index, { title: event.target.value }),
							}),
							h(
								"button",
								{ type: "button", className: "dsh-kanban-icon-btn is-danger", disabled: groups.length <= 1, onClick: () => onChange(groups.filter((item) => item.id !== group.id)), "aria-label": t("delete") },
								h(TrashIcon, { size: 14 }),
							),
						),
					),
					h(
						"div",
						{ className: "dsh-kanban-popover-foot" },
						h("span", { className: "dsh-kanban-save" }, t("groupColumnsAuto")),
						h(
							"button",
							{
								type: "button",
								className: "dsh-kanban-btn",
								onClick: () => onChange(groups.concat([{ id: newGroupId(), title: t("newGroup") }])),
							},
							h(PlusIcon, { size: 13 }),
							t("addGroup"),
						),
					),
				),
			);
		}

				function saveLabel(state, t) {
			if (state === "saving") return t("saving");
			if (state === "saved") return t("saved");
			if (state === "error") return t("saveFailed");
			return "";
		}

		/**
		 * The full-page board rendered in the `main` slot's keyed entry.
		 * @param {{ clientCtx: object, t: Function }} props
		 */
		function KanbanPage({ clientCtx, t }) {
			const [loadState, setLoadState] = react.useState("loading");
			const [loadError, setLoadError] = react.useState("");
			const [board, setBoard] = react.useState(() => normalizeBoard({}));
			const [recovered, setRecovered] = react.useState(false);
			const [hostOutdated, setHostOutdated] = react.useState(false);
			const [filter, setFilter] = react.useState("all");
			const [editor, setEditor] = react.useState(null);
			// Open task-row editors on the tiles: they pause the column auto-fit so
			// the tile being typed in never jumps while the layout height changes.
			const [inlineEditing, setInlineEditing] = react.useState(0);
			const [groupsOpen, setGroupsOpen] = react.useState(false);
			const [saveState, setSaveState] = react.useState("idle");
			const [viewport, setViewport] = react.useState({ width: 0, height: 0 });
			const [heights, setHeights] = react.useState({});
			const [columns, setColumns] = react.useState({});
			const saveTimer = react.useRef(null);
			const pendingPayload = react.useRef(null);
			const saving = react.useRef(false);
			const saveSequence = react.useRef(0);
			const viewportRef = react.useRef(null);
			const heightsRef = react.useRef({});
			const passesRef = react.useRef({});
			const boardRef = react.useRef(board);
			boardRef.current = board;
			const editButtonRefs = react.useRef(new Map());
			const restoreEditFocus = react.useRef(null);

			// The editor replaces its card, so its original edit button unmounts.
			// Focus the replacement only after the read card has rendered again.
			react.useEffect(() => {
				if (editor !== null || restoreEditFocus.current === null) return;
				const projectId = restoreEditFocus.current;
				restoreEditFocus.current = null;
				const button = editButtonRefs.current.get(projectId);
				if (button !== undefined) button.focus({ preventScroll: true });
			}, [editor]);

			// Linked pull requests: one batched fetch for the whole board, a
			// 2-hour auto-refresh, and a force-refresh per project tile.
			const [prEntries, setPrEntries] = react.useState({});
			const [prState, setPrState] = react.useState("idle");
			const [prError, setPrError] = react.useState(null);
			const [prFetchedAt, setPrFetchedAt] = react.useState(null);
			// The host serves cached statuses and refreshes stale ones behind the
			// response; this flips the strip's spinner and drives the poll below.
			const [prRefreshing, setPrRefreshing] = react.useState(false);
			const [prBusyRefs, setPrBusyRefs] = react.useState(() => new Set());
			const [prNow, setPrNow] = react.useState(() => Date.now());
			const prRequestRef = react.useRef(0);
			const prAllRefsRef = react.useRef([]);

			const load = react.useCallback(async () => {
				setLoadState("loading");
				setLoadError("");
				try {
					const response = await fetch(BOARD_ENDPOINT, { headers: { accept: "application/json" }, cache: "no-store" });
					const payload = await response.json().catch(() => null);
					if (!response.ok || payload === null || payload.ok !== true) throw new Error(payload?.error ?? `HTTP ${response.status}`);
					const mirror = readMirror();
					const resolved = resolveLoadedBoard(payload, mirror);
					const migrateMirror = (mirrorBoard) => {
						void fetch(BOARD_ENDPOINT, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(mirrorBoard),
						})
							.then((response) => response.json())
							.then((result) => {
								if (Number(result && result.board && result.board.version) >= BOARD_VERSION) {
									clearMirror();
									setHostOutdated(false);
								}
								// The host may have cleared stale done projects since
								// this mirror was written; never show those again.
								const stored = Array.isArray(result?.board?.projects) ? result.board.projects : null;
								if (stored !== null) {
									setBoard((previous) => dropArchivedProjects(previous, mirrorBoard.projects, stored));
								}
							})
							.catch(() => {});
					};
					setBoard(resolved.board);
					setHostOutdated(resolved.hostOutdated);
					if (resolved.migrateMirror && mirror !== null) {
						writeMirror(resolved.board);
						migrateMirror(resolved.board);
					} else if (!resolved.hostOutdated) {
						clearMirror();
					}
					setRecovered(payload.recovered === true);
					setLoadState("ready");
				} catch (error) {
					setLoadError(error instanceof Error ? error.message : String(error));
					setLoadState("error");
				}
			}, []);

			react.useEffect(() => {
				load();
			}, [load]);

			react.useEffect(() => {
				const element = viewportRef.current;
				if (element === null) return undefined;
				const report = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
				const observer = new ResizeObserver(report);
				observer.observe(element);
				report();
				return () => observer.disconnect();
			}, []);

			const writeBoard = react.useCallback(async (payload, keepalive) => {
				const sequence = ++saveSequence.current;
				try {
					const response = await fetch(BOARD_ENDPOINT, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(payload),
						keepalive,
					});
					const result = await response.json().catch(() => null);
					if (!response.ok || result === null || result.ok !== true) throw new Error(result?.error ?? `HTTP ${response.status}`);
					const storedVersion = Number(result.board?.version) || 1;
					if (storedVersion >= BOARD_VERSION) {
						setHostOutdated(false);
						clearMirror();
					} else {
						setHostOutdated(true);
					}
					// The host's tidy-up clears stale `done` projects and
					// rejects them on write. Drop exactly those from the open board,
					// never projects the user added after this payload was queued.
					const sent = Array.isArray(payload?.projects) ? payload.projects : [];
					const stored = Array.isArray(result.board?.projects) ? result.board.projects : null;
					if (stored !== null) setBoard((previous) => dropArchivedProjects(previous, sent, stored));
					if (sequence === saveSequence.current) setSaveState("saved");
				} catch {
					if (sequence === saveSequence.current) setSaveState("error");
				}
			}, []);

			const pumpWrites = react.useCallback(async () => {
				if (saving.current) return;
				saving.current = true;
				try {
					while (pendingPayload.current !== null) {
						const payload = pendingPayload.current;
						pendingPayload.current = null;
						await writeBoard(payload, false);
					}
				} finally {
					saving.current = false;
				}
			}, [writeBoard]);

			const commit = react.useCallback(
				(nextBoard) => {
					const normalized = normalizeBoard(nextBoard);
					setBoard(normalized);
					writeMirror(normalized);
					setSaveState("saving");
					pendingPayload.current = normalized;
					if (saveTimer.current !== null) clearTimeout(saveTimer.current);
					saveTimer.current = setTimeout(() => {
						saveTimer.current = null;
						void pumpWrites();
					}, SAVE_DEBOUNCE_MS);
				},
				[pumpWrites],
			);

			react.useEffect(
				() => () => {
					if (saveTimer.current !== null) {
						clearTimeout(saveTimer.current);
						saveTimer.current = null;
					}
					const payload = pendingPayload.current;
					if (payload !== null) {
						pendingPayload.current = null;
						if (saving.current) pendingPayload.current = payload;
						else void writeBoard(payload, true);
					}
				},
				[writeBoard],
			);

			const measure = react.useCallback((groupId, height) => {
				const next = { ...heightsRef.current };
				if (height === null) delete next[groupId];
				else next[groupId] = height;
				const previous = heightsRef.current;
				const same = Object.keys(next).length === Object.keys(previous).length && Object.keys(next).every((key) => next[key] === previous[key]);
				if (same) return;
				heightsRef.current = next;
				setHeights(next);
			}, []);

			const entries = react.useMemo(() => {
				const visible = filterByStatus(board.projects, filter);
				// An open editor keeps its project on the board even when the active
				// filter would hide it, so switching filters never discards a draft.
				if (editor !== null && editor.projectId !== null && !visible.some((project) => project.id === editor.projectId)) {
					const edited = board.projects.find((project) => project.id === editor.projectId);
					if (edited !== undefined) visible.push(edited);
				}
				return board.groups.map((group) => ({
					group,
					projects: visible.filter((project) => project.group === group.id),
				}));
			}, [board, filter, editor]);

			const renderedGroups = react.useMemo(
				() =>
					entries.filter(
						(entry) =>
							entry.projects.length > 0 ||
							// A brand-new project's editor still needs its group band.
							(editor !== null && editor.projectId === null && editor.groupId === entry.group.id),
					),
				[entries, editor],
			);

			const fitMode = renderedGroups.length > 0 && viewport.width >= FIT_BREAKPOINT;
			const mode = fitMode ? "fit" : "stack";
			const availableHeight = Math.max(140, viewport.height - GROUP_HEAD_ALLOWANCE);
			// Side-by-side columns that still leave each column readable. The
			// per-group counts are derived from content height, never configured.
			const maxTotalColumns = Math.max(
				1,
				Math.floor(
					Math.max(0, viewport.width - Math.max(0, renderedGroups.length - 1) * 16) / MIN_COLUMN_WIDTH,
				),
			);
			const groupColumn = (groupId) => columns[groupId] ?? 1;
			const overflowing = react.useMemo(() => {
				const flagged = new Set();
				if (mode !== "fit") return flagged;
				for (const entry of renderedGroups) {
					const height = heights[entry.group.id];
					if (height !== undefined && height > availableHeight + 2) flagged.add(entry.group.id);
				}
				return flagged;
			}, [mode, renderedGroups, heights, availableHeight]);

			// A layout change (window, group set, content, filter) starts a fresh
			// adjustment budget for every group.
			react.useEffect(() => {
				passesRef.current = {};
			}, [mode, availableHeight, maxTotalColumns, board.groups, board.projects, filter]);

			// Choose each group's column count from its measured content height, then
			// keep the sum within the width budget so every column stays readable.
			react.useEffect(() => {
				// Columns stay still while an editor is open so the tile being typed
				// in never jumps between columns mid-edit; they readjust on close.
				if (mode !== "fit" || editor !== null || inlineEditing > 0) return;
				setColumns((previous) => {
					const desired = {};
					let changed = false;
					for (const entry of renderedGroups) {
						const group = entry.group;
						const height = heights[group.id];
						const current = previous[group.id] ?? 1;
						desired[group.id] = current;
						if (height === undefined) continue;
						const passes = passesRef.current[group.id] ?? 0;
						if (passes >= 10) continue;
						const target = fitColumns(current, height, availableHeight, MAX_AUTO_COLUMNS);
						if (target !== current) {
							desired[group.id] = target;
							passesRef.current[group.id] = passes + 1;
							changed = true;
						}
					}
					const capped = allocateColumns(desired, maxTotalColumns);
					for (const entry of renderedGroups) {
						const id = entry.group.id;
						if ((previous[id] ?? 1) !== capped[id]) changed = true;
					}
					return changed ? capped : previous;
				});
			}, [heights, availableHeight, maxTotalColumns, mode, renderedGroups, editor, inlineEditing]);

			const openNew = (groupId) => {
				const fallback = board.groups[0];
				setGroupsOpen(false);
				setEditor({ projectId: null, groupId: groupId ?? (fallback && fallback.id) ?? "work" });
			};

			const openEdit = (project) => {
				setEditor({ projectId: project.id, groupId: project.group });
			};

			const toggleProjectTask = (project, taskIndex) => {
				const notes = toggleTask(project.notes, taskIndex);
				if (notes === project.notes) return;
				commit({
					...board,
					projects: board.projects.map((item) => (item.id === project.id ? { ...item, notes, updatedAt: new Date().toISOString() } : item)),
				});
			};

			// Task rows are edited straight on the tile; each commit is a normal board
			// change, so it saves through the same debounced write as every other edit.
			const setProjectNotes = (project, notes) => {
				if (notes === project.notes) return;
				commit({
					...board,
					projects: board.projects.map((item) => (item.id === project.id ? { ...item, notes, updatedAt: new Date().toISOString() } : item)),
				});
			};

			const setProjectTitle = (project, title) => {
				if (title === project.title) return;
				commit({
					...board,
					projects: board.projects.map((item) => (item.id === project.id ? { ...item, title, updatedAt: new Date().toISOString() } : item)),
				});
			};

			const reportInlineEdit = react.useCallback((editing) => {
				setInlineEditing((count) => Math.max(0, count + (editing ? 1 : -1)));
			}, []);

			const closeEditor = () => {
				if (editor !== null && editor.projectId !== null) restoreEditFocus.current = editor.projectId;
				setEditor(null);
			};

			const saveEditor = (values) => {
				if (editor === null) return;
				const groups = board.groups;
				const group = groups.some((item) => item.id === values.group) ? values.group : groups[0].id;
				const now = new Date().toISOString();
				const title = values.title.length > 0 ? values.title : t("untitled");
				if (editor.projectId === null) {
					const project = { id: newId(), title, notes: values.notes, status: values.status, group, createdAt: now, updatedAt: now };
					commit({ ...board, projects: [project, ...board.projects] });
				} else {
					commit({
						...board,
						projects: board.projects.map((project) =>
							project.id === editor.projectId
								? { ...project, title, notes: values.notes, status: values.status, group, updatedAt: now }
								: project,
						),
					});
				}
				closeEditor();
			};

			const deleteProject = (project) => {
				commit({ ...board, projects: board.projects.filter((item) => item.id !== project.id) });
				setEditor((current) => (current !== null && current.projectId === project.id ? null : current));
			};

			const cycleStatus = (project) => {
				const next = nextInCycle(STATUSES, project.status);
				commit({
					...board,
					projects: board.projects.map((item) => (item.id === project.id ? { ...item, status: next.id, updatedAt: new Date().toISOString() } : item)),
				});
			};

			const updateGroups = (nextGroups) => {
				const groups = normalizeGroups(nextGroups);
				const groupIds = new Set(groups.map((group) => group.id));
				const fallback = groupIds.has("others") ? "others" : groups[0].id;
				const projects = board.projects.map((project) => (groupIds.has(project.group) ? project : { ...project, group: fallback }));
				setEditor((current) => {
					if (current === null) return current;
					return groupIds.has(current.groupId) ? current : { ...current, groupId: fallback };
				});
				commit({ ...board, groups, projects });
			};

			const editorProject =
				editor !== null && editor.projectId !== null ? board.projects.find((project) => project.id === editor.projectId) : undefined;
			const editorNode =
				editor === null
					? null
					: h(ProjectEditor, {
							key: editor.projectId ?? "new",
							initial:
								editorProject === undefined
									? { title: "", notes: "", status: "idea", group: editor.groupId }
									: {
											title: editorProject.title,
											notes: editorProject.notes,
											status: editorProject.status,
											group: editorProject.group,
										},
							groups: board.groups,
							t,
							autoFocusTitle: editor.projectId === null,
							label: editor.projectId === null ? t("newProject") : t("edit"),
							onSave: saveEditor,
							onCancel: closeEditor,
						});

			// PR refs per project, parsed from the marker comments in the notes.
			const projectRefs = react.useMemo(() => {
				const map = {};
				for (const project of board.projects) {
					const refs = parsePrRefs(project.notes);
					if (refs.length > 0) map[project.id] = refs;
				}
				return map;
			}, [board.projects]);
			const allPrRefs = react.useMemo(() => {
				const seen = new Set();
				const refs = [];
				for (const list of Object.values(projectRefs)) {
					for (const ref of list) {
						const key = ref.toLowerCase();
						if (seen.has(key)) continue;
						seen.add(key);
						refs.push(ref);
						if (refs.length >= MAX_PRS_TOTAL) return refs;
					}
				}
				return refs;
			}, [projectRefs]);
			const prRefsKey = allPrRefs.join(",");
			prAllRefsRef.current = allPrRefs;

			const loadPrs = react.useCallback(async (refs, force) => {
				if (refs.length === 0) return;
				const request = ++prRequestRef.current;
				const keys = refs.map((ref) => ref.toLowerCase());
				if (force) setPrBusyRefs((previous) => new Set([...previous, ...keys]));
				else setPrState((previous) => (previous === "ready" || previous === "error" ? previous : "loading"));
				try {
					const response = await fetch(PRS_ENDPOINT + "?refs=" + encodeURIComponent(refs.join(",")) + (force ? "&force=1" : ""), {
						headers: { accept: "application/json" },
						cache: "no-store",
					});
					const payload = await response.json().catch(() => null);
					if (request !== prRequestRef.current) return;
					if (!response.ok || payload === null || payload.ok !== true) {
						setPrError(payload?.error ?? "load-failed");
						setPrState("error");
						setPrRefreshing(false);
						return;
					}
					setPrEntries((previous) => {
						const next = { ...previous };
						for (const entry of Array.isArray(payload.prs) ? payload.prs : []) {
							if (entry !== null && typeof entry === "object" && typeof entry.ref === "string") next[entry.ref.toLowerCase()] = entry;
						}
						return next;
					});
					setPrError(null);
					setPrState("ready");
					setPrRefreshing(payload.refreshing === true);
					setPrFetchedAt(typeof payload.fetchedAt === "string" ? payload.fetchedAt : new Date().toISOString());
					setPrNow(Date.now());
				} catch {
					if (request !== prRequestRef.current) return;
					setPrError("load-failed");
					setPrState("error");
					setPrRefreshing(false);
				} finally {
					if (force) {
						setPrBusyRefs((previous) => {
							const next = new Set(previous);
							for (const key of keys) next.delete(key);
							return next;
						});
					}
				}
			}, []);

			// Fetch when the linked set changes: board load, marker edits, deletes.
			react.useEffect(() => {
				if (allPrRefs.length === 0) {
					prRequestRef.current += 1;
					setPrEntries({});
					setPrState("idle");
					setPrError(null);
					setPrRefreshing(false);
					setPrFetchedAt(null);
					return;
				}
				void loadPrs(allPrRefs, false);
				// prRefsKey fully determines allPrRefs; loadPrs is stable.
			}, [prRefsKey, loadPrs]);

			// The 2-hour auto-refresh while the board is open. Refresh on demand
			// stays with each tile's button; nothing else re-fetches.
			react.useEffect(() => {
				if (prRefsKey.length === 0) return undefined;
				const timer = setInterval(() => void loadPrs(prAllRefsRef.current, false), PR_REFRESH_MS);
				return () => clearInterval(timer);
			}, [prRefsKey, loadPrs]);

			// The host serves cached statuses instantly and refreshes stale ones
			// behind the response; poll until that pass settles so the tiles pick
			// up the newer numbers without a manual click.
			react.useEffect(() => {
				if (!prRefreshing || prRefsKey.length === 0) return undefined;
				const timer = setInterval(() => void loadPrs(prAllRefsRef.current, false), PR_REFRESH_POLL_MS);
				return () => clearInterval(timer);
			}, [prRefreshing, prRefsKey, loadPrs]);

			// Minute tick for relative labels; only runs while PRs are linked.
			react.useEffect(() => {
				if (prRefsKey.length === 0) return undefined;
				const timer = setInterval(() => setPrNow(Date.now()), PR_TICK_MS);
				return () => clearInterval(timer);
			}, [prRefsKey]);

			const refreshProjectPrs = (project) => {
				const refs = projectRefs[project.id];
				if (refs !== undefined && refs.length > 0) void loadPrs(refs, true);
			};

			// In-place editing: the open editor replaces its own tile, so the board
			// stays visible and the draft sits exactly where the card was.
			const renderProject = (project) =>
				editor !== null && editor.projectId === project.id
					? editorNode
					: h(ProjectCard, {
							key: project.id,
							project,
							t,
							onEdit: openEdit,
							onToggleTask: toggleProjectTask,
							onTitleChange: setProjectTitle,
							onNotesChange: setProjectNotes,
							onEditingChange: reportInlineEdit,
							editButtonRef: (node) => {
								if (node === null) editButtonRefs.current.delete(project.id);
								else editButtonRefs.current.set(project.id, node);
							},
							onDelete: deleteProject,
							onCycleStatus: cycleStatus,
							prs:
								projectRefs[project.id] === undefined
									? null
									: {
											refs: projectRefs[project.id],
											entries: prEntries,
											state: prState,
											error: prError,
											fetchedAt: prFetchedAt,
											busy: prRefreshing || projectRefs[project.id].some((ref) => prBusyRefs.has(ref.toLowerCase())),
											now: prNow,
											onRefresh: () => refreshProjectPrs(project),
										},
						});

			const countLabel = projectCountLabel(board.projects.length, t);
			const filters = [{ id: "all", label: t("all") }].concat(STATUSES.map((status) => ({ id: status.id, label: t(status.label) })));

			const groupsNode =
				loadState === "loading"
					? h("div", { className: "dsh-kanban-loading" }, "…")
					: board.projects.length === 0 && editor === null
						? h(
								"div",
								{ className: "dsh-kanban-empty" },
								h("h2", {}, t("emptyTitle")),
								h("p", {}, t("emptyHint")),
								h("button", { type: "button", className: "dsh-kanban-btn dsh-kanban-btn-primary", onClick: () => openNew(null) }, h(PlusIcon, {}), t("newProject")),
							)
						: renderedGroups.length === 0
							? h(
									"div",
									{ className: "dsh-kanban-empty" },
									h("p", {}, t("emptyFiltered")),
									h("button", { type: "button", className: "dsh-kanban-btn", onClick: () => setFilter("all") }, t("all")),
								)
							: h(
									"div",
									{
										className: mode === "fit" ? "dsh-kanban-groups-row" : "dsh-kanban-groups-stack",
										"data-mode": mode,
										style:
											mode === "fit"
												? {
														display: "grid",
														gridTemplateColumns: renderedGroups
															.map((entry) => groupTrack(groupColumn(entry.group.id)))
															.join(" "),
														gap: "16px",
														alignItems: "start",
													}
												: undefined,
									},
									renderedGroups.map((entry) =>
										h(GroupSection, {
											key: entry.group.id,
											group: entry.group,
											projects: entry.projects,
											mode,
											columns: groupColumn(entry.group.id),
											overflow: overflowing.has(entry.group.id),
											t,
											measure,
											renderProject,
											onNewProject: openNew,
											newProjectEditor:
												editor !== null && editor.projectId === null && editor.groupId === entry.group.id ? editorNode : null,
										}),
									),
								);

			return h(
				"div",
				{ className: "dsh-kanban-root" },
				h(
					"header",
					{ className: "dsh-kanban-header" },
					h(
						"div",
						{ className: "dsh-kanban-heading" },
						h("h1", { className: "dsh-kanban-title" }, t("title"), h("span", { className: "dsh-kanban-count" }, countLabel)),
							),
					h(
						"div",
						{ className: "dsh-kanban-header-actions" },
						h("span", { className: "dsh-kanban-save" + (saveState === "error" ? " is-error" : "") }, saveLabel(saveState, t)),
						h("button", { type: "button", className: "dsh-kanban-btn", onClick: () => setGroupsOpen(true) }, t("groups")),
						h("button", { type: "button", className: "dsh-kanban-btn dsh-kanban-btn-primary", onClick: () => openNew(null) }, h(PlusIcon, {}), t("newProject")),
					),
				),
				hostOutdated
					? h("div", { className: "dsh-kanban-banner" }, h("span", {}, t("restartHost")))
					: null,
				loadState === "error"
					? h(
							"div",
							{ className: "dsh-kanban-banner is-error" },
							h("span", {}, t("loadFailed") + (loadError.length > 0 ? " (" + loadError + ")" : "")),
							h("button", { type: "button", className: "dsh-kanban-btn", onClick: load }, h(RefreshIcon, {}), t("retry")),
						)
					: null,
				recovered
					? h(
							"div",
							{ className: "dsh-kanban-banner" },
							h("span", {}, t("recovered")),
							h("button", { type: "button", className: "dsh-kanban-icon-btn", onClick: () => setRecovered(false), "aria-label": t("cancel") }, "×"),
						)
					: null,
				h(
					"div",
					{ className: "dsh-kanban-filters", role: "group", "aria-label": t("filterLabel") },
					filters.map((item) =>
						h(
							"button",
							{
								key: item.id,
								type: "button",
								className: "dsh-kanban-chip",
								"aria-pressed": filter === item.id,
								onClick: () => setFilter(item.id),
							},
							item.id === "all" ? null : h("span", { className: "dsh-kanban-dot is-" + item.id }),
							item.label,
						),
					),
				),
				h("div", { className: "dsh-kanban-scroll", ref: viewportRef }, groupsNode),
				groupsOpen ? h(GroupsPopover, { groups: board.groups, t, onChange: updateGroups, onClose: () => setGroupsOpen(false) }) : null,
			);
		}

		/** Sidebar panel id: also the `main` slot key that shows this page. */
		const WEEKLY_PANEL_ID = "weekly-snapshot";
		/** Locale namespace owned by this plugin. */
		const WEEKLY_NS = "weekly-snapshot";
		/** Read-only route registered by index.js. */
		const WEEKLY_ENDPOINT = "/dsh-kanban/api/weekly";
		const WEEKLY_GITHUB_ENDPOINT = "/dsh-kanban/api/github";
		const WEEKLY_REVEAL_ENDPOINT = "/dsh-kanban/api/reveal";
		const THIS_WEEK_ENDPOINT = "/dsh-kanban/api/this-week";
		const WEEKLY_STYLE_ID = "dsh-weekly-snapshot/styles.css";

		// ------------------------------------------------------------------
		// Seed: the snapshot content this page starts with. It is the last
		// known good view, replaced by the newest weekly/*.md file on load.
		// ------------------------------------------------------------------
		const WEEKLY_SEED_FINISHED = [
			{ title: "回顾 950 训练营课件，特别是工具链相关的知识", group: "Learn", date: "2026-11-13" },
			{ title: "GLM-5.3-Flash RP3 出口性能测定", group: "Work", date: "2026-11-13" },
			{ title: "RP3 kernel NPU算子优化", group: "Work", date: "2026-11-13" },
		];
		const WEEKLY_SEED_GROUPS = new Map(WEEKLY_SEED_FINISHED.map((entry) => [entry.title, entry.group]));

		/** @returns {object} a fresh copy of the page's initial snapshot. */
		function weeklySeedData() {
			return {
				week: "2026-W46",
				start: "2026-11-09",
				end: "2026-11-15",
				generated: "2026-11-16 14:14 Asia/Shanghai",
				board: { total: 13, idea: 2, active: 2, paused: 6, done: 3 },
				counts: { finished: 3, new: 0, touched: 11 },
				finished: WEEKLY_SEED_FINISHED.map((entry) => ({ ...entry })),
				inProgress: [],
				weeks: ["2026-W45", "2026-W46"],
				previous: {
					week: "2026-W45",
					board: { total: 16, idea: 2, active: 11, paused: 0, done: null },
					counts: { finished: 4, new: 17, touched: 16 },
				},
				source: { file: "2026-W46.md", saved: true },
			};
		}

		// ------------------------------------------------------------------
		// Locale
		// ------------------------------------------------------------------
		const WEEKLY_DICTIONARIES = {
			en: {
				panel: "Weekly",
				panelThisWeek: "This week",
				thisWeekLoading: "Reading this week…",
				thisWeekFailed: "Could not read the board.",
				pageTitle: "Weekly kanban snapshot",
				refresh: "Refresh",
				refreshing: "Refreshing…",
				previousWeek: "Previous week",
				nextWeek: "Next week",
				generated: "Generated {time}",
				openLocation: "Open location",
				opening: "Opening…",
				openFailed: "Could not open the report location.",
				projects: "projects",
				statusIdea: "Idea",
				statusActive: "Active",
				statusPaused: "Paused",
				statusDone: "Done",
				summary: "Week summary",
				changes: "Changed this week",
				changeFinished: "Finished",
				changeNew: "New",
				thisWeek: "This week",
				lastWeek: "Last week",
				boardAria: "Board: {total} projects — {idea} idea, {active} active, {paused} paused, {done} done",
				inProgress: "In progress",
				code: "Code",
				taskProgress: "{done}/{total} done",
				taskDoneLabel: "done",
				staleDays: "{days} days quiet",
				linkedWork: "Linked",
				commitsValue: "{count} commits",
				commitOne: "{count} commit",
				prValue: "{count} PRs",
				prOne: "{count} PR",
				reviewsValue: "{count} reviews",
				reviewOne: "{count} review",
				weekChartAria: "Code activity for {start} → {end}: {count} contributions",
				loadFailed: "Could not read the latest weekly snapshot. Showing the last saved view.",
				noSnapshot: "No weekly snapshot was found in this workspace. Showing the last saved view.",
				noWorkspace: "Could not find the weekly snapshot folder. Showing the last saved view.",
				unreadable: "The newest weekly snapshot could not be read. Showing the last saved view.",
				retry: "Retry",
				weeksAgo: "{count} weeks ago",
				metricCommits: "Commits",
				metricPrs: "PRs",
				metricReviews: "Reviews",
				githubCommunities: "Public communities",
				githubThisWeek: "This week",
				githubNoCommunity: "No public community contributions this week.",
				githubCell: "{count} contributions on {date}",
				githubLoading: "Reading GitHub contributions…",
				githubMissing: "The gh CLI was not found. Install GitHub CLI and run gh auth login to fill the code band.",
				githubUnauthenticated: "gh is not signed in. Run gh auth login to see the code band.",
				githubFailed: "Could not read GitHub contributions.",
				githubDisabled: "GitHub contributions are turned off for this plugin.",
				weekdayMon: "Mon",
				weekdayTue: "Tue",
				weekdayWed: "Wed",
				weekdayThu: "Thu",
				weekdayFri: "Fri",
				weekdaySat: "Sat",
				weekdaySun: "Sun",
			},
			zh: {
				panel: "周报",
				panelThisWeek: "本周",
				thisWeekLoading: "正在读取本周…",
				thisWeekFailed: "无法读取看板。",
				pageTitle: "每周看板快照",
				refresh: "刷新",
				refreshing: "正在刷新…",
				previousWeek: "上一周",
				nextWeek: "下一周",
				generated: "生成于 {time}",
				openLocation: "打开位置",
				opening: "打开中…",
				openFailed: "无法打开周报位置。",
				projects: "个项目",
				statusIdea: "想法",
				statusActive: "进行中",
				statusPaused: "已暂停",
				statusDone: "已完成",
				summary: "本周概览",
				changes: "本周变化",
				changeFinished: "完成",
				changeNew: "新增",
				thisWeek: "本周",
				lastWeek: "上周",
				boardAria: "看板：{total} 个项目，{idea} 想法，{active} 进行中，{paused} 暂停，{done} 完成",
				inProgress: "在推进",
				code: "代码",
				taskProgress: "{done}/{total} 已完成",
				taskDoneLabel: "已完成",
				staleDays: "{days} 天未动",
				linkedWork: "关联",
				commitsValue: "{count} 次提交",
				commitOne: "{count} 次提交",
				prValue: "{count} 个 PR",
				prOne: "{count} 个 PR",
				reviewsValue: "{count} 次评审",
				reviewOne: "{count} 次评审",
				weekChartAria: "本周（{start} → {end}）代码活动：共 {count} 次贡献",
				loadFailed: "无法读取最新的每周快照，正在显示上次保存的视图。",
				noSnapshot: "此工作区的 weekly/ 中没有快照文件，正在显示上次保存的视图。",
				noWorkspace: "找不到包含 weekly/ 的工作区，正在显示上次保存的视图。",
				unreadable: "最新的每周快照格式无法识别，正在显示上次保存的视图。",
				retry: "重试",
				weeksAgo: "{count} 周前",
				metricCommits: "提交",
				metricPrs: "PR",
				metricReviews: "评审",
				githubCommunities: "公开社区",
				githubThisWeek: "本周",
				githubNoCommunity: "本周没有公开社区的贡献。",
				githubCell: "{date} 有 {count} 次贡献",
				githubLoading: "正在读取 GitHub 贡献…",
				githubMissing: "未找到 gh CLI。安装 GitHub CLI 并运行 gh auth login 后即可显示代码活动。",
				githubUnauthenticated: "gh 尚未登录。运行 gh auth login 后即可显示代码活动。",
				githubFailed: "读取 GitHub 贡献失败。",
				githubDisabled: "此插件的 GitHub 贡献面板已关闭。",
				weekdayMon: "一",
				weekdayTue: "二",
				weekdayWed: "三",
				weekdayThu: "四",
				weekdayFri: "五",
				weekdaySat: "六",
				weekdaySun: "日",
			},
		};

		// ------------------------------------------------------------------
		// Styles: host theme tokens, plugin-prefixed classes.
		// ------------------------------------------------------------------
		const WEEKLY_CSS = `.dsh-weekly-root {
  height: 100%;
  min-height: 0;
  overflow: auto;
  box-sizing: border-box;
  padding: 30px 36px 64px;
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 14px;
  line-height: 1.55;
}
.dsh-weekly-inner { max-width: 960px; margin: 0 auto; }
.dsh-weekly-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

/* Masthead: the week is the page's name, so it is the only large type. */
.dsh-weekly-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; }
.dsh-weekly-heading { min-width: 0; }
.dsh-weekly-title {
  margin: 0;
  font-size: 32px;
  line-height: 1.05;
  font-weight: 680;
  letter-spacing: -0.035em;
  font-variant-numeric: tabular-nums;
}
.dsh-weekly-range { margin-top: 8px; font-size: 13.5px; color: var(--dsw-alias-label-secondary, #6b7280); font-variant-numeric: tabular-nums; }
.dsh-weekly-meta { margin-top: 5px; font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8b949e); overflow-wrap: anywhere; }
.dsh-weekly-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: none;
  height: 32px;
  padding: 0 12px 2px;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.14));
  border-radius: 8px;
  background: var(--dsw-alias-button-elevated-fill, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.dsh-weekly-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06)); }
.dsh-weekly-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6)); outline-offset: 1px; }
.dsh-weekly-btn[disabled] { opacity: 0.62; cursor: default; }
.dsh-weekly-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex: none; padding-top: 4px; }
.dsh-weekly-nav { display: inline-flex; align-items: center; gap: 2px; }
.dsh-weekly-nav .dsh-weekly-btn,
.dsh-weekly-btn.is-icon { width: 30px; height: 30px; padding: 0; justify-content: center; }
.dsh-weekly-spin { animation: dsh-weekly-spin 1s linear infinite; transform-origin: center; }

.dsh-weekly-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
  padding: 10px 14px;
  border: 0.5px solid var(--dsw-alias-state-warn-primary, #f59e0b);
  border-radius: 10px;
  background: var(--dsw-alias-state-warn-tertiary, rgba(245, 158, 11, 0.1));
  color: var(--dsw-alias-label-primary, #1f2328);
  font-size: 12.5px;
}
.dsh-weekly-banner-text { min-width: 0; }
.dsh-weekly-banner .dsh-weekly-btn { margin-left: auto; }

/* Summary: the board as one donut in its own status colours, and the week's
   changed projects by name. A table of deltas against last week said less. */
.dsh-weekly-summary {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 32px;
  margin-top: 24px;
  padding: 20px 22px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.12));
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.018);
}
.dsh-weekly-summary + .dsh-weekly-section { margin-top: 24px; }
.dsh-weekly-summary + .dsh-weekly-section .dsh-weekly-section-head { padding-top: 0; border-top: 0; }
.dsh-weekly-status { display: flex; align-items: center; gap: 26px; flex: none; }
.dsh-weekly-donut-wrap { position: relative; flex: none; width: 104px; height: 104px; }
.dsh-weekly-donut { display: block; width: 104px; height: 104px; }
.dsh-weekly-donut-track { fill: none; stroke: var(--dsw-alias-border-l1, rgba(15, 23, 42, 0.07)); stroke-width: 13; }
.dsh-weekly-donut-seg { fill: none; stroke-width: 13; stroke-linecap: butt; }
/* The board's status colours, so a slice means the same thing everywhere. */
.dsh-weekly-donut-seg.is-idea { stroke: #0969da; }
.dsh-weekly-donut-seg.is-active { stroke: #1a7f37; }
.dsh-weekly-donut-seg.is-paused { stroke: #9a6700; }
.dsh-weekly-donut-seg.is-done { stroke: #8250df; }
.dsh-weekly-donut-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  pointer-events: none;
}
.dsh-weekly-donut-total { font-size: 19px; font-weight: 650; line-height: 1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.dsh-weekly-donut-unit { font-size: 9px; line-height: 1; color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-weekly-status-legend { display: grid; grid-template-columns: repeat(2, minmax(92px, auto)); gap: 9px 22px; align-content: center; }
.dsh-weekly-status-key { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #6b7280); white-space: nowrap; }
.dsh-weekly-status-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; }
.dsh-weekly-status-key.is-idea .dsh-weekly-status-dot { background: #0969da; }
.dsh-weekly-status-key.is-active .dsh-weekly-status-dot { background: #1a7f37; }
.dsh-weekly-status-key.is-paused .dsh-weekly-status-dot { background: #9a6700; }
.dsh-weekly-status-key.is-done .dsh-weekly-status-dot { background: #8250df; }
.dsh-weekly-status-value { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; font-variant-numeric: tabular-nums; }
.dsh-weekly-changes { min-width: 0; display: flex; flex-direction: column; gap: 8px; padding-left: 32px; border-left: 0.5px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.12)); }
.dsh-weekly-changes-title { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-weekly-change-row { display: grid; grid-template-columns: 58px minmax(0, 1fr); align-items: start; gap: 10px; }
.dsh-weekly-change-label { font-size: 11px; line-height: 1.9; color: var(--dsw-alias-label-tertiary, #8b949e); white-space: nowrap; }
.dsh-weekly-change-names { display: flex; flex-wrap: wrap; gap: 5px 6px; }
.dsh-weekly-change-chip {
  display: inline-block;
  max-width: 100%;
  padding: 1px 9px 2px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--dsw-alias-label-primary, #1f2328);
  overflow-wrap: anywhere;
  white-space: normal;
}
.dsh-weekly-change-empty { font-size: 12px; line-height: 1.9; color: var(--dsw-alias-label-tertiary, #8b949e); }

/* Sections: one repeating shape for the page's four movements. */
.dsh-weekly-section { margin-top: 30px; }
.dsh-weekly-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 0 11px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.12));
}
.dsh-weekly-section-title { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
.dsh-weekly-section-note {
  min-width: 24px;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11px;
  line-height: 18px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.dsh-weekly-group {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 11px;
}
.dsh-weekly-date { font-variant-numeric: tabular-nums; }
.dsh-weekly-empty { margin: 0; padding: 4px 0 2px; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #6b7280); }

/* In progress: what is still open, one block per project. */
.dsh-weekly-projects { list-style: none; display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0; }
.dsh-weekly-project {
  padding: 13px 15px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.12));
  border-radius: 10px;
  background: var(--dsw-alias-background-primary, rgba(15, 23, 42, 0.018));
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.025);
}
.dsh-weekly-project-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
.dsh-weekly-project-title { margin: 0; font-size: 14.5px; line-height: 1.45; font-weight: 650; letter-spacing: -0.01em; overflow-wrap: anywhere; }
.dsh-weekly-project-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px 10px; font-size: 11.5px; line-height: 1.5; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-weekly-date { color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-weekly-progress { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dsh-weekly-stale { color: var(--dsw-alias-state-warn-primary, #b45309); font-weight: 550; white-space: nowrap; }
.dsh-weekly-tasks { list-style: none; display: flex; flex-direction: column; gap: 4px; margin: 10px 0 0; padding: 0; }
.dsh-weekly-task { display: flex; align-items: flex-start; gap: 9px; font-size: 12.5px; line-height: 1.55; }
.dsh-weekly-task-mark {
  flex: none;
  width: 13px;
  height: 13px;
  margin-top: 3px;
  box-sizing: border-box;
  border: 1.5px solid var(--dsw-alias-border-l4, rgba(15, 23, 42, 0.3));
  border-radius: 4px;
}
.dsh-weekly-task.is-done { color: var(--dsw-alias-label-tertiary, #8b949e); text-decoration: line-through; text-decoration-color: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.25)); }
.dsh-weekly-task.is-done .dsh-weekly-task-mark { position: relative; border-color: transparent; background: rgba(130, 80, 223, 0.12); }
.dsh-weekly-task.is-done .dsh-weekly-task-mark::after {
  content: "";
  position: absolute;
  left: 4px;
  top: 1px;
  width: 3px;
  height: 7px;
  border-right: 1.5px solid #8250df;
  border-bottom: 1.5px solid #8250df;
  transform: rotate(40deg);
}
.dsh-weekly-refs { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; margin-top: 10px; padding-top: 9px; border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(15, 23, 42, 0.07)); }
.dsh-weekly-refs-label { font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-weekly-ref {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 10.5px;
}

/* Code: the week strip, the two totals and the communities, one quiet band. */
.dsh-weekly-code-body {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr) minmax(0, 1.1fr);
  gap: 40px;
  align-items: start;
}
.dsh-weekly-weeks { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.dsh-weekly-week { display: flex; flex-direction: column; gap: 6px; }
.dsh-weekly-week-grid { display: flex; flex-direction: column; gap: 6px; }
.dsh-weekly-week-dows, .dsh-weekly-week-cells { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.dsh-weekly-week-dows { text-align: center; font-size: 10px; color: var(--dsw-alias-label-tertiary, #8b949e); }
.dsh-weekly-week-cell { height: 22px; border-radius: 5px; background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05)); }
.dsh-weekly-week-cell.is-future { opacity: 0.4; }
.dsh-weekly-week-cell.is-level-1 { background: rgba(37, 99, 235, 0.16); }
.dsh-weekly-week-cell.is-level-2 { background: rgba(37, 99, 235, 0.32); }
.dsh-weekly-week-cell.is-level-3 { background: rgba(37, 99, 235, 0.52); }
.dsh-weekly-week-cell.is-level-4 { background: var(--dsw-alias-state-business-primary, #2563eb); }
.dsh-weekly-code-chart { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.dsh-weekly-bar-groups { display: flex; align-items: flex-end; gap: 18px; }
.dsh-weekly-bar-group { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 6px; }
.dsh-weekly-bar-bars { display: flex; align-items: flex-end; justify-content: center; gap: 4px; }
.dsh-weekly-bar-col { flex: none; width: 14px; display: flex; flex-direction: column; gap: 3px; }
.dsh-weekly-bar-count { font-size: 9.5px; line-height: 1; text-align: center; color: var(--dsw-alias-label-tertiary, #8b949e); font-variant-numeric: tabular-nums; }
.dsh-weekly-bar-plot { height: 40px; display: flex; align-items: flex-end; }
.dsh-weekly-bar-fill { width: 100%; border-radius: 2px 2px 0 0; background: var(--dsw-alias-state-business-primary, #2563eb); }
.dsh-weekly-bar-fill.is-week-0, .dsh-weekly-bar-dot.is-week-0 { opacity: 1; }
.dsh-weekly-bar-fill.is-week-1, .dsh-weekly-bar-dot.is-week-1 { opacity: 0.56; }
.dsh-weekly-bar-fill.is-week-2, .dsh-weekly-bar-dot.is-week-2 { opacity: 0.32; }
.dsh-weekly-bar-fill.is-week-3, .dsh-weekly-bar-dot.is-week-3 { opacity: 0.15; }
.dsh-weekly-bar-group-label { font-size: 10.5px; color: var(--dsw-alias-label-secondary, #6b7280); white-space: nowrap; }
.dsh-weekly-bar-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 14px; }
.dsh-weekly-bar-key { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b949e); white-space: nowrap; }
.dsh-weekly-bar-dot { width: 7px; height: 7px; border-radius: 2px; background: var(--dsw-alias-state-business-primary, #2563eb); }
.dsh-weekly-code-label { white-space: nowrap; font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b949e); font-variant-numeric: tabular-nums; }
.dsh-weekly-communities { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dsh-weekly-comm-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.dsh-weekly-comm-legend { display: inline-flex; align-items: center; gap: 10px; }
.dsh-weekly-comm-key { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: var(--dsw-alias-label-tertiary, #8b949e); white-space: nowrap; }
.dsh-weekly-comm-swatch { width: 7px; height: 7px; border-radius: 2px; background: var(--dsw-alias-state-business-primary, #2563eb); }
.dsh-weekly-comm-key.is-prs .dsh-weekly-comm-swatch { opacity: 0.62; }
.dsh-weekly-comm-key.is-reviews .dsh-weekly-comm-swatch { opacity: 0.34; }
.dsh-weekly-comm-list { list-style: none; display: flex; flex-direction: column; gap: 7px; margin: 0; padding: 0; }
.dsh-weekly-comm-row { display: grid; grid-template-columns: minmax(0, 1fr) 108px auto; align-items: center; gap: 10px; }
.dsh-weekly-comm-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-weekly-comm-bar { display: flex; gap: 1px; height: 8px; min-width: 0; }
.dsh-weekly-comm-seg { display: block; height: 100%; border-radius: 1px; background: var(--dsw-alias-state-business-primary, #2563eb); }
.dsh-weekly-comm-seg.is-prs { opacity: 0.62; }
.dsh-weekly-comm-seg.is-reviews { opacity: 0.34; }
.dsh-weekly-comm-counts { font-size: 9.5px; color: var(--dsw-alias-label-tertiary, #8b949e); font-variant-numeric: tabular-nums; white-space: nowrap; }
.dsh-weekly-code-note { display: flex; align-items: center; gap: 10px; padding: 4px 0 2px; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-weekly-code-note .dsh-weekly-btn { height: 26px; padding: 0 10px 2px; font-size: 12px; }
.dsh-weekly-code-empty { font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }

body[data-ds-dark-theme] .dsh-weekly-week-cell.is-level-1 { background: rgba(96, 165, 250, 0.2); }
body[data-ds-dark-theme] .dsh-weekly-week-cell.is-level-2 { background: rgba(96, 165, 250, 0.36); }
body[data-ds-dark-theme] .dsh-weekly-week-cell.is-level-3 { background: rgba(96, 165, 250, 0.56); }
body[data-ds-dark-theme] .dsh-weekly-task.is-done .dsh-weekly-task-mark { background: rgba(163, 113, 247, 0.18); }
body[data-ds-dark-theme] .dsh-weekly-task.is-done .dsh-weekly-task-mark::after { border-color: #a371f7; }
body[data-ds-dark-theme] .dsh-weekly-donut-seg.is-idea { stroke: #4493f8; }
body[data-ds-dark-theme] .dsh-weekly-donut-seg.is-active { stroke: #3fb950; }
body[data-ds-dark-theme] .dsh-weekly-donut-seg.is-paused { stroke: #d29922; }
body[data-ds-dark-theme] .dsh-weekly-donut-seg.is-done { stroke: #a371f7; }
body[data-ds-dark-theme] .dsh-weekly-status-key.is-idea .dsh-weekly-status-dot { background: #4493f8; }
body[data-ds-dark-theme] .dsh-weekly-status-key.is-active .dsh-weekly-status-dot { background: #3fb950; }
body[data-ds-dark-theme] .dsh-weekly-status-key.is-paused .dsh-weekly-status-dot { background: #d29922; }
body[data-ds-dark-theme] .dsh-weekly-status-key.is-done .dsh-weekly-status-dot { background: #a371f7; }
body[data-ds-dark-theme] .dsh-weekly-stale { color: #d29922; }
body[data-ds-dark-theme] .dsh-weekly-summary { background: rgba(255, 255, 255, 0.025); }
body[data-ds-dark-theme] .dsh-weekly-project { background: rgba(255, 255, 255, 0.03); box-shadow: none; }

@media (max-width: 860px) {
  .dsh-weekly-summary { grid-template-columns: minmax(0, 1fr); gap: 18px; padding: 18px; }
  .dsh-weekly-changes { padding: 16px 0 0; border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.12)); border-left: 0; }
  .dsh-weekly-code-body { grid-template-columns: 190px minmax(0, 1fr); gap: 24px 28px; }
  .dsh-weekly-communities { grid-column: 1 / -1; }
  .dsh-weekly-week { max-width: 280px; }
}
@media (max-width: 560px) {
  .dsh-weekly-root { padding: 22px 16px 40px; }
  .dsh-weekly-title { font-size: 28px; }
  .dsh-weekly-head { flex-direction: column; gap: 16px; }
  .dsh-weekly-actions { width: 100%; justify-content: space-between; padding-top: 0; }
  .dsh-weekly-summary { grid-template-columns: minmax(0, 1fr); gap: 18px; padding: 16px; }
  .dsh-weekly-changes { padding: 16px 0 0; border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(15, 23, 42, 0.12)); border-left: 0; }
  .dsh-weekly-status { flex-wrap: wrap; gap: 18px; }
  .dsh-weekly-project-head { flex-direction: column; gap: 6px; }
  .dsh-weekly-project-meta { justify-content: flex-start; }
  .dsh-weekly-code-body { grid-template-columns: minmax(0, 1fr); gap: 22px; }
  .dsh-weekly-communities { grid-column: auto; }
  .dsh-weekly-comm-row { grid-template-columns: minmax(0, 1fr) 84px auto; gap: 8px; }
}

@keyframes dsh-weekly-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dsh-weekly-spin { animation: none; } }
`;

		function injectWeeklyStyles() {
			if (typeof document === "undefined") return () => {};
			const existing = document.querySelector('style[data-plugin-css="' + WEEKLY_STYLE_ID + '"]');
			if (existing !== null) return () => {};
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-weekly-snapshot";
			tag.dataset.pluginCss = WEEKLY_STYLE_ID;
			tag.textContent = WEEKLY_CSS;
			document.head.appendChild(tag);
			return () => {
				if (tag.parentNode !== null) tag.parentNode.removeChild(tag);
			};
		}

		// ------------------------------------------------------------------
		// Payload normalization. The host is trusted, but the page must survive
		// a missing field, a partial file or a route that answers something else.
		// ------------------------------------------------------------------
		function asCount(value) {
			if (value === null || value === undefined) return null;
			const number = Number(value);
			return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
		}

		function weeklyText(value, maxLength) {
			return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, maxLength ?? 400) : "";
		}

		function weeklyNormalizeBoard(value) {
			const raw = value !== null && typeof value === "object" ? value : {};
			return {
				total: asCount(raw.total),
				idea: asCount(raw.idea),
				active: asCount(raw.active),
				paused: asCount(raw.paused),
				done: asCount(raw.done),
			};
		}

		function weeklyNormalizeCounts(value) {
			const raw = value !== null && typeof value === "object" ? value : {};
			return {
				finished: asCount(raw.finished),
				new: asCount(raw.new),
				touched: asCount(raw.touched),
			};
		}

		function weeklyNormalizeFinished(value) {
			if (!Array.isArray(value)) return [];
			const finished = [];
			for (const entry of value) {
				if (entry === null || typeof entry !== "object") continue;
				const title = weeklyText(entry.title);
				if (title.length === 0) continue;
				const date = typeof entry.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? entry.date : null;
				const group = weeklyText(entry.group, 80) || WEEKLY_SEED_GROUPS.get(title) || null;
				finished.push({ title, date, group });
			}
			return finished;
		}

		function weeklyNormalizePrevious(value) {
			if (value === null || typeof value !== "object") return null;
			const week = weeklyText(value.week, 20);
			if (!/^\d{4}-W\d{2}$/.test(week)) return null;
			return { week, board: weeklyNormalizeBoard(value.board), counts: weeklyNormalizeCounts(value.counts) };
		}

		/** The checkbox list of one in-progress project. */
		function weeklyNormalizeTasks(value) {
			if (!Array.isArray(value)) return [];
			const tasks = [];
			for (const entry of value) {
				if (entry === null || typeof entry !== "object") continue;
				const text = weeklyText(entry.text, 300);
				if (text.length === 0) continue;
				tasks.push({ done: entry.done === true, text });
			}
			return tasks.slice(0, 40);
		}

		/** The PRs an in-progress project points at, as the snapshot spells them. */
		function weeklyNormalizeRefs(value) {
			if (!Array.isArray(value)) return [];
			const refs = [];
			for (const entry of value) {
				const ref = weeklyText(entry, 80);
				if (ref.length > 0) refs.push(ref);
			}
			return refs.slice(0, 12);
		}

		function weeklyNormalizeInProgress(value) {
			if (!Array.isArray(value)) return [];
			const projects = [];
			for (const entry of value) {
				if (entry === null || typeof entry !== "object") continue;
				const title = weeklyText(entry.title, 300);
				if (title.length === 0) continue;
				const date = typeof entry.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? entry.date : null;
				projects.push({
					title,
					group: weeklyText(entry.group, 80) || null,
					date,
					tasks: weeklyNormalizeTasks(entry.tasks),
					refs: weeklyNormalizeRefs(entry.refs),
				});
			}
			return projects.slice(0, 60);
		}

		/** @returns {{data?: object, error?: string}} the normalized page data or an error code. */
		function weeklyNormalizePayload(payload) {
			if (payload === null || typeof payload !== "object" || payload.ok !== true) {
				return { error: payload !== null && typeof payload === "object" && typeof payload.error === "string" ? payload.error : "load-failed" };
			}
			const snapshot = payload.snapshot;
			if (snapshot === null || typeof snapshot !== "object") return { error: "load-failed" };
			const week = weeklyText(snapshot.week, 20);
			if (!/^\d{4}-W\d{2}$/.test(week)) return { error: "load-failed" };
			const source = payload.source !== null && typeof payload.source === "object" ? payload.source : {};
			const file = weeklyText(source.file, 160);
			const weeks = Array.isArray(payload.weeks)
				? payload.weeks.filter((value) => typeof value === "string" && /^\d{4}-W\d{2}$/.test(value))
				: [];
			if (!weeks.includes(week)) weeks.push(week);
			weeks.sort();
			return {
				data: {
					week,
					start: weeklyText(snapshot.start, 20),
					end: weeklyText(snapshot.end, 20),
					generated: weeklyText(snapshot.generated, 120) || null,
					board: weeklyNormalizeBoard(snapshot.board),
					counts: weeklyNormalizeCounts(snapshot.counts),
					finished: weeklyNormalizeFinished(snapshot.finished),
					newProjects: weeklyNormalizeFinished(snapshot.newProjects),
					inProgress: weeklyNormalizeInProgress(snapshot.inProgress),
					weeks,
					previous: weeklyNormalizePrevious(payload.previous),
					source: file.length > 0 ? { file, saved: false } : null,
				},
			};
		}

		// ------------------------------------------------------------------
		// Presentation helpers
		// ------------------------------------------------------------------
		/** Quarter-bucket heat levels, matching the host's scale. */
		function weeklyHeatLevel(count, maximum) {
			if (!Number.isFinite(count) || count <= 0) return 0;
			if (!Number.isFinite(maximum) || maximum <= 0) return 1;
			const ratio = count / maximum;
			if (ratio <= 0.25) return 1;
			if (ratio <= 0.5) return 2;
			if (ratio <= 0.75) return 3;
			return 4;
		}

		/**
		 * Normalize the community contribution payload of `/dsh-kanban/api/github`.
		 * @param {unknown} payload
		 * @param {string} week the week that was requested
		 * @returns {{ state: string, data?: object, error?: string }}
		 */
		function weeklyNormalizeGithub(payload, week) {
			if (payload === null || typeof payload !== "object") return { state: "error", error: "load-failed" };
			if (payload.ok !== true) {
				return { state: "error", error: weeklyText(payload.error, 40) || "load-failed" };
			}
			const asCount = (value) => {
				const number = Number(value);
				return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
			};
			const totalOf = (value) => {
				const raw = value !== null && typeof value === "object" ? value : {};
				const total = {
					commits: asCount(raw.commits),
					pullRequests: asCount(raw.pullRequests),
					issues: asCount(raw.issues),
					reviews: asCount(raw.reviews),
				};
				total.contributions = total.commits + total.pullRequests + total.issues + total.reviews;
				return total;
			};
			const readDay = (day) => {
				if (day === null || typeof day !== "object" || typeof day.date !== "string") return null;
				return {
					date: day.date.slice(0, 10),
					count: asCount(day.count),
					level: Number.isFinite(Number(day.level)) ? Math.max(0, Math.min(4, Math.round(Number(day.level)))) : 0,
					commits: asCount(day.commits),
					pullRequests: asCount(day.pullRequests),
					issues: asCount(day.issues),
					reviews: asCount(day.reviews),
					outside: day.outside === true,
				};
			};
			const days = [];
			for (const day of Array.isArray(payload.days) ? payload.days : []) {
				const parsed = readDay(day);
				if (parsed !== null) days.push(parsed);
			}
			if (days.length === 0) return { state: "error", error: "load-failed" };
			const history = [];
			for (const entry of Array.isArray(payload.history) ? payload.history : []) {
				if (entry === null || typeof entry !== "object") continue;
				const key = weeklyText(entry.week, 20);
				if (!/^\d{4}-W\d{2}$/.test(key)) continue;
				history.push({
					week: key,
					commits: asCount(entry.commits),
					pullRequests: asCount(entry.pullRequests),
					reviews: asCount(entry.reviews),
				});
				if (history.length >= 4) break;
			}
			// A host that predates the week strip sends counts without levels; scale
			// the seven days here so the strip still has a shape after a refresh.
			if (days.length > 0 && days.every((day) => day.level === 0) && days.some((day) => day.count > 0)) {
				const maximum = days.reduce((top, day) => Math.max(top, day.count), 0);
				for (const day of days) day.level = weeklyHeatLevel(day.count, maximum);
			}
			const communities = [];
			for (const entry of Array.isArray(payload.communities) ? payload.communities : []) {
				if (entry === null || typeof entry !== "object") continue;
				const repo = weeklyText(entry.repo, 140);
				if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) continue;
				communities.push({ repo, ...totalOf(entry) });
			}
			const login = weeklyText(payload.login, 40);
			const month = weeklyText(payload.month, 7);
			const weekTotals = totalOf(payload.weekTotals);
			// A host that predates the comparison chart only knows this week.
			const chart =
				history.length > 0
					? history
					: [
							{
								week: weeklyText(payload.week, 20) || week,
								commits: weekTotals.commits,
								pullRequests: weekTotals.pullRequests,
								reviews: weekTotals.reviews,
							},
						];
			return {
				state: "ready",
				data: {
					week: weeklyText(payload.week, 20) || week,
					month: /^\d{4}-\d{2}$/.test(month) ? month : null,
					monthStart: weeklyText(payload.monthStart, 20),
					monthEnd: weeklyText(payload.monthEnd, 20),
					start: weeklyText(payload.start, 20),
					end: weeklyText(payload.end, 20),
					login: login.length > 0 ? login : null,
					history: chart,
					days,
					communities,
					totals: totalOf(payload.totals),
					weekTotals,
					fetchedAt: weeklyText(payload.fetchedAt, 40) || null,
				},
			};
		}


		function WeeklyRefreshIcon({ spinning }) {
			return h(
				"svg",
				{
					width: 13,
					height: 13,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 2,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					className: spinning ? "dsh-weekly-spin" : undefined,
				},
				h("path", { d: "M20 11a8 8 0 1 0-2.3 5.7" }),
				h("path", { d: "M20 4v7h-7" }),
			);
		}

		function WeeklyFolderIcon() {
			return h(
				"svg",
				{
					width: 13,
					height: 13,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 2,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
				},
				h("path", { d: "M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2H20a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19H4.5A1.5 1.5 0 0 1 3 17.5z" }),
			);
		}

		function WeeklyChevronIcon({ direction }) {			return h(
				"svg",
				{
					width: 14,
					height: 14,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 2,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
				},
				h("path", { d: direction === "left" ? "m14.5 6-6 6 6 6" : "m9.5 6 6 6-6 6" }),
			);
		}

		function WeeklyIcon({ size }) {
			const dimension = typeof size === "number" ? size : 16;
			return h(
				"svg",
				{
					width: dimension,
					height: dimension,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.7,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					focusable: "false",
				},
				h("rect", { key: "card", x: 3.2, y: 4.8, width: 17.6, height: 15.4, rx: 2.6 }),
				h("path", { key: "line", d: "M3.2 9.4h17.6" }),
				h("path", { key: "ring-a", d: "M8 3v3" }),
				h("path", { key: "ring-b", d: "M16 3v3" }),
				h("path", { key: "bar-a", d: "M8 17v-3" }),
				h("path", { key: "bar-b", d: "M12 17v-5" }),
				h("path", { key: "bar-c", d: "M16 17v-2" }),
			);
		}

		function weeklyValueText(value) {
			return value === null || value === undefined ? "—" : String(value);
		}

		/** @param {string | null} end ISO date of the snapshot's last day @param {string | null} date ISO date @returns {number | null} whole days between the two. */
		function weeklyAgeDays(end, date) {
			if (typeof end !== "string" || typeof date !== "string") return null;
			const endTime = Date.parse(end + "T00:00:00Z");
			const dateTime = Date.parse(date + "T00:00:00Z");
			if (!Number.isFinite(endTime) || !Number.isFinite(dateTime)) return null;
			return Math.max(0, Math.round((endTime - dateTime) / 86400000));
		}

		/**
		 * One weekly section. The page repeats this shape for every block: a
		 * hairline above, the title at reading weight, and a quiet note that says
		 * how much is inside — no badges and no card chrome.
		 * @param {{ id: string, title: string, note?: string | null, children?: any }} props
		 */
		function WeeklySection({ id, title, note, children }) {
			return h(
				"section",
				{ className: "dsh-weekly-section", "aria-labelledby": id },
				h(
					"header",
					{ className: "dsh-weekly-section-head" },
					h("h2", { id, className: "dsh-weekly-section-title" }, title),
					note !== null && note !== undefined
						? h("span", { className: "dsh-weekly-section-note" }, note)
						: null,
				),
				children,
			);
		}

		/**
		 * The page's summary band: the board as one donut in its own status
		 * colours, and the week's changes written out as project names. A table
		 * of numbers against last week said less than the projects themselves.
		 */
		function WeeklySummary({ board, finished, newNames, newCount, t }) {
			const segments = [
				{ key: "idea", label: t("statusIdea"), value: board.idea },
				{ key: "active", label: t("statusActive"), value: board.active },
				{ key: "paused", label: t("statusPaused"), value: board.paused },
				{ key: "done", label: t("statusDone"), value: board.done },
			];
			const painted = segments.reduce(
				(sum, segment) => sum + (typeof segment.value === "number" && segment.value > 0 ? segment.value : 0),
				0,
			);
			const total = typeof board.total === "number" && board.total > 0 ? board.total : painted;
			const radius = 38;
			const circumference = 2 * Math.PI * radius;
			const gap = painted > 0 ? 4 : 0;
			let offset = 0;
			const arcs = [];
			for (const segment of segments) {
				if (!(typeof segment.value === "number" && segment.value > 0)) continue;
				const length = (segment.value / painted) * circumference;
				const visible = Math.max(length - gap, 0.75);
				arcs.push(
					h("circle", {
						key: segment.key,
						className: "dsh-weekly-donut-seg is-" + segment.key,
						cx: 50,
						cy: 50,
						r: radius,
						strokeDasharray: String(visible) + " " + String(circumference - visible),
						strokeDashoffset: String(-offset),
						transform: "rotate(-90 50 50)",
					}),
				);
				offset += length;
			}
			const rows = [
				{ key: "finished", label: t("changeFinished"), names: finished, count: finished.length },
				{ key: "new", label: t("changeNew"), names: newNames, count: newCount },
			];
			return h(
				"section",
				{ className: "dsh-weekly-summary", "aria-label": t("summary") },
				h(
					"div",
					{ className: "dsh-weekly-status" },
					h(
						"div",
						{ className: "dsh-weekly-donut-wrap" },
						h(
							"svg",
							{
								className: "dsh-weekly-donut",
								viewBox: "0 0 100 100",
								role: "img",
								"aria-label": t("boardAria", {
									total: weeklyValueText(total),
									idea: weeklyValueText(board.idea),
									active: weeklyValueText(board.active),
									paused: weeklyValueText(board.paused),
									done: weeklyValueText(board.done),
								}),
							},
							h("circle", { className: "dsh-weekly-donut-track", cx: 50, cy: 50, r: radius }),
							arcs,
						),
						h(
							"span",
							{ className: "dsh-weekly-donut-center", "aria-hidden": "true" },
							h("span", { className: "dsh-weekly-donut-total" }, weeklyValueText(total)),
							h("span", { className: "dsh-weekly-donut-unit" }, t("projects")),
						),
					),
					h(
						"div",
						{ className: "dsh-weekly-status-legend" },
						segments.map((segment) =>
							h(
								"span",
								{ key: segment.key, className: "dsh-weekly-status-key is-" + segment.key },
								h("span", { className: "dsh-weekly-status-dot", "aria-hidden": "true" }),
								h("span", { className: "dsh-weekly-status-name" }, segment.label),
								h("span", { className: "dsh-weekly-status-value" }, weeklyValueText(segment.value)),
							),
						),
					),
				),
				h(
					"div",
					{ className: "dsh-weekly-changes" },
					h("span", { className: "dsh-weekly-changes-title" }, t("changes")),
					rows.map((row) =>
						h(
							"div",
							{ key: row.key, className: "dsh-weekly-change-row" },
							h("span", { className: "dsh-weekly-change-label" }, row.label),
							row.names.length > 0
								? h(
										"span",
										{ className: "dsh-weekly-change-names" },
										row.names.map((name, index) => h("span", { key: String(index), className: "dsh-weekly-change-chip" }, name)),
									)
								: h(
										"span",
										{ className: "dsh-weekly-change-empty" },
										row.count > 0 ? weeklyValueText(row.count) + " " + t("projects") : "—",
									),
						),
					),
				),
			);
		}

		/**
		 * The projects still moving, each with the checks the snapshot left open.
		 * Open checks come first: the point of the section is the next action, not
		 * the history of what is already ticked off.
		 */
		function WeeklyInProgress({ data, t }) {
			const projects = data.inProgress;
			if (projects.length === 0) return null;
			return h(
				WeeklySection,
				{ id: "dsh-weekly-progress-title", title: t("inProgress"), note: String(projects.length) },
				h(
					"ul",
					{ className: "dsh-weekly-projects" },
					projects.map((project, index) => {
						const open = project.tasks.filter((task) => !task.done);
						const done = project.tasks.filter((task) => task.done);
						const ordered = open.concat(done);
						const age = weeklyAgeDays(data.end, project.date);
						return h(
							"li",
							{ key: project.title + "#" + String(index), className: "dsh-weekly-project" },
							h(
								"div",
								{ className: "dsh-weekly-project-head" },
								h("h3", { className: "dsh-weekly-project-title" }, project.title),
								h(
									"div",
									{ className: "dsh-weekly-project-meta" },
									project.group !== null ? h("span", { className: "dsh-weekly-group" }, project.group) : null,
									project.date !== null
										? h("time", { className: "dsh-weekly-date", dateTime: project.date }, project.date)
										: null,
									project.tasks.length > 0
										? h(
												"span",
												{ className: "dsh-weekly-progress" },
												t("taskProgress", { done: done.length, total: project.tasks.length }),
											)
										: null,
									age !== null && age >= 7 && open.length > 0
										? h("span", { className: "dsh-weekly-stale" }, t("staleDays", { days: age }))
										: null,
								),
							),
							ordered.length === 0
								? null
								: h(
										"ul",
										{ className: "dsh-weekly-tasks" },
										ordered.map((task, taskIndex) =>
											h(
												"li",
												{
													key: String(taskIndex),
													className:
														"dsh-weekly-task" + (task.done ? " is-done" : ""),
												},
												h("span", { className: "dsh-weekly-task-mark", "aria-hidden": "true" }),
												h("span", { className: "dsh-weekly-task-text" }, task.text),
												task.done ? h("span", { className: "dsh-weekly-sr" }, t("taskDoneLabel")) : null,
											),
										),
									),
							project.refs.length === 0
								? null
								: h(
										"div",
										{ className: "dsh-weekly-refs" },
										h("span", { className: "dsh-weekly-refs-label" }, t("linkedWork")),
										project.refs.map((ref) => h("span", { key: ref, className: "dsh-weekly-ref" }, ref)),
									),
						);
					}),
				),
			);
		}

		// ------------------------------------------------------------------
		// Code activity (GitHub)
		// ------------------------------------------------------------------

		/** @param {Date} date @returns {string} the ISO week key of a local date, Monday-based. */
		function weeklyIsoWeekKey(date) {
			const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
			const weekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay();
			day.setUTCDate(day.getUTCDate() + 4 - weekday);
			const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
			const week = Math.ceil(((day.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
			return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
		}

		/** @returns {string} today's local calendar date as `YYYY-MM-DD`. */
		function weeklyTodayIso() {
			const now = new Date();
			const two = (value) => String(value).padStart(2, "0");
			return now.getFullYear() + "-" + two(now.getMonth() + 1) + "-" + two(now.getDate());
		}

		/** One line of the compact code readout: `N commits · N PRs · N reviews`. */
		function weeklyCodeLine(counts, t) {
			const one = (value) => value === 1;
			return [
				t(one(counts.commits) ? "commitOne" : "commitsValue", { count: counts.commits }),
				t(one(counts.pullRequests) ? "prOne" : "prValue", { count: counts.pullRequests }),
				t(one(counts.reviews) ? "reviewOne" : "reviewsValue", { count: counts.reviews }),
			].join(" · ");
		}

		/**
		 * One week of the code strip: seven day tiles under a small label. The week
		 * in progress dims the days that have not happened yet.
		 * @param {{ days: object[], label: string, ariaLabel: string, today: string | null, t: Function }} props
		 */
		function WeeklyWeekStrip({ days, ariaLabel, today, t }) {
			if (days.length === 0) return null;
			const weekdays = [t("weekdayMon"), t("weekdayTue"), t("weekdayWed"), t("weekdayThu"), t("weekdayFri"), t("weekdaySat"), t("weekdaySun")];
			return h(
				"div",
				{ className: "dsh-weekly-week" },
				h(
					"div",
					{ className: "dsh-weekly-week-grid", role: "img", "aria-label": ariaLabel },
					h(
						"div",
						{ className: "dsh-weekly-week-dows", "aria-hidden": "true" },
						days.map((day, index) => h("span", { key: day.date }, weekdays[index])),
					),
					h(
						"div",
						{ className: "dsh-weekly-week-cells" },
						days.map((day) =>
							h("span", {
								key: day.date,
								className:
									"dsh-weekly-week-cell is-level-" +
									String(day.level) +
									(today !== null && day.date > today ? " is-future" : ""),
								title: t("githubCell", { count: String(day.count), date: day.date }),
							}),
						),
					),
				),
			);
		}

		/**
		 * Code activity, kept deliberately small: one week's seven days, that
		 * week's totals, the month they belong to and the public communities. The
		 * weekly page passes the snapshot week; the This week page passes the week
		 * in progress, which dims the days that have not happened yet. The page
		 * reviews work, so GitHub stays at its foot, never the opening section.
		 * @param {{ github: object, live?: boolean, t: Function, onRetry: Function }} props
		 */
		function WeeklyCode({ github, live, t, onRetry }) {
			const data = github.data !== null && typeof github.data === "object" ? github.data : null;
			const today = live === true ? weeklyTodayIso() : null;
			const errorKey =
				github.state !== "error"
					? null
					: github.error === "gh-missing"
						? "githubMissing"
						: github.error === "gh-unauthenticated"
							? "githubUnauthenticated"
							: github.error === "disabled"
								? "githubDisabled"
								: "githubFailed";
			const note =
				errorKey !== null
					? h(
							"div",
							{ className: "dsh-weekly-code-note", role: "status" },
							t(errorKey),
							github.error === "disabled" ? null : h("button", { type: "button", className: "dsh-weekly-btn", onClick: onRetry }, t("retry")),
						)
					: data === null
						? h("div", { className: "dsh-weekly-code-note", role: "status" }, t("githubLoading"))
						: null;
			const history = data === null ? [] : data.history;
			// Oldest on the left, this week on the right: the bars read like time.
			const points = history.slice().reverse();
			const weekNames = points.map((entry, index) => {
				const back = points.length - 1 - index;
				return back === 0 ? t("thisWeek") : back === 1 ? t("lastWeek") : t("weeksAgo", { count: back });
			});
			const groups =
				data === null
					? []
					: [
							{ key: "commits", label: t("metricCommits") },
							{ key: "pullRequests", label: t("metricPrs") },
							{ key: "reviews", label: t("metricReviews") },
						].map((metric) => {
							const values = points.map((entry) => entry[metric.key]);
							const maximum = values.reduce((top, value) => Math.max(top, value), 0);
							return h(
								"div",
								{ key: metric.key, className: "dsh-weekly-bar-group" },
								h(
									"div",
									{ className: "dsh-weekly-bar-bars" },
									values.map((value, index) =>
										h(
											"div",
											{
												key: String(index),
												className: "dsh-weekly-bar-col",
												title: weekNames[index] + " · " + weeklyValueText(value) + " " + metric.label,
											},
											h("span", { className: "dsh-weekly-bar-count" }, weeklyValueText(value)),
											h(
												"div",
												{ className: "dsh-weekly-bar-plot" },
												h("span", {
													className: "dsh-weekly-bar-fill is-week-" + String(points.length - 1 - index),
													style: {
														height:
															maximum > 0 && value > 0 ? Math.max(4, Math.round((value / maximum) * 100)) + "%" : "0",
													},
												}),
											),
										),
									),
								),
								h("span", { className: "dsh-weekly-bar-group-label" }, metric.label),
							);
						});
			const strips =
				data === null
					? null
					: h(
							"div",
							{ className: "dsh-weekly-weeks" },
							h(WeeklyWeekStrip, {
								days: data.days,
								ariaLabel: t("weekChartAria", {
									start: data.start,
									end: data.end,
									count: weeklyValueText(data.weekTotals.contributions),
								}),
								today,
								t,
							}),
						);
			const totals =
				groups.length === 0
					? null
					: h(
							"div",
							{ className: "dsh-weekly-code-chart" },
							h("div", { className: "dsh-weekly-bar-groups" }, groups),
							h(
								"div",
								{ className: "dsh-weekly-bar-legend" },
								weekNames.map((name, index) =>
									h(
										"span",
										{ key: String(index), className: "dsh-weekly-bar-key" },
										h("span", { className: "dsh-weekly-bar-dot is-week-" + String(points.length - 1 - index), "aria-hidden": "true" }),
										name,
									),
								),
							),
						);
			const communityKinds = [
				{ key: "commits", className: "is-commits", label: t("metricCommits") },
				{ key: "pullRequests", className: "is-prs", label: t("metricPrs") },
				{ key: "reviews", className: "is-reviews", label: t("metricReviews") },
			];
			const communityScale = (data === null ? 0 : data.communities.reduce(
				(top, community) => Math.max(top, community.commits + community.pullRequests + community.reviews),
				0,
			)) || 1;
			const communities =
				data === null
					? null
					: h(
							"div",
							{ className: "dsh-weekly-communities" },
							h(
								"div",
								{ className: "dsh-weekly-comm-head" },
								h("span", { className: "dsh-weekly-code-label" }, t("githubCommunities")),
								data.communities.length === 0
									? null
									: h(
											"span",
											{ className: "dsh-weekly-comm-legend" },
											communityKinds.map((kind) =>
												h(
													"span",
													{ key: kind.key, className: "dsh-weekly-comm-key " + kind.className },
													h("span", { className: "dsh-weekly-comm-swatch", "aria-hidden": "true" }),
													kind.label,
												),
											),
										),
							),
							data.communities.length === 0
								? h("span", { className: "dsh-weekly-code-empty" }, t("githubNoCommunity"))
								: h(
										"ul",
										{ className: "dsh-weekly-comm-list" },
										data.communities.map((community) =>
											h(
												"li",
												{
													key: community.repo,
													className: "dsh-weekly-comm-row",
													title: community.repo + " · " + weeklyCodeLine(community, t),
												},
												h("span", { className: "dsh-weekly-comm-name" }, community.repo),
												h(
													"span",
													{ className: "dsh-weekly-comm-bar", "aria-hidden": "true" },
													communityKinds.map((kind) =>
														h("span", {
															key: kind.key,
															className: "dsh-weekly-comm-seg " + kind.className,
															style: { width: String((community[kind.key] / communityScale) * 100) + "%" },
														}),
													),
												),
												h(
													"span",
													{ className: "dsh-weekly-comm-counts" },
													[community.commits, community.pullRequests, community.reviews]
														.map((value) => weeklyValueText(value))
														.join(" · "),
												),
											),
										),
									),
						);
			return h(
				WeeklySection,
				{ id: "dsh-weekly-code-title", title: t("code") },
				note,
				data === null ? null : h("div", { className: "dsh-weekly-code-body" }, strips, totals, communities),
			);
		}

		// ------------------------------------------------------------------
		// Page
		// ------------------------------------------------------------------
		function WeeklyPage({ t, onLive }) {
			const [data, setData] = react.useState(weeklySeedData);
			const [errorCode, setErrorCode] = react.useState(null);
			const [busy, setBusy] = react.useState(true);
			const [revealing, setRevealing] = react.useState(false);
			const [revealError, setRevealError] = react.useState(null);
			const [github, setGithub] = react.useState({ state: "loading", data: null, error: null });
			const requestRef = react.useRef(0);
			const githubRequestRef = react.useRef(0);
			const weekRef = react.useRef(data.week);
			weekRef.current = data.week;

			// Ask the host to show the weekly snapshot in the OS file manager. The
			// host resolves the workspace itself, so the browser only names the week.
			const openLocation = react.useCallback(async () => {
				const week = weekRef.current;
				if (typeof week !== "string" || !/^\d{4}-W\d{2}$/.test(week)) return;
				setRevealing(true);
				setRevealError(null);
				try {
					const response = await fetch(WEEKLY_REVEAL_ENDPOINT, {
						method: "POST",
						headers: { "content-type": "application/json", accept: "application/json" },
						body: JSON.stringify({ week }),
					});
					const payload = await response.json().catch(() => null);
					if (!response.ok || payload === null || payload.ok !== true) setRevealError("open-failed");
				} catch {
					setRevealError("open-failed");
				} finally {
					setRevealing(false);
				}
			}, []);

			const loadGithub = react.useCallback(async (week) => {
				const request = githubRequestRef.current + 1;
				githubRequestRef.current = request;
				setGithub((previous) => ({ state: "loading", data: previous.data, error: null }));
				try {
					const response = await fetch(WEEKLY_GITHUB_ENDPOINT + "?week=" + encodeURIComponent(week), {
						headers: { accept: "application/json" },
						cache: "no-store",
					});
					const payload = await response.json().catch(() => null);
					if (request !== githubRequestRef.current) return;
					const result = weeklyNormalizeGithub(payload, week);
					if (result.state === "ready") setGithub({ state: "ready", data: result.data, error: null });
					else setGithub({ state: "error", data: null, error: result.error });
				} catch {
					if (request !== githubRequestRef.current) return;
					setGithub({ state: "error", data: null, error: "load-failed" });
				}
			}, []);

			const load = react.useCallback(async (week) => {
				const request = requestRef.current + 1;
				requestRef.current = request;
				setBusy(true);				try {
					const endpoint =
						typeof week === "string" && /^\d{4}-W\d{2}$/.test(week)
							? WEEKLY_ENDPOINT + "?week=" + encodeURIComponent(week)
							: WEEKLY_ENDPOINT;
					const response = await fetch(endpoint, {
						headers: { accept: "application/json" },
						cache: "no-store",
					});
					const payload = await response.json().catch(() => null);
					if (request !== requestRef.current) return;
					const result = weeklyNormalizePayload(payload);
					if (result.error !== undefined) {
						setErrorCode(result.error);
						return;
					}
					setData(result.data);
					setErrorCode(null);
					setRevealError(null);
				} catch {
					if (request !== requestRef.current) return;
					setErrorCode("load-failed");
				} finally {
					if (request === requestRef.current) setBusy(false);
				}
			}, []);

			react.useEffect(() => {
				void load();
			}, [load]);

			// The code band follows the snapshot's week. The host caches each week
			// briefly, so paging back and forth does not re-run gh every time.
			react.useEffect(() => {
				if (typeof data.week !== "string" || !/^\d{4}-W\d{2}$/.test(data.week)) return;
				void loadGithub(data.week);
			}, [data.week, loadGithub]);

			react.useEffect(() => {
				return () => {
					requestRef.current += 1;
					githubRequestRef.current += 1;
				};
			}, []);

			react.useEffect(() => {
				if (typeof document === "undefined") return undefined;
				const onVisibility = () => {
					if (document.visibilityState === "visible") void load();
				};
				document.addEventListener("visibilitychange", onVisibility);
				return () => document.removeEventListener("visibilitychange", onVisibility);
			}, [load]);

			const weekIndex = data.weeks.indexOf(data.week);
			const previousWeek = weekIndex > 0 ? data.weeks[weekIndex - 1] : null;
			const nextWeek = weekIndex >= 0 && weekIndex < data.weeks.length - 1 ? data.weeks[weekIndex + 1] : null;

			let errorMessage = null;
			if (errorCode !== null) {
				if (errorCode === "no-snapshot") errorMessage = t("noSnapshot");
				else if (errorCode === "no-workspace") errorMessage = t("noWorkspace");
				else if (errorCode === "unreadable-snapshot") errorMessage = t("unreadable");
				else errorMessage = t("loadFailed");
			}

			return h(
				"div",
				{ className: "dsh-weekly-root" },
				h(
					"div",
					{ className: "dsh-weekly-inner" },
					h(
						"header",
						{ className: "dsh-weekly-head" },
						h(
							"div",
							{ className: "dsh-weekly-heading" },
							h("h1", { className: "dsh-weekly-title" }, data.week),
							data.start.length > 0 && data.end.length > 0
								? h("div", { className: "dsh-weekly-range" }, data.start + " → " + data.end)
								: null,
							data.generated === null
								? null
								: h("div", { className: "dsh-weekly-meta" }, t("generated", { time: data.generated })),
							revealError !== null ? h("div", { className: "dsh-weekly-meta" }, t("openFailed")) : null,
						),
						h(
							"div",
							{ className: "dsh-weekly-actions" },
							h(
								"button",
								{
									type: "button",
									className: "dsh-weekly-btn is-icon",
									onClick: () => void openLocation(),
									disabled: revealing || busy,
									"aria-label": revealing ? t("opening") : t("openLocation"),
									title: revealing ? t("opening") : t("openLocation"),
								},
								h(WeeklyFolderIcon),
							),
							h(
								"div",
								{ className: "dsh-weekly-nav", role: "group", "aria-label": t("pageTitle") },
								h(
									"button",
									{
										type: "button",
										className: "dsh-weekly-btn",
										onClick: () => void load(previousWeek),
										disabled: busy || previousWeek === null,
										"aria-label": t("previousWeek"),
										title: t("previousWeek"),
									},
									h(WeeklyChevronIcon, { direction: "left" }),
								),
								h(
									"button",
									{
										type: "button",
										className: "dsh-weekly-btn",
										onClick: () => {
											if (nextWeek !== null) void load(nextWeek);
											else if (typeof onLive === "function") onLive();
										},
										disabled: busy || (nextWeek === null && typeof onLive !== "function"),
										"aria-label": nextWeek === null && typeof onLive === "function" ? t("panelThisWeek") : t("nextWeek"),
										title: nextWeek === null && typeof onLive === "function" ? t("panelThisWeek") : t("nextWeek"),
									},
									h(WeeklyChevronIcon, { direction: "right" }),
								),
							),
							h(
								"button",
								{
									type: "button",
									className: "dsh-weekly-btn is-icon",
									onClick: () => void load(),
									disabled: busy,
									"aria-label": busy ? t("refreshing") : t("refresh"),
									title: busy ? t("refreshing") : t("refresh"),
								},
								h(WeeklyRefreshIcon, { spinning: busy }),
							),
						),
					),
					errorMessage === null
						? null
						: h(
								"div",
								{ className: "dsh-weekly-banner" },
								h("span", { className: "dsh-weekly-banner-text", role: "status" }, errorMessage),
								h(
									"button",
									{ type: "button", className: "dsh-weekly-btn", onClick: () => void load(), disabled: busy },
									t("retry"),
								),
							),
					h(WeeklySummary, {
						board: data.board,
						finished: data.finished.map((entry) => entry.title),
						newNames: (data.newProjects ?? []).map((entry) => entry.title),
						newCount: data.counts.new === null ? 0 : data.counts.new,
						t,
					}),
					h(WeeklyInProgress, { data, t }),
					h(WeeklyCode, { github, t, onRetry: () => void loadGithub(data.week) }),
				),
			);
		}


		// ------------------------------------------------------------------
		// This week (live)
		// ------------------------------------------------------------------

		/**
		 * The live week as the host builds it: what finished, what is active and
		 * the numbers behind them. Everything is coerced, so a partial answer
		 * cannot break the page.
		 * @param {unknown} payload
		 * @returns {{ data: object } | { error: string }}
		 */
		function thisWeekNormalizePayload(payload) {
			if (payload === null || typeof payload !== "object" || payload.ok !== true) {
				return { error: payload !== null && typeof payload === "object" && typeof payload.error === "string" ? payload.error : "load-failed" };
			}
			const week = weeklyText(payload.week, 20);
			if (!/^\d{4}-W\d{2}$/.test(week)) return { error: "load-failed" };
			const dateOf = (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
			const done = [];
			for (const entry of Array.isArray(payload.done) ? payload.done : []) {
				if (entry === null || typeof entry !== "object") continue;
				const title = weeklyText(entry.title, 300);
				if (title.length === 0) continue;
				done.push({
					title,
					group: weeklyText(entry.group, 80) || null,
					date: dateOf(entry.date),
					archived: entry.archived === true,
				});
			}
			const active = [];
			for (const entry of Array.isArray(payload.active) ? payload.active : []) {
				if (entry === null || typeof entry !== "object") continue;
				const title = weeklyText(entry.title, 300);
				if (title.length === 0) continue;
				active.push({
					title,
					group: weeklyText(entry.group, 80) || null,
					date: dateOf(entry.date),
					notes: typeof entry.notes === "string" ? entry.notes.slice(0, 12_000) : "",
				});
			}
			const counts = {
				finished: asCount(payload.counts === undefined || payload.counts === null ? null : payload.counts.finished),
				new: asCount(payload.counts === undefined || payload.counts === null ? null : payload.counts.new),
				touched: asCount(payload.counts === undefined || payload.counts === null ? null : payload.counts.touched),
				archived: asCount(payload.counts === undefined || payload.counts === null ? null : payload.counts.archived),
			};
			const boardSource = payload.board !== null && typeof payload.board === "object" ? payload.board : {};
			const boardCount = (value) => {
				const number = Number(value);
				return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
			};
			const board = {
				total: boardCount(boardSource.total),
				idea: boardCount(boardSource.idea),
				active: boardCount(boardSource.active),
				paused: boardCount(boardSource.paused),
				done: boardCount(boardSource.done),
			};
			// A host that predates the status donut still has its active projects.
			if (board.active === null) board.active = active.length;
			const newProjects = [];
			for (const entry of Array.isArray(payload.newProjects) ? payload.newProjects : []) {
				if (entry === null || typeof entry !== "object") continue;
				const title = weeklyText(entry.title, 300);
				if (title.length === 0) continue;
				newProjects.push({ title, group: weeklyText(entry.group, 80) || null, date: dateOf(entry.date) });
			}
			return {
				data: {
					week,
					start: weeklyText(payload.start, 20),
					end: weeklyText(payload.end, 20),
					generated: weeklyText(payload.generated, 40) || null,
					counts,
					board,
					done: done.slice(0, 200),
					newProjects: newProjects.slice(0, 100),
					active: active.slice(0, 200),
				},
			};
		}

		/**
		 * Turn the host's active projects into the task list the weekly sections
		 * render: open checks first, then the finished ones, plus their PR refs.
		 * @param {Array<object>} active
		 * @returns {Array<object>}
		 */
		function thisWeekProjects(active) {
			if (!Array.isArray(active)) return [];
			return active.map((project, index) => ({
				title: project.title,
				group: project.group,
				date: project.date,
				tasks: taskRows(project.notes).map((row) => ({ done: row.checked === true, text: row.text })),
				refs: parsePrRefs(project.notes),
				key: project.title + "#" + String(index),
			}));
		}

		/**
		 * The week in progress, read from the board instead of the weekly archive.
		 * It carries the same sections as the review for what has already happened
		 * and shows the code strip in live mode, where the days still to come are
		 * dimmed.
		 */
		function ThisWeekPage({ t, onPrevious }) {
			const [state, setState] = react.useState({ data: null, error: null });
			const [busy, setBusy] = react.useState(true);
			const [github, setGithub] = react.useState({ state: "loading", data: null, error: null });
			const requestRef = react.useRef(0);
			const githubRequestRef = react.useRef(0);
			const data = state.data;
			const week = data === null ? null : data.week;

			const load = react.useCallback(async () => {
				const request = requestRef.current + 1;
				requestRef.current = request;
				setBusy(true);
				try {
					const response = await fetch(THIS_WEEK_ENDPOINT, { headers: { accept: "application/json" }, cache: "no-store" });
					const payload = await response.json().catch(() => null);
					if (request !== requestRef.current) return;
					const result = thisWeekNormalizePayload(payload);
					if (result.error !== undefined) {
						setState((previous) => ({ data: previous.data, error: result.error }));
						return;
					}
					setState({ data: result.data, error: null });
				} catch {
					if (request !== requestRef.current) return;
					setState((previous) => ({ data: previous.data, error: "load-failed" }));
				} finally {
					if (request === requestRef.current) setBusy(false);
				}
			}, []);

			const loadGithub = react.useCallback(async (targetWeek) => {
				const request = githubRequestRef.current + 1;
				githubRequestRef.current = request;
				setGithub((previous) => ({ state: "loading", data: previous.data, error: null }));
				try {
					const response = await fetch(WEEKLY_GITHUB_ENDPOINT + "?week=" + encodeURIComponent(targetWeek), {
						headers: { accept: "application/json" },
						cache: "no-store",
					});
					const payload = await response.json().catch(() => null);
					if (request !== githubRequestRef.current) return;
					const result = weeklyNormalizeGithub(payload, targetWeek);
					if (result.state === "ready") setGithub({ state: "ready", data: result.data, error: null });
					else setGithub({ state: "error", data: null, error: result.error });
				} catch {
					if (request !== githubRequestRef.current) return;
					setGithub({ state: "error", data: null, error: "load-failed" });
				}
			}, []);

			react.useEffect(() => {
				void load();
			}, [load]);

			react.useEffect(() => {
				if (week === null) return;
				void loadGithub(week);
			}, [week, loadGithub]);

			// Coming back to the tab re-reads the live week; a weekly review does not
			// need this, the board moves while the page is open.
			react.useEffect(() => {
				if (typeof document === "undefined") return undefined;
				const onVisibility = () => {
					if (document.visibilityState === "visible") void load();
				};
				document.addEventListener("visibilitychange", onVisibility);
				return () => document.removeEventListener("visibilitychange", onVisibility);
			}, [load]);

			react.useEffect(() => {
				return () => {
					requestRef.current += 1;
					githubRequestRef.current += 1;
				};
			}, []);

			const projects = react.useMemo(() => (data === null ? [] : thisWeekProjects(data.active)), [data]);

			const errorMessage = state.error === null ? null : t(state.error === "no-workspace" ? "noWorkspace" : "thisWeekFailed");
			const today = weeklyTodayIso();
			// The title is stable while the board is being read: it is just this week.
			const heading = data === null ? weeklyIsoWeekKey(new Date()) : data.week;

			return h(
				"div",
				{ className: "dsh-weekly-root" },
				h(
					"div",
					{ className: "dsh-weekly-inner" },
					h(
						"header",
						{ className: "dsh-weekly-head" },
						h(
							"div",
							{ className: "dsh-weekly-heading" },
							h("h1", { className: "dsh-weekly-title" }, heading),
							data === null || data.start.length === 0 || data.end.length === 0
								? null
								: h("div", { className: "dsh-weekly-range" }, data.start + " → " + data.end),
						),
						h(
							"div",
							{ className: "dsh-weekly-actions" },
							h(
								"div",
								{ className: "dsh-weekly-nav", role: "group", "aria-label": t("pageTitle") },
								h(
									"button",
									{
										type: "button",
										className: "dsh-weekly-btn",
										onClick: () => {
											if (typeof onPrevious === "function") onPrevious();
										},
										disabled: busy || typeof onPrevious !== "function",
										"aria-label": t("previousWeek"),
										title: t("previousWeek"),
									},
									h(WeeklyChevronIcon, { direction: "left" }),
								),
								h(
									"button",
									{
										type: "button",
										className: "dsh-weekly-btn",
										disabled: true,
										"aria-label": t("nextWeek"),
										title: t("nextWeek"),
									},
									h(WeeklyChevronIcon, { direction: "right" }),
								),
							),
							h(
								"button",
								{
									type: "button",
									className: "dsh-weekly-btn is-icon",
									onClick: () => void load(),
									disabled: busy,
									"aria-label": busy ? t("refreshing") : t("refresh"),
									title: busy ? t("refreshing") : t("refresh"),
								},
								h(WeeklyRefreshIcon, { spinning: busy }),
							),
						),
					),
					errorMessage === null
						? null
						: h(
								"div",
								{ className: "dsh-weekly-banner" },
								h("span", { className: "dsh-weekly-banner-text", role: "status" }, errorMessage),
								h("button", { type: "button", className: "dsh-weekly-btn", onClick: () => void load(), disabled: busy }, t("retry")),
							),
					data === null
						? h("p", { className: "dsh-weekly-empty", role: "status" }, t("thisWeekLoading"))
						: h(
								react.Fragment,
								null,
								h(WeeklySummary, {
									board: data.board,
									finished: data.done.map((entry) => entry.title),
									newNames: data.newProjects.map((entry) => entry.title),
									newCount: data.counts.new,
									t,
								}),
								h(WeeklyInProgress, { data: { inProgress: projects, end: today }, t }),
								h(WeeklyCode, { github, live: true, t, onRetry: () => void loadGithub(data.week) }),
							),
				),
			);
		}

		/**
		 * The weekly panel is one timeline: the week in progress is the newest
		 * page and the archived snapshots follow it. Both pages share the same
		 * header grammar, so paging feels like moving between weeks, not between
		 * two features.
		 */
		function WeeklyPanel({ t }) {
			const [live, setLive] = react.useState(true);
			return live
				? h(ThisWeekPage, { t, onPrevious: () => setLive(false) })
				: h(WeeklyPage, { t, onLive: () => setLive(true) });
		}

		function projectCountLabel(count, t) {
			return (count === 1 ? t("countOne") : t("countMany")).replace("{count}", String(count));
		}

		/** Services this browser plugin needs before apply runs. */
		const inject = ["slots", "locale"];

		/**
		 * Cordis plugin entry for the browser half.
		 * @param {object} ctx client context with slots and locale services.
		 */
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), "dsh-kanban: dictionaries");
			ctx.effect(() => injectStyles(), "dsh-kanban: styles");
			ctx.slots.inject("sidebar.panellist", () =>
				ctx.slots.register(
					{ name: "sidebar.panellist", id: PANEL_ID, order: 1, label: () => t("panel"), locale: NS },
					KanbanIcon,
				),
			);
			ctx.slots.inject("main", () =>
				ctx.slots.register(
					{ name: "main", key: PANEL_ID, locale: NS },
					(props) => h(KanbanPage, { ...props, clientCtx: ctx, t }),
				),
			);
			const wt = ctx.locale.bind(WEEKLY_NS);
			ctx.effect(() => ctx.locale.register(WEEKLY_NS, WEEKLY_DICTIONARIES), "dsh-kanban: weekly dictionaries");
			ctx.effect(() => injectWeeklyStyles(), "dsh-kanban: weekly styles");
			ctx.slots.inject("sidebar.panellist", () =>
				ctx.slots.register(
					{ name: "sidebar.panellist", id: WEEKLY_PANEL_ID, order: 2, label: () => wt("panel"), locale: WEEKLY_NS },
					WeeklyIcon,
				),
			);
			ctx.slots.inject("main", () =>
				ctx.slots.register(
					{ name: "main", key: WEEKLY_PANEL_ID, locale: WEEKLY_NS },
					(props) => h(WeeklyPanel, { ...props, t: wt }),
				),
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.__internals = {
			renderMarkdown,
			splitBlocks,
			buildSections,
			parseList,
			listToHtml,
			toggleTask,
			taskRows,
			setTaskText,
			insertTaskAfter,
			appendTask,
			indentTask,
			moveTask,
			moveTaskTo,
			canDropTask,
			removeTask,
			scanComments,
			stripComments,
			parsePrRefs,
			normalizePrRef,
			appendPrRef,
			prDiffSquares,
			prFormatCount,
			prAgeOf,
			prRelativeTime,
			MAX_PRS_PER_PROJECT,
			MAX_PRS_TOTAL,
			PR_REFRESH_MS,
			ProjectPrStrip,
			DICTIONARIES,
			renderInline,
			escapeHtml,
			normalizeBoard,
			normalizeGroups,
			normalizeListIndent,
			fitColumns,
			allocateColumns,
			groupTrack,
			resolveLoadedBoard,
			nextInCycle,
			filterByStatus,
			dropArchivedProjects,
			newlineContinuation,
			indentLines,
			moveLines,
			wrapInline,
			linkInline,
			backspaceListMarker,
			DEFAULT_GROUPS,
			ProjectCard,
			ProjectEditor,
			GroupSection,
			GroupsPopover,
			KanbanPage,
			StatusBadge,
			MarkdownView,
			MarkdownList,
			MarkdownListItem,
			MarkdownTaskEditor,
			WeeklyPage,
			WeeklyIcon,
			WeeklySummary,
			WeeklyInProgress,
			WeeklyCode,
			ThisWeekPage,
			WeeklyPanel,
			thisWeekNormalizePayload,
			thisWeekProjects,
			weeklyNormalizePayload,
			weeklyNormalizeGithub,
			weeklyAgeDays,
			WEEKLY_DICTIONARIES,
			PANEL_ID,
			NS,
		};
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map
