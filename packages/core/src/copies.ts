import type {
	AddProjectInput,
	AddProjectResult,
	CheckoutDifferences,
	DetachCheckoutInput,
	DetachCheckoutResult,
	ForkedFrom,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { forkDescriptor, revisionOf } from "@shipfr/markdown";
import { viewRegistered } from "./add-project.ts";
import { publish } from "./events.ts";
import { failure, success } from "./outcome.ts";
import { isInside, pathsOf } from "./paths.ts";
import { type FolderProject, folderProject } from "./placement.ts";
import {
	MAX_CHECKOUTS,
	type MachinePaths,
	type Ports,
	type RegistryCheckout,
	type RegistryDecision,
	type RegistryEntry,
	type ShipfrFilesReader,
} from "./ports.ts";
import { DESCRIPTOR_FILE, summarize } from "./project-view.ts";
import { checkWrittenText, policyOf } from "./secret-writes.ts";
import { wholeSeconds } from "./time.ts";
import { isSingleLine } from "./values.ts";
import { gitAtWork } from "./worktree.ts";

/**
 * ADR 0034: a copy of a registered project, attached as another checkout of it or forked into a new project, and
 * `project detach`. The question is asked where a copy is found (`project add`); every other command still refuses.
 */

/** How many differing paths an answer lists (ADR 0034); the rest are counted. */
const DIFFERS_SHOWN = 50;

/** The largest file whose bytes are compared; a larger one differs when its size does, else it is read up to this. */
const COMPARE_LIMIT = 64 * 1024 * 1024;

/** `project add` run in a copy without saying which it is: `project.copy_found` (ADR 0034). Nothing is written. */
export function copyFound(
	project: FolderProject,
	entry: Pick<RegistryEntry, "path">,
	root: string,
	revision: string,
	differs: CheckoutDifferences | null,
): ShipfrError {
	const name = project.key ?? "the project";
	return {
		code: "project.copy_found",
		message: `${project.key ?? "This project"} (uid ${project.uid}) is registered at ${entry.path}, which still holds it. Is ${root} another checkout of ${name}, sharing its issues, or a fork: a new project with its own issues from here on? Nothing was changed.`,
		hint: `Run \`shipfr project add --attach\` to share ${name}'s issues, or \`--fork\` to make a new project.`,
		details: {
			uid: project.uid,
			key: project.key,
			registered_path: entry.path,
			path: root,
			revision,
			...(differs === null ? {} : { differs }),
		},
	};
}

/** The hint every other command run in a copy gives, and `project relocate`'s refusal (ADR 0034). */
export const COPY_HINT = "Run `shipfr project add` here to attach this checkout or fork it.";

/** The reader of `.shipfr/` files this call has: the backup's, the archive's or the diagnostics' (all the same). */
function filesOf(ports: Ports): ShipfrFilesReader | null {
	return ports.backup?.files ?? ports.archive?.files ?? ports.diagnostics?.files ?? null;
}

/**
 * The paths under `.shipfr/` whose bytes differ between two checkouts, or that only one holds (ADR 0034); null when
 * this process can't list them. Reads only.
 */
export async function checkoutDifferences(
	ports: Ports,
	copy: string,
	registered: string,
): Promise<CheckoutDifferences | null> {
	const files = filesOf(ports);
	if (files === null) return null;
	const [mine, theirs] = await Promise.all([
		files.listShipfrFiles(copy),
		files.listShipfrFiles(registered),
	]);
	if (mine.kind !== "listed" || theirs.kind !== "listed") return null;
	const there = new Map(theirs.entries.map((entry) => [entry.path, entry]));
	const differ: string[] = [];
	for (const entry of mine.entries) {
		const other = there.get(entry.path);
		there.delete(entry.path);
		if (other === undefined || other.kind !== entry.kind || other.size !== entry.size) {
			differ.push(entry.path);
			continue;
		}
		if (entry.kind !== "file") continue;
		const [a, b] = await Promise.all([
			files.readShipfrFile(copy, entry.path, COMPARE_LIMIT),
			files.readShipfrFile(registered, entry.path, COMPARE_LIMIT),
		]);
		if (a.kind !== "read" || b.kind !== "read" || !sameBytes(a.bytes, b.bytes)) {
			differ.push(entry.path);
		}
	}
	differ.push(...there.keys());
	differ.sort();
	return {
		paths: differ.slice(0, DIFFERS_SHOWN),
		more: Math.max(0, differ.length - DIFFERS_SHOWN),
	};
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
	return true;
}

/** How many paths differ in all. */
export function differCount(differs: CheckoutDifferences | null): number {
	return differs === null ? 0 : differs.paths.length + differs.more;
}

/**
 * Attaches the copy at `root` as another checkout of the project `entry` registers (ADR 0034): only the registry
 * changes. Its answer lists what the copy's `.shipfr/` holds differently, which is ignored while it is attached.
 */
export async function attachCheckout(
	ports: Ports,
	entry: RegistryEntry,
	root: string,
): Promise<Outcome<AddProjectResult & { readonly checkout: string }>> {
	// Under the project's lock, which a fork of the same folder takes too: a folder forked meanwhile isn't attached.
	return ports.locks.withProjectLock(entry.uid, () => attachLocked(ports, entry, root));
}

async function attachLocked(
	ports: Ports,
	entry: RegistryEntry,
	root: string,
): Promise<Outcome<AddProjectResult & { readonly checkout: string }>> {
	const holds = await folderProject(ports.content, root);
	if (holds?.uid !== entry.uid) {
		return failure(
			"conflict.stale_revision",
			`${root} no longer holds the project uid ${entry.uid} (it was changed meanwhile, such as forked), so it was not attached. Nothing was changed.`,
			{
				hint: "Run `shipfr project add` there again to see it as it is now.",
				details: { path: root, uid: entry.uid },
			},
		);
	}
	const differs = await checkoutDifferences(ports, root, entry.path);
	const added_at = wholeSeconds(ports.clock.now());
	const decision = await ports.registry.update((current): RegistryDecision => {
		const now = current.entries.find((e) => e.uid === entry.uid);
		if (now === undefined) return { kind: "refuse", error: goneMeanwhile(entry, root) };
		const checkouts = now.checkouts ?? [];
		const paths = pathsOf(ports.content);
		if (checkouts.some((checkout) => paths.same(checkout.path, root))) {
			return { kind: "keep", entry: now };
		}
		const holder = placeHolder(current.entries, root, paths);
		if (holder !== null) return { kind: "refuse", error: holder };
		if (checkouts.length >= MAX_CHECKOUTS) {
			return { kind: "refuse", error: tooManyCheckouts(now) };
		}
		return {
			kind: "checkouts",
			entry: { ...now, checkouts: [...checkouts, { path: root, added_at }] },
		};
	});
	if (decision.kind === "refuse") return { ok: false, error: decision.error };
	const { project, warnings } = await viewRegistered(ports, decision.entry);
	if (decision.kind !== "keep") checkoutsChanged(ports, project, decision.entry.checkouts ?? []);
	const count = differCount(differs);
	const message =
		differs === null
			? `This checkout's .shipfr/ couldn't be compared with the registered checkout's (${entry.path}), so files in it may differ; they are ignored while it is attached.`
			: `${count} ${count === 1 ? "file" : "files"} in this checkout's .shipfr/ ${count === 1 ? "differs" : "differ"} from the registered checkout's (${entry.path}) and will be ignored while it is attached.`;
	const warning =
		differs !== null && count === 0
			? []
			: [{ code: "project.checkout_differs" as const, severity: "warning" as const, message }];
	return success(
		{
			outcome: decision.kind === "keep" ? "already_registered" : "attached",
			project,
			checkout: root,
			...(differs === null ? {} : { differs }),
		},
		[...warning, ...warnings],
	);
}

/**
 * Who already holds `path` in the registry, as an entry's path, a binding or a checkout (ADR 0034: a path is in at
 * most one place): `conflict.path_registered`; null when none does.
 */
export function placeHolder(
	entries: readonly RegistryEntry[],
	path: string,
	paths: MachinePaths,
): ShipfrError | null {
	const { same } = paths;
	for (const entry of entries) {
		const as = same(entry.path, path)
			? "the registered folder"
			: (entry.bindings ?? []).some((binding) => same(binding.path, path))
				? "a bound repository"
				: (entry.checkouts ?? []).some((checkout) => same(checkout.path, path))
					? "an attached checkout"
					: null;
		if (as === null) continue;
		return {
			code: "conflict.path_registered",
			message: `${path} is already ${as} of another project (uid ${entry.uid}). Nothing was changed.`,
			hint: "A folder is in one place in the registry: `shipfr project list` shows the projects; `shipfr project detach` removes a checkout.",
			details: { path, registered_uid: entry.uid },
		};
	}
	return null;
}

function tooManyCheckouts(entry: RegistryEntry): ShipfrError {
	return {
		code: "invalid_input",
		message: `The project at ${entry.path} already has ${MAX_CHECKOUTS} attached checkouts, the most one project holds. Nothing was changed.`,
		hint: "Detach one first: `shipfr project detach <path>` (`shipfr project show` lists them).",
		details: { field: "checkouts", limit: MAX_CHECKOUTS },
	};
}

function goneMeanwhile(entry: Pick<RegistryEntry, "uid">, root: string): ShipfrError {
	return {
		code: "project.not_registered",
		message: `The project uid ${entry.uid} was unregistered meanwhile, so ${root} was not attached. Nothing was changed.`,
		hint: "Run `shipfr project add` again.",
		details: { uid: entry.uid, path: root },
	};
}

/** `project.checkouts_changed` (ADR 0034): the registry changed, no file. */
function checkoutsChanged(
	ports: Pick<Ports, "events">,
	project: { readonly uid: string; readonly key: string | null; readonly path: string },
	checkouts: readonly RegistryCheckout[],
): void {
	publish(ports.events, {
		kind: "project.checkouts_changed",
		origin: "shipfr",
		project: { uid: project.uid, key: project.key, path: project.path },
		issue: null,
		revision: null,
		fields: null,
		checkouts: checkouts.map(({ path, added_at }) => ({ path, added_at })),
	});
}

/** What a fork needs from `project add`: the revision the copy's descriptor had when asked, and a new name. */
export type ForkRequest = Pick<AddProjectInput, "expected_revision" | "name">;

/**
 * Forks the copy at `root` (ADR 0034): one source-preserving edit to its descriptor (a new `uid`, `forked_from`
 * prepended, `name` when given), journaled under the new UID's lock, then the folder is registered under that UID.
 * `register` registers it, as `project add` would, naming the fork in its event.
 */
export async function forkCopy(
	ports: Ports,
	project: FolderProject,
	root: string,
	request: ForkRequest,
	register: (forked: ForkedFrom) => Promise<Outcome<AddProjectResult>>,
): Promise<Outcome<AddProjectResult>> {
	const expected = request.expected_revision;
	if (expected === undefined) {
		return failure(
			"invalid_input",
			"A fork needs the copy's descriptor revision (expected_revision), as project.copy_found gave it.",
			{ details: { field: "expected_revision" } },
		);
	}
	if (request.name !== undefined && !isSingleLine(request.name)) {
		return failure("invalid_input", "The project name must be a non-empty single line.", {
			details: { field: "name" },
		});
	}
	const busy = await gitAtWork(ports.git, root);
	if (busy !== null) return busy;
	// Under the copy's UID's lock, which a second fork or an attach of the same folder takes too, so the revision is
	// checked and the descriptor written with no other change between (ADR 0034).
	return ports.locks.withProjectLock(project.uid, () =>
		forkLocked(ports, project, root, expected, request.name, register),
	);
}

async function forkLocked(
	ports: Ports,
	project: FolderProject,
	root: string,
	expected: string,
	name: string | undefined,
	register: (forked: ForkedFrom) => Promise<Outcome<AddProjectResult>>,
): Promise<Outcome<AddProjectResult>> {
	const { content, runtime, clock } = ports;
	const before = await content.readDescriptorBytes(root);
	if (before === null) {
		return failure("io.failure", `${DESCRIPTOR_FILE} at ${root} can't be read.`, {
			details: { path: root },
		});
	}
	const current = revisionOf(before);
	if (current !== expected) return staleCopy(root, expected, current);
	const uid = ports.ids.uuid();
	const from: ForkedFrom = { uid: project.uid, at: wholeSeconds(clock.now()) };
	const edit = forkDescriptor(before, {
		uid,
		from,
		...(name === undefined ? {} : { name }),
		expectedRevision: expected,
	});
	if (!edit.ok) {
		if (edit.error.code === "conflict.stale_revision") {
			return staleCopy(root, expected, edit.error.currentRevision);
		}
		return failure(
			"validation.failed",
			`${DESCRIPTOR_FILE} at ${root} can't be given a new uid by an edit ShipFR makes safely, so it was not forked. Nothing was changed.`,
			{
				hint: "Fix the problems listed (forked_from must be a block list), then run `shipfr project add --fork` again.",
				details: {
					path: root,
					diagnostics:
						edit.error.code === "invalid_input"
							? []
							: "diagnostics" in edit.error
								? edit.error.diagnostics
								: [],
				},
			},
		);
	}
	// A secret the new name would add refuses the fork before anything is recorded (ADR 0033).
	checkWrittenText(
		policyOf(ports),
		{ path: DESCRIPTOR_FILE, before, after: edit.bytes },
		{ issueId: null },
	);

	return ports.locks.withProjectLock(uid, async () => {
		let open: string | null = null;
		const written = await content.replaceDescriptor(
			root,
			{ bytes: edit.bytes, expectedRevision: expected },
			{
				begin: async (plan) => {
					open = await runtime.beginWrite({
						projectUid: uid,
						operation: "project.fork",
						key: null,
						issueUid: null,
						issueId: null,
						file: plan.file,
						expectedRevision: expected,
						newRevision: plan.newRevision,
						temps: plan.temps,
						planned: { folder: root, from: project.uid },
						startedAt: clock.now().toISOString(),
					});
				},
			},
		);
		const end = async (): Promise<void> => {
			if (open !== null) await runtime.endWrite(open, { key: null, receipt: null }, clock.now());
		};
		if (written.kind !== "written") {
			await end();
			if (written.kind === "stale") return staleCopy(root, expected, written.currentRevision);
			return failure(
				written.kind === "missing" ? "io.failure" : "validation.failed",
				`${DESCRIPTOR_FILE} at ${root} was not forked. Nothing was changed.`,
				{
					details: {
						path: root,
						...(written.kind === "refused" ? { diagnostics: written.diagnostics } : {}),
					},
				},
			);
		}
		const registered = await register(from);
		// A refused registration leaves the entry open: `project add` in the folder registers it and settles it.
		if (registered.ok) await end();
		return registered;
	});
}

function staleCopy<T>(root: string, expected: string, current: string): Outcome<T> {
	return failure(
		"conflict.stale_revision",
		`${DESCRIPTOR_FILE} at ${root} changed since it was read, so it was not forked. Nothing was changed.`,
		{
			hint: "Run `shipfr project add` there again to see it as it is now.",
			details: { path: root, expected_revision: expected, current_revision: current },
		},
	);
}

/**
 * Settles forks a process left part-way in the copy at `root` (ADR 0034), as `project add` there does first: an
 * entry whose descriptor still has the old revision (or any other bytes but the new ones) never landed, so its
 * temporary files go and it ends. One whose descriptor has the new bytes landed: the folder holds the new UID, and
 * registering it settles the entry (`settleForks`).
 */
export async function settleCopyForks(ports: Ports, root: string): Promise<void> {
	const open = await ports.runtime.openForks(root);
	for (const entry of open) {
		await ports.locks.withProjectLock(entry.projectUid, async () => {
			const bytes = await ports.content.readDescriptorBytes(root);
			if (bytes !== null && revisionOf(bytes) === entry.newRevision) return;
			await ports.content.settleDescriptorWrite(root, entry.temps);
			await ports.runtime.endWrite(entry.id, { key: null, receipt: null }, ports.clock.now());
		});
	}
}

/**
 * Settles a fork's open entries once its folder is registered under the new UID (ADR 0034): the descriptor has the
 * new bytes, so it ends forward; with the old ones, back. Anything else is left for the project's next write, which
 * settles it as any descriptor write.
 */
export async function settleForks(ports: Ports, uid: string, root: string): Promise<void> {
	const open = (await ports.runtime.peekInterruptedWrites(uid)).filter(
		(entry) => entry.operation === "project.fork" && entry.state === "open",
	);
	if (open.length === 0) return;
	await ports.locks.withProjectLock(uid, async () => {
		const bytes = await ports.content.readDescriptorBytes(root);
		const now = bytes === null ? null : revisionOf(bytes);
		for (const entry of open) {
			if (now !== entry.newRevision && now !== entry.expectedRevision) continue;
			await ports.content.settleDescriptorWrite(root, entry.temps);
			await ports.runtime.endWrite(entry.id, { key: null, receipt: null }, ports.clock.now());
		}
	});
}

/**
 * Removes the attached checkout at or above `path` from its project's registry entry (ADR 0034). Writes nothing in
 * either folder. A folder that no longer exists is named by its path as given.
 */
export async function detachCheckout(
	ports: Ports,
	input: DetachCheckoutInput,
): Promise<Outcome<DetachCheckoutResult>> {
	const given = input.path ?? ".";
	// A checkout whose folder is gone is named by its absolute path, as `project show` lists it.
	const folder =
		(await ports.content.resolveDirectory(input.cwd, given)) ??
		normalised(ABSOLUTE.test(given) ? given : `${input.cwd}/${given}`);
	const { entries } = await ports.registry.read();
	const found = attachedAt(entries, folder);
	if (found === null) {
		return failure(
			"invalid_input",
			`${folder} is not in a checkout attached to a registered project, so there is nothing to detach.`,
			{
				hint: "`shipfr project show` lists a project's checkouts; run `shipfr project detach <path>` with one of them.",
				details: { path: folder },
			},
		);
	}
	const { entry, checkout } = found;
	const decision = await ports.registry.update((current): RegistryDecision => {
		const now = current.entries.find((e) => e.uid === entry.uid);
		if (now === undefined) return { kind: "refuse", error: goneMeanwhile(entry, checkout) };
		const checkouts = (now.checkouts ?? []).filter((each) => each.path !== checkout);
		if (checkouts.length === (now.checkouts ?? []).length) return { kind: "keep", entry: now };
		const { checkouts: _old, ...rest } = now;
		return { kind: "checkouts", entry: checkouts.length === 0 ? rest : { ...rest, checkouts } };
	});
	if (decision.kind === "refuse") return { ok: false, error: decision.error };
	const { project, warnings } = await viewRegistered(ports, decision.entry);
	if (decision.kind !== "keep") checkoutsChanged(ports, project, decision.entry.checkouts ?? []);
	return success({ project: summarize(project), path: checkout }, warnings);
}

/** The entry with a checkout at or above `folder`, the deepest one; null when none has. */
function attachedAt(
	entries: readonly RegistryEntry[],
	folder: string,
): { readonly entry: RegistryEntry; readonly checkout: string } | null {
	let best: { entry: RegistryEntry; checkout: string } | null = null;
	for (const entry of entries) {
		for (const { path } of entry.checkouts ?? []) {
			if (!isInside(path, folder)) continue;
			if (best === null || path.length > best.checkout.length) best = { entry, checkout: path };
		}
	}
	return best;
}

/** An absolute path on POSIX or Windows: `/…`, `C:\…` or `C:/…`, or `\\server\share…`. */
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

/**
 * `path`, absolute, with `.` and `..` worked out from the text alone and no trailing separator, in the separator it
 * starts with: how a gone checkout given relative to the current folder is named.
 */
export function normalised(path: string): string {
	const prefix = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.exec(path)?.[0] ?? "";
	const sep = prefix.includes("\\") || (!path.includes("/") && path.includes("\\")) ? "\\" : "/";
	const parts: string[] = [];
	for (const part of path.slice(prefix.length).split(/[\\/]/)) {
		if (part === "" || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	// A UNC path keeps its leading pair; a drive keeps its letter; POSIX its root.
	const root = prefix === "\\\\" ? "\\" : prefix.replace(/[\\/]+$/, "");
	return `${root}${sep}${parts.join(sep)}`;
}
