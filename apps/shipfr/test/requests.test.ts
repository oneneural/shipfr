import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
	IssueCreate,
	Outcome,
	RequestAsk,
	RequestList,
	RequestResolve,
	RequestShow,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { serviceFiles, startService } from "./service-harness.ts";

// ADR 0029: requests to people, one file each in .shipfr/requests/, asked and read from the CLI and the service's
// token routes, the first answer winning, and a sealed answer still counting after the service restarts.

type M = ReturnType<typeof machine>;

const REQUESTS = join(".shipfr", "requests");

async function withIssue(): Promise<{ m: M; atlas: string; ref: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	const created = success<IssueCreate>(
		await m.run(["issue", "create", "--title", "Pick the service port", "--json"], atlas),
	).data;
	return { m, atlas, ref: created.issue.id ?? "" };
}

const requestFiles = (atlas: string): string[] =>
	existsSync(join(atlas, REQUESTS)) ? readdirSync(join(atlas, REQUESTS)).sort() : [];

describe("requests from the CLI (ADR 0029)", () => {
	it("asks, lists and shows a decision, refuses an answer without a terminal, and lets the asker withdraw it", async () => {
		const { m, atlas, ref } = await withIssue();
		const asAgent = { SHIPFR_ACTOR: "ship-cl" };
		const askArgs = [
			"issue",
			"ask",
			ref,
			"Which port should the service use?",
			"--option",
			"a=4660",
			"--option",
			"b=4670",
			"--describe",
			"b=Further from the others",
			"--idempotency-key",
			"k-1",
			"--json",
		];
		const asked = success<RequestAsk>(await m.runWith(asAgent, askArgs, atlas)).data;
		const id = `${ref}-q1`;
		expect(asked.request).toMatchObject({
			id,
			kind: "decision",
			answer_by: "person",
			state: "pending",
			actor: "ship-cl",
			via: "cli",
			options: [
				{ key: "a", label: "4660" },
				{ key: "b", label: "4670", description: "Further from the others" },
			],
		});
		expect(requestFiles(atlas)).toStrictEqual([`${id}.md`]);
		const text = readFileSync(join(atlas, REQUESTS, `${id}.md`), "utf8");
		expect(text).toContain(`id: "${id}"\n`);
		expect(text).toContain("kind: decision\n");
		expect(text).toContain("answer_by: person\n");

		// The same call with the same key resends the first request; nothing new is written.
		const again = success<RequestAsk>(await m.runWith(asAgent, askArgs, atlas)).data;
		expect(again.request.id).toBe(id);
		expect(requestFiles(atlas)).toStrictEqual([`${id}.md`]);

		const human = await m.run(["request", "list"], atlas);
		expect(human.code, human.stderr).toBe(0);
		expect(human.stdout).toContain(id);
		expect(human.stdout).toContain("pending");
		const shown = await m.run(["request", "show", id], atlas);
		expect(shown.stdout).toContain("Which port should the service use?");
		expect(shown.stdout).toContain("Waiting for a person's answer");

		// No terminal here, so a person's request is refused, and the asker can't answer its own.
		const read = ["--expected-revision", asked.request.revision ?? ""];
		const noTerminal = await m.run(
			["request", "answer", id, "--option", "a", "--actor", "dana", ...read, "--json"],
			atlas,
		);
		expect(noTerminal.code, noTerminal.stdout).toBe(5);
		expect(failed(noTerminal).error.code).toBe("request.person_required");
		const own = failed(
			await m.runWith(
				asAgent,
				["request", "answer", id, "--option", "a", ...read, "--json"],
				atlas,
			),
		);
		expect(own.error.code).toBe("request.own_request");

		// Someone else can't withdraw it from a program; the asker can.
		expect(
			failed(
				await m.run(["request", "withdraw", id, "--actor", "ship-cx", ...read, "--json"], atlas),
			).error.code,
		).toBe("request.person_required");
		const withdrawn = success<RequestResolve>(
			await m.runWith(
				asAgent,
				["request", "withdraw", id, "--reason", "Found it in the docs", ...read, "--json"],
				atlas,
			),
		).data;
		expect(withdrawn.request).toMatchObject({ state: "withdrawn", resolution: { counts: true } });
		expect(requestFiles(atlas)).toStrictEqual([`${id}-resolution.md`, `${id}.md`]);
		const pending = success<RequestList>(await m.run(["request", "list", "--json"], atlas)).data;
		expect(pending.requests).toStrictEqual([]);
		const all = success<RequestList>(
			await m.run(["request", "list", "--state", "all", "--json"], atlas),
		).data;
		expect(all.requests.map((r) => [r.id, r.state])).toStrictEqual([[id, "withdrawn"]]);
		expect((await m.run(["request", "show", `${ref}-q9`, "--json"], atlas)).code).toBe(3);
	});
});

describe("requests through the service (ADR 0029)", () => {
	it("answers through the token routes, the first answer winning, and still counts the answer after a restart", async () => {
		const { m, atlas, ref } = await withIssue();
		const id = `${ref}-q1`;
		const service = await startService(m);
		const token = serviceFiles(m).read()?.token ?? "";
		const call = async <T>(method: string, body: unknown): Promise<Outcome<T>> =>
			(await (
				await fetch(`${service.address}/v1/${method}`, {
					method: "POST",
					headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
					body: JSON.stringify(body),
				})
			).json()) as Outcome<T>;
		const scope = { cwd: atlas };

		const asked = await call<RequestAsk>("askRequest", {
			scope,
			ref,
			kind: "question",
			title: "Is 4660 free on the build machine?",
			author: { actor: "ship-cl", via: "mcp claude-code", agent: "ship-cl" },
		});
		expect(asked).toMatchObject({ ok: true, value: { request: { id, state: "pending" } } });
		const revision = asked.ok ? (asked.value.request.revision ?? "") : "";

		// A program can't answer as the page.
		const asWeb = await call("answerRequest", {
			scope,
			id,
			request_revision: revision,
			body: "Yes.",
			author: { actor: "dana", via: "web" },
		});
		expect(asWeb).toMatchObject({ ok: false, error: { code: "invalid_input" } });
		const stale = await call("answerRequest", {
			scope,
			id,
			request_revision: `sha256:${"0".repeat(64)}`,
			body: "Yes.",
			author: { actor: "dana", via: "terminal" },
		});
		expect(stale).toMatchObject({ ok: false, error: { code: "conflict.stale_revision" } });

		const answered = await call<RequestResolve>("answerRequest", {
			scope,
			id,
			request_revision: revision,
			body: "Yes, nothing listens there.",
			author: { actor: "dana", via: "terminal" },
		});
		expect(answered).toMatchObject({
			ok: true,
			value: { request: { state: "answered", resolution: { actor: "dana", counts: true } } },
		});
		const second = await call("answerRequest", {
			scope,
			id,
			request_revision: revision,
			body: "No.",
			author: { actor: "lee", via: "terminal" },
		});
		expect(second).toMatchObject({
			ok: false,
			error: {
				code: "request.resolved",
				details: { id, state: "answered", resolution: { actor: "dana" } },
			},
		});

		// Stopped and started again, the service still reads the answer as sealed and counting.
		expect((await m.run(["service", "stop"], atlas)).code).toBe(0);
		const restarted = await startService(m);
		expect(serviceFiles(m).read()?.token).not.toBe(token);
		const shown = success<RequestShow>(await m.run(["request", "show", id, "--json"], atlas)).data;
		expect(shown.request).toMatchObject({
			state: "answered",
			resolution: {
				actor: "dana",
				via: "terminal",
				counts: true,
				body: "Yes, nothing listens there.",
			},
		});
		const listed = await (
			await fetch(`${restarted.address}/v1/listRequests`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${serviceFiles(m).read()?.token ?? ""}`,
				},
				body: JSON.stringify({ scope, state: ["answered"] }),
			})
		).json();
		expect(listed).toMatchObject({ ok: true, value: { requests: [{ id, state: "answered" }] } });
	});
});
