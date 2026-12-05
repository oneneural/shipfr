import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, WebOpen } from "@shipfr/contracts";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { type Machine, shipfr, startService } from "./service-harness.ts";
import { browser, js, shows } from "./web-harness.ts";

// SHIP-282.11: what the move brings in, in a real browser (web-harness.ts): where each project lives, a home
// project's bindings, an issue's parent, sub-issues and milestone, the milestones page with its progress and its
// issues by state, live, decisions grouped in the docs with their status, and record IDs in rendered text linked.
// Every change here is a ShipFR write, whose event needs no file event, so this file runs with the rest of the suite.

function run(m: Machine, cwd: string, args: readonly string[]): string {
	const result = shipfr(args, cwd, m);
	if (result.code !== 0) throw new Error(`shipfr ${args.join(" ")}: ${result.stderr}`);
	return result.stdout;
}

function git(m: Machine, cwd: string, ...args: string[]): void {
	const result = spawnSync("git", args, {
		cwd,
		env: {
			PATH: process.env.PATH,
			HOME: m.home,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.invalid",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.invalid",
		},
		encoding: "utf8",
	});
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * ShipFR in the home (`~/ShipFR/shipfr`) with SHIP-1 and its children SHIP-1.1 (done, in m-1) and SHIP-1.2, SHIP-1
 * in m-1 too, decision-1 (accepted) and doc-1, and a bound repository; Atlas in a folder of its own.
 */
async function openBoard(): Promise<{ m: Machine; ship: string; page: Page }> {
	const m = machine();
	run(m, m.home, ["project", "create", "SHIP", "--name", "ShipFR"]);
	const ship = join(m.home, "ShipFR", "shipfr");
	const atlas = m.project("atlas");
	run(m, atlas, ["project", "add"]);

	run(m, ship, ["issue", "create", "--title", "Build what the move needs"]);
	run(m, ship, ["issue", "create", "--parent", "SHIP-1", "--title", "Decide the formats"]);
	const body = join(m.home, "body.md");
	writeFileSync(
		body,
		"Per decision-1 and doc-1, after SHIP-1.1. `doc-1` in code stays code; decision-9 is no record.\n",
	);
	run(m, ship, [
		"issue",
		"create",
		"--parent",
		"SHIP-1",
		"--title",
		"Show it in the browser",
		"--body-file",
		body,
	]);
	run(m, ship, ["issue", "edit", "SHIP-1.1", "--status", "done"]);
	run(m, ship, ["milestone", "create", "--title", "Move onto ShipFR"]);
	run(m, ship, ["issue", "edit", "SHIP-1", "--milestone", "m-1"]);
	run(m, ship, ["issue", "edit", "SHIP-1.1", "--milestone", "m-1"]);
	run(m, ship, [
		"doc",
		"create",
		"decisions",
		"--series",
		"decision",
		"--title",
		"Keep the files",
		"--status",
		"accepted",
	]);
	run(m, ship, [
		"doc",
		"create",
		"docs",
		"--series",
		"doc",
		"--title",
		"Roadmap",
		"--status",
		"current",
	]);

	const code = m.folder("dev/code");
	git(m, code, "init", "-q", "-b", "main");
	git(m, code, "remote", "add", "origin", "git@github.com:example/code.git");
	git(m, code, "commit", "-q", "--allow-empty", "-m", "code");
	run(m, code, ["project", "bind", "--project", "SHIP"]);

	await startService(m);
	const open = JSON.parse(
		shipfr(["open", "--no-browser", "--json"], ship, m).stdout,
	) as Envelope<WebOpen>;
	if (!open.ok) throw new Error(JSON.stringify(open.error));
	const context = await (browser as Browser).newContext({ viewport: { width: 1440, height: 900 } });
	onTestFinished(() => context.close());
	const page = await context.newPage();
	await page.goto(open.data.url);
	await page.waitForSelector('[data-issue="SHIP-1"]');
	return { m, ship, page };
}

/** Opens a URL of the app in the same browser. */
async function visit(page: Page, path: string): Promise<void> {
	await page.goto(new URL(path, page.url()).href);
}

const texts = (selector: string, attribute: string): string =>
	`[...document.querySelectorAll('${selector}')].map((e) => e.getAttribute("${attribute}"))`;

describe.skipIf(browser === null)("what the move brings in, in a browser (SHIP-282.11)", () => {
	it("shows where each project lives and the home project's bindings", async () => {
		const { m, page } = await openBoard();
		expect(
			await js(page, texts("nav[aria-label=Workspace] a[data-location]", "data-location")),
		).toStrictEqual(["folder", "home"]);
		expect(
			await js(page, `document.querySelector('a[data-location="home"]').getAttribute("title")`),
		).toBe(`In the home: ${join(m.home, "ShipFR", "shipfr")}`);

		// G then O: the overview, with the bound repository and this machine's checkout.
		await page.keyboard.press("g");
		await page.keyboard.press("o");
		await shows(page, `location.pathname === "/projects/SHIP/overview"`);
		await shows(page, `document.querySelector("[data-repository]") !== null`);
		expect(
			await js(page, `document.querySelector("[data-project-location]").dataset.projectLocation`),
		).toBe("home");
		expect(await js(page, texts("[data-repository]", "data-repository"))).toStrictEqual(["code"]);
		expect(await js(page, `document.querySelector("[data-repository]").textContent`)).toContain(
			"github.com/example/code",
		);
		expect(await js(page, texts("[data-repository-local]", "data-repository-local"))).toStrictEqual(
			[join(m.home, "dev", "code")],
		);
	});

	it("shows an issue's parent, its sub-issues with their states, and its milestone", async () => {
		const { page } = await openBoard();
		await visit(page, "/projects/SHIP/issues/SHIP-1");
		await shows(page, `document.querySelectorAll("[data-sub-issue]").length === 2`);
		expect(await js(page, texts("[data-sub-issue]", "data-sub-issue"))).toStrictEqual([
			"SHIP-1.1",
			"SHIP-1.2",
		]);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("[data-sub-issue]")].map((e) => e.textContent)`,
			),
		).toStrictEqual([
			"DoneSHIP-1.1Decide the formatsDone",
			"To DoSHIP-1.2Show it in the browserTo Do",
		]);
		expect(await js(page, `document.querySelector("[data-sub-issues] h2").textContent`)).toContain(
			"1/2",
		);
		expect(await js(page, `document.querySelector("[data-milestone]").dataset.milestone`)).toBe(
			"m-1",
		);

		// Each with its state's icon (named by its title) and label.
		// A child: its parent in the rail and the breadcrumb, opening the parent.
		await page.click('[data-sub-issue="SHIP-1.2"] a');
		await shows(page, `location.pathname === "/projects/SHIP/issues/SHIP-1.2"`);
		await shows(page, `document.querySelector('[data-issue-links="parent"]') !== null`);
		expect(
			await js(page, `document.querySelector('[data-issue-links="parent"]').textContent`),
		).toContain("SHIP-1To DoBuild what the move needs");
		expect(await js(page, `document.querySelector("[data-breadcrumb-parent]").textContent`)).toBe(
			"SHIP-1",
		);

		// Its milestone opens the milestone's page.
		await visit(page, "/projects/SHIP/issues/SHIP-1.1");
		await shows(page, `document.querySelector('[data-milestone="m-1"]') !== null`);
		await page.click('[data-milestone="m-1"]');
		await shows(page, `location.pathname === "/projects/SHIP/milestones/m-1"`);
	});

	it("links record IDs and issue IDs in rendered text, and leaves code and unknown IDs alone", async () => {
		const { page } = await openBoard();
		await visit(page, "/projects/SHIP/issues/SHIP-1.2");
		await shows(page, `document.querySelector('a[data-record-ref="decision-1"]') !== null`);
		expect(
			await js(
				page,
				`document.querySelector('a[data-record-ref="decision-1"]').getAttribute("href")`,
			),
		).toBe("/projects/SHIP/docs/decisions/decision-1-keep-the-files.md");
		expect(
			await js(page, `document.querySelector('a[data-record-ref="decision-1"]').textContent`),
		).toBe("decision-1· accepted");
		expect(
			await js(page, `document.querySelector('a[data-record-ref="doc-1"]').getAttribute("href")`),
		).toBe("/projects/SHIP/docs/docs/doc-1-roadmap.md");
		await shows(page, `document.querySelector('a[data-issue-ref="SHIP-1.1"]') !== null`);
		expect(await js(page, `document.querySelectorAll("a[data-record-ref]").length`)).toBe(2);
		expect(
			await js(
				page,
				`[...document.querySelectorAll("code")].some((c) => c.textContent === "doc-1")`,
			),
		).toBe(true);
		// In the app, not a reload.
		await page.evaluate("window.__sameDocument = true");
		await page.click('a[data-record-ref="decision-1"]');
		await shows(
			page,
			`location.pathname === "/projects/SHIP/docs/decisions/decision-1-keep-the-files.md"`,
		);
		expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);
	});

	it("groups decisions in the docs with their status, and shows a record's ID and status on its page", async () => {
		const { page } = await openBoard();
		await visit(page, "/projects/SHIP/docs/docs/doc-1-roadmap.md");
		await shows(page, `document.querySelector("[data-decisions]") !== null`);
		expect(await js(page, texts("[data-decision]", "data-decision"))).toStrictEqual(["decision-1"]);
		expect(
			await js(
				page,
				`document.querySelector("[data-decision] [data-record-status]").dataset.recordStatus`,
			),
		).toBe("accepted");
		await page.click('[data-decision="decision-1"]');
		await shows(page, `document.querySelector("[data-record-id]")?.textContent === "decision-1"`);
		expect(
			await js(
				page,
				`document.querySelector("[data-doc-page] [data-record-status]").dataset.recordStatus`,
			),
		).toBe("accepted");
	});

	it("lists milestones with their progress, opens one with its issues by state, and follows changes live", async () => {
		const { m, ship, page } = await openBoard();
		await page.keyboard.press("g");
		await page.keyboard.press("m");
		await shows(page, `location.pathname === "/projects/SHIP/milestones"`);
		await shows(page, `document.querySelector('[data-milestone-row="m-1"]') !== null`);
		const row = `document.querySelector('[data-milestone-row="m-1"]')`;
		expect(
			await js(page, `${row}.querySelector("[data-milestone-progress]").dataset.milestoneProgress`),
		).toBe("1/2");
		expect(
			await js(page, `${row}.querySelector("[data-milestone-status]").dataset.milestoneStatus`),
		).toBe("open");
		await page.evaluate("window.__sameDocument = true");

		// A milestone write and an issue write reach the list without a reload.
		run(m, ship, ["milestone", "edit", "m-1", "--title", "Move ShipFR onto ShipFR"]);
		await shows(page, `${row}.textContent.includes("Move ShipFR onto ShipFR")`);
		run(m, ship, ["milestone", "create", "--title", "Public beta"]);
		await shows(page, `document.querySelector('[data-milestone-row="m-2"]') !== null`);

		await page.click('[data-milestone-row="m-1"]');
		await shows(page, `location.pathname === "/projects/SHIP/milestones/m-1"`);
		await shows(page, `document.querySelectorAll("[data-milestone-group]").length === 2`);
		expect(await js(page, texts("[data-milestone-group]", "data-milestone-group"))).toStrictEqual([
			"todo",
			"done",
		]);
		expect(await js(page, texts("[data-milestone-issue]", "data-milestone-issue"))).toStrictEqual([
			"SHIP-1",
			"SHIP-1.1",
		]);

		// Marked done with an open issue: said, live; then the issue done moves the progress.
		run(m, ship, ["milestone", "edit", "m-1", "--status", "done"]);
		await shows(
			page,
			`document.querySelector("[data-done-with-open]")?.textContent === "Marked done with 1 open issue"`,
		);
		run(m, ship, ["issue", "edit", "SHIP-1", "--status", "done"]);
		await shows(
			page,
			`document.querySelector("[data-milestone-page] [data-milestone-progress]")?.dataset.milestoneProgress === "2/2"`,
		);
		expect(await js(page, `document.querySelector("[data-done-with-open]")`)).toBeNull();
		expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);
	});
});
