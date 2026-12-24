import { createHmac } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type NewIssueFile, PortFailure, type WritePlan } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { expectMode, expectPrivate, LOOSER_MODE } from "../../../test/private.ts";
import {
	createFileContentStore,
	createReviewSeals,
	createSealChecks,
	nodeFolderGuard,
	REVIEW_KEY_FILE,
} from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0026, SHIP-329.2: review files in .shipfr/reviews/, one per review, sealed with the data folder's review key.

const MESSAGE = 'shipfr-review-seal-v1\nuid="x"\nbody=null\n';
const hmac = (key: Buffer, message: string): string =>
	`hmac-sha256:${createHmac("sha256", key).update(message, "utf8").digest("hex")}`;

describe("the review key", () => {
	it("is made with the first seal, 32 bytes at 0600, never in the answer, and seals by HMAC-SHA256", async () => {
		const data = join(tempFolder(), "data");
		const seals = createReviewSeals(data);
		// A check never makes the key.
		expect(await seals.check(MESSAGE, hmac(Buffer.alloc(32), MESSAGE))).toBe("no_key");
		expect(existsSync(join(data, REVIEW_KEY_FILE))).toBe(false);
		const seal = await seals.seal(MESSAGE);
		const key = readFileSync(join(data, REVIEW_KEY_FILE));
		expect(key).toHaveLength(32);
		await expectPrivate(join(data, REVIEW_KEY_FILE), 0o600, nodeFolderGuard.read);
		expect(seal).toBe(hmac(key, MESSAGE));
		expect(seal).not.toContain(key.toString("hex"));
		expect(await seals.check(MESSAGE, seal)).toBe("verified");
		expect(await seals.check(`${MESSAGE}x`, seal)).toBe("bad_seal");
		expect(await seals.check(MESSAGE, "hmac-sha256:nothex")).toBe("bad_seal");
		// No temporary file is left beside it.
		expect(readdirSync(data)).toStrictEqual([REVIEW_KEY_FILE]);
	});

	it("is checked by doctor's seal checks without its looser mode being set back (ADR 0034)", async () => {
		const data = join(tempFolder(), "data");
		const seal = await createReviewSeals(data).seal(MESSAGE);
		const path = join(data, REVIEW_KEY_FILE);
		chmodSync(path, LOOSER_MODE);
		expect(await createSealChecks(data).check(MESSAGE, seal)).toBe("verified");
		expectMode(path, LOOSER_MODE);
		// The seals' own check repairs it.
		expect(await createReviewSeals(data).check(MESSAGE, seal)).toBe("verified");
		expectMode(path, 0o600);
	});

	it("is the same key for two writers sealing at once", async () => {
		const data = join(tempFolder(), "data");
		const [a, b] = await Promise.all([
			createReviewSeals(data).seal(MESSAGE),
			createReviewSeals(data).seal(MESSAGE),
		]);
		expect(a).toBe(b);
		expect(await createReviewSeals(data).check(MESSAGE, a)).toBe("verified");
	});

	it("counts at once when it is deleted (a new one is made with the next seal) or replaced", async () => {
		const data = join(tempFolder(), "data");
		const seals = createReviewSeals(data);
		const first = await seals.seal(MESSAGE);
		unlinkSync(join(data, REVIEW_KEY_FILE));
		expect(await seals.check(MESSAGE, first)).toBe("no_key");
		const second = await seals.seal(MESSAGE);
		expect(second).not.toBe(first);
		expect(await seals.check(MESSAGE, first)).toBe("bad_seal");
		writeFileSync(join(data, REVIEW_KEY_FILE), Buffer.alloc(32, 9), { mode: 0o600 });
		expect(await seals.check(MESSAGE, second)).toBe("bad_seal");
	});

	it("is never used or replaced when it isn't a regular file of 32 bytes, and a loose mode is set back to 0600", async () => {
		const data = join(tempFolder(), "data");
		mkdirSync(data);
		const path = join(data, REVIEW_KEY_FILE);
		writeFileSync(path, "short");
		const seals = createReviewSeals(data);
		await expect(seals.seal(MESSAGE)).rejects.toBeInstanceOf(PortFailure);
		expect(await seals.check(MESSAGE, hmac(Buffer.alloc(32), MESSAGE))).toBe("no_key");
		expect(readFileSync(path, "utf8")).toBe("short");
		unlinkSync(path);
		symlinkSync(join(data, "elsewhere"), path);
		await expect(seals.seal(MESSAGE)).rejects.toBeInstanceOf(PortFailure);
		unlinkSync(path);
		writeFileSync(path, Buffer.alloc(32, 1));
		chmodSync(path, LOOSER_MODE);
		expect(await seals.seal(MESSAGE)).toBe(hmac(Buffer.alloc(32, 1), MESSAGE));
		expectMode(path, 0o600);
	});
});

describe("review files on disk", () => {
	const NAME = "ATL-1-r1.md";
	const FILE: NewIssueFile = {
		fields: [
			{ key: "schema_version", value: 1 },
			{ key: "id", value: "ATL-1-r1", quote: true },
			{ key: "decision", value: "approved" },
		],
		body: "1. Do it.\n",
	};
	const CREATED = '---\nschema_version: 1\nid: "ATL-1-r1"\ndecision: approved\n---\n1. Do it.\n';

	function project(): string {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr"));
		writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
		return root;
	}

	it("creates the folder and the file, journaled first, lists, stamps and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		const plans: WritePlan[] = [];
		const created = await store.createReviewFile(root, NAME, FILE, {
			begin: async (plan) => {
				plans.push(plan);
			},
		});
		expect(created.kind).toBe("created");
		expect(plans).toMatchObject([{ file: NAME }]);
		expect(readFileSync(join(root, ".shipfr", "reviews", NAME), "utf8")).toBe(CREATED);
		expect(await store.listReviewFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		const stamps = await store.stampReviewFiles(root);
		expect(stamps.kind === "read" ? stamps.files.map((f) => f.name) : stamps).toStrictEqual([NAME]);
		const read = await store.readReviewFile(root, NAME);
		expect(read.kind === "read" && read.source.ok ? read.source.data.decision : read).toBe(
			"approved",
		);
		expect(
			await store.createReviewFile(root, NAME, { fields: FILE.fields, body: "Theirs.\n" }),
		).toStrictEqual({ kind: "exists" });
		expect(readFileSync(join(root, ".shipfr", "reviews", NAME), "utf8")).toBe(CREATED);
	});

	it("lists a missing folder as empty, and refuses a name that isn't a review file's", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listReviewFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect((await store.readReviewFile(root, "../issues/x.md")).kind).toBe("unreadable");
		expect((await store.readReviewFile(root, ".hidden.md")).kind).toBe("unreadable");
		expect((await store.readReviewFile(root, NAME)).kind).toBe("missing");
	});
});
