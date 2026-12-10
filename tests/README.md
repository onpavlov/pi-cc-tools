# Tests for `extensions/cc-tools/index.ts`

177 offline tests for the Claude-Code-style tool renderer. No model, no terminal, no
real session: they import the extension through `jiti` the same way pi does,
drive lifecycle events through a stub `ExtensionAPI`, and render components
through the container pi's transcript uses.

```bash
npm test
```

Exit code is non-zero when anything fails, so it can gate a commit.

## Why one process per file

`install(pi)` patches `ToolExecutionComponent.prototype` and keeps the patch
state on that prototype (`Symbol.for("cc-tools:patch:v1")`). In a single
process every file would inherit the previous file's runs, timers and reveal
state. `run.mjs` therefore spawns each `*.test.mjs` in its own process.

To test a modified copy of the extension (mutation checks):

```bash
CC_TOOLS_EXTENSION=/tmp/variant.ts npm test
```

## Files

| File | Covers |
| --- | --- |
| `live-row.test.mjs` | verb/detail per tool, command line, program extraction, path shortening, one-row rule, a finished row kept with its check/cross until the next call or the summary, hand-over only once the call's arguments are complete, two calls running at once still keeping a single row, `hideComponent`, expanded fallback, output never leaking into a row, the fixed-height activity slot and its hand-over between calls |
| `codemode.test.mjs` | the script preview line (`// @options:` and blank lines skipped), nested tool/MCP calls with status, preview and duration, the newest-eight window with its "earlier calls" hint, cancelled calls of an aborted script, the raised activity slot a tall row leaves behind, width truncation, the `result.details.calls` fallback after a reload, reveal mode, and counter isolation (one `codemode` call, never one per nested call) |
| `summary.test.mjs` | category phrases and their order, singular/plural, `×N` list for other tools, mcp name shortening, thinking threshold, `1m`/`2m 5s` durations, worked-time fallback, the summary band (marker, rule, blank lines), one summary per run, replay counts |
| `file-changes.test.mjs` | the file-changes setting: a settled `edit`/`write`/`apply_patch` call keeps the host's own block (compared against the untouched prototype `render`), its order, the summary band after it, custom tool renderers, `Ctrl+O`, the open run before the settle, a reopened run, all rows, replay, `/reload`, counters, the renderer off, switching the setting mid-session and a click inside the block |
| `layout.test.mjs` | widths 1…200 for live/summary/fallback rows, all-rows mode keeping every call's row and closing with the summary band last, the rule spanning each width, the one-column band without a rule, zero and negative widths, ellipsis cut, ANSI styling not inflating the measured width |
| `state.test.mjs` | `agent_before_settle` / `agent_settled` persistence, settle idempotency, new prompt vs custom-message runs, `agent_start` reopening, `message_end` counting and dedupe, `session_start`/`session_shutdown` resets, replay of a whole branch |
| `ticker.test.mjs` | the elapsed-seconds timer: arming, advancing, partial results, missing `requestRender`, stopping when the call finishes or the run settles, per-call restart, recorded duration, completion timing without `durationMs` (success, failure, and recreated components), a finished row staying put without repaints |
| `pulse.test.mjs` | the live marker's glow: the phase curve (bounded, a pure function of the clock), hue and chroma held while the lightness travels both sides of the accent, one-cell width at every phase, animation cadence, plain fallback without concrete theme colours (including a custom theme handing out strings), static dot on a finished row, static summary band, the timer stopping on `/cc-tools off` and `reveal` |
| `thinking.test.mjs` | hidden-thinking placeholder removal, blank-line cleanup, thinking-only messages, label-driven matching, behaviour when compact tools are off |
| `commands.test.mjs` | `/cc-tools on\|off\|toggle\|reveal\|hide\|edit-keep\|edit-collapse`, invalid option, the state named by every answer, click-to-reveal (the revealed rows keep the live row shape), repeated reveal of an older failed call without `durationMs`, clicks that belong to the host |
| `settings.test.mjs` | the `/cc-tools` menu (opens with the persisted values, a change is applied and written, escape closes it, a non-TUI mode is refused, a corrupt file falls back, the file-changes row shows and writes its value) and the settings file: the state written by an earlier session is restored on install, a missing key means collapsed, shortcuts persist as well |
| `nested-session.test.mjs` | a nested session in one process (`@tintinweb/pi-subagents` runs a subagent through `createAgentSession`): its factory does not reset the parent's live run, its tool calls never enter the parent's run or its counters, its `session_shutdown` leaves the parent's rows alone, the parent still settles with its summary, and a session that shut down hands ownership to the next one |
| `reload.test.mjs` | `/reload` semantics: an older copy's wrapper switched off, a repeated install not stacking, a reload swapping closures while keeping counters, the new code rendering immediately, completion timing surviving a closure reload without stacking result wrappers, the thinking filter rebuilding, parent tracking rebuilt, and the run map a reload clears being rebuilt from the branch instead of leaving fallback rows |
| `robustness.test.mjs` | legacy patch state disabled on load, double install (`/reload`) not double-wrapping, orphan components, missing `toolCallId`, missing theme, throwing lifecycle context, opt-in tracing |

## Adding a test

```js
import { createPi, loadExtension, makeTool, makeUi, test, tree, toolResult, runTests } from "./harness.mjs";

const install = await loadExtension();
const { api, emit } = createPi();
install(api);

const ui = makeUi();
const tool = makeTool(ui, { cwd: "/work/project" });

test("what it must do", async () => {
	const box = tree();
	box.add(tool("bash", "id-1", { command: "ls" })).markExecutionStarted();
	assert.equal(box.rows()[0], " ● Running ls · 0s");
});

await runTests("<file name>");
```

Notes:

- `makeUi({...})` overrides `requestRender`, `notify`, `theme`; the timer tests
  count repaint requests through it.
- `THEME` is the real theme instance pi installs when the harness loads; pass it
  as `makeUi({ theme: THEME })` to exercise styling and the pulse. Without it the
  stub theme renders plain text.
- `box.rows()` and `box.frame()` strip ANSI, which is what layout tests want. For
  colours, render through `box.container.render(width)` and read the escapes.
- Tool ids must be unique within a test run: the extension maps ids to runs.
- A component only joins a run on its first render, so call `box.text()` once
  after adding it when a test depends on the row it just created.
- Prefer `box.rows()` (visible rows) over indexing `frame()`, which includes the
  empty padding row.

## Coverage of known regressions

Each of these was a real bug; the test named in brackets fails if it comes back.

| Regression | Test |
| --- | --- |
| Counters stuck at zero because `tool_execution_start` never arrived | `live-row: a finished call keeps its row until the run settles into its summary` + `ticker: a component that never saw executionStarted still ticks` |
| Frozen `· 0s` on a command that streams output then runs silently | `ticker: a streamed partial result does not stop the timer` |
| Ticker frozen because nobody repaints without pi's spinner | `ticker: the timer asks for a repaint and the elapsed seconds advance` |
| Subagent notifications resetting the turn's counters | `state: a custom message continues the same run…` |
| `TypeError: Cannot read properties of null (reading 'progress')` | `robustness: a component without a toolCallId does not throw` |
| Rows hidden forever after tree navigation/compaction | `live-row: the next call takes the line over from a finished one` |
| Double patching after `/reload` | `robustness: a second install (reload) reuses the patch` |
| `/reload` silently keeping the previous code (stale closures) | `reload: the reloaded module's code answers immediately` |
| Stale live row surviving a session switch | `state: session_shutdown drops the live run` |
| Placeholder `Thinking…` line visible above the answer | `thinking: the placeholder is dropped and the answer is kept` |
| Stale `Running … · 0s` row hanging after a finished/failed call | `live-row: a finished call keeps its row until the run settles into its summary`, `live-row: a failed call keeps its row with a cross instead of a check` |
| The row blinking out between short commands | `live-row: a finished call keeps its row until the run settles into its summary`, `live-row: the next call replaces a finished row without a blank frame` |
| A done row still claiming to run | `live-row: a finished call keeps its row until the run settles into its summary` |
| A finished row still requesting repaints | `ticker: a finished call keeps its row and stops the timer` |
| A failed/blocked call's timer growing whenever its tools are revealed | `commands: revealing an older failed call without durationMs keeps its completion time`, `ticker: a failed call without durationMs freezes at completion` |
| A failed call marked with a green check | `live-row: the check and the cross use the theme's success and error tokens` |
| A settled call reappearing as an activity row when the run is reopened | `state: agent_start reopens a settled run…` |
| Timer jumping back from `1s` to `0s` mid-call | `ticker: a partial result carrying durationMs 0 does not reset the timer` |
| Summary counting subagent/nested calls (`spawned 10 agents` for 5) | `summary: calls the transcript never announced are not counted` |
| `Running (Macintosh;` for `UA="Mozilla/5.0 (Macintosh; …" cmd` | `live-row: the program name skips env assignments…` |
| Output jumping while tools come and go at the transcript end | `live-row: the reserved slot keeps the frame height steady…`, `live-row: a short live row still fills the slot` |
| Revealed rows flattening to one unseparated line per call | `layout: all rows mode keeps every call on its own row and closes with the summary` |
| A long `bash` command labelled by its `cd …` prefix instead of the real program | `layout: all rows mode keeps every call on its own row and closes with the summary` |
| Two rows holding the activity slot at once when a call is replaced | `live-row: only one call reserves the slot at a time`, `live-row: an announced call without a component does not drop the slot` |
| Two concurrent tool calls each drawing a row for one frame (the transcript grows and the screen jumps) | `live-row: two calls running at once keep a single row` |
| The slot vanishing while the model streams the next call's arguments | `live-row: a call whose component appears before it is announced keeps the slot` |
| Empty `Running… · 0s` flashing, then the command growing chunk by chunk while arguments stream | `live-row: the first call draws nothing while its arguments are still streaming`, `live-row: a call whose component appears before it is announced keeps the slot` |
| The reserved slot surviving into the settled summary | `live-row: the reservation is dropped when the run settles` |
| A `codemode` row saying only `code` while the script's work stays invisible | `codemode: a codemode call shows its first meaningful script line`, `codemode: nested calls are drawn under the codemode row with status and duration` |
| Nested calls counted as the main agent's work | `codemode: the summary still counts one codemode call, never a call per nested tool` |
| A subagent's script listing its calls under the main agent's row | `codemode: a call the transcript never announced is not tracked (a subagent's script)` |
| The activity area shrinking when a tall codemode row hands the line over | `codemode: a tall codemode row raises the slot for the rest of the run` |
| Nested calls vanishing after `/reload` | `codemode: the row falls back to codemode's own call log when the events are gone` |
| Parent tracking wrapped twice after `/reload` | `reload: a reload rebuilds parent tracking without stacking` |
| A static `●` giving no sign that a long call is still alive | `pulse: the running marker shimmers at animation cadence`, `pulse: the fading marker stays one cell and the row layout is unchanged` |
| The dot reflowing the row or stretching the activity slot while it fades | `pulse: the fading marker stays one cell and the row layout is unchanged` |
| A pulse timer surviving `/cc-tools off` or `/cc-tools reveal` | `pulse: /cc-tools off stops the pulse timer`, `pulse: /cc-tools reveal stops the pulse timer` |
| A finished row or the settled summary band still animating | `pulse: a finished call keeps a static check instead of pulsing`, `pulse: a settled run's summary band stays static` |
| A theme without concrete colours animating, or crashing on the pulse | `pulse: without a theme the dot is plain and no animation is armed`, `pulse: a custom theme handing out string colours keeps a static dot` |
| The fade desyncing after a skipped frame or a `/reload` | `pulse: the glow depends on the clock only, never on a frame count` |
| The pulse fading away entirely instead of glowing | `pulse: the glow is bounded and reaches both of its ends` |
| The dot greying out toward the background instead of glowing | `pulse: the glow keeps the accent's hue and chroma` |
| The glow only brightening (or only dimming) around the accent | `pulse: the dot brightens above and dims below the accent` |
