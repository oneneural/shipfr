import type { Change } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createReconciler, createShipfr, READS_PER_TURN } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-148.2: a reconcile gives the event loop a turn (its `pause` port) before every `READS_PER_TURN` issue files or
// documents it reads, so the looks just after a start never hold requests back for long. What lands during a pause is
// handled as with any slow read: an outside edit is reported (by this look or by the next, which its file event asks
// for), and a write through ShipFR is never reported back as external.

const ROOT = "/dev/atlas";
const ENTRY = { uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" };
const ISSUES = 250;
const DOCUMENTS = 150;
const encoder = new TextEncoder();
const rev = (text: string): string => revisionOf(encoder.encode(text));

const issueName = (n: number): string => `ATL-${n}-issue.md`;
const docPath = (n: number): string => `docs/d-${String(n).padStart(3, "0")}.md`;

function setup() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", [
			"documentation:",
			"  - key: docs",
			"    path: docs",
		]),
	);
	for (let n = 1; n <= ISSUES; n++) content.issue(ROOT, issueName(n), issueText(n));
	for (let n = 1; n <= DOCUMENTS; n++) content.document(ROOT, docPath(n), `# Doc ${n}\n`);
	const ports = memoryPorts(content, new MemoryRegistry().with(ENTRY));
	/** What to do at each pause, by its number from 1 since the last `count = 0`. */
	const at = new Map<number, () => Promise<void>>();
	const pauses = { count: 0 };
	const reconciler = createReconciler({
		...ports,
		pause: async () => {
			pauses.count += 1;
			await at.get(pauses.count)?.();
		},
	});
	const api = createShipfr({ ...ports, events: reconciler.sink });
	const external = (): Change[] => ports.events.changes.filter((c) => c.origin === "external");
	/** The issue files in the order the reconciler reads them, and the documents it read so far. */
	const listed = async (): Promise<readonly string[]> => {
		const listing = await content.listIssueFiles(ROOT);
		if (listing.kind !== "read") throw new Error("unlisted");
		return listing.names;
	};
	const readDocuments = (): string[] =>
		content.documentCalls
			.filter((call) => call.startsWith("readDocument "))
			.map((call) => call.slice("readDocument ".length));
	return { content, reconciler, api, external, at, pauses, listed, readDocuments };
}

const edited = (n: number): string => issueText(n, { title: `"Edited outside ShipFR ${n}"` });

describe("a reconcile's pauses (SHIP-148.2)", () => {
	it("pauses before every 100 issue files and documents it reads, and not for those it doesn't read", async () => {
		expect(READS_PER_TURN).toBe(100);
		const { reconciler, pauses } = setup();
		// The baseline reads 250 issue files (3 pauses) and 150 documents (2).
		expect(await reconciler.reconcile(ENTRY, "all")).toMatchObject({ published: 0 });
		expect(pauses.count).toBe(5);
		// A later look reads every issue file again, and no document whose stamp is the same.
		pauses.count = 0;
		expect(await reconciler.reconcile(ENTRY, "all")).toMatchObject({ published: 0 });
		expect(pauses.count).toBe(3);
		// A look at one name reads one file.
		pauses.count = 0;
		await reconciler.reconcile(ENTRY, [issueName(7)]);
		expect(pauses.count).toBe(1);
	});

	it("reports an issue file edited outside during the baseline after it was read, and takes one read after as seen", async () => {
		const { content, reconciler, external, at, listed } = setup();
		const names = await listed();
		const early = names[0] as string;
		const late = names[220] as string;
		const n = (name: string): number => Number(name.split("-")[1]);
		// Between the first 100 files and the next: `early` was read, `late` wasn't yet.
		at.set(2, async () => {
			content.issue(ROOT, early, edited(n(early)));
			content.issue(ROOT, late, edited(n(late)));
		});
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
		// The file events name both files; only the one read before its edit differs from what was seen.
		at.clear();
		expect(await reconciler.reconcile(ENTRY, [early, late])).toMatchObject({ published: 1 });
		expect(external()).toMatchObject([
			{
				kind: "issue.edited",
				issue: { file: early, id: `ATL-${n(early)}` },
				revision: rev(edited(n(early))),
			},
		]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(1);
	});

	it("reports an issue file edited outside during a later look's pause, by that look or by the next, once", async () => {
		const { content, reconciler, external, at, pauses, listed } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const names = await listed();
		const early = names[0] as string;
		const late = names[220] as string;
		const n = (name: string): number => Number(name.split("-")[1]);
		pauses.count = 0;
		at.set(2, async () => {
			content.issue(ROOT, early, edited(n(early)));
			content.issue(ROOT, late, edited(n(late)));
		});
		await reconciler.reconcile(ENTRY, "all");
		// This look read `late` after its edit, `early` before.
		expect(external().map((c) => c.issue?.file)).toStrictEqual([late]);
		at.clear();
		await reconciler.reconcile(ENTRY, [early, late]);
		expect(external().map((c) => c.issue?.file)).toStrictEqual([late, early]);
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toHaveLength(2);
	});

	it("never reports a write through ShipFR that lands during a pause as external", async () => {
		const { api, reconciler, external, at, pauses, listed } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const names = await listed();
		const ids = [names[0], names[220]].map((name) => `ATL-${String(name).split("-")[1]}`);
		pauses.count = 0;
		at.set(2, async () => {
			for (const ref of ids) {
				const moved = await api.editIssue({ scope: { cwd: ROOT }, ref, status: "done" });
				expect(moved.ok).toBe(true);
			}
		});
		await reconciler.reconcile(ENTRY, "all");
		at.clear();
		await reconciler.reconcile(ENTRY, "all");
		expect(external()).toStrictEqual([]);
	});

	it("reports a document edited outside during the documents' pause, by that look or the next, once", async () => {
		const { content, reconciler, external, at, pauses, readDocuments } = setup();
		await reconciler.reconcile(ENTRY, "all");
		// A new stamp for every document, so the next look reads them all again.
		for (let n = 1; n <= DOCUMENTS; n++)
			content.document(ROOT, docPath(n), `# Doc ${n}\n\nTouched.\n`);
		content.documentCalls.length = 0;
		let read: string[] = [];
		let unread = "";
		pauses.count = 0;
		// Pauses 1 to 3 are the issue files'; 4 is before the first document, 5 after 100 of them.
		at.set(5, async () => {
			read = readDocuments();
			unread = Array.from({ length: DOCUMENTS }, (_, i) => docPath(i + 1)).find(
				(path) => !read.includes(path),
			) as string;
			content.document(ROOT, read[0] as string, "# Edited early\n");
			content.document(ROOT, unread, "# Edited late\n");
		});
		await reconciler.reconcile(ENTRY, "all");
		expect(read).toHaveLength(100);
		const paths = (): unknown[] =>
			external().map((c) => (c.kind === "document.changed" ? [c.document.path, c.revision] : c));
		const touched = (path: string): [string, string] => [
			path,
			rev(`# Doc ${Number(path.slice(7, 10))}\n\nTouched.\n`),
		];
		// Every touched document is an edit; `unread` was read with its later bytes, `read[0]` with its earlier.
		expect(paths()).toContainEqual([unread, rev("# Edited late\n")]);
		expect(paths()).toContainEqual(touched(read[0] as string));
		expect(paths()).toHaveLength(DOCUMENTS);
		at.clear();
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(paths().slice(DOCUMENTS)).toStrictEqual([[read[0], rev("# Edited early\n")]]);
		await reconciler.reconcile(ENTRY, "all");
		expect(paths()).toHaveLength(DOCUMENTS + 1);
	});
});
