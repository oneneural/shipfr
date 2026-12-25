import type { CheckedFile } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { checkProjectFiles } from "../src/project-check.ts";
import { MemoryShipfrFiles } from "./archive-memory.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemorySeals,
	uid,
} from "./memory-ports.ts";

// One rule for every kind of record named by its ID (SHIP-381, ADR 0037 C9): the name's ID, in any case, is compared
// with the file's `id` ignoring case. The files are read as `project check` reads them.

const ROOT = "/work/atlas";
const HASH = `sha256:${"7".repeat(64)}`;

interface Kind {
	readonly folder: string;
	/** What the number follows in the kind's IDs: `ATL-1-r` for a review. */
	readonly stem: string;
	/** The kind's own required keys. */
	readonly keys: Readonly<Record<string, unknown>>;
	readonly put: (content: MemoryContent, name: string, text: string) => void;
}

const MADE = { via: "web", created_at: "2026-12-01T09:00:00Z" };

const KINDS: Readonly<Record<string, Kind>> = {
	comment: {
		folder: "comments",
		stem: "ATL-1-c",
		keys: MADE,
		put: (c, name, text) => c.comment(ROOT, name, text),
	},
	review: {
		folder: "reviews",
		stem: "ATL-1-r",
		keys: { ...MADE, decision: "approved", plan_revision: HASH },
		put: (c, name, text) => c.review(ROOT, name, text),
	},
	evidence: {
		folder: "evidence",
		stem: "ATL-1-ev",
		keys: {
			...MADE,
			criteria: [{ id: "AC-1", text_sha256: HASH }],
			plan_revision: null,
			outcome: "passed",
			provenance: "observed",
			source: "pnpm test",
		},
		put: (c, name, text) => c.evidenceFile(ROOT, name, text),
	},
	"Git link": {
		folder: "git-links",
		stem: "ATL-1-g",
		keys: { ...MADE, kind: "branch", branch: "feat/trip", source: "told" },
		put: (c, name, text) => c.gitLink(ROOT, name, text),
	},
	request: {
		folder: "requests",
		stem: "ATL-1-q",
		keys: { ...MADE, kind: "question", title: "Train or car?", answer_by: "person" },
		put: (c, name, text) => c.requestFile(ROOT, name, text),
	},
	control: {
		folder: "controls",
		stem: "ATL-1-e1-c",
		keys: { ...MADE, execution_uid: uid(900), kind: "cancel" },
		put: (c, name, text) => c.controlFile(ROOT, name, text),
	},
	execution: {
		folder: "executions",
		stem: "ATL-1-e",
		keys: { via: "web", agent: "builder", generation: 1, started_at: "2026-12-01T08:00:00Z" },
		put: (c, name, text) => c.execution(ROOT, name, text),
	},
};

/** A record file: the keys every kind shares, `id` on line 4, then the kind's own. */
function recordText(n: number, id: string, keys: Readonly<Record<string, unknown>>): string {
	const data = {
		schema_version: 1,
		uid: uid(700 + n),
		id,
		project_uid: ATLAS_UID,
		issue_uid: uid(1),
		actor: "dana",
		...keys,
	};
	const lines = Object.entries(data).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
	return `---\n${lines.join("\n")}\n---\n\nText.\n`;
}

/** The checked files of the kind's folder, by name, for files given as `[name, id]`. */
async function checked(
	kind: Kind,
	files: readonly (readonly [string, string])[],
): Promise<Map<string, CheckedFile>> {
	const content = new MemoryContent().folder(ROOT);
	const listing = new MemoryShipfrFiles();
	const descriptor = descriptorText(ATLAS_UID, "ATL", "Atlas");
	content.descriptor(ROOT, descriptor).issue(ROOT, "ATL-1-one.md", issueText(1));
	listing.set(".shipfr/project.md", descriptor);
	for (const [i, [name, id]] of files.entries()) {
		kind.put(content, name, recordText(i, id, kind.keys));
	}
	const check = await checkProjectFiles(
		{ content, files: listing, seals: new MemorySeals() },
		ROOT,
	);
	if (!check.ok) throw new Error(check.error.message);
	const prefix = `.shipfr/${kind.folder}/`;
	return new Map(
		check.value.files
			.filter((file) => file.path.startsWith(prefix))
			.map((file) => [file.path.slice(prefix.length), file]),
	);
}

describe("a record file's name", () => {
	it.each(Object.entries(KINDS))("is compared with its id in any case: %s", async (_, kind) => {
		const { stem } = kind;
		const lower = stem.toLowerCase();
		const upper = stem.toUpperCase();
		const files = await checked(kind, [
			[`${stem}2.md`, `${stem}2`],
			[`${lower}3.md`, `${stem}3`],
			[`${upper}4.md`, `${stem}4`],
			[`${stem}5.md`, `${stem}15`],
			[`${lower}6.md`, `${stem}16`],
			[`${upper}7.md`, `${stem}17`],
			// No ID of the kind: no name to compare.
			[`${lower}8 copy.md`, `${stem}18`],
		]);
		const named = [...files].map(([name, file]) => [
			name,
			file.state,
			file.diagnostics.filter((d) => d.severity !== "note"),
		]);
		const mismatch = (name: string, id: string) => [
			name,
			"valid",
			[
				{
					code: "identity.file_name_mismatch",
					severity: "warning",
					message: `The file is named ${name}, but its \`id\` is ${id}.`,
					key: "id",
					line: 4,
				},
			],
		];
		expect(new Set(named)).toStrictEqual(
			new Set([
				[`${stem}2.md`, "valid", []],
				[`${lower}3.md`, "valid", []],
				[`${upper}4.md`, "valid", []],
				mismatch(`${stem}5.md`, `${stem}15`),
				mismatch(`${lower}6.md`, `${stem}16`),
				mismatch(`${upper}7.md`, `${stem}17`),
				[`${lower}8 copy.md`, "valid", []],
			]),
		);
	});
});
