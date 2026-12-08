import type { BackupLink, BackupRestored } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { backupRestored } from "../src/human/restore.ts";
import { createStyle } from "../src/style.ts";

// SHIP-345.5, review r1 (3): `backup restore`'s text output prints a report of any size. Each list shows its first 20
// items and how many more; `--json` gives every one.

const ISSUE = ".shipfr/issues/ATL-1-first.md";

/** A dry run's report whose backup lists `n` links that are missing here and `n` already unresolved on the source. */
function report(n: number): BackupRestored {
	const missing = Array.from({ length: n }, (_, i) => ({
		kind: "document" as const,
		from: ISSUE,
		to: `docs/gone-${i}.md`,
		why: "not_in_backup" as const,
	}));
	const already: BackupLink[] = Array.from({ length: n }, (_, i) => ({
		kind: "wiki_link",
		from: "docs/guide.md",
		to: `nowhere-${i}`,
		at_source: "unresolved",
	}));
	return {
		mode: "dry_run",
		backup: {
			path: "/backups/ATL.zip",
			created_at: "2026-12-08T10:00:00Z",
			shipfr_version: "0.12.0",
			root: "atlas",
			review_key: { included: false, key_id: null },
		},
		project: { uid: "u", key: "ATL", name: "Atlas", path: "/home/dana/ShipFR/atlas" },
		target: "/home/dana/ShipFR/atlas",
		files: { state: "would_write", count: 3, missing: [], changed: [] },
		identity: null,
		registration: "would_register",
		relocated: null,
		runtime: {
			import: "would_import",
			claims: 0,
			executions: 0,
			dropped: [],
			epoch: null,
			live_claims: 0,
			carried_live: 0,
			executions_by_state: [],
			left_out: [],
		},
		review_key: { included: false, key_id: null, trust: "not_included", reviews: 0 },
		seals: { verified_at_source: 0, verified_here: 0, lost: [] },
		profiles: { added: [], kept: [] },
		index: null,
		bindings: [],
		links: {
			checked: 2 * n,
			by_kind: [],
			missing,
			already_unresolved: already,
		},
		attachments: { images: 0, documents: 0, missing: [], changed: [], not_carried: [] },
		handoffs: null,
		ok: n === 0,
	};
}

const ctx = { style: createStyle(false), home: "/home/dana" };

describe("backup restore's text output", () => {
	it("prints 150,000 links as the first 20 of each list and how many more", () => {
		const text = backupRestored(report(150_000), ctx);
		expect(text).toContain("Links that resolved on the source and won't here (150000):");
		expect(text).toContain(`  document  ${ISSUE} -> docs/gone-19.md  (not in the backup)`);
		expect(text).not.toContain("docs/gone-20.md");
		expect(text).toContain("Already unresolved on the source, not losses (150000):");
		expect(text).toContain("  wiki_link  docs/guide.md -> nowhere-19  (unresolved)");
		expect(text).not.toContain("nowhere-20");
		expect(text.match(/and 149980 more: --json lists every one/g)).toHaveLength(2);
		expect(text.split("\n").length).toBeLessThan(80);
	});

	it("prints a short list whole", () => {
		const text = backupRestored(report(3), ctx);
		expect(text).toContain("docs/gone-2.md");
		expect(text).not.toContain("more: --json");
	});

	it("shows an empty target, as `![shot]()` writes it, as two quotes", () => {
		const empty = report(0);
		const text = backupRestored(
			{
				...empty,
				links: {
					...empty.links,
					already_unresolved: [{ kind: "image", from: ISSUE, to: "", at_source: "unresolved" }],
				},
				attachments: {
					...empty.attachments,
					not_carried: [{ from: ISSUE, to: "", why: "missing" }],
				},
			},
			ctx,
		);
		expect(text).toContain(`  image  ${ISSUE} -> ""  (unresolved)`);
		expect(text).toContain(`  ${ISSUE} -> ""  (missing)`);
	});
});
