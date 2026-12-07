import { randomBytes, randomUUIDv7 } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import type {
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
	readonly api: () => McpApi;
	readonly log: (line: string) => void;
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
		async serve({ actor, agent, runner }) {
			if (deps.stdio === undefined) {
				return {
					ok: false,
					error: { code: "internal", message: "This shipfr can't serve MCP: it has no stdio." },
				};
			}
			const { api, ensure, serviceVersion } = deps.api();
			// This session's claim token: random, held in this process only, never shown to the agent (SHIP-41).
			const token = randomBytes(32).toString("base64url");
			// This session's ID (ADR 0014): not a secret, shown in results and events, so it is logged.
			const session = randomUUIDv7();
			deps.log(
				`shipfr mcp: session ${session}${agent === undefined ? "" : `, agent ${agent}`}, actor ${actor}.`,
			);
			const server = runMcpServer({
				api,
				cwd: deps.cwd,
				version: deps.version,
				holder: { token, actor, session, ...(agent === undefined ? {} : { agent }) },
				...(runner === undefined ? {} : { runner }),
				serviceVersion,
				...(deps.user === undefined ? {} : { user: deps.user }),
				log: deps.log,
				transport: stdioTransport(deps.stdio.input, deps.stdio.output),
				onError: (error) => deps.log(`shipfr mcp: ${error.message}`),
			});
			deps.onShutdownSignal?.(() => {
				void server.close();
			});
			// Start the service now, so it runs as soon as an agent connects; calls start it again if it goes.
			void ensure().then((outcome) => {
				if (!outcome.ok) deps.log(`shipfr mcp: ${outcome.error.message} (${outcome.error.code})`);
			});
			await server.closed;
			return { ok: true, value: null, warnings: [] };
		},
		setup: (input) => deps.setup(input),
		doctor: (input) => deps.doctor(input),
	};
}
