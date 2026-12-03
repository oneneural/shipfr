import type { DocList, IssueList, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-273.2 (SHIP-26's rest): issue and doc lists come in pages, in the order of the whole list, for every client.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };

function atlas(issues: number, documents = 0) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", [
			"documentation:",
			"  - key: docs",
			"    path: docs",
			"  - key: notes",
			"    path: notes",
		]),
	);
	for (let n = 1; n <= issues; n += 1) {
		content.issue(ROOT, `ATL-${n}-i.md`, issueText(n, { status: n % 3 === 0 ? "done" : "todo" }));
	}
	for (let n = 1; n <= documents; n += 1) {
		content.document(ROOT, `docs/d${String(n).padStart(2, "0")}.md`, `# Doc ${n}\n`);
	}
	content.document(ROOT, "notes/one.md", "# One\n");
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	return createShipfr(ports);
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("paging issue lists", () => {
	it("pages in readable-number order to the end, keeping total, and gives everything without a limit", async () => {
		const api = atlas(12);
		const whole = value(await api.listIssues({ scope }));
		expect(whole.next_cursor).toBeNull();
		expect(whole.issues).toHaveLength(12);
		const seen: (string | null)[] = [];
		let cursor: string | undefined;
		let pages = 0;
		do {
			const page: IssueList = value(
				await api.listIssues({ scope, limit: 5, ...(cursor === undefined ? {} : { cursor }) }),
			);
			expect(page.total).toBe(12);
			seen.push(...page.issues.map((i) => i.id));
			cursor = page.next_cursor ?? undefined;
			pages += 1;
		} while (cursor !== undefined);
		expect(pages).toBe(3);
		expect(seen).toStrictEqual(whole.issues.map((i) => i.id));
		expect(seen.slice(0, 3)).toStrictEqual(["ATL-1", "ATL-2", "ATL-3"]);
	});

	it("gives the rest of the list from a cursor when no limit is given", async () => {
		const api = atlas(7);
		const first = value(await api.listIssues({ scope, limit: 3 }));
		expect(first.next_cursor).not.toBeNull();
		const rest = value(await api.listIssues({ scope, cursor: first.next_cursor ?? "" }));
		expect(rest.issues.map((i) => i.id)).toStrictEqual(["ATL-4", "ATL-5", "ATL-6", "ATL-7"]);
		expect(rest.next_cursor).toBeNull();
	});

	it("pages a filtered list, and takes a cursor for the same filter however its statuses are spelled", async () => {
		const api = atlas(12);
		const first = value(await api.listIssues({ scope, status: ["done"], limit: 2 }));
		expect(first.issues.map((i) => i.id)).toStrictEqual(["ATL-3", "ATL-6"]);
		const second = value(
			await api.listIssues({ scope, status: ["Done"], limit: 2, cursor: first.next_cursor ?? "" }),
		);
		expect(second.issues.map((i) => i.id)).toStrictEqual(["ATL-9", "ATL-12"]);
		expect(second.next_cursor).toBeNull();
	});

	it("refuses a cursor from another filter, from doc list, broken or past the end, as invalid_input on cursor", async () => {
		const api = atlas(6, 3);
		const first = value(await api.listIssues({ scope, limit: 2 }));
		const cursor = first.next_cursor ?? "";
		const docs = value(await api.listDocs({ scope, limit: 1 }));
		for (const asked of [
			{ cursor, status: ["todo"] },
			{ cursor, blocked: false },
			{ cursor: docs.next_cursor ?? "" },
			{ cursor: "not a cursor" },
			{ cursor: "" },
		]) {
			const refused = error(await api.listIssues({ scope, ...asked }));
			expect(refused.code).toBe("invalid_input");
			expect(refused.details).toStrictEqual({ field: "cursor" });
		}
		const short = atlas(1);
		const refused = error(await short.listIssues({ scope, cursor }));
		expect(refused.code).toBe("invalid_input");
	});

	it.each([0, 201, 1.5, -1])("refuses limit %s", async (limit) => {
		const refused = error(await atlas(2).listIssues({ scope, limit }));
		expect(refused).toMatchObject({
			code: "invalid_input",
			message: "The limit must be a whole number from 1 to 200.",
			details: { field: "limit", value: limit },
		});
	});
});

describe("paging doc lists", () => {
	it("pages by path to the end, keeping mounts, skipped and total", async () => {
		const api = atlas(0, 7);
		const whole = value(await api.listDocs({ scope }));
		expect(whole.total).toBe(8);
		expect(whole.next_cursor).toBeNull();
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const page: DocList = value(
				await api.listDocs({ scope, limit: 3, ...(cursor === undefined ? {} : { cursor }) }),
			);
			expect(page.total).toBe(8);
			expect(page.mounts).toStrictEqual(whole.mounts);
			seen.push(...page.documents.map((d) => d.path));
			cursor = page.next_cursor ?? undefined;
		} while (cursor !== undefined);
		expect(seen).toStrictEqual(whole.documents.map((d) => d.path));
	});

	it("counts the mount's documents in total, and binds the cursor to the mount", async () => {
		const api = atlas(0, 4);
		const first = value(await api.listDocs({ scope, mount: "docs", limit: 2 }));
		expect(first.total).toBe(4);
		expect(first.documents.map((d) => d.path)).toStrictEqual(["docs/d01.md", "docs/d02.md"]);
		const refused = error(
			await api.listDocs({ scope, mount: "notes", cursor: first.next_cursor ?? "" }),
		);
		expect(refused.details).toStrictEqual({ field: "cursor" });
	});
});
