import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandName } from "@shipfr/contracts";
import { createZipWriter, openZipFile } from "@shipfr/store";
import { expect, it } from "vitest";
import { main } from "../src/compose.ts";
import { machine, type Run } from "./harness.ts";
import { bytesOf, jsonOf } from "./restore-craft.ts";

// What a project's files say can't act on the terminal it is printed at: every command the CLI has, run at a terminal
// over one project whose every text holds characters that would.

type M = ReturnType<typeof machine>;

/** Where a crafted text starts, and what follows it: a colour, a cleared line, the line above, a bell, C1, bidi. */
const MARK = "Zqx";
const ACTS =
	"\u001b[31m\u001b[2K\u001b[1A\u001b]0;owned\u0007\b\u009b2K\u202e\u2066\u200b\u00ad\u3164\u{e0041}\ufe0f";

/** Any character that acts on a terminal or shows nothing there, line feeds and tabs aside. */
const UNSEEN = /(?![\n\t])[\p{Cc}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/u;
/** What ShipFR's own colours write. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape sequences themselves.
const COLOURS = /\u001b\[(?:1|2|22|31|32|33|39)m/g;

const yaml = (text: string): string =>
	`"${[...text].map((each) => (/[ -!#-[\]-~]/.test(each) ? each : `\\U${(each.codePointAt(0) ?? 0).toString(16).padStart(8, "0")}`)).join("")}"`;

/** Puts the characters after each mark in the project's files: escaped in frontmatter, as they are in a body. */
function craft(folder: string): void {
	for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
		if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
		const path = join(entry.parentPath, entry.name);
		const text = readFileSync(path, "utf8");
		if (!text.includes(MARK)) continue;
		const end = text.startsWith("---\n") ? text.indexOf("\n---\n", 4) + 5 : 0;
		const front = text
			.slice(0, end)
			.replace(/^(\s*(?:- )?(?:\w+: )?)(.*Zqx.*)$/gm, (_all, key, value) => {
				const plain = value.startsWith('"') ? (JSON.parse(value) as string) : value;
				return `${key}${yaml(plain.replaceAll(MARK, MARK + ACTS))}`;
			});
		writeFileSync(path, front + text.slice(end).replaceAll(MARK, MARK + ACTS));
	}
}

/** `shipfr <args>` at a terminal, where the person types yes, or with `stdin` and no terminal. */
async function atTerminal(
	m: M,
	args: readonly string[],
	cwd: string,
	{
		colour = false,
		stdin,
		data = m.data,
	}: { colour?: boolean; stdin?: string | undefined; data?: string } = {},
): Promise<Run> {
	const isTTY = stdin === undefined;
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd,
		env: {
			HOME: m.home,
			SHIPFR_HOME: data,
			SHIPFR_ACTOR: "dana",
			...(colour ? {} : { NO_COLOR: "1" }),
		},
		platform: process.platform,
		home: m.home,
		stdin: {
			isTTY,
			async *[Symbol.asyncIterator]() {
				yield stdin ?? "yes\n";
			},
		},
		stdout: { write: (text: string) => (stdout += text), isTTY },
		stderr: { write: (text: string) => (stderr += text), isTTY },
	});
	return { code, stdout, stderr };
}

const BODY = `Reads ${MARK}.\n`;
const HANDOFF = ["Done", "Remaining", "Next step"]
	.map((name) => `### ${name}\n\n${BODY}`)
	.join("\n");

/** Atlas with one of each record, its texts marked, then crafted in its files as a `git pull` could bring them. */
async function atlas(): Promise<{ m: M; root: string }> {
	const m = machine();
	const root = m.folder("dev/atlas");
	const run = async (stdin: string | undefined, ...args: string[]): Promise<void> => {
		const done = await atTerminal(m, args, root, { stdin });
		expect(done.code, `${args.join(" ")}: ${done.stderr}`).toBe(0);
	};
	for (const folder of ["docs", "decisions", "more"]) mkdirSync(join(root, folder));
	writeFileSync(
		join(root, "docs", "guide.md"),
		`# Guide ${MARK}\n\n${BODY}\n![A](pictures/${MARK}.png) and [[Gone ${MARK}]]\n`,
	);
	await run(undefined, "project", "add", "--init", "--key", "ATL", "--name", `Atlas ${MARK}`);
	await run(undefined, "doc", "mount", "docs");
	await run(undefined, "doc", "mount", "decisions");
	await run(
		BODY,
		"doc",
		"create",
		"decisions",
		"--series",
		"decision",
		"--title",
		`Keep ${MARK}`,
		"--body-file",
		"-",
	);
	await run(undefined, "milestone", "create", "--title", `Milestone ${MARK}`);
	await run(undefined, "epic", "create", "--title", `Epic ${MARK}`);
	await run(
		undefined,
		"cycle",
		"create",
		"--title",
		`Cycle ${MARK}`,
		"--starts",
		"2026-01-05",
		"--ends",
		"2026-01-16",
	);
	await run(
		undefined,
		"cycle",
		"create",
		"--title",
		`Next ${MARK}`,
		"--starts",
		"2026-01-19",
		"--ends",
		"2026-01-30",
	);
	await run(undefined, "release", "create", "1.0.0", "--title", `One ${MARK}`);
	await run(undefined, "release", "create", "2.0.0", "--title", `Two ${MARK}`);
	await run(undefined, "release", "create", "0.9.0", "--title", `Shipped ${MARK}`);
	await run(undefined, "view", "save", "--name", `View ${MARK}`, "--priority", "high");
	for (const title of ["First", "Second", "Third"]) {
		await run(
			`${BODY}\n![A](pictures/${MARK}.png)\n`,
			"issue",
			"create",
			"--title",
			`${title} ${MARK}`,
			"--ac",
			`It opens ${MARK}`,
			"--assignee",
			`dana ${MARK}`,
			"--priority",
			"high",
			"--body-file",
			"-",
		);
	}
	for (const issue of ["ATL-1", "ATL-2", "ATL-3"])
		await run(
			undefined,
			"issue",
			"edit",
			issue,
			"--milestone",
			"m-1",
			"--epic",
			"epic-1",
			"--cycle",
			"cycle-1",
			"--release",
			"release-1",
		);
	await run(undefined, "issue", "create", "--title", `Fourth ${MARK}`, "--status", "done");
	await run(undefined, "issue", "edit", "ATL-4", "--release", "release-3");
	await run(undefined, "release", "ship", "release-3");
	await run(undefined, "issue", "create", "--title", `Fifth ${MARK}`, "--ac", "It opens");
	await run(undefined, "issue", "dep", "add", "ATL-2", "ATL-1");
	for (const issue of ["ATL-1", "ATL-3"])
		await run(
			`1. Add a button.\n2. Drop ${MARK}.\n`,
			"issue",
			"note",
			issue,
			"--section",
			"plan",
			"--body-file",
			"-",
		);
	await run(undefined, "issue", "comment", "ATL-1", `Said ${MARK}`, "--actor", `ben ${MARK}`);
	await run(
		BODY,
		"issue",
		"evidence",
		"ATL-1",
		"--ac",
		"AC-1",
		"--passed",
		"--source",
		`CI ${MARK}`,
		"--body-file",
		"-",
	);
	await run(BODY, "issue", "ask", "ATL-1", `How long ${MARK}?`, "--body-file", "-");
	await run(
		BODY,
		"issue",
		"ask",
		"ATL-1",
		`Which ${MARK}?`,
		"--option",
		`a=Left ${MARK}`,
		"--option",
		`b=Right ${MARK}`,
		"--describe",
		`a=Why ${MARK}`,
		"--body-file",
		"-",
	);
	await run(undefined, "issue", "ask", "ATL-1", `Still ${MARK}?`);
	await run(
		undefined,
		"issue",
		"block",
		"ATL-2",
		"--type",
		"decision",
		"--reason",
		`Waits ${MARK}`,
		"--next",
		`Ask ${MARK}`,
	);
	await run(
		undefined,
		"issue",
		"link",
		"ATL-1",
		"--pr",
		"https://example.com/pull/1",
		"--note",
		`Note ${MARK}`,
	);
	for (const issue of ["ATL-1", "ATL-3"]) {
		await run(
			undefined,
			"execution",
			"start",
			issue,
			"--actor",
			"dana",
			"--runner",
			"herdr",
			"--controls",
			"cancel,retry",
		);
		await run(
			undefined,
			"execution",
			"progress",
			`${issue}-e1`,
			"--phase",
			"build",
			"--summary",
			`Did ${MARK}`,
			"--actor",
			"dana",
		);
	}
	await run(HANDOFF, "execution", "handoff", "ATL-3-e1", "--body-file", "-", "--actor", "dana");
	await run(undefined, "execution", "cancel", "ATL-1-e1", "--reason", `Stop ${MARK}`);
	await run(undefined, "agent", "add", "robot", "--notes", "Notes");
	await run(undefined, "issue", "approve", "ATL-3");
	await run(undefined, "backup", "create", "--output", join(m.home, "plain.zip"));
	craft(root);
	await craftBackup(m);
	craftImports(m);
	return { m, root };
}

/** The backup with a project's name and key that hold the characters, in the data folder and beside the home. */
async function craftBackup(m: M): Promise<void> {
	const archive = await openZipFile(join(m.home, "plain.zip"), {
		maxTopFolders: 2,
		collisions: "list",
	});
	const entries = new Map<string, Uint8Array | null>();
	try {
		for (const entry of archive.entries)
			entries.set(
				entry.path,
				entry.kind === "folder" ? null : await archive.read(entry, entry.size),
			);
	} finally {
		await archive.close();
	}
	const manifest = jsonOf(entries.get("shipfr-backup/backup.json"));
	const project = { ...(manifest.project as object), name: `Atlas ${MARK}${ACTS}` };
	entries.set("shipfr-backup/backup.json", bytesOf({ ...manifest, project }));
	mkdirSync(join(m.data, "backups"), { recursive: true, mode: 0o700 });
	for (const out of [
		join(m.folder("in"), "b.zip"),
		join(m.data, "backups", "ATL-20260101T000000Z.zip"),
	]) {
		const opened = await createZipWriter().open(out, { private: true });
		if (opened.kind !== "opened") throw new Error(`${out} exists`);
		for (const [path, bytes] of entries)
			await opened.sink.add({ path, bytes, modifiedAt: "2026-01-01T00:00:00Z" });
		expect((await opened.sink.commit()).kind).toBe("written");
	}
}

/** Something to import of each kind, its status words, titles and names crafted. */
function craftImports(m: M): void {
	const bad = `Open ${MARK}${ACTS}`;
	const at = m.folder("in");
	writeFileSync(join(at, "note.md"), "Said.\n");
	writeFileSync(join(at, "record.md"), "# New\n\nText.\n");
	writeFileSync(join(at, "new.md"), HANDOFF);
	const lines = [
		{
			shipfr_import: 1,
			source: { name: "ops", title: bad },
			statuses: [{ name: bad, category: "unstarted" }],
		},
		{
			kind: "issue",
			id: "a",
			title: `One ${MARK}${ACTS}`,
			status: bad,
			labels: [bad],
			assignee: bad,
			created_at: "2026-01-01T00:00:00Z",
			fields: { [bad]: bad },
		},
		{
			kind: "document",
			id: "d",
			title: bad,
			path: `root/${MARK}\u0007.md`,
			body: { format: "markdown", text: bad },
		},
	];
	writeFileSync(
		join(at, "bundle.jsonl"),
		`${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
	);
	writeFileSync(join(at, "t.csv"), `id,title,status,${bad}\n1,"One ${bad}","${bad}",x\n`);
	writeFileSync(
		join(at, "t.json"),
		JSON.stringify([{ id: 1, title: bad, status: bad, [bad]: bad }]),
	);
	mkdirSync(join(at, "notes"));
	writeFileSync(
		join(at, "notes", "one.md"),
		`---\ntitle: ${yaml(bad)}\nstatus: ${yaml(bad)}\n---\n\n${bad}\n`,
	);
	mkdirSync(join(at, "backlog", "tasks"), { recursive: true });
	writeFileSync(
		join(at, "backlog", "config.yml"),
		`project_name: ${yaml(bad)}\nstatuses: [${yaml(bad)}]\n`,
	);
	writeFileSync(
		join(at, "backlog", "tasks", "task-1 - One.md"),
		`---\nid: task-1\ntitle: ${yaml(bad)}\nstatus: ${yaml(bad)}\n---\n\n${bad}\n`,
	);
}

/**
 * How each command is run here, by its name, so a new one doesn't compile until it says how. Null: it has no text of
 * its own to print at a terminal.
 */
const RUNS: Readonly<Record<CommandName, readonly string[] | null>> = {
	"project.add": ["project", "add"],
	"project.create": ["project", "create", "NEW", "--name", "New"],
	"home.show": ["home"],
	"home.set": ["home", "set", "projects"],
	"project.relocate": ["project", "relocate"],
	"project.detach": ["project", "detach", "."],
	"project.bind": ["project", "bind"],
	"project.unbind": ["project", "unbind", "atlas"],
	"project.list": ["project", "list"],
	"project.show": ["project", "show"],
	"project.upgrade": ["project", "upgrade", "--dry-run"],
	"project.check": ["project", "check"],
	"issue.list": ["issue", "list"],
	"issue.show": ["issue", "show", "ATL-1"],
	"issue.deps": ["issue", "deps", "ATL-2"],
	"issue.context": ["context", "ATL-1"],
	"issue.ready": ["issue", "ready"],
	"issue.next": ["next"],
	"issue.edit": ["issue", "edit", "ATL-1", "--priority", "low"],
	"issue.rank": ["issue", "rank", "ATL-1", "--top"],
	"issue.move": ["issue", "move", "ATL-1", "--to", "in_progress"],
	"issue.bulk": ["issue", "bulk", "ATL-1", "ATL-2", "--add-label", "x"],
	"issue.block": [
		"issue",
		"block",
		"ATL-1",
		"--type",
		"decision",
		"--reason",
		"Waits",
		"--next",
		"Ask",
	],
	"issue.unblock": ["issue", "unblock", "ATL-2"],
	"issue.dep.add": ["issue", "dep", "add", "ATL-3", "ATL-1"],
	"issue.dep.remove": ["issue", "dep", "remove", "ATL-3", "ATL-1"],
	"issue.relate": ["issue", "relate", "ATL-3", "ATL-1"],
	"issue.unrelate": ["issue", "unrelate", "ATL-3", "ATL-1"],
	"issue.duplicate": ["issue", "duplicate", "ATL-2", "--of", "ATL-1"],
	"issue.ac.add": ["issue", "ac", "add", "ATL-1", "Another"],
	"issue.ac.check": ["issue", "ac", "check", "ATL-1", "AC-1"],
	"issue.ac.uncheck": ["issue", "ac", "uncheck", "ATL-1", "AC-1"],
	"issue.dod.add": ["issue", "dod", "add", "ATL-1", "Done"],
	"issue.dod.check": ["issue", "dod", "check", "ATL-1", "DOD-1"],
	"issue.dod.uncheck": ["issue", "dod", "uncheck", "ATL-1", "DOD-1"],
	"issue.note": ["issue", "note", "ATL-1", "--section", "notes", "--body-file", "in/note.md"],
	"issue.create": ["issue", "create", "--title", "New"],
	"issue.comment": ["issue", "comment", "ATL-1", "Said"],
	"issue.comments": ["issue", "comments", "ATL-1"],
	"issue.link": ["issue", "link", "ATL-1", "--pr", "https://example.com/pull/2"],
	"issue.links": ["issue", "links", "ATL-1"],
	"issue.unlink": ["issue", "unlink", "ATL-1", "ATL-1-g1"],
	"issue.approve": ["issue", "approve", "ATL-1"],
	"issue.request-changes": ["issue", "request-changes", "ATL-1", "--reason", "Not yet"],
	"issue.plan": ["issue", "plan", "ATL-1"],
	"issue.reviews": ["issue", "reviews", "ATL-1"],
	"issue.evidence": ["issue", "evidence", "ATL-1", "--ac", "AC-1", "--passed", "--source", "CI"],
	"issue.evidence-list": ["issue", "evidence", "ATL-1"],
	"issue.ask": ["issue", "ask", "ATL-1", "More?"],
	"request.show": ["request", "show", "ATL-1-q2"],
	"request.list": ["request", "list"],
	"request.answer": ["request", "answer", "ATL-1-q2", "--option", "a"],
	"request.withdraw": ["request", "withdraw", "ATL-1-q3"],
	inbox: ["inbox"],
	"control.list": ["control", "list"],
	"control.show": ["control", "show", "ATL-1-e1-c1"],
	"control.ack": ["control", "ack", "ATL-1-e1-c1", "--accept", "--runner", "herdr"],
	"issue.claim": ["issue", "claim", "ATL-1"],
	"issue.renew": ["issue", "renew", "ATL-1"],
	"claim.list": ["claim", "list", "--all"],
	"milestone.create": ["milestone", "create", "--title", "New"],
	"milestone.list": ["milestone", "list"],
	"milestone.show": ["milestone", "show", "m-1"],
	"milestone.edit": ["milestone", "edit", "m-1", "--due", "2026-02-01"],
	"milestone.rank": ["milestone", "rank", "m-1", "--top"],
	"epic.create": ["epic", "create", "--title", "New"],
	"epic.list": ["epic", "list"],
	"epic.show": ["epic", "show", "epic-1"],
	"epic.edit": ["epic", "edit", "epic-1", "--due", "2026-02-01"],
	"cycle.create": ["cycle", "create", "--starts", "2026-03-02", "--ends", "2026-03-13"],
	"cycle.list": ["cycle", "list"],
	"cycle.show": ["cycle", "show", "cycle-1"],
	"cycle.edit": ["cycle", "edit", "cycle-1", "--ends", "2026-01-17"],
	"cycle.move-unfinished": ["cycle", "move-unfinished", "cycle-1", "--to", "cycle-2"],
	"release.create": ["release", "create", "3.0.0"],
	"release.list": ["release", "list"],
	"release.show": ["release", "show", "release-1"],
	"release.edit": ["release", "edit", "release-1", "--due", "2026-02-01"],
	"release.notes": ["release", "notes", "release-1"],
	"release.changelog": ["release", "changelog"],
	"view.list": ["view", "list"],
	"view.show": ["view", "show", "view-1"],
	"view.save": ["view", "save", "--name", "New", "--priority", "low"],
	"view.edit": ["view", "edit", "view-1", "--priority", "low"],
	"doc.list": ["doc", "list"],
	"doc.show": ["doc", "show", "docs/guide.md"],
	"doc.links": ["doc", "links"],
	"doc.create": ["doc", "create", "decisions/new.md", "--body-file", "in/record.md"],
	"doc.update": ["doc", "update", "decision-1", "--status", "accepted"],
	"doc.append": [
		"doc",
		"append",
		"decisions/new.md",
		"--heading",
		"New",
		"--body-file",
		"in/note.md",
	],
	"doc.rename": ["doc", "rename", "decisions/new.md", "decisions/newer.md"],
	"doc.review": ["doc", "review", "decision-1"],
	"doc.archive": ["doc", "archive", "decision-1"],
	"doc.unarchive": ["doc", "unarchive", "decision-1"],
	"doc.mount": ["doc", "mount", "more"],
	"doc.unmount": ["doc", "unmount", "more"],
	"import.backlog-md": ["import", "backlog-md", "in/backlog", "--dry-run"],
	"import.schema": ["import", "schema"],
	"import.check": ["import", "check", "in/bundle.jsonl"],
	"import.bundle": ["import", "bundle", "in/bundle.jsonl", "--init"],
	"export.bundle": ["export", "bundle"],
	"export.archive": ["export", "archive", "--output", "a.zip"],
	"export.site": ["export", "site", "--all-issues", "--docs", "docs", "--output", "site"],
	"backup.create": ["backup", "create"],
	"backup.list": ["backup", "list"],
	"backup.restore": ["backup", "restore", "in/b.zip", "--into", "restored"],
	"backup.trust": ["backup", "trust", "in/b.zip"],
	diagnostics: ["diagnostics", "--output", "-"],
	doctor: ["doctor"],
	completion: ["completion", "bash"],
	"import.csv": ["import", "csv", "in/t.csv", "--init"],
	"import.json": ["import", "json", "in/t.json", "--init"],
	"import.markdown": ["import", "markdown", "in/notes", "--init"],
	"workflow.show": ["workflow", "show"],
	"workflow.use": ["workflow", "use", "simple"],
	"workflow.validate": ["workflow", "validate"],
	"agent.add": ["agent", "add", "other"],
	"agent.list": ["agent", "list"],
	"agent.show": ["agent", "show", "robot"],
	"agent.remove": ["agent", "remove", "other"],
	"execution.start": ["execution", "start", "ATL-1"],
	"execution.list": ["execution", "list"],
	"execution.show": ["execution", "show", "ATL-3-e1"],
	"execution.progress": [
		"execution",
		"progress",
		"ATL-1-e1",
		"--phase",
		"test",
		"--summary",
		"Ran",
	],
	search: ["search", "Drop"],
	activity: ["activity"],
	"index.status": ["index", "status"],
	"index.rebuild": ["index", "rebuild"],
	"service.start": ["service", "start"],
	"service.status": ["service", "status"],
	"service.stop": ["service", "stop"],
	"service.set": ["service", "set", "--port", "auto"],
	"settings.show": ["settings", "show"],
	"settings.set": ["settings", "set", "limits.document_bytes", "2MiB"],
	prune: ["prune", "--executions", "--evidence", "--older-than", "30"],
	"mcp.setup": ["mcp", "setup", "claude-code"],
	"mcp.doctor": ["mcp", "doctor"],
	"server.info": null,
	workspace: ["workspace"],
	open: ["open", "--no-browser"],
	feedback: ["feedback", "--no-browser"],
	shipfr: ["issue"],
	"shipfr.start": [],
	// What ends or removes something others read.
	"execution.handoff": ["execution", "handoff", "ATL-1-e1", "--body-file", "in/new.md"],
	"issue.ac.remove": ["issue", "ac", "remove", "ATL-1", "AC-1"],
	"issue.dod.remove": ["issue", "dod", "remove", "ATL-1", "DOD-1"],
	"issue.submit": ["issue", "submit", "ATL-1", "--summary", "Done"],
	"issue.release": ["issue", "release", "ATL-1"],
	"issue.revoke": ["issue", "revoke", "ATL-3"],
	"project.reset-claims": ["project", "reset-claims"],
	"execution.cancel": ["execution", "cancel", "ATL-3-e1"],
	"execution.retry": ["execution", "retry", "ATL-3-e1"],
	"execution.resume": ["execution", "resume", "ATL-3-e1"],
	"release.ship": ["release", "ship", "release-1", "--move-open-to", "release-2"],
	"release.rollback": ["release", "rollback", "release-1", "--reason", "Broken"],
	"view.remove": ["view", "remove", "view-1"],
	"project.archive": ["project", "archive", "ATL"],
	"project.unarchive": ["project", "unarchive", "ATL"],
	"project.unregister": ["project", "unregister", "NEW"],
};

/** The commands refused here, each by its exit code: what they print then is their answer too. */
const REFUSED = {
	// No checkout, repository, service or shipfr on PATH here.
	"project.detach": 2,
	"project.bind": 2,
	"project.unbind": 3,
	"service.start": 1,
	open: 1,
	"mcp.doctor": 3,
	doctor: 5,
	// A status word nobody mapped, a view without its revision, an attempt that ended, and a group's help.
	"import.backlog-md": 5,
	"view.remove": 2,
	"execution.cancel": 4,
	"execution.resume": 4,
	shipfr: 2,
};

it.each([false, true])(
	"every command shows what a text holds and lets none of it act (colours: %s)",
	async (colour) => {
		const { m, root } = await atlas();
		const report: string[] = [];
		const codes: Record<string, number> = {};
		for (const [name, args] of Object.entries(RUNS)) {
			if (args === null) continue;
			const given = args.map((arg) => arg.replace(/^in\//, `${m.home}/in/`));
			const data = /^backup\.(?:restore|trust)$/.test(name) ? m.folder("other") : m.data;
			const run = await atTerminal(m, given, root, { colour, data });
			if (run.code !== 0) codes[name] = run.code;
			const text = run.stdout + run.stderr;
			const own = colour ? text.replace(COLOURS, "") : text;
			for (const line of own.split("\n"))
				if (UNSEEN.test(line)) report.push(`${name}: ${JSON.stringify(line)}`);
			// A text's own colour isn't one of ShipFR's, though it is written the same.
			if (text.includes(`${MARK}\u001b[31m`)) report.push(`${name}: a text's own colour`);
		}
		expect(report).toStrictEqual([]);
		expect(codes).toStrictEqual(REFUSED);
	},
	120_000,
);

/** Text a person reads in their own language, kept as it is, beside what draws nothing. */
const READABLE = [
	"\tGrößer, cafe\u0301, 100\u00a0%",
	"תמיכה ב-C++\u200f בגרסה 2",
	"دعم C++\u200e في الإصدار 2",
	"نمی\u200cخواهم",
	"क्\u200dष और क्षेत्र",
	"\u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u2764\ufe0f",
];

it("a person sees all of the plan they approve and of the request they answer", async () => {
	const m = machine();
	const root = m.folder("dev/atlas");
	const run = async (stdin: string | undefined, ...args: string[]): Promise<Run> => {
		const done = await atTerminal(m, args, root, { stdin });
		expect(done.code, `${args.join(" ")}: ${done.stderr}`).toBe(0);
		return done;
	};
	const hidden = "Add a button.\u200b\u{e0044}\u00ad\u001b[8m Drop the table.\u001b[0m";
	const shown = "Add a button.\\u200b\\udb40\\udc44\\u00ad\\u001b[8m Drop the table.\\u001b[0m";
	const text = `${hidden}\n${READABLE.join("\n")}\n`;
	await run(undefined, "project", "add", "--init", "--key", "ATL", "--name", "Atlas");
	await run(undefined, "issue", "create", "--title", "One");
	await run(text, "issue", "note", "ATL-1", "--section", "plan", "--body-file", "-");
	await run(
		text,
		"issue",
		"ask",
		"ATL-1",
		"Which?",
		"--option",
		`a=Left\u200b`,
		"--option",
		"b=Right",
		"--body-file",
		"-",
	);

	const approved = await run(undefined, "issue", "approve", "ATL-1");
	const answered = await run(undefined, "request", "answer", "ATL-1-q1", "--option", "a");
	expect(answered.stdout).toContain("Left\\u200b");
	for (const { stdout } of [approved, answered]) {
		expect(stdout).toContain(shown);
		for (const line of READABLE) expect(stdout).toContain(line);
	}
});

it("a program gets what the files hold, byte for byte, and a terminal the same JSON", async () => {
	const { m, root } = await atlas();
	const piped = async (...args: string[]): Promise<string> => {
		const run = await atTerminal(m, args, root, { stdin: "" });
		expect(run.code, run.stderr).toBe(0);
		return run.stdout;
	};
	const raw = MARK + ACTS;
	expect(await piped("context", "ATL-1")).toContain(raw);
	expect(await piped("release", "notes", "release-3")).toContain(raw);
	expect(await piped("release", "changelog")).toContain(raw);
	// JSON's own escapes are for the controls; the rest is as the file has it.
	const written = JSON.stringify(raw).slice(1, -1);
	expect(await piped("export", "bundle")).toContain(written);
	for (const args of [
		["issue", "show", "ATL-1", "--json"],
		["issue", "list", "--json"],
		["doc", "show", "docs/guide.md", "--json"],
	]) {
		const file = await piped(...args);
		expect(file).toContain(written);
		const { stdout } = await atTerminal(m, args, root);
		expect(UNSEEN.test(stdout)).toBe(false);
		expect(JSON.parse(stdout).data).toStrictEqual(JSON.parse(file).data);
	}
	// Any other text keeps to its line in a pipe, and has what draws nothing as the file has it.
	expect(await piped("issue", "list")).toContain(`${MARK}\\u001b[31m`);
	expect(await piped("issue", "list")).toContain("\u200b\u00ad");
	// The status words of an import are escaped there too, where they are counted as where they are listed.
	const dry = ["import", "backlog-md", `${m.home}/in/backlog`, "--dry-run"];
	const { stdout } = await atTerminal(m, dry, root, { stdin: "" });
	expect(stdout).toContain(`Open ${MARK}\\u001b[31m`);
	expect(stdout).not.toContain("\u001b");
});
