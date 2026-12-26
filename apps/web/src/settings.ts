import {
	ACTIVITY_KINDS,
	type HealthCheck,
	type HealthStatus,
	type SettingEntry,
	type SettingName,
} from "@shipfr/contracts";
import { SETTINGS_HREF } from "./commands.ts";
import { isHiddenPath } from "./state.ts";

/**
 * The settings screen's words and commands (ADR 0034, call 5): plain data, so the commands it offers are tested
 * against the CLI without a page. The web changes only the browser's preferences, archive and doc mounts; every other
 * setting shows the command that changes it.
 */

/**
 * The address's hash for the tools and the prompt (SHIP-420), which the Open in menu goes to. No element has it as its
 * ID: the router would scroll to one through every box around it, the app's frame included.
 */
export const OPEN_IN_SETTINGS = "open-in";

/** A project's settings, by its key or UID. */
export function projectSettingsHref(ref: string): string {
	return `${SETTINGS_HREF}/projects/${encodeURIComponent(ref)}`;
}

const KIB = 1024;
const MIB = 1024 * KIB;
const GIB = 1024 * MIB;

/** A size as the CLI takes it: `2MiB`, `512KiB`, `1GiB`, or bytes when no unit divides it. */
export function sizeArgument(bytes: number): string {
	if (bytes >= GIB && bytes % GIB === 0) return `${bytes / GIB}GiB`;
	if (bytes >= MIB && bytes % MIB === 0) return `${bytes / MIB}MiB`;
	if (bytes >= KIB && bytes % KIB === 0) return `${bytes / KIB}KiB`;
	return String(bytes);
}

/** A size as a person reads it: `2 MiB`, `512 KiB`, `1,000 bytes`. */
function sizeText(bytes: number): string {
	const argument = sizeArgument(bytes);
	const unit = /[KMG]iB$/.exec(argument)?.[0];
	return unit === undefined
		? `${bytes.toLocaleString("en-US")} bytes`
		: `${argument.slice(0, -unit.length)} ${unit}`;
}

/** What a setting's value is, in words: `1 MiB`, `90 days`, `Kept for ever`, `Every kind`. */
export function settingText(entry: Pick<SettingEntry, "name" | "value" | "unit">): string {
	const { value } = entry;
	if (value === null) {
		return entry.unit === "kinds" ? "Every kind" : "Kept for ever";
	}
	if (Array.isArray(value)) return value.join(", ");
	if (typeof value === "string") return value;
	if (typeof value !== "number") return String(value);
	switch (entry.unit) {
		case "bytes":
			return sizeText(value);
		case "days":
			if (value === 0) return "Nothing recorded";
			return value === 1 ? "1 day" : `${value.toLocaleString("en-US")} days`;
		case "entries":
			return `${value.toLocaleString("en-US")} entries`;
		default:
			return value.toLocaleString("en-US");
	}
}

/** A value as `shipfr settings set` takes it, or an example of one when the setting has none (kept for ever). */
function settingArgument(entry: Pick<SettingEntry, "value" | "unit">): string {
	const { value } = entry;
	if (value === null) {
		return entry.unit === "kinds" ? ACTIVITY_KINDS.slice(0, 2).join(",") : "30";
	}
	if (Array.isArray(value)) return value.join(",");
	if (typeof value === "number")
		return entry.unit === "bytes" ? sizeArgument(value) : String(value);
	return String(value);
}

/** The command that sets a limit or a retention setting, with its value now (or an example) to change. */
export function setSettingCommand(entry: Pick<SettingEntry, "name" | "value" | "unit">): string {
	return `shipfr settings set ${entry.name} ${settingArgument(entry)}`;
}

/** The command that puts a setting back to its default. */
export const UNSET_COMMAND = "shipfr settings unset <name>";

/** What each setting is for, in one line. */
export const SETTING_HELP: Readonly<Record<SettingName, string>> = {
	"limits.document_bytes": "The largest document ShipFR reads, writes or serves.",
	"limits.image_bytes": "The largest image a page shows.",
	"limits.asset_bytes": "The largest file an archive or a site export copies.",
	"limits.request_bytes": "The largest request body the service takes; a change needs a restart.",
	"limits.bulk_items": "The most issues one bulk edit changes.",
	"limits.import_bytes": "The largest file an import reads.",
	"retention.activity_days": "How long activity is kept; 0 records none.",
	"retention.activity_entries": "The most activity entries kept.",
	"retention.activity_kinds": "Which changes activity records.",
	"retention.evidence_days": "The age shipfr prune removes evidence at, by default.",
	"retention.executions_days": "The age shipfr prune removes finished executions at, by default.",
	"retention.transcripts": "Whether a write may name a transcript outside the project.",
};

/** The service's settings, as `shipfr service set` changes them for its next start. */
export function networkCommand(network: boolean): string {
	return network ? "shipfr service set --no-network" : "shipfr service set --network";
}

export function portCommand(port: number | null): string {
	return `shipfr service set --port ${port ?? 50445}`;
}

export const HOME_COMMAND = "shipfr home set <folder>";
export const DOCTOR_COMMAND = "shipfr doctor --all";
export const AGENT_ADD_COMMAND = "shipfr agent add <name> --client <client>";

/** A project's commands, by its key (or UID when it has none). */
export function projectCommands(ref: string): {
	readonly workflow: string;
	readonly bind: string;
	readonly relocate: string;
	readonly unregister: string;
} {
	return {
		workflow: `shipfr workflow use <workflow> --project ${ref}`,
		bind: `shipfr project bind --project ${ref}`,
		relocate: "shipfr project relocate <folder>",
		unregister: `shipfr project unregister ${ref}`,
	};
}

export function detachCommand(path: string): string {
	// A page off loopback isn't told the folder (ADR 0034): the command names its placeholder.
	return `shipfr project detach ${isHiddenPath(path) ? "<folder>" : shellWord(path)}`;
}

/** A path as one shell word: quoted when it holds anything but plain characters. */
function shellWord(text: string): string {
	return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

/** The health report's findings worth a person's time: every failure, then every warning, in the report's order. */
export function problemsOf(checks: readonly HealthCheck[]): readonly HealthCheck[] {
	return [
		...checks.filter((check) => check.status === "fail"),
		...checks.filter((check) => check.status === "warn"),
	];
}

export const HEALTH_STATUS_LABEL: Readonly<Record<HealthStatus, string>> = {
	ok: "OK",
	warn: "Warning",
	fail: "Failed",
	skipped: "Skipped",
};

/** One part of a fix: plain words, or a command to run (what the report puts in backticks). */
export type FixPart = { readonly kind: "text" | "code"; readonly text: string };

/**
 * A finding's fix as the screen shows it: a whole command (`chmod 700 …`, `shipfr …`) to copy, or words with the
 * commands they name in backticks.
 */
export function fixOf(
	fix: string,
):
	| { readonly kind: "command"; readonly command: string }
	| { readonly kind: "text"; readonly parts: readonly FixPart[] } {
	if (!fix.includes("`") && /^(shipfr|chmod) /.test(fix) && !fix.includes("; ")) {
		return { kind: "command", command: fix };
	}
	const parts: FixPart[] = [];
	fix.split("`").forEach((text, index) => {
		if (text !== "") parts.push({ kind: index % 2 === 1 ? "code" : "text", text });
	});
	return { kind: "text", parts };
}
