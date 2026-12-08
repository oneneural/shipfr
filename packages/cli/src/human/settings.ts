import {
	LIMIT_SPECS,
	type LimitName,
	type SettingEntry,
	type SettingsSet,
	type SettingsShow,
} from "@shipfr/contracts";
import { columns, type HumanContext, tilde } from "./format.ts";

/** `1,048,576 (1 MiB)` or `500`: a setting's value as `settings show` prints it. */
function valueText(entry: Pick<SettingEntry, "unit">, value: number): string {
	const grouped = String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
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

export function settingsShow(show: SettingsShow, ctx: HumanContext): string {
	const { style } = ctx;
	const rows = show.entries.map((entry) => [
		entry.name,
		valueText(entry, entry.value),
		entry.is_default ? style.dim("default") : style.ok("set"),
		style.dim(`${valueText(entry, entry.min)} to ${valueText(entry, entry.max)}`),
	]);
	return `${columns([["Setting", "Value", "", "Bounds"], ...rows]).join("\n")}\n${style.dim(`In ${tilde(show.path, ctx.home)}. Change one with \`shipfr settings set <name> <value>\`.`)}\n`;
}

export function settingsSet(set: SettingsSet, ctx: HumanContext): string {
	const limit = set.name.slice("limits.".length) as LimitName;
	const unit = LIMIT_SPECS[limit];
	const before = set.previous.limits[limit];
	const now = set.settings.limits[limit];
	const changed =
		before === now
			? `${set.name} stays ${valueText(unit, now)}.`
			: `${ctx.style.ok("Set")} ${set.name} to ${valueText(unit, now)} (was ${valueText(unit, before)}).`;
	// A restart it needs is the warning service.restart_needed, which the CLI prints after this.
	return `${changed}\n`;
}
