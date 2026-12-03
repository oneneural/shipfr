import type { Diagnostic, DocMount } from "@shipfr/contracts";
import { checkPathForm, isMarkdownName, isWithin } from "./doc-paths.ts";
import { isDefaultExcluded, patternProblem } from "./exclusions.ts";

/** A mount's key (ADR 0010): 2 to 32 characters, a lowercase letter, then lowercase letters, digits and hyphens. */
const MOUNT_KEY = /^[a-z][a-z0-9-]{1,31}$/;

/** The keys a mount defines; any other is kept as written and noted. */
const MOUNT_KEYS = new Set(["key", "path", "exclude", "landing", "editable"]);

export function isMountKey(value: string): boolean {
	return MOUNT_KEY.test(value);
}

export interface Mounts {
	/** The usable mounts, in file order. */
	readonly mounts: readonly DocMount[];
	/** Warnings (`documentation.invalid_mount`) and notes (`metadata.unknown_key`): never an error. */
	readonly diagnostics: readonly Diagnostic[];
}

/**
 * Reads the descriptor's `documentation` value (ADR 0010). Every problem is a warning and the bad mount is skipped:
 * a value that is not a list, an item that is not a mapping, a missing or malformed `key` or `path`, a refused path
 * form, a path where the default exclusions point, a key or path an earlier mount uses, a bad `exclude` or
 * `landing`. A mount inside or around an earlier one is a warning too, but kept: a document under both is listed
 * once, under the first. Unknown keys inside a mount are notes. Missing or null means no mounts.
 */
export function readMounts(value: unknown, line: number | undefined): Mounts {
	const diagnostics: Diagnostic[] = [];
	const at = line === undefined ? { key: "documentation" } : { key: "documentation", line };
	const warn = (message: string): void => {
		diagnostics.push({ code: "documentation.invalid_mount", severity: "warning", message, ...at });
	};
	if (value === undefined || value === null) return { mounts: [], diagnostics };
	if (!Array.isArray(value)) {
		warn("`documentation` is not a list of mounts, so nothing is mounted.");
		return { mounts: [], diagnostics };
	}
	const mounts: DocMount[] = [];
	value.forEach((item: unknown, index) => {
		const name = `Mount ${index + 1} of \`documentation\``;
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			warn(`${name} is not a mapping, so it is skipped.`);
			return;
		}
		const entries = item as Readonly<Record<string, unknown>>;
		const read = readMount(entries);
		if (typeof read === "string") {
			warn(`${name} ${read}, so it is skipped.`);
			return;
		}
		let mount = read;
		// ADR 0017: writable unless it says `editable: false`; any other value is read-only, with a warning.
		const { editable } = entries;
		if (editable === false) mount = { ...mount, editable: false };
		else if (editable !== undefined && editable !== true) {
			warn(
				`Mount \`${mount.key}\` has an \`editable\` that is neither true nor false, so ShipFR writes no document in it.`,
			);
			mount = { ...mount, editable: false };
		}
		for (const key of Object.keys(entries)) {
			if (MOUNT_KEYS.has(key)) continue;
			diagnostics.push({
				code: "metadata.unknown_key",
				severity: "note",
				message: `\`${key}\` in mount \`${mount.key}\` is not a ShipFR key; it is kept as written.`,
				...at,
			});
		}
		const sameKey = mounts.find((other) => other.key === mount.key);
		if (sameKey !== undefined) {
			warn(`${name} uses the key \`${mount.key}\` of an earlier mount, so it is skipped.`);
			return;
		}
		const samePath = mounts.find((other) => other.path === mount.path);
		if (samePath !== undefined) {
			warn(`${name} mounts \`${mount.path}\`, as \`${samePath.key}\` does, so it is skipped.`);
			return;
		}
		const overlap = mounts.find(
			(other) => isWithin(other.path, mount.path) || isWithin(mount.path, other.path),
		);
		if (overlap !== undefined) {
			warn(
				`Mount \`${mount.key}\` (${mount.path}) overlaps mount \`${overlap.key}\` (${overlap.path}); a document under both is listed under \`${overlap.key}\`.`,
			);
		}
		mounts.push(mount);
	});
	return { mounts, diagnostics };
}

/** One mount's values, or what is wrong with them (to follow "Mount n of `documentation`"). */
function readMount(entries: Readonly<Record<string, unknown>>): DocMount | string {
	const { key, path, exclude, landing } = entries;
	if (typeof key !== "string") return "has no `key`";
	if (!isMountKey(key)) {
		return `has the key ${JSON.stringify(key)}: use 2 to 32 lowercase letters, digits and hyphens, starting with a letter`;
	}
	if (typeof path !== "string") return "has no `path`";
	const form = checkPathForm(path, { root: true });
	if (!form.ok) return `has a path ${JSON.stringify(path)} ShipFR refuses: ${form.why}`;
	if (isDefaultExcluded(form.path)) {
		return `mounts ${form.path}, inside \`.shipfr\`, a hidden folder or \`node_modules\``;
	}
	let patterns: string[] = [];
	if (exclude !== undefined && exclude !== null) {
		if (!Array.isArray(exclude) || !exclude.every((p): p is string => typeof p === "string")) {
			return "has an `exclude` that is not a list of patterns";
		}
		for (const pattern of exclude) {
			const problem = patternProblem(pattern);
			if (problem !== null)
				return `has an exclusion ${JSON.stringify(pattern)} ShipFR refuses: ${problem}`;
		}
		patterns = exclude.map((pattern) => pattern.normalize("NFC"));
	}
	let page: string | null = null;
	if (landing !== undefined && landing !== null) {
		if (typeof landing !== "string") return "has a `landing` that is not a path";
		const landingForm = checkPathForm(landing);
		if (!landingForm.ok)
			return `has a landing page ${JSON.stringify(landing)} ShipFR refuses: ${landingForm.why}`;
		if (!isMarkdownName(landingForm.path)) return "has a `landing` that is not a Markdown file";
		page = landingForm.path;
	}
	return { key, path: form.path, exclude: patterns, landing: page };
}
