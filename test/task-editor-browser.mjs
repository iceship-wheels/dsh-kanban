/**
 * Drive the real client bundle in headless Chrome and check the inline task
 * editor end to end: click a row to edit it, Enter to continue the list, Tab to
 * indent, drag to reorder, the add-task row, and blur/Escape handling.
 *
 * Run: node test/task-editor-browser.mjs
 * Output: .tmp/tasks-harness.html, .tmp/tasks-editor.png
 *
 * Needs a local Chrome/Edge/Chromium. Set CHROME_PATH to override the lookup.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const WIDTH = 1180
const HEIGHT = 900

/** First existing browser executable, or an explicit CHROME_PATH. */
function findChrome() {
  const candidates =
    process.platform === 'win32'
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
  return candidates.find((candidate) => typeof candidate === 'string' && candidate.length > 0 && existsSync(candidate))
}

const NOTES = [
  '## Release checklist',
  '',
  '- [ ] draft the release notes',
  '- [x] bump the version',
  '  - [ ] update the changelog',
  '- [ ] publish the package',
  '- [ ] check the **docs** link',
  '',
  'Shipped as **v0.4** once the list is empty.',
].join('\n')

/** The harness page: the real tile, a real notes store and a self-running scenario. */
function buildPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>dsh-plugin-kanban — inline tasks</title>
<style>
  html, body { margin: 0; height: 100%; background: #f6f6f8; }
  body { font-family: "Segoe UI", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif; }
  #root { width: 460px; padding: 24px; }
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
  const t = (key) => (Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : key);

  let notes = ${JSON.stringify(NOTES)};
  window.__notes = () => notes;
  window.__setNotes = (next) => {
    notes = next;
    redraw();
  };
  let redraw = () => {};

  function App() {
    const [, setVersion] = React.useState(0);
    redraw = () => setVersion((value) => value + 1);
    return React.createElement(internals.ProjectCard, {
      project: {
        id: "p1",
        title: "Release 0.4",
        notes,
        status: "active",
        group: "work",
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-28T09:12:00.000Z",
      },
      t,
      onEdit: () => {},
      onToggleTask: (project, index) => {
        notes = internals.toggleTask(notes, index);
        redraw();
      },
      onNotesChange: (project, next) => {
        notes = next;
        redraw();
      },
      onDelete: () => {},
      onCycleStatus: () => {},
      prs: null,
    });
  }

  const boardRoot = ReactDOM.createRoot(document.getElementById("root"));
  boardRoot.render(React.createElement(App));
  window.__showKanban = () => {
    window.__kanbanMount = (window.__kanbanMount || 0) + 1;
    window.__boardPayload = {
      version: 2,
      groups: internals.DEFAULT_GROUPS,
      projects: [{
        id: "focus-project",
        title: "Focus return",
        notes: "- [ ] one\\n- [x] two",
        status: "active",
        group: "work",
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-28T09:12:00.000Z",
      }, {
        id: "completed-project",
        title: "Completed project",
        notes: "Already shipped.",
        status: "done",
        group: "work",
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-28T09:12:00.000Z",
      }],
    };
    window.fetch = (input, init) => {
      const url = String(input);
      if (url.startsWith("/dsh-kanban/api/prs")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, prs: [], refreshing: false }) });
      }
      if (url !== "/dsh-kanban/api/board") throw new Error("unexpected request: " + input);
      if (init && init.method === "POST") window.__boardPayload = JSON.parse(init.body);
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, board: window.__boardPayload }) });
    };
    boardRoot.render(React.createElement(internals.KanbanPage, { key: window.__kanbanMount, clientCtx: {}, t }));
  };
  window.__ready = true;
})();
</script>
</body>
</html>`
}

const SECONDS = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The in-page scenario: returns an array of {name, ok, detail}. */
const SCENARIO = `(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: ok === true, detail: detail === undefined ? "" : String(detail) });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
  const rows = () => [...document.querySelectorAll("li.dsh-kanban-task")];
  // Match the row's own text, not the text it nests, or a parent row would
  // always win for its children's labels.
  const rowByText = (text) =>
    rows().find((row) => {
      const span = row.querySelector(":scope > span");
      return span !== null && span.textContent.includes(text);
    });
  const taskTexts = () => window.__internals.taskRows(window.__notes()).map((row) => row.text);
  const fieldCount = () => document.querySelectorAll("textarea.dsh-kanban-task-input").length;
  const activeField = () => {
    const el = document.activeElement;
    return el !== null && el.tagName === "TEXTAREA" && el.classList.contains("dsh-kanban-task-input") ? el : null;
  };
  const setValue = (element, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const press = (element, key, extra) => {
    element.dispatchEvent(new KeyboardEvent("keydown", Object.assign({ key, bubbles: true, cancelable: true }, extra || {})));
  };
  const drag = (type, element, options) =>
    element.dispatchEvent(new DragEvent(type, Object.assign({ bubbles: true, cancelable: true, dataTransfer: window.__dt }, options || {})));

  // 1. Clicking a task row opens the inline field on that row.
  rowByText("draft the release notes").querySelector("span").click();
  await tick();
  let field = activeField();
  check("click opens the inline field", field !== null, document.activeElement && document.activeElement.className);
  check("the field is seeded with the row text", field !== null && field.value === "draft the release notes", field && field.value);
  check("a click without coordinates puts the caret at the end", field !== null && field.selectionStart === field.value.length, field && field.selectionStart);
  check("the row keeps its checkbox while editing", rows()[0].querySelector('input[type="checkbox"]') !== null);
  check("only the clicked row is in edit mode", fieldCount() === 1, fieldCount());
  press(field, "Escape");
  await tick();

  // 1b. A click inside the text puts the caret where the user pointed.
  const plainRow = rowByText("publish the package");
  const plainSpan = plainRow.querySelector("span");
  const plainBox = plainSpan.getBoundingClientRect();
  plainSpan.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, clientX: plainBox.left + plainBox.width * 0.45, clientY: plainBox.top + plainBox.height / 2 }),
  );
  await tick();
  field = activeField();
  check("a click inside the text lands the caret there", field !== null && field.selectionStart > 0 && field.selectionStart < field.value.length, field && field.selectionStart + "/" + field.value.length);
  press(field, "Escape");
  await tick();

  // 1c. Rows with inline markdown fall back to the end of the text.
  const markupRow = rowByText("check the");
  const markupSpan = markupRow.querySelector("span");
  const markupBox = markupSpan.getBoundingClientRect();
  markupSpan.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, clientX: markupBox.left + markupBox.width * 0.3, clientY: markupBox.top + markupBox.height / 2 }),
  );
  await tick();
  field = activeField();
  check("a row with inline markup keeps the raw source and the caret at the end", field !== null && field.value === "check the **docs** link" && field.selectionStart === field.value.length, field && field.value);
  press(field, "Escape");
  await tick();

  // 1d. Clicking the blank space after a short task also opens it.
  const blankRow = rowByText("bump the version");
  const blankBox = blankRow.getBoundingClientRect();
  blankRow.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: blankBox.right - 4, clientY: blankBox.top + 6 }));
  await tick();
  field = activeField();
  check("clicking the row's empty space opens the field", field !== null && field.value === "bump the version", field && field.value);
  press(field, "Escape");
  await tick();

  // 2. Enter commits the text and continues the list in a new row.
  rowByText("draft the release notes").querySelector("span").click();
  await tick();
  field = activeField();
  setValue(field, "draft the release notes (v0.4)");
  press(field, "Enter");
  await tick();
  check("Enter commits the edited text", taskTexts()[0] === "draft the release notes (v0.4)", window.__notes());
  field = activeField();
  check("Enter focuses a fresh row", field !== null && field.value === "", field && field.value);
  check("the list gained one row", rows().length === 6, rows().length);
  check("the new row sits right below the edited one", taskTexts()[1] === "", taskTexts().join(" | "));

  // 3. Enter chains: typing the next task opens yet another row.
  setValue(field, "tag the release");
  press(field, "Enter");
  await tick();
  check("the second task landed in source order", taskTexts()[1] === "tag the release" && taskTexts()[2] === "", taskTexts().join(" | "));
  check("one empty row is left open for the next task", fieldCount() === 1 && activeField() !== null);

  // 4. Tab indents the row being typed and keeps the field alive.
  const beforeCancel = taskTexts();
  press(activeField(), "Escape");
  await tick();
  check(
    "Escape drops an untouched empty row",
    beforeCancel.includes("") && !taskTexts().includes("") && taskTexts().length === beforeCancel.length - 1,
    taskTexts().join(" | "),
  );
  rowByText("tag the release").querySelector("span").click();
  await tick();
  field = activeField();
  check("clicking a row with no trailing space opens it", field !== null && field.value === "tag the release", field && field.value);
  field.setSelectionRange(3, 3);
  press(field, "Tab");
  await tick();
  check("Tab nests the row under its previous sibling", taskTexts()[1] === "tag the release" && window.__notes().includes("  - [ ] tag the release"), window.__notes());
  field = activeField();
  check("Tab keeps typing in the same row", field !== null && field.value === "tag the release", field && field.value);
  check("Tab keeps the caret position", field !== null && field.selectionStart === 3, field && field.selectionStart);
  press(field, "Tab", { shiftKey: true });
  await tick();
  check("Shift+Tab outdents it again", window.__notes().includes("\\n- [ ] tag the release"), window.__notes());

  // 5. Escape discards the draft and leaves the source untouched.
  const cancelTarget = rowByText("publish the package");
  cancelTarget.querySelector("span").click();
  await tick();
  const beforeEscape = window.__notes();
  field = activeField();
  setValue(field, "throwaway text");
  press(field, "Escape");
  await tick();
  check("Escape leaves the notes untouched", window.__notes() === beforeEscape, window.__notes());
  check("Escape closes the field", fieldCount() === 0, fieldCount());

  // 6. Blur commits, like clicking somewhere else on the board.
  rowByText("publish the package").querySelector("span").click();
  await tick();
  field = activeField();
  setValue(field, "publish the package on npm");
  field.blur();
  await tick();
  check("blur commits the draft", window.__notes().includes("- [ ] publish the package on npm"), window.__notes());
  check("blur closes the field", fieldCount() === 0, fieldCount());

  // 7. The checkbox still toggles, and does not open the editor.
  const beforeToggle = window.__notes();
  rowByText("bump the version").querySelector('input[type="checkbox"]').click();
  await tick();
  check("clicking a checkbox flips the task", beforeToggle.replace("- [x] bump the version", "- [ ] bump the version") === window.__notes(), window.__notes());
  check("a checkbox click does not start editing", fieldCount() === 0, fieldCount());

  // 8. Dragging a row reorders it among its siblings.
  const dragFrom = rowByText("draft the release notes (v0.4)");
  const dragTo = rowByText("tag the release");
  window.__dt = new DataTransfer();
  drag("dragstart", dragFrom);
  await tick();
  check("the dragged row is marked", dragFrom.className.indexOf("is-dragging") >= 0, dragFrom.className);
  const box = dragTo.getBoundingClientRect();
  drag("dragover", dragTo, { clientY: box.top + box.height - 1 });
  await tick();
  check("the drop target is highlighted", dragTo.className.indexOf("is-drop-after") >= 0, dragTo.className);
  drag("drop", dragTo, { clientY: box.top + box.height - 1 });
  drag("dragend", dragFrom);
  await tick();
  check(
    "the dragged row moved below its target",
    taskTexts().join(" | ") === "tag the release | draft the release notes (v0.4) | bump the version | update the changelog | publish the package on npm | check the **docs** link",
    taskTexts().join(" | "),
  );
  check("dragging leaves no highlight behind", document.querySelectorAll(".is-drop-after, .is-drop-before, .is-dragging").length === 0);

  // 9. Enter on the last row adds a task at the end of the list.
  const beforeAppend = rows().length;
  rowByText("check the").querySelector("span").click();
  await tick();
  press(activeField(), "Enter");
  await tick();
  field = activeField();
  check("Enter on the last row opens a new empty row", field !== null && field.value === "", field && field.value);
  setValue(field, "announce the release");
  press(field, "Enter");
  await tick();
  check("the new task landed at the end", taskTexts()[taskTexts().length - 2] === "announce the release", taskTexts().join(" | "));
  check("every row still renders after the edit", rows().length === beforeAppend + 2, rows().length);

  // 10. Markup and chrome.
  check("task rows are draggable", rows()[0].getAttribute("draggable") === "true", rows()[0].getAttribute("draggable"));
  check("the rendered list keeps its task shape", document.querySelectorAll("ul.dsh-kanban-tasks li.dsh-kanban-task").length >= rows().length);
  check("no stray textarea is left mounted", fieldCount() === 1, fieldCount());
  check("a tile with notes has no add-task row", document.querySelector(".dsh-kanban-add-task") === null);

  // 11. A row left empty is not a task: Enter ends the list instead of stacking rows.
  const beforeEmptyEnter = taskTexts();
  press(activeField(), "Enter");
  await tick();
  check("Enter on an empty row removes it", !taskTexts().includes("") && taskTexts().length === beforeEmptyEnter.length - 1, taskTexts().join(" | "));
  check("Enter on an empty row closes the field", fieldCount() === 0, fieldCount());

  // 12. Clicking another row also drops an empty new row.
  rowByText("announce the release").querySelector("span").click();
  await tick();
  press(activeField(), "Enter");
  await tick();
  const withEmpty = taskTexts();
  check("Enter leaves a new empty row open", withEmpty[withEmpty.length - 1] === "", withEmpty.join(" | "));
  rows()[0].querySelector("span").click();
  await tick();
  check("clicking another row drops the empty new one", !taskTexts().includes(""), taskTexts().join(" | "));
  check("the clicked row is the one now edited", activeField() !== null && activeField().value === taskTexts()[0], activeField() && activeField().value);
  press(activeField(), "Escape");
  await tick();

  // 13. Dropping on the middle of a row nests the dragged row inside it.
  const nestFrom = rowByText("announce the release");
  const nestTo = rowByText("tag the release");
  window.__dt = new DataTransfer();
  drag("dragstart", nestFrom);
  await tick();
  const nestBox = nestTo.getBoundingClientRect();
  drag("dragover", nestTo, { clientY: nestBox.top + nestBox.height / 2 });
  await tick();
  check("the middle of a row highlights a nest drop", nestTo.className.indexOf("is-drop-inside") >= 0, nestTo.className);
  const nestStyle = getComputedStyle(nestTo);
  // The line keeps the reorder shape: one thin rule across the row, indented by
  // the step where a child row would start, so the two drops never look like
  // different widgets. Chrome keeps the calc() form of the size here.
  const nestSize = nestStyle.backgroundSize;
  const spansRow =
    nestSize.indexOf("calc(100% - 15px)") === 0 || Math.abs(parseFloat(nestSize) - (nestBox.width - 15)) < 1;
  check(
    "the nest marker is one thin line across the row",
    nestStyle.backgroundColor === "rgba(0, 0, 0, 0)" &&
      /linear-gradient/.test(nestStyle.backgroundImage) &&
      /(^|\\s)2px$/.test(nestSize) &&
      spansRow,
    nestStyle.backgroundColor + " / " + nestStyle.backgroundImage + " / " + nestSize + " / row " + nestBox.width,
  );
  check(
    "the nest marker starts where the child row would",
    nestStyle.backgroundPosition === "15px 100%",
    nestStyle.backgroundPosition,
  );

  // 13b. The marker must not blink: moving the pointer between the row's own
  // elements is not leaving the row, and a pixel on a zone edge is not a switch.
  const nestSpan = nestTo.querySelector("span");
  const nestCheckbox = nestTo.querySelector('input[type="checkbox"]');
  drag("dragleave", nestSpan, { bubbles: true, relatedTarget: nestCheckbox });
  await tick();
  check("moving inside the row keeps the marker", nestTo.className.indexOf("is-drop-inside") >= 0, nestTo.className);
  drag("dragover", nestTo, { clientY: nestBox.top + nestBox.height * 0.3 + 0.5 });
  await tick();
  check("a half-pixel wobble over the zone edge keeps the marker", nestTo.className.indexOf("is-drop-inside") >= 0, nestTo.className);
  drag("dragover", nestTo, { clientY: nestBox.top + nestBox.height * 0.3 - 0.5 });
  await tick();
  check("wobbling back over the edge keeps the marker too", nestTo.className.indexOf("is-drop-inside") >= 0, nestTo.className);
  // A real exit still clears it.
  drag("dragleave", nestTo, { bubbles: true, relatedTarget: document.body });
  await tick();
  check("leaving the row clears the marker", nestTo.className.indexOf("is-drop") < 0, nestTo.className);
  drag("dragover", nestTo, { clientY: nestBox.top + nestBox.height / 2 });
  await tick();
  check("coming back re-arms the marker", nestTo.className.indexOf("is-drop-inside") >= 0, nestTo.className);

  drag("drop", nestTo, { clientY: nestBox.top + nestBox.height / 2 });
  drag("dragend", nestFrom);
  await tick();
  check(
    "the dropped row became the last sub-task",
    taskTexts().join(" | ") === "tag the release | announce the release | draft the release notes (v0.4) | bump the version | update the changelog | publish the package on npm | check the **docs** link",
    taskTexts().join(" | "),
  );
  check("the nested row is indented in the source", window.__notes().includes("\\n  - [ ] announce the release"), window.__notes());
  check(
    "the nested row sits in a sub-list of the target",
    rows()[1].parentElement.parentElement === rows()[0],
    rows()[1].parentElement.parentElement && rows()[1].parentElement.parentElement.textContent,
  );
  // 13c. The nesting is compact: a child steps in by one checkbox width, not by
  // the row's whole hanging column, so a narrow tile keeps its text lines long.
  const parentBox = rows()[0].querySelector(':scope > input[type="checkbox"]').getBoundingClientRect();
  const childBox = rows()[1].querySelector(':scope > input[type="checkbox"]').getBoundingClientRect();
  const parentText = rows()[0].querySelector(":scope > span").getBoundingClientRect();
  const childText = rows()[1].querySelector(":scope > span").getBoundingClientRect();
  check(
    "a sub-task steps in by one checkbox width",
    Math.abs(childBox.left - parentBox.left - 15) < 0.6 && childBox.left >= parentBox.right - 0.5,
    childBox.left - parentBox.left + "px, boxes " + parentBox.left + ".." + parentBox.right + " and " + childBox.left + ".." + childBox.right,
  );
  check(
    "the sub-task's text follows its own checkbox",
    Math.abs(childText.left - parentText.left - 15) < 0.6,
    childText.left - parentText.left + "px",
  );

  // 14. A row cannot be dropped on itself, and the top/bottom thirds still reorder.
  const nestedRow = rowByText("announce the release");
  const parentRow = rowByText("tag the release");
  window.__dt = new DataTransfer();
  drag("dragstart", nestedRow);
  await tick();
  drag("dragover", nestedRow, { clientY: nestedRow.getBoundingClientRect().top + 2 });
  await tick();
  check("dropping a row on itself is refused", nestedRow.className.indexOf("is-drop-") < 0, nestedRow.className);
  const edgeBox = parentRow.getBoundingClientRect();
  drag("dragover", parentRow, { clientY: edgeBox.top + 1 });
  await tick();
  check("the top edge highlights a reorder drop", parentRow.className.indexOf("is-drop-before") >= 0, parentRow.className);
  drag("dragend", nestedRow);
  await tick();
  check("refusing a drop clears the drag state", document.querySelectorAll(".is-dragging, .is-drop-before, .is-drop-after, .is-drop-inside").length === 0);

  // 15. The add-task row belongs to an empty tile only.
  const savedNotes = window.__notes();
  window.__setNotes("");
  await tick();
  const addButton = document.querySelector(".dsh-kanban-add-task");
  check("an empty tile offers the add-task row", addButton !== null && addButton.tagName === "BUTTON", addButton && addButton.tagName);
  addButton.click();
  await tick();
  check("the add row appends the first task", window.__notes() === "- [ ]", window.__notes());
  field = activeField();
  check("the add row focuses the new task", field !== null && field.value === "", field && field.value);
  setValue(field, "first task on an empty tile");
  press(field, "Enter");
  await tick();
  check("the empty tile starts its list", window.__notes() === "- [ ] first task on an empty tile\\n- [ ]", window.__notes());
  press(activeField(), "Escape");
  await tick();
  window.__setNotes(savedNotes);
  await tick();
  check("a tile with notes hides the add row again", document.querySelector(".dsh-kanban-add-task") === null);
  check("the restored tile keeps its rows", rows().length === window.__internals.taskRows(savedNotes).length, rows().length);

  // 16. Plain arrows cross task boundaries only from the first/last line.
  window.__setNotes("- [ ] alpha\\n- [ ] beta\\n- [ ] gamma\\n- [ ] delta\\n  continued\\n- [ ] omega");
  await tick();
  rowByText("beta").querySelector("span").click();
  await tick();
  field = activeField();
  setValue(field, "beta edited");
  field.setSelectionRange(2, 2);
  press(field, "ArrowDown");
  await tick();
  field = activeField();
  check("ArrowDown commits the draft and focuses the next task", taskTexts()[1] === "beta edited" && field !== null && field.value === "gamma", window.__notes());
  check("ArrowDown preserves the caret column in the next task", field !== null && field.selectionStart === 2, field && field.selectionStart);
  press(field, "ArrowUp");
  await tick();
  field = activeField();
  check("ArrowUp returns to the previous task at the same column", field !== null && field.value === "beta edited" && field.selectionStart === 2, field && field.value + " @ " + field.selectionStart);

  rowByText("alpha").querySelector("span").click();
  await tick();
  field = activeField();
  setValue(field, "alpha draft");
  press(field, "ArrowUp");
  await tick();
  check("ArrowUp on the first task neither jumps nor commits", activeField() === field && field.value === "alpha draft" && !window.__notes().includes("alpha draft"), window.__notes());
  press(field, "Escape");
  await tick();

  rowByText("delta").querySelector("span").click();
  await tick();
  field = activeField();
  setValue(field, "delta\\ncontinued");
  field.setSelectionRange(9, 9);
  const internalUp = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
  field.dispatchEvent(internalUp);
  await tick();
  check("ArrowUp inside a multiline task keeps native caret movement", !internalUp.defaultPrevented && activeField() === field && field.value === "delta\\ncontinued", field.value);
  field.setSelectionRange(2, 2);
  const internalDown = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
  field.dispatchEvent(internalDown);
  await tick();
  check("ArrowDown inside a multiline task keeps native caret movement", !internalDown.defaultPrevented && activeField() === field, field.value);
  press(field, "Escape");
  await tick();

  rowByText("omega").querySelector("span").click();
  await tick();
  field = activeField();
  field.setSelectionRange(2, 2);
  press(field, "ArrowUp");
  await tick();
  field = activeField();
  check("ArrowUp enters the previous task at the same column", field !== null && field.value === "delta" && field.selectionStart === 2, field && field.value + " @ " + field.selectionStart);
  press(field, "ArrowDown");
  await tick();
  field = activeField();
  check("ArrowDown enters the next task's first line at the same column", field !== null && field.value === "omega" && field.selectionStart === 2, field && field.value + " @ " + field.selectionStart);
  press(field, "ArrowUp", { altKey: true });
  await tick();
  field = activeField();
  check("Alt+ArrowUp still reorders instead of navigating", taskTexts().join(" | ") === "alpha | beta edited | gamma | omega | delta" && field !== null && field.value === "omega" && field.selectionStart === 2, taskTexts().join(" | "));

  rowByText("delta").querySelector("span").click();
  await tick();
  field = activeField();
  press(field, "ArrowDown");
  await tick();
  check("ArrowDown on the last task does not jump", activeField() === field && field.value === "delta", activeField() && activeField().value);
  press(field, "Escape");
  await tick();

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
      this.ws.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)), { once: true })
    })
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id === undefined) {
        if (message.method === 'Runtime.consoleAPICalled') {
          const type = message.params?.type
          const text = (message.params?.args ?? []).map((arg) => arg.value ?? arg.description ?? "").join(" ")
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
    try {
      this.ws?.close()
    } catch {
      // ignore
    }
  }
}

async function waitForJson(url, timeoutMs = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.ok) return await response.json()
    } catch {
      // Chrome is still starting.
    }
    await SECONDS(120)
  }
  throw new Error(`timed out waiting for ${url}`)
}

/**
 * Run the page in headless Chrome. One page, no navigation: the scenario runs in
 * the page itself, so every click and keypress hits the real components.
 * @param {{ htmlPath: string }} options
 */
async function run({ htmlPath }) {
  const chrome = findChrome()
  if (chrome === undefined) throw new Error('Chrome/Edge not found; set CHROME_PATH to the browser executable')
  const port = 20000 + Math.floor(Math.random() * 20000)
  const profile = path.join(root, '.tmp', 'tasks-profile')
  rmSync(profile, { recursive: true, force: true })
  mkdirSync(profile, { recursive: true })
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--allow-file-access-from-files',
      '--force-device-scale-factor=1',
      `--window-size=${WIDTH},${HEIGHT}`,
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=' + port,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  const client = new Cdp()
  try {
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`)
    const page = targets.find((target) => target.type === 'page')
    if (page === undefined) throw new Error('Chrome did not expose a page target')
    await client.connect(page.webSocketDebuggerUrl)
    await client.send('Page.enable')
    await client.send('Runtime.enable')
    // Headless pages are unfocused by default, which suppresses the focus and
    // blur events the inline editor commits on.
    await client.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
    await client.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false })
    await client.send('Page.navigate', { url: pathToFileURL(htmlPath).href })

    const started = Date.now()
    while (Date.now() - started < 15000) {
      await SECONDS(150)
      const state = await client.send('Runtime.evaluate', { expression: 'window.__ready === true && document.querySelectorAll("li.dsh-kanban-task").length > 0', returnByValue: true })
      if (state.result?.value === true) break
    }
    const boot = await client.send('Runtime.evaluate', { expression: 'window.__bootError', returnByValue: true })
    if (boot.result?.value != null) throw new Error(`page failed to boot: ${boot.result.value}`)

    // Capture React warnings (and any other console errors) as failures.
    await client.send('Runtime.enable').catch(() => {})
    const outcome = await client.send('Runtime.evaluate', { expression: SCENARIO, awaitPromise: true, returnByValue: true })
    if (outcome.exceptionDetails !== undefined) {
      const message = outcome.exceptionDetails.exception?.description ?? outcome.exceptionDetails.text
      throw new Error(`scenario threw: ${message}`)
    }
    const results = Array.isArray(outcome.result?.value) ? outcome.result.value : []
    // React logs a warning (not a throw) for things like a controlled/uncontrolled
    // flip, and those are exactly the regressions this harness should catch.
    const noisy = client.notifications.filter((entry) => entry.type === 'error' || entry.type === 'warning' || entry.type === 'assert')
    results.push({
      name: 'the page logs no warnings or errors',
      ok: noisy.length === 0,
      detail: noisy.map((entry) => entry.type + ': ' + entry.text.slice(0, 300)).join(' || '),
    })

    // Opening a row must not move its text: the field is the text plus a tint,
    // with no border and no focus ring. Real mouse press, real focus.
    const before = (
      await client.send('Runtime.evaluate', {
        expression: `(() => {
          // Aim at the text of the first row, not at its centre: a row with
          // sub-tasks is taller than its own line.
          const span = document.querySelector("li.dsh-kanban-task span");
          const box = span.getBoundingClientRect();
          const row = span.closest("li.dsh-kanban-task");
          return { x: box.left, y: box.top + box.height / 2, li: row.getBoundingClientRect().height };
        })()`,
        returnByValue: true,
      })
    ).result?.value
    if (before !== undefined && before !== null) {
      await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(before.x + 6), y: Math.round(before.y), button: 'left', clickCount: 1 })
      await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(before.x + 6), y: Math.round(before.y), button: 'left', clickCount: 1 })
      await SECONDS(250)
      const after = (
        await client.send('Runtime.evaluate', {
          expression: `(() => {
            const field = document.activeElement;
            if (field === null || field.tagName !== "TEXTAREA") return { missing: true };
            const style = getComputedStyle(field);
            const box = field.getBoundingClientRect();
            const row = field.closest("li.dsh-kanban-task");
            const rowStyle = getComputedStyle(row);
            return {
              missing: false,
              textLeft: box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth),
              li: row.getBoundingClientRect().height,
              border: style.borderLeftWidth,
              shadow: style.boxShadow,
              background: style.backgroundColor,
              rowBackground: rowStyle.backgroundColor,
              rowRadius: rowStyle.borderTopLeftRadius,
              rowShadow: rowStyle.boxShadow,
            };
          })()`,
          returnByValue: true,
        })
      ).result?.value ?? { missing: true }
      results.push({
        name: 'clicking a row opens the field without moving its text',
        ok: after.missing !== true && Math.abs(after.textLeft - before.x) < 0.6,
        detail: after.missing === true ? 'no field' : `before ${before.x}, after ${after.textLeft}`,
      })
      results.push({
        name: 'the row keeps its height while editing',
        ok: after.missing !== true && Math.abs(after.li - before.li) < 1.5,
        detail: `${before.li} -> ${after.li}`,
      })
      results.push({
        name: 'the field draws no border and no focus ring',
        ok: after.missing !== true && after.border === '0px' && after.shadow === 'none',
        detail: `border ${after.border} / shadow ${after.shadow}`,
      })
      results.push({
        name: 'the whole row carries a quiet editing tint instead of a field-sized grey box',
        ok:
          after.missing !== true &&
          after.rowBackground === 'rgba(15, 23, 42, 0.04)' &&
          (after.background === 'rgba(0, 0, 0, 0)' || after.background === 'transparent'),
        detail: `row ${after.rowBackground} / field ${after.background}`,
      })
      results.push({
        name: 'the row tint has a 6px radius and 2px of non-layout breathing room',
        ok: after.missing !== true && after.rowRadius === '6px' && after.rowShadow.includes('2px'),
        detail: `${after.rowRadius} / ${after.rowShadow}`,
      })
    }

    const screenshot = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    writeFileSync(path.join(root, '.tmp', 'tasks-editor.png'), Buffer.from(screenshot.data, 'base64'))

    // Close the field, then leave a nest-drop highlight on screen for the second
    // image so the drop affordance can be eyeballed too.
    const dropState = await client.send('Runtime.evaluate', {
      expression: `(async () => {
        const active = document.activeElement;
        if (active !== null && active.tagName === "TEXTAREA") {
          active.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        const rows = [...document.querySelectorAll("li.dsh-kanban-task")];
        const from = rows[rows.length - 1];
        // Aim at a plain row so the marker is shown on a line of its own.
        const to =
          rows.find((row) => row.querySelector(":scope > span") !== null && row.querySelector(":scope > span").textContent.includes("draft the release notes")) ?? rows[0];
        window.__dt = new DataTransfer();
        from.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
        await new Promise((resolve) => setTimeout(resolve, 40));
        const box = to.getBoundingClientRect();
        to.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: window.__dt, clientY: box.top + box.height / 2 }));
        await new Promise((resolve) => setTimeout(resolve, 80));
        return to.className;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })
    results.push({
      name: 'a nest drop stays highlighted for the screenshot',
      ok: String(dropState.result?.value ?? '').includes('is-drop-inside'),
      detail: String(dropState.result?.value ?? ''),
    })
    const dropShot = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    writeFileSync(path.join(root, '.tmp', 'tasks-drop.png'), Buffer.from(dropShot.data, 'base64'))

    // The full board editor replaces its card, so the original button is
    // unmounted. Closing must focus the replacement button for that same card.
    const focusOutcome = await client.send('Runtime.evaluate', {
      expression: `(async () => {
        const checks = [];
        const tick = () => new Promise((resolve) => setTimeout(resolve, 80));
        const editButton = () => document.querySelector('[data-project-id="focus-project"] button[title="Edit"]');
        window.__showKanban();
        await tick();
        const card = document.querySelector('[data-project-id="focus-project"]');
        const readRects = [card.querySelector('.dsh-kanban-card-title'), card.querySelector('.dsh-kanban-md'), card.querySelector('.dsh-kanban-card-foot')].map((el) => {
          const rect = el.getBoundingClientRect();
          return { left: rect.left, top: rect.top };
        });
        const scrollBefore = window.scrollY;
        const readCardStyle = getComputedStyle(card);
        const readCardVisual = { backgroundColor: readCardStyle.backgroundColor, borderTopWidth: readCardStyle.borderTopWidth, borderTopColor: readCardStyle.borderTopColor };
        const readBodyFont = getComputedStyle(card.querySelector('.dsh-kanban-md')).fontFamily;
        let opener = editButton();
        opener.focus();
        opener.click();
        await tick();
        const editor = document.querySelector('.dsh-kanban-editor');
        const editRects = [editor.querySelector('.dsh-kanban-card-title'), editor.querySelector('.dsh-kanban-editor-body'), editor.querySelector('.dsh-kanban-card-foot')].map((el) => {
          const rect = el.getBoundingClientRect();
          return { left: rect.left, top: rect.top };
        });
        checks.push({
          name: "the editor keeps the title and body anchored with the footer aligned",
          ok: readRects.slice(0, 2).every((rect, index) => Math.abs(rect.left - editRects[index].left) < 1 && Math.abs(rect.top - editRects[index].top) < 1) && Math.abs(readRects[2].left - editRects[2].left) < 1,
          detail: JSON.stringify({ readRects, editRects }),
        });
        checks.push({ name: "opening the editor focuses the title without scrolling", ok: document.activeElement === editor.querySelector('.dsh-kanban-title-input') && window.scrollY === scrollBefore, detail: document.activeElement && document.activeElement.className });
        checks.push({ name: "raw Markdown is available immediately", ok: editor.querySelector('textarea.dsh-kanban-textarea') !== null && editor.querySelector('.dsh-kanban-md') === null });
        checks.push({ name: "the editor has no source or preview toggle", ok: editor.querySelector('button[title="Write"], button[title="Preview"]') === null, detail: editor.querySelector('.dsh-kanban-editor-actions').textContent });
        const sourceField = editor.querySelector('textarea.dsh-kanban-textarea');
        const sourceStyle = getComputedStyle(sourceField);
        const editorStyle = getComputedStyle(editor);
        const titleStyle = getComputedStyle(editor.querySelector('.dsh-kanban-title-input'));
        const saveStyle = getComputedStyle(editor.querySelector('button[aria-label="Save"]'));
        const cancelStyle = getComputedStyle(editor.querySelector('button[title="Cancel"]'));
        checks.push({ name: "the editor keeps the card's flat single-hairline surface", ok: editorStyle.backgroundColor === readCardVisual.backgroundColor && editorStyle.borderTopWidth === '1px' && readCardVisual.borderTopWidth === '1px', detail: editorStyle.borderTopWidth + " / " + editorStyle.borderTopColor });
        checks.push({ name: "the editor has no blue inset border", ok: !editorStyle.boxShadow.includes('inset'), detail: editorStyle.boxShadow });
        checks.push({ name: "the focused title keeps a neutral outline", ok: titleStyle.boxShadow === 'none' && titleStyle.outlineStyle === 'none', detail: titleStyle.boxShadow + " / " + titleStyle.outlineStyle });
        checks.push({ name: "save and cancel use the same neutral action color", ok: saveStyle.color === cancelStyle.color, detail: saveStyle.color + " / " + cancelStyle.color });
        checks.push({ name: "source typography stays aligned with the normal card", ok: sourceStyle.fontFamily === readBodyFont, detail: sourceStyle.fontFamily + " / " + readBodyFont });
        checks.push({ name: "the source background lets the card tint show through", ok: sourceStyle.backgroundColor === 'rgba(0, 0, 0, 0)', detail: sourceStyle.backgroundColor });
        sourceField.focus();
        await tick();
        const focusedSourceStyle = getComputedStyle(sourceField);
        checks.push({ name: "source focus uses a quiet neutral tint without a blue outline", ok: focusedSourceStyle.outlineStyle === 'none' && focusedSourceStyle.backgroundColor === 'rgba(15, 23, 42, 0.04)', detail: focusedSourceStyle.outlineStyle + " / " + focusedSourceStyle.backgroundColor });
        const sourceHeightBefore = sourceField.getBoundingClientRect().height;
        const expectedSourceHeight = parseFloat(sourceStyle.lineHeight) * 2 + parseFloat(sourceStyle.paddingTop) + parseFloat(sourceStyle.paddingBottom) + parseFloat(sourceStyle.borderTopWidth) + parseFloat(sourceStyle.borderBottomWidth);
        checks.push({ name: "the source editor fits its initial content", ok: Math.abs(sourceHeightBefore - expectedSourceHeight) < 2, detail: "actual " + sourceHeightBefore + ", expected " + expectedSourceHeight });
        editor.querySelector('.dsh-kanban-link-pr').click();
        await tick();
        const prField = editor.querySelector('textarea.dsh-kanban-textarea');
        checks.push({ name: "the source editor grows with inserted content", ok: prField.getBoundingClientRect().height > sourceHeightBefore + 1, detail: sourceHeightBefore + " -> " + prField.getBoundingClientRect().height });
        checks.push({ name: "Link PR inserts and selects the placeholder in source mode", ok: prField !== null && prField.value.includes('<!-- pr: owner/repo#123 -->') && prField.value.slice(prField.selectionStart, prField.selectionEnd) === "owner/repo#123", detail: prField && prField.value });
        document.querySelector('.dsh-kanban-editor button[title="Cancel"]').click();
        await tick();
        checks.push({ name: "cancel restores focus to the card's edit button", ok: document.activeElement === editButton(), detail: document.activeElement && document.activeElement.outerHTML.slice(0, 180) });
        opener = editButton();
        opener.focus();
        opener.click();
        await tick();
        document.querySelector('.dsh-kanban-editor button[aria-label="Save"]').click();
        await tick();
        checks.push({ name: "save restores focus to the card's edit button", ok: document.activeElement === editButton(), detail: document.activeElement && document.activeElement.outerHTML.slice(0, 180) });
        for (const scenario of [
          { name: "Ctrl+Enter saves and restores focus", key: "Enter", closes: true },
          { name: "Ctrl+S saves and restores focus", key: "s", closes: true },
          { name: "Escape cancels and restores focus", key: "Escape", closes: true },
        ]) {
          opener = editButton();
          opener.focus();
          opener.click();
          await tick();
          document.querySelector('.dsh-kanban-title-input').dispatchEvent(new KeyboardEvent("keydown", { key: scenario.key, ctrlKey: scenario.key !== "Escape", bubbles: true, cancelable: true }));
          await tick();
          checks.push({ name: scenario.name, ok: document.querySelector('.dsh-kanban-editor') === null && document.activeElement === editButton(), detail: document.activeElement && document.activeElement.className });
        }
        return checks;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (focusOutcome.exceptionDetails !== undefined) {
      throw new Error(`focus scenario threw: ${focusOutcome.exceptionDetails.exception?.description ?? focusOutcome.exceptionDetails.text}`)
    }
    results.push(...(focusOutcome.result?.value ?? []))

    const quickEditOutcome = await client.send('Runtime.evaluate', {
      expression: `(async () => {
        const checks = [];
        const tick = () => new Promise((resolve) => setTimeout(resolve, 100));
        const persist = () => new Promise((resolve) => setTimeout(resolve, 550));
        const setValue = (element, value) => {
          Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(element, value);
          element.dispatchEvent(new Event("input", { bubbles: true }));
        };
        const press = (element, key) => element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        window.__showKanban();
        await tick();
        const card = document.querySelector('[data-project-id="focus-project"]');
        const title = card.querySelector('.dsh-kanban-card-title');
        checks.push({ name: "the normal card exposes its title as an inline input", ok: title !== null && title.tagName === "INPUT", detail: title && title.tagName });
        if (title !== null && title.tagName === "INPUT") {
          title.focus();
          setValue(title, "Focus return quick edit");
          press(title, "Enter");
          await persist();
          checks.push({
            name: "editing the normal title saves through the board and Enter leaves the field",
            ok: window.__boardPayload.projects[0].title === "Focus return quick edit" && document.activeElement !== title && document.querySelector('.dsh-kanban-editor') === null,
            detail: window.__boardPayload.projects[0].title,
          });
        }
        const prButton = card.querySelector('button[title="Link PR"]');
        checks.push({ name: "the normal card has an add-PR action", ok: prButton !== null, detail: prButton === null ? "missing" : prButton.outerHTML.slice(0, 120) });
        if (prButton === null) return checks;
        const scrollBeforePr = window.scrollY;
        prButton.click();
        await tick();
        let popup = card.querySelector('.dsh-kanban-pr-popover');
        let input = popup === null ? null : popup.querySelector('input');
        checks.push({
          name: "add PR opens a focused popover inside the same card",
          ok: popup !== null && popup.getAttribute("role") === "dialog" && document.activeElement === input && document.querySelector('.dsh-kanban-editor') === null,
          detail: popup === null ? "missing" : popup.outerHTML.slice(0, 180),
        });
        if (input === null) return checks;
        const popupRect = popup.getBoundingClientRect();
        const popupCenterHit = document.elementFromPoint(popupRect.left + popupRect.width / 2, popupRect.top + popupRect.height / 2);
        checks.push({
          name: "the PR popover stays visible without clipping or scrolling",
          ok: getComputedStyle(card).overflow === "visible" && popupRect.left >= 0 && popupRect.right <= window.innerWidth && popupRect.bottom <= window.innerHeight && popup.contains(popupCenterHit) && window.scrollY === scrollBeforePr,
          detail: JSON.stringify({ overflow: getComputedStyle(card).overflow, left: popupRect.left, right: popupRect.right, bottom: popupRect.bottom, scrollY: window.scrollY, hit: popupCenterHit && popupCenterHit.className }),
        });
        const notesBefore = window.__boardPayload.projects[0].notes;
        setValue(input, "not-a-pr");
        press(input, "Enter");
        await tick();
        checks.push({
          name: "invalid PR input stays in the popover with an inline error",
          ok: card.querySelector('.dsh-kanban-pr-popover [role="alert"]') !== null && window.__boardPayload.projects[0].notes === notesBefore,
          detail: card.querySelector('.dsh-kanban-pr-popover') && card.querySelector('.dsh-kanban-pr-popover').textContent,
        });
        input = card.querySelector('.dsh-kanban-pr-popover input');
        setValue(input, "https://github.com/owner/repo/pull/123");
        press(input, "Enter");
        await persist();
        checks.push({
          name: "Enter adds a canonical PR marker and shows the existing PR strip",
          ok: window.__boardPayload.projects[0].notes.includes('<!-- pr: owner/repo#123 -->') && card.querySelector('.dsh-kanban-pr-popover') === null && card.querySelector('.dsh-kanban-prs') !== null,
          detail: window.__boardPayload.projects[0].notes,
        });
        checks.push({ name: "successful PR entry returns focus to its opener", ok: document.activeElement === prButton, detail: document.activeElement && document.activeElement.title });
        prButton.click();
        await tick();
        press(card.querySelector('.dsh-kanban-pr-popover input'), "Escape");
        await tick();
        checks.push({ name: "Escape closes the PR popover and restores focus", ok: card.querySelector('.dsh-kanban-pr-popover') === null && document.activeElement === prButton, detail: document.activeElement && document.activeElement.title });
        prButton.click();
        await tick();
        document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        await tick();
        checks.push({ name: "clicking outside closes the local PR popover", ok: card.querySelector('.dsh-kanban-pr-popover') === null, detail: card.querySelector('.dsh-kanban-pr-popover') === null ? "closed" : "still open" });
        prButton.click();
        await tick();
        return checks;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (quickEditOutcome.exceptionDetails !== undefined) {
      throw new Error(`quick-edit scenario threw: ${quickEditOutcome.exceptionDetails.exception?.description ?? quickEditOutcome.exceptionDetails.text}`)
    }
    results.push(...(quickEditOutcome.result?.value ?? []))
    const prShot = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    writeFileSync(path.join(root, '.tmp', 'pr-popover.png'), Buffer.from(prShot.data, 'base64'))

    const undoOutcome = await client.send('Runtime.evaluate', {
      expression: `(async () => {
        const checks = [];
        const tick = () => new Promise((resolve) => setTimeout(resolve, 80));
        const editButton = () => document.querySelector('[data-project-id="focus-project"] button[title="Edit"]');
        const setValue = (element, value) => {
          const prototype = element.tagName === "INPUT" ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, value);
          element.dispatchEvent(new Event("input", { bubbles: true }));
        };
        const press = (element, key, extra) => {
          element.dispatchEvent(new KeyboardEvent("keydown", Object.assign({ key, bubbles: true, cancelable: true }, extra || {})));
        };
        const open = async () => {
          editButton().click();
          await tick();
          return document.querySelector('.dsh-kanban-editor');
        };
        const cancel = async () => {
          document.querySelector('.dsh-kanban-editor button[title="Cancel"]').click();
          await tick();
        };

        window.__showKanban();
        await tick();
        let editor = await open();
        let field = editor.querySelector('.dsh-kanban-title-input');
        const scrollBefore = window.scrollY;
        setValue(field, "Focus return edited");
        await tick();
        press(field, "z", { ctrlKey: true });
        await tick();
        const titleUndone = field.value === "Focus return";
        checks.push({ name: "Ctrl+Z undoes a title edit without moving focus or scroll", ok: titleUndone && document.activeElement === field && window.scrollY === scrollBefore, detail: field.value });
        press(field, "y", { ctrlKey: true });
        await tick();
        checks.push({ name: "Ctrl+Y redoes a title edit", ok: titleUndone && field.value === "Focus return edited", detail: field.value });
        press(field, "z", { ctrlKey: true });
        await tick();
        const titleUndoneAgain = field.value === "Focus return";
        press(field, "z", { ctrlKey: true, shiftKey: true });
        await tick();
        checks.push({ name: "Ctrl+Shift+Z also redoes a title edit", ok: titleUndoneAgain && field.value === "Focus return edited", detail: field.value });
        press(field, "z", { ctrlKey: true });
        await tick();
        const titleReadyForBranch = field.value === "Focus return";
        setValue(field, "A different title");
        await tick();
        press(field, "y", { ctrlKey: true });
        await tick();
        checks.push({ name: "a new title edit clears the redo branch", ok: titleReadyForBranch && field.value === "A different title", detail: field.value });
        await cancel();

        editor = await open();
        const sourceToggle = editor.querySelector('button[title="Write"]');
        if (sourceToggle !== null) sourceToggle.click();
        await tick();
        field = editor.querySelector('textarea.dsh-kanban-textarea');
        const initialNotes = field.value;
        const oneAt = initialNotes.indexOf("one");
        field.focus();
        field.setSelectionRange(oneAt, oneAt + 3);
        press(field, "b", { ctrlKey: true });
        await tick();
        checks.push({ name: "source formatting changes the draft", ok: field.value.includes("**one**"), detail: field.value });
        press(field, "z", { ctrlKey: true });
        await tick();
        const sourceUndone = field.value === initialNotes;
        checks.push({ name: "Ctrl+Z undoes source formatting without leaving source mode", ok: sourceUndone && document.activeElement === field && editor.querySelector('textarea.dsh-kanban-textarea') === field, detail: field.value });
        press(field, "y", { ctrlKey: true });
        await tick();
        checks.push({ name: "Ctrl+Y redoes source formatting", ok: sourceUndone && field.value.includes("**one**"), detail: field.value });
        await cancel();

        editor = await open();
        field = editor.querySelector('.dsh-kanban-title-input');
        setValue(field, "Focus return edited");
        await tick();
        const renderedSourceToggle = editor.querySelector('button[title="Write"]');
        if (renderedSourceToggle !== null) renderedSourceToggle.click();
        await tick();
        field = editor.querySelector('textarea.dsh-kanban-textarea');
        setValue(field, "- [ ] one edited\\n- [x] two");
        await tick();
        press(field, "z", { ctrlKey: true });
        await tick();
        const taskUndone = field.value === "- [ ] one\\n- [x] two";
        checks.push({ name: "Ctrl+Z undoes a source draft in place", ok: taskUndone && document.activeElement === field, detail: field.value });
        press(field, "z", { ctrlKey: true });
        await tick();
        const titleUndoneFromTask = editor.querySelector('.dsh-kanban-title-input').value === "Focus return";
        checks.push({ name: "source and title edits share one undo history", ok: taskUndone && titleUndoneFromTask, detail: editor.querySelector('.dsh-kanban-title-input').value });
        press(field, "y", { ctrlKey: true });
        await tick();
        const titleRedoneFromTask = editor.querySelector('.dsh-kanban-title-input').value === "Focus return edited";
        checks.push({ name: "redo restores the title before the later source edit", ok: titleUndoneFromTask && titleRedoneFromTask, detail: editor.querySelector('.dsh-kanban-title-input').value });
        press(field, "y", { ctrlKey: true });
        await tick();
        checks.push({ name: "redo restores the source draft in place", ok: taskUndone && titleRedoneFromTask && field.value === "- [ ] one edited\\n- [x] two" && document.activeElement === field, detail: field.value });
        await cancel();
        return checks;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (undoOutcome.exceptionDetails !== undefined) {
      throw new Error(`undo scenario threw: ${undoOutcome.exceptionDetails.exception?.description ?? undoOutcome.exceptionDetails.text}`)
    }
    results.push(...(undoOutcome.result?.value ?? []))
    const completedOutcome = await client.send('Runtime.evaluate', {
      expression: `(async () => {
        const checks = [];
        const tick = () => new Promise((resolve) => setTimeout(resolve, 100));
        const toggle = () => document.querySelector('.dsh-kanban-completed-toggle');
        const doneCard = () => document.querySelector('[data-project-id="completed-project"]');
        const focusCard = () => document.querySelector('[data-project-id="focus-project"]');
        const chip = (label) => [...document.querySelectorAll('.dsh-kanban-chip')].find((button) => button.textContent === label);
        window.__showKanban();
        await tick();
        checks.push({ name: "All starts without completed projects and exposes an unpressed toggle", ok: toggle() !== null && toggle().getAttribute('aria-pressed') === 'false' && doneCard() === null && focusCard() !== null });
        const filterRect = document.querySelector('.dsh-kanban-filters').getBoundingClientRect();
        const toggleRect = toggle().getBoundingClientRect();
        checks.push({ name: "the completed toggle aligns precisely with the filter group", ok: toggleRect.width === 30 && toggleRect.height === 30 && Math.abs(toggleRect.top - filterRect.top) < 1 && Math.abs(toggleRect.height - filterRect.height) < 1, detail: JSON.stringify({ toggle: toggleRect.toJSON(), filters: filterRect.toJSON() }) });
        toggle().click();
        await tick();
        checks.push({ name: "the completed toggle reveals done projects in All", ok: toggle().getAttribute('aria-pressed') === 'true' && doneCard() !== null && focusCard() !== null });
        toggle().click();
        await tick();
        chip('Done').click();
        await tick();
        checks.push({ name: "the explicit Done filter still shows completed projects", ok: toggle().getAttribute('aria-pressed') === 'false' && doneCard() !== null && focusCard() === null });
        chip('All').click();
        await tick();
        checks.push({ name: "returning to All hides completed projects again", ok: doneCard() === null && focusCard() !== null });
        toggle().click();
        await tick();
        const root = document.querySelector('.dsh-kanban-root');
        root.style.width = '360px';
        await tick();
        const bar = document.querySelector('.dsh-kanban-filter-bar').getBoundingClientRect();
        const narrowToggle = toggle().getBoundingClientRect();
        checks.push({ name: "the completed toggle remains visible and contained on a narrow board", ok: narrowToggle.left >= bar.left && narrowToggle.right <= bar.right + 1 && root.scrollWidth <= root.clientWidth + 1, detail: JSON.stringify({ bar: bar.toJSON(), toggle: narrowToggle.toJSON(), scrollWidth: root.scrollWidth, clientWidth: root.clientWidth }) });
        return checks;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (completedOutcome.exceptionDetails !== undefined) {
      throw new Error(`completed-toggle scenario threw: ${completedOutcome.exceptionDetails.exception?.description ?? completedOutcome.exceptionDetails.text}`)
    }
    results.push(...(completedOutcome.result?.value ?? []))
    const flagOutcome = await client.send('Runtime.evaluate', {
      expression: `(async () => {
        const checks = [];
        const tick = () => new Promise((resolve) => setTimeout(resolve, 40));
        window.__showKanban();
        await tick();
        const rows = () => [...document.querySelectorAll('[data-project-id="focus-project"] li.dsh-kanban-task')];
        const flagBtn = (row) => row.querySelector(':scope > .dsh-kanban-task-flag-btn');
        const textSpan = (row) => row.querySelector(':scope > span');
        const plainLeftBefore = textSpan(rows()[0]).getBoundingClientRect().left;
        const siblingLeftBefore = textSpan(rows()[1]).getBoundingClientRect().left;
        flagBtn(rows()[0]).click();
        await tick();
        checks.push({ name: "clicking the trailing flag button flags the row without opening text edit", ok: rows()[0].classList.contains('is-flagged') && flagBtn(rows()[0]).getAttribute('aria-pressed') === 'true' && document.querySelector('textarea.dsh-kanban-task-input') === null });
        const flaggedLeftAfter = textSpan(rows()[0]).getBoundingClientRect().left;
        checks.push({ name: "flagging a task keeps sibling text columns aligned", ok: Math.abs(flaggedLeftAfter - plainLeftBefore) < 0.5 && Math.abs(flaggedLeftAfter - siblingLeftBefore) < 0.5, detail: plainLeftBefore + " -> " + flaggedLeftAfter });
        textSpan(rows()[0]).click();
        await tick();
        let field = document.querySelector('textarea.dsh-kanban-task-input');
        checks.push({ name: "editing a flagged task hides the raw ! prefix", ok: field !== null && field.value === 'one', detail: field && field.value });
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', altKey: true, bubbles: true, cancelable: true }));
        await tick();
        field = document.querySelector('textarea.dsh-kanban-task-input');
        checks.push({ name: "Alt+F toggles the flag while staying focused in the inline editor", ok: field !== null && document.activeElement === field && flagBtn(rows()[0]).getAttribute('aria-pressed') === 'false' });
        flagBtn(rows()[0]).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        flagBtn(rows()[0]).click();
        await tick();
        field = document.querySelector('textarea.dsh-kanban-task-input');
        checks.push({ name: "clicking the flag button while editing toggles it without blurring", ok: field !== null && document.activeElement === field && flagBtn(rows()[0]).getAttribute('aria-pressed') === 'true' });
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await tick();
        rows()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        await tick();
        checks.push({ name: "double-clicking a task row no longer hijacks the flag", ok: flagBtn(rows()[1]).getAttribute('aria-pressed') === 'false' });
        return checks;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (flagOutcome.exceptionDetails !== undefined) {
      throw new Error(`flag scenario threw: ${flagOutcome.exceptionDetails.exception?.description ?? flagOutcome.exceptionDetails.text}`)
    }
    results.push(...(flagOutcome.result?.value ?? []))
    const completedShot = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    writeFileSync(path.join(root, '.tmp', 'completed-toggle.png'), Buffer.from(completedShot.data, 'base64'))
    await client.send('Runtime.evaluate', {
      expression: `(async () => {
        document.querySelector('.dsh-kanban-root').style.width = '';
        window.__showKanban();
        await new Promise((resolve) => setTimeout(resolve, 100));
      })()`,
      awaitPromise: true,
    })
    await client.send('Runtime.evaluate', {
      expression: `(async () => {
        document.querySelector('[data-project-id="focus-project"] button[title="Edit"]').click();
        await new Promise((resolve) => setTimeout(resolve, 80));
      })()`,
      awaitPromise: true,
    })
    const editorShot = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    writeFileSync(path.join(root, '.tmp', 'project-editor.png'), Buffer.from(editorShot.data, 'base64'))
    return results
  } finally {
    if (client.ws !== null) await client.send('Browser.close').catch(() => {})
    client.close()
    await SECONDS(300)
    if (child.exitCode === null) child.kill()
  }
}

/** The style block of the bundle, so the harness looks like the board. */
const bundle = readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')
const cssMatch = /const CSS = `([\s\S]*?)`;\n\n\t\tfunction injectStyles/.exec(bundle)
if (cssMatch === null) throw new Error('CSS block not found in lib/client.js')
const CSS = cssMatch[1]

mkdirSync(path.join(root, '.tmp'), { recursive: true })
const htmlPath = path.join(root, '.tmp', 'tasks-harness.html')
writeFileSync(htmlPath, buildPage())

console.log('\ninline task editor (headless Chrome)')
const results = await run({ htmlPath })
let failures = 0
for (const result of results) {
  if (result.ok) {
    console.log(`  ok  ${result.name}`)
  } else {
    failures += 1
    console.error(`FAIL  ${result.name}${(result.detail ?? '').length > 0 ? `\n      ${result.detail}` : ''}`)
  }
}
console.log(`\n${results.length - failures}/${results.length} checks passed, screenshot: .tmp/tasks-editor.png\n`)
if (failures > 0) process.exitCode = 1
