/**
 * Smoke tests for dsh-plugin-kanban.
 *
 * Runs the real browser bundle in a VM with a fake module loader and the real
 * React, renders every component, and exercises the host HTTP route against a
 * real Node server and a throwaway DSH_HOME.
 *
 * Run: node test/smoke.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import vm from 'node:vm'
import { pathToFileURL } from 'node:url'
import { compactListGaps } from '../tools/compact-notes.mjs'

const root = path.resolve(import.meta.dirname, '..')

/** Resolve the test-only React install: the repo's own devDependencies, else the scratch copy. */
function loadTestDependencies() {
  const candidates = [root, path.join(root, '.tmp', 'tb')]
  const errors = []
  for (const base of candidates) {
    try {
      const requireFrom = createRequire(path.join(base, 'package.json'))
      return { React: requireFrom('react'), ReactDOMServer: requireFrom('react-dom/server') }
    } catch (error) {
      errors.push(`${base}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
    }
  }
  throw new Error(
    'React is required for the component tests. Run `npm install --ignore-scripts` in the repo first.\n' +
      errors.join('\n'),
  )
}
const { React, ReactDOMServer } = loadTestDependencies()

let failures = 0
function check(name, fn) {
  try {
    fn()
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL  ${name}`)
    console.error(`      ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
}
async function checkAsync(name, fn) {
  try {
    await fn()
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL  ${name}`)
    console.error(`      ${error instanceof Error ? error.message.split('\n').slice(0, 4).join('\n      ') : String(error)}`)
  }
}

// ---------------------------------------------------------------------------
// 1. Package contract
// ---------------------------------------------------------------------------
console.log('\npackage contract')
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
check('package name is a valid npm name', () => assert.match(manifest.name, /^[a-z0-9][a-z0-9._-]*$/))
check('host entry exists', () => assert.ok(existsSync(path.join(root, manifest.main))))
check('client export exists', () => assert.ok(existsSync(path.join(root, manifest.exports['./client']))))
check('bundle patch exists', () => assert.ok(existsSync(path.join(root, manifest.dsh.bundle.patch))))
check('client platform is web', () => assert.equal(manifest.dsh.client.platform, 'web'))
check('no @deepseek-ai peerDependencies (version gate)', () => {
  const peers = Object.keys(manifest.peerDependencies ?? {})
  assert.deepEqual(peers.filter((name) => name.startsWith('@deepseek-ai/')), [])
})
check('engines.dsh declares compatibility with 0.3.0-rc.4 and 0.4.0-rc.1', () => {
  const range = manifest.engines?.dsh
  assert.equal(typeof range, 'string')
  assert.match(range, /\^0\.3\.0-rc\.4/)
  assert.match(range, /\^0\.4\.0-rc\.1/)
})
const patchText = readFileSync(path.join(root, manifest.dsh.bundle.patch), 'utf8')
check('patch inserts the plugin row', () => {
  assert.match(patchText, /insert:/)
  assert.match(patchText, /id:\s*dsh-kanban/)
  assert.match(patchText, new RegExp(`name:\\s*${manifest.name}`))
})
check('plugin icon is an SVG DSH can load', () => {
  assert.equal(manifest.icon, 'icon.svg')
  const iconPath = manifest.exports['./icon']
  assert.ok(iconPath, 'package.json exports "./icon"')
  const file = path.join(root, iconPath)
  assert.ok(existsSync(file))
  assert.ok(manifest.files.includes(path.basename(iconPath)))
  const svg = readFileSync(file, 'utf8')
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(svg, /viewBox="0 0 64 64"/)
  assert.ok(readFileSync(file).length < 256 * 1024)
})

// ---------------------------------------------------------------------------
// 2. Browser bundle under a fake module loader
// ---------------------------------------------------------------------------
console.log('\nbrowser bundle')
const source = readFileSync(path.join(root, manifest.exports['./client']), 'utf8')
let loaded = null
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  URL,
  fetch: (...args) => fetch(...args),
  crypto: globalThis.crypto,
}
sandbox.window = { __ModuleLoader__: { load: (spec) => { loaded = spec } } }
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })

check('bundle registers through window.__ModuleLoader__', () => assert.ok(loaded !== null))
check('bundle id matches the package name', () => assert.equal(loaded.id, manifest.name))
const clientExports = loaded.factory((request) => {
  if (request === 'react') return React
  throw new Error(`unexpected module request: ${request}`)
})
check('client injects slots and locale services', () =>
  assert.deepEqual(Array.from(clientExports.inject), ['slots', 'locale']))
check('client exports apply and internals', () => {
  assert.equal(typeof clientExports.apply, 'function')
  assert.equal(typeof clientExports.__internals.renderMarkdown, 'function')
})

const internals = clientExports.__internals

// ---------------------------------------------------------------------------
// 3. Markdown renderer
// ---------------------------------------------------------------------------
console.log('\nmarkdown')
const markdown = [
  '# Heading',
  '',
  'Some **bold**, *italic*, ~~struck~~ and `code`.',
  '',
  '- one',
  '- two',
  '  - nested',
  '',
  '1. first',
  '2. second',
  '',
  '- [x] done task',
  '- [ ] open task',
  '',
  '```js',
  'const x = 1 < 2 && 3 > 2;',
  '```',
  '',
  '> quoted **text**',
  '',
  '| a | b |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '---',
  '',
  '[ok](https://example.com) and <script>alert(1)</script>',
  '[bad](javascript:alert(1))',
  '![img](https://example.com/x.png)',
].join('\n')
const rendered = internals.renderMarkdown(markdown)
check('headings', () => assert.match(rendered, /<h1>Heading<\/h1>/))
check('emphasis and code', () => {
  assert.match(rendered, /<strong>bold<\/strong>/)
  assert.match(rendered, /<em>italic<\/em>/)
  assert.match(rendered, /<del>struck<\/del>/)
  assert.match(rendered, /<code>code<\/code>/)
})
check('lists and interactive task checkboxes', () => {
  assert.match(rendered, /<ul>/)
  assert.match(rendered, /<ol>/)
  assert.match(rendered, /<li class="dsh-kanban-task"><input type="checkbox" data-task-index="0" checked>/)
  assert.match(rendered, /<input type="checkbox" data-task-index="1">/)
  assert.match(source, /\.dsh-kanban-md li\.dsh-kanban-task \{ list-style: none; \}/)
})
check('completed tasks are struck through', () => {
  assert.match(rendered, /<span class="dsh-kanban-task-done">done task<\/span>/)
  assert.doesNotMatch(rendered, /<span class="dsh-kanban-task-done">open task<\/span>/)
})
check('nested list items keep their indent and task order', () => {
  const html = internals.renderMarkdown('- parent\n  - [ ] child one\n  - [x] child two\n- second')
  assert.match(html, /^<ul><li>parent<ul class="dsh-kanban-tasks">/)
  assert.match(html, /<input type="checkbox" data-task-index="0"> child one/)
  assert.match(html, /<input type="checkbox" data-task-index="1" checked> <span class="dsh-kanban-task-done">child two<\/span>/)
  assert.match(html, /<\/ul><\/li><li>second<\/li><\/ul>$/)
})
check('blank-line-separated list items render as one list', () => {
  assert.match(internals.renderMarkdown('- one\n\n- two\n\n- three'), /^<ul><li>one<\/li><li>two<\/li><li>three<\/li><\/ul>$/)
})
check('toggleTask addresses nested tasks in document order', () => {
  const source = '- parent\n  - [ ] child one\n  - [x] child two\n- [ ] top two'
  assert.match(internals.toggleTask(source, 1), /  - \[ \] child two/)
  assert.match(internals.toggleTask(source, 2), /- \[x\] top two/)
})
check('a bare [] is accepted as an open task', () => {
  const html = internals.renderMarkdown('- [] 交付说明\n- [ ] 标准写法\n- [x] 已完成')
  assert.match(html, /<li class="dsh-kanban-task"><input type="checkbox" data-task-index="0"> 交付说明<\/li>/)
  assert.match(html, /<input type="checkbox" data-task-index="1"> 标准写法/)
  assert.match(html, /<input type="checkbox" data-task-index="2" checked> <span class="dsh-kanban-task-done">已完成<\/span>/)
  assert.doesNotMatch(html, /\[\]/)
})
check('task indexes count bare [] items too', () => {
  const html = internals.renderMarkdown('1. [] first\n2. [x] second')
  assert.match(html, /<ol class="dsh-kanban-tasks"><li class="dsh-kanban-task"><input type="checkbox" data-task-index="0"> first<\/li>/)
  assert.match(html, /<input type="checkbox" data-task-index="1" checked>/)
})
check('a list item that starts with a link is not a task', () => {
  const html = internals.renderMarkdown('- [](https://example.com)\n- [] ')
  assert.match(html, /<a href="https:\/\/example.com"[^>]*><\/a>/)
  assert.match(html, /data-task-index="0"> <\/li>/)
  assert.equal((html.match(/<input type="checkbox"/g) ?? []).length, 1)
})
check('toggleTask handles bare [] markers canonically', () => {
  const source = '- before\n- [] open\n- [] second'
  const checked = internals.toggleTask(source, 0)
  assert.equal(checked, '- before\n- [x] open\n- [] second')
  const unchecked = internals.toggleTask(checked, 0)
  assert.equal(unchecked, '- before\n- [ ] open\n- [] second')
  assert.equal(internals.toggleTask(source, 1), '- before\n- [] open\n- [x] second')
})
check('a leading ! flags a task and renders a flag, not the marker', () => {
  const html = internals.renderMarkdown('- [ ] ! flagged item\n- [ ] plain task')
  assert.match(html, /data-task-index="0"> flagged item <span class="dsh-kanban-task-flag" aria-hidden="true"><svg[^>]*fill="currentColor"/)
  assert.doesNotMatch(html, /! flagged item/)
  assert.equal((html.match(/dsh-kanban-task-flag/g) ?? []).length, 1)
  assert.match(html, /data-task-index="1"> plain task/)
})
check('toggleTaskFlag adds and removes the leading ! marker', () => {
  assert.equal(internals.toggleTaskFlag('- [ ] plain', 0).value, '- [ ] ! plain')
  assert.equal(internals.toggleTaskFlag('- [ ] ! plain', 0).value, '- [ ] plain')
  assert.equal(internals.toggleTaskFlag('- [x] ! done', 0).value, '- [x] done')
  assert.equal(internals.toggleTaskFlag('- [ ] a\n- [ ] b', 1).value, '- [ ] a\n- [ ] ! b')
})
check('readFlagMarker consumes a leading ! with or without a space', () => {
  const spaced = internals.readFlagMarker('! flagged')
  assert.equal(spaced.flagged, true)
  assert.equal(spaced.rest, 'flagged')
  const tight = internals.readFlagMarker('!flagged')
  assert.equal(tight.flagged, true)
  assert.equal(tight.rest, 'flagged')
  const bare = internals.readFlagMarker('!')
  assert.equal(bare.flagged, true)
  assert.equal(bare.rest, '')
  const plain = internals.readFlagMarker('plain ! text')
  assert.equal(plain.flagged, false)
  assert.equal(plain.rest, 'plain ! text')
})
check('the flag stays out of display content but the source keeps the !', () => {
  const nodes = internals.parseList('- [x] ! done flagged')
  assert.equal(nodes[0].flagged, true)
  assert.equal(nodes[0].checked, true)
  assert.equal(nodes[0].content, 'done flagged')
  assert.equal(internals.taskRows('- [x] ! done flagged')[0].text, '! done flagged')
  assert.equal(internals.setTaskText('- [ ] ! keep', 0, '! keep edited').value, '- [ ] ! keep edited')
})
check('a plain list item with a leading ! is not flagged', () => {
  assert.doesNotMatch(internals.renderMarkdown('- ! not a task'), /dsh-kanban-task-flag/)
})
check('fenced code is escaped', () => assert.match(rendered, /<pre><code class="language-js">const x = 1 &lt; 2 &amp;&amp; 3 &gt; 2;<\/code><\/pre>/))
check('blockquote, table, hr', () => {
  assert.match(rendered, /<blockquote>/)
  assert.match(rendered, /<table>/)
  assert.match(rendered, /<hr>/)
})
check('raw HTML is escaped, not executed', () => {
  assert.match(rendered, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.ok(!rendered.includes('<script>'))
})
check('safe links only', () => {
  assert.match(rendered, /<a href="https:\/\/example.com"/)
  assert.match(rendered, /rel="noreferrer noopener"/)
  assert.ok(!rendered.includes('javascript:'))
  assert.match(rendered, /<a href="https:\/\/example.com\/x.png"/) // image degrades to a link
})
check('empty input renders empty output', () => assert.equal(internals.renderMarkdown(''), ''))
check('single newlines become hard breaks', () =>
  assert.match(internals.renderMarkdown('line one\nline two'), /<p>line one<br>line two<\/p>/))
check('inline code with mixed markup', () =>
  assert.match(internals.renderInline('`a<b>` and **c**'), /<code>a&lt;b&gt;<\/code> and <strong>c<\/strong>/))
check('backslash escapes are literal', () =>
  assert.equal(internals.renderInline('\\*not em\\*'), '*not em*'))
check('intra-word underscores stay plain', () =>
  assert.match(internals.renderInline('snake_case_name'), /^snake_case_name$/))
check('autolink trailing punctuation is trimmed', () => {
  const html = internals.renderInline('see https://example.com/a, ok')
  assert.match(html, /href="https:\/\/example.com\/a"/)
  assert.match(html, /<\/a>, ok$/)
})
check('nested emphasis inside links and strongs', () =>
  assert.match(
    internals.renderInline('[**bold** link](https://example.com)'),
    /<a href="https:\/\/example.com"[^>]*><strong>bold<\/strong> link<\/a>/,
  ))

// Robustness: pathological input must neither throw nor take quadratic time.
check('deep blockquote nesting is capped, not fatal', () => {
  const probe = `${'>'.repeat(2500)} deep`
  const html = internals.renderMarkdown(probe)
  assert.ok(html.length > 0)
  assert.ok(html.includes('deep'))
})
check('100k brackets render quickly', () => {
  const probe = '['.repeat(100_000)
  const started = performance.now()
  const html = internals.renderMarkdown(probe)
  const elapsed = performance.now() - started
  assert.ok(html.length >= probe.length)
  assert.ok(elapsed < 1500, `took ${Math.round(elapsed)}ms`)
})
check('200k inline backtick runs render quickly', () => {
  const started = performance.now()
  internals.renderMarkdown('x`'.repeat(100_000))
  const elapsed = performance.now() - started
  assert.ok(elapsed < 1500, `took ${Math.round(elapsed)}ms`)
})
check('160k link-lookalike characters render quickly', () => {
  const started = performance.now()
  internals.renderMarkdown('[a](b'.repeat(40_000))
  const elapsed = performance.now() - started
  assert.ok(elapsed < 1500, `took ${Math.round(elapsed)}ms`)
})

// Block parsing underpins folding sections and task toggling.
check('splitBlocks separates block kinds', () => {
  const blocks = internals.splitBlocks(
    '# H\n\npara\nline2\n\n- a\n- b\n\n```js\ncode\n```\n\n> q\n\n| a | b |\n| --- | --- |\n| 1 | 2 |',
  )
  assert.equal(blocks.map((block) => block.type).join(','), 'heading,paragraph,list,code,quote,table')
})
check('splitBlocks keeps raw block sources', () => {
  const blocks = internals.splitBlocks('## Title\n\n- [x] done')
  assert.equal(blocks[0].source, '## Title')
  assert.equal(blocks[1].source, '- [x] done')
})
check('splitBlocks and renderMarkdown agree', () => {
  const source = '> quote\n\n1. one\n2. two\n\ncode `x` and **b**'
  const direct = internals.renderMarkdown(source)
  const viaBlocks = internals.splitBlocks(source).map((block) => internals.renderMarkdown(block.source)).join('\n')
  assert.equal(direct, viaBlocks)
})
check('fenced code survives block editing', () => {
  const blocks = internals.splitBlocks('```js\nconst a = 1;\n```')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'code')
  assert.match(internals.renderMarkdown(blocks[0].source), /language-js/)
})

// Task toggling and folding sections.
check('toggleTask flips only the addressed task line', () => {
  const source = '- [ ] first\n- [x] second\n1. [ ] third'
  const toggled = internals.toggleTask(source, 2)
  assert.match(toggled, /- \[ \] first/)
  assert.match(toggled, /- \[x\] second/)
  assert.match(toggled, /1\. \[x\] third/)
  const again = internals.toggleTask(toggled, 2)
  assert.match(again, /1\. \[ \] third/)
})
check('toggleTask leaves task text inside fenced code alone', () => {
  const source = '```\n- [ ] not a task\n```\n\n- [ ] real task'
  const toggled = internals.toggleTask(source, 0)
  assert.match(toggled, /- \[ \] not a task/)
  assert.match(toggled, /- \[x\] real task/)
})
check('toggleTask tolerates an out-of-range index', () => {
  const source = '- [ ] only'
  assert.equal(internals.toggleTask(source, 5), source)
})
check('buildSections groups blocks under h1–h3 foldable headings', () => {
  const sections = internals.buildSections('# One\n\npara\n\n### Three\n\ntext\n\n#### Four\n\nx')
  assert.equal(sections.length, 4) // leading empty section + h1 + h3 + h4
  assert.equal(sections[0].heading, null)
  assert.equal(sections[1].heading.level, 1)
  assert.equal(sections[1].heading.foldable, true)
  assert.match(sections[1].html, /<p>para<\/p>/)
  assert.equal(sections[2].heading.level, 3)
  assert.equal(sections[2].heading.foldable, true)
  assert.equal(sections[3].heading.level, 4)
  assert.equal(sections[3].heading.foldable, false)
})

// Layout solver: choose a group's column count from its measured height.
check('fitColumns grows columns to fit the height', () => {
  assert.equal(internals.fitColumns(1, 1200, 800, 2), 2)
})
check('fitColumns only shrinks when the wider layout is comfortable', () => {
  assert.equal(internals.fitColumns(2, 700, 800, 2), 2) // one column would overflow
  assert.equal(internals.fitColumns(2, 400, 800, 2), 2) // exactly at the limit: keep hysteresis
  assert.equal(internals.fitColumns(2, 300, 800, 2), 1) // clearly fits one column
})
check('fitColumns respects the group column cap', () => {
  assert.equal(internals.fitColumns(2, 5000, 300, 2), 2)
  assert.equal(internals.fitColumns(1, 10, 800, 1), 1)
})
check('allocateColumns shares a limited column budget proportionally', () => {
  assert.equal(JSON.stringify(internals.allocateColumns({ work: 4, learn: 2, others: 1 }, 4)), JSON.stringify({ work: 2, learn: 1, others: 1 }))
  assert.equal(JSON.stringify(internals.allocateColumns({ work: 4, learn: 1, others: 1 }, 4)), JSON.stringify({ work: 2, learn: 1, others: 1 }))
  assert.equal(JSON.stringify(internals.allocateColumns({ work: 2, learn: 1 }, 6)), JSON.stringify({ work: 2, learn: 1 }))
})
check('allocateColumns never drops a group below one column', () => {
  assert.equal(JSON.stringify(internals.allocateColumns({ a: 1, b: 1 }, 1)), JSON.stringify({ a: 1, b: 1 }))
})
check('group tracks cap the tile width on wide windows', () => {
  // A single column: at least 320px wide, but never wider than the cap.
  assert.equal(internals.groupTrack(1), 'minmax(320px, 480px)')
  // Columns scale together: the cap is per column, not per group.
  assert.equal(internals.groupTrack(3), 'minmax(960px, 1440px)')
})
check('groups carry no designed column counts', () => {
  assert.equal('maxColumns' in internals.DEFAULT_GROUPS[0], false)
})

// ---------------------------------------------------------------------------
// 3.5 PR marker comments: parsing, hiding, task-index alignment
// ---------------------------------------------------------------------------
console.log('\npr markers')
const { parsePrRefs, stripComments, scanComments } = internals

check('a single inline marker links one PR', () => {
  assert.equal(parsePrRefs('notes\n<!-- pr: sgl-project/sglang#51016 -->').join('|'), 'sgl-project/sglang#51016')
})
check('a YAML-style list marker links several PRs in order', () => {
  const notes = ['<!-- pr:', '- sgl-project/sglang#51016', '- sgl-project/sgl-kernel-npu#1054', '-->'].join('\n')
  assert.equal(parsePrRefs(notes).join('|'), 'sgl-project/sglang#51016|sgl-project/sgl-kernel-npu#1054')
})
check('github.com PR URLs are accepted, including /files and /changes suffixes', () => {
  const notes =
    '<!-- pr:\n- https://github.com/sgl-project/sglang/pull/51016\n- https://github.com/sgl-project/sgl-kernel-npu/pull/1054/changes\n-->'
  assert.equal(parsePrRefs(notes).join('|'), 'sgl-project/sglang#51016|sgl-project/sgl-kernel-npu#1054')
})
check('prs: spelling, comma separation and duplicates normalize', () => {
  const notes = '<!-- PRS: a/b#1, a/b#01 https://github.com/a/b/pull/2 -->'
  assert.equal(parsePrRefs(notes).join('|'), 'a/b#1|a/b#2')
})
check('PR quick-add normalizes canonical refs and GitHub URLs', () => {
  assert.equal(internals.normalizePrRef(' owner/repo#00123 '), 'owner/repo#123')
  assert.equal(internals.normalizePrRef('https://github.com/Owner/Repo/pull/456'), 'Owner/Repo#456')
  assert.equal(internals.normalizePrRef('https://github.com/owner/repo/issues/123'), null)
  assert.equal(internals.normalizePrRef('owner/repo#123 trailing'), null)
})
check('PR quick-add appends one hidden marker and ignores duplicates', () => {
  assert.equal(internals.appendPrRef('', 'owner/repo#123'), '<!-- pr: owner/repo#123 -->')
  assert.equal(internals.appendPrRef('- [ ] task', 'owner/repo#123'), '- [ ] task\n<!-- pr: owner/repo#123 -->')
  const existing = '- [ ] task\n<!-- pr: Owner/Repo#123 -->'
  assert.equal(internals.appendPrRef(existing, 'owner/repo#123'), existing)
})
check('only pr comments link; other comments and code fences do not', () => {
  assert.equal(parsePrRefs('<!-- todo: a/b#1 -->').length, 0)
  assert.equal(parsePrRefs('plain a/b#1 text').length, 0)
  assert.equal(parsePrRefs('```\n<!-- pr: a/b#1 -->\n```').length, 0)
  assert.equal(parsePrRefs('<!-- pr: a/b#1 -->\n<!-- note: x -->').join('|'), 'a/b#1')
})
check('one project links at most eight PRs', () => {
  const refs = Array.from({ length: 12 }, (_, index) => `- a/b#${index + 1}`).join('\n')
  assert.equal(parsePrRefs(`<!-- pr:\n${refs}\n-->`).length, internals.MAX_PRS_PER_PROJECT)
})
check('comments are hidden from rendered markdown but kept in the source', () => {
  const notes = 'before\n<!-- pr: a/b#1 -->\nafter'
  const html = internals.renderMarkdown(notes)
  assert.doesNotMatch(html, /pr:|<!--/)
  assert.match(html, /before/)
  assert.match(html, /after/)
  assert.equal(stripComments(notes), 'before\n\nafter')
  // An unterminated comment stays visible rather than eating the rest.
  assert.match(internals.renderMarkdown('text\n<!-- pr: a/b#1'), /&lt;!--/)
})
check('comment spans skip fenced code and span multiple lines', () => {
  const spans = scanComments('```\n<!-- x -->\n```\n<!-- a\nb -->')
  assert.equal(spans.length, 1)
  assert.equal(spans[0].content, ' a\nb ')
})
check('task indexes stay aligned when comments contain task-looking lines', () => {
  const notes = '<!-- pr:\n- [ ] not a real task\n- a/b#1\n-->\n- [ ] real one\n- [x] real two'
  const html = internals.renderMarkdown(notes)
  assert.match(html, /data-task-index="0"/)
  assert.match(html, /data-task-index="1"/)
  assert.doesNotMatch(html, /data-task-index="2"/)
  // Toggling index 0 flips the first real task, not the comment line.
  const toggled = internals.toggleTask(notes, 0)
  assert.match(toggled, /- \[x\] real one/)
  assert.match(toggled, /- \[ \] not a real task/)
  assert.equal(internals.toggleTask(notes, 1).includes('- [ ] real two'), true)
})

// ---------------------------------------------------------------------------
// 4. Editor shortcuts
// ---------------------------------------------------------------------------
console.log('\neditor shortcuts')
const { newlineContinuation, indentLines, moveLines, wrapInline, linkInline, backspaceListMarker } = internals

check('Enter continues bullets, numbers, task lists, quotes and nesting', () => {
  const bullet = newlineContinuation('- one', 5, 5)
  assert.equal(bullet.value, '- one\n- ')
  assert.equal(bullet.start, 8)
  assert.equal(newlineContinuation('1. one', 6, 6).value, '1. one\n2. ')
  assert.equal(newlineContinuation('2) one', 6, 6).value, '2) one\n3) ')
  assert.equal(newlineContinuation('- [x] done', 10, 10).value, '- [x] done\n- [ ] ')
  assert.equal(newlineContinuation('- [] item', 10, 10).value, '- [] item\n- [ ] ')
  assert.equal(newlineContinuation('> hi', 4, 4).value, '> hi\n> ')
  assert.equal(newlineContinuation('  - a', 5, 5).value, '  - a\n  - ')
})
check('Enter ends a list on an empty item and leaves plain lines alone', () => {
  assert.equal(newlineContinuation('- ', 2, 2).value, '')
  assert.equal(newlineContinuation('- [ ] ', 6, 6).value, '')
  assert.equal(newlineContinuation('- [] ', 5, 5).value, '')
  assert.equal(newlineContinuation('> ', 2, 2).value, '')
  assert.equal(newlineContinuation('hello', 5, 5), null)
  assert.equal(newlineContinuation('', 0, 0), null)
})
check('Enter in an ordered list renumbers the items below it', () => {
  const mid = newlineContinuation('1. 1111\n2. 2222', 7, 7)
  assert.equal(mid.value, '1. 1111\n2. \n3. 2222')
  assert.equal(mid.start, 11)
  assert.equal(mid.end, 11)
  const run = newlineContinuation('1. a\n2. b\n3. c', 4, 4)
  assert.equal(run.value, '1. a\n2. \n3. b\n4. c')
  // the delimiter style is kept and deeper-nested items are not renumbered
  const nested = newlineContinuation('1. a\n  1. x\n2) b', 4, 4)
  assert.equal(nested.value, '1. a\n2. \n  1. x\n3) b')
  // ordered task lists keep their checkboxes
  assert.equal(newlineContinuation('1. [ ] a\n2. [x] b', 8, 8).value, '1. [ ] a\n2. [ ] \n3. [x] b')
  // a blank line ends the run, so a separate list below keeps its numbers
  assert.equal(newlineContinuation('1. a\n2. b\n\n1. other', 4, 4).value, '1. a\n2. \n3. b\n\n1. other')
})
check('Enter on an empty ordered item closes its number gap', () => {
  assert.equal(newlineContinuation('1. a\n2. \n3. c', 8, 8).value, '1. a\n\n2. c')
  assert.equal(newlineContinuation('1. a\n2. ', 8, 8).value, '1. a\n')
})
check('Tab indents the selected lines and Shift+Tab unindents them', () => {
  const indent = indentLines('a\nb', 0, 3, false)
  assert.equal(indent.value, '  a\n  b')
  assert.equal(indent.start, 2)
  assert.equal(indent.end, 7)
  const outdent = indentLines('  a\n  b', 0, 7, true)
  assert.equal(outdent.value, 'a\nb')
  assert.equal(outdent.start, 0)
  assert.equal(outdent.end, 3)
  assert.equal(indentLines('abc', 1, 1, false).value, '  abc')
  assert.equal(indentLines('a', 0, 0, true), null)
})
check('inline marks toggle around the selection', () => {
  assert.equal(wrapInline('hi', 0, 2, '**').value, '**hi**')
  assert.equal(wrapInline('**hi**', 2, 4, '**').value, 'hi')
  assert.equal(wrapInline('**hi**', 2, 4, '**').start, 0)
  assert.equal(wrapInline('hi', 0, 2, '*').value, '*hi*')
  assert.equal(wrapInline('', 0, 0, '`').value, '``')
  assert.equal(wrapInline('', 0, 0, '`').start, 1)
})
check('Ctrl+K wraps a link and selects the placeholder url', () => {
  const edit = linkInline('docs', 0, 4)
  assert.equal(edit.value, '[docs](url)')
  assert.equal(edit.start, 7)
  assert.equal(edit.end, 10)
  assert.equal(linkInline('', 0, 0).value, '[](url)')
})
check('Backspace removes an empty list marker', () => {
  assert.equal(backspaceListMarker('- ', 2, 2).value, '')
  assert.equal(backspaceListMarker('- [ ] ', 6, 6).value, '')
  assert.equal(backspaceListMarker('- [] ', 5, 5).value, '')
  assert.equal(backspaceListMarker('- item', 6, 6), null)
  assert.equal(backspaceListMarker('- ', 1, 2), null)
})
check('Shift+Tab clears a list marker that is already at the left margin', () => {
  assert.equal(indentLines('* [ ] ', 0, 0, true).value, '')
  assert.equal(indentLines('* [ ] ', 0, 0, true).start, 0)
  assert.equal(indentLines('- [] ', 0, 0, true).value, '')
  assert.equal(indentLines('- ', 0, 0, true).value, '')
  assert.equal(indentLines('1. ', 0, 0, true).value, '')
  assert.equal(indentLines('  * [ ] ', 0, 0, true).value, '* [ ] ')
  assert.equal(indentLines('* item', 0, 0, true), null)
})
check('Alt+Down moves a task under its sub-tasks, Alt+Up brings it back', () => {
  const list = '- [ ] one\n  - [ ] one-a\n  - [ ] one-b\n- [ ] two'
  const caret = list.indexOf('one')
  const down = moveLines(list, caret, caret, 1)
  assert.equal(down.value, '- [ ] two\n- [ ] one\n  - [ ] one-a\n  - [ ] one-b')
  // the caret stays in the moved line, at the same column
  assert.equal(down.value.slice(0, down.start).split('\n').length, 2)
  assert.equal(down.value.slice(down.value.lastIndexOf('\n', down.start - 1) + 1, down.start), '- [ ] ')
  const up = moveLines(down.value, down.start, down.start, -1)
  assert.equal(up.value, list)
  assert.equal(up.start, caret)
})
check('Alt+Up/Down reorders nested siblings inside their parent', () => {
  const nested = '- [ ] p\n  - [ ] a\n  - [ ] b'
  const b = nested.lastIndexOf('b')
  const up = moveLines(nested, b, b, -1)
  assert.equal(up.value, '- [ ] p\n  - [ ] b\n  - [ ] a')
  assert.equal(up.value.slice(up.value.lastIndexOf('\n', up.start - 1) + 1, up.start), '  - [ ] ')
  const down = moveLines(up.value, up.start, up.start, 1)
  assert.equal(down.value, nested)
  assert.equal(down.start, b)
})
check('Alt+Up/Down stops at the list boundaries instead of re-parenting', () => {
  const nested = '- [ ] p\n  - [ ] a\n  - [ ] b'
  const a = nested.indexOf('  - [ ] a') + 8
  const b = nested.lastIndexOf('b')
  // the first child has no previous sibling, the last one has no next sibling
  assert.equal(moveLines(nested, a, a, -1), null)
  assert.equal(moveLines(nested, b, b, 1), null)
  // an item never jumps out of its parent into a shallower list
  const parentFirst = '- [ ] p\n  - [ ] a\n- [ ] q'
  const child = parentFirst.indexOf('  - [ ] a') + 8
  assert.equal(moveLines(parentFirst, child, child, 1), null)
})
check('Alt+Up/Down keeps blank separators and previous sub-trees intact', () => {
  const loose = '- [ ] a\n\n- [ ] b'
  assert.equal(moveLines(loose, loose.lastIndexOf('b'), loose.lastIndexOf('b'), -1).value, '- [ ] b\n\n- [ ] a')
  const withChild = '- [ ] a\n  - [ ] a1\n- [ ] b'
  const edit = moveLines(withChild, withChild.lastIndexOf('b'), withChild.lastIndexOf('b'), -1)
  assert.equal(edit.value, '- [ ] b\n- [ ] a\n  - [ ] a1')
})
check('Alt+Down moves a multi-line selection as one block', () => {
  const list = '- [ ] a\n- [ ] b\n- [ ] c'
  const end = list.indexOf('- [ ] b')
  const edit = moveLines(list, 0, end, 1)
  assert.equal(edit.value, '- [ ] b\n- [ ] a\n- [ ] c')
  assert.equal(edit.value.slice(edit.start, edit.end), '- [ ] a\n')
})
check('Alt+Up/Down never moves a task into a PR comment or a code block', () => {
  const notes = '- [ ] a\n<!-- pr:\n- https://github.com/o/r/pull/1\n-->\n- [ ] b'
  // moving b up past "-->" would fold b into the comment and hide it
  assert.equal(moveLines(notes, notes.lastIndexOf('b'), notes.lastIndexOf('b'), -1), null)
  // moving a down past "<!-- pr:" would break the comment open
  assert.equal(moveLines(notes, 0, 0, 1), null)
  const fenced = '- [ ] a\n```\ncode\n```\n- [ ] b'
  assert.equal(moveLines(fenced, fenced.lastIndexOf('b'), fenced.lastIndexOf('b'), -1), null)
})

// ---------------------------------------------------------------------------
// 4.5 Inline task rows: the source side of the card's editor
// ---------------------------------------------------------------------------
console.log('\ninline task rows')
const { taskRows, setTaskText, insertTaskAfter, appendTask, indentTask, moveTask, moveTaskTo, canDropTask, removeTask } = internals
const ROWS = [
  '- [ ] alpha',
  '  - [ ] alpha child',
  '- [x] beta',
  '- plain bullet',
  '  - [ ] gamma child',
  '<!-- pr: a/b#1 -->',
  '- [ ] delta',
].join('\n')
check('task rows are numbered in render order, skipping lists inside markers and fences', () => {
  const rows = taskRows(ROWS)
  // Rows come from the VM realm, so compare their serialized shape.
  assert.equal(
    JSON.stringify(rows.map((row) => [row.line, row.indent, row.marker, row.checked, row.text])),
    JSON.stringify([
      [0, '', '-', false, 'alpha'],
      [1, '  ', '-', false, 'alpha child'],
      [2, '', '-', true, 'beta'],
      [4, '  ', '-', false, 'gamma child'],
      [6, '', '-', false, 'delta'],
    ]),
  )
  const quoted = taskRows('> - [ ] quoted\n- [ ] real')
  assert.equal(quoted.map((row) => row.text).join('|'), 'real')
  const fenced = taskRows('```\n- [ ] code\n```\n- [ ] real')
  assert.equal(fenced.map((row) => row.text).join('|'), 'real')
  const hidden = taskRows('<!--\n- [ ] hidden\n-->\n- [ ] real')
  assert.equal(hidden.map((row) => row.text).join('|'), 'real')
})
check('task row indexes agree with the renderer and toggleTask', () => {
  const source = '- parent\n  - [ ] child one\n  - [x] child two\n- [ ] top two'
  assert.equal(taskRows(source).map((row) => row.text).join('|'), 'child one|child two|top two')
  const rendered = [...internals.renderMarkdown(source).matchAll(/data-task-index="(\d+)"/g)].map((match) => match[1])
  assert.equal(rendered.join(','), '0,1,2')
  for (let index = 0; index < taskRows(source).length; index += 1) {
    const toggled = internals.toggleTask(source, index)
    assert.match(toggled, new RegExp(`- \\[[ x]\\] ${taskRows(source)[index].text}`))
  }
})
check('editing a row keeps its marker, indentation and checkbox', () => {
  assert.equal(setTaskText(ROWS, 0, 'alpha edited').value.split('\n')[0], '- [ ] alpha edited')
  assert.equal(setTaskText(ROWS, 1, 'child edited').value.split('\n')[1], '  - [ ] child edited')
  assert.equal(setTaskText(ROWS, 2, 'beta edited').value.split('\n')[2], '- [x] beta edited')
  assert.equal(setTaskText(ROWS, 0, '  padded  ').value.split('\n')[0], '- [ ] padded')
  // Bare `[]` rows keep their spelling and gain a space only when text follows.
  const bare = '- [] open'
  assert.equal(setTaskText(bare, 0, 'typed').value, '- [] typed')
  assert.equal(setTaskText(bare, 0, '').value, '- []')
  assert.equal(setTaskText(ROWS, 9, 'nope').value, ROWS)
})
check('Enter inserts a sibling after the row and its sub-tasks', () => {
  const inserted = insertTaskAfter(ROWS, 0, '')
  assert.equal(inserted.value.split('\n').slice(0, 3).join('|'), '- [ ] alpha|  - [ ] alpha child|- [ ]')
  assert.equal(inserted.index, 2)
  // A checked row still gets an open row after it, at its own level.
  const afterBeta = insertTaskAfter(ROWS, 2, 'new')
  assert.equal(afterBeta.value.split('\n')[3], '- [ ] new')
  assert.equal(afterBeta.index, 3)
  // Ordered lists continue their numbering.
  assert.equal(insertTaskAfter('1. [ ] one\n2. [ ] two', 0, '').value.split('\n')[1], '2. [ ]')
})
check('the add row continues a trailing list and starts a new one elsewhere', () => {
  assert.equal(appendTask('- [ ] only').value, '- [ ] only\n- [ ]')
  assert.equal(appendTask('- [ ] only').index, 1)
  assert.equal(appendTask('').value, '- [ ]')
  assert.equal(appendTask('').index, 0)
  assert.equal(appendTask('# Title\n\nsome prose').value, '# Title\n\nsome prose\n\n- [ ]')
  assert.equal(appendTask('<!-- pr: a/b#1 -->\nmore').value.endsWith('\n\n- [ ]'), true)
  assert.equal(appendTask('- [ ] a\n\n\n').value, '- [ ] a\n- [ ]')
})
check('Tab nests a row under its previous sibling and Shift+Tab lifts it back', () => {
  const indented = indentTask(ROWS, 2)
  assert.equal(indented.value.split('\n')[2], '  - [x] beta')
  assert.equal(indented.index, 2)
  const outdented = indentTask(indented.value, 2, true)
  assert.equal(outdented.value, ROWS)
  // The first row of a list has no sibling to nest under.
  assert.equal(indentTask(ROWS, 0).value, ROWS)
  assert.equal(indentTask(ROWS, 0, true).value, ROWS)
  // A row's sub-tasks move with it.
  const parent = '- [ ] a\n  - [ ] a1\n- [ ] b'
  assert.equal(indentTask(parent, 2).value, '- [ ] a\n  - [ ] a1\n  - [ ] b')
  assert.equal(indentTask(indentTask(parent, 2).value, 2, true).value, parent)
})
check('Alt+Up/Down moves the row with its sub-tasks and reports the new index', () => {
  const movedUp = moveTask(ROWS, 2, -1)
  assert.equal(movedUp.value.split('\n').slice(0, 3).join('|'), '- [x] beta|- [ ] alpha|  - [ ] alpha child')
  assert.equal(movedUp.index, 0)
  const movedDown = moveTask(ROWS, 2, 1)
  assert.equal(movedDown.value.split('\n')[4], '- [x] beta')
  assert.equal(movedDown.index, 3)
  // The first row cannot move up, and a marker comment blocks the swap.
  assert.equal(moveTask(ROWS, 0, -1).value, ROWS)
  assert.equal(moveTask(ROWS, 4, -1).value, ROWS)
})
check('dropping a row before or after a target adopts its indentation', () => {
  const afterAlpha = moveTaskTo(ROWS, 3, 0, 'after')
  assert.equal(afterAlpha.value.split('\n').slice(0, 4).join('|'), '- [ ] alpha|  - [ ] alpha child|- [ ] gamma child|- [x] beta')
  assert.equal(afterAlpha.index, 2)
  const beforeGamma = moveTaskTo(ROWS, 2, 3, 'before')
  assert.equal(beforeGamma.value.split('\n')[3], '  - [x] beta')
  // Dropping a row inside its own sub-tasks changes nothing.
  assert.equal(moveTaskTo(ROWS, 0, 1, 'after').value, ROWS)
  assert.equal(moveTaskTo(ROWS, 3, 3, 'after').value, ROWS)
})
check('dropping a row on the middle of another nests it as a child', () => {
  const nested = moveTaskTo(ROWS, 3, 0, 'inside')
  assert.equal(nested.value, '- [ ] alpha\n  - [ ] alpha child\n  - [ ] gamma child\n- [x] beta\n- plain bullet\n<!-- pr: a/b#1 -->\n- [ ] delta')
  assert.equal(nested.index, 2)
  // The child lands at the end of the target's sub-tasks, one level deeper.
  const intoBeta = moveTaskTo(ROWS, 4, 2, 'inside')
  assert.equal(intoBeta.value.split('\n')[3], '  - [ ] delta')
  assert.equal(intoBeta.index, 3)
  // Nesting under a shallower row still ends up inside it.
  const lifted = moveTaskTo('- [ ] a\n  - [ ] a1\n- [ ] b', 2, 0, 'inside')
  assert.equal(lifted.value, '- [ ] a\n  - [ ] a1\n  - [ ] b')
  // Dropping into a nested row nests one level deeper than that row.
  const deeper = moveTaskTo('- [ ] a\n  - [ ] a1\n- [ ] b', 2, 1, 'inside')
  assert.equal(deeper.value, '- [ ] a\n  - [ ] a1\n    - [ ] b')
  assert.equal(deeper.index, 2)
})
check('a drop on a row or its own sub-tasks is refused', () => {
  assert.equal(canDropTask(ROWS, 0, 0), false)
  assert.equal(canDropTask(ROWS, 0, 1), false)
  assert.equal(canDropTask(ROWS, 1, 0), true)
  assert.equal(canDropTask(ROWS, 3, 0), true)
  assert.equal(canDropTask(ROWS, 9, 0), false)
  assert.equal(canDropTask(ROWS, 0, 9), false)
})
check('removing an emptied row keeps its sub-tasks by lifting them a level', () => {
  const removed = removeTask(ROWS, 0)
  assert.equal(removed.value.split('\n')[0], '- [ ] alpha child')
  assert.equal(removed.index, 0)
  const empty = '- [ ] a\n- [ ]\n- [ ] b'
  assert.equal(removeTask(empty, 1).value, '- [ ] a\n- [ ] b')
  assert.equal(removeTask(empty, 1).index, 1)
})

// ---------------------------------------------------------------------------
// 5. Notes tidy tool
// ---------------------------------------------------------------------------
console.log('\nnotes tidy')
check('compactListGaps tightens lists separated by blank lines', () => {
  assert.equal(compactListGaps('* [x] one\n\n* [ ] two\n\n    * [ ] nested'), '* [x] one\n* [ ] two\n    * [ ] nested')
})
check('compactListGaps keeps paragraphs, quotes and fences apart', () => {
  const text = 'Intro paragraph\n\n- one\n- two\n\n> quote\n\n```\n\n- code\n\n```'
  assert.equal(compactListGaps(text), text)
})
check('compactListGaps leaves already tight lists alone', () => {
  const text = '- one\n- two\n  - three'
  assert.equal(compactListGaps(text), text)
})

// ---------------------------------------------------------------------------
// 6. Components render
// ---------------------------------------------------------------------------
console.log('\ncomponents')
const t = (key) => key
const project = {
  id: 'p1',
  title: 'Demo project',
  notes: '## Notes\n\n- shipped **markdown**',
  status: 'active',
  group: 'work',
  createdAt: '2026-11-04T00:00:00.000Z',
  updatedAt: '2026-11-04T01:00:00.000Z',
}
const cardHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.ProjectCard, {
    project,
    t,
    onEdit: () => {},
    onToggleTask: () => {},
    onDelete: () => {},
    onCycleStatus: () => {},
  }),
)
check('card renders title, single status control in the footer, markdown and tooltip meta', () => {
  assert.match(cardHtml, /dsh-kanban-card/)
  assert.match(cardHtml, /Demo project/)
  assert.match(cardHtml, /<h2 class="dsh-kanban-card-title">Demo project<\/h2>/)
  assert.doesNotMatch(cardHtml, /dsh-kanban-card-dot-btn/)
  assert.match(cardHtml, /<h2 class="dsh-kanban-sec-title">Notes<\/h2>/)
  assert.match(cardHtml, /<strong>markdown<\/strong>/)
  assert.match(cardHtml, /is-active/)
  assert.match(cardHtml, /class="dsh-kanban-card-foot"[^>]*title="updated [^"]*"[^>]*><button[^>]*dsh-kanban-status/)
  assert.doesNotMatch(cardHtml, /dsh-kanban-meta/)
  assert.doesNotMatch(cardHtml, /dsh-kanban-card-headline/)
  assert.doesNotMatch(cardHtml, /markdownHint/)
})
check('card leads with project identity before linked PR status', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectCard, {
      project,
      t,
      onEdit: () => {},
      onToggleTask: () => {},
      onDelete: () => {},
      onCycleStatus: () => {},
      prs: { refs: ['owner/repo#1'], entries: {}, state: 'ready' },
    }),
  )
  assert.ok(html.indexOf('dsh-kanban-card-title') < html.indexOf('dsh-kanban-prs'))
})
const editorHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.ProjectEditor, {
    initial: { title: 'Draft', notes: '# Notes\n\n- [ ] item', status: 'idea', group: 'work' },
    groups: internals.DEFAULT_GROUPS,
    t,
    onSave: () => {},
    onCancel: () => {},
  }),
)
check('editor opens directly on raw Markdown source', () => {
  assert.match(editorHtml, /dsh-kanban-card-head dsh-kanban-editor-head/)
  assert.match(editorHtml, /dsh-kanban-title-input dsh-kanban-card-title/)
  assert.match(editorHtml, /dsh-kanban-card-actions dsh-kanban-editor-actions/)
  assert.match(editorHtml, /dsh-kanban-textarea/)
  assert.doesNotMatch(editorHtml, /dsh-kanban-md|input type="checkbox"|role="tablist"|dsh-kanban-preview/)
  const body = editorHtml.indexOf('dsh-kanban-editor-body')
  const foot = editorHtml.indexOf('dsh-kanban-card-foot dsh-kanban-editor-foot')
  assert.ok(body >= 0 && body < foot)
  const footer = editorHtml.slice(foot)
  assert.match(footer, /dsh-kanban-status-btn[^"]*dsh-kanban-status is-idea/)
  assert.match(footer, /dsh-kanban-group-chip[^>]*>Work</)
  assert.doesNotMatch(footer, /dsh-kanban-editor-hint/)
})
check('editor keeps save and cancel without a source toggle or duplicate status dot', () => {
  const headEnd = editorHtml.indexOf('dsh-kanban-editor-body')
  const head = editorHtml.slice(0, headEnd)
  assert.doesNotMatch(head, /dsh-kanban-card-dot-btn/)
  assert.doesNotMatch(head, /title="(?:write|preview)"/)
  assert.match(head, /title="saveShortcut" aria-label="save"/)
  assert.match(head, /title="cancel"/)
  assert.match(editorHtml, /title="cycleStatus"/)
  assert.match(editorHtml, /title="cycleGroup"/)
  assert.doesNotMatch(editorHtml, /<select|dsh-kanban-block-input|role="toolbar"|dsh-kanban-edit-title/)
})
check('nextInCycle walks statuses and groups and wraps around', () => {
  const items = [{ id: 'idea' }, { id: 'active' }, { id: 'paused' }]
  assert.equal(internals.nextInCycle(items, 'idea').id, 'active')
  assert.equal(internals.nextInCycle(items, 'paused').id, 'idea')
  assert.equal(internals.nextInCycle(items, 'unknown').id, 'idea')
})
check('editor edits in place without a modal or an opening scroll jump', () => {
  assert.match(editorHtml, /class="dsh-kanban-editor"/)
  assert.match(editorHtml, /role="form"/)
  assert.doesNotMatch(editorHtml, /dsh-kanban-editor-backdrop|dsh-kanban-editor-dialog|aria-modal/)
  assert.doesNotMatch(source, /scrollIntoView/)
  assert.match(source, /titleRef\.current\.focus\(\{ preventScroll: true \}\)/)
  assert.doesNotMatch(source, /textareaRef\.current\.setSelectionRange\(textareaRef\.current\.value\.length/)
})
check('editor source text keeps the card metrics', () => {
  assert.match(source, /\.dsh-kanban-editor \.dsh-kanban-title-input,\s*\.dsh-kanban-card \.dsh-kanban-title-input \{[^}]*font-size: 14\.5px;[^}]*line-height: 20px;[^}]*\}/)
  assert.match(source, /\.dsh-kanban-editor-body \.dsh-kanban-textarea \{[^}]*padding: 8px 14px 10px;[^}]*font-size: 13px;[^}]*line-height: 1\.55;[^}]*\}/)
})
const mdViewHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.MarkdownView, {
    text: '# One\n\nbody\n\n## Two\n\n- [ ] task',
    projectKey: 'p1',
    onToggleTask: () => {},
  }),
)
check('markdown view folds h1–h3 with a triangle toggle and keeps checkboxes interactive', () => {
  assert.match(mdViewHtml, /dsh-kanban-section/)
  assert.match(mdViewHtml, /data-fold-index="0"/)
  assert.match(mdViewHtml, /dsh-kanban-fold-toggle/)
  assert.match(mdViewHtml, /<path d="M4.5 2.4 L13.2 8 L4.5 13.6 Z"><\/path>/)
  assert.match(mdViewHtml, /transform:rotate\(90deg\)/)
  assert.match(mdViewHtml, /<h1 class="dsh-kanban-sec-title">One<\/h1>/)
  assert.match(mdViewHtml, /<input type="checkbox" data-task-index="0"\s*\/?>/)
  assert.doesNotMatch(mdViewHtml, /disabled/)
  // Task rows are React rows now, so the text sits in its own span.
  assert.match(mdViewHtml, /<li class="dsh-kanban-task"><input[^>]*\/?><span>task<\/span><\/li>/)
})
const h4Html = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.MarkdownView, { text: '#### Four\n\nbody', projectKey: 'p2' }),
)
check('h4+ headings are not foldable', () => assert.doesNotMatch(h4Html, /data-fold-index/))

// The read view on a writable board: task rows edit in place.
const editableViewHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.MarkdownView, {
    text: '## Steps\n\n- [ ] alpha\n  - [ ] beta\n\nprose',
    projectKey: 'p3',
    onToggleTask: () => {},
    onChangeNotes: () => {},
    t: (key) => key,
  }),
)
check('a writable notes view makes its task rows draggable and editable', () => {
  assert.match(editableViewHtml, /<li class="dsh-kanban-task" draggable="true">/)
  assert.match(editableViewHtml, /<li class="dsh-kanban-task"[^>]*><input[^>]*\/?><span>alpha<\/span>/)
  assert.match(editableViewHtml, /<ul class="dsh-kanban-tasks"><li[^>]*><input[^>]*\/?><span>beta<\/span><button[^>]*class="dsh-kanban-task-flag-btn"[^>]*>[\s\S]*?<\/button><\/li><\/ul>/)
  // Nested rows are draggable too, and the row text stays a click target.
  assert.equal((editableViewHtml.match(/draggable="true"/g) ?? []).length, 2)
})
const flaggedViewHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.MarkdownView, {
    text: '- [ ] ! flagged row\n- [ ] plain row',
    projectKey: 'pflag',
    onToggleTask: () => {},
    onChangeNotes: () => {},
    t: (key) => key,
  }),
)
check('a flagged task renders a trailing filled flag button; unflagged rows render an outline button', () => {
  assert.match(flaggedViewHtml, /<li class="dsh-kanban-task is-flagged"[^>]*><input[^>]*\/?><span>flagged row<\/span><button[^>]*class="dsh-kanban-task-flag-btn is-flagged"[^>]*aria-pressed="true"[^>]*><svg[^>]*fill="currentColor"/)
  assert.doesNotMatch(flaggedViewHtml, /! flagged row/)
  assert.match(flaggedViewHtml, /<input[^>]*\/?><span>plain row<\/span><button[^>]*class="dsh-kanban-task-flag-btn"[^>]*aria-pressed="false"[^>]*><svg[^>]*fill="none"/)
  assert.equal((flaggedViewHtml.match(/dsh-kanban-task-flag-btn/g) ?? []).length, 2)
})
check('only a tile with nothing on it ends with the add-task control', () => {
  const blankViewHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.MarkdownView, { text: '', projectKey: 'p4', onToggleTask: () => {}, onChangeNotes: () => {}, t: (key) => key }),
  )
  assert.match(blankViewHtml, /class="dsh-kanban-md-add"><button[^>]*class="dsh-kanban-add-task"[^>]*>/)
  assert.match(blankViewHtml, /<span>addTask<\/span>/)
  assert.match(blankViewHtml, /title="addTaskHint"/)
  // Notes that render something keep their tile clean: new tasks come from typing.
  assert.doesNotMatch(editableViewHtml, /dsh-kanban-add-task/)
  // A read-only view has no add control and no draggable rows either.
  assert.doesNotMatch(mdViewHtml, /dsh-kanban-add-task|draggable="true"/)
})
check('task editor and drag affordances are styled like the rest of the board', () => {
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task > \.dsh-kanban-task-input \{[^}]*width: 100%;[^}]*text-indent: 0;[^}]*\}/)
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task > \.dsh-kanban-task-flag-btn \{[^}]*position: absolute;[^}]*right: 0;/)
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-flagged:not\(\.is-done\) > span \{[^}]*text-decoration: underline;[^}]*text-decoration-color: rgba\(217, 93, 43, 0\.65\);/)
  // The whole row carries the editing tint; the field stays transparent, and
  // its padding is offset by the margin so the glyphs do not move.
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-editing \{[^}]*border-radius: 6px;[^}]*background: var\(--dsw-alias-interactive-bg-hover[^}]*box-shadow: 0 0 0 2px/)
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task > \.dsh-kanban-task-input \{[^}]*margin: 0 0 0 -2px; padding: 0 2px;[^}]*border: 0;[^}]*background: transparent;/)
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task > \.dsh-kanban-task-input \{[^}]*outline: none; box-shadow: none;/)
  assert.doesNotMatch(source, /\.dsh-kanban-task-input[^{]*:focus[^{]*\{[^}]*box-shadow/)
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-drop-before \{\s*box-shadow: inset 0 2px 0 0/)
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-drop-after \{\s*box-shadow: inset 0 -2px 0 0/)
  // Nesting is marked with the same line as a reorder, only indented to the
  // child level; it never becomes a block that covers the row.
  assert.match(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-drop-inside \{\s*background-image: linear-gradient\(\s*var\(--dsw-alias-state-business-primary/)
  assert.match(
    source,
    /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-drop-inside \{[^}]*background-position: var\(--dsh-kanban-task-step, 15px\) 100%;[^}]*background-size: calc\(100% - var\(--dsh-kanban-task-step, 15px\)\) 2px;/,
  )
  assert.doesNotMatch(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-drop-inside \{[^}]*background: var\(--dsw-alias-interactive/)
  assert.doesNotMatch(source, /\.dsh-kanban-tasks > li\.dsh-kanban-task\.is-drop-inside \{[^}]*box-shadow/)
  assert.match(source, /\.dsh-kanban-add-task \{[^}]*cursor: pointer;/)
  assert.match(source, /\.dsh-kanban-add-task:hover,\s*\.dsh-kanban-add-task:focus-visible \{[^}]*background: var\(--dsw-alias-interactive-bg-hover/)
  // Every card and editor shares one flat single-hairline Monitor surface with
  // no colored left/top accent bars and no nested box borders or gradients.
  assert.doesNotMatch(source, /--tile-accent/)
  assert.doesNotMatch(source, /border-top: 2px solid/)
  assert.doesNotMatch(source, /\.dsh-kanban-card:has\([^)]*\) \{ border-left: 3px solid/)
  assert.doesNotMatch(source, /\.dsh-kanban-card:has\([^)]*\) \{ border-left-color:/)
  assert.match(source, /\.dsh-kanban-card,\n\.dsh-kanban-editor \{[^}]*border: 1px solid var\(--km-border\);/)
  assert.match(source, /\.dsh-kanban-card,\n\.dsh-kanban-editor \{[^}]*box-shadow: none;/)
  assert.match(source, /\.dsh-kanban-prs \{[^}]*border: none;\s*border-top: 1px solid var\(--km-border\);/)
  assert.doesNotMatch(source, /\.dsh-kanban-pr-skel \{[^}]*linear-gradient/)

  // The drag grip and its reserved gutter are gone: rows sit at their old indent
  // and dragging is done on the row itself.
  assert.doesNotMatch(source, /li\.dsh-kanban-task\[draggable="true"\]::after/)
  assert.doesNotMatch(source, /li\.dsh-kanban-task\[draggable="true"\]::before/)
})
const blankEditableCardHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.ProjectCard, {
    project: { ...project, notes: '' },
    t,
    onEdit: () => {},
    onToggleTask: () => {},
    onNotesChange: () => {},
    onDelete: () => {},
    onCycleStatus: () => {},
  }),
)
const filledEditableCardHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.ProjectCard, {
    project,
    t,
    onEdit: () => {},
    onToggleTask: () => {},
    onNotesChange: () => {},
    onDelete: () => {},
    onCycleStatus: () => {},
  }),
)
check('a writable tile with no notes offers the add-task row instead of a hint', () => {
  assert.doesNotMatch(blankEditableCardHtml, /noNotes/)
  assert.match(blankEditableCardHtml, /dsh-kanban-add-task/)
})
check('a writable tile with notes has no add-task row', () => {
  assert.match(filledEditableCardHtml, /dsh-kanban-md/)
  assert.doesNotMatch(filledEditableCardHtml, /dsh-kanban-add-task/)
  // Without a write-back handler a blank tile still explains itself.
  const readOnlyBlankHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectCard, {
      project: { ...project, notes: '' },
      t,
      onEdit: () => {},
      onToggleTask: () => {},
      onDelete: () => {},
      onCycleStatus: () => {},
    }),
  )
  assert.match(readOnlyBlankHtml, /noNotes/)
  assert.doesNotMatch(readOnlyBlankHtml, /dsh-kanban-add-task/)
})
check('the en and zh dictionaries carry the same keys', () => {
  const english = Object.keys(internals.DICTIONARIES.en).sort()
  const chinese = Object.keys(internals.DICTIONARIES.zh).sort()
  assert.equal(chinese.join(','), english.join(','))
  for (const key of ['addTask', 'addTaskHint', 'taskInputLabel', 'taskEditHint']) assert.ok(english.includes(key), key)
  const weeklyEn = Object.keys(internals.WEEKLY_DICTIONARIES.en).sort()
  const weeklyZh = Object.keys(internals.WEEKLY_DICTIONARIES.zh).sort()
  assert.equal(weeklyZh.join(','), weeklyEn.join(','))
})
check('card shows task progress, marks attached context, and keeps dark editor parity', () => {
  const progressHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectCard, {
      project: { ...project, notes: '- [x] done\n- [ ] open' },
      t,
      onEdit: () => {},
      onToggleTask: () => {},
      onDelete: () => {},
      onCycleStatus: () => {},
      contextAttached: true,
    }),
  )
  assert.match(progressHtml, /class="dsh-kanban-card is-in-context"/)
  assert.match(progressHtml, /class="dsh-kanban-task-progress"[^>]*>1\/2</)
  const noTaskHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectCard, {
      project: { ...project, notes: 'plain prose' },
      t,
      onEdit: () => {},
      onToggleTask: () => {},
      onDelete: () => {},
      onCycleStatus: () => {},
    }),
  )
  assert.doesNotMatch(noTaskHtml, /dsh-kanban-task-progress/)
  assert.match(source, /body\[data-ds-dark-theme\] \.dsh-kanban-root \{[^}]*--km-surface:/)
  assert.match(source, /body\[data-ds-dark-theme\] \.dsh-kanban-root \{[^}]*--km-border-strong:/)
})
check('groups popover shows counts, reorder buttons, and disables add at the cap', () => {
  const capped = Array.from({ length: 8 }, (_, index) => ({ id: 'g' + index, title: 'G' + index }))
  const popoverHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.GroupsPopover, {
      groups: capped,
      counts: { g0: 3 },
      t,
      onChange: () => {},
      onClose: () => {},
    }),
  )
  assert.match(popoverHtml, /class="dsh-kanban-popover-count">3</)
  assert.match(popoverHtml, /aria-label="moveUp"/)
  assert.match(popoverHtml, /aria-label="moveDown"/)
  assert.match(popoverHtml, /<button[^>]*disabled=""[^>]*>[\s\S]*?addGroup<\/button>/)
})
const groupHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.GroupSection, {
    group: internals.DEFAULT_GROUPS[0],
    projects: [project],
    mode: 'fit',
    columns: 2,
    overflow: false,
    t,
    measure: () => {},
    renderProject: (item) => React.createElement(internals.ProjectCard, { key: item.id, project: item, t, onEdit: () => {}, onToggleTask: () => {}, onDelete: () => {}, onCycleStatus: () => {} }),
    onNewProject: () => {},
  }),
)
check('group section renders its header, count and content columns', () => {
  assert.match(groupHtml, /data-group="work"/)
  assert.match(groupHtml, /dsh-kanban-group-title/)
  assert.match(groupHtml, /Demo project/)
  assert.match(groupHtml, /column-count:2/)
})
const stackGroupHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.GroupSection, {
    group: internals.DEFAULT_GROUPS[0],
    projects: [project],
    mode: 'stack',
    columns: 1,
    overflow: false,
    t,
    measure: () => {},
    renderProject: (item) => React.createElement(internals.ProjectCard, { key: item.id, project: item, t, onEdit: () => {}, onToggleTask: () => {}, onDelete: () => {}, onCycleStatus: () => {} }),
    onNewProject: () => {},
  }),
)
check('stacked group wraps tiles in a readable-width grid instead of full-width rows', () => {
  assert.match(stackGroupHtml, /dsh-kanban-group-content is-stack/)
  assert.match(stackGroupHtml, /repeat\(auto-fill, minmax\(min\(300px, 100%\), 1fr\)\)/)
  assert.doesNotMatch(stackGroupHtml, /column-count/)
})
const inlineEditorHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.GroupSection, {
    group: internals.DEFAULT_GROUPS[0],
    projects: [project],
    mode: 'stack',
    columns: 1,
    overflow: false,
    t,
    measure: () => {},
    renderProject: (item) => React.createElement(internals.ProjectCard, { key: item.id, project: item, t, onEdit: () => {}, onToggleTask: () => {}, onDelete: () => {}, onCycleStatus: () => {} }),
    onNewProject: () => {},
    newProjectEditor: React.createElement(internals.ProjectEditor, {
      initial: { title: '', notes: '', status: 'idea', group: 'work' },
      groups: internals.DEFAULT_GROUPS,
      t,
      onSave: () => {},
      onCancel: () => {},
    }),
  }),
)
check('a new project editor renders inside its group band, ahead of the tiles', () => {
  assert.match(inlineEditorHtml, /data-group-content="work"[^>]*><div class="dsh-kanban-editor"/)
  assert.doesNotMatch(inlineEditorHtml, /dsh-kanban-editor-backdrop/)
})
const popoverHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.GroupsPopover, { groups: internals.DEFAULT_GROUPS, t, onChange: () => {}, onClose: () => {} }),
)
check('groups popover edits titles without non-actionable sublabel text', () => {
  assert.match(popoverHtml, /role="dialog"/)
  assert.match(popoverHtml, /<input/)
  assert.doesNotMatch(popoverHtml, /groupColumnsAuto/)
  assert.match(popoverHtml, /addGroup/)
  assert.doesNotMatch(popoverHtml, /<select/)
})
check('task lists are the default inline shape, with the checkbox on the text line', () => {
  const html = internals.renderMarkdown('- 量化开发\n- 验证')
  assert.doesNotMatch(html, /dsh-kanban-tasks/)
  const tasks = internals.renderMarkdown('- [ ] 量化开发\n- [] 验证\n- [x] 已完成')
  assert.match(tasks, /<ul class="dsh-kanban-tasks">/)
  // The checkbox hangs in a column of its own — box plus gap — so wrapped text
  // lines up under the text instead of under the box.
  assert.match(source, /--dsh-kanban-task-column: 23px;/)
  assert.match(
    source,
    /\.dsh-kanban-md \.dsh-kanban-tasks > li\.dsh-kanban-task \{\s*position: relative;\s*padding: 1px 24px 1px var\(--dsh-kanban-task-column, 23px\);\s*text-indent: calc\(-1 \* var\(--dsh-kanban-task-column, 23px\)\);\s*margin: 2px 0;\s*border-radius: 5px;\s*\}/,
  )
  // A sub-list is a block under the task row, so it starts on its own line
  // instead of sharing the parent's line; its rows hang-indent their checkboxes.
  assert.match(source, /\.dsh-kanban-task > ul, [^{]*\.dsh-kanban-task > ol \{[^}]*text-indent: 0;/)
  // Task rows align flush with the card's 14px left axis.
  assert.match(source, /\.dsh-kanban-md \.dsh-kanban-tasks \{ padding-left: 0; \}/)
  // A nested level steps in by 15px instead of a whole 23px checkbox column:
  // the sub-list shifts back by the difference, so narrow tiles stay usable.
  assert.match(source, /--dsh-kanban-task-step: 15px;/)
  assert.match(
    source,
    /\.dsh-kanban-task > ul\.dsh-kanban-tasks,[\s\S]*?\{\s*padding-left: 0;\s*margin-left: calc\(var\(--dsh-kanban-task-step, 15px\) - var\(--dsh-kanban-task-column, 23px\)\);/,
  )
})
const fakeCtx = {
  locale: { subscribe: () => () => {} },
}
const pageHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.KanbanPage, { clientCtx: fakeCtx, t }),
)
check('page renders header, filters, groups button and loading state', () => {
  assert.match(pageHtml, /dsh-kanban-root/)
  assert.match(pageHtml, /newProject/)
  assert.match(pageHtml, /groups/)
  assert.match(pageHtml, /dsh-kanban-filters/)
  assert.match(pageHtml, /dsh-kanban-completed-toggle/)
  assert.match(pageHtml, /aria-label="showCompleted"/)
  assert.match(pageHtml, /dsh-kanban-skeleton-grid/)
  assert.doesNotMatch(pageHtml, /dsh-kanban-subtitle/)
})
check('status filter keeps one status at a time and All can hide completed projects', () => {
  const projects = [{ status: 'idea' }, { status: 'active' }, { status: 'done' }]
  assert.equal(internals.filterByStatus(projects, 'all').length, 3)
  assert.equal(internals.filterByStatus(projects, 'all', false).length, 2)
  assert.equal(internals.filterByStatus(projects, 'all', true).length, 3)
  assert.equal(internals.filterByStatus(projects, 'idea').map((project) => project.status).join(','), 'idea')
  assert.equal(internals.filterByStatus(projects, 'done').length, 1)
  assert.equal(internals.filterByStatus(projects, 'done', false).length, 1)
  assert.equal(internals.filterByStatus(projects, 'paused').length, 0)
})
check('only one filter chip is pressed at a time, with no width shift on press', () => {
  assert.equal((pageHtml.match(/aria-pressed="true"/g) ?? []).length, 1)
  assert.doesNotMatch(source, /\.dsh-kanban-chip\[aria-pressed="true"\] \{[^}]*font-weight/)
})
const chatButtonHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.KanbanPage, {
    clientCtx: { ...fakeCtx, sessions: {} },
    t,
    SessionProvider: () => null,
    renderSlot: () => null,
  }),
)
check('the board header can open the native chat sidebar', () => {
  assert.match(chatButtonHtml, /aria-controls="dsh-kanban-chat"/)
  assert.match(chatButtonHtml, /aria-expanded="false"/)
  assert.match(chatButtonHtml, /dsh-kanban-chat-btn/)
  assert.doesNotMatch(chatButtonHtml, /<aside class="dsh-kanban-chat"/)
})
const attachedCardHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.ProjectCard, {
    project,
    t,
    onEdit: () => {},
    onToggleTask: () => {},
    onDelete: () => {},
    onCycleStatus: () => {},
    onToggleContext: () => {},
    contextAttached: true,
    contextBusy: false,
  }),
)
check('a card exposes its native-context attachment state', () => {
  assert.match(attachedCardHtml, /dsh-kanban-context-btn/)
  assert.match(attachedCardHtml, /aria-pressed="true"/)
  assert.match(attachedCardHtml, /aria-label="chatDetach"/)
})
check('the session-scoped host renders the untouched native conversation content', () => {
  const owner = () => {}
  let captured = null
  const result = internals.KanbanChatHost({
    sessionId: 'session-1',
    useSession: (select) => select({ blank: true, awaitingFirstTurn: false, running: false, promptAttempted: false, openState: 'open' }),
    useConversation: (select) => select({ activeTargets: new Set() }),
    useSessions: (select) => select({ byId: { 'session-1': { blank: true } } }),
    renderFactorySlot: (name, props, options) => {
      captured = { name, props, options }
      return null
    },
    onWorkspaceSelected: owner,
  })
  assert.equal(result, null)
  assert.equal(captured.name, 'conversation.content')
  assert.equal(captured.props.variant, 'embedded')
  assert.equal(captured.props.phase, 'hero')
  assert.equal(captured.props.hero, true)
  assert.equal(captured.props.onWorkspaceSelected, owner)
  assert.equal(captured.options.slots.views, internals.FixedChatConversationView)
  const fixedView = internals.FixedChatConversationView({ renderSlot: (name, props) => ({ name, props }) })
  assert.equal(fixedView.name, 'conversation.session')
  assert.equal(fixedView.props.view, 'chat')
})
await checkAsync('a new Kanban chat explicitly uses Standard mode and can stay in the current Workspace', async () => {
  const created = []
  const context = {
    workspaces: {
      list: {
        getSnapshot: () => ({
          items: [
            { workspaceId: 'ws-old', updatedAt: '2026-01-01T00:00:00.000Z' },
            { workspaceId: 'ws-recent', updatedAt: '2026-12-21T00:00:00.000Z' },
          ],
        }),
      },
    },
    sessions: {
      create: async (options) => {
        created.push(options)
        return 'sess-' + created.length
      },
    },
  }
  assert.equal(await internals.createKanbanConversation(context), 'sess-1')
  assert.equal(await internals.createKanbanConversation(context, 'ws-old'), 'sess-2')
  assert.deepEqual(JSON.parse(JSON.stringify(created)), [
    { workspaceId: 'ws-recent', agentPreset: 'standard' },
    { workspaceId: 'ws-old', agentPreset: 'standard' },
  ])
})
check('normalizeBoard rewrites list indentation to two spaces per level', () => {
  const board = internals.normalizeBoard({
    projects: [{ id: 'indent', title: 'Indent', notes: '* a\n    * b\n        * c\n\n```\n    * keep\n```' }],
  })
  assert.equal(board.projects[0].notes, '* a\n  * b\n    * c\n\n```\n    * keep\n```')
})
check('normalizeBoard fills the starter groups for an old board', () => {
  const board = internals.normalizeBoard({ version: 1, projects: [{ id: 'a', title: 'A', notes: 'n', status: 'done' }] })
  assert.equal(board.version, 2)
  assert.equal(board.groups.map((group) => group.id).join(','), 'work,learn,others')
  assert.equal(board.projects[0].group, 'others')
  assert.equal(board.projects[0].status, 'done')
})
check('normalizeBoard validates groups, ids and fallback assignment', () => {
  const board = internals.normalizeBoard({
    groups: [
      { id: 'a', title: 'A', maxColumns: 9 },
      { id: 'a', title: 'duplicate' },
      { id: 'bad id!', title: 'B', maxColumns: 2 },
    ],
    projects: [
      { id: 'p1', title: 'one', group: 'missing' },
      { id: 'bad id!', title: 'two', group: 'a' },
      null,
    ],
  })
  assert.equal(board.groups.length, 2)
  assert.equal('maxColumns' in board.groups[0], false)
  assert.equal(board.projects.length, 2)
  assert.equal(board.projects[0].group, 'a')
  assert.match(board.projects[1].id, /^[A-Za-z0-9_-]{1,64}$/)
})
check('resolveLoadedBoard prefers a newer mirror only when it must', () => {
  const v1Payload = { board: { version: 1, projects: [{ id: 'a', title: 'A' }] }, savedAt: '2026-01-01T00:00:00.000Z' }
  const v2Payload = { board: { version: 2, groups: internals.DEFAULT_GROUPS, projects: [{ id: 'a', group: 'work' }] }, savedAt: '2026-01-02T00:00:00.000Z' }
  const mirrorNew = {
    board: internals.normalizeBoard({ version: 2, groups: internals.DEFAULT_GROUPS, projects: [{ id: 'a', group: 'work' }] }),
    savedAt: Date.parse('2026-01-03T00:00:00.000Z'),
  }
  const mirrorOld = {
    board: internals.normalizeBoard({ version: 1, projects: [{ id: 'a' }] }),
    savedAt: Date.parse('2025-12-31T00:00:00.000Z'),
  }
  // An outdated host: the banner shows, and a mirror (if any) wins.
  assert.equal(internals.resolveLoadedBoard(v1Payload, null).hostOutdated, true)
  assert.equal(internals.resolveLoadedBoard(v1Payload, mirrorNew).board.projects[0].group, 'work')
  // A current host: a stale mirror is ignored, a newer one is migrated.
  assert.equal(internals.resolveLoadedBoard(v2Payload, mirrorOld).migrateMirror, false)
  assert.equal(internals.resolveLoadedBoard(v2Payload, mirrorOld).board.projects[0].group, 'work')
  const migration = internals.resolveLoadedBoard(v2Payload, mirrorNew)
  assert.equal(migration.migrateMirror, true)
  assert.equal(migration.hostOutdated, false)
  assert.equal(migration.board.projects[0].group, 'work')
})
check('dropArchivedProjects removes only projects missing from the saved board', () => {
  const { dropArchivedProjects } = internals
  const board = { projects: [{ id: 'kept' }, { id: 'archived' }, { id: 'new' }] }
  const sent = [{ id: 'kept' }, { id: 'archived' }]
  const next = dropArchivedProjects(board, sent, [{ id: 'kept' }, { id: 'new' }])
  assert.equal(next.projects.map((project) => project.id).join(','), 'kept,new')
  // No tombstones: the same board object is returned, so React skips a render.
  assert.equal(dropArchivedProjects(board, sent, [{ id: 'kept' }, { id: 'archived' }, { id: 'new' }]), board)
  // A project added after the payload was sent is never dropped just because
  // it is absent from the host response.
  assert.equal(dropArchivedProjects(board, [{ id: 'kept' }], [{ id: 'kept' }]).projects.length, 3)
})

// ---------------------------------------------------------------------------
// 6.5 Pull-request strip (client half)
// ---------------------------------------------------------------------------
console.log('\npr strip')
/** The real en dictionary with the locale service's {name} interpolation. */
const prT = (key, params) => {
  let text = internals.DICTIONARIES.en[key] ?? key
  if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll('{' + name + '}', String(value))
  return text
}
const prNow = Date.parse('2026-11-22T12:00:00Z')
const prEntry = {
  ref: 'sgl-project/sglang#51016',
  ok: true,
  repo: 'sgl-project/sglang',
  number: 51016,
  title: 'feat: W8A8C8 quantization for RP4',
  url: 'https://github.com/sgl-project/sglang/pull/51016',
  state: 'open',
  branch: 'feat/w8a8c8',
  branchUrl: 'https://github.com/IceShip423/sglang/tree/feat%2Fw8a8c8',
  headRepo: 'IceShip423/sglang',
  baseBranch: 'main',
  additions: 1234,
  deletions: 56,
  createdAt: '2026-11-19T12:00:00Z',
  mergedAt: null,
  closedAt: null,
  reviewDecision: 'CHANGES_REQUESTED',
  ci: { state: 'failure', total: 12, failed: [{ name: 'lint', url: null }, { name: 'unit-test', url: null }] },
  unresolved: 3,
  threadCount: 8,
  threadsTruncated: false,
}
const prStripHtml = ReactDOMServer.renderToStaticMarkup(
  React.createElement(internals.ProjectPrStrip, {
    refs: [prEntry.ref],
    entries: { [prEntry.ref.toLowerCase()]: prEntry },
    state: 'ready',
    error: null,
    fetchedAt: '2026-11-22T11:58:00Z',
    busy: false,
    now: prNow,
    onRefresh: () => {},
    t: prT,
  }),
)
check('the strip shows status, ref link, title, branch, diff, age and threads', () => {
  assert.match(prStripHtml, /dsh-kanban-prs/)
  assert.match(prStripHtml, /dsh-kanban-pr-state is-open/)
  assert.match(prStripHtml, /href="https:\/\/github\.com\/sgl-project\/sglang\/pull\/51016"/)
  assert.match(prStripHtml, /sglang#51016/)
  assert.match(prStripHtml, /feat: W8A8C8 quantization for RP4/)
  assert.match(prStripHtml, /href="https:\/\/github\.com\/IceShip423\/sglang\/tree\/feat%2Fw8a8c8"/)
  assert.match(prStripHtml, /\+1\.2k/)
  assert.match(prStripHtml, /−56/)
  assert.match(prStripHtml, /3d/)
  assert.match(prStripHtml, /dsh-kanban-pr-comments is-hot/)
  assert.match(prStripHtml, /dsh-kanban-prs-refresh[^>]*title="Refresh PR status \(2m ago\)"/)
  assert.doesNotMatch(prStripHtml, /dsh-kanban-prs-updated/)
  assert.doesNotMatch(prStripHtml, /dsh-kanban-prs-count/)
  const zeroCommentsHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectPrStrip, {
      refs: [prEntry.ref],
      entries: { [prEntry.ref.toLowerCase()]: { ...prEntry, unresolved: 0 } },
      state: 'ready',
      error: null,
      fetchedAt: null,
      busy: false,
      now: prNow,
      onRefresh: () => {},
      t: prT,
    }),
  )
  assert.doesNotMatch(zeroCommentsHtml, /dsh-kanban-pr-comments/)
  // The diff bar, CI badge and review badge are intentionally not rendered.
  assert.doesNotMatch(prStripHtml, /dsh-kanban-pr-diffbar/)
  assert.doesNotMatch(prStripHtml, /dsh-kanban-pr-ci/)
  assert.doesNotMatch(prStripHtml, /dsh-kanban-pr-review/)
  // Branch shares the header line with the ref; the title is its own block below,
  // and the diff/age/threads stats sit in a compact footer after the title.
  assert.match(prStripHtml, /dsh-kanban-pr-main">[\s\S]*?dsh-kanban-pr-branch/)
  assert.match(prStripHtml, /<\/div><div class="dsh-kanban-pr-title"/)
  assert.match(prStripHtml, /dsh-kanban-pr-meta">[\s\S]*?dsh-kanban-pr-diff/)
})
check('line counts compact to thousands', () => {
  assert.equal(internals.prFormatCount(999), '999')
  assert.equal(internals.prFormatCount(1234), '1.2k')
  assert.equal(internals.prFormatCount(2000), '2k')
})
check('open age counts to now; merged age counts to the merge', () => {
  assert.equal(internals.prAgeOf(prEntry, prNow).days, 3)
  const merged = { ...prEntry, state: 'merged', mergedAt: '2026-11-21T12:00:00Z' }
  assert.equal(internals.prAgeOf(merged, prNow).days, 2)
  assert.equal(internals.prAgeOf({ ...prEntry, createdAt: null }, prNow), null)
})
check('merged, draft and closed states render their own pills', () => {
  for (const state of ['merged', 'draft', 'closed']) {
    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(internals.ProjectPrStrip, {
        refs: [prEntry.ref],
        entries: { [prEntry.ref.toLowerCase()]: { ...prEntry, state } },
        state: 'ready',
        error: null,
        fetchedAt: null,
        busy: false,
        now: prNow,
        onRefresh: () => {},
        t,
      }),
    )
    assert.match(html, new RegExp(`dsh-kanban-pr-state is-${state}`))
  }
})
check('loading shows skeletons; gh errors show a retryable hint; not-found shows a row', () => {
  const loading = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectPrStrip, {
      refs: ['a/b#1'], entries: {}, state: 'loading', error: null, fetchedAt: null, busy: false, now: prNow, onRefresh: () => {}, t,
    }),
  )
  assert.match(loading, /is-skeleton/)
  const missing = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectPrStrip, {
      refs: ['a/b#1'], entries: {}, state: 'error', error: 'gh-missing', fetchedAt: null, busy: false, now: prNow, onRefresh: () => {}, t,
    }),
  )
  assert.match(missing, /prGhMissing/)
  assert.match(missing, /retry/)
  const notFound = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectPrStrip, {
      refs: ['a/b#1'],
      entries: { 'a/b#1': { ref: 'a/b#1', ok: false, error: 'not-found' } },
      state: 'ready', error: null, fetchedAt: null, busy: false, now: prNow, onRefresh: () => {}, t,
    }),
  )
  assert.match(notFound, /is-missing/)
  assert.match(notFound, /prNotFound/)
})
check('a comment-only note renders no empty-notes hint once PRs are linked', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ProjectCard, {
      project: { ...project, notes: '<!-- pr: a/b#1 -->' },
      t,
      onEdit: () => {},
      onToggleTask: () => {},
      onDelete: () => {},
      onCycleStatus: () => {},
      prs: { refs: ['a/b#1'], entries: {}, state: 'loading', error: null, fetchedAt: null, busy: false, now: prNow, onRefresh: () => {} },
    }),
  )
  assert.doesNotMatch(html, /noNotes/)
  assert.match(html, /dsh-kanban-prs/)
  // Project identity stays primary; linked PR status follows it and leads the foot.
  assert.ok(html.indexOf('dsh-kanban-card-title') < html.indexOf('dsh-kanban-prs'))
  assert.ok(html.indexOf('dsh-kanban-prs') < html.indexOf('dsh-kanban-card-foot'))
})
check('the editor offers a Link PR button with the marker hint', () => {
  assert.match(editorHtml, /dsh-kanban-link-pr/)
  assert.match(editorHtml, /linkPrHint/)
})
check('linked PRs refresh every two hours (button refresh stays manual)', () => {
  assert.equal(internals.PR_REFRESH_MS, 2 * 60 * 60 * 1000)
})

// ---------------------------------------------------------------------------
// 7. apply() wiring into the client tree
// ---------------------------------------------------------------------------
console.log('\nclient wiring')
const registrations = []
const injections = []
const fakeClientCtx = {
  effect: (factory) => {
    const disposer = factory()
    return typeof disposer === 'function' ? disposer : () => {}
  },
  locale: {
    bind: () => (key) => key,
    register: () => () => {},
    subscribe: () => () => {},
    getSnapshot: () => ({ active: 'en', revision: 1 }),
  },
  slots: {
    inject: (slot, callback) => {
      injections.push(slot)
      const result = callback()
      return typeof result === 'function' ? result : () => {}
    },
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    },
  },
}
clientExports.apply(fakeClientCtx)
check('waits for the native chat host, both sidebar panellists and main pages', () =>
  assert.deepEqual(injections.sort(), ['dsh-kanban.chat.host', 'main', 'main', 'sidebar.panellist', 'sidebar.panellist']))
check('registers one sidebar entry with the kanban id', () => {
  const entry = registrations.find((item) => item.options.name === 'sidebar.panellist')
  assert.ok(entry)
  assert.equal(entry.options.id, internals.PANEL_ID)
  assert.equal(entry.options.locale, internals.NS)
  assert.equal(entry.options.label(), 'panel')
  assert.equal(typeof entry.component, 'function')
})
check('registers the weekly sidebar entry beside kanban', () => {
  const entry = registrations.find(
    (item) => item.options.name === 'sidebar.panellist' && item.options.id === 'weekly-snapshot',
  )
  assert.ok(entry)
  assert.equal(entry.options.order, 2)
  assert.equal(typeof entry.component, 'function')
})
check('registers one keyed main page', () => {
  const entry = registrations.find((item) => item.options.name === 'main')
  assert.ok(entry)
  assert.equal(entry.options.key, internals.PANEL_ID)
  const element = entry.component({})
  assert.equal(element.type, internals.KanbanPage)
})
check('registers the weekly main page as the live-first timeline', () => {
  const entry = registrations.find(
    (item) => item.options.name === 'main' && item.options.key === 'weekly-snapshot',
  )
  assert.ok(entry)
  const element = entry.component({})
  assert.equal(element.type, internals.WeeklyPanel)
})
check('panel glyph renders at a requested size', () => {
  const entry = registrations.find((item) => item.options.name === 'sidebar.panellist')
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(entry.component, { size: 18, active: true }))
  assert.match(html, /<svg[^>]*width="18"/)
})

// ---------------------------------------------------------------------------
// 7.5 Weekly page (client half)
// ---------------------------------------------------------------------------
console.log('\nweekly page')
const ghColumn = (start, counts) =>
  counts.map((count, index) => {
    const date = new Date(`${start}T00:00:00Z`)
    date.setUTCDate(date.getUTCDate() + index)
    return {
      date: date.toISOString().slice(0, 10),
      count,
      level: count === 0 ? 0 : Math.min(4, count),
      commits: 0,
      pullRequests: 0,
      issues: 0,
      reviews: count,
      outside: false,
    }
  })
const ghPayload = {
  ok: true,
  week: '2026-W47',
  month: '2026-11',
  monthStart: '2026-11-01',
  monthEnd: '2026-11-30',
  start: '2026-10-19',
  end: '2026-12-13',
  login: 'octocat',
  totals: { contributions: 18, commits: 10, pullRequests: 3, issues: 1, reviews: 4 },
  weekTotals: { contributions: 5, commits: 3, pullRequests: 1, issues: 0, reviews: 1 },
  communities: [
    { repo: 'sgl-project/sgl-kernel-npu', contributions: 11, commits: 6, pullRequests: 2, issues: 0, reviews: 3 },
    { repo: 'sgl-project/sglang', contributions: 7, commits: 4, pullRequests: 1, issues: 1, reviews: 1 },
  ],
  days: ghColumn('2026-11-16', [1, 0, 2, 0, 1, 1, 0]),
  history: [
    { week: '2026-W47', commits: 3, pullRequests: 1, reviews: 1, contributions: 5 },
    { week: '2026-W46', commits: 4, pullRequests: 2, reviews: 7, contributions: 13 },
    { week: '2026-W45', commits: 1, pullRequests: 0, reviews: 2, contributions: 3 },
    { week: '2026-W44', commits: 0, pullRequests: 1, reviews: 0, contributions: 1 },
  ],
  fetchedAt: '2026-11-20T08:00:00.000Z',
}
check('the community payload is normalized for the week strip', () => {
  const result = internals.weeklyNormalizeGithub(ghPayload, '2026-W47')
  assert.equal(result.state, 'ready')
  assert.equal(result.data.history.length, 4)
  assert.equal(result.data.history[0].week, '2026-W47')
  assert.equal(result.data.history[0].commits, 3)
  assert.equal(result.data.history[1].reviews, 7)
  assert.equal(result.data.days.length, 7)
  assert.equal(result.data.days[2].count, 2)
  assert.equal(result.data.totals.contributions, 18)
  // totals are re-summed from the four kinds, so a partial host payload still adds up
  assert.equal(result.data.weekTotals.contributions, 5)
  assert.equal(result.data.communities[0].repo, 'sgl-project/sgl-kernel-npu')
  assert.equal(result.data.communities[0].contributions, 11)
  assert.equal(result.data.communities[1].commits, 4)
  assert.equal(result.data.login, 'octocat')
})
check('a failed GitHub payload keeps its error code', () => {
  assert.equal(internals.weeklyNormalizeGithub({ ok: false, error: 'gh-missing' }, '2026-W47').error, 'gh-missing')
  assert.equal(internals.weeklyNormalizeGithub({ ok: false, error: 'gh-unauthenticated' }, '2026-W47').error, 'gh-unauthenticated')
  assert.equal(internals.weeklyNormalizeGithub(null, '2026-W47').error, 'load-failed')
  assert.equal(internals.weeklyNormalizeGithub({ ok: true, days: [] }, '2026-W47').error, 'load-failed')
})
check('a payload without a history falls back to this week alone', () => {
  const legacy = { ...ghPayload, history: undefined }
  const data = internals.weeklyNormalizeGithub(legacy, '2026-W47').data
  assert.equal(data.history.length, 1)
  assert.equal(data.history[0].week, '2026-W47')
  assert.equal(data.history[0].commits, 3)
})
check('a payload without day levels still paints the week strip', () => {
  const legacy = {
    ...ghPayload,
    days: ghColumn('2026-11-16', [0, 1, 0, 2, 4, 0, 0]).map(({ level, ...day }) => day),
  }
  const data = internals.weeklyNormalizeGithub(legacy, '2026-W47').data
  assert.equal(data.days.map((day) => day.level).join(','), '0,1,0,2,4,0,0')
})

const weeklyFixture = {
  ok: true,
  snapshot: {
    week: '2026-W48',
    start: '2026-11-23',
    end: '2026-11-29',
    generated: '2026-11-30 08:01 Asia/Shanghai',
    board: { total: 9, idea: 1, active: 2, paused: 4, done: 2 },
    counts: { finished: 3, new: 1, touched: 5 },
    newProjects: [{ title: 'Archived new project', date: '2026-11-26', group: 'Work' }],
    finished: [
      { title: '权重问题fix', date: '2026-11-27', group: 'Work' },
      { title: '内转新员工持证', date: '2026-11-28', group: 'Others' },
      { title: 'GLM5.3-flash PD分离支持', date: '2026-11-23', group: 'Work' },
    ],
    inProgress: [
      {
        title: 'RP4 W8A8C8量化',
        group: 'Work',
        date: '2026-11-28',
        tasks: [
          { done: true, text: 'INT8 index 量化验证通过' },
          { done: false, text: 'sglang PR合入' },
        ],
        refs: ['sglang#53662', 'sgl-kernel-npu#1054'],
      },
      {
        title: 'GLM5.1 用例看护',
        group: 'Work',
        date: '2026-11-16',
        tasks: [
          { done: false, text: '重跑 128K 用例' },
          { done: true, text: '128K 性能问题' },
        ],
        refs: [],
      },
    ],
  },
  previous: {
    week: '2026-W47',
    board: { total: 13, idea: 2, active: 7, paused: 4, done: 0 },
    counts: { finished: 2, new: 5, touched: 9 },
  },
  weeks: ['2026-W47', '2026-W48'],
  source: { file: '2026-W48.md', files: 4 },
}
const weeklyData = internals.weeklyNormalizePayload(weeklyFixture).data
check('the snapshot payload carries the week\'s work, not only the counts', () => {
  assert.ok(weeklyData)
  assert.equal(weeklyData.inProgress.length, 2)
  assert.equal(weeklyData.inProgress[0].tasks.length, 2)
  assert.equal(weeklyData.inProgress[0].tasks[1].done, false)
  assert.equal(weeklyData.inProgress[0].refs[0], 'sglang#53662')
  assert.equal(weeklyData.inProgress[1].group, 'Work')
  assert.equal(weeklyData.previous.counts.finished, 2)
})
check('the seated fallback still normalizes without the new sections', () => {
  const legacy = internals.weeklyNormalizePayload({
    ok: true,
    snapshot: {
      week: '2026-W45',
      start: '2026-11-02',
      end: '2026-11-08',
      board: { total: 16, idea: 2, active: 11, paused: 0, done: null },
      counts: { finished: 4, new: 17, touched: 16 },
      finished: [],
    },
  }).data
  assert.equal(legacy.inProgress.length, 0)
})
check('the summary draws the board as a donut and names what finished', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklySummary, {
      board: weeklyData.board,
      finished: weeklyData.finished.map((entry) => entry.title),
      newNames: weeklyData.newProjects.map((entry) => entry.title),
      newCount: weeklyData.counts.new,
      t,
    }),
  )
  assert.match(html, /dsh-weekly-summary/)
  // One arc per non-zero status, all four in the board's own colours.
  assert.equal((html.match(/dsh-weekly-donut-seg/g) ?? []).length, 4)
  assert.match(html, /dsh-weekly-donut-seg is-idea/)
  assert.match(html, /dsh-weekly-donut-seg is-paused/)
  assert.match(html, /dsh-weekly-status-key is-done/)
  assert.match(html, /dsh-weekly-status-value">4</)
  assert.match(html, /dsh-weekly-donut-total">9</)
  assert.match(html, /role="img"/)
  // The week's finished projects are written out by name without an eyebrow label.
  assert.doesNotMatch(html, /dsh-weekly-changes-title/)
  assert.match(html, /dsh-weekly-change-chip">权重问题fix</)
  assert.match(html, /dsh-weekly-change-chip">Archived new project</)
  assert.equal((html.match(/dsh-weekly-change-chip/g) ?? []).length, 4)
  assert.match(source, /\.dsh-weekly-change-chip\s*\{[^}]*white-space:\s*normal;/s)
  assert.match(source, /\.dsh-weekly-change-chip\s*\{[^}]*overflow-wrap:\s*anywhere;/s)
  assert.doesNotMatch(source, /\.dsh-weekly-change-chip\s*\{[^}]*text-overflow:\s*ellipsis;/s)
})
check('in-progress projects lead with their open checks', () => {
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyInProgress, { data: weeklyData, t }))
  assert.match(html, /dsh-weekly-project/)
  assert.match(html, /RP4 W8A8C8量化/)
  // The open check comes before the done one, and carries the next-action mark.
  assert.ok(html.indexOf('sglang PR合入') < html.indexOf('INT8 index 量化验证通过'))
  assert.doesNotMatch(html, /dsh-weekly-task is-next/)
  assert.match(html, /dsh-weekly-task is-done/)
  assert.match(html, /dsh-weekly-task is-done/)
  assert.match(html, /dsh-weekly-ref">sglang#53662</)
  // GLM5.1 has been quiet for 13 days: the tag makes the stale project visible.
  assert.equal(internals.weeklyAgeDays(weeklyData.end, '2026-11-16'), 13)
  assert.match(html, /dsh-weekly-stale/)
})
check('in-progress heading exposes its project count', () => {
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyInProgress, { data: weeklyData, t }))
  assert.match(html, /dsh-weekly-section-note">2</)
})
check('in-progress renders full repo PR refs as links and keeps short refs as spans', () => {
  const withFullRef = {
    ...weeklyData,
    inProgress: [{ ...weeklyData.inProgress[0], refs: ['sgl-project/sglang#53662', 'sglang#53662'] }],
  }
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyInProgress, { data: withFullRef, t }))
  assert.match(html, /<a class="dsh-weekly-ref" href="https:\/\/github\.com\/sgl-project\/sglang\/pull\/53662"[^>]*>sgl-project\/sglang#53662<\/a>/)
  assert.match(html, /<span class="dsh-weekly-ref">sglang#53662<\/span>/)
})
check('the page no longer renders the plan or the prose review', () => {
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyPage, { t }))
  assert.doesNotMatch(html, /dsh-weekly-next/)
  assert.doesNotMatch(html, /dsh-weekly-review/)
})
check('an empty week hides the in-progress section', () => {
  const empty = { ...weeklyData, inProgress: [] }
  assert.equal(ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyInProgress, { data: empty, t })), '')
})

const ghReady = { state: 'ready', data: internals.weeklyNormalizeGithub(ghPayload, '2026-W47').data, error: null }
check('the code band renders the week strip, totals and communities', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyCode, { github: ghReady, t, onRetry: () => {} }),
  )
  assert.match(html, /dsh-weekly-code/)
  assert.match(html, /dsh-weekly-week-cells/)
  assert.match(html, /dsh-weekly-week-cell is-level-2/)
  assert.match(html, /title="githubCell"/)
  // The page title already names the week; the strip carries no second label.
  assert.doesNotMatch(html, /dsh-weekly-week-label/)
  // Three metric groups, each with this week and the three before it.
  assert.match(html, /dsh-weekly-code-chart/)
  assert.equal((html.match(/dsh-weekly-bar-group"/g) ?? []).length, 3)
  assert.equal((html.match(/dsh-weekly-bar-col/g) ?? []).length, 12)
  assert.equal((html.match(/dsh-weekly-bar-fill is-week-/g) ?? []).length, 12)
  assert.equal((html.match(/dsh-weekly-bar-count/g) ?? []).length, 12)
  assert.match(html, /dsh-weekly-bar-count">3</)
  assert.match(html, /thisWeek/)
  assert.match(html, /lastWeek/)
  assert.match(html, /weeksAgo/)
  // Oldest first: the legend runs from pale to strong as well.
  assert.ok(html.indexOf('weeksAgo') < html.indexOf('lastWeek'))
  assert.ok(html.indexOf('lastWeek') < html.lastIndexOf('thisWeek'))
  assert.equal((html.match(/dsh-weekly-bar-key/g) ?? []).length, 4)
  // One stacked column per community: commits / PRs / reviews.
  assert.match(html, /dsh-weekly-comm-list/)
  assert.equal((html.match(/dsh-weekly-comm-row/g) ?? []).length, 2)
  assert.equal((html.match(/dsh-weekly-comm-seg/g) ?? []).length, 6)
  assert.match(html, /dsh-weekly-comm-key is-prs/)
  assert.match(html, /dsh-weekly-comm-counts"><span>6<\/span><span>2<\/span><span>3<\/span></)
  assert.match(html, /sgl-kernel-npu/)
  assert.match(html, /commitsValue|prValue|reviewsValue/)
  assert.match(html, /githubCommunities/)
  assert.match(html, /weekChartAria/)
})
check('a live code band dims the days that have not happened yet', () => {
  const future = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const payload = { ...ghPayload, days: ghColumn(future, [1, 0, 0, 0, 0, 0, 0]) }
  const data = internals.weeklyNormalizeGithub(payload, '2026-W47').data
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyCode, {
      github: { state: 'ready', data, error: null },
      live: true,
      t,
      onRetry: () => {},
    }),
  )
  assert.match(html, /dsh-weekly-week-cell is-level-1 is-future/)
  assert.equal((html.match(/is-future/g) ?? []).length, 7)
})
check('a quiet week without community activity says so', () => {
  const empty = internals.weeklyNormalizeGithub({ ...ghPayload, communities: [] }, '2026-W47').data
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyCode, { github: { state: 'ready', data: empty, error: null }, t, onRetry: () => {} }),
  )
  assert.match(html, /githubNoCommunity/)
})
check('missing gh shows a setup hint with a retry button', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyCode, { github: { state: 'error', data: null, error: 'gh-missing' }, t, onRetry: () => {} }),
  )
  assert.match(html, /githubMissing/)
  assert.match(html, /retry/)
})
check('an unauthenticated gh names the login step', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyCode, { github: { state: 'error', data: null, error: 'gh-unauthenticated' }, t, onRetry: () => {} }),
  )
  assert.match(html, /githubUnauthenticated/)
  assert.doesNotMatch(html, /dsh-weekly-week-cells/)
})
check('the loading state renders a quiet status instead of the strip', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyCode, { github: { state: 'loading', data: null, error: null }, t, onRetry: () => {} }),
  )
  assert.match(html, /githubLoading/)
  assert.doesNotMatch(html, /dsh-weekly-week-cells/)
})

check('the weekly page offers a button to reveal the report location', () => {
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyPage, { t }))
  assert.match(html, /dsh-weekly-actions/)
  assert.match(html, /openLocation/)
  assert.match(html, /dsh-weekly-meta/)
  assert.match(html, /generated/)
  // The source path line is gone: the button replaces it.
  assert.doesNotMatch(html, /weekly\/2026-W46\.md/)
})

// ---------------------------------------------------------------------------
// 7.6 This week page (client half)
// ---------------------------------------------------------------------------
console.log('\nthis week page')
const thisWeekPayload = {
  ok: true,
  week: '2026-W49',
  start: '2026-11-30',
  end: '2026-12-06',
  generated: '2026-12-04T02:00:00.000Z',
  counts: { finished: 2, new: 1, touched: 5, archived: 1 },
  board: { total: 9, idea: 1, active: 2, paused: 4, done: 2 },
  newProjects: [{ title: 'Delta', group: 'Work', date: '2026-12-02' }],
  done: [
    { title: 'Alpha', group: 'Work', date: '2026-12-03', archived: false },
    { title: 'Gamma', group: 'Work', date: '2026-12-02', archived: true },
  ],
  active: [
    {
      title: 'Beta',
      group: 'Learn',
      date: '2026-12-04',
      notes: '- [ ] open one\n- [x] done one\n- [ ] open two',
    },
  ],
}
const thisWeekData = internals.thisWeekNormalizePayload(thisWeekPayload).data
check('the live payload keeps the week, the numbers and the work', () => {
  assert.equal(thisWeekData.week, '2026-W49')
  assert.equal(thisWeekData.counts.finished, 2)
  assert.equal(thisWeekData.counts.touched, 5)
  assert.equal(thisWeekData.done.length, 2)
  assert.equal(thisWeekData.done[1].archived, true)
  assert.equal(thisWeekData.active[0].title, 'Beta')
  assert.equal(thisWeekData.board.total, 9)
  assert.equal(thisWeekData.board.done, 2)
  assert.equal(thisWeekData.newProjects[0].title, 'Delta')
})
check('a broken live payload is rejected', () => {
  assert.equal(internals.thisWeekNormalizePayload(null).error, 'load-failed')
  assert.equal(internals.thisWeekNormalizePayload({ ok: false }).error, 'load-failed')
  assert.equal(internals.thisWeekNormalizePayload({ ok: true, week: 'nope' }).error, 'load-failed')
})
check('live projects turn their checks into tasks', () => {
  const projects = internals.thisWeekProjects(thisWeekData.active)
  assert.equal(projects.length, 1)
  assert.equal(projects[0].tasks.length, 3)
  assert.equal(projects[0].tasks[0].done, false)
  assert.equal(projects[0].tasks[1].done, true)
})
check('the live summary names the finished and the new projects', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklySummary, {
      board: thisWeekData.board,
      finished: thisWeekData.done.map((entry) => entry.title),
      newNames: thisWeekData.newProjects.map((entry) => entry.title),
      newCount: thisWeekData.counts.new,
      t,
    }),
  )
  assert.match(html, /dsh-weekly-summary/)
  assert.equal((html.match(/dsh-weekly-donut-seg/g) ?? []).length, 4)
  assert.match(html, /dsh-weekly-donut-total">9</)
  assert.match(html, /dsh-weekly-change-chip">Alpha</)
  assert.match(html, /dsh-weekly-change-chip">Gamma</)
  assert.match(html, /dsh-weekly-change-chip">Delta</)
})
check('the live page reuses the in-progress section', () => {
  const projects = internals.thisWeekProjects(thisWeekData.active)
  const progress = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyInProgress, {
      data: { inProgress: projects, end: '2026-12-04' },
      t,
    }),
  )
  assert.match(progress, /Beta/)
  assert.match(progress, /open one/)
})
check('the live page opens on its own title until the board answers', () => {
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.ThisWeekPage, { t }))
  assert.match(html, /dsh-weekly-root/)
  assert.match(html, /2026-W\d{2}/)
  assert.match(html, /thisWeekLoading/)
  assert.match(html, /dsh-weekly-live-badge/)
})
check('the weekly panel opens on the live week, not on an archive page', () => {
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyPanel, { t }))
  assert.match(html, /dsh-weekly-root/)
  assert.match(html, /2026-W\d{2}/)
  assert.match(html, /thisWeekLoading/)
})
check('the live page steps back into the newest snapshot', () => {
  const html = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.ThisWeekPage, { t, onPrevious: () => {} }),
  )
  assert.match(html, /aria-label="previousWeek"/)
})
check('the live page keeps the next-week arrow as a disabled placeholder', () => {
  const html = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.ThisWeekPage, { t }))
  assert.match(html, /<button[^>]*disabled=""[^>]*aria-label="nextWeek"/)
})
check('the newest snapshot steps forward into the live week', () => {
  const live = ReactDOMServer.renderToStaticMarkup(
    React.createElement(internals.WeeklyPage, { t, onLive: () => {} }),
  )
  assert.match(live, /aria-label="panelThisWeek"/)
  const end = ReactDOMServer.renderToStaticMarkup(React.createElement(internals.WeeklyPage, { t }))
  assert.doesNotMatch(end, /aria-label="panelThisWeek"/)
})

// ---------------------------------------------------------------------------
// 8. Host route, real HTTP and real board file
// ---------------------------------------------------------------------------
console.log('\nhost route')
const home = path.join(root, '.tmp', 'test-home')
rmSync(home, { recursive: true, force: true })
mkdirSync(home, { recursive: true })
process.env.DSH_HOME = home
// The tests drive the tidy-up explicitly; disable its timers and lazy GET sweep
// so the board route assertions stay deterministic.
process.env.DSH_KANBAN_AUTOMATION = 'off'
const host = await import(pathToFileURL(path.join(root, manifest.main)).href)
check('the host injects the web server, native system prompt, and agent registry', () =>
  assert.deepEqual(Array.from(host.inject), ['webServer', 'systemPrompt', 'agents']))
let port = 0
let runtimeContext = null
const guideSections = []
const agentCreatedListeners = []
const fakeAgents = new Map()
function createGuideAgent(sessionId) {
  const cleanups = []
  const agent = {
    session: { id: sessionId },
    ctx: {
      systemPrompt: {
        section: (definition) => {
          const record = { sessionId, definition, active: true }
          guideSections.push(record)
          return () => { record.active = false }
        },
      },
      effect: (factory) => {
        const disposer = factory()
        const cleanup = typeof disposer === 'function' ? disposer : () => {}
        cleanups.push(cleanup)
        return cleanup
      },
    },
  }
  return {
    agent,
    dispose() {
      while (cleanups.length > 0) cleanups.pop()()
    },
  }
}
const hostCtx = {
  effect: (factory) => {
    const disposer = factory()
    return typeof disposer === 'function' ? disposer : () => {}
  },
  webServer: {
    register: (route) => {
      assert.equal(route.kind, 'prefix')
      assert.equal(route.path, '/dsh-kanban/api')
      server = http.createServer(route.handler)
      return () => {}
    },
    getOrigin: () => `http://127.0.0.1:${port}`,
  },
  systemPrompt: {
    context: (definition) => {
      runtimeContext = definition
      return () => {}
    },
  },
  agents: {
    get: (sessionId) => fakeAgents.get(sessionId)?.agent,
    list: () => [...fakeAgents.values()].map((entry) => entry.agent),
  },
  on: (event, listener) => {
    if (event === 'agent/created') agentCreatedListeners.push(listener)
    return () => {}
  },
}
let server = null
host.apply(hostCtx)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
port = server.address().port
const base = `http://127.0.0.1:${port}`
const jsonPost = (url, body, headers = {}) =>
  fetch(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

await checkAsync('health answers', async () => {
  const response = await fetch(base + '/dsh-kanban/api/health')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, route: '/dsh-kanban/api' })
})
check('the ISO week range runs Monday to Sunday', () => {
  const friday = host.currentWeekRange(new Date(2026, 11, 4, 12, 0, 0))
  assert.equal(friday.week, '2026-W49')
  assert.equal(friday.start, '2026-11-30')
  assert.equal(friday.end, '2026-12-06')
  const sunday = host.currentWeekRange(new Date(2026, 11, 6, 23, 0, 0))
  assert.equal(sunday.week, '2026-W49')
  const monday = host.currentWeekRange(new Date(2026, 11, 7, 0, 1, 0))
  assert.equal(monday.week, '2026-W50')
})
check('archive entries are read back from the weekly record', () => {
  const text = [
    '# Done projects cleared — 2026-W49',
    '',
    '<!-- dsh-kanban:project id=abc -->',
    '## Shipped thing',
    '',
    '- Last edited: 2026-12-02T08:00:00.000Z',
    '- Created: 2026-11-01T08:00:00.000Z',
    '- Group: work',
    '- Archived: 2026-12-04T06:00:00.000Z',
    '',
    'notes here',
    '---',
    '',
    '<!-- dsh-kanban:project id=def -->',
    '## Another',
    '',
    '- Last edited: 2026-12-03T08:00:00.000Z',
    '- Created: 2026-11-02T08:00:00.000Z',
    '- Group: learn',
    '- Archived: 2026-12-04T06:00:00.000Z',
    '',
  ].join('\n')
  const entries = host.parseArchiveEntries(text)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].id, 'abc')
  assert.equal(entries[0].title, 'Shipped thing')
  assert.equal(entries[0].group, 'work')
  assert.equal(entries[1].date, '2026-12-03')
})
check('the live week counts what moved and lists the active work', () => {
  const now = new Date(2026, 11, 4, 12, 0, 0)
  const board = {
    groups: [
      { id: 'work', title: 'Work' },
      { id: 'learn', title: 'Learn' },
    ],
    projects: [
      { id: 'a', title: 'Alpha', status: 'done', group: 'work', createdAt: '2026-11-01T08:00:00Z', updatedAt: '2026-12-03T08:00:00Z' },
      { id: 'b', title: 'Beta', status: 'active', group: 'learn', createdAt: '2026-12-01T08:00:00Z', updatedAt: '2026-12-04T08:00:00Z', notes: '- [ ] open' },
      { id: 'c', title: 'Old', status: 'active', group: 'work', createdAt: '2026-10-01T08:00:00Z', updatedAt: '2026-11-01T08:00:00Z' },
    ],
  }
  const payload = host.buildThisWeek(
    board,
    [{ id: 'z', title: 'Archived thing', group: 'work', date: '2026-12-02' }],
    now,
  )
  assert.equal(payload.week, '2026-W49')
  assert.equal(payload.counts.finished, 2)
  assert.equal(payload.counts.new, 1)
  assert.equal(payload.counts.touched, 3)
  assert.equal(payload.counts.archived, 1)
    assert.ok(payload.done.some((entry) => entry.title === 'Archived thing' && entry.archived === true))
    // The summary's donut reads the board's own status counts.
    assert.deepEqual(payload.board, { total: 3, idea: 0, active: 2, paused: 0, done: 1 })
    // The summary names this week's new projects instead of only counting them.
    assert.equal(payload.newProjects.length, 1)
    assert.deepEqual(payload.newProjects[0], { title: 'Beta', group: 'Learn', date: '2026-12-01' })
    assert.equal(payload.active.length, 2)
  assert.equal(payload.active[0].title, 'Beta')
  assert.equal(payload.active[0].group, 'Learn')
})
await checkAsync('the this-week route answers with the live week', async () => {
  const response = await fetch(base + '/dsh-kanban/api/this-week')
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.ok, true)
  assert.match(payload.week, /^\d{4}-W\d{2}$/)
  assert.deepEqual(payload.done, [])
  assert.deepEqual(payload.active, [])
})
await checkAsync('the this-week route answers GET only', async () => {
  const response = await fetch(base + '/dsh-kanban/api/this-week', { method: 'POST' })
  assert.equal(response.status, 405)
})
await checkAsync('empty board reads as an empty board', async () => {
  const response = await fetch(base + '/dsh-kanban/api/board')
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.savedAt, null)
  assert.equal(payload.board.version, 2)
  assert.equal(payload.board.groups.length, 3)
  assert.deepEqual(payload.board.projects, [])
})
await checkAsync('posting the board normalizes and persists it', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', {
    version: 1,
    projects: [
      { id: 'ok-1', title: 'Alpha', notes: '# hi', status: 'done', createdAt: '2026-01-01T00:00:00.000Z' },
      { title: 'Missing id', notes: 'note', status: 'not-a-status' },
    ],
  })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.board.projects.length, 2)
  assert.equal(payload.board.projects[1].status, 'idea')
  assert.match(payload.board.projects[1].id, /^[0-9a-f-]{36}$/)
  const file = path.join(home, 'kanban', 'board.json')
  assert.ok(existsSync(file))
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(stored.projects[0].title, 'Alpha')
})
await checkAsync('a later read returns the persisted board', async () => {
  const payload = await (await fetch(base + '/dsh-kanban/api/board')).json()
  assert.equal(payload.board.projects.length, 2)
  assert.equal(payload.board.projects[0].title, 'Alpha')
})
await checkAsync('groups persist and are validated on write', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', {
    version: 2,
    groups: [
      { id: 'work', title: 'Work', maxColumns: 2 },
      { id: 'learn', title: 'Learn', maxColumns: 9 },
      { id: 'work', title: 'duplicate' },
      { id: 'bad id!', title: 'Bad', maxColumns: 2 },
    ],
    projects: [
      { id: 'g1', title: 'Grouped', group: 'learn' },
      { id: 'g2', title: 'Unknown group', group: 'missing' },
    ],
  })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.board.version, 2)
  assert.equal(payload.board.groups.length, 3)
  assert.equal('maxColumns' in payload.board.groups[1], false)
  assert.equal(payload.board.groups[0].id, 'work')
  assert.equal(payload.board.groups[1].id, 'learn')
  assert.match(payload.board.groups[2].id, /^g_[A-Za-z0-9-]+$/)
  assert.equal(payload.board.projects[0].group, 'learn')
  assert.equal(payload.board.projects[1].group, 'work')
  const stored = JSON.parse(readFileSync(path.join(home, 'kanban', 'board.json'), 'utf8'))
  assert.equal(stored.version, 2)
  assert.equal(stored.projects[0].group, 'learn')
  assert.equal(stored.groups[0].id, 'work')
})
await checkAsync('a version-1 board migrates on write', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', { version: 1, projects: [{ id: 'v1-project', title: 'V1 project', status: 'active' }] })
  const payload = await response.json()
  assert.equal(payload.board.version, 2)
  assert.equal(payload.board.groups.length, 3)
  assert.equal(payload.board.projects[0].group, 'others')
})
await checkAsync('list indentation is normalized to two spaces per level on write and read', async () => {
  const notes = '* a\n    * b\n        * c\n            * d'
  const expected = '* a\n  * b\n    * c\n      * d'
  const response = await jsonPost('/dsh-kanban/api/board', { version: 2, projects: [{ id: 'indent', title: 'Indent', notes }] })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.board.projects[0].notes, expected)
  const stored = JSON.parse(readFileSync(path.join(home, 'kanban', 'board.json'), 'utf8'))
  assert.equal(stored.projects[0].notes, expected)
  const read = await (await fetch(base + '/dsh-kanban/api/board')).json()
  assert.equal(read.board.projects[0].notes, expected)
})
await checkAsync('GET reports the stored timestamp used for mirror resolution', async () => {
  const first = await (await fetch(base + '/dsh-kanban/api/board')).json()
  assert.equal(typeof first.savedAt, 'string')
  await jsonPost('/dsh-kanban/api/board', { projects: [{ id: 'ts', title: 'TS' }] })
  const second = await (await fetch(base + '/dsh-kanban/api/board')).json()
  assert.equal(typeof second.savedAt, 'string')
  assert.ok(Date.parse(second.savedAt) >= Date.parse(first.savedAt))
})
await checkAsync('invalid JSON is a 400', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', '{ not json')
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error, 'invalid-json')
})
await checkAsync('a foreign Origin is forbidden', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', { projects: [] }, { origin: 'https://evil.example' })
  assert.equal(response.status, 403)
})
await checkAsync('the served Origin is allowed', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', { projects: [] }, { origin: `http://127.0.0.1:${port}` })
  assert.equal(response.status, 200)
})
await checkAsync('a loopback alias of the same port is allowed', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', { projects: [] }, { origin: `http://localhost:${port}` })
  assert.equal(response.status, 200)
})
await checkAsync('a loopback origin on another port is forbidden', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', { projects: [] }, { origin: `http://localhost:${port + 1}` })
  assert.equal(response.status, 403)
})
await checkAsync('a JSON null body is rejected instead of wiping the board', async () => {
  const response = await jsonPost('/dsh-kanban/api/board', 'null')
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error, 'invalid-board')
  assert.equal((await (await fetch(base + '/dsh-kanban/api/board')).json()).ok, true)
})
await checkAsync('unknown paths are 404 and unknown methods are 405', async () => {
  assert.equal((await fetch(base + '/dsh-kanban/api/nope')).status, 404)
  const response = await fetch(base + '/dsh-kanban/api/board', { method: 'DELETE' })
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'GET, HEAD, POST, PUT')
})
await checkAsync('a corrupt board file is backed up and recovered', async () => {
  const file = path.join(home, 'kanban', 'board.json')
  writeFileSync(file, '{ oops', 'utf8')
  const payload = await (await fetch(base + '/dsh-kanban/api/board')).json()
  assert.equal(payload.ok, true)
  assert.equal(payload.recovered, true)
  assert.deepEqual(payload.board.projects, [])
})
await checkAsync('oversized bodies are consistently rejected with 413', async () => {
  const big = JSON.stringify({ notes: 'x'.repeat(5 * 1024 * 1024) })
  for (let round = 0; round < 4; round += 1) {
    const response = await jsonPost('/dsh-kanban/api/board', big)
    assert.equal(response.status, 413, `round ${round} returned ${response.status}`)
  }
  // A rejected oversized request must not poison the route for later requests.
  assert.equal((await fetch(base + '/dsh-kanban/api/health')).status, 200)
})

// ---------------------------------------------------------------------------
// 8.5 Public community stats: month window, gh parsing, caching, route
// ---------------------------------------------------------------------------
console.log('\ncommunity contributions')
const githubModule = await import(pathToFileURL(path.join(root, 'lib/github.js')).href)

/** Drive a route handler with a minimal fake request/response. */
function callHandler(handler, url, method = 'GET') {
  const res = {
    headersSent: false,
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers ?? {}
      this.headersSent = true
    },
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value
    },
    end(body) {
      this.body = body === undefined ? '' : String(body)
    },
    destroy() {
      this.destroyed = true
    },
  }
  return handler({ url, method }, res).then(() => ({ status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) }))
}

const ghAuthoredRaw = {
  data: {
    viewer: { login: 'octocat', id: 'U_octocat' },
    authored: {
      nodes: [
        { __typename: 'PullRequest', createdAt: '2026-11-17T04:00:00Z', repository: { nameWithOwner: 'sgl-project/sglang' } },
        { __typename: 'Issue', createdAt: '2026-11-18T04:00:00Z', repository: { nameWithOwner: 'octocat/notes' } },
      ],
    },
  },
}
const ghReviewedRaw = {
  data: {
    reviewed: {
      nodes: [
        {
          repository: { nameWithOwner: 'sgl-project/sgl-kernel-npu' },
          reviews: {
            nodes: [
              { submittedAt: '2026-11-18T04:00:00Z', author: { login: 'octocat' } },
              { submittedAt: '2026-11-18T05:00:00Z', author: { login: 'someone-else' } },
            ],
          },
        },
      ],
    },
  },
}
const ghFlagsRaw = {
  data: {
    r0: { nameWithOwner: 'sgl-project/sglang', isPrivate: false, isFork: false, owner: { login: 'sgl-project' } },
    r1: { nameWithOwner: 'octocat/notes', isPrivate: false, isFork: false, owner: { login: 'octocat' } },
    r2: { nameWithOwner: 'sgl-project/sgl-kernel-npu', isPrivate: false, isFork: false, owner: { login: 'sgl-project' } },
  },
}
const ghHistoryRaw = {
  data: {
    r0: { defaultBranchRef: { target: { history: { nodes: [{ oid: 'a1', committedDate: '2026-11-16T10:00:00Z' }] } } } },
    r1: { defaultBranchRef: { target: { history: { nodes: [{ oid: 'b2', committedDate: '2026-11-16T11:00:00Z' }] } } } },
  },
}

/** A fake gh that answers each GraphQL query the community fetch sends. */
function fakeGh(counters = {}) {
  const bump = (key) => {
    counters[key] = (counters[key] ?? 0) + 1
    counters.calls = (counters.calls ?? 0) + 1
  }
  return async (args) => {
    if (args[1] !== 'graphql') throw new Error(`unexpected gh call: ${args.join(' ')}`)
    const query = String(args[3] ?? '')
    if (query.includes('authored: search')) {
      bump('authored')
      return { ok: true, stdout: JSON.stringify(ghAuthoredRaw) }
    }
    if (query.includes('reviewed: search')) {
      bump('reviewed')
      return { ok: true, stdout: JSON.stringify(ghReviewedRaw) }
    }
    if (query.includes('defaultBranchRef')) {
      bump('history')
      return { ok: true, stdout: JSON.stringify(ghHistoryRaw) }
    }
    bump('flags')
    return { ok: true, stdout: JSON.stringify(ghFlagsRaw) }
  }
}

check('ISO weeks resolve to Monday through Sunday', () => {
  const dates = githubModule.isoWeekDates('2026-W47')
  assert.equal(dates.start.toISOString().slice(0, 10), '2026-11-16')
  assert.equal(dates.end.toISOString().slice(0, 10), '2026-11-22')
  assert.equal(dates.start.getUTCDay(), 1)
  assert.equal(githubModule.isoWeekKey(dates.start), '2026-W47')
  assert.equal(githubModule.isoWeekDates('2026-W54'), null)
  assert.equal(githubModule.isoWeekDates('nope'), null)
  assert.equal(githubModule.isoWeekDates('2025-W53'), null)
  assert.equal(githubModule.isoWeekDates('2026-W53').start.toISOString().slice(0, 10), '2026-12-28')
})
check('the month window reaches three weeks back and one week ahead', () => {
  const november = githubModule.monthWindow('2026-W47')
  assert.equal(november.month, '2026-11')
  assert.equal(november.monthStart, '2026-11-01')
  assert.equal(november.monthEnd, '2026-11-30')
  assert.equal(november.start, '2026-10-05')
  assert.equal(november.end, '2026-12-13')
  // A week that starts in October but ends in November belongs to November.
  assert.equal(githubModule.monthWindow('2026-W45').month, '2026-11')
  // Its Monday decides the month only when the week is entirely in one.
  assert.equal(githubModule.monthWindow('2026-W44').month, '2026-10')
  assert.equal(githubModule.monthWindow('2026-W44').start, '2026-09-07')
  assert.equal(githubModule.monthWindow('2026-W44').end, '2026-11-08')
  assert.equal(githubModule.monthWindow('nope'), null)
})
check('heat levels follow the five-bucket scale', () => {
  assert.equal(githubModule.heatLevel(0, 10), 0)
  assert.equal(githubModule.heatLevel(2, 10), 1)
  assert.equal(githubModule.heatLevel(4, 10), 2)
  assert.equal(githubModule.heatLevel(7, 10), 3)
  assert.equal(githubModule.heatLevel(10, 10), 4)
  assert.equal(githubModule.heatLevel(3, 0), 1)
  assert.equal(githubModule.heatLevel(-1, 5), 0)
})
check('configured communities win; otherwise the defaults travel with auto-discovery', () => {
  const defaults = githubModule.communitySelection()
  assert.deepEqual(defaults.allowlist, ['sgl-project/sglang', 'sgl-project/sgl-kernel-npu'])
  assert.equal(defaults.auto, true)
  const configured = githubModule.communitySelection({ githubRepos: ['vllm-project/vllm', 'bad name', 42, 'a/b'] })
  assert.deepEqual(configured.allowlist, ['vllm-project/vllm', 'a/b'])
  assert.equal(configured.auto, false)
  // An explicit list is authoritative even when it only holds one entry.
  assert.equal(githubModule.communitySelection({ githubRepos: ['sgl-project/sglang'] }).allowlist.length, 1)
})
check('only public, non-fork, third-party repositories join the community list', () => {
  const flags = new Map([
    ['sgl-project/sglang', { isPrivate: false, isFork: false, owner: 'sgl-project' }],
    ['callgideon/sglang', { isPrivate: false, isFork: true, owner: 'callgideon' }],
    ['moirai-internal/sglang', { isPrivate: true, isFork: false, owner: 'moirai-internal' }],
    ['octocat/dsh-kanban', { isPrivate: false, isFork: false, owner: 'octocat' }],
  ])
  const auto = githubModule.selectCommunities({ login: 'octocat', allowlist: [], auto: true, flags })
  assert.deepEqual(auto, ['sgl-project/sglang'])
  const pinned = githubModule.selectCommunities({ login: 'octocat', allowlist: ['sgl-project/sgl-kernel-npu'], auto: false, flags })
  assert.deepEqual(pinned, ['sgl-project/sgl-kernel-npu'])
})
await checkAsync('fetchActivity runs the searches in parallel and reads commits per community', async () => {
  const counters = {}
  const activity = await githubModule.fetchActivity({
    from: '2026-10-19',
    to: '2026-12-13',
    allowlist: ['sgl-project/sglang', 'sgl-project/sgl-kernel-npu'],
    auto: true,
    run: fakeGh(counters),
  })
  assert.equal(activity.ok, true)
  assert.equal(activity.login, 'octocat')
  assert.equal(activity.events.prs.length, 1)
  assert.equal(activity.events.issues.length, 1)
  assert.equal(activity.events.reviews.length, 1, 'a review by someone else is not counted')
  assert.equal(activity.events.reviews[0].repo, 'sgl-project/sgl-kernel-npu')
  assert.equal(activity.events.commits.length, 2, 'commits come from the community repositories')
  assert.equal(activity.flags.get('sgl-project/sglang').isFork, false)
  assert.equal(counters.authored, 1)
  assert.equal(counters.reviewed, 1)
  assert.equal(counters.flags, 1, 'auto-discovery needed the flags of an unconfigured candidate')
  assert.equal(counters.history, 1)
})
await checkAsync('a configured-only selection skips the flags call', async () => {
  const counters = {}
  const activity = await githubModule.fetchActivity({
    from: '2026-10-19',
    to: '2026-12-13',
    allowlist: ['sgl-project/sglang', 'sgl-project/sgl-kernel-npu', 'octocat/notes'],
    auto: true,
    run: fakeGh(counters),
  })
  assert.equal(activity.ok, true)
  assert.equal(counters.flags ?? 0, 0, 'every candidate is configured, so nothing needs discovery')
})
await checkAsync('gh failures are classified for the whole activity fetch', async () => {
  const options = { from: '2026-10-19', to: '2026-12-13', allowlist: ['a/b'], auto: false }
  const missing = await githubModule.fetchActivity({ ...options, run: async () => ({ ok: false, error: 'gh-missing', detail: '' }) })
  assert.equal(missing.error, 'gh-missing')
  const unauthenticated = await githubModule.fetchActivity({ ...options, run: async () => ({ ok: false, error: 'gh-unauthenticated', detail: 'not logged in' }) })
  assert.equal(unauthenticated.error, 'gh-unauthenticated')
  const garbage = await githubModule.fetchActivity({ ...options, run: async () => ({ ok: true, stdout: 'not json' }) })
  assert.equal(garbage.error, 'gh-failed')
  const graphql = await githubModule.fetchActivity({ ...options, run: async () => ({ ok: true, stdout: JSON.stringify({ errors: [{ message: 'Could not resolve to a User' }] }) }) })
  assert.equal(graphql.error, 'gh-failed')
  const empty = await githubModule.fetchActivity({ ...options, run: async () => ({ ok: true, stdout: JSON.stringify({ data: { viewer: null } }) }) })
  assert.equal(empty.error, 'gh-failed')
})
check('the payload keeps the month totals, the four-week history and the communities', () => {
  const window = githubModule.monthWindow('2026-W47')
  const data = {
    login: 'octocat',
    events: {
      prs: [{ repo: 'sgl-project/sglang', date: '2026-11-17' }],
      issues: [],
      reviews: [{ repo: 'sgl-project/sgl-kernel-npu', date: '2026-11-18' }],
      commits: [
        { repo: 'sgl-project/sglang', date: '2026-11-16' },
        { repo: 'octocat/dsh-kanban', date: '2026-11-16' },
        { repo: 'sgl-project/sglang', date: '2026-10-20' },
      ],
    },
    flags: new Map([
      ['sgl-project/sglang', { isPrivate: false, isFork: false, owner: 'sgl-project' }],
      ['sgl-project/sgl-kernel-npu', { isPrivate: false, isFork: false, owner: 'sgl-project' }],
    ]),
  }
  const payload = githubModule.buildPayload(data, window, { allowlist: ['sgl-project/sglang'], auto: true })
  assert.equal(payload.ok, true)
  assert.equal(payload.month, '2026-11')
  // The chart compares this week with the three before it, newest first.
  assert.deepEqual(
    payload.history.map((entry) => entry.week),
    ['2026-W47', '2026-W46', '2026-W45', '2026-W44'],
  )
  assert.equal(payload.history[0].commits, 1)
  assert.equal(payload.history[0].pullRequests, 1)
  assert.equal(payload.history[0].reviews, 1)
  assert.equal(payload.history[0].contributions, 3)
  assert.equal(payload.history[1].contributions, 0)
  // The month totals drop the October commit and the user's own repository.
  assert.equal(payload.totals.contributions, 3)
  assert.equal(payload.totals.commits, 1)
  assert.equal(payload.totals.pullRequests, 1)
  assert.equal(payload.totals.reviews, 1)
  // The selected week only sees the week itself.
  assert.equal(payload.weekTotals.contributions, 3)
  assert.equal(payload.weekTotals.commits, 1)
  // Only communities with activity in the selected week get a row.
  assert.deepEqual(
    payload.communities.map((entry) => [entry.repo, entry.contributions]),
    [
      ['sgl-project/sglang', 2],
      ['sgl-project/sgl-kernel-npu', 1],
    ],
  )
  assert.equal(payload.days.length, 7)
  // The week strip is scaled to its own busiest day, so it always has a shape.
  assert.equal(payload.days[0].count, 1)
  assert.equal(payload.days[0].level, 4)
  assert.equal(payload.days[1].level, 4)
  assert.equal(payload.days[3].level, 0)
  assert.equal(payload.days[3].count, 0)
})
await checkAsync('the handler fetches a month once, dedupes and reuses it across weeks', async () => {
  const counters = {}
  const handler = githubModule.createGithubHandler({}, { githubCacheSeconds: 60 }, { run: fakeGh(counters) })
  const first = callHandler(handler, '/dsh-kanban/api/github?week=2026-W47')
  const second = callHandler(handler, '/dsh-kanban/api/github?week=2026-W47')
  const [left, right] = await Promise.all([first, second])
  assert.equal(left.body.ok, true)
  assert.equal(right.body.ok, true)
  assert.equal(left.body.month, '2026-11')
  assert.equal(left.body.history.length, 4)
  assert.equal(counters.authored, 1, 'two concurrent requests share one activity fetch')
  // A different week in the same month reuses the cached activity.
  const other = await callHandler(handler, '/dsh-kanban/api/github?week=2026-W48')
  assert.equal(other.body.ok, true)
  assert.equal(other.body.week, '2026-W48')
  assert.equal(counters.authored, 1)
})
await checkAsync('another month fetches again', async () => {
  const counters = {}
  const handler = githubModule.createGithubHandler({}, { githubCacheSeconds: 60 }, { run: fakeGh(counters) })
  await callHandler(handler, '/dsh-kanban/api/github?week=2026-W47')
  await callHandler(handler, '/dsh-kanban/api/github?week=2026-W44')
  assert.equal(counters.authored, 2)
})
await checkAsync('an unknown week falls back to the current week', async () => {
  const handler = githubModule.createGithubHandler({}, {}, { run: fakeGh() })
  const result = await callHandler(handler, '/dsh-kanban/api/github?week=2020-W99')
  assert.equal(result.body.week, githubModule.currentWeekKey())
  const method = await callHandler(handler, '/dsh-kanban/api/github', 'POST')
  assert.equal(method.status, 405)
  assert.equal(method.headers.allow, 'GET, HEAD')
})
await checkAsync('the github panel can be turned off', async () => {
  process.env.DSH_KANBAN_GITHUB = 'off'
  try {
    let called = false
    const handler = githubModule.createGithubHandler({}, {}, {
      run: async () => {
        called = true
        return { ok: true, stdout: '{}' }
      },
    })
    const result = await callHandler(handler, '/dsh-kanban/api/github')
    assert.deepEqual(result.body, { ok: false, error: 'disabled' })
    assert.equal(called, false)
    assert.equal(githubModule.githubEnabled({ github: false }), false)
  } finally {
    delete process.env.DSH_KANBAN_GITHUB
  }
})
await checkAsync('the GitHub route is wired and answers disabled without calling gh', async () => {
  process.env.DSH_KANBAN_GITHUB = 'off'
  try {
    const response = await fetch(base + '/dsh-kanban/api/github?week=2026-W47')
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: false, error: 'disabled' })
  } finally {
    delete process.env.DSH_KANBAN_GITHUB
  }
})

// ---------------------------------------------------------------------------
// 8.6 Linked pull requests: ref parsing, gh GraphQL, caching, route
// ---------------------------------------------------------------------------
console.log('\nlinked pull requests')
const prModule = await import(pathToFileURL(path.join(root, 'lib/pr.js')).href)

/** One complete GraphQL PullRequest node, as the strip's query asks for it. */
const prNodeFixture = (ref) => ({
  number: Number(ref.slice(ref.indexOf('#') + 1)),
  title: `PR ${ref}`,
  url: `https://github.com/${ref.replace('#', '/pull/')}`,
  state: 'OPEN',
  isDraft: false,
  createdAt: '2026-11-19T00:00:00Z',
  mergedAt: null,
  closedAt: null,
  additions: 10,
  deletions: 2,
  headRefName: 'feat/x',
  baseRefName: 'main',
  headRepository: { nameWithOwner: 'fork/repo' },
  reviewDecision: 'APPROVED',
  reviewThreads: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: 'c1' }, nodes: [{ isResolved: false }, { isResolved: true }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { totalCount: 1, nodes: [{ __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: null }] } } } }] },
})

/** A fake gh that answers the strip's aliased PR queries and thread pages. */
function fakePrGh(counters = {}, overrides = {}) {
  return async (args) => {
    if (args[1] !== 'graphql') throw new Error(`unexpected gh call: ${args.join(' ')}`)
    const query = String(args[3] ?? '')
    counters.calls = (counters.calls ?? 0) + 1
    if (query.includes('contexts(first: 100, after:')) {
      counters.checkPages = (counters.checkPages ?? 0) + 1
      return {
        ok: true,
        stdout: JSON.stringify({ data: { p0: { pullRequest: { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { totalCount: 133, pageInfo: { hasNextPage: false, endCursor: 'k2' }, nodes: [{ __typename: 'CheckRun', name: 'late-failure', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: null }] } } } }] } } } } }),
      }
    }
    if (query.includes('reviewThreads(first: 100, after:')) {
      counters.threadPages = (counters.threadPages ?? 0) + 1
      return {
        ok: true,
        stdout: JSON.stringify({ data: { p0: { pullRequest: { reviewThreads: { totalCount: 150, pageInfo: { hasNextPage: false, endCursor: 'c2' }, nodes: [{ isResolved: false }] } } } } }),
      }
    }
    counters.queries = (counters.queries ?? 0) + 1
    const data = {}
    for (const match of query.matchAll(/p(\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ pullRequest\(number: (\d+)\)/g)) {
      const ref = `${match[2]}/${match[3]}#${match[4]}`
      data[`p${match[1]}`] = { pullRequest: overrides.nodeFor ? overrides.nodeFor(ref) : prNodeFixture(ref) }
    }
    return { ok: true, stdout: JSON.stringify({ data }) }
  }
}

check('refs normalize from canonical spelling and github.com URLs', () => {
  assert.equal(prModule.parseRef('sgl-project/sglang#51016'), 'sgl-project/sglang#51016')
  assert.equal(prModule.parseRef('https://github.com/sgl-project/sgl-kernel-npu/pull/1054/changes'), 'sgl-project/sgl-kernel-npu#1054')
  assert.equal(prModule.parseRef(' a/b#007 '), 'a/b#7')
  assert.equal(prModule.parseRef('a/b'), null)
  assert.equal(prModule.parseRef('https://github.com/a/b/issues/3'), null)
  assert.deepEqual(prModule.parseRefsParam('a/b#1,a/b#1,c/d#2,bad'), ['a/b#1', 'c/d#2'])
  assert.equal(prModule.parseRefsParam(Array.from({ length: 80 }, (_, index) => `a/b#${index + 1}`).join(',')).length, 60)
})
check('the query aliases each ref and asks for the strip fields', () => {
  const query = prModule.prQuery(['a/b#1', 'c/d#2'])
  assert.match(query, /p0: repository\(owner: "a", name: "b"\) \{ pullRequest\(number: 1\)/)
  assert.match(query, /p1: repository\(owner: "c", name: "d"\) \{ pullRequest\(number: 2\)/)
  assert.match(query, /statusCheckRollup/)
  assert.match(query, /reviewThreads/)
  assert.match(query, /additions deletions/)
})
check('check rollups summarize to badge states with the failed names', () => {
  assert.deepEqual(prModule.summarizeChecks(null), { state: 'none', total: 0, failed: [] })
  const success = prModule.summarizeChecks({ state: 'SUCCESS', contexts: { totalCount: 3, nodes: [] } })
  assert.equal(success.state, 'success')
  assert.equal(success.total, 3)
  const failure = prModule.summarizeChecks({
    state: 'FAILURE',
    contexts: {
      totalCount: 4,
      nodes: [
        { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'u' },
        { __typename: 'CheckRun', name: 'ok', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { __typename: 'StatusContext', context: 'ci/old', state: 'ERROR', targetUrl: 'v' },
        { __typename: 'CheckRun', name: 'running', status: 'IN_PROGRESS', conclusion: null },
      ],
    },
  })
  assert.equal(failure.state, 'failure')
  assert.deepEqual(failure.failed.map((check) => check.name), ['lint', 'ci/old'])
  assert.equal(prModule.summarizeChecks({ state: 'PENDING', contexts: { totalCount: 1, nodes: [] } }).state, 'pending')
})
check('PR nodes map to the wire shape with states and branch links', () => {
  const node = prNodeFixture('a/b#5')
  const entry = prModule.readPrNode('a/b#5', node)
  assert.equal(entry.ok, true)
  assert.equal(entry.state, 'open')
  assert.equal(entry.branchUrl, 'https://github.com/fork/repo/tree/feat%2Fx')
  assert.equal(entry.unresolved, 1)
  assert.equal(entry.ci.state, 'success')
  assert.equal(prModule.readPrNode('a/b#5', { ...node, isDraft: true }).state, 'draft')
  assert.equal(prModule.readPrNode('a/b#5', { ...node, state: 'MERGED', mergedAt: '2026-11-21T00:00:00Z' }).state, 'merged')
  assert.equal(prModule.readPrNode('a/b#5', { ...node, state: 'CLOSED' }).state, 'closed')
  assert.deepEqual(prModule.readPrNode('a/b#5', null), { ref: 'a/b#5', ok: false, error: 'not-found' })
})
await checkAsync('fetchPrs chunks refs and pages long thread lists', async () => {
  const counters = {}
  const refs = Array.from({ length: 10 }, (_, index) => `a/b#${index + 1}`)
  const entries = await prModule.fetchPrs({ refs, run: fakePrGh(counters) })
  assert.equal(counters.queries, 2, 'ten refs cost two chunked gh calls')
  assert.equal(entries.size, 10)
  assert.equal(entries.get('a/b#1').ok, true)
  const counters2 = {}
  const paged = await prModule.fetchPrs({
    refs: ['a/b#9'],
    run: fakePrGh(counters2, {
      nodeFor: (ref) => ({
        ...prNodeFixture(ref),
        reviewThreads: { totalCount: 150, pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: Array.from({ length: 100 }, () => ({ isResolved: false })) },
      }),
    }),
  })
  assert.equal(counters2.threadPages, 1)
  assert.equal(paged.get('a/b#9').unresolved, 101)
  assert.equal('threadCursor' in paged.get('a/b#9'), false, 'the pagination cursor stays internal')
})
await checkAsync('failed checks past the first context page are still named', async () => {
  const counters = {}
  const entries = await prModule.fetchPrs({
    refs: ['a/b#7'],
    run: fakePrGh(counters, {
      nodeFor: (ref) => ({
        ...prNodeFixture(ref),
        commits: {
          nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { totalCount: 133, pageInfo: { hasNextPage: true, endCursor: 'k1' }, nodes: Array.from({ length: 100 }, (_, index) => ({ __typename: 'CheckRun', name: `ok-${index}`, status: 'COMPLETED', conclusion: 'SUCCESS' })) } } } }],
        },
      }),
    }),
  })
  assert.equal(counters.checkPages, 1)
  const entry = entries.get('a/b#7')
  assert.equal(entry.ci.state, 'failure')
  assert.deepEqual(entry.ci.failed.map((check) => check.name), ['late-failure'])
  assert.equal('ciContextsCursor' in entry, false, 'the pagination cursor stays internal')
})
await checkAsync('a missing repository only fails its own ref', async () => {
  const run = async () => ({
    ok: true,
    stdout: JSON.stringify({
      data: { p0: null, p1: { pullRequest: prNodeFixture('c/d#2') } },
      errors: [{ type: 'NOT_FOUND', path: ['p0'], message: 'Could not resolve to a Repository' }],
    }),
  })
  const entries = await prModule.fetchPrs({ refs: ['a/b#1', 'c/d#2'], run })
  assert.equal(entries.get('a/b#1').error, 'not-found')
  assert.equal(entries.get('c/d#2').ok, true)
})
await checkAsync('gh failures surface per ref', async () => {
  const entries = await prModule.fetchPrs({ refs: ['a/b#1'], run: async () => ({ ok: false, error: 'gh-missing', detail: '' }) })
  assert.equal(entries.get('a/b#1').error, 'gh-missing')
})
await checkAsync('the prs handler caches per ref, dedupes concurrent calls and honors force', async () => {
  const counters = {}
  const cacheFile = path.join(home, 'kanban', 'cache', 'prs-handler.json')
  rmSync(cacheFile, { force: true })
  const handler = prModule.createPrHandler({}, {}, { run: fakePrGh(counters), cacheFile })
  // `#` must be percent-encoded in a query string, exactly as the client sends it.
  const one = '/dsh-kanban/api/prs?refs=' + encodeURIComponent('a/b#1')
  const two = '/dsh-kanban/api/prs?refs=' + encodeURIComponent('a/b#1,c/d#2')
  const [first, second] = await Promise.all([callHandler(handler, one), callHandler(handler, one)])
  assert.equal(first.body.ok, true)
  assert.equal(first.body.prs[0].ref, 'a/b#1')
  assert.equal(second.body.prs[0].ok, true)
  assert.equal(counters.queries, 1, 'concurrent requests share one fetch')
  await callHandler(handler, one)
  assert.equal(counters.queries, 1, 'a fresh cache entry is reused')
  const forced = await callHandler(handler, one + '&force=1')
  assert.equal(counters.queries, 2, 'force bypasses the cache')
  assert.equal(forced.body.prs.length, 1)
  const mixed = await callHandler(handler, two)
  assert.equal(counters.queries, 3, 'only the missing ref is fetched')
  assert.deepEqual(mixed.body.prs.map((entry) => entry.ref), ['a/b#1', 'c/d#2'])
})
/** Write one cached PR reading, so a test can choose its age. */
const seedPrCache = (cacheFile, { ref = 'a/b#1', at, triedAt = at, title } = {}) => {
  const data = prModule.readPrNode(ref, prNodeFixture(ref))
  if (typeof title === 'string') data.title = title
  mkdirSync(path.dirname(cacheFile), { recursive: true })
  const entries = { [ref.toLowerCase()]: { at, triedAt, data } }
  writeFileSync(cacheFile, JSON.stringify({ version: 1, entries }), 'utf8')
  return data
}
/** Wait for a background pass by polling like the browser does (10ms ticks). */
const settlePrs = async (handler, url) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const next = await callHandler(handler, url)
    if (next.body.refreshing !== true) return next
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('the background refresh never settled')
}
await checkAsync('a cold page load is answered from the on-disk cache', async () => {
  const cacheFile = path.join(home, 'kanban', 'cache', 'prs-restart.json')
  rmSync(cacheFile, { force: true })
  const counters = {}
  const url = '/dsh-kanban/api/prs?refs=' + encodeURIComponent('a/b#1')
  const warmed = await callHandler(prModule.createPrHandler({}, {}, { run: fakePrGh(counters), cacheFile }), url)
  assert.equal(warmed.body.prs[0].ok, true)
  assert.equal(counters.queries, 1)
  assert.equal(existsSync(cacheFile), true, 'the first pass mirrors itself to disk')
  // A new host process starts with an empty memory cache; the file answers.
  const restarted = prModule.createPrHandler({}, {}, {
    cacheFile,
    run: async () => {
      throw new Error('gh must not run for a fresh disk entry')
    },
  })
  const cold = await callHandler(restarted, url)
  assert.equal(cold.body.prs[0].ok, true)
  assert.equal(cold.body.prs[0].title, 'PR a/b#1')
  assert.equal(cold.body.refreshing, false)
})
await checkAsync('a stale ref is served at once and refreshed behind the page', async () => {
  const cacheFile = path.join(home, 'kanban', 'cache', 'prs-stale.json')
  const old = Date.now() - 10 * 60 * 1000
  seedPrCache(cacheFile, { at: old, triedAt: old, title: 'old title' })
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const counters = {}
  const gatedRun = async (args, options) => {
    await gate
    return fakePrGh(counters)(args, options)
  }
  const handler = prModule.createPrHandler({}, {}, { run: gatedRun, cacheFile })
  const url = '/dsh-kanban/api/prs?refs=' + encodeURIComponent('a/b#1')
  const stale = await callHandler(handler, url)
  assert.equal(stale.body.prs[0].title, 'old title')
  assert.equal(stale.body.refreshing, true, 'the stale answer says a refresh is running')
  release()
  const settled = await settlePrs(handler, url)
  assert.equal(settled.body.prs[0].title, 'PR a/b#1')
  assert.equal(settled.body.refreshing, false)
})
await checkAsync('a failed background refresh keeps the last good status', async () => {
  const cacheFile = path.join(home, 'kanban', 'cache', 'prs-failure.json')
  const old = Date.now() - 10 * 60 * 1000
  seedPrCache(cacheFile, { at: old, triedAt: old, title: 'kept title' })
  const handler = prModule.createPrHandler({}, {}, {
    cacheFile,
    run: async () => {
      throw new Error('gh exploded')
    },
  })
  const url = '/dsh-kanban/api/prs?refs=' + encodeURIComponent('a/b#1')
  const stale = await callHandler(handler, url)
  assert.equal(stale.body.refreshing, true)
  const settled = await settlePrs(handler, url)
  assert.equal(settled.body.prs[0].ok, true)
  assert.equal(settled.body.prs[0].title, 'kept title')
  assert.equal(settled.body.refreshing, false, 'the cooldown stops a failing refresh from looping')
})
await checkAsync('a corrupt cache file is rebuilt instead of breaking the route', async () => {
  const cacheFile = path.join(home, 'kanban', 'cache', 'prs-corrupt.json')
  mkdirSync(path.dirname(cacheFile), { recursive: true })
  writeFileSync(cacheFile, '{not json', 'utf8')
  const counters = {}
  const handler = prModule.createPrHandler({}, {}, { run: fakePrGh(counters), cacheFile })
  const first = await callHandler(handler, '/dsh-kanban/api/prs?refs=' + encodeURIComponent('a/b#1'))
  assert.equal(first.body.prs[0].ok, true)
  assert.equal(counters.queries, 1)
})
await checkAsync('prCacheSeconds: 0 keeps every request live', async () => {
  const cacheFile = path.join(home, 'kanban', 'cache', 'prs-nocache.json')
  rmSync(cacheFile, { force: true })
  const counters = {}
  const handler = prModule.createPrHandler({}, { prCacheSeconds: 0 }, { run: fakePrGh(counters), cacheFile })
  const url = '/dsh-kanban/api/prs?refs=' + encodeURIComponent('a/b#1')
  await callHandler(handler, url)
  const second = await callHandler(handler, url)
  assert.equal(second.body.refreshing, false)
  assert.equal(counters.queries, 2, 'a zero TTL never answers from the cache')
})
await checkAsync('the prs route validates method, refs and the github switch', async () => {
  const handler = prModule.createPrHandler({}, {}, { run: async () => { throw new Error('must not call gh') } })
  const empty = await callHandler(handler, '/dsh-kanban/api/prs')
  assert.deepEqual(empty.body.prs, [])
  const invalid = await callHandler(handler, '/dsh-kanban/api/prs?refs=not-a-ref')
  assert.deepEqual(invalid.body.prs, [])
  const method = await callHandler(handler, '/dsh-kanban/api/prs?refs=a/b#1', 'POST')
  assert.equal(method.status, 405)
  assert.equal(method.headers.allow, 'GET, HEAD')
  process.env.DSH_KANBAN_GITHUB = 'off'
  try {
    const off = await callHandler(handler, '/dsh-kanban/api/prs?refs=a/b#1')
    assert.deepEqual(off.body, { ok: false, error: 'disabled' })
  } finally {
    delete process.env.DSH_KANBAN_GITHUB
  }
})
await checkAsync('the prs route is wired into the board server', async () => {
  const empty = await (await fetch(base + '/dsh-kanban/api/prs')).json()
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.prs, [])
  process.env.DSH_KANBAN_GITHUB = 'off'
  try {
    const off = await (await fetch(base + '/dsh-kanban/api/prs?refs=a/b#1')).json()
    assert.deepEqual(off, { ok: false, error: 'disabled' })
  } finally {
    delete process.env.DSH_KANBAN_GITHUB
  }
})

// ---------------------------------------------------------------------------
// 9. Tidy-up of finished projects into weekly records
// ---------------------------------------------------------------------------
const {
  runTidySweep,
  isoWeekKey,
  staleDoneProjects,
  normalizeAutomationState,
  automationEnabled,
  archiveEntryMarkdown,
  DONE_RETENTION_HOURS,
} = host
const kanbanHome = path.join(home, 'kanban')
const boardFile = path.join(kanbanHome, 'board.json')
const stateFile = path.join(kanbanHome, 'automation.json')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const isoAt = (date) => date.toISOString()
const writeBoardFixture = (projects) => {
  mkdirSync(kanbanHome, { recursive: true })
  writeFileSync(boardFile, JSON.stringify({ version: 2, groups: [{ id: 'work', title: 'Work' }], projects }), 'utf8')
}
const readBoardFixture = () => JSON.parse(readFileSync(boardFile, 'utf8'))
const markerCount = (text) => (text.match(/<!-- dsh-kanban:project id=/g) ?? []).length

check('ISO weeks are computed on local calendar dates', () => {
  assert.equal(isoWeekKey(new Date(2026, 10, 6)), '2026-W45')
  assert.equal(isoWeekKey(new Date(2025, 11, 29)), '2026-W01') // Monday of ISO week 1
  assert.equal(isoWeekKey(new Date(2027, 0, 3)), '2026-W53') // Sunday of the last ISO week
})
check('staleDoneProjects keeps done projects for the 48-hour window', () => {
  assert.equal(DONE_RETENTION_HOURS, 48)
  const now = new Date(2026, 10, 6, 12, 0, 0)
  const hoursAgo = (hours) => isoAt(new Date(now.getTime() - hours * HOUR))
  const projects = [
    { id: 'exact', status: 'done', updatedAt: hoursAgo(48) },
    { id: 'old', status: 'done', updatedAt: hoursAgo(9 * 24) },
    { id: 'fresh', status: 'done', updatedAt: hoursAgo(47) },
    { id: 'active', status: 'active', updatedAt: hoursAgo(9 * 24) },
    { id: 'broken', status: 'done', updatedAt: 'not-a-date' },
  ]
  assert.deepEqual(staleDoneProjects({ projects }, now).map((project) => project.id), ['exact', 'old'])
  assert.equal(staleDoneProjects({ projects }, now, 30 * 24).length, 0)
})
check('archive entries preserve the last edit time and the content', () => {
  const text = archiveEntryMarkdown(
    {
      id: 'a1',
      title: 'Title\nwith  spaces',
      notes: 'body text',
      status: 'done',
      group: 'work',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-02T00:00:00.000Z',
    },
    '2026-11-06T00:00:00.000Z',
  )
  assert.match(text, /^<!-- dsh-kanban:project id=a1 -->/)
  assert.match(text, /## Title with spaces/)
  assert.ok(text.includes('- Last edited: 2026-11-02T00:00:00.000Z'))
  assert.match(text, /\nbody text\n$/)
})
check('normalizeAutomationState drops invalid state instead of throwing', () => {
  const state = normalizeAutomationState({
    lastSweepAt: 'yesterday',
    archived: [
      { id: 'ok', at: '2026-11-01T00:00:00.000Z' },
      { id: 'ok', at: '2026-11-02T00:00:00.000Z' },
      { id: 'bad id!', at: '2026-11-01T00:00:00.000Z' },
      { id: 'no-time' },
      null,
    ],
  })
  assert.equal(state.lastSweepAt, null)
  assert.deepEqual(state.archived, [{ id: 'ok', at: '2026-11-01T00:00:00.000Z' }])
  assert.equal(normalizeAutomationState(null).archived.length, 0)
  assert.equal(
    normalizeAutomationState({ lastSweepAt: '2026-11-06T04:00:00.000Z' }).lastSweepAt,
    '2026-11-06T04:00:00.000Z',
  )
})
check('DSH_KANBAN_AUTOMATION=off disables the tidy-up', () => {
  assert.equal(automationEnabled({}), true)
  assert.equal(automationEnabled({ DSH_KANBAN_AUTOMATION: 'on' }), true)
  for (const value of ['off', '0', 'false', 'disabled', ' OFF ']) {
    assert.equal(automationEnabled({ DSH_KANBAN_AUTOMATION: value }), false)
  }
})
await checkAsync('a sweep moves stale done projects into the week record', async () => {
  const now = new Date(2026, 10, 6, 12, 0, 0)
  const hoursAgo = (hours) => isoAt(new Date(now.getTime() - hours * HOUR))
  const notes = '## Result\n\n- [x] shipped\n\nPlus a **paragraph**.'
  writeBoardFixture([
    { id: 'stale-done', title: 'Stale done', notes, status: 'done', group: 'work', createdAt: hoursAgo(12 * 24), updatedAt: hoursAgo(50) },
    { id: 'fresh-done', title: 'Fresh done', notes: 'recent', status: 'done', group: 'work', createdAt: hoursAgo(12 * 24), updatedAt: hoursAgo(44) },
    { id: 'stale-active', title: 'Stale active', notes: '', status: 'active', group: 'work', createdAt: hoursAgo(12 * 24), updatedAt: hoursAgo(10 * 24) },
  ])
  const result = await runTidySweep(boardFile, { now })
  assert.equal(result.ran, true)
  assert.equal(result.archived, 1)
  assert.equal(result.weekKey, '2026-W45')
  assert.equal(result.archiveFile, path.join(kanbanHome, 'archive', '2026-W45.md'))
  assert.deepEqual(readBoardFixture().projects.map((project) => project.id), ['fresh-done', 'stale-active'])
  const record = readFileSync(result.archiveFile, 'utf8')
  assert.match(record, /^# Done projects cleared — 2026-W45/)
  assert.match(record, /<!-- dsh-kanban:project id=stale-done -->/)
  assert.match(record, /## Stale done/)
  assert.ok(record.includes(`- Last edited: ${hoursAgo(50)}`))
  assert.ok(record.includes(`- Created: ${hoursAgo(12 * 24)}`))
  assert.match(record, /- \[x\] shipped/)
  assert.match(record, /Plus a \*\*paragraph\*\*\./)
  const state = JSON.parse(readFileSync(stateFile, 'utf8'))
  assert.equal(state.lastSweepAt, now.toISOString())
  assert.deepEqual(state.archived.map((entry) => entry.id), ['stale-done'])
})
await checkAsync('a second run inside the one-hour gap is a no-op', async () => {
  const again = await runTidySweep(boardFile, { now: new Date(2026, 10, 6, 12, 30, 0) })
  assert.equal(again.ran, false)
  assert.equal(again.archived, 0)
  assert.equal(markerCount(readFileSync(path.join(kanbanHome, 'archive', '2026-W45.md'), 'utf8')), 1)
})
await checkAsync('a run after the gap sweeps again but records nothing twice', async () => {
  const later = await runTidySweep(boardFile, { now: new Date(2026, 10, 6, 13, 30, 0) })
  assert.equal(later.ran, true)
  assert.equal(later.archived, 0)
  assert.equal(markerCount(readFileSync(path.join(kanbanHome, 'archive', '2026-W45.md'), 'utf8')), 1)
})
await checkAsync('a later day appends to the same weekly record', async () => {
  const now = new Date(2026, 10, 7, 9, 0, 0)
  const at = (days) => isoAt(new Date(now.getTime() - days * DAY))
  writeBoardFixture([
    { id: 'fresh-done', title: 'Fresh done', notes: 'recent', status: 'done', group: 'work', createdAt: at(2), updatedAt: at(1) },
    { id: 'stale-two', title: 'Second stale', notes: 'second', status: 'done', group: 'work', createdAt: at(8), updatedAt: at(4) },
  ])
  const result = await runTidySweep(boardFile, { now })
  assert.equal(result.ran, true)
  assert.equal(result.archived, 1)
  assert.equal(result.weekKey, '2026-W45')
  const record = readFileSync(result.archiveFile, 'utf8')
  assert.equal(markerCount(record), 2)
  assert.match(record, /## Second stale/)
})
await checkAsync('an already-recorded project is still cleared and never duplicated', async () => {
  const now = new Date(2026, 10, 8, 9, 0, 0)
  const at = (days) => isoAt(new Date(now.getTime() - days * DAY))
  // Simulate a crash after the record was written but before the board was saved.
  writeBoardFixture([
    { id: 'fresh-done', title: 'Fresh done', notes: 'recent', status: 'done', group: 'work', createdAt: at(2), updatedAt: at(1) },
    { id: 'stale-done', title: 'Stale done', notes: '## Result\n\n- [x] shipped', status: 'done', group: 'work', createdAt: at(14), updatedAt: at(6) },
  ])
  const result = await runTidySweep(boardFile, { now })
  assert.equal(result.archived, 0)
  assert.equal(readBoardFixture().projects.some((project) => project.id === 'stale-done'), false)
  assert.equal(markerCount(readFileSync(path.join(kanbanHome, 'archive', '2026-W45.md'), 'utf8')), 2)
})
await checkAsync('an open page cannot write an archived project back', async () => {
  const now = new Date(2026, 10, 8, 10, 0, 0)
  const at = (days) => isoAt(new Date(now.getTime() - days * DAY))
  writeBoardFixture([
    { id: 'fresh-done', title: 'Fresh done', notes: 'recent', status: 'done', group: 'work', createdAt: at(2), updatedAt: at(1) },
    { id: 'stale-done', title: 'Stale done', notes: 'resurrected by an old page', status: 'done', group: 'work', createdAt: at(14), updatedAt: at(6) },
  ])
  const response = await jsonPost('/dsh-kanban/api/board', readBoardFixture())
  const result = await response.json()
  assert.equal(result.ok, true)
  assert.equal(result.archived, 1)
  assert.deepEqual(result.board.projects.map((project) => project.id), ['fresh-done'])
  assert.equal(readBoardFixture().projects.some((project) => project.id === 'stale-done'), false)
})
await checkAsync('opening the board catches up on a missed sweep', async () => {
  const now = new Date()
  const at = (days) => isoAt(new Date(now.getTime() - days * DAY))
  // Pretend the host slept through the window: the run timestamp is stale, and
  // a project went done long enough ago to be cleared.
  const state = JSON.parse(readFileSync(stateFile, 'utf8'))
  state.lastSweepAt = '2000-01-01T00:00:00.000Z'
  writeFileSync(stateFile, JSON.stringify(state), 'utf8')
  writeBoardFixture([
    { id: 'missed-done', title: 'Missed done', notes: 'missed record', status: 'done', group: 'work', createdAt: at(9), updatedAt: at(5) },
    { id: 'fresh-done', title: 'Fresh done', notes: '', status: 'done', group: 'work', createdAt: at(9), updatedAt: at(0) },
  ])
  process.env.DSH_KANBAN_AUTOMATION = 'on'
  try {
    const payload = await (await fetch(base + '/dsh-kanban/api/board')).json()
    assert.equal(payload.ok, true)
    assert.deepEqual(payload.board.projects.map((project) => project.id), ['fresh-done'])
  } finally {
    process.env.DSH_KANBAN_AUTOMATION = 'off'
  }
  const archiveDir = path.join(kanbanHome, 'archive')
  const records = readdirSync(archiveDir)
    .map((name) => readFileSync(path.join(archiveDir, name), 'utf8'))
    .join('\n')
  assert.match(records, /<!-- dsh-kanban:project id=missed-done -->/)
  assert.notEqual(JSON.parse(readFileSync(stateFile, 'utf8')).lastSweepAt, '2000-01-01T00:00:00.000Z')
})

// ---------------------------------------------------------------------------
// 8.5 Reveal the weekly report location
// ---------------------------------------------------------------------------
console.log('\nopen report location')
const weeklyHost = await import(pathToFileURL(path.join(root, 'lib', 'weekly.js')).href)
const weeklyWorkspace = path.join(root, '.tmp', 'weekly-workspace')
rmSync(weeklyWorkspace, { recursive: true, force: true })
mkdirSync(path.join(weeklyWorkspace, 'weekly'), { recursive: true })
writeFileSync(path.join(weeklyWorkspace, 'weekly', '2026-W45.md'), '# placeholder\n', 'utf8')
writeFileSync(path.join(weeklyWorkspace, 'weekly', '2026-W46.md'), '# placeholder\n', 'utf8')
check('the snapshot parser keeps the work behind the counts', () => {
  const markdown = [
    '# Weekly kanban snapshot — 2026-W48 (2026-11-23 → 2026-11-29)',
    '',
    'Generated 2026-11-30 08:01 Asia/Shanghai.',
    '',
    '## At a glance',
    '- **Board:** 9 projects — 1 idea · 2 active · 4 paused · 2 done',
    '- **Touched this week:** 5 projects',
    '- **Finished this week:** 3',
    '',
    '## Finished',
    '- **权重问题fix** — last edited 2026-11-27; [x] 待合入',
    '',
    '## In progress',
    '- **RP4 W8A8C8量化** — Work; last edited 2026-11-28; [x] INT8 index 量化验证通过; [ ] sglang PR合入; pr: sglang#53662, sgl-kernel-npu#1054, #1109',
    '- **GLM5.1 用例看护** — Work; last edited 2026-11-16; [ ] 重跑 128K 用例',
    '',
    '## Ideas & paused',
    '- **KDA** — paused; last edited 2026-11-13',
    '- **Prefill MTP问题** — idea; last edited 2026-11-13',
    '',
    '## Week over week',
    'Compared with 2026-W47 this was a quiet closing week:',
    'no new projects arrived.',
    '',
    '## Looking ahead',
    '- **RP4 W8A8C8量化:** only sglang PR合入 remains — push it through review.',
    '- **权重问题fix:** confirm the PR merged.',
    '',
  ].join('\n')
  const parsed = weeklyHost.parseSnapshot(markdown)
  assert.equal(parsed.week, '2026-W48')
  assert.equal(parsed.inProgress.length, 2)
  assert.deepEqual(
    parsed.inProgress[0].tasks.map((task) => [task.done, task.text]),
    [
      [true, 'INT8 index 量化验证通过'],
      [false, 'sglang PR合入'],
    ],
  )
  assert.deepEqual(parsed.inProgress[0].refs, ['sglang#53662', 'sgl-kernel-npu#1054', '#1109'])
  assert.equal(parsed.inProgress[0].group, 'Work')
  assert.equal(parsed.inProgress[1].tasks.length, 1)
  assert.deepEqual(
    parsed.inProgress.map((entry) => entry.title),
    ['RP4 W8A8C8量化', 'GLM5.1 用例看护'],
  )
  // The prose sections are no longer part of the payload.
  assert.equal(parsed.weekOverWeek, undefined)
  assert.equal(parsed.lookingAhead, undefined)
  assert.deepEqual(parsed.ideasPaused.map((entry) => entry.title), ['KDA', 'Prefill MTP问题'])
})
check('adjacent snapshots recover every new project name', () => {
  const previous = {
    finished: [],
    inProgress: [{ title: 'Old active', date: '2026-11-20' }],
    ideasPaused: [{ title: 'Old idea', date: '2026-11-13' }],
  }
  const current = {
    start: '2026-11-30',
    end: '2026-12-06',
    counts: { new: 2 },
    finished: [
      { title: 'New finished', date: '2026-12-04' },
      { title: 'Old active', date: '2026-12-01' },
    ],
    inProgress: [{ title: 'New active', date: '2026-12-03' }],
    ideasPaused: [{ title: 'Old idea', date: '2026-12-02' }],
  }
  assert.deepEqual(weeklyHost.deriveNewProjects(current, previous).map((entry) => entry.title), ['New finished', 'New active'])
})
check('uncertain new-project recovery keeps the count fallback', () => {
  const current = {
    start: '2026-11-30',
    end: '2026-12-06',
    counts: { new: 2 },
    finished: [{ title: 'Only one known name', date: '2026-12-04' }],
    inProgress: [],
    ideasPaused: [],
  }
  assert.deepEqual(weeklyHost.deriveNewProjects(current, { finished: [], inProgress: [], ideasPaused: [] }), [])
})
check('a snapshot without the extra sections stays readable', () => {
  const parsed = weeklyHost.parseSnapshot(
    '# Weekly kanban snapshot — 2026-W45 (2026-11-02 → 2026-11-08)\n\n## At a glance\n- **Board:** 4 projects — 0 idea · 2 active · 1 paused · 1 done\n',
  )
  assert.equal(parsed.inProgress.length, 0)
  assert.equal(parsed.weekOverWeek, undefined)
})
const revealCalls = []
const fakeRevealRun = (command, args, callback) => {
  revealCalls.push({ command, args })
  callback(null)
}

check('reveal commands select the file per platform', () => {
  assert.deepEqual(weeklyHost.revealCommand('C:\\repo\\weekly\\2026-W46.md', 'win32'), {
    command: 'explorer.exe',
    args: ['/select,C:\\repo\\weekly\\2026-W46.md'],
  })
  assert.deepEqual(weeklyHost.revealCommand('/repo/weekly/2026-W46.md', 'darwin'), {
    command: 'open',
    args: ['-R', '/repo/weekly/2026-W46.md'],
  })
  assert.deepEqual(weeklyHost.revealCommand('/repo/weekly/2026-W46.md', 'linux'), {
    command: 'xdg-open',
    args: ['/repo/weekly'],
  })
})
check('the reveal command is spawned visible', () => {
  // windowsHide would hand Explorer a hidden startup state, so the window
  // would open without appearing.
  assert.equal(weeklyHost.revealExecOptions().windowsHide, false)
})
check('revealing a file runs the command once', async () => {
  const calls = []
  const result = await weeklyHost.revealFile('/repo/weekly/2026-W46.md', {
    platform: 'win32',
    run: (command, args, callback) => {
      calls.push({ command, args })
      callback(null)
    },
  })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(calls, [{ command: 'explorer.exe', args: ['/select,/repo/weekly/2026-W46.md'] }])
})
check('explorer exit code 1 still counts as opened', async () => {
  const result = await weeklyHost.revealFile('/repo/weekly/2026-W46.md', {
    platform: 'win32',
    run: (command, args, callback) => callback(Object.assign(new Error('exit 1'), { code: 1 })),
  })
  assert.deepEqual(result, { ok: true })
})
check('a missing reveal binary reports a spawn failure', async () => {
  const result = await weeklyHost.revealFile('/repo/weekly/2026-W46.md', {
    platform: 'linux',
    run: (command, args, callback) => callback(Object.assign(new Error('spawn failed'), { code: 'ENOENT' })),
  })
  assert.deepEqual(result, { ok: false, error: 'spawn-failed' })
})
check('the weekly snapshot is located inside the configured workspace', async () => {
  const located = await weeklyHost.locateWeeklySnapshot(hostCtx, { workspace: weeklyWorkspace }, '2026-W46')
  assert.equal(located.ok, true)
  assert.equal(located.file, path.join(weeklyWorkspace, 'weekly', '2026-W46.md'))
  assert.deepEqual(await weeklyHost.locateWeeklySnapshot(hostCtx, { workspace: weeklyWorkspace }, '2026-W01'), {
    ok: false,
    error: 'not-found',
  })
})
await checkAsync('DSH 0.4.0 workspaceRegistry resolves weekly snapshots via environments.mainDirectory', async () => {
  const v4Root = path.join(root, '.tmp', 'weekly-v4-main')
  rmSync(v4Root, { recursive: true, force: true })
  try {
    mkdirSync(path.join(v4Root, 'weekly'), { recursive: true })
    writeFileSync(path.join(v4Root, 'weekly', '2026-W50.md'), '# placeholder\n', 'utf8')
    const registry = {
      list: () => [{ id: 'ws-v4', defaultEnvironmentId: 'env-v4' }],
      environments: {
        mainDirectory: (id) => (id === 'env-v4' ? v4Root : undefined),
        get: () => undefined,
      },
    }
    const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
    const located = await weeklyHost.locateWeeklySnapshot(ctx, {}, '2026-W50')
    assert.deepEqual(located, { ok: true, file: path.join(v4Root, 'weekly', '2026-W50.md') })
  } finally {
    rmSync(v4Root, { recursive: true, force: true })
  }
})
await checkAsync('DSH 0.4.0 multi-directory environment discovers weekly snapshots in secondary dir resources', async () => {
  const primaryDir = path.join(root, '.tmp', 'weekly-v4-primary')
  const secondaryDir = path.join(root, '.tmp', 'weekly-v4-secondary')
  rmSync(primaryDir, { recursive: true, force: true })
  rmSync(secondaryDir, { recursive: true, force: true })
  try {
    mkdirSync(primaryDir, { recursive: true })
    mkdirSync(path.join(secondaryDir, 'weekly'), { recursive: true })
    writeFileSync(path.join(secondaryDir, 'weekly', '2026-W51.md'), '# placeholder\n', 'utf8')
    const registry = {
      list: () => [{ id: 'ws-multi', defaultEnvironmentId: 'env-multi' }],
      environments: {
        mainDirectory: (id) => (id === 'env-multi' ? primaryDir : undefined),
        get: (id) => (id === 'env-multi'
          ? {
              id: 'env-multi',
              resources: [
                { kind: 'dir', path: primaryDir },
                { kind: 'other', path: secondaryDir },
                { kind: 'dir', path: secondaryDir },
              ],
            }
          : undefined),
      },
    }
    const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
    const located = await weeklyHost.locateWeeklySnapshot(ctx, {}, '2026-W51')
    assert.deepEqual(located, { ok: true, file: path.join(secondaryDir, 'weekly', '2026-W51.md') })
  } finally {
    rmSync(primaryDir, { recursive: true, force: true })
    rmSync(secondaryDir, { recursive: true, force: true })
  }
})
await checkAsync('a throwing environments.mainDirectory on one workspace does not block later workspaces', async () => {
  const goodDir = path.join(root, '.tmp', 'weekly-v4-resilient')
  rmSync(goodDir, { recursive: true, force: true })
  try {
    mkdirSync(path.join(goodDir, 'weekly'), { recursive: true })
    writeFileSync(path.join(goodDir, 'weekly', '2026-W52.md'), '# placeholder\n', 'utf8')
    const registry = {
      list: () => [
        { id: 'ws-broken', defaultEnvironmentId: 'env-missing' },
        { id: 'ws-good', defaultEnvironmentId: 'env-good' },
      ],
      environments: {
        mainDirectory: (id) => {
          if (id === 'env-missing') throw new Error('EnvironmentUnknownError')
          return goodDir
        },
        get: (id) => {
          if (id === 'env-missing') throw new Error('EnvironmentUnknownError')
          return undefined
        },
      },
    }
    const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
    const located = await weeklyHost.locateWeeklySnapshot(ctx, {}, '2026-W52')
    assert.deepEqual(located, { ok: true, file: path.join(goodDir, 'weekly', '2026-W52.md') })
  } finally {
    rmSync(goodDir, { recursive: true, force: true })
  }
})
await checkAsync('legacy DSH 0.3.x workspaceRegistry falls back to workspace.path', async () => {
  const legacyDir = path.join(root, '.tmp', 'weekly-v3-legacy')
  rmSync(legacyDir, { recursive: true, force: true })
  try {
    mkdirSync(path.join(legacyDir, 'weekly'), { recursive: true })
    writeFileSync(path.join(legacyDir, 'weekly', '2026-W49.md'), '# placeholder\n', 'utf8')
    const registry = {
      list: () => [{ id: 'ws-v3', path: legacyDir }],
    }
    const ctx = { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
    const located = await weeklyHost.locateWeeklySnapshot(ctx, {}, '2026-W49')
    assert.deepEqual(located, { ok: true, file: path.join(legacyDir, 'weekly', '2026-W49.md') })
  } finally {
    rmSync(legacyDir, { recursive: true, force: true })
  }
})

const revealServer = http.createServer(
  host.createHandler(hostCtx, path.join(home, 'kanban', 'board.json'), { workspace: weeklyWorkspace }, {
    reveal: { platform: 'win32', run: fakeRevealRun },
  }),
)
await new Promise((resolve) => revealServer.listen(0, '127.0.0.1', resolve))
const revealBase = 'http://127.0.0.1:' + revealServer.address().port
await checkAsync('the reveal route opens the requested week', async () => {
  const response = await fetch(revealBase + '/dsh-kanban/api/reveal', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ week: '2026-W46' }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.equal(revealCalls.length, 1)
  assert.deepEqual(revealCalls[0], {
    command: 'explorer.exe',
    args: ['/select,' + path.join(weeklyWorkspace, 'weekly', '2026-W46.md')],
  })
})
await checkAsync('an unknown week cannot open anything', async () => {
  const before = revealCalls.length
  const response = await fetch(revealBase + '/dsh-kanban/api/reveal', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ week: '2020-W01' }),
  })
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { ok: false, error: 'not-found' })
  assert.equal(revealCalls.length, before)
})
await checkAsync('the reveal route answers POST only', async () => {
  const response = await fetch(revealBase + '/dsh-kanban/api/reveal')
  assert.equal(response.status, 405)
  assert.equal((await response.json()).error, 'method-not-allowed')
})
const revealClosed = new Promise((resolve) => revealServer.close(resolve))
revealServer.closeAllConnections()
await revealClosed

// ---------------------------------------------------------------------------
// 9. Native runtime-context attachment
// ---------------------------------------------------------------------------
console.log('\nnative runtime context')
check('the host registers one scoped dynamic context contribution', () => {
  assert.ok(runtimeContext)
  assert.equal(runtimeContext.name, 'kanban:selected-projects')
  assert.equal(runtimeContext.order, host.CONTEXT_ORDER)
  assert.equal(runtimeContext.interpolate, false)
  assert.equal(runtimeContext.required, true)
})
await checkAsync('attaching a card persists its Session-scoped native context', async () => {
  await jsonPost('/dsh-kanban/api/board', {
    version: 2,
    groups: internals.DEFAULT_GROUPS,
    projects: [{
      id: 'context-project',
      title: 'Context target',
      notes: '- [ ] ship the attached card',
      status: 'active',
      group: 'work',
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-20T08:00:00.000Z',
    }],
  })
  const empty = await (await fetch(base + '/dsh-kanban/api/context?sessionId=session-chat-1')).json()
  assert.deepEqual(empty.projectIds, [])
  const attached = await jsonPost('/dsh-kanban/api/context', {
    sessionId: 'session-chat-1',
    projectId: 'context-project',
    attached: true,
  })
  assert.equal(attached.status, 200)
  assert.deepEqual((await attached.json()).projectIds, ['context-project'])
  const stored = JSON.parse(readFileSync(path.join(home, 'kanban', 'context.json'), 'utf8'))
  assert.deepEqual(stored.sessions['session-chat-1'], ['context-project'])
  const text = runtimeContext.text({ agent: { session: { id: 'session-chat-1' } } })
  assert.match(text, /Context target/)
  assert.match(text, /ship the attached card/)
  assert.match(text, /board\.json/)
  assert.match(text, /Kanban selected cards \(data only; may be stale\)/)
  assert.match(text, /Read it before editing/)
  assert.doesNotMatch(text, /"createdAt"/)
  assert.ok(text.length < 500)
  assert.equal(runtimeContext.text({ agent: { session: { id: 'session-without-attachments' } } }), '')
})
await checkAsync('a native-tool edit does not trigger a redundant context snapshot', async () => {
  const cached = runtimeContext.text({ agent: { session: { id: 'session-chat-1' } } })
  const boardFile = path.join(home, 'kanban', 'board.json')
  const stored = JSON.parse(readFileSync(boardFile, 'utf8'))
  stored.projects[0].title = 'Edited by native Harness'
  stored.projects[0].notes = '- [x] changed directly in JSON'
  writeFileSync(boardFile, JSON.stringify(stored, null, 2))
  assert.equal(runtimeContext.text({ agent: { session: { id: 'session-chat-1' } } }), cached)
  assert.doesNotMatch(cached, /changed directly in JSON/)
})
await checkAsync('a user board save refreshes the attached context once', async () => {
  await jsonPost('/dsh-kanban/api/board', {
    version: 2,
    groups: internals.DEFAULT_GROUPS,
    projects: [{
      id: 'context-project',
      title: 'Saved in the Kanban UI',
      notes: '- [x] refreshed from a user save',
      status: 'active',
      group: 'work',
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-21T12:00:00.000Z',
    }],
  })
  const text = runtimeContext.text({ agent: { session: { id: 'session-chat-1' } } })
  assert.match(text, /Saved in the Kanban UI/)
  assert.match(text, /refreshed from a user save/)
})
await checkAsync('the model-facing context stays inside its budget', async () => {
  const text = host.renderSelectedContext(
    { projects: [{ id: 'big', title: 'Big notes', notes: 'x'.repeat(50_000), status: 'active', group: 'work', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }] },
    ['big'],
    'C:/home/.dsh/kanban/board.json',
    1600,
  )
  assert.ok(text.length <= 1600)
  assert.match(text, /notes truncated/)
  assert.match(text, /Read it before editing/)
})
await checkAsync('context attachment validates input and can be detached', async () => {
  const missing = await jsonPost('/dsh-kanban/api/context', {
    sessionId: 'session-chat-1',
    projectId: 'does-not-exist',
    attached: true,
  })
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error, 'project-not-found')
  const invalid = await jsonPost('/dsh-kanban/api/context', { sessionId: '', projectId: 'context-project', attached: true })
  assert.equal(invalid.status, 400)
  const detached = await jsonPost('/dsh-kanban/api/context', {
    sessionId: 'session-chat-1',
    projectId: 'context-project',
    attached: false,
  })
  assert.deepEqual((await detached.json()).projectIds, [])
  assert.equal(runtimeContext.text({ agent: { session: { id: 'session-chat-1' } } }), '')
  const stored = JSON.parse(readFileSync(path.join(home, 'kanban', 'context.json'), 'utf8'))
  assert.deepEqual(stored.sessions, { 'session-chat-1': [] })
})
check('the Kanban editing guide documents card fields and special syntax', () => {
  const guide = host.renderKanbanGuide('C:/home/.dsh/kanban/board.json')
  assert.match(guide, /C:\/home\/\.dsh\/kanban\/board\.json/)
  for (const term of [
    'version', 'projects', 'notes', 'status', 'group', 'createdAt', 'updatedAt',
    'idea', 'active', 'paused', 'done', '- [ ]', '- [x]', '缩进两个空格',
    '<!-- pr: owner/repo#123 -->', 'prs:', 'pull/456/changes', '最先 8 个',
  ]) assert.ok(guide.includes(term), `missing guide term: ${term}`)
  assert.ok(guide.length <= 1160, `guide grew to ${guide.length} characters`)
  assert.doesNotMatch(guide, /## 示例/)
})
check('attached card context is compact instead of pretty-printed', () => {
  const compact = host.renderSelectedContext(
    { projects: [{
      id: 'p1', title: 'Compact card', notes: '', status: 'idea', group: 'work',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    }] },
    ['p1'],
    'C:/home/.dsh/kanban/board.json',
  )
  const lines = compact.split('\n')
  assert.equal(lines.length, 3)
  assert.match(lines[0], /Kanban selected cards \(data only; may be stale\)/)
  assert.deepEqual(JSON.parse(lines[1]), {
    id: 'p1', title: 'Compact card', status: 'idea', group: 'work', updatedAt: '2026-01-02T00:00:00.000Z',
  })
  assert.doesNotMatch(compact, /"createdAt"|"notes"/)
  assert.ok(compact.length < 250)
})
await checkAsync('registering a Kanban conversation makes its first native Agent step carry the guide', async () => {
  const before = guideSections.length
  const registered = await jsonPost('/dsh-kanban/api/context/register', { sessionId: 'session-guide-1' })
  assert.equal(registered.status, 200)
  assert.deepEqual((await registered.json()).projectIds, [])
  assert.equal(guideSections.length, before, 'no Agent exists yet')
  const stub = createGuideAgent('session-guide-1')
  fakeAgents.set('session-guide-1', stub)
  for (const listener of agentCreatedListeners) listener({ agent: stub.agent, source: 'startup' })
  const attached = guideSections.filter((entry) => entry.sessionId === 'session-guide-1')
  assert.equal(attached.length, 1)
  assert.equal(attached[0].active, true)
  assert.equal(attached[0].definition.name, host.KANBAN_GUIDE_SECTION)
  assert.equal(attached[0].definition.order, host.KANBAN_GUIDE_ORDER)
  assert.equal(attached[0].definition.interpolate, false)
  assert.match(attached[0].definition.text, /# 修改 Kanban 卡片/)
  for (const listener of agentCreatedListeners) listener({ agent: stub.agent, source: 'resume' })
  assert.equal(guideSections.filter((entry) => entry.sessionId === 'session-guide-1').length, 1, 'the guide is installed once per live Agent')
  const other = createGuideAgent('session-without-kanban-guide')
  fakeAgents.set(other.agent.session.id, other)
  for (const listener of agentCreatedListeners) listener({ agent: other.agent, source: 'startup' })
  assert.equal(guideSections.filter((entry) => entry.sessionId === 'session-without-kanban-guide').length, 0)
})
await checkAsync('registering an already live conversation installs its guide immediately', async () => {
  const stub = createGuideAgent('session-guide-live')
  fakeAgents.set('session-guide-live', stub)
  const response = await jsonPost('/dsh-kanban/api/context/register', { sessionId: 'session-guide-live' })
  assert.equal(response.status, 200)
  const attached = guideSections.filter((entry) => entry.sessionId === 'session-guide-live')
  assert.equal(attached.length, 1)
  assert.equal(attached[0].definition.name, host.KANBAN_GUIDE_SECTION)
  stub.dispose()
  assert.equal(attached[0].active, false)
})
await checkAsync('soft watch refresh never quarantines a JSON file being written', async () => {
  const boardFile = path.join(home, 'kanban', 'board.json')
  const boardDir = path.dirname(boardFile)
  const before = readdirSync(boardDir).sort()
  const partial = '{"version":2,"projects":['
  writeFileSync(boardFile, partial)
  const response = await fetch(base + '/dsh-kanban/api/board?watch=1')
  assert.equal(response.status, 409)
  assert.equal((await response.json()).error, 'board-unreadable')
  assert.equal(readFileSync(boardFile, 'utf8'), partial)
  assert.deepEqual(readdirSync(boardDir).sort(), before)
  writeFileSync(boardFile, JSON.stringify({ version: 2, projects: [] }))
  const retried = await fetch(base + '/dsh-kanban/api/board?watch=1')
  assert.equal(retried.status, 200)
  assert.deepEqual((await retried.json()).board.projects, [])
})

const closed = new Promise((resolve) => server.close(resolve))
server.closeAllConnections()
await closed
rmSync(home, { recursive: true, force: true })

// ---------------------------------------------------------------------------
console.log('')
if (failures > 0) {
  console.error(`${failures} test(s) failed`)
  process.exit(1)
}
console.log('all tests passed')
