// The performance fixture (SHIP-148): the workspace the product brief's section 19.7 names, ten projects with 10,000
// issues and 1,000 documents in all, written from a seed into a new temporary HOME and registered with the built
// `shipfr`. The same seed and sizes give the same bytes in every file, so two runs measure the same workspace; the
// digest it prints says so. `pnpm bench` makes one and measures it (docs/performance.md).
//
//   pnpm build
//   pnpm bench:fixture                    # node apps/shipfr/scripts/bench-fixture.ts [--seed <n>] [--projects <n>]
//                                         #   [--issues <n>] [--docs <n>] [--home <empty folder>]
//
// It prints the HOME and SHIPFR_HOME to export to use the fixture, and never removes them: delete the folder when done.
// It needs no network and never reads your own HOME.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** The tsc build of `shipfr` (`pnpm build`), which registers the fixture's projects unless told another. */
export const DEV_BIN = join(repo, "apps/shipfr/dist/bin.js");

export interface FixtureOptions {
	readonly seed: number;
	readonly projects: number;
	/** Issues in all, shared evenly between the projects. */
	readonly issues: number;
	/** Documents in all, shared evenly between the projects. */
	readonly docs: number;
	/** An empty folder to use as HOME; a new temporary one when left out. */
	readonly home?: string;
	/** The `shipfr` that registers the projects; `DEV_BIN` when left out. */
	readonly bin?: string;
}

export interface Fixture {
	readonly home: string;
	readonly dataHome: string;
	/** The environment every `shipfr` run on the fixture gets: its HOME and SHIPFR_HOME, and none of the caller's SHIPFR_*. */
	readonly env: NodeJS.ProcessEnv;
	readonly projects: readonly FixtureProject[];
	/** SHA-256 over every file's path and bytes, in path order: equal for equal seeds and sizes. */
	readonly digest: string;
	readonly files: number;
	readonly bytes: number;
}

export interface FixtureProject {
	readonly key: string;
	readonly name: string;
	readonly path: string;
	readonly issues: number;
	readonly docs: readonly string[];
}

/** The brief's 19.7 workspace. */
export const FULL: Omit<FixtureOptions, "seed"> = { projects: 10, issues: 10_000, docs: 1_000 };
export const DEFAULT_SEED = 148;

const NAMES = [
	"Atlas",
	"Boreal",
	"Cedar",
	"Dune",
	"Ember",
	"Fjord",
	"Grove",
	"Harbor",
	"Isle",
	"Juniper",
	"Kestrel",
	"Lumen",
] as const;

const WORDS = (
	"account active adapter agent alert align anchor answer archive array audit avatar backlog badge balance banner " +
	"batch billing binding block board border bounce branch browser budget buffer build bundle button cache calendar " +
	"cancel canvas caption card cascade catalog channel chart checkout claim client cluster column command comment " +
	"commit config conflict console contract cookie counter cursor dashboard database deadline debounce default " +
	"delete deploy descriptor detail dialog digest document domain draft drawer editor email encode endpoint engine " +
	"error event export failure feature feedback field filter folder footer format frame gateway gesture gradient " +
	"graph handler header health history hook icon image import index inline input invite invoice issue journal " +
	"keyboard label layout lease ledger limit link listener loader locale lock login logout manifest margin markdown " +
	"merge message metric migration milestone mobile modal monitor mount network notice offline onboarding option " +
	"order outline overflow overview owner package padding page palette panel parser password patch payload " +
	"permission picker pipeline placeholder plugin policy popover port preview pricing printer profile project " +
	"prompt provider query queue quota range rank reader receipt record redirect refresh region release render " +
	"replay report request resize retry revision role router runtime sample schedule schema scroll search section " +
	"selector session settings shortcut sidebar signal signup sitemap snapshot socket sorting source spinner splice " +
	"status storage stream summary support switch sync tab table template tenant theme thread ticket timeline " +
	"timestamp toast token toolbar tooltip trace tracker transfer trigger upload usage user validation vendor " +
	"version viewport watcher webhook widget window workflow worker workspace"
).split(" ");

const VERBS = [
	"Add",
	"Fix",
	"Refactor",
	"Speed up",
	"Document",
	"Remove",
	"Test",
	"Rename",
	"Split",
	"Cache",
	"Validate",
	"Migrate",
	"Show",
	"Hide",
	"Retry",
	"Log",
] as const;

const LABELS = [
	"web",
	"cli",
	"api",
	"docs",
	"bug",
	"perf",
	"security",
	"design",
	"infra",
	"mobile",
	"search",
	"sync",
] as const;
const PEOPLE = ["dana", "ravi", "mei", "sam", "agent-1", "agent-2"] as const;
const PRIORITIES = ["urgent", "high", "medium", "low"] as const;
const AREAS = ["guide", "reference", "adr", "specs", "runbooks", "design", "api", "notes"] as const;

/** Mulberry32: small, fast and the same on every platform; good enough to vary a fixture. */
function prng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

class Draw {
	readonly #next: () => number;
	constructor(seed: number) {
		this.#next = prng(seed);
	}
	/** An integer in [min, max]. */
	int(min: number, max: number): number {
		return min + Math.floor(this.#next() * (max - min + 1));
	}
	chance(p: number): boolean {
		return this.#next() < p;
	}
	pick<T>(items: readonly T[]): T {
		return items[this.int(0, items.length - 1)] as T;
	}
	some<T>(items: readonly T[], count: number): T[] {
		const out: T[] = [];
		while (out.length < Math.min(count, items.length)) {
			const item = this.pick(items);
			if (!out.includes(item)) out.push(item);
		}
		return out;
	}
	words(count: number): string {
		return Array.from({ length: count }, () => this.pick(WORDS)).join(" ");
	}
	sentence(): string {
		const text = this.words(this.int(6, 16));
		return `${text[0]?.toUpperCase()}${text.slice(1)}.`;
	}
	paragraph(): string {
		return Array.from({ length: this.int(2, 6) }, () => this.sentence()).join(" ");
	}
	/** A UUIDv7 for a moment, its random bits from the seed. */
	uid(ms: number): string {
		const hex = (n: number, digits: number): string => n.toString(16).padStart(digits, "0");
		const random = (digits: number): string =>
			Array.from({ length: digits }, () => hex(this.int(0, 15), 1)).join("");
		const time = hex(ms, 12);
		return `${time.slice(0, 8)}-${time.slice(8, 12)}-7${random(3)}-${hex(8 + this.int(0, 3), 1)}${random(3)}-${random(12)}`;
	}
}

/** 2026-01-01T00:00:00Z: every created_at counts from here, so no clock reaches the files. */
const EPOCH = Date.UTC(2026, 0, 1);

function timestamp(ms: number): string {
	return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

function slug(title: string): string {
	const words = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.split(" ");
	let out = "";
	for (const word of words) {
		const next = out === "" ? word : `${out}-${word}`;
		if (next.length > 50) break;
		out = next;
	}
	return out;
}

function capital(text: string): string {
	return `${text[0]?.toUpperCase()}${text.slice(1)}`;
}

function toDisk(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

function keyOf(name: string): string {
	return name.slice(0, 3).toUpperCase();
}

/** Where the fixture's files go: a path and its text. The disk by default; a test can read them as they are made. */
export type FixtureWriter = (path: string, text: string) => void;

/** Writes one project's descriptor, issues and documents. */
function writeProject(
	root: string,
	draw: Draw,
	index: number,
	issues: number,
	docs: number,
	write: FixtureWriter,
): FixtureProject {
	const name = NAMES[index % NAMES.length] ?? "Project";
	const key =
		index < NAMES.length ? keyOf(name) : `${keyOf(name)}${Math.floor(index / NAMES.length)}`;
	const folder = index < NAMES.length ? name.toLowerCase() : `${name.toLowerCase()}-${index}`;
	const path = join(root, folder);
	const projectUid = draw.uid(EPOCH + index * 1000);

	write(
		join(path, ".shipfr/project.md"),
		[
			"---",
			"schema_version: 1",
			`uid: "${projectUid}"`,
			`key: "${key}"`,
			`name: "${name}"`,
			`description: "The ${name} project of the ShipFR performance fixture."`,
			`created_at: "${timestamp(EPOCH + index * 1000)}"`,
			"documentation:",
			"  - key: docs",
			"    path: docs",
			"    landing: README.md",
			"---",
			"",
			draw.paragraph(),
			"",
		].join("\n"),
	);

	// Documents first, so issues can link them.
	const docPaths: string[] = [];
	for (let n = 0; n < docs; n++) {
		const title = capital(draw.words(draw.int(2, 5)));
		const file = n === 0 ? "README.md" : `${draw.pick(AREAS)}/${n}-${slug(title) || "doc"}.md`;
		docPaths.push(`docs/${file}`);
		const sections = Array.from({ length: draw.int(2, 6) }, () => {
			const heading = `## ${capital(draw.words(draw.int(1, 4)))}`;
			const body = Array.from({ length: draw.int(1, 4) }, () => draw.paragraph()).join("\n\n");
			const mention = draw.chance(0.3) ? `\n\nSee ${key}-${draw.int(1, Math.max(1, issues))}.` : "";
			return `${heading}\n\n${body}${mention}`;
		});
		write(
			join(path, "docs", file),
			`# ${title}\n\n${draw.paragraph()}\n\n${sections.join("\n\n")}\n`,
		);
	}

	const uids: string[] = [];
	for (let n = 1; n <= issues; n++) {
		const created = EPOCH + index * 1000 + n * 60_000;
		const uid = draw.uid(created);
		uids.push(uid);
		const title = `${draw.pick(VERBS)} ${draw.words(draw.int(2, 6))}`;
		const roll = draw.int(1, 100);
		const status =
			roll <= 40 ? "todo" : roll <= 55 ? "in_progress" : roll <= 65 ? "review" : "done";
		const lines = [
			"---",
			"schema_version: 1",
			`uid: "${uid}"`,
			`id: "${key}-${n}"`,
			`project_uid: "${projectUid}"`,
			`title: "${title}"`,
			`status: ${status}`,
			`created_at: "${timestamp(created)}"`,
		];
		if (draw.chance(0.7)) lines.push(`priority: ${draw.pick(PRIORITIES)}`);
		if (draw.chance(0.5)) lines.push(`assignee: "${draw.pick(PEOPLE)}"`);
		const labels = draw.some(LABELS, draw.int(0, 3));
		if (labels.length > 0) lines.push("labels:", ...labels.map((label) => `  - ${label}`));
		if (n > 1 && draw.chance(0.1)) {
			const on = new Set(
				Array.from({ length: draw.int(1, 2) }, () => uids[draw.int(0, n - 2)] ?? ""),
			);
			lines.push("blocked_by:", ...[...on].map((u) => `  - "${u}"`));
		}
		if (docPaths.length > 0 && draw.chance(0.1)) {
			lines.push("documents:", ...draw.some(docPaths, draw.int(1, 2)).map((d) => `  - "${d}"`));
		}
		lines.push("---", "");
		const body = Array.from({ length: draw.int(1, 4) }, () => draw.paragraph());
		if (draw.chance(0.3)) {
			body.push(
				"## Notes",
				Array.from(
					{ length: draw.int(2, 4) },
					() => `- [${draw.chance(0.5) ? "x" : " "}] ${draw.sentence()}`,
				).join("\n"),
			);
		}
		write(
			join(path, ".shipfr/issues", `${key}-${n}-${slug(title)}.md`),
			`${lines.join("\n")}\n${body.join("\n\n")}\n`,
		);
	}
	return { key, name, path, issues, docs: docPaths };
}

/** A project as long as a real one after months of work (SHIP-410.1): most of its issues Done. */
export const LONG = { issues: 800, open: 80, milestones: 8 } as const;
/** The milestone the benchmark filters by: about a fifth of the project's issues, open and Done. */
export const LONG_MILESTONE = { id: "m-1", title: "Milestone 1", share: 0.2 } as const;

/**
 * Writes the same project twice under `root`, unregistered: `all` with every issue, and `open` with the open ones alone
 * (the same bytes but for the project's name, key and UID), so a page can be timed with and without its Done issues.
 */
export function writeLongProjects(
	root: string,
	seed: number,
	write: FixtureWriter = toDisk,
): { readonly all: FixtureProject; readonly open: FixtureProject } {
	const both = [
		{ key: "LNG", name: "Long", openOnly: false },
		{ key: "OPN", name: "Open only", openOnly: true },
	].map(({ key, name, openOnly }) => {
		// Each starts from the same seed, so the open issues are the same in both.
		const draw = new Draw(seed);
		const path = join(root, key.toLowerCase());
		const projectUid = new Draw(seed + (openOnly ? 2 : 1)).uid(EPOCH);
		write(
			join(path, ".shipfr/project.md"),
			[
				"---",
				"schema_version: 1",
				`uid: "${projectUid}"`,
				`key: "${key}"`,
				`name: "${name}"`,
				`created_at: "${timestamp(EPOCH)}"`,
				"---",
				"",
			].join("\n"),
		);
		const milestones = Array.from({ length: LONG.milestones }, (_, n) => {
			const uid = draw.uid(EPOCH + n);
			write(
				join(path, ".shipfr/milestones", `m-${n + 1}-milestone-${n + 1}.md`),
				[
					"---",
					"schema_version: 1",
					`uid: "${uid}"`,
					`id: "m-${n + 1}"`,
					`project_uid: "${projectUid}"`,
					`title: "Milestone ${n + 1}"`,
					"status: open",
					`created_at: "${timestamp(EPOCH + n)}"`,
					"---",
					"",
				].join("\n"),
			);
			return uid;
		});
		let written = 0;
		for (let n = 1; n <= LONG.issues; n++) {
			// Every tenth issue is open, so the open ones are spread over the IDs as the Done ones are.
			const open = n % (LONG.issues / LONG.open) === 0;
			const created = EPOCH + n * 60_000;
			const uid = draw.uid(created);
			const title = `${draw.pick(VERBS)} ${draw.words(draw.int(4, 9))}`;
			const status = open ? draw.pick(["todo", "todo", "todo", "in_progress", "review"]) : "done";
			const milestone = draw.chance(LONG_MILESTONE.share)
				? milestones[0]
				: milestones[draw.int(1, LONG.milestones - 1)];
			const labels = draw.some(LABELS, draw.int(0, 3));
			const lines = [
				"---",
				"schema_version: 1",
				`uid: "${uid}"`,
				`id: "${key}-${n}"`,
				`project_uid: "${projectUid}"`,
				`title: "${title}"`,
				`status: ${status}`,
				`created_at: "${timestamp(created)}"`,
				`priority: ${draw.pick(PRIORITIES)}`,
				`assignee: "${draw.pick(PEOPLE)}"`,
				`milestone_uid: "${milestone}"`,
				...(labels.length > 0 ? ["labels:", ...labels.map((label) => `  - ${label}`)] : []),
				"---",
				"",
				draw.paragraph(),
				"",
				"## Acceptance criteria",
				"",
				...[1, 2, 3].map((ac) => `- [${open ? " " : "x"}] AC-${ac} ${draw.sentence()}`),
				"",
			];
			if (openOnly && !open) continue;
			written += 1;
			write(join(path, ".shipfr/issues", `${key}-${n}-${slug(title)}.md`), lines.join("\n"));
		}
		return { key, name, path, issues: written, docs: [] };
	});
	return { all: both[0] as FixtureProject, open: both[1] as FixtureProject };
}

/**
 * The projects Home is timed over (SHIP-410.2): two as long as real ones after months of work, sized on two of the
 * maintainers' own on 2026-12-26 (784 issues in 5.8 MB with 269 executions in 0.6 MB; 892 in 4.2 MB with 751 in 4.7 MB),
 * and three small ones. An issue's body has `body` paragraphs and an execution `entries` progress entries, both from
 * the short end far more often than the long.
 */
export const HOME_PROJECTS = [
	{ key: "ONE", name: "One", issues: 800, open: 80, body: 60, executions: 270, entries: 3 },
	{ key: "TWO", name: "Two", issues: 800, open: 80, body: 45, executions: 750, entries: 16 },
	{ key: "TRE", name: "Three", issues: 24, open: 8, body: 8, executions: 20, entries: 3 },
	{ key: "FOR", name: "Four", issues: 16, open: 8, body: 8, executions: 10, entries: 3 },
	{ key: "FIV", name: "Five", issues: 10, open: 5, body: 4, executions: 0, entries: 0 },
] as const;

/**
 * Writes `HOME_PROJECTS` under `root`, unregistered: with every issue, or with `openOnly` the open ones alone and
 * their executions and requests. The files both have are the same bytes, so Home shows the same open work over either.
 */
export function writeHomeProjects(
	root: string,
	seed: number,
	openOnly: boolean,
	write: FixtureWriter = toDisk,
): FixtureProject[] {
	return HOME_PROJECTS.map((shape, index) => {
		// Drawn whole and written in part, so leaving the Done issues out changes no other file.
		const draw = new Draw(seed + index);
		const { key, name } = shape;
		const path = join(root, key.toLowerCase());
		const start = EPOCH + index * 1000;
		const projectUid = draw.uid(start);
		const front = (lines: readonly string[]): string => ["---", ...lines, "---", "", ""].join("\n");
		/** Up to `most`, the square of an even draw: half are under a quarter of it. */
		const few = (most: number): number => Math.floor((draw.int(0, 1000) / 1000) ** 2 * most);
		write(
			join(path, ".shipfr/project.md"),
			front([
				"schema_version: 1",
				`uid: "${projectUid}"`,
				`key: "${key}"`,
				`name: "${name}"`,
				`created_at: "${timestamp(start)}"`,
			]),
		);
		/** The issues work has started on: those with executions and requests. */
		const worked: { id: string; uid: string; at: number; open: boolean; review: boolean }[] = [];
		let written = 0;
		for (let n = 1; n <= shape.issues; n++) {
			const open = n % (shape.issues / shape.open) === 0;
			const at = start + n * 60_000;
			const uid = draw.uid(at);
			const id = `${key}-${n}`;
			const title = `${draw.pick(VERBS)} ${draw.words(draw.int(4, 9))}`;
			const status = open ? draw.pick(["todo", "todo", "todo", "in_progress", "review"]) : "done";
			const lines = [
				"schema_version: 1",
				`uid: "${uid}"`,
				`id: "${id}"`,
				`project_uid: "${projectUid}"`,
				`title: "${title}"`,
				`status: ${status}`,
				`created_at: "${timestamp(at)}"`,
				`priority: ${draw.pick(PRIORITIES)}`,
				`assignee: "${draw.pick(PEOPLE)}"`,
			];
			const body = Array.from({ length: 1 + few(shape.body) }, () => draw.paragraph());
			const criteria = [1, 2, 3].map((ac) => `- [${open ? " " : "x"}] AC-${ac} ${draw.sentence()}`);
			if (status !== "todo") worked.push({ id, uid, at, open, review: status === "review" });
			if (openOnly && !open) continue;
			written += 1;
			write(
				join(path, ".shipfr/issues", `${id}-${slug(title)}.md`),
				`${front(lines)}${body.join("\n\n")}\n\n## Acceptance criteria\n\n${criteria.join("\n")}\n`,
			);
		}
		const attempts = new Map<string, number>();
		for (let n = 0; n < shape.executions; n++) {
			const issue = worked[Math.floor((n * worked.length) / shape.executions)];
			if (issue === undefined) break;
			const e = (attempts.get(issue.id) ?? 0) + 1;
			attempts.set(issue.id, e);
			const at = issue.at + e * 3_600_000;
			const ended = timestamp(at + 3_000_000);
			// Work in progress whose lease ran out needs attention on Home; the rest was submitted.
			const outcome = issue.open && !issue.review ? "expired" : "submitted";
			const lines = [
				"schema_version: 1",
				`uid: "${draw.uid(at)}"`,
				`id: "${issue.id}-e${e}"`,
				`project_uid: "${projectUid}"`,
				`issue_uid: "${issue.uid}"`,
				`actor: "${draw.pick(PEOPLE)}"`,
				`via: "cli"`,
				"generation: 1",
				`started_at: "${timestamp(at)}"`,
				`ended_at: "${ended}"`,
				`outcome: ${outcome}`,
			];
			const entries = Array.from(
				{ length: 1 + few(shape.entries) },
				(_, i) =>
					`## Progress ${i + 1}\n\n- At: ${timestamp(at + (i + 1) * 60_000)}\n- Phase: ${draw.pick(WORDS)}\n\n${draw.paragraph()}\n\n${draw.paragraph()}`,
			);
			entries.push(
				outcome === "submitted"
					? `## Submitted\n\n- At: ${ended}\n- Branch: feat/${issue.id.toLowerCase()}\n- To: review\n\n${draw.paragraph()}`
					: `## Ended\n\n- At: ${ended}\n- Reason: expired`,
			);
			if (openOnly && !issue.open) continue;
			write(
				join(path, ".shipfr/executions", `${issue.id}-e${e}.md`),
				`${front(lines)}${entries.join("\n\n")}\n`,
			);
		}
		// A few questions in each long project, as in the two it is sized on: on open issues, so both show the same count.
		const asking = shape.issues < 100 ? [] : worked.filter((issue) => issue.open).slice(0, 6);
		for (const issue of asking) {
			const at = issue.at + 1_800_000;
			write(
				join(path, ".shipfr/requests", `${issue.id}-q1.md`),
				`${front([
					"schema_version: 1",
					`uid: "${draw.uid(at)}"`,
					`id: "${issue.id}-q1"`,
					`project_uid: "${projectUid}"`,
					`issue_uid: "${issue.uid}"`,
					"kind: question",
					`title: "${capital(draw.words(5))}?"`,
					"answer_by: person",
					`actor: "${draw.pick(PEOPLE)}"`,
					`via: "cli"`,
					`created_at: "${timestamp(at)}"`,
				])}${draw.paragraph()}\n`,
			);
		}
		return { key, name, path, issues: written, docs: [] };
	});
}

function listFiles(folder: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) out.push(...listFiles(path));
		else out.push(path);
	}
	return out;
}

/**
 * Writes the fixture's projects under `root`, to disk or to `write`: the same files for the same seed and sizes,
 * unregistered.
 */
export function writeFixture(
	root: string,
	options: Omit<FixtureOptions, "home" | "bin">,
	write: FixtureWriter = toDisk,
): FixtureProject[] {
	const draw = new Draw(options.seed);
	const share = (total: number, i: number): number =>
		Math.floor(total / options.projects) + (i < total % options.projects ? 1 : 0);
	const projects: FixtureProject[] = [];
	for (let i = 0; i < options.projects; i++) {
		projects.push(
			writeProject(root, draw, i, share(options.issues, i), share(options.docs, i), write),
		);
	}
	return projects;
}

/** Writes the fixture and registers its projects. Throws if the built `shipfr` refuses one. */
export function makeFixture(options: FixtureOptions): Fixture {
	const home = options.home ?? mkdtempSync(join(tmpdir(), "shipfr-bench-"));
	const dataHome = join(home, ".shipfr-data");
	const root = join(home, "ShipFR");
	const env: NodeJS.ProcessEnv = {
		...Object.fromEntries(
			Object.entries(process.env).filter(([key]) => !key.startsWith("SHIPFR_")),
		),
		HOME: home,
		SHIPFR_HOME: dataHome,
		SHIPFR_ACTOR: "bench",
	};
	const projects = writeFixture(root, options);
	for (const project of projects) {
		const added = spawnSync(
			process.execPath,
			[options.bin ?? DEV_BIN, "project", "add", project.path, "--json"],
			{
				cwd: home,
				env,
				encoding: "utf8",
			},
		);
		if (added.status !== 0) {
			throw new Error(`shipfr project add ${project.path} failed:\n${added.stdout}${added.stderr}`);
		}
	}
	const hash = createHash("sha256");
	let bytes = 0;
	const files = listFiles(root)
		.map((path) => relative(root, path))
		.sort();
	for (const file of files) {
		const content = readFileSync(join(root, file));
		bytes += content.length;
		hash.update(`${file}\0`).update(content).update("\0");
	}
	return { home, dataHome, env, projects, digest: hash.digest("hex"), files: files.length, bytes };
}

/** Reads `--seed`, `--projects`, `--issues`, `--docs` and `--home` from argv-style options. */
export function fixtureOptions(values: {
	seed?: string | undefined;
	projects?: string | undefined;
	issues?: string | undefined;
	docs?: string | undefined;
	home?: string | undefined;
}): FixtureOptions {
	const number = (text: string | undefined, fallback: number, name: string): number => {
		if (text === undefined) return fallback;
		const n = Number(text);
		if (!Number.isInteger(n) || n < 0)
			throw new Error(`--${name} must be a whole number, not ${text}`);
		return n;
	};
	const projects = number(values.projects, FULL.projects, "projects");
	if (projects < 1) throw new Error("--projects must be at least 1");
	return {
		seed: number(values.seed, DEFAULT_SEED, "seed"),
		projects,
		issues: number(values.issues, FULL.issues, "issues"),
		docs: number(values.docs, FULL.docs, "docs"),
		...(values.home === undefined ? {} : { home: resolve(values.home) }),
	};
}

export const FIXTURE_ARGS = {
	seed: { type: "string" },
	projects: { type: "string" },
	issues: { type: "string" },
	docs: { type: "string" },
} as const;

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { values } = parseArgs({ options: { ...FIXTURE_ARGS, home: { type: "string" } } });
	const options = fixtureOptions(values);
	const started = performance.now();
	const fixture = makeFixture(options);
	const seconds = ((performance.now() - started) / 1000).toFixed(1);
	const issues = fixture.projects.reduce((sum, p) => sum + p.issues, 0);
	const docs = fixture.projects.reduce((sum, p) => sum + p.docs.length, 0);
	process.stdout.write(
		[
			`Fixture: seed ${options.seed}, ${fixture.projects.length} projects, ${issues} issues, ${docs} documents`,
			`  ${fixture.files} files, ${(fixture.bytes / 1e6).toFixed(1)} MB, sha256 ${fixture.digest}, written in ${seconds} s`,
			`  projects: ${fixture.projects.map((p) => p.key).join(" ")}`,
			"",
			"Use it (and delete the folder when done):",
			`  export HOME=${fixture.home}`,
			`  export SHIPFR_HOME=${fixture.dataHome}`,
			"",
		].join("\n"),
	);
}
