import type { SearchKind } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { collect, type Runner, scopeOf } from "../runner.ts";

// `search` and `index`.
export function registerSearch(cli: Runner, program: Command): void {
	program
		.command("search [query...]")
		.description(
			"find issues and documents by their words, an ID (ATL-42) or a path, in the project you are in (or every project outside one); filters narrow it, or list what they keep with no words",
		)
		.option(
			"--kind <kind>",
			"only issues, documents or comments; repeat it or separate with commas for several",
			collect,
			[],
		)
		.option("--type <type>", "only issues of this type (bug, feature, ...)")
		.option(
			"--status <status>",
			"only issues in this state (its slug or label) or category (backlog, unstarted, started, review, done, canceled)",
		)
		.option(
			"--label <label>",
			"only issues with this label; repeat it or separate with commas: all must match",
			collect,
			[],
		)
		.option("--assignee <name>", "only issues assigned to this name")
		.option("--claimed-by <actor>", "only issues whose live claim this actor holds")
		.option("--all", "search every registered project")
		.option("--archived", "with a search of every project: archived projects too")
		.option("--limit <n>", "how many hits to show (1 to 100, default 20)")
		.option("--offset <n>", "skip this many hits, for the next page")
		.action(async (words: string[], _options: unknown, command: Command) => {
			cli.ran = "search";
			const options = command.optsWithGlobals<{
				project?: string;
				all?: boolean;
				archived?: boolean;
				limit?: string;
				offset?: string;
				kind: string[];
				type?: string;
				status?: string;
				label: string[];
				assignee?: string;
				claimedBy?: string;
			}>();
			const limit = cli.wholeNumber(options.limit, "--limit");
			const offset = cli.wholeNumber(options.offset, "--offset");
			if (limit === null || offset === null) return;
			const outcome = await cli.io.api.search({
				scope: scopeOf(cli.io.cwd, options.project),
				query: words.join(" "),
				...(options.kind.length === 0
					? {}
					: {
							kind: options.kind.flatMap((value) =>
								value.split(",").map((kind) => kind.trim()),
							) as SearchKind[],
						}),
				...(options.type === undefined ? {} : { type: options.type }),
				...(options.status === undefined ? {} : { status: options.status }),
				...(options.label.length === 0 ? {} : { label: options.label }),
				...(options.assignee === undefined ? {} : { assignee: options.assignee }),
				...(options.claimedBy === undefined ? {} : { claimed_by: options.claimedBy }),
				...(options.all === true ? { all: true } : {}),
				...(options.archived === true ? { archived: true } : {}),
				...(limit === undefined ? {} : { limit }),
				...(offset === undefined ? {} : { offset }),
			});
			// Its matches are places in the snippet as it was found: the renderer makes its own readable copy.
			cli.report("search", outcome, (value, here) => human.searchResult(value, here), "laid_out");
		});

	const index = program
		.command("index")
		.description("the search index: a copy of the projects' text that ShipFR can always rebuild");

	index
		.command("status")
		.description("how current the search index is for each project (or --project's)")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "index.status";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.indexStatus({ scope: scopeOf(cli.io.cwd, chosen) });
			cli.report("index.status", outcome, (value, here) => human.indexStatus(value, here));
		});

	index
		.command("rebuild")
		.description("empty the search index (or --project's part) and build it again from the files")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "index.rebuild";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.rebuildIndex({ scope: scopeOf(cli.io.cwd, chosen) });
			cli.report("index.rebuild", outcome, (value, here) => human.indexRebuild(value, here));
		});
}
