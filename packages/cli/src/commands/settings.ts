import { SETTING_NAMES } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import type { Runner } from "../runner.ts";

// This machine's settings (ADR 0033): `settings show`, `settings set <name> <value>` and `settings unset <name>`, kept
// in the data folder's config.json: the size limits and retention.
/** What a setting's name may be, as `set` and `unset` help says it. */
const NAME = `the setting: ${SETTING_NAMES.join(", ")}`;

export function registerSettings(cli: Runner, program: Command): void {
	const settings = program
		.command("settings")
		.description(
			"this machine's settings: the size limits and retention, in the data folder's config.json",
		);

	settings
		.command("show")
		.description("each setting with its value, its default and its bounds")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "settings.show";
			if (!noProject(cli, command, "settings show")) return;
			cli.report("settings.show", await cli.io.api.showSettings(), (value, here) =>
				human.settingsShow(value, here),
			);
		});

	settings
		.command("set")
		.argument("<name>", NAME)
		.argument("<value>", "its value, such as 2MiB, 30 or issue.created,issue.moved")
		.description(
			"set one, such as limits.document_bytes 2MiB (a size takes bytes, KiB, MiB or GiB), retention.activity_days 30 (0 turns activity off) or retention.activity_kinds issue.created,issue.moved",
		)
		.action(async (name: string, value: string, _options: unknown, command: Command) => {
			cli.ran = "settings.set";
			if (!noProject(cli, command, "settings set")) return;
			cli.report("settings.set", await cli.io.api.setSettings({ name, value }), (set, here) =>
				human.settingsSet(set, here),
			);
		});

	settings
		.command("unset")
		.argument("<name>", NAME)
		.description("put one back to its default")
		.action(async (name: string, _options: unknown, command: Command) => {
			cli.ran = "settings.set";
			if (!noProject(cli, command, "settings unset")) return;
			cli.report("settings.set", await cli.io.api.setSettings({ name, value: null }), (set, here) =>
				human.settingsSet(set, here),
			);
		});
}

/** Settings are this machine's, never a project's: `--project` is a usage error. */
function noProject(cli: Runner, command: Command, shown: string): boolean {
	const { project } = command.optsWithGlobals<{ project?: string }>();
	if (project === undefined) return true;
	cli.usage(`${shown} takes no --project: settings are this machine's, for every project.`);
	return false;
}
