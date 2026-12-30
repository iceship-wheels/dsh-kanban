# dsh-plugin-kanban

A project kanban board for the DeepSeek Harness sidebar: markdown project tiles in grouped
columns that fit the window; each tile carries a whisper of its status colour in the background
and in its shadow, with checklists you edit in place and foldable headings.

[简体中文](README.md) | **English**

![The Kanban board with Work, Learn, and Others groups and 11 projects](docs/board.en.png)

This README is the deploy guide. The plugin has no runtime dependencies and no build step;
`lib/` is the shipped code.

## Requirements

- DeepSeek Harness desktop (the plugin installs into the `desktop` profile)
- Node.js 20.11+ only for running the tests (`import.meta.dirname`); DSH provides React
  at runtime
- Optional: the [GitHub CLI](https://cli.github.com/) (`gh`) for the weekly code
  activity band; everything else works without it

## Install

Recommended: install the folder as a bundle with the plugin manager (UI, or the
`plugin_manager` tool):

```text
plugin_manager install_bundle C:\path\to\dsh-kanban
```

Or from a CLI:

```bash
dsh plugin --profile desktop add C:\path\to\dsh-kanban
```

Either way the profile gets a `link:` dependency on this folder plus `dsh-plugin-kanban`
in `dsh.profile.bundles`, so editing/replacing the folder is enough to upgrade.

Manual alternative: add this to the dependencies of
`~/.dsh/profiles/desktop/package.json` and append the package name to `dsh.profile.bundles`:

```json
"dsh-plugin-kanban": "link:C:/path/to/dsh-kanban"
```

## After install or upgrade: restart once

The plugin has a host half that serves the board file. Restart DeepSeek Harness so it
loads. Until then the board shows a banner and keeps your changes in the window; they are
persisted on the next host restart.

## Verify

1. A **Kanban** entry appears in the left sidebar.
2. Open it, click **New project**, write markdown, save.
3. Header has **Groups** (rename/add/remove groups) and status filters. **All** hides
   completed projects by default; the adjacent eye toggle includes them, while the
   **Done** filter always shows them on their own.
4. The board is saved to `$DSH_HOME/kanban/board.json` (`~/.dsh/kanban/board.json` by
   default). Back up that file before upgrading if the board matters.
5. Finished projects that sit in **done** for 48 hours (two days) without an
   edit move to a weekly markdown record under `$DSH_HOME/kanban/archive/` (see
   below).

## Native chat and card context

The **Chat** button in the board header opens the native DSH Conversation in a pane on the right. Messages, the composer, model and tool controls, approvals, and context-injection rows all come from DSH; this plugin does not implement a chat UI or intercept model requests. Conversations in this pane are **temporary**: the first open creates one dedicated Session in the most recently used DSH Workspace; the header marks it **Temp**. The **Temp chat** button first archives the current Session through DSH's native Workspace archive API (stopping any running work), then creates a new ordinary Session in the current Workspace using DSH's `standard` mode explicitly instead of reusing the current Session or a previously selected PTC/Creator mode. Clicking the pane's close button or the active **Chat** header button also archives the current temporary Session and clears the current pointer, so the next open starts a new temporary Session; the pane always tracks only one current Session.

Here, **temporary** means **native DSH archive**: the Session is hidden from the default history list, not deleted, and remains restorable by unarchiving it in DSH's archive / all-sessions view. An unarchived old Session returns to the native DSH Session list and does not automatically become the pane's current Session again. Archiving runs on normal close, when replacing a temporary chat, and on retry after an archive failure; if the process is killed, a Session whose archive did not run may remain in history. If the client has updated before its Host has loaded the matching context API, the board still shows the notice to fully restart DSH.

Opening that dedicated conversation registers it with the host as a Kanban conversation. Whenever its native Agent is created or resumed, the plugin attaches a native system-prompt section to that Agent's own `agent.ctx`; it takes effect on the first model step and never appears in other DSH Sessions. The guide explains the `board.json` fields and constraints, how to edit cards directly with native file tools, two-space-indented Markdown task lists, and the `notes` PR syntax: `<!-- pr: owner/repo#123 -->`, `prs:`, GitHub URL forms, and the display limit of eight PRs per card. This is one stable section from one source, so resuming the conversation does not accumulate duplicate copies; it stays compact (about 1.1k characters) and avoids repeating native tool instructions.

Hover a project card and click the **chat bubble with a plus** in its top-right actions to add that card to the native runtime context of the open conversation; click it again to remove it. Neither action sends a message. Before the next model step DSH's `systemPrompt.context` admits the change: an unchanged snapshot is not repeated, and a changed one appends a replacement snapshot, shown by native Chat as a context-injection row. The context is compact JSON with one card per line from `board.json` (`id/title/status/group/updatedAt/notes`); it omits `createdAt`, empty notes, and pretty-print whitespace, and truncates long notes with a pointer to read the board file directly. To save tokens, the snapshot refreshes only after the **user attaches/detaches a card or saves from the Kanban UI**. A native Agent editing the JSON with its tools does not trigger another runtime snapshot, avoiding a duplicate injection of the edit it just performed. The snapshot is labelled as possibly stale and the editing guide requires reading the latest `board.json` before changing it.

There is no custom board-editing tool, diff confirmation dialog, or Action Card. Ask DSH to change a project in the native conversation; whether native tools may write the file is governed by the permissions and sandbox of that DSH Session. The context names the Kanban JSON file and asks the model to edit it directly using only its native tools. While the pane is open and no card is being edited, the board checks the host save marker about every 1.5 seconds, so valid native-tool edits to `board.json` appear in the open page. If polling catches a file mid-write, it waits for the next pass and never quarantines it as corrupt. **Native tools and the board editor are independent writers; avoid manually saving the same card from the editor at the same moment a model is changing it.**

Registered Kanban conversations and their attachment sets live in `$DSH_HOME/kanban/context.json`, keyed by native Session ID; they are not stored in `board.json`. Reloading the page only hot-reloads the client; after upgrading, **fully quit and reopen DeepSeek Harness** so the new host context provider, editing guide, context cache, and `/dsh-kanban/api/context` routes load. The board shows a restart notice when the client has updated ahead of its Host.

## Editing tasks

Checklists on a tile are editable where they are — no need to open the markdown editor first:

- **Click a task's text** to edit it in place; the caret lands where you clicked (a row with
  inline markdown opens with the caret at the end). The row being edited only deepens its
  background — no border, no focus ring, and the text does not move.
- **Enter** saves and adds the next task, then keeps typing — type a whole list in one go.
- **Shift+Enter / Ctrl+Enter** only save; **Esc** discards this edit (an untouched empty row goes with it);
  clicking elsewhere also saves.
- **Tab / Shift+Tab** nest the row as a sub-task or lift it back a level; its sub-tasks move with it.
- **Alt+↑ / ↓** swaps it with the row above or below.
- **Drag a row**: grab the row itself — there is no handle and no extra indent. Drop on the upper or
  lower third of another row to place it before or after; drop on the middle to nest it as that
  row's **sub-task**. The dropped row adopts the target's indentation level.
- Checkboxes behave as before: one click completes a task. Every change saves through the same
  debounced write (about 0.4 s) to `board.json`.

A tile with **no notes** shows **＋ Add task**: one click starts a checklist there and puts the
caret in the first row. Tiles that already have content do not show that row — new tasks come from
pressing **Enter** at the end (or after any row). The editor's **Preview** tab supports the same
editing.

## Example data

`examples/` ships two ready-to-use boards: `board.en.json` (English) and `board.zh.json`
(Chinese). Both have three groups and eleven projects, cover all four statuses, and use
headings, checklists, quotes and inline code; the screenshot above renders
`board.en.json`.

To try one, back up the current board and copy an example over it:

```bash
cp ~/.dsh/kanban/board.json ~/.dsh/kanban/board.json.bak   # back up first
cp examples/board.en.json ~/.dsh/kanban/board.json
```

Reopen the board to see it. A **done** project older than 48 hours is moved to
the weekly archive by the tidy-up — that is expected.

## Automatic tidy-up

While the Host half runs, the board checks finished projects periodically and
tidies itself about once an hour:

- A project that stays in **done** for 48 hours (two days) without an edit
  (measured from its `updatedAt`) is cleared from the board and appended to the
  current week's record.
- Records are markdown files in `$DSH_HOME/kanban/archive/`, one per ISO week
  (`2026-W45.md`). Each entry carries the title, the last edit time, creation
  time, group, archive time and the full notes, so the file is a weekly log of
  finished work. Entries are append-only: a retried sweep never records the same
  project twice.
- The check runs when the Host starts, every 30 minutes, and whenever the board
  is opened; two sweeps are at least an hour apart, so a project is cleared
  around the 48-hour mark. A check missed while DeepSeek Harness was closed is
  caught up on the next start.
- `$DSH_HOME/kanban/automation.json` remembers the last run and the archived
  project ids. The ids act as tombstones, so a browser that still holds the old
  board cannot write a cleared project back on its next save.
- Set `DSH_KANBAN_AUTOMATION=off` (also `0`, `false`, `disabled`) in the Host
  environment before starting DeepSeek Harness to turn the tidy-up off.
- The archive is plain markdown: read it, edit it, or back it up outside DSH.
  Projects in other statuses are never touched.

## Weekly page

The plugin also adds a **Weekly** panel next to **Kanban** in the sidebar. It lays the
weeks out as one timeline: **the newest page is the week in progress, read live**, and
**‹ / ›** page back through the archived `weekly/YYYY-Www.md` snapshots.

The live page does not read a snapshot; it reads the board and this week's archive:

- **Current status**: the board as it stands, drawn as one donut in the board's own status
  colours (idea / active / paused / done), with the project total in the middle;
- **This week's changes**: the projects themselves — which ones closed, which ones
  arrived; there is no table of numbers against last week any more;
- **In progress**: every active project, open checks first, and a "N days quiet" tag
  after a week without an edit;
- **Code**: this week's seven days, with the days still to come dimmed.

An archived week's page carries the snapshot's review:

- **Current status**: the board as it stood when the snapshot was written, same donut;
- **This week's changes**: the projects that closed that week by name; snapshots only
  record the count of new projects, so an archived page shows that row as a number;
- **In progress**: the projects the snapshot still carries, same open-first order and
  "N days quiet" tag;
- **Code**: that week's code activity (see below).

The folder button reveals the selected snapshot in the OS file manager (the host does it
through `/dsh-kanban/api/reveal`; the plugin never reads or rewrites the file). Snapshots
are served at `/dsh-kanban/api/weekly` and the live week is computed at
`/dsh-kanban/api/this-week`; neither route writes a file.

### Code activity

The foot of the page keeps one quiet band of code information, scoped to the **public
open source communities** you work in rather than your whole GitHub profile:

- **The selected week's seven days** as activity tiles (the live page shows this week,
  with the days still to come dimmed): one per day, deeper colour for a busier day,
  hover to read the exact count;
- **a four-week comparison** for that week (**commits / PRs / reviews**): one group per
  metric with a bar for this week and one for each of the three weeks before it, the
  colour stepping from strong to pale with age, the count printed above each bar and the
  week's name on hover;
- the **public communities** on the right as one row per repository: the name, a bar
  stacked with commits / PRs / reviews and scaled to the busiest repository, and the
  three numbers.

The four weeks roll with the selected week (on the live page: this week plus the three
before it), so the host fetches three weeks of history before the month. A repository
counts as a community when you opened a PR, opened an issue or reviewed code there in the
**selected week** **and** it is public, not a fork and not your own. You can also pin the
list. Commits only count for repositories that already qualified, so pushes to mirrors or
private clones never leak into the numbers.

The host half (`lib/github.js`) gets the data from the local `gh` CLI (GraphQL search for
PRs/issues/reviews and per-repository default-branch commit history) — the plugin never
reads or stores a token.

To use it:

- Install the GitHub CLI and run `gh auth login`. If `gh` is missing or signed out, the
  card shows a retryable hint and the rest of the page keeps working.
- Results are cached **per month** for 5 minutes. The route `/dsh-kanban/api/github` is
  read-only.

By default it tracks **`sgl-project/sglang` and `sgl-project/sgl-kernel-npu`** and adds
any other public community you engaged with that month. Optional config on the plugin
row (in the profile's `cordis.patch.yml`):

```yaml
- id: dsh-kanban
  name: dsh-plugin-kanban
  config:
    github: false                                              # turn the code band off
    githubPath: C:\Program Files\GitHub CLI\gh.exe             # when gh is not on PATH
    githubCacheSeconds: 300                                    # cache lifetime
    # An explicit list is authoritative (no auto-discovery).
    githubRepos:
      - sgl-project/sglang
      - sgl-project/sgl-kernel-npu
      - vllm-project/vllm
```

## Linked pull requests

A project tile can track the pull requests behind it. Add a marker comment to the
project's notes — the editor's **Link PR** button inserts one at the caret:

```markdown
<!-- pr: sgl-project/sglang#51016 -->
```

Several PRs fit one comment as a YAML-style list, and github.com URLs work too
(including `/files` or `/changes` suffixes):

```markdown
<!-- pr:
- https://github.com/sgl-project/sglang/pull/51016
- https://github.com/sgl-project/sgl-kernel-npu/pull/1054/changes
-->
```

The comment itself stays invisible in the rendered notes (like any markdown
comment); instead a compact strip is pinned to the top of the tile, above the
title, one row per PR, showing:

- **status** — open / draft / merged / closed, with GitHub's colours;
- the **ref and title** — clicking the ref opens the PR;
- the **head branch** — clicking it opens the branch on GitHub (fork-aware);
- **+ / − line counts** with a proportional diff bar;
- **CI status** — hover the badge for the failed check names, click it for the
  PR's checks page;
- **days open** (until merge/close for finished PRs);
- **unresolved review threads** and the review verdict (approved / changes
  requested).

Status comes from the local `gh` CLI (same requirement as the code band: install
`gh` and run `gh auth login`; the plugin never reads or stores a token). The
board refreshes linked PRs **every 2 hours** while it is open, and whenever a
tile's **refresh button** is clicked (which bypasses the host's short cache).

Statuses are also cached on disk in `$DSH_HOME/kanban/cache/prs.json`: the board
paints that cache immediately, refreshes stale PRs behind the page (the refresh
icon spins, then the numbers update), and keeps the last good reading when a
refresh fails — so loading the board no longer waits for `gh`. Up to 8 PRs per
project and 60 per board are tracked. The route `/dsh-kanban/api/prs` is
read-only; optional config on the plugin row:

```yaml
- id: dsh-kanban
  name: dsh-plugin-kanban
  config:
    prCacheSeconds: 60        # per-PR cache lifetime; the refresh button bypasses it
```

`github: false` (or `DSH_KANBAN_GITHUB=off`) turns the strip's data off too; the
markers stay in the notes and the strip shows a hint instead.

## Upgrade

```bash
git pull          # or replace the folder
```

Restart DeepSeek Harness. A linked install needs no reinstall; a version-1 board file
migrates automatically when read.

## Uninstall

```text
plugin_manager remove_bundle dsh-plugin-kanban
```

or:

```bash
dsh plugin --profile desktop remove dsh-plugin-kanban
```

The board file is kept. Delete `~/.dsh/kanban/board.json` to reset the board.

## Troubleshooting

- **No sidebar entry**: confirm `dsh-plugin-kanban` is in the profile's
  `dsh.profile.bundles` and `dsh-plugin-kanban` resolves in the profile's `node_modules`;
  then restart DSH.
- **Banner says the host half is outdated**: restart DeepSeek Harness.
- **Board file unreadable**: the host moves the corrupt file aside and starts an empty
  board; restore your backup if needed.
- **Nothing loads after an upgrade**: restart DSH once; the browser half is cached per
  app start.

## Development

```bash
npm install --ignore-scripts
node test/smoke.mjs                 # unit, component and live-route tests
node test/layout-harness.mjs        # writes .tmp/harness-{short,tall}.html
node test/editor-harness.mjs        # writes .tmp/editor.html (editor typography)
node test/task-editor-browser.mjs   # drives task rows in headless Chrome (needs local Chrome/Edge)
node tools/board-screenshot.mjs     # rewrites docs/board.{zh,en}.png (needs local Chrome/Edge)
```

`lib/client.js` is the browser bundle (loaded through `window.__ModuleLoader__`), and
`lib/index.js` is the host half; there is no compile step. The screenshot tool renders
the example boards with the real components; set `CHROME_PATH` to pick a browser.
