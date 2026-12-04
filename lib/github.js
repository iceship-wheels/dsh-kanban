/**
 * Host half of the weekly page's GitHub panel.
 *
 * Counts this month's contributions to the *public communities* the signed-in
 * user works in (sglang, sgl-kernel-npu, …) instead of the whole GitHub
 * profile, and serves the week strip, the month totals and the per-community
 * counts for the weekly page. Everything comes from the local `gh` CLI, so the
 * plugin never reads or stores a token.
 *
 * A repository counts as a community when one of these holds:
 * - it is listed in the plugin row's `githubRepos` config, or
 * - the user opened a pull request, opened an issue or reviewed code there in
 *   the window, and the repository is public, not a fork and not their own.
 *
 * Commits only count for repositories that already qualified, so pushes to
 * mirrors or private clones never inflate the numbers. Results are cached per
 * month because each refresh costs a few `gh` round trips.
 */
import { execFile } from 'node:child_process'

const WEEK_RE = /^(\d{4})-W(\d{2})$/
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const DAY_MS = 24 * 60 * 60 * 1000
/** Whole weeks of history before the month: this week plus the three before it. */
const PAD_WEEKS_BEFORE = 3
/** One extra week of heatmap after the month. */
const PAD_WEEKS_AFTER = 1
/** The code chart compares this week with the three weeks before it. */
const WEEK_HISTORY = 4
/** Communities tracked even in months without activity. */
const DEFAULT_COMMUNITIES = ['sgl-project/sglang', 'sgl-project/sgl-kernel-npu']
const MAX_SEARCH_RESULTS = 100
const MAX_COMMIT_HISTORY = 100
const CACHE_TTL_MS = 5 * 60 * 1000
const GH_TIMEOUT_MS = 20000
const MAX_GH_OUTPUT = 8 * 1024 * 1024
const MAX_DETAIL = 180

/**
 * The searches run in parallel because each one costs seconds on GitHub's side;
 * one combined query would serialize them.
 */
const AUTHORED_QUERY = (from, to) => `query {
  viewer { login id }
  authored: search(query: "author:@me created:${from}..${to}", type: ISSUE, first: ${MAX_SEARCH_RESULTS}) {
    nodes {
      __typename
      ... on PullRequest { createdAt repository { nameWithOwner } }
      ... on Issue { createdAt repository { nameWithOwner } }
    }
  }
}`

const REVIEWED_QUERY = (from, to) => `query {
  reviewed: search(query: "reviewed-by:@me updated:${from}..${to}", type: ISSUE, first: ${MAX_SEARCH_RESULTS}) {
    nodes {
      ... on PullRequest {
        repository { nameWithOwner }
        reviews(first: 100) { nodes { submittedAt author { login } } }
      }
    }
  }
}`

/** Per-repository commit history of the default branch, filtered by author. */
const COMMIT_HISTORY_QUERY = (repos, authorId, from, to) =>
  `query {\n${repos
    .map(
      (repo, index) => `  r${index}: repository(owner: ${JSON.stringify(repo.split('/')[0])}, name: ${JSON.stringify(repo.split('/')[1])}) {
    defaultBranchRef {
      target {
        ... on Commit {
          history(author: { id: ${JSON.stringify(authorId)} }, since: "${from}T00:00:00Z", until: "${to}T23:59:59Z", first: ${MAX_COMMIT_HISTORY}) {
            nodes { oid committedDate }
          }
        }
      }
    }
  }`,
    )
    .join('\n')}\n}`

/** Repository visibility and ownership, one alias per repository. */
const REPO_FLAGS_QUERY = (repos) =>
  `query {\n${repos
    .map((repo, index) => {
      const [owner, name] = repo.split('/')
      return `  r${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { nameWithOwner isPrivate isFork owner { login } }`
    })
    .join('\n')}\n}`

/** @param {number} value @returns {string} zero-padded two digits. */
function two(value) {
  return String(value).padStart(2, '0')
}

/** @param {Date} date @returns {string} the UTC calendar date. */
function isoDate(date) {
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`
}

/** @param {string} value an ISO date @returns {Date | null} its UTC midnight Date. */
function parseIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && isoDate(date) === value ? date : null
}

/** @param {string} value an ISO date @param {number} days @returns {string} a shifted date. */
function addDays(value, days) {
  const date = parseIsoDate(value)
  if (date === null) return value
  return isoDate(new Date(date.getTime() + days * DAY_MS))
}

/** @param {Date} date @param {number} days @returns {Date} */
function shift(date, days) {
  return new Date(date.getTime() + days * DAY_MS)
}

/** The host's local calendar date of an ISO timestamp, which is what the heatmap groups by. */
function localDateKey(iso) {
  if (typeof iso !== 'string') return null
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return null
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/**
 * The ISO week key of a UTC date (Monday-based, matching the weekly snapshots).
 * @param {Date} date
 * @returns {string}
 */
export function isoWeekKey(date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const weekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay()
  day.setUTCDate(day.getUTCDate() + 4 - weekday)
  const isoYear = day.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const week = Math.ceil(((day.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7)
  return `${isoYear}-W${String(week).padStart(2, '0')}`
}

/**
 * Resolve the Monday and Sunday of an ISO week key.
 * @param {string} week `YYYY-Www`
 * @returns {{ start: Date, end: Date } | null} null when the key names no real week.
 */
export function isoWeekDates(week) {
  const match = WEEK_RE.exec(typeof week === 'string' ? week : '')
  if (match === null) return null
  const year = Number(match[1])
  const weekNumber = Number(match[2])
  if (weekNumber < 1 || weekNumber > 53) return null
  // January 4th always belongs to ISO week 1.
  const januaryFourth = new Date(Date.UTC(year, 0, 4))
  const weekday = januaryFourth.getUTCDay() === 0 ? 7 : januaryFourth.getUTCDay()
  const firstMonday = shift(januaryFourth, -(weekday - 1))
  const start = shift(firstMonday, (weekNumber - 1) * 7)
  // Week 53 exists only when its Monday still belongs to that ISO year.
  if (isoWeekKey(start) !== `${year}-W${String(weekNumber).padStart(2, '0')}`) return null
  return { start, end: shift(start, 6) }
}

/**
 * The month of an ISO week (its Thursday decides, like ISO week-years) and the
 * heatmap window: whole Monday–Sunday weeks, three weeks of history before the
 * month (so every week of the month can show four-week code bars) and one week
 * after it.
 * @param {string} week `YYYY-Www`
 * @returns {null | { month: string, monthStart: string, monthEnd: string, start: string, end: string, week: string }}
 */
export function monthWindow(week) {
  const dates = isoWeekDates(week)
  if (dates === null) return null
  const thursday = shift(dates.start, 3)
  const month = `${thursday.getUTCFullYear()}-${two(thursday.getUTCMonth() + 1)}`
  const monthStartDate = new Date(`${month}-01T00:00:00Z`)
  const monthEndDate = new Date(Date.UTC(monthStartDate.getUTCFullYear(), monthStartDate.getUTCMonth() + 1, 0))
  const firstWeekday = monthStartDate.getUTCDay() === 0 ? 7 : monthStartDate.getUTCDay()
  const firstMonday = shift(monthStartDate, -(firstWeekday - 1))
  const lastWeekday = monthEndDate.getUTCDay() === 0 ? 7 : monthEndDate.getUTCDay()
  const lastSunday = shift(monthEndDate, 7 - lastWeekday)
  return {
    month,
    monthStart: isoDate(monthStartDate),
    monthEnd: isoDate(monthEndDate),
    start: isoDate(shift(firstMonday, -PAD_WEEKS_BEFORE * 7)),
    end: isoDate(shift(lastSunday, PAD_WEEKS_AFTER * 7)),
    week,
  }
}

/**
 * Quarter-based heat levels, the same five-bucket shape GitHub's calendar uses.
 * @param {number} count
 * @param {number} maximum
 * @returns {number} 0–4
 */
export function heatLevel(count, maximum) {
  if (!Number.isFinite(count) || count <= 0) return 0
  if (!Number.isFinite(maximum) || maximum <= 0) return 1
  const ratio = count / maximum
  if (ratio <= 0.25) return 1
  if (ratio <= 0.5) return 2
  if (ratio <= 0.75) return 3
  return 4
}

/** @param {unknown} value @returns {string} one short line, safe to show. */
function shortDetail(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DETAIL)
}

/** @param {unknown} value @returns {string[]} configured repositories, normalized. */
export function configuredCommunities(config) {
  if (config === null || typeof config !== 'object' || !Array.isArray(config.githubRepos)) return []
  const repos = []
  for (const entry of config.githubRepos) {
    if (typeof entry !== 'string') continue
    const full = entry.trim()
    if (!REPO_RE.test(full)) continue
    repos.push(full)
  }
  return repos
}

/**
 * Communities for one window: the configured list (or this plugin's defaults)
 * plus repositories where the user engaged and that are public originals.
 * @param {{ login: string, allowlist: string[], auto: boolean, flags: Map<string, object> }} input
 * @returns {string[]}
 */
export function selectCommunities({ login, allowlist, auto, flags }) {
  const chosen = new Map()
  const add = (full) => {
    if (!chosen.has(full.toLowerCase())) chosen.set(full.toLowerCase(), full)
  }
  for (const full of allowlist) add(full)
  if (auto) {
    for (const [full, entry] of flags) {
      if (entry === null || entry === undefined) continue
      if (entry.isPrivate !== false || entry.isFork !== false) continue
      if (typeof entry.owner === 'string' && entry.owner.toLowerCase() === login.toLowerCase()) continue
      add(full)
    }
  }
  return [...chosen.values()]
}

/**
 * Read one authored search: pull requests and issues in a single result set,
 * told apart by `__typename`.
 * @param {unknown} parsed
 * @returns {null | { login: string, id: string | null, prs: object[], issues: object[] }}
 */
function readAuthored(parsed) {
  const data = parsed?.data
  if (data === null || typeof data !== 'object') return null
  const login = typeof data.viewer?.login === 'string' ? data.viewer.login : null
  if (login === null) return null
  const id = typeof data.viewer?.id === 'string' ? data.viewer.id : null
  const prs = []
  const issues = []
  for (const node of Array.isArray(data.authored?.nodes) ? data.authored.nodes : []) {
    const repo = node?.repository?.nameWithOwner
    const date = localDateKey(node?.createdAt)
    if (typeof repo !== 'string' || date === null) continue
    if (node?.__typename === 'PullRequest') prs.push({ repo, date })
    else if (node?.__typename === 'Issue') issues.push({ repo, date })
  }
  return { login, id, prs, issues }
}

/**
 * Read the reviewed search: pull requests reviewed by the viewer, with the
 * timestamps of the viewer's own reviews.
 * @param {unknown} parsed
 * @param {string} login
 * @returns {object[]} `{ repo, date }` review events
 */
function readReviews(parsed, login) {
  const reviews = []
  const nodes = parsed?.data?.reviewed?.nodes
  if (!Array.isArray(nodes)) return reviews
  for (const node of nodes) {
    const repo = node?.repository?.nameWithOwner
    if (typeof repo !== 'string') continue
    for (const review of Array.isArray(node?.reviews?.nodes) ? node.reviews.nodes : []) {
      if (review?.author?.login !== login) continue
      const date = localDateKey(review?.submittedAt)
      if (date !== null) reviews.push({ repo, date })
    }
  }
  return reviews
}

/** @param {unknown} parsed the parsed gh GraphQL JSON @param {string[]} repos @returns {Map<string, object | null>} */
function readRepoFlags(parsed, repos) {
  const flags = new Map()
  const data = parsed?.data
  if (data === null || typeof data !== 'object') return flags
  repos.forEach((repo, index) => {
    const entry = data[`r${index}`]
    if (entry === null || entry === undefined || typeof entry !== 'object') {
      flags.set(repo, null)
      return
    }
    flags.set(repo, {
      isPrivate: entry.isPrivate === true,
      isFork: entry.isFork === true,
      owner: typeof entry.owner?.login === 'string' ? entry.owner.login : null,
    })
  })
  return flags
}

/**
 * Read the per-repository commit history result.
 * @param {unknown} parsed
 * @param {string[]} repos
 * @returns {object[]} `{ repo, date }` commit events
 */
function readCommitHistory(parsed, repos) {
  const commits = []
  const data = parsed?.data
  if (data === null || typeof data !== 'object') return commits
  repos.forEach((repo, index) => {
    const history = data[`r${index}`]?.defaultBranchRef?.target?.history?.nodes
    if (!Array.isArray(history)) return
    for (const node of history) {
      const date = localDateKey(node?.committedDate)
      if (date !== null) commits.push({ repo, date })
    }
  })
  return commits
}

/**
 * Run `gh` once and capture its stdout.
 * @param {string[]} args
 * @param {{ path?: string, timeout?: number }} [options]
 * @returns {Promise<{ ok: true, stdout: string } | { ok: false, error: string, detail: string }>}
 */
export function runGhCli(args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      typeof options.path === 'string' && options.path.length > 0 ? options.path : 'gh',
      args,
      {
        windowsHide: true,
        timeout: Number.isFinite(options.timeout) ? options.timeout : GH_TIMEOUT_MS,
        maxBuffer: MAX_GH_OUTPUT,
        env: process.env,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ ok: true, stdout: Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout ?? '') })
          return
        }
        const code = error.code
        const text = String(stderr ?? '') || error.message || ''
        if (code === 'ENOENT') {
          resolve({ ok: false, error: 'gh-missing', detail: '' })
          return
        }
        if (error.killed === true || code === 'ETIMEDOUT') {
          resolve({ ok: false, error: 'gh-timeout', detail: '' })
          return
        }
        if (/not logged in|no oauth token|gh auth login|authentication|HTTP 401|HTTP 403/i.test(text)) {
          resolve({ ok: false, error: 'gh-unauthenticated', detail: shortDetail(text) })
          return
        }
        resolve({ ok: false, error: 'gh-failed', detail: shortDetail(text) })
      },
    )
  })
}

/** @param {object} options @returns {Promise<object>} gh GraphQL JSON or an error object. */
async function ghGraphql(query, options) {
  const result = await options.run(['api', 'graphql', '-f', `query=${query}`], { path: options.path, timeout: options.timeout })
  if (result.ok !== true) return result
  try {
    return { ok: true, json: JSON.parse(result.stdout) }
  } catch {
    return { ok: false, error: 'gh-failed', detail: 'unreadable gh output' }
  }
}

/**
 * Every contribution event of one window.
 *
 * The two activity searches run in parallel (each costs seconds on GitHub's
 * side), commit histories are GraphQL calls per community repository, and the
 * flags call only happens when auto-discovery actually has candidates outside
 * the configured list.
 * @param {{ from: string, to: string, allowlist: string[], auto: boolean, path?: string, timeout?: number, run?: Function }} options
 * @returns {Promise<{ ok: true, login: string, events: object, flags: Map<string, object> } | { ok: false, error: string, detail: string }>}
 */
export async function fetchActivity({ from, to, allowlist = [], auto = true, path, timeout, run = runGhCli }) {
  const options = { run, path, timeout }
  const [authoredResult, reviewedResult] = await Promise.all([
    ghGraphql(AUTHORED_QUERY(from, to), options),
    ghGraphql(REVIEWED_QUERY(from, to), options),
  ])
  const failed = [authoredResult, reviewedResult].find((result) => result.ok !== true)
  if (failed !== undefined) return failed
  for (const result of [authoredResult, reviewedResult]) {
    if (Array.isArray(result.json?.errors) && result.json.errors.length > 0) {
      return { ok: false, error: 'gh-failed', detail: shortDetail(result.json.errors[0]?.message) }
    }
  }
  const authored = readAuthored(authoredResult.json)
  if (authored === null) return { ok: false, error: 'gh-failed', detail: 'unexpected GraphQL response' }
  const reviews = readReviews(reviewedResult.json, authored.login)
  const prs = authored.prs
  const issues = authored.issues

  const configured = new Set(allowlist.map((repo) => repo.toLowerCase()))
  const candidates = [...new Set([...prs, ...issues, ...reviews].map((event) => event.repo))]
  const unconfigured = candidates.filter((repo) => !configured.has(repo.toLowerCase()))
  const needsFlags = auto && unconfigured.length > 0
  const history = (repos) =>
    repos.length === 0 || authored.id === null
      ? Promise.resolve({ ok: true, json: { data: {} } })
      : ghGraphql(COMMIT_HISTORY_QUERY(repos, authored.id, from, to), options)

  // Round 2: flags (when needed) together with the configured repos' commits.
  const [flagsResult, baseHistory] = await Promise.all([
    needsFlags ? ghGraphql(REPO_FLAGS_QUERY(candidates), options) : Promise.resolve({ ok: true, json: { data: {} } }),
    history(allowlist),
  ])
  const flags =
    needsFlags && flagsResult.ok === true && !Array.isArray(flagsResult.json?.errors)
      ? readRepoFlags(flagsResult.json, candidates)
      : new Map()
  let commits = baseHistory.ok === true ? readCommitHistory(baseHistory.json, allowlist) : []
  // Round 3: commits of communities that only auto-discovery found.
  const discovered = selectCommunities({ login: authored.login, allowlist: [], auto, flags }).filter(
    (repo) => !configured.has(repo.toLowerCase()),
  )
  if (discovered.length > 0) {
    const extra = await history(discovered)
    if (extra.ok === true) commits = commits.concat(readCommitHistory(extra.json, discovered))
  }
  return { ok: true, login: authored.login, events: { prs, issues, reviews, commits }, flags }
}

/** @param {string} date @param {string} from @param {string} to @returns {boolean} */
function within(date, from, to) {
  return typeof date === 'string' && date >= from && date <= to
}

/**
 * Build the page payload for one week from the cached month activity.
 * @param {{ login: string, events: object, flags: Map<string, object> }} data
 * @param {{ month: string, monthStart: string, monthEnd: string, start: string, end: string, week: string }} window
 * @param {{ allowlist: string[], auto: boolean }} selection
 * @returns {object}
 */
export function buildPayload(data, window, selection) {
  const communities = selectCommunities({
    login: data.login,
    allowlist: selection.allowlist,
    auto: selection.auto,
    flags: data.flags,
  })
  const allowed = new Map(communities.map((repo) => [repo.toLowerCase(), repo]))
  const events = { commits: [], pullRequests: [], issues: [], reviews: [] }
  const kindOf = { commits: 'commits', prs: 'pullRequests', issues: 'issues', reviews: 'reviews' }
  for (const [source, target] of Object.entries(kindOf)) {
    for (const event of data.events[source] ?? []) {
      if (!within(event.date, window.start, window.end)) continue
      const repo = allowed.get(String(event.repo).toLowerCase())
      if (repo === undefined) continue
      events[target].push({ repo, date: event.date })
    }
  }

  const byDate = new Map()
  const countOf = (date) => {
    let entry = byDate.get(date)
    if (entry === undefined) {
      entry = { commits: 0, pullRequests: 0, issues: 0, reviews: 0 }
      byDate.set(date, entry)
    }
    return entry
  }
  for (const [kind, list] of Object.entries(events)) {
    for (const event of list) countOf(event.date)[kind] += 1
  }

  const sum = (from, to) => {
    const total = { contributions: 0, commits: 0, pullRequests: 0, issues: 0, reviews: 0 }
    for (const [date, counts] of byDate) {
      if (!within(date, from, to)) continue
      total.commits += counts.commits
      total.pullRequests += counts.pullRequests
      total.issues += counts.issues
      total.reviews += counts.reviews
    }
    total.contributions = total.commits + total.pullRequests + total.issues + total.reviews
    return total
  }

  const weekDates = isoWeekDates(window.week)
  const weekStart = weekDates === null ? window.monthStart : isoDate(weekDates.start)
  const weekEnd = weekDates === null ? window.monthEnd : isoDate(weekDates.end)
  const weekDays = []
  for (let date = weekStart; date <= weekEnd; date = addDays(date, 1)) {
    const counts = byDate.get(date) ?? { commits: 0, pullRequests: 0, issues: 0, reviews: 0 }
    weekDays.push({
      date,
      count: counts.commits + counts.pullRequests + counts.issues + counts.reviews,
      commits: counts.commits,
      pullRequests: counts.pullRequests,
      issues: counts.issues,
      reviews: counts.reviews,
      level: 0,
    })
  }
  // Each week strip is scaled to its own busiest day: a quiet week should still
  // show where its few contributions landed, and the strip only covers 7 days.
  let weekMaximum = 0
  for (const day of weekDays) weekMaximum = Math.max(weekMaximum, day.count)
  for (const day of weekDays) day.level = heatLevel(day.count, weekMaximum)

  // The selected week and the three before it, newest first, for the code chart.
  const history = []
  for (let back = 0; back < WEEK_HISTORY; back += 1) {
    const start = addDays(weekStart, -7 * back)
    const end = addDays(start, 6)
    const total = sum(start, end)
    history.push({
      week: isoWeekKey(parseIsoDate(start)),
      start,
      commits: total.commits,
      pullRequests: total.pullRequests,
      reviews: total.reviews,
      contributions: total.contributions,
    })
  }

  // The band counts this week everywhere else, so the communities do too; a
  // community without a single contribution this week simply has no row.
  const perCommunity = []
  for (const repo of communities) {
    const total = { commits: 0, pullRequests: 0, issues: 0, reviews: 0 }
    for (const [kind, list] of Object.entries(events)) {
      for (const event of list) {
        if (event.repo.toLowerCase() !== repo.toLowerCase()) continue
        if (!within(event.date, weekStart, weekEnd)) continue
        total[kind] += 1
      }
    }
    const contributions = total.commits + total.pullRequests + total.issues + total.reviews
    if (contributions === 0) continue
    perCommunity.push({ repo, contributions, commits: total.commits, pullRequests: total.pullRequests, issues: total.issues, reviews: total.reviews })
  }
  perCommunity.sort((left, right) => right.contributions - left.contributions || left.repo.localeCompare(right.repo))

  return {
    ok: true,
    week: window.week,
    month: window.month,
    monthStart: window.monthStart,
    monthEnd: window.monthEnd,
    start: window.start,
    end: window.end,
    login: data.login,
    communities: perCommunity,
    totals: sum(window.monthStart, window.monthEnd),
    windowTotals: sum(window.start, window.end),
    weekTotals: sum(weekStart, weekEnd),
    history,
    days: weekDays,
    fetchedAt: new Date().toISOString(),
  }
}

/** @param {object} [config] plugin row config @returns {boolean} whether the panel may call gh. */
export function githubEnabled(config) {
  if (config !== null && typeof config === 'object' && config.github === false) return false
  return process.env.DSH_KANBAN_GITHUB !== 'off'
}

/** @param {object} [config] plugin row config @returns {string | undefined} a custom gh path. */
export function configuredPath(config) {
  if (config === null || typeof config !== 'object') return undefined
  if (typeof config.githubPath === 'string' && config.githubPath.trim().length > 0) return config.githubPath.trim()
  if (typeof config.github === 'object' && typeof config.github.path === 'string' && config.github.path.trim().length > 0) {
    return config.github.path.trim()
  }
  return undefined
}

/** @param {object} [config] plugin row config @returns {number} cache TTL in ms. */
function cacheTtl(config) {
  if (config !== null && typeof config === 'object' && Number.isFinite(config.githubCacheSeconds)) {
    return Math.max(0, Number(config.githubCacheSeconds)) * 1000
  }
  return CACHE_TTL_MS
}

/** @param {object} [config] plugin row config @returns {{ allowlist: string[], auto: boolean }} */
export function communitySelection(config) {
  const configured = configuredCommunities(config)
  // An explicit list is authoritative; otherwise track the defaults and let
  // repositories where the user engaged join in.
  if (configured.length > 0) return { allowlist: configured, auto: false }
  return { allowlist: DEFAULT_COMMUNITIES, auto: true }
}

/** @param {import('node:http').ServerResponse} res @param {number} status @param {object} payload */
function sendJson(res, status, payload, head, headers = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  })
  if (head) res.end()
  else res.end(body)
}

/** @param {Date} now @returns {string} the `YYYY-Www` week that contains `now`. */
export function currentWeekKey(now = new Date()) {
  return isoWeekKey(now)
}

/**
 * Build the read-only handler mounted at `/dsh-kanban/api/github`.
 * @param {object} ctx host context.
 * @param {object} [config] plugin row config.
 * @param {{ run?: Function }} [deps] runner override, for tests.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createGithubHandler(ctx, config, deps = {}) {
  const run = typeof deps.run === 'function' ? deps.run : runGhCli
  const cache = new Map()
  const inflight = new Map()
  const ttl = cacheTtl(config)
  const path = configuredPath(config)
  const selection = communitySelection(config)
  return async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, false, { allow: 'GET, HEAD' })
        return
      }
      if (!githubEnabled(config)) {
        sendJson(res, 200, { ok: false, error: 'disabled' }, req.method === 'HEAD')
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const requested = url.searchParams.get('week')
      const week = WEEK_RE.test(requested ?? '') && isoWeekDates(requested) !== null ? requested : currentWeekKey()
      const window = monthWindow(week)
      if (window === null) {
        sendJson(res, 200, { ok: false, error: 'invalid-week' }, req.method === 'HEAD')
        return
      }
      const now = Date.now()
      const cached = cache.get(window.month)
      let month = cached !== undefined && now - cached.at < ttl ? cached.data : null
      if (month === null) {
        let pending = inflight.get(window.month)
        if (pending === undefined) {
          pending = fetchActivity({
            from: window.start,
            to: window.end,
            allowlist: selection.allowlist,
            auto: selection.auto,
            path,
            run,
          }).finally(() => {
            inflight.delete(window.month)
          })
          inflight.set(window.month, pending)
        }
        const result = await pending
        if (result.ok !== true) {
          sendJson(res, 200, result, req.method === 'HEAD')
          return
        }
        month = result
        cache.set(window.month, { at: Date.now(), data: month })
        if (cache.size > 24) {
          const oldest = [...cache.entries()].sort((left, right) => left[1].at - right[1].at)[0]
          if (oldest !== undefined) cache.delete(oldest[0])
        }
      }
      const payload = buildPayload(month, window, selection)
      sendJson(res, 200, payload, req.method === 'HEAD')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[dsh-kanban:github] request failed: ${message}`)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal-error' }, req.method === 'HEAD')
      else res.destroy()
    }
  }
}
