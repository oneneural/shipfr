// Packs the installable shipfr tarball: `pnpm release:pack` from the repo root (it builds the code and the web app first).
// Bundles the tsc-built binary and everything it imports, except Node's own modules, into two files, adds the built web
// app (`web/`) and the static site's renderer (`static/`), stages `@oneneural/shipfr` with no dependencies
// (npm-package.ts), runs `npm pack` and names the tarball `shipfr-<version>.tgz`, the Release's asset. The
// bundle targets the Node in the package's `engines.node` (node-target.ts). ADR 0002 and ADR 0007 say why;
// docs/releasing.md says how a release uses it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { extname, join, relative, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { firstNonAscii } from "./ascii.ts";
import { bundleTarget } from "./node-target.ts";
import { npmTarball, PACKAGE_NAME, releaseTarball, stagedManifest } from "./npm-package.ts";
import { namedImports } from "./old-node.ts";
import {
	type Allows,
	type Manifest,
	PackError,
	permissive,
	permissiveOrFonts,
	readManifest,
	type ThirdParty,
	thirdParty,
} from "./third-party.ts";

const app = fileURLToPath(new URL("..", import.meta.url));
const entry = join(app, "dist", "bin.js");
const out = join(app, "release");
const stage = join(out, "package");
/** The built web app (`pnpm build:web`), served by the service from `../web/` beside `dist/` (ADR 0007). */
const web = join(app, "web");
/** The web build's list of every `node_modules` file it took in, which the pack names in the notices. */
const webBundled = join(web, ".vite", "bundled.json");
/** The static site's renderer (`pnpm build:web`), which `shipfr export site` imports from `../static/` (ADR 0034). */
const siteRenderer = join(app, "static", "render.js");
/** The renderer's build's list of every `node_modules` file it took in. */
const siteBundled = join(app, "static", ".vite", "bundled.json");

interface PackedFile {
	readonly path: string;
	readonly size: number;
}

function fail(message: string): never {
	process.stderr.write(`pack: ${message}\n`);
	process.exit(1);
}

/** The bundle's third-party packages (third-party.ts), or the pack stops with why one is refused. */
function judged(moduleIds: readonly string[], allows: Allows = permissive): ThirdParty[] {
	try {
		return thirdParty(moduleIds, allows);
	} catch (error) {
		if (error instanceof PackError) fail(error.message);
		throw error;
	}
}

function sections(packages: readonly ThirdParty[]): string {
	return packages
		.map((p) => {
			const inside = p.inside === undefined ? "" : ` (inside ${p.inside})`;
			const offered = p.offered === undefined ? "" : ` (chosen from ${p.offered})`;
			return `### ${p.name} ${p.version}\n\nLicense: ${p.license}${offered}${inside}\n\n\`\`\`text\n${p.text}\n\`\`\`\n`;
		})
		.join("\n");
}

function notices(
	cli: readonly ThirdParty[],
	webApp: readonly ThirdParty[],
	site: readonly ThirdParty[],
): string {
	return [
		"# Third-party notices\n",
		"## The shipfr command\n",
		"shipfr's `dist/bin.js` bundles the following packages. Their licenses follow.\n",
		sections(cli),
		"## The web app\n",
		"The web app in `web/` (scripts, styles and fonts) bundles the following packages. Their licenses follow.\n",
		sections(webApp),
		"## The site renderer\n",
		"`shipfr export site`'s renderer in `static/render.js` bundles the following packages. Their licenses follow.\n",
		sections(site),
	].join("\n");
}

/** Copies the built web app into the stage, without the build's own notes, and names the packages it bundles. */
function stageWeb(): ThirdParty[] {
	if (!existsSync(join(web, "index.html")) || !existsSync(webBundled)) {
		fail(`${relative(process.cwd(), web)} has no built web app; run \`pnpm build:web\` first`);
	}
	cpSync(web, join(stage, "web"), {
		recursive: true,
		filter: (path) => relative(web, path).split(sep)[0] !== ".vite",
	});
	const files = JSON.parse(readFileSync(webBundled, "utf8")) as string[];
	return judged(files, permissiveOrFonts);
}

/** Copies the static site's renderer into the stage, without the build's own notes, and names the packages it bundles. */
function stageSiteRenderer(): ThirdParty[] {
	if (!existsSync(siteRenderer) || !existsSync(siteBundled)) {
		fail(`${relative(process.cwd(), siteRenderer)} is missing; run \`pnpm build:web\` first`);
	}
	mkdirSync(join(stage, "static"), { recursive: true });
	copyFileSync(siteRenderer, join(stage, "static", "render.js"));
	const files = JSON.parse(readFileSync(siteBundled, "utf8")) as string[];
	return judged(files, permissiveOrFonts);
}

/** The web app's own size by kind, as the handover records it. */
function webSizes(): string {
	const assets = join(stage, "web", "assets");
	const totals = new Map<string, number>();
	for (const name of readdirSync(assets)) {
		const kind = { ".js": "JS", ".css": "CSS", ".woff2": "fonts" }[extname(name)] ?? "other";
		totals.set(kind, (totals.get(kind) ?? 0) + readFileSync(join(assets, name)).byteLength);
	}
	return [...totals].map(([kind, bytes]) => `${kind} ${(bytes / 1000).toFixed(1)} kB`).join(", ");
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

/**
 * Fails on the first non-ASCII character of a bundled file. rolldown escapes them all but in a tagged template's text,
 * which its tag can read raw, and in a comment it keeps.
 */
function checkAscii(file: string, code: string): void {
	const found = firstNonAscii(code);
	if (found === undefined) return;
	fail(
		`dist/${file} must be all ASCII, so V8 holds its source in one byte a character, not two; the first other character is ${found.character} at ${file}:${found.line}:${found.column}: ${found.around}`,
	);
}

/**
 * Bundles into two files, and the watching thread's own (`bundleThread`): `dist/bin.js`, the entry, holds only bin.ts,
 * compile-cache.ts and node-version.ts, so it says when ShipFR doesn't run on this Node and turns on Node's compile
 * cache before it imports `dist/compose.js`, everything else, which such a Node can't link and the cache then covers
 * (ADR 0002's 2026-12-06 and 2026-12-25 amendments).
 */
async function bundle(target: string): Promise<ThirdParty[]> {
	const build = await rolldown({
		input: entry,
		platform: "node",
		// The oldest Node the package supports (engines.node): rolldown lowers any newer syntax for it.
		transform: { target },
		external: (id) => id.startsWith("node:") || builtinModules.includes(id),
		logLevel: "warn",
	});
	const { output } = await build.write({
		dir: join(stage, "dist"),
		format: "esm",
		entryFileNames: "bin.js",
		// The rest keeps its module's name, as in the tsc build: dist/compose.js.
		chunkFileNames: "[name].js",
		// All ASCII, so V8 holds the source in one byte a character (ADR 0002): non-ASCII text is escaped, and JSDoc,
		// which the escapes leave alone, goes. License comments stay, and checkAscii refuses what is left.
		charset: "ascii",
		comments: { jsdoc: false },
	});
	await build.close();
	const chunks = output.filter((item) => item.type === "chunk");
	const main = chunks.find((chunk) => chunk.isEntry);
	const rest = chunks.find((chunk) => !chunk.isEntry);
	if (main === undefined || rest === undefined || chunks.length !== 2 || output.length !== 2) {
		fail("expected the bundle to be exactly two files, dist/bin.js and dist/compose.js");
	}
	const entryModules = main.moduleIds.map((id) => relative(join(app, "dist"), id)).sort();
	if (entryModules.join(" ") !== "bin.js compile-cache.js node-version.js") {
		fail(
			`dist/bin.js must hold only bin.js, compile-cache.js and node-version.js, so an old Node can load it and the compile cache covers the rest; it holds ${entryModules.join(", ")}`,
		);
	}
	if (
		main.fileName !== "bin.js" ||
		rest.fileName !== "compose.js" ||
		main.dynamicImports.join() !== "compose.js"
	) {
		fail(
			`expected dist/bin.js to import dist/compose.js, got ${main.fileName} importing ${main.dynamicImports.join(", ")}`,
		);
	}
	const named = namedImports(main.code);
	if (named.length > 0) {
		fail(
			`dist/bin.js must take Node's modules by default import, since a named one an older Node lacks fails before it can say so; it has ${named.join("; ")}`,
		);
	}
	for (const chunk of chunks) {
		checkAscii(chunk.fileName, chunk.code);
		checkOnlyBuiltins(
			[...chunk.imports, ...chunk.dynamicImports].filter((id) => id !== "compose.js"),
			chunk.code,
		);
	}
	if (!main.code.startsWith("#!/usr/bin/env node\n")) fail("the bundle lost its #! line");
	chmodSync(join(stage, "dist", "bin.js"), 0o755);
	return judged([...rest.moduleIds, ...(await bundleThread(target))]);
}

/**
 * The service's watching thread (stall-watch.ts), a file of its own with all it needs: a thread starts from a file, and
 * one bundled with the rest would load the whole app again. Returns the modules in it.
 */
async function bundleThread(target: string): Promise<readonly string[]> {
	const build = await rolldown({
		input: join(app, "dist", "stall-watch.js"),
		platform: "node",
		transform: { target },
		external: (id) => id.startsWith("node:") || builtinModules.includes(id),
		logLevel: "warn",
	});
	const { output } = await build.write({
		dir: join(stage, "dist"),
		format: "esm",
		entryFileNames: "stall-watch.js",
		charset: "ascii",
		comments: { jsdoc: false },
	});
	await build.close();
	const [only] = output;
	if (output.length !== 1 || only?.type !== "chunk") {
		fail("expected the service's watching thread to be one file, dist/stall-watch.js");
	}
	checkAscii(only.fileName, only.code);
	checkOnlyBuiltins([...only.imports, ...only.dynamicImports], only.code);
	return only.moduleIds;
}

/** Writes the staged manifest, `@oneneural/shipfr` (npm-package.ts, ADR 0036), or stops with why it can't. */
function stageManifest(source: Manifest): void {
	const staged = stagedManifest(source);
	if (!staged.ok) fail(`apps/shipfr/package.json: ${staged.reason}`);
	writeFileSync(join(stage, "package.json"), `${JSON.stringify(staged.manifest, null, "\t")}\n`);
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
const target = bundleTarget(engines);
if (!target.ok) fail(`apps/shipfr/package.json: ${target.reason}`);
if (source.license === undefined) fail("apps/shipfr/package.json has no license");

rmSync(out, { recursive: true, force: true });
mkdirSync(join(stage, "dist"), { recursive: true });
const packages = await bundle(target.target);
const webPackages = stageWeb();
const sitePackages = stageSiteRenderer();
writeFileSync(join(stage, "THIRD-PARTY-NOTICES.md"), notices(packages, webPackages, sitePackages));
copyFileSync(join(app, "README.md"), join(stage, "README.md"));
copyFileSync(join(app, "..", "..", "LICENSE"), join(stage, "LICENSE"));
stageManifest(source);

const packed = npmPack();
// npm names the scoped package's tarball oneneural-shipfr-<version>.tgz; the Release's asset keeps its name.
if (packed.tarball !== join(out, npmTarball(source.version)))
	fail(`npm pack wrote ${packed.tarball}, expected ${npmTarball(source.version)}`);
const expected = releaseTarball(source.version);
const tarball = join(out, expected);
renameSync(packed.tarball, tarball);
const digest = createHash("sha256").update(readFileSync(tarball)).digest("hex");
writeFileSync(`${tarball}.sha256`, `${digest}  ${expected}\n`);

const kB = (bytes: number): string => `${(bytes / 1000).toFixed(1)} kB`;
const lines = [
	`Packed ${relative(process.cwd(), tarball)} (${PACKAGE_NAME})`,
	`  packed ${kB(packed.size)}, unpacked ${kB(packed.unpackedSize)}, sha256 ${digest}`,
	...packed.files
		.filter((file) => !file.path.startsWith("web/"))
		.map((file) => `  ${file.path.padEnd(24)} ${kB(file.size)}`),
	`  web/ ${packed.files.filter((file) => file.path.startsWith("web/")).length} files: ${webSizes()}`,
	`  bundles ${packages.map((p) => `${p.name}@${p.version} (${p.license})`).join(", ")}`,
	`  static/render.js bundles ${sitePackages.map((p) => `${p.name}@${p.version} (${p.license})`).join(", ")}`,
	`  web bundles ${webPackages.map((p) => `${p.name}@${p.version} (${p.license})`).join(", ")}`,
	`  needs Node ${engines} (bundle target ${target.target})`,
];
process.stdout.write(`${lines.join("\n")}\n`);
