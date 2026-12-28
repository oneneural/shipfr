import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { machine } from "./harness.ts";
import { gitIn, shareWith } from "./pulled-controls.ts";

// A project whose workflow reads reviews, and the clone that takes one away, for the tests of decisions that come to
// miss their file with a pull (SHIP-710).

type M = ReturnType<typeof machine>;

const WORKFLOW = `---
schema_version: 1
name: Delivery
states:
  - {slug: todo, label: To Do, category: unstarted, next: any}
  - {slug: in_progress, label: In Progress, category: started, next: any, requires: [plan_approval]}
  - {slug: done, label: Done, category: done, next: any, requires: [evidence]}
---
`;

/** Registers `atlas` with that workflow, and makes ATL-41 a To Do with a plan and one acceptance criterion. */
export async function reviewed(m: M, atlas: string): Promise<void> {
	const ok = async (stdin: string | undefined, ...args: string[]): Promise<string> => {
		const run = await m.run([...args, "--json"], atlas, undefined, stdin);
		expect(run.code, `shipfr ${args.join(" ")}\n${run.stdout}\n${run.stderr}`).toBe(0);
		return run.stdout;
	};
	const issue = join(atlas, ".shipfr", "issues", "ATL-41-plan-the-trip-page.md");
	writeFileSync(issue, readFileSync(issue, "utf8").replace(/^status: done$/m, "status: todo"));
	await ok(undefined, "project", "add");
	mkdirSync(join(atlas, ".shipfr", "workflows"), { recursive: true });
	writeFileSync(join(atlas, ".shipfr", "workflows", "delivery.md"), WORKFLOW);
	await ok(undefined, "workflow", "use", "delivery.md", "--map", "review=todo");
	const shown = await ok(undefined, "issue", "show", "ATL-41");
	const { revision } = (JSON.parse(shown) as { data: { issue: { revision: string } } }).data.issue;
	await ok(
		"## Plan\n\nDrop the old table.\n\n## Acceptance criteria\n\n- [ ] AC-1 The trip page opens\n",
		"issue",
		"edit",
		"ATL-41",
		"--body-file",
		"-",
		"--expected-revision",
		revision,
	);
}

/** `shareWith`, whose clone can also remove a file, with Git in `atlas` itself. */
export function shareReviews(m: M, atlas: string) {
	const theirs = shareWith(m, atlas);
	const git = (...args: string[]): void => gitIn(m, atlas, ...args);
	return {
		...theirs,
		remove: (file: string): void => rmSync(join(theirs.folder, ".shipfr", file)),
		git,
		/** Commits everything in `atlas`. */
		commit: (): void => {
			git("add", "-A");
			git("commit", "-q", "-m", "mine");
		},
	};
}
