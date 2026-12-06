import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServiceClient } from "@shipfr/client";
import type { BacklogImportReport, Envelope, ServiceEvent, WebOpen } from "@shipfr/contracts";
import type { Browser } from "playwright-core";
import { describe, expect, it, onTestFinished } from "vitest";
import { machine } from "./harness.ts";
import { serviceFiles, shipfr, startService, until } from "./service-harness.ts";
import { browser, js, shows, showsLive } from "./web-harness.ts";

// SHIP-282.10 AC5: the service sees a Backlog.md import as one batch. The import is a ShipFR write: it publishes one
// `project.edited` (fields `import`) and the page reads the project again, showing the new issues within the live
// budget (`showsLive`, 2 s). The hundreds of file events the writes raise after it publish nothing more, and no stat check
// finds a change no file event announced. In the file-event project, since it waits on file events that must not
// matter.

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(browser === null)("a Backlog.md import through the service (SHIP-282.10)", () => {
	it("shows the imported issues live, as one change, with no dropped-event storm", async () => {
		const m = machine();
		expect(shipfr(["project", "create", "ATL", "--name", "Atlas"], m.home, m).code).toBe(0);
		cpSync(join(import.meta.dirname, "fixtures", "backlog-project"), join(m.home, "backlog"), {
			recursive: true,
		});
		const args = ["import", "backlog", "backlog", "--project", "ATL"];
		await startService(m);

		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service running");
		const events: ServiceEvent[] = [];
		const controller = new AbortController();
		onTestFinished(() => controller.abort());
		void createServiceClient({ address: record.address, token: record.token }).subscribe({
			onEvent: (event) => {
				events.push(event);
			},
			signal: controller.signal,
			retryMs: 50,
		});
		await until(() => events.some((e) => e.type === "ready"));

		const open = JSON.parse(
			shipfr(["open", "--no-browser", "--json"], m.home, m).stdout,
		) as Envelope<WebOpen>;
		if (!open.ok) throw new Error(JSON.stringify(open.error));
		const context = await (browser as Browser).newContext({
			viewport: { width: 1440, height: 900 },
		});
		onTestFinished(() => context.close());
		const page = await context.newPage();
		await page.goto(open.data.url);
		await page.goto(new URL("/projects/ATL", page.url()).href);
		// The empty project's page, with its event stream open.
		await shows(page, `document.body.textContent.includes("No issues yet")`);
		await page.evaluate("window.__sameDocument = true");

		const dry = JSON.parse(
			shipfr([...args, "--dry-run", "--json"], m.home, m).stdout,
		) as Envelope<BacklogImportReport>;
		if (!dry.ok) throw new Error(JSON.stringify(dry.error));
		const applied = shipfr(
			[...args, "--apply", "--source-revision", dry.data.source.revision, "--json"],
			m.home,
			m,
		);
		expect(applied.code).toBe(0);
		// Within the live budget of the import's end, without a reload.
		await showsLive(
			page,
			`["ATL-1", "ATL-1.1", "ATL-2", "ATL-6"].every((id) => document.querySelector('[data-issue="' + id + '"]') !== null)`,
		);
		expect(await js<boolean>(page, "window.__sameDocument === true")).toBe(true);

		// Past a whole 5 s stat check: one change for the import, whatever the system did with its file events.
		await sleep(6_000);
		const changes = events.flatMap((e) => (e.type === "change" ? [e] : []));
		expect(changes.map((c) => [c.kind, c.origin, c.fields])).toStrictEqual([
			["project.edited", "shipfr", ["import"]],
		]);
		// No storm: at most the one line that turns on the faster checks. macOS can deliver a burst's file events
		// seconds late (measured on a busy laptop: p90 2.7 s for 430 fsynced files), so a check may find a file first.
		const { log } = serviceFiles(m);
		const watch = (existsSync(log) ? readFileSync(log, "utf8") : "")
			.split("\n")
			.filter((line) => line.includes(" watch: "));
		expect(
			watch.filter((line) => !line.includes("a change came with no file event")),
		).toStrictEqual([]);
		expect(watch.length).toBeLessThanOrEqual(1);
	});
});
