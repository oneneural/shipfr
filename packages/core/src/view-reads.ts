import {
	type Outcome,
	type ProjectDetail,
	VIEWS_FOLDER,
	type ViewList,
	type ViewSave,
	type ViewShow,
} from "@shipfr/contracts";
import { refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import { findRecord } from "./planning-records.ts";
import type { ContentReader } from "./ports.ts";
import { loadViews, parseViewRef, VIEW, viewDetailOf } from "./views.ts";

// The saved view reads (ADR 0031): the view files alone; a view names no issue, so no issue is read.

/** The project's saved views, by the number in their IDs. */
export async function listViews(
	content: ContentReader,
	project: ProjectDetail,
): Promise<Outcome<ViewList>> {
	const views = await loadViews(content, project);
	if (!views.ok) return views;
	const shown = views.value.map((file) => {
		const { body: _body, project_uid: _p, created_at: _c, ...summary } = viewDetailOf(file);
		return summary;
	});
	return success({ project: refOf(project), views: shown, total: shown.length });
}

/** One saved view by ID or UID. */
export async function showView(
	content: ContentReader,
	project: ProjectDetail,
	ref: string,
): Promise<Outcome<ViewShow>> {
	const wanted = parseViewRef(ref);
	if (!wanted.ok) return wanted;
	const views = await loadViews(content, project);
	if (!views.ok) return views;
	const found = findRecord(VIEW, views.value, wanted.value, project);
	if (!found.ok) return found;
	return success({ project: refOf(project), view: viewDetailOf(found.value) });
}

/** A new view read back as `view show` reads it, for `view save` and its receipt. */
export async function createdView(
	content: ContentReader,
	project: ProjectDetail,
	name: string,
): Promise<Outcome<ViewSave>> {
	const views = await loadViews(content, project);
	if (!views.ok) return views;
	const created = views.value.find((file) => file.name === name);
	if (created === undefined) {
		return failure(
			"not_found.view",
			`${VIEWS_FOLDER}/${name} was removed just after ShipFR created it.`,
			{ details: { file: `${VIEWS_FOLDER}/${name}` } },
		);
	}
	return success({ project: refOf(project), view: viewDetailOf(created) });
}
