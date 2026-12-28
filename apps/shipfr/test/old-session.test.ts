import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API_VERSION_HEADER, categoryOf, type Outcome, type ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine } from "./harness.ts";
import { serviceFiles, shipfr, startService } from "./service-harness.ts";

// AC-1 of SHIP-421 (ADR 0035): an MCP session of a released ShipFR keeps working against a newer service of its API
// major. test/fixtures/sessions/<version>.json holds what that release's own `shipfr mcp start` sent its service, call
// by call, and was answered (`pnpm release:upgrade <tarball> --record`). Each is sent again to this build's service,
// which is stopped and started half way, as an upgrade does, with the session's claim live.

const sessions = join(import.meta.dirname, "fixtures", "sessions");

interface Recorded {
	readonly version: string;
	readonly calls: readonly {
		readonly path: string;
		readonly api: string;
		readonly body: unknown;
		readonly answer: Outcome<unknown>;
	}[];
}

/**
 * Walks a recorded answer beside this build's: `gone` gets the path of each key or list item the release read that this
 * build no longer gives, or gives as another type, and `now` each value that differs, such as an ID or a revision, which
 * the session sends back in later calls.
 */
function compare(was: unknown, is: unknown, at: string, gone: string[], now: Map<string, string>) {
	// A value that may be null says nothing of its type.
	if (was === null || (is === null && at !== "")) return;
	if (typeof was !== typeof is || Array.isArray(was) !== Array.isArray(is)) {
		gone.push(`${at}: ${typeof was}, now ${typeof is}`);
	} else if (typeof was === "string" && typeof is === "string") {
		if (was !== is && was.length >= 8) now.set(was, is);
	} else if (typeof was === "object" && is !== null) {
		for (const [key, value] of Object.entries(was)) {
			const next = is as Record<string, unknown>;
			if (Object.hasOwn(next, key)) compare(value, next[key], `${at}.${key}`, gone, now);
			else gone.push(`${at}.${key}: gone`);
		}
	}
}

/** The body as this run's session would send it: its own folder, IDs and revisions in place of the recorded ones. */
function bodyNow(value: unknown, home: string, now: ReadonlyMap<string, string>): unknown {
	return JSON.parse(JSON.stringify(value), (_key, text: unknown) =>
		typeof text === "string" ? (now.get(text) ?? text.replaceAll("{home}", home)) : text,
	);
}

const failure = (error: ShipfrError): string => `${categoryOf(error)} (${error.code})`;

describe("a released agent session against this build's service", () => {
	it.each(readdirSync(sessions))(
		"%s: every call is answered as it was, across a restart",
		async (file) => {
			const recorded = JSON.parse(readFileSync(join(sessions, file), "utf8")) as Recorded;
			expect(recorded.calls.length).toBeGreaterThan(10);
			const m = machine();
			const project = m.folder("atlas");
			m.folder("atlas/docs");
			const add = ["project", "add", "--init", "--key", "ATL", "--name", "Atlas"];
			expect(shipfr(add, project, m).code).toBe(0);
			await startService(m);
			const token = (): string | undefined => serviceFiles(m).read()?.token;
			const first = token();
			const problems: string[] = [];
			const now = new Map<string, string>();
			const claim = recorded.calls.findIndex(({ path }) => path === "/v1/claimIssue");
			expect(claim).toBeGreaterThan(-1);
			for (const [index, { path, api, body, answer }] of recorded.calls.entries()) {
				if (index === claim + 2) {
					expect(shipfr(["service", "stop"], m.home, m).code).toBe(0);
					await startService(m);
					expect(token()).not.toBe(first);
				}
				const service = serviceFiles(m).read();
				if (service === null) throw new Error("no service");
				const response = await fetch(`${service.address}${path}`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						// A connection of its own: the restart takes the same port, and blocks this process while it runs, so a
						// kept connection to the stopped service would still look open here.
						connection: "close",
						authorization: `Bearer ${service.token}`,
						[API_VERSION_HEADER]: api,
					},
					body: JSON.stringify(bodyNow(body, m.home, now)),
				});
				const outcome = (await response.json()) as Outcome<unknown>;
				const where = `${index} ${path}`;
				if (answer.ok && outcome.ok) compare(answer.value, outcome.value, where, problems, now);
				else if (!outcome.ok && (answer.ok || failure(answer.error) !== failure(outcome.error))) {
					problems.push(`${where}: now ${failure(outcome.error)} ${outcome.error.message}`);
				} else if (outcome.ok) problems.push(`${where}: refused then, answered now`);
			}
			expect(problems).toStrictEqual([]);
		},
	);

	it("is compared by what it read: a key gone or of another type is a problem, one added is not", () => {
		const gone: string[] = [];
		const now = new Map<string, string>();
		compare(
			{ id: "aaaaaaaa", list: [{ n: 1 }, { n: 2 }], set: "x", maybe: null },
			{ id: "bbbbbbbb", list: [{ n: "1" }, {}], set: "x", maybe: 1, more: true },
			"r",
			gone,
			now,
		);
		expect(gone).toStrictEqual(["r.list.0.n: number, now string", "r.list.1.n: gone"]);
		expect([...now]).toStrictEqual([["aaaaaaaa", "bbbbbbbb"]]);
	});
});
