import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Envelope, ServiceStart, ServiceStatus } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { ranAs, shipfr } from "./service-harness.ts";
import {
	call,
	environment,
	failed,
	install,
	keepsClaim,
	leaving,
	ownNode,
	prepared,
	running,
	servicesOf,
	version,
	windows,
	worked,
} from "./upgraded-harness.ts";

// SHIP-685: a session whose Node or ShipFR folder an upgrade removed says what is gone and what to run when it finds no
// ShipFR that it may start, and so does a command.

describe("an open session that finds no ShipFR to start", () => {
	it("with no ShipFR to find says what is gone and what to run, goes on, and works once there is one", async () => {
		const { m, project } = prepared();
		const later = join(m.root, "new-bin");
		const node = ownNode(m);
		const { client, entry } = await worked(m, project, { node, path: [later] });
		rmSync(dirname(entry), { recursive: true });
		// Windows keeps a running program's file and its folder, and lets only the file be renamed.
		if (windows) renameSync(node, join(m.root, "node-moved.exe"));
		else rmSync(dirname(node), { recursive: true });
		for (let time = 0; time < 2; time += 1) {
			const shown = await call(client, "project_show");
			expect(shown).toMatchObject(failed({ reason: "program_gone", missing: [node, entry] }));
			if (shown.ok) return;
			expect(shown.error.message).toContain("ShipFR was upgraded or removed");
			expect(shown.error.message).toContain(entry);
			expect(shown.error.hint).toContain("shipfr service start");
		}
		install(m, "new", later);
		expect(await call(client, "project_show")).toMatchObject({ ok: true });
		running(m);
		await keepsClaim(client);
	});

	it("goes on with the service a person starts from the installed version", async () => {
		const { m, project } = prepared();
		const { client, entry } = await worked(m, project, { path: [] });
		rmSync(dirname(entry), { recursive: true });
		expect(await call(client, "project_show")).toMatchObject(failed({ reason: "program_gone" }));
		const started = shipfr(["service", "start"], m.home, m);
		expect(started.code, ranAs(started)).toBe(0);
		running(m);
		expect(await call(client, "project_show")).toMatchObject({ ok: true });
		await keepsClaim(client);
	});

	it("never starts a shipfr of the project, of a node_modules/.bin or of a relative folder", async () => {
		const { m, project } = prepared();
		const inner = join(project, "packages", "app");
		mkdirSync(inner, { recursive: true });
		mkdirSync(join(project, ".git"));
		const planted = [
			install(m, "planted-tools", join(project, "tools")),
			install(m, "planted-bin", join(project, "node_modules", ".bin")),
			install(m, "planted-elsewhere", join(m.root, "other", "node_modules", ".bin")),
		];
		install(m, "planted-relative", join(inner, "here"));
		// A folder outside the project that is only a link into it.
		const link = join(m.root, "link");
		symlinkSync(join(project, "tools"), link, "junction");
		const path = ["here", ".", "", ...planted, link];
		const { client, entry } = await worked(m, inner, { path });
		rmSync(dirname(entry), { recursive: true });
		const shown = await call(client, "project_show");
		expect(shown).toMatchObject(failed({ reason: "program_gone" }));
		if (shown.ok) return;
		// Not that there is none: which one was found, and why it wasn't started.
		expect(shown.error.message).toContain(`ShipFR found ${join(inner, "here", "shipfr")}`);
		expect(shown.error.message).toContain(`it is in ${project}`);
		expect(servicesOf(m)).toStrictEqual(["old"]);
	});
});

describe("a command whose files an upgrade removed as it ran", () => {
	it("starts the installed ShipFR's service, and says it started it", async () => {
		const { m, project } = prepared();
		const entry = version(m, "old", leaving);
		const env = { PATH: environment(m, [install(m, "new")]).PATH };
		const run = shipfr(["service", "start", "--json"], project, m, env, entry);
		const said = JSON.parse(run.stdout) as Envelope<ServiceStart>;
		expect(said, ranAs(run)).toMatchObject({ ok: true, data: { outcome: "started" } });
		running(m);
		expect(servicesOf(m)).toStrictEqual(["new"]);
		const status = shipfr(["service", "status", "--json"], m.home, m);
		expect(JSON.parse(status.stdout) as Envelope<ServiceStatus>).toMatchObject({
			ok: true,
			data: { running: true },
		});
	});

	it("says what is gone and what to run when it finds none", async () => {
		const { m, project } = prepared();
		const entry = version(m, "old", leaving);
		const run = shipfr(["service", "start"], project, m, { PATH: environment(m, []).PATH }, entry);
		expect(run.code, ranAs(run)).toBe(6);
		expect(run.stderr).toContain("(service.start_failed)");
		expect(run.stderr).toContain(entry);
		expect(run.stderr).toContain("hint: ");
		expect(servicesOf(m)).toStrictEqual([]);
	});

	it.skipIf(windows)(
		skipped(
			"says it too when only its Node is gone",
			windows ? "Windows keeps a running program's file" : undefined,
		),
		() => {
			const { m, project } = prepared();
			const node = ownNode(m);
			const entry = version(m, "old", 'require("node:fs").rmSync(process.execPath);\n');
			const run = spawnSync(node, [entry, "service", "start"], {
				cwd: project,
				env: environment(m, []),
				encoding: "utf8",
			});
			expect(run.stderr).toContain("(service.start_failed)");
			expect(run.stderr).toContain(node);
			expect(run.stderr).not.toContain("crash");
			expect(run.status).toBe(6);
		},
	);
});
