import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeFolder } from "../../../test/temp.ts";
import { mcpPrompt, PROMPT_TARGETS, quotedTitle } from "../src/issue-prompt.ts";
import {
	folderCommand,
	folderUri,
	hasLink,
	type LinkTool,
	repositoryLink,
	TOOLS,
	toolLink,
} from "../src/open-links.ts";

// SHIP-418, AC-7: whatever an issue, a project or a folder is called, a link keeps its scheme, its place and its
// parameters, and a command stays one command with one argument.

/** Names that would break out of a link or a command. The commands in them only print, since a real shell reads them. */
const HOSTILE = [
	"plain",
	"two words",
	`single ' double " back \` tick`,
	"a&q=injected&cwd=/etc",
	"a#fragment",
	"a?q=again",
	"100% %20 %00 %2",
	"plus + plus",
	"line\nbreak\r\n\ttab",
	"javascript:alert(1)",
	"../../etc/hosts",
	"-n",
	"--version",
	"$(echo INJECTED) ; echo INJECTED | cat && echo INJECTED",
	"' ; echo INJECTED ; '",
	"ünïcode 日本語 🚀",
	"\u202eright to left\u2066",
	"zero\u200bwidth",
	"claude-cli://open?q=other",
	"</a><script>alert(1)</script>",
];

const PARAMETERS: Readonly<Record<LinkTool, readonly [scheme: string, ...names: string[]]>> = {
	"claude-code": ["claude-cli:", "cwd", "q"],
	"claude-desktop": ["claude:", "folder", "q"],
	"claude-cowork": ["claude:", "folder", "q"],
	codex: ["codex:", "path", "prompt"],
	vscode: ["vscode:", "workspace", "prompt"],
};

const prompt = (title: string, ref = "ATL-42", project = "ATL"): string =>
	mcpPrompt({
		ref,
		title,
		link: `http://127.0.0.1:4310/projects/${encodeURIComponent(project)}/issues/${encodeURIComponent(ref)}`,
	});

function href(made: ReturnType<typeof toolLink>): string {
	if (!made.ok) throw new Error(made.reason);
	return made.href;
}

/** Every link ShipFR can make, one it doesn't offer yet included. */
const LINK_TOOLS = Object.keys(PARAMETERS) as LinkTool[];

describe("a tool's link", () => {
	it("is offered for each tool documented to wait for the person; Codex and Cursor get a command", () => {
		expect(TOOLS.map((tool) => [tool, hasLink(tool)])).toEqual([
			["claude-code", true],
			["claude-desktop", true],
			["claude-cowork", true],
			["codex", false],
			["vscode", true],
			["cursor", false],
		]);
	});

	it("is the one its documentation gives", () => {
		const at = "/home/dana/dev/web app";
		expect(LINK_TOOLS.map((tool) => href(toolLink(tool, at, "Fix it\nnow")))).toEqual([
			"claude-cli://open?cwd=%2Fhome%2Fdana%2Fdev%2Fweb%20app&q=Fix%20it%0Anow",
			"claude://code/new?folder=%2Fhome%2Fdana%2Fdev%2Fweb%20app&q=Fix%20it%0Anow",
			"claude://cowork/new?folder=%2Fhome%2Fdana%2Fdev%2Fweb%20app&q=Fix%20it%0Anow",
			"codex://threads/new?path=%2Fhome%2Fdana%2Fdev%2Fweb%20app&prompt=Fix%20it%0Anow",
			"vscode://agents/new?workspace=file%3A%2F%2F%2Fhome%2Fdana%2Fdev%2Fweb%2520app&prompt=Fix%20it%0Anow",
		]);
	});

	it.each(LINK_TOOLS)(
		"%s: no title, ID, project or folder changes its scheme or parameters",
		(tool) => {
			const [scheme, ...names] = PARAMETERS[tool];
			const place = href(toolLink(tool, "/plain", "x")).split("?")[0];
			for (const text of HOSTILE) {
				for (const said of [prompt(text), prompt("t", text), prompt("t", "ATL-1", text), text]) {
					// A folder named so, when the tool can take one: what it can't take is refused, never changed.
					for (const folder of ["/home/dana/dev", `/home/dana/${text}/dev`]) {
						const made = toolLink(tool, folder, said);
						if (!made.ok) {
							expect(folder).not.toBe("/home/dana/dev");
							continue;
						}
						const [before, query = "", ...more] = made.href.split("?");
						const url = new URL(made.href);
						expect([before, more, url.protocol, url.hash]).toEqual([place, [], scheme, ""]);
						const pairs = query.split("&").map((pair) => pair.split("="));
						expect(pairs.map(([name]) => name)).toEqual(names);
						expect(pairs.every((pair) => pair.length === 2)).toBe(true);
						expect(pairs.map(([, value]) => decodeURIComponent(value ?? ""))).toEqual([
							tool === "vscode" ? folderUri(folder) : folder,
							said,
						]);
						expect(made.href).toMatch(/^[\x21-\x7e]+$/);
					}
				}
			}
		},
	);

	it.each(LINK_TOOLS)("%s: no wording of the person's changes them either (SHIP-420)", (tool) => {
		const [scheme, ...names] = PARAMETERS[tool];
		for (const wording of HOSTILE) {
			for (const title of HOSTILE) {
				const link = "http://127.0.0.1:4310/projects/ATL/issues/ATL-42";
				const said = mcpPrompt(
					{ ref: "ATL-42", title, link },
					`${wording} {title} ${wording} {link}`,
				);
				const url = new URL(href(toolLink(tool, "/home/dana/dev", said)));
				expect([url.protocol, url.hash, [...url.searchParams.keys()]]).toEqual([scheme, "", names]);
				expect(url.searchParams.get(names[1] ?? "")).toBe(said);
			}
		}
	});

	it("is refused for a prompt over the tool's limit, by name, and never cut (SHIP-420)", () => {
		const at = "/home/dana/dev";
		const most: Readonly<Record<LinkTool, number>> = {
			"claude-code": 5_000,
			"claude-desktop": 13_000,
			"claude-cowork": 13_000,
			codex: 7_000,
			vscode: 7_000,
		};
		for (const tool of LINK_TOOLS) {
			expect(toolLink(tool, at, "x".repeat(most[tool]))).toMatchObject({ ok: true });
			expect(toolLink(tool, at, "x".repeat(most[tool] + 1))).toEqual({
				ok: false,
				reason: `The prompt is too long for a link to ${PROMPT_TARGETS[tool].name}.`,
			});
		}
	});

	it("refuses a folder a tool can't take, with the reason", () => {
		const refused = [
			"",
			"relative/dir",
			"-n",
			"\\\\server\\share\\web",
			"//server/share/web",
			"/home/dana/../root",
			"C:\\dev\\..\\Windows",
			"/home/dana/\u202egnp.exe",
			"/home/dana/line\nbreak",
			"/home/dana/\ud800",
		];
		for (const folder of refused) {
			for (const tool of LINK_TOOLS) {
				const made = toolLink(tool, folder, "x");
				expect([folder, made.ok]).toEqual([folder, false]);
				if (!made.ok) expect(made.reason).toMatch(/\.$/);
			}
		}
	});

	it("refuses a folder of one system in a browser on another (WSL)", () => {
		expect(toolLink("codex", "/home/dana/web", "x", "Win32")).toMatchObject({ ok: false });
		expect(toolLink("codex", "C:\\dev\\web", "x", "MacIntel")).toMatchObject({ ok: false });
		expect(toolLink("codex", "C:\\dev\\web", "x", "Win32")).toMatchObject({ ok: true });
		expect(toolLink("codex", "/home/dana/web", "x", "Linux x86_64")).toMatchObject({ ok: true });
	});

	it("refuses a link longer than its tool takes, and text no link can hold", () => {
		expect(toolLink("codex", `/${"日".repeat(900)}`, "x")).toMatchObject({ ok: false });
		expect(toolLink("codex", "/web", "broken \ud800 text")).toMatchObject({ ok: false });
	});
});

describe("the repository form, for a page on another machine", () => {
	it("names a GitHub repository, and nothing else", () => {
		expect(repositoryLink("github.com/acme/web.app", "Fix it")).toBe(
			"claude-cli://open?repo=acme%2Fweb.app&q=Fix%20it",
		);
		for (const remote of [
			null,
			"gitlab.com/acme/web",
			"github.com/acme",
			"github.com/acme/web/more",
			"github.com/acme/web&cwd=/etc",
			"github.com.evil.test/acme/web",
			"github.com/../web",
			"github.com/acme/..",
		]) {
			expect([remote, repositoryLink(remote, "x")]).toEqual([remote, null]);
		}
	});
});

describe("a folder's URI", () => {
	it("is a file URI of the same folder", () => {
		expect(folderUri("/home/dana/a b#c?d%e")).toBe("file:///home/dana/a%20b%23c%3Fd%25e");
		expect(folderUri("C:\\dev\\my app")).toBe("file:///C:/dev/my%20app");
		for (const text of HOSTILE) {
			const url = new URL(folderUri(`/x/${text}/y`));
			expect([url.protocol, url.host, url.search, url.hash]).toEqual(["file:", "", "", ""]);
		}
	});
});

describe("the command that opens a folder", () => {
	it.skipIf(process.platform === "win32")(
		"is quoted for a POSIX shell: one command, one argument, whatever the folder's name",
		async () => {
			const home = mkdtempSync(join(tmpdir(), "shipfr-open-links-"));
			try {
				for (const text of HOSTILE) {
					const folder = `/home/dana/${text}/x`;
					const codex = folderCommand("codex", folder);
					const made = folderCommand("cursor", folder);
					if (made === null) throw new Error(`no command for ${folder}`);
					expect(made.shell).toBeNull();
					// A real shell reads it, with each tool a function that prints how many arguments it got, and each.
					const run = spawnSync(
						"/bin/sh",
						[
							"-c",
							`codex() { printf '%s\\0' "$#" "$@"; }\ncursor() { codex "$@"; }\n${made.command}\n${codex?.command}`,
						],
						{ cwd: home, env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" },
					);
					expect(run.stdout.split("\0")).toEqual(["1", folder, "2", "--cd", folder, ""]);
				}
			} finally {
				await removeFolder(home);
			}
		},
	);

	it("is quoted for Windows: both shells where one form reads the same, else PowerShell", () => {
		const said = (folder: string) => folderCommand("cursor", folder);
		expect(said("C:\\dev\\web")).toEqual({ command: "cursor C:\\dev\\web", shell: null });
		expect(said("C:\\my dev\\web")).toEqual({ command: 'cursor "C:\\my dev\\web"', shell: null });
		expect(said("C:\\a & b, c")).toEqual({ command: 'cursor "C:\\a & b, c"', shell: null });
		// A backslash before the closing quote would escape it.
		expect(said("C:\\my dev\\")).toEqual({ command: 'cursor "C:\\my dev"', shell: null });
		expect(said("C:\\")).toEqual({ command: "cursor C:\\", shell: null });
		// `$`, a backtick, `%` and curly quotes read differently inside double quotes.
		expect(said("C:\\$HOME\\web")).toEqual({
			command: "cursor 'C:\\$HOME\\web'",
			shell: "PowerShell",
		});
		expect(said("C:\\%PATH%\\it's")).toEqual({
			command: "cursor 'C:\\%PATH%\\it''s'",
			shell: "PowerShell",
		});
		expect(said("C:\\“a”\\it’s")).toEqual({
			command: "cursor 'C:\\“a”\\it’’s'",
			shell: "PowerShell",
		});
	});

	it("is never made for what isn't a whole path", () => {
		for (const folder of ["", "-n", "web", "~/web", "./web"]) {
			expect([folder, folderCommand("cursor", folder)]).toEqual([folder, null]);
		}
	});
});

it("a title stays one JSON string in every prompt", () => {
	for (const text of HOSTILE) expect(JSON.parse(quotedTitle(text))).toBe(text);
});
