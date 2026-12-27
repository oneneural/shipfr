import {
	ACTIVITY_KINDS,
	DEFAULT_LIMITS,
	DEFAULT_RETENTION,
	type Diagnostic,
	LIMIT_NAMES,
	LIMIT_SPECS,
	type LimitExceededDetails,
	type LimitName,
	type Limits,
	type Outcome,
	RETENTION_NAMES,
	RETENTION_SPECS,
	type RetentionName,
	type RetentionSet,
	SETTING_NAMES,
	type SettingEntry,
	type SettingName,
	type Settings,
	type SettingsSet,
	type SettingsSetInput,
	type SettingsShow,
	type SettingValue,
	type ShipfrError,
} from "@shipfr/contracts";
import { publish } from "./events.ts";
import { LINK_OUT_WAYS_ON } from "./link-out.ts";
import { failure, success } from "./outcome.ts";
import type { LinkOut } from "./ports.ts";
import { type ContentReader, PortFailure, type Ports, type RetentionValue } from "./ports.ts";
import { retentionValue } from "./retention.ts";

// Size limits (ADR 0033, SHIP-107): one refusal, `limit.exceeded`, for every write and operation over a limit, and the
// settings commands that change them.

/** The limits in effect: the ports' source, or every default when there is none (tests). */
export function limitsOf(ports: Pick<Ports, "limits">): Limits {
	return ports.limits?.current() ?? DEFAULT_LIMITS;
}

/** The limits the content store reads by: its source, or every default when it has none (tests). */
export function contentLimits(content: Pick<ContentReader, "limits">): Limits {
	return content.limits?.current() ?? DEFAULT_LIMITS;
}

/** `limits.document_bytes` as the content store reads files by it. */
export function documentBytes(content: Pick<ContentReader, "limits">): number {
	return contentLimits(content).document_bytes;
}

/** A whole number with a comma every three digits: `1,310,720`. */
export function grouped(value: number): string {
	return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** `1,310,720 bytes` or `600 issues`: a size or a count, as a refusal says it. */
function amount(limit: LimitName, value: number): string {
	return LIMIT_SPECS[limit].unit === "bytes"
		? `${grouped(value)} ${value === 1 ? "byte" : "bytes"}`
		: `${grouped(value)} ${value === 1 ? "issue" : "issues"}`;
}

/**
 * `limit.exceeded` (ADR 0033): `subject` is what would be too large, as the message opens (`ATL-42's body`), and
 * `size` what was asked. The message names the limit and its value; the hint how to raise it.
 */
export function limitExceededError(
	limit: LimitName,
	max: number,
	size: number,
	subject: string,
	path?: string,
): ShipfrError {
	const would = LIMIT_SPECS[limit].unit === "bytes" ? "would be" : "would change";
	const details: LimitExceededDetails = {
		limit,
		max,
		size,
		...(path === undefined ? {} : { path }),
	};
	return {
		code: "limit.exceeded",
		message: `${subject} ${would} ${amount(limit, size)}, more than ${limit} (${grouped(max)}), so nothing was written.`,
		hint: `Raise it with shipfr settings set limits.${limit} <${LIMIT_SPECS[limit].unit === "bytes" ? "size" : "count"}>.`,
		details: { ...details },
	};
}

/** `limitExceededError` as an outcome. */
export function limitExceeded<T>(
	limit: LimitName,
	max: number,
	size: number,
	subject: string,
	path?: string,
): Outcome<T> {
	return { ok: false, error: limitExceededError(limit, max, size, subject, path) };
}

/** `limitExceededError` as a port's failure, for an adapter that finds the size only as it writes. */
export function limitFailure(
	limit: LimitName,
	max: number,
	size: number,
	subject: string,
	path?: string,
): PortFailure {
	return new PortFailure(limitExceededError(limit, max, size, subject, path));
}

/**
 * Why a read skipped a file over `document_bytes`, as its message says it: `it is larger than document_bytes
 * (1,048,576 bytes)`. The skip keeps its code; this names the limit.
 */
export function overLimitReason(limit: LimitName, max: number): string {
	return `it is larger than ${limit} (${amount(limit, max)})`;
}

/** The details a skip over a limit gains (ADR 0033): the limit, its value and the file's size. */
export function overLimitDetails(
	limit: LimitName,
	max: number,
	size: number,
	path?: string,
): LimitExceededDetails {
	return { limit, max, size, ...(path === undefined ? {} : { path }) };
}

/** A `file.unreadable` diagnostic for a read, with the limit's details when the file is over one. */
export function unreadableDiagnostic(
	file: string,
	read: {
		readonly message: string;
		readonly limit?: LimitExceededDetails;
		readonly link?: LinkOut;
	},
): Diagnostic {
	return {
		code: "file.unreadable",
		severity: "error",
		message: `${file} can't be read: ${read.message}.${read.link === undefined ? "" : ` ${LINK_OUT_WAYS_ON}`}`,
		...(read.limit === undefined ? {} : { details: read.limit }),
	};
}

const UNITS: Readonly<Record<string, number>> = {
	b: 1,
	kib: 1024,
	mib: 1024 * 1024,
	gib: 1024 * 1024 * 1024,
};

/**
 * A setting's value from what was given: a whole number, or for a size a string of bytes or with a unit (`2MiB`,
 * `512KiB`, `1GiB`, `1.5MiB` when that is a whole number of bytes). A message when it isn't one.
 */
export function settingValue(limit: LimitName, given: number | string): number | string {
	const { unit } = LIMIT_SPECS[limit];
	if (typeof given === "number") {
		return Number.isInteger(given) ? given : `${given} is not a whole number`;
	}
	const text = given.trim();
	if (/^\d+$/.test(text)) return Number(text);
	const sized = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/i.exec(text);
	const word = sized?.[2]?.toLowerCase() ?? "";
	const factor = Object.hasOwn(UNITS, word) ? UNITS[word] : undefined;
	if (unit === "bytes" && sized?.[1] !== undefined && factor !== undefined) {
		const bytes = Number(sized[1]) * factor;
		if (Number.isInteger(bytes)) return bytes;
		return `${text} is not a whole number of bytes`;
	}
	return unit === "bytes"
		? `"${given}" is not a size: give bytes, or a number with KiB, MiB or GiB (2MiB, 512KiB, 1GiB)`
		: `"${given}" is not a whole number`;
}

function settingsOf(set: {
	readonly limits: Partial<Limits>;
	readonly retention: RetentionSet;
}): Settings {
	return {
		limits: { ...DEFAULT_LIMITS, ...set.limits },
		retention: { ...DEFAULT_RETENTION, ...set.retention },
	};
}

function settingsStore(ports: Pick<Ports, "settings">): NonNullable<Ports["settings"]> {
	if (ports.settings === undefined) {
		throw new PortFailure({
			code: "internal",
			message: "This ShipFR has no settings store.",
		});
	}
	return ports.settings;
}

/** One retention setting as `settings show` lists it. */
function retentionEntry(name: RetentionName, settings: Settings, set: RetentionSet): SettingEntry {
	const spec = RETENTION_SPECS[name];
	const base = {
		name: `retention.${name}` as const,
		value: settings.retention[name],
		default: spec.default,
		is_default: set[name] === undefined,
	};
	if (spec.kind === "number") return { ...base, min: spec.min, max: spec.max, unit: spec.unit };
	if (spec.kind === "kinds")
		return { ...base, min: null, max: null, unit: "kinds", choices: ACTIVITY_KINDS };
	return { ...base, min: null, max: null, unit: "choice", choices: spec.choices };
}

/** `showSettings` (ADR 0033): every limit and retention setting with its value, default and bounds. Reads only. */
export async function showSettings(ports: Pick<Ports, "settings">): Promise<Outcome<SettingsShow>> {
	const store = settingsStore(ports);
	const set = await store.read();
	const settings = settingsOf(set);
	const limits = LIMIT_NAMES.map((name): SettingEntry => {
		const spec = LIMIT_SPECS[name];
		return {
			name: `limits.${name}`,
			value: settings.limits[name],
			default: spec.default,
			is_default: set.limits[name] === undefined,
			min: spec.min,
			max: spec.max,
			unit: spec.unit,
		};
	});
	const retention = RETENTION_NAMES.map((name) => retentionEntry(name, settings, set.retention));
	return success({ settings, entries: [...limits, ...retention], path: store.path });
}

/**
 * `setSettings` (ADR 0033): one setting to a value, or back to its default (`value` null). The name and the value are
 * checked before anything is written; `restart_needed` is true only for `limits.request_bytes` while a service runs
 * that reads another value. A write that changed the value in effect publishes `settings.changed` (ADR 0034).
 */
export async function setSettings(
	ports: Pick<Ports, "settings" | "runningService" | "events">,
	input: SettingsSetInput,
): Promise<Outcome<SettingsSet>> {
	const name = SETTING_NAMES.find((known) => known === input.name);
	if (name === undefined) {
		return failure("invalid_input", `There is no setting "${input.name}".`, {
			hint: `The settings are ${SETTING_NAMES.join(", ")}.`,
			details: { field: "name", name: input.name },
		});
	}
	if (name.startsWith("retention.")) return setRetention(ports, name, input.value);
	const limit = limitOf(name);
	const spec = LIMIT_SPECS[limit];
	let value: number | null = null;
	if (input.value !== null) {
		const parsed =
			typeof input.value === "number" || typeof input.value === "string"
				? settingValue(limit, input.value)
				: `${JSON.stringify(input.value)} is not a whole number`;
		if (typeof parsed === "string") {
			return failure("invalid_input", `${parsed}, so ${name} stays as it is.`, {
				hint: `Give a whole number from ${grouped(spec.min)} to ${grouped(spec.max)}${spec.unit === "bytes" ? " bytes, or a size such as 2MiB" : ""}.`,
				details: { field: "value", name, min: spec.min, max: spec.max },
			});
		}
		if (parsed < spec.min || parsed > spec.max) {
			return failure(
				"invalid_input",
				`${name} takes a whole number from ${grouped(spec.min)} to ${grouped(spec.max)}, and ${grouped(parsed)} is out of that range, so nothing was written.`,
				{
					hint: `Give a value from ${amount(limit, spec.min)} to ${amount(limit, spec.max)}.`,
					details: { field: "value", name, min: spec.min, max: spec.max, value: parsed },
				},
			);
		}
		value = parsed;
	}
	const store = settingsStore(ports);
	const before = await store.read();
	const written = await store.setLimit(limit, value);
	const previous = settingsOf({ limits: written.previous, retention: before.retention });
	const settings = settingsOf({ limits: written.next, retention: before.retention });
	const running = limit === "request_bytes" ? await ports.runningService?.() : null;
	const restart =
		running !== undefined &&
		running !== null &&
		running.request_bytes !== settings.limits.request_bytes;
	const warnings: Diagnostic[] = restart
		? [
				{
					code: "service.restart_needed",
					severity: "warning",
					message:
						"The running service keeps its request body limit until it restarts: run `shipfr service stop`, and the next command, `shipfr open` or `shipfr service start` starts it with this one.",
				},
			]
		: [];
	changed(ports, name, previous, settings);
	return success({ name, previous, settings, restart_needed: restart }, warnings);
}

/** A setting's value in effect, as `settings show` lists it. */
function settingValueOf(settings: Settings, name: SettingName): SettingValue {
	return name.startsWith("retention.")
		? settings.retention[name.slice("retention.".length) as RetentionName]
		: settings.limits[limitOf(name)];
}

/** Tells the clients that a setting's value in effect changed (ADR 0034); a write that left it as it was tells none. */
function changed(
	ports: Pick<Ports, "events">,
	name: SettingName,
	before: Settings,
	after: Settings,
): void {
	const previous = settingValueOf(before, name);
	const value = settingValueOf(after, name);
	if (JSON.stringify(previous) === JSON.stringify(value)) return;
	publish(ports.events, {
		kind: "settings.changed",
		origin: "shipfr",
		project: null,
		issue: null,
		revision: null,
		fields: null,
		name,
		previous,
		value,
	});
}

/** `setSettings` for `retention.<name>`: the value checked by its kind and bounds, then written. */
async function setRetention(
	ports: Pick<Ports, "settings" | "events">,
	name: SettingName,
	given: SettingsSetInput["value"],
): Promise<Outcome<SettingsSet>> {
	const key = name.slice("retention.".length) as RetentionName;
	const spec = RETENTION_SPECS[key];
	let value: RetentionValue | null = null;
	if (given !== null) {
		const parsed = retentionValue(key, given);
		const hint =
			spec.kind === "number"
				? `Give a whole number of ${spec.unit} from ${grouped(spec.min)} to ${grouped(spec.max)}.`
				: spec.kind === "choice"
					? `Give ${spec.choices.join(" or ")}.`
					: `Give kinds separated by commas, from ${ACTIVITY_KINDS.join(", ")}.`;
		if (!parsed.ok) {
			return failure("invalid_input", `${parsed.message}, so ${name} stays as it is.`, {
				hint,
				details: { field: "value", name },
			});
		}
		const chosen = parsed.value;
		if (
			spec.kind === "number" &&
			typeof chosen === "number" &&
			(chosen < spec.min || chosen > spec.max)
		) {
			return failure(
				"invalid_input",
				`${name} takes a whole number from ${grouped(spec.min)} to ${grouped(spec.max)}, and ${grouped(chosen)} is out of that range, so nothing was written.`,
				{ hint, details: { field: "value", name, min: spec.min, max: spec.max, value: chosen } },
			);
		}
		value = chosen;
	}
	const store = settingsStore(ports);
	const before = await store.read();
	const written = await store.setRetention(key, value);
	const previous = settingsOf({ limits: before.limits, retention: written.previous });
	const settings = settingsOf({ limits: before.limits, retention: written.next });
	changed(ports, name, previous, settings);
	return success({ name, previous, settings, restart_needed: false });
}

function limitOf(name: SettingName): LimitName {
	return name.slice("limits.".length) as LimitName;
}
