/**
 * The /cc-tools settings menu and the settings file behind it.
 *
 * The persisted state has to be in place before the extension is installed,
 * because that is where the renderer reads it, so the file is written above
 * `loadExtension()`.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import {
	HIDDEN_OUTPUT,
	SETTINGS_PATH,
	createPi,
	loadExtension,
	makeTool,
	makeUi,
	reloadExtension as evaluateExtension,
	runTests,
	strip,
	test,
	toolResult,
	tree,
} from "./harness.mjs";

writeFileSync(SETTINGS_PATH, `${JSON.stringify({ enabled: true, revealAll: true, keepFileChanges: false })}\n`);

const install = await loadExtension();
const { api, commands, emit } = createPi();
install(api);

const command = commands.get("cc-tools");
const settings = () => JSON.parse(readFileSync(SETTINGS_PATH, "utf8"));
const ui = makeUi();
const tool = makeTool(ui, { cwd: "/work/project" });

/** Drive the run through a settle so a row can be rendered. */
async function settledRun() {
	await emit("session_start", {}, { ui, sessionManager: { getBranch: () => [] } });
	await emit("before_agent_start", { messageType: "user" }, { ui });
	await emit(
		"message_end",
		{ message: { role: "assistant", content: [{ type: "toolCall", id: "set-1", name: "bash", arguments: {} }] } },
		{ ui },
	);
	await emit("agent_before_settle", {}, { ui });
	const box = tree();
	const call = box.add(tool("bash", "set-1", { command: "git status" }));
	call.markExecutionStarted();
	call.updateResult(toolResult({ durationMs: 2000 }));
	return { box, call };
}

/** Open the menu and return the component pi would mount, plus the close hook. */
async function openMenu() {
	let mounted;
	let closed = false;
	await command.handler("", {
		mode: "tui",
		ui: makeUi({
			custom: (factory) => {
				mounted = factory({ requestRender() {} }, makeUi().theme, undefined, () => {
					closed = true;
				});
				return Promise.resolve();
			},
		}),
	});
	return { component: mounted, wasClosed: () => closed };
}

/**
 * Write the settings file and install a fresh copy of the extension: the
 * running module's install returns early and would keep the old file.
 */
async function applySettingsFile(contents) {
	writeFileSync(SETTINGS_PATH, typeof contents === "string" ? contents : `${JSON.stringify(contents)}\n`);
	const factory = await evaluateExtension();
	factory(api);
}

// ---------------------------------------------------------------------------
test("outside the TUI the menu points at the shortcuts", async () => {
	const notices = [];
	await command.handler("", { mode: "rpc", ui: makeUi({ notify: (message, level) => notices.push({ message, level }) }) });
	assert.equal(notices.at(-1).level, "error");
	assert.match(notices.at(-1).message, /on\|off\|toggle\|reveal\|hide\|edit-keep\|edit-collapse/);
});

test("the state written by an earlier session is applied on install", async () => {
	const { box } = await settledRun();
	assert.match(box.rows()[0], /Running git/, "revealed rows come back");
});

test("the menu opens with all three settings at their persisted values", async () => {
	const { component } = await openMenu();
	const text = strip(component.render(80).join("\n"));
	assert.match(text, /cc-tools settings/);
	assert.match(text, /Claude Code style rows/);
	assert.match(text, /on\b/);
	assert.match(text, /Tool rows\s+all rows/);
	assert.match(text, /File changes\s+collapse/);
});

test("turning the renderer off in the menu persists the change", async () => {
	const { component } = await openMenu();
	component.handleInput(" ");
	assert.equal(settings().enabled, false, "the file records the renderer state");
	assert.equal(settings().revealAll, true, "the other setting is left alone");

	const { box } = await settledRun();
	assert.ok(box.text().includes(HIDDEN_OUTPUT), "the host renderer takes over");
});

test("a shortcut on the command line persists too", async () => {
	await command.handler("on", { ui });
	assert.deepEqual(settings(), { enabled: true, revealAll: true, keepFileChanges: false });
	await command.handler("hide", { ui });
	assert.deepEqual(settings(), { enabled: true, revealAll: false, keepFileChanges: false });
});

test("escape closes the menu without touching the settings", async () => {
	const { component, wasClosed } = await openMenu();
	assert.equal(wasClosed(), false, "the menu stays open while it is being used");
	component.handleInput("\x1b");
	assert.equal(wasClosed(), true, "escape finishes the interaction");
	assert.deepEqual(settings(), { enabled: true, revealAll: false, keepFileChanges: false }, "leaving the menu changes nothing");
});

test("a corrupt settings file falls back to the last known state", async () => {
	await applySettingsFile({ enabled: true, revealAll: false, keepFileChanges: false });
	await applySettingsFile("{ not json");
	const { box } = await settledRun();
	assert.match(box.rows()[0], /ran 1 shell command/, "the renderer keeps the state it had");
});

/** A settled turn whose only call is an edit. */
async function settledEdit(id) {
	await emit("session_start", {}, { ui, sessionManager: { getBranch: () => [] } });
	await emit("before_agent_start", { messageType: "user" }, { ui });
	await emit(
		"message_end",
		{ message: { role: "assistant", content: [{ type: "toolCall", id, name: "edit", arguments: {} }] } },
		{ ui },
	);
	await emit("agent_before_settle", {}, { ui });
	const box = tree();
	const call = box.add(tool("edit", id, { path: "/work/project/src/a.ts" }));
	call.markExecutionStarted();
	call.updateResult(toolResult({ durationMs: 1200 }));
	return box;
}

test("a settings file written before the setting existed still loads", async () => {
	await applySettingsFile({ enabled: true, revealAll: false, keepFileChanges: true });
	assert.ok((await settledEdit("set-old-1")).text().includes(HIDDEN_OUTPUT), "the earlier state kept the changes");

	await applySettingsFile({ enabled: true, revealAll: false });
	const box = await settledEdit("set-old-2");
	assert.ok(!box.text().includes(HIDDEN_OUTPUT), "a missing key means collapsed");
	assert.match(box.rows()[0], /edited 1 file/);
});

test("the file changes setting is restored from the file", async () => {
	await applySettingsFile({ enabled: true, revealAll: false, keepFileChanges: true });
	assert.ok((await settledEdit("set-keep-1")).text().includes(HIDDEN_OUTPUT), "keep is restored");

	await applySettingsFile({ enabled: true, revealAll: false, keepFileChanges: false });
	assert.ok(!(await settledEdit("set-keep-2")).text().includes(HIDDEN_OUTPUT), "false collapses again");

	await applySettingsFile({ enabled: true, revealAll: false, keepFileChanges: true });
	await applySettingsFile("{ not json");
	assert.ok(
		(await settledEdit("set-keep-3")).text().includes(HIDDEN_OUTPUT),
		"a broken file keeps the enabled setting",
	);
});

test("the menu shows the file changes setting", async () => {
	await applySettingsFile({ enabled: true, revealAll: false, keepFileChanges: true });
	const { component } = await openMenu();
	assert.match(strip(component.render(80).join("\n")), /File changes\s+keep/);

	await applySettingsFile({ enabled: true, revealAll: false });
	const { component: collapsed } = await openMenu();
	assert.match(strip(collapsed.render(80).join("\n")), /File changes\s+collapse/);
});

test("switching file changes in the menu persists the change", async () => {
	await applySettingsFile({ enabled: true, revealAll: false, keepFileChanges: false });
	const { component } = await openMenu();
	component.handleInput("\x1b[B"); // Tool rows
	component.handleInput("\x1b[B"); // File changes
	component.handleInput(" ");
	assert.equal(settings().keepFileChanges, true, "the file records the change");
	assert.ok((await settledEdit("set-menu-1")).text().includes(HIDDEN_OUTPUT), "the transcript shows the block at once");
});

await runTests("settings.test.mjs");
