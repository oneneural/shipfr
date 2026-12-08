import {
	DEFAULT_LIMITS,
	type Diagnostic,
	LIMIT_NAMES,
	LIMIT_SPECS,
	type LimitExceededDetails,
	type LimitName,
	type Limits,
	type Outcome,
	SETTING_NAMES,
	type SettingEntry,
	type SettingName,
	type Settings,
	type SettingsSet,
	type SettingsSetInput,
	type SettingsShow,
	type ShipfrError,
} from "@shipfr/contracts";
import { failure, success } from "./outcome.ts";
import { type ContentReader, PortFailure, type Ports } from "./ports.ts";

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
	read: { readonly message: string; readonly limit?: LimitExceededDetails },
): Diagnostic {
	return {
		code: "file.unreadable",
		severity: "error",
		message: `${file} can't be read: ${read.message}.`,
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
	const factor = sized?.[2] === undefined ? undefined : UNITS[sized[2].toLowerCase()];
	if (unit === "bytes" && sized?.[1] !== undefined && factor !== undefined) {
		const bytes = Number(sized[1]) * factor;
		if (Number.isInteger(bytes)) return bytes;
		return `${text} is not a whole number of bytes`;
	}
	return unit === "bytes"
		? `"${given}" is not a size: give bytes, or a number with KiB, MiB or GiB (2MiB, 512KiB, 1GiB)`
		: `"${given}" is not a whole number`;
}

function settingsOf(limits: Partial<Limits>): Settings {
	return { limits: { ...DEFAULT_LIMITS, ...limits } };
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

/** `showSettings` (ADR 0033): every limit with its value, default and bounds. Reads only. */
export async function showSettings(ports: Pick<Ports, "settings">): Promise<Outcome<SettingsShow>> {
	const store = settingsStore(ports);
	const set = await store.read();
	const settings = settingsOf(set);
	const entries = LIMIT_NAMES.map((name): SettingEntry => {
		const spec = LIMIT_SPECS[name];
		return {
			name: `limits.${name}`,
			value: settings.limits[name],
			default: spec.default,
			is_default: set[name] === undefined,
			min: spec.min,
			max: spec.max,
			unit: spec.unit,
		};
	});
	return success({ settings, entries, path: store.path });
}

/**
 * `setSettings` (ADR 0033): one setting to a value, or back to its default (`value` null). The name and the value are
 * checked before anything is written; `restart_needed` is true only for `limits.request_bytes` while a service runs
 * that reads another value.
 */
export async function setSettings(
	ports: Pick<Ports, "settings" | "runningService">,
	input: SettingsSetInput,
): Promise<Outcome<SettingsSet>> {
	const name = SETTING_NAMES.find((known) => known === input.name);
	if (name === undefined) {
		return failure("invalid_input", `There is no setting "${input.name}".`, {
			hint: `The settings are ${SETTING_NAMES.join(", ")}.`,
			details: { field: "name", name: input.name },
		});
	}
	const limit = limitOf(name);
	const spec = LIMIT_SPECS[limit];
	let value: number | null = null;
	if (input.value !== null) {
		const parsed = settingValue(limit, input.value);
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
	const written = await settingsStore(ports).setLimit(limit, value);
	const previous = settingsOf(written.previous);
	const settings = settingsOf(written.next);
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
	return success({ name, previous, settings, restart_needed: restart }, warnings);
}

function limitOf(name: SettingName): LimitName {
	return name.slice("limits.".length) as LimitName;
}
