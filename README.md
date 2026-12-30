# dsh-plugin-kanban

给 DeepSeek Harness 侧边栏用的项目看板：把 Markdown 项目卡片按分组排进多列，列数随窗口自适应；卡片按状态带一层很淡的底色、投影里也带一点同色，清单可以直接在卡片上编辑，标题可以折叠。

**简体中文** | [English](README.en.md)

![项目看板示例：工作、学习、其他三个分组，共 11 个项目](docs/board.zh.png)

本 README 是部署指南。插件没有运行时依赖，也没有构建步骤；`lib/` 就是发布代码。

## 环境要求

- DeepSeek Harness 桌面版（插件会安装到 `desktop` profile）
- 只有跑测试时才需要 Node.js 20.11+（用到 `import.meta.dirname`）；运行时的 React 由 DSH 提供
- 可选：[GitHub CLI](https://cli.github.com/)（`gh`），用于周报页脚的代码活动数据；没装也不影响其他功能

## 安装

推荐用插件管理器（界面或 `plugin_manager` 工具）把这个目录作为 bundle 安装：

```text
plugin_manager install_bundle C:\path\to\dsh-kanban
```

或者用命令行：

```bash
dsh plugin --profile desktop add C:\path\to\dsh-kanban
```

两种方式都会在 profile 里写入指向本目录的 `link:` 依赖，并把 `dsh-plugin-kanban` 加进 `dsh.profile.bundles`，所以之后替换目录即可完成升级。

手动安装：在 `~/.dsh/profiles/desktop/package.json` 的 dependencies 里加上下面一行，并把包名追加到 `dsh.profile.bundles`：

```json
"dsh-plugin-kanban": "link:C:/path/to/dsh-kanban"
```

## 安装或升级后：重启一次

插件还有一个负责读写看板文件的宿主部分。重启 DeepSeek Harness 后它才会加载；在此之前，看板会显示一条提示，你的改动只保留在当前窗口里，等宿主下次重启后再写入文件。

## 验证

1. 左侧边栏出现 **Kanban**（项目看板）入口。
2. 打开它，点击 **新建项目**，写点 Markdown，然后保存。
3. 页头有 **分组**（可重命名/添加/删除分组）和状态筛选。**全部**默认收起已完成项目；右侧的眼睛开关可将它们混入全部视图，**已完成**筛选始终可单独查看。
4. 看板保存到 `$DSH_HOME/kanban/board.json`（默认 `~/.dsh/kanban/board.json`）。如果看板很重要，升级前先备份这个文件。
5. 在 **已完成** 状态停留 48 小时且没有编辑的项目，会移到 `$DSH_HOME/kanban/archive/` 下的每周 Markdown 记录里（见下文）。

## 原生对话与卡片上下文

页头的 **对话** 按钮会在看板右侧打开 DSH 的原生 Conversation。消息、Composer、模型与工具、审批和上下文注入行全部由 DSH 渲染，本插件不实现聊天界面，也不拦截模型请求。侧栏里的会话按**临时对话**处理：第一次打开会在最近使用的 DSH 工作区创建一个专用会话；标题栏标记“临时”，**临时对话** 按钮会先通过 DSH 原生工作区归档接口归档当前会话（并停止它的运行中工作），再在当前工作区新建一个普通会话，且明确使用 `standard`（标准）模式，不复用当前会话或上次选择的 PTC/Creator 模式。点击侧栏关闭按钮或顶部已激活的 **对话** 按钮也会归档当前临时会话并清空当前指针，所以下次打开会得到新的临时会话；侧栏始终只跟踪一个当前会话。

这里的“临时”是 **DSH 原生归档**：会话从默认历史列表隐藏，但不是删除，仍可在 DSH 的归档 / 全部会话视图中取消归档并重新打开。取消归档后的旧会话会回到 DSH 原生会话列表，不会自动重新成为看板侧栏的当前会话。归档在正常关闭、替换临时会话或失败的归档重试路径中执行；如果进程被强制结束，没来得及执行归档的会话仍可能留在历史中。若客户端已经更新而宿主尚未加载对应上下文接口，看板仍会提示完全重启 DSH。

打开这个专用会话时，看板会向宿主登记它是 Kanban 会话。每当该会话的原生 Agent 创建或恢复时，插件在它自己的 `agent.ctx` 作用域挂上一份原生系统提示词，在首次模型步骤自动生效，且不会出现在其他 DSH 会话里。提示词说明 `board.json` 的字段与约束、如何用原生文件工具直接修改卡片、两空格缩进的任务清单写法，以及 `notes` 里 `<!-- pr: owner/repo#123 -->` / `prs:` 多 PR 注释格式、URL 写法和每卡最多 8 个 PR 的显示限制。提示词是同一来源的稳定 section，恢复会话不会重复堆积；它保持精简（约 1.1k 字符），避免与原生工具说明重复。

鼠标悬停在项目卡片上，点击卡片右上角的**对话气泡加号**，这张卡片就加入当前侧栏会话的原生运行时上下文；再点一次移除。加入或移除都不会自动发送消息，而是在下一次模型步骤前由 DSH 的 `systemPrompt.context` 注入：内容不变时不重复追加，变化时由 DSH 追加一份替代旧版本的快照，在对话里显示为原生上下文注入行。上下文是每行一张卡片的紧凑 JSON，来自 `board.json` 的 `id/title/status/group/updatedAt/notes`，省略 `createdAt`、空笔记和缩进空白；长笔记会被截断并提示模型直接读取看板文件。为省 token，快照只在**用户加入/移除卡片或从看板界面保存**后刷新；原生 Agent 用工具直接改 JSON 不会触发新的运行时快照，避免把它刚做完的修改再注入一遍。快照会明确标记可能过期，编辑指南要求修改前先读取最新 `board.json`。

这里没有自定义的改板工具、差异确认框或 Action Card。要让 DSH 修改项目，直接在原生对话里说明；是否允许原生工具写文件由当前 DSH 会话的权限与沙箱决定。上下文会告诉模型看板 JSON 的位置和“仅使用原生工具直接编辑”的约束。侧栏打开且没有正在编辑的卡片时，看板约每 1.5 秒检查一次宿主保存标记，因此原生工具对 `board.json` 的合法改写会自动出现在当前页。若轮询恰逢文件写入中途，它只等待下一轮，不会把文件当作损坏内容移走。**原生工具和看板编辑器是两条独立写入路径，请避免同一时刻手动保存同一张正在由模型修改的卡片。**

已登记的 Kanban 会话和各自的卡片集合保存在 `$DSH_HOME/kanban/context.json`，按原生 Session ID 区分；它不写进 `board.json`。仅刷新网页只会热更新客户端；更新插件后必须**完全退出并重新打开 DeepSeek Harness**，新的宿主上下文提供者、编辑指南、上下文缓存和 `/dsh-kanban/api/context` 路由才会生效。若客户端已更新而宿主没有，看板会显示重启提示。

## 编辑任务

卡片上的清单可以直接改，不用先打开 Markdown 编辑器：

- **点击任务文字**就在原位置编辑；光标落在点击的位置（这一行带行内 Markdown 时落在末尾）。正在编辑的那一行只是底色稍深，没有边框和聚焦框，文字也不会挪位。
- **Enter** 保存并新增下一条，然后继续输入，可以一路敲下去。
- **Shift+Enter / Ctrl+Enter** 只保存不新增；**Esc** 放弃这次的改动（新建后没写内容的空行会一并去掉）；点到别处也会保存。
- **Tab / Shift+Tab** 把这一行缩进成子任务、或退回上一级，它的子任务跟着一起移动。
- **Alt+↑ / ↓** 与上一条或下一条交换位置。
- **拖动整行**：直接按住某一行拖动（没有额外的手柄，也不额外占缩进）。拖到另一行的上 1/3 或下 1/3 就放到它的前面或后面，拖到行的中间则变成它的**子任务**；拖到哪一行旁边，就取哪一行的缩进层级。
- 勾选框行为不变：点一下即完成。所有改动都走同一条保存通道（改动后约 0.4 秒写入 `board.json`）。

**没有笔记的空卡片**上有一个 **＋ 添加任务**：点它就在这张空卡片上起一个清单并直接开始输入。已经有内容的卡片不显示这一行——新任务用 **Enter** 在末尾（或任意一行后面）追加。编辑器 **预览** 页里的清单同样可以这样改。

## 示例数据

`examples/` 里有两份可以直接使用的示例看板：`board.zh.json`（中文）和 `board.en.json`（英文）。两份都是 3 个分组、11 个项目，覆盖四种状态，以及标题、清单、引用、行内代码等 Markdown 写法；上方截图就是用 `board.zh.json` 渲染的。

想先看看效果，先备份原看板，再用示例覆盖：

```bash
cp ~/.dsh/kanban/board.json ~/.dsh/kanban/board.json.bak   # 先备份
cp examples/board.zh.json ~/.dsh/kanban/board.json
```

刷新看板即可。注意：示例里的「已完成」项目如果超过 48 小时没有编辑，会被自动整理归档，这是正常行为。

## 自动整理

宿主部分运行期间，看板会定期检查已完成的项目，通常每小时整理一次：

- 项目在 **已完成** 状态停留 48 小时（2 天）且期间没有编辑（以 `updatedAt` 计）时，会从看板移除，并追加到当周的记录。
- 记录是 `$DSH_HOME/kanban/archive/` 下的 Markdown 文件，每个 ISO 周一个（如 `2026-W45.md`）。每条记录包含标题、最后编辑时间、创建时间、分组、归档时间和完整笔记，相当于一份每周完成事项日志。记录只追加：整理重试也不会把同一个项目记两次。
- 检查在宿主启动时、每 30 分钟，以及每次打开看板时进行；两次整理至少间隔 1 小时，所以项目大约在满 48 小时后被移走。DSH 关闭期间错过的检查会在下次启动时补上。
- `$DSH_HOME/kanban/automation.json` 记录上次运行时间和已归档项目的 id。这些 id 相当于墓碑，所以仍持有旧看板的浏览器无法在下次保存时把已清掉的项目写回来。
- 启动 DeepSeek Harness 前，在宿主环境里设置 `DSH_KANBAN_AUTOMATION=off`（也支持 `0`、`false`、`disabled`）可以关闭自动整理。
- 归档就是普通 Markdown：可以直接阅读、编辑，或备份到 DSH 之外。其他状态的项目不会被改动。

## 每周面板

插件还在左侧边栏的 **Kanban** 旁提供 **Weekly** 面板。它把每周的工作排成一条时间线：**最新一页是正在进行的本周（实时数据）**，用 **‹ / ›** 往回翻已归档的周报快照。

实时页不读快照，而是直接读看板和本周的归档记录，随看板变化：

- **当前状况**：看板此刻的状态构成，画成一张环形图（想法 / 进行中 / 已暂停 / 已完成），颜色和看板状态色一致，中间是项目总数；
- **本周变化**：直接写出项目名——本周收尾了哪几个、新来了哪几个；不再有「本周对比上周」的数字表；
- **在推进**：看板上所有进行中的项目，未打勾的待办排在前面，一周以上没更新的标出「N 天未动」；
- **代码**：本周七天的代码活动，还没到的日子淡出。

往回翻到的归档周报页则是：

- **当前状况**：快照那一刻的状态构成，同一张环形图；
- **本周变化**：那一周收尾的项目名；快照只记了新增项目的数量、没记名字，所以新增一项在归档页只有数量；
- **在推进**：快照里仍在推的项目，同样按未完成项排在前面，并标出「N 天未动」；
- **代码**：那一周的代码活动（见下）。

归档页右上角的文件夹按钮会在系统文件管理器中定位所选周的快照文件（宿主通过 `/dsh-kanban/api/reveal` 打开，不经过插件读取或改写内容）。归档页由 `/dsh-kanban/api/weekly` 提供，实时页由 `/dsh-kanban/api/this-week` 现算，两者都从不写文件。

### 代码活动

页脚只保留一窄条代码信息，范围仍是**公开开源社区**，而不是整个 GitHub 账号：

- **所选周**（实时页就是本周）的 7 天活动格：一格一天，颜色越深当天贡献越多，悬停可看具体次数；实时页里还没到的日子淡出；
- 中间是**四周对比**的条形图：这一周和过去三周，提交 / PR / 评审各一组，每组四根柱；颜色由深到浅表示由近到远，柱顶是具体次数，悬停可看是哪一周；
- 右侧是各**公开社区**的本周贡献，每个仓库一行：左边仓库名，中间一条按提交 / PR / 评审分段的横条（长度按本周贡献最多的仓库归一），右边是三个具体数字。

四周历史随所选周滚动（实时页就是本周加前三周），宿主为此把取数窗口往前多取三周；社区贡献的判定是：在**所选周**内**提了 PR、开了 issue 或评审了代码**，并且仓库是**公开、非 fork、不属于本人**；也可以直接在配置里指定。提交数只统计已经算作社区的仓库，所以镜像/私有仓库的推送不会混进来。

数据由宿主的 `lib/github.js` 调用本机 `gh` CLI 获取（PR/issue/评审走 GraphQL 搜索，提交按社区仓库查默认分支历史），**插件不读取、不保存 token**。

使用条件：

- 安装 GitHub CLI 并 `gh auth login`；找不到 `gh` 或未登录时，面板会显示可重试的提示，不影响其余内容。
- 结果按**月**缓存 5 分钟，翻周不会反复请求；路由是只读的 `/dsh-kanban/api/github`。

默认跟踪 **`sgl-project/sglang`、`sgl-project/sgl-kernel-npu`** 两个社区，并自动加入本月有 PR/评审/issue 的其他公开社区。可选配置（插件行的 `config`，写在 profile 的 `cordis.patch.yml` 里）：

```yaml
- id: dsh-kanban
  name: dsh-plugin-kanban
  config:
    github: false                                              # 关闭代码活动
    githubPath: C:\Program Files\GitHub CLI\gh.exe             # gh 不在 PATH 时指定
    githubCacheSeconds: 300                                    # 缓存秒数
    # 指定社区时这份列表就是全部（不再自动发现），支持任意 owner/repo
    githubRepos:
      - sgl-project/sglang
      - sgl-project/sgl-kernel-npu
      - vllm-project/vllm
```

## 关联拉取请求（PR）

项目卡片可以跟踪它背后的 PR。在项目的笔记里加一条标记注释即可——编辑器的
**关联 PR** 按钮会在光标处插入一条：

```markdown
<!-- pr: sgl-project/sglang#51016 -->
```

一条注释可以放多个 PR（YAML 风格列表），也可以直接写 github.com 链接
（带 `/files`、`/changes` 等后缀也可以）：

```markdown
<!-- pr:
- https://github.com/sgl-project/sglang/pull/51016
- https://github.com/sgl-project/sgl-kernel-npu/pull/1054/changes
-->
```

注释本身在渲染后的笔记中不可见（和普通 markdown 注释一样）；卡片顶部会出现
一条紧凑的 PR 栏（置顶于标题上方），每个 PR 一行，展示：

- **状态**——开启 / 草稿 / 已合并 / 已关闭，沿用 GitHub 的配色；
- **编号与标题**——点击编号打开 PR；
- **head 分支**——点击打开 GitHub 上的分支（自动识别 fork）；
- **+ / − 行数**，附按比例着色的 diff 条；
- **CI 状态**——悬停查看失败的检查名称，点击打开 PR 的检查页；
- **开放天数**（已结束的 PR 计到合并/关闭为止）；
- **未解决的评审评论数**与评审结论（已通过 / 要求修改）。

数据来自本地 `gh` CLI（与代码活动相同的前提：安装 `gh` 并 `gh auth login`；
插件不读取也不保存 token）。看板打开期间**每 2 小时**自动刷新关联 PR；
点击卡片上的**刷新按钮**立即强制刷新（绕过错峰缓存）。

状态同时缓存在 `$DSH_HOME/kanban/cache/prs.json`：打开看板时先把缓存立刻显示出来，
过期的 PR 在后台刷新（刷新图标转圈，完成后自动更新），所以加载页面不再等 `gh`；
刷新失败时保留上一次的好数据。每个项目最多跟踪 8 个 PR，整块看板最多 60 个。
路由 `/dsh-kanban/api/prs` 只读；插件行可选配置：

```yaml
- id: dsh-kanban
  name: dsh-plugin-kanban
  config:
    prCacheSeconds: 60        # 单个 PR 的缓存秒数；刷新按钮会绕过缓存
```

`github: false`（或 `DSH_KANBAN_GITHUB=off`）同样会关闭 PR 数据；标记仍保留
在笔记里，PR 栏改为显示提示。

## 升级

```bash
git pull          # 或者直接替换目录
```

然后重启 DeepSeek Harness。用 `link:` 安装的无需重装；读取时，版本 1 的看板文件会自动迁移。

## 卸载

```text
plugin_manager remove_bundle dsh-plugin-kanban
```

或者：

```bash
dsh plugin --profile desktop remove dsh-plugin-kanban
```

看板文件会保留。想重置看板，删除 `~/.dsh/kanban/board.json` 即可。

## 常见问题

- **侧边栏没有入口**：确认 profile 的 `dsh.profile.bundles` 里有 `dsh-plugin-kanban`，并且该包能在 profile 的 `node_modules` 里解析；然后重启 DSH。
- **提示宿主部分版本过旧**：重启 DeepSeek Harness。
- **看板文件读不出来**：宿主会把损坏的文件移到一边，并以空看板启动；需要的话从备份恢复。
- **升级后页面没有加载**：重启一次 DSH；浏览器部分按应用启动缓存。

## 开发

```bash
npm install --ignore-scripts
node test/smoke.mjs                 # 单元、组件和实际路由测试
node test/layout-harness.mjs        # 生成 .tmp/harness-{short,tall}.html
node test/editor-harness.mjs        # 生成 .tmp/editor.html（编辑器排版）
node test/task-editor-browser.mjs   # 在无头 Chrome 里实际操作任务行（需要本机 Chrome/Edge）
node tools/board-screenshot.mjs     # 重新生成 docs/board.{zh,en}.png（需要本机 Chrome/Edge）
```

`lib/client.js` 是浏览器 bundle（通过 `window.__ModuleLoader__` 加载），`lib/index.js` 是宿主部分；没有编译步骤。截图脚本用示例数据和真实组件渲染看板，设置 `CHROME_PATH` 可以指定浏览器路径。
