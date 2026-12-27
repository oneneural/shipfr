import type { Diagnostic, DocMount } from "@shipfr/contracts";
import { checkPathForm, isMarkdownName } from "./doc-paths.ts";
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
	const keys = new Set<string>();
	const paths = new Map<string, DocMount>();
	const places = mountPlaces();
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
		if (keys.has(mount.key)) {
			warn(`${name} uses the key \`${mount.key}\` of an earlier mount, so it is skipped.`);
			return;
		}
		const samePath = paths.get(mount.path);
		if (samePath !== undefined) {
			warn(`${name} mounts \`${mount.path}\`, as \`${samePath.key}\` does, so it is skipped.`);
			return;
		}
		const overlap = mounts[places.add(mount.path, mounts.length)];
		if (overlap !== undefined) {
			warn(
				`Mount \`${mount.key}\` (${mount.path}) overlaps mount \`${overlap.key}\` (${overlap.path}); a document under both is listed under \`${overlap.key}\`.`,
			);
		}
		mounts.push(mount);
		keys.add(mount.key);
		paths.set(mount.path, mount);
	});
	return { mounts, diagnostics };
}

/** A folder on the way to a mount: the mount at it, the first one at or below it, and the folders in it. */
interface Place {
	mount: number;
	first: number;
	readonly folders: Map<string, Place>;
}

/** The mounts' folders as a tree, so a mount is compared with those above and below it and with no other. */
function mountPlaces(): {
	/** Adds the mount number `index` and gives the first earlier one that holds it or is inside it; -1 when none is. */
	add(path: string, index: number): number;
} {
	const none = Number.POSITIVE_INFINITY;
	const root: Place = { mount: none, first: none, folders: new Map() };
	return {
		add(path, index) {
			let place = root;
			let first = none;
			for (const segment of path === "." ? [] : path.split("/")) {
				first = Math.min(first, place.mount);
				place.first = Math.min(place.first, index);
				let next = place.folders.get(segment);
				if (next === undefined) {
					next = { mount: none, first: none, folders: new Map() };
					place.folders.set(segment, next);
				}
				place = next;
			}
			first = Math.min(first, place.first);
			place.first = Math.min(place.first, index);
			place.mount = Math.min(place.mount, index);
			return first === none ? -1 : first;
		},
	};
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
