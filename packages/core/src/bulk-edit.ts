import {
	BULK_FIELDS,
	type BulkChange,
	type BulkCounts,
	type BulkEditIssuesInput,
	type BulkItem,
	type EditIssueInput,
	type IssueBulkEdit,
	type IssueEdit,
	type IssueSummary,
	type Outcome,
	type ProjectDetail,
	type ProjectRef,
	type Scope,
	type ShipfrError,
} from "@shipfr/contracts";
import { parseExpectedRevision } from "./edit-issue.ts";
import { itemKeyOf, parseIdempotencyKey } from "./idempotency.ts";
import { keyOfId } from "./issue-ids.ts";
import { summarizeIssue } from "./issue-view.ts";
import { findIssue, loadProjectIssues, parseIssueRef, refOf } from "./issues.ts";
import { limitExceeded } from "./limits.ts";
import { caught, failure, success } from "./outcome.ts";
import type { ContentReader } from "./ports.ts";
import { checkProjectWritable } from "./writable.ts";

// ADR 0031's bulk edits (SHIP-151): one change to many issues, each item its own `issue edit` in its own project, under
// that project's lock, journaled and revision-checked. There is no rollback: each item reports what happened to it.

/** What a bulk edit needs from ShipFR: the registered projects, a scope's project, and one issue edit. */
export interface BulkPorts {
	readonly content: ContentReader;
	/** Every registered project, its descriptor read. */
	projects(): Promise<readonly ProjectDetail[]>;
	/** The project a scope names, as every command resolves it. */
	resolve(scope: Scope): Promise<Outcome<ProjectDetail>>;
	/** One `issue edit` in a project: the same write, gates and claim fence as the command. */
	edit(project: ProjectDetail, input: Omit<EditIssueInput, "scope">): Promise<Outcome<IssueEdit>>;
	/** The most issues one bulk edit takes: `limits.bulk_items` (ADR 0033). */
	readonly maxItems: number;
	/** A value with each secret in it masked (ADR 0033), for what is said of a refused item. */
	redact<T>(value: T): T;
}

type Input = Omit<BulkEditIssuesInput, "scope">;

/** The input's checks, before any project is read: a refused bulk writes nothing. */
function checkInput(input: Input, maxItems: number): Outcome<{ readonly key: string | null }> {
	const { items, change } = input;
	if (!Array.isArray(items)) {
		return failure("invalid_input", "items must be a list of issues, each with its ref.", {
			details: { field: "items" },
		});
	}
	if (items.length > maxItems) {
		return limitExceeded("bulk_items", maxItems, items.length, "The bulk edit");
	}
	if (items.length === 0) {
		return failure("invalid_input", "A bulk edit needs at least one issue.", {
			details: { field: "items" },
		});
	}
	if (input.dry_run !== undefined && typeof input.dry_run !== "boolean") {
		return failure("invalid_input", "dry_run must be true or false.", {
			details: { field: "dry_run" },
		});
	}
	for (const [at, item] of items.entries()) {
		const ref = (item as { ref?: unknown } | null)?.ref;
		if (item === null || typeof item !== "object" || typeof ref !== "string" || ref.trim() === "") {
			return failure(
				"invalid_input",
				`Item ${at + 1} needs a ref: the issue's readable ID or UID.`,
				{
					details: { field: "items", index: at },
				},
			);
		}
		for (const field of ["project", "expected_revision"] as const) {
			const value = item[field];
			if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
				return failure(
					"invalid_input",
					`Item ${at + 1} (${ref}): ${field} must be a non-empty text.`,
					{
						details: { field: `items.${field}`, index: at },
					},
				);
			}
		}
		// A revision that can't be one refuses the whole bulk, as a missing one does, before any item is written.
		const revision = parseExpectedRevision(item.expected_revision);
		if (!revision.ok) {
			return failure(
				"invalid_input",
				`Item ${at + 1} (${ref}): ${revision.error.message} Nothing was written.`,
				{
					details: { field: "items.expected_revision", index: at, ref, reason: "bad_revision" },
				},
			);
		}
		// Revisions come from the scope (ADR 0031): an apply names the revision each item was shown at.
		if (input.dry_run !== true && item.expected_revision === undefined) {
			return failure(
				"invalid_input",
				`Item ${at + 1} (${ref}) has no expected_revision: a bulk edit applies each issue only at the revision its scope showed. Nothing was written.`,
				{
					hint: "Send the bulk with dry_run first: it answers each issue's revision and project to send back.",
					details: {
						field: "items.expected_revision",
						index: at,
						ref,
						reason: "revision_required",
					},
				},
			);
		}
	}
	if (change === null || typeof change !== "object" || Array.isArray(change)) {
		return failure("invalid_input", "change must be an object of the fields to change.", {
			details: { field: "change" },
		});
	}
	const keys = Object.keys(change);
	const unknown = keys.filter((key) => !(BULK_FIELDS as readonly string[]).includes(key));
	if (unknown.length > 0) {
		return failure(
			"invalid_input",
			`A bulk edit can't change ${unknown.join(", ")}: it changes ${BULK_FIELDS.join(", ")}.`,
			{ details: { field: "change", unknown } },
		);
	}
	if (keys.length === 0) {
		return failure(
			"invalid_input",
			`A bulk edit needs a change: one or more of ${BULK_FIELDS.join(", ")}.`,
			{
				details: { field: "change" },
			},
		);
	}
	if (input.reopen !== undefined && change.status === undefined) {
		return failure("invalid_input", "reopen is only for a bulk edit that changes status.", {
			details: { field: "reopen" },
		});
	}
	const key = parseIdempotencyKey(input.idempotency_key);
	if (!key.ok) return key;
	return success({ key: key.value });
}

/** Where an item goes before its project is resolved: a scope, and a name to group the same scopes by. */
function scopeOfItem(
	item: { readonly ref: string; readonly project?: string },
	scope: Scope,
	projects: readonly ProjectDetail[],
): Scope {
	if (item.project !== undefined) return { cwd: scope.cwd, project: item.project };
	// A readable ID whose key names one registered project is in that project (ADR 0031).
	const parsed = parseIssueRef(item.ref);
	if (parsed.ok && parsed.value.kind === "id") {
		const key = keyOfId(parsed.value.id).toUpperCase();
		const named = projects.filter((project) => project.key?.toUpperCase() === key);
		if (named.length === 1 && named[0] !== undefined)
			return { cwd: scope.cwd, project: named[0].uid };
		// No readable project has the key: resolving it by the key says so, naming any unavailable project (whose key
		// can't be read) to name by UID instead.
		if (named.length === 0) return { cwd: scope.cwd, project: key };
	}
	return scope;
}

function zero(): { -readonly [K in keyof BulkCounts]: BulkCounts[K] } {
	return { changed: 0, unchanged: 0, failed: 0, not_reached: 0 };
}

function errorOf(error: ShipfrError): NonNullable<BulkItem["error"]> {
	return {
		code: error.code,
		message: error.message,
		...(error.details === undefined ? {} : { details: error.details }),
	};
}

/**
 * Applies one change to every item (ADR 0031): checks the whole input first and writes nothing when it is refused;
 * then resolves each item's project, and applies the projects one after another in the order first named, each
 * project's items in the given order. An item fails alone, but once one fails `store.locked` or
 * `store.git_busy`, its project's later items fail with that error at once: each would wait the whole time again
 * (SHIP-342). An unexpected error stops
 * the bulk, and the items after it are `not_reached`.
 */
export async function bulkEditIssues(
	ports: BulkPorts,
	scope: Scope,
	input: Input,
): Promise<Outcome<IssueBulkEdit>> {
	const checked = checkInput(input, ports.maxItems);
	if (!checked.ok) return checked;
	const { key } = checked.value;
	const dryRun = input.dry_run === true;
	const change: BulkChange = input.change;
	const projects = await ports.projects();

	// Each item's project, resolved once per distinct scope, grouped by project UID in the order first named.
	const resolved = new Map<string, Outcome<ProjectDetail>>();
	const groups = new Map<string, { project: ProjectDetail; at: number[] }>();
	const results: (BulkItem | null)[] = input.items.map(() => null);
	for (const [at, item] of input.items.entries()) {
		const itemScope = scopeOfItem(item, scope, projects);
		const name = JSON.stringify([itemScope.cwd, itemScope.project ?? null]);
		let project = resolved.get(name);
		if (project === undefined) {
			project = await ports.resolve(itemScope);
			resolved.set(name, project);
		}
		if (!project.ok) {
			results[at] = {
				ref: item.ref,
				project: null,
				issue: null,
				result: "failed",
				revision: null,
				error: ports.redact(errorOf(project.error)),
				warnings: [],
			};
			continue;
		}
		const group = groups.get(project.value.uid) ?? { project: project.value, at: [] };
		group.at.push(at);
		groups.set(project.value.uid, group);
	}

	let stopped = false;
	for (const { project, at } of groups.values()) {
		const ref: ProjectRef = refOf(project);
		const fail = (index: number, error: ShipfrError, issue: IssueSummary | null = null): void => {
			results[index] = {
				ref: input.items[index]?.ref ?? "",
				project: ref,
				issue,
				result: "failed",
				revision: null,
				error: ports.redact(errorOf(error)),
				warnings: [],
			};
		};
		if (stopped) {
			for (const index of at) {
				results[index] = {
					ref: input.items[index]?.ref ?? "",
					project: ref,
					issue: null,
					result: "not_reached",
					revision: null,
					error: null,
					warnings: [],
				};
			}
			continue;
		}
		// An unavailable or archived project fails its items with its code; the other projects still apply.
		const writable = checkProjectWritable(project);
		if (!writable.ok) {
			for (const index of at) fail(index, writable.error);
			continue;
		}
		// The project's issues, read once to find each item's UID for its key and to show a failed one.
		const read = await loadProjectIssues(ports.content, project);
		const files = read.ok ? read.value.files : [];
		const seen = new Set<string>();
		// The error of the item that waited for a lock another process holds, which the project's later items share.
		let locked: ShipfrError | null = null;
		for (const index of at) {
			const item = input.items[index];
			if (item === undefined) continue;
			if (stopped) {
				results[index] = {
					ref: item.ref,
					project: ref,
					issue: null,
					result: "not_reached",
					revision: null,
					error: null,
					warnings: [],
				};
				continue;
			}
			const asked = parseIssueRef(item.ref);
			const lookup = asked.ok ? findIssue(files, asked.value, project) : null;
			const found = lookup?.ok === true ? lookup.value : undefined;
			const uid = found?.detail.uid ?? null;
			const shown = found === undefined ? null : summarizeIssue(found.detail);
			if (uid !== null) {
				if (seen.has(uid)) {
					fail(
						index,
						{
							code: "invalid_input",
							message: `${shown?.id ?? item.ref} is named twice in this bulk edit; it was edited once.`,
							details: { ref: item.ref, reason: "duplicate_item" },
						},
						shown,
					);
					continue;
				}
				seen.add(uid);
			}
			// A ref that can't be one goes on to its edit, which refuses it before any lock.
			if (locked !== null && asked.ok) {
				fail(index, locked, shown);
				continue;
			}
			let edited: Outcome<IssueEdit>;
			try {
				edited = await ports.edit(project, {
					ref: item.ref,
					...change,
					...(item.expected_revision === undefined
						? {}
						: { expected_revision: item.expected_revision }),
					...(dryRun ? { dry_run: true } : {}),
					...(dryRun || key === null || uid === null
						? {}
						: { idempotency_key: itemKeyOf(key, uid) }),
					...(input.holder === undefined ? {} : { holder: input.holder }),
					...(input.actor === undefined ? {} : { actor: input.actor }),
					...(input.reopen === undefined ? {} : { reopen: input.reopen }),
				});
			} catch (error) {
				// A port's own failure (`store.locked`, `io.failure`, ...) fails this item, as a refusal does; only an error no
				// rule expects (`internal`) stops the bulk.
				edited = caught<IssueEdit>(error);
			}
			if (!edited.ok) {
				fail(index, edited.error, shown);
				if (edited.error.code === "internal") stopped = true;
				if (edited.error.code === "store.locked" || edited.error.code === "store.git_busy")
					locked = edited.error;
				continue;
			}
			results[index] = {
				ref: item.ref,
				project: ref,
				issue: edited.value.issue,
				result: edited.value.change === "unchanged" ? "unchanged" : "changed",
				revision: edited.value.revision,
				error: null,
				warnings: edited.warnings,
			};
		}
	}

	const items = results.map(
		(item, index): BulkItem =>
			item === null
				? {
						ref: input.items[index]?.ref ?? "",
						project: null,
						issue: null,
						result: "not_reached",
						revision: null,
						error: null,
						warnings: [],
					}
				: item,
	);
	const counts = zero();
	const byProject = new Map<
		string | null,
		{ project: ProjectRef | null } & ReturnType<typeof zero>
	>();
	for (const { project } of groups.values())
		byProject.set(project.uid, { project: refOf(project), ...zero() });
	for (const item of items) {
		counts[item.result] += 1;
		const name = item.project?.uid ?? null;
		const entry = byProject.get(name) ?? { project: item.project, ...zero() };
		entry[item.result] += 1;
		byProject.set(name, entry);
	}
	return success({
		dry_run: dryRun,
		// A change some item was refused for is told back without the secret.
		change: items.some((item) => item.error?.code === "content.secret")
			? ports.redact(change)
			: change,
		items,
		projects: [...byProject.values()],
		counts,
	});
}
