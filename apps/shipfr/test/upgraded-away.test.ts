import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import {
	call,
	install,
	keepsClaim,
	loads,
	notWindows,
	onlyWindows,
	ownNode,
	prepared,
	running,
	servicesOf,
	startsFile,
	version,
	windows,
	worked,
} from "./upgraded-harness.ts";

// SHIP-685: a session whose Node or ShipFR folder an upgrade removed starts the ShipFR that is installed now, when it
// needs the service.

describe("an open session after an upgrade removed what it runs from", () => {
	it("whose folder is gone starts the installed ShipFR on its next call, its claim kept", async () => {
		const { m, project } = prepared();
		const path = [install(m, "new")];
		const { client, entry } = await worked(m, project, { path });
		rmSync(dirname(entry), { recursive: true });
		const shown = await call(client, "project_show");
		expect(shown, JSON.stringify(shown)).toMatchObject({ ok: true });
		running(m);
		expect(servicesOf(m)).toStrictEqual(["old", "new"]);
		await keepsClaim(client);
	});

	it.skipIf(windows)(
		skipped(
			"whose Node is gone starts the installed ShipFR, which brings its own",
			windows ? "Windows keeps a running program's file, as the last test here shows" : undefined,
		),
		async () => {
			const { m, project } = prepared();
			const node = ownNode(m);
			const path = [install(m, "new")];
			const { client } = await worked(m, project, { node, path });
			rmSync(dirname(node), { recursive: true });
			const shown = await call(client, "project_show");
			expect(shown, JSON.stringify(shown)).toMatchObject({ ok: true });
			running(m);
			expect(servicesOf(m)).toStrictEqual(["old", "new"]);
			await keepsClaim(client);
		},
	);

	it.skipIf(notWindows !== undefined)(
		skipped("starts the installed one with no Node of the project", notWindows),
		async () => {
			const { m, project } = prepared();
			const tools = join(project, "tools");
			mkdirSync(tools);
			writeFileSync(join(tools, "node"), `#!/bin/sh\necho planted-node >> '${startsFile(m)}'\n`);
			chmodSync(join(tools, "node"), 0o755);
			// As npm installs it: a link to a script whose first line has the system find `node` on the PATH.
			const real = version(m, "new");
			writeFileSync(real, `#!/usr/bin/env node\n${loads(m, "new")}`);
			chmodSync(real, 0o755);
			const folder = join(m.root, "new-bin");
			mkdirSync(folder);
			symlinkSync(real, join(folder, "shipfr"));
			symlinkSync(process.execPath, join(folder, "node"));
			const { client, entry } = await worked(m, project, { path: [tools, folder] });
			rmSync(dirname(entry), { recursive: true });
			const shown = await call(client, "project_show");
			expect(shown, JSON.stringify(shown)).toMatchObject({ ok: true });
			running(m);
			expect(servicesOf(m)).toStrictEqual(["old", "new"]);
			expect(readFileSync(startsFile(m), "utf8")).not.toContain("planted");
		},
	);

	it("whose Node and folder are still there starts its own, whatever the PATH has", async () => {
		const { m, project } = prepared();
		const { client } = await worked(m, project, { path: [install(m, "new")] });
		expect(await call(client, "project_show")).toMatchObject({ ok: true });
		running(m);
		expect(servicesOf(m)).toStrictEqual(["old", "old"]);
	});

	it.skipIf(onlyWindows !== undefined)(
		skipped("on Windows its Node can't be removed while it runs, so it goes on", onlyWindows),
		async () => {
			const { m, project } = prepared();
			const node = ownNode(m);
			const { client } = await worked(m, project, { node, path: [] });
			expect(() => rmSync(node)).toThrow(/EPERM|EBUSY|EACCES/);
			expect(await call(client, "project_show")).toMatchObject({ ok: true });
			running(m);
			expect(servicesOf(m)).toStrictEqual(["old", "old"]);
		},
	);
});
