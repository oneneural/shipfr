import type {
	DocMount,
	DocMountResult,
	MountDocsInput,
	Outcome,
	ProjectDetail,
	UnmountDocsInput,
} from "@shipfr/contracts";
import { checkPathForm, isMarkdownName, isWithin, joinPath } from "./doc-paths.ts";
import { parseExpectedRevision, short } from "./edit-issue.ts";
import { publish } from "./events.ts";
import { exclusionsOf, isDefaultExcluded, patternProblem } from "./exclusions.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { refOf } from "./issues.ts";
import { interrupted, isDescriptorWrite, journaledWrite } from "./journal.ts";
import { isMountKey } from "./mounts.ts";
import { failure, success } from "./outcome.ts";
import type {
	Clock,
	ContentStore,
	DescriptorListEdit,
	EventSink,
	GitReader,
	InterruptedWrite,
	ProjectLocks,
	Registry,
	RuntimeStore,
} from "./ports.ts";
import { DESCRIPTOR_FILE, entryOf, viewProject } from "./project-view.ts";
import { decorate, withWriteLock } from "./worktree.ts";
import { checkProjectWritable } from "./writable.ts";

interface MountPorts {
	readonly content: ContentStore;
	readonly registry: Registry;
	readonly git: GitReader;
	readonly locks: ProjectLocks;
	readonly clock: Clock;
	readonly runtime: RuntimeStore;
	readonly events?: EventSink;
}

const KEY_HINT =
	"Pass a key with `--key`: 2 to 32 lowercase letters, digits and hyphens, starting with a letter.";
/** An unmount takes the key as its argument and has no `--key`. */
const UNMOUNT_HINT =
	"Run `shipfr doc unmount <key>` with the mount's key, as `shipfr doc list` shows it.";

/**
 * Adds a mount to the descriptor's `documentation` list (ADR 0010, SHIP-28), as one source-preserving write: under
 * the project lock, with the branch gate, the write journal, an optional idempotency key and expected revision, as
 * `issue edit` is. The mount must be a folder, `.` or a Markdown file inside the project root, outside the default
 * exclusions, overlapping no other mount; its landing page must be one of its documents. Nothing under the mount
 * is read beyond what those checks need, and nothing there is written.
 */
export async function mountDocs(
	ports: MountPorts,
	project: ProjectDetail,
	input: Omit<MountDocsInput, "scope">,
): Promise<Outcome<DocMountResult>> {
	const form = checkPathForm(input.path, { root: true });
	if (!form.ok) {
		return invalid(`${JSON.stringify(input.path)} can't be mounted: ${form.why}.`, "path_form", {
			hint: "Give the folder or file relative to the project root, with `/` between folders (`.` for the root).",
			path: input.path,
		});
	}
	const path = form.path;
	if (isDefaultExcluded(path)) {
		return invalid(
			`${path} can't be mounted: it is inside \`.shipfr\`, a hidden folder or \`node_modules\`.`,
			"excluded",
			{
				path,
			},
		);
	}
	let key: string;
	if (input.key !== undefined) {
		if (!isMountKey(input.key)) {
			return invalid(`${JSON.stringify(input.key)} is not a mount key.`, "key", {
				hint: KEY_HINT,
				key: input.key,
			});
		}
		key = input.key;
	} else {
		const derived = keyFor(path);
		if (derived === null) {
			return invalid(`No mount key can be made from ${path}.`, "key", { hint: KEY_HINT, path });
		}
		key = derived;
	}
	const exclude: string[] = [];
	for (const pattern of input.exclude ?? []) {
		const problem = patternProblem(pattern);
		if (problem !== null) {
			return invalid(
				`${JSON.stringify(pattern)} is not an exclusion pattern: ${problem}.`,
				"exclude",
				{
					hint: "Give a path relative to the mount; `*` and `?` match within a folder name, `**` any folders.",
					pattern,
				},
			);
		}
		exclude.push(pattern.normalize("NFC"));
	}
	let landing: string | null = null;
	if (input.landing !== undefined) {
		const landingForm = checkPathForm(input.landing);
		if (!landingForm.ok || !isMarkdownName(landingForm.path)) {
			return invalid(
				`${JSON.stringify(input.landing)} is not a landing page: ${landingForm.ok ? "it is not a .md or .markdown file" : landingForm.why}.`,
				"landing",
				{ hint: "Give a document of the mount, relative to the mount.", landing: input.landing },
			);
		}
		landing = landingForm.path;
	}
	const mount: DocMount = { key, path, exclude, landing };
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const idempotency = parseIdempotencyKey(input.idempotency_key);
	if (!idempotency.ok) return idempotency;
	const { idempotency_key: _key, ...submitted } = input;
	const keyed =
		idempotency.value === null
			? null
			: {
					key: idempotency.value,
					operation: "doc.mount" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: idempotency.value },
				};

	return descriptorWrite(ports, project, "doc.mount", keyed, expected.value, async (current) => {
		const existing = current.documentation.find(
			(other) => other.key === key || isWithin(other.path, path) || isWithin(path, other.path),
		);
		if (existing !== undefined) {
			const why =
				existing.key === key
					? `the key \`${key}\` is already mounted`
					: existing.path === path
						? `${path} is already mounted`
						: `it overlaps mount \`${existing.key}\` (${existing.path})`;
			return failure("conflict.mount_exists", `${path} can't be mounted as \`${key}\`: ${why}.`, {
				hint:
					existing.key === key && existing.path !== path
						? "Pass another key with `--key`."
						: `Unmount \`${existing.key}\` first with \`shipfr doc unmount ${existing.key}\`, or mount another folder.`,
				details: { key: existing.key, path: existing.path },
			});
		}
		const held = await ports.content.inspectMount(current.path, path);
		if (held.kind === "outside_root") {
			return invalid(
				`${path} can't be mounted: it leads out of the project root through a symbolic link.`,
				"outside_root",
				{ path },
			);
		}
		if (held.kind === "missing") {
			return invalid(
				`${path} can't be mounted: there is no such folder or file in the project.`,
				"missing",
				{
					hint: "Give the path relative to the project root.",
					path,
				},
			);
		}
		if (held.kind === "file" && !isMarkdownName(path)) {
			return invalid(
				`${path} can't be mounted: it is a file, and not a .md or .markdown one.`,
				"not_markdown",
				{ path },
			);
		}
		if (landing !== null) {
			const problem =
				held.kind === "file"
					? "a file mount has no landing page"
					: exclusionsOf(exclude).excludes(landing)
						? "the mount's exclusions leave it out"
						: (
									await ports.content.locateDocument(
										current.path,
										path,
										joinPath(path, landing),
										(rel) => exclusionsOf(exclude).excludes(rel),
									)
								).kind !== "found"
							? "there is no such file in the mount"
							: null;
			if (problem !== null) {
				return invalid(`${landing} can't be the landing page of ${path}: ${problem}.`, "landing", {
					landing,
				});
			}
		}
		const item: Record<string, string | readonly string[]> = { key, path };
		if (exclude.length > 0) item.exclude = exclude;
		if (landing !== null) item.landing = landing;
		return { edit: { key: "documentation", append: item }, mount, change: "mounted" };
	});
}

/**
 * Removes a mount, by key, from the descriptor's `documentation` list: its item's lines go, nothing else. With the
 * last mount the key's own line goes too, so the descriptor reads as if docs were never mounted (SHIP-305.1).
 */
export async function unmountDocs(
	ports: MountPorts,
	project: ProjectDetail,
	input: Omit<UnmountDocsInput, "scope">,
): Promise<Outcome<DocMountResult>> {
	if (typeof input.key !== "string" || !isMountKey(input.key)) {
		return invalid(`${JSON.stringify(input.key)} is not a mount key.`, "key", {
			hint: UNMOUNT_HINT,
			key: input.key,
		});
	}
	const { key } = input;
	const expected = parseExpectedRevision(input.expected_revision);
	if (!expected.ok) return expected;
	const idempotency = parseIdempotencyKey(input.idempotency_key);
	if (!idempotency.ok) return idempotency;
	const { idempotency_key: _key, ...submitted } = input;
	const keyed =
		idempotency.value === null
			? null
			: {
					key: idempotency.value,
					operation: "doc.unmount" as const,
					projectUid: project.uid,
					input: { ...submitted, idempotency_key: idempotency.value },
				};

	return descriptorWrite(ports, project, "doc.unmount", keyed, expected.value, async (current) => {
		const read = await ports.content.readDescriptor(current.path);
		const list =
			read.kind === "read" && read.source.ok ? read.source.data.documentation : undefined;
		const items: readonly unknown[] = Array.isArray(list) ? list : [];
		const index = items.findIndex(
			(item) =>
				typeof item === "object" && item !== null && (item as Record<string, unknown>).key === key,
		);
		if (index === -1) {
			const keys = current.documentation.map((mount) => mount.key);
			return failure("not_found.mount", `${current.key ?? current.path} has no mount \`${key}\`.`, {
				hint:
					keys.length === 0
						? "Nothing is mounted."
						: `Its mounts are ${keys.map((k) => `\`${k}\``).join(", ")}.`,
				details: { key, mounts: keys },
			});
		}
		const raw = items[index] as Record<string, unknown>;
		const mount = current.documentation.find((m) => m.key === key) ?? {
			key,
			path: typeof raw.path === "string" ? raw.path : "",
			exclude: [],
			landing: null,
		};
		return {
			edit: { key: "documentation", removeAt: index, removeKeyWhenEmpty: true },
			mount,
			change: "unmounted",
		};
	});
}

/** What a mount or unmount decided to write, or why it writes nothing. */
interface Decided {
	readonly edit: Omit<DescriptorListEdit, "expectedRevision">;
	readonly mount: DocMount;
	readonly change: DocMountResult["change"];
}

/**
 * The write both commands share: under the project lock, the branch gate and the write journal, it reads the
 * project again, refuses a descriptor ShipFR must not write, deals with an interrupted descriptor write, checks the
 * expected revision, asks `decide`, splices the edit, and publishes `project.edited`.
 */
function descriptorWrite(
	ports: MountPorts,
	project: ProjectDetail,
	operation: "doc.mount" | "doc.unmount",
	keyed: Parameters<typeof journaledWrite>[3],
	expected: string | null,
	decide: (current: ProjectDetail) => Promise<Decided | Outcome<never>>,
): Promise<Outcome<DocMountResult>> {
	return withWriteLock(ports, project, async (gate) => {
		const written = await journaledWrite<DocMountResult>(
			ports,
			project,
			operation,
			keyed,
			async (session) => {
				const current = await viewProject(ports.content, entryOf(project));
				const writable = checkProjectWritable(current);
				if (!writable.ok) return writable;
				const revision = current.descriptor.revision;
				if (revision === null) {
					return failure(
						"not_found.project",
						`${DESCRIPTOR_FILE} at ${current.path} can't be read.`,
						{
							details: { uid: current.uid, path: current.path },
						},
					);
				}
				const shown = current.key ?? current.path;

				// A descriptor write that stopped mid-way and found the file changed: go on only from the file as it is now.
				const blocks = session.blocked.filter((entry) => isDescriptorWrite(entry));
				if (blocks.length > 0) {
					if (expected === null || !revision.startsWith(expected)) {
						return interrupted(shown, DESCRIPTOR_FILE, revision, blocks[0] as InterruptedWrite);
					}
					for (const entry of blocks) await ports.runtime.dropWrite(entry.id);
				}
				if (expected !== null && !revision.startsWith(expected))
					return stale(current, expected, revision);

				const decided = await decide(current);
				if ("ok" in decided) return decided;
				const result = (now: string): DocMountResult => ({
					project: refOf(current),
					change: decided.change,
					mount: decided.mount,
					previous_revision: revision,
					revision: now,
				});
				const write = await ports.content.editDescriptorList(
					current.path,
					{ ...decided.edit, expectedRevision: revision },
					session.attempt({
						issueUid: null,
						issueId: null,
						expectedRevision: revision,
						planned: (plan) => result(plan.newRevision),
					}),
				);
				switch (write.kind) {
					case "written":
						session.wrote();
						publish(ports.events, {
							kind: "project.edited",
							origin: "shipfr",
							project: { uid: current.uid, key: current.key, path: current.path },
							issue: null,
							revision: write.revision,
							fields: ["documentation"],
						});
						return success(result(write.revision));
					case "stale":
						return stale(current, expected ?? revision, write.currentRevision);
					case "missing":
						return failure(
							"not_found.project",
							`${DESCRIPTOR_FILE} of ${shown} was removed while ShipFR was editing it.`,
							{
								details: { uid: current.uid, path: current.path },
							},
						);
					case "refused":
						return failure(
							"edit.refused",
							`\`documentation\` in ${DESCRIPTOR_FILE} of ${shown} is written in a way ShipFR can't change item by item, so it was not edited.`,
							{
								hint: "Edit the descriptor by hand; the problem below says what stops ShipFR.",
								details: { file: DESCRIPTOR_FILE, diagnostics: write.diagnostics },
							},
						);
				}
			},
		);
		return decorate(written, gate.value, undefined);
	});
}

/** A mount key made from a path's last segment: `docs`, `readme` for `README.md`, `root` for `.`; null if none fits. */
export function keyFor(path: string): string | null {
	const last =
		path === "."
			? "root"
			: path.slice(path.lastIndexOf("/") + 1).replace(/\.(?:md|markdown)$/i, "");
	const key = last
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^[^a-z]+/, "")
		.slice(0, 32)
		.replace(/-+$/, "");
	return isMountKey(key) ? key : null;
}

function invalid<T>(
	message: string,
	reason: string,
	{ hint, ...details }: { readonly hint?: string } & Readonly<Record<string, unknown>>,
): Outcome<T> {
	return failure("invalid_input", message, {
		...(hint === undefined ? {} : { hint }),
		details: { reason, ...details },
	});
}

function stale<T>(project: ProjectDetail, expected: string, current: string): Outcome<T> {
	return failure(
		"conflict.stale_revision",
		`${DESCRIPTOR_FILE} of ${project.key ?? project.path} changed since revision ${short(expected)}: it is now ${short(current)}. Nothing was written.`,
		{
			hint: "Run `shipfr project show` to see the change, then try again.",
			details: { file: DESCRIPTOR_FILE, expected_revision: expected, current_revision: current },
		},
	);
}
