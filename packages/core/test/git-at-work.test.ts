import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, type GitLock, settleOnStart } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryGit,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-714, ADR 0008: Git changes a checkout's files first and HEAD last, so a write waits for a Git command at work
// there, before its lock, and is refused as retryable while one stays. Git is the fake in memory-ports.

const REPO = "/dev/atlas";
const COMMON = "/dev/atlas/.git";
const A: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "cli" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "dana", via: "cli" };
const LOCK: GitLock = { path: `${COMMON}/index.lock`, ageMs: 6000 };

function setup() {
	const content = new MemoryContent()
		.descriptor(REPO, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(REPO, "ATL-1-one.md", issueText(1));
	const git = { common_dir: COMMON, branch: "refs/heads/main" };
	const entry = { uid: ATLAS_UID, path: REPO, added_at: "2026-11-01T09:00:00Z", git };
	const ports = memoryPorts(content, new MemoryRegistry().with(entry));
	const main = ports.git.add(REPO, COMMON, "main");
	const api = createShipfr(ports);
	const scope = { cwd: REPO };
	/** Whether each wait for Git came under the lock, and what ends it. */
	const waits: ("before" | "under")[] = [];
	let onWait: () => void = () => undefined;
	ports.git.onWait = () => {
		waits.push(ports.locks.held.size > 0 ? "under" : "before");
		onWait();
	};
	/** Runs `change` at the `nth` look at HEAD under each hold of the lock: 1 is the gate's, 2 the one before a change. */
	const atLook = (nth: number, change: (hold: number) => void): void => {
		const headMark = ports.git.headMark.bind(ports.git);
		let hold = 0;
		let looks = 0;
		ports.git.headMark = (folder) => {
			if (ports.locks.held.size > 0) {
				if (ports.locks.taken.length !== hold) looks = 0;
				hold = ports.locks.taken.length;
				looks += 1;
				if (looks === nth) change(hold);
			}
			return headMark(folder);
		};
	};
	return {
		ports,
		content,
		api,
		main,
		scope,
		waits,
		atLook,
		whenWaiting: (run: () => void) => {
			onWait = run;
		},
		create: (key?: string) =>
			api.createIssue({
				scope,
				title: "Two",
				...(key === undefined ? {} : { idempotency_key: key }),
			}),
		names: () => [...(content.issues.get(REPO)?.keys() ?? [])],
		executions: () => [...(content.executions.get(REPO)?.keys() ?? [])],
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("a write while a Git command is at work in the registered checkout", () => {
	it("waits for it before the lock, and then writes", async () => {
		const t = setup();
		t.ports.git.lock = LOCK;
		t.whenWaiting(() => {
			t.ports.git.lock = null;
		});
		value(await t.create());
		expect(t.waits).toStrictEqual(["before"]);
		expect(t.ports.locks.taken).toHaveLength(1);
	});

	it("is refused when it stays, naming the lock file, its age and what to do, and writes nothing", async () => {
		const t = setup();
		t.ports.git.lock = LOCK;
		const refused = error(await t.create());
		expect(refused).toMatchObject({
			code: "store.git_busy",
			details: { registered_path: REPO, lock_path: LOCK.path, lock_seconds: 6 },
		});
		expect(refused.message).toContain(`${LOCK.path} has been there for 6 seconds`);
		expect(refused.hint).toContain(`delete ${LOCK.path}`);
		expect(t.names()).toStrictEqual(["ATL-1-one.md"]);
		expect(t.waits).toStrictEqual(["before"]);
		const dry = await t.api.createIssue({ scope: t.scope, title: "Two", dry_run: true });
		expect(error(dry).code).toBe("store.git_busy");
	});

	it("says the age in the largest unit, and none for a time in the future", async () => {
		const t = setup();
		for (const [ageMs, said] of [
			[1000, "has been there for 1 second."],
			[119_000, "has been there for 1 minute."],
			[7_200_000, "has been there for 2 hours."],
			[3 * 86_400_000, "has been there for 3 days."],
			[null, "is there."],
		] as const) {
			t.ports.git.lock = { path: LOCK.path, ageMs };
			expect(error(await t.create()).message).toContain(`${LOCK.path} ${said}`);
		}
	});

	it("sees a switch that ended while it waited", async () => {
		const t = setup();
		t.ports.git.lock = LOCK;
		t.whenWaiting(() => {
			t.ports.git.lock = null;
			MemoryGit.switch(t.main, "other");
		});
		expect(error(await t.create()).code).toBe("conflict.branch_switched");
	});

	it("waits again for one that comes while it takes the lock, and after three tries is refused without waiting there", async () => {
		const t = setup();
		t.whenWaiting(() => {
			t.ports.git.lock = null;
		});
		t.atLook(1, () => {
			t.ports.git.lock = LOCK;
		});
		expect(error(await t.create()).code).toBe("store.git_busy");
		expect(t.waits).toStrictEqual(["before", "before"]);
		expect(t.ports.locks.taken).toHaveLength(4);
		expect(t.names()).toStrictEqual(["ATL-1-one.md"]);
	});

	it("is never refused for a new index alone, however often it is replaced", async () => {
		const t = setup();
		t.ports.git.recent = true;
		t.atLook(1, () => {
			t.ports.git.recent = true;
		});
		t.atLook(2, () => {
			t.ports.git.recent = true;
		});
		value(await t.create());
		expect(t.waits).not.toContain("under");
	});

	it("leaves the settling of an interrupted write for later", async () => {
		const t = setup();
		await t.ports.runtime.beginWrite({
			projectUid: ATLAS_UID,
			operation: "issue.edit",
			key: null,
			issueUid: null,
			issueId: "ATL-1",
			file: "ATL-1-one.md",
			expectedRevision: "sha256:0",
			newRevision: "sha256:1",
			temps: [],
			planned: null,
			startedAt: "2026-11-01T09:00:00Z",
		});
		t.ports.git.lock = LOCK;
		expect(await settleOnStart(t.ports)).toMatchObject([
			{ kind: "skipped", reason: expect.stringContaining(LOCK.path) },
		]);
		t.ports.git.lock = null;
		expect(await settleOnStart(t.ports)).toMatchObject([{ kind: "settled" }]);
	});
});

describe("a Git command that comes between the gate and the write's first change", () => {
	it("sends the write back to wait, and it is made once, under its key", async () => {
		const t = setup();
		t.atLook(2, (hold) => {
			if (hold === 1) t.ports.git.lock = LOCK;
		});
		t.whenWaiting(() => {
			t.ports.git.lock = null;
		});
		const made = value(await t.create("k1"));
		expect(t.ports.locks.taken).toHaveLength(2);
		expect(t.names()).toHaveLength(2);
		expect(value(await t.create("k1")).issue.uid).toBe(made.issue.uid);
		expect(t.names()).toHaveLength(2);
	});

	it("is seen when it came and went, by HEAD", async () => {
		const t = setup();
		t.atLook(2, () => MemoryGit.switch(t.main, "other"));
		expect(error(await t.create()).code).toBe("conflict.branch_switched");
		expect(t.names()).toStrictEqual(["ATL-1-one.md"]);
	});

	it("refuses the write as retryable when one comes each time, and frees its key", async () => {
		const t = setup();
		let on = true;
		t.atLook(2, () => {
			if (on) t.ports.git.lock = LOCK;
		});
		t.whenWaiting(() => {
			t.ports.git.lock = null;
		});
		expect(error(await t.create("k1")).code).toBe("store.git_busy");
		expect(t.names()).toStrictEqual(["ATL-1-one.md"]);
		on = false;
		t.ports.git.lock = null;
		value(await t.create("k1"));
	});

	it("grants a claim with its attempt once, and ends a release once", async () => {
		const t = setup();
		t.atLook(2, (hold) => {
			if (hold % 2 === 1) t.ports.git.lock = LOCK;
		});
		t.whenWaiting(() => {
			t.ports.git.lock = null;
		});
		const claimed = value(
			await t.api.claimIssue({ scope: t.scope, ref: "ATL-1", holder: A, start: true }),
		);
		expect(claimed.change).toBe("claimed");
		expect(t.executions()).toHaveLength(1);
		const released = value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-1", holder: A }));
		expect(released).toMatchObject({ change: "released", execution: { change: "ended" } });
		expect(t.ports.locks.taken).toHaveLength(4);
	});
});

describe("claims while a Git command stays at work", () => {
	it("are renewed, released and revoked, and no new one is granted", async () => {
		const t = setup();
		value(await t.api.claimIssue({ scope: t.scope, ref: "ATL-1", holder: A, start: true }));
		t.ports.git.lock = LOCK;
		value(await t.api.renewClaim({ scope: t.scope, ref: "ATL-1", holder: A }));
		// A renewal doesn't even wait.
		expect(t.waits).toStrictEqual([]);
		const [file = ""] = t.executions();
		const before = t.content.executions.get(REPO)?.get(file);
		value(await t.api.releaseClaim({ scope: t.scope, ref: "ATL-1", holder: A }));
		expect(t.content.executions.get(REPO)?.get(file)).toStrictEqual(before);
		expect(error(await t.api.claimIssue({ scope: t.scope, ref: "ATL-1", holder: B })).code).toBe(
			"store.git_busy",
		);
		t.ports.git.lock = null;
		value(await t.api.claimIssue({ scope: t.scope, ref: "ATL-1", holder: B, start: true }));
		// The end the release couldn't write is in the file now.
		expect(t.content.executions.get(REPO)?.get(file)).not.toStrictEqual(before);
		t.ports.git.lock = LOCK;
		value(await t.api.revokeClaim({ scope: t.scope, ref: "ATL-1", actor: "dana" }));
	});
});

describe("a new project while a Git command is at work around it", () => {
	it("isn't made in the checkout, nor in a folder there that isn't made yet", async () => {
		const t = setup();
		t.content.folder(`${REPO}/tools`);
		t.ports.git.lock = LOCK;
		const init = { key: "TOO", name: "Tools" };
		const add = () => t.api.addProject({ cwd: `${REPO}/tools`, init });
		expect(error(await add()).code).toBe("store.git_busy");
		t.ports.git.lock = null;
		value(await add());
	});
});
