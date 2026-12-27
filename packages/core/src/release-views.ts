import type {
	IssueSummary,
	Outcome,
	ProjectDetail,
	ReleaseChangelog,
	ReleaseCreate,
	ReleaseDetail,
	ReleaseList,
	ReleaseNotes,
	ReleaseShow,
	ShippedIssue,
} from "@shipfr/contracts";
import { RELEASES_FOLDER } from "@shipfr/contracts";
import { diffLines } from "@shipfr/markdown";
import { summarizeIssue } from "./issue-view.ts";
import { loadProjectIssues, refOf } from "./issues.ts";
import { compareStatus, statusOrder } from "./milestones.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader } from "./ports.ts";
import { changelogMarkdown, changelogReleases, regeneratedNotes } from "./release-notes.ts";
import {
	findRelease,
	loadReleases,
	parseReleaseRef,
	type ReleaseFile,
	releaseDetailOf,
} from "./releases.ts";
import { statesOf } from "./workflow.ts";

// The release reads (ADR 0031): the release files with the project's issues, whose progress they derive.

/** The project's releases, each with its progress over the issues planned for it (ADR 0031). */
export async function listReleases(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<ReleaseList>> {
	const read = await readWithIssues(content, project);
	if (!read.ok) return read;
	const shown = read.value.releases.map((file) => {
		const {
			body: _body,
			project_uid: _p,
			created_at: _c,
			source: _s,
			tag: _t,
			url: _u,
			shipped: _shipped,
			rolled_back_at: _r,
			rollback_reason: _reason,
			...summary
		} = read.value.detail(file);
		return summary;
	});
	return success({
		project: refOf(project),
		releases: shown,
		total: shown.length,
		states: read.value.states,
	});
}

/**
 * One release by ID, UID or version: the issues planned for it by state in workflow order, then readable ID, and the
 * issues its file froze as shipped, in the file's order, each read as it is now (ADR 0031).
 */
export async function showRelease(
	content: ContentReader,
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<ReleaseShow>> {
	const wanted = parseReleaseRef(ref);
	if (!wanted.ok) return wanted;
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const releases = await loadReleases(content, project);
	if (!releases.ok) return releases;
	const found = findRelease(releases.value, wanted.value, project);
	if (!found.ok) return found;
	const states = statesOf(issues.value.workflow);
	const release = releaseDetailOf(found.value, issues.value.files, states);
	const mine =
		release.uid === null
			? []
			: issues.value.files.filter(({ detail }) => detail.release_uid === release.uid);
	// A stable sort: within a state, the files keep their readable-ID order.
	const ordered: IssueSummary[] = mine
		.map(({ detail }) => summarizeIssue(detail))
		.sort(
			(a, b) =>
				statusOrder(a.status, states) - statusOrder(b.status, states) ||
				compareStatus(a.status, b.status),
		);
	const byUid = new Map(
		issues.value.files.flatMap(({ detail }) =>
			detail.uid === null ? [] : [[detail.uid, detail] as const],
		),
	);
	const shipped: ShippedIssue[] = release.shipped.map((uid) => {
		const detail = byUid.get(uid);
		return { uid, issue: detail === undefined ? null : summarizeIssue(detail) };
	});
	return success({ project: refOf(project), release, issues: ordered, shipped, states });
}

/**
 * A release's notes (ADR 0031): the body as written and, once it shipped, the notes regenerated from its frozen
 * `shipped` list with the line diff between them, the preview `regenerate_notes` replaces the body with.
 */
export async function releaseNotes(
	content: ContentReader,
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<ReleaseNotes>> {
	const wanted = parseReleaseRef(ref);
	if (!wanted.ok) return wanted;
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const releases = await loadReleases(content, project);
	if (!releases.ok) return releases;
	const found = findRelease(releases.value, wanted.value, project);
	if (!found.ok) return found;
	const release = releaseDetailOf(found.value, issues.value.files, statesOf(issues.value.workflow));
	const notes = release.body ?? "";
	const generated =
		(release.status === "released" || release.status === "rolled_back") &&
		release.shipped.length > 0
			? regeneratedNotes(
					release.shipped,
					issues.value.files.map(({ detail }) => detail),
				)
			: null;
	return success({
		project: refOf(project),
		release,
		notes,
		generated,
		diff: generated === null ? [] : diffLines(notes.split("\n"), generated.split("\n")),
	});
}

/** The project's changelog (ADR 0031): its released and rolled-back releases, newest first, as Markdown. */
export async function releaseChangelog(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<ReleaseChangelog>> {
	const read = await readWithIssues(content, project);
	if (!read.ok) return read;
	const details = read.value.releases.map((file) => read.value.detail(file));
	return success({
		project: refOf(project),
		markdown: changelogMarkdown(details),
		releases: changelogReleases(details).map(({ uid, id, version, status, released_at }) => ({
			uid,
			id,
			version,
			status,
			released_at,
		})),
	});
}

/** The project's release files and issues, read together, and a release's detail over them. */
export async function readWithIssues(
	content: ContentReader,
	project: ProjectDetail,
): Promise<
	Outcome<{
		readonly releases: readonly ReleaseFile[];
		readonly states: ReturnType<typeof statesOf>;
		readonly detail: (file: ReleaseFile) => ReleaseDetail;
	}>
> {
	const issues = await loadProjectIssues(content, project);
	if (!issues.ok) return issues;
	const releases = await loadReleases(content, project);
	if (!releases.ok) return releases;
	const states = statesOf(issues.value.workflow);
	return success({
		releases: releases.value,
		states,
		detail: (file) => releaseDetailOf(file, issues.value.files, states),
	});
}

/** A new release read back as `release show` reads it, for `release create` and its receipt. */
export async function createdRelease(
	content: ContentReader,
	project: ProjectDetail,
	name: string,
): Promise<Outcome<ReleaseCreate>> {
	const read = await readWithIssues(content, project);
	if (!read.ok) return read;
	const created = read.value.releases.find((file) => file.name === name);
	if (created === undefined) {
		return failure(
			"not_found.release",
			`${RELEASES_FOLDER}/${name} was removed just after ShipFR created it.`,
			{ details: { file: `${RELEASES_FOLDER}/${name}` } },
		);
	}
	return success({ project: refOf(project), release: read.value.detail(created) });
}
