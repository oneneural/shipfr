import type { IssueQuery, ListIssuesInput } from "@shipfr/contracts";
import type { Command } from "commander";
import { collect } from "../runner.ts";

// The issue query's flags (ADR 0031): `issue list` filters with them, and `view save` and `view edit` keep them in a
// saved view. One list, so every command reads a filter alike.

/** The flags' values as commander gives them. */
export interface QueryOptions {
	readonly status: string[];
	readonly blocked?: true;
	readonly claimed?: boolean;
	readonly parent: string[];
	readonly milestone: string[];
	readonly epic: string[];
	readonly cycle: string[];
	readonly release: string[];
	readonly priority: string[];
	readonly label: string[];
	readonly assignee: string[];
	readonly delegate: string[];
	readonly type: string[];
	readonly sort?: string;
	readonly direction?: string;
}

/** Adds the query's filter flags, each kept as `keep`/`keeps` says (a filter now, or a view's). */
export function queryOptions(command: Command): Command {
	return command
		.option(
			"--status <status>",
			"keep these statuses, states of the project's workflow (todo, in_progress, review, done, canceled unless it has another; or their labels); repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option("--blocked", "keep only blocked issues")
		.option("--claimed", "keep only issues with a live claim")
		.option("--no-claimed", "keep only issues without a live claim")
		.option(
			"--parent <ref>",
			"keep only these issues' children (readable IDs or UIDs), or none for top-level issues; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--milestone <ref>",
			"keep only the issues filed under these milestones (m-1, or a UID), or none for the issues in none; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--epic <ref>",
			"keep only the issues in these epics (epic-1, or a UID), or none for the issues in no epic; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--cycle <ref>",
			"keep only the issues in these cycles (cycle-1, a UID, current or next), or none for the issues in no cycle; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--release <ref>",
			"keep only the issues planned for these releases (release-1, a UID or a version), or none for the issues in no release; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--priority <priority>",
			"keep issues with any of these priorities: urgent, high, medium, low or none; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--label <label>",
			"keep issues with any of these labels, any case; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--assignee <name>",
			"keep issues assigned to any of these people or agents, any case; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--delegate <profile>",
			"keep issues delegated to any of these agent profiles, any case; repeat or separate with commas",
			collect,
			[] as string[],
		)
		.option(
			"--type <type>",
			"keep issues of any of these types (feature, bug); repeat or separate with commas",
			collect,
			[] as string[],
		);
}

/** The filters the flags give, leaving out each one not given; the values are core's to check. */
export function queryOf(options: Omit<QueryOptions, "sort" | "direction">): IssueQuery {
	const lists = {
		status: options.status,
		parent: options.parent,
		milestone: options.milestone,
		epic: options.epic,
		cycle: options.cycle,
		release: options.release,
		priority: options.priority,
		label: options.label,
		assignee: options.assignee,
		delegate: options.delegate,
		type: options.type,
	};
	const query: Record<string, readonly string[] | boolean> = {};
	for (const [field, values] of Object.entries(lists)) {
		if (values.length > 0) query[field] = values;
	}
	if (options.blocked === true) query.blocked = true;
	if (options.claimed !== undefined) query.claimed = options.claimed;
	return query as IssueQuery;
}

/** `--sort` and `--direction` as the query takes them; core checks the values, so every client answers alike. */
export function orderOf(
	options: Pick<QueryOptions, "sort" | "direction">,
): Pick<ListIssuesInput, "sort" | "direction"> {
	return {
		...(options.sort === undefined
			? {}
			: { sort: options.sort as ListIssuesInput["sort"] & string }),
		...(options.direction === undefined
			? {}
			: { direction: options.direction as ListIssuesInput["direction"] & string }),
	};
}
