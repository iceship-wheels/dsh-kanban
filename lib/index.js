/**
 * dsh-plugin-kanban — host half.
 *
 * Owns the durable board file and serves it to the browser half over one
 * loopback HTTP route registered with the Host web server. The route is the
 * only host/client channel this plugin needs, so the package ships no
 * dependencies and no generated Remote namespaces.
 *
 * Storage: `$DSH_HOME/kanban/board.json` (or `~/.dsh/kanban/board.json`),
 * written atomically and serialized so two windows cannot interleave writes.
 *
 * Tidy-up: about once an hour the host clears `done` projects that have not
 * been edited for `DONE_RETENTION_HOURS` hours and appends them to a markdown
 * record for the current ISO week under `$DSH_HOME/kanban/archive/`. The run
 * timestamp and the archived ids live in `$DSH_HOME/kanban/automation.json`;
 * the ids act as tombstones so a browser still holding the old board cannot
 * write the cleared projects back.
 */
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createGithubHandler } from './github.js'
import { createPrHandler } from './pr.js'
import { createWeeklyHandler, revealWeeklySnapshot } from './weekly.js'

export const name = 'dsh-plugin-kanban'
export const inject = ['webServer', 'systemPrompt', 'agents']

/** HTTP prefix owned by this plugin. Nothing else in DSH uses it. */
const API_PREFIX = '/dsh-kanban/api'
const BOARD_ROUTE = `${API_PREFIX}/board`
const CONTEXT_ROUTE = `${API_PREFIX}/context`
const CONTEXT_SESSION_ROUTE = `${CONTEXT_ROUTE}/register`
const WEEKLY_ROUTE = `${API_PREFIX}/weekly`
const THIS_WEEK_ROUTE = `${API_PREFIX}/this-week`
const GITHUB_ROUTE = `${API_PREFIX}/github`
const PRS_ROUTE = `${API_PREFIX}/prs`
const REVEAL_ROUTE = `${API_PREFIX}/reveal`
const HEALTH_ROUTE = `${API_PREFIX}/health`

const BOARD_VERSION = 2
const MAX_BODY_BYTES = 4 * 1024 * 1024
const MAX_PROJECTS = 500
const MAX_TITLE = 200
const MAX_NOTES = 200_000
/** Maximum characters of attached-project context sent in one runtime snapshot. */
export const MAX_CONTEXT_CHARS = 12_000
/** Order of this plugin's native runtime-context contribution. */
export const CONTEXT_ORDER = 300
/** Session identity bound to a browser-side Kanban conversation. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
/** Document stored beside the board for per-session card attachments. */
const CONTEXT_VERSION = 1
const MAX_CONTEXT_SESSIONS = 100
const MAX_CONTEXT_PROJECTS = 100
/** Named native system-prompt section installed only for Kanban conversations. */
export const KANBAN_GUIDE_SECTION = 'dsh-kanban:editing-guide'
/** Stable prompt placement after deployment persona, before tool guidance. */
export const KANBAN_GUIDE_ORDER = 100
const STATUSES = new Set(['idea', 'active', 'paused', 'done'])
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const GROUP_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const MAX_GROUPS = 8
const MAX_GROUP_TITLE = 40
/** Hours a `done` project may sit unedited before the tidy-up archives it. */
export const DONE_RETENTION_HOURS = 48
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** How often the host checks whether a project has passed the retention window. */
const TIDY_INTERVAL_MS = 30 * 60 * 1000
/**
 * Minimum spacing between sweeps. The check runs more often than this so a
 * project is cleared close to the 48-hour mark, but the state file is written
 * at most once an hour instead of on every request.
 */
const TIDY_MIN_GAP_MS = 60 * 60 * 1000
const AUTOMATION_STATE_VERSION = 2
/** Archived ids are kept as tombstones for a while, then forgotten. */
const TOMBSTONE_RETENTION_DAYS = 90
const MAX_TOMBSTONES = 1000
/** Prefix of the per-project comment that marks an archive entry. */
const ARCHIVE_MARKER_PREFIX = '<!-- dsh-kanban:project id='
/** The This week page lists at most this many active projects, and keeps this
 * much of each one's notes so the browser can read its open tasks. */
const MAX_ACTIVE_PROJECTS = 100
const MAX_ACTIVE_NOTES = 12_000
const DEFAULT_GROUPS = [
  { id: 'work', title: 'Work' },
  { id: 'learn', title: 'Learn' },
  { id: 'others', title: 'Others' },
]

/**
 * Resolve the plugin's data directory the same way the harness resolves its
 * home: `$DSH_HOME` first, then `~/.dsh`.
 * @returns {string} absolute path of the plugin's `kanban` directory.
 */
function kanbanDir() {
  const home = process.env.DSH_HOME?.trim()
  return join(home && home.length > 0 ? home : join(homedir(), '.dsh'), 'kanban')
}

/** @returns {string} absolute path of the board JSON file. */
function boardPath() {
  return join(kanbanDir(), 'board.json')
}

/** @returns {string} absolute path of the per-session context-attachment file. */
function contextPath(boardFile = boardPath()) {
  return join(dirname(boardFile), 'context.json')
}

/** @returns {string} absolute path of the weekly-record directory. */
function archiveDir(boardFile) {
  return join(dirname(boardFile), 'archive')
}

/** @returns {string} absolute path of the tidy-up state file. */
function automationStatePath(boardFile) {
  return join(dirname(boardFile), 'automation.json')
}

function emptyBoard() {
  return { version: BOARD_VERSION, groups: DEFAULT_GROUPS.map((group) => ({ ...group })), projects: [] }
}

/**
 * Coerce stored groups into the shape the client relies on. Missing or invalid
 * groups fall back to the default starter set; a stored `maxColumns` is ignored
 * because column counts are computed by the client layout engine.
 * @param {unknown} input
 * @returns {Array<{ id: string, title: string }>}
 */
export function normalizeGroups(input) {
  const source = Array.isArray(input) ? input.slice(0, MAX_GROUPS) : []
  const seen = new Set()
  const groups = []
  for (const item of source) {
    if (!item || typeof item !== 'object') continue
    let id = typeof item.id === 'string' && GROUP_ID_PATTERN.test(item.id) ? item.id : undefined
    if (id !== undefined && seen.has(id)) continue
    while (id === undefined || seen.has(id)) id = `g_${randomUUID().slice(0, 8)}`
    seen.add(id)
    const title = typeof item.title === 'string' ? item.title.slice(0, MAX_GROUP_TITLE) : ''
    groups.push({ id, title })
  }
  if (groups.length === 0) return DEFAULT_GROUPS.map((group) => ({ ...group }))
  return groups
}

/**
 * Rewrite list indentation to two spaces per nesting level, so every note keeps
 * the same cadence no matter which width it was written or imported with. The
 * levels follow the same relative-indent rule the renderer and the editor use.
 * @param {string} source
 * @returns {string}
 */
export function normalizeListIndent(source) {
  if (typeof source !== 'string' || source.length === 0) return source
  const lines = source.split('\n')
  const stack = []
  let fence = null
  let changed = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fenceMatch !== null) {
      const marker = fenceMatch[1][0]
      if (fence === null) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence !== null) continue
    const match = /^([ \t]*)([-*+]|\d+[.)])(?:[ \t]+)(.*)$/.exec(line)
    if (match === null) continue
    const indent = match[1].replace(/\t/g, '    ').length
    while (stack.length > 0 && stack[stack.length - 1] >= indent) stack.pop()
    const level = stack.length
    stack.push(indent)
    const nextIndent = '  '.repeat(level)
    if (nextIndent !== match[1]) {
      lines[index] = nextIndent + line.slice(match[1].length)
      changed = true
    }
  }
  return changed ? lines.join('\n') : source
}

/**
 * Coerce arbitrary stored input into the board shape the client relies on.
 * Unknown fields are dropped; invalid entries are skipped rather than throwing,
 * so one bad row can never make the whole board unreadable. A version-1 board
 * migrates: groups get the starter set and projects get a fallback group.
 * @param {unknown} input
 * @returns {{ version: number, groups: Array<object>, projects: Array<object> }}
 */
export function normalizeBoard(input) {
  const raw = Array.isArray(input) ? { projects: input } : input && typeof input === 'object' ? input : {}
  const groups = normalizeGroups(raw.groups)
  const groupIds = new Set(groups.map((group) => group.id))
  const fallbackGroup = groupIds.has('others') ? 'others' : groups[0].id
  const source = Array.isArray(raw.projects) ? raw.projects.slice(0, MAX_PROJECTS) : []
  const now = new Date().toISOString()
  const seen = new Set()
  const projects = []
  for (const item of source) {
    if (!item || typeof item !== 'object') continue
    let id = typeof item.id === 'string' && ID_PATTERN.test(item.id) ? item.id : randomUUID()
    while (seen.has(id)) id = randomUUID()
    seen.add(id)
    const status = typeof item.status === 'string' && STATUSES.has(item.status) ? item.status : 'idea'
    const group = typeof item.group === 'string' && groupIds.has(item.group) ? item.group : fallbackGroup
    const title = typeof item.title === 'string' ? item.title.slice(0, MAX_TITLE) : ''
    const notes = typeof item.notes === 'string' ? normalizeListIndent(item.notes.slice(0, MAX_NOTES)) : ''
    const createdAt = isoOr(item.createdAt, now)
    const updatedAt = isoOr(item.updatedAt, createdAt)
    projects.push({ id, title, notes, status, group, createdAt, updatedAt })
  }
  return { version: BOARD_VERSION, groups, projects }
}

function isoOr(value, fallback) {
  if (typeof value !== 'string') return fallback
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : fallback
}

function emptyContextState() {
  return { version: CONTEXT_VERSION, sessions: {} }
}

/**
 * Coerce the stored per-session context attachments.
 * @param {unknown} input
 * @returns {{ version: number, sessions: Record<string, string[]> }}
 */
export function normalizeContextState(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const source = raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions) ? raw.sessions : {}
  const sessions = {}
  for (const [sessionId, projectIds] of Object.entries(source)) {
    if (Object.keys(sessions).length >= MAX_CONTEXT_SESSIONS) break
    if (!SESSION_ID_PATTERN.test(sessionId) || !Array.isArray(projectIds)) continue
    const seen = new Set()
    const clean = []
    for (const projectId of projectIds) {
      if (typeof projectId !== 'string' || !ID_PATTERN.test(projectId) || seen.has(projectId)) continue
      seen.add(projectId)
      clean.push(projectId)
      if (clean.length >= MAX_CONTEXT_PROJECTS) break
    }
    // An empty list still registers a Kanban conversation. That lets its
    // native Agent receive the editing guide before any card is attached.
    sessions[sessionId] = clean
  }
  return { version: CONTEXT_VERSION, sessions }
}

/** Read the native runtime-context inputs synchronously before a model step. */
function readContextState(file) {
  try {
    return normalizeContextState(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return emptyContextState()
  }
}

function formatProjectBlock(project, notes = project.notes) {
  const payload = {
    id: project.id,
    title: project.title,
    status: project.status,
    group: project.group,
    updatedAt: project.updatedAt,
  }
  if (typeof notes === 'string' && notes.length > 0) {
    // Compact one-object-per-line data. Empty notes need no token; the guide
    // and context header already name the board file for an exact read.
    payload.notes = notes
  }
  return `${JSON.stringify(payload)}\n`
}

/**
 * Native system-prompt guidance installed for the dedicated Kanban
 * conversations. It describes the file as it exists; no model-specific API or
 * custom board-writing tool is involved.
 * @param {string} boardFile absolute path of `board.json`
 * @returns {string}
 */
export function renderKanbanGuide(boardFile) {
  const pathText = String(boardFile).replaceAll('`', "'")
  return [
    '# 修改 Kanban 卡片',
    '',
    `看板 JSON 文件：\`${pathText}\`。用户要求增删改、勾选、排序或移动卡片/任务时，直接用原生文件工具编辑它：先 read 最新内容，优先 edit/apply_patch，写后回读验证 JSON（Windows PowerShell 读取时用 UTF-8，避免误报）。只讨论时不要改文件；保持最小改动，不碰无关卡片、分组、字段、注释或时间戳。`,
    '',
    '## board.json',
    '- 顶层：`{"version":2,"groups":[{"id":"work","title":"Work"}],"projects":[...]}`。',
    '- 卡片字段：`id`、`title`、`notes`、`status`、`group`、`createdAt`、`updatedAt`。',
    '- 保留已有 `id`/`createdAt`；新 `id` 必须唯一，匹配 `[A-Za-z0-9_-]{1,64}`。',
    '- `status` 只能是 `idea`、`active`、`paused`、`done`；`group` 必须是现有 `groups[].id`（要新分组就同时在 `groups` 加 `{"id":"...","title":"..."}`）。',
    '- 修改后把该卡 `updatedAt` 设为当前 ISO-8601 时间。正确转义 JSON 字符串，尤其是 `notes` 里的换行和引号。',
    '',
    '## notes：任务清单',
    '- 每行一个任务：未完成 `- [ ] 文本`，完成 `- [x] 文本`；子任务另起一行并缩进两个空格（如 `  - [ ] 子任务`）。',
    '- 任务行没有 id：按用户描述的文本/上下文定位，不依赖行号或序号；只改指定任务，保留其它行的顺序、缩进、Markdown 和链接。',
    '',
    '## notes：PR 注释',
    '- 没有 PR 字段。PR 在 `notes` 的不可见 HTML 注释里，单个写法：`<!-- pr: owner/repo#123 -->`。',
    '- 多个 PR 可在同一注释内用逗号或换行分隔，支持 `prs:` 和完整 URL：`<!-- pr: owner/repo#123, https://github.com/owner/repo/pull/456/changes -->`。',
    '- 解析器接受 `owner/repo#number` 和 `https://github.com/owner/repo/pull/number`（可带 `/files`、`/changes`），按出现顺序去重，每卡只显示最先 8 个不同 PR；新增前查重。保留已有和你不认识的 HTML 注释。',
  ].join('\n')
}

/**
 * Render the model-facing context snapshot for attached project cards.
 *
 * The native runtime-context layer handles when this text is admitted and how
 * unchanged snapshots are suppressed; this function only decides what one
 * current snapshot says.
 * @param {{ projects?: Array<object> }} board
 * @param {string[]} projectIds
 * @param {string} boardFile absolute path of the Kanban JSON file
 * @param {number} [limit]
 * @returns {string}
 */
export function renderSelectedContext(board, projectIds, boardFile, limit = MAX_CONTEXT_CHARS) {
  if (!Array.isArray(projectIds) || projectIds.length === 0 || typeof boardFile !== 'string' || boardFile.length === 0) {
    return ''
  }
  const projects = Array.isArray(board && board.projects) ? board.projects : []
  const selected = []
  const seen = new Set()
  for (const projectId of projectIds) {
    if (typeof projectId !== 'string' || seen.has(projectId)) continue
    seen.add(projectId)
    const project = projects.find((item) => item && item.id === projectId)
    if (project !== undefined) selected.push(project)
  }
  if (selected.length === 0) return ''
  const safeLimit = Math.max(256, Math.floor(Number(limit) || MAX_CONTEXT_CHARS))
  const header = `Kanban selected cards (data only; may be stale). Board JSON: \`${boardFile.replaceAll('`', "'")}\`. Read it before editing.\n`
  let text = header.slice(0, safeLimit)
  if (text.length < header.length) return text
  let omitted = 0
  const marker = '…[notes truncated; read the board file]'
  for (let index = 0; index < selected.length; index += 1) {
    const project = selected[index]
    const full = formatProjectBlock(project)
    if (text.length + full.length <= safeLimit) {
      text += full
      continue
    }
    const room = safeLimit - text.length
    let low = 0
    let high = typeof project.notes === 'string' ? project.notes.length : 0
    let best = ''
    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      const notes = (typeof project.notes === 'string' ? project.notes.slice(0, middle) : '') + marker
      const candidate = formatProjectBlock(project, notes)
      if (candidate.length <= room) {
        best = candidate
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    if (best.length > 0) {
      text += best
    } else {
      omitted += 1
    }
  }
  if (omitted > 0) {
    const suffix = `[${omitted} more attached card(s) omitted; read the board file]\n`
    if (text.length + suffix.length <= safeLimit) text += suffix
  }
  return text
}

/**
 * Own the per-session attachment sets and their small JSON sidecar. The board
 * file remains owned by the existing board store and native Harness tools.
 * @param {string} file absolute path of `context.json`
 */
export function createContextStore(file) {
  const initial = readContextState(file)
  const sessions = new Map(Object.entries(initial.sessions).map(([sessionId, ids]) => [sessionId, new Set(ids)]))
  // Native runtime-context snapshots are replaced wholesale whenever any
  // section changes. A selected card edited by its own Agent is already in the
  // tool transcript, so re-reading the file here would inject it a second time.
  // Refresh only after a user action (attach/detach or a UI board save).
  const rendered = new Map()

  const snapshot = () => ({
    version: CONTEXT_VERSION,
    sessions: Object.fromEntries([...sessions].map(([sessionId, ids]) => [sessionId, [...ids]])),
  })
  const selected = (sessionId) => (sessions.has(sessionId) ? [...sessions.get(sessionId)] : [])
  const clone = () => new Map([...sessions].map(([sessionId, ids]) => [sessionId, new Set(ids)]))
  const restoreAll = (previous) => {
    sessions.clear()
    for (const [sessionId, ids] of previous) sessions.set(sessionId, new Set(ids))
  }
  const makeRoom = (sessionId) => {
    if (sessions.has(sessionId) || sessions.size < MAX_CONTEXT_SESSIONS) return
    const oldest = sessions.keys().next().value
    if (oldest !== undefined) sessions.delete(oldest)
  }

  return {
    selected,
    /** Cached model-facing text; undefined until first admission after invalidation. */
    cached(sessionId) {
      return rendered.get(sessionId)
    },
    /** Let the next prompt assembly read the latest board for every Session. */
    invalidate() {
      rendered.clear()
    },
    /** Whether this Session belongs to the Kanban conversation feature. */
    isKanbanSession(sessionId) {
      return sessions.has(sessionId)
    },
    /**
     * Register a native conversation as a Kanban conversation, even while it
     * has no attached cards. Registration persists an empty selection set.
     * @param {string} sessionId
     * @returns {Promise<string[]>}
     */
    async register(sessionId) {
      if (sessions.has(sessionId)) return selected(sessionId)
      return enqueue(async () => {
        if (sessions.has(sessionId)) return selected(sessionId)
        const before = clone()
        makeRoom(sessionId)
        sessions.set(sessionId, new Set())
        try {
          await writeFileAtomic(file, `${JSON.stringify(snapshot(), null, 2)}\n`)
          return []
        } catch (error) {
          restoreAll(before)
          throw error
        }
      })
    },
    /**
     * Add or remove one card for one Session and persist the change.
     * @param {string} sessionId
     * @param {string} projectId
     * @param {boolean} attached
     * @returns {Promise<string[]>}
     */
    async update(sessionId, projectId, attached) {
      return enqueue(async () => {
        const before = clone()
        const next = new Set(selected(sessionId))
        if (attached) {
          if (!next.has(projectId) && next.size >= MAX_CONTEXT_PROJECTS) {
            const error = new Error('too many attached projects')
            error.code = 'CONTEXT_LIMIT'
            throw error
          }
          next.add(projectId)
        } else {
          next.delete(projectId)
        }
        if (!sessions.has(sessionId)) makeRoom(sessionId)
        // Keep the entry even when the last card is removed: it marks this
        // Session as a Kanban conversation for the editing guide.
        sessions.set(sessionId, next)
        try {
          await writeFileAtomic(file, `${JSON.stringify(snapshot(), null, 2)}\n`)
          rendered.delete(sessionId)
          return selected(sessionId)
        } catch (error) {
          restoreAll(before)
          throw error
        }
      })
    },
    /** @returns {string} the current native runtime-context text for a Session. */
    render(sessionId, board, boardFile) {
      const text = renderSelectedContext(board, selected(sessionId), boardFile)
      rendered.set(sessionId, text)
      return text
    },
    path: file,
  }
}

function readBoardSync(file) {
  try {
    return normalizeBoard(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return emptyBoard()
  }
}

/**
 * Read the board file, recovering from a corrupt file by moving it aside once.
 * `savedAt` is the file's modification time (null when absent), which lets a
 * client decide whether its local mirror is newer than the stored board.
 * @param {string} file
 * @returns {Promise<{ board: object, recovered: boolean, savedAt: string | null }>}
 */
async function readBoard(file, options = {}) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return { board: emptyBoard(), recovered: false, savedAt: null }
    throw error
  }
  let savedAt = null
  try {
    const info = await stat(file)
    savedAt = new Date(info.mtimeMs).toISOString()
  } catch {
    savedAt = null
  }
  try {
    return { board: normalizeBoard(JSON.parse(text)), recovered: false, savedAt }
  } catch {
    if (options.recover === false) {
      return { board: emptyBoard(), recovered: false, corrupt: true, savedAt }
    }
    try {
      await rename(file, `${file}.corrupt-${Date.now()}.json`)
    } catch {
      // best effort: starting empty beats refusing to load forever
    }
    return { board: emptyBoard(), recovered: true, savedAt: null }
  }
}

/** Serialize writes so two browser windows cannot interleave file writes. */
let writeQueue = Promise.resolve()

/**
 * Run one read-modify-write operation after every previously queued write.
 * The queue never rejects, so one failed run cannot poison later ones.
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function enqueue(task) {
  const run = writeQueue.then(task)
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/**
 * Write a file atomically (sibling temp file, then rename). The unique suffix
 * keeps two writers that share a millisecond from clobbering each other's temp.
 * @param {string} file
 * @param {string} text
 * @returns {Promise<void>}
 */
async function writeFileAtomic(file, text) {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await writeFile(temp, text, 'utf8')
    await rename(temp, file)
  } catch (error) {
    // Never leave a half-written sibling behind when the rename fails.
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Persist a board write through the queue, dropping projects the tidy-up
 * already cleared. The tombstone check runs inside the queued task, so a save
 * that raced a sweep still cannot resurrect the archived project.
 * @param {string} file
 * @param {object} board
 * @returns {Promise<{ board: object, savedAt: string, archived: number }>}
 */
function saveBoard(file, board) {
  return enqueue(async () => {
    const state = await readAutomationState(automationStatePath(file))
    let next = board
    let archived = 0
    if (state.archived.length > 0) {
      const cleared = new Set(state.archived.map((entry) => entry.id))
      const kept = board.projects.filter((project) => !cleared.has(project.id))
      archived = board.projects.length - kept.length
      if (archived > 0) next = { ...board, projects: kept }
    }
    await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`)
    return { board: next, savedAt: new Date().toISOString(), archived }
  })
}

/**
 * The ISO week (Monday-based, ISO week-year) a local date belongs to. Weekly
 * records are named after this key, so the file of the week stays the same
 * across the week's days regardless of daylight-saving changes.
 * @param {Date} date
 * @returns {string} `YYYY-Www`.
 */
export function isoWeekKey(date) {
  const thursday = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  // Move to the Thursday of the ISO week: it determines both week and year.
  thursday.setUTCDate(thursday.getUTCDate() - ((thursday.getUTCDay() + 6) % 7) + 3)
  const isoYear = thursday.getUTCFullYear()
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4))
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3)
  const week = 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * DAY_MS))
  return `${isoYear}-W${String(week).padStart(2, '0')}`
}

/** @param {Date} date @returns {string} the date as `YYYY-MM-DD` in local time. */
function localDateString(date) {
  const two = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** @param {string} iso @returns {string | null} the local calendar date of an ISO timestamp. */
function localDateOf(iso) {
  const time = Date.parse(typeof iso === 'string' ? iso : '')
  return Number.isFinite(time) ? localDateString(new Date(time)) : null
}

/**
 * The Monday-based local week around a date, plus the millisecond bounds used to
 * decide which projects moved this week.
 * @param {Date} [now]
 * @returns {{ week: string, start: string, end: string, startMs: number, endMs: number }}
 */
export function currentWeekRange(now = new Date()) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const weekday = day.getDay() === 0 ? 7 : day.getDay()
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate() - (weekday - 1))
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7)
  return {
    week: isoWeekKey(start),
    start: localDateString(start),
    end: localDateString(new Date(end.getTime() - DAY_MS)),
    startMs: start.getTime(),
    endMs: end.getTime(),
  }
}

/**
 * Parse one week's archive record into finished entries. The tidy-up writes one
 * entry per cleared project; a missing or unreadable record simply means
 * nothing was cleared that week.
 * @param {string} text the archive markdown.
 * @returns {Array<{ id: string, title: string, group: string | null, date: string | null }>}
 */
export function parseArchiveEntries(text) {
  const entries = []
  const raw = String(text ?? '').replace(/\r\n?/g, '\n')
  const marker = /<!-- dsh-kanban:project id=([A-Za-z0-9_-]{1,64}) -->[\s\S]*?(?=\n<!-- dsh-kanban:project id=|\n*$)/g
  for (const match of raw.matchAll(marker)) {
    const block = match[0]
    const title = /^##\s+(.+)$/m.exec(block)
    if (title === null) continue
    const group = /^- Group:\s*(.+)$/m.exec(block)
    const lastEdited = /^- Last edited:\s*(.+)$/m.exec(block)
    entries.push({
      id: match[1],
      title: oneLine(title[1]).slice(0, MAX_TITLE),
      group: group === null ? null : oneLine(group[1]).slice(0, MAX_GROUP_TITLE) || null,
      date: lastEdited === null ? null : localDateOf(oneLine(lastEdited[1])),
    })
  }
  return entries
}

/** @param {string} boardFile @param {string} weekKey @returns {Promise<Array<object>>} this week's archive entries. */
async function readWeekArchive(boardFile, weekKey) {
  try {
    return parseArchiveEntries(await readFile(join(archiveDir(boardFile), `${weekKey}.md`), 'utf8'))
  } catch {
    return []
  }
}

/**
 * The live view of the week in progress. The board knows what moved and what is
 * still active; the week's archive adds the projects the tidy-up already swept,
 * so finishing something on Monday does not drop it from this week's list on
 * Wednesday. This page never writes a file.
 * @param {{ projects?: object[], groups?: object[] }} board
 * @param {Array<object>} archiveEntries
 * @param {Date} [now]
 * @returns {object} the This week payload.
 */
export function buildThisWeek(board, archiveEntries, now = new Date()) {
  const range = currentWeekRange(now)
  const groups = new Map()
  for (const group of Array.isArray(board && board.groups) ? board.groups : []) {
    if (group && typeof group.id === 'string' && typeof group.title === 'string') groups.set(group.id, group.title)
  }
  const groupTitle = (id) => (typeof id === 'string' && groups.has(id) ? groups.get(id) : id ?? null)
  const projects = Array.isArray(board && board.projects) ? board.projects : []
  const within = (iso) => {
    const time = Date.parse(typeof iso === 'string' ? iso : '')
    return Number.isFinite(time) && time >= range.startMs && time < range.endMs
  }
  const done = []
  const seen = new Set()
  const newProjects = []
  const boardShape = { total: 0, idea: 0, active: 0, paused: 0, done: 0 }
  let newCount = 0
  let touchedCount = 0
  for (const project of projects) {
    if (!project || typeof project !== 'object') continue
    boardShape.total += 1
    if (project.status === 'idea') boardShape.idea += 1
    else if (project.status === 'active') boardShape.active += 1
    else if (project.status === 'paused') boardShape.paused += 1
    else if (project.status === 'done') boardShape.done += 1
    const created = within(project.createdAt)
    const updated = within(project.updatedAt)
    if (created) {
      newCount += 1
      newProjects.push({
        title: oneLine(project.title).slice(0, MAX_TITLE) || 'Untitled project',
        group: groupTitle(project.group),
        date: localDateOf(project.createdAt),
      })
    }
    if (updated) touchedCount += 1
    if (project.status !== 'done' || !updated) continue
    if (typeof project.id === 'string') seen.add(project.id)
    done.push({
      title: oneLine(project.title).slice(0, MAX_TITLE) || 'Untitled project',
      group: groupTitle(project.group),
      date: localDateOf(project.updatedAt),
      archived: false,
    })
  }
  let archivedCount = 0
  for (const entry of archiveEntries) {
    archivedCount += 1
    if (entry.date !== null && entry.date >= range.start && entry.date <= range.end) touchedCount += 1
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    done.push({ title: entry.title, group: groupTitle(entry.group), date: entry.date, archived: true })
  }
  done.sort((left, right) => String(right.date).localeCompare(String(left.date)))
  newProjects.sort((left, right) => String(right.date).localeCompare(String(left.date)))
  const active = projects
    .filter((project) => project && project.status === 'active')
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, MAX_ACTIVE_PROJECTS)
    .map((project) => ({
      title: oneLine(project.title).slice(0, MAX_TITLE) || 'Untitled project',
      group: groupTitle(project.group),
      date: localDateOf(project.updatedAt),
      notes: typeof project.notes === 'string' ? project.notes.slice(0, MAX_ACTIVE_NOTES) : '',
    }))
  return {
    ok: true,
    week: range.week,
    start: range.start,
    end: range.end,
    generated: now.toISOString(),
    counts: { finished: done.length, new: newCount, touched: touchedCount, archived: archivedCount },
    board: boardShape,
    done,
    newProjects: newProjects.slice(0, MAX_ACTIVE_PROJECTS),
    active,
  }
}

/**
 * Projects the tidy-up may clear: `done` and not edited for the retention
 * period. A missing or unparseable timestamp never qualifies, because guessing
 * could archive work the user still considers fresh. * @param {object} board
 * @param {Date} now
 * @param {number} [retentionHours]
 * @returns {Array<object>}
 */
export function staleDoneProjects(board, now, retentionHours = DONE_RETENTION_HOURS) {
  const projects = board && Array.isArray(board.projects) ? board.projects : []
  const cutoff = now.getTime() - retentionHours * HOUR_MS
  return projects.filter((project) => {
    if (!project || project.status !== 'done') return false
    const updated = Date.parse(project.updatedAt)
    return Number.isFinite(updated) && updated <= cutoff
  })
}

/** @returns {object} a tidy-up state with no run recorded and no tombstones. */
export function emptyAutomationState() {
  return { version: AUTOMATION_STATE_VERSION, lastSweepAt: null, archived: [] }
}

/**
 * Coerce the stored tidy-up state. Invalid entries are dropped instead of
 * throwing, so a hand-edited state file cannot block the board.
 * @param {unknown} input
 * @returns {{ version: number, lastSweepAt: string | null, archived: Array<{ id: string, at: string }> }}
 */
export function normalizeAutomationState(input) {
  const raw = input && typeof input === 'object' ? input : {}
  const seen = new Set()
  const archived = []
  for (const item of Array.isArray(raw.archived) ? raw.archived : []) {
    if (!item || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || !ID_PATTERN.test(item.id) || seen.has(item.id)) continue
    const at = isoOr(item.at, null)
    if (at === null) continue
    seen.add(item.id)
    archived.push({ id: item.id, at })
  }
  // Version 1 stored `lastSweepDate`; dropping it only means the first sweep
  // after the upgrade runs right away, which is harmless and idempotent.
  const lastSweepAt = isoOr(raw.lastSweepAt, null)
  return { version: AUTOMATION_STATE_VERSION, lastSweepAt, archived }
}

/**
 * Read the tidy-up state, falling back to an empty state when the file is
 * missing or unreadable.
 * @param {string} file
 * @returns {Promise<object>}
 */
async function readAutomationState(file) {
  try {
    return normalizeAutomationState(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    return emptyAutomationState()
  }
}

/**
 * Forget tombstones that are old enough that no browser can still hold the
 * board they protected, and cap the list so writes stay small.
 * @param {object} state
 * @param {Date} now
 * @returns {object}
 */
function pruneTombstones(state, now) {
  const cutoff = now.getTime() - TOMBSTONE_RETENTION_DAYS * DAY_MS
  state.archived = state.archived.filter((entry) => Date.parse(entry.at) >= cutoff).slice(-MAX_TOMBSTONES)
  return state
}

/** @param {string} value @returns {string} the same text with newlines collapsed. */
function oneLine(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Render one weekly-record entry: the marker that makes the record append-only
 * (a retried sweep must not duplicate it), the title, the timestamps and the
 * full notes.
 * @param {object} project
 * @param {string} archivedAt ISO timestamp of the sweep.
 * @returns {string}
 */
export function archiveEntryMarkdown(project, archivedAt) {
  const title = oneLine(project.title).length > 0 ? oneLine(project.title) : 'Untitled project'
  const notes = typeof project.notes === 'string' ? project.notes.trimEnd() : ''
  const lines = [
    `${ARCHIVE_MARKER_PREFIX}${project.id} -->`,
    `## ${title}`,
    '',
    `- Last edited: ${project.updatedAt}`,
    `- Created: ${project.createdAt}`,
    `- Group: ${project.group}`,
    `- Archived: ${archivedAt}`,
    '',
    notes.length > 0 ? notes : '_No notes._',
  ]
  return lines.join('\n') + '\n'
}

/** @param {string} weekKey @returns {string} the header of a new weekly record. */
function archiveHeader(weekKey) {
  return [
    `# Done projects cleared — ${weekKey}`,
    '',
    `Projects that stayed \`done\` for ${DONE_RETENTION_HOURS} hours without an edit are moved here by the board's tidy-up.`,
    'Entries are append-only and carry the last edit time, so this file is the weekly record of finished work.',
    '',
  ].join('\n')
}

/**
 * Append entries to the current week's record, skipping projects whose marker
 * is already present. The file is rewritten atomically so an interrupted sweep
 * cannot leave a truncated record.
 * @param {string} boardFile
 * @param {string} weekKey
 * @param {Array<object>} projects
 * @param {string} archivedAt
 * @returns {Promise<{ file: string, appended: number }>}
 */
async function appendArchiveEntries(boardFile, weekKey, projects, archivedAt) {
  const file = join(archiveDir(boardFile), `${weekKey}.md`)
  let text = ''
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  const entries = []
  const seen = new Set()
  for (const project of projects) {
    if (seen.has(project.id)) continue
    if (text.includes(`${ARCHIVE_MARKER_PREFIX}${project.id} -->`)) continue
    seen.add(project.id)
    entries.push(archiveEntryMarkdown(project, archivedAt))
  }
  if (text.length === 0) text = archiveHeader(weekKey)
  const next = entries.length === 0 ? text : `${text}${text.endsWith('\n\n') ? '' : '\n'}${entries.join('\n---\n\n')}`
  if (next !== text) await writeFileAtomic(file, next)
  return { file, appended: entries.length }
}

/**
 * Clear stale `done` projects into the current week's markdown record and
 * persist the board without them. Runs at most once per `TIDY_MIN_GAP_MS`
 * unless `force` is set; a check missed while the host was not running catches
 * up on the next call. The archive entry is written before the board, so a
 * failure can only leave a project on the board or a duplicate marker in the
 * record — both self-heal on the next run.
 * @param {string} boardFile
 * @param {{ now?: Date, force?: boolean }} [options]
 * @returns {Promise<{ ran: boolean, archived: number, weekKey: string, archiveFile?: string }>}
 */
export async function runTidySweep(boardFile, options = {}) {
  const now = options.now instanceof Date ? options.now : options.now === undefined ? new Date() : new Date(options.now)
  if (!Number.isFinite(now.getTime())) throw new TypeError('runTidySweep needs a valid date')
  const force = options.force === true
  const stateFile = automationStatePath(boardFile)
  if (!force) {
    const state = await readAutomationState(stateFile)
    const last = state.lastSweepAt === null ? NaN : Date.parse(state.lastSweepAt)
    const elapsed = now.getTime() - last
    // A future timestamp (clock went backwards) passes the gate, so a bogus
    // state can only cause an extra idempotent sweep, never block the tidy-up.
    if (Number.isFinite(last) && elapsed >= 0 && elapsed < TIDY_MIN_GAP_MS) {
      return { ran: false, archived: 0, weekKey: isoWeekKey(now) }
    }
  }
  return enqueue(async () => {
    const state = await readAutomationState(stateFile)
    const { board } = await readBoard(boardFile)
    const stale = staleDoneProjects(board, now)
    const weekKey = isoWeekKey(now)
    let summary = { ran: true, archived: 0, weekKey: weekKey, archiveFile: join(archiveDir(boardFile), `${weekKey}.md`) }
    if (stale.length > 0) {
      const archivedAt = now.toISOString()
      // The record is written before the board so a crash can at worst leave
      // the project on the board, never lose it from both places.
      const { appended } = await appendArchiveEntries(boardFile, weekKey, stale, archivedAt)
      const removed = new Set(stale.map((project) => project.id))
      const nextBoard = { ...board, projects: board.projects.filter((project) => !removed.has(project.id)) }
      await writeFileAtomic(boardFile, `${JSON.stringify(nextBoard, null, 2)}\n`)
      // Keep a tombstone for every cleared id so an open page that still
      // holds the old board cannot write the project back.
      state.archived = state.archived.filter((entry) => !removed.has(entry.id))
      for (const id of removed) state.archived.push({ id, at: archivedAt })
      summary = { ...summary, archived: appended }
    }
    state.lastSweepAt = now.toISOString()
    await writeFileAtomic(stateFile, `${JSON.stringify(pruneTombstones(state, now), null, 2)}\n`)
    return summary
  })
}

/**
 * Whether the tidy-up should run. Set `DSH_KANBAN_AUTOMATION=off` (or
 * `0`/`false`/`disabled`) in the host environment to turn it off.
 * @param {Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function automationEnabled(env = process.env) {
  const value = String(env.DSH_KANBAN_AUTOMATION ?? '')
    .trim()
    .toLowerCase()
  return value !== 'off' && value !== '0' && value !== 'false' && value !== 'disabled'
}

/**
 * Read one request body as JSON under the configured byte cap. An oversized
 * body is drained and discarded rather than abandoned mid-stream: throwing out
 * of `for await (const chunk of req)` would destroy the socket, and the client
 * would see a reset instead of the 413 this handler answers with.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
async function readJsonBody(req) {
  const chunks = []
  let total = 0
  let tooLarge = false
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) {
      tooLarge = true
      chunks.length = 0
      // A peer that keeps streaming far past the cap is abusive: drop it.
      if (total > MAX_BODY_BYTES * 16) {
        req.destroy()
        break
      }
      continue
    }
    chunks.push(chunk)
  }
  if (tooLarge) {
    const error = new Error('body too large')
    error.code = 'BODY_TOO_LARGE'
    throw error
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) return undefined
  return JSON.parse(text)
}

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(body)
}

/**
 * Same-origin fence: a browser page always sends `Origin` on writes, and this
 * route is only meaningful to the page the Host itself served. The Host may be
 * reached as `127.0.0.1` or `localhost` (or an IPv6 loopback), which are the
 * same listener, so loopback spellings of the bound origin are accepted too.
 * Non-browser callers send no Origin and are allowed (loopback-only server).
 * @param {object} ctx
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
function originAllowed(ctx, req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin.length === 0) return true
  let candidate
  try {
    candidate = new URL(origin)
  } catch {
    return false
  }
  if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return false
  const loopbackHost = candidate.hostname === 'localhost' || candidate.hostname === '127.0.0.1' || candidate.hostname === '[::1]' || candidate.hostname === '::1'
  let expected
  try {
    expected = new URL(ctx.webServer.getOrigin())
  } catch {
    // No origin to compare against: refuse rather than widen the fence.
    return false
  }
  if (candidate.origin === expected.origin) return true
  // Same port, same protocol, only a different loopback spelling: the same listener.
  return loopbackHost && candidate.port === expected.port && candidate.protocol === expected.protocol
}

export function createHandler(ctx, file, config, deps = {}) {
  const weekly = createWeeklyHandler(ctx, config)
  const github = createGithubHandler(ctx, config)
  const prs = createPrHandler(ctx, config)
  const contexts = deps.contexts ?? createContextStore(contextPath(file))
  return async (req, res) => {
    try {
      if (!originAllowed(ctx, req)) {
        sendJson(res, 403, { ok: false, error: 'origin-not-allowed' })
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === HEALTH_ROUTE) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
          return
        }
        sendJson(res, 200, { ok: true, route: API_PREFIX })
        return
      }
      if (url.pathname === CONTEXT_SESSION_ROUTE) {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'POST' })
          return
        }
        let parsed
        try {
          parsed = await readJsonBody(req)
        } catch (error) {
          if (error && error.code === 'BODY_TOO_LARGE') {
            req.resume()
            sendJson(res, 413, { ok: false, error: 'body-too-large' })
            return
          }
          sendJson(res, 400, { ok: false, error: 'invalid-json' })
          return
        }
        const sessionId = parsed && typeof parsed === 'object' ? parsed.sessionId : undefined
        if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) {
          sendJson(res, 400, { ok: false, error: 'invalid-session' })
          return
        }
        const projectIds = await contexts.register(sessionId)
        if (typeof deps.onContextSession === 'function') deps.onContextSession(sessionId)
        sendJson(res, 200, { ok: true, sessionId, projectIds })
        return
      }
      if (url.pathname === CONTEXT_ROUTE) {
        if (req.method === 'GET' || req.method === 'HEAD') {
          const sessionId = url.searchParams.get('sessionId') ?? ''
          if (!SESSION_ID_PATTERN.test(sessionId)) {
            sendJson(res, 400, { ok: false, error: 'invalid-session' })
            return
          }
          sendJson(res, 200, { ok: true, sessionId, projectIds: contexts.selected(sessionId) })
          return
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'GET, HEAD, POST' })
          return
        }
        let parsed
        try {
          parsed = await readJsonBody(req)
        } catch (error) {
          if (error && error.code === 'BODY_TOO_LARGE') {
            req.resume()
            sendJson(res, 413, { ok: false, error: 'body-too-large' })
            return
          }
          sendJson(res, 400, { ok: false, error: 'invalid-json' })
          return
        }
        const sessionId = parsed && typeof parsed === 'object' ? parsed.sessionId : undefined
        const projectId = parsed && typeof parsed === 'object' ? parsed.projectId : undefined
        const attached = parsed && typeof parsed === 'object' ? parsed.attached : undefined
        if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)
          || typeof projectId !== 'string' || !ID_PATTERN.test(projectId) || typeof attached !== 'boolean') {
          sendJson(res, 400, { ok: false, error: 'invalid-context' })
          return
        }
        if (attached) {
          const { board, corrupt } = await readBoard(file, { recover: false })
          if (corrupt === true) {
            sendJson(res, 409, { ok: false, error: 'board-unreadable' })
            return
          }
          if (!board.projects.some((project) => project.id === projectId)) {
            sendJson(res, 404, { ok: false, error: 'project-not-found' })
            return
          }
        }
        try {
          const projectIds = await contexts.update(sessionId, projectId, attached)
          sendJson(res, 200, { ok: true, sessionId, projectIds })
        } catch (error) {
          if (error && error.code === 'CONTEXT_LIMIT') {
            sendJson(res, 409, { ok: false, error: 'context-limit' })
            return
          }
          throw error
        }
        return
      }
      if (url.pathname === WEEKLY_ROUTE) {
        await weekly(req, res)
        return
      }
      if (url.pathname === THIS_WEEK_ROUTE) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
          return
        }
        const { board } = await readBoard(file)
        const range = currentWeekRange(new Date())
        sendJson(res, 200, buildThisWeek(board, await readWeekArchive(file, range.week), new Date()))
        return
      }
      if (url.pathname === GITHUB_ROUTE) {
        await github(req, res)
        return
      }
      if (url.pathname === PRS_ROUTE) {
        await prs(req, res)
        return
      }
      if (url.pathname === REVEAL_ROUTE) {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'POST' })
          return
        }
        let parsed
        try {
          parsed = await readJsonBody(req)
        } catch {
          sendJson(res, 400, { ok: false, error: 'invalid-json' })
          return
        }
        const week = parsed !== null && typeof parsed === 'object' && typeof parsed.week === 'string' ? parsed.week : ''
        const result = await revealWeeklySnapshot(ctx, config, week, deps.reveal)
        if (result.ok) {
          sendJson(res, 200, { ok: true })
          return
        }
        sendJson(res, result.error === 'spawn-failed' ? 500 : 404, { ok: false, error: result.error })
        return
      }
      if (url.pathname !== BOARD_ROUTE) {
        sendJson(res, 404, { ok: false, error: 'not-found' })
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const watching = url.searchParams.get('watch') === '1'
        // The tidy-up also runs on a board read, so the 48-hour mark is never
        // missed just because the page was opened before the interval check fired.
        if (req.method === 'GET' && !watching && automationEnabled()) {
          const tidy = await runTidySweep(file).catch((error) => {
            const message = error instanceof Error ? error.message : String(error)
            console.error(`[dsh-plugin-kanban] tidy-up failed: ${message}`)
            return null
          })
          if (tidy !== null && tidy.archived > 0) contexts.invalidate()
        }
        const { board, recovered, savedAt, corrupt } = await readBoard(file, { recover: !watching })
        if (watching && corrupt === true) {
          sendJson(res, 409, { ok: false, error: 'board-unreadable' })
          return
        }
        sendJson(res, 200, { ok: true, board, recovered, savedAt })
        return
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        let parsed
        try {
          parsed = await readJsonBody(req)
        } catch (error) {
          if (error && error.code === 'BODY_TOO_LARGE') {
            // The body is still streaming. Drain and discard the rest before
            // answering, so the client finishes uploading and reads the 413
            // instead of seeing a socket reset mid-upload.
            req.resume()
            sendJson(res, 413, { ok: false, error: 'body-too-large' })
            return
          }
          sendJson(res, 400, { ok: false, error: 'invalid-json' })
          return
        }
        if (parsed === undefined || parsed === null || typeof parsed !== 'object') {
          sendJson(res, 400, { ok: false, error: 'invalid-board' })
          return
        }
        const board = normalizeBoard(parsed)
        // The queued save drops projects the tidy-up already cleared; a page
        // that kept the old board in memory cannot write them back.
        const saved = await saveBoard(file, board)
        // User edits from the Kanban UI are authoritative fresh snapshots for
        // their attached conversations. Direct native-tool writes deliberately
        // do not invalidate, avoiding a duplicate context injection.
        contexts.invalidate()
        sendJson(res, 200, { ok: true, board: saved.board, savedAt: saved.savedAt, archived: saved.archived })
        return
      }
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'GET, HEAD, POST, PUT' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[dsh-plugin-kanban] board request failed: ${message}`)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal-error' })
      else res.destroy()
    }
  }
}

/**
 * Cordis plugin entry.
 * @param {object} ctx host context with the webServer service.
 * @param {object} [config] plugin row config (`workspace`, `github`, `githubPath`, `githubCacheSeconds`).
 * @param {object} [deps] test seams (`reveal` options for the OS reveal command).
 */
export function apply(ctx, config, deps = {}) {
  const file = boardPath()
  const contexts = deps.contexts ?? createContextStore(contextPath(file))
  const guideText = renderKanbanGuide(file)
  const guideDisposers = new Map()

  const installGuide = (agent) => {
    const sessionId = agent && agent.session && typeof agent.session.id === 'string' ? agent.session.id : ''
    if (sessionId.length === 0 || !contexts.isKanbanSession(sessionId) || guideDisposers.has(sessionId)) return
    const agentCtx = agent.ctx
    if (!agentCtx || !agentCtx.systemPrompt || typeof agentCtx.systemPrompt.section !== 'function'
      || typeof agentCtx.effect !== 'function') return
    let disposeGuide
    disposeGuide = agentCtx.effect(() => {
      const disposeSection = agentCtx.systemPrompt.section({
        name: KANBAN_GUIDE_SECTION,
        order: KANBAN_GUIDE_ORDER,
        interpolate: false,
        text: guideText,
      })
      return () => {
        if (typeof disposeSection === 'function') disposeSection()
        if (guideDisposers.get(sessionId) === disposeGuide) guideDisposers.delete(sessionId)
      }
    }, 'dsh-kanban: card editing guide')
    guideDisposers.set(sessionId, disposeGuide)
  }
  const installGuideForSession = (sessionId) => {
    const agents = ctx.agents ?? (typeof ctx.get === 'function' ? ctx.get('agents') : undefined)
    if (agents && typeof agents.get === 'function') {
      const agent = agents.get(sessionId)
      if (agent !== undefined) installGuide(agent)
    }
  }
  const handler = createHandler(ctx, file, config, { ...deps, contexts, onContextSession: installGuideForSession })
  const systemPrompt = ctx.systemPrompt ?? (typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined)
  if (systemPrompt && typeof systemPrompt.context === 'function') {
    systemPrompt.context({
      name: 'kanban:selected-projects',
      order: CONTEXT_ORDER,
      interpolate: false,
      required: true,
      text: ({ agent }) => {
        if (agent === undefined) return ''
        const cached = contexts.cached(agent.session.id)
        return cached !== undefined
          ? cached
          : contexts.render(agent.session.id, readBoardSync(file), file)
      },
    })
  }
  ctx.effect(() => () => {
    for (const dispose of [...guideDisposers.values()]) {
      try {
        void dispose()
      } catch {
        // the agent scope may already have been disposed
      }
    }
    guideDisposers.clear()
  }, 'dsh-kanban: editing guide cleanup')
  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', ({ agent }) => {
      installGuide(agent)
    })
  }
  const agents = ctx.agents ?? (typeof ctx.get === 'function' ? ctx.get('agents') : undefined)
  if (agents && typeof agents.list === 'function') {
    for (const agent of agents.list()) installGuide(agent)
  }
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }),
    'dsh-kanban: board api',
  )
  if (automationEnabled()) {
    ctx.effect(() => {
      const tick = () => {
        void runTidySweep(file).catch((error) => {
          const message = error instanceof Error ? error.message : String(error)
          console.error(`[dsh-plugin-kanban] tidy-up failed: ${message}`)
        })
      }
      // Catch up immediately: a host that was closed for days clears the
      // projects that went stale meanwhile as soon as it starts again.
      tick()
      const timer = setInterval(tick, TIDY_INTERVAL_MS)
      // Do not keep the process alive only for this timer (tests import this
      // module too); the harness's own handles keep the host running.
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    }, 'dsh-kanban: tidy-up')
  }
}
