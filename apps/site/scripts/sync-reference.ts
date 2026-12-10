import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { type CliIo, runCli } from "@shipfr/cli";
import { releasedChangelog } from "../src/lib/changelog.ts";
import { cliReference, toDocsPage } from "../src/lib/reference.ts";

const root = new URL("../../../", import.meta.url);
const reference = new URL("../src/content/docs/docs/reference/", import.meta.url);
const generated = new URL("../src/content/generated/", import.meta.url);

const sources = [
	{
		slug: "cli",
		sourcePath: "packages/cli/src/run.ts",
		title: "CLI",
		description: "Commands, options and examples from the ShipFR CLI.",
		things: "commands",
	},
	{
		slug: "mcp-tools",
		sourcePath: "packages/mcp/docs/tools.md",
		title: "MCP tools",
		description: "The tools coding agents can call over the Model Context Protocol.",
		things: "tools",
	},
	{
		slug: "http-api",
		sourcePath: "packages/service/docs/http-api.md",
		title: "The service's HTTP API",
		description: "Routes, responses and events from the local ShipFR service.",
		things: "routes",
	},
] as const;

const pages = new Map<string, string>(
	sources
		.filter(({ slug }) => slug !== "cli")
		.map(({ slug, sourcePath }) => [sourcePath, `/docs/reference/${slug}/`]),
);

// Help goes to stdout. No command action should touch a service, a project or the host environment.
async function help(argv: readonly string[]): Promise<string> {
	const unused = (): never => {
		throw new Error(`Unexpected I/O from shipfr ${argv.join(" ")}`);
	};
	const blocked = { get: () => unused };
	let output = "";
	const code = await runCli({
		argv,
		version: "0.0.0",
		cwd: "/",
		env: {},
		stdout: {
			write(text) {
				output += text;
			},
		},
		stderr: { write: unused },
		stdin: { readAll: unused, readLine: unused },
		api: new Proxy({} as CliIo["api"], blocked),
		service: new Proxy({} as CliIo["service"], blocked),
		mcp: new Proxy({} as CliIo["mcp"], blocked),
		holders: { tokenFor: unused, existingToken: unused },
		browser: { open: unused },
		readFile: unused,
		writeFile: unused,
		writeNewFile: unused,
		exportArchive: unused,
		exportSite: unused,
		writeBackup: unused,
		restoreBackupInto: unused,
		trustBackupKey: unused,
		checkProject: unused,
	});
	if (code !== 0 || output.trim() === "") throw new Error(`No help for shipfr ${argv.join(" ")}`);
	return output;
}

// Start from empty folders, so a page dropped or renamed at its source doesn't linger in a local build.
await Promise.all(
	[reference, generated].map((folder) => rm(folder, { recursive: true, force: true })),
);
await Promise.all([reference, generated].map((folder) => mkdir(folder, { recursive: true })));
for (const source of sources) {
	const markdown =
		source.slug === "cli"
			? await cliReference(help)
			: await readFile(new URL(source.sourcePath, root), "utf8");
	await writeFile(
		new URL(`${source.slug}.md`, reference),
		toDocsPage({ ...source, markdown, pages }),
	);
}
const changelog = await readFile(new URL("CHANGELOG.md", root), "utf8");
await writeFile(new URL("changelog.md", generated), releasedChangelog(changelog, pages));
