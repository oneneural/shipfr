import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { Envelope, IssueShow, ServiceEvent } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { diagnosed } from "../../../test/file-events.ts";
import { machine } from "./harness.ts";
import { serviceFiles, shipfr, startService, until } from "./service-harness.ts";

// A watch event on a long path (SHIP-364.13, ADR 0036's long paths): an issue file whose path passes 260 characters,
// edited outside ShipFR while the service runs, reaches the board's event stream as an outside edit. It runs on every
// system: Windows has the limit, and Linux and macOS show the same flow without it.
// It waits for a file event, so it runs after the rest of the suite, one file at a time (vitest.config.ts, project
// shipfr-watch); the wait is an arrival check (service-harness `until`, 10 s).

type ChangeEvent = Extract<ServiceEvent, { type: "change" }>;

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe("an issue whose path passes 260 characters, edited outside ShipFR", () => {
	it("reaches the service's event stream as an outside edit, and the service reads the new revision", async () => {
		const m = machine();
		// Folders deep enough that the issue file's path passes 260 characters wherever the temporary folder is.
		const deep = ["a", "b", "c", "d"].map((letter) => letter.repeat(60)).join("/");
		const atlas = m.project("atlas", `${deep}/atlas`);
		const issues = join(atlas, ".shipfr", "issues");
		const name = readdirSync(issues).find((file) => file.startsWith("ATL-42-"));
		expect(name).toBeDefined();
		const file = join(issues, name ?? "");
		expect(file.length).toBeGreaterThan(260);
		// Registered in-process, since a process can't start in a folder this long on Windows; the binary and the
		// service then run from the short home, naming the project by its key.
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		await startService(m);

		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service running");
		const client = createServiceClient({ address: record.address, token: record.token });
		const events: ServiceEvent[] = [];
		const controller = new AbortController();
		cleanups.push(() => controller.abort());
		void client.subscribe({
			onEvent: (event) => events.push(event),
			signal: controller.signal,
			retryMs: 50,
		});
		await until(() => events.some((e) => e.type === "ready"));
		const edits = (): ChangeEvent[] =>
			events.filter(
				(e): e is ChangeEvent =>
					e.type === "change" && e.kind === "issue.edited" && e.issue?.id === "ATL-42",
			);

		const show = (): IssueShow => {
			const run = shipfr(["issue", "show", "ATL-42", "--project", "ATL", "--json"], m.home, m);
			const envelope = JSON.parse(run.stdout) as Envelope<IssueShow>;
			if (!envelope.ok) throw new Error(run.stdout);
			return envelope.data;
		};
		const before = show().issue.revision;

		appendFileSync(file, "\nA line from an editor.\n");
		// Arrival check.
		await diagnosed(() => until(() => edits().length > 0));
		const after = show();
		expect(after.issue.revision).not.toBe(before);
		expect(edits()[0]).toMatchObject({
			kind: "issue.edited",
			origin: "external",
			project: { key: "ATL" },
			issue: { id: "ATL-42", file: name, previous_file: null },
			revision: after.issue.revision,
		});
		expect(after.issue.body).toContain("A line from an editor.");
	});
});
