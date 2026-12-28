import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
	ControlAck,
	ControlCreate,
	ControlList,
	ControlShow,
	Envelope,
	ExecutionShow,
	IssueClaim,
	IssueCreate,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { machine } from "./harness.ts";
import { shareReviews } from "./pulled-reviews.ts";

// SHIP-749, ADR 0030's amendment: a cancel, a retry, or the answer that ended one, given on this computer, counts here
// until it is answered here, whatever a real `git pull` does to its file. A retry that was started never starts again.

type M = ReturnType<typeof machine>;
type Outcome = "accepted" | "refused" | "withdrawn";

function data<T>(envelope: Envelope<T>): T {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope.data;
}

const FLAG = { accepted: "--accept", refused: "--refuse", withdrawn: "--withdraw" } as const;

async function setup() {
	const m: M = machine();
	const atlas = m.project("atlas");
	const run = async <T>(actor: string, ...args: string[]): Promise<Envelope<T>> =>
		JSON.parse(
			(await m.runNow([...args, "--actor", actor, "--json"], atlas)).stdout,
		) as Envelope<T>;
	const read = async <T>(...args: string[]): Promise<Envelope<T>> =>
		JSON.parse((await m.runNow([...args, "--json"], atlas)).stdout) as Envelope<T>;
	data(await read("project", "add"));
	const t = {
		m,
		atlas,
		run,
		read,
		/** An issue of its own with a live attempt that `agent` runs under the runner herdr, as the instance `agent`. */
		attempt: async (agent: string): Promise<string> => {
			const made = data(await read<IssueCreate>("issue", "create", "--title", `For ${agent}`));
			const issue = made.issue.id as string;
			await t.claim(agent, issue);
			return issue;
		},
		claim: async (agent: string, issue: string, ...more: string[]) =>
			data(
				await run<IssueClaim>(
					agent,
					"issue",
					"claim",
					issue,
					"--start",
					"--runner",
					"herdr",
					"--runner-instance",
					agent,
					"--controls",
					"cancel,retry",
					...more,
				),
			),
		ask: async (kind: "cancel" | "retry", issue: string) =>
			data(
				await run<ControlCreate>(
					"dana",
					"execution",
					kind,
					`${issue}-e1`,
					"--reason",
					"The port clash",
				),
			).control,
		answer: async (actor: string, id: string, outcome: Outcome) =>
			run<ControlAck>(actor, "control", "ack", id, FLAG[outcome], "--reason", "The plan says so"),
		/** What `agent`'s harness is told on its check-in. */
		groups: async (agent: string) => {
			const { runner } = data(
				await read<ControlList>("control", "list", "--runner", "herdr", "--instance", agent),
			);
			if (runner === undefined) throw new Error("no runner groups");
			return {
				answer: runner.to_answer.map((one) => one.id),
				start: runner.to_start.map((one) => one.control.id),
			};
		},
		/** What the agent hears on its next call: each warning about a control, by its code and ID. */
		heard: async (agent: string, issue: string) => {
			const renewed = await run<IssueClaim>(agent, "issue", "renew", issue);
			if (!renewed.ok) throw new Error(JSON.stringify(renewed.error));
			return (renewed.meta.warnings ?? []).filter((one) =>
				one.code.startsWith("execution.control_"),
			);
		},
		listed: async (issue: string) =>
			data(await read<ControlList>("control", "list", "--issue", issue)).controls,
		show: async (id: string) => data(await read<ControlShow>("control", "show", id)).control,
	};
	return t;
}

type T = Awaited<ReturnType<typeof setup>>;
type Theirs = ReturnType<typeof shareReviews>;

const altered = (theirs: Theirs, file: string): void =>
	theirs.put(file, theirs.read(file).replace("---\nThe ", "---\nMADE UP: the "));
const renamed = (theirs: Theirs, from: string, to: string): void => {
	theirs.put(to, theirs.read(from));
	theirs.remove(from);
};

interface Case {
	readonly kind: "cancel" | "retry";
	readonly answer?: Outcome;
	readonly pull: (theirs: Theirs, control: string, ack: string, stem: string) => void;
	/** After the pull: the entries of the control list, the runner's groups and what the agent hears. */
	readonly listed: readonly string[];
	readonly missing?: "missing" | "altered";
	readonly asked?: "answer" | "start";
	readonly heard?: true;
}

const CASES: Readonly<Record<string, Case>> = {
	"a cancel removed": {
		kind: "cancel",
		pull: (t, c) => t.remove(c),
		listed: ["c1 pending"],
		missing: "missing",
		asked: "answer",
		heard: true,
	},
	"a retry removed": {
		kind: "retry",
		pull: (t, c) => t.remove(c),
		listed: ["c1 pending"],
		missing: "missing",
		asked: "answer",
		heard: true,
	},
	"a cancel altered": {
		kind: "cancel",
		pull: (t, c) => altered(t, c),
		listed: ["c1 pending"],
		missing: "altered",
		asked: "answer",
		heard: true,
	},
	"a retry altered": {
		kind: "retry",
		pull: (t, c) => altered(t, c),
		listed: ["c1 pending"],
		missing: "altered",
		asked: "answer",
		heard: true,
	},
	"a cancel renamed to a name that isn't its attempt's": {
		kind: "cancel",
		pull: (t, c, _, stem) => renamed(t, c, `controls/notes-${stem}.md`),
		listed: ["c1 pending"],
		asked: "answer",
		heard: true,
	},
	"a cancel there only under two other names": {
		kind: "cancel",
		pull: (t, c, _, stem) => {
			t.put(`controls/${stem}-c8.md`, t.read(c));
			renamed(t, c, `controls/${stem}-c7.md`);
		},
		listed: ["c1 pending", "c8 unverified"],
		asked: "answer",
		heard: true,
	},
	"a cancel copied, and the first altered": {
		kind: "cancel",
		pull: (t, c, _, stem) => {
			t.put(`controls/${stem}-c7.md`, t.read(c));
			altered(t, c);
		},
		listed: ["c1 pending"],
		asked: "answer",
		heard: true,
	},
	"an accepted retry removed": {
		kind: "retry",
		answer: "accepted",
		pull: (t, c) => t.remove(c),
		listed: ["c1 accepted"],
		missing: "missing",
		asked: "start",
	},
	"an accepted cancel removed with its answer": {
		kind: "cancel",
		answer: "accepted",
		pull: (t, c, a) => {
			t.remove(c);
			t.remove(a);
		},
		listed: ["c1 accepted"],
		missing: "missing",
	},
	"a retry's acceptance removed": {
		kind: "retry",
		answer: "accepted",
		pull: (t, _, a) => t.remove(a),
		listed: ["c1 accepted"],
		asked: "start",
	},
	"a refusal removed": {
		kind: "cancel",
		answer: "refused",
		pull: (t, _, a) => t.remove(a),
		listed: ["c1 refused"],
	},
	"a refusal altered": {
		kind: "cancel",
		answer: "refused",
		pull: (t, _, a) => altered(t, a),
		listed: ["c1 refused"],
	},
	"a withdrawal removed": {
		kind: "cancel",
		answer: "withdrawn",
		pull: (t, _, a) => t.remove(a),
		listed: ["c1 withdrawn"],
	},
	"a withdrawal altered": {
		kind: "retry",
		answer: "withdrawn",
		pull: (t, _, a) => altered(t, a),
		listed: ["c1 withdrawn"],
	},
	"a refused cancel renamed without its refusal": {
		kind: "cancel",
		answer: "refused",
		pull: (t, c, _, stem) => renamed(t, c, `controls/${stem}-c7.md`),
		listed: ["c1 refused"],
	},
	"a refused cancel copied, and the first pair removed": {
		kind: "cancel",
		answer: "refused",
		pull: (t, c, a, stem) => {
			renamed(t, c, `controls/${stem}-c7.md`);
			t.remove(a);
		},
		listed: ["c1 refused"],
	},
	"a refused cancel removed with its refusal": {
		kind: "cancel",
		answer: "refused",
		pull: (t, c, a) => {
			t.remove(c);
			t.remove(a);
		},
		listed: [],
	},
	"nothing at all": {
		kind: "cancel",
		pull: () => undefined,
		listed: ["c1 pending"],
		asked: "answer",
		heard: true,
	},
};

/** What each reader makes of a case, without its issue's ID, to compare at once. */
async function seen(t: T, agent: string, issue: string) {
	const short = (id: string): string => id.replace(`${issue}-e1-`, "");
	const controls = await t.listed(issue);
	const groups = await t.groups(agent);
	const heard = await t.heard(agent, issue);
	const { controls: shown } = data(await t.read<ExecutionShow>("execution", "show", `${issue}-e1`));
	return {
		listed: controls.map((one) => `${short(one.id)} ${one.state}`).sort(),
		execution: (shown ?? []).map((one) => `${short(one.id)} ${one.state}`).sort(),
		missing: controls.flatMap((one) => (one.missing === undefined ? [] : [one.missing])),
		alarms: controls.flatMap((one) =>
			one.diagnostics.flatMap((d) => (d.code === "control.missing" ? [short(one.id)] : [])),
		),
		answer: groups.answer.map(short),
		start: groups.start.map(short),
		heard: heard
			.filter((one) => one.code === "execution.control_pending")
			.map((one) => short((one.details as { id: string }).id)),
		words: JSON.stringify(heard).includes("MADE UP"),
	};
}

describe("what a real pull does to a control given here", () => {
	it("changes nothing of what it asks, or of how it was answered", async () => {
		const t = await setup();
		const cases = Object.entries(CASES).map(([name, one], n) => ({
			name,
			one,
			agent: `agent-${n}`,
		}));
		const issues = new Map<string, string>();
		for (const { name, one, agent } of cases) {
			const issue = await t.attempt(agent);
			issues.set(name, issue);
			const { id } = await t.ask(one.kind, issue);
			if (one.answer !== undefined) {
				data(await t.answer(one.answer === "withdrawn" ? "dana" : agent, id, one.answer));
			}
		}
		const theirs = shareReviews(t.m, t.atlas);
		for (const { name, one } of cases) {
			const stem = `${issues.get(name)}-e1`;
			one.pull(theirs, `controls/${stem}-c1.md`, `controls/${stem}-c1-ack.md`, stem);
		}
		theirs.pull();
		const got: Record<string, unknown> = {};
		const wanted: Record<string, unknown> = {};
		for (const { name, one, agent } of cases) {
			got[name] = await seen(t, agent, issues.get(name) as string);
			wanted[name] = {
				listed: one.listed,
				execution: one.listed,
				missing: one.missing === undefined ? [] : [one.missing],
				alarms: one.missing === undefined ? [] : ["c1"],
				answer: one.asked === "answer" ? ["c1"] : [],
				start: one.asked === "start" ? ["c1"] : [],
				heard: one.heard === true ? ["c1"] : [],
				words: false,
			};
		}
		expect(got).toStrictEqual(wanted);
	});
});

describe("a retry that was accepted, started and submitted", () => {
	/** A retry of the attempt of a new issue, taken by a second attempt that has submitted. */
	async function finished() {
		const t = await setup();
		const issue = await t.attempt("agent-1");
		const { id } = await t.ask("retry", issue);
		data(await t.answer("agent-1", id, "accepted"));
		data(await t.run<IssueClaim>("agent-1", "issue", "release", issue));
		expect((await t.groups("agent-1")).start).toStrictEqual([id]);
		await t.claim("agent-1", issue, "--dispatch-key", id);
		const submitted = await t.run("agent-1", "issue", "submit", issue, "--summary", "Built");
		data(submitted);
		expect((await t.groups("agent-1")).start).toStrictEqual([]);
		const attempts = [`executions/${issue}-e1.md`, `executions/${issue}-e2.md`];
		return {
			t,
			issue,
			id,
			attempts,
			/** Nothing offers the retry again, and a harness that sends the start all the same opens nothing. */
			over: async () => {
				expect((await t.groups("agent-1")).start).toStrictEqual([]);
				const again = await t.run(
					"agent-1",
					"issue",
					"claim",
					issue,
					"--start",
					"--dispatch-key",
					id,
				);
				expect(again).toMatchObject({
					ok: true,
					data: { change: "none", claim: null, execution: { dispatched: true } },
				});
			},
		};
	}

	it("never starts again after a prune, nor after the pull that then removes the retry too", async () => {
		const { t, issue, id, over } = await finished();
		data(await t.run("dana", "issue", "move", issue, "--to", "done"));
		// Three days on, for the one command that goes by age.
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * 86_400_000 });
		try {
			const pruned = await t.m.runNow(
				["prune", "--yes", "--executions", "--older-than", "1", "--actor", "dana"],
				t.atlas,
			);
			expect(pruned.code, pruned.stderr).toBe(0);
		} finally {
			vi.useRealTimers();
		}
		expect(existsSync(join(t.atlas, ".shipfr", `executions/${issue}-e2.md`))).toBe(false);
		data(await t.run("dana", "issue", "move", issue, "--to", "in_progress"));
		await over();
		expect(await t.show(id)).toMatchObject({ state: "done", retried_by: `${issue}-e2` });
		const theirs = shareReviews(t.m, t.atlas);
		theirs.remove(`controls/${id}.md`);
		theirs.remove(`controls/${id}-ack.md`);
		theirs.pull();
		await over();
		expect(await t.listed(issue)).toStrictEqual([]);
	});

	it("never starts again after a pull removes both files, nor on a branch without them", async () => {
		const { t, id, attempts, over } = await finished();
		const theirs = shareReviews(t.m, t.atlas);
		theirs.git("switch", "-q", "-c", "before");
		for (const file of [...attempts, `controls/${id}.md`, `controls/${id}-ack.md`]) {
			rmSync(join(t.atlas, ".shipfr", file));
		}
		theirs.commit();
		expect((await t.groups("agent-1")).start).toStrictEqual([]);
		theirs.git("switch", "-q", "main");
		theirs.remove(attempts[1] as string);
		theirs.remove(`controls/${id}.md`);
		theirs.pull();
		await over();
	});
});
