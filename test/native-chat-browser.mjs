/**
 * Drive the real Kanban client in headless Chrome with a fake native Session
 * boundary. This covers what the DSH renderer supplies at runtime: opening the
 * chat pane creates and retains one Session, card clicks update the per-Session
 * context API, the HTML never includes a custom composer, and a JSON change
 * made by a native harness tool appears in the open board.
 *
 * Run: node test/native-chat-browser.mjs
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const WIDTH = 1380
const HEIGHT = 900
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function findChrome() {
  const candidates = process.platform === 'win32'
    ? [
        process.env.CHROME_PATH,
        path.join(process.env.PROGRAMFILES ?? 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:/Program Files (x86)', 'Google/Chrome/Application/chrome.exe'),
        path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
        path.join(process.env.PROGRAMFILES ?? 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe'),
      ]
    : [
        process.env.CHROME_PATH,
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
      ]
  return candidates.find(candidate => typeof candidate === 'string' && candidate.length > 0 && existsSync(candidate))
}

const bundle = readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')
const cssMatch = /const CSS = `([\s\S]*?)`;\n\n\t\tfunction injectStyles/.exec(bundle)
if (cssMatch === null) throw new Error('CSS block not found in lib/client.js')
const CSS = cssMatch[1]

function buildPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>dsh-plugin-kanban — native chat boundary</title>
<style>
  html, body { margin: 0; height: 100%; background: #f6f6f8; }
  body { font-family: "Segoe UI", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif; }
  #root { width: 1320px; height: 860px; }
  .native-conversation-host-stub { padding: 16px; color: #555; }
  ${CSS}
</style>
<script src="../node_modules/react/umd/react.development.js"></script>
<script src="../node_modules/react-dom/umd/react-dom.development.js"></script>
<script>
  window.__bootError = null;
  window.addEventListener("error", (event) => {
    window.__bootError = String((event.error && event.error.stack) || event.message || "script error");
  });
  window.__ModuleLoader__ = { loaded: null, load(spec) { this.loaded = spec } };
</script>
<script src="../lib/client.js"></script>
</head>
<body>
<div id="root"></div>
<script>
(() => {
  const api = window.__ModuleLoader__.loaded.factory((id) => {
    if (id === "react") return React;
    throw new Error("unexpected module request: " + id);
  });
  const internals = api.__internals;
  window.__internals = internals;
  const dictionary = internals.DICTIONARIES.en;
  const t = (key, params) => {
    let text = Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : key;
    if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll("{" + name + "}", String(value));
    return text;
  };
  window.__requests = [];
  window.__context = [];
  window.__board = {
    version: 2,
    groups: internals.DEFAULT_GROUPS,
    projects: [{
      id: "ctx-project",
      title: "Context target",
      notes: "- [ ] ship it",
      status: "active",
      group: "work",
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-20T08:00:00.000Z",
    }],
  };
  window.__savedAt = "2026-12-21T08:00:00.000Z";
  window.__native = { created: 0, retained: 0, released: 0, registered: 0, createdWith: null, createdOptions: [], retainedWith: null, archived: [], archiveOptions: [] };
  const response = (data) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
  window.fetch = (input, init = {}) => {
    const url = String(input);
    const method = init.method || "GET";
    window.__requests.push({ url, method, body: typeof init.body === "string" ? init.body : null });
    if (url.startsWith("/dsh-kanban/api/board")) {
      if (method === "POST") {
        window.__board = JSON.parse(init.body);
        window.__savedAt = "2026-12-21T09:00:00.000Z";
      }
      return response({ ok: true, board: window.__board, savedAt: window.__savedAt, recovered: false });
    }
    if (url === "/dsh-kanban/api/context/register") {
      if (window.__legacyHost === true) {
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ ok: false, error: "not-found" }) });
      }
      const body = JSON.parse(init.body);
      window.__native.registered += 1;
      window.__native.registeredWith = body.sessionId;
      return response({ ok: true, sessionId: body.sessionId, projectIds: window.__context.slice() });
    }
    if (url.startsWith("/dsh-kanban/api/context")) {
      if (method === "POST") {
        const body = JSON.parse(init.body);
        if (body.attached) {
          if (!window.__context.includes(body.projectId)) window.__context.push(body.projectId);
        } else {
          window.__context = window.__context.filter((id) => id !== body.projectId);
        }
        return response({ ok: true, sessionId: body.sessionId, projectIds: window.__context.slice() });
      }
      return response({ ok: true, projectIds: window.__context.slice() });
    }
    if (url.startsWith("/dsh-kanban/api/prs")) return response({ ok: true, prs: [], refreshing: false });
    return Promise.reject(new Error("unexpected request: " + method + " " + url));
  };
  const sessions = {
    list: {
      getSnapshot: () => ({ phase: "ready", ids: [], byId: {}, projectionsBySession: {} }),
      subscribe: () => () => {},
    },
    create: async (options) => {
      window.__native.created += 1;
      window.__native.createdWith = options;
      window.__native.createdOptions.push(options);
      return "sess-kanban-" + window.__native.created;
    },
    retain: (sessionId, options) => {
      window.__native.retained += 1;
      window.__native.retainedWith = options;
      return {
        sessionId,
        binding: { session: { getSnapshot: () => ({}), subscribe: () => () => {} } },
        ready: Promise.resolve(),
        release: () => { window.__native.released += 1; },
      };
    },
  };
  const workspaces = {
    list: {
      getSnapshot: () => ({
        phase: "ready",
        items: [{
          workspaceId: "ws-1",
          defaultEnvironmentId: "env-1",
          path: "C:/projects/demo",
          updatedAt: "2026-12-20T08:00:00.000Z",
        }],
      }),
      subscribe: () => () => {},
    },
    environments: {
      getSnapshot: () => [{
        environmentId: "env-1",
        resources: [{ kind: "dir", path: "C:/projects/demo" }],
        createdAt: "2026-12-20T08:00:00.000Z",
        updatedAt: "2026-12-20T08:00:00.000Z",
      }],
      subscribe: () => () => {},
    },
    unavailableDirectories: {
      getSnapshot: () => new Set(),
      subscribe: () => () => {},
    },
    archiveSession: async (sessionId, options) => {
      if (window.__archiveFail === sessionId) throw new Error("archive refused by test");
      window.__native.archived.push(sessionId);
      window.__native.archiveOptions.push(options);
      return { archivedSessionIds: window.__native.archived.slice() };
    },
  };
  const fakeCtx = { sessions, workspaces };
  function FakeSessionProvider({ session, children }) {
    return React.createElement(
      "div",
      { className: "native-conversation-session", "data-chat-session": session.sessionId },
      children,
    );
  }
  const renderSlot = (name, owner) => {
    if (name !== "dsh-kanban.chat.host") throw new Error("unexpected slot: " + name);
    window.__lastWorkspaceHandler = owner.onWorkspaceSelected;
    return React.createElement("div", { className: "native-conversation-host-stub" }, "native conversation content");
  };
  class App extends React.Component {
    render() {
      return React.createElement(internals.KanbanPage, {
        clientCtx: fakeCtx,
        t,
        SessionProvider: FakeSessionProvider,
        renderSlot,
      });
    }
  }
  const root = ReactDOM.createRoot(document.getElementById("root"));
  window.__root = root;
  root.render(React.createElement(App));
  window.__ready = true;
})();
</script>
</body>
</html>`
}

const SCENARIO = `(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: ok === true, detail: detail === undefined ? "" : String(detail) });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (fn, label) => {
    for (let i = 0; i < 120; i += 1) {
      if (fn()) return;
      await sleep(50);
    }
    throw new Error("timed out waiting for " + label);
  };
  const button = () => document.querySelector(".dsh-kanban-chat-btn");
  const cardButton = () => document.querySelector(".dsh-kanban-context-btn");
  const lastContextPost = () => [...window.__requests].reverse().find((entry) => entry.method === "POST" && entry.url === "/dsh-kanban/api/context");

  await waitFor(() => document.querySelector(".dsh-kanban-title-input"), "board load");
  check("the board starts with chat closed and a dedicated open control", button() !== null && button().getAttribute("aria-expanded") === "false" && !document.querySelector(".dsh-kanban-chat"));
  check("the card exposes the context control only with the native boundary", cardButton() !== null && cardButton().getAttribute("aria-pressed") === "false");
  check("the board HTML has no custom message composer", !document.querySelector(".dsh-kanban-chat [contenteditable], .dsh-kanban-chat textarea, .dsh-kanban-chat form"));

  button().click();
  await waitFor(() => document.querySelector(".native-conversation-host-stub"), "native chat mount");
  const provider = document.querySelector(".native-conversation-session");
  check("opening chat creates one ordinary native Session in Standard mode in the most recent Workspace", window.__native.created === 1 && window.__native.createdWith.workspaceId === "ws-1" && window.__native.createdWith.agentPreset === "standard", JSON.stringify(window.__native.createdWith));
  check("opening chat retains the Conversation facet for that Session", window.__native.retained >= 1 && window.__native.retainedWith.facets.conversation === true && provider.getAttribute("data-chat-session") === "sess-kanban-1");
  check("the sidebar handle switches to its open state", button().getAttribute("aria-expanded") === "true" && document.querySelector(".dsh-kanban-chat") !== null);
  await waitFor(() => window.__native.registered >= 1, "Kanban conversation registration");
  check("opening chat registers its dedicated Session for the native editing guide", window.__native.registeredWith === "sess-kanban-1" && window.__requests.some((entry) => entry.method === "POST" && entry.url === "/dsh-kanban/api/context/register"));

  cardButton().click();
  await waitFor(() => cardButton().getAttribute("aria-pressed") === "true", "card attached");
  const attachRequest = JSON.parse(lastContextPost().body);
  check("attaching a card posts one Session-scoped native-context mutation", attachRequest.sessionId === "sess-kanban-1" && attachRequest.projectId === "ctx-project" && attachRequest.attached === true, lastContextPost().body);
  check("the card and sidebar expose the attached count", cardButton().getAttribute("aria-pressed") === "true" && document.querySelector(".dsh-kanban-chat-count").textContent === "1 in context");

  // A native Harness tool edits board.json directly. Only the host savedAt and
  // board content change; the page must pick it up without a reload.
  window.__board = {
    ...window.__board,
    projects: [{ ...window.__board.projects[0], title: "Edited by native Harness", notes: "- [ ] changed directly in JSON" }],
  };
  window.__savedAt = "2026-12-21T10:00:00.000Z";
  await waitFor(() => document.querySelector(".dsh-kanban-title-input").value === "Edited by native Harness", "external JSON refresh");
  check("a native JSON edit appears in the open board", document.querySelector(".dsh-kanban-title-input").value === "Edited by native Harness" && document.body.textContent.includes("changed directly in JSON"));

  cardButton().click();
  await waitFor(() => cardButton().getAttribute("aria-pressed") === "false", "card detached");
  const detachRequest = JSON.parse(lastContextPost().body);
  check("detaching removes it from the live context API", detachRequest.attached === false && window.__context.length === 0, lastContextPost().body);

  check("the chat header is labelled as a temporary conversation", document.querySelector(".dsh-kanban-chat-temporary").textContent === "Temp" && document.querySelector(".dsh-kanban-chat-new").getAttribute("aria-label") === "Temp chat");
  document.querySelector(".dsh-kanban-chat-close").click();
  await waitFor(() => !document.querySelector(".dsh-kanban-chat"), "chat closed");
  check("closing a temporary chat archives its Session and releases the native reference", button().getAttribute("aria-expanded") === "false" && provider.isConnected === false && window.__native.archived[0] === "sess-kanban-1" && window.__native.archiveOptions[0].stopActivity === true);
  button().click();
  await waitFor(() => document.querySelector(".native-conversation-session")?.getAttribute("data-chat-session") === "sess-kanban-2", "fresh temporary chat after close");
  await waitFor(() => window.__native.registeredWith === "sess-kanban-2" && !document.querySelector(".dsh-kanban-chat-new").disabled, "new temporary chat registration");
  check("reopening after ending a temporary chat creates a fresh Standard Session", window.__native.created === 2 && window.__native.createdOptions[1].agentPreset === "standard" && window.__native.createdOptions[1].workspaceId === "ws-1");
  const newChatButton = document.querySelector(".dsh-kanban-chat-new");
  const releasedBeforeNew = window.__native.released;
  newChatButton.click();
  await waitFor(() => document.querySelector(".native-conversation-session")?.getAttribute("data-chat-session") === "sess-kanban-3", "replacement temporary chat");
  check("Temp chat archives the current Session and creates a new Standard Session", window.__native.created === 3 && window.__native.archived.includes("sess-kanban-2") && window.__native.createdOptions[2].agentPreset === "standard" && window.__native.createdOptions[2].workspaceId === "ws-1", JSON.stringify(window.__native.createdOptions));
  check("Temp chat replaces the retained view and releases the previous Session reference", window.__native.released > releasedBeforeNew);
  await waitFor(() => window.__native.registeredWith === "sess-kanban-3" && !document.querySelector(".dsh-kanban-chat-new").disabled, "replacement registration");
  check("the replacement temporary Session registers for the native editing guide", window.__native.registeredWith === "sess-kanban-3");
  window.__legacyHost = true;
  document.querySelector(".dsh-kanban-chat-new").click();
  await waitFor(() => document.querySelector(".native-conversation-session")?.getAttribute("data-chat-session") === "sess-kanban-4", "legacy-host temporary chat");
  await waitFor(() => [...document.querySelectorAll(".dsh-kanban-banner")].some((node) => node.textContent.includes("Fully quit and reopen DeepSeek Harness")), "outdated host warning");
  check("replacing a chat under an old Host still archives the old Session and shows the restart warning", window.__native.archived.includes("sess-kanban-3") && window.__native.created === 4);
  window.__legacyHost = false;
  window.__archiveFail = "sess-kanban-4";
  document.querySelector(".dsh-kanban-chat-close").click();
  await waitFor(() => document.querySelector(".dsh-kanban-chat-notice")?.textContent === "Could not end the temporary chat. It is still open.", "archive failure notice");
  check("a refused archive keeps the temporary chat open and shows the localized error", document.querySelector(".native-conversation-session")?.getAttribute("data-chat-session") === "sess-kanban-4" && button().getAttribute("aria-expanded") === "true");
  delete window.__archiveFail;
  document.querySelector(".dsh-kanban-chat-close").click();
  await waitFor(() => !document.querySelector(".dsh-kanban-chat"), "retry close");
  check("retrying the close archives the last temporary Session", window.__native.archived.filter((id) => id === "sess-kanban-4").length === 1);
  button().click();
  await waitFor(() => document.querySelector(".native-conversation-session")?.getAttribute("data-chat-session") === "sess-kanban-5", "temporary chat for header toggle");
  button().click();
  await waitFor(() => !document.querySelector(".dsh-kanban-chat"), "header toggle ended chat");
  check("the active Chat header button also ends and archives its temporary Session", window.__native.archived.filter((id) => id === "sess-kanban-5").length === 1);
  button().click();
  await waitFor(() => document.querySelector(".native-conversation-session")?.getAttribute("data-chat-session") === "sess-kanban-6", "temporary chat for screenshot");
  return results;
})()`

class Cdp {
  constructor() {
    this.ws = null
    this.nextId = 1
    this.pending = new Map()
    this.notifications = []
  }
  async connect(url) {
    this.ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', () => reject(new Error('cannot connect to ' + url)), { once: true })
    })
    this.ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id === undefined) {
        if (message.method === 'Runtime.consoleAPICalled') {
          const type = message.params?.type
          const text = (message.params?.args ?? []).map(arg => arg.value ?? arg.description ?? '').join(' ')
          this.notifications.push({ type, text })
        }
        return
      }
      const entry = this.pending.get(message.id)
      if (entry === undefined) return
      this.pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error.message))
      else entry.resolve(message.result)
    })
  }
  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  close() {
    try { this.ws?.close() } catch { /* ignore */ }
  }
}

async function waitForJson(url, timeoutMs = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.ok) return await response.json()
    } catch { /* Chrome is still starting. */ }
    await sleep(120)
  }
  throw new Error('timed out waiting for ' + url)
}

async function run(htmlPath) {
  const chrome = findChrome()
  if (chrome === undefined) throw new Error('Chrome/Edge not found; set CHROME_PATH to the browser executable')
  const port = 20000 + Math.floor(Math.random() * 20000)
  const profile = path.join(root, '.tmp', 'native-chat-profile')
  rmSync(profile, { recursive: true, force: true })
  mkdirSync(profile, { recursive: true })
  const child = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--allow-file-access-from-files', '--force-device-scale-factor=1',
    '--window-size=' + WIDTH + ',' + HEIGHT, '--user-data-dir=' + profile,
    '--remote-debugging-port=' + port, 'about:blank',
  ], { stdio: 'ignore' })
  const client = new Cdp()
  try {
    const targets = await waitForJson('http://127.0.0.1:' + port + '/json/list')
    const page = targets.find(target => target.type === 'page')
    if (page === undefined) throw new Error('Chrome did not expose a page target')
    await client.connect(page.webSocketDebuggerUrl)
    await client.send('Page.enable')
    await client.send('Runtime.enable')
    await client.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false })
    await client.send('Page.navigate', { url: pathToFileURL(htmlPath).href })
    const started = Date.now()
    while (Date.now() - started < 15000) {
      await sleep(100)
      const state = await client.send('Runtime.evaluate', { expression: 'window.__ready === true', returnByValue: true })
      if (state.result?.value === true) break
    }
    const boot = await client.send('Runtime.evaluate', { expression: 'window.__bootError', returnByValue: true })
    if (boot.result?.value != null) throw new Error('page failed to boot: ' + boot.result.value)
    const outcome = await client.send('Runtime.evaluate', { expression: SCENARIO, awaitPromise: true, returnByValue: true })
    if (outcome.exceptionDetails !== undefined) {
      throw new Error('scenario threw: ' + (outcome.exceptionDetails.exception?.description ?? outcome.exceptionDetails.text))
    }
    const results = Array.isArray(outcome.result?.value) ? outcome.result.value : []
    const expected = 'could not end the temporary conversation: Error: archive refused by test'
    const noisy = client.notifications.filter(entry =>
      (entry.type === 'error' || entry.type === 'warning' || entry.type === 'assert')
      && !(entry.type === 'warning' && entry.text.includes(expected)))
    results.push({
      name: 'the page logs no warnings or errors',
      ok: noisy.length === 0,
      detail: noisy.map(entry => entry.type + ': ' + entry.text.slice(0, 300)).join(' || '),
    })
    const screenshot = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    writeFileSync(path.join(root, '.tmp', 'native-chat.png'), Buffer.from(screenshot.data, 'base64'))
    return results
  } finally {
    if (client.ws !== null) await client.send('Browser.close').catch(() => {})
    client.close()
    await sleep(300)
    if (child.exitCode === null) child.kill()
  }
}

mkdirSync(path.join(root, '.tmp'), { recursive: true })
const htmlPath = path.join(root, '.tmp', 'native-chat-harness.html')
writeFileSync(htmlPath, buildPage())
console.log('\nnative conversation boundary (headless Chrome)')
const results = await run(htmlPath)
let failures = 0
for (const result of results) {
  if (result.ok) console.log('  ok  ' + result.name)
  else {
    failures += 1
    console.error('FAIL  ' + result.name + (result.detail ? '\n      ' + result.detail : ''))
  }
}
console.log(`\n${results.length - failures}/${results.length} checks passed, screenshot: .tmp/native-chat.png\n`)
if (failures > 0) process.exitCode = 1
