import type {
	Diagnostic,
	IndexProjectView,
	IndexRebuild,
	IndexStatus,
	Outcome,
	ProjectDetail,
} from "@shipfr/contracts";
import {
	type CurrentFiles,
	countKeys,
	currentFiles,
	type IndexPorts,
	outOfDate,
	updateOf,
} from "./index-files.ts";
import { refOf } from "./issues.ts";
import { success } from "./outcome.ts";
import type { Clock, IndexUpdate } from "./ports.ts";
import { noteWarning } from "./search.ts";
import { UnreadFiles } from "./unread.ts";

/**
 * How current the index is for each project (`index status`, SHIP-69). A read: the index is only inspected, never
 * created, changed or repaired, and the files' stamps are compared without opening them (SHIP-45).
 */
export async function indexStatus(
	ports: IndexPorts,
	projects: readonly ProjectDetail[],
): Promise<Outcome<IndexStatus>> {
	const inspection = await ports.index.inspect();
	const views: IndexProjectView[] = [];
	for (const project of projects) {
		const stored = inspection.projects.get(project.uid);
		const counts = countKeys(stored?.stamps.keys() ?? []);
		const base = { project: refOf(project), ...counts, indexed_at: stored?.indexedAt ?? null };
		const files: CurrentFiles = await currentFiles(ports.content, project);
		if (files.kind !== "listed" || project.state === "missing") {
			views.push({ ...base, state: "unavailable", out_of_date: 0 });
			continue;
		}
		const differ = outOfDate(files, stored?.stamps ?? new Map(), ports.index.version);
		const state = stored === undefined ? "empty" : differ === 0 ? "fresh" : "stale";
		views.push({ ...base, state, out_of_date: differ });
	}
	return success({ file: inspection.file, fts5: inspection.fts5, projects: views });
}

/**
 * Empties the index, or one project's part, and builds it again from the files (`index rebuild`, SHIP-69). It writes
 * only the index; a file there that isn't ShipFR's index is refused, not replaced (`store.index_unavailable`).
 */
export async function rebuildIndex(
	ports: IndexPorts & { readonly clock: Clock },
	projects: readonly ProjectDetail[],
	only: boolean,
): Promise<Outcome<IndexRebuild>> {
	const started = ports.clock.now().getTime();
	const session = await ports.index.open({ rebuild: true });
	const indexedAt = ports.clock.now().toISOString();
	const updates: IndexUpdate[] = [];
	const built: ProjectDetail[] = [];
	const warnings: Diagnostic[] = [];
	for (const project of projects) {
		const files = await currentFiles(ports.content, project);
		if (files.kind !== "listed" || project.state === "missing") continue;
		const unread = new UnreadFiles();
		updates.push(
			await updateOf(project.uid, files, new Map(), indexedAt, ports.index.version, unread),
		);
		warnings.push(...unread.warnings(project));
		built.push(project);
	}
	await session.commit({
		clear: only ? projects.map((project) => project.uid) : "all",
		updates,
	});
	const counted = await Promise.all(
		built.map(async (project) => ({
			project: refOf(project),
			...(await session.count(project.uid)),
		})),
	);
	const inspection = await ports.index.inspect();
	return success(
		{
			file: inspection.file,
			index: session.mode,
			projects: counted,
			took_ms: Math.max(0, ports.clock.now().getTime() - started),
		},
		[...session.notes.map(noteWarning), ...warnings],
	);
}
