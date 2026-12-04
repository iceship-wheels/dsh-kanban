/**
 * Host half of the board's pull-request strip.
 *
 * A project tile links pull requests through a marker comment in its notes
 * (`<!-- pr: owner/repo#123 -->`, one or many). The browser half parses the
 * markers and asks this route for their live status; everything comes from the
 * local `gh` CLI, so the plugin never reads or stores a token.
 *
 * One request carries every ref the board shows. Refs are fetched in chunked
 * GraphQL aliases (one `gh` call per chunk), cached per ref for a short TTL,
 * and deduplicated while in flight, so an auto-refresh and a manual refresh
 * that overlap never double-fetch a PR. `force=1` bypasses the cache.
 *
 * The cache is also mirrored to disk. A board load answers from that mirror
 * immediately — even right after a host restart — and a stale ref is refreshed
 * behind the response (`refreshing: true`); the browser polls until it settles.
 * That keeps the `gh` round trip (seconds for a real board) off the critical
 * path of the page. A failed background refresh keeps the last good reading.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { configuredPath, githubEnabled, runGhCli } from './github.js'

/** `owner/repo#number`, the canonical ref shape the client sends. */
const REF_RE = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})#(\d{1,7})$/
/** A github.com pull-request URL, accepted as a friendlier spelling. */
const URL_RE = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/pull\/(\d{1,7})(?:[/?#].*)?$/i
const MAX_REFS = 60
/** PRs per GraphQL query: keeps one gh call well under GitHub's node limit. */
const CHUNK_SIZE = 8
const CACHE_TTL_MS = 60 * 1000
/** Failed lookups retry sooner than successful ones. */
const ERROR_TTL_MS = 20 * 1000
const MAX_DETAIL = 180
/** On-disk cache shape; a format bump simply rebuilds the file. */
const CACHE_VERSION = 1
/** Enough for every ref a handful of boards could show, and small on disk. */
const MAX_CACHE_ENTRIES = 300
/** A background refresh of stale data is not retried more often than this. */
const STALE_RETRY_MS = 60 * 1000
/** Review-thread pages fetched per PR (100 threads each). */
const MAX_THREAD_PAGES = 3
const MAX_CHECK_CONTEXTS = 100
/** Check-context pages fetched when a failed rollup's names are past page one. */
const MAX_CHECK_PAGES = 3

/** Check-run conclusions that count as a failed CI check. */
const FAILED_CONCLUSIONS = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const FAILED_STATUS_STATES = new Set(['FAILURE', 'ERROR'])

/**
 * Normalize one ref spelling to `owner/repo#number`.
 * @param {unknown} value
 * @returns {string | null} null when the value names no pull request.
 */
export function parseRef(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const direct = REF_RE.exec(text)
  if (direct !== null) return `${direct[1]}/${direct[2]}#${Number(direct[3])}`
  const url = URL_RE.exec(text)
  if (url !== null) return `${url[1]}/${url[2]}#${Number(url[3])}`
  return null
}

/**
 * Parse and deduplicate the `refs` query parameter, keeping request order.
 * @param {string | null} raw
 * @returns {string[]} at most {@link MAX_REFS} canonical refs.
 */
export function parseRefsParam(raw) {
  const refs = []
  const seen = new Set()
  for (const part of String(raw ?? '').split(',')) {
    const ref = parseRef(part)
    if (ref === null) continue
    const key = ref.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    refs.push(ref)
    if (refs.length >= MAX_REFS) break
  }
  return refs
}

/** The shared per-PR field set: status, diff, branch, CI rollup, threads. */
const PR_FIELDS = `
  number title url state isDraft createdAt mergedAt closedAt
  additions deletions headRefName baseRefName
  headRepository { nameWithOwner }
  reviewDecision
  reviewThreads(first: 100) {
    totalCount
    pageInfo { hasNextPage endCursor }
    nodes { isResolved }
  }
  commits(last: 1) {
    nodes {
      commit {
        statusCheckRollup {
          state
          contexts(first: ${MAX_CHECK_CONTEXTS}) {
            totalCount
            pageInfo { hasNextPage endCursor }
            nodes {
              __typename
              ... on CheckRun { name status conclusion detailsUrl }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      }
    }
  }`

/**
 * One GraphQL query for a chunk of refs, aliased `p0…pn` in request order.
 * @param {string[]} refs canonical refs, at most CHUNK_SIZE.
 * @returns {string}
 */
export function prQuery(refs) {
  const aliases = refs.map((ref, index) => {
    const match = REF_RE.exec(ref)
    const owner = JSON.stringify(match[1])
    const name = JSON.stringify(match[2])
    return `  p${index}: repository(owner: ${owner}, name: ${name}) { pullRequest(number: ${Number(match[3])}) {${PR_FIELDS}\n  } }`
  })
  return `query {\n${aliases.join('\n')}\n}`
}

/** A follow-up query for one PR's remaining review-thread pages. */
function threadPageQuery(ref, cursor) {
  const match = REF_RE.exec(ref)
  return `query {\n  p0: repository(owner: ${JSON.stringify(match[1])}, name: ${JSON.stringify(match[2])}) { pullRequest(number: ${Number(match[3])}) { reviewThreads(first: 100, after: ${JSON.stringify(cursor)}) { totalCount pageInfo { hasNextPage endCursor } nodes { isResolved } } } }\n}`
}

/** A follow-up query for one PR's remaining CI check contexts. */
function checkPageQuery(ref, cursor) {
  const match = REF_RE.exec(ref)
  return `query {\n  p0: repository(owner: ${JSON.stringify(match[1])}, name: ${JSON.stringify(match[2])}) { pullRequest(number: ${Number(match[3])}) { commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: ${MAX_CHECK_CONTEXTS}, after: ${JSON.stringify(cursor)}) { totalCount pageInfo { hasNextPage endCursor } nodes { __typename ... on CheckRun { name status conclusion detailsUrl } ... on StatusContext { context state targetUrl } } } } } } } } }\n}`
}

/** @param {unknown} value @returns {string} one short line, safe to show. */
function shortDetail(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DETAIL)
}

/**
 * Summarize the last commit's check rollup into one badge state plus the
 * names of the failed checks (the hover tooltip on the board).
 * @param {unknown} rollup GraphQL StatusCheckRollup or null.
 * @returns {{ state: 'success' | 'failure' | 'pending' | 'none', total: number, failed: Array<{ name: string, url: string | null }> }}
 */
export function summarizeChecks(rollup) {
  if (rollup === null || typeof rollup !== 'object') return { state: 'none', total: 0, failed: [] }
  const contexts = rollup.contexts
  const nodes = Array.isArray(contexts?.nodes) ? contexts.nodes : []
  const total = Number.isFinite(contexts?.totalCount) ? contexts.totalCount : nodes.length
  const failed = []
  for (const node of nodes) {
    if (node === null || typeof node !== 'object') continue
    if (node.__typename === 'CheckRun') {
      if (node.status === 'COMPLETED' && FAILED_CONCLUSIONS.has(node.conclusion)) {
        failed.push({ name: typeof node.name === 'string' ? node.name : 'check', url: typeof node.detailsUrl === 'string' ? node.detailsUrl : null })
      }
    } else if (node.__typename === 'StatusContext') {
      if (FAILED_STATUS_STATES.has(node.state)) {
        failed.push({ name: typeof node.context === 'string' ? node.context : 'status', url: typeof node.targetUrl === 'string' ? node.targetUrl : null })
      }
    }
  }
  const rollupState = rollup.state
  const state =
    rollupState === 'SUCCESS'
      ? 'success'
      : rollupState === 'FAILURE' || rollupState === 'ERROR' || failed.length > 0
        ? 'failure'
        : rollupState === 'PENDING' || rollupState === 'EXPECTED'
          ? 'pending'
          : 'none'
  return { state, total, failed }
}

/**
 * Read one aliased pull-request node into the strip's wire shape.
 * @param {string} ref canonical ref the alias was requested for.
 * @param {unknown} node GraphQL PullRequest or null.
 * @returns {object} `{ ref, ok: true, … }` or `{ ref, ok: false, error }`.
 */
export function readPrNode(ref, node) {
  if (node === null || typeof node !== 'object') return { ref, ok: false, error: 'not-found' }
  const repo = ref.slice(0, ref.indexOf('#'))
  const state = node.state === 'MERGED' ? 'merged' : node.isDraft === true ? 'draft' : node.state === 'CLOSED' ? 'closed' : 'open'
  const headRepo = typeof node.headRepository?.nameWithOwner === 'string' ? node.headRepository.nameWithOwner : repo
  const branch = typeof node.headRefName === 'string' ? node.headRefName : ''
  const threads = node.reviewThreads
  const threadNodes = Array.isArray(threads?.nodes) ? threads.nodes : []
  const unresolved = threadNodes.filter((thread) => thread !== null && typeof thread === 'object' && thread.isResolved === false).length
  const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup ?? null
  const contexts = rollup?.contexts
  return {
    ref,
    ok: true,
    repo,
    number: Number.isFinite(node.number) ? node.number : Number(ref.slice(ref.indexOf('#') + 1)),
    title: typeof node.title === 'string' ? node.title : '',
    url: typeof node.url === 'string' ? node.url : `https://github.com/${repo}/pull/${ref.slice(ref.indexOf('#') + 1)}`,
    state,
    branch,
    branchUrl: branch.length > 0 ? `https://github.com/${headRepo}/tree/${encodeURIComponent(branch)}` : null,
    headRepo,
    baseBranch: typeof node.baseRefName === 'string' ? node.baseRefName : '',
    additions: Number.isFinite(node.additions) ? node.additions : 0,
    deletions: Number.isFinite(node.deletions) ? node.deletions : 0,
    createdAt: typeof node.createdAt === 'string' ? node.createdAt : null,
    mergedAt: typeof node.mergedAt === 'string' ? node.mergedAt : null,
    closedAt: typeof node.closedAt === 'string' ? node.closedAt : null,
    reviewDecision: typeof node.reviewDecision === 'string' ? node.reviewDecision : null,
    ci: summarizeChecks(rollup),
    unresolved,
    threadCount: Number.isFinite(threads?.totalCount) ? threads.totalCount : threadNodes.length,
    threadsTruncated: threads?.pageInfo?.hasNextPage === true,
    threadCursor: typeof threads?.pageInfo?.endCursor === 'string' ? threads.pageInfo.endCursor : null,
    ciContextsTruncated: contexts?.pageInfo?.hasNextPage === true,
    ciContextsCursor: typeof contexts?.pageInfo?.endCursor === 'string' ? contexts.pageInfo.endCursor : null,
  }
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
 * Fetch every ref, chunked into GraphQL aliases, then top up review threads
 * for the rare PR with more than one page of them.
 * @param {{ refs: string[], path?: string, timeout?: number, run?: Function }} options
 * @returns {Promise<Map<string, object>>} ref -> wire entry (errors included).
 */
export async function fetchPrs({ refs, path, timeout, run = runGhCli }) {
  const options = { run, path, timeout }
  const entries = new Map()
  const chunks = []
  for (let index = 0; index < refs.length; index += CHUNK_SIZE) chunks.push(refs.slice(index, index + CHUNK_SIZE))
  await Promise.all(
    chunks.map(async (chunk) => {
      const result = await ghGraphql(prQuery(chunk), options)
      // GitHub answers a missing repository with a per-alias NOT_FOUND error
      // and null data for that alias only; the rest of the chunk still reads.
      const data = result.ok === true ? result.json?.data : null
      const fatal =
        result.ok !== true ||
        data === null ||
        typeof data !== 'object' ||
        (Array.isArray(result.json?.errors) && result.json.errors.length > 0 && Object.keys(data).length === 0)
      chunk.forEach((ref, index) => {
        if (result.ok !== true) {
          entries.set(ref, { ref, ok: false, error: result.error, detail: result.detail ?? '' })
          return
        }
        if (fatal) {
          entries.set(ref, { ref, ok: false, error: 'gh-failed', detail: shortDetail(result.json?.errors?.[0]?.message) })
          return
        }
        entries.set(ref, readPrNode(ref, data[`p${index}`]?.pullRequest))
      })
    }),
  )
  // Review threads beyond the first page: only PRs that actually have more.
  const paged = refs.filter((ref) => entries.get(ref)?.ok === true && entries.get(ref).threadsTruncated === true)
  for (const ref of paged) {
    let entry = entries.get(ref)
    let cursor = entry.threadCursor
    let pages = 1
    while (cursor !== null && pages < MAX_THREAD_PAGES) {
      const result = await ghGraphql(threadPageQuery(ref, cursor), options)
      const threads = result.ok === true ? result.json?.data?.p0?.pullRequest?.reviewThreads : null
      if (threads === null || typeof threads !== 'object') break
      const nodes = Array.isArray(threads.nodes) ? threads.nodes : []
      entry = {
        ...entry,
        unresolved: entry.unresolved + nodes.filter((thread) => thread !== null && typeof thread === 'object' && thread.isResolved === false).length,
        threadsTruncated: threads.pageInfo?.hasNextPage === true,
        threadCursor: typeof threads.pageInfo?.endCursor === 'string' ? threads.pageInfo.endCursor : null,
      }
      entries.set(ref, entry)
      cursor = entry.threadCursor
      pages += 1
      if (entry.threadsTruncated !== true) break
    }
  }
  // A failed rollup whose failed checks sit past the first context page: keep
  // paging until the names are found (big suites run 100+ checks).
  const checkPaged = refs.filter((ref) => {
    const entry = entries.get(ref)
    return entry?.ok === true && entry.ci.state === 'failure' && entry.ci.failed.length === 0 && entry.ciContextsTruncated === true
  })
  for (const ref of checkPaged) {
    let entry = entries.get(ref)
    let cursor = entry.ciContextsCursor
    let pages = 1
    const failed = [...entry.ci.failed]
    const seen = new Set(failed.map((check) => check.name))
    while (cursor !== null && pages < MAX_CHECK_PAGES) {
      const result = await ghGraphql(checkPageQuery(ref, cursor), options)
      const rollup = result.ok === true ? result.json?.data?.p0?.pullRequest?.commits?.nodes?.[0]?.commit?.statusCheckRollup : null
      const contexts = rollup?.contexts
      if (contexts === null || typeof contexts !== 'object') break
      for (const check of summarizeChecks(rollup).failed) {
        if (seen.has(check.name)) continue
        seen.add(check.name)
        failed.push(check)
      }
      entry = {
        ...entry,
        ci: { ...entry.ci, failed },
        ciContextsTruncated: contexts.pageInfo?.hasNextPage === true,
        ciContextsCursor: typeof contexts.pageInfo?.endCursor === 'string' ? contexts.pageInfo.endCursor : null,
      }
      entries.set(ref, entry)
      cursor = entry.ciContextsCursor
      pages += 1
      if (failed.length > 0 || entry.ciContextsTruncated !== true) break
    }
  }
  // Pagination cursors are internal; the wire shape stays clean.
  for (const [ref, entry] of entries) {
    if (entry.ok !== true) continue
    const { threadCursor, ciContextsCursor, ciContextsTruncated, ...wire } = entry
    void threadCursor
    void ciContextsCursor
    void ciContextsTruncated
    entries.set(ref, wire)
  }
  return entries
}

/** @param {object} [config] plugin row config @returns {number} cache TTL in ms. */
function prCacheTtl(config) {
  if (config !== null && typeof config === 'object' && Number.isFinite(config.prCacheSeconds)) {
    return Math.max(0, Number(config.prCacheSeconds)) * 1000
  }
  return CACHE_TTL_MS
}

/**
 * Mirror of the in-memory cache: `$DSH_HOME/kanban/cache/prs.json` (or under
 * `~/.dsh`). It is disposable — a missing or corrupt file only costs one slow
 * load — so the file is written plainly rather than atomically.
 * @returns {string}
 */
export function prCachePath() {
  const home = process.env.DSH_HOME?.trim()
  return join(home && home.length > 0 ? home : join(homedir(), '.dsh'), 'kanban', 'cache', 'prs.json')
}

/**
 * Fill `cache` from a previous host's mirror, skipping entries that cannot be
 * trusted (unknown format, unparsable ref, impossible timestamp).
 * @param {string} file
 * @param {Map<string, { at: number, triedAt: number, data: object }>} cache
 * @returns {Promise<void>}
 */
async function loadCache(file, cache) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== CACHE_VERSION) return
    const entries = parsed.entries
    if (entries === null || typeof entries !== 'object') return
    for (const value of Object.values(entries)) {
      if (cache.size >= MAX_CACHE_ENTRIES) break
      if (value === null || typeof value !== 'object') continue
      const data = value.data
      const ref = data !== null && typeof data === 'object' && typeof data.ref === 'string' ? parseRef(data.ref) : null
      const at = Number(value.at)
      if (ref === null || !Number.isFinite(at) || at <= 0) continue
      const triedAt = Number(value.triedAt)
      cache.set(ref.toLowerCase(), {
        at,
        triedAt: Number.isFinite(triedAt) && triedAt > 0 ? triedAt : at,
        data: { ...data, ref },
      })
    }
  } catch {
    // A cold cache is rebuilt by the next fetch.
  }
}

/**
 * @param {string} file
 * @param {Map<string, { at: number, triedAt: number, data: object }>} cache
 * @returns {Promise<void>}
 */
async function saveCache(file, cache) {
  try {
    const entries = {}
    for (const [key, value] of cache) entries[key] = { at: value.at, triedAt: value.triedAt, data: value.data }
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, `${JSON.stringify({ version: CACHE_VERSION, entries })}\n`, 'utf8')
  } catch {
    // Best effort: the in-memory cache still serves this session.
  }
}

/** @param {import('node:http').ServerResponse} res @param {number} status @param {object} payload @param {boolean} head @param {object} [headers] */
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

/**
 * Build the read-only handler mounted at `/dsh-kanban/api/prs`.
 * @param {object} ctx host context.
 * @param {object} [config] plugin row config (`github`, `githubPath`, `prCacheSeconds`).
 * @param {{ run?: Function, cacheFile?: string }} [deps] runner and cache file overrides, for tests.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createPrHandler(ctx, config, deps = {}) {
  const run = typeof deps.run === 'function' ? deps.run : runGhCli
  const path = configuredPath(config)
  const ttl = prCacheTtl(config)
  const cacheFile = typeof deps.cacheFile === 'string' && deps.cacheFile.length > 0 ? deps.cacheFile : prCachePath()
  const cache = new Map()
  const inflight = new Map()
  /** Disk hydration runs once, on the first request that actually reads PRs. */
  let hydrated = null
  const hydrate = () => {
    if (hydrated === null) hydrated = loadCache(cacheFile, cache)
    return hydrated
  }

  const trimCache = () => {
    if (cache.size <= MAX_CACHE_ENTRIES) return
    const oldest = [...cache.entries()].sort((left, right) => left[1].at - right[1].at)
    for (const [key] of oldest.slice(0, cache.size - MAX_CACHE_ENTRIES)) cache.delete(key)
  }

  /** Store one pass' entries, without resolving its waiters yet. */
  const storeEntries = (refs, entries, keepGood) => {
    for (const ref of refs) {
      const key = ref.toLowerCase()
      const fetched = entries.get(ref) ?? { ref, ok: false, error: 'gh-failed', detail: '' }
      const previous = cache.get(key)
      // A background refresh that failed keeps the last good reading; only the
      // attempt time moves forward so the cooldown applies.
      const keep = keepGood && fetched.ok !== true && previous !== undefined && previous.data.ok === true
      cache.set(key, { at: keep ? previous.at : Date.now(), triedAt: Date.now(), data: keep ? previous.data : fetched })
    }
    trimCache()
  }

  /** Resolve every waiter of `refs` with the entry now in the cache. */
  const resolveRefs = (refs) => {
    for (const ref of refs) {
      const key = ref.toLowerCase()
      const pending = inflight.get(key)
      inflight.delete(key)
      if (pending !== undefined) pending.resolve(cache.get(key).data)
    }
  }

  /**
   * Fetch `refs` in one pass, joining a pass another request already started.
   * One caller can hold stale data and fire this without awaiting it.
   * @param {string[]} refs
   * @param {boolean} keepGood keep the last good reading when this pass fails
   * @returns {Promise<object[]>} one entry per ref, in request order.
   */
  const fetchEntries = (refs, keepGood) => {
    const waiters = []
    const needed = []
    for (const ref of refs) {
      const key = ref.toLowerCase()
      const pending = inflight.get(key)
      if (pending !== undefined) {
        waiters.push(pending.promise)
        continue
      }
      let resolve
      const promise = new Promise((done) => {
        resolve = done
      })
      inflight.set(key, { promise, resolve })
      needed.push(ref)
      waiters.push(promise)
    }
    if (needed.length > 0) {
      void fetchPrs({ refs: needed, path, run })
        .then(async (entries) => {
          storeEntries(needed, entries, keepGood)
          // Resolve only after the mirror is written: a second window, or the
          // next host process, must see this pass.
          await saveCache(cacheFile, cache)
          resolveRefs(needed)
        })
        .catch(async (error) => {
          const detail = shortDetail(error instanceof Error ? error.message : String(error))
          const failures = new Map(needed.map((ref) => [ref, { ref, ok: false, error: 'gh-failed', detail }]))
          storeEntries(needed, failures, keepGood)
          await saveCache(cacheFile, cache)
          resolveRefs(needed)
        })
    }
    return Promise.all(waiters)
  }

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
      const refs = parseRefsParam(url.searchParams.get('refs'))
      const force = url.searchParams.get('force') === '1'
      const head = req.method === 'HEAD'
      if (refs.length === 0) {
        sendJson(res, 200, { ok: true, prs: [], fetchedAt: new Date().toISOString(), refreshing: false }, head)
        return
      }
      await hydrate()
      const now = Date.now()
      // `prCacheSeconds: 0` keeps the documented meaning: no cached answers.
      const useCache = ttl > 0
      const served = new Map()
      const stale = []
      const blocking = []
      for (const ref of refs) {
        const key = ref.toLowerCase()
        const cached = cache.get(key)
        if (!force && useCache && cached !== undefined) {
          served.set(key, cached)
          const entryTtl = cached.data.ok === true ? ttl : ERROR_TTL_MS
          if (now - cached.at >= entryTtl) stale.push(ref)
          continue
        }
        blocking.push(ref)
      }
      // Refresh stale refs behind the response. A page load then never waits
      // for gh; the cooldown keeps an outage from re-running gh on every poll.
      const background = []
      for (const ref of stale) {
        const key = ref.toLowerCase()
        const cached = cache.get(key)
        if (cached === undefined || inflight.has(key)) continue
        if (now - cached.triedAt < STALE_RETRY_MS) continue
        cache.set(key, { ...cached, triedAt: now })
        background.push(ref)
      }
      if (background.length > 0) void fetchEntries(background, true)
      if (blocking.length > 0) await fetchEntries(blocking, false)
      const byRef = new Map()
      let oldest = null
      const remember = (key, cached) => {
        byRef.set(key, cached.data)
        oldest = oldest === null ? cached.at : Math.min(oldest, cached.at)
      }
      for (const [key, cached] of served) remember(key, cached)
      for (const ref of blocking) {
        const key = ref.toLowerCase()
        const cached = cache.get(key)
        if (cached !== undefined) remember(key, cached)
      }
      const prs = refs.map((ref) => byRef.get(ref.toLowerCase()) ?? { ref, ok: false, error: 'gh-failed', detail: '' })
      const refreshing = stale.some((ref) => inflight.has(ref.toLowerCase()))
      sendJson(res, 200, { ok: true, prs, fetchedAt: new Date(oldest ?? now).toISOString(), refreshing }, head)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[dsh-kanban:prs] request failed: ${message}`)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal-error' }, req.method === 'HEAD')
      else res.destroy()
    }
  }
}

