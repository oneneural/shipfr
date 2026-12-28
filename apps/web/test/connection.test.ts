import {
	answerLost,
	type ServiceClient,
	type SubscribeOptions,
	type SubscriptionEnd,
} from "@shipfr/client";
import type { Outcome, ServiceEvent, WebKey } from "@shipfr/contracts";
import { beforeEach, expect, test, vi } from "vitest";

// The store is the page's, one for each load, so each test loads its own.
let page: typeof import("../src/connection.ts");
beforeEach(async () => {
	vi.resetModules();
	page = await import("../src/connection.ts");
});

const event = (type: string, more: object = {}): ServiceEvent =>
	({ type, cursor: `${type}-1`, ...more }) as unknown as ServiceEvent;
const READY = event("ready");
const OTHER_RUN = event("resync", { reason: "other_run" });
const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });
const gone = (sent: boolean): Outcome<never> => ({
	ok: false,
	error: { code: "service.unavailable", message: "No answer.", details: { sent } },
});
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface Stream {
	readonly options: SubscribeOptions;
	readonly end: (end: SubscriptionEnd) => void;
}

/** A page following a service the test plays: its streams, its key and its version. */
function open(key: string | null) {
	const streams: Stream[] = [];
	const seen: { type: string; again: boolean }[] = [];
	const service = {
		key: (key === null ? gone(true) : ok({ key })) as Outcome<WebKey>,
		version: "1.0.0",
		asked: 0,
	};
	if (key !== null) page.openedWith(Promise.resolve(service.key));
	const controller = new AbortController();
	void page.follow(
		{
			subscribe: (options) =>
				new Promise((resolve) => {
					streams.push({ options, end: resolve });
					options.signal?.addEventListener("abort", () =>
						resolve({ reason: "aborted", cursor: undefined }),
					);
				}),
			webKey: () => {
				service.asked += 1;
				return Promise.resolve(service.key);
			},
			status: () => Promise.resolve(ok({ version: service.version })),
			onEvent: ({ type }, again) => seen.push({ type, again }),
			pause: tick,
		},
		controller.signal,
	);
	return {
		service,
		streams,
		seen,
		controller,
		now: (): Stream => {
			const last = streams.at(-1);
			if (last === undefined) throw new Error("No stream.");
			return last;
		},
	};
}

const stopped = (): SubscriptionEnd => ({
	reason: "stopped",
	cursor: "stopped-1",
	event: event("stopped") as Extract<ServiceEvent, { type: "stopped" }>,
});

test("goes on by itself when the same service answers again, and reads everything again", async () => {
	const p = open("own");
	await tick();
	p.now().options.onEvent(READY);
	await tick();
	expect(page.connectionNow()).toMatchObject({ connection: "live", away: null, replacedBy: null });

	p.now().end(stopped());
	await tick();
	expect(page.connectionNow()).toMatchObject({ connection: "stopped", away: "stopped" });
	await tick();
	expect(p.streams).toHaveLength(2);
	p.service.version = "1.1.0";
	p.now().options.onEvent(OTHER_RUN);
	await tick();
	expect(page.connectionNow()).toMatchObject({
		connection: "live",
		away: null,
		replacedBy: "1.1.0",
	});
	expect(p.seen).toEqual([
		{ type: "ready", again: false },
		{ type: "resync", again: true },
	]);
});

test("another key, or none, keeps everything off until the page's own service is back", async () => {
	const p = open("own");
	await tick();
	p.now().options.onEvent(READY);
	p.now().end(stopped());
	await tick();
	for (const key of [
		ok({ key: "another" }),
		{ ok: false, error: { code: "invalid_input", message: "No route." } } as const,
	]) {
		p.service.key = key;
		await vi.waitFor(() => expect(p.now().options.signal?.aborted).toBe(false));
		p.now().options.onEvent(OTHER_RUN);
		await vi.waitFor(() => expect(page.connectionNow().away).toBe("other"));
	}
	expect(p.seen).toEqual([{ type: "ready", again: false }]);

	p.service.key = ok({ key: "own" });
	await vi.waitFor(() => expect(p.now().options.signal?.aborted).toBe(false));
	p.now().options.onEvent(OTHER_RUN);
	await vi.waitFor(() => expect(page.connectionNow().away).toBeNull());
});

test("a dropped stream alone turns nothing off, but the service is known again before each call", async () => {
	const p = open("own");
	const sent: unknown[] = [];
	const client = page.whileAnswering({
		listIssues: (input: unknown) => {
			sent.push(input);
			return Promise.resolve(ok("issues"));
		},
	} as unknown as ServiceClient);
	await tick();
	p.now().options.onEvent(READY);
	p.now().options.onDrop?.();
	await tick();
	expect(page.connectionNow()).toMatchObject({ connection: "reconnecting", away: null });
	expect(await client.listIssues({ scope: { cwd: "a" } } as never)).toMatchObject({ ok: true });
	expect(p.service.asked).toBeGreaterThan(0);

	// Another program took the port before the page tried the stream again.
	p.service.key = ok({ key: "another" });
	expect(await client.listIssues({ scope: { cwd: "b" } } as never)).toMatchObject({
		error: { details: { sent: false } },
	});
	expect(sent).toEqual([{ scope: { cwd: "a" } }]);
});

test("a stream that drops again while the service is asked for its key refuses no call", async () => {
	const p = open("own");
	const client = page.whileAnswering({
		listIssues: () => Promise.resolve(ok("issues")),
	} as unknown as ServiceClient);
	await tick();
	p.now().options.onEvent(READY);
	p.now().options.onDrop?.();
	const answer = client.listIssues({} as never);
	p.now().options.onDrop?.();
	expect(await answer).toEqual(ok("issues"));
});

test("a page without a key goes on with the same run, and asks before another", async () => {
	const p = open(null);
	await tick();
	p.now().options.onEvent(READY);
	p.now().options.onDrop?.();
	await tick();
	expect(page.connectionNow().away).toBe("unreachable");
	p.now().options.onEvent(READY);
	await tick();
	expect(page.connectionNow().away).toBeNull();

	p.now().options.onDrop?.();
	p.now().options.onEvent(OTHER_RUN);
	await tick();
	expect(page.connectionNow().away).toBe("unsure");
	// A second drop doesn't make it the page's own.
	p.now().options.onDrop?.();
	p.now().options.onEvent(READY);
	await tick();
	expect(page.connectionNow().away).toBe("unsure");
	page.goOn();
	expect(page.connectionNow()).toMatchObject({ connection: "live", away: null });
});

test("a key that comes after a gap isn't taken as the page's own", async () => {
	const p = open(null);
	await tick();
	p.now().options.onEvent(READY);
	let give: (key: Outcome<WebKey>) => void = () => undefined;
	page.openedWith(
		new Promise((resolve) => {
			give = resolve;
		}),
	);
	p.now().end(stopped());
	await tick();
	give(ok({ key: "another" }));
	p.service.key = ok({ key: "another" });
	await tick();
	p.now().options.onEvent(OTHER_RUN);
	await tick();
	expect(page.connectionNow().away).toBe("unsure");
});

test("a write made while the service is away is refused, and nothing sends it later", async () => {
	const p = open("own");
	const createIssue = vi.fn(() => Promise.resolve(ok("made")));
	const client = page.whileAnswering({ createIssue } as unknown as ServiceClient);
	await tick();
	p.now().options.onEvent(READY);
	p.now().end(stopped());
	await tick();
	expect(await client.createIssue({ idempotency_key: "k1" } as never)).toMatchObject({
		error: { code: "service.unavailable", details: { sent: false } },
	});
	await vi.waitFor(() => expect(p.streams.length).toBeGreaterThan(1));
	p.now().options.onEvent(OTHER_RUN);
	await vi.waitFor(() => expect(page.isAway()).toBe(false));
	await tick();
	expect(createIssue).not.toHaveBeenCalled();
});

test("a call that took too long turns nothing off for good, with a key or without", async () => {
	for (const key of ["own", null]) {
		vi.resetModules();
		page = await import("../src/connection.ts");
		const p = open(key);
		const answers: Outcome<unknown>[] = [gone(true), ok("read")];
		const client = page.whileAnswering({
			listIssues: () => Promise.resolve(answers.shift()),
		} as unknown as ServiceClient);
		await tick();
		p.now().options.onEvent(READY);
		await client.listIssues({} as never);
		expect(await client.listIssues({} as never)).toEqual(ok("read"));
		expect(page.mayAskNow()).toBe(true);
	}
});

test("a write whose answer was lost says so, and goes again under its first key", async () => {
	const p = open("own");
	const answers: Outcome<unknown>[] = [gone(true), ok("made"), ok("another")];
	const keys: unknown[] = [];
	const client = page.whileAnswering({
		createEpic: (input: { idempotency_key: string }) => {
			keys.push(input.idempotency_key);
			return Promise.resolve(answers.shift());
		},
	} as unknown as ServiceClient);
	const create = (key: string, title = "Sharing") =>
		client.createEpic({ title, idempotency_key: key } as never);
	await tick();
	p.now().options.onEvent(READY);
	const own = p.service.key;
	p.service.key = gone(true);
	expect(await create("k1")).toMatchObject({ error: { details: { sent: true } } });
	// The form sends it once more at once: the service is gone, and "nothing was sent" would be untrue.
	expect(await create("k1")).toMatchObject({ error: { details: { sent: true } } });
	expect(keys).toEqual(["k1"]);

	p.service.key = own;
	expect(await create("k2")).toEqual(ok("made"));
	expect(await create("k3")).toEqual(ok("another"));
	expect(keys).toEqual(["k1", "k1", "k3"]);
});

/** The service's refusal of a call whose user it couldn't check (ADR 0033): this try never ran. */
const UNCHECKED: Outcome<never> = {
	ok: false,
	error: {
		code: "service.refused",
		message: "ShipFR couldn't check who is calling. Nothing was read or changed.",
		details: { reason: "owner_unchecked" },
	},
};

test("a lost write whose next try couldn't be checked still may have been saved, and keeps its first key", async () => {
	const p = open("own");
	// The first create lands and its answer is lost; the next is refused; the third is answered.
	const answers = [gone(true), UNCHECKED, null, UNCHECKED];
	const keys: string[] = [];
	const made = new Set<string>();
	const client = page.whileAnswering({
		createEpic: ({ idempotency_key: key }: { idempotency_key: string }) => {
			keys.push(key);
			const answer = answers.shift();
			if (answer !== UNCHECKED) made.add(key);
			return Promise.resolve(answer ?? ok("made"));
		},
	} as unknown as ServiceClient);
	const create = (key: string) =>
		client.createEpic({ title: "Sharing", idempotency_key: key } as never);
	await tick();
	p.now().options.onEvent(READY);
	const lost = await create("k1");
	expect(lost).toMatchObject({ error: { details: { sent: true } } });
	expect(await create("k2")).toEqual(lost);
	expect(await create("k3")).toEqual(ok("made"));
	expect(keys).toEqual(["k1", "k1", "k1"]);
	expect(made.size).toBe(1);
	// With no lost try before it, the refusal says its own words.
	expect(await create("k4")).toEqual(UNCHECKED);
});

test("an edit's own second send that couldn't be checked is told as lost", async () => {
	const p = open("own");
	const answers = [gone(true), UNCHECKED];
	const client = page.whileAnswering({
		editIssue: () => Promise.resolve(answers.shift()),
	} as unknown as ServiceClient);
	await tick();
	p.now().options.onEvent(READY);
	const input = { ref: "ATL-1", title: "Sharing", idempotency_key: "k1" } as never;
	// As `editing.ts` sends an edit: once more, the same, when its answer is lost.
	const first = await client.editIssue(input);
	expect(answerLost(first)).toBe(true);
	expect(answerLost(await client.editIssue(input))).toBe(true);
	expect(answers).toHaveLength(0);
});

test("a key whose write stopped halfway holds up no write under a revision, and still every other", async () => {
	const p = open("own");
	const pending = { ok: false, error: { code: "conflict.idempotency_pending", message: "" } };
	const keys: string[] = [];
	const stopped = ({ idempotency_key: key }: { idempotency_key: string }) => {
		keys.push(key);
		return Promise.resolve(keys.length === 1 ? gone(true) : key === keys[0] ? pending : ok("made"));
	};
	const client = page.whileAnswering({
		editIssue: stopped,
		createEpic: stopped,
	} as unknown as ServiceClient);
	await tick();
	p.now().options.onEvent(READY);
	const edit = (key: string) =>
		client.editIssue({ ref: "ATL-1", expected_revision: "r1", idempotency_key: key } as never);
	await edit("k1");
	expect(await edit("k1")).toEqual(pending);
	expect(await edit("k2")).toEqual(ok("made"));
	keys.length = 0;
	const create = (key: string) =>
		client.createEpic({ title: "Sharing", idempotency_key: key } as never);
	await create("k3");
	await create("k4");
	expect(await create("k5")).toEqual(pending);
	expect(keys).toEqual(["k3", "k3", "k3"]);
});

test("says that the service couldn't check who calls, never that it is another's, and goes on once it can", async () => {
	const unchecked = {
		code: "service.refused",
		message: "ShipFR couldn't check who is calling.",
		details: { reason: "owner_unchecked" },
	} as const;
	const p = open("own");
	await tick();
	p.now().options.onEvent(READY);
	await tick();

	// The stream drops, and the page's ask for its key is refused so too.
	p.service.key = { ok: false, error: unchecked };
	p.now().options.onDrop?.();
	await tick();
	expect(page.connectionNow()).toMatchObject({ connection: "stopped", away: "unchecked" });
	p.now().end({ reason: "refused", cursor: undefined, error: unchecked });
	await tick();
	expect(page.connectionNow()).toMatchObject({ connection: "stopped", away: "unchecked" });

	await tick();
	expect(p.streams).toHaveLength(2);
	p.service.key = ok({ key: "own" });
	p.now().options.onEvent(READY);
	await tick();
	expect(page.connectionNow()).toMatchObject({ connection: "live", away: null });
	p.controller.abort();
});

test.each([
	["comment", "addComment", { body: "+1" }],
	["new issue", "createIssue", { title: "+1" }],
	["note", "editIssue", { section: { name: "notes", mode: "append", text: "+1" } }],
	[
		"criterion",
		"editIssue",
		{ criteria: { section: "acceptance_criteria", action: "add", texts: ["+1"] } },
	],
] as const)(
	"a %s's own form keeps its key: the same text sent on purpose is never turned into the first one",
	async (what, method, input) => {
		const p = open(`own-${what}`);
		const answers: Outcome<unknown>[] = [gone(true), ok("one"), ok("two")];
		const keys: unknown[] = [];
		const client = page.whileAnswering({
			[method]: (sent: { idempotency_key: string }) => {
				keys.push(sent.idempotency_key);
				return Promise.resolve(answers.shift());
			},
		} as unknown as ServiceClient);
		const say = (key: string) => client[method]({ ...input, idempotency_key: key } as never);
		await tick();
		p.now().options.onEvent(READY);
		await say("k1");
		expect(await say("k1")).toEqual(ok("one"));
		expect(await say("k2")).toEqual(ok("two"));
		expect(keys).toEqual(["k1", "k1", "k2"]);
		// And after one that was lost, the form alone says which key the next has.
		answers.push(gone(true), ok("three"));
		await say("k3");
		expect(await say("k4")).toEqual(ok("three"));
		expect(keys.at(-1)).toBe("k4");
	},
);
