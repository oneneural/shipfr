import type { SettingEntry, SettingsSet, SettingsShow, SettingValue } from "@shipfr/contracts";
import { columns, type HumanContext, tilde } from "./format.ts";

/**
 * A setting's value as `settings show` prints it: `1,048,576 (1 MiB)`, `500`, `90 days`, `refuse`, a list of kinds,
 * or `every kind` and `kept for ever` for none.
 */
function valueText(entry: Pick<SettingEntry, "unit" | "name">, value: SettingValue): string {
	if (value === null) return entry.unit === "kinds" ? "every kind" : "kept for ever";
	if (typeof value === "string") return value;
	if (typeof value !== "number") return value.join(", ");
	const grouped = String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
	if (entry.unit === "days") {
		return value === 0 && entry.name === "retention.activity_days"
			? "0 (off)"
			: `${grouped} ${value === 1 ? "day" : "days"}`;
	}
	if (entry.unit !== "bytes") return grouped;
	for (const [unit, size] of [
		["GiB", 1024 ** 3],
		["MiB", 1024 ** 2],
		["KiB", 1024],
	] as const) {
		if (value >= size && value % size === 0) return `${grouped} (${value / size} ${unit})`;
	}
	return grouped;
}

/** A setting's bounds: `4,096 to 16,777,216 (16 MiB)`, the words it takes, or `activity kinds`. */
function boundsText(entry: SettingEntry): string {
	if (entry.min !== null && entry.max !== null) {
		return `${valueText(entry, entry.min)} to ${valueText(entry, entry.max)}`;
	}
	if (entry.unit === "kinds") return "activity kinds, separated by commas";
	return (entry.choices ?? []).join(" or ");
}

export function settingsShow(show: SettingsShow, ctx: HumanContext): string {
	const { style } = ctx;
	const rows = show.entries.map((entry) => [
		entry.name,
		valueText(entry, entry.value),
		entry.is_default ? style.dim("default") : style.ok("set"),
		style.dim(boundsText(entry)),
	]);
	// The CLI is always told the path; only a page's answer leaves it out (ADR 0034).
	const where = show.path === undefined ? "" : `In ${tilde(show.path, ctx.home)}. `;
	return `${columns([["Setting", "Value", "", "Bounds"], ...rows]).join("\n")}\n${style.dim(`${where}Change one with \`shipfr settings set <name> <value>\`.`)}\n`;
}

export function settingsSet(set: SettingsSet, ctx: HumanContext): string {
	const [group, key] = set.name.split(".") as ["limits" | "retention", string];
	const read = (settings: SettingsSet["settings"]): SettingValue =>
		(settings[group] as Readonly<Record<string, SettingValue>>)[key] ?? null;
	const before = read(set.previous);
	const now = read(set.settings);
	const unit = unitOf(set.name, now ?? before);
	const same = JSON.stringify(before) === JSON.stringify(now);
	const changed = same
		? `${set.name} stays ${valueText(unit, now)}.`
		: `${ctx.style.ok("Set")} ${set.name} to ${valueText(unit, now)} (was ${valueText(unit, before)}).`;
	// A restart it needs is the warning service.restart_needed, which the CLI prints after this.
	return `${changed}\n`;
}

/** What a setting counts, from its name, for printing its value. */
function unitOf(
	name: SettingsSet["name"],
	value: SettingValue,
): Pick<SettingEntry, "unit" | "name"> {
	if (name === "retention.activity_kinds") return { name, unit: "kinds" };
	if (name === "retention.transcripts") return { name, unit: "choice" };
	if (name.startsWith("retention.")) {
		return { name, unit: name === "retention.activity_entries" ? "entries" : "days" };
	}
	return {
		name,
		unit: name === "limits.bulk_items" || typeof value !== "number" ? "items" : "bytes",
	};
}
