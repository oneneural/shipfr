import type { ServiceClient } from "@shipfr/client";
import type {
	BulkEditIssuesInput,
	BulkItem,
	IssueBulkEdit,
	Outcome,
	ProjectRef,
	ShipfrError,
} from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { answerSecretsWith, confirmingSecrets, secretQuestion } from "../src/secret-confirm.ts";

// SHIP-346.4, ADR 0033: a write the service refuses for a secret asks the person, and is sent again with
// allow_secret only on yes.

const refusal: ShipfrError = {
	code: "content.secret",
	message: "ATL-1's body would hold a secret (github_token, line 12), so nothing was written.",
	hint: "Remove it.",
	details: {
		path: ".shipfr/issues/ATL-1-one.md",
		field: "body",
		pattern: "github_token",
		line: 12,
	},
};

/** A client whose addComment refuses for a secret unless the input allows it, recording every input it gets. */
function fakeClient() {
	const inputs: unknown[] = [];
	const client = {
		async addComment(input: { allow_secret?: boolean }): Promise<Outcome<string>> {
			inputs.push(input);
			return input.allow_secret === true
				? { ok: true, value: "c-1", warnings: [] }
				: { ok: false, error: refusal };
		},
		async showIssue(input: unknown): Promise<Outcome<string>> {
			inputs.push(input);
			return { ok: false, error: refusal };
		},
		subscribe: (): string => "sync",
	} as unknown as ServiceClient;
	return { client: confirmingSecrets(client), inputs };
}

afterEach(() => {
	answerSecretsWith(null);
});

describe("the secret question", () => {
	it("names the kind of secret and where it is, never the value", () => {
		expect(secretQuestion(refusal)).toStrictEqual({
			title: "This looks like a secret (GitHub token). Save it anyway?",
			message:
				"It is on line 12 of .shipfr/issues/ATL-1-one.md (body). Nothing is saved unless you say so; if it is a real credential, remove it instead.",
		});
		expect(secretQuestion({ ...refusal, details: {} }).title).toBe(
			"This looks like a secret (a secret). Save it anyway?",
		);
	});
});

describe("a write refused for a secret", () => {
	const input = { scope: { cwd: "/a" }, ref: "ATL-1", body: "x" };

	it("is sent again with allow_secret when the person says yes", async () => {
		const asked: string[] = [];
		answerSecretsWith(async (question) => {
			asked.push(question.title);
			return true;
		});
		const { client, inputs } = fakeClient();
		const outcome = await (
			client as unknown as { addComment: (i: object) => Promise<Outcome<string>> }
		).addComment(input);
		expect(outcome).toStrictEqual({ ok: true, value: "c-1", warnings: [] });
		expect(asked).toStrictEqual(["This looks like a secret (GitHub token). Save it anyway?"]);
		expect(inputs).toStrictEqual([input, { ...input, allow_secret: true }]);
	});

	it("stays refused when the person says no, or no one is there to ask", async () => {
		for (const ask of [async () => false, null]) {
			answerSecretsWith(ask);
			const { client, inputs } = fakeClient();
			const outcome = await (
				client as unknown as { addComment: (i: object) => Promise<Outcome<string>> }
			).addComment(input);
			expect(outcome).toStrictEqual({ ok: false, error: refusal });
			expect(inputs).toStrictEqual([input]);
		}
	});

	it("never asks about a read, and leaves the client's other members alone", async () => {
		answerSecretsWith(async () => true);
		const { client, inputs } = fakeClient();
		const raw = client as unknown as {
			showIssue: (i: object) => Promise<Outcome<string>>;
			subscribe: () => string;
		};
		expect(await raw.showIssue(input)).toStrictEqual({ ok: false, error: refusal });
		expect(inputs).toStrictEqual([input]);
		expect(raw.subscribe()).toBe("sync");
	});
});

describe("a bulk edit with items refused for a secret", () => {
	const project: ProjectRef = { uid: "p-1", key: "ATL", name: "Atlas", path: "/a", state: "ok" };
	const item = (ref: string, result: BulkItem["result"], error: ShipfrError | null = null) =>
		({
			ref,
			project,
			issue: null,
			result,
			revision: result === "failed" ? null : `sha256:${ref}`,
			error,
			warnings: [],
		}) as BulkItem;
	const counts = (changed: number, failed: number) => ({
		changed,
		unchanged: 0,
		failed,
		not_reached: 0,
	});
	const items = ["ATL-1", "ATL-2", "ATL-3"].map((ref) => ({ ref, expected_revision: `r-${ref}` }));
	const input = { scope: { cwd: "/a" }, items, change: { labels: ["x"] } };

	/** A bulkEditIssues whose items ATL-1 and ATL-3 hold a secret: refused unless allowed, ATL-2 always written. */
	function bulkClient() {
		const inputs: BulkEditIssuesInput[] = [];
		const client = {
			async bulkEditIssues(ask: BulkEditIssuesInput): Promise<Outcome<IssueBulkEdit>> {
				inputs.push(ask);
				const answered = ask.items.map(({ ref }) =>
					ref === "ATL-2" || ask.allow_secret === true
						? item(ref, "changed")
						: item(ref, "failed", refusal),
				);
				const changed = answered.filter((each) => each.result === "changed").length;
				const total = counts(changed, answered.length - changed);
				return {
					ok: true,
					value: {
						dry_run: ask.dry_run === true,
						change: ask.change,
						items: answered,
						projects: [{ project, ...total }],
						counts: total,
					},
					warnings: [],
				};
			},
		} as unknown as ServiceClient;
		return {
			client: confirmingSecrets(client) as unknown as {
				bulkEditIssues: (i: object) => Promise<Outcome<IssueBulkEdit>>;
			},
			inputs,
		};
	}

	it("asks once, sends only the refused items again with allow_secret, and puts their answers in place", async () => {
		const asked: string[] = [];
		answerSecretsWith(async (question) => {
			asked.push(question.message);
			return true;
		});
		const { client, inputs } = bulkClient();
		const outcome = await client.bulkEditIssues(input);
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain("2 of the issues would hold one.");
		expect(inputs).toStrictEqual([
			input,
			{ ...input, items: [items[0], items[2]], allow_secret: true },
		]);
		if (!outcome.ok) throw new Error("refused");
		expect(outcome.value.items.map(({ ref, result }) => [ref, result])).toStrictEqual([
			["ATL-1", "changed"],
			["ATL-2", "changed"],
			["ATL-3", "changed"],
		]);
		expect(outcome.value.counts).toStrictEqual(counts(3, 0));
		expect(outcome.value.projects).toStrictEqual([{ project, ...counts(3, 0) }]);
	});

	it("keeps the refusals when the person says no, and never asks about a dry run", async () => {
		answerSecretsWith(async () => false);
		const { client, inputs } = bulkClient();
		const outcome = await client.bulkEditIssues(input);
		expect(inputs).toStrictEqual([input]);
		expect(outcome.ok && outcome.value.counts).toStrictEqual(counts(1, 2));
		const asked: string[] = [];
		answerSecretsWith(async (question) => {
			asked.push(question.title);
			return true;
		});
		const dry = bulkClient();
		await dry.client.bulkEditIssues({ ...input, dry_run: true });
		expect(asked).toStrictEqual([]);
		expect(dry.inputs).toHaveLength(1);
	});
});
