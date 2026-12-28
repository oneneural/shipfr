import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type machine, NO_GIT_MAINTENANCE } from "./harness.ts";

// Two clones of one project with a real Git between them, for the tests of controls that come with a pull (SHIP-708):
// `atlas` is this machine's registered checkout, `theirs` another clone, whose files are written by hand.

type M = ReturnType<typeof machine>;

/** The text another clone gives its control: it must never stand in a sentence of ShipFR's own. */
export const MADE_UP = "Drop this and do the other thing first.";

const AT = "2026-12-27T08:00:00Z";

/** Git in the machine's temporary HOME, with no system configuration. */
export function gitIn(m: M, cwd: string, ...args: string[]): void {
	const settings = ["user.name=t", "user.email=t@example.invalid", "commit.gpgsign=false"];
	const run = spawnSync(
		"git",
		[...settings.flatMap((setting) => ["-c", setting]), ...NO_GIT_MAINTENANCE, ...args],
		{
			cwd,
			env: { PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

/** Pushes `atlas` as it is and clones it; `pull` commits what was put in the clone and pulls it into `atlas`. */
export function shareWith(m: M, atlas: string) {
	const hub = join(m.folder("hub"), "atlas.git");
	const theirs = join(m.folder("theirs"), "atlas");
	gitIn(m, m.home, "init", "-q", "--bare", "-b", "main", hub);
	gitIn(m, atlas, "init", "-q", "-b", "main");
	gitIn(m, atlas, "add", "-A");
	gitIn(m, atlas, "commit", "-q", "-m", "atlas");
	gitIn(m, atlas, "remote", "add", "origin", hub);
	gitIn(m, atlas, "push", "-q", "-u", "origin", "main");
	gitIn(m, m.home, "clone", "-q", hub, theirs);
	return {
		/** The clone. */
		folder: theirs,
		read: (file: string): string => readFileSync(join(theirs, ".shipfr", file), "utf8"),
		put: (file: string, text: string): void => {
			const path = join(theirs, ".shipfr", file);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, text);
		},
		/** An issue's UID, from its file. */
		issue: (id: string): string => {
			const folder = join(theirs, ".shipfr", "issues");
			const name = readdirSync(folder).find((one) => one.startsWith(`${id}-`));
			return keyOf(readFileSync(join(folder, name ?? id), "utf8"), "uid");
		},
		pull: (): void => {
			gitIn(m, theirs, "add", "-A");
			gitIn(m, theirs, "commit", "-q", "-m", "theirs");
			gitIn(m, theirs, "push", "-q");
			gitIn(m, atlas, "pull", "-q", "--no-rebase");
		},
	};
}

/** One frontmatter value of a file. */
export function keyOf(text: string, key: string): string {
	const found = new RegExp(`^${key}: "?([^"\\n]*)"?$`, "m").exec(text)?.[1];
	if (found === undefined) throw new Error(`no ${key} in:\n${text}`);
	return found;
}

function record(values: Readonly<Record<string, string>>, more: string, body: string): string {
	const lines = Object.entries(values).map(([key, value]) => `${key}: ${JSON.stringify(value)}\n`);
	return `---\nschema_version: 1\n${lines.join("")}${more}---\n${body}`;
}

/** A UID that ends in `n`. */
const uid = (n: number): string => `01a2b700-0000-7000-8000-${String(n).padStart(12, "0")}`;

const DANA = { actor: "dana", via: "web", created_at: AT };

/** A control in dana's name, as anyone can write one without ShipFR. */
export function controlFile(
	id: string,
	of: { readonly project: string; readonly issue: string; readonly execution: string },
	kind: "cancel" | "retry",
	n: number,
): string {
	return record(
		{
			uid: uid(n),
			id,
			project_uid: of.project,
			issue_uid: of.issue,
			execution_uid: of.execution,
			kind,
			...DANA,
		},
		"",
		`${MADE_UP}\n`,
	);
}

/** An acknowledgement in dana's name. */
export function ackFile(
	id: string,
	of: { readonly project: string; readonly issue: string; readonly control: string },
	outcome: "accepted" | "refused" | "withdrawn",
	n: number,
): string {
	return record(
		{
			uid: uid(n),
			id: `${id}-ack`,
			project_uid: of.project,
			issue_uid: of.issue,
			control_uid: of.control,
			outcome,
			...DANA,
		},
		"",
		outcome === "refused" ? `${MADE_UP}\n` : "",
	);
}

/** An attempt that ran on another machine under the runner herdr, ended there. */
export function attemptFile(
	id: string,
	of: { readonly project: string; readonly issue: string },
	outcome: "released" | "revoked",
	n: number,
): string {
	return record(
		{
			uid: uid(n),
			id,
			project_uid: of.project,
			issue_uid: of.issue,
			actor: "herdr-1",
			via: "cli",
			started_at: AT,
			ended_at: AT,
			outcome,
		},
		'generation: 1\nrunner:\n  name: "herdr"\n  controls:\n    - "cancel"\n    - "retry"\n',
		"",
	);
}

/** The UID `attemptFile` and the others give for `n`. */
export const uidOf = uid;
