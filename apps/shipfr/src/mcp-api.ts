import { createServiceClient, neverSent } from "@shipfr/client";
import type { Outcome, ServiceControl, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import type { ServiceFiles } from "@shipfr/store";

export interface McpApiDeps {
	readonly files: ServiceFiles;
	readonly version: string;
	/** Starts the service in the background when none runs (`shipfr service start`). */
	readonly control: ServiceControl;
	/** One line for stderr, such as the service this MCP server started. */
	readonly log: (line: string) => void;
}

export interface McpApi {
	/** `ShipfrApi` that always goes through the local service, never in-process. */
	readonly api: ShipfrApi;
	/** Makes sure a service of this version runs, starting one when none does. */
	ensure(): Promise<Outcome<null>>;
}

/**
 * What MCP calls: every method goes through the one local service (doc-3), so however many agents connect there
 * is one write authority. Each call reads the service's record; with none, or a stale one, it starts the service
 * first. A call that never reached the service (it exited between the read and the send) starts it and is sent
 * once more; one that was sent and lost its answer is reported and never sent again, since it may have applied.
 */
export function mcpApi(deps: McpApiDeps): McpApi {
	let starting: Promise<Outcome<null>> | undefined;

	const start = (): Promise<Outcome<null>> => {
		starting ??= (async (): Promise<Outcome<null>> => {
			const started = await deps.control.start({});
			if (!started.ok) return started;
			const { status } = started.value;
			if (started.value.outcome === "started") {
				deps.log(
					`shipfr mcp: started the ShipFR service at ${status.address} (pid ${status.pid}).`,
				);
			}
			return { ok: true, value: null, warnings: [] };
		})().finally(() => {
			starting = undefined;
		});
		return starting;
	};

	/** The client for the running service, starting it when none runs. */
	const client = async (): Promise<Outcome<ShipfrApi>> => {
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const { record, lock, lockDead } = await deps.files.read();
			if (record !== null && lock !== null && !lockDead && lock.session === record.session) {
				if (record.version !== deps.version) return mismatch(record.version, deps.version);
				return {
					ok: true,
					value: createServiceClient({ address: record.address, token: record.token }),
					warnings: [],
				};
			}
			if (attempt === 1) break;
			const started = await start();
			if (!started.ok) return started;
		}
		return failure(
			"service.unavailable",
			"The ShipFR service was started but its record can't be read.",
			"Run `shipfr service status`.",
		);
	};

	const through =
		<K extends keyof ShipfrApi>(method: K) =>
		async (...args: Parameters<ShipfrApi[K]>): Promise<Awaited<ReturnType<ShipfrApi[K]>>> => {
			type Result = Awaited<ReturnType<ShipfrApi[K]>>;
			const run = (api: ShipfrApi): Promise<Result> =>
				(api[method] as (...a: Parameters<ShipfrApi[K]>) => Promise<Result>)(...args);
			let outcome: Outcome<unknown> | undefined;
			for (let attempt = 0; attempt < 2; attempt += 1) {
				const api = await client();
				if (!api.ok) return api as Result;
				outcome = await run(api.value);
				// Nothing was listening: the service went away since its record was read. Nothing happened, so
				// start it again and send the call once more.
				if (!neverSent(outcome)) return outcome as Result;
			}
			return outcome as Result;
		};

	return {
		api: {
			addProject: through("addProject"),
			relocateProject: through("relocateProject"),
			listProjects: through("listProjects"),
			showProject: through("showProject"),
			workspace: through("workspace"),
			listIssues: through("listIssues"),
			showIssue: through("showIssue"),
			editIssue: through("editIssue"),
			createIssue: through("createIssue"),
		},
		async ensure() {
			const api = await client();
			return api.ok ? { ok: true, value: null, warnings: [] } : api;
		},
	};
}

function mismatch(running: string, mine: string): Outcome<never> {
	return {
		ok: false,
		error: {
			code: "service.version_mismatch",
			message: `The running ShipFR service is version ${running} and this shipfr is ${mine}, so the call was not sent. Nothing was written.`,
			hint: "Run `shipfr service stop`; the next call starts the service of this version.",
			details: { service_version: running, version: mine },
		},
	};
}

function failure(code: ShipfrError["code"], message: string, hint: string): Outcome<never> {
	return { ok: false, error: { code, message, hint } };
}
