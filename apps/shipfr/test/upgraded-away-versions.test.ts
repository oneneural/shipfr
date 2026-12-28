import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ServiceRecord } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { ranAs, serviceFiles, shipfr, startService } from "./service-harness.ts";
import {
	call,
	environment,
	install,
	keepsClaim,
	leaving,
	prepared,
	pretending,
	running,
	servicesOf,
	session,
	version,
	worked,
} from "./upgraded-harness.ts";

// SHIP-685 and SHIP-421: a session whose own files are gone starts the installed ShipFR, which can be of any version, or
// finds an older service.

describe("a session whose files are gone, and a service of another version", () => {
	it("leaves an older service running, since it might have none to start in its place", async () => {
		const { m, project } = prepared();
		const { pid } = await startService(m);
		const { record } = serviceFiles(m);
		const old = JSON.parse(readFileSync(record, "utf8")) as ServiceRecord;
		writeFileSync(record, JSON.stringify({ ...old, version: "0.0.1-old" }));
		const client = await session(m, project, { entry: version(m, "old", leaving), path: [] });
		const shown = await call(client, "project_show");
		expect(shown, JSON.stringify(shown)).toMatchObject({ ok: true });
		if (!shown.ok) return;
		expect(shown.meta.warnings.map(({ message }) => message).join()).toContain(
			"was upgraded or removed since it started",
		);
		expect(running(m).pid).toBe(pid);
	});

	it("uses an installed ShipFR that is older, says so once, and never replaces it", async () => {
		const { m, project } = prepared();
		const past = pretending({ version: "0.0.1-old", api_version: "1.0" });
		const { client, entry } = await worked(m, project, {
			path: [install(m, "past", undefined, past)],
		});
		rmSync(dirname(entry), { recursive: true });
		const shown = await call(client, "project_show");
		expect(shown, JSON.stringify(shown)).toMatchObject({ ok: true });
		if (!shown.ok) return;
		const said = shown.meta.warnings.map(({ message }) => message).join();
		expect(said).toContain("it is version 0.0.1-old");
		expect(said).toContain("update ShipFR");
		const { pid } = running(m);
		await keepsClaim(client);
		// Nor does a newer session that comes along lose it its place: the claim keeps the service, and one start is all.
		const other = await session(m, project, { entry: version(m, "newest"), path: [] });
		expect(await call(other, "project_show")).toMatchObject({ ok: true });
		expect(running(m).pid).toBe(pid);
		expect(servicesOf(m)).toStrictEqual(["old", "past"]);
	});

	it("says it when `service start` starts an older one", () => {
		const { m, project } = prepared();
		const past = pretending({ version: "0.0.1-old", api_version: "1.0" });
		const path = [install(m, "past", undefined, past)];
		const env = { PATH: environment(m, path).PATH };
		const run = shipfr(["service", "start"], project, m, env, version(m, "old", leaving));
		expect(run.code, ranAs(run)).toBe(0);
		running(m);
		expect(run.stderr).toContain("it is version 0.0.1-old");
	});

	it.each([
		{ api_version: "0.9", said: "too old", hint: "Update the ShipFR" },
		{ api_version: "2.0", said: "too new", hint: "Start this agent session or command again" },
	])(
		"says that the installed one is $said to work with, and leaves no service of it running",
		async ({ api_version, said, hint }) => {
			const { m, project } = prepared();
			const other = pretending({ version: "9.9.9", api_version });
			const { client, entry } = await worked(m, project, {
				path: [install(m, "other", undefined, other)],
			});
			rmSync(dirname(entry), { recursive: true });
			const shown = await call(client, "project_show");
			expect(shown).toMatchObject({
				ok: false,
				error: {
					code: "service.version_mismatch",
					details: { service_version: "9.9.9", reason: "installed_version" },
				},
			});
			if (shown.ok) return;
			expect(shown.error.message).toContain(`version 9.9.9, ${said} to work with`);
			expect(shown.error.hint).toContain(hint);
			expect(existsSync(serviceFiles(m).record)).toBe(false);
			expect(servicesOf(m)).toStrictEqual(["old", "other"]);
		},
	);
});
