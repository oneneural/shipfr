import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	DocShow,
	DocWriteResult,
	RequestAsk,
	RequestResolve,
	RequestShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { main } from "../src/compose.ts";
import { failed, machine, success } from "./harness.ts";
import { startService } from "./service-harness.ts";

// SHIP-716 (ADR 0017, ADR 0029): a command never fills in the revision of a text its caller didn't read. A new whole
// body, a review, an answer and a withdrawal name the revision that was read, or a person confirms what was just shown.

type M = ReturnType<typeof machine>;

const PLAN = join("docs", "plan.md");
const READ = "---\ntitle: Plan\nstatus: draft\n---\n\n# Plan\n\nShip on Friday.\n";
const DANA = `${READ}\nDana: not before the audit.\n`;
const AGENT = "# Plan\n\nShip on Monday.\n";

async function atlasWithPlan(service: boolean): Promise<{ m: M; atlas: string; body: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs"), { recursive: true });
	writeFileSync(join(atlas, PLAN), READ);
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	expect((await m.run(["doc", "mount", "docs"], atlas)).code).toBe(0);
	const body = join(m.home, "agent.md");
	writeFileSync(body, AGENT);
	if (service) await startService(m);
	return { m, atlas, body };
}

/** `shipfr <args>` as from a terminal where the person types `typed` when asked. */
async function inTerminal(m: M, args: readonly string[], cwd: string, typed = "yes") {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: "dana" },
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY: true,
			async *[Symbol.asyncIterator]() {
				yield `${typed}\n`;
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY: true },
		stderr: { write: (text: string) => (stderr += text), isTTY: true },
	});
	return { code, stdout, stderr };
}

const plan = (atlas: string): string => readFileSync(join(atlas, PLAN), "utf8");

const revisionOf = async (m: M, atlas: string): Promise<string> =>
	success<DocShow>(await m.run(["doc", "show", "docs/plan.md", "--json"], atlas)).data.document
		.revision;

const REQUIRED = { field: "expected_revision", reason: "revision_required" };

describe.each([
	["in-process", false],
	["through the service", true],
] as const)("a document's whole text, %s", (_name, service) => {
	it("is replaced only at the revision that was read, and a line saved since stays", async () => {
		const { m, atlas, body } = await atlasWithPlan(service);
		const read = await revisionOf(m, atlas);
		writeFileSync(join(atlas, PLAN), DANA);

		const update = ["doc", "update", "docs/plan.md", "--body-file", body];
		const blind = failed(await m.run([...update, "--json"], atlas)).error;
		expect(blind).toMatchObject({ code: "invalid_input", details: REQUIRED });
		expect(plan(atlas)).toBe(DANA);
		// The hint gives both commands, and no revision to paste unread.
		expect(blind.hint).toContain("`shipfr doc show docs/plan.md`");
		expect(blind.hint).toContain("--expected-revision <revision>`");
		expect(JSON.stringify(blind)).not.toContain("sha256:");

		const stale = failed(
			await m.run([...update, "--expected-revision", read, "--json"], atlas),
		).error;
		expect(stale.code).toBe("conflict.stale_revision");
		expect(plan(atlas)).toBe(DANA);

		const now = await revisionOf(m, atlas);
		const written = await m.run([...update, "--expected-revision", now, "--json"], atlas);
		expect(success<DocWriteResult>(written).data.change).toBe("updated");
		expect(plan(atlas)).toBe(`---\ntitle: Plan\nstatus: draft\n---\n${AGENT}`);
	});

	it("needs it with keys beside the body too, while keys alone and an append go without", async () => {
		const { m, atlas, body } = await atlasWithPlan(service);
		const both = ["doc", "update", "docs/plan.md", "--status", "ready", "--body-file", body];
		expect(failed(await m.run([...both, "--json"], atlas)).error.details).toMatchObject(REQUIRED);
		expect(plan(atlas)).toBe(READ);

		const keys = await m.run(["doc", "update", "docs/plan.md", "--status", "ready"], atlas);
		expect(keys.code, keys.stderr).toBe(0);
		writeFileSync(body, "Ship on Monday.\n");
		const append = ["doc", "append", "docs/plan.md", "--heading", "Plan", "--body-file", body];
		const appended = await m.run(append, atlas);
		expect(appended.code, appended.stderr).toBe(0);
		expect((await m.run(["doc", "archive", "docs/plan.md"], atlas)).code).toBe(0);
		expect((await m.run(["doc", "unarchive", "docs/plan.md"], atlas)).code).toBe(0);
		expect(plan(atlas)).toContain("status: ready");
		expect(plan(atlas)).toContain("Ship on Friday.\n\nShip on Monday.\n");
	});
});

describe("a review of a document", () => {
	it("is of the text that was read: off a terminal it names its revision", async () => {
		const { m, atlas } = await atlasWithPlan(false);
		const read = await revisionOf(m, atlas);
		writeFileSync(join(atlas, PLAN), DANA);
		const review = ["doc", "review", "docs/plan.md"];
		const blind = failed(await m.run([...review, "--json"], atlas)).error;
		expect(blind).toMatchObject({ code: "invalid_input", details: REQUIRED });
		expect(blind.hint).toContain("`shipfr doc show docs/plan.md`");
		const stale = failed(
			await m.run([...review, "--expected-revision", read, "--json"], atlas),
		).error;
		expect(stale.code).toBe("conflict.stale_revision");
		expect(plan(atlas)).toBe(DANA);
		const now = await revisionOf(m, atlas);
		expect((await m.run([...review, "--expected-revision", now], atlas)).code).toBe(0);
		expect(plan(atlas)).toContain("reviewed_revision:");
	});

	it("in a terminal names the document and when it changed, never its text, and is written after yes", async () => {
		const { m, atlas } = await atlasWithPlan(false);
		const review = ["doc", "review", "docs/plan.md"];
		const no = await inTerminal(m, review, atlas, "no");
		expect(no.code).toBe(2);
		expect(no.stdout).toMatch(/Title\s+Plan\n/);
		expect(no.stdout).toMatch(/Path\s+docs\/plan\.md\n/);
		expect(no.stdout).toMatch(/Changed\s+\d{4}-/);
		expect(no.stdout).not.toContain("Ship on Friday.");
		expect(plan(atlas)).toBe(READ);
		const yes = await inTerminal(m, review, atlas);
		expect(yes.code, yes.stderr).toBe(0);
		expect(plan(atlas)).toContain("reviewed_revision:");
	});

	it("in a terminal asks nothing when it names the revision", async () => {
		const { m, atlas } = await atlasWithPlan(false);
		const read = await revisionOf(m, atlas);
		const review = ["doc", "review", "docs/plan.md", "--expected-revision", read];
		const named = await inTerminal(m, review, atlas, "no");
		expect(named.code, named.stderr).toBe(0);
		expect(named.stdout).not.toContain("Type yes");
		expect(plan(atlas)).toContain("reviewed_revision:");
	});
});

const LABEL = "Try again after 5 minutes";
const DECISION = [
	"issue",
	"ask",
	"ATL-42",
	"What on a failure?",
	"--option",
	`a=${LABEL}`,
	"--option",
	"b=Give up",
	"--answer-by",
	"anyone",
	"--json",
];

describe.each([
	["in-process", false],
	["through the service", true],
] as const)("a request, %s", (_name, service) => {
	async function asked() {
		const { m, atlas } = await atlasWithPlan(service);
		const ask = await m.runWith({ SHIPFR_ACTOR: "agent-1" }, DECISION, atlas);
		const { id, file } = success<RequestAsk>(ask).data.request;
		const shown = success<RequestShow>(await m.run(["request", "show", id, "--json"], atlas));
		const read = shown.data.request.revision ?? "";
		const path = join(atlas, file);
		const change = () =>
			writeFileSync(path, readFileSync(path, "utf8").replace(LABEL, "Delete the queue"));
		const resolution = path.replace(/\.md$/, "-resolution.md");
		const as = (actor: string, ...args: string[]) =>
			m.runWith({ SHIPFR_ACTOR: actor }, [...args, "--json"], atlas);
		return { m, atlas, id, read, change, resolution, as };
	}

	it("is answered as it was read: a label changed since is never the one chosen", async () => {
		const { id, read, change, resolution, as } = await asked();
		change();
		const answer = ["request", "answer", id, "--option", "a"];
		const blind = failed(await as("agent-2", ...answer)).error;
		expect(blind).toMatchObject({
			code: "invalid_input",
			details: { field: "request_revision", reason: "revision_required" },
		});
		expect(blind.hint).toContain(`\`shipfr request show ${id}\``);
		expect(blind.hint).toContain("--expected-revision <revision>`");
		expect(JSON.stringify(blind)).not.toContain("sha256:");
		const stale = failed(await as("agent-2", ...answer, "--expected-revision", read)).error;
		expect(stale.code).toBe("conflict.stale_revision");
		expect(existsSync(resolution)).toBe(false);
	});

	it("takes the answer that names the revision read", async () => {
		const { id, read, as } = await asked();
		const answer = ["request", "answer", id, "--option", "a", "--expected-revision", read];
		expect(success<RequestResolve>(await as("agent-2", ...answer)).data.request).toMatchObject({
			state: "answered",
			resolution: { actor: "agent-2", via: "cli", option_label: LABEL, request_revision: read },
		});
	});

	it("is withdrawn as it was read", async () => {
		const { id, read, change, resolution, as } = await asked();
		const withdraw = ["request", "withdraw", id];
		expect(failed(await as("agent-1", ...withdraw)).error.details).toMatchObject({
			reason: "revision_required",
		});
		change();
		const stale = failed(await as("agent-1", ...withdraw, "--expected-revision", read)).error;
		expect(stale.code).toBe("conflict.stale_revision");
		expect(existsSync(resolution)).toBe(false);
	});

	it("gives commands that work: what request show prints, and the withdrawal an own answer is told", async () => {
		const { m, atlas, id, read, as } = await asked();
		const shown = await m.run(["request", "show", id], atlas);
		expect(shown.stdout).toContain(
			`shipfr request answer ${id} --option <key> --expected-revision ${read}`,
		);
		const own = failed(
			await as("agent-1", "request", "answer", id, "--option", "a", "--expected-revision", read),
		).error;
		expect(own.code).toBe("request.own_request");
		const command = `shipfr request withdraw ${id} --expected-revision ${read}`;
		expect(own.hint).toContain(`\`${command}\``);
		const withdrawn = await as("agent-1", ...command.split(" ").slice(1));
		expect(success<RequestResolve>(withdrawn).data.request.state).toBe("withdrawn");
	});

	it("in a terminal is shown, and yes answers what was shown", async () => {
		const { m, atlas, id, read, change, resolution } = await asked();
		change();
		const answer = ["request", "answer", id, "--option", "a"];
		// A revision read earlier isn't the one a person would see now: stale, with nothing asked.
		const stale = await inTerminal(m, [...answer, "--expected-revision", read], atlas);
		expect(stale.code).toBe(4);
		expect(stale.stdout).not.toContain("Type yes");
		expect(existsSync(resolution)).toBe(false);
		const yes = await inTerminal(m, answer, atlas);
		expect(yes.code, yes.stderr).toBe(0);
		expect(yes.stdout).toContain("Delete the queue");
		expect(readFileSync(resolution, "utf8")).toMatch(/^via: "?terminal"?$/m);
	});
});
