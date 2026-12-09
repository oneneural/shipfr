// A stranger's first run, end to end (ADR 0034): someone who has never used ShipFR installs it from the packed tarball
// and gets going on their own, on a machine with nothing set up. `pnpm release:smoke` runs it at its end, inside the
// same network-denied sandbox; it also runs alone:
//
//   node apps/shipfr/scripts/first-run.ts [path/to/shipfr-<version>.tgz] [--port <n>]
//
// Everything is new and its own: a temporary npm prefix, HOME, SHIPFR_HOME and service port (default 4390, or
// SHIPFR_SMOKE_PORT), so it never touches a real data folder or another run. The steps, in a person's order:
//   1. install the tarball offline, into a prefix that isn't on PATH yet;
//   2. bare `shipfr` says where to start;
//   3. Tab completion: each shell's script parses, and bash completes a command and a verb;
//   4. `shipfr doctor` finds the planted problem (shipfr isn't on PATH) with its fix; after the fix it passes;
//   5. the web's first run in Chrome: no projects, three ways in, and Add a folder you have registers a repository that
//      already holds a project;
//   6. mount its docs from the browser;
//   7. import a Markdown backlog (the TODO.md the web names): --init, dry run, apply, verify, and the board shows it;
//   8. copy the project folder: `project add` there asks attach or fork, and --fork makes a new project, the original
//      untouched;
//   9. export a read-only site and open it from file:// in Chrome: search finds an imported issue and its page opens,
//      with no request outside the folder.
// Each step's failure names the step and shows the command's output; the temporary folder is then kept for a look.
// Without Chrome the browser parts of steps 5, 6, 7 and 9 are done through the CLI and named as skipped; in CI (`CI`
// set) a missing Chrome fails the run, as the browser tests do. The browser is the installed Google Chrome (or
// SHIPFR_TEST_CHROME), driven by playwright-core, never a downloaded one.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { offlineNpmEnv, packedTarball } from "./offline-install.ts";

interface Run {
	readonly label: string;
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

interface Envelope {
	readonly ok: boolean;
	readonly command: string;
	readonly data?: Record<string, unknown>;
	readonly error?: {
		readonly code: string;
		readonly hint?: string;
		readonly details?: Record<string, unknown>;
	};
}

interface Check {
	readonly group: string;
	readonly name: string;
	readonly status: string;
	readonly code: string | null;
	readonly fix: string | null;
}

class StepFailed extends Error {
	readonly run: Run | undefined;
	constructor(message: string, run?: Run) {
		super(message);
		this.run = run;
	}
}

const { values: flags, positionals } = parseArgs({
	allowPositionals: true,
	options: { port: { type: "string", default: process.env.SHIPFR_SMOKE_PORT ?? "4390" } },
});
const app = fileURLToPath(new URL("..", import.meta.url));
const SHELLS = ["bash", "zsh", "fish"] as const;
/** The stranger's backlog, one task per line, as the web's first run names it. */
const TODO = [
	"# TODO",
	"",
	"- [ ] Pick the trip dates",
	"  Ask the group which weekends work.",
	"- [x] Choose a city",
	"- [ ] Book the train",
	"",
].join("\n");
const IMPORTED = ["Pick the trip dates", "Choose a city", "Book the train"];

let checks = 0;
let current = "";
let browser: Browser | null = null;
let serviceStarted = false;

function check(condition: boolean, what: string, run?: Run): void {
	if (!condition) throw new StepFailed(what, run);
	checks += 1;
	process.stdout.write(`  ok  ${what}\n`);
}

function step(number: number, name: string): void {
	current = `step ${number}, ${name}`;
	process.stdout.write(`first-run: ${number}. ${name}\n`);
}

function indent(text: string): string {
	return text
		.trimEnd()
		.split("\n")
		.map((line) => `    ${line}`)
		.join("\n");
}

// The machine: nothing on it but Node, and later the prefix's bin on PATH.
let tarball: string;
try {
	tarball = packedTarball(app, positionals[0]);
} catch (error) {
	process.stderr.write(`first-run: FAILED: ${(error as Error).message}\n`);
	process.exit(1);
}
const version = /^shipfr-(.+)\.tgz$/.exec(basename(tarball))?.[1] ?? "";
const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-first-run-")));
const home = join(root, "home");
const prefix = join(root, "prefix");
const data = join(root, "shipfr-data");
const nodeOnly = join(root, "node-bin");
for (const folder of [home, prefix, nodeOnly]) mkdirSync(folder);
symlinkSync(process.execPath, join(nodeOnly, "node"));
const system = process.platform === "win32" ? [] : ["/usr/bin", "/bin"];
/** A PATH with Node and the system's tools, but not the folder npm installed shipfr into. */
const withoutShipfr = [nodeOnly, ...system].join(":");
const bin = join(prefix, "bin", "shipfr");
const env: Record<string, string> = {
	PATH: withoutShipfr,
	HOME: home,
	SHIPFR_HOME: data,
	SHIPFR_SERVICE_PORT: flags.port,
	NO_COLOR: "1",
};

function run(command: string, args: readonly string[], cwd: string, input = ""): Run {
	const result = spawnSync(command, args, { cwd, env, input, encoding: "utf8", timeout: 120_000 });
	return {
		label: `${basename(command)} ${args.join(" ")}`,
		code: result.status,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? (result.error?.message || ""),
	};
}

/** `shipfr args` in `cwd`, never at a terminal (standard input is a pipe). */
const shipfr = (args: readonly string[], cwd: string): Run => run(bin, args, cwd);

/** `shipfr args --json` in `cwd`: its envelope, failing the step on an exit other than `code`. */
function json(args: readonly string[], cwd: string, code = 0): Envelope {
	const result = shipfr([...args, "--json"], cwd);
	let envelope: Envelope | undefined;
	try {
		envelope = JSON.parse(result.stdout) as Envelope;
	} catch {
		envelope = undefined;
	}
	if (result.code !== code || envelope === undefined)
		throw new StepFailed(`shipfr ${args.join(" ")} --json exits ${code} with an envelope`, result);
	return envelope;
}

/** Every file under `folder` and its bytes' hash, so a check sees any change. */
function snapshot(folder: string): string {
	return readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name))
		.sort()
		.map((file) => `${file} ${createHash("sha256").update(readFileSync(file)).digest("hex")}`)
		.join("\n");
}

/** Waits for `found` to be true, polling, failing the step with `what` after 20 s. */
async function until(what: string, found: () => Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 20_000;
	for (;;) {
		if (await found().catch(() => false)) return;
		if (Date.now() > deadline) throw new StepFailed(`${what}, within 20 s`);
		await new Promise((done) => setTimeout(done, 50));
	}
}

/** Chrome, or why there is none here; in CI a missing Chrome fails the run. */
async function launchChrome(): Promise<Browser | string> {
	const path = process.env.SHIPFR_TEST_CHROME;
	try {
		const { chromium } = await import("playwright-core");
		return await chromium.launch(
			path === undefined
				? { channel: "chrome", headless: true }
				: { executablePath: path, headless: true },
		);
	} catch (error) {
		const reason = `Chrome could not start: ${(error as Error).message.split("\n")[0]}`;
		if (process.env.CI !== undefined)
			throw new StepFailed(`${reason} (CI needs the browser steps)`);
		return reason;
	}
}

/** A page in a new context, collecting the page's errors and every request it makes. */
async function newPage(
	b: Browser,
): Promise<{ context: BrowserContext; page: Page; errors: string[]; requests: string[] }> {
	const context = await b.newContext({ viewport: { width: 1440, height: 900 } });
	context.setDefaultTimeout(20_000);
	const page = await context.newPage();
	const errors: string[] = [];
	const requests: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("request", (request) => requests.push(request.url()));
	return { context, page, errors, requests };
}

/** The stranger's repository: code, a docs folder and a TODO.md, already holding a project (ATL) from a teammate. */
function repository(): string {
	const atlas = join(home, "code", "atlas");
	cpSync(join(app, "test", "fixtures", "atlas"), atlas, { recursive: true });
	mkdirSync(join(atlas, "docs"));
	writeFileSync(
		join(atlas, "docs", "README.md"),
		"# Atlas docs\n\nHow Atlas plans a trip. Start with the [guide](guide.md).\n",
	);
	writeFileSync(
		join(atlas, "docs", "guide.md"),
		"# Guide\n\nPick dates, then a city, then book.\n",
	);
	writeFileSync(join(atlas, "TODO.md"), TODO);
	return atlas;
}

async function journey(): Promise<string> {
	step(1, "Install from the packed tarball");
	const npm = spawnSync("npm", ["install", "--global", tarball], {
		cwd: root,
		env: offlineNpmEnv(
			root,
			home,
			prefix,
			`${dirname(process.execPath)}:${process.env.PATH ?? ""}`,
		),
		encoding: "utf8",
	});
	check(npm.status === 0 && existsSync(bin), "npm install --global <tarball> works offline", {
		label: `npm install --global ${tarball}`,
		code: npm.status,
		stdout: npm.stdout,
		stderr: npm.stderr,
	});
	const versionRun = shipfr(["--version"], home);
	check(versionRun.stdout === `${version}\n`, `shipfr --version prints ${version}`, versionRun);

	step(2, "Bare shipfr says where to start");
	const start = shipfr([], home);
	check(
		start.code === 0 &&
			start.stdout.includes("Start here:") &&
			start.stdout.includes("No projects yet.") &&
			start.stdout.includes("`shipfr doctor` checks everything"),
		"shipfr alone gives the happy path, no projects yet and the doctor, and exits 0",
		start,
	);
	const started = json([], home);
	check(
		started.command === "shipfr.start" &&
			JSON.stringify(started.data?.projects) === "[]" &&
			started.data?.current === null,
		"shipfr --json answers shipfr.start with no projects",
	);

	step(3, "Tab completion in bash, zsh and fish");
	for (const shell of SHELLS) {
		const script = shipfr(["completion", shell], home);
		check(
			script.code === 0 && script.stdout.includes(`# shipfr completion for ${shell}`),
			`shipfr completion ${shell} prints its script`,
			script,
		);
		const file = join(root, `shipfr.${shell}`);
		writeFileSync(file, script.stdout);
		const installed = spawnSync(shell, ["-c", "exit 0"], { stdio: "ignore" });
		if (installed.error !== undefined || installed.status !== 0) {
			process.stdout.write(`  --  ${shell} parses it (skipped: ${shell} isn't installed)\n`);
			continue;
		}
		const parsed = run(shell, shell === "fish" ? ["--no-execute", file] : ["-n", file], home);
		check(parsed.code === 0 && parsed.stderr === "", `${shell} parses it`, parsed);
	}
	if (spawnSync("bash", ["-c", "exit 0"], { stdio: "ignore" }).status === 0) {
		const completes = (words: readonly string[]): string =>
			`COMP_WORDS=(${words.join(" ")}); COMP_CWORD=${words.length - 1}; COMPREPLY=(); _shipfr; echo "\${COMPREPLY[*]}"`;
		const bash = run(
			"bash",
			["--norc", "--noprofile", "-s"],
			home,
			[
				`source ${join(root, "shipfr.bash")}`,
				completes(["shipfr", "is"]),
				completes(["shipfr", "issue", "sh"]),
				completes(["shipfr", "completion", "''"]),
			].join("\n"),
		);
		const [noun, verb, shells] = bash.stdout.split("\n");
		check(
			bash.code === 0 && noun === "issue" && verb === "show" && shells === "bash zsh fish",
			"bash completes `shipfr is` to issue, `shipfr issue sh` to show and `shipfr completion` to the shells",
			bash,
		);
	}

	step(4, "shipfr doctor: a planted problem, then fixed");
	// The prefix npm installed into isn't on PATH: the person runs shipfr by its path, and the doctor says why that
	// isn't enough (a terminal or an agent starts `shipfr` from PATH).
	const sick = json(["doctor"], home, 5);
	const sickChecks =
		(sick.error?.details?.report as { checks?: Check[] } | undefined)?.checks ?? [];
	const path = sickChecks.find((c) => c.name === "path");
	check(
		sick.error?.code === "doctor.problems_found" &&
			path?.status === "fail" &&
			path.code === "mcp.not_on_path" &&
			(path.fix ?? "").includes("PATH"),
		"doctor fails with mcp.not_on_path, exit 5, and a fix that names PATH",
	);
	const told = shipfr(["doctor"], home);
	check(
		told.code === 5 &&
			told.stdout.includes("fix: Add the folder holding the shipfr command to PATH") &&
			told.stdout.includes("nothing was changed"),
		"doctor's human report shows each fix and says nothing was changed",
		told,
	);
	check(!existsSync(data), "doctor made no data folder");
	env.PATH = [join(prefix, "bin"), withoutShipfr].join(":");
	const well = json(["doctor"], home);
	const wellChecks = (well.data?.checks as Check[] | undefined) ?? [];
	check(
		well.ok &&
			wellChecks.find((c) => c.name === "path")?.status === "ok" &&
			wellChecks.every((c) => c.status !== "fail"),
		"with the prefix on PATH, doctor passes (exit 0, no fail)",
	);

	step(5, "The web's first run: add a folder you have");
	const atlas = repository();
	const descriptor = join(atlas, ".shipfr", "project.md");
	const descriptorBefore = readFileSync(descriptor, "utf8");
	const chrome = await launchChrome();
	browser = typeof chrome === "string" ? null : chrome;
	const skipped = typeof chrome === "string" ? chrome : null;
	if (skipped !== null) process.stdout.write(`  --  the browser parts are skipped: ${skipped}\n`);
	const opened = json(["open", "--no-browser"], home);
	serviceStarted = opened.data?.started === true;
	const url = String(opened.data?.url ?? "");
	check(url.startsWith("http://127.0.0.1:"), `shipfr open starts the service and gives ${url}`);
	const origin = new URL(url).origin;
	const board = browser === null ? null : await newPage(browser);
	if (board !== null) {
		const { page } = board;
		await page.goto(url);
		await page.waitForSelector('[data-empty-state="first-run"]');
		const ways = await page
			.locator("[data-first-run-way]")
			.evaluateAll((all) => all.map((e) => e.getAttribute("data-first-run-way")));
		check(
			(await page.locator('[data-empty-state="first-run"] h2').first().textContent()) ===
				"No projects yet" &&
				JSON.stringify(ways) ===
					JSON.stringify(["Create a project", "Add a folder you have", "Import a backlog"]),
			"the board says No projects yet and offers create, add a folder and import",
		);
		await page.click('[data-import-source="markdown"]');
		const command = await page.locator("[data-import-commands] code").first().textContent();
		check(
			command === "$ shipfr import markdown TODO.md --init",
			`Import a backlog names the command for a TODO.md (${command})`,
		);
		await page.click('[data-add-folder="button"]');
		await page.fill("[data-add-folder-dialog] input[name=path]", atlas);
		await page.click("[data-add-folder-submit]");
		await page.waitForURL(/\/projects\/ATL$/);
		check(true, "Add a folder you have registers the repository's project and opens it");
	} else {
		const added = shipfr(["project", "add"], atlas);
		check(
			added.code === 0,
			"project add registers the repository's project (the CLI's way)",
			added,
		);
	}
	const listed = json(["project", "list"], home).data?.projects as
		| readonly { key: string; path: string }[]
		| undefined;
	check(
		JSON.stringify(listed?.map((p) => [p.key, p.path])) === JSON.stringify([["ATL", atlas]]) &&
			readFileSync(descriptor, "utf8") === descriptorBefore,
		"project list has ATL at the repository, and its descriptor is unchanged",
	);

	step(6, "Mount the docs");
	if (board !== null) {
		const { page } = board;
		await page.goto(`${origin}/projects/ATL/docs`);
		await page.click('[data-empty-state="docs"] [data-mount-docs="button"]');
		await page.waitForSelector("[data-mount-docs-dialog] [data-mount-revision]");
		await page.click("[data-mount-submit]");
		await page.waitForSelector('[data-doc="docs/README.md"]');
		check(true, "Mount a folder mounts docs/ from the browser, and its README shows");
	} else {
		const mounted = shipfr(["doc", "mount", "docs"], atlas);
		check(mounted.code === 0, "doc mount docs mounts the folder (the CLI's way)", mounted);
	}
	const after = readFileSync(descriptor, "utf8");
	const shown = json(["project", "show"], atlas).data as
		| { documentation?: readonly { key: string }[] }
		| undefined;
	check(
		JSON.stringify(shown?.documentation?.map((m) => m.key)) === '["docs"]' &&
			after.startsWith(descriptorBefore.slice(0, descriptorBefore.indexOf("\n---\n"))),
		"the descriptor gained the docs mount, every byte before it kept",
	);

	step(7, "Import a Markdown backlog");
	const todoBefore = readFileSync(join(atlas, "TODO.md"), "utf8");
	const init = shipfr(["import", "markdown", "TODO.md", "--init"], atlas);
	check(
		init.code === 0 &&
			init.stdout.includes("Wrote .shipfr/imports/markdown.md for TODO.md into ATL."),
		"import markdown TODO.md --init writes its config",
		init,
	);
	const dry = json(["import", "markdown", "TODO.md", "--dry-run"], atlas).data as {
		source: { revision: string };
		config: { revision: string };
		plan_revision: string;
		files: readonly { id: string; status: string }[];
	};
	check(
		dry.files.map((f) => f.status).join(" ") === "todo done todo",
		`the dry run plans an issue per task, the checked one done (${dry.files.map((f) => f.id).join(", ")})`,
	);
	const applied = json(
		[
			"import",
			"markdown",
			"TODO.md",
			"--apply",
			"--source-revision",
			dry.source.revision,
			"--config-revision",
			dry.config.revision,
			"--plan-revision",
			dry.plan_revision,
		],
		atlas,
	);
	check(
		applied.data?.written === 3,
		"--apply with the dry run's revisions writes the three issues",
	);
	const verified = shipfr(["import", "markdown", "TODO.md", "--verify"], atlas);
	check(
		verified.code === 0 && verified.stdout.includes("No differences"),
		"--verify finds no differences",
		verified,
	);
	check(readFileSync(join(atlas, "TODO.md"), "utf8") === todoBefore, "TODO.md is unchanged");
	if (board !== null) {
		const { page } = board;
		await page.goto(`${origin}/projects/ATL`);
		await until("the board shows the imported issues", async () => {
			const text = (await page.locator("main").textContent()) ?? "";
			return IMPORTED.every((title) => text.includes(title));
		});
		check(true, "the board shows the imported issues");
	}

	step(8, "Copy the project and fork it");
	const copy = join(home, "code", "atlas-copy");
	cpSync(atlas, copy, { recursive: true });
	const original = snapshot(atlas);
	const carried = snapshot(copy);
	const asked = json(["project", "add"], copy, 4);
	check(
		asked.error?.code === "project.copy_found" &&
			(asked.error.hint ?? "").includes("--attach") &&
			(asked.error.hint ?? "").includes("--fork") &&
			snapshot(copy) === carried,
		"project add in the copy asks attach or fork (project.copy_found, exit 4), naming both flags, and writes nothing",
	);
	const forked = json(["project", "add", "--fork", "--name", "Atlas fork"], copy).data as {
		outcome?: string;
		project?: { uid?: string; name?: string };
		forked_from?: { uid?: string };
	};
	const atlasUid = /^uid: "(.+)"$/m.exec(descriptorBefore)?.[1];
	check(
		forked.outcome === "forked" &&
			forked.project?.name === "Atlas fork" &&
			forked.project.uid !== atlasUid &&
			forked.forked_from?.uid === atlasUid,
		"project add --fork makes Atlas fork with a new UID, forked from Atlas",
	);
	check(snapshot(atlas) === original, "the original's folder is unchanged, byte for byte");
	const forkIssues = JSON.stringify(json(["issue", "list"], copy).data);
	check(
		IMPORTED.every((title) => forkIssues.includes(title)) &&
			!forkIssues.includes("validation.project_mismatch"),
		"the fork lists the imported issues as its own",
	);

	step(9, "Export a site and open it");
	const site = join(home, "atlas-site");
	const exported = json(
		["export", "site", "--all-issues", "--docs", "docs", "--output", site],
		atlas,
	);
	const todoIssue = dry.files[0]?.id ?? "";
	check(
		exported.data?.output === site &&
			exported.data.issues === 8 &&
			exported.data.documents === 2 &&
			existsSync(join(site, "index.html")) &&
			existsSync(join(site, "issues", `${todoIssue}.html`)) &&
			existsSync(join(site, "docs", "docs", "guide.html")),
		"export site writes index.html, a page for each of the 8 issues and each of the 2 documents",
	);
	check(snapshot(atlas) === original, "the export changed nothing in the project");
	if (browser !== null) {
		const { page, errors, requests } = await newPage(browser);
		const folder = pathToFileURL(site).href;
		await page.goto(`${folder}/index.html`);
		check((await page.title()) === "Atlas", "the site opens from file:// with the project's name");
		await page.fill("#search", "trip dates");
		await until("search finds Pick the trip dates", async () =>
			(await page.locator("#results a").allTextContents()).some((t) =>
				t.includes("Pick the trip dates"),
			),
		);
		check(true, "its search finds the imported issue by its words");
		await page.locator("#results a", { hasText: "Pick the trip dates" }).first().click();
		await page.waitForURL(`${folder}/issues/${todoIssue}.html`);
		check(
			((await page.locator("h1").textContent()) ?? "").includes("Pick the trip dates"),
			`the result opens ${todoIssue}'s page`,
		);
		// A link between two documents goes to the other's page.
		await page.goto(`${folder}/docs/docs/README.html`);
		await page.click('a[href="guide.html"]');
		await page.waitForURL(`${folder}/docs/docs/guide.html`);
		check(
			(await page.locator("h1").first().textContent()) === "Guide",
			"the docs README's link to the guide opens the guide's page",
		);
		const outside = requests.filter((r) => !r.startsWith(`${folder}/`));
		check(
			errors.length === 0 && outside.length === 0,
			`the site shows no error and asks for nothing outside its folder (${outside.join(", ") || "none"})`,
		);
	}
	if (board !== null) {
		const outside = board.requests.filter(
			(r) => !r.startsWith(`${origin}/`) && !r.startsWith("data:") && !r.startsWith("blob:"),
		);
		check(
			board.errors.length === 0 && outside.length === 0,
			`the board showed no page error and asked nothing beyond ${origin} (${[...board.errors, ...outside].join(", ") || "none"})`,
		);
	}
	return skipped === null ? "browser: Chrome" : `browser parts skipped: ${skipped}`;
}

/** Stops what the run started: Chrome and the service. */
async function cleanUp(): Promise<void> {
	await browser?.close().catch(() => undefined);
	browser = null;
	if (serviceStarted) {
		const stopped = shipfr(["service", "stop"], home);
		if (stopped.code !== 0)
			process.stderr.write(`first-run: could not stop the service:\n${indent(stopped.stderr)}\n`);
		serviceStarted = false;
	}
}

try {
	const how = await journey();
	await cleanUp();
	rmSync(root, { recursive: true, force: true });
	process.stdout.write(
		`First run passed: ${checks} checks in 9 steps on shipfr ${version} (${how})\n`,
	);
} catch (error) {
	await cleanUp();
	const failure =
		error instanceof StepFailed ? error : new StepFailed(String((error as Error).stack ?? error));
	const shown =
		failure.run === undefined
			? ""
			: `\n  $ ${failure.run.label}\n  exit ${failure.run.code}\n  stdout:\n${indent(failure.run.stdout)}\n  stderr:\n${indent(failure.run.stderr)}`;
	process.stderr.write(
		`first-run: FAILED in ${current || "setup"}: ${failure.message}${shown}\n  temporary files kept in ${root}\n`,
	);
	process.exit(1);
}
