import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { normalised } from "../src/copies.ts";
import { createShipfr, PortFailure, settleOnStart } from "../src/index.ts";
import type { ShipfrEntry, ShipfrFilesReader, ShipfrListing } from "../src/ports.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	NEW_UID,
	RESEARCH_UID,
	uid,
} from "./memory-ports.ts";

// ADR 0034: a copy of a registered project, attached as another checkout or forked into a new project.

const ORIGINAL = "/dev/atlas";
const COPY = "/copy/atlas";
const ADDED = "2026-11-01T09:00:00Z";
const NOW = "2026-11-29T12:34:56Z";
const atlas = { uid: ATLAS_UID, path: ORIGINAL, added_at: ADDED };
const DESCRIPTOR = descriptorText(ATLAS_UID, "ATL", "Atlas");
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** ATL registered at /dev/atlas with two issues (ATL-2 blocked by ATL-1), and a copy of it at /copy/atlas. */
function copied(files?: Map<string, Map<string, Uint8Array>>) {
	const content = new MemoryContent();
	for (const root of [ORIGINAL, COPY]) {
		content
			.descriptor(root, DESCRIPTOR)
			.issue(root, "ATL-1-first.md", issueText(1))
			.issue(
				root,
				"ATL-2-second.md",
				issueText(2, {}, [`blocked_by: ["019b3fa1-2ce8-7000-8000-000000000001"]`]),
			)
			.folder(`${root}/src`);
	}
	const ports = memoryPorts(content, new MemoryRegistry().with(atlas));
	return files === undefined
		? ports
		: {
				...ports,
				archive: {
					files: filesReader(files),
					writer: { open: async () => ({ kind: "exists" as const }) },
					version: "test",
				},
			};
}

/** `.shipfr/` files by root, for the list of files that differ. */
function filesReader(files: Map<string, Map<string, Uint8Array>>): ShipfrFilesReader {
	return {
		async listShipfrFiles(root): Promise<ShipfrListing> {
			const entries: ShipfrEntry[] = [...(files.get(root) ?? new Map()).entries()]
				.map(([path, bytes]) => ({
					path,
					kind: "file" as const,
					size: bytes.length,
					modifiedAt: "2026-11-29T12:00:00.000Z",
				}))
				.sort((a, b) => (a.path < b.path ? -1 : 1));
			return { kind: "listed", entries };
		},
		async readShipfrFile(root, path) {
			const bytes = files.get(root)?.get(path);
			return bytes === undefined
				? { kind: "refused", reason: "missing" }
				: { kind: "read", bytes, modifiedAt: "2026-11-29T12:00:00.000Z" };
		},
	};
}

function shipfrFiles(differ: number): Map<string, Map<string, Uint8Array>> {
	const same = new Map([[".shipfr/project.md", encoder.encode(DESCRIPTOR)]]);
	const mine = new Map(same);
	for (let i = 1; i <= differ; i += 1)
		mine.set(`.shipfr/issues/ATL-${i}-x.md`, encoder.encode(`${i}`));
	return new Map([
		[ORIGINAL, same],
		[COPY, mine],
	]);
}

function names(ports: ReturnType<typeof copied>, root: string): string[] {
	return [...(ports.content.issues.get(root)?.keys() ?? [])].sort();
}

async function revisionAt(ports: ReturnType<typeof copied>, root: string): Promise<string> {
	const bytes = await ports.content.readDescriptorBytes(root);
	if (bytes === null) throw new Error(`no descriptor at ${root}`);
	return revisionOf(bytes);
}

describe("project add in a copy", () => {
	it("asks with project.copy_found, giving the copy's revision, and writes nothing", async () => {
		const ports = copied();
		const result = await createShipfr(ports).addProject({ cwd: `${COPY}/src` });
		expect(result).toStrictEqual({
			ok: false,
			error: {
				code: "project.copy_found",
				message: `ATL (uid ${ATLAS_UID}) is registered at ${ORIGINAL}, which still holds it. Is ${COPY} another checkout of ATL, sharing its issues, or a fork: a new project with its own issues from here on? Nothing was changed.`,
				hint: "Run `shipfr project add --attach` to share ATL's issues, or `--fork` to make a new project.",
				details: {
					uid: ATLAS_UID,
					key: "ATL",
					registered_path: ORIGINAL,
					path: COPY,
					revision: revisionOf(encoder.encode(DESCRIPTOR)),
				},
			},
		});
		expect(ports.registry.writes).toBe(0);
		expect(ports.content.writes).toBe(0);
	});

	it("counts the files that differ, when this process can read .shipfr/", async () => {
		const ports = copied(shipfrFiles(2));
		const result = await createShipfr(ports).addProject({ cwd: COPY });
		expect(!result.ok && result.error.details?.differs).toStrictEqual({
			paths: [".shipfr/issues/ATL-1-x.md", ".shipfr/issues/ATL-2-x.md"],
			more: 0,
		});
	});

	it("every other command in a copy names project add", async () => {
		const ports = copied();
		const result = await createShipfr(ports).listIssues({ scope: { cwd: COPY } });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "conflict.project_moved",
				hint: "Run `shipfr project add` here to attach this checkout or fork it.",
			},
		});
		const home = await createShipfr(ports).relocateProject({ cwd: COPY });
		expect(home).toMatchObject({
			ok: false,
			error: {
				code: "conflict.project_present",
				hint: "Run `shipfr project add` here to attach this checkout or fork it.",
			},
		});
	});

	it("refuses copy keys that don't go together, writing nothing", async () => {
		const ports = copied();
		const api = createShipfr(ports);
		const cases = [
			{ cwd: COPY, expected_revision: "sha256:00" },
			{ cwd: COPY, name: "Fork" },
			{ cwd: COPY, copy: "attach" as const, name: "Fork" },
			{ cwd: COPY, copy: "attach" as const, init: { key: "NEW" } },
		];
		for (const input of cases) {
			const result = await api.addProject(input);
			expect(result.ok || result.error.code, JSON.stringify(input)).toBe("invalid_input");
		}
		expect(ports.registry.writes).toBe(0);
	});

	it("refuses --attach or --fork for a folder that isn't a copy", async () => {
		const ports = copied();
		ports.content.descriptor("/dev/new", descriptorText(RESEARCH_UID, "RES", "Research"));
		const api = createShipfr(ports);
		const attach = await api.addProject({ cwd: "/dev/new", copy: "attach" });
		expect(attach).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		const moved = memoryPorts(
			new MemoryContent().descriptor(COPY, DESCRIPTOR),
			new MemoryRegistry().with(atlas),
		);
		const fork = await createShipfr(moved).addProject({
			cwd: COPY,
			copy: "fork",
			expected_revision: "sha256:00",
		});
		expect(fork).toMatchObject({
			ok: false,
			error: { code: "invalid_input", hint: "Run `shipfr project relocate` in this folder." },
		});
		expect(ports.registry.writes + moved.registry.writes).toBe(0);
	});
});

describe("attach", () => {
	it("records the copy as a checkout of the registered entry, and nothing else", async () => {
		const ports = copied(shipfrFiles(0));
		const result = await createShipfr(ports).addProject({ cwd: COPY, copy: "attach" });
		expect(result).toMatchObject({
			ok: true,
			value: {
				outcome: "attached",
				checkout: COPY,
				differs: { paths: [], more: 0 },
				project: { uid: ATLAS_UID, path: ORIGINAL, checkouts: [{ path: COPY, added_at: NOW }] },
			},
			checkout: COPY,
		});
		expect(ports.registry.entries).toStrictEqual([
			{ ...atlas, checkouts: [{ path: COPY, added_at: NOW }] },
		]);
		expect(ports.content.writes).toBe(0);
		expect(ports.events.changes).toStrictEqual([
			{
				kind: "project.checkouts_changed",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: ORIGINAL },
				issue: null,
				revision: null,
				fields: null,
				checkouts: [{ path: COPY, added_at: NOW }],
			},
		]);
	});

	it("says what the copy's .shipfr/ holds differently, which is ignored", async () => {
		const ports = copied(shipfrFiles(51));
		const result = await createShipfr(ports).addProject({ cwd: COPY, copy: "attach" });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.differs?.paths).toHaveLength(50);
		expect(result.value.differs?.more).toBe(1);
		expect(result.warnings).toContainEqual({
			code: "project.checkout_differs",
			severity: "warning",
			message: `51 files in this checkout's .shipfr/ differ from the registered checkout's (${ORIGINAL}) and will be ignored while it is attached.`,
		});
	});

	it("reads and writes the registered checkout's queue from the attached folder, without Git", async () => {
		const ports = copied();
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		const created = await api.createIssue({
			scope: { cwd: `${COPY}/src` },
			title: "From the copy",
		});
		expect(created).toMatchObject({ ok: true, checkout: COPY, value: { issue: { id: "ATL-3" } } });
		expect(names(ports, ORIGINAL)).toContain("ATL-3-from-the-copy.md");
		expect(names(ports, COPY)).not.toContain("ATL-3-from-the-copy.md");
		const listed = await api.listIssues({ scope: { cwd: COPY } });
		expect(listed.ok && listed.value.issues.map((issue) => issue.id)).toStrictEqual([
			"ATL-1",
			"ATL-2",
			"ATL-3",
		]);
		expect(listed.ok && listed.checkout).toBe(COPY);
	});

	it("works the same for a clone in its own Git repository", async () => {
		const ports = copied();
		ports.git.add(ORIGINAL, "/dev/atlas/.git");
		ports.git.add(COPY, "/copy/atlas/.git");
		const api = createShipfr(ports);
		const attached = await api.addProject({ cwd: COPY, copy: "attach" });
		expect(attached.ok && attached.value.outcome).toBe("attached");
		const shown = await api.showProject({ cwd: `${COPY}/src` });
		expect(shown).toMatchObject({ ok: true, checkout: COPY, value: { path: ORIGINAL } });
	});

	it("is already_registered when run again, and in the attached folder", async () => {
		const ports = copied();
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		const again = await api.addProject({ cwd: COPY });
		expect(again).toMatchObject({
			ok: true,
			value: { outcome: "already_registered", checkout: COPY },
			checkout: COPY,
		});
		const fork = await api.addProject({ cwd: COPY, copy: "fork", expected_revision: "x" });
		expect(fork).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		expect(ports.registry.writes).toBe(1);
	});

	it("skips a checkout that no longer holds the project, and keeps it until detached", async () => {
		const ports = copied();
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		ports.content.descriptor(COPY, descriptorText(RESEARCH_UID, "RES", "Research"));
		const listed = await api.listIssues({ scope: { cwd: COPY } });
		expect(listed).toMatchObject({ ok: false, error: { code: "scope.no_project" } });
		expect(ports.registry.entries[0]?.checkouts).toHaveLength(1);
	});

	it("holds at most 32 checkouts", async () => {
		const ports = copied();
		const checkouts = Array.from({ length: 32 }, (_, i) => ({
			path: `/other/${String(i).padStart(2, "0")}`,
			added_at: ADDED,
		}));
		ports.registry.entries = [{ ...atlas, checkouts }];
		const result = await createShipfr(ports).addProject({ cwd: COPY, copy: "attach" });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "invalid_input",
				hint: "Detach one first: `shipfr project detach <path>` (`shipfr project show` lists them).",
			},
		});
		expect(ports.registry.writes).toBe(0);
	});
});

describe("detach", () => {
	it("removes the checkout from the entry; commands there are refused again", async () => {
		const ports = copied();
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		const detached = await api.detachCheckout({ cwd: `${COPY}/src` });
		expect(detached).toMatchObject({
			ok: true,
			value: { path: COPY, project: { uid: ATLAS_UID, path: ORIGINAL } },
		});
		expect(detached.ok && detached.value.project.checkouts).toBeUndefined();
		expect(ports.registry.entries).toStrictEqual([atlas]);
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "project.checkouts_changed",
			checkouts: [],
		});
		const listed = await api.listIssues({ scope: { cwd: COPY } });
		expect(listed).toMatchObject({ ok: false, error: { code: "conflict.project_moved" } });
		expect(ports.content.writes).toBe(0);
	});

	it("detaches a checkout whose folder is gone by its path", async () => {
		const ports = copied();
		ports.registry.entries = [{ ...atlas, checkouts: [{ path: "/gone/atlas", added_at: ADDED }] }];
		const detached = await createShipfr(ports).detachCheckout({ cwd: "/", path: "/gone/atlas" });
		expect(detached.ok && detached.value.path).toBe("/gone/atlas");
		expect(ports.registry.entries).toStrictEqual([atlas]);
	});

	it("refuses a folder that isn't attached", async () => {
		const ports = copied();
		const detached = await createShipfr(ports).detachCheckout({ cwd: COPY });
		expect(detached).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		expect(ports.registry.writes).toBe(0);
	});
});

describe("--name with a copy (review r2)", () => {
	it("refuses a name of two lines before the question, writing nothing", async () => {
		const ports = copied();
		const result = await createShipfr(ports).addProject({
			cwd: COPY,
			copy: "fork",
			name: "two\nlines",
		});
		expect(result).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { field: "name" } },
		});
		expect(ports.registry.writes).toBe(0);
	});

	it("says why a folder is no copy, in details.reason", async () => {
		const ports = copied();
		ports.registry.entries = [{ ...atlas, checkouts: [{ path: COPY, added_at: ADDED }] }];
		const result = await createShipfr(ports).addProject({ cwd: COPY, copy: "fork", name: "X" });
		expect(result).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { field: "copy", path: COPY, reason: "attached" } },
		});
	});
});

describe("folders that can't be compared (review r1)", () => {
	it("attach says so, with no list of differences", async () => {
		const ports = copied();
		const result = await createShipfr(ports).addProject({ cwd: COPY, copy: "attach" });
		expect(result.ok && result.value.outcome).toBe("attached");
		expect(result.ok && "differs" in result.value).toBe(false);
		expect(result.ok && result.warnings).toContainEqual({
			code: "project.checkout_differs",
			severity: "warning",
			message: `This checkout's .shipfr/ couldn't be compared with the registered checkout's (${ORIGINAL}), so files in it may differ; they are ignored while it is attached.`,
		});
	});

	it("relocate is refused as if they differ, unless the differences are accepted", async () => {
		const ports = copied();
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		const writes = ports.registry.writes;
		const refused = await api.relocateProject({ cwd: COPY });
		expect(refused).toMatchObject({
			ok: false,
			error: { code: "conflict.checkout_differs", details: { path: COPY, differs: null } },
		});
		expect(ports.registry.writes).toBe(writes);
		const moved = await api.relocateProject({ cwd: COPY, accept_differences: true });
		expect(moved.ok && moved.value.previous_state).toBe("attached_checkout");
	});
});

describe("relocate into an attached checkout", () => {
	it("with the registered folder gone, moves there and no longer lists it as a checkout", async () => {
		const ports = copied(shipfrFiles(0));
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		ports.content.descriptors.delete(ORIGINAL);
		const moved = await api.relocateProject({ cwd: COPY });
		expect(moved).toMatchObject({
			ok: true,
			value: { outcome: "relocated", previous_path: ORIGINAL, previous_state: "missing" },
		});
		expect(ports.registry.entries).toStrictEqual([{ ...atlas, path: COPY }]);
		const shown = await api.showProject({ cwd: COPY });
		expect(shown.ok && shown.value.checkouts).toBeUndefined();
		expect(shown.ok && shown.checkout).toBeUndefined();
	});

	it("is refused with conflict.checkout_differs while the two .shipfr/ differ", async () => {
		const ports = copied(shipfrFiles(1));
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		const writes = ports.registry.writes;
		const moved = await api.relocateProject({ cwd: COPY });
		expect(moved).toMatchObject({
			ok: false,
			error: {
				code: "conflict.checkout_differs",
				details: { path: COPY, differs: { paths: [".shipfr/issues/ATL-1-x.md"], more: 0 } },
			},
		});
		expect(ports.registry.writes).toBe(writes);
	});

	it("moves the queue there with --accept-differences, and attaches the old path in its place", async () => {
		const ports = copied(shipfrFiles(1));
		const api = createShipfr(ports);
		await api.addProject({ cwd: COPY, copy: "attach" });
		const moved = await api.relocateProject({ cwd: COPY, accept_differences: true });
		expect(moved).toMatchObject({
			ok: true,
			value: { outcome: "relocated", previous_path: ORIGINAL, previous_state: "attached_checkout" },
		});
		expect(ports.registry.entries).toStrictEqual([
			{ ...atlas, path: COPY, checkouts: [{ path: ORIGINAL, added_at: NOW }] },
		]);
		const listed = await api.listIssues({ scope: { cwd: ORIGINAL } });
		expect(listed.ok && listed.checkout).toBe(ORIGINAL);
	});
});

describe("fork", () => {
	async function fork(ports: ReturnType<typeof copied>, name?: string) {
		return createShipfr(ports).addProject({
			cwd: COPY,
			copy: "fork",
			expected_revision: await revisionAt(ports, COPY),
			...(name === undefined ? {} : { name }),
		});
	}

	it("gives the copy a new uid by one edit to its descriptor, then registers it", async () => {
		const ports = copied();
		const result = await fork(ports, "Atlas fork");
		expect(result).toMatchObject({
			ok: true,
			value: {
				outcome: "forked",
				forked_from: { uid: ATLAS_UID, at: NOW },
				project: {
					uid: NEW_UID,
					key: "ATL",
					name: "Atlas fork",
					path: COPY,
					forked_from: [{ uid: ATLAS_UID, at: NOW }],
				},
			},
		});
		const bytes = await ports.content.readDescriptorBytes(COPY);
		expect(decoder.decode(bytes ?? new Uint8Array())).toBe(
			[
				"---",
				"schema_version: 1",
				`uid: "${NEW_UID}"`,
				"forked_from:",
				`  - uid: "${ATLAS_UID}"`,
				`    at: "${NOW}"`,
				'key: "ATL"',
				'name: "Atlas fork"',
				"---",
				"",
				"Atlas overview.",
				"",
			].join("\n"),
		);
		expect(decoder.decode((await ports.content.readDescriptorBytes(ORIGINAL)) ?? undefined)).toBe(
			DESCRIPTOR,
		);
		expect(ports.registry.entries).toStrictEqual([
			atlas,
			{ uid: NEW_UID, path: COPY, added_at: NOW },
		]);
		expect(ports.events.changes).toStrictEqual([
			expect.objectContaining({
				kind: "project.added",
				project: { uid: NEW_UID, key: "ATL", path: COPY },
				forked_from: [{ uid: ATLAS_UID, at: NOW }],
			}),
		]);
		// The journal entry ended with the registration, and the edit ran under the new UID's lock.
		expect(ports.runtime.calls).toContain("begin project.fork project.md");
		expect(await ports.runtime.interruptedWrites(NEW_UID)).toStrictEqual([]);
		expect(ports.content.descriptorReplaces).toStrictEqual([{ root: COPY, locked: true }]);
	});

	it("reads carried records as the fork's own, and still refuses another project's", async () => {
		const ports = copied();
		await fork(ports);
		ports.content.issue(
			COPY,
			"ATL-9-foreign.md",
			issueText(9, { project_uid: `"${RESEARCH_UID}"` }),
		);
		const api = createShipfr(ports);
		const listed = await api.listIssues({ scope: { cwd: COPY } });
		const byId = new Map(
			(listed.ok ? listed.value.issues : []).map((issue) => [issue.id, issue.diagnostics]),
		);
		expect(byId.get("ATL-1")).toStrictEqual([]);
		expect(byId.get("ATL-2")).toStrictEqual([]);
		expect(byId.get("ATL-9")).toStrictEqual([
			expect.objectContaining({ code: "validation.project_mismatch" }),
		]);
		const shown = await api.showIssue({ scope: { cwd: COPY }, ref: "ATL-2" });
		expect(shown.ok && shown.value.issue.diagnostics).toStrictEqual([]);
		expect(shown.ok && shown.value.blockers).toStrictEqual([
			expect.objectContaining({ id: "ATL-1" }),
		]);
	});

	it("takes a mapping naming the fork's uid as its own, and one naming the original as the original's", async () => {
		const ports = copied();
		await fork(ports);
		// A carried record (its project_uid is the original's) linking both ways by mapping.
		const carried = issueText(3, {}, [
			"blocked_by:",
			`  - project_uid: "${ATLAS_UID}"`,
			`    issue_uid: "${uid(1)}"`,
			`  - project_uid: "${NEW_UID}"`,
			`    issue_uid: "${uid(2)}"`,
		]);
		ports.content.issue(COPY, "ATL-3-third.md", carried);
		ports.content.issue(ORIGINAL, "ATL-1-first.md", issueText(1, { status: "done" }));
		const api = createShipfr(ports);
		const shown = await api.showIssue({ scope: { cwd: COPY }, ref: "ATL-3" });
		if (!shown.ok) throw new Error(JSON.stringify(shown.error));
		expect(shown.value.issue).toMatchObject({
			diagnostics: [],
			blocked_by: [uid(2)],
			cross_project_blocked_by: [{ project_uid: ATLAS_UID, issue_uid: uid(1) }],
		});
		// ATL-1 is the original's, which is done; the fork's ATL-1 is still to do and blocks nothing here.
		expect(shown.value.blockers).toStrictEqual([
			expect.objectContaining({ uid: uid(1), project_uid: ATLAS_UID, status: "done" }),
			expect.objectContaining({ uid: uid(2), id: "ATL-2", status: "todo" }),
		]);
		expect(shown.value.blockers[1]).not.toHaveProperty("project_uid");
		// The original sees the fork's issue waiting on its ATL-1, beside its own ATL-2.
		const original = await api.showIssue({ scope: { cwd: ORIGINAL }, ref: "ATL-1" });
		expect(original.ok && original.value.blocks).toStrictEqual([
			expect.objectContaining({ uid: uid(2), id: "ATL-2" }),
			expect.objectContaining({ uid: uid(3), project_uid: NEW_UID }),
		]);
	});

	it("gives new records the fork's uid, and writes nothing in the original", async () => {
		const ports = copied();
		await fork(ports);
		const before = names(ports, ORIGINAL);
		const created = await createShipfr(ports).createIssue({
			scope: { cwd: COPY },
			title: "Fork only",
		});
		expect(created.ok).toBe(true);
		const read = await ports.content.readIssueFile(COPY, "ATL-3-fork-only.md");
		expect(read.kind === "read" && read.source.ok && read.source.data.project_uid).toBe(NEW_UID);
		expect(names(ports, ORIGINAL)).toStrictEqual(before);
	});

	it("keeps the key: --project ATL is ambiguous, the UID and the path resolve", async () => {
		const ports = copied();
		await fork(ports);
		const api = createShipfr(ports);
		const byKey = await api.listIssues({ scope: { cwd: "/", project: "ATL" } });
		expect(byKey).toMatchObject({ ok: false, error: { code: "scope.ambiguous" } });
		const byUid = await api.showProject({ cwd: "/", project: NEW_UID });
		expect(byUid.ok && byUid.value.path).toBe(COPY);
		const byPath = await api.showProject({ cwd: "/", project: ORIGINAL });
		expect(byPath.ok && byPath.value.uid).toBe(ATLAS_UID);
	});

	it("lists every former uid, newest first, in a fork of a fork", async () => {
		const ports = copied();
		await fork(ports);
		const third = "/third/atlas";
		const forked = await ports.content.readDescriptorBytes(COPY);
		ports.content.descriptor(third, decoder.decode(forked ?? undefined));
		let next = 0;
		const second = "019b3fa1-2ce8-7000-8000-0000000000bb";
		const again = createShipfr({
			...ports,
			ids: { uuid: () => (next++ === 0 ? second : NEW_UID) },
		});
		const result = await again.addProject({
			cwd: third,
			copy: "fork",
			expected_revision: await revisionAt(ports, third),
		});
		expect(result.ok && result.value.project.forked_from).toStrictEqual([
			{ uid: NEW_UID, at: NOW },
			{ uid: ATLAS_UID, at: NOW },
		]);
	});

	it("is refused on a stale revision, writing nothing", async () => {
		const ports = copied();
		const result = await createShipfr(ports).addProject({
			cwd: COPY,
			copy: "fork",
			expected_revision: revisionOf(encoder.encode("not it")),
		});
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "conflict.stale_revision",
				details: { current_revision: await revisionAt(ports, COPY) },
			},
		});
		expect(decoder.decode((await ports.content.readDescriptorBytes(COPY)) ?? undefined)).toBe(
			DESCRIPTOR,
		);
		expect(ports.registry.writes).toBe(0);
		expect(ports.runtime.calls.filter((call) => call.startsWith("begin"))).toStrictEqual([]);
	});

	it("answers a fork without a revision with project.copy_found, which gives it", async () => {
		const ports = copied();
		const result = await createShipfr(ports).addProject({ cwd: COPY, copy: "fork" });
		expect(result).toMatchObject({
			ok: false,
			error: { code: "project.copy_found", details: { revision: await revisionAt(ports, COPY) } },
		});
		expect(ports.registry.writes + ports.content.writes).toBe(0);
	});

	it("refuses a malformed descriptor, writing nothing", async () => {
		const ports = copied();
		const bad = descriptorText(ATLAS_UID, "ATL", "Atlas", ["forked_from: 7"]);
		ports.content.descriptor(COPY, bad);
		const result = await createShipfr(ports).addProject({
			cwd: COPY,
			copy: "fork",
			expected_revision: revisionOf(encoder.encode(bad)),
		});
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: "validation.failed",
				details: {
					diagnostics: [
						expect.objectContaining({ code: "validation.wrong_type", key: "forked_from" }),
					],
				},
			},
		});
		expect(decoder.decode((await ports.content.readDescriptorBytes(COPY)) ?? undefined)).toBe(bad);
		expect(ports.registry.writes).toBe(0);
	});

	it.each([
		["an empty list", "forked_from: []"],
		["null", "forked_from: null"],
	])(
		"forks a copy whose forked_from is %s as one with none, the list in its place",
		async (_name, line) => {
			const ports = copied();
			const none = descriptorText(ATLAS_UID, "ATL", "Atlas", [line]);
			ports.content.descriptor(COPY, none);
			const result = await fork(ports);
			expect(result).toMatchObject({
				ok: true,
				value: {
					outcome: "forked",
					project: { uid: NEW_UID, forked_from: [{ uid: ATLAS_UID, at: NOW }] },
				},
			});
			expect(decoder.decode((await ports.content.readDescriptorBytes(COPY)) ?? undefined)).toBe(
				none
					.replace(`uid: "${ATLAS_UID}"`, `uid: "${NEW_UID}"`)
					.replace(line, `forked_from:\n  - uid: "${ATLAS_UID}"\n    at: "${NOW}"`),
			);
			expect(ports.registry.entries.map((entry) => entry.uid)).toContain(NEW_UID);
		},
	);

	it("settles a fork killed before its descriptor was written, then asks again", async () => {
		const ports = copied();
		ports.content.beforeCreate = (path) => {
			if (path === ".shipfr/project.md") throw new Error("killed");
		};
		const killed = await fork(ports);
		expect(killed.ok).toBe(false);
		ports.content.beforeCreate = undefined;
		expect(await ports.runtime.openForks(COPY)).toHaveLength(1);
		expect(decoder.decode((await ports.content.readDescriptorBytes(COPY)) ?? undefined)).toBe(
			DESCRIPTOR,
		);

		const asked = await createShipfr(ports).addProject({ cwd: COPY });
		expect(asked).toMatchObject({ ok: false, error: { code: "project.copy_found" } });
		expect(await ports.runtime.openForks(COPY)).toStrictEqual([]);
		expect(await ports.runtime.interruptedWrites(NEW_UID)).toStrictEqual([]);
		expect(ports.content.settledDescriptors).toStrictEqual([
			{ root: COPY, temps: [".project.md.1.0000000a.tmp"] },
		]);
		expect(ports.registry.writes).toBe(0);
	});

	it("registers a fork killed after its descriptor was written, settling its entry", async () => {
		const ports = copied();
		const update = ports.registry.update.bind(ports.registry);
		ports.registry.update = async () => {
			throw new PortFailure({ code: "io.failure", message: "killed" });
		};
		const killed = await fork(ports);
		expect(killed.ok).toBe(false);
		ports.registry.update = update;
		const open = await ports.runtime.interruptedWrites(NEW_UID);
		expect(open).toMatchObject([{ operation: "project.fork", state: "open" }]);

		// A start leaves it, as for any unregistered project's entry.
		expect(await settleOnStart(ports)).toStrictEqual([
			{ kind: "skipped", project: NEW_UID, uid: NEW_UID, reason: "not registered" },
		]);

		const added = await createShipfr(ports).addProject({ cwd: COPY });
		expect(added).toMatchObject({
			ok: true,
			value: { outcome: "registered", project: { uid: NEW_UID, path: COPY } },
		});
		expect(await ports.runtime.interruptedWrites(NEW_UID)).toStrictEqual([]);
		expect(ports.registry.entries.map((entry) => entry.uid)).toStrictEqual([ATLAS_UID, NEW_UID]);
	});
});

describe("a race on one folder (review r1)", () => {
	it("a fork re-reads the descriptor under the copy's lock: one forked meanwhile is stale, nothing written", async () => {
		const ports = copied();
		const asked = await revisionAt(ports, COPY);
		// Another process forks the folder between this one's read and its lock.
		const other = descriptorText("019b3fa1-2ce8-7000-8000-0000000000bb", "ATL", "Atlas", [
			"forked_from:",
			`  - uid: "${ATLAS_UID}"`,
			`    at: "${NOW}"`,
		]);
		let raced = false;
		ports.locks.beforeLock = () => {
			if (raced) return;
			raced = true;
			ports.content.descriptor(COPY, other);
		};
		const result = await createShipfr(ports).addProject({
			cwd: COPY,
			copy: "fork",
			expected_revision: asked,
		});
		expect(result).toMatchObject({ ok: false, error: { code: "conflict.stale_revision" } });
		expect(decoder.decode((await ports.content.readDescriptorBytes(COPY)) ?? undefined)).toBe(
			other,
		);
		expect(ports.locks.taken[0]).toBe(ATLAS_UID);
		expect(ports.registry.writes).toBe(0);
		expect(ports.runtime.calls.filter((call) => call.startsWith("begin"))).toStrictEqual([]);
	});

	it("an attach takes the same lock and refuses a folder forked meanwhile", async () => {
		const ports = copied();
		ports.locks.beforeLock = () => {
			ports.content.descriptor(COPY, descriptorText(NEW_UID, "ATL", "Atlas"));
		};
		const result = await createShipfr(ports).addProject({ cwd: COPY, copy: "attach" });
		expect(result).toMatchObject({ ok: false, error: { code: "conflict.stale_revision" } });
		expect(ports.locks.taken).toStrictEqual([ATLAS_UID]);
		expect(ports.registry.writes).toBe(0);
	});
});

describe("detaching a checkout whose folder is gone (review r1)", () => {
	it("takes a path relative to the current folder", async () => {
		const ports = copied();
		ports.registry.entries = [{ ...atlas, checkouts: [{ path: "/gone/atlas", added_at: ADDED }] }];
		const detached = await createShipfr(ports).detachCheckout({
			cwd: "/copy",
			path: "../gone/./atlas/",
		});
		expect(detached.ok && detached.value.path).toBe("/gone/atlas");
		expect(ports.registry.entries).toStrictEqual([atlas]);
	});

	it.each([
		["/copy/../gone/./atlas/", "/gone/atlas"],
		["C:\\Users\\dana\\..\\gone\\atlas", "C:\\Users\\gone\\atlas"],
		["C:/Users/dana/../gone", "C:/Users/gone"],
		["\\\\server\\share\\.\\atlas", "\\\\server\\share\\atlas"],
	])("normalises %s", (given, expected) => {
		expect(normalised(given)).toBe(expected);
	});
});
