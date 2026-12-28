import {
	type BundleImportApplied,
	type BundleImportCheck,
	type BundleImportInit,
	type BundleImportReport,
	type BundleImportSource,
	type BundleIssue,
	type BundlePerson,
	type BundleRecord,
	type Diagnostic,
	type ImportBundleInput,
	type ImportConfigFile,
	type ImportConfigGap,
	type ImportCount,
	type ImportFileColumn,
	type ImportLossy,
	type ImportRecordKind,
	type Outcome,
	PRIORITIES,
	type ProjectDetail,
	type WorkflowCategory,
} from "@shipfr/contracts";
import {
	addTopLevelMapping,
	editSource,
	insertNestedKey,
	type NestedMapping,
	revisionOf,
} from "@shipfr/markdown";
import { type ParsedBundle, readCheckedBundle } from "./bundle-check.ts";
import { windowsNameProblem } from "./doc-paths.ts";
import {
	alreadyImported,
	applyPlan,
	ImportStop,
	type OriginPlace,
	plannedSecrets,
	refusedDescriptor,
	replaceDescriptor,
	restoreDescriptor,
	short,
} from "./import-apply.ts";
import { askDocuments, readTarget, refusedPlan, type SecretReaders } from "./import-backlog.ts";
import {
	type FileReader,
	type FileTarget,
	IMPORTS_FOLDER,
	type ImportConfig,
	type ImportReader,
	type InitContent,
	type InitEntry,
	initConfigText,
	isImportName,
	type MarkdownSplit,
	namespaceOf,
	readImportConfig,
} from "./import-config.ts";
import {
	columnFacts,
	coverageOf,
	entryFor,
	type FileBundle,
	type FileTable,
	fileBundle,
	fileLines,
	optionsOf,
	readTable,
	suggestColumns,
} from "./import-file.ts";
import { defaultSplit, markdownTable } from "./import-markdown.ts";
import {
	type BundleEntry,
	type GeneratedWorkflow,
	generatedWorkflowName,
	type ImportMapping,
	type ImportPlan,
	type ImportTarget,
	identified,
	importTarget,
	lossyMessage,
	othersOf,
	type Placement,
	planBundleImport,
	type ReadBundle,
	settledOf,
	type TargetState,
} from "./import-plan.ts";
import { checked, compareImport } from "./import-verify.ts";
import { journaledWrite, type WriteSession } from "./journal.ts";
import { documentBytes, limitExceeded } from "./limits.ts";
import { nameUid } from "./name-uid.ts";
import { failure, success } from "./outcome.ts";
import type { BundleReader, Clock, ContentReader, MarkdownFile, Ports } from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { wholeSeconds } from "./time.ts";
import { isIssueType } from "./values.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectReadable, checkProjectWritable } from "./writable.ts";
import { windowsRefusal } from "./write-docs.ts";

/**
 * `shipfr import bundle <bundle>` (ADR 0019, SHIP-293.5): a converter's bundle into a project, through the config file
 * `.shipfr/imports/<name>.md` and the shared pipeline. This module is the `bundle` reader: it turns the checked bundle
 * and the config into the planner's records and placements, writes the config `--init` makes, and keeps the origin in
 * the config file.
 */

interface BundleReaders extends SecretReaders {
	readonly content: ContentReader;
	readonly bundle: BundleReader;
	/** The import's start time, for an issue without `created_at`, until an origin records one. */
	readonly clock: Clock;
}

const SOURCE_REVISION = /^sha256:[0-9a-f]{64}$/;
const UNDECIDED = "?";
const RECORD_KINDS: readonly ImportRecordKind[] = ["issue", "milestone", "document", "comment"];

/** How messages name the source and its command: a bundle, a CSV or JSON file (SHIP-293.4), or Markdown (ADR 0034). */
function wordsOf(reader: ImportReader): { readonly noun: string; readonly command: string } {
	if (reader === "bundle") return { noun: "bundle", command: "shipfr import bundle <bundle>" };
	if (reader === "markdown") {
		return { noun: "Markdown source", command: "shipfr import markdown <path>" };
	}
	return { noun: `${reader.toUpperCase()} file`, command: `shipfr import ${reader} <file>` };
}

/** The config key a file reader's columns are under. */
function columnsKeyOf(reader: FileReader): "columns" | "paths" | "keys" {
	return reader === "csv" ? "columns" : reader === "json" ? "paths" : "keys";
}

/** What the bundle holds of each value a config maps, with record counts. */
interface BundleStats {
	/** Every status: the header's in order, then those only issues hold; with how many issues hold each. */
	readonly statuses: Map<string, number>;
	/** The header's category of each status it names with one. */
	readonly categories: Map<string, WorkflowCategory>;
	readonly priorities: Map<string, number>;
	readonly types: Map<string, number>;
	readonly labels: Map<string, number>;
	readonly fields: Map<string, number>;
	readonly relations: Map<string, number>;
	/** Each person record, with how many records name it: issues as assignee, comments as author. */
	readonly persons: { readonly person: BundlePerson; readonly records: number }[];
	readonly comments: number;
	readonly attachments: number;
}

function statsOf(parsed: ParsedBundle): BundleStats {
	const count = (map: Map<string, number>, key: string): void => {
		map.set(key, (map.get(key) ?? 0) + 1);
	};
	const statuses = new Map<string, number>();
	const categories = new Map<string, WorkflowCategory>();
	for (const status of parsed.header?.statuses ?? []) {
		if (!statuses.has(status.name)) statuses.set(status.name, 0);
		if (status.category !== undefined) categories.set(status.name, status.category);
	}
	const stats: BundleStats = {
		statuses,
		categories,
		priorities: new Map(),
		types: new Map(),
		labels: new Map(),
		fields: new Map(),
		relations: new Map(),
		persons: [],
		comments: 0,
		attachments: 0,
	};
	const assigned = new Map<string, number>();
	for (const { record } of parsed.records) {
		switch (record.kind) {
			case "issue":
				if (record.archived !== true) count(statuses, record.status.trim());
				if (record.priority !== undefined) count(stats.priorities, record.priority);
				if (record.type !== undefined) count(stats.types, record.type);
				if (record.assignee !== undefined) count(assigned, record.assignee);
				for (const label of record.labels ?? []) count(stats.labels, label);
				for (const name of Object.keys(record.fields ?? {})) count(stats.fields, name);
				for (const type of new Set((record.relations ?? []).map((r) => r.type))) {
					count(stats.relations, type);
				}
				break;
			case "person":
				stats.persons.push({ person: record, records: 0 });
				break;
			case "comment":
				(stats as { comments: number }).comments++;
				if (record.author !== undefined) count(assigned, record.author);
				break;
			case "attachment":
				(stats as { attachments: number }).attachments++;
				break;
			default:
				break;
		}
	}
	for (let i = 0; i < stats.persons.length; i++) {
		const entry = stats.persons[i] as BundleStats["persons"][number];
		stats.persons[i] = { person: entry.person, records: assigned.get(entry.person.id) ?? 0 };
	}
	return stats;
}

/** A config mapping's value for a source value: by the key as written, else by a key equal ignoring case. */
function lookup<T>(map: ReadonlyMap<string, T>, value: string): T | undefined {
	const exact = map.get(value);
	if (exact !== undefined || map.has(value)) return exact;
	const lower = value.trim().toLowerCase();
	for (const [key, to] of map) if (key.trim().toLowerCase() === lower) return to;
	return undefined;
}

function hasKey(map: ReadonlyMap<string, unknown>, value: string): boolean {
	if (map.has(value)) return true;
	const lower = value.trim().toLowerCase();
	return [...map.keys()].some((key) => key.trim().toLowerCase() === lower);
}

/** The state a status matches by name: a state's label or slug, ignoring case. */
function byName(states: readonly TargetState[], status: string): TargetState | undefined {
	const lower = status.trim().toLowerCase();
	return states.find((s) => s.label.toLowerCase() === lower || s.slug === lower);
}

function priorityByName(written: string): string | null {
	const lower = written.trim().toLowerCase();
	return (PRIORITIES as readonly string[]).includes(lower) ? lower : null;
}

function typeByName(written: string): string | null {
	const lower = written.trim().toLowerCase();
	return isIssueType(lower) ? lower : null;
}

const RELATIONS_BY_NAME: Readonly<Record<string, "blocked_by" | "parent" | "documents">> = {
	blocked_by: "blocked_by",
	parent: "parent",
	documents: "documents",
};

/** The relation a bundle's relation type names, else `extension`: `constructor` is a type of its own. */
function relationByName(type: string): "blocked_by" | "parent" | "documents" | "extension" {
	return (
		(Object.hasOwn(RELATIONS_BY_NAME, type) ? RELATIONS_BY_NAME[type] : undefined) ?? "extension"
	);
}

/** What `--init` writes for this bundle and project: every value matched by name or category, else `"?"`. */
function initContent(
	parsed: ParsedBundle,
	stats: BundleStats,
	target: ImportTarget,
	namespace: string,
): InitContent {
	const states = target.workflow.states ?? [];
	const header = parsed.header;
	const statuses: InitEntry[] = [...stats.statuses].map(([from, records]) => {
		const named = byName(states, from);
		if (named !== undefined) return { from, to: named.slug, records, note: "by name" };
		const category = stats.categories.get(from);
		const same = category === undefined ? [] : states.filter((s) => s.category === category);
		if (same.length === 1) {
			return { from, to: (same[0] as TargetState).slug, records, note: "by category" };
		}
		return { from, to: UNDECIDED, records };
	});
	const priorities: InitEntry[] = [...stats.priorities].map(([from, records]) => {
		const to = priorityByName(from);
		return to === null ? { from, to: UNDECIDED, records } : { from, to, records, note: "by name" };
	});
	const types: InitEntry[] = [...stats.types].map(([from, records]) => {
		const to = typeByName(from);
		return to === null ? { from, to: UNDECIDED, records } : { from, to, records, note: "by name" };
	});
	const people: InitEntry[] = stats.persons.map(({ person, records }) => ({
		from: person.id,
		to: person.handle ?? person.name ?? person.id,
		records,
		note: person.handle !== undefined ? "handle" : person.name !== undefined ? "name" : "id",
	}));
	const fields: InitEntry[] = [...stats.fields].map(([from, records]) => ({
		from,
		to: "extension",
		records,
	}));
	const relations: InitEntry[] = [...stats.relations].map(([from, records]) => ({
		from,
		to: relationByName(from),
		records,
	}));
	return {
		name: header?.source.name ?? namespace,
		namespace,
		title: header?.source.title ?? null,
		converter: header?.source.converter ?? null,
		project: target.project.key ?? target.project.name ?? "the project",
		statuses,
		priorities,
		types,
		people,
		labels: [...stats.labels].map(([name, records]) => ({ name, records })),
		fields,
		relations,
		comments: stats.comments,
		attachments: stats.attachments,
	};
}

/**
 * Whether the plan writes the workflow: `workflow: generate`, until an import of this config has set it (a resume, or
 * the check after it), when the project's workflow is the one it wrote.
 */
function generates(config: ImportConfig, target: ImportTarget): boolean {
	if (config.workflow !== "generate") return false;
	// `<key>.md` is also what an earlier ShipFR wrote for a key Windows keeps for a device.
	const written = [
		generatedWorkflowName(target.project.key),
		`${(target.project.key ?? "").toLowerCase()}.md`,
	];
	return !(config.origin !== null && written.includes(target.workflow.setting ?? ""));
}

/** What a config leaves undecided or doesn't place, what it maps that the bundle no longer holds, and what it gets wrong. */
interface ConfigGaps {
	readonly undecided: ImportConfigGap[];
	readonly unmapped: ImportConfigGap[];
	readonly stale: ImportConfigGap[];
	readonly invalid: Diagnostic[];
}

function gapsOf(
	config: ImportConfig,
	stats: BundleStats,
	target: ImportTarget,
	file: string,
	keyLines: ReadonlyMap<string, number>,
	inUse: boolean,
	columns?: {
		readonly key: string;
		readonly counts: Map<string, number>;
		readonly unmapped: readonly ImportConfigGap[];
	},
): ConfigGaps {
	const states = target.workflow.states ?? [];
	const generate = generates(config, target);
	const counts = new Map<string, ReadonlyMap<string, number>>([
		["statuses", stats.statuses],
		["priorities", stats.priorities],
		["types", stats.types],
		["fields", stats.fields],
		["relations", stats.relations],
		["people", new Map(stats.persons.map(({ person, records }) => [person.id, records]))],
		...(columns === undefined ? [] : [[columns.key, columns.counts] as const]),
	]);
	const undecided = config.undecided.map((gap) => ({
		...gap,
		records: gap.value === null ? 0 : (lookup(counts.get(gap.key) ?? new Map(), gap.value) ?? 0),
	}));
	const unmapped: ImportConfigGap[] = [...(columns?.unmapped ?? [])];
	for (const [status, records] of stats.statuses) {
		if (hasKey(config.statuses, status)) continue;
		if (!generate && byName(states, status) !== undefined) continue;
		unmapped.push({ key: "statuses", value: status, records });
	}
	for (const [priority, records] of stats.priorities) {
		if (hasKey(config.priorities, priority) || priorityByName(priority) !== null) continue;
		unmapped.push({ key: "priorities", value: priority, records });
	}
	for (const [type, records] of stats.types) {
		if (hasKey(config.types, type) || typeByName(type) !== null) continue;
		unmapped.push({ key: "types", value: type, records });
	}
	const stale: ImportConfigGap[] = [];
	for (const [key, map] of [
		["statuses", config.statuses],
		["priorities", config.priorities],
		["types", config.types],
		["people", config.people],
		["fields", config.fields],
		["relations", config.relations],
	] as const) {
		const held = counts.get(key) as ReadonlyMap<string, number>;
		for (const value of map.keys()) {
			if (!hasKey(held, value)) stale.push({ key, value, records: 0 });
		}
	}
	const invalid: Diagnostic[] = [];
	const wrong = (key: string, message: string): void => {
		const line = keyLines.get(key);
		invalid.push({
			code: "import.config_invalid",
			severity: "error",
			message: `${file}: ${message}`,
			key,
			...(line === undefined ? {} : { line }),
		});
	};
	if (generate && target.workflow.setting !== null) {
		wrong(
			"workflow",
			`\`workflow: generate\` writes a workflow for a project that has none, and ${target.project.key ?? "the project"} has \`workflow: ${target.workflow.setting}\`; use existing.`,
		);
	} else if (generate && inUse) {
		// Its issues are read with the project's workflow: a generated one would change them (ADR 0019 section 8).
		wrong(
			"workflow",
			`\`workflow: generate\` writes a workflow for a project that has none, and ${target.project.key ?? "the project"} is in use: its issues keep the workflow they have; use existing.`,
		);
	}
	if (!generate && target.workflow.states === null) {
		wrong(
			"workflow",
			`${target.project.key ?? "The project"}'s workflow can't be read, so no status can be placed.`,
		);
	}
	for (const [status, slug] of config.statuses) {
		if (slug === UNDECIDED) continue;
		if (!generate && target.workflow.states !== null && !states.some((s) => s.slug === slug)) {
			wrong(
				"statuses",
				`\`statuses\` maps ${JSON.stringify(status)} to ${slug}, which is no state of the workflow (${states.map((s) => s.slug).join(", ")}).`,
			);
		}
		if (
			generate &&
			hasKey(stats.statuses, status) &&
			lookup(stats.categories, status) === undefined
		) {
			wrong(
				"statuses",
				`\`workflow: generate\` needs each status's category from the bundle's header, and ${JSON.stringify(status)} has none; use existing, or give it one in the bundle.`,
			);
		}
	}
	return { undecided, unmapped, stale, invalid };
}

/**
 * The workflow `workflow: generate` writes: the header's statuses in order, each state the slug the config gives it,
 * labelled and categorised as the first status mapped to it, every state free to move to every other.
 */
function generatedWorkflow(
	config: ImportConfig,
	stats: BundleStats,
	title: string,
): GeneratedWorkflow {
	const states: TargetState[] = [];
	for (const status of stats.statuses.keys()) {
		const slug = lookup(config.statuses, status);
		const category = lookup(stats.categories, status);
		if (slug === undefined || slug === UNDECIDED || category === undefined) continue;
		if (states.some((s) => s.slug === slug)) continue;
		states.push({ slug, label: status, category });
	}
	const lines = [
		"---",
		"schema_version: 1",
		`name: ${JSON.stringify(`${title} delivery`)}`,
		`description: ${JSON.stringify(`The statuses of ${title}, as shipfr import bundle wrote them.`)}`,
		"states:",
	];
	for (const state of states) {
		const next = states.filter((s) => s.slug !== state.slug).map((s) => s.slug);
		lines.push(
			`  - slug: ${state.slug}`,
			`    label: ${JSON.stringify(state.label)}`,
			`    category: ${state.category}`,
			...(next.length === 0 ? [] : [`    next: [${next.join(", ")}]`]),
		);
	}
	lines.push(
		"---",
		"",
		`Imported from ${title}: its statuses in order, each free to move to any other.`,
		"",
	);
	return {
		states,
		slugOf: (status) => {
			const slug = lookup(config.statuses, status);
			return slug === undefined || slug === UNDECIDED ? null : slug;
		},
		bytes: states.length === 0 ? null : new TextEncoder().encode(lines.join("\n")),
	};
}

/** The ShipFR ID of each issue and milestone: `ids: keep|renumber`, and milestones `m-<n>` in bundle order. */
function idsOf(
	records: readonly BundleRecord[],
	target: ImportTarget,
	ids: "keep" | "renumber",
	namespace: string,
): { ids: Map<BundleRecord, string>; renumbered: Set<BundleRecord> } {
	const key = target.project.key ?? "";
	// The records this import made (a resume, or the check after it) are not taken: the IDs are chosen as against the
	// project before the import, so every run plans the same IDs.
	const own = new Set(
		records.map((r) =>
			nameUid(target.namedUnder ?? target.project.uid, `${namespace}:${r.kind}:${r.id}`),
		),
	);
	// Only records with a UID are renumbered around; a file without one still clashes (`identified`).
	const others = <T extends { readonly uid?: string | null }>(files: readonly T[]): T[] =>
		identified(files).filter((f) => !own.has(f.uid as string));
	const fits = new RegExp(`^${key.replace(/[^A-Za-z0-9]/g, "")}-([1-9][0-9]*)$`);
	const numberOf = (id: string | null): number => {
		const match = id === null ? null : /^[A-Za-z][A-Za-z0-9]*-([1-9][0-9]*)/.exec(id);
		return match === null ? 0 : Number(match[1]);
	};
	const taken = new Set(
		others(target.issues)
			.map((issue) => numberOf(issue.id))
			.filter((n) => n > 0),
	);
	const out = new Map<BundleRecord, string>();
	const renumbered = new Set<BundleRecord>();
	const issues = records.filter((r): r is BundleIssue => r.kind === "issue");
	if (ids === "keep") {
		for (const issue of issues) {
			const match = issue.key === undefined ? null : fits.exec(issue.key);
			if (match === null) continue;
			const n = Number(match[1]);
			if (taken.has(n)) continue;
			taken.add(n);
			out.set(issue, `${key}-${n}`);
		}
	}
	// A record the import already wrote keeps the ID its file has, so a project that grew since plans the same IDs.
	const uidOf = (record: BundleRecord): string =>
		nameUid(target.namedUnder ?? target.project.uid, `${namespace}:${record.kind}:${record.id}`);
	const settledIssues = settledOf(target.issues, own);
	for (const issue of issues) {
		if (out.has(issue)) continue;
		const match = fits.exec(settledIssues.get(uidOf(issue)) ?? "");
		if (match === null || taken.has(Number(match[1]))) continue;
		taken.add(Number(match[1]));
		out.set(issue, `${key}-${match[1]}`);
		if (issue.key !== undefined) renumbered.add(issue);
	}
	let next = Math.max(0, ...taken) + 1;
	for (const issue of issues) {
		if (out.has(issue)) continue;
		out.set(issue, `${key}-${next}`);
		next++;
		if (issue.key !== undefined) renumbered.add(issue);
	}
	const milestoneNumber = (id: string | null | undefined): number =>
		Number(/^m-(\d+)$/i.exec(id ?? "")?.[1] ?? 0);
	const takenMilestones = new Set(others(target.milestones).map((m) => milestoneNumber(m.id)));
	const settledMilestones = settledOf(target.milestones, own);
	const milestones = records.filter((r) => r.kind === "milestone");
	for (const record of milestones) {
		const n = milestoneNumber(settledMilestones.get(uidOf(record)));
		if (n === 0 || takenMilestones.has(n)) continue;
		takenMilestones.add(n);
		out.set(record, `m-${n}`);
	}
	let milestone = Math.max(0, ...takenMilestones) + 1;
	for (const record of milestones) {
		if (out.has(record)) continue;
		out.set(record, `m-${milestone}`);
		milestone++;
	}
	return { ids: out, renumbered };
}

/** Whether the project holds issues, milestones or comments besides this import's own (found by their UIDs). */
function inUseOf(
	records: readonly BundleRecord[],
	target: ImportTarget,
	namespace: string,
): boolean {
	const own = new Set(
		records.map((r) =>
			nameUid(target.namedUnder ?? target.project.uid, `${namespace}:${r.kind}:${r.id}`),
		),
	);
	return othersOf(target, own).inUse;
}

/** The bundle as the planner reads it: entries, the mapping with the config's placements, and the source facts. */
function readBundle(
	parsed: ParsedBundle,
	summary: BundleImportSource,
	config: ImportConfig,
	stats: BundleStats,
	target: ImportTarget,
	startedAt: string,
	file?: FileBundle,
): ReadBundle<BundleImportSource> {
	const header = parsed.header as NonNullable<ParsedBundle["header"]>;
	const records = parsed.records.map((r) => r.record);
	const persons = new Map(stats.persons.map(({ person }) => [person.id, person]));
	const { ids, renumbered } = idsOf(
		records,
		target,
		config.ids === "renumber" ? "renumber" : "keep",
		config.namespace,
	);
	const attachments = new Map<string, NestedMapping[]>();
	if (config.attachments !== "skip") {
		for (const record of records) {
			if (record.kind !== "attachment") continue;
			const link: Record<string, string> = { id: record.id };
			if (record.title !== undefined) link.title = record.title;
			if (record.url !== undefined) link.url = record.url;
			if (record.file !== undefined) link.file = record.file;
			if (record.sha256 !== undefined) link.sha256 = record.sha256;
			attachments.set(record.issue, [...(attachments.get(record.issue) ?? []), link]);
		}
	}
	const states = target.workflow.states ?? [];
	const place: Placement = {
		workflow: generates(config, target) ? "generate" : "existing",
		ids,
		renumbered,
		status: (status) => {
			const slug = lookup(config.statuses, status);
			if (slug !== undefined) return slug === UNDECIDED ? null : slug;
			return byName(states, status)?.slug ?? null;
		},
		type: (written) => {
			const to = lookup(config.types, written);
			return to !== undefined && to !== UNDECIDED ? to : (typeByName(written) ?? written);
		},
		assignee: (written) => {
			const mapped = config.people.get(written);
			if (mapped !== undefined && mapped !== UNDECIDED) return mapped;
			const person = persons.get(written);
			return person?.handle ?? person?.name ?? written;
		},
		label: (label) => {
			if (!config.labels.has(label)) return label;
			return config.labels.get(label) ?? null;
		},
		fieldLabels: new Set(
			[...config.fields].filter(([, to]) => to === "label").map(([name]) => name),
		),
		relation: (type) => {
			const to = config.relations.get(type);
			return to !== undefined && to !== UNDECIDED ? to : relationByName(type);
		},
		attachments,
		createdAt: startedAt,
		comments: config.comments === "skip" ? "skip" : "write",
		source: summary.name,
	};
	const mapping: ImportMapping = {
		namespace: config.namespace,
		uidName: (kind, id) => `${config.namespace}:${kind}:${id}`,
		names: {
			key: "key",
			status: "status",
			priority: "priority",
			parent: "parent",
			milestone: "milestone",
		},
		priority: (written) => {
			const to = lookup(config.priorities, written);
			return to !== undefined && to !== UNDECIDED ? to : priorityByName(written);
		},
		relations: {},
		draftField: null,
		generate: () => generatedWorkflow(config, stats, summary.title ?? summary.name),
		place,
	};
	const entries: BundleEntry[] = parsed.records.flatMap(({ line, record }) =>
		record.kind === "issue" ||
		record.kind === "milestone" ||
		record.kind === "document" ||
		(record.kind === "comment" && config.comments !== "skip")
			? [{ record, facts: { kind: record.kind, from: file?.from.get(line) ?? `line ${line}` } }]
			: [],
	);
	const counts: ImportCount[] = [];
	const statusCounts = (kind: BundleRecord["kind"], status: (r: BundleRecord) => string) => {
		const own = records.filter((r) => r.kind === kind);
		// A Map, so a status named `constructor` or `__proto__` counts like any other.
		const byStatus = new Map<string, number>();
		for (const record of own) {
			const s = status(record);
			byStatus.set(s, (byStatus.get(s) ?? 0) + 1);
		}
		return { total: own.length, statuses: Object.fromEntries(byStatus) };
	};
	counts.push({
		kind: "issue",
		...statusCounts("issue", (r) => (r as BundleIssue).status.trim()),
	});
	counts.push({
		kind: "milestone",
		...statusCounts("milestone", (r) => (r.kind === "milestone" ? (r.status ?? "(none)") : "")),
	});
	counts.push({
		kind: "document",
		...statusCounts("document", (r) => (r.kind === "document" ? (r.status ?? "(none)") : "")),
	});
	counts.push({ kind: "comment", total: stats.comments, statuses: {} });
	for (const kind of ["person", "attachment"] as const) {
		const total = records.filter((r) => r.kind === kind).length;
		if (total > 0) counts.push({ kind, total, statuses: {} });
	}
	const lossy: ImportLossy[] = [];
	if (stats.persons.length > 0 && file === undefined) {
		lossy.push({ item: "person", message: lossyMessage("person"), records: stats.persons.length });
	}
	if (file !== undefined && file.numbered > 0) {
		lossy.push({ item: "row_id", message: lossyMessage("row_id"), records: file.numbered });
	}
	if (file !== undefined && file.skipped.length > 0) {
		lossy.push({
			item: "skipped",
			message: lossyMessage("skipped"),
			records: file.skippedRecords,
			values: file.skipped,
		});
	}
	if (file !== undefined && file.preamble.length > 0) {
		lossy.push({
			item: "preamble",
			message: lossyMessage("preamble"),
			records: file.preamble.length,
			values: file.preamble.map(
				(p) => `${p.file} (${p.lines} ${p.lines === 1 ? "line" : "lines"})`,
			),
		});
	}
	if (stats.comments > 0 && config.comments === "skip") {
		lossy.push({ item: "comment", message: lossyMessage("comment"), records: stats.comments });
	}
	const unread = unreadLossy(summary);
	if (unread !== null) lossy.push(unread);
	return {
		header,
		entries,
		source: {
			summary,
			counts,
			problems: file?.problems ?? [],
			config: {},
			configRows: (workflowPath) =>
				workflowPath === null
					? []
					: [{ kind: "config", from: "statuses", to: workflowPath, kept: "changed" }],
			configLossy: lossy,
		},
		mapping,
	};
}

/** The bundle, checked, as every mode reads it: the file, its parsed lines and its summary. */
async function readSource(
	reader: BundleReader,
	input: Pick<ImportBundleInput, "bundle">,
	cwd: string,
): Promise<Outcome<{ parsed: ParsedBundle; summary: BundleImportSource }>> {
	const checkedBundle = await readCheckedBundle(reader, input.bundle, cwd);
	if (!checkedBundle.ok) return checkedBundle;
	const { parsed, check } = checkedBundle.value;
	const header = parsed.header as NonNullable<ParsedBundle["header"]>;
	return success({
		parsed,
		summary: {
			...check.bundle,
			name: header.source.name,
			title: header.source.title ?? null,
			converter: header.source.converter ?? null,
			exported_at: header.source.exported_at ?? null,
		},
	});
}

/** A file reader's source: a CSV or JSON file's bytes, or the Markdown files (ADR 0034). */
type FileSource =
	| { readonly bytes: Uint8Array; readonly markdown?: undefined }
	| {
			readonly bytes?: undefined;
			readonly markdown: { readonly files: readonly MarkdownFile[]; readonly folder: boolean };
	  };

/** A CSV or JSON file as every mode reads it: its bytes and its summary, named by the reader (SHIP-293.4). */
async function readFileSource(
	reader: BundleReader,
	kind: FileReader,
	given: unknown,
	cwd: string,
): Promise<Outcome<FileSource & { summary: BundleImportSource }>> {
	if (kind === "markdown") return readMarkdownSource(reader, given, cwd);
	if (typeof given !== "string" || given.trim() === "") {
		return failure(
			"invalid_input",
			`Give the ${kind.toUpperCase()} file, such as export.${kind}.`,
			{
				details: { field: "file" },
			},
		);
	}
	const read = await reader.readFile(cwd, given);
	if (read.kind === "too_large") {
		return limitExceeded("import_bytes", read.max, read.size, given, read.path);
	}
	if (read.kind !== "read") {
		const why =
			read.kind === "missing"
				? "there is no file there"
				: read.kind === "unreadable"
					? read.message
					: "it is not a file";
		return failure("import.source_invalid", `${given} can't be read: ${why}.`, {
			details: { path: given, reason: read.kind },
		});
	}
	return success({
		bytes: read.bytes,
		summary: {
			path: read.path,
			revision: read.revision,
			lines: fileLines(read.bytes),
			files: 0,
			name: kind,
			title: lastName(read.path),
			converter: null,
			exported_at: null,
		},
	});
}

/**
 * A source's file or folder name, the last name of its machine path: after the last `\` or `/` of a Windows path (a
 * drive letter or a UNC prefix, ADR 0036), after the last `/` of any other.
 */
export function lastName(path: string): string {
	const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path);
	const at = windows
		? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
		: path.lastIndexOf("/");
	return path.slice(at + 1);
}

/**
 * The `markdown` reader's source (ADR 0034): a folder's `*.md` files or one file, only read. Too many files, or more
 * than `limits.import_bytes` together, is refused before any file is read.
 */
async function readMarkdownSource(
	reader: BundleReader,
	given: unknown,
	cwd: string,
): Promise<Outcome<FileSource & { summary: BundleImportSource }>> {
	if (typeof given !== "string" || given.trim() === "") {
		return failure(
			"invalid_input",
			"Give the folder of Markdown files, or the one Markdown file, such as notes or TODO.md.",
			{ details: { field: "file" } },
		);
	}
	const read = await reader.readMarkdown(cwd, given);
	if (read.kind === "too_large") {
		return limitExceeded("import_bytes", read.max, read.size, given, read.path);
	}
	if (read.kind === "too_many_files") {
		return failure(
			"import.source_invalid",
			`${given} holds more than ${read.max.toLocaleString("en-US")} Markdown files, more than one import reads; nothing was read.`,
			{
				hint: "Import its folders one at a time, each with its own --name.",
				details: { path: given, reason: "too_many_files", max: read.max },
			},
		);
	}
	if (read.kind !== "read") {
		const why = read.kind === "missing" ? "there is nothing there" : `${read.message}`;
		return failure("import.source_invalid", `${given} can't be read: ${why}.`, {
			details: { path: given, reason: read.kind },
		});
	}
	if (read.files.length === 0) {
		return failure(
			"import.source_invalid",
			`${given} holds no Markdown files (*.md or *.markdown).${read.skipped.length === 0 ? "" : ` It holds ${read.skipped.length === 1 ? "an entry" : `${read.skipped.length} entries`} the reader doesn't read: ${read.skipped.map((e) => `${e.path} (${e.reason})`).join(", ")}.`}`,
			{
				details: { path: given, reason: "no_files" },
			},
		);
	}
	return success({
		markdown: { files: read.files, folder: read.folder },
		summary: {
			path: read.path,
			revision: read.revision,
			lines: read.files.reduce((sum, file) => sum + fileLines(file.bytes), 0),
			files: read.files.length,
			name: "markdown",
			title: lastName(read.path),
			converter: null,
			exported_at: null,
			// Never silent: each entry left unread is in every mode's source, and a lossy item of the plan and the check.
			skipped: read.skipped.map((entry) => ({ path: entry.path, reason: entry.reason })),
		},
	});
}

/** How a file reader reads its source: CSV's delimiter, JSON's records path, Markdown's split. */
interface TableReading {
	readonly delimiter: string;
	readonly records: string | null;
	readonly split: MarkdownSplit | null;
	readonly headingLevel: number;
	/** The config's `columns`, `paths` or `keys`; none at `--init`. */
	readonly columns?: ReadonlyMap<string, FileTarget | "?">;
}

/** The file read as a table with the config's delimiter or records path; `import.source_invalid` when it can't be. */
function tableOf(
	kind: FileReader,
	source: FileSource,
	summary: BundleImportSource,
	options: TableReading,
	documentBytes: number,
): Outcome<FileTable> {
	if (source.markdown !== undefined) {
		return success(
			markdownTable(source.markdown.files, {
				split: options.split ?? defaultSplit(source.markdown.folder),
				headingLevel: options.headingLevel,
				documentBytes,
				keys: new Set([...(options.columns?.keys() ?? [])].map((key) => key.toLowerCase())),
			}),
		);
	}
	if (kind === "markdown") return failure("internal", "The Markdown source was not read.");
	const read = readTable(kind, source.bytes, options);
	if (read.ok) return success(read.table);
	const first = read.diagnostics[0];
	return failure(
		"import.source_invalid",
		`${summary.title ?? summary.path} can't be read as ${kind.toUpperCase()}${first?.line === undefined || kind === "json" ? "" : ` (line ${first.line})`}: ${first?.message ?? "it is not valid"}`,
		{
			hint:
				kind === "csv"
					? "Save it as CSV in UTF-8 with a header row; if its cells are separated by ; or a tab, say so with delimiter in the config file."
					: "Give a JSON array of objects, or an object holding one named by records in the config file.",
			details: { path: summary.path, diagnostics: read.diagnostics },
		},
	);
}

/**
 * The file's records through the config's `columns` or `paths`: the checked bundle, its stats for the config's gaps
 * (from every row, valid or not, so each value a row holds must be mapped), and the columns the config doesn't list.
 */
function fileRecords(
	kind: FileReader,
	table: FileTable,
	summary: BundleImportSource,
	config: ImportConfig,
	path: string,
	keyLines: ReadonlyMap<string, number>,
): Outcome<{
	file: FileBundle;
	stats: BundleStats;
	extra: { key: string; counts: Map<string, number>; unmapped: ImportConfigGap[] };
}> {
	const key = columnsKeyOf(kind);
	const coverage = coverageOf(table, config.columns);
	if (coverage.invalid.length > 0) {
		const line = keyLines.get(key);
		return configInvalid(
			path,
			coverage.invalid.map((i) => ({
				code: "import.config_invalid",
				severity: "error",
				message: `${path}: ${i.message}`,
				key,
				...(line === undefined ? {} : { line }),
			})),
		);
	}
	const file = fileBundle(table, config, summary);
	return success({
		file,
		stats: statsOf(builtParsed(file)),
		extra: {
			key,
			counts: new Map(columnFacts(table).map((c) => [c.name, c.records])),
			unmapped: coverage.unmapped.map((u) => ({ key, value: u.value, records: u.records })),
		},
	});
}

/** Every issue a file's rows make, valid or not, with one person per assignee: what the config must map. */
function builtParsed(file: FileBundle): ParsedBundle {
	const issues = file.built.filter((r) => typeof r.status === "string");
	const people = [
		...new Set(issues.flatMap((r) => (typeof r.assignee === "string" ? [r.assignee] : []))),
	];
	return {
		...file.parsed,
		records: [
			...people.map((id) => ({
				line: 0,
				record: { kind: "person", id, name: id } as BundlePerson,
			})),
			...issues.map((r) => ({ line: 0, record: r as unknown as BundleIssue })),
		],
	};
}

/** The config file's name: `--name`, else the header's `source.name`; refused when it is not the namespace form. */
function configName(
	input: Pick<ImportBundleInput, "name">,
	summary: BundleImportSource,
): Outcome<string> {
	const name = input.name ?? summary.name;
	if (typeof name !== "string" || !isImportName(name)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(name)} can't name an import config file: use lowercase letters, digits, hyphens and dots, starting with a letter.`,
			{ details: { field: "name" } },
		);
	}
	return success(`${name}.md`);
}

function projectOf(project: ProjectDetail) {
	return { uid: project.uid, key: project.key, name: project.name, path: project.path };
}

function needsKey(project: ProjectDetail): Outcome<never> | null {
	const readable = checkProjectReadable(project);
	if (!readable.ok) return readable;
	if (project.key === null) {
		return failure(
			"invalid_input",
			`${project.path} has no project key, so it can't take issues.`,
			{
				details: { project: project.path },
			},
		);
	}
	return null;
}

/**
 * `--init`: writes `.shipfr/imports/<name>.md` pre-filled from the bundle and the project (ADR 0019 section 4), under
 * the project lock and through the journal, never over an existing file. When the file is there it writes nothing and
 * answers with what the bundle holds that the config doesn't place and what the config maps that the bundle no longer
 * holds.
 */
export async function initBundleImport(
	ports: Ports,
	project: ProjectDetail,
	input: Omit<ImportBundleInput, "scope">,
	cwd: string,
	reader: ImportReader = "bundle",
): Promise<Outcome<BundleImportInit>> {
	const refused = needsKey(project);
	if (refused !== null) return refused;
	const source =
		reader === "bundle"
			? await readSource(ports.bundle, input, cwd)
			: await readFileSource(ports.bundle, reader, input.bundle, cwd);
	if (!source.ok) return source;
	const { summary } = source.value;
	const name = configName(input, summary);
	if (!name.ok) return name;
	const path = `${IMPORTS_FOLDER}/${name.value}`;
	// A file's namespace follows the config's name (the reader's by default), so a second sheet imported with --name
	// gets UIDs of its own rather than the first one's.
	const namespace = namespaceOf(reader === "bundle" ? summary.name : name.value.slice(0, -3));
	return withWriteLock(ports, project, async (gate) => {
		// One journaled write: a write that stopped mid-way (an earlier --init) is settled before the file is read.
		const made = await journaledWrite<BundleImportInit>(
			ports,
			project,
			"import.init",
			null,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const target = await readTarget(ports.content, current, namespace);
				if (!target.ok) return target;
				let columns: ImportFileColumn[] | undefined;
				const answer = (
					revision: string,
					created: boolean,
					gaps: Pick<ConfigGaps, "undecided" | "unmapped" | "stale">,
				): BundleImportInit => ({
					mode: "init",
					project: projectOf(current),
					source: summary,
					config: { path, revision },
					created,
					undecided: gaps.undecided,
					unmapped: gaps.unmapped,
					stale: gaps.stale,
					...(columns === undefined ? {} : { columns }),
				});
				const existing = await ports.content.readImportConfig(current.path, name.value);
				if (existing.kind === "unreadable") {
					return failure("import.config_invalid", `${path} can't be read: ${existing.message}.`, {
						details: { path },
					});
				}
				if (existing.kind === "read") {
					// Never overwritten: say what the source holds that it doesn't place, and what it maps that is gone.
					const read = readImportConfig(existing.source, path, reader);
					if (!read.ok) return configInvalid(path, read.diagnostics);
					const keyLines = existing.source.ok
						? existing.source.keyLines
						: new Map<string, number>();
					let parsed: ParsedBundle;
					let stats: BundleStats;
					let fileGaps: Parameters<typeof gapsOf>[6];
					let stale: ImportConfigGap[] = [];
					if ("parsed" in source.value) {
						parsed = source.value.parsed;
						stats = statsOf(parsed);
					} else {
						const kind = reader as FileReader;
						const table = tableOf(
							kind,
							source.value,
							summary,
							read.config,
							documentBytes(ports.content),
						);
						if (!table.ok) return table;
						// The columns the file gained or lost are answered, not refused.
						const coverage = coverageOf(table.value, read.config.columns);
						const file = fileBundle(table.value, read.config, summary);
						parsed = builtParsed(file);
						stats = statsOf(parsed);
						const key = columnsKeyOf(kind);
						fileGaps = {
							key,
							counts: new Map(columnFacts(table.value).map((c) => [c.name, c.records])),
							unmapped: coverage.unmapped.map((u) => ({ key, value: u.value, records: u.records })),
						};
						stale = coverage.stale.map((value) => ({ key, value, records: 0 }));
						columns = fileColumns(kind, table.value, read.config.columns);
					}
					const gaps = gapsOf(
						read.config,
						stats,
						target.value,
						path,
						keyLines,
						inUseOf(
							parsed.records.map((r) => r.record),
							target.value,
							read.config.namespace,
						),
						fileGaps,
					);
					return success(
						answer(existing.source.revision, false, {
							...gaps,
							stale: [...stale, ...gaps.stale],
						}),
					);
				}
				// Only a file this makes: one already there keeps its name (ADR 0036).
				const windows = windowsNameProblem(name.value);
				if (windows !== null) {
					return windowsRefusal(
						`${path} can't be created`,
						windows,
						path,
						"Give the import another name with `--name <name>`.",
					);
				}
				let parsed: ParsedBundle;
				let file: InitContent["file"];
				if ("parsed" in source.value) parsed = source.value.parsed;
				else {
					// The delimiter or records path found in the file, and each column matched by name, else "?".
					const kind = reader as FileReader;
					const markdown = source.value.markdown;
					let options: TableReading =
						markdown === undefined
							? {
									...optionsOf(kind as "csv" | "json", source.value.bytes ?? new Uint8Array()),
									split: null,
									headingLevel: 2,
								}
							: {
									delimiter: ",",
									records: null,
									split: defaultSplit(markdown.folder),
									headingLevel: 2,
								};
					let table = tableOf(kind, source.value, summary, options, documentBytes(ports.content));
					if (!table.ok) return table;
					// One file with no heading to split at but task items is a TODO list: --init writes split: task.
					if (markdown !== undefined && !markdown.folder && table.value.records.length === 0) {
						const tasks = tableOf(
							kind,
							source.value,
							summary,
							{ ...options, split: "task" },
							documentBytes(ports.content),
						);
						if (tasks.ok && tasks.value.records.length > 0) {
							options = { ...options, split: "task" };
							table = tasks;
						}
					}
					const suggested = suggestColumns(kind, table.value.columns);
					parsed = builtParsed(
						fileBundle(table.value, { columns: suggested, listSeparator: "," }, summary),
					);
					columns = fileColumns(kind, table.value, suggested);
					file = {
						reader: kind,
						delimiter: options.delimiter,
						records: options.records,
						...(options.split === null
							? {}
							: { split: options.split, headingLevel: options.headingLevel }),
						columns: columns.map((c) => ({
							from: c.name,
							to: c.target,
							records: c.records,
							...(c.target === UNDECIDED ? {} : { note: "by name" }),
						})),
					};
				}
				const stats = statsOf(parsed);
				let made = initContent(parsed, stats, target.value, namespace);
				// Markdown's status words (ADR 0034): with no key mapped to status, every status is a word; with one, `open` is
				// the word of a record without the key (ADR 0034, as built), unless the source gives a status of that name.
				if (file?.reader === "markdown") {
					const keyed = file.columns.some((c) => c.to === "status");
					made = {
						...made,
						statuses: keyed
							? made.statuses.map((e) =>
									e.from === "open" && e.to === UNDECIDED
										? (wordStatuses([e], target.value)[0] ?? e)
										: e,
								)
							: wordStatuses(made.statuses, target.value),
					};
				}
				const content: InitContent = file === undefined ? made : { ...made, file };
				const bytes = new TextEncoder().encode(initConfigText(content));
				const created = await ports.content.createImportConfig(
					current.path,
					name.value,
					{ bytes },
					session.attempt({ issueUid: null, issueId: null, expectedRevision: null }),
				);
				if (created.kind !== "created") {
					await session.discard();
					return failure(
						"conflict.document_exists",
						`${path} appeared while ShipFR was writing it; nothing was written.`,
						{
							hint: "Run --init again: it compares the file that is there with the bundle.",
							details: { path },
						},
					);
				}
				session.wrote();
				await session.finish();
				return success(
					answer(created.revision, true, {
						undecided: [
							...(content.file?.columns ?? [])
								.filter((e) => e.to === UNDECIDED)
								.map((e) => gap(columnsKeyOf(content.file?.reader ?? "csv"), e)),
							...content.statuses.filter((e) => e.to === UNDECIDED).map((e) => gap("statuses", e)),
							...content.priorities
								.filter((e) => e.to === UNDECIDED)
								.map((e) => gap("priorities", e)),
							...content.types.filter((e) => e.to === UNDECIDED).map((e) => gap("types", e)),
						],
						unmapped: [],
						stale: [],
					}),
				);
			},
		);
		return decorate(made, gate.value, undefined);
	});
}

/**
 * The status words a Markdown record takes without a key (ADR 0034), as `--init` writes them: `open` to the
 * workflow's first state, where a new issue starts (ADR 0034, as built); `unchecked` to its first backlog state, else its
 * first state; `checked` to its first done state; `"?"` when the workflow has none.
 */
function wordStatuses(entries: readonly InitEntry[], target: ImportTarget): InitEntry[] {
	const states = target.workflow.states ?? [];
	const first = (category: WorkflowCategory): string | undefined =>
		states.find((s) => s.category === category)?.slug;
	return entries.map((entry) => {
		const backlog = entry.from === "unchecked" ? first("backlog") : undefined;
		const to = entry.from === "checked" ? first("done") : (backlog ?? states[0]?.slug);
		const note =
			entry.from === "checked"
				? "the first done state"
				: backlog === undefined
					? "the first state"
					: "the first backlog state";
		return to === undefined
			? { from: entry.from, to: UNDECIDED, records: entry.records }
			: { from: entry.from, to, records: entry.records, note };
	});
}

/** Every column or path of the file, with what the config (or `--init`'s guess) maps it to, and samples. */
function fileColumns(
	kind: FileReader,
	table: FileTable,
	mapped: ReadonlyMap<string, FileTarget | "?">,
): ImportFileColumn[] {
	return columnFacts(table).map((c) => {
		const entry = entryFor(kind, mapped, c.name);
		return {
			name: c.name,
			target: entry === undefined ? UNDECIDED : (mapped.get(entry) ?? UNDECIDED),
			records: c.records,
			samples: c.samples,
		};
	});
}

function gap(key: string, entry: InitEntry): ImportConfigGap {
	return { key, value: entry.from, records: entry.records };
}

function configInvalid(path: string, diagnostics: readonly Diagnostic[]): Outcome<never> {
	return failure(
		"import.config_invalid",
		`${path} can't be used: ${diagnostics.length === 1 ? "1 key is" : `${diagnostics.length} keys are`} wrong; nothing was planned.`,
		{
			hint: "Fix each key listed, then run the dry run again.",
			details: { path, diagnostics },
		},
	);
}

/** A bundle planned against the project through its config file. */
interface PlannedBundle {
	readonly plan: ImportPlan<BundleImportSource>;
	readonly report: BundleImportReport;
	readonly read: ReadBundle<BundleImportSource>;
	readonly config: ImportConfig;
	readonly file: ImportConfigFile;
	readonly name: string;
	readonly target: ImportTarget;
	/** The start time the plan was made with: the origin's, else the clock's now. */
	readonly startedAt: string;
}

/**
 * Plans the bundle into the project: reads and checks the bundle, reads the config file (`import.config_missing`
 * without one, `import.config_invalid` for a wrong key, `import.config_incomplete` while a value is `"?"` or a status,
 * priority or type the bundle holds is placed nowhere), then maps and plans with the shared planner. Writes nothing.
 */
async function planBundle(
	readers: BundleReaders,
	project: ProjectDetail,
	input: Omit<ImportBundleInput, "scope">,
	cwd: string,
	reader: ImportReader = "bundle",
): Promise<Outcome<PlannedBundle>> {
	const refused = needsKey(project);
	if (refused !== null) return refused;
	const words = wordsOf(reader);
	const source =
		reader === "bundle"
			? await readSource(readers.bundle, input, cwd)
			: await readFileSource(readers.bundle, reader, input.bundle, cwd);
	if (!source.ok) return source;
	const { summary } = source.value;
	const name = configName(input, summary);
	if (!name.ok) return name;
	const path = `${IMPORTS_FOLDER}/${name.value}`;
	const file = await readers.content.readImportConfig(project.path, name.value);
	if (file.kind === "missing") {
		return failure(
			"import.config_missing",
			`${project.key ?? project.path} has no ${path} to say how this ${words.noun} maps into it.`,
			{
				hint: `Run \`${words.command} --init${input.name === undefined ? "" : ` --name ${input.name}`}\`: it writes the file pre-filled for you to check.`,
				details: { path },
			},
		);
	}
	if (file.kind === "unreadable") {
		return failure("import.config_invalid", `${path} can't be read: ${file.message}.`, {
			details: { path },
		});
	}
	const read = readImportConfig(file.source, path, reader);
	if (!read.ok) return configInvalid(path, read.diagnostics);
	const config = read.config;
	const keyLines = file.source.ok ? file.source.keyLines : new Map<string, number>();
	// A CSV or JSON file becomes bundle records through `columns` or `paths` (SHIP-293.4).
	let parsed: ParsedBundle;
	let stats: BundleStats;
	let fromFile: FileBundle | undefined;
	let extra: Parameters<typeof gapsOf>[6];
	let lines = summary.lines;
	if ("parsed" in source.value) {
		parsed = source.value.parsed;
		stats = statsOf(parsed);
	} else {
		const kind = reader as FileReader;
		const table = tableOf(kind, source.value, summary, config, documentBytes(readers.content));
		if (!table.ok) return table;
		const records = fileRecords(kind, table.value, summary, config, path, keyLines);
		if (!records.ok) return records;
		fromFile = records.value.file;
		parsed = fromFile.parsed;
		stats = records.value.stats;
		extra = records.value.extra;
		lines = table.value.lines;
	}
	const target = await readTarget(readers.content, project, config.namespace);
	if (!target.ok) return target;
	// The origin lives in the config file, not the descriptor (ADR 0019 section 4).
	// In a fork, the UID the import's own records are named under (ADR 0034).
	const bundleTarget: ImportTarget = importTarget(
		{ ...target.value, hasOrigin: config.origin !== null },
		parsed.records.map(({ record }) => `${config.namespace}:${record.kind}:${record.id}`),
	);
	const gaps = gapsOf(
		config,
		stats,
		bundleTarget,
		path,
		keyLines,
		inUseOf(
			parsed.records.map((r) => r.record),
			bundleTarget,
			config.namespace,
		),
		extra,
	);
	if (gaps.invalid.length > 0) return configInvalid(path, gaps.invalid);
	const configFile: ImportConfigFile = { path, revision: file.source.revision };
	if (gaps.undecided.length > 0 || gaps.unmapped.length > 0) {
		const all = [...gaps.undecided, ...gaps.unmapped];
		return failure(
			"import.config_incomplete",
			`${path} leaves ${all.length === 1 ? "1 value" : `${all.length} values`} undecided: ${all
				.slice(0, 5)
				.map((g) => `${g.key} ${g.value === null ? "" : JSON.stringify(g.value)}`.trim())
				.join(", ")}${all.length > 5 ? ", ..." : ""}; nothing is guessed, so nothing was planned.`,
			{
				hint: `Give each a value in ${path} (a "?" is a value to decide), then run the dry run again.`,
				details: { config: configFile, undecided: gaps.undecided, unmapped: gaps.unmapped },
			},
		);
	}
	const startedAt = config.origin?.started_at ?? wholeSeconds(readers.clock.now());
	const bundle = readBundle(
		parsed,
		{ ...summary, lines },
		config,
		stats,
		bundleTarget,
		startedAt,
		fromFile,
	);
	const asked = await askDocuments(readers.content, bundle, bundleTarget);
	const plan = planBundleImport(bundle, asked);
	const report: BundleImportReport = {
		...plan.report,
		config: { ...configFile, undecided: [], unmapped: [] },
		resumes: config.origin !== null && config.origin.completed_at === null,
	};
	return success({
		plan,
		report,
		read: bundle,
		config,
		file: configFile,
		name: name.value,
		target: asked,
		startedAt,
	});
}

/**
 * The dry run: the plan's report, or the import's refusal in the apply's order: why the plan can't be imported, with
 * the report in `details.report`, then `conflict.already_imported` when the config file records a finished import.
 */
export async function bundleDryRun(
	readers: BundleReaders,
	project: ProjectDetail,
	input: Omit<ImportBundleInput, "scope">,
	cwd: string,
	reader: ImportReader = "bundle",
): Promise<Outcome<BundleImportReport>> {
	const planned = await planBundle(readers, project, input, cwd, reader);
	if (!planned.ok) return planned;
	const { report, plan, config } = planned.value;
	const words = wordsOf(reader);
	return (
		refusedPlan<BundleImportReport>(report) ??
		alreadyImported(project, `this ${words.noun}`, `${words.command} --verify`, config.origin) ??
		(await plannedSecrets(readers, project, plan, config.origin)) ??
		success(report, plan.warnings)
	);
}

/**
 * `--apply`: under the project lock, after the write gate, through one journal: plans again, refuses what the dry run
 * refuses and a bundle or config file whose revision is not the one given, then the shared apply step writes the plan,
 * the origin kept in the config file (and the workflow it generates set in the descriptor).
 */
export async function applyBundleImport(
	ports: Ports,
	project: ProjectDetail,
	input: Omit<ImportBundleInput, "scope">,
	cwd: string,
	reader: ImportReader = "bundle",
): Promise<Outcome<BundleImportApplied>> {
	const words = wordsOf(reader);
	for (const [field, value] of [
		["source_revision", input.source_revision],
		["config_revision", input.config_revision],
	] as const) {
		if (typeof value !== "string" || !SOURCE_REVISION.test(value)) {
			return failure(
				"invalid_input",
				`Give the ${words.noun}'s and the config file's revisions the dry run printed, so the import writes exactly what it said.`,
				{
					hint: `Run \`${words.command} --dry-run\` first; its last line is the command with both revisions.`,
					details: { field },
				},
			);
		}
	}
	const givenSource = input.source_revision as string;
	const givenConfig = input.config_revision as string;
	return withWriteLock(ports, project, async (gate) => {
		return decorate(
			await journaledWrite(ports, project, "import.bundle", null, async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const planned = await planBundle(
					{ content: ports.content, bundle: ports.bundle, clock: ports.clock },
					current,
					input,
					cwd,
					reader,
				);
				if (!planned.ok) return planned;
				const { plan, report, file, name, startedAt } = planned.value;
				const refused = refusedPlan<BundleImportApplied>(report);
				if (refused !== null) return refused;
				const revision = report.source.revision;
				const applied = await applyPlan(ports, current, session, {
					what: `this ${words.noun}`,
					plan,
					place: configPlace(ports, current, plan, name, file, reader),
					check: () => {
						if (givenSource !== revision) {
							return failure(
								"conflict.source_changed",
								`The ${words.noun} changed since the dry run (it was ${short(givenSource)}, it is ${short(revision)}); nothing was written.`,
								{
									hint: "Run the dry run again, check its report, then import with the revisions it prints.",
									details: { expected_revision: givenSource, current_revision: revision },
								},
							);
						}
						if (givenConfig !== file.revision) {
							return failure(
								"conflict.config_changed",
								`${file.path} changed since the dry run (it was ${short(givenConfig)}, it is ${short(file.revision)}); nothing was written.`,
								{
									hint: "Run the dry run again, check its report, then import with the revisions it prints.",
									details: {
										path: file.path,
										expected_revision: givenConfig,
										current_revision: file.revision,
									},
								},
							);
						}
						return null;
					},
					verifyCommand: `${words.command} --verify`,
					namespaceDetail: "origin",
					startedAt,
					...(input.plan_revision === undefined ? {} : { planRevision: input.plan_revision }),
				});
				if (!applied.ok) return applied;
				const after = await ports.content.readImportConfig(current.path, name);
				return success({
					mode: "apply",
					project: projectOf(current),
					source: report.source,
					config: {
						path: file.path,
						revision: after.kind === "read" ? after.source.revision : file.revision,
					},
					origin: applied.value.origin,
					resumed: applied.value.resumed,
					counts: report.counts,
					workflow: report.workflow,
					files: report.files,
					written: applied.value.written,
				});
			}),
			gate.value,
			undefined,
		);
	});
}

/**
 * The bundle import's origin place: `origin:` in its config file, written source-preserving with the revision it was
 * read at, and the workflow `workflow: generate` sets in the descriptor.
 */
function configPlace(
	ports: Ports,
	current: ProjectDetail,
	plan: ImportPlan<BundleImportSource>,
	name: string,
	file: ImportConfigFile,
	reader: ImportReader,
): OriginPlace {
	const { content } = ports;
	const replace = async (
		session: WriteSession,
		bytes: Uint8Array,
		expectedRevision: string,
	): Promise<string> => {
		const put = await content.replaceImportConfig(
			current.path,
			name,
			{ bytes, expectedRevision },
			session.attempt({
				issueUid: null,
				issueId: null,
				expectedRevision,
				operation: "import.config",
			}),
		);
		if (put.kind !== "written") {
			await session.discard();
			throw new ImportStop(
				failure("conflict.config_changed", `${file.path} changed while ShipFR was importing.`, {
					details: { path: file.path, reason: put.kind },
				}),
			);
		}
		session.wrote();
		await session.finish();
		return put.revision;
	};
	const bytesNow = async (): Promise<Uint8Array> => {
		const bytes = await content.readImportConfigBytes(current.path, name);
		if (bytes === null) {
			throw new ImportStop(
				failure("conflict.config_changed", `${file.path} was removed while ShipFR was importing.`, {
					details: { path: file.path },
				}),
			);
		}
		return bytes;
	};
	const count = (kind: string): number =>
		plan.report.counts.find((c) => c.kind === kind)?.total ?? 0;
	return {
		read: async () => {
			const read = await content.readImportConfig(current.path, name);
			if (read.kind !== "read") return { namespace: false, origin: null };
			const config = readImportConfig(read.source, file.path, reader);
			return { namespace: false, origin: config.ok ? config.config.origin : null };
		},
		start: async (startedAt, session) => {
			let descriptor: { before: Uint8Array; revision: string } | null = null;
			if (plan.descriptor.workflow !== null) {
				const before = await content.readDescriptorBytes(current.path);
				if (before === null) {
					throw new ImportStop(
						failure("not_found.project", "The descriptor was removed during the import."),
					);
				}
				const set = editSource(before, {
					fields: [{ key: "workflow", value: plan.descriptor.workflow }],
					expectedRevision: revisionOf(before),
				});
				if (!set.ok) throw new ImportStop(refusedDescriptor(current, set.error));
				descriptor = {
					before,
					revision: await replaceDescriptor(ports, current, session, set.bytes, revisionOf(before)),
				};
			}
			const before = await bytesNow();
			const added = addTopLevelMapping(before, {
				key: "origin",
				value: {
					source_revision: plan.report.source.revision,
					started_at: startedAt,
					issues: count("issue"),
					milestones: count("milestone"),
					documents: count("document"),
				},
				quote: true,
				expectedRevision: file.revision,
			});
			if (!added.ok) throw new ImportStop(refusedConfig(file.path, added.error));
			const revision = await replace(session, added.bytes, file.revision);
			return async (undoSession) => {
				const left: string[] = [];
				try {
					const put = await content.replaceImportConfig(
						current.path,
						name,
						{ bytes: before, expectedRevision: revision },
						undoSession.attempt({
							issueUid: null,
							issueId: null,
							expectedRevision: revision,
							operation: "import.config",
						}),
					);
					undoSession.wrote();
					await undoSession.finish();
					if (put.kind !== "written") left.push(file.path);
				} catch {
					await undoSession.discard().catch(() => undefined);
					left.push(file.path);
				}
				if (descriptor !== null) {
					left.push(
						...(await restoreDescriptor(
							ports,
							current,
							undoSession,
							descriptor.before,
							descriptor.revision,
						)),
					);
				}
				return left;
			};
		},
		complete: async (completedAt, session) => {
			const now = await bytesNow();
			const done = insertNestedKey(now, {
				path: ["origin"],
				after: "started_at",
				key: "completed_at",
				value: completedAt,
				quote: true,
				expectedRevision: revisionOf(now),
			});
			if (!done.ok) throw new ImportStop(refusedConfig(file.path, done.error));
			await replace(session, done.bytes, revisionOf(now));
			const descriptor = await content.readDescriptorBytes(current.path);
			return descriptor === null ? "" : revisionOf(descriptor);
		},
	};
}

function refusedConfig(path: string, error: { code: string }): Outcome<never> {
	return failure(
		"edit.refused",
		`ShipFR can't record the import in ${path} (${error.code}); nothing is left of the import.`,
		{
			hint: `Make ${path} a block mapping without an origin key, or run --init again with another --name.`,
			details: { reason: error.code, path },
		},
	);
}

/**
 * `--verify`: level 1 only (ADR 0019: a bundle is its own source), the origin read from the config file. Writes
 * nothing; any difference is `import.differences` with the check in `details.report`.
 */
export async function verifyBundleImport(
	readers: BundleReaders,
	project: ProjectDetail,
	input: Omit<ImportBundleInput, "scope">,
	cwd: string,
	reader: ImportReader = "bundle",
): Promise<Outcome<BundleImportCheck>> {
	const planned = await planBundle(readers, project, input, cwd, reader);
	if (!planned.ok) return planned;
	const { plan, read, config, file, report, target } = planned.value;
	const compared = await compareImport(readers.content, project, {
		bundle: read,
		target,
		own: new Set(plan.writes.map((w) => w.path)),
		namespace: config.namespace,
		origin: config.origin,
		originFile: file.path,
		what: `this ${wordsOf(reader).noun}`,
		kinds: RECORD_KINDS,
		issueKind: "issue",
		keptConfig: {},
		configName: file.path,
		configSource: file.path,
		problemMessage: (line) =>
			`${line ?? "A line"} can't be read as a record, so nothing of it was imported.`,
		level2: [],
	});
	const unread = unreadLossy(report.source);
	return checked<BundleImportCheck>({
		mode: "verify",
		project: projectOf(project),
		source: report.source,
		config: file,
		origin: config.origin,
		levels: ["bundle"],
		counts: compared.counts,
		differences: compared.differences,
		equal: compared.differences.length === 0,
		...(unread === null ? {} : { lossy: [unread] }),
	});
}

/** The lossy `unread` of a Markdown source with entries left unread (a symbolic link), each with why; else null. */
function unreadLossy(source: BundleImportSource): ImportLossy | null {
	const skipped = source.skipped ?? [];
	if (skipped.length === 0) return null;
	return {
		item: "unread",
		message: lossyMessage("unread"),
		records: skipped.length,
		values: skipped.map((entry) => `${entry.path} (${entry.reason})`),
	};
}
