import {
	type McpControl,
	type Outcome,
	SECRET_WRITE_METHODS,
	type ServiceControl,
	type ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { type CliIo, runCli } from "../src/index.ts";
import { buildProgram } from "../src/run.ts";
import { createRunner } from "../src/runner.ts";

// SHIP-550, ADR 0033: a refusal for a secret names `--allow-secret` only where the command being run takes it. Every
// command is run here, by the arguments below, against an API that refuses each write for a secret.

const FLAG = "--allow-secret";
const REVISION = `sha256:${"a".repeat(64)}`;
const REVISIONS = `--source-revision ${REVISION} --config-revision ${REVISION}`;
const SECRET_WRITES: ReadonlySet<string> = new Set(SECRET_WRITE_METHODS);

/** The commands that write text to a project file through a method that takes `allow_secret`, each with arguments. */
const WRITES: Readonly<Record<string, string>> = {
	"project add": "--init --key ATL",
	"project create": "ATL",
	"issue create": "--title One",
	"issue edit": "ATL-1 --title One",
	"issue move": "ATL-1 --to done",
	"issue bulk": "ATL-1 --priority high --dry-run",
	"issue block": "ATL-1 --type external --reason Waits --next Ask",
	"issue unblock": "ATL-1",
	"issue dep add": "ATL-1 ATL-2",
	"issue dep remove": "ATL-1 ATL-2",
	"issue relate": "ATL-1 ATL-2",
	"issue unrelate": "ATL-1 ATL-2",
	"issue duplicate": "ATL-1 --of ATL-2",
	"issue ac add": "ATL-1 Works",
	"issue ac check": "ATL-1 AC-1",
	"issue ac uncheck": "ATL-1 AC-1",
	"issue ac remove": "ATL-1 AC-1",
	"issue dod add": "ATL-1 Works",
	"issue dod check": "ATL-1 DOD-1",
	"issue dod uncheck": "ATL-1 DOD-1",
	"issue dod remove": "ATL-1 DOD-1",
	"issue note": "ATL-1 --section notes --body-file a.md",
	"issue comment": "ATL-1 Text",
	"issue link": "ATL-1 --branch main",
	"issue unlink": "ATL-1 ATL-1-g1",
	"issue approve": "ATL-1",
	"issue request-changes": "ATL-1 --reason Why",
	"issue evidence": "ATL-1 --ac 1 --passed --source CI",
	"issue ask": "ATL-1 Which?",
	"issue claim": "ATL-1",
	"issue release": "ATL-1",
	"issue submit": "ATL-1 --summary Done",
	"request answer": "ATL-1-q1 --text Yes",
	"request withdraw": "ATL-1-q1",
	"milestone create": "--title Beta",
	"milestone edit": "ATL-M1 --title Beta",
	"epic create": "--title Beta",
	"epic edit": "ATL-E1 --title Beta",
	"cycle create": "--starts 2026-12-01 --ends 2026-12-14",
	"cycle edit": "ATL-C1 --title Beta",
	"view save": "--name Mine",
	"view edit": "mine --name Mine",
	"release create": "1.0.0",
	"release edit": "1.0.0 --title One",
	"release ship": "1.0.0",
	"release rollback": "1.0.0 --reason Why",
	"release notes": "1.0.0 --regenerate --yes",
	"doc create": "docs/a.md --body-file a.md",
	"doc update": `docs/a.md --body-file a.md --expected-revision ${REVISION}`,
	"doc append": "docs/a.md --heading Log --body-file a.md",
	"doc rename": "docs/a.md docs/b.md",
	"doc review": "docs/a.md",
	"doc archive": "docs/a.md",
	"doc unarchive": "docs/a.md",
	"execution cancel": "ATL-1-e1",
	"execution retry": "ATL-1-e1",
	"execution start": "ATL-1",
	"execution resume": "ATL-1-e1",
	"execution progress": "ATL-1-e1 --summary Half",
	"execution handoff": "ATL-1-e1 --body-file a.md",
	"control ack": "ATL-1-e1-c1 --accept --runner herdr",
	"import backlog-md": `backlog --apply --source-revision ${REVISION}`,
	"import bundle": `bundle.jsonl --apply ${REVISIONS}`,
	"import csv": `issues.csv --apply ${REVISIONS}`,
	"import json": `issues.json --apply ${REVISIONS}`,
	"import markdown": `notes --apply ${REVISIONS}`,
};

/** The other commands: they read, or what they write takes no `allow_secret`, so none may name the flag. */
const OTHERS: readonly string[] = [
	"project detach",
	"project relocate",
	"project archive",
	"project unarchive",
	"project unregister",
	"project bind",
	"project unbind",
	"project list",
	"project show",
	"project reset-claims",
	"project upgrade",
	"project check",
	"workspace",
	"home",
	"home set",
	"open",
	"issue list",
	"issue ready",
	"issue show",
	"issue deps",
	"issue rank",
	"issue comments",
	"issue links",
	"issue plan",
	"issue reviews",
	"issue renew",
	"issue revoke",
	"issue next",
	"issue context",
	"request show",
	"request list",
	"inbox",
	"search",
	"workflow show",
	"workflow validate",
	"workflow use",
	"milestone list",
	"milestone show",
	"milestone rank",
	"epic list",
	"epic show",
	"cycle list",
	"cycle show",
	"cycle move-unfinished",
	"view list",
	"view show",
	"view remove",
	"release list",
	"release show",
	"release changelog",
	"doc list",
	"doc show",
	"doc links",
	"doc mount",
	"doc unmount",
	"claim list",
	"execution list",
	"execution show",
	"control list",
	"control show",
	"agent add",
	"agent list",
	"agent show",
	"agent remove",
	"mcp start",
	"mcp setup",
	"mcp doctor",
	"import schema",
	"import check",
	"export bundle",
	"export archive",
	"export site",
	"backup create",
	"backup restore",
	"backup trust",
	"backup list",
	"activity",
	"index status",
	"index rebuild",
	"diagnostics",
	"doctor",
	"feedback",
	"service start",
	"service status",
	"service stop",
	"service set",
	"settings show",
	"settings set",
	"settings unset",
	"prune",
	"completion",
	"next",
	"context",
];

function refusal(): Outcome<never> {
	return {
		ok: false,
		error: {
			code: "content.secret",
			message: "It would hold a secret (github_token, line 3), so nothing was written.",
			hint: "Remove it, or send the write again with allow_secret if it is meant to be there.",
			details: { path: ".shipfr/issues/ATL-1-one.md", field: "body", pattern: "github_token" },
		},
	};
}

/** What the commands that read before they write need to go on to their write. */
const READS: Partial<Record<keyof ShipfrApi, unknown>> = {
	listReviews: {
		project: { uid: "u", key: "ATL", name: "Atlas", path: "/atlas", state: "ok" },
		issue: { uid: "u", id: "ATL-1", title: "One" },
		plan: { revision: REVISION, section: "Plan", line: 9, headings: 1 },
		plan_text: "Do it.",
		state: { state: "none" },
		diff: null,
		reviews: [],
	},
	showRequest: { request: { id: "ATL-1-q1", revision: REVISION, state: "answered", file: "q.md" } },
	releaseNotes: { release: { revision: REVISION, version: "1.0.0" }, generated: null, diff: [] },
	showDoc: { document: { path: "docs/a.md", revision: REVISION, status: "draft" } },
};

async function run(words: readonly string[]) {
	const called: string[] = [];
	const given: unknown[] = [];
	const api = new Proxy({} as ShipfrApi, {
		get: (_target, name) => async (input: { allow_secret?: boolean }) => {
			if (SECRET_WRITES.has(String(name))) {
				called.push(String(name));
				given.push(input.allow_secret);
				return refusal();
			}
			const read = READS[name as keyof ShipfrApi];
			return read === undefined
				? { ok: false, error: { code: "internal", message: `no answer for ${String(name)}` } }
				: { ok: true, value: read, warnings: [] };
		},
	});
	const control = new Proxy(
		{},
		{ get: () => async () => ({ ok: false, error: { code: "internal", message: "none" } }) },
	);
	const failed = async () => ({ ok: false, error: { code: "internal", message: "none" } }) as const;
	let output = "";
	const write = (text: string) => (output += text);
	const io: CliIo = {
		argv: words,
		cwd: "/home/dana/dev/atlas",
		env: { HOME: "/home/dana", SHIPFR_ACTOR: "dana", TZ: "UTC" },
		stdin: {
			isTTY: true,
			readAll: async () => new TextEncoder().encode("Text.\n"),
			readLine: async () => "yes",
		},
		readFile: async () => new TextEncoder().encode("Text.\n"),
		writeFile: async (path) => path,
		writeNewFile: async (path) => path,
		stdout: { write, isTTY: true },
		stderr: { write, isTTY: true },
		api,
		exportArchive: failed,
		exportSite: failed,
		writeBackup: failed,
		restoreBackupInto: failed,
		trustBackupKey: failed,
		checkProject: failed,
		service: control as ServiceControl,
		mcp: control as McpControl,
		browser: { open: async () => true },
		holders: {
			tokenFor: async () => ({ ok: true, value: "t".repeat(43), warnings: [] }),
			existingToken: async () => ({ ok: true, value: "t".repeat(43), warnings: [] }),
		},
		user: "dana",
		version: "1.2.3",
	};
	const code = await runCli(io);
	return { code, output, called, given };
}

function commands() {
	const silent = { write: () => true };
	const cli = createRunner(
		{ argv: [], cwd: "/", env: {}, stdout: silent, stderr: silent, version: "1" } as never,
		false,
	);
	const { program, table } = buildProgram(cli, {
		writeOut: () => undefined,
		writeErr: () => undefined,
	});
	return { program, entries: table.entries.filter((entry) => entry.runs) };
}

const { entries } = commands();
const takes = new Set(
	entries
		.filter((entry) => entry.options.some((option) => option.long === FLAG))
		.map((entry) => entry.path.join(" ")),
);
const argvOf = (name: string): string[] => [
	...name.split(" "),
	...(WRITES[name] ?? "").split(" ").filter((word) => word !== ""),
];

describe("--allow-secret", () => {
	it("every command is one that writes text or one of the others", () => {
		expect(entries.map((entry) => entry.path.join(" ")).sort()).toStrictEqual(
			[...Object.keys(WRITES), ...OTHERS].sort(),
		);
		// `export site` writes no project file: its own flag is for its pages.
		const known = new Set([...Object.keys(WRITES), "export site"]);
		expect([...takes].filter((name) => !known.has(name))).toStrictEqual([]);
	});

	it.each(Object.keys(WRITES))("%s names it in a refusal only when it takes it", async (name) => {
		const refused = await run(argvOf(name));
		expect([refused.called.length > 0, refused.output]).toStrictEqual([true, refused.output]);
		expect(refused.output).toContain("content.secret");
		expect(refused.output.includes(FLAG)).toBe(takes.has(name));
		expect(refused.given).not.toContain(true);
		// Run again as the hint says: every write it makes is told so, for this run only.
		const again = await run([...argvOf(name), FLAG]);
		if (takes.has(name)) {
			expect(new Set(again.given)).toStrictEqual(new Set([true]));
		} else {
			expect(again.called).toStrictEqual([]);
			expect(again.output).toContain(`Unknown option '${FLAG}'`);
		}
	});

	it("no other command writes with a method that takes it", async () => {
		for (const name of OTHERS) {
			const entry = entries.find((each) => each.path.join(" ") === name);
			const args = (entry?.arguments ?? []).filter((each) => each.required).map(() => "ATL-1");
			const ran = await run([...name.split(" "), ...args]);
			expect([name, ran.called, ran.output.includes(FLAG)]).toStrictEqual([name, [], false]);
		}
	});

	it("issue plan still accepts it, and neither its help nor a completion offers it", async () => {
		const plain = await run(["issue", "plan", "ATL-1"]);
		const given = await run(["issue", "plan", "ATL-1", FLAG]);
		expect(given).toStrictEqual(plain);
		expect(plain.code).toBe(0);
		expect((await run(["issue", "plan", "--help"])).output).not.toContain(FLAG);
		expect(takes.has("issue plan")).toBe(false);
	});
});
