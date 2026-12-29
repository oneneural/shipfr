import type {
	Diagnostic,
	DocRenameResult,
	Outcome,
	ProjectDetail,
	RenameDocInput,
} from "@shipfr/contracts";
import { checkActor } from "./archive-project.ts";
import { findDocument } from "./docs.ts";
import { refOf } from "./issues.ts";
import { interrupted, journaledWrite } from "./journal.ts";
import { documentBytes, limitExceeded } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type { DocumentMove } from "./ports.ts";
import { entryOf, viewProject } from "./project-view.ts";
import {
	type CarriedOut,
	carryOut,
	inPlaceTemp,
	type PlannedRename,
	planRename,
	type RenameEntryPlan,
	reportRename,
} from "./rename-plan.ts";
import { beforeFirstChange, decorate, withWriteLock } from "./worktree.ts";
import { checkProjectReadable, checkProjectWritable } from "./writable.ts";
import { type DocWritePorts, invalid } from "./write-docs.ts";

const DIGEST = /^sha256:[0-9a-f]{64}$/;

/**
 * Renames a document (ADR 0027) and rewrites every link to it: relative links and definitions, wiki links by path or
 * by a name that changes, issue `documents` entries, `superseded_by` paths, and the document's own relative links
 * when its folder changes. A dry run only plans. Applying plans again under the project lock and refuses the whole
 * rename, with nothing written, when the digest the caller saw differs (a file changed since), or when links in
 * read-only files would break without `allow_broken`.
 *
 * The rename's own journal entry begins first, holding where the document goes; then `to` is created, each referrer
 * rewritten and `from` removed, each step a journaled write of its own. Both paths exist until the last step, so every
 * link resolves throughout; a rename killed on the way is finished by the next write (`settleRename`).
 */
export async function renameDoc(
	ports: DocWritePorts,
	project: ProjectDetail,
	input: Omit<RenameDocInput, "scope">,
): Promise<Outcome<DocRenameResult>> {
	if (input.plan !== undefined && (typeof input.plan !== "string" || !DIGEST.test(input.plan))) {
		return invalid("`plan` is the digest a dry run gave: `sha256:` and 64 hex digits.", "plan", {
			plan: input.plan,
		});
	}
	for (const flag of ["dry_run", "allow_broken"] as const) {
		if (input[flag] !== undefined && typeof input[flag] !== "boolean") {
			return invalid(`\`${flag}\` is true or false.`, flag, {});
		}
	}
	if (input.dry_run === true && input.plan !== undefined) {
		return invalid("A dry run makes a plan; give `plan` only to apply one.", "plan", {});
	}
	const actor = checkActor(input.actor);
	if (!actor.ok) return actor;
	const asked = { from: input.from, to: input.to };

	if (input.dry_run === true) {
		const current = await viewProject(ports.content, entryOf(project));
		const readable = checkProjectReadable(current);
		if (!readable.ok) return readable;
		const planned = await planRename(ports.content, current, asked);
		if (!planned.ok) return planned;
		// Its links can grow as they are written from the new place: the write would refuse a file over the limit.
		const { moved, inPlace, plan } = planned.value;
		const size = moved?.bytes?.length ?? 0;
		const max = documentBytes(ports.content);
		if (!inPlace && size > max) {
			return limitExceeded("document_bytes", max, size, plan.to, plan.to);
		}
		return success({
			project: refOf(current),
			change: "planned",
			plan,
			document: null,
		});
	}

	return withWriteLock(ports, project, async (gate) => {
		const written = await journaledWrite<DocRenameResult>(
			ports,
			project,
			"doc.rename",
			null,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const planned = await planRename(ports.content, current, asked);
				if (!planned.ok) return planned;
				const { plan, moved, toMount, fromRevision } = planned.value;
				if (input.plan !== undefined && input.plan !== plan.digest) {
					return failure(
						"conflict.stale_revision",
						`A file the rename of ${plan.from} touches changed since the plan was made, so nothing was written.`,
						{
							hint: "Plan it again with `--dry-run`, check the plan, and apply that one.",
							details: { expected_digest: input.plan, digest: plan.digest, plan },
						},
					);
				}
				if (plan.will_break.length > 0 && input.allow_broken !== true) {
					const [first] = plan.will_break;
					return invalid(
						`${plan.will_break.length === 1 ? "A link" : `${plan.will_break.length} links`} to ${plan.from} can't be updated (${first?.path} line ${first?.line}: ${first?.why}), so nothing was written.`,
						"will_break",
						{
							hint: "Fix them by hand, or rename anyway with `allow_broken` and they will lead nowhere.",
							will_break: plan.will_break,
						},
					);
				}
				// A write to one of its files that stopped mid-way and found it changed: say so, as that write would.
				const paths = new Set(plan.files.map((file) => file.path));
				const block = session.blocked.find(
					(entry) =>
						paths.has(entry.file) ||
						paths.has(`.shipfr/issues/${entry.file}`) ||
						entry.file === plan.to,
				);
				if (block !== undefined) {
					if (block.operation === "doc.rename" && block.file === plan.from) {
						// An earlier rename of it that could not finish: this plan is made from the files as they are now.
						await ports.runtime.dropWrite(block.id);
					} else {
						return interrupted(block.file, block.file, block.currentRevision, block);
					}
				}
				if (moved === null) return failure("internal", `${plan.from} has no plan to move it.`);
				if (planned.value.inPlace) {
					const renamed = await renameInPlace(ports, current, planned.value, actor.value);
					if (!renamed.ok) return renamed;
					const shown = await findDocument(ports.content, current, plan.to);
					const result: DocRenameResult = {
						project: refOf(current),
						change: "renamed",
						plan,
						document: shown.kind === "found" ? shown.document : null,
					};
					return renamed.value.length === 0 ? success(result) : success(result, renamed.value);
				}

				const entryPlan: RenameEntryPlan = { to: plan.to };
				await beforeFirstChange(ports.locks, current.uid);
				const own = await ports.runtime.beginWrite({
					projectUid: current.uid,
					operation: "doc.rename",
					key: null,
					issueUid: null,
					issueId: null,
					file: plan.from,
					expectedRevision: fromRevision,
					newRevision: moved.plan.new_revision ?? moved.plan.revision,
					temps: [],
					planned: entryPlan,
					startedAt: ports.clock.now().toISOString(),
				});
				const endOwn = (): Promise<void> =>
					ports.runtime.endWrite(own, { key: null, receipt: null }, ports.clock.now());
				const created = await ports.content.createDocument(
					current.path,
					{ mount: toMount.path, path: plan.to },
					{ bytes: moved.bytes ?? new Uint8Array() },
					session.attempt({
						issueUid: null,
						issueId: null,
						expectedRevision: null,
						operation: "doc.create",
						// A rename moves the document's text: a secret it held is not new (ADR 0033).
						held: moved.bytes ?? null,
					}),
				);
				if (created.kind !== "created") {
					await session.discard();
					await endOwn();
					switch (created.kind) {
						case "exists":
							return failure(
								"conflict.document_exists",
								`${plan.to} already exists, so ${plan.from} was not renamed and nothing was written.`,
								{
									hint: "Choose another path, or move that file away first.",
									details: { path: plan.to },
								},
							);
						case "too_large":
							return limitExceeded("document_bytes", created.max, created.size, plan.to, plan.to);
						case "refused":
							return invalid(
								`${plan.to} can't be created: ${
									created.reason === "not_folder"
										? "a file stands where one of its folders must be"
										: "a folder on its way leads out of its mount through a symbolic link"
								}. Nothing was written.`,
								created.reason,
								{ path: plan.to },
							);
					}
				}
				session.wrote();
				await session.finish();
				const done = await carryOut(ports, current, planned.value);
				await endOwn();

				const warnings = await reportRename(ports, current, planned.value, done, {
					revision: created.revision,
					actor: actor.value,
				});
				const shown = await findDocument(ports.content, current, plan.to);
				const result: DocRenameResult = {
					project: refOf(current),
					change: "renamed",
					plan,
					document: shown.kind === "found" ? shown.document : null,
				};
				return warnings.length === 0 ? success(result) : success(result, warnings);
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/**
 * A case-only rename on a volume that finds a name under another case (ADR 0027): `from` and `to` are one file, so
 * creating `to` would find it there and removing `from` would remove it. The document is moved in place instead, in
 * two moves through a hidden name of its own in the folder (a volume such as Linux's casefold ignores a rename to the
 * same name in another case), under the rename's own journal entry, which names that hidden name, so a rename killed
 * between them is finished by the next write (`settleRename`). Then its own links, if a move changes them, and every
 * referrer are written as in any rename; `from` is never removed. Answers the warnings to give.
 */
async function renameInPlace(
	ports: DocWritePorts,
	project: ProjectDetail,
	planned: PlannedRename,
	actor: string | null,
): Promise<Outcome<Diagnostic[]>> {
	const { plan, fromMount, toMount, fromRevision, moved } = planned;
	const temp = inPlaceTemp(plan.from, fromRevision);
	const entryPlan: RenameEntryPlan = { to: plan.to, temp };
	await beforeFirstChange(ports.locks, project.uid);
	const own = await ports.runtime.beginWrite({
		projectUid: project.uid,
		operation: "doc.rename",
		key: null,
		issueUid: null,
		issueId: null,
		file: plan.from,
		expectedRevision: fromRevision,
		newRevision: moved?.plan.new_revision ?? fromRevision,
		temps: [],
		planned: entryPlan,
		startedAt: ports.clock.now().toISOString(),
	});
	const endOwn = (): Promise<void> =>
		ports.runtime.endWrite(own, { key: null, receipt: null }, ports.clock.now());
	const aside = await ports.content.moveDocument(
		project.path,
		{ mount: fromMount.path, path: plan.from },
		temp,
		fromRevision,
	);
	if (aside.kind !== "moved") {
		await endOwn();
		return notMoved(plan.from, temp, aside);
	}
	const placed = await ports.content.moveDocument(
		project.path,
		{ mount: toMount.path, path: temp },
		plan.to,
		fromRevision,
	);
	if (placed.kind !== "moved") {
		// Put back under its old name; if even that fails, the entry stays open and the next write settles it.
		const back = await ports.content.moveDocument(
			project.path,
			{ mount: fromMount.path, path: temp },
			plan.from,
			fromRevision,
		);
		if (back.kind === "moved") await endOwn();
		return notMoved(plan.from, plan.to, placed);
	}
	// Its own links, when the new name changes them, are written at `to` like a referrer's.
	const self =
		moved !== null && moved.plan.new_revision !== null && moved.plan.new_revision !== fromRevision
			? [
					{
						...moved,
						mount: toMount,
						plan: { ...moved.plan, path: plan.to, action: "edit" as const },
					},
				]
			: [];
	const done: CarriedOut = await carryOut(ports, project, {
		...planned,
		referrers: [...self, ...planned.referrers],
	});
	await endOwn();
	const written = done.documents.find((document) => document.path === plan.to);
	return success(
		await reportRename(
			ports,
			project,
			planned,
			{ ...done, documents: done.documents.filter((document) => document.path !== plan.to) },
			{ revision: written?.revision ?? fromRevision, actor },
		),
	);
}

/** Why a case-only rename's move didn't happen; nothing was written. */
function notMoved(
	from: string,
	to: string,
	move: Exclude<DocumentMove, { kind: "moved" }>,
): Outcome<never> {
	switch (move.kind) {
		case "stale":
			return failure(
				"conflict.stale_revision",
				`${from} changed while it was renamed, so it was not renamed and nothing was written.`,
				{
					hint: "Rename it again.",
					details: { path: from, current_revision: move.currentRevision },
				},
			);
		case "missing":
			return failure("not_found.document", `${from} is gone, so it was not renamed.`, {
				details: { path: from, reason: "missing" },
			});
		case "exists":
			return failure(
				"conflict.document_exists",
				`${to} already exists, so ${from} was not renamed and nothing was written.`,
				{ hint: "Choose another path, or move that file away first.", details: { path: to } },
			);
	}
}
