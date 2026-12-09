import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Envelope, ProjectDetail, ProjectList, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-357.9 (ADR 0034, call 4): every empty screen says one sentence and offers the next step, through one EmptyState,
// in light and dark with no serious axe violation (AC-1). On this machine the browser adds a folder that holds a project
// (answering the copy question as the CLI does) and mounts and unmounts docs at the descriptor's revision it read
// (AC-2); a page on the network shows the commands instead. Every change here is ShipFR's own, made through the
// service, so no test waits for a file event.

/** This machine's network address, for a page that isn't on loopback; none on a machine with loopback only. */
const here = Object.values(networkInterfaces())
	.flat()
	.find((i) => i !== undefined && i.family === "IPv4" && !i.internal)?.address;

/** Runs the CLI, failing the test on a non-zero exit. */
function run(m: Machine, cwd: string, ...args: string[]): string {
	const out = shipfr(args, cwd, m);
	if (out.code !== 0) throw new Error(`${args.join(" ")}: ${out.stdout}${out.stderr}`);
	return out.stdout;
}

function projects(m: Machine): ProjectList {
	const listed = JSON.parse(run(m, m.home, "project", "list", "--json")) as Envelope<ProjectList>;
	if (!listed.ok) throw new Error(JSON.stringify(listed.error));
	return listed.data;
}

function detail(m: Machine, ref: string): ProjectDetail {
	const shown = JSON.parse(
		run(m, m.home, "project", "show", "--project", ref, "--json"),
	) as Envelope<ProjectDetail>;
	if (!shown.ok) throw new Error(JSON.stringify(shown.error));
	return shown.data;
}

/** Opens the board signed in (ADR 0023: no sign-in), at `path`, in a colour scheme; `origin` overrides the address. */
async function open(
	m: Machine,
	path: string,
	options: { colorScheme?: "light" | "dark"; origin?: string } = {},
): Promise<{ page: Page; origin: string; errors: string[] }> {
	const link = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], m.home, m).stdout,
	) as Envelope<WebOpen>;
	if (!link.ok) throw new Error(JSON.stringify(link.error));
	const context = await (browser as Browser).newContext({
		viewport: { width: 1440, height: 900 },
		colorScheme: options.colorScheme ?? "light",
	});
	onTestFinished(() => context.close());
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	const origin = options.origin ?? new URL(link.data.url).origin;
	await page.goto(`${origin}${path}`);
	await page.waitForSelector("[data-sidebar]");
	return { page, origin, errors };
}

/** Fails with axe's own words when the page has a serious or critical violation. */
async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

/** The empty state named `name`: its title, its sentence and what its step offers. */
async function emptyState(
	page: Page,
	name: string,
): Promise<{ title: string | null; sentence: string; buttons: string[]; commands: string[] }> {
	const selector = `[data-empty-state="${name}"]`;
	await shows(page, `document.querySelector('${selector}') !== null`);
	return js(
		page,
		`(() => {
			const state = document.querySelector('${selector}');
			const title = state.querySelector(":scope > h2, :scope > p.font-medium");
			const sentence = state.querySelector(":scope > p.text-muted-foreground");
			const action = state.querySelector(":scope > [data-empty-action]");
			return {
				title: title === null ? null : title.textContent,
				sentence: sentence === null ? "" : sentence.textContent,
				buttons: action === null ? [] : [...action.querySelectorAll("button:not([aria-label^='Copy']), a")].map((e) => e.textContent.trim()),
				commands: action === null ? [] : [...action.querySelectorAll("code")].map((e) => e.textContent.replace(/^\\$ /, "")),
			};
		})()`,
	);
}

/** One sentence: it ends with a full stop and has no other sentence end inside it. */
function oneSentence(text: string): boolean {
	return /^[^.!?]+(\.[^\s.!?][^.!?]*)*\.$/.test(text.trim());
}

describe.skipIf(browser === null)("every empty screen points to the next step (SHIP-357.9)", () => {
	it.each(["light", "dark"] as const)(
		"says one sentence and offers the step on each empty screen, with no serious axe violation, in %s",
		spawns,
		async (colorScheme) => {
			const m = machine();
			await startService(m);
			const { page, origin, errors } = await open(m, "/", { colorScheme });
			await shows(
				page,
				`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
			);

			// No project: three ways in.
			const first = await emptyState(page, "first-run");
			expect(first.title).toBe("No projects yet");
			expect(oneSentence(first.sentence), first.sentence).toBe(true);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-first-run-way]")].map((e) => e.dataset.firstRunWay)`,
				),
			).toStrictEqual(["Create a project", "Add a folder you have", "Import a backlog"]);
			expect(await js(page, `document.querySelector('[data-add-folder="button"]') !== null`)).toBe(
				true,
			);
			// Import shows the command for each kind of file.
			await page.click('[data-import-source="markdown"]');
			expect(
				await js(page, `document.querySelector("[data-import-commands] code").textContent`),
			).toBe("$ shipfr import markdown TODO.md --init");
			await accessible(page, "first run");

			// An empty project, made through the service, so the page follows it live.
			const empty = m.folder("dev/empty");
			run(m, empty, "project", "add", "--init", "--key", "EMP", "--name", "Empty");
			await page.goto(`${origin}/projects/EMP`);
			// New issue opens quick create: first, while Issues is the only list this browser has seen of the project,
			// since its plain address goes back to the newest list seen.
			await page.click('[data-empty-state="issues"] [data-empty-create]');
			await page.waitForSelector("[data-quick-create] input, [data-quick-create] textarea");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-quick-create]") === null`);

			const screens: readonly {
				path: string;
				name: string;
				button?: string;
				command?: RegExp;
				link?: string;
			}[] = [
				{ path: "/projects/EMP", name: "issues", button: "New issueC", command: /^shipfr import / },
				{ path: "/projects/EMP/docs", name: "docs", button: "Mount a folder" },
				{ path: "/projects/EMP/epics", name: "epics", button: "New epic" },
				{ path: "/projects/EMP/cycles", name: "cycles", button: "New cycle" },
				{ path: "/projects/EMP/releases", name: "releases", button: "New release" },
				{
					path: "/projects/EMP/milestones",
					name: "milestones",
					command: /^shipfr milestone create /,
				},
				{ path: "/projects/EMP/changelog", name: "changelog", command: /^shipfr release ship / },
				{ path: "/projects/EMP/blocked", name: "blocked", command: /^shipfr issue block / },
				{ path: "/projects/EMP/agents", name: "agents", command: /^shipfr issue claim / },
				{ path: "/projects/EMP/overview", name: "overview-mounts", button: "Mount a folder" },
				{ path: "/projects/EMP/overview", name: "overview-goals", command: /^shipfr milestone / },
				{
					path: "/projects/EMP/activity?kind=moved",
					name: "activity-filtered",
					button: "Clear filters",
				},
				{ path: "/", name: "section-attention", link: "Go to My work" },
				{ path: "/", name: "section-ready", command: /^shipfr issue ready$/ },
				{ path: "/", name: "section-recent", link: "Go to Projects" },
				{ path: "/inbox", name: "inbox-pending", link: "Go to My work" },
			];
			let at = "";
			for (const screen of screens) {
				if (screen.path !== at) {
					await page.goto(`${origin}${screen.path}`);
					at = screen.path;
				}
				const state = await emptyState(page, screen.name);
				expect(oneSentence(state.sentence), `${screen.name}: ${state.sentence}`).toBe(true);
				if (screen.button !== undefined)
					expect(state.buttons, screen.name).toContain(screen.button);
				if (screen.link !== undefined) expect(state.buttons, screen.name).toContain(screen.link);
				if (screen.command !== undefined) {
					expect(
						state.commands.some((command) => screen.command?.test(command)),
						`${screen.name}: ${state.commands.join(" | ")}`,
					).toBe(true);
				}
				await accessible(page, `${screen.name} at ${screen.path}`);
			}

			// Clear filters clears them.
			await page.goto(`${origin}/projects/EMP/activity?kind=moved`);
			await page.click("[data-activity-empty-clear]");
			await shows(page, `location.search === ""`);

			// The Backlog, last, since a project's link goes back to the last list seen: New issue, or this workflow's
			// own word that it has none.
			await page.goto(`${origin}/projects/EMP/backlog`);
			await shows(
				page,
				`document.querySelector('[data-empty-state="backlog"], [data-empty-state="no-backlog"]') !== null`,
			);
			await accessible(page, "backlog");
			expect(errors).toStrictEqual([]);
		},
	);

	it(
		"adds a folder from the browser, and asks whether a copy is another checkout or a fork",
		spawns,
		async () => {
			const m = machine();
			const atlas = m.project("atlas");
			await startService(m);
			const { page, origin } = await open(m, "/");

			// A path the page can't use is said before anything is sent; nothing is registered.
			await page.click('[data-add-folder="button"]');
			await page.waitForSelector("[data-add-folder-dialog] input[name=path]");
			await page.fill("[data-add-folder-dialog] input[name=path]", "dev/atlas");
			await page.click("[data-add-folder-submit]");
			await shows(
				page,
				`document.querySelector("[data-add-folder-dialog] [data-field-problem]") !== null`,
			);
			// A folder with no project is the service's refusal, with its way out.
			const bare = m.folder("dev/bare");
			await page.fill("[data-add-folder-dialog] input[name=path]", bare);
			await page.click("[data-add-folder-submit]");
			await shows(
				page,
				`document.querySelector("[data-add-folder-dialog]").textContent.includes("shipfr project add --init")`,
			);
			expect(projects(m).projects).toStrictEqual([]);

			await page.fill("[data-add-folder-dialog] input[name=path]", atlas);
			await page.click("[data-add-folder-submit]");
			await page.waitForURL(/\/projects\/ATL$/);
			const added = projects(m).projects;
			expect(added.map((p) => [p.key, p.path])).toStrictEqual([["ATL", atlas]]);
			// Nothing in the folder was written.
			expect(readFileSync(join(atlas, ".shipfr", "project.md"))).toStrictEqual(
				readFileSync(join(import.meta.dirname, "fixtures", "atlas", ".shipfr", "project.md")),
			);

			// A copy asks: another checkout, or a fork.
			const copy = join(m.home, "dev", "atlas-2");
			cpSync(atlas, copy, { recursive: true });
			await page.goto(`${origin}/projects`);
			await page.click("header [data-new-project-open]");
			await page.click('[data-new-project-dialog] [data-add-folder="button"]');
			await page.fill("[data-add-folder-dialog] input[name=path]", copy);
			await page.click("[data-add-folder-submit]");
			await page.waitForSelector("[data-copy-question]");
			expect(
				await js(page, `document.querySelector("[data-copy-question] legend").textContent`),
			).toContain(`ATL is registered at ${atlas}`);
			await page.click('[data-copy-answer="fork"]');
			await page.fill("[data-add-folder-dialog] input[name=name]", "Atlas fork");
			await page.click("[data-add-folder-submit]");
			await page.waitForURL(/\/projects\/[^/]+$/);
			const both = projects(m).projects;
			expect(both).toHaveLength(2);
			const fork = both.find((p) => p.path === copy);
			const original = both.find((p) => p.path === atlas);
			expect(fork?.name).toBe("Atlas fork");
			expect(fork?.uid).not.toBe(original?.uid);
			expect(readFileSync(join(copy, ".shipfr", "project.md"), "utf8")).toContain(
				`forked_from:\n  - uid: "${original?.uid}"`,
			);
		},
	);

	it(
		"mounts and unmounts docs from the browser at the revision it read, and refuses one changed since",
		spawns,
		async () => {
			const m = machine();
			const atlas = m.project("atlas");
			mkdirSync(join(atlas, "docs"));
			writeFileSync(join(atlas, "docs", "README.md"), "# Docs\n\nStart here.\n");
			mkdirSync(join(atlas, "notes"));
			writeFileSync(join(atlas, "notes", "ideas.md"), "# Ideas\n");
			run(m, atlas, "project", "add");
			await startService(m);
			const descriptor = join(atlas, ".shipfr", "project.md");
			const before = readFileSync(descriptor, "utf8");
			const { page } = await open(m, "/projects/ATL/docs");

			await emptyState(page, "docs");
			await page.click('[data-empty-state="docs"] [data-mount-docs="button"]');
			await page.waitForSelector("[data-mount-docs-dialog] [data-mount-revision]");
			const read = await js<string>(
				page,
				`document.querySelector("[data-mount-revision]").dataset.mountRevision`,
			);
			expect(read).toBe(detail(m, "ATL").descriptor.revision);

			// The descriptor changes after the dialog read it: the browser's mount is refused and nothing it sent is written.
			run(m, atlas, "doc", "mount", "notes");
			const changed = readFileSync(descriptor, "utf8");
			await page.click("[data-mount-submit]");
			await shows(
				page,
				`document.querySelector("[data-mount-refusal]")?.textContent.includes("changed since") === true`,
			);
			expect(readFileSync(descriptor, "utf8")).toBe(changed);
			// Sent again at the revision read since, it mounts: one item appended, every other byte as it was.
			await shows(
				page,
				`document.querySelector("[data-mount-revision]")?.dataset.mountRevision === ${JSON.stringify(detail(m, "ATL").descriptor.revision)}`,
			);
			await page.click("[data-mount-submit]");
			await shows(page, `document.querySelector("[data-mount-docs-dialog]") === null`);
			await shows(page, `document.querySelector('[data-doc="docs/README.md"]') !== null`);
			const mounted = readFileSync(descriptor, "utf8");
			expect(mounted.startsWith(changed.slice(0, changed.indexOf("\n---\n")))).toBe(true);
			expect(detail(m, "ATL").documentation.map((mount) => mount.key)).toStrictEqual([
				"notes",
				"docs",
			]);

			// Unmount from the overview, after a confirmation: the descriptor is back to the one with notes alone.
			await page.goto(`${new URL(page.url()).origin}/projects/ATL/overview`);
			await page.click('[data-unmount="docs"]');
			await page.waitForSelector('[data-unmount-dialog="docs"]');
			await page.click("[data-unmount-confirm]");
			await shows(page, `document.querySelector('[data-unmount="docs"]') === null`);
			expect(readFileSync(descriptor, "utf8")).toBe(changed);
			run(m, atlas, "doc", "unmount", "notes");
			expect(readFileSync(descriptor, "utf8")).toBe(before);
		},
	);

	it.skipIf(here === undefined)(
		"shows the commands, not Add a folder or Mount a folder, to a page on the network",
		spawns,
		async () => {
			const m = machine();
			const atlas = m.project("atlas");
			run(m, atlas, "project", "add");
			run(m, m.home, "service", "set", "--network");
			const { port } = await startService(m);
			const { page } = await open(m, "/projects/ATL/docs", { origin: `http://${here}:${port}` });
			await page.waitForSelector('[data-empty-state="docs"] [data-mount-docs="command"]');
			const docs = await emptyState(page, "docs");
			expect(docs.commands).toStrictEqual(["shipfr doc mount docs --project ATL"]);
			expect(await js(page, `document.querySelector('[data-mount-docs="button"]')`)).toBeNull();
			await page.goto(`http://${here}:${port}/projects`);
			await page.click("header [data-new-project-open]");
			await page.waitForSelector('[data-add-folder="command"]');
			expect(await js(page, `document.querySelector('[data-add-folder="button"]')`)).toBeNull();
		},
	);
});
