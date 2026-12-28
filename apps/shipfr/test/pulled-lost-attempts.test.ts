import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
	ControlCreate,
	ControlList,
	Diagnostic,
	Envelope,
	ExecutionList,
	ExecutionPost,
	ExecutionResume,
	ExecutionShow,
	ExecutionStart,
	IssueClaim,
	IssueContext,
	IssueShow,
	IssueSubmit,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import {
	agentOver,
	attemptFile,
	attemptNames,
	gitIn,
	keyOf,
	shareWith,
} from "./pulled-controls.ts";

// SHIP-751, ADR 0014's amendment: an attempt started on this computer stays known here, to its runner too, whatever a
// real `git pull` does to its file, and nothing it reports is ever written into another attempt's file.

const E1 = "ATL-43-e1";
const FILE = `executions/${E1}.md`;
const RUNNER = ["--runner", "herdr", "--runner-instance", "pane-1", "--controls", "cancel,retry"];
const KEY = "job-1";

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

const warnings = (envelope: Envelope<unknown>): string[] => {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return (envelope.meta.warnings ?? [])
		.map(({ code }) => code)
		.filter((code) => code.startsWith("execution."));
};

async function setup() {
	const m = machine();
	const atlas = m.project("atlas");
	const as = async <T>(actor: string, ...args: string[]): Promise<Envelope<T>> => {
		const ran = await m.runNow([...args, "--actor", actor, "--json"], atlas);
		return JSON.parse(ran.stdout || ran.stderr) as Envelope<T>;
	};
	const read = async <T>(...args: string[]): Promise<Envelope<T>> => {
		const ran = await m.runNow([...args, "--json"], atlas);
		return JSON.parse(ran.stdout || ran.stderr) as Envelope<T>;
	};
	data(await read("project", "add"));
	data(await as("agent-1", "execution", "start", "ATL-43", ...RUNNER, "--dispatch-key", KEY));
	data(await as("agent-1", "execution", "progress", "ATL-43", "--summary", "Read it."));
	const theirs = shareWith(m, atlas);
	const t = {
		m,
		atlas,
		theirs,
		as,
		read,
		file: (name = `${E1}.md`) => join(atlas, ".shipfr", "executions", name),
		names: () => attemptNames(atlas),
		text: (name = `${E1}.md`) => readFileSync(t.file(name), "utf8"),
		/** The other clone takes the attempt's file away, and this computer pulls that. */
		removed: () => {
			rmSync(join(theirs.folder, ".shipfr", FILE));
			theirs.pull();
			expect(existsSync(t.file())).toBe(false);
		},
		changed: (change: (text: string) => string) => {
			theirs.put(FILE, change(theirs.read(FILE)));
			theirs.pull();
		},
		cancel: async (ref = E1) =>
			data(await as<ControlCreate>("dana", "execution", "cancel", ref, "--reason", "Wrong folder"))
				.control,
		/** What the runner is told on its check-in. */
		groups: async (instance = "pane-1") => {
			const { runner } = data(
				await read<ControlList>("control", "list", "--runner", "herdr", "--instance", instance),
			);
			return {
				answer: runner?.to_answer.map((one) => one.id),
				start: runner?.to_start.map((one) => one.dispatch_key),
				stop: runner?.to_stop.map((one) => `${one.execution.id} ${one.reason}`),
			};
		},
		listed: async (...more: string[]) =>
			data(await read<ExecutionList>("execution", "list", ...more)).executions,
		show: async (ref = E1) => data(await read<ExecutionShow>("execution", "show", ref)).execution,
	};
	return t;
}

type T = Awaited<ReturnType<typeof setup>>;

/** Every reader has the attempt, as this computer's record has it. */
async function everywhere(t: T, extra: Record<string, unknown>): Promise<void> {
	const known = {
		id: E1,
		state: "running",
		runner: { name: "herdr", instance: "pane-1", controls: ["cancel", "retry"] },
	};
	expect(await t.show()).toMatchObject({ ...known, actor: "agent-1", dispatch_key: KEY, ...extra });
	expect(await t.show("ATL-43")).toMatchObject({ ...known, ...extra });
	expect(await t.listed("--live")).toMatchObject([{ ...known, ...extra }]);
	expect(await t.listed("--issue", "ATL-43")).toMatchObject([{ ...known, ...extra }]);
	const { execution } = data(await t.read<IssueShow>("issue", "show", "ATL-43"));
	expect(execution).toMatchObject(known);
	expect(execution?.missing).toBe(extra.missing);
}

describe("an attempt that runs here, its file removed by a pull", () => {
	it("is shown everywhere, its runner is asked to cancel it, and a person is told what ends it", async () => {
		const t = await setup();
		t.removed();
		await everywhere(t, { missing: "missing", entries: 0, revision: "" });
		for (const args of [
			["issue", "show", "ATL-43"],
			["issue", "context", "ATL-43"],
		]) {
			expect(warnings(await t.read<IssueShow | IssueContext>(...args)), args[1]).toStrictEqual([
				"execution.missing",
			]);
		}
		const [warning] = (await t.show()).diagnostics as [Diagnostic];
		expect(warning).toMatchObject({
			code: "execution.missing",
			details: { execution: E1, problem: "missing" },
		});
		expect(warning.message).toContain("Its runner, herdr, is still asked.");
		expect(warning.message).toContain("shipfr issue revoke ATL-43");
		const person = await t.m.runNow(["execution", "show", E1], t.atlas);
		expect(person.stdout).toContain(`.shipfr/${FILE} (missing here)`);

		// Asked after the pull too, by the attempt's ID or by its issue.
		expect((await t.cancel("ATL-43")).id).toBe(`${E1}-c1`);
		expect(await t.groups()).toStrictEqual({ answer: [`${E1}-c1`], start: [], stop: [] });
		expect((await t.groups("pane-2")).answer).toStrictEqual([]);
		// The way out it names ends it, and with it the warning.
		data(await t.as("dana", "issue", "revoke", "ATL-43"));
		expect(await t.groups()).toStrictEqual({ answer: [], start: [], stop: [`${E1} revoked`] });
		expect(warnings(await t.read("issue", "show", "ATL-43"))).toStrictEqual([]);
		expect(await t.listed()).toStrictEqual([]);
		expect(await t.show()).toMatchObject({ state: "revoked", missing: "missing", diagnostics: [] });
	});

	it("keeps an open cancel, which its holder answers and ends", async () => {
		const t = await setup();
		await t.cancel();
		t.removed();
		expect((await t.groups()).answer).toStrictEqual([`${E1}-c1`]);
		data(await t.as("agent-1", "control", "ack", `${E1}-c1`, "--accept"));
		const released = await t.as<IssueClaim>(
			"agent-1",
			"issue",
			"release",
			"ATL-43",
			"--control",
			`${E1}-c1`,
		);
		expect(data(released).execution).toMatchObject({
			change: "ended",
			execution: { id: E1, state: "released", missing: "missing" },
		});
		expect(warnings(released)).toStrictEqual(["execution.missing"]);
		expect((await t.groups()).answer).toStrictEqual([]);
		expect(t.names()).toStrictEqual([]);
	});

	it.each([
		["its issue", "ATL-43"],
		["its own ID", E1],
	])("gets its file again with its next report to %s, its runner and key in it", async (_, ref) => {
		const t = await setup();
		t.removed();
		const args = ["execution", "progress", ref, "--summary", "Half done."];
		const posted = await t.as<ExecutionPost>("agent-1", ...args);
		expect(data(posted)).toMatchObject({ opened: false, execution: { id: E1, entries: 1 } });
		expect(warnings(posted)).toStrictEqual(["execution.missing"]);
		expect(t.text()).toContain("Half done.");
		expect(keyOf(t.text(), "dispatch_key")).toBe(KEY);
		await everywhere(t, { entries: 1, diagnostics: [] });
		await t.cancel();
		expect((await t.groups()).answer).toStrictEqual([`${E1}-c1`]);
		// The next one says nothing more of it.
		expect(warnings(await t.as("agent-1", ...args))).not.toContain("execution.missing");
	});

	it("is resumed by its handle, and submitted", async () => {
		const t = await setup();
		t.removed();
		const again = await t.as<ExecutionResume>("agent-1", "execution", "resume", E1);
		expect(data(again)).toMatchObject({ execution: { id: E1, missing: "missing" } });
		const submitted = await t.as<IssueSubmit>(
			"agent-1",
			"issue",
			"submit",
			"ATL-43",
			"--summary",
			"Done.",
			"--revision",
			"abc",
		);
		expect(data(submitted)).toMatchObject({
			opened: false,
			issue: { status: "review" },
			execution: { id: E1, state: "submitted" },
			claim: null,
		});
		expect(t.text()).toContain("## Submitted");
	});

	it("can be retried, and the retry starts once", async () => {
		const t = await setup();
		data(await t.as("dana", "execution", "retry", E1));
		data(await t.as("agent-1", "control", "ack", `${E1}-c1`, "--accept"));
		data(await t.as("agent-1", "issue", "release", "ATL-43"));
		gitIn(t.m, t.atlas, "add", "-A");
		gitIn(t.m, t.atlas, "commit", "-q", "-m", "retry");
		gitIn(t.m, t.atlas, "push", "-q");
		gitIn(t.m, t.theirs.folder, "pull", "-q");
		t.removed();
		expect((await t.groups()).start).toStrictEqual([`${E1}-c1`]);
		const start = ["execution", "start", "ATL-43", "--dispatch-key", `${E1}-c1`, "--retry-of", E1];
		const next = data(await t.as<ExecutionStart>("agent-2", ...start));
		expect(next).toMatchObject({ change: "started", execution: { id: "ATL-43-e2", retry_of: E1 } });
		expect((await t.groups()).start).toStrictEqual([]);
	});

	it("comes back as it was with its file", async () => {
		const t = await setup();
		const before = await t.show();
		const text = t.theirs.read(FILE);
		t.removed();
		t.theirs.put(FILE, text);
		t.theirs.pull();
		const after = await t.show();
		expect(after).toStrictEqual({ ...before, last_update: after.last_update });
	});
});

describe("an attempt that runs here, its file changed by a pull", () => {
	it.each([
		["the runner's name", (text: string) => text.replace("herdr", "other")],
		["no runner", (text: string) => text.replace(/^runner:\n( .*\n)+/m, "")],
		["another key", (text: string) => text.replace(KEY, "job-7")],
		["another issue", (text: string) => text.replace(/^(issue_uid: ".*)."$/m, '$10"')],
	])("to %s, goes by this computer's record, and says so", async (_, change) => {
		const t = await setup();
		await t.cancel();
		t.changed(change);
		await everywhere(t, { entries: 1 });
		expect((await t.show()).diagnostics.map(({ code }) => code)).toContain(
			"execution.holder_mismatch",
		);
		expect((await t.groups()).answer).toStrictEqual([`${E1}-c1`]);
	});

	it("so that it can't be read, is told from the record, and an end isn't held up", async () => {
		const t = await setup();
		await t.cancel();
		t.changed((text) => text.replace("---\n", "---\n: [\n"));
		await everywhere(t, { missing: "altered", entries: 0 });
		expect((await t.groups()).answer).toStrictEqual([`${E1}-c1`]);
		const before = t.text();
		const post = ["execution", "progress", "ATL-43", "--summary", "On."];
		expect(await t.as("agent-1", ...post)).toMatchObject({ error: { code: "validation.failed" } });
		expect(warnings(await t.as("agent-1", "issue", "release", "ATL-43"))).toStrictEqual([
			"execution.missing",
		]);
		expect(await t.show()).toMatchObject({ state: "released", missing: "altered" });
		expect(t.text()).toBe(before);
	});

	it("only in its name, is the same attempt, and its reports go to that file", async () => {
		const t = await setup();
		gitIn(t.m, t.theirs.folder, "mv", `.shipfr/${FILE}`, ".shipfr/executions/ATL-43-e7.md");
		t.theirs.pull();
		await everywhere(t, { entries: 1, file: ".shipfr/executions/ATL-43-e7.md" });
		for (const summary of ["Half done.", "Nearly."]) {
			data(await t.as("agent-1", "execution", "progress", "ATL-43", "--summary", summary));
		}
		data(await t.as("agent-1", "issue", "release", "ATL-43"));
		expect(t.names()).toStrictEqual(["ATL-43-e7.md"]);
		expect(t.text("ATL-43-e7.md")).toMatch(/Half done\.[\s\S]*Nearly\.[\s\S]*## Ended/);
	});

	it("with its issue, to another number, keeps one file, and is found under both IDs", async () => {
		const t = await setup();
		await t.cancel();
		const issues = join(t.theirs.folder, ".shipfr", "issues");
		const name = readdirSync(issues).find((one) => one.startsWith("ATL-43-")) as string;
		const renamed = name.replace("ATL-43", "ATL-93");
		t.theirs.put(
			`issues/${renamed}`,
			t.theirs.read(`issues/${name}`).replace(/^id: .*$/m, 'id: "ATL-93"'),
		);
		rmSync(join(issues, name));
		const moved = t.theirs.read(FILE).replace(`"${E1}"`, '"ATL-93-e1"');
		renameSync(
			join(t.theirs.folder, ".shipfr", FILE),
			join(t.theirs.folder, ".shipfr", "executions", "ATL-93-e1.md"),
		);
		t.theirs.put("executions/ATL-93-e1.md", moved);
		t.theirs.pull();
		expect(await t.show()).toMatchObject({ id: "ATL-93-e1", issue: { id: "ATL-93" } });
		expect(await t.show("ATL-93-e1")).toMatchObject({ state: "running" });
		expect(await t.listed("--issue", "ATL-93")).toMatchObject([{ id: "ATL-93-e1" }]);
		expect((await t.groups()).answer).toStrictEqual([`${E1}-c1`]);
		data(await t.as("agent-1", "execution", "progress", "ATL-93", "--summary", "Half done."));
		expect(t.names()).toStrictEqual(["ATL-93-e1.md"]);
		expect(t.text("ATL-93-e1.md")).toContain("Half done.");
	});
});

describe("another attempt's file under its name, brought by a pull", () => {
	async function taken() {
		const t = await setup();
		const own = t.theirs.read(FILE);
		const of = { project: keyOf(own, "project_uid"), issue: keyOf(own, "issue_uid") };
		t.theirs.put(FILE, attemptFile(E1, of, "released", 7));
		t.theirs.pull();
		return { ...t, foreign: t.text() };
	}

	it("is shown beside it and never written: a report is refused with a way on that works", async () => {
		const t = await taken();
		expect(await t.show()).toMatchObject({ state: "running", missing: "missing" });
		expect((await t.listed()).map((one) => `${one.id} ${one.state}`).sort()).toStrictEqual([
			`${E1} released`,
			`${E1} running`,
		]);
		await t.cancel();
		expect((await t.groups()).answer).toStrictEqual([`${E1}-c1`]);
		for (const ref of ["ATL-43", E1]) {
			const refused = await t.as("agent-1", "execution", "progress", ref, "--summary", "On.");
			if (refused.ok) throw new Error("a report was taken");
			expect(refused.error).toMatchObject({
				code: "validation.failed",
				details: { reason: "another_attempt", execution: E1 },
			});
			expect(refused.error.hint).toContain("shipfr issue release ATL-43");
			expect(refused.error.hint).toContain("shipfr execution start ATL-43");
		}
		const released = await t.as<IssueClaim>("agent-1", "issue", "release", "ATL-43");
		expect(data(released)).toMatchObject({ claim: null, execution: { change: "ended" } });
		expect(warnings(released)).toStrictEqual(["execution.missing"]);
		data(await t.as("agent-1", "execution", "start", "ATL-43"));
		const on = await t.as<ExecutionPost>(
			"agent-1",
			"execution",
			"progress",
			"ATL-43",
			"--summary",
			"On.",
		);
		expect(data(on).execution.id).toBe("ATL-43-e2");
		expect(t.text()).toBe(t.foreign);
	});

	it("tells an agent over MCP the same way on, and it works there", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect((await m.runNow(["project", "add"], atlas)).code).toBe(0);
		const call = await agentOver(m, atlas, "agent-1");
		const start = { ref: "ATL-43", start: true };
		data(await call("issue_claim", start));
		const theirs = shareWith(m, atlas);
		const own = theirs.read(FILE);
		const of = { project: keyOf(own, "project_uid"), issue: keyOf(own, "issue_uid") };
		theirs.put(FILE, attemptFile(E1, of, "released", 7));
		theirs.pull();
		const report = { ref: "ATL-43", summary: "On." };
		const refused = await call("execution_progress", report);
		if (refused.ok) throw new Error("a report was taken");
		expect(refused.error.details).toMatchObject({ reason: "another_attempt" });
		expect(refused.error.hint).toContain("MCP: issue_release");
		expect(refused.error.hint).toContain("MCP: issue_claim with start: true");
		data(await call("issue_release", { ref: "ATL-43" }));
		data(await call("issue_claim", start));
		const posted = data(await call<ExecutionPost>("execution_progress", report));
		expect(posted.execution.id).toBe("ATL-43-e2");
	});

	it("doesn't hold up a submit: the end is recorded and the claim is free", async () => {
		const t = await taken();
		const submit = ["issue", "submit", "ATL-43", "--summary", "Done.", "--revision", "abc"];
		const submitted = await t.as<IssueSubmit>("agent-1", ...submit);
		expect(data(submitted)).toMatchObject({
			issue: { status: "review" },
			execution: { id: E1, state: "submitted", missing: "missing" },
			claim: null,
		});
		expect(warnings(submitted)).toStrictEqual(["execution.missing"]);
		expect(t.text()).toBe(t.foreign);
		expect(data(await t.read<IssueShow>("issue", "show", "ATL-43")).claim).toBeNull();
	});
});

describe("no alarm", () => {
	it("on a branch that doesn't have the file, where the attempt still counts", async () => {
		const t = await setup();
		await t.cancel();
		gitIn(t.m, t.atlas, "switch", "-q", "--orphan", "other");
		gitIn(t.m, t.atlas, "checkout", "-q", "main", "--", ".shipfr/project.md", ".shipfr/issues");
		expect(existsSync(t.file())).toBe(false);
		expect(warnings(await t.read("issue", "show", "ATL-43"))).toStrictEqual([]);
		const [listed] = await t.listed("--live");
		expect(listed).toMatchObject({ id: E1, state: "running", missing: "missing", diagnostics: [] });
		expect((await t.groups()).answer).toStrictEqual([`${E1}-c1`]);
		gitIn(t.m, t.atlas, "checkout", "-q", "-f", "main");
		await everywhere(t, { entries: 1, diagnostics: [] });
	});

	it("for one that ended before a pull took its file", async () => {
		const t = await setup();
		data(await t.as("agent-1", "issue", "release", "ATL-43"));
		gitIn(t.m, t.atlas, "commit", "-q", "-a", "-m", "released");
		gitIn(t.m, t.atlas, "push", "-q");
		gitIn(t.m, t.theirs.folder, "pull", "-q");
		t.removed();
		expect(await t.listed()).toStrictEqual([]);
		expect(warnings(await t.read("issue", "show", "ATL-43"))).toStrictEqual([]);
		expect(await t.show()).toMatchObject({ state: "released", diagnostics: [] });
	});
});
