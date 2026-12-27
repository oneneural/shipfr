import { NO_CALLER_FOLDER, type ShipfrApi } from "@shipfr/contracts";
import type { z } from "zod";
import { INPUT_SCHEMAS } from "./schemas.ts";

// What a call from another machine may send (ADR 0022): its project by key or UID, and paths inside that project. A
// folder it names is a place on a machine it isn't on, so none is looked up or opened: Windows would sign in to the
// computer a share names, and any system would tell which folders there are. Judged here by the text alone, once, before
// the call reaches core. From this machine nothing is judged.

type Method = keyof ShipfrApi;

/**
 * What happens to a field a call from another machine sends:
 *
 * - `text`: never a path, or one that is only compared or stored; taken as sent.
 * - `caller`: the caller's folder; replaced by none (`NO_CALLER_FOLDER`), which core never looks up.
 * - `project`: a project's reference; core takes a key or a UID, and with no caller's folder nothing else.
 * - `place`: a place on this machine; refused.
 * - `inside`: a path inside the project (`insideProblem`); refused when it could lead out of it, else core's to check.
 * - `address`: an image's address as a document writes it. It may climb with `..`, which core works out from the text and
 *   bounds by the project.
 * - `artifact`: a path inside the project, or a web address, which ShipFR never opens.
 */
export type FieldKind = "text" | "caller" | "project" | "place" | "inside" | "address" | "artifact";

/** The fields that mean the same in every method, and hold no path. */
const TEXT: ReadonlySet<string> = new Set([
	"acceptance_criteria[]",
	"actor",
	"add_blocked_by[]",
	"add_labels[]",
	"add_related[]",
	"agent",
	"anchor",
	"assignee",
	"assignee[]",
	"author.actor",
	"author.agent",
	"author.session",
	"author.via",
	"blocked_by[]",
	"blocked_next_action",
	"blocked_owner",
	"blocked_reason",
	"blocked_type",
	"blocker",
	"body",
	"branch",
	"change.add_labels[]",
	"change.assignee",
	"change.cycle",
	"change.delegate",
	"change.epic",
	"change.labels[]",
	"change.milestone",
	"change.priority",
	"change.release",
	"change.remove_labels[]",
	"change.status",
	"change.type",
	"checks_run[]",
	"claimed_by",
	"commit",
	"config_revision",
	"control",
	"criteria.ids[]",
	"criteria.texts[]",
	"criteria[]",
	"cursor",
	"cycle",
	"cycle[]",
	"date",
	"decisions",
	"delegate",
	"delegate[]",
	"description",
	"dispatch_key",
	"done",
	"due",
	"duplicate_of",
	"ends",
	"epic",
	"epic[]",
	"estimate.unit",
	"execution",
	"expected_revision",
	"heading",
	"holder.actor",
	"holder.agent",
	"holder.session",
	"holder.token",
	"holder.via",
	"id",
	"idempotency_key",
	"instance",
	"issue",
	"items[].expected_revision",
	"items[].ref",
	"label[]",
	"labels[]",
	"links[]",
	"map{}",
	"merge_commit",
	"milestone",
	"milestone[]",
	"next_step",
	"note",
	"notes",
	"open_input",
	"option",
	"options[].description",
	"options[].key",
	"options[].label",
	"override.reason",
	"owner",
	"parent",
	"parent[]",
	"phase",
	"plan",
	"plan_revision",
	"priority",
	"priority[]",
	"problems",
	"query",
	"query.assignee[]",
	"query.cycle",
	"query.cycle[]",
	"query.delegate[]",
	"query.epic",
	"query.epic[]",
	"query.label[]",
	"query.milestone",
	"query.milestone[]",
	"query.parent",
	"query.parent[]",
	"query.priority[]",
	"query.release",
	"query.release[]",
	"query.status[]",
	"query.type[]",
	"reason",
	"ref",
	"release",
	"release[]",
	"remaining",
	"remove_blocked_by[]",
	// Compared with the links the issue has; no document is looked for.
	"remove_documents[]",
	"remove_labels[]",
	"related[]",
	"remove_related[]",
	"reopen.reason",
	"reopen.via",
	"request_revision",
	"retry_of",
	"revision",
	"runner",
	"runner.instance",
	"runner.name",
	"section.name",
	"section.text",
	"series",
	"since",
	"source_revision",
	"starts",
	"status",
	"status[]",
	"summary",
	"tag",
	"text",
	"title",
	"type",
	"type[]",
	"url",
	"value",
	"value[]",
	"version",
	"view",
	"workspace.branch",
	"workspace.repository",
	// A worktree's name, never its path (ADR 0030).
	"workspace.worktree",
]);

/** What a claim or a start tells of where it works (ADR 0030): `folder` is a checkout to read on this machine. */
const WORKPLACE = { folder: "place", "workspace.paths[]": "inside" } as const;

/** A method that acts on a folder the caller names, or on the one it is in: all of it is this machine's own. */
const FOLDER = { cwd: "place", path: "place" } as const;

/**
 * The fields whose name doesn't say on its own whether they hold a path, by method, and those of `TEXT` or `COMMON` that
 * mean another thing there. `off-machine.test.ts` reads every method's schema and fails on a field that is in no table.
 */
const FIELDS: { readonly [M in Method]?: Readonly<Record<string, FieldKind>> } = {
	addProject: { ...FOLDER, "init.key": "text", "init.name": "text", name: "text" },
	relocateProject: FOLDER,
	detachCheckout: FOLDER,
	setHome: FOLDER,
	bindRepository: {
		...FOLDER,
		project: "project",
		key: "text",
		path_base: "inside",
		remote: "text",
	},
	unbindRepository: { project: "project", key: "text" },
	showProject: { project: "project" },
	archiveProject: { ref: "project" },
	unarchiveProject: { ref: "project" },
	unregisterProject: { ref: "project" },
	// One new folder's name in the home, which core checks by its text.
	createProject: { folder: "text", key: "text", name: "text" },
	bulkEditIssues: { "items[].project": "project" },
	createIssue: { "documents[]": "inside" },
	editIssue: { "documents[]": "inside", "add_documents[]": "inside" },
	addGitLink: {
		base: "text",
		checkout: "place",
		link: "text",
		"paths[]": "inside",
		remote: "text",
		repository: "text",
	},
	editRelease: { move_open_to: "text", repository: "text" },
	addEvidence: { artifact: "artifact", source: "text" },
	askRequest: { to: "text" },
	moveUnfinished: { to: "text" },
	saveView: { name: "text" },
	editView: { name: "text" },
	claimIssue: WORKPLACE,
	renewClaim: WORKPLACE,
	nextIssue: WORKPLACE,
	startExecution: WORKPLACE,
	postProgress: { ...WORKPLACE, checkout: "place" },
	postHandoff: { ...WORKPLACE, checkout: "place", "files[]": "inside" },
	submitIssue: { folder: "place", to: "text" },
	listDocs: { mount: "text" },
	showDoc: { path: "inside" },
	showImage: { document: "inside", src: "address" },
	createDoc: { path: "inside" },
	updateDoc: { path: "inside", source: "text", superseded_by: "inside" },
	appendDoc: { path: "inside" },
	renameDoc: { from: "inside", to: "inside" },
	mountDocs: { "exclude[]": "inside", key: "text", landing: "inside", path: "inside" },
	unmountDocs: { key: "text" },
	// A preset, or a file's name in the project's `.shipfr/workflows/`.
	useWorkflow: { workflow: "inside" },
	validateWorkflow: { workflow: "inside" },
	addAgent: { client: "text", name: "text" },
	showAgent: { name: "text" },
	removeAgent: { name: "text" },
	importBacklog: { folder: "place" },
	importBundle: { bundle: "place", name: "text" },
	checkImportBundle: { bundle: "place" },
	importFile: { file: "place", name: "text" },
	setSettings: { name: "text" },
	restoreBackup: { backup: "place", folder: "text" },
	pruneProject: { "expected[].path": "inside", "expected[].sha256": "text" },
};

/** Every scope's fields. */
const COMMON: ReadonlyMap<string, FieldKind> = new Map([
	["cwd", "caller"],
	["scope.cwd", "caller"],
	["scope.project", "project"],
]);

/**
 * What a table says of a free text field, by its place in the input (`scope.cwd`, `items[].project`, `map{}` for a
 * mapping's keys and values); undefined for one no table names. A field with fixed words needs no entry (`fixedWords`).
 */
export function fieldKind(method: Method, field: string): FieldKind | undefined {
	const own = Object.hasOwn(FIELDS, method) ? FIELDS[method] : undefined;
	if (own !== undefined && Object.hasOwn(own, field)) return own[field];
	return COMMON.get(field) ?? (TEXT.has(field) ? "text" : undefined);
}

/** The parts of a schema that hold others, and an enum's words. */
interface Def {
	readonly type: string;
	readonly innerType?: z.ZodType;
	readonly shape?: Readonly<Record<string, z.ZodType>>;
	readonly element?: z.ZodType;
	readonly options?: readonly z.ZodType[];
	readonly entries?: Readonly<Record<string, string | number>>;
}

/** Schemas whose value is never text. */
const NO_TEXT: ReadonlySet<string> = new Set(["boolean", "number", "null"]);

/**
 * The words each field of a schema takes, where it takes no others, by its place in the input. A field that is an enum
 * in one form of the input and free text in another isn't fixed, and nor is one of a type not known here.
 */
export function fixedWordsOf(schema: z.ZodType): ReadonlyMap<string, ReadonlySet<string>> {
	const words = new Map<string, Set<string>>();
	const free = new Set<string>();
	const walk = (part: z.ZodType, at: string): void => {
		const def = part._zod.def as unknown as Def;
		if (def.innerType !== undefined) walk(def.innerType, at);
		else if (def.shape !== undefined) {
			for (const [key, value] of Object.entries(def.shape)) {
				walk(value, at === "" ? key : `${at}.${key}`);
			}
		} else if (def.element !== undefined) walk(def.element, `${at}[]`);
		else if (def.options !== undefined) for (const option of def.options) walk(option, at);
		else if (def.type === "enum" && def.entries !== undefined) {
			const known = words.get(at) ?? new Set();
			for (const word of Object.values(def.entries)) known.add(String(word));
			words.set(at, known);
		} else if (!NO_TEXT.has(def.type)) free.add(at);
	};
	walk(schema, "");
	return new Map([...words].filter(([at]) => !free.has(at)));
}

const FIXED: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> = new Map(
	Object.entries(INPUT_SCHEMAS).map(([method, schema]) => [method, fixedWordsOf(schema)]),
);

/** The words a method's field takes, when its schema takes no others: none of them can name a place. */
export function fixedWords(method: Method, field: string): ReadonlySet<string> | undefined {
	return FIXED.get(method)?.get(field);
}

/** A call from another machine as core may have it, or the first field that refuses it. */
export type FromOffMachine =
	| { readonly ok: true; readonly input: unknown }
	| { readonly ok: false; readonly refused: "place" | "path"; readonly field: string };

/**
 * Judges a method's checked input as sent from another machine, by its text alone: the caller's folder becomes none, and
 * the first field that names a place on this machine, or a path that could lead out of its project, refuses the call. A
 * field no table names passes only with one of the words its schema fixes, such as an outcome. Free text there is refused
 * like a place: a new field is looked at before it is let through.
 */
export function fromOffMachine(method: Method, input: unknown): FromOffMachine {
	let refused: { refused: "place" | "path"; field: string } | undefined;
	const refuse = (why: "place" | "path", field: string): void => {
		refused ??= { refused: why, field };
	};
	const text = (value: string, field: string): string => {
		switch (fieldKind(method, field)) {
			case "text":
			case "project":
				return value;
			case "caller":
				return NO_CALLER_FOLDER;
			case "inside":
				if (leadsOut(value)) refuse("path", field);
				return value;
			case "artifact":
				if (!WEB.test(value) && leadsOut(value)) refuse("path", field);
				return value;
			case "address":
				if (!WEB.test(value) && addressLeadsOut(value)) refuse("path", field);
				return value;
			case "place":
				refuse("place", field);
				return value;
			default:
				if (fixedWords(method, field)?.has(value) !== true) refuse("place", field);
				return value;
		}
	};
	const walk = (value: unknown, field: string): unknown => {
		if (typeof value === "string") return text(value, field);
		// `checkout: true` reads the caller's own checkout, which is on another machine.
		if (value === true && fieldKind(method, field) === "place") refuse("place", field);
		if (Array.isArray(value)) return value.map((item) => walk(item, `${field}[]`));
		if (typeof value !== "object" || value === null) return value;
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				walk(item, field === "map" ? "map{}" : field === "" ? key : `${field}.${key}`),
			]),
		);
	};
	const judged = walk(input, "");
	return refused === undefined ? { ok: true, input: judged } : { ok: false, ...refused };
}

const WEB = /^https?:\/\//i;
/** The names Windows keeps for devices, however it is asked for them: with an extension, a stream or trailing spaces. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:[.:]|$)/i;

/**
 * Whether a path could name something outside the project, or a device, on any system: absolute, a share or a drive, a
 * backslash, a `..` (Windows drops the dots and spaces that end a name), or a Windows device's name. Judged alike
 * everywhere, so a project behaves the same wherever its service runs.
 */
export function leadsOut(path: string): boolean {
	return (
		rooted(path) || path.split("/").some((name) => /^\.\.[. ]*$/.test(name) || DEVICE.test(name))
	);
}

/** `leadsOut` for an address in a document, whose `..` core works out: each name as its `%` escapes read. */
function addressLeadsOut(address: string): boolean {
	const path = address.trim().replace(/[?#].*$/s, "");
	if (rooted(path)) return true;
	return path.split("/").some((name) => {
		let read: string;
		try {
			read = decodeURIComponent(name);
		} catch {
			return true;
		}
		// `..` alone climbs, as core bounds it; one Windows would read as `..` is a name to core.
		return (
			/[/\\]/.test(read) || /^[A-Za-z]:/.test(read) || /^\.\.[. ]+$/.test(read) || DEVICE.test(read)
		);
	});
}

function rooted(path: string): boolean {
	return path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path);
}
