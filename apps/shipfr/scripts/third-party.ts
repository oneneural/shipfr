// The third-party packages inside a bundle, each with the license it ships under, for pack.ts. A package outside the
// license allowlist, or code it carries pre-bundled that scripts/vendored.ts doesn't name, is refused with a PackError.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { VENDORED } from "./vendored.ts";

const app = fileURLToPath(new URL("..", import.meta.url));

/** Why the pack refuses a bundle; pack.ts prints it and exits. */
export class PackError extends Error {}

/** Licenses a bundled package may carry: permissive, compatible with ShipFR's own AGPL-3.0-or-later. */
export const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
	"MIT",
	"ISC",
	"BSD-2-Clause",
	"BSD-3-Clause",
	"Apache-2.0",
	"0BSD",
]);

/**
 * Fonts may also be OFL-1.1 (ADR 0007): the license covers the font files only, and embedding them in an app leaves
 * ShipFR's own license open. A package under it may contribute nothing but font files.
 */
const FONT_LICENSE = "OFL-1.1";
const FONT_FILE = /\.woff2$/;

/**
 * The license a package ships under, given its manifest's SPDX expression, or null when none is allowed: one license;
 * `A OR B`, of which the first allowed is taken; or `A AND B`, every part allowed. Nested parentheses are refused.
 */
export function chooseLicense(expression: string, allowed: ReadonlySet<string>): string | null {
	const bare = expression.trim().replace(/^\((.*)\)$/, "$1");
	if (bare === "" || /[()]/.test(bare)) return null;
	for (const alternative of bare.split(/\s+OR\s+/)) {
		const parts = alternative.split(/\s+AND\s+/);
		if (parts.every((part) => allowed.has(part))) return alternative;
	}
	return null;
}

/** The license a package's license may ship under, given the files of it that went into the bundle; null refuses it. */
export type Allows = (license: string, files: readonly string[]) => string | null;

export const permissive: Allows = (license) => chooseLicense(license, ALLOWED_LICENSES);

export const permissiveOrFonts: Allows = (license, files) =>
	permissive(license, files) ??
	(license === FONT_LICENSE && files.length > 0 && files.every((file) => FONT_FILE.test(file))
		? FONT_LICENSE
		: null);

/**
 * Packages whose manifest has no `license` field, at the one version checked, with the license their license file
 * carries. Any other version is read from its manifest again, so a new release is judged afresh.
 */
const LICENSE_FIELD_FIXES: readonly {
	name: string;
	version: string;
	license: string;
	file: RegExp;
}[] = [
	// khroma 2.1.0 (mermaid's colour library): no `license` in package.json, an MIT `license` file.
	{ name: "khroma", version: "2.1.0", license: "MIT", file: /^The MIT License/ },
];

export interface Manifest {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	readonly license?: string;
	readonly homepage?: string;
	readonly repository?: Readonly<Record<string, string>>;
	readonly engines?: Readonly<Record<string, string>>;
}

export interface ThirdParty {
	readonly name: string;
	readonly version: string;
	/** The license it ships under. */
	readonly license: string;
	/** The SPDX expression its manifest gives, when it offers a choice and `license` is the one taken. */
	readonly offered?: string;
	readonly text: string;
	/** The bundled package whose own files carry this one's code. */
	readonly inside?: string;
}

export function readManifest(folder: string): Manifest {
	return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Manifest;
}

/** The package folder a bundled module came from, when it came from node_modules. */
function packageRoot(moduleId: string): string | undefined {
	const marker = `${sep}node_modules${sep}`;
	const at = moduleId.lastIndexOf(marker);
	if (at < 0) return undefined;
	const rest = moduleId.slice(at + marker.length).split(sep);
	const name = rest[0]?.startsWith("@") ? rest.slice(0, 2) : rest.slice(0, 1);
	return join(moduleId.slice(0, at + marker.length), ...name);
}

function licenseText(root: string, name: string): string {
	const file = readdirSync(root).find((entry) => /^(licen[cs]e|copying)(\.|$)/i.test(entry));
	if (file === undefined)
		throw new PackError(`${name} has no license file to ship with the bundle`);
	const text = readFileSync(join(root, file), "utf8").trim();
	// An Apache-2.0 package's NOTICE file must ship with it too (section 4d).
	const notice = readdirSync(root).find((entry) => /^notice(\.|$)/i.test(entry));
	return notice === undefined
		? text
		: `${text}\n\n${notice}:\n\n${readFileSync(join(root, notice), "utf8").trim()}`;
}

/** A manifest's license, or the fix for a known package without one, checked against its license file. */
function manifestLicense(manifest: Manifest, root: string): string {
	if (manifest.license !== undefined) return manifest.license;
	const fix = LICENSE_FIELD_FIXES.find(
		(entry) => entry.name === manifest.name && entry.version === manifest.version,
	);
	if (fix === undefined) return "UNKNOWN";
	if (!fix.file.test(licenseText(root, manifest.name))) {
		throw new PackError(
			`${manifest.name}@${manifest.version}'s license file no longer reads as ${fix.license}`,
		);
	}
	return fix.license;
}

/** `ajv@8.18.0` from a pnpm folder name such as `ajv-formats@3.0.1_ajv@8.18.0` or `@cfworker+json-schema@4.1.1`. */
function fromPnpmFolder(folder: string): { name: string; version: string } | undefined {
	const match = /^((?:@[^+/]+\+)?[^@/]+)@([^_/]+)/.exec(folder);
	if (match?.[1] === undefined || match[2] === undefined) return undefined;
	return { name: match[1].replace("+", "/"), version: match[2] };
}

/**
 * Code a bundled package ships pre-bundled inside its own files (the MCP SDK carries ajv, mermaid's parser carries
 * langium), found by the `node_modules/.pnpm/<name>@<version>` region markers its build left in them. Each must be in
 * `VENDORED`, at that version, with a license from the allowlist and its text in `licenses/`.
 */
function vendored(moduleIds: readonly string[], packages: ReadonlySet<string>): ThirdParty[] {
	const found = new Map<string, string>();
	for (const id of moduleIds) {
		if (id.startsWith("\0") || packageRoot(id) === undefined) continue;
		const code = readFileSync(id, "utf8");
		for (const [, folder] of code.matchAll(/node_modules\/\.pnpm\/([^/"'\s]+)\//g)) {
			const at = folder === undefined ? undefined : fromPnpmFolder(folder);
			if (at === undefined || packages.has(at.name)) continue;
			const seen = found.get(at.name);
			if (seen !== undefined && seen !== at.version)
				throw new PackError(`the bundle vendors ${at.name} at both ${seen} and ${at.version}`);
			found.set(at.name, at.version);
		}
	}
	return [...found].map(([name, version]) => {
		const known = VENDORED.find((entry) => entry.name === name);
		if (known === undefined) {
			throw new PackError(
				`the bundle vendors ${name}@${version}, which is not in scripts/vendored.ts; add it with its license`,
			);
		}
		if (known.version !== version) {
			throw new PackError(
				`the bundle vendors ${name}@${version}, but scripts/vendored.ts has ${known.version}`,
			);
		}
		if (!ALLOWED_LICENSES.has(known.license)) {
			throw new PackError(
				`${name}@${version} is ${known.license}, which is not in the license allowlist`,
			);
		}
		const text = readFileSync(join(app, "licenses", known.file), "utf8").trim();
		return { name, version, license: known.license, text, inside: known.inside };
	});
}

/** Every third-party package inside the bundle, each with its license, refusing any outside the allowlist. */
export function thirdParty(
	moduleIds: readonly string[],
	allows: Allows = permissive,
): ThirdParty[] {
	const roots = new Map<string, string[]>();
	for (const id of moduleIds) {
		if (id.startsWith("\0")) continue; // rolldown's own runtime helpers
		const root = packageRoot(id);
		if (root !== undefined) roots.set(root, [...(roots.get(root) ?? []), id]);
		else if (!id.startsWith(join(app, "..", "..")))
			throw new PackError(`unexpected module outside the repo: ${id}`);
	}
	const own = [...roots].map(([root, files]): ThirdParty => {
		const manifest = readManifest(root);
		const offered = manifestLicense(manifest, root);
		const license = allows(offered, files);
		if (license === null) {
			throw new PackError(
				`${manifest.name}@${manifest.version} is ${offered}, which is not in the license allowlist`,
			);
		}
		return {
			name: manifest.name,
			version: manifest.version,
			license,
			...(license === offered ? {} : { offered }),
			text: licenseText(root, manifest.name),
		};
	});
	const inside = vendored(moduleIds, new Set(own.map((p) => p.name)));
	return [...own, ...inside].sort((a, b) => a.name.localeCompare(b.name));
}
