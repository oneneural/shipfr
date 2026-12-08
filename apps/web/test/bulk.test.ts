import type {
	BulkItemInput,
	IssueBulkEdit,
	IssueList,
	IssueListItem,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issuesQuery, service } from "../src/api.ts";
import { bulkRunOf, dismissBulk, retryFailed, runBulk } from "../src/bulk.ts";
import { refusalText, reportText } from "../src/selection.ts";

// SHIP-337.10, review r1: what a bulk edit from the web sends and keeps. More issues than one call takes go in calls
// of at most 500, each with its own key; a call refused as a whole is said once and retried only when that can help;
// a Retry failed that can't read the project again keeps its issues; and one bulk edit at a time runs in a project,
// never blocking another project's.

const REV = `sha256:${"a".repeat(64)}`;
const row = (n: number): IssueListItem =>
	({
		id: `ATL-${n}`,
		uid: `uid-${n}`,
		file: `.shipfr/issues/ATL-${n}.md`,
		title: `Issue ${n}`,
		revision: REV,
		state: "ok",
		valid: true,
		priority: null,
	}) as IssueListItem;
const refsOf = (count: number): string[] => Array.from({ length: count }, (_, i) => `ATL-${i + 1}`);

type BulkInput = Parameters<typeof service.bulkEditIssues>[0];

/** The service's answer: every item changed, with its new revision. */
function changed(input: BulkInput): Outcome<IssueBulkEdit> {
	return {
		ok: true,
		value: {
			dry_run: false,
			change: input.change,
			items: input.items.map((item: BulkItemInput) => ({
				ref: item.ref,
				project: null,
				issue: {
					uid: `uid-${item.ref.slice(4)}`,
					priority: "low",
				} as IssueBulkEdit["items"][number]["issue"],
				result: "changed",
				revision: REV,
				error: null,
				warnings: [],
			})),
			projects: [],
			counts: { changed: input.items.length, unchanged: 0, failed: 0, not_reached: 0 },
		},
		warnings: [],
	};
}

const refused = (error: ShipfrError): Outcome<IssueBulkEdit> => ({ ok: false, error });

function listed(projectUid: string, count: number): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	client.setQueryData<IssueList>(issuesQuery(projectUid).queryKey, {
		issues: Array.from({ length: count }, (_, i) => row(i + 1)),
	} as unknown as IssueList);
	return client;
}

const LOW = { priority: "low" } as const;

beforeEach(() => {
	// Each test's last run goes, so one test's notice never guards the next's.
	for (const project of ["p1", "p2"]) dismissBulk(project);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("a bulk edit from the web", () => {
	it("sends more issues than one call takes in calls of at most 500, in order, each with its own key", async () => {
		const sent = vi
			.spyOn(service, "bulkEditIssues")
			.mockImplementation(async (input) => changed(input));
		const client = listed("p1", 1201);
		await runBulk(client, "p1", refsOf(1201), LOW, "Set priority to Low");
		const inputs = sent.mock.calls.map(([input]) => input);
		expect(inputs.map((input) => input.items.length)).toStrictEqual([500, 500, 201]);
		expect(inputs.map((input) => input.items[0]?.ref)).toStrictEqual([
			"ATL-1",
			"ATL-501",
			"ATL-1001",
		]);
		expect(new Set(inputs.map((input) => input.idempotency_key)).size).toBe(3);
		const run = bulkRunOf("p1");
		expect(run?.pending).toBe(false);
		expect(reportText(run?.report ?? never())).toBe("Changed 1201 issues.");
		// The changed rows show their new values at once.
		const list = client.getQueryData<IssueList>(issuesQuery("p1").queryKey);
		expect(list?.issues.every((issue) => issue.priority === "low")).toBe(true);
	});

	it("sends a call whose answer was lost once more with its own key, then goes on", async () => {
		let calls = 0;
		const sent = vi.spyOn(service, "bulkEditIssues").mockImplementation(async (input) => {
			calls += 1;
			return calls === 1
				? refused({ code: "service.unavailable", message: "lost", details: { sent: true } })
				: changed(input);
		});
		await runBulk(listed("p1", 600), "p1", refsOf(600), LOW, "Set priority to Low");
		const keys = sent.mock.calls.map(([input]) => input.idempotency_key);
		expect(keys).toHaveLength(3);
		expect(keys[1]).toBe(keys[0]);
		expect(keys[2]).not.toBe(keys[0]);
		expect(reportText(bulkRunOf("p1")?.report ?? never())).toBe("Changed 600 issues.");
	});

	it("says a refusal of the whole call once, covers the calls after it, and offers no retry that can't work", async () => {
		const sent = vi
			.spyOn(service, "bulkEditIssues")
			.mockImplementation(async (input) =>
				input.items[0]?.ref === "ATL-1"
					? changed(input)
					: refused({ code: "invalid_input", message: "The change isn't one the service takes." }),
			);
		await runBulk(listed("p1", 1201), "p1", refsOf(1201), LOW, "Set priority to Low");
		// The second call's refusal stops the third, which would meet it too.
		expect(sent).toHaveBeenCalledTimes(2);
		const report = bulkRunOf("p1")?.report ?? never();
		expect(report.failures).toStrictEqual([]);
		expect(report.refused.map(refusalText)).toHaveLength(1);
		expect(report.refused[0]?.count).toBe(701);
		expect(report.retry).toStrictEqual([]);
		expect(reportText(report)).toBe("Changed 500 of 1201 issues. 701 failed.");
	});

	it("keeps the issues of a call the service couldn't take to retry", async () => {
		vi.spyOn(service, "bulkEditIssues").mockResolvedValue(
			refused({ code: "store.locked", message: "Another write holds the project." }),
		);
		await runBulk(listed("p1", 2), "p1", refsOf(2), LOW, "Set priority to Low");
		const report = bulkRunOf("p1")?.report ?? never();
		expect(report.refused.map((each) => each.count)).toStrictEqual([2]);
		expect(report.retry).toStrictEqual(["ATL-1", "ATL-2"]);
	});

	it("keeps every issue to retry, and says why, when Retry failed can't read the project again", async () => {
		vi.spyOn(service, "bulkEditIssues").mockResolvedValue(
			refused({ code: "service.unavailable", message: "down", details: { sent: false } }),
		);
		const client = listed("p1", 2);
		await runBulk(client, "p1", refsOf(2), LOW, "Set priority to Low");
		expect(bulkRunOf("p1")?.report?.retry).toStrictEqual(["ATL-1", "ATL-2"]);
		const read = vi.spyOn(service, "listIssues").mockResolvedValue({
			ok: false,
			error: { code: "service.unavailable", message: "ShipFR can't be reached." },
		});
		retryFailed(client, "p1");
		await vi.waitFor(() => expect(bulkRunOf("p1")?.pending).toBe(false));
		expect(read).toHaveBeenCalled();
		const report = bulkRunOf("p1")?.report ?? never();
		expect(report.failures).toStrictEqual([]);
		expect(report.refused.map(refusalText)).toStrictEqual([
			"2 issues weren't changed: ShipFR couldn't read this project's issues again, so nothing was sent. ShipFR can't be reached.",
		]);
		expect(report.retry).toStrictEqual(["ATL-1", "ATL-2"]);
	});

	it("runs one at a time in a project, and never holds up another project's", async () => {
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const sent = vi.spyOn(service, "bulkEditIssues").mockImplementation(async (input) => {
			if (input.scope.project === "p1") await held;
			return changed(input);
		});
		const one = runBulk(listed("p1", 2), "p1", refsOf(2), LOW, "Set priority to Low");
		await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
		expect(bulkRunOf("p1")?.pending).toBe(true);
		// Another in the same project while the first is on its way is refused; another project's goes.
		await runBulk(listed("p1", 2), "p1", refsOf(2), { priority: "high" }, "Set priority to High");
		await runBulk(listed("p2", 2), "p2", refsOf(2), LOW, "Set priority to Low");
		expect(sent.mock.calls.map(([input]) => input.scope.project)).toStrictEqual(["p1", "p2"]);
		expect(bulkRunOf("p2")?.pending).toBe(false);
		expect(bulkRunOf("p1")?.what).toBe("Set priority to Low");
		// Its notice stays while it is on its way.
		dismissBulk("p1");
		expect(bulkRunOf("p1")?.pending).toBe(true);
		release();
		await one;
		expect(bulkRunOf("p1")?.pending).toBe(false);
	});
});

function never(): never {
	throw new Error("expected a report");
}
