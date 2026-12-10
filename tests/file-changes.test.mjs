/**
 * File changes that stay in the transcript.
 *
 * With the file-changes setting on, a settled turn draws an `edit` or `write`
 * call with the host's own renderer — the diff, the first lines of the written
 * file, whatever a custom tool renderer prints — instead of folding it into the
 * summary band. The block is compared against the prototype's untouched
 * `render`, so "the host's own output" is checked literally instead of by
 * matching a few fragments.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import {
	HIDDEN_OUTPUT,
	SETTINGS_PATH,
	createPi,
	host,
	loadExtension,
	makeTool,
	makeUi,
	reloadExtension,
	runTests,
	test,
	toolResult,
	tree,
	tui,
} from "./harness.mjs";

/** The host renderer, captured before the extension wraps the prototype. */
const hostRender = host.ToolExecutionComponent.prototype.render;

const install = await loadExtension();
const { api, commands, emit } = createPi();
install(api);

const ui = makeUi();
const tool = makeTool(ui, { cwd: "/work/project" });
const command = (arg) => commands.get("cc-tools").handler(arg, { ui });

/** Settings the renderer already runs with. */
let appliedSettings;

/** Install a freshly evaluated copy of the extension, the way `/reload` does. */
async function reload() {
	const factory = await reloadExtension();
	factory(api);
}

/**
 * Apply the renderer settings: the file first, then a fresh module, because
 * installing the running module again is a no-op and would keep the old file.
 */
async function useSettings(settings) {
	const serialized = JSON.stringify(settings);
	if (serialized === appliedSettings) return;
	writeFileSync(SETTINGS_PATH, `${serialized}\n`);
	await reload();
	appliedSettings = serialized;
}

async function startRun(branch) {
	await emit("session_start", {}, { ui, sessionManager: { getBranch: () => branch ?? [] } });
	await emit("before_agent_start", { messageType: "user" }, { ui });
}

/** One assistant message announcing the given `[id, name]` calls. */
function assistantWith(calls) {
	return {
		message: {
			role: "assistant",
			content: calls.map(([id, name]) => ({ type: "toolCall", id, name, arguments: {} })),
		},
	};
}

/** Announce a turn and settle it, so its calls are history. */
async function settle(calls) {
	await startRun();
	await emit("message_end", assistantWith(calls), { ui });
	await emit("agent_before_settle", {}, { ui });
}

/** A component whose call is already finished, the way pi leaves it after a call. */
function finished(name, id, args, result = toolResult()) {
	const call = tool(name, id, args);
	call.markExecutionStarted();
	call.updateResult(result);
	return call;
}

const EDIT_ARGS = { path: "/work/project/src/a.ts" };
const WRITE_ARGS = { path: "/work/project/src/b.ts", content: "export const b = 1;\n" };
const KEEP = { enabled: true, revealAll: false, keepFileChanges: true };

// ---------------------------------------------------------------------------
test("a settled edit keeps the host's own output", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-edit-1", "edit"],
		["fc-patch-1", "apply_patch"],
	]);
	const box = tree();
	box.add(finished("edit", "fc-edit-1", EDIT_ARGS));
	box.add(finished("apply_patch", "fc-patch-1", EDIT_ARGS));

	const rows = box.rows();
	assert.equal(
		rows.filter((row) => row.includes(HIDDEN_OUTPUT)).length,
		2,
		"both calls keep their own output",
	);
	assert.ok(
		!rows.some((row) => row.includes("Editing") || row.includes("Patching")),
		"the compact rows are gone",
	);
});

test("the kept block is exactly the host render", async () => {
	await useSettings(KEEP);
	// A shell call after the edit keeps the summary band off the edit's own block.
	await settle([
		["fc-edit-2", "edit"],
		["fc-edit-3", "bash"],
	]);

	const reference = finished("edit", "fc-edit-2", EDIT_ARGS);
	const kept = finished("edit", "fc-edit-2", EDIT_ARGS);
	assert.deepEqual(kept.render(80), hostRender.call(reference, 80), "no line is added, dropped or restyled");
});

test("a settled write keeps the host's own output", async () => {
	await useSettings(KEEP);
	// A shell call after the write keeps the summary band off the write's own block.
	await settle([
		["fc-write-1", "write"],
		["fc-write-2", "bash"],
	]);
	const box = tree();
	const call = box.add(finished("write", "fc-write-1", WRITE_ARGS));

	const rows = box.rows();
	assert.ok(rows.some((row) => row.includes(HIDDEN_OUTPUT)));
	assert.ok(!rows.some((row) => row.includes("Writing")));

	const reference = finished("write", "fc-write-1", WRITE_ARGS);
	assert.deepEqual(call.render(80), hostRender.call(reference, 80), "the block is the host render");
});

test("with the setting off a settled edit collapses as before", async () => {
	await useSettings({ enabled: true, revealAll: false, keepFileChanges: false });
	await settle([
		["fc-off-1", "edit"],
		["fc-off-2", "write"],
		["fc-off-3", "bash"],
	]);
	const box = tree();
	box.add(finished("edit", "fc-off-1", EDIT_ARGS));
	box.add(finished("write", "fc-off-2", WRITE_ARGS));
	box.add(finished("bash", "fc-off-3", { command: "git status" }));

	const rows = box.rows();
	assert.equal(rows.length, 2, "the summary line and its rule only");
	assert.match(rows[0], /edited 2 files/);
	assert.ok(!rows.some((row) => row.includes("Running git")), "no row for the shell call either");
});

test("two changes keep the order of their calls", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-order-1", "edit"],
		["fc-order-2", "bash"],
		["fc-order-3", "write"],
	]);
	const box = tree();
	box.add(finished("edit", "fc-order-1", EDIT_ARGS));
	box.add(finished("bash", "fc-order-2", { command: "git status" }));
	box.add(finished("write", "fc-order-3", WRITE_ARGS));

	const rows = box.rows();
	const text = box.text();
	assert.equal(
		rows.filter((row) => row.includes(HIDDEN_OUTPUT)).length,
		2,
		"both changes are drawn as blocks of their own",
	);
	assert.ok(text.indexOf("a.ts") >= 0, "the edit block is drawn");
	assert.ok(text.indexOf("b.ts") > text.indexOf("a.ts"), "the blocks follow the order of the calls");
	assert.ok(!text.includes("Running git"), "the shell call stays in the summary only");
	assert.ok(!text.includes("Writing"), "no compact row for the write call");
});

test("a click inside the kept block expands the call", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-click-1", "bash"],
		["fc-click-2", "edit"],
	]);
	const box = tree();
	const other = box.add(finished("bash", "fc-click-1", { command: "git status" }));
	const call = box.add(finished("edit", "fc-click-2", EDIT_ARGS));

	const lines = call.render(80);
	const diffLine = lines.findIndex((line) => line.includes(HIDDEN_OUTPUT)) + 1;
	const bandLine = lines.findIndex((line) => line.includes("edited 1 file")) + 1;
	assert.ok(diffLine > 0 && bandLine > diffLine, "the block sits above the band");

	const at = (y, height) => ({ type: "click", button: "left", x: 1, y, height, width: 80 });
	assert.equal(call.handleMouse(at(diffLine, lines.length))?.handled, true, "pi handles the click");
	assert.equal(call.expanded, true, "the call opens like every other call");
	assert.deepEqual(other.render(80), [], "the layout did not switch to all rows");

	const fresh = box.add(finished("edit", "fc-click-2", EDIT_ARGS));
	const freshLines = fresh.render(80);
	const freshBand = freshLines.findIndex((line) => line.includes("edited 1 file")) + 1;
	assert.deepEqual(
		fresh.handleMouse(at(freshBand, freshLines.length)),
		{ handled: true },
		"the band still toggles the layout",
	);
	assert.ok(other.render(80).join("\n").includes("Running git"), "the band switched every row on");
	// The click left the renderer in all rows mode: the next test has to reload
	// the settings file instead of trusting the cached ones.
	appliedSettings = undefined;
});

test("the summary band follows the last kept block", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-band-1", "bash"],
		["fc-band-2", "edit"],
	]);
	const box = tree();
	box.add(finished("bash", "fc-band-1", { command: "git status" }));
	box.add(finished("edit", "fc-band-2", EDIT_ARGS));

	const rows = box.rows();
	assert.ok(rows.length >= 3, "a block, the summary and the rule");
	assert.ok(
		rows.slice(0, -2).some((row) => row.includes(HIDDEN_OUTPUT)),
		"the block sits above the band",
	);
	assert.match(rows.at(-2), /edited 1 file/);
	assert.match(rows.at(-1), /^ ─+$/);
});

test("a custom tool renderer is passed through untouched", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-custom-1", "write"],
		["fc-custom-2", "bash"],
	]);
	const definition = {
		renderCall: () => new tui.Text("CUSTOM CALL", 0, 0),
		renderResult: () => new tui.Text("CUSTOM RESULT", 0, 0),
		renderShell: "default",
	};
	const make = () => {
		const component = new host.ToolExecutionComponent(
			"write",
			"fc-custom-1",
			{ path: "/work/project/c.ts" },
			{},
			definition,
			ui,
			"/work/project",
		);
		component.markExecutionStarted();
		component.updateResult(toolResult());
		return component;
	};

	const expected = hostRender.call(make(), 80);
	assert.ok(expected.join("\n").includes("CUSTOM CALL"), "the fixture draws its own call line");
	assert.ok(expected.join("\n").includes("CUSTOM RESULT"), "the fixture draws its own result");
	assert.deepEqual(make().render(80), expected, "the custom renderer decides the whole block");
});

test("expanding a kept call keeps the host output", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-expand-1", "edit"],
		["fc-expand-2", "bash"],
	]);
	const make = () => {
		const call = finished("edit", "fc-expand-1", EDIT_ARGS);
		call.setExpanded(true);
		return call;
	};

	assert.deepEqual(make().render(80), hostRender.call(make(), 80), "Ctrl+O adds nothing of ours");
});

test("an open run still draws a single row", async () => {
	await useSettings(KEEP);
	await startRun();
	await emit(
		"message_end",
		assistantWith([
			["fc-open-1", "edit"],
			["fc-open-2", "bash"],
		]),
		{ ui },
	);
	const box = tree();
	box.add(finished("edit", "fc-open-1", EDIT_ARGS));
	const running = tool("bash", "fc-open-2", { command: "git status" });
	running.markExecutionStarted();
	box.add(running);

	const rows = box.rows();
	assert.equal(rows.length, 2, "one activity row with its command line");
	assert.match(rows[0], /Running git/);
	assert.ok(!box.text().includes(HIDDEN_OUTPUT), "the finished change does not hold a block yet");
});

test("a reopened run keeps the blocks already settled", async () => {
	await useSettings(KEEP);
	await settle([["fc-reopen-1", "edit"]]);
	const box = tree();
	box.add(finished("edit", "fc-reopen-1", EDIT_ARGS));
	assert.ok(box.text().includes(HIDDEN_OUTPUT), "the block is there once the turn is over");

	await emit("agent_start", {}, { ui });
	assert.ok(box.text().includes(HIDDEN_OUTPUT), "reopening the turn does not hide it");

	const retry = tool("bash", "fc-reopen-2", { command: "git status" });
	retry.markExecutionStarted();
	box.add(retry);
	assert.ok(
		box.rows().some((row) => row.includes("Running git")),
		"the new call still gets the activity row",
	);
});

test("all rows mode draws file changes natively", async () => {
	await useSettings({ enabled: true, revealAll: true, keepFileChanges: true });
	await settle([
		["fc-rows-1", "edit"],
		["fc-rows-2", "bash"],
	]);
	const box = tree();
	box.add(finished("edit", "fc-rows-1", EDIT_ARGS));
	box.add(finished("bash", "fc-rows-2", { command: "git status" }));

	const rows = box.rows();
	assert.ok(rows.some((row) => row.includes(HIDDEN_OUTPUT)), "the change keeps the host's block");
	assert.ok(!rows.some((row) => row.includes("Editing")), "no compact row for the change");
	assert.ok(rows.some((row) => row.includes("Running git")), "other calls keep their row");
	assert.match(rows.at(-2), /edited 1 file/, "the summary still closes the turn");
});

test("all rows mode before the settle still draws rows", async () => {
	await useSettings({ enabled: true, revealAll: true, keepFileChanges: true });
	await startRun();
	await emit("message_end", assistantWith([["fc-rows-open-1", "edit"]]), { ui });
	const box = tree();
	box.add(finished("edit", "fc-rows-open-1", EDIT_ARGS));

	assert.match(box.rows()[0], /Editing src\/a.ts/);
	assert.ok(!box.text().includes(HIDDEN_OUTPUT), "the block appears only after the turn");
});

test("replaying a session keeps the blocks", async () => {
	await useSettings(KEEP);
	const branch = [
		{ type: "message", message: { role: "user", content: "change the file" } },
		{
			type: "message",
			message: { role: "assistant", content: [{ type: "toolCall", id: "fc-replay-1", name: "edit", arguments: {} }] },
		},
	];
	await emit("session_start", {}, { ui, sessionManager: { getBranch: () => branch } });
	const box = tree();
	box.add(finished("edit", "fc-replay-1", EDIT_ARGS));

	const rows = box.rows();
	assert.ok(rows.some((row) => row.includes(HIDDEN_OUTPUT)), "the replayed change keeps its block");
	assert.match(rows.at(-2), /edited 1 file/, "one summary closes the replayed turn");
});

test("a reload keeps the setting and the blocks", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-reload-1", "edit"],
		["fc-reload-2", "bash"],
	]);
	const box = tree();
	box.add(finished("edit", "fc-reload-1", EDIT_ARGS));
	assert.ok(box.text().includes(HIDDEN_OUTPUT));

	await reload();
	const again = finished("edit", "fc-reload-1", EDIT_ARGS);
	assert.ok(again.render(80).join("\n").includes(HIDDEN_OUTPUT), "the setting survived the reload");
});

test("the summary still counts the changes", async () => {
	await useSettings(KEEP);
	await settle([
		["fc-sum-1", "edit"],
		["fc-sum-2", "write"],
	]);
	const box = tree();
	box.add(finished("edit", "fc-sum-1", EDIT_ARGS));
	box.add(finished("write", "fc-sum-2", WRITE_ARGS));

	const bands = box.rows().filter((row) => row.includes("○"));
	assert.equal(bands.length, 1, "one band per turn");
	assert.match(bands[0], /edited 2 files/);
});

test("with the renderer off the setting changes nothing", async () => {
	await useSettings({ enabled: false, revealAll: false, keepFileChanges: true });
	await settle([["fc-host-1", "edit"]]);
	const make = () => finished("edit", "fc-host-1", EDIT_ARGS);

	assert.deepEqual(make().render(80), hostRender.call(make(), 80), "pi draws the call itself");
	assert.ok(make().render(80).join("\n").includes(HIDDEN_OUTPUT));
});

test("switching the setting updates settled runs at once", async () => {
	await useSettings({ enabled: true, revealAll: false, keepFileChanges: false });
	await settle([
		["fc-toggle-1", "edit"],
		["fc-toggle-2", "bash"],
	]);
	const box = tree();
	box.add(finished("edit", "fc-toggle-1", EDIT_ARGS));
	assert.ok(!box.text().includes(HIDDEN_OUTPUT), "the change is collapsed first");

	await command("edit-keep");
	assert.ok(box.text().includes(HIDDEN_OUTPUT), "the block appears without a restart");

	await command("edit-collapse");
	assert.ok(!box.text().includes(HIDDEN_OUTPUT), "and folds back");
});

await runTests("file-changes.test.mjs");
