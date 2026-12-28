import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Envelope, HealthCheck, HealthReport, ProjectList, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { axeViolations } from "../../../test/axe.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// SHIP-357.10 (ADR 0034, call 5): one settings screen, the workspace at /settings and each project at
// /settings/projects/$ref, in light and dark with no serious axe violation. Every setting the web can't change shows a
// command that the CLI has, with the flags it names (AC-1). Health shows doctor's problems with their fixes, and a
// value set in a terminal shows on the open screen without a reload (AC-2). Every change here is made through the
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

/** Opens the board (no sign-in, ADR 0023) at `path` in a colour scheme; `origin` overrides the address. */
async function open(
	m: Machine,
	path: string,
	options: { colorScheme?: "light" | "dark"; origin?: string } = {},
): Promise<{ page: Page; errors: string[] }> {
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
	await page.goto(`${options.origin ?? new URL(link.data.url).origin}${path}`);
	await page.waitForSelector("[data-sidebar]");
	return { page, errors };
}

/** Fails with axe's own words when the page has a serious or critical violation. */
async function accessible(page: Page, where: string): Promise<void> {
	const found = await axeViolations(page);
	const lines = found.map((v) => `${v.impact} ${v.rule} (${v.help}):\n  ${v.targets.join("\n  ")}`);
	expect(lines, where).toStrictEqual([]);
}

/** Every command the screen shows to copy. */
function commands(page: Page): Promise<string[]> {
	return js(page, `[...document.querySelectorAll("[data-command]")].map((e) => e.dataset.command)`);
}

/** A command's words, with a quoted word kept whole. */
function words(command: string): string[] {
	return [...command.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? "");
}

/**
 * Whether the CLI has the command: `shipfr <words> --help` names it in its usage, takes as many arguments as are
 * given (`<name>`, `[path]`), and lists every flag given. Placeholders (`<folder>`) count as arguments.
 */
function realCommand(m: Machine, command: string, helps: Map<string, string>): string | null {
	const [first, ...rest] = words(command);
	if (first !== "shipfr") return `${command}: not a shipfr command`;
	const head: string[] = [];
	for (const word of rest) {
		if (word.startsWith("-") || word.startsWith("<") || /[./,]/.test(word) || head.length === 2)
			break;
		head.push(word);
	}
	const key = head.join(" ");
	let help = helps.get(key);
	if (help === undefined) {
		const out = shipfr([...head, "--help"], m.home, m);
		if (out.code !== 0) return `${command}: shipfr ${key} --help exits ${out.code}`;
		help = out.stdout;
		helps.set(key, help);
	}
	const usage = /^Usage: shipfr (.*)$/m.exec(help)?.[1] ?? "";
	const path = usage.split(" [options]")[0] ?? "";
	const named = path.split(" ");
	if (!rest.join(" ").startsWith(path)) return `${command}: the CLI's usage is ${usage}`;
	const after = rest.slice(named.length);
	const flags = after.filter((word) => word.startsWith("--"));
	for (const flag of flags) {
		if (flag !== "--project" && !help.includes(`${flag} `) && !help.includes(`${flag}\n`)) {
			return `${command}: shipfr ${path} has no ${flag}`;
		}
	}
	// Arguments: the words that aren't flags or a flag's value.
	const args: string[] = [];
	for (let i = 0; i < after.length; i += 1) {
		const word = after[i] ?? "";
		if (word.startsWith("--")) {
			const takesValue = new RegExp(`${word} <`).test(help) || word === "--project";
			if (takesValue) i += 1;
			continue;
		}
		args.push(word);
	}
	const slots = (usage.match(/<[^>]+>|\[[^\]]+\]/g) ?? []).filter((slot) => slot !== "[options]");
	if (args.length > slots.length)
		return `${command}: shipfr ${path} takes ${slots.length} arguments`;
	return null;
}

/** The failures and warnings doctor finds outside the install checks, which judge the terminal they run in. */
function doctorProblems(m: Machine): HealthCheck[] {
	const out = shipfr(["doctor", "--all", "--json"], m.home, m);
	const envelope = JSON.parse(out.stdout) as Envelope<HealthReport>;
	const report = envelope.ok
		? envelope.data
		: (envelope.error.details as { report: HealthReport }).report;
	return report.checks.filter(
		(check) => check.group !== "install" && (check.status === "fail" || check.status === "warn"),
	);
}

describe.skipIf(browser === null)("the settings screen (SHIP-357.10)", () => {
	it.each(["light", "dark"] as const)(
		"shows the workspace's and a project's settings, each command a real one, with no serious axe violation, in %s",
		spawns,
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			mkdirSync(join(atlas, "docs"));
			writeFileSync(join(atlas, "docs", "README.md"), "# Docs\n");
			run(m, atlas, "project", "add");
			run(m, atlas, "doc", "mount", "docs");
			run(m, m.home, "agent", "add", "claude-1", "--client", "claude-code");
			run(m, m.home, "settings", "set", "retention.activity_kinds", "issue.created,issue.moved");
			await startService(m);
			const { page, errors } = await open(m, "/settings", { colorScheme });
			await shows(
				page,
				`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
			);
			await shows(page, `document.querySelector("[data-health-summary]") !== null`);
			await shows(
				page,
				`document.querySelector('[data-setting="limits.document_bytes"]') !== null`,
			);
			await shows(page, `document.querySelector('[data-setting="agent:claude-1"]') !== null`);
			await shows(page, `document.querySelector('[data-setting="data-folder"]') !== null`);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-settings-section]")].map((e) => e.dataset.settingsSection)`,
				),
			).toStrictEqual([
				"health",
				"service",
				"machine",
				"limits",
				"retention",
				"agents",
				"browser",
				"open-in",
			]);
			// The list of sections: the workspace, then each project.
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-settings-link]")].map((e) => e.textContent.trim())`,
				),
			).toStrictEqual(["Workspace", "AtlasATL"]);
			expect(
				await js(
					page,
					`document.querySelector('[data-setting="retention.activity_kinds"] [data-setting-value]').textContent`,
				),
			).toBe("issue.created, issue.moved");
			await accessible(page, "the workspace's settings");
			const shown = await commands(page);

			// A project's settings, from the list.
			await page.click('[data-settings-link] >> text="Atlas"');
			await page.waitForURL(/\/settings\/projects\/ATL$/);
			await shows(page, `document.querySelector("[data-workflow-states]") !== null`);
			await shows(page, `document.querySelector('[data-mounts] li') !== null`);
			expect(
				await js(
					page,
					`[...document.querySelectorAll("[data-settings-section]")].map((e) => e.dataset.settingsSection)`,
				),
			).toStrictEqual(["project", "location", "workflow", "mounts", "repositories", "archive"]);
			expect(await js(page, `document.querySelector('[data-setting="key"] dd').textContent`)).toBe(
				"ATL",
			);
			expect(
				await js(page, `document.querySelector("[data-settings-templates]").textContent`),
			).toContain("Templates and custom fields have no file format");
			expect(await js(page, `document.querySelector('[data-mount-docs="button"]') !== null`)).toBe(
				true,
			);
			await accessible(page, "a project's settings");
			shown.push(...(await commands(page)));

			// Every command shown is the CLI's, with the flags it names.
			expect(shown).toEqual(
				expect.arrayContaining([
					"shipfr settings set retention.activity_kinds issue.created,issue.moved",
					"shipfr service set --network",
					"shipfr workflow use <workflow> --project ATL",
					"shipfr project unregister ATL",
				]),
			);
			const helps = new Map<string, string>();
			const wrong = [...new Set(shown)]
				.filter((command) => command.startsWith("shipfr "))
				.map((command) => realCommand(m, command, helps))
				.filter((problem) => problem !== null);
			expect(wrong).toStrictEqual([]);
			expect(errors).toStrictEqual([]);
		},
	);

	it(
		"shows doctor's problems with their fixes, and a value or a mount changed by the CLI without a reload",
		spawns,
		async () => {
			const m = machine();
			const atlas = m.project("atlas");
			mkdirSync(join(atlas, "docs"));
			writeFileSync(join(atlas, "docs", "README.md"), "# Docs\n");
			run(m, atlas, "project", "add");
			// A planted problem: a registered project whose folder moved away.
			const gone = m.folder("dev/gone");
			run(m, gone, "project", "add", "--init", "--key", "GON", "--name", "Gone");
			renameSync(gone, `${gone}-moved`);
			await startService(m);
			const problems = doctorProblems(m);
			expect(problems.map((check) => `${check.group}/${check.name}:${check.status}`)).toContain(
				"project/state:fail",
			);

			const { page, errors } = await open(m, "/settings");
			await shows(page, `document.querySelector("[data-health-problems]") !== null`);
			const findings = await js<{ check: string; status: string; text: string; fix: string }[]>(
				page,
				`[...document.querySelectorAll("[data-health-finding]")].map((e) => ({
				check: e.dataset.healthCheck,
				status: e.dataset.healthFinding,
				text: e.querySelector("p").textContent,
				fix: (e.querySelector("[data-command]")?.dataset.command) ?? e.querySelector("[data-health-fix]")?.textContent ?? "",
			}))`,
			);
			// Each problem doctor finds is on the screen, failures first, with its fix.
			expect(findings.map((f) => `${f.check}:${f.status}`).sort()).toStrictEqual(
				problems.map((check) => `${check.group}/${check.name}:${check.status}`).sort(),
			);
			expect(findings[0]?.status).toBe("fail");
			for (const check of problems) {
				const finding = findings.find((f) => f.check === `${check.group}/${check.name}`);
				expect(finding?.text).toContain(check.message);
				expect(finding?.fix.replace(/^Fix: /, "")).toBe((check.fix ?? "").replaceAll("`", ""));
			}

			// A limit set in a terminal shows on the open screen, without a reload.
			await page.evaluate(`window.__sameDocument = true`);
			run(m, m.home, "settings", "set", "limits.document_bytes", "2MiB");
			await showsLive(
				page,
				`document.querySelector('[data-setting="limits.document_bytes"] [data-setting-value]').textContent === "2 MiB"`,
			);
			expect(
				await js(
					page,
					`document.querySelector('[data-setting="limits.document_bytes"] [data-command]').dataset.command`,
				),
			).toBe("shipfr settings set limits.document_bytes 2MiB");

			// Unregistering the moved project, as its fix says, clears its problem.
			run(m, m.home, "project", "unregister", gone);
			await showsLive(
				page,
				`document.querySelector('[data-health-check="project/state"]') === null`,
			);

			// A project's mount added by the CLI shows on its open settings, and Archive archives it.
			await page.click('[data-settings-link] >> text="Atlas"');
			await shows(page, `document.querySelector('[data-empty-state="overview-mounts"]') !== null`);
			run(m, atlas, "doc", "mount", "docs");
			await showsLive(page, `document.querySelector("[data-mounts] li") !== null`);
			await page.click('[data-settings-archive="archive"]');
			await shows(page, `document.querySelector('[data-settings-archive="unarchive"]') !== null`);
			const listed = JSON.parse(
				run(m, m.home, "project", "list", "--json"),
			) as Envelope<ProjectList>;
			if (!listed.ok) throw new Error("no list");
			expect(listed.data.projects.find((p) => p.key === "ATL")?.archived_at).not.toBeNull();
			expect(await js(page, `window.__sameDocument`)).toBe(true);
			expect(errors).toStrictEqual([]);
		},
	);

	it(
		"opens from the sidebar, G then comma and the palette: a project's own settings in a project",
		spawns,
		async () => {
			const m = machine();
			run(m, m.project("atlas"), "project", "add");
			await startService(m);
			const { page } = await open(m, "/");
			await page.keyboard.press("g");
			await page.keyboard.press(",");
			await page.waitForURL(/\/settings$/);
			await shows(page, `document.querySelector('[data-settings="workspace"]') !== null`);
			await page.goto(page.url().replace(/\/settings$/, "/projects/ATL/overview"));
			await page.waitForSelector("[data-settings-open]");
			await page.click("[data-settings-open]");
			await page.waitForURL(/\/settings\/projects\/ATL$/);
			await page.goto(page.url().replace(/\/settings\/projects\/ATL$/, "/my-work"));
			// The palette comes with the projects, a moment after the sidebar: Ctrl+K before that opens nothing.
			await page.waitForSelector('[data-sidebar] a[href*="/projects/ATL"]');
			await page.keyboard.press("Control+k");
			await page.keyboard.type("Open settings");
			await page.keyboard.press("Enter");
			await page.waitForURL(/\/settings$/);
		},
	);

	it.skipIf(here === undefined)(
		"shows health, the home and the data folder on this machine only, and the limits to a page on the network, each command a real one",
		spawns,
		async () => {
			const m = machine();
			run(m, m.project("atlas"), "project", "add");
			run(m, m.home, "service", "set", "--network");
			const { port } = await startService(m);
			const { page, errors } = await open(m, "/settings", { origin: `http://${here}:${port}` });
			await shows(
				page,
				`document.querySelectorAll('[data-settings-unread="local_only"]').length === 2`,
			);
			expect(
				await js(
					page,
					`[...document.querySelectorAll('[data-settings-unread="local_only"]')].map((e) => e.closest("[data-settings-section]").dataset.settingsSection)`,
				),
			).toStrictEqual(["health", "machine"]);
			await shows(
				page,
				`document.querySelector('[data-setting="limits.document_bytes"]') !== null`,
			);
			// No path on this machine reaches the page: not the data folder, not where the settings are kept.
			expect(await js(page, "document.body.textContent")).not.toContain(m.data);
			const shown = await commands(page);

			// A project's settings show the mount command in place of Mount a folder (CopyCommand's `data-command`).
			await page.goto(`http://${here}:${port}/settings/projects/ATL`);
			await page.waitForSelector('[data-mount-docs="command"] [data-command]');
			expect(await js(page, `document.querySelector('[data-mount-docs="button"]')`)).toBeNull();
			shown.push(...(await commands(page)));
			expect(shown).toEqual(
				expect.arrayContaining([
					"shipfr doctor --all",
					"shipfr doc mount docs --project ATL",
					"shipfr project bind --project ATL",
				]),
			);
			const helps = new Map<string, string>();
			const wrong = [...new Set(shown)]
				.filter((command) => command.startsWith("shipfr "))
				.map((command) => realCommand(m, command, helps))
				.filter((problem) => problem !== null);
			expect(wrong).toStrictEqual([]);
			expect(errors).toStrictEqual([]);
		},
	);
});

// ADR 0034 (2026-12-09): a page on the network is told no place on the machine ShipFR runs on. The projects list, a
// project's overview and its settings show "Shown on the machine ShipFR runs on" where a folder would be, with the
// commands naming a placeholder, in light and dark with no serious axe violation; loopback still shows the folder.
describe.skipIf(browser === null || here === undefined)("a page on the network (ADR 0034)", () => {
	it.each(["light", "dark"] as const)(
		"shows no path on the projects list, the overview or the settings, in %s",
		spawns,
		async (colorScheme) => {
			const m = machine();
			const atlas = m.project("atlas");
			const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", ...NO_GIT_MAINTENANCE];
			const git = (...args: string[]) =>
				execFileSync("git", [...config, ...args], {
					cwd: atlas,
					env: { ...process.env, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
					stdio: "ignore",
				});
			git("init", "-q", "-b", "main");
			git("add", "-A");
			git("commit", "-qm", "start");
			run(m, atlas, "project", "add");
			const copy = join(m.home, "dev", "atlas-copy");
			cpSync(atlas, copy, { recursive: true });
			run(m, copy, "project", "add", "--attach");
			run(m, m.home, "service", "set", "--network");
			const { port } = await startService(m);
			const origin = `http://${here}:${port}`;
			const { page, errors } = await open(m, "/projects", { origin, colorScheme });
			await shows(
				page,
				`document.documentElement.classList.contains("dark") === ${colorScheme === "dark"}`,
			);
			const noPath = async (where: string) => {
				const html = (await js(page, "document.documentElement.outerHTML")) as string;
				expect(html.includes(m.root), where).toBe(false);
				await accessible(page, where);
			};

			await shows(
				page,
				`document.querySelector("[data-project-location] [data-path-hidden]") !== null`,
			);
			expect(
				await js(
					page,
					`document.querySelector("[data-project-location] [data-path-hidden]").textContent`,
				),
			).toBe("Shown on the machine ShipFR runs on");
			await noPath("the projects list");

			// The new-project form says where it creates the folder without the home's path.
			await page.click("header [data-new-project-open]");
			await page.waitForSelector("[data-new-project-dialog] input[name=key]");
			await page.fill("[data-new-project-dialog] input[name=key]", "ORB");
			await page.fill("[data-new-project-dialog] input[name=name]", "Orbit Launch");
			await shows(
				page,
				`document.querySelector("[data-new-project-dialog]").textContent.includes("Creates orbit-launch inside the ShipFR home.")`,
			);
			expect(await js(page, `document.querySelector("[data-new-project-path]") === null`)).toBe(
				true,
			);
			await noPath("the new-project form");
			await page.keyboard.press("Escape");
			await shows(page, `document.querySelector("[data-new-project-dialog]") === null`);

			await page.goto(`${origin}/projects/ATL/overview`);
			await shows(page, `document.querySelector("dd [data-path-hidden]") !== null`);
			// Each of the overview's three reads shows its section's count once it is in, so the check sees the whole page
			// and not an empty state that arrives while axe runs (SHIP-389).
			await shows(
				page,
				`["goals", "status", "doc-mounts"].every((s) => document.querySelector(\`[data-overview-section="overview-\${s}"] h2 span\`) !== null)`,
			);
			await noPath("the overview");

			await page.goto(`${origin}/settings/projects/ATL`);
			await shows(
				page,
				`document.querySelector('[data-setting="folder"] [data-path-hidden]') !== null`,
			);
			await shows(page, `document.querySelector("[data-checkout] [data-path-hidden]") !== null`);
			// The descriptor comes with the project's own read, after the list's.
			await shows(
				page,
				`document.querySelector('[data-setting="descriptor"] dd')?.textContent === ".shipfr/project.md"`,
			);
			const shown = await commands(page);
			expect(shown).toContain("shipfr project detach <folder>");
			await noPath("a project's settings");
			expect(errors).toStrictEqual([]);

			// On this machine's loopback the same screen shows the folder.
			const local = await open(m, "/settings/projects/ATL", { colorScheme });
			await shows(
				local.page,
				`document.querySelector('[data-setting="folder"] dd')?.textContent.includes(${JSON.stringify(atlas)}) === true`,
			);
			expect(local.errors).toStrictEqual([]);
		},
	);
});
