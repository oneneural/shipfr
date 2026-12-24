import {
	DIAGNOSTICS_SECTIONS,
	type DiagnosticsBundle,
	type DiagnosticsProject,
	type DiagnosticsSection,
	type DiagnosticsSectionSummary,
	type DiagnosticsWritten,
	SECRET_PATTERN_LABELS,
	SECRET_PATTERNS,
} from "@shipfr/contracts";
import { count, type HumanContext, labelled, tilde } from "./format.ts";
import { duration } from "./service.ts";

// Human output of `shipfr diagnostics` (ADR 0033, SHIP-346.6): each section of the file with a one-line summary, then
// where it is and that nothing was sent.

/** Each section's one-line summary, in the file's order: what `--json` gives as `sections`. */
export function diagnosticsSections(bundle: DiagnosticsBundle): DiagnosticsSectionSummary[] {
	const summary: Record<DiagnosticsSection, string> = {
		shipfr: `${bundle.shipfr.version}, Node ${bundle.shipfr.node}, ${bundle.shipfr.platform} ${bundle.shipfr.arch}, ${bundle.shipfr.install === "package" ? "installed package" : "checkout build"}`,
		settings: settingsLine(bundle),
		data_folder: dataFolderLine(bundle),
		service: serviceLine(bundle),
		projects: projectsLine(bundle.projects),
		log: logLine(bundle),
		redactions: redactionsLine(bundle),
	};
	return DIAGNOSTICS_SECTIONS.map((name) => ({ name, summary: summary[name] }));
}

/**
 * Whether a file's mode says who can read it on `platform`. Windows keeps none (Node reads back 0666 for every writable
 * file): an access list decides there, which the bundle doesn't hold and `doctor` reads (ADR 0036, SHIP-364.29).
 */
function modesTell(platform: string): boolean {
	return platform !== "win32";
}

/**
 * `shipfr diagnostics`: the file's sections, where it went, and that nothing was sent. The file is 0600, so it is said
 * to be readable only by the user where `platform` has modes.
 */
export function diagnosticsWritten(
	written: DiagnosticsWritten,
	platform: string,
	ctx: HumanContext,
): string {
	const { style } = ctx;
	const where = written.path === "-" ? "standard output" : tilde(written.path, ctx.home);
	return [
		style.bold(
			written.path === "-"
				? "Wrote the diagnostics to standard output:"
				: `Wrote the diagnostics to ${where}${modesTell(platform) ? " (readable only by you)" : ""}:`,
		),
		"",
		...labelled(
			written.sections.map(({ name, summary }) => [name, summary] as const),
			style,
		).map((line) => `  ${line}`),
		"",
		`Nothing was sent. Read it before you share it: ${where}`,
		"",
	].join("\n");
}

function settingsLine({ settings }: DiagnosticsBundle): string {
	const { port, network } = settings.service;
	const service = `service ${port === null ? "on a port chosen at each start" : `on port ${port}`}, ${network ? "on the local network too" : "127.0.0.1 only"}`;
	const set = (value: unknown): string => (value === null ? "defaults" : "set in config.json");
	const parts = [service, `limits ${set(settings.limits)}`, `retention ${set(settings.retention)}`];
	return settings.readable
		? parts.join("; ")
		: `config.json can't be read, so these are the defaults: ${parts.join("; ")}`;
}

function dataFolderLine({ data_folder: folder, shipfr }: DiagnosticsBundle): string {
	if (!folder.exists) return `${folder.path} doesn't exist yet`;
	const present = folder.files.filter((file) => file.kind !== null);
	const links = folder.files.filter((file) => file.credential && file.kind === "link");
	const open = folder.files.filter(
		(file) =>
			file.credential &&
			file.kind !== null &&
			file.kind !== "link" &&
			(file.owned === false ||
				(file.mode !== null && (Number.parseInt(file.mode, 8) & 0o077) !== 0)),
	);
	const linked = links.map((file) => `${file.name} is a link, not a file`);
	const { runtime, index, activity } = folder.schemas;
	const schema = (name: string, version: number | null): string =>
		`${name} ${version === null ? "none" : `schema ${version}`}`;
	return [
		`${folder.path}: ${present.length} of ${count(folder.files.length, "known file")}`,
		`${schema("runtime", runtime)}, ${schema("index", index)}, ${schema("activity", activity)}`,
		...(modesTell(shipfr.platform)
			? open.length === 0 && links.length === 0
				? ["credentials readable only by you"]
				: [
						...(open.length === 0
							? []
							: [
									`not private: ${open.map((file) => `${file.name} ${file.mode ?? ""}${file.owned === false ? " (another user's)" : ""}`).join(", ")}`,
								]),
						...linked,
					]
			: ["file modes say nothing on Windows: `shipfr doctor` checks who can read it", ...linked]),
	].join("; ");
}

function serviceLine({ service }: DiagnosticsBundle): string {
	if (!service.running)
		return service.stale ? "not running (a stopped service's files are left)" : "not running";
	return [
		`running ${service.version ?? "?"}${service.port === null ? "" : ` on port ${service.port}`}`,
		service.network === true ? "on the local network too" : "127.0.0.1 only",
		`owner check ${service.owner_check ?? "unknown"}`,
		...(service.uptime_seconds === null ? [] : [`up ${duration(service.uptime_seconds)}`]),
	].join(", ");
}

function projectsLine(projects: readonly DiagnosticsProject[]): string {
	if (projects.length === 0) return "none registered";
	const one = (project: DiagnosticsProject): string => {
		const name = project.key ?? project.uid;
		if (project.state === "missing") return `${name} (missing)`;
		const codes = project.diagnostics.reduce((sum, d) => sum + d.count, 0);
		return `${name} (${count(project.records.issues ?? 0, "issue")}, ${count(codes, "diagnostic")}, index ${project.index})`;
	};
	return `${projects.length}: ${projects.map(one).join(", ")}`;
}

function logLine({ log }: DiagnosticsBundle): string {
	if (!log.present) return "no service log";
	return `the last ${count(log.lines.length, "line")}${log.omitted > 0 ? `, ${count(log.omitted, "line")} before left out` : ""}`;
}

function redactionsLine({ redactions }: DiagnosticsBundle): string {
	const found = SECRET_PATTERNS.flatMap((pattern) => {
		const n = redactions[pattern];
		return n === undefined ? [] : [`${SECRET_PATTERN_LABELS[pattern]} ${n}`];
	});
	const total = SECRET_PATTERNS.reduce((sum, pattern) => sum + (redactions[pattern] ?? 0), 0);
	return total === 0
		? "no secret found"
		: `${count(total, "secret")} kept out: ${found.join(", ")}`;
}
