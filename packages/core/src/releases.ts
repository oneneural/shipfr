import {
	type Diagnostic,
	type Outcome,
	type ProjectDetail,
	RELEASE_STATUSES,
	RELEASES_FOLDER,
	type ReleaseDetail,
	type ReleaseLink,
	type ReleaseSource,
	type ReleaseStatus,
	type ShippedIn,
	type WorkflowState,
} from "@shipfr/contracts";
import { locate, sortDiagnostics } from "./frontmatter-rules.ts";
import type { IssueFile } from "./issue-view.ts";
import { failure, success } from "./outcome.ts";
import {
	findRecord,
	loadRecords,
	parseRecordRef,
	type RecordFile,
	type RecordKind,
	type RecordRef,
	recordDetail,
	recordNameId,
	resolveLinkTarget,
	withRecordLinks,
} from "./planning-records.ts";
import type { ContentReader } from "./ports.ts";
import { isRepositoryKey } from "./repositories.ts";
import { singleLine, timestamp, type ValueCheck } from "./values.ts";

// Releases (ADR 0031, calls 5 and 6): planning records in `.shipfr/releases/`, named `release-<n>-<version slug>.md`,
// that issues are planned for with `release_uid`. A release is `planned` until it ships, when its file freezes the
// issues it shipped (`shipped`), when (`released_at`) and from where (`source`); a released one can be rolled back.

/** A full commit hash: SHA-1's 40 hexadecimal digits, or SHA-256's 64. */
export const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A URL with a scheme, one line without spaces. */
export const URL_FORM = /^[a-z][a-z0-9+.-]*:\S+$/i;
const UID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const source: ValueCheck = (value) => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { code: "validation.wrong_type", expected: "a mapping of repository and commit" };
	}
	const { repository, commit } = value as Record<string, unknown>;
	const keys = Object.keys(value);
	if (
		typeof repository !== "string" ||
		!isRepositoryKey(repository) ||
		typeof commit !== "string" ||
		!FULL_COMMIT.test(commit) ||
		keys.some((key) => key !== "repository" && key !== "commit")
	) {
		return {
			code: "validation.bad_value",
			expected:
				"`repository` (a key of the descriptor's repositories) and `commit` (a full commit hash in lowercase), and nothing else",
		};
	}
	return null;
};

const shippedList: ValueCheck = (value) => {
	if (!Array.isArray(value))
		return { code: "validation.wrong_type", expected: "a list of issue UIDs" };
	return value.every((item) => typeof item === "string" && UID_FORM.test(item))
		? null
		: { code: "validation.bad_value", expected: "issue UIDs in lowercase canonical form" };
};

const tag: ValueCheck = (value) =>
	singleLine(value) ??
	(/\s/.test(value as string)
		? { code: "validation.bad_value", expected: "a Git tag name without spaces" }
		: null);

const url: ValueCheck = (value) =>
	singleLine(value) ??
	(URL_FORM.test(value as string)
		? null
		: { code: "validation.bad_value", expected: "a URL with its scheme, such as https://…" });

export const RELEASE: RecordKind<ReleaseStatus> = {
	folder: RELEASES_FOLDER,
	prefix: "release",
	noun: "release",
	statuses: RELEASE_STATUSES,
	issueKey: "release_uid",
	unresolved: "link.release_unresolved",
	notFound: "not_found.release",
	listCommand: "shipfr release list",
	// ADR 0031's release keys: the shared ones, with `title` optional, and its own.
	rules: (shared) => ({
		...shared,
		noun: "The release",
		keys: {
			...shared.keys,
			version: { required: true, check: singleLine },
			title: { required: false, check: singleLine },
			released_at: { required: false, check: timestamp },
			source: { required: false, check: source },
			tag: { required: false, check: tag },
			url: { required: false, check: url },
			shipped: { required: false, check: shippedList },
			rolled_back_at: { required: false, check: timestamp },
			rollback_reason: { required: false, check: singleLine },
		},
	}),
};

export type ReleaseFile = RecordFile<ReleaseStatus>;

/** A release reference: its ID (`release-4`, any case), its UID, or its version as written. */
export type ReleaseRef =
	| RecordRef
	| { readonly kind: "version"; readonly version: string; readonly ref: string };

/** The values only a release has, as read. */
export function releaseValues(file: ReleaseFile): {
	readonly version: string | null;
	readonly releasedAt: string | null;
	readonly source: ReleaseSource | null;
	readonly tag: string | null;
	readonly url: string | null;
	readonly shipped: readonly string[];
	readonly rolledBackAt: string | null;
	readonly rollbackReason: string | null;
} {
	const v = file.values;
	const text = (key: string): string | null =>
		typeof v[key] === "string" ? (v[key] as string) : null;
	const given = v.source as { repository: string; commit: string } | undefined;
	return {
		version: text("version"),
		releasedAt: text("released_at"),
		source: given === undefined ? null : { repository: given.repository, commit: given.commit },
		tag: text("tag"),
		url: text("url"),
		shipped: Array.isArray(v.shipped) ? (v.shipped as string[]) : [],
		rolledBackAt: text("rolled_back_at"),
		rollbackReason: text("rollback_reason"),
	};
}

/**
 * Every release file of the project, checked on its own and against the others, by the number in its ID. Two files
 * with one version are each `release.duplicate_version`, and the version names neither (ADR 0031).
 */
export async function loadReleases(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<ReleaseFile[]>> {
	const loaded = await loadRecords(
		RELEASE,
		{
			list: (root) => content.listReleaseFiles(root),
			read: (root, name) => content.readReleaseFile(root, name),
		},
		project,
	);
	if (!loaded.ok) return loaded;
	const byVersion = new Map<string, ReleaseFile[]>();
	for (const file of loaded.value) {
		const version = releaseValues(file).version;
		if (version !== null) byVersion.set(version, [...(byVersion.get(version) ?? []), file]);
	}
	const extra = new Map<ReleaseFile, Diagnostic>();
	for (const [version, group] of byVersion) {
		if (group.length < 2) continue;
		for (const file of group) {
			const others = group
				.filter((other) => other !== file)
				.map((other) => other.fields.file)
				.join(", ");
			extra.set(file, {
				code: "release.duplicate_version",
				severity: "warning",
				message: `${others} ${group.length > 2 ? "have" : "has"} the same version, ${version}. Name these releases by ID or UID until one has a new version.`,
				...locate(file)("version"),
			});
		}
	}
	return success(
		loaded.value.map((file) => {
			const found = extra.get(file);
			return found === undefined
				? file
				: { ...file, diagnostics: sortDiagnostics([...file.diagnostics, found]) };
		}),
	);
}

/** The project's releases for a read that links issues to them: a folder that can't be read is a warning. */
export async function readReleasesForLinks(
	content: ContentReader,
	project: ProjectDetail,
): Promise<{
	readonly releases: Outcome<ReleaseFile[]>;
	readonly files: readonly ReleaseFile[];
	readonly warnings: readonly Diagnostic[];
}> {
	const releases = await loadReleases(content, project);
	if (releases.ok) return { releases, files: releases.value, warnings: [] };
	return {
		releases,
		files: [],
		warnings: [
			{ code: "releases.unreadable", severity: "warning", message: releases.error.message },
		],
	};
}

/** A release reference: a UID in any case, an ID (`release-4`, any case), else a version as written. */
export function parseReleaseRef(ref: string, field = "ref"): Outcome<ReleaseRef> {
	const text = typeof ref === "string" ? ref.trim() : "";
	if (text === "" || /[\r\n]/.test(text)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(ref)} is not a release reference: use its ID, such as release-1, its UID or its version.`,
			{ details: { field, ref } },
		);
	}
	if (UID_FORM.test(text.toLowerCase()) || /^release-[0-9]+$/i.test(text)) {
		return parseRecordRef(RELEASE, text, field);
	}
	return success({ kind: "version", version: text, ref });
}

/** The one release a reference names: a version two releases have names neither (`identity.ambiguous_id`). */
export function findRelease(
	files: readonly ReleaseFile[],
	wanted: ReleaseRef,
	project: ProjectDetail,
): Outcome<ReleaseFile> {
	if (wanted.kind !== "version") return findRecord(RELEASE, files, wanted, project);
	const matches = files.filter((file) => releaseValues(file).version === wanted.version);
	const [match] = matches;
	if (match === undefined) {
		return failure(
			"not_found.release",
			`No release in ${project.key ?? project.path} has the version ${wanted.version}.`,
			{
				hint: `Run \`${RELEASE.listCommand}\` to see the project's releases.`,
				details: { ref: wanted.ref },
			},
		);
	}
	if (matches.length > 1) {
		return failure(
			"identity.ambiguous_id",
			`${matches.length} release files have the version ${wanted.version}: ${matches.map((m) => m.fields.file).join(", ")}.`,
			{
				hint: "Name one by its ID or UID. To resolve it, give one of them a new version.",
				details: {
					ref: wanted.ref,
					candidates: matches.map(({ fields: { uid: u, id, title, file } }) => ({
						uid: u,
						id,
						title,
						file,
					})),
				},
			},
		);
	}
	return success(match);
}

/** The record reference a release reference comes to: a version as the UID (or ID) of the one release it names. */
export function asRecordRef(
	files: readonly ReleaseFile[],
	wanted: ReleaseRef,
	project: ProjectDetail,
): Outcome<RecordRef> {
	if (wanted.kind !== "version") return success(wanted);
	const found = findRelease(files, wanted, project);
	if (!found.ok) return found;
	const { fields, name } = found.value;
	if (fields.uid !== null) return success({ kind: "uid", uid: fields.uid, ref: wanted.ref });
	const id = fields.id ?? recordNameId(RELEASE, name);
	if (id === null) {
		return failure(
			"validation.failed",
			`${fields.file} has no readable uid or id, so it can't be named until the file is fixed.`,
			{ details: { file: fields.file, diagnostics: found.value.diagnostics } },
		);
	}
	return success({ kind: "id", id, ref: wanted.ref });
}

/**
 * The release an issue is to be planned for: a valid release of the project (ADR 0031) that is still `planned`.
 * One that shipped or rolled back takes no new issues (`release.wrong_status`): what it shipped is frozen.
 */
export function resolveReleaseTarget(
	files: readonly ReleaseFile[],
	wanted: ReleaseRef,
	project: ProjectDetail,
): Outcome<{ readonly file: ReleaseFile; readonly uid: string; readonly id: string }> {
	const ref = asRecordRef(files, wanted, project);
	if (!ref.ok) return ref;
	const found = resolveLinkTarget(RELEASE, files, ref.value, project);
	if (!found.ok) return found;
	const status = found.value.file.fields.status;
	if (status !== "planned") {
		const version = releaseValues(found.value.file).version ?? found.value.id;
		return failure(
			"release.wrong_status",
			`${version} (${found.value.id}) is ${status === "released" ? "released" : "rolled back"}: only a planned release takes issues, so nothing was written.`,
			{
				hint: `Plan the issue for a planned release; \`${RELEASE.listCommand}\` lists them.`,
				details: { ref: wanted.ref, status },
			},
		);
	}
	return found;
}

/** The release a file's values describe, with its state and its progress over the issues planned for it. */
export function releaseDetailOf(
	file: ReleaseFile,
	issues: readonly IssueFile[],
	states: readonly WorkflowState[],
): ReleaseDetail {
	const base = recordDetail(RELEASE, file, issues, states);
	const own = releaseValues(file);
	// Key order is the JSON order: the summary fields first, then the rest of the file.
	return {
		uid: base.uid,
		id: base.id,
		version: own.version,
		title: base.title,
		status: base.status,
		due: base.due,
		released_at: own.releasedAt,
		file: base.file,
		state: base.state,
		valid: base.valid,
		diagnostics: base.diagnostics,
		revision: base.revision,
		updated_at: base.updated_at,
		progress: base.progress,
		shipped_count: own.shipped.length,
		project_uid: base.project_uid,
		created_at: base.created_at,
		source: own.source,
		tag: own.tag,
		url: own.url,
		shipped: own.shipped,
		rolled_back_at: own.rolledBackAt,
		rollback_reason: own.rollbackReason,
		body: base.body,
	};
}

/** The issue's release as a link, with its ID, version, title and status; null when it has none. */
export function releaseLinkOf(
	files: readonly ReleaseFile[],
	wanted: string | null,
): ReleaseLink | null {
	if (wanted === null) return null;
	const found = files.find(({ fields }) => fields.uid === wanted);
	if (found === undefined) {
		return { uid: wanted, resolved: false, id: null, version: null, title: null, status: null };
	}
	return {
		uid: wanted,
		resolved: true,
		id: found.fields.id,
		version: releaseValues(found).version,
		title: found.fields.title,
		status: found.fields.status,
	};
}

/** Each release whose frozen `shipped` list holds the issue, by the number in its ID (ADR 0031). */
export function shippedInOf(files: readonly ReleaseFile[], issueUid: string | null): ShippedIn[] {
	if (issueUid === null) return [];
	return files.flatMap((file) => {
		const own = releaseValues(file);
		if (file.fields.uid === null || !own.shipped.includes(issueUid)) return [];
		return [
			{
				uid: file.fields.uid,
				id: file.fields.id,
				version: own.version,
				status: file.fields.status,
				released_at: own.releasedAt,
			},
		];
	});
}

/** The issues with `link.release_unresolved` where their `release_uid` names no release file (ADR 0031). */
export function withReleaseLinks(
	issues: readonly IssueFile[],
	releases: readonly ReleaseFile[],
): IssueFile[] {
	return withRecordLinks(RELEASE, issues, releases);
}
