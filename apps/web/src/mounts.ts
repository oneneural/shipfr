import type { MountDocsInput } from "@shipfr/contracts";

/**
 * Mounting docs from a page (ADR 0034): what the mount form checks as you type, for speed only (core is the
 * authority, `mount-docs.ts`), and the input it sends. Plain data, so the rules are tested without a page.
 */

/** What is wrong with a path typed to mount, or null: relative to the project root, `/` between folders. */
export function mountPathProblem(path: string): string | null {
	const typed = path.trim();
	if (typed === "") return "Give a folder in the project, or . for all of it.";
	if (typed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(typed) || typed.startsWith("~")) {
		return "Give the folder relative to the project's folder, such as docs.";
	}
	if (typed.includes("\\")) return "Use / between folders.";
	if (typed.split("/").some((part) => part === "..")) {
		return "A mount stays inside the project's folder.";
	}
	return null;
}

/** A revision as the page shows it: its first 12 hex digits, without `sha256:`. */
export function shortRevision(revision: string): string {
	return revision.replace(/^sha256:/, "").slice(0, 12);
}

/** The `mountDocs` input for the form: the key only when typed, at the descriptor's revision the page read. */
export function mountInput(
	projectUid: string,
	values: {
		readonly path: string;
		readonly key: string;
		readonly revision: string;
		readonly idempotency: string;
	},
): MountDocsInput {
	const key = values.key.trim();
	return {
		scope: { cwd: "/", project: projectUid },
		path: values.path.trim(),
		...(key === "" ? {} : { key }),
		expected_revision: values.revision,
		idempotency_key: values.idempotency,
	};
}
