import { describe, expect, it } from "vitest";
import { type FolderFacts, folderPlan } from "../src/open-folder.ts";
import { TOOLS } from "../src/open-links.ts";
import {
	defaultStep,
	showTool,
	type Tool,
	type ToolChoices,
	toolsFromValue,
	toolsValue,
} from "../src/open-tools.ts";

// SHIP-420: the tools a person shows, the default, and what the shortcut does. An old cookie never hides a new tool, and
// the shortcut never opens a folder the menu wouldn't have chosen.

const without = (...hidden: Tool[]): Tool[] => TOOLS.filter((tool) => !hidden.includes(tool));

describe("the tools a cookie keeps", () => {
	it.each<[why: string, text: string | undefined, shown: readonly Tool[], preferred: Tool | null]>([
		["nothing kept", undefined, TOOLS, null],
		["an empty value", "", TOOLS, null],
		["a default only", "vscode", TOOLS, "vscode"],
		["hidden ones only", ".codex.cursor", without("codex", "cursor"), null],
		["both", "claude-code.cursor", without("cursor"), "claude-code"],
		["a default that is hidden too", "cursor.cursor", without("cursor"), null],
		["one hidden twice", ".cursor.cursor", without("cursor"), null],
		["every one hidden", `.${TOOLS.join(".")}`, [], null],
		["a tool this ShipFR doesn't have, as the default", "zed.cursor", without("cursor"), null],
		["a tool this ShipFR doesn't have, hidden", "vscode.zed", TOOLS, "vscode"],
		["another case", "VSCode.Cursor", TOOLS, null],
		["a table's own names", "constructor.__proto__.toString", TOOLS, null],
		["something else", "%7B%22a%22%3A1%7D", TOOLS, null],
		["only dots", "....", TOOLS, null],
	])("%s", (_, text, shown, preferred) => {
		expect(toolsFromValue(text)).toStrictEqual({ shown, preferred });
	});

	it("names what is hidden, never what shows, so a tool added later shows", () => {
		const value = toolsValue({ shown: without("codex"), preferred: "vscode" });
		expect(value).toBe("vscode.codex");
		expect(toolsValue({ shown: TOOLS, preferred: null })).toBeNull();
	});

	it("comes back as it was kept, in a cookie's own characters", () => {
		for (const preferred of [null, ...TOOLS]) {
			for (const hidden of TOOLS) {
				const choices = showTool({ shown: TOOLS, preferred }, hidden, false);
				const value = toolsValue(choices);
				expect(toolsFromValue(value ?? undefined)).toStrictEqual(choices);
				expect(value).toMatch(/^[a-z.-]+$/);
			}
		}
	});

	it("shows a tool again in its own place, and hiding the default leaves none", () => {
		const all: ToolChoices = { shown: TOOLS, preferred: "vscode" };
		const hidden = showTool(all, "vscode", false);
		expect(hidden).toStrictEqual({ shown: without("vscode"), preferred: null });
		expect(showTool(hidden, "vscode", true)).toStrictEqual({ shown: TOOLS, preferred: null });
		expect(showTool(all, "cursor", false).preferred).toBe("vscode");
		expect(showTool(all, "cursor", true)).toStrictEqual(all);
	});
});

const WEB = "/home/dana/dev/web";
const API = "/home/dana/dev/api";
const TREE = "/home/dana/dev/wt-42";

const repository = (key: string, path: string | null, there = true) => ({
	key,
	remote: `github.com/acme/${key}`,
	checkout: path,
	folder: there ? path : null,
});
const attempt = (there: boolean) => ({
	id: "ATL-42-e1",
	repository: "web",
	worktree: TREE,
	folder: there ? TREE : null,
});
const facts = (over: Partial<FolderFacts> = {}): FolderFacts => ({
	project: {
		uid: "p-1",
		key: "ATL",
		path: "/home/dana/ShipFR/atlas",
		location: "home",
		present: true,
	},
	repositories: [repository("web", WEB)],
	attempt: null,
	...over,
});
const elsewhere = facts({
	project: { uid: "p-1", key: "ATL", path: "", location: "home", present: true },
});

/** What O does, in short: the kind, and the folder it opens. */
function pressed(
	preferred: Tool | null,
	known: FolderFacts = facts(),
	{ kept = null, prompt = "Fix it", platform = "Linux x86_64" }: Partial<Pressed> = {},
): string {
	const step = defaultStep(preferred, known, folderPlan(known, kept), prompt, platform);
	return step.kind === "menu" ? "menu" : `${step.kind} ${step.folder}`;
}
interface Pressed {
	readonly kept: string | null;
	readonly prompt: string;
	readonly platform: string;
}

describe("what the shortcut does", () => {
	it.each<[tool: Tool, does: string]>([
		["claude-code", `link ${WEB}`],
		["claude-desktop", `link ${WEB}`],
		["claude-cowork", `cowork ${WEB}`],
		["codex", `command ${WEB}`],
		["vscode", `link ${WEB}`],
		["cursor", `command ${WEB}`],
	])("%s, in the one folder there is", (tool, does) => {
		expect(pressed(tool)).toBe(does);
	});

	it("gives the menu's own link", () => {
		const step = defaultStep("claude-code", facts(), folderPlan(facts(), null), "Fix it");
		expect(step).toMatchObject({
			kind: "link",
			tool: "claude-code",
			href: "claude-cli://open?cwd=%2Fhome%2Fdana%2Fdev%2Fweb&q=Fix%20it",
		});
	});

	const several = [repository("web", WEB), repository("api", API)];
	const oneMissing = [repository("web", WEB), repository("api", API, false)];
	it.each<[why: string, known: FolderFacts, kept: string | null, does: string]>([
		["several folders, none kept", facts({ repositories: several }), null, "menu"],
		["several, one kept", facts({ repositories: several }), "repository:api", `link ${API}`],
		[
			"several, one kept that is gone",
			facts({ repositories: oneMissing }),
			"repository:api",
			"menu",
		],
		["one left beside a missing one", facts({ repositories: oneMissing }), null, "menu"],
		[
			"one left, which is the kept one",
			facts({ repositories: oneMissing }),
			"repository:web",
			`link ${WEB}`,
		],
		["nothing bound", facts({ repositories: [repository("web", null)] }), null, "menu"],
		["the only one gone", facts({ repositories: [repository("web", WEB, false)] }), null, "menu"],
		["a live attempt's work tree", facts({ attempt: attempt(true) }), null, `link ${TREE}`],
		[
			"a live attempt's work tree, over the kept one",
			facts({ repositories: several, attempt: attempt(true) }),
			"repository:api",
			`link ${TREE}`,
		],
		["a live attempt's work tree that is gone", facts({ attempt: attempt(false) }), null, "menu"],
		["a page on another machine", elsewhere, null, "menu"],
	])("%s", (_, known, kept, does) => {
		expect(pressed("claude-code", known, { kept })).toBe(does);
		// Every other tool opens in the same folder or not at all.
		for (const tool of TOOLS) {
			expect(pressed(tool, known, { kept }).split(" ")[1]).toBe(does.split(" ")[1]);
		}
	});

	it("opens the menu without a default, and when the tool can't take the folder or the prompt", () => {
		expect(pressed(null)).toBe("menu");
		const share = facts({ repositories: [repository("web", "\\\\server\\share\\web")] });
		for (const tool of ["claude-code", "claude-desktop", "claude-cowork", "vscode"] as const) {
			expect(pressed(tool, share, { platform: "Win32" })).toBe("menu");
			expect(pressed(tool, facts(), { platform: "Win32" })).toBe("menu");
		}
		const long = { prompt: "x".repeat(5_001) };
		expect(pressed("claude-code", facts(), long)).toBe("menu");
		expect(pressed("claude-desktop", facts(), long)).toBe(`link ${WEB}`);
		// Cowork's own prompt is made with its notice, and a command holds none.
		const longer = { prompt: "x".repeat(20_000) };
		expect(pressed("claude-cowork", facts(), longer)).toBe(`cowork ${WEB}`);
		expect(pressed("cursor", facts(), longer)).toBe(`command ${WEB}`);
	});
});
