import {
	DIAGNOSTICS_FORMAT,
	DIAGNOSTICS_LOG_LINES,
	DIAGNOSTICS_VERSION,
	type Diagnostic,
	type DiagnosticsBundle,
	type DiagnosticsCount,
	type DiagnosticsProject,
	type DiagnosticsRedactions,
	type DiagnosticsService,
	type ErrorCode,
	LOG_CODES,
	type LogCode,
	type Outcome,
	type ProjectDetail,
	SECRET_PATTERNS,
	type SecretPattern,
	type ServiceStatus,
} from "@shipfr/contracts";
import { resolveMounts } from "./docs.ts";
import { indexStatus } from "./index-admin.ts";
import { countKeys, currentFiles } from "./index-files.ts";
import { ISSUES_FOLDER } from "./issue-view.ts";
import { listIssues } from "./issues.ts";
import { logLine, safeLogText } from "./log-line.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, Clock, ContentReader, DiagnosticsPorts, SearchIndex } from "./ports.ts";
import { PortFailure } from "./ports.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";
import { findSecrets } from "./secrets.ts";

// `collectDiagnostics` (ADR 0033, SHIP-346.6): one bundle of this machine's facts, for a person to read before sharing.
// It is built only from what may be shown: versions, settings, file modes, counts, codes and the service log's lines
// through the funnel again. Titles, bodies, labels, comments, document text and names are never read into it, every
// absolute path is shortened, and a last pass runs the detector over the whole text before it is answered.

export interface DiagnosticsDeps {
	readonly diagnostics: DiagnosticsPorts;
	readonly content: ContentReader;
	readonly index: SearchIndex;
	readonly clock: Clock;
	/** ShipFR's live credentials: masked wherever they appear. */
	readonly credentials: readonly string[];
	/** The registered projects; null when the registry can't be read. */
	readonly projects: readonly ProjectDetail[] | null;
}

/** The bundle, or `internal` when its last pass still finds a secret (it is then never answered). */
export async function collectDiagnostics(
	deps: DiagnosticsDeps,
): Promise<Outcome<DiagnosticsBundle>> {
	const { diagnostics: ports, credentials } = deps;
	const createdAt = deps.clock.now().toISOString();
	const [folder, settings, status, log] = await Promise.all([
		ports.inspectDataFolder(),
		ports.readSettings(),
		ports.serviceStatus(),
		ports.readLog(DIAGNOSTICS_LOG_LINES),
	]);
	const projects = deps.projects ?? [];
	const suspected = new Map<SecretPattern, number>();
	const described = await describeProjects(deps, projects, suspected);
	const keys = projects.flatMap((project) => (project.key === null ? [] : [project.key]));
	const shorten = pathShortener(
		ports.homes,
		projects.map((project) => ({ path: project.path, label: `<${project.key ?? project.uid}>` })),
		keys,
	);
	const unredacted: Omit<DiagnosticsBundle, "redactions"> = {
		format: DIAGNOSTICS_FORMAT,
		version: DIAGNOSTICS_VERSION,
		created_at: createdAt,
		shipfr: ports.shipfr,
		settings,
		data_folder: folder,
		service: serviceOf(status),
		projects: described,
		log: {
			present: log !== null,
			lines: (log?.lines ?? []).map((line) => againThroughFunnel(line, credentials)),
			omitted: log?.omitted ?? 0,
		},
	};
	// Every string and key, the log's lines included: secrets masked as the funnel masks them, paths shortened and file
	// names cut to their record ID (a log line can name a file whose name is made from its title).
	const masked = cleaned(unredacted, (text) => shorten(safeText(text, credentials))) as Omit<
		DiagnosticsBundle,
		"redactions"
	>;
	const bundle: DiagnosticsBundle = {
		...masked,
		redactions: redactionsOf(JSON.stringify(masked), suspected),
	};
	// The last pass, over the whole text as the file will hold it: nothing is answered while it finds a secret.
	const left = findSecrets(JSON.stringify(bundle, null, 2), credentials);
	if (left.length > 0) {
		return failure(
			"internal",
			`The diagnostics still held a secret (${left.map((match) => match.pattern).join(", ")}) after masking, so nothing was made. This is a bug in ShipFR: please report it.`,
		);
	}
	return success(bundle);
}

/** Each project by key and UID only: counts, codes, file names, mounts and the index's state. */
async function describeProjects(
	deps: DiagnosticsDeps,
	projects: readonly ProjectDetail[],
	suspected: Map<SecretPattern, number>,
): Promise<DiagnosticsProject[]> {
	const states = await indexStates(deps, projects);
	const described: DiagnosticsProject[] = [];
	for (const project of projects) {
		const found: { readonly file: string; readonly diagnostic: Counted }[] = [];
		const add = (file: string, diagnostic: Counted): void => {
			found.push({ file, diagnostic });
			if (diagnostic.code === "content.secret_suspected") {
				const pattern = secretPatternOf(diagnostic);
				if (pattern !== null) suspected.set(pattern, (suspected.get(pattern) ?? 0) + 1);
			}
		};
		for (const diagnostic of project.diagnostics) add(DESCRIPTOR_FILE, diagnostic);
		let mounts = 0;
		const records: Record<string, number> = {};
		let schemaVersion: number | null = null;
		if (project.state !== "missing") {
			for (const { warning } of await resolveMounts(deps.content, project)) {
				if (warning !== null) add(DESCRIPTOR_FILE, warning);
			}
			mounts = project.documentation.length;
			const listed = await issuesOf(deps, project);
			if (listed.ok) {
				for (const issue of listed.value.issues) {
					for (const diagnostic of issue.diagnostics) add(issue.file, diagnostic);
				}
			} else {
				// The issues couldn't be read (an unreadable folder, say): said as the error's code, never in silence.
				add(ISSUES_FOLDER, { code: listed.error.code, severity: "error" });
			}
			const counted = await recordCounts(deps, project);
			if (counted.unreadable) add(".shipfr", { code: "io.failure", severity: "error" });
			Object.assign(records, counted.counts);
			schemaVersion = await schemaVersionOf(deps.content, project.path);
		}
		described.push({
			key: project.key,
			uid: project.uid,
			state: project.state,
			schema_version: schemaVersion,
			archived: project.archived_at !== null,
			records,
			diagnostics: countCodes(found),
			mounts,
			index: states.get(project.uid) ?? "unavailable",
		});
	}
	return described;
}

/** A diagnostic as the bundle counts it: its code and severity, never its message. */
interface Counted {
	readonly code: Diagnostic["code"] | ErrorCode;
	readonly severity: Diagnostic["severity"];
	readonly details?: unknown;
}

/**
 * The claims diagnostics reads: none. The bundle holds no claim, and not opening the runtime store keeps even its
 * `-shm` file as it was (a SQLite reader in WAL mode writes its read marks there).
 */
const NO_CLAIMS: ClaimReader = {
	readClaim: async () => UNREAD,
	readClaims: async () => UNREAD,
	readAllClaims: async () => UNREAD,
	readExecutions: async () => UNREAD,
	readRunnerCheckins: async () => UNREAD,
};
const UNREAD = { kind: "unavailable", message: "diagnostics reads no claim" } as const;

/** The project's issues, or why they couldn't be read: a port's failure is answered as its code, not thrown. */
async function issuesOf(
	deps: DiagnosticsDeps,
	project: ProjectDetail,
): Promise<Awaited<ReturnType<typeof listIssues>>> {
	try {
		return await listIssues(deps.content, { reader: NO_CLAIMS, clock: deps.clock }, project, {});
	} catch (error) {
		return failure(error instanceof PortFailure ? error.error.code : "internal", "unread");
	}
}

/** Each `*.md` file in each folder of `.shipfr/`, by the folder's name, and the documents the mounts list. */
async function recordCounts(
	deps: DiagnosticsDeps,
	project: ProjectDetail,
): Promise<{ readonly counts: Record<string, number>; readonly unreadable: boolean }> {
	const counts: Record<string, number> = {};
	const listing = await deps.diagnostics.files.listShipfrFiles(project.path);
	if (listing.kind === "listed") {
		for (const entry of listing.entries) {
			const match = /^\.shipfr\/([^/]+)\/[^/]+\.md$/.exec(entry.path);
			if (entry.kind !== "file" || match?.[1] === undefined) continue;
			counts[match[1]] = (counts[match[1]] ?? 0) + 1;
		}
	}
	const files = await currentFiles(deps.content, project);
	if (files.kind === "listed") counts.documents = countKeys(files.files.keys()).documents;
	return {
		counts: Object.fromEntries(
			Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
		),
		unreadable: listing.kind !== "listed",
	};
}

/** The descriptor's `schema_version` as written, when it is a whole number. */
async function schemaVersionOf(content: ContentReader, root: string): Promise<number | null> {
	const read = await content.readDescriptor(root);
	if (read.kind !== "read" || !read.source.ok) return null;
	const version: unknown = read.source.data.schema_version;
	return typeof version === "number" && Number.isInteger(version) ? version : null;
}

/** Each project's index state, as `index status` says it; unavailable when the index can't be inspected. */
async function indexStates(
	deps: DiagnosticsDeps,
	projects: readonly ProjectDetail[],
): Promise<Map<string, DiagnosticsProject["index"]>> {
	const states = new Map<string, DiagnosticsProject["index"]>();
	try {
		const status = await indexStatus({ content: deps.content, index: deps.index }, projects);
		if (status.ok) {
			for (const view of status.value.projects) states.set(view.project.uid, view.state);
		}
	} catch {
		// An index that can't be inspected reads as unavailable for every project.
	}
	return states;
}

/** The codes found, each with its count and the files it was found in, sorted by code. */
function countCodes(
	found: readonly { readonly file: string; readonly diagnostic: Counted }[],
): DiagnosticsCount[] {
	const byCode = new Map<string, { count: number; files: Set<string>; diagnostic: Counted }>();
	for (const { file, diagnostic } of found) {
		const entry = byCode.get(diagnostic.code) ?? { count: 0, files: new Set(), diagnostic };
		entry.count += 1;
		// Cut to its record ID when the bundle is cleaned, which knows the projects' keys.
		entry.files.add(file);
		byCode.set(diagnostic.code, entry);
	}
	return [...byCode.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([, { count, files, diagnostic }]) => ({
			code: diagnostic.code,
			severity: diagnostic.severity,
			count,
			files: [...files].sort(),
		}));
}

const RECORD_KEYED = /^([A-Z][A-Z0-9]*)-\d+(?:\.\d+)*$/;
const RECORD_ID = /^[a-z][a-z0-9]*-[1-9][0-9]*$/;
/** File names ShipFR or the person's tools give, never made from a title: shown as they are. */
const KNOWN_NAMES = new Set(["project.md", "AGENTS.md", "README.md"]);

/**
 * A file's name as the bundle gives it: a record's keeps its ID and drops the rest, which is made from its title
 * (`ATL-42-….md`), and any other is `<file>.md`, since a person named it. An issue's ID is one of the projects' `keys`
 * (so a renamed `acme-2024-notes.md` isn't taken for one); another record's (`m-4`) is allowed outside `issues/`.
 */
function shownName(
	folder: string | null,
	name: string,
	ext: string,
	keys: ReadonlySet<string>,
): string {
	if (folder === null && KNOWN_NAMES.has(`${name}${ext}`)) return `${name}${ext}`;
	if (folder === ".shipfr" && `${name}${ext}` === "project.md") return `${name}${ext}`;
	// The longest start of the name, up to a hyphen, that is an ID: `ATL-42.3` of `ATL-42.3-fix-the-login`.
	for (let cut = name.length; cut > 0; cut = name.lastIndexOf("-", cut - 1)) {
		const id = name.slice(0, cut);
		const keyed = RECORD_KEYED.exec(id);
		const isId =
			(keyed !== null && keys.has(keyed[1] as string)) ||
			(folder !== null && folder !== ".shipfr/issues" && RECORD_ID.test(id));
		if (isId) return cut === name.length ? `${id}${ext}` : `${id}-…${ext}`;
	}
	return `<file>${ext}`;
}

/**
 * Every file name in a text, as `shownName` gives it: a file under `.shipfr/<folder>/` (any extension, a name with
 * spaces included), then any other `.md` file, in a folder or alone. Running it again changes nothing.
 */
export function fileNames(keys: readonly string[]): (text: string) => string {
	const known = new Set(keys);
	return (text) =>
		text
			.replace(
				/(^|[^A-Za-z0-9_.-])(\.shipfr(?:\/[A-Za-z0-9_-]+)?)\/([^/\n\r\t"'<>]*?)(\.[A-Za-z0-9]+)(?=$|[^A-Za-z0-9_-])/g,
				(_all, before: string, folder: string, name: string, ext: string) =>
					`${before}${folder}/${shownName(folder, name, ext, known)}`,
			)
			.replace(
				/(\/)([^/\n\r\t"'()[\],;:<>…]+?)(\.md)(?![A-Za-z0-9_])/g,
				(all, before: string, name: string, ext: string) =>
					name.startsWith(".") ? all : `${before}${shownName(null, name, ext, known)}`,
			)
			.replace(
				/(^|[\s"'(=[,])([^\s"'()[\],;:<>…/]+)(\.md)(?![A-Za-z0-9_])/g,
				(all, before: string, name: string, ext: string) =>
					name.startsWith(".") ? all : `${before}${shownName(null, name, ext, known)}`,
			);
}

function secretPatternOf(diagnostic: Counted): SecretPattern | null {
	const details = diagnostic.details as { readonly pattern?: unknown } | undefined;
	const pattern = details?.pattern;
	return typeof pattern === "string" && (SECRET_PATTERNS as readonly string[]).includes(pattern)
		? (pattern as SecretPattern)
		: null;
}

function serviceOf(status: ServiceStatus | null): DiagnosticsService {
	const port =
		status?.address === null || status?.address === undefined ? null : portOf(status.address);
	return {
		running: status?.running ?? false,
		stale: status?.stale ?? false,
		version: status?.version ?? null,
		port,
		network:
			status?.network === null || status?.network === undefined ? null : status.network.length > 0,
		owner_check: status?.owner_check ?? null,
		uptime_seconds: status?.uptime_seconds ?? null,
	};
}

function portOf(address: string): number | null {
	const match = /:(\d+)\/?$/.exec(address);
	return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * A `service.log` line through the funnel again (ADR 0033): `<time> <code>: <message>` keeps its time and code, and
 * any other line is masked, escaped and bounded as a message is.
 */
export function againThroughFunnel(line: string, credentials: readonly string[]): string {
	const match = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) ([a-z]+): (.*)$/s.exec(line);
	if (match !== null) {
		const [, time, code, message] = match as unknown as [string, string, string, string];
		if ((LOG_CODES as readonly string[]).includes(code)) {
			return `${time} ${logLine(code as LogCode, message, { credentials })}`;
		}
	}
	return safeLogText(line, credentials);
}

/** A text with every secret masked as a log line masks it (`[redacted:<pattern>]`), its length unbounded. */
function safeText(text: string, credentials: readonly string[]): string {
	const matches = findSecrets(text, credentials);
	if (matches.length === 0) return text;
	let out = "";
	let at = 0;
	for (const { pattern, start, end } of matches) {
		out += `${text.slice(at, start)}[redacted:${pattern}]`;
		at = end;
		// What follows a private key's header without its END line is the key.
		if (pattern === "private_key" && !text.slice(start, end).includes("-----END ")) return out;
	}
	return out + text.slice(at);
}

/** Every string and object key of a JSON value through `clean`. */
function cleaned(value: unknown, clean: (text: string) => string): unknown {
	if (typeof value === "string") return clean(value);
	if (Array.isArray(value)) return value.map((item) => cleaned(item, clean));
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [clean(key), cleaned(item, clean)]),
		);
	}
	return value;
}

/** The masks in the text, by pattern, and the secrets the projects' files hold, which the bundle leaves out. */
function redactionsOf(
	text: string,
	suspected: ReadonlyMap<SecretPattern, number>,
): DiagnosticsRedactions {
	const counts = new Map<SecretPattern, number>(suspected);
	for (const match of text.matchAll(/\[redacted:([a-z_]+)\]/g)) {
		const pattern = match[1] as SecretPattern;
		if (!(SECRET_PATTERNS as readonly string[]).includes(pattern)) continue;
		counts.set(pattern, (counts.get(pattern) ?? 0) + 1);
	}
	return Object.fromEntries(
		SECRET_PATTERNS.flatMap((p) => (counts.has(p) ? [[p, counts.get(p)]] : [])),
	);
}

/**
 * Shortens every absolute path in a text: a project's folder to `<KEY>`, the home to `~`, and any other absolute path
 * to `<path>`; the file names in what follows a project's folder or the home are cut as `fileNames` cuts them. A path
 * runs on through spaces (`/mnt/Client Acme/x`) until a colon and a space, a quote, a bracket, a comma, a semicolon, a
 * line break or the next path; what it takes past its end is hidden with it, never shown. A web address and a route of
 * the API (`/v1/…`) are kept.
 */
export function pathShortener(
	homes: readonly string[],
	projects: readonly { readonly path: string; readonly label: string }[],
	keys: readonly string[] = [],
): (text: string) => string {
	const places = [
		...projects.map(({ path, label }) => ({ path, label })),
		...homes.map((home) => ({ path: home, label: "~" })),
	]
		.filter(({ path }) => path.length > 1)
		.map(({ path, label }) => ({ path: trimEnd(path), label }))
		.sort((a, b) => b.path.length - a.path.length);
	const names = fileNames(keys);
	const shown = (path: string): string => {
		for (const place of places) {
			if (path === place.path) return place.label;
			const rest = path.slice(place.path.length);
			if (path.startsWith(place.path) && (rest.startsWith("/") || rest.startsWith("\\"))) {
				return `${place.label}/${names(rest.slice(1).replaceAll("\\", "/"))}`;
			}
		}
		return "<path>";
	};
	return (text) =>
		names(
			text.replace(
				/(^|[\s"'(=[,])((?:\/(?!v1\/)|[A-Za-z]:[\\/])[^"'()[\],;\n\r\t]*?)(\s*)(?=$|:\s|:$|["'()[\],;\n\r\t]|\s+(?:\/|~\/|[A-Za-z]:[\\/]))/g,
				(_all, before: string, path: string, space: string) => `${before}${shown(path)}${space}`,
			),
		);
}

function trimEnd(path: string): string {
	return path.length > 1 && (path.endsWith("/") || path.endsWith("\\")) ? path.slice(0, -1) : path;
}
