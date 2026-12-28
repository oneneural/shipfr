import { MCP_CLIENTS, type McpCheck, type McpClientName } from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import * as human from "../human.ts";
import { refusedHere } from "../read-only.ts";
import { type Runner, scopeOf } from "../runner.ts";

// `mcp setup` and `mcp doctor` (ADR 0015): connect a client to ShipFR in one step, and check it. `mcp start` is in
// service.ts, beside the service it runs through.
export function registerMcp(cli: Runner, program: Command): void {
	const mcp = program.commands.find((command) => command.name() === "mcp");
	if (mcp === undefined) throw new Error("register the mcp command first");

	mcp
		.command("setup")
		.description(
			"print how to add ShipFR to an MCP client (claude-code or codex); --write adds the entry to its file, and --read-only makes it start a read-only server",
		)
		.argument("<client>", `the client: ${MCP_CLIENTS.join(" or ")}`)
		.option("--agent <name>", "start the server with --agent <name> (an agent profile)")
		.option("--actor <name>", "start the server with --actor <name>: who its claims are shown as")
		.option("--name <name>", "the entry's name (default: shipfr)")
		.option("--write", "add the entry to the client's file, keeping everything else in it")
		.option("--replace", "with --write: give an entry of that name ShipFR's command and args")
		.action(async (client: string, _options: unknown, command: Command) => {
			cli.ran = "mcp.setup";
			const options = command.optsWithGlobals<{
				project?: string;
				agent?: string;
				actor?: string;
				name?: string;
				write?: true;
				replace?: true;
			}>();
			if (!isClient(client)) {
				return cli.fail("mcp.setup", {
					code: "invalid_input",
					message: `ShipFR can't set up ${client}: it knows ${MCP_CLIENTS.join(" and ")}.`,
					hint: "Run `shipfr mcp setup claude-code` or `shipfr mcp setup codex`.",
					details: { field: "client", value: client, clients: [...MCP_CLIENTS] },
				});
			}
			if (options.replace === true && options.write !== true) {
				return cli.usage("--replace changes the file, so it needs --write.");
			}
			// --read-only is how a person asks for a read-only entry; SHIPFR_READ_ONLY alone is an agent's environment, and
			// an agent may not change its client's file (ADR 0035).
			if (options.write === true && cli.readOnly === "env") {
				return cli.fail("mcp.setup", refusedHere("mcp setup --write"));
			}
			const outcome = await cli.io.mcp.setup({
				scope: scopeOf(cli.io.cwd, options.project),
				client,
				...(options.name === undefined ? {} : { name: options.name }),
				...(options.agent === undefined ? {} : { agent: options.agent }),
				...(options.actor === undefined ? {} : { actor: options.actor }),
				...(cli.readOnly === null ? {} : { read_only: true }),
				...(options.write === true ? { write: true } : {}),
				...(options.replace === true ? { replace: true } : {}),
			});
			cli.report("mcp.setup", outcome, (value, here) => human.mcpSetup(value, here));
		});

	mcp
		.command("doctor")
		.description(
			"check, in this folder, everything an MCP client needs: shipfr on PATH, the project, the service, mcp start and its tools (it starts the service and a server to test them; `shipfr doctor` checks everything else); with --read-only, that the server is read-only",
		)
		.option(
			"--client <client>",
			`also check that client's configuration: ${MCP_CLIENTS.join(" or ")}`,
		)
		.option("--agent <name>", "check mcp start with --agent <name> (default: SHIPFR_AGENT)")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "mcp.doctor";
			const options = command.optsWithGlobals<{
				project?: string;
				client?: string;
				agent?: string;
			}>();
			if (options.project !== undefined) {
				return cli.usage(
					"mcp doctor takes no --project: run it in the folder your client starts the server in.",
				);
			}
			if (options.client !== undefined && !isClient(options.client)) {
				return cli.fail("mcp.doctor", {
					code: "invalid_input",
					message: `--client ${options.client} isn't a client ShipFR knows: ${MCP_CLIENTS.join(" or ")}.`,
					hint: "Run `shipfr mcp doctor --client claude-code` or `--client codex`.",
					details: { field: "client", value: options.client, clients: [...MCP_CLIENTS] },
				});
			}
			const outcome = await cli.io.mcp.doctor({
				...(options.client === undefined ? {} : { client: options.client as McpClientName }),
				...(options.agent === undefined ? {} : { agent: options.agent }),
				...(cli.readOnly === null ? {} : { read_only: true }),
			});
			// A failed check still shows every check above the error, in text.
			if (!outcome.ok && !wantsJson(cli.io.argv)) {
				const checks = outcome.error.details?.checks;
				if (Array.isArray(checks))
					cli.io.stdout.write(human.mcpChecks(checks as McpCheck[], cli.ctx));
			}
			cli.report("mcp.doctor", outcome, (value, here) => human.mcpDoctor(value, here));
		});
}

function isClient(value: string): value is McpClientName {
	return (MCP_CLIENTS as readonly string[]).includes(value);
}
