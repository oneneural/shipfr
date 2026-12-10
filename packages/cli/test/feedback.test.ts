import { describe, expect, it } from "vitest";
import { feedbackUrl } from "../src/commands/feedback.ts";
import { type CliIo, runCli } from "../src/index.ts";

// `shipfr feedback` (SHIP-366): it builds a link to a GitHub issue form and hands it to the browser. Nothing else: no
// API, no service, no file, no request of its own. Every other port here throws when touched.

const BUG = "https://github.com/oneneural/shipfr/issues/new?template=bug_report.yml";
const IDEA = "https://github.com/oneneural/shipfr/issues/new?template=feature_request.yml";

async function run(
	argv: string[],
	{
		host = { platform: "darwin", node: "v26.13.1" },
		browser = async () => true,
	}: {
		host?: CliIo["host"] | null;
		browser?: (url: string) => Promise<boolean>;
	} = {},
): Promise<{ code: number; stdout: string; stderr: string; opened: string[]; touched: string[] }> {
	let stdout = "";
	let stderr = "";
	const opened: string[] = [];
	const touched: string[] = [];
	// Any use of a port but the browser is recorded and fails the call: feedback needs none of them.
	const refuse = (name: string) => () => {
		touched.push(name);
		throw new Error(`shipfr feedback used ${name}`);
	};
	const port = <T extends object>(name: string): T =>
		new Proxy({} as T, {
			get: (_target, key) =>
				typeof key === "symbol" ? undefined : refuse(`${name}.${String(key)}`),
		});
	const code = await runCli({
		argv,
		version: "0.12.0",
		cwd: "/home/dana/dev/atlas",
		env: { HOME: "/home/dana", SHIPFR_ACTOR: "ship-1" },
		stdout: { write: (text: string) => (stdout += text) },
		stderr: { write: (text: string) => (stderr += text) },
		stdin: { readAll: refuse("stdin.readAll") },
		api: port("api"),
		service: port("service"),
		mcp: port("mcp"),
		holders: port("holders"),
		browser: {
			open: async (url) => {
				opened.push(url);
				return browser(url);
			},
		},
		readFile: refuse("readFile"),
		writeFile: refuse("writeFile"),
		writeNewFile: refuse("writeNewFile"),
		exportArchive: refuse("exportArchive"),
		exportSite: refuse("exportSite"),
		writeBackup: refuse("writeBackup"),
		restoreBackupInto: refuse("restoreBackupInto"),
		trustBackupKey: refuse("trustBackupKey"),
		checkProject: refuse("checkProject"),
		...(host === null ? {} : { host }),
	} satisfies CliIo);
	return { code, stdout, stderr, opened, touched };
}

describe("shipfr feedback", () => {
	it("opens the bug report form with the ShipFR version, the OS name and the Node version, and touches nothing else", async () => {
		const result = await run(["feedback"]);
		expect(result.code, result.stderr).toBe(0);
		const url = `${BUG}&version=0.12.0&os=macOS&node=v26.13.1`;
		expect(result.opened).toEqual([url]);
		expect(result.touched).toEqual([]);
		expect(result.stdout).toBe(
			`Opened the bug report form in your browser:\n${url}\nShipFR sends nothing: read the form, then submit it on GitHub.\n`,
		);
		expect(result.stderr).toBe("");
	});

	it("--bug is the same form, and --idea the feature request form, which asks for no Node version", async () => {
		expect((await run(["feedback", "--bug"])).opened).toEqual([
			`${BUG}&version=0.12.0&os=macOS&node=v26.13.1`,
		]);
		const idea = await run(["feedback", "--idea"]);
		expect(idea.code).toBe(0);
		expect(idea.opened).toEqual([`${IDEA}&version=0.12.0&os=macOS`]);
		expect(idea.stdout).toContain("Opened the feature request form in your browser:");
	});

	it("puts only the template, version, OS and Node in the link: no path, project, actor or home", async () => {
		const { opened } = await run(["feedback"]);
		const link = new URL(opened[0] ?? "");
		expect(link.origin + link.pathname).toBe("https://github.com/oneneural/shipfr/issues/new");
		expect([...link.searchParams.keys()]).toEqual(["template", "version", "os", "node"]);
		for (const privateValue of ["dana", "atlas", "ship-1", "/home"]) {
			expect(opened[0]).not.toContain(privateValue);
		}
	});

	it("names the OS as the forms' examples do, and any other platform by its own name", () => {
		const os = (platform: string) =>
			new URL(
				feedbackUrl("bug", { version: "1.0.0", platform, node: "v24.16.0" }),
			).searchParams.get("os");
		expect(["darwin", "linux", "win32", "freebsd", "aix"].map(os)).toEqual([
			"macOS",
			"Linux",
			"Windows",
			"freebsd",
			"aix",
		]);
	});

	it("leaves the OS and Node out when it doesn't know the machine", async () => {
		expect((await run(["feedback"], { host: null })).opened).toEqual([`${BUG}&version=0.12.0`]);
	});

	it("encodes a pre-release version as a query value", () => {
		expect(feedbackUrl("idea", { version: "0.12.0-pre.1+build 7" })).toBe(
			`${IDEA}&version=0.12.0-pre.1%2Bbuild+7`,
		);
	});

	it("prints the link and opens nothing with --no-browser", async () => {
		const result = await run(["feedback", "--idea", "--no-browser"]);
		expect(result.code).toBe(0);
		expect(result.opened).toEqual([]);
		expect(result.stdout).toBe(
			`Open the feature request form in your browser:\n${IDEA}&version=0.12.0&os=macOS\nShipFR sends nothing: read the form, then submit it on GitHub.\n`,
		);
		expect(result.stderr).toBe("");
	});

	it("prints the link with a warning when no browser starts", async () => {
		const result = await run(["feedback"], { browser: async () => false });
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(`${BUG}&version=0.12.0&os=macOS&node=v26.13.1\n`);
		expect(result.stderr).toContain("No browser could be started");
	});

	it("answers one envelope with --json: the form, its link and whether a browser opened", async () => {
		const result = await run(["feedback", "--json", "--no-browser"]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({
			schema_version: 1,
			ok: true,
			command: "feedback",
			data: { form: "bug", url: `${BUG}&version=0.12.0&os=macOS&node=v26.13.1`, opened: false },
			meta: { warnings: [] },
		});
		const failedBrowser = await run(["feedback", "--json"], { browser: async () => false });
		expect(JSON.parse(failedBrowser.stdout)).toMatchObject({
			ok: true,
			data: { opened: false },
			meta: { warnings: [{ code: "browser.open_failed", severity: "warning" }] },
		});
	});

	it("refuses both forms at once, an argument and --project, as usage errors with the message users see", async () => {
		for (const [argv, message] of [
			[["feedback", "--bug", "--idea"], "Pick one form: --bug or --idea."],
			[
				["feedback", "crash"],
				"Too many arguments for 'feedback'. Expected 0 arguments but got 1: crash.",
			],
			[["feedback", "--project", "ATL"], "feedback takes no --project."],
		] as const) {
			const result = await run([...argv, "--json"]);
			expect(result.code, argv.join(" ")).toBe(2);
			expect(JSON.parse(result.stdout)).toMatchObject({
				ok: false,
				command: "feedback",
				error: { code: "invalid_input", category: "invalid_argument", message },
			});
			expect(result.opened).toEqual([]);
			expect(result.touched).toEqual([]);
		}
	});
});
