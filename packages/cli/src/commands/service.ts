import { runnerFromEnvironment } from "@shipfr/contracts";
import type { Command } from "commander";
import { wantsJson } from "../argv.ts";
import { EXIT_OK } from "../exit-codes.ts";
import * as human from "../human.ts";
import { refusedHere } from "../read-only.ts";
import { type ClaimOptions, NO_ACTOR, type Runner, scopeOf } from "../runner.ts";

// `open`, `service` and `mcp`: the local service and what runs through it.
export function registerService(cli: Runner, program: Command): void {
	program
		.command("open")
		.description(
			"open ShipFR in your browser on the project you are in (starts the service if needed)",
		)
		.option("--no-browser", "print the board's address instead of opening a browser")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "open";
			const options = command.optsWithGlobals<{ browser: boolean; project?: string }>();
			const outcome = await cli.io.service.open({ scope: scopeOf(cli.io.cwd, options.project) });
			if (!outcome.ok || !options.browser) {
				return cli.report("open", outcome, (value, here) => human.webOpen(value, here));
			}
			const opened = await cli.io.browser.open(outcome.value.url);
			cli.report(
				"open",
				{
					ok: true,
					value: { ...outcome.value, opened },
					warnings: opened
						? outcome.warnings
						: [
								...outcome.warnings,
								{
									code: "browser.open_failed",
									severity: "warning",
									message: "No browser could be started; open the address above yourself.",
								},
							],
				},
				(value, here) => human.webOpen(value, here),
			);
		});

	const service = program
		.command("service")
		.description("run the local ShipFR service that commands, agents and the browser share");

	service
		.command("start")
		.description(
			"start the service in the background (one per user and data folder), or report the one running",
		)
		.option(
			"--port <port>",
			"the port to listen on this time (default: the port setting, else a free one the OS picks)",
		)
		.option("--foreground", "run the service in this terminal until it stops")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "service.start";
			const options = command.optsWithGlobals<{
				port?: string;
				foreground?: true;
				project?: string;
			}>();
			if (options.project !== undefined) return cli.usage("service start takes no --project.");
			let port: number | undefined;
			if (options.port !== undefined) {
				port = parsePort(options.port);
				if (port === undefined) {
					return cli.usage("--port needs a whole number from 1 to 65535, such as --port 4310.");
				}
			}
			const input = port === undefined ? {} : { port };
			const outcome = await (options.foreground === true
				? cli.io.service.serve(input)
				: cli.io.service.start(input));
			cli.report("service.start", outcome, (value, here) => human.serviceStart(value, here));
		});

	service
		.command("status")
		.description("whether the service runs, its pid, address, version and uptime")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "service.status";
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return cli.usage("service status takes no --project.");
			}
			cli.report("service.status", await cli.io.service.status(), (value) =>
				human.serviceStatus(value, cli.ctx),
			);
		});

	service
		.command("stop")
		.description("stop the service; commands then run in-process again")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "service.stop";
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return cli.usage("service stop takes no --project.");
			}
			if (cli.readOnly !== null) return cli.fail("service.stop", refusedHere("service stop"));
			cli.report("service.stop", await cli.io.service.stop(), (value, here) =>
				human.serviceStop(value, here),
			);
		});

	service
		.command("set")
		.description(
			"keep the service's port, and whether it listens on your local network, for every start",
		)
		.option(
			"--port <port>",
			"the port to listen on at every start, such as --port 50445; `auto` lets the OS pick one again",
		)
		.option(
			"--network",
			"also listen on your local network, at this machine's address (plain HTTP; see the guide)",
		)
		.option("--no-network", "listen on 127.0.0.1 only (the default)")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "service.set";
			const options = command.optsWithGlobals<{
				port?: string;
				network?: boolean;
				project?: string;
			}>();
			if (options.project !== undefined) return cli.usage("service set takes no --project.");
			if (cli.readOnly !== null) return cli.fail("service.set", refusedHere("service set"));
			let port: number | null | undefined;
			if (options.port !== undefined) {
				port = options.port === "auto" ? null : parsePort(options.port);
				if (port === undefined) {
					return cli.usage(
						"--port needs a whole number from 1 to 65535, such as --port 50445, or auto.",
					);
				}
			}
			if (port === undefined && options.network === undefined) {
				return cli.usage("service set needs --port, --network or --no-network.");
			}
			const outcome = await cli.io.service.set({
				...(port === undefined ? {} : { port }),
				...(options.network === undefined ? {} : { network: options.network }),
			});
			cli.report("service.set", outcome, (value, here) => human.serviceSet(value, here));
		});

	program
		.command("mcp")
		.description(
			"connect coding agents to ShipFR over the Model Context Protocol, and check the connection",
		)
		// Hidden from help (ADR 0034): MCP clients run it from their config, which `mcp setup` writes; it still runs.
		.command("start", { hidden: true })
		.description(
			"serve MCP on standard input and output, through the local service (started when none runs)",
		)
		.option(
			"--actor <name>",
			"who this agent's claims are shown as (default: SHIPFR_ACTOR, else your user name), such as agent-1",
		)
		.option(
			"--agent <name>",
			"the agent profile this session works under (`shipfr agent list`; default: SHIPFR_AGENT); every write it makes names it",
		)
		.action(async (_options: unknown, command: Command) => {
			if (wantsJson(cli.io.argv)) {
				return cli.usage("mcp start speaks MCP on stdout and takes no --json.");
			}
			if (command.optsWithGlobals<{ project?: string }>().project !== undefined) {
				return cli.usage(
					"mcp start takes no --project: it serves the folder it runs in, and each tool takes a project.",
				);
			}
			const options = command.optsWithGlobals<ClaimOptions & { agent?: string }>();
			// SHIPFR_AGENT names the profile when --agent doesn't, so a shared .mcp.json names none (ADR 0015).
			const envAgent = cli.io.env.SHIPFR_AGENT;
			const agent =
				options.agent ?? (envAgent === undefined || envAgent === "" ? undefined : envAgent);
			const actor = cli.actorOf(options);
			if (actor === null) return cli.usage(NO_ACTOR);
			// A harness names the runner in the environment (ADR 0030); the session records it on what it starts,
			// checked before anything is served.
			const named = runnerFromEnvironment(cli.io.env);
			if (!named.ok) return cli.usage(named.message);
			const runner = named.runner;
			// The profile is looked up before anything is served (ADR 0014): an unknown one is a usage error. With no data
			// folder it can't be: the server starts, and each of its tools says why nothing works (`refused`).
			if (agent !== undefined && cli.io.refused === undefined) {
				const found = await cli.io.api.showAgent({ name: agent });
				if (!found.ok) {
					if (found.error.code !== "not_found.agent") return cli.fail(cli.ran, found.error);
					return cli.fail(cli.ran, {
						code: "invalid_input",
						message: `${options.agent === undefined ? `SHIPFR_AGENT=${agent}` : `--agent ${agent}`} names no agent profile, so MCP was not started.`,
						hint: found.error.hint ?? "Run `shipfr agent list`.",
						details: {
							field: "agent",
							value: agent,
							agents: found.error.details?.agents ?? [],
						},
					});
				}
			}
			const outcome = await cli.io.mcp.serve({
				actor,
				...(agent === undefined ? {} : { agent }),
				...(runner === null ? {} : { runner }),
				...(cli.readOnly === null ? {} : { read_only: true }),
			});
			if (!outcome.ok) return cli.fail(cli.ran, outcome.error);
			cli.exitCode = EXIT_OK;
		});
}

/** A TCP port from 1 to 65535, written as plain digits. */
function parsePort(text: string): number | undefined {
	if (!/^\d{1,5}$/.test(text)) return undefined;
	const port = Number(text);
	return port >= 1 && port <= 65535 ? port : undefined;
}
