import type { ServiceStart, ServiceStatus, ServiceStop, WebOpen } from "@shipfr/contracts";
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
	if (open.opened)
		return `${started}${ctx.style.ok("Opened")} ShipFR${project} in your browser at ${open.address}/.\n`;
	return `${started}Open this link in your browser to sign in to ShipFR${project}. It works once, within 60 s:\n${open.url}\n`;
}

export function serviceStart({ outcome, status }: ServiceStart, ctx: HumanContext): string {
	const where = `${status.address ?? "?"} (pid ${status.pid ?? "?"})`;
	return outcome === "started"
		? `${ctx.style.ok("Started")} the ShipFR service at ${where}.\nCommands now go through it; \`shipfr service stop\` stops it.\n`
		: `The ShipFR service is already running at ${where}. Nothing changed.\n`;
}

export function serviceStatus(status: ServiceStatus, ctx: HumanContext): string {
	const { style } = ctx;
	if (!status.running) {
		const stale = status.stale
			? `\n${style.dim("A stopped service left files behind; the next `shipfr service start` or `stop` removes them.")}`
			: "";
		return `The ShipFR service is not running. Commands run in-process.${stale}\n`;
	}
	return `${labelled(
		[
			["Status", style.ok("running")],
			["Address", status.address ?? "-"],
			["PID", String(status.pid ?? "-")],
			["Version", status.version ?? "-"],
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
function duration(seconds: number): string {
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
