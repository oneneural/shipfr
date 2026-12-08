import {
	type Diagnostic,
	ISSUE_QUERY_FIELDS,
	ISSUE_SORT_KEYS,
	type IssueQueryField,
	type IssueSortKey,
	type Outcome,
	type ProjectDetail,
	type SortDirection,
	VIEW_LAYOUTS,
	VIEWS_FOLDER,
	type ViewDetail,
	type ViewLayout,
	type ViewQuery,
} from "@shipfr/contracts";
import { hasError, locate, sortDiagnostics } from "./frontmatter-rules.ts";
import { success } from "./outcome.ts";
import {
	loadRecords,
	parseRecordRef,
	type RecordFile,
	type RecordKind,
	type RecordRef,
} from "./planning-records.ts";
import type { ContentReader } from "./ports.ts";
import { isPlainMapping, oneOf, singleLine, type ValueCheck } from "./values.ts";

// Saved views (ADR 0031, call 11): one file each in `.shipfr/views/`, named `view-<n>-<slug>.md`, holding a query and
// never issues. They follow the planning records' rules for identity (UID, `view-<n>` IDs, the project's UID), with
// `name` in place of a title, no status, and no issue key.

const BOOLEAN_FIELDS: ReadonlySet<IssueQueryField> = new Set(["blocked", "claimed"]);

/** Each known query key's value: a value or a list of values (texts or numbers, as written), or true or false. */
const query: ValueCheck = (value) => {
	if (!isPlainMapping(value)) {
		return { code: "validation.wrong_type", expected: "a mapping of issue query fields" };
	}
	for (const [key, entry] of Object.entries(value)) {
		if (!(ISSUE_QUERY_FIELDS as readonly string[]).includes(key) || entry === null) continue;
		if (BOOLEAN_FIELDS.has(key as IssueQueryField)) {
			if (typeof entry !== "boolean") {
				return {
					code: "validation.wrong_type",
					expected: `a mapping whose \`${key}\` is true or false`,
				};
			}
			continue;
		}
		const values = Array.isArray(entry) ? entry : [entry];
		if (!values.every((each) => typeof each === "string" || typeof each === "number")) {
			return {
				code: "validation.wrong_type",
				expected: `a mapping whose \`${key}\` is a value or a list of values`,
			};
		}
	}
	return null;
};

export const VIEW: RecordKind<never> = {
	folder: VIEWS_FOLDER,
	prefix: "view",
	noun: "view",
	statuses: [],
	notFound: "not_found.view",
	listCommand: "shipfr view list",
	rules: (shared) => {
		const { title: _title, status: _status, due: _due, ...keys } = shared.keys;
		return {
			...shared,
			keys: {
				...keys,
				name: { required: true, check: singleLine },
				query: { required: false, check: query },
				sort: { required: false, check: oneOf(ISSUE_SORT_KEYS) },
				direction: { required: false, check: oneOf(["asc", "desc"]) },
				layout: { required: false, check: oneOf(VIEW_LAYOUTS) },
			},
		};
	},
};

export type ViewFile = RecordFile<never>;

/**
 * Every view file of the project, checked on its own and against the others, by the number in its ID; each with a
 * `view.unknown_query_key` warning per query key ShipFR doesn't know (ADR 0031).
 */
export async function loadViews(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<ViewFile[]>> {
	const loaded = await loadRecords(
		VIEW,
		{
			list: (root) => content.listViewFiles(root),
			read: (root, name) => content.readViewFile(root, name),
		},
		project,
	);
	if (!loaded.ok) return loaded;
	return success(loaded.value.map(withUnknownKeys));
}

function withUnknownKeys(file: ViewFile): ViewFile {
	const raw = file.values.query;
	if (!isPlainMapping(raw)) return file;
	const unknown = Object.keys(raw).filter(
		(key) => !(ISSUE_QUERY_FIELDS as readonly string[]).includes(key),
	);
	if (unknown.length === 0) return file;
	const at = locate(file)("query");
	const found: Diagnostic[] = unknown.map((key) => ({
		code: "view.unknown_query_key",
		severity: "warning",
		message: `\`query.${key}\` is not an issue query field ShipFR knows; the view runs without it.`,
		...at,
	}));
	return { ...file, diagnostics: sortDiagnostics([...file.diagnostics, ...found]) };
}

/** A view reference: its ID (`view-2`, any case) or UID. */
export function parseViewRef(ref: string, field = "ref"): Outcome<RecordRef> {
	return parseRecordRef(VIEW, ref, field);
}

/**
 * A view's query as it runs (ADR 0031): each known key, a list field as a list of texts as written (a single value a
 * list of one, numbers as text, an empty list left out), `blocked` and `claimed` as true or false. Null when the file
 * has no query, an empty one, or one that isn't a mapping.
 */
function viewQueryOf(raw: unknown): ViewQuery | null {
	// An empty mapping (`query: {}`, by hand) is no query, as a missing one is.
	if (!isPlainMapping(raw) || Object.keys(raw).length === 0) return null;
	const query: Record<string, unknown> = {};
	for (const field of ISSUE_QUERY_FIELDS) {
		const value = raw[field];
		if (value === undefined || value === null) continue;
		if (BOOLEAN_FIELDS.has(field)) {
			if (typeof value === "boolean") query[field] = value;
			continue;
		}
		const values = (Array.isArray(value) ? value : [value])
			.filter((each) => typeof each === "string" || typeof each === "number")
			.map(String);
		if (values.length > 0) query[field] = values;
	}
	return query as ViewQuery;
}

/** The query keys of a view file that ShipFR doesn't know, with their values as read, in file order. */
export function unknownQueryEntries(raw: unknown): [string, unknown][] {
	if (!isPlainMapping(raw)) return [];
	return Object.entries(raw).filter(
		([key]) => !(ISSUE_QUERY_FIELDS as readonly string[]).includes(key),
	);
}

/** The view a file's values describe. */
export function viewDetailOf(file: ViewFile): ViewDetail {
	const { fields, diagnostics, newerSchema, values } = file;
	const state = newerSchema ? "read_only" : hasError(diagnostics) ? "invalid" : "ok";
	return {
		uid: fields.uid,
		id: fields.id,
		name: (values.name as string | undefined) ?? null,
		query: viewQueryOf(values.query),
		sort: (values.sort as IssueSortKey | undefined) ?? null,
		direction: (values.direction as SortDirection | undefined) ?? null,
		layout: (values.layout as ViewLayout | undefined) ?? null,
		file: fields.file,
		state,
		valid: state === "ok",
		diagnostics,
		revision: fields.revision,
		updated_at: fields.updated_at,
		project_uid: fields.project_uid,
		created_at: fields.created_at,
		body: fields.body,
	};
}
