import type { Outcome, StartInfo } from "@shipfr/contracts";
import * as human from "../human.ts";
import type { Runner } from "../runner.ts";
import { scopeOf } from "../runner.ts";

// Bare `shipfr` (ADR 0034): where to start, and what is registered. It reads only, as `project list` does.
export async function runStart(
	cli: Runner,
	about: { readonly description: string; readonly doctor: boolean; readonly project?: string },
): Promise<void> {
	cli.ran = "shipfr.start";
	const list = await cli.io.api.listProjects();
	if (!list.ok) return cli.fail("shipfr.start", list.error);
	// The project this folder resolves to; a folder in none (or one ShipFR can't read) is null, never a failure.
	const shown =
		list.value.projects.length === 0 && about.project === undefined
			? null
			: await cli.io.api.showProject(scopeOf(cli.io.cwd, about.project));
	// A project named with --project that can't be shown is that error; a folder in none is only null.
	if (shown !== null && !shown.ok && about.project !== undefined) {
		return cli.fail("shipfr.start", shown.error);
	}
	const current =
		shown?.ok === true
			? {
					uid: shown.value.uid,
					key: shown.value.key,
					name: shown.value.name,
					path: shown.value.path,
				}
			: null;
	const outcome: Outcome<StartInfo> = {
		ok: true,
		value: { projects: list.value.projects, current },
		warnings: [],
	};
	cli.report("shipfr.start", outcome, (value, here) => human.startText(value, about, here));
}
