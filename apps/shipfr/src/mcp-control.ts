import { randomBytes, randomUUIDv7 } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import type {
	LogSink,
	McpControl,
	McpDoctor,
	McpDoctorInput,
	McpSetup,
	McpSetupInput,
	Outcome,
} from "@shipfr/contracts";
import { runMcpServer, stdioTransport } from "@shipfr/mcp";
import type { McpApi } from "./mcp-api.ts";

export interface McpControlDeps {
	/** The process's standard input and output: the protocol, and nothing else, goes over them. */
	readonly stdio?: { readonly input: Readable; readonly output: Writable };
	readonly cwd: string;
	readonly version: string;
	/** The api a session calls: with `readOnly`, one that carries the service's read token (ADR 0035). */
	readonly api: (readOnly: boolean, actor: string) => McpApi;
	/** The funnel for MCP's lines to its client's stderr (ADR 0033). */
	readonly log: LogSink;
	/** Hands the funnel a credential this process holds (the session's claim token), so no line shows it. */
	readonly hold?: (credential: string) => void;
	/** The OS user's name: who answered a form the client showed (ADR 0029, call 3), as the service would stamp it. */
	readonly user?: string;
	readonly onShutdownSignal?: (stop: () => void) => void;
	/** `mcp setup` and `mcp doctor`, wired by the app (`mcp-setup.ts`, `mcp-doctor.ts`). */
	readonly setup: (input: McpSetupInput) => Promise<Outcome<McpSetup>>;
	readonly doctor: (input: McpDoctorInput) => Promise<Outcome<McpDoctor>>;
}

/** `shipfr mcp start`: MCP on stdio until the client closes it or a signal stops it. */
export function createMcpControl(deps: McpControlDeps): McpControl {
	return {
		async serve({ actor, agent, runner, read_only }) {
			if (deps.stdio === undefined) {
				return {
					ok: false,
					error: { code: "internal", message: "This shipfr can't serve MCP: it has no stdio." },
				};
			}
			const readOnly = read_only === true;
			const { api, ensure, serviceVersion } = deps.api(readOnly, actor);
			// This session's claim token: random, held in this process only, never shown to the agent (SHIP-41). A
			// read-only session makes none (ADR 0035): the service refuses every claim it could hold.
			const token = readOnly ? "" : randomBytes(32).toString("base64url");
			if (!readOnly) deps.hold?.(token);
			// This session's ID (ADR 0014): not a secret, shown in results and events, so it is logged.
			const session = randomUUIDv7();
			deps.log(
				"mcp",
				`session ${session}${agent === undefined ? "" : `, agent ${agent}`}, actor ${actor}${readOnly ? ", read-only" : ""}.`,
			);
			const server = runMcpServer({
				api,
				cwd: deps.cwd,
				version: deps.version,
				holder: { token, actor, session, ...(agent === undefined ? {} : { agent }) },
				...(runner === undefined ? {} : { runner }),
				serviceVersion,
				access: readOnly ? "read" : "write",
				...(deps.user === undefined ? {} : { user: deps.user }),
				log: deps.log,
				transport: stdioTransport(deps.stdio.input, deps.stdio.output),
				// The transport's errors can quote what the client sent (JSON that isn't a message): the funnel says the error.
				onError: (error) => deps.log("mcp", "", error),
			});
			deps.onShutdownSignal?.(() => {
				void server.close();
			});
			// Start the service now, so it runs as soon as an agent connects; calls start it again if it goes.
			void ensure().then((outcome) => {
				if (!outcome.ok) deps.log("mcp", `${outcome.error.message} (${outcome.error.code})`);
			});
			await server.closed;
			return { ok: true, value: null, warnings: [] };
		},
		setup: (input) => deps.setup(input),
		doctor: (input) => deps.doctor(input),
	};
}
