import type {
	DocRenamePlan,
	DocRenameResult,
	Outcome,
	ProjectDetail,
	RenameDocInput,
} from "@shipfr/contracts";
import { wikiNameKey } from "@shipfr/markdown";
import { checkActor } from "./archive-project.ts";
import { findDocument } from "./docs.ts";
import { publish } from "./events.ts";
import { refOf } from "./issues.ts";
import { interrupted, journaledWrite } from "./journal.ts";
import { failure, success } from "./outcome.ts";
import { entryOf, viewProject } from "./project-view.ts";
import { carryOut, planRename, type RenameEntryPlan } from "./rename-plan.ts";
import { decorate, gateWrite } from "./worktree.ts";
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
		return success({
			project: refOf(current),
			change: "planned",
			plan: planned.value.plan,
			document: null,
		});
	}

	return ports.locks.withProjectLock(project.uid, async () => {
		const gate = await gateWrite(ports, project);
		if (!gate.ok) return gate;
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
				const { plan, moved, fromMount, toMount, fromRevision } = planned.value;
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

				const entryPlan: RenameEntryPlan = { to: plan.to };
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
							return failure(
								"invalid_input",
								`${plan.to} would be larger than the size limit, so nothing was written.`,
								{ details: { reason: "too_large", path: plan.to, size: created.size } },
							);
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

				const project_ = { uid: current.uid, key: current.key, path: current.path };
				const by = actor.value === null ? {} : { actor: actor.value };
				publish(ports.events, {
					kind: "document.changed",
					origin: "shipfr",
					project: project_,
					issue: null,
					// The old path only when it went: a rename that kept it (a file changed meanwhile) is a new document.
					document: {
						path: plan.to,
						mount: toMount.key,
						previous_path: done.removed ? plan.from : null,
					},
					revision: created.revision,
					fields: null,
					...by,
				});
				for (const document of done.documents) {
					const mount = planned.value.referrers.find(
						(file) => file.plan.path === document.path,
					)?.mount;
					publish(ports.events, {
						kind: "document.changed",
						origin: "shipfr",
						project: project_,
						issue: null,
						document: {
							path: document.path,
							mount: mount?.key ?? fromMount.key,
							previous_path: null,
						},
						revision: document.revision,
						fields: null,
						...by,
					});
				}
				for (const issue of done.issues) {
					if (issue.uid === null) continue;
					publish(ports.events, {
						kind: "issue.edited",
						origin: "shipfr",
						project: project_,
						issue: { uid: issue.uid, id: issue.id, file: issue.name, previous_file: null },
						revision: issue.revision,
						fields: issue.edited.filter((key) => key === "documents" || key === "body") as (
							| "documents"
							| "body"
						)[],
						...by,
					});
				}

				const shown = await findDocument(ports.content, current, plan.to);
				const recordId = shown.kind === "found" ? shown.document.id : null;
				const warnings = done.skipped.map((skip) => ({
					code: "document.rename_incomplete" as const,
					severity: "warning" as const,
					message: incomplete(plan, skip, done.removed, recordId),
				}));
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
 * What a skipped step of a rename left (ADR 0027), for its `document.rename_incomplete` warning: a referrer whose links
 * now lead nowhere (or still to `from`, when it was kept), or `from` kept beside `to`, naming what then names both:
 * a shared file name, or the moved document's record ID `id`.
 */
function incomplete(
	plan: DocRenamePlan,
	skip: { readonly path: string; readonly why: string },
	removed: boolean,
	id: string | null,
): string {
	if (skip.path !== plan.from) {
		return removed
			? `${skip.path} still links ${plan.from}: ${skip.why}. Those links lead nowhere now; \`shipfr doc links --problems\` lists them.`
			: `${skip.path} still links ${plan.from}: ${skip.why}. ${plan.from} was kept, so they still lead to it.`;
	}
	const name = plan.to.slice(plan.to.lastIndexOf("/") + 1).replace(/\.(md|markdown)$/i, "");
	const both = [
		wikiNameKey(plan.from) === wikiNameKey(plan.to)
			? `a wiki link by its name ([[${name}]])`
			: null,
		id === null ? null : `its record ID ${id}`,
	].filter((part): part is string => part !== null);
	return `${plan.from} was kept: ${skip.why}. It and ${plan.to} both exist now${
		both.length === 0 ? "" : `, so ${both.join(" and ")} ${both.length > 1 ? "name" : "names"} both`
	}: compare them and remove one.`;
}
