import type {
	ServiceSet,
	ServiceSettings,
	ServiceStart,
	ServiceStatus,
	ServiceStop,
	WebOpen,
} from "@shipfr/contracts";
import { type HumanContext, labelled, tilde } from "./format.ts";

// Human output of `open` and the service commands.

export function webOpen(open: WebOpen, ctx: HumanContext): string {
	const project =
		open.project === null
			? ""
			: ` (${open.project.name ?? open.project.key ?? open.project.uid}${open.project.key === null || open.project.name === null ? "" : `, ${open.project.key}`})`;
	const started = open.started
		? `${ctx.style.ok("Started")} the ShipFR service at ${open.address}.\n`
		: "";
	const network =
		open.network_urls.length === 0
			? ""
			: `From another machine on your network:\n${open.network_urls.join("\n")}\n`;
	if (open.opened)
		return `${started}${ctx.style.ok("Opened")} ShipFR${project} in your browser at ${open.address}/.\n${network}`;
	if (open.network_urls.length === 0) {
		return `${started}Open ShipFR${project} in your browser at:\n${open.url}\n`;
	}
	return `${started}Open ShipFR${project} in a browser at:\nOn this machine:\n${open.url}\n${network}`;
}

/** `port 50445, network on`: the settings as `service status` and `service set` show them. */
function settingsText(settings: ServiceSettings): string {
	return `port ${settings.port ?? "auto"}, network ${settings.network ? "on" : "off"}`;
}

/** No setting saved: the service picks a port and listens on 127.0.0.1 only, as `status` then shows nothing more. */
function isDefault(settings: ServiceSettings): boolean {
	return settings.port === null && !settings.network;
}

export function serviceSet(set: ServiceSet, ctx: HumanContext): string {
	const changed =
		set.previous.port === set.settings.port && set.previous.network === set.settings.network
			? "The service's settings stay"
			: `${ctx.style.ok("Saved")} the service's settings`;
	const restart = set.restart_needed
		? "The running service uses them once it restarts.\n"
		: "The next start uses them.\n";
	return `${changed}: ${settingsText(set.settings)}.\n${restart}`;
}

export function serviceStart(
	{ outcome, status, replaced }: ServiceStart,
	ctx: HumanContext,
): string {
	const where = `${status.address ?? "?"} (pid ${status.pid ?? "?"})`;
	if (outcome === "started") {
		return `${ctx.style.ok("Started")} the ShipFR service at ${where}.\nCommands now go through it; \`shipfr service stop\` stops it.\n`;
	}
	if (outcome === "restarted") {
		return `${ctx.style.ok("Restarted")} the ShipFR service at ${where}: version ${status.version ?? "?"} replaced ${replaced?.version ?? "?"}.\n`;
	}
	return `The ShipFR service is already running at ${where}, version ${versions(status)}. Nothing changed.\n`;
}

/** `0.13.0`, or `0.13.0 (this shipfr is 0.14.0)` where the two differ (SHIP-417). */
function versions({ version, shipfr }: ServiceStatus): string {
	const running = version ?? "-";
	return shipfr === undefined || shipfr.version === version
		? running
		: `${running} (this shipfr is ${shipfr.version})`;
}

export function serviceStatus(status: ServiceStatus, ctx: HumanContext): string {
	const { style } = ctx;
	if (!status.running) {
		const stale = status.stale
			? `\n${style.dim("A stopped service left files behind; the next `shipfr service start` or `stop` removes them.")}`
			: "";
		const saved = isDefault(status.settings)
			? ""
			: `${labelled([["Settings", settingsText(status.settings)]], style).join("\n")}\n`;
		return `The ShipFR service is not running. Commands run in-process.${stale}\n${saved}`;
	}
	const network = status.network ?? [];
	return `${labelled(
		[
			["Status", style.ok("running")],
			["Address", status.address ?? "-"],
			...network.map((address): [string, string] => ["Network", address]),
			...(isDefault(status.settings)
				? []
				: [["Settings", settingsText(status.settings)] as [string, string]]),
			...(status.owner_check === null
				? []
				: [
						[
							"Owner check",
							status.owner_check === "enforced"
								? "enforced"
								: style.warning("unavailable: another user on this machine can reach this service"),
						] as [string, string],
					]),
			["PID", String(status.pid ?? "-")],
			["Version", versions(status)],
			// The HTTP API it serves (ADR 0035); a service from before then doesn't say.
			...(status.api_version === null ? [] : [["API", status.api_version] as [string, string]]),
			[
				"Started",
				`${status.started_at ?? "-"}${status.uptime_seconds === null ? "" : ` (up ${duration(status.uptime_seconds)})`}`,
			],
			["Requests", String(status.requests ?? 0)],
			["Data folder", tilde(status.data_folder, ctx.home)],
		],
		style,
	).join("\n")}\n`;
}

export function serviceStop(result: ServiceStop, ctx: HumanContext): string {
	const removed = result.removed_stale
		? `\n${ctx.style.dim("Removed the files a stopped service left behind.")}`
		: "";
	return result.outcome === "stopped"
		? `${ctx.style.ok("Stopped")} the ShipFR service (pid ${result.pid ?? "?"}).${removed}\n`
		: `The ShipFR service is not running. Nothing to stop.${removed}\n`;
}

/** `3d 4h`, `2h 5m`, `5m 3s` or `12s`: the two largest units. */
export function duration(seconds: number): string {
	const units: [string, number][] = [
		["d", 86_400],
		["h", 3_600],
		["m", 60],
		["s", 1],
	];
	const parts: string[] = [];
	let rest = Math.max(0, Math.floor(seconds));
	for (const [unit, size] of units) {
		const n = Math.floor(rest / size);
		rest -= n * size;
		if (n > 0 || (parts.length > 0 && parts.length < 2)) parts.push(`${n}${unit}`);
		if (parts.length === 2) break;
	}
	return parts.length === 0 ? "0s" : parts.join(" ");
}
