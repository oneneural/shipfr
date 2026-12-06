import {
	ACTIVITY_KINDS,
	ACTIVITY_LIST_DEFAULT,
	ACTIVITY_LIST_MAX,
	type ActivityKind,
} from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { collect, type Runner, scopeOf } from "../runner.ts";

// `activity` (ADR 0024): attributed changes from the activity log in the data folder, newest first. Reads only.
export function registerActivity(cli: Runner, program: Command): void {
	program
		.command("activity")
		.description(
			"what changed and who changed it, newest first: the project you are in (or every project outside one), from this machine's activity log",
		)
		.option("--all", "every registered project's activity")
		.option("--actor <name>", "only changes this person or agent made (actor or agent profile)")
		.option(
			"--kind <kind>",
			`only these kinds; repeat it or separate with commas (${ACTIVITY_KINDS.join(", ")})`,
			collect,
			[],
		)
		.option(
			"--limit <n>",
			`show at most this many (1 to ${ACTIVITY_LIST_MAX}); default ${ACTIVITY_LIST_DEFAULT}`,
		)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same filters")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "activity";
			const { project, all, actor, kind, ...paging } = command.optsWithGlobals<{
				project?: string;
				all?: true;
				actor?: string;
				kind: string[];
				limit?: string;
				cursor?: string;
			}>();
			const page = cli.pageOf(paging);
			if (page === null) return;
			const kinds = kind.flatMap((value) => value.split(",").map((one) => one.trim()));
			const outcome = await cli.io.api.listActivity({
				scope: scopeOf(cli.io.cwd, project),
				...(all === true ? { all: true } : {}),
				...(actor === undefined ? {} : { actor }),
				...(kinds.length === 0 ? {} : { kind: kinds as ActivityKind[] }),
				...page,
			});
			cli.report("activity", outcome, (value, here) => human.activityList(value, here));
		});
}
