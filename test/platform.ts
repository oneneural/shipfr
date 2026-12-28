// The platform suite (ADR 0036): the tests of the seven areas Windows support rests on, and of the other rows of the
// ADR's table that have a Windows-only test, so that "the same tests on macOS, Linux and Windows" is one list. `SHIPFR_TEST_SUITE=platform pnpm test` runs only these, each in its own
// package's project with that project's settings (vitest.config.ts); `.github/workflows/ci.yml` runs them on
// windows-latest and macos-latest. A file can guard more than one area; it runs once.
//
// Every skip in these files names its reason in its title (`skipped`, test/skips.ts), which
// apps/shipfr/test/platform-suite.test.ts checks on every run; none is left in the seven areas once Windows is claimed
// (SHIP-364).

/** The seven areas and their tests, as paths from the repository's root. */
export const PLATFORM_AREAS: readonly {
	readonly area: string;
	readonly files: readonly string[];
}[] = [
	{
		area: "locking",
		files: [
			"packages/store/test/issue-write.test.ts",
			"packages/store/test/claims-store.test.ts",
			"packages/store/test/service-files.test.ts",
			"packages/store/test/process.test.ts",
			"packages/store/test/locks.test.ts",
			"packages/store/test/dead-locks.test.ts",
			"packages/store/test/lock-machine.test.ts",
			"apps/shipfr/test/service-locks.test.ts",
			"apps/shipfr/test/service-rename.test.ts",
			"apps/shipfr/test/service-start-race.test.ts",
		],
	},
	{
		area: "atomic replace",
		files: [
			"packages/store/test/issue-write.test.ts",
			"packages/store/test/issue-create.test.ts",
			"packages/store/test/document-writes.test.ts",
			"packages/store/test/write-journal.test.ts",
			"packages/store/test/runtime-store.test.ts",
			"packages/store/test/decisions-store.test.ts",
			"packages/store/test/controls-store.test.ts",
			"packages/store/test/starts-store.test.ts",
			"packages/store/test/held-files.test.ts",
			"packages/store/test/held-saves.test.ts",
			"packages/store/test/leftover-links.test.ts",
			"apps/shipfr/test/crash.test.ts",
			"apps/shipfr/test/crash-reviews.test.ts",
			"apps/shipfr/test/crash-controls.test.ts",
			"apps/shipfr/test/crash-starts.test.ts",
			"apps/shipfr/test/crash-submits.test.ts",
			"apps/shipfr/test/held-files.test.ts",
		],
	},
	{
		area: "paths",
		files: [
			"packages/store/test/data-folder.test.ts",
			"apps/shipfr/test/absolute-data-folder.test.ts",
			"packages/store/test/home.test.ts",
			"packages/store/test/registry.test.ts",
			"packages/store/test/documents.test.ts",
			"packages/store/test/content-store.test.ts",
			"packages/store/test/machine-paths.test.ts",
			"packages/store/test/project-links.test.ts",
			"packages/store/test/folder-looks.test.ts",
			"packages/store/test/linked-reads.test.ts",
			"packages/store/test/linked-imports.test.ts",
			"packages/store/test/linked-settings.test.ts",
			"packages/store/test/git-reader.test.ts",
			"apps/shipfr/test/git-at-work.test.ts",
			"packages/core/test/scope-paths.test.ts",
			"packages/core/test/windows-names.test.ts",
			"packages/service/test/paths.test.ts",
			"packages/service/test/off-machine.test.ts",
			"apps/shipfr/test/off-machine.test.ts",
			"apps/shipfr/test/project-add.test.ts",
			"apps/shipfr/test/project-relocate.test.ts",
			"apps/shipfr/test/pulled-links.test.ts",
			"apps/shipfr/test/pulled-imports.test.ts",
			"apps/shipfr/test/pulled-settings.test.ts",
			"apps/shipfr/test/home.test.ts",
			"apps/shipfr/test/windows-paths.test.ts",
			"apps/shipfr/test/restore-names.test.ts",
			"apps/shipfr/test/export-excluded.test.ts",
			"apps/shipfr/test/long-path-watch.test.ts",
			"apps/shipfr/test/doc-rename-case.test.ts",
		],
	},
	{
		area: "watching",
		files: [
			"packages/store/test/watch.test.ts",
			"packages/store/test/watch-check.test.ts",
			"packages/service/test/watch.test.ts",
			"apps/shipfr/test/external-edits.test.ts",
			"apps/shipfr/test/external-doc-edits.test.ts",
		],
	},
	{
		area: "IPC",
		files: [
			"packages/client/test/client.test.ts",
			"packages/client/test/subscribe.test.ts",
			"apps/shipfr/test/local-client.test.ts",
			"apps/shipfr/test/no-proxy.test.ts",
			"packages/service/test/events.test.ts",
			"apps/shipfr/test/events.test.ts",
			"apps/shipfr/test/mcp.test.ts",
			"apps/shipfr/test/ports.test.ts",
		],
	},
	{
		area: "the service",
		files: [
			"packages/service/test/run.test.ts",
			"apps/shipfr/test/service-lifecycle.test.ts",
			"apps/shipfr/test/service-stop.test.ts",
			"apps/shipfr/test/service-teardown.test.ts",
			"apps/shipfr/test/service-set-older.test.ts",
			"apps/shipfr/test/idle-stop-race.test.ts",
			"apps/shipfr/test/service-network.test.ts",
			"apps/shipfr/test/upgraded-away.test.ts",
			"apps/shipfr/test/upgraded-away-none.test.ts",
			"apps/shipfr/test/upgraded-away-versions.test.ts",
			"packages/store/test/installed-shipfr.test.ts",
		],
	},
	{
		area: "the owner check",
		files: [
			"packages/service/test/owner.test.ts",
			"packages/service/test/owner-windows.test.ts",
			"packages/store/test/browser-key.test.ts",
			"apps/shipfr/test/owner-second-user.test.ts",
			"apps/shipfr/test/owner-unchecked.test.ts",
		],
	},
];

/**
 * The tests of ADR 0036's other rows that run on Windows, beside the seven areas: what differs there besides them,
 * each with a Windows-only test that skips elsewhere with its reason (SHIP-364.7).
 */
const PLATFORM_OTHERS: readonly {
	readonly row: string;
	readonly files: readonly string[];
}[] = [
	{ row: "programs ShipFR starts", files: ["packages/store/test/windows-programs.test.ts"] },
	{ row: "opening the browser", files: ["apps/shipfr/test/browser.test.ts"] },
	{
		row: "MCP client entries",
		files: [
			"apps/shipfr/test/mcp-windows.test.ts",
			"apps/shipfr/test/mcp-pulled-entry.test.ts",
			"apps/shipfr/test/mcp-entry-repair.test.ts",
		],
	},
	{ row: "shell completion", files: ["packages/cli/test/completion-powershell.test.ts"] },
	{
		row: "private files",
		files: ["packages/store/test/windows-acl.test.ts", "apps/shipfr/test/data-folder-acl.test.ts"],
	},
	{
		// Each finding planted and its fix run as printed, in PowerShell on Windows (SHIP-364.14).
		row: "doctor",
		files: ["apps/shipfr/test/doctor.test.ts", "packages/store/test/find-shipfr.test.ts"],
	},
];

/** Every file of the platform suite, once each. */
export const PLATFORM_FILES: readonly string[] = [
	...new Set([...PLATFORM_AREAS, ...PLATFORM_OTHERS].flatMap(({ files }) => files)),
];

/** The platform suite's files in the package or app at `root` (`packages/store`), relative to it. */
export function platformFiles(root: string): string[] {
	return PLATFORM_FILES.filter((file) => file.startsWith(`${root}/`)).map((file) =>
		file.slice(root.length + 1),
	);
}
