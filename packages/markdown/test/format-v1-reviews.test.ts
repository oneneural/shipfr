import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseSource, planTextRevision, readPlan, reviewSealMessage } from "../src/index.ts";
import { fixture } from "./cases.ts";

// The examples of plan revisions, reviews, evidence and the completion gates
// (docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md). These tests check the examples agree
// with the ADR's rules and with each other, by an independent reading of those rules: the plan's revision, the seal,
// the criteria digests and staleness. The code that writes and judges each part is SHIP-329.2 to SHIP-329.6's.

const adr = fileURLToPath(
	new URL(
		"../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md",
		import.meta.url,
	),
);
const ISSUE = "format-v1-reviews/ATL-44-share-a-trip-by-link";
const WORKFLOW = "format-v1-reviews/delivery";
const REVIEWS = ["r1", "r2", "r3", "r4"].map((n) => `format-v1-reviews/ATL-44-${n}`);
const EVIDENCE = ["ev1", "ev2"].map((n) => `format-v1-reviews/ATL-44-${n}`);
const ALL = [ISSUE, WORKFLOW, ...REVIEWS, ...EVIDENCE];

const ATL_UID = "019b3fa1-2ce8-7000-8000-000000000001";
const ATL_44_UID = "019b3fa1-2ce8-7000-8000-000000000044";
/** The key the examples are sealed with (ADR 0026, Examples): the bytes 0 to 31, never a real key. */
const TEST_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const SHA256 = /^sha256:[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The example the ADR shows after `<!-- fixture: <name>.md -->`, inside a four-backtick fence. */
function inlineExample(name: string): string {
	const lines = readFileSync(adr, "utf8").split("\n");
	const marker = lines.indexOf(`<!-- fixture: ${name}.md -->`);
	expect(marker, `the ADR has no example marked ${name}.md`).toBeGreaterThan(-1);
	expect(lines[marker + 1]).toMatch(/^````\w*$/);
	const end = lines.indexOf("````", marker + 2);
	expect(end).toBeGreaterThan(marker);
	return `${lines.slice(marker + 2, end).join("\n")}\n`;
}

function parsed(name: string): { data: Readonly<Record<string, unknown>>; body: string } {
	const result = parseSource(fixture(name));
	if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
	return { data: result.data, body: result.body };
}

const sha = (text: string): string =>
	`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

/** ADR 0026's plan text revision, read independently: LF lines, blank lines at both ends dropped, then SHA-256. */
function planRevision(text: string): string | null {
	const lines = text.split(/\r?\n/);
	while (lines.length > 0 && (lines[0] ?? "").trim() === "") lines.shift();
	while (lines.length > 0 && (lines.at(-1) ?? "").trim() === "") lines.pop();
	return lines.length === 0 ? null : sha(lines.join("\n"));
}

/** The plan section's text in a body: the lines after `## Plan` to the next level-1 or level-2 heading. */
function planText(body: string): string {
	const lines = body.split("\n");
	const start = lines.indexOf("## Plan");
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => /^#{1,2} /.test(line));
	return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/** JSON with the keys of every mapping sorted, no spaces: the seal's form of a value (ADR 0026, The seal). */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value !== null && typeof value === "object") {
		const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

const SEALED = [
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"issue_uid",
	"decision",
	"plan_revision",
	"reason",
	"move",
	"refused",
	"actor",
	"agent",
	"via",
	"session",
	"created_at",
];

/** ADR 0026's seal of a review, read independently: HMAC-SHA256 of the sealed facts and the body's revision. */
function seal(data: Readonly<Record<string, unknown>>, body: string, key: Buffer): string {
	const facts = SEALED.map((name) => `${name}=${canonical(data[name])}\n`).join("");
	const message = `shipfr-review-seal-v1\n${facts}body=${canonical(planRevision(body))}\n`;
	return `hmac-sha256:${createHmac("sha256", key).update(message, "utf8").digest("hex")}`;
}

/** The issue's acceptance criteria by ID, text as ADR 0012 reads it (the struck text without its `~~`). */
function criteria(body: string): Map<string, { text: string; removed: boolean }> {
	const found = new Map<string, { text: string; removed: boolean }>();
	for (const line of body.split("\n")) {
		const item = /^[-*+] \[[ xX]\] (AC-[1-9][0-9]*):? (.*)$/.exec(line);
		if (item === null) continue;
		const text = (item[2] ?? "").trim();
		const struck = /^~~(.+)~~$/.exec(text);
		found.set(item[1] ?? "", { text: struck?.[1] ?? text, removed: struck !== null });
	}
	return found;
}

describe("ADR 0026's examples", () => {
	it("are byte-equal to the ADR's inline examples", () => {
		for (const name of ALL) {
			expect(Buffer.from(inlineExample(name), "utf8").equals(Buffer.from(fixture(name)))).toBe(
				true,
			);
		}
	});

	it("parse as format v1 files with LF line endings", () => {
		for (const name of ALL) {
			expect(new TextDecoder().decode(fixture(name))).not.toContain("\r");
			expect(parsed(name).data.schema_version).toBe(1);
		}
	});
});

describe("the plan's revision", () => {
	it("is the hash of the Plan section's text, as readPlan gives it", () => {
		const { body } = parsed(ISSUE);
		const revision = planRevision(planText(body));
		expect(revision).toMatch(SHA256);
		expect(readPlan(body)?.revision).toBe(revision);
		expect(planTextRevision(planText(body))).toBe(revision);
		// The issue file holds no revision and no approval: the plan's revision is derived.
		expect(Object.keys(parsed(ISSUE).data)).not.toContain("plan_revision");
	});
});

describe("reviews", () => {
	const plan = planRevision(planText(parsed(ISSUE).body));
	const reviews = REVIEWS.map((name) => ({ name, ...parsed(name) }));

	it("name their issue and project, are numbered in the issue's form and in time order", () => {
		reviews.forEach(({ name, data }, i) => {
			expect(data.id).toBe(name.split("/")[1]);
			expect(data.id).toBe(`ATL-44-r${i + 1}`);
			expect(data.uid).toMatch(UID);
			expect(data.project_uid).toBe(ATL_UID);
			expect(data.issue_uid).toBe(ATL_44_UID);
			expect(data.created_at).toMatch(TIMESTAMP);
			expect(["web", "terminal"]).toContain(data.via);
			expect(data.seal).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
		});
		const times = reviews.map(({ data }) => String(data.created_at));
		expect([...times].sort()).toStrictEqual(times);
		expect(reviews.map(({ data }) => data.decision)).toStrictEqual([
			"changes_requested",
			"approved",
			"override",
			"reopened",
		]);
	});

	it("keep the plan they reviewed: an approval's body is the plan whose revision it names", () => {
		const [r1, r2] = reviews;
		expect(planRevision(r2?.body ?? "")).toBe(r2?.data.plan_revision);
		expect(r2?.data.plan_revision).toBe(plan);
		// The change request reviewed an older plan, so it is stale for the plan as it is now.
		expect(planRevision(r1?.body ?? "")).toBe(r1?.data.plan_revision);
		expect(r1?.data.plan_revision).not.toBe(plan);
		expect(r1?.data.reason).toEqual(expect.any(String));
	});

	it("record an override's move, what it skipped and why, and a reopen's move", () => {
		const r3 = reviews[2]?.data;
		const r4 = reviews[3]?.data;
		expect(r3?.move).toStrictEqual({ from: "review", to: "done" });
		expect(r3?.refused).toStrictEqual([
			{ code: "observed_evidence", message: "AC-1 has only self-reported evidence" },
			{ code: "observed_evidence", message: "AC-4 has only self-reported evidence" },
		]);
		expect(r3?.reason).toEqual(expect.any(String));
		expect(r4?.move).toStrictEqual({ from: "done", to: "in_progress" });
		expect(reviews[2]?.body).toBe("");
		expect(reviews[3]?.body).toBe("");
	});

	it("are sealed with the test key, and the seal breaks when a fact or the plan text changes", () => {
		for (const { data, body } of reviews) {
			expect(seal(data, body, TEST_KEY)).toBe(data.seal);
			// Line endings and blank lines around the body don't break it, as they don't change the plan's revision.
			expect(seal(data, `\n\n${body.replaceAll("\n", "\r\n")}\n\n`, TEST_KEY)).toBe(data.seal);
			const tampered = [
				seal({ ...data, actor: "ship-cl" }, body, TEST_KEY),
				seal(
					{ ...data, decision: data.decision === "approved" ? "changes_requested" : "approved" },
					body,
					TEST_KEY,
				),
				seal({ ...data, plan_revision: sha("another plan") }, body, TEST_KEY),
				seal({ ...data, created_at: "2026-12-08T00:00:00Z" }, body, TEST_KEY),
				seal(data, `${body}\nOne more step.`, TEST_KEY),
				seal(data, body, Buffer.alloc(32, 7)),
			];
			for (const changed of tampered)
				if (changed === data.seal) expect(changed).toBe("a different seal");
		}
		// A seal copied onto another review doesn't fit it: it covers the review's UID and ID.
		const [r1, r2] = reviews;
		expect(seal({ ...(r2?.data ?? {}), seal: r1?.data.seal }, r2?.body ?? "", TEST_KEY)).not.toBe(
			r1?.data.seal,
		);
	});

	it("give reviewSealMessage's text the same seals as this independent reading (SHIP-329.2)", () => {
		const hmac = (message: string): string =>
			`hmac-sha256:${createHmac("sha256", TEST_KEY).update(message, "utf8").digest("hex")}`;
		for (const { data, body } of reviews) {
			expect(hmac(reviewSealMessage(data, body))).toBe(data.seal);
			expect(hmac(reviewSealMessage({ ...data, reason: "Another." }, body))).not.toBe(data.seal);
		}
		expect(reviewSealMessage({}, "")).toBe(
			"shipfr-review-seal-v1\nschema_version=null\nuid=null\nid=null\nproject_uid=null\nissue_uid=null\ndecision=null\nplan_revision=null\nreason=null\nmove=null\nrefused=null\nactor=null\nagent=null\nvia=null\nsession=null\ncreated_at=null\nbody=null\n",
		);
	});
});

describe("evidence", () => {
	const issue = parsed(ISSUE);
	const plan = planRevision(planText(issue.body));
	const items = criteria(issue.body);
	const reopenedAt = String(parsed(REVIEWS[3] ?? "").data.created_at);
	const evidence = EVIDENCE.map((name) => ({ name, ...parsed(name) }));

	/** ADR 0026's staleness, read independently, for one record and one criterion it covers. */
	function stale(
		data: Readonly<Record<string, unknown>>,
		id: string,
		known: ReadonlyMap<string, { text: string; removed: boolean }> = items,
	): string[] {
		const reasons: string[] = [];
		if (data.plan_revision !== plan) reasons.push("plan_changed");
		const covered = (data.criteria as { id: string; text_sha256: string }[]).find(
			(c) => c.id === id,
		);
		const item = known.get(id);
		if (item === undefined || item.removed || covered?.text_sha256 !== sha(item.text))
			reasons.push("criterion_changed");
		if (String(data.created_at) < reopenedAt) reasons.push("reopened");
		return reasons;
	}

	it("names the criteria it covers by ID and by the digest of their text", () => {
		for (const { name, data } of evidence) {
			expect(data.id).toBe(name.split("/")[1]);
			expect(data.issue_uid).toBe(ATL_44_UID);
			expect(data.project_uid).toBe(ATL_UID);
			for (const covered of data.criteria as { id: string; text_sha256: string }[]) {
				expect(covered.text_sha256).toBe(sha(items.get(covered.id)?.text ?? ""));
			}
			expect(data.plan_revision).toBe(plan);
			expect(["passed", "failed"]).toContain(data.outcome);
			expect(data.source).toEqual(expect.any(String));
			expect(data).not.toHaveProperty("seal");
		}
	});

	it("says whether its worker reported it or someone else observed it", () => {
		const [ev1, ev2] = evidence;
		expect(ev1?.data).toMatchObject({
			provenance: "self_reported",
			agent: "ship-cl",
			execution: "ATL-44-e1",
		});
		expect(ev2?.data).toMatchObject({ provenance: "observed", actor: "ci", via: "cli" });
		expect(ev2?.data).not.toHaveProperty("execution");
	});

	it("is stale after the reopen, and would be stale for a changed plan or criterion", () => {
		for (const { data } of evidence) {
			for (const { id } of data.criteria as { id: string }[]) {
				expect(stale(data, id)).toStrictEqual(["reopened"]);
				expect(stale({ ...data, plan_revision: sha("old plan") }, id)).toContain("plan_changed");
				const edited = new Map(items).set(id, { text: "changed", removed: false });
				expect(stale(data, id, edited)).toContain("criterion_changed");
				const removed = new Map(items).set(id, { text: items.get(id)?.text ?? "", removed: true });
				expect(stale(data, id, removed)).toContain("criterion_changed");
				const gone = new Map(items);
				gone.delete(id);
				expect(stale(data, id, gone)).toContain("criterion_changed");
			}
		}
	});
});

describe("the workflow", () => {
	it("requires a person's approval of the plan and observed evidence to enter Done", () => {
		const states = parsed(WORKFLOW).data.states as { slug: string; requires?: string[] }[];
		expect(states.find((state) => state.slug === "done")?.requires).toStrictEqual([
			"plan_approval",
			"observed_evidence",
		]);
	});
});
