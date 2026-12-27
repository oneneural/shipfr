import { createHash, createHmac } from "node:crypto";
import type { Outcome, ReviewPlanInput, ShipfrError } from "@shipfr/contracts";
import { parseSource, reviewSealMessage } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-329.2, ADR 0026: a person approves, or asks for changes to, the exact plan revision they were shown; each review
// is one sealed file in `.shipfr/reviews/`, and a review ShipFR can't vouch for never counts.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const PLAN = "1. Add a share token.\n2. Render the trip read-only.";
const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const REV = sha(PLAN);
const TEST_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const PERSON = { actor: "dana", via: "terminal" } as const;

const withPlan = (n: number, plan: string | null = PLAN): string =>
	issueText(n).replace(
		`Body of ${n}.\n`,
		plan === null ? "No plan yet.\n" : `## Plan\n\n${plan}\n`,
	);

function atlas(issues: Record<string, string> = { "ATL-1-one.md": withPlan(1) }) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let n = 0;
	const api = createShipfr({
		...ports,
		ids: {
			uuid: () => {
				n += 1;
				return `019b3fa1-2ce8-7000-8000-0000000b${String(n).padStart(4, "0")}`;
			},
		},
	});
	return { api, content, ports };
}

const approve = (extra: Partial<ReviewPlanInput> = {}): ReviewPlanInput => ({
	scope,
	ref: "ATL-1",
	decision: "approved",
	plan_revision: REV,
	author: PERSON,
	...extra,
});

/** A review file as a person or another tool wrote it, sealed with `key` when given. */
function reviewText(
	id: string,
	changes: Record<string, unknown> = {},
	body = `${PLAN}\n`,
	key: Buffer | null = null,
): string {
	const data: Record<string, unknown> = {
		schema_version: 1,
		uid: uid(700 + Number(id.split("-r")[1])),
		id,
		project_uid: ATLAS_UID,
		issue_uid: uid(1),
		decision: "approved",
		plan_revision: REV,
		actor: "dana",
		via: "web",
		created_at: "2026-11-30T10:00:00Z",
		...changes,
	};
	for (const name of Object.keys(data)) if (data[name] === undefined) delete data[name];
	if (key !== null) {
		const message = reviewSealMessage(data, body);
		data.seal = `hmac-sha256:${createHmac("sha256", key).update(message, "utf8").digest("hex")}`;
	}
	const lines = Object.entries(data).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
	return `---\n${lines.join("\n")}\n---\n\n${body}`;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

// SHIP-429: a set writes only the lines that differ, and the approval follows the plan's text as the file has it then.
describe.each([
	["LF", "\n"],
	["CRLF", "\r\n"],
])("an approval and a set of the plan's text, %s", (_name, eol) => {
	const file = withPlan(1).replace(/\n/g, eol);
	const set = async (text: string) => {
		const { api, content } = atlas({ "ATL-1-one.md": file });
		value(await api.reviewPlan(approve()));
		const { issue } = value(await api.showIssue({ scope, ref: "ATL-1" }));
		const edit = value(
			await api.editIssue({
				scope,
				ref: "ATL-1",
				section: { name: "plan", mode: "set", text },
				expected_revision: issue.revision ?? "",
				actor: "dana",
			}),
		);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		const reviews = value(await api.listReviews({ scope, ref: "ATL-1" }));
		const written = new TextDecoder().decode(content.issueBytes(ROOT, "ATL-1-one.md"));
		return { edit, shown, reviews, written };
	};

	it("ends when a word changes, under the revision every reader computes", async () => {
		const next = PLAN.replace("token", "link");
		const { edit, shown, reviews, written } = await set(next);
		expect(edit.change).toBe("replaced");
		expect(edit.section?.plan_revision).toBe(sha(next));
		expect(shown.issue.plan?.revision).toBe(sha(next));
		expect(shown.reviews?.state).toBe("stale");
		expect(reviews.state).toBe("stale");
		expect(written).toContain(`## Plan${eol}${eol}${next.replace("\n", eol)}${eol}`);
	});

	it("stays when the plan is set to the text it has, and nothing is written", async () => {
		const { edit, shown, reviews, written } = await set(`\n${PLAN}\n\n`);
		expect(edit).toMatchObject({
			change: "unchanged",
			changes: [],
			section: { section: "Plan", mode: "set", created: false, entry: null, plan_revision: REV },
		});
		expect(shown.issue.plan?.revision).toBe(REV);
		expect(shown.reviews?.state).toBe("approved");
		expect(reviews.state).toBe("approved");
		expect(written).toBe(file);
	});
});

describe("a person's review of the plan", () => {
	it("writes one new sealed file with the plan text, in ADR 0026's key order, and leaves the issue file as it was", async () => {
		const { api, content, ports } = atlas();
		const before = new TextDecoder().decode(content.issueBytes(ROOT, "ATL-1-one.md"));
		const added = value(await api.reviewPlan(approve()));
		expect(added.review).toMatchObject({
			id: "ATL-1-r1",
			file: ".shipfr/reviews/ATL-1-r1.md",
			decision: "approved",
			plan_revision: REV,
			actor: "dana",
			via: "terminal",
			standing: "verified",
			unverified: null,
			body: PLAN,
		});
		expect(added.state).toBe("approved");
		const text = content.reviewText(ROOT, "ATL-1-r1.md");
		const keys = text
			.split("\n---\n")[0]
			?.split("\n")
			.slice(1)
			.map((line) => line.split(":")[0]);
		expect(keys).toStrictEqual([
			"schema_version",
			"uid",
			"id",
			"project_uid",
			"issue_uid",
			"decision",
			"plan_revision",
			"actor",
			"via",
			"created_at",
			"seal",
		]);
		expect(text.endsWith(`---\n${PLAN}\n`)).toBe(true);
		// The seal checks with the key the data folder made, by ADR 0026's message.
		const parsed = parseSource(new TextEncoder().encode(text));
		if (!parsed.ok) throw new Error("the review doesn't parse");
		const message = reviewSealMessage(parsed.data, parsed.body);
		expect(parsed.data.seal).toBe(
			`hmac-sha256:${createHmac("sha256", TEST_KEY).update(message, "utf8").digest("hex")}`,
		);
		expect(new TextDecoder().decode(content.issueBytes(ROOT, "ATL-1-one.md"))).toBe(before);
		expect(content.reviewWrites).toStrictEqual([{ name: "ATL-1-r1.md", locked: true }]);
		expect(ports.events.changes).toMatchObject([
			{
				kind: "review.added",
				origin: "shipfr",
				issue: { uid: uid(1), id: "ATL-1" },
				actor: "dana",
				review: { id: "ATL-1-r1", decision: "approved", file: ".shipfr/reviews/ATL-1-r1.md" },
			},
		]);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.reviews?.state).toBe("approved");
		expect(shown.reviews?.reviews.map((r) => [r.id, r.standing])).toStrictEqual([
			["ATL-1-r1", "verified"],
		]);
	});

	it("asks for changes with a reason, and the newest review of the revision decides the state", async () => {
		const { api, content } = atlas();
		value(await api.reviewPlan(approve()));
		const asked = value(
			await api.reviewPlan(
				approve({ decision: "changes_requested", reason: "  Say what a revoked link shows. " }),
			),
		);
		expect(asked.review).toMatchObject({
			id: "ATL-1-r2",
			reason: "Say what a revoked link shows.",
		});
		expect(asked.state).toBe("changes_requested");
		expect(content.reviewText(ROOT, "ATL-1-r2.md")).toContain(
			'\nreason: "Say what a revoked link shows."\n',
		);
		const listed = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect(listed.state).toBe("changes_requested");
		expect(listed.plan_text).toBe(PLAN);
	});

	it("refuses a plan changed since it was shown with conflict.stale_revision, writing nothing", async () => {
		const { api, content, ports } = atlas();
		const shown = sha("1. An older plan.");
		const refused = error(await api.reviewPlan(approve({ plan_revision: shown })));
		expect(refused.code).toBe("conflict.stale_revision");
		expect(refused.details).toStrictEqual({ field: "plan", current_revision: REV });
		const none = atlas({ "ATL-1-one.md": withPlan(1, null) });
		const gone = error(await none.api.reviewPlan(approve()));
		expect(gone.code).toBe("conflict.stale_revision");
		expect(gone.details).toStrictEqual({ field: "plan", current_revision: null });
		expect(content.reviewWrites).toHaveLength(0);
		expect(ports.seals.sealed).toHaveLength(0);
		expect(ports.seals.key).toBeNull();
		expect(ports.runtime.writes.size).toBe(0);
	});

	it("refuses anything but a person's surface with review.person_required, before reading anything", async () => {
		const { api, content, ports } = atlas();
		for (const author of [
			{ actor: "ship-cl", via: "mcp claude-code" },
			{ actor: "dana", via: "cli" },
			undefined,
		]) {
			const input = { ...approve(), author } as unknown as ReviewPlanInput;
			if (author === undefined) delete (input as { author?: unknown }).author;
			const refused = error(await api.reviewPlan(input));
			expect(refused.code).toBe("review.person_required");
		}
		// Even for an issue that doesn't exist: the surface is checked first.
		expect(
			error(
				await api.reviewPlan(
					approve({ ref: "ATL-99", author: { actor: "x", via: "cli" } as never }),
				),
			).code,
		).toBe("review.person_required");
		expect(content.reviewWrites).toHaveLength(0);
		expect(ports.seals.key).toBeNull();
	});

	it("refuses a change request without a reason, a reason on an approval and a bad revision", async () => {
		const { api, content } = atlas();
		expect(
			error(await api.reviewPlan(approve({ decision: "changes_requested" }))).details,
		).toMatchObject({
			field: "reason",
		});
		expect(
			error(await api.reviewPlan(approve({ decision: "changes_requested", reason: "a\nb" })))
				.details,
		).toMatchObject({ field: "reason" });
		expect(error(await api.reviewPlan(approve({ reason: "fine" }))).details).toMatchObject({
			field: "reason",
		});
		expect(
			error(await api.reviewPlan(approve({ plan_revision: "sha256:abc" }))).details,
		).toMatchObject({
			field: "plan_revision",
		});
		expect(content.reviewWrites).toHaveLength(0);
	});

	it("keeps both reviews when two people review at once, numbered r1 and r2", async () => {
		const { api, content, ports } = atlas();
		ports.locks.queue = true;
		const [first, second] = await Promise.all([
			api.reviewPlan(approve()),
			api.reviewPlan(approve({ decision: "changes_requested", reason: "One more step." })),
		]);
		expect(value(first).review.id).toBe("ATL-1-r1");
		expect(value(second).review.id).toBe("ATL-1-r2");
		expect(content.reviewWrites.map((w) => w.name)).toStrictEqual(["ATL-1-r1.md", "ATL-1-r2.md"]);
		const listed = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect(listed.reviews.map((r) => r.standing)).toStrictEqual(["verified", "verified"]);
	});

	it("takes the next number when a file of that name appears before it is written", async () => {
		const { api, content } = atlas();
		let raced = false;
		content.duringReviewCreate = (root, name) => {
			if (raced) return;
			raced = true;
			content.review(root, name, reviewText("ATL-1-r1"));
		};
		const added = value(await api.reviewPlan(approve()));
		expect(added.review.id).toBe("ATL-1-r2");
	});

	it("answers a resend with the same idempotency key with the first review, writing once", async () => {
		const { api, content } = atlas();
		const key = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455bb";
		const first = value(await api.reviewPlan(approve({ idempotency_key: key })));
		const again = value(
			await api.reviewPlan(
				approve({ idempotency_key: key, author: { actor: "dana", via: "web" } }),
			),
		);
		expect(again.review.id).toBe(first.review.id);
		expect(content.reviewWrites).toHaveLength(1);
		expect(
			error(
				await api.reviewPlan(
					approve({ idempotency_key: key, decision: "changes_requested", reason: "Other." }),
				),
			).code,
		).toBe("conflict.idempotency_reused");
	});

	it("writes nothing when the review key can't be read or made", async () => {
		const { api, content, ports } = atlas();
		ports.seals.failure = new PortFailure({
			code: "io.failure",
			message: "review.key doesn't hold a 32-byte key",
		});
		expect(error(await api.reviewPlan(approve())).code).toBe("io.failure");
		expect(content.reviewWrites).toHaveLength(0);
		expect(ports.runtime.writes.size).toBe(0);
	});
});

describe("what a review counts for", () => {
	it("goes stale when the plan changes, and the diff shows what changed since the approval", async () => {
		const { api, content } = atlas();
		value(await api.reviewPlan(approve()));
		content.issue(ROOT, "ATL-1-one.md", withPlan(1, `${PLAN}\n3. Revoke the link.`));
		const listed = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect(listed.state).toBe("stale");
		expect(listed.reviews[0]?.standing).toBe("stale");
		expect(listed.diff).toStrictEqual({
			review: "ATL-1-r1",
			from_revision: REV,
			to_revision: sha(`${PLAN}\n3. Revoke the link.`),
			lines: [
				{ op: " ", text: "1. Add a share token." },
				{ op: " ", text: "2. Render the trip read-only." },
				{ op: "+", text: "3. Revoke the link." },
			],
		});
		// Line endings and the blank lines around the plan aren't a change.
		content.issue(ROOT, "ATL-1-one.md", withPlan(1, `\n${PLAN}\n\n`).replaceAll("\n", "\r\n"));
		expect(value(await api.listReviews({ scope, ref: "ATL-1" })).state).toBe("approved");
	});

	it("never counts a hand-written review, an edited one, or an approved_by key in the issue", async () => {
		const { api, content } = atlas({
			"ATL-1-one.md": withPlan(1).replace(
				'created_at: "2026-11-29T10:00:00Z"',
				'created_at: "2026-11-29T10:00:00Z"\napproved_by: "dana"',
			),
		});
		content.review(ROOT, "ATL-1-r1.md", reviewText("ATL-1-r1"));
		const sealed = reviewText("ATL-1-r2", {}, `${PLAN}\n`, TEST_KEY);
		content.review(ROOT, "ATL-1-r2.md", sealed.replace('actor: "dana"', 'actor: "ship-cl"'));
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue.diagnostics.map((d) => [d.code, d.key])).toContainEqual([
			"metadata.unknown_key",
			"approved_by",
		]);
		// No key on this machine yet: the sealed one can't be checked either.
		expect(shown.reviews?.state).toBe("unreviewed");
		expect(shown.reviews?.reviews.map((r) => [r.id, r.standing, r.unverified])).toStrictEqual([
			["ATL-1-r1", "unverified", "no_seal"],
			["ATL-1-r2", "unverified", "no_key"],
		]);
		expect(shown.reviews?.reviews[0]?.diagnostics.map((d) => d.code)).toContain(
			"review.unverified",
		);
	});

	it("tells a sealed review from an edited one, a lost key and a replaced key", async () => {
		const { api, content, ports } = atlas();
		ports.seals.key = TEST_KEY;
		content.review(ROOT, "ATL-1-r1.md", reviewText("ATL-1-r1", {}, `${PLAN}\n`, TEST_KEY));
		const good = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect(good.state).toBe("approved");
		expect(good.reviews[0]?.standing).toBe("verified");
		// CRLF and other YAML quoting keep the seal: it covers the values and the plan text, not the bytes.
		const crlf = reviewText("ATL-1-r1", {}, `${PLAN}\n`, TEST_KEY)
			.replace('decision: "approved"', "decision: approved")
			.replaceAll("\n", "\r\n");
		content.review(ROOT, "ATL-1-r1.md", crlf);
		expect(value(await api.listReviews({ scope, ref: "ATL-1" })).state).toBe("approved");
		// Edited: another plan text under the same seal.
		content.review(
			ROOT,
			"ATL-1-r1.md",
			reviewText("ATL-1-r1", {}, `${PLAN}\n`, TEST_KEY).replace("read-only", "editable"),
		);
		const edited = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect([edited.state, edited.reviews[0]?.unverified]).toStrictEqual(["unreviewed", "bad_seal"]);
		content.review(ROOT, "ATL-1-r1.md", reviewText("ATL-1-r1", {}, `${PLAN}\n`, TEST_KEY));
		ports.seals.key = null;
		const lost = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect([lost.state, lost.reviews[0]?.unverified]).toStrictEqual(["unreviewed", "no_key"]);
		ports.seals.key = Buffer.alloc(32, 7);
		const replaced = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect([replaced.state, replaced.reviews[0]?.unverified]).toStrictEqual([
			"unreviewed",
			"bad_seal",
		]);
	});

	it("lists a malformed review with its problems and never counts it, whatever its seal", async () => {
		const { api, content, ports } = atlas();
		ports.seals.key = TEST_KEY;
		content.review(ROOT, "ATL-1-r1.md", "---\nid: [unclosed\n---\n");
		content.review(
			ROOT,
			"ATL-1-r2.md",
			reviewText("ATL-1-r2", { via: "cli" }, `${PLAN}\n`, TEST_KEY),
		);
		content.review(
			ROOT,
			"ATL-1-r3.md",
			reviewText("ATL-1-r3", { decision: "changes_requested" }, `${PLAN}\n`, TEST_KEY),
		);
		content.review(ROOT, "ATL-1-r4.md", "not a review", true);
		const listed = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect(listed.state).toBe("unreviewed");
		expect(listed.reviews.map((r) => [r.id, r.standing])).toStrictEqual([
			["ATL-1-r2", "invalid"],
			["ATL-1-r3", "invalid"],
			["ATL-1-r1", "invalid"],
			["ATL-1-r4", "invalid"],
		]);
		const codes = (id: string): string[] =>
			listed.reviews.find((r) => r.id === id)?.diagnostics.map((d) => d.code) ?? [];
		expect(codes("ATL-1-r2")).toContain("validation.bad_value");
		expect(codes("ATL-1-r3")).toContain("validation.missing_key");
		expect(codes("ATL-1-r4")).toContain("file.unreadable");
	});

	it("leaves out a review of another issue under a wrong name, and numbers past every name and id", async () => {
		const { api, content } = atlas();
		content.review(ROOT, "ATL-1-r5.md", reviewText("ATL-1-r5", { issue_uid: uid(2) }));
		content.review(ROOT, "ATL-1-r2.md", reviewText("ATL-1-r7"));
		content.review(ROOT, "ATL-10-r9.md", reviewText("ATL-10-r9"));
		const listed = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect(listed.reviews.map((r) => r.id)).toStrictEqual(["ATL-1-r7"]);
		expect(listed.reviews[0]?.diagnostics.map((d) => d.code)).toContain(
			"identity.file_name_mismatch",
		);
		expect(value(await api.reviewPlan(approve())).review.id).toBe("ATL-1-r8");
	});

	it("shows the issue without its reviews, with a warning, when the folder can't be read", async () => {
		const { api, content } = atlas();
		content.unlistableReviews.set(ROOT, "permission denied");
		const shown = await api.showIssue({ scope, ref: "ATL-1" });
		expect(shown.ok).toBe(true);
		if (!shown.ok) return;
		expect(shown.value.reviews).toBeUndefined();
		expect(shown.warnings.map((w) => w.code)).toContain("reviews.unreadable");
	});
});

describe("a review write that stopped mid-way", () => {
	const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-1122334455cc";
	const stopped = (): PortFailure =>
		new PortFailure({ code: "store.locked", message: "the process stopped here" });

	it("is rolled forward by the next write when it landed: a resend gets the planned answer, written once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		expect(error(await api.reviewPlan(approve({ idempotency_key: KEY }))).code).toBe(
			"store.locked",
		);
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "review.add", file: "ATL-1-r1.md", expectedRevision: null },
		]);
		const again = value(await api.reviewPlan(approve({ idempotency_key: KEY })));
		expect(again.review).toMatchObject({ id: "ATL-1-r1", standing: "verified" });
		expect(content.reviewWrites).toHaveLength(1);
		expect(content.settled).toMatchObject([{ file: "ATL-1-r1.md", direction: "forward" }]);
	});

	it("is rolled back when it never landed, and the resend writes it once", async () => {
		const { api, content, ports } = atlas();
		ports.runtime.endFailure = stopped();
		await api.reviewPlan(approve({ idempotency_key: KEY }));
		ports.runtime.endFailure = undefined;
		content.reviews.get(ROOT)?.delete("ATL-1-r1.md");
		const again = value(await api.reviewPlan(approve({ idempotency_key: KEY })));
		expect(again.review.id).toBe("ATL-1-r1");
		expect(content.settled).toMatchObject([{ direction: "back" }]);
		expect(content.reviewWrites).toHaveLength(2);
	});
});

describe("in a fork (ADR 0034)", () => {
	const FORK_UID = "019b3fa1-2ce8-7000-8000-0000000000f1";
	const OTHER_UID = "019b3fa1-2ce8-7000-8000-0000000000f2";

	it("reads a carried review as the fork's own, still verified by its seal; another project's is a mismatch", async () => {
		const content = new MemoryContent().descriptor(
			ROOT,
			descriptorText(FORK_UID, "ATL", "Atlas", [
				"forked_from:",
				`  - uid: "${ATLAS_UID}"`,
				'    at: "2026-12-01T09:00:00Z"',
			]),
		);
		content.issue(ROOT, "ATL-1-one.md", withPlan(1));
		content.review(ROOT, "ATL-1-r1.md", reviewText("ATL-1-r1", {}, `${PLAN}\n`, TEST_KEY));
		content.review(
			ROOT,
			"ATL-1-r2.md",
			reviewText("ATL-1-r2", { project_uid: OTHER_UID }, `${PLAN}\n`, TEST_KEY),
		);
		const ports = memoryPorts(
			content,
			new MemoryRegistry().with({ uid: FORK_UID, path: ROOT, added_at: "2026-12-01T09:00:00Z" }),
		);
		ports.seals.key = TEST_KEY;
		const api = createShipfr(ports);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue.diagnostics).toStrictEqual([]);
		expect(shown.reviews?.state).toBe("approved");
		expect(shown.reviews?.reviews.map((r) => [r.id, r.standing])).toStrictEqual([
			["ATL-1-r1", "verified"],
			["ATL-1-r2", "invalid"],
		]);
		const listed = value(await api.listReviews({ scope, ref: "ATL-1" }));
		expect(JSON.stringify(listed)).toContain("validation.project_mismatch");

		// A new review in the fork is written under the fork's UID.
		const added = await api.reviewPlan(approve());
		expect(added.ok).toBe(true);
		const file = content.reviews.get(ROOT)?.get("ATL-1-r3.md");
		const written = typeof file === "string" ? file : new TextDecoder().decode(file);
		expect(written).toContain(`project_uid: "${FORK_UID}"`);
	});
});
