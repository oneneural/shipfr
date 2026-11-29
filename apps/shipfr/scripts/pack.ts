// Packs the installable shipfr tarball: `pnpm release:pack` from the repo root (it builds first).
// Bundles the tsc-built binary and everything it imports, except Node's own modules, into one file, stages a package
// with no dependencies and runs `npm pack`. ADR 0002 says why; docs/releasing.md says how a release uses it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { join, relative, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { VENDORED } from "./vendored.ts";

const app = fileURLToPath(new URL("..", import.meta.url));
const entry = join(app, "dist", "bin.js");
const out = join(app, "release");
const stage = join(out, "package");

// Licenses that keep ShipFR's own license choice open (workspace doc-2): permissive, compatible with AGPL-3.0.
const ALLOWED_LICENSES = new Set([
	"MIT",
	"ISC",
	"BSD-2-Clause",
	"BSD-3-Clause",
	"Apache-2.0",
	"0BSD",
]);

interface Manifest {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	readonly license?: string;
	readonly engines?: Readonly<Record<string, string>>;
}

interface ThirdParty {
	readonly name: string;
	readonly version: string;
	readonly license: string;
	readonly text: string;
	/** The bundled package whose own files carry this one's code. */
	readonly inside?: string;
}

interface PackedFile {
	readonly path: string;
	readonly size: number;
}

function fail(message: string): never {
	process.stderr.write(`pack: ${message}\n`);
	process.exit(1);
}

function readManifest(folder: string): Manifest {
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
	if (file === undefined) fail(`${name} has no license file to ship with the bundle`);
	const text = readFileSync(join(root, file), "utf8").trim();
	// An Apache-2.0 package's NOTICE file must ship with it too (section 4d).
	const notice = readdirSync(root).find((entry) => /^notice(\.|$)/i.test(entry));
	return notice === undefined
		? text
		: `${text}\n\n${notice}:\n\n${readFileSync(join(root, notice), "utf8").trim()}`;
}

/** `ajv@8.18.0` from a pnpm folder name such as `ajv-formats@3.0.1_ajv@8.18.0` or `@cfworker+json-schema@4.1.1`. */
function fromPnpmFolder(folder: string): { name: string; version: string } | undefined {
	const match = /^((?:@[^+/]+\+)?[^@/]+)@([^_/]+)/.exec(folder);
	if (match?.[1] === undefined || match[2] === undefined) return undefined;
	return { name: match[1].replace("+", "/"), version: match[2] };
}

/**
 * Code a bundled package ships pre-bundled inside its own files (the MCP SDK carries ajv, for one), found by the
 * \`node_modules/.pnpm/<name>@<version>\` region markers its build left in them. Each must be in \`VENDORED\`, at that
 * version, with a license from the allowlist and its text in \`licenses/\`.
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
				fail(`the bundle vendors ${at.name} at both ${seen} and ${at.version}`);
			found.set(at.name, at.version);
		}
	}
	return [...found].map(([name, version]) => {
		const known = VENDORED.find((entry) => entry.name === name);
		if (known === undefined) {
			fail(
				`the bundle vendors ${name}@${version}, which is not in scripts/vendored.ts; add it with its license`,
			);
		}
		if (known.version !== version) {
			fail(`the bundle vendors ${name}@${version}, but scripts/vendored.ts has ${known.version}`);
		}
		if (!ALLOWED_LICENSES.has(known.license)) {
			fail(`${name}@${version} is ${known.license}, which is not in the license allowlist`);
		}
		const text = readFileSync(join(app, "licenses", known.file), "utf8").trim();
		return { name, version, license: known.license, text, inside: known.inside };
	});
}

/** Every third-party package inside the bundle, each with its license, refusing any outside the allowlist. */
function thirdParty(moduleIds: readonly string[]): ThirdParty[] {
	const roots = new Set<string>();
	for (const id of moduleIds) {
		if (id.startsWith("\0")) continue; // rolldown's own runtime helpers
		const root = packageRoot(id);
		if (root !== undefined) roots.add(root);
		else if (!id.startsWith(join(app, "..", "..")))
			fail(`unexpected module outside the repo: ${id}`);
	}
	const own = [...roots].map((root) => {
		const manifest = readManifest(root);
		const license = manifest.license ?? "UNKNOWN";
		if (!ALLOWED_LICENSES.has(license)) {
			fail(
				`${manifest.name}@${manifest.version} is ${license}, which is not in the license allowlist`,
			);
		}
		return {
			name: manifest.name,
			version: manifest.version,
			license,
			text: licenseText(root, manifest.name),
		};
	});
	const inside = vendored(moduleIds, new Set(own.map((p) => p.name)));
	return [...own, ...inside].sort((a, b) => a.name.localeCompare(b.name));
}

function notices(packages: readonly ThirdParty[]): string {
	const sections = packages.map((p) => {
		const inside = p.inside === undefined ? "" : ` (inside ${p.inside})`;
		return `## ${p.name} ${p.version}\n\nLicense: ${p.license}${inside}\n\n\`\`\`text\n${p.text}\n\`\`\`\n`;
	});
	return `# Third-party notices\n\nshipfr's \`dist/bin.js\` bundles the following packages. Their licenses follow.\n\n${sections.join("\n")}`;
}

/** Fails unless the bundle loads nothing but Node's own modules. */
function checkOnlyBuiltins(imports: readonly string[], code: string): void {
	const builtins = new Set(builtinModules);
	const isBuiltin = (specifier: string): boolean =>
		specifier.startsWith("node:") || builtins.has(specifier);
	const required = [...code.matchAll(/__require\("([^"]+)"\)/g)].map((match) => match[1] ?? "");
	const outside = [...imports, ...required].filter((specifier) => !isBuiltin(specifier));
	if (outside.length > 0) fail(`the bundle still imports ${[...new Set(outside)].join(", ")}`);
}

async function bundle(): Promise<ThirdParty[]> {
	const build = await rolldown({
		input: entry,
		platform: "node",
		external: (id) => id.startsWith("node:") || builtinModules.includes(id),
		logLevel: "warn",
	});
	const { output } = await build.write({ file: join(stage, "dist", "bin.js"), format: "esm" });
	await build.close();
	const [chunk, ...others] = output;
	if (chunk === undefined || chunk.type !== "chunk" || others.length > 0) {
		fail("expected the bundle to be exactly one file");
	}
	checkOnlyBuiltins([...chunk.imports, ...chunk.dynamicImports], chunk.code);
	if (!chunk.code.startsWith("#!/usr/bin/env node\n")) fail("the bundle lost its #! line");
	chmodSync(join(stage, "dist", "bin.js"), 0o755);
	return thirdParty(chunk.moduleIds);
}

function stageManifest(source: Manifest): void {
	const manifest = {
		name: source.name,
		version: source.version,
		description: source.description,
		// npm refuses to publish a private package; pre-releases go to GitHub releases only (ADR 0002).
		private: true,
		type: "module",
		bin: { shipfr: "./dist/bin.js" },
		files: ["dist", "THIRD-PARTY-NOTICES.md"],
		engines: source.engines,
	};
	writeFileSync(join(stage, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
}

function npmPack(): { tarball: string; files: PackedFile[]; size: number; unpackedSize: number } {
	const result = spawnSync("npm", ["pack", "--json", "--pack-destination", out], {
		cwd: stage,
		encoding: "utf8",
		env: { PATH: process.env.PATH, HOME: process.env.HOME, npm_config_update_notifier: "false" },
	});
	if (result.status !== 0) fail(`npm pack failed:\n${result.stderr}`);
	type Packed = { filename: string; size: number; unpackedSize: number; files: PackedFile[] };
	// npm 11 prints an array of results; npm 12 an object keyed by package name.
	const parsed = JSON.parse(result.stdout) as Packed[] | Record<string, Packed>;
	const [packed] = Array.isArray(parsed) ? parsed : Object.values(parsed);
	if (packed === undefined) fail("npm pack printed no result");
	return {
		tarball: join(out, packed.filename),
		files: packed.files,
		size: packed.size,
		unpackedSize: packed.unpackedSize,
	};
}

if (!existsSync(entry))
	fail(`${relative(process.cwd(), entry)} is missing; run \`pnpm build\` first`);
const source = readManifest(app);
const engines = source.engines?.node;
if (engines === undefined) fail("apps/shipfr/package.json has no engines.node");

rmSync(out, { recursive: true, force: true });
mkdirSync(join(stage, "dist"), { recursive: true });
const packages = await bundle();
writeFileSync(join(stage, "THIRD-PARTY-NOTICES.md"), notices(packages));
copyFileSync(join(app, "README.md"), join(stage, "README.md"));
stageManifest(source);

const packed = npmPack();
const expected = `shipfr-${source.version}.tgz`;
if (packed.tarball !== join(out, expected))
	fail(`npm pack wrote ${packed.tarball}, expected ${expected}`);
const digest = createHash("sha256").update(readFileSync(packed.tarball)).digest("hex");
writeFileSync(`${packed.tarball}.sha256`, `${digest}  ${expected}\n`);

const kB = (bytes: number): string => `${(bytes / 1000).toFixed(1)} kB`;
const lines = [
	`Packed ${relative(process.cwd(), packed.tarball)}`,
	`  packed ${kB(packed.size)}, unpacked ${kB(packed.unpackedSize)}, sha256 ${digest}`,
	...packed.files.map((file) => `  ${file.path.padEnd(24)} ${kB(file.size)}`),
	`  bundles ${packages.map((p) => `${p.name}@${p.version} (${p.license})`).join(", ")}`,
	`  needs Node ${engines}`,
];
process.stdout.write(`${lines.join("\n")}\n`);
