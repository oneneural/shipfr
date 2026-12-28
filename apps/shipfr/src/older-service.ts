import {
	API_VERSION,
	apiMinorFor,
	type Diagnostic,
	type Outcome,
	type ServiceStatus,
	type ShipfrApi,
} from "@shipfr/contracts";
import { type ServiceFit, serviceFit } from "@shipfr/core";
import type { ServiceRecord } from "@shipfr/store";

// A running service of another release (ADR 0004 and ADR 0035, SHIP-421): how it fits this ShipFR, and the words every
// client uses for an older one, so MCP, the CLI and the service commands say the same.

/** A running service as this ShipFR may use it. */
export interface RunningService {
	readonly record: ServiceRecord;
	readonly fit: ServiceFit;
	/** The API version it serves; null when it doesn't say one. */
	readonly api_version: string | null;
}

/**
 * How the service of `record` fits this release. Its record says its API version from the first release after
 * 0.13.0-beta.4; an earlier one is asked its status, which every service answers whatever the caller's version.
 */
export async function fitOf(
	record: ServiceRecord,
	version: string,
	status: () => Promise<Outcome<ServiceStatus>>,
): Promise<Outcome<RunningService>> {
	let api: string | null = record.api_version ?? null;
	// A build of this very release: it has this API, so it isn't asked.
	if (api === null && record.version === version) api = API_VERSION;
	if (api === null) {
		const asked = await status();
		if (!asked.ok) return asked;
		api = (asked.value as Partial<ServiceStatus>).api_version ?? null;
	}
	const fit = serviceFit(
		{ version, api_version: API_VERSION },
		{ version: record.version, api_version: api },
	);
	return { ok: true, value: { record, fit, api_version: api }, warnings: [] };
}

/** Whether the service's API lacks what this call needs: its method, a right answer, or a key or value it sends. */
export function lacks(
	service: Pick<RunningService, "api_version">,
	method: keyof ShipfrApi,
	input: unknown,
): boolean {
	return apiMinorFor(method, input) > Number(service.api_version?.split(".")[1] ?? 0);
}

/** Why ShipFR left an older service running rather than restart it. */
export type KeptOlder =
	/** An ordinary command, which never restarts a service. */
	| { readonly why: "command" }
	/** A read-only connection, whose token can't stop a service (ADR 0035). */
	| { readonly why: "read_only" }
	/** This process's own files are gone, so it might not be able to start another (SHIP-685). */
	| { readonly why: "upgraded_away" }
	/** Its record says no API version: agent sessions of its release refuse any other release's service. */
	| { readonly why: "earlier_release" }
	/** Not one ShipFR started in the background: a terminal or a supervisor runs it. */
	| { readonly why: "not_ours" }
	/** Live claims, by these actors. */
	| { readonly why: "claims"; readonly holders: readonly string[] }
	/** Claims can't be read, so there may be live ones. */
	| { readonly why: "claims_unreadable" }
	/** It was asked to stop, and still runs. */
	| { readonly why: "still_running" }
	/** This process restarted it once, and the older release came back: the package on disk is the older one. */
	| { readonly why: "came_back" };

const RESTART = "Run `shipfr service stop`, then `shipfr service start`, to change it.";

/** One sentence for why the older service still runs; empty when there is nothing to add. */
function whyKept(kept: KeptOlder): string {
	switch (kept.why) {
		case "command":
			return "";
		case "read_only":
			return "This read-only connection can't restart it.";
		case "upgraded_away":
			return "The ShipFR that asked was upgraded or removed since it started, so it doesn't restart the service.";
		case "earlier_release":
			return "ShipFR doesn't restart it by itself, because agent sessions of that version would be cut off.";
		case "not_ours":
			return "ShipFR didn't start it in the background, so it doesn't restart it.";
		case "claims":
			return `ShipFR doesn't restart it while an agent holds a claim (${kept.holders.join(", ")}).`;
		case "claims_unreadable":
			return "ShipFR doesn't restart it, because it can't tell whether an agent holds a claim.";
		case "still_running":
			return "ShipFR asked it to stop, to restart it, and it still runs.";
		case "came_back":
			return "ShipFR restarted it once and that version started again, so it is the one installed.";
	}
}

/** What a person can do about it. */
function howToRestart(kept: KeptOlder): string {
	switch (kept.why) {
		case "read_only":
			return "Ask the person you work with to restart it: `shipfr service stop`, then `shipfr service start`.";
		case "not_ours":
			return "Restart it where it runs: its terminal, or the program that started it.";
		case "claims":
			return "It restarts by itself once no claim is live and an agent, `shipfr open` or `shipfr service start` needs it; to change it now, run `shipfr service stop`, then `shipfr service start`.";
		case "upgraded_away":
			return "To change it, update ShipFR, then run `shipfr service stop` and `shipfr service start` in a new terminal.";
		case "came_back":
			return "Install this version again if you meant to keep it.";
		default:
			return RESTART;
	}
}

/** The warning on an answer an older service gave. */
export function olderWarning(
	service: RunningService,
	version: string,
	kept: KeptOlder,
): Diagnostic {
	return warning(
		`The running ShipFR service is older: it is version ${service.record.version} and this shipfr is ${version}.`,
		kept,
	);
}

/** The warning on a call the CLI ran itself, because the older service can't run it, or not rightly. */
export function ranHereWarning(service: RunningService, version: string): Diagnostic {
	return warning(
		`The running ShipFR service is version ${service.record.version} and this command needs a newer one (this shipfr is ${version}), so it ran in-process.`,
		{ why: "command" },
	);
}

function warning(said: string, kept: KeptOlder): Diagnostic {
	return {
		code: "service.version_mismatch",
		severity: "warning",
		message: [said, whyKept(kept), howToRestart(kept)].filter((text) => text !== "").join(" "),
	};
}

/** The refusal of a call the older service lacks, for a client that never runs one in-process. */
export function lacksCall(
	service: RunningService,
	version: string,
	method: keyof ShipfrApi,
	input: unknown,
	kept: KeptOlder,
): Outcome<never> {
	const needs = `1.${apiMinorFor(method, input)}`;
	return {
		ok: false,
		error: {
			code: "service.version_mismatch",
			message: `This needs ShipFR's API ${needs}, and the running service (version ${service.record.version}) serves ${service.api_version ?? "none"}, so the call was not sent. Nothing was written.`,
			hint: [whyKept(kept), howToRestart(kept)].filter((text) => text !== "").join(" "),
			details: {
				service_version: service.record.version,
				version,
				needs,
				supported: service.api_version,
				reason: "older_service",
			},
		},
	};
}
