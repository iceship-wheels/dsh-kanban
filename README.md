# dsh-plugin-kanban

给 DeepSeek Harness 侧边栏用的项目看板：把 Markdown 项目卡片按分组排进多列，列数随窗口自适应，支持清单和可折叠标题。

**简体中文** | [English](README.en.md)

![项目看板示例：工作、学习、其他三个分组，共 11 个项目](docs/board.zh.png)

本 README 是部署指南。插件没有运行时依赖，也没有构建步骤；`lib/` 就是发布代码。

## 环境要求

- DeepSeek Harness 桌面版（插件会安装到 `desktop` profile）
- 只有跑测试时才需要 Node.js 20.11+（用到 `import.meta.dirname`）；运行时的 React 由 DSH 提供
- 可选：[GitHub CLI](https://cli.github.com/)（`gh`），用于周报里的代码热力图；没装也不影响其他功能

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
3. 页头有 **分组**（可重命名/添加/删除分组）和状态筛选。
4. 看板保存到 `$DSH_HOME/kanban/board.json`（默认 `~/.dsh/kanban/board.json`）。如果看板很重要，升级前先备份这个文件。
5. 在 **已完成** 状态停留 3 天且没有编辑的项目，会移到 `$DSH_HOME/kanban/archive/` 下的每周 Markdown 记录里（见下文）。

## 示例数据

`examples/` 里有两份可以直接使用的示例看板：`board.zh.json`（中文）和 `board.en.json`（英文）。两份都是 3 个分组、11 个项目，覆盖四种状态，以及标题、清单、引用、行内代码等 Markdown 写法；上方截图就是用 `board.zh.json` 渲染的。

想先看看效果，先备份原看板，再用示例覆盖：

```bash
cp ~/.dsh/kanban/board.json ~/.dsh/kanban/board.json.bak   # 先备份
cp examples/board.zh.json ~/.dsh/kanban/board.json
```

刷新看板即可。注意：示例里的「已完成」项目如果超过 3 天没有编辑，会被自动整理归档，这是正常行为。

## 自动整理

宿主部分运行期间，看板每天（按本地日期）自动整理一次：

- 项目在 **已完成** 状态停留 3 天且期间没有编辑（以 `updatedAt` 计）时，会从看板移除，并追加到当周的记录。
- 记录是 `$DSH_HOME/kanban/archive/` 下的 Markdown 文件，每个 ISO 周一个（如 `2026-W45.md`）。每条记录包含标题、最后编辑时间、创建时间、分组、归档时间和完整笔记，相当于一份每周完成事项日志。记录只追加：整理重试也不会把同一个项目记两次。
- 检查在宿主启动时、每 30 分钟，以及每次打开看板时进行；每天最多真正整理一次，DSH 关闭期间错过的那天会在下次启动时补上。
- `$DSH_HOME/kanban/automation.json` 记录上次运行时间和已归档项目的 id。这些 id 相当于墓碑，所以仍持有旧看板的浏览器无法在下次保存时把已清掉的项目写回来。
- 启动 DeepSeek Harness 前，在宿主环境里设置 `DSH_KANBAN_AUTOMATION=off`（也支持 `0`、`false`、`disabled`）可以关闭自动整理。
- 归档就是普通 Markdown：可以直接阅读、编辑，或备份到 DSH 之外。其他状态的项目不会被改动。

## 每周面板

插件还在左侧边栏的 **Kanban** 旁提供 **Weekly** 面板。它读取本工作区的 `weekly/YYYY-Www.md` 快照，显示最新一周——一行摘要、已完成项目和一个小的活动图表——并用 **‹ / ›** 切换周。右上角的 **打开位置** 按钮会在系统文件管理器中定位当前周的快照文件（宿主通过 `/dsh-kanban/api/reveal` 打开，不经过插件读取或改写内容）。它由同一个宿主半部分在 `/dsh-kanban/api/weekly` 提供，并且从不写文件。

### 代码热力图

周报里还有一块**社区贡献月历**，只统计**公开开源社区**，不再看整个 GitHub 账号。它沿用页面本身的排版语言（扁平、细线分隔、页面主色），不是 GitHub 的绿色格子：

- **月历视图**：7 列（周一~周日）× 该月覆盖的周，格子只显示日期，颜色越深当天贡献越多；具体次数悬停可见，选中周有浅色底，相邻月份的日子淡化显示。
- **右侧不突出总次数**，而是一个左对齐标签、右对齐数字的三列表格（**提交 / PR / 评审**）：**本月**汇总用最大字号，**公开社区**逐行列出各仓库的同一组数字，**本周**用主题色强调——列头只出现一次，数字按列对齐。
- 范围是**所选周所在的月份、前后各多一周**（例如 2026-11 的窗口是 10-19 → 12-13），所以月历角落的相邻月日期也有数据。
- 社区贡献的判定：在窗口内**提了 PR、开了 issue 或评审了代码**，并且仓库是**公开、非 fork、不属于本人**；也可以直接在配置里指定。提交数只统计已经算作社区的仓库，所以镜像/私有仓库的推送不会混进来。

数据由宿主的 `lib/github.js` 调用本机 `gh` CLI 获取（PR/issue/评审走 GraphQL 搜索，提交按社区仓库查默认分支历史），**插件不读取、不保存 token**。

使用条件：

- 安装 GitHub CLI 并 `gh auth login`；找不到 `gh` 或未登录时，面板会显示可重试的提示，不影响其余内容。
- 结果按**月**缓存 5 分钟，翻周不会反复请求；路由是只读的 `/dsh-kanban/api/github`。

默认跟踪 **`sgl-project/sglang`、`sgl-project/sgl-kernel-npu`** 两个社区，并自动加入本月有 PR/评审/issue 的其他公开社区。可选配置（插件行的 `config`，写在 profile 的 `cordis.patch.yml` 里）：

```yaml
- id: dsh-kanban
  name: dsh-plugin-kanban
  config:
    github: false                                              # 关闭热力图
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

数据来自本地 `gh` CLI（与热力图相同的前提：安装 `gh` 并 `gh auth login`；
插件不读取也不保存 token）。看板打开期间**每 2 小时**自动刷新关联 PR；
点击卡片上的**刷新按钮**立即强制刷新（绕过错峰缓存）。
每个项目最多跟踪 8 个 PR，整块看板最多 60 个。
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
node test/smoke.mjs            # 单元、组件和实际路由测试
node test/layout-harness.mjs   # 生成 .tmp/harness-{short,tall}.html
node test/editor-harness.mjs   # 生成 .tmp/editor.html（编辑器排版）
node tools/board-screenshot.mjs # 重新生成 docs/board.{zh,en}.png（需要本机 Chrome/Edge）
```

`lib/client.js` 是浏览器 bundle（通过 `window.__ModuleLoader__` 加载），`lib/index.js` 是宿主部分；没有编译步骤。截图脚本用示例数据和真实组件渲染看板，设置 `CHROME_PATH` 可以指定浏览器路径。
