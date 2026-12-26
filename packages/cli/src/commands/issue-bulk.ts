import {
	BULK_FIELDS,
	type BulkChange,
	type BulkCounts,
	type BulkItem,
	type BulkItemInput,
	type Diagnostic,
	type IssueBulkEdit,
	type ListIssuesInput,
	type Outcome,
} from "@shipfr/contracts";
import type { Command } from "commander";
import { EXIT_SOME_FAILED } from "../exit-codes.ts";
import * as human from "../human.ts";
import { collect, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";
import { type EditOptions, editFields } from "./issue-input.ts";

// `issue bulk` (ADR 0031, "Bulk edits"): one change to many issues, named or found with `--where`, each its own
// revision-checked issue edit. It always previews first (a dry run, which answers each issue's project and revision),
// asks a person at a terminal to confirm, and applies with the revisions the preview showed.

interface BulkOptions extends Omit<EditOptions, "addDoc" | "removeDoc"> {
	readonly where: string[];
	readonly yes?: boolean;
}

/** The query fields `--where` takes, and how each value reads. */
const WHERE_LISTS = [
	"status",
	"label",
	"assignee",
	"delegate",
	"type",
	"priority",
	"parent",
	"milestone",
	"epic",
	"cycle",
	"release",
] as const;
const WHERE_FLAGS = ["blocked", "claimed"] as const;

/** `--where field=values` as the issue query's fields, or a usage message. */
function whereQuery(
	given: readonly string[],
): Omit<ListIssuesInput, "scope" | "limit" | "cursor"> | string {
	const query: Record<string, string[] | boolean> = {};
	for (const entry of given) {
		const at = entry.indexOf("=");
		const field = (at === -1 ? entry : entry.slice(0, at)).trim().toLowerCase();
		const value = at === -1 ? "" : entry.slice(at + 1).trim();
		if (value === "") {
			return `--where takes a field and its values, such as --where status=todo or --where label=web,api; "${entry}" has no value.`;
		}
		if ((WHERE_FLAGS as readonly string[]).includes(field)) {
			const yes = ["yes", "true"].includes(value.toLowerCase());
			const no = ["no", "false"].includes(value.toLowerCase());
			if (!yes && !no) return `--where ${field}= takes yes or no.`;
			query[field] = yes;
			continue;
		}
		if (!(WHERE_LISTS as readonly string[]).includes(field)) {
			return `--where can't filter by "${field}": use ${[...WHERE_LISTS, ...WHERE_FLAGS].join(", ")}.`;
		}
		const held = Object.hasOwn(query, field) ? query[field] : undefined;
		query[field] = [...(Array.isArray(held) ? held : []), value];
	}
	return query;
}

/** Puts the preview's failures back among the apply's results, in the order given, with the counts made again. */
function mergeResults(
	preview: IssueBulkEdit,
	applied: IssueBulkEdit | null,
	sent: readonly number[],
): IssueBulkEdit {
	const items: BulkItem[] = preview.items.map((item) => item);
	if (applied !== null) {
		for (const [at, index] of sent.entries()) {
			const result = applied.items[at];
			if (result !== undefined) items[index] = result;
		}
	}
	const zero = (): { -readonly [K in keyof BulkCounts]: number } => ({
		changed: 0,
		unchanged: 0,
		failed: 0,
		not_reached: 0,
	});
	const counts = zero();
	const projects = new Map<
		string | null,
		{ project: IssueBulkEdit["projects"][number]["project"] } & ReturnType<typeof zero>
	>();
	for (const entry of preview.projects)
		projects.set(entry.project?.uid ?? null, { project: entry.project, ...zero() });
	for (const item of items) {
		counts[item.result] += 1;
		const name = item.project?.uid ?? null;
		const entry = projects.get(name) ?? { project: item.project, ...zero() };
		entry[item.result] += 1;
		projects.set(name, entry);
	}
	return {
		dry_run: applied === null,
		change: preview.change,
		items,
		projects: [...projects.values()],
		counts,
	};
}

export function registerBulk(cli: Runner, issue: Command): void {
	issue
		.command("bulk [refs...]")
		.description(
			"change many issues at once, named or found with --where: shows them first, asks to confirm (or --yes), then edits each on its own, revision-checked",
		)
		.option(
			"--where <field=values>",
			"pick the issues with issue list's filters instead of naming them: status, label, assignee, delegate, type, priority, parent, milestone, epic, cycle, release (values separated with commas, none for none), blocked or claimed (yes or no); repeat to combine",
			collect,
			[] as string[],
		)
		.option("--status <status>", "the new status, a state of each issue's workflow")
		.option("--priority <priority>", "the new priority: urgent, high, medium or low")
		.option("--assignee <name>", "the person or agent the issues are assigned to")
		.option("--delegate <profile>", "hand the work to this agent profile")
		.option("--no-delegate", "take the work back from the agent profile")
		.option(
			"--add-label <labels>",
			"add labels; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--remove-label <labels>",
			"remove labels; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option("--labels <labels>", "replace the whole list of labels, separated with commas")
		.option("--type <type>", "the new type slug")
		.option("--no-type", "clear the type")
		.option(
			"--milestone <ref>",
			"file them under this milestone of their project (m-1, or its UID)",
		)
		.option("--no-milestone", "take them out of their milestone")
		.option("--epic <ref>", "put them in this epic of their project")
		.option("--no-epic", "take them out of their epic")
		.option("--cycle <ref>", "put them in this cycle of their project (cycle-1, current or next)")
		.option("--no-cycle", "take them out of their cycle")
		.option("--release <ref>", "plan them for this planned release of their project")
		.option("--no-release", "take them out of their release")
		.option(
			"--clear <fields>",
			"clear priority, assignee, delegate or labels; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option("--dry-run", "only show what would change, and write nothing")
		.option("--yes", "apply without asking: needed when there is no terminal to confirm at")
		.option(
			"--idempotency-key <key>",
			"apply each issue's edit at most once: running it again with the same key edits none twice",
		)
		.option(
			"--actor <name>",
			"whose claim the edits are made under (default: SHIPFR_ACTOR, else your user name)",
		)
		.action(async (refs: string[], _options: unknown, command: Command) => {
			cli.ran = "issue.bulk";
			const options = command.optsWithGlobals<BulkOptions>();
			const fields = editFields({ ...options, addDoc: [], removeDoc: [] });
			if (typeof fields === "string") return cli.usage(fields);
			const other = Object.keys(fields).filter(
				(field) => !(BULK_FIELDS as readonly string[]).includes(field),
			);
			if (other.length > 0) {
				return cli.usage(
					`issue bulk can't change ${other.join(", ")}: it changes ${BULK_FIELDS.join(", ")}.`,
				);
			}
			if (Object.keys(fields).length === 0) {
				return cli.usage(
					"issue bulk needs a change: --status, --priority, --assignee, --delegate, --no-delegate, --add-label, --remove-label, --labels, --type, --no-type, --milestone, --no-milestone, --epic, --no-epic, --cycle, --no-cycle, --release, --no-release or --clear, such as --priority high.",
				);
			}
			const change = fields as BulkChange;
			if ((refs.length === 0) === (options.where.length === 0)) {
				return cli.usage(
					"issue bulk needs the issues: their readable IDs (issue bulk ATL-1 ATL-2 --priority high) or --where (issue bulk --where status=todo --priority high), not both.",
				);
			}
			const scope = scopeOf(cli.io.cwd, options.project);

			// The scope: the issues named, or those --where finds, each with its project and revision when known.
			let items: BulkItemInput[];
			if (refs.length > 0) {
				items = refs.map((ref) => ({ ref }));
			} else {
				const query = whereQuery(options.where);
				if (typeof query === "string") return cli.usage(query);
				const listed = await cli.io.api.listIssues({ scope, ...query });
				if (!listed.ok) return cli.fail("issue.bulk", listed.error);
				items = listed.value.issues.map((issue) => ({
					ref: issue.uid ?? issue.id ?? issue.file,
					project: listed.value.project.uid,
					...(issue.revision === null ? {} : { expected_revision: issue.revision }),
				}));
				if (items.length === 0) {
					if (cli.json) {
						return cli.report("issue.bulk", ok(emptyResult(change)), () => "");
					}
					cli.io.stdout.write("No issue matches --where; nothing to change.\n");
					return;
				}
			}

			const holder = await cli.editHolder(change as Record<string, unknown>, options);
			if (holder !== null && !holder.ok) return cli.fail("issue.bulk", holder.error);
			const who = holder === null ? {} : holder.value;
			// The preview: every check each edit makes, nothing written; it answers each item's project and revision.
			const previewed = await cli.io.api.bulkEditIssues({
				scope,
				items,
				change,
				dry_run: true,
				...who,
			});
			if (!previewed.ok) return cli.fail("issue.bulk", previewed.error);
			const preview = previewed.value;
			const sent: number[] = [];
			const apply: BulkItemInput[] = [];
			for (const [index, item] of preview.items.entries()) {
				// Only what would change is sent: an issue that already has the change (one a killed or lost run of the
				// same bulk applied) is reported unchanged and never written again.
				if (item.result !== "changed" || item.project === null || item.revision === null) continue;
				sent.push(index);
				apply.push({ ref: item.ref, project: item.project.uid, expected_revision: item.revision });
			}
			const finish = (result: IssueBulkEdit, warnings: readonly Diagnostic[]): void => {
				cli.report("issue.bulk", { ok: true, value: result, warnings }, (value, here) =>
					human.issueBulk(value, here),
				);
				// ADR 0031: any item that failed makes the run fail, with every result still printed.
				if (result.counts.failed > 0) cli.exitCode = EXIT_SOME_FAILED;
			};
			if (options.dryRun === true) return finish(preview, previewed.warnings);
			// Nothing would change: the run is done, with each issue's result as the preview found it.
			if (apply.length === 0) return finish({ ...preview, dry_run: false }, previewed.warnings);

			if (options.yes !== true) {
				const { io } = cli;
				const terminal =
					!cli.json &&
					io.stdin.isTTY === true &&
					io.stdout.isTTY === true &&
					io.stdin.readLine !== undefined;
				if (!terminal) {
					return cli.usage(
						"issue bulk changes many issues, so without a terminal to confirm at it needs --yes (or --dry-run to only show them). Nothing was written.",
					);
				}
				io.stdout.write(human.issueBulk(human.readable(preview), cli.ctx));
				io.stdout.write(
					`Apply to ${apply.length === 1 ? "1 issue" : `${apply.length} issues`}? [y/N] `,
				);
				const answer = ((await io.stdin.readLine?.()) ?? "").trim().toLowerCase();
				if (answer !== "y" && answer !== "yes") {
					io.stdout.write("Nothing was changed.\n");
					return;
				}
			}
			const applied = await cli.io.api.bulkEditIssues({
				scope,
				items: apply,
				change,
				...who,
				...keyOf(options),
			});
			const outcome = keyedHint(applied, options);
			if (!outcome.ok) return cli.fail("issue.bulk", outcome.error);
			finish(mergeResults(preview, outcome.value, sent), outcome.warnings);
		});
}

function ok<T>(value: T): Outcome<T> {
	return { ok: true, value, warnings: [] };
}

function emptyResult(change: BulkChange): IssueBulkEdit {
	return {
		dry_run: true,
		change,
		items: [],
		projects: [],
		counts: { changed: 0, unchanged: 0, failed: 0, not_reached: 0 },
	};
}
