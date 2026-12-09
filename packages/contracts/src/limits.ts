import { BULK_MAX_ITEMS } from "./bulk.ts";
import { MAX_DOCUMENT_BYTES } from "./docs.ts";
import { EXPORT_FILE_MAX_BYTES } from "./export-archive.ts";
import { MAX_IMAGE_BYTES } from "./images.ts";
import { BUNDLE_MAX_BYTES } from "./import-bundle.ts";
import type { Retention, RetentionName } from "./retention.ts";

// Size limits (ADR 0033, SHIP-107): machine-wide settings, `limits` in the data folder's `config.json`. A write or an
// operation over one is refused with `limit.exceeded`; a read, serve or archive that skips a file over one keeps its
// skip reason, with details naming the limit.

/** The six limits, in the order `shipfr settings show` lists them. */
export const LIMIT_NAMES = [
	"document_bytes",
	"image_bytes",
	"asset_bytes",
	"request_bytes",
	"bulk_items",
	"import_bytes",
] as const;
export type LimitName = (typeof LIMIT_NAMES)[number];

/** Every limit's value: the setting when `config.json` has one, its default otherwise. */
export type Limits = Readonly<Record<LimitName, number>>;

/** What a limit counts: bytes (a size, given as `2MiB`, `512KiB`, `1GiB` or bytes) or items. */
export type LimitUnit = "bytes" | "items";

/** One limit's default and bounds; a value is a whole number from `min` to `max`. */
export interface LimitSpec {
	readonly default: number;
	readonly min: number;
	readonly max: number;
	readonly unit: LimitUnit;
}

const MIB = 1024 * 1024;

/** The default request body limit, in bytes (8 MiB). */
export const MAX_REQUEST_BYTES = 8 * MIB;

/** Each limit's default and bounds (ADR 0033's table). */
export const LIMIT_SPECS: Readonly<Record<LimitName, LimitSpec>> = {
	document_bytes: { default: MAX_DOCUMENT_BYTES, min: 4096, max: 16 * MIB, unit: "bytes" },
	image_bytes: { default: MAX_IMAGE_BYTES, min: 65_536, max: 256 * MIB, unit: "bytes" },
	asset_bytes: { default: EXPORT_FILE_MAX_BYTES, min: 65_536, max: 1024 * MIB, unit: "bytes" },
	request_bytes: { default: MAX_REQUEST_BYTES, min: 65_536, max: 64 * MIB, unit: "bytes" },
	bulk_items: { default: BULK_MAX_ITEMS, min: 1, max: 5000, unit: "items" },
	import_bytes: { default: BUNDLE_MAX_BYTES, min: 65_536, max: 1024 * MIB, unit: "bytes" },
};

/** Every limit at its default: a registry with no `limits`. */
export const DEFAULT_LIMITS: Limits = {
	document_bytes: LIMIT_SPECS.document_bytes.default,
	image_bytes: LIMIT_SPECS.image_bytes.default,
	asset_bytes: LIMIT_SPECS.asset_bytes.default,
	request_bytes: LIMIT_SPECS.request_bytes.default,
	bulk_items: LIMIT_SPECS.bulk_items.default,
	import_bytes: LIMIT_SPECS.import_bytes.default,
};

/**
 * `limit.exceeded`'s details: the limit's name, its value, what was asked (bytes or items), and the file when there
 * is one (relative to the project root). A read that skips a file over a limit gives `limit` and `max` too.
 */
export interface LimitExceededDetails {
	readonly limit: LimitName;
	readonly max: number;
	readonly size: number;
	readonly path?: string;
}

/** A setting's name: `limits.<name>` or `retention.<name>`. */
export type SettingName = `limits.${LimitName}` | `retention.${RetentionName}`;

/** Every setting's name, in the order `shipfr settings show` lists them: the limits, then retention. */
export const SETTING_NAMES: readonly SettingName[] = [
	"limits.document_bytes",
	"limits.image_bytes",
	"limits.asset_bytes",
	"limits.request_bytes",
	"limits.bulk_items",
	"limits.import_bytes",
	"retention.activity_days",
	"retention.activity_entries",
	"retention.activity_kinds",
	"retention.evidence_days",
	"retention.executions_days",
	"retention.transcripts",
];

/** The settings in effect, each at its value or its default. */
export interface Settings {
	readonly limits: Limits;
	readonly retention: Retention;
}

/**
 * What a setting counts: bytes or items (a limit), days or entries (retention), activity kinds (a list), or one of a
 * few words (`choices`).
 */
export type SettingUnit = LimitUnit | "days" | "entries" | "kinds" | "choice";

/** A setting's value: a number, a word, a list of activity kinds, or null (none: kept for ever, or every kind). */
export type SettingValue = number | string | readonly string[] | null;

/** One setting as `shipfr settings show` lists it. */
export interface SettingEntry {
	readonly name: SettingName;
	readonly value: SettingValue;
	readonly default: SettingValue;
	/** True when `config.json` doesn't set it. */
	readonly is_default: boolean;
	/** The lowest and highest number; null for a setting that isn't a number. */
	readonly min: number | null;
	readonly max: number | null;
	readonly unit: SettingUnit;
	/** The values it takes, for a list or a choice (every activity kind, or the words); absent for a number. */
	readonly choices?: readonly string[];
}

/** `showSettings`: the settings in effect and each one's default and bounds. */
export interface SettingsShow {
	readonly settings: Settings;
	readonly entries: readonly SettingEntry[];
	/**
	 * The data folder's `config.json`, which holds them. Left out of a page's answer (ADR 0034): any page the service
	 * answers may read the settings, and a page on the network is told no path on this machine.
	 */
	readonly path?: string;
}

/**
 * `setSettings`: one setting to a value, or back to its default (`value` null, `shipfr settings unset`). A size takes
 * bytes (a whole number) or a string with a unit: `2MiB`, `512KiB`, `1GiB`. `retention.activity_kinds` takes a list,
 * or a string of kinds separated by commas.
 */
export interface SettingsSetInput {
	readonly name: string;
	readonly value: number | string | readonly string[] | null;
}

/** What `setSettings` wrote. */
export interface SettingsSet {
	readonly name: SettingName;
	readonly previous: Settings;
	readonly settings: Settings;
	/** True only for `limits.request_bytes` while a service runs that reads another value: it needs a restart. */
	readonly restart_needed: boolean;
}
