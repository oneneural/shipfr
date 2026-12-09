// The read commands every "reads never write" sweep runs (SHIP-45, ADR 0032's upgrade note): each issue, project,
// document, claim and index read, with arguments that succeed and that fail.

export const READS: readonly (readonly string[])[] = [
	["project", "list"],
	["project", "show"],
	["project", "show", "--project", "ATL"],
	["project", "show", "--project", "INV"],
	["project", "show", "--project", "NOPE"],
	["project", "show", "dev/invalid"],
	["project", "show", "dev/newer"],
	["project", "show", "dev/plain"],
	["workspace"],
	["issue", "list"],
	["issue", "list", "--status", "in_progress,review"],
	["issue", "list", "--status", "nope"],
	["issue", "list", "--project", "MSY"],
	// SHIP-273.3: ready work reads the issues and the live claims, and never creates runtime.sqlite.
	["issue", "ready"],
	// ADR 0031: the live claims across projects read runtime.sqlite only, never creating it.
	["claim", "list"],
	["claim", "list", "--all"],
	["claim", "list", "--all", "--json"],
	["issue", "ready", "--project", "MSY"],
	["issue", "ready", "--limit", "1", "--json"],
	// SHIP-273.4: next without --claim only looks.
	["issue", "next"],
	["next", "--json"],
	["next", "--project", "MSY"],
	["issue", "show", "ATL-42"],
	["issue", "show", "019b3fa1-2ce8-7000-8000-000000000031"],
	["issue", "show", "MSY-2", "--project", "MSY"],
	["issue", "show", "MSY-4", "--project", "MSY"],
	["issue", "show", "MSY-9", "--project", "MSY"],
	["issue", "show", "MSY-11", "--project", "MSY"],
	["issue", "show", "MSY-50", "--project", "MSY"],
	["issue", "show", "ATL-404"],
	["issue", "show", "nope"],
	["context", "ATL-42"],
	["issue", "context", "ATL-42", "--budget", "2048"],
	["context", "MSY-2", "--project", "MSY", "--format", "json"],
	["context", "ATL-404"],
	// SHIP-13.2: documents are read where they are, refused or not.
	["doc", "list"],
	["doc", "list", "--mount", "docs"],
	["doc", "list", "--mount", "nope"],
	["doc", "show", "docs/guide.md"],
	["doc", "show", "docs/Guide.md"],
	["doc", "show", "../secret.md"],
	["doc", "show", "docs/big.md"],
	["doc", "show", "docs/leak.md"],
	["doc", "show", "docs/nope.md"],
	// SHIP-13.4: links are resolved, and reverse links read from the index and the issue files, without a write.
	["issue", "show", "ATL-43"],
	["issue", "show", "ATL-43", "--json"],
	["doc", "show", "docs/guide.md", "--json"],
	// SHIP-13.3: the index is only inspected, missing, built or not ShipFR's.
	["index", "status"],
	["index", "status", "--project", "ATL"],
	["index", "status", "--project", "NOPE"],
	// SHIP-357.5, ADR 0034: doctor reads everything and writes nothing, whatever it finds.
	["doctor"],
	["doctor", "--all", "--links"],
	["doctor", "--project", "MSY"],
];

/** The reads that may write index.sqlite, and nothing else (SHIP-300.3). */
export const INDEXED = READS.filter(
	([command, sub]) =>
		command === "context" || (command === "issue" && (sub === "show" || sub === "context")),
);
