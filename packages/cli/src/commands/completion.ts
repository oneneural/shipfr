import { COMPLETION_SHELLS, type CompletionShell } from "@shipfr/contracts";
import { Argument, type Command } from "commander";
import { completionScript } from "../completion.ts";
import type { Runner } from "../runner.ts";
import type { CommandTable } from "./table.ts";

/** How to load the script in each shell, after `shipfr completion --help`. */
const LOADING = `
Load it in this shell:
  bash   eval "$(shipfr completion bash)"
  zsh    eval "$(shipfr completion zsh)"    (after compinit)
  fish   shipfr completion fish | source
  powershell
         shipfr completion powershell | Out-String | Invoke-Expression

To load it in every new shell, put the bash or zsh line in ~/.bashrc or
~/.zshrc, and the PowerShell line in your profile ($PROFILE), or save the
script where your shell finds completions, as the examples below do, after
making the folder (mkdir -p ~/.zfunc for zsh). It never runs ShipFR at Tab:
make it again after an upgrade.

In PowerShell, make the profile's folder first if it has none, and allow
your own scripts if the execution policy is Restricted, which loads no
profile:
  New-Item -ItemType Directory -Force (Split-Path $PROFILE)
  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`;

// `shipfr completion <shell>` (ADR 0034, call 2): prints a static script, generated from the command table, that
// completes commands, subcommands, flags and fixed values. The table is read when the command runs, after every
// command is registered.
export function registerCompletion(cli: Runner, program: Command, table: () => CommandTable): void {
	program
		.command("completion")
		.description(
			"print a script that completes shipfr's commands, flags and fixed values in your shell",
		)
		.addArgument(new Argument("<shell>", "the shell to complete in").choices(COMPLETION_SHELLS))
		.addHelpText("after", LOADING)
		.action((shell: CompletionShell) => {
			cli.ran = "completion";
			const script = completionScript(table(), shell, cli.io.version);
			if (!cli.json) {
				cli.io.stdout.write(script);
				return;
			}
			cli.report(
				"completion",
				{ ok: true, value: { shell, version: cli.io.version, script }, warnings: [] },
				() => script,
			);
		});
}
