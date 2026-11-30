import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, ProjectList, WebOpen } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { machine } from "./harness.ts";
import { portTaken, serviceFiles, shipfr, startService, track, until } from "./service-harness.ts";

/** A stand-in for the person's browser: `$BROWSER` gets the link as its only argument, and this writes it down. */
function recordingBrowser(root: string): { program: string; opened: () => string | undefined } {
	const program = join(root, "browser.sh");
	const file = join(root, "opened.txt");
	writeFileSync(program, `#!/bin/sh\nprintf '%s' "$1" > '${file}'\n`);
	chmodSync(program, 0o755);
	return { program, opened: () => (existsSync(file) ? readFileSync(file, "utf8") : undefined) };
}

/**
 * Each request on a connection of its own: a test's service may get the port an earlier test's service had, and a
 * kept-alive connection to that one would be reset.
 */
const FRESH = { connection: "close" } as const;

/** What a browser does with the link: one GET, not following the redirect, and the cookie it would keep. */
async function visit(
	url: string,
): Promise<{ status: number; location: string | null; cookie?: string }> {
	const response = await fetch(url, { redirect: "manual", headers: FRESH });
	await response.body?.cancel();
	const set = response.headers.get("set-cookie");
	return {
		status: response.status,
		location: response.headers.get("location"),
		...(set === null ? {} : { cookie: set.split(";")[0] as string }),
	};
}

/** The web app's call for the projects, from its own page, with or without the cookie. */
async function listFromPage(address: string, cookie?: string): Promise<Response> {
	return fetch(`${address}/v1/listProjects`, {
		method: "POST",
		headers: {
			...FRESH,
			"content-type": "application/json",
			origin: address,
			"sec-fetch-site": "same-origin",
			...(cookie === undefined ? {} : { cookie }),
		},
		body: "{}",
	});
}

describe("shipfr open", () => {
	it("starts the service from a project folder and opens the browser on that project, signed in", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const browser = recordingBrowser(m.root);

		const { port, run } = await bindTestPort(async (candidate) => {
			const attempt = shipfr(["open"], atlas, m, {
				BROWSER: browser.program,
				SHIPFR_SERVICE_PORT: String(candidate),
			});
			return attempt.code === 6 && portTaken(m) ? undefined : { port: candidate, run: attempt };
		});
		const record = serviceFiles(m).read();
		if (record !== null) track(record.pid, m);
		const address = `http://127.0.0.1:${port}`;
		expect(run).toStrictEqual({
			code: 0,
			stdout: `Started the ShipFR service at ${address}.\nOpened ShipFR (Atlas, ATL) in your browser at ${address}/.\n`,
			stderr: "",
		});

		await until(() => browser.opened() !== undefined);
		const url = browser.opened() as string;
		expect(url).toMatch(
			new RegExp(`^${address}/signin\\?code=[A-Za-z0-9_-]{43}&to=%2Fprojects%2FATL$`),
		);
		// The code went to the browser only, never to the terminal.
		expect(run.stdout).not.toContain(new URL(url).searchParams.get("code"));

		const signedIn = await visit(url);
		expect(signedIn.status).toBe(303);
		expect(signedIn.location).toBe("/projects/ATL");
		expect(signedIn.cookie).toMatch(new RegExp(`^shipfr_session_${port}=`));

		const listed = (await (await listFromPage(address, signedIn.cookie)).json()) as {
			ok: boolean;
			value: ProjectList;
		};
		expect(listed.ok).toBe(true);
		expect(listed.value.projects.map((p) => p.key)).toStrictEqual(["ATL"]);

		// The exact link again, as the browser's history would replay it, in a browser without the cookie.
		const replay = await visit(url);
		expect(replay).toStrictEqual({ status: 303, location: "/projects/ATL" });
		expect((await listFromPage(address)).status).toBe(401);
	});

	it("prints the link with --no-browser, opens nothing, and uses the running service", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const service = await startService(m);
		const browser = recordingBrowser(m.root);

		// From a folder outside any project: the link opens the workspace.
		const run = shipfr(["open", "--no-browser"], m.folder("notes"), m, {
			BROWSER: browser.program,
		});
		expect(run.code).toBe(0);
		expect(run.stderr).toBe("");
		const lines = run.stdout.split("\n");
		expect(lines[0]).toBe(
			"Open this link in your browser to sign in to ShipFR. It works once, within 60 s:",
		);
		expect(lines[1]).toMatch(new RegExp(`^${service.address}/signin\\?code=[A-Za-z0-9_-]{43}$`));
		expect(browser.opened()).toBeUndefined();
		expect(serviceFiles(m).read()?.pid).toBe(service.pid);

		const signedIn = await visit(lines[1] as string);
		expect(signedIn).toMatchObject({ status: 303, location: "/" });
		expect((await listFromPage(service.address, signedIn.cookie)).status).toBe(200);
	});

	it("answers one envelope with --json, naming the project from --project", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const service = await startService(m);

		const run = shipfr(["open", "--no-browser", "--project", "ATL", "--json"], m.home, m);
		const envelope = JSON.parse(run.stdout) as Envelope<WebOpen>;
		expect(run.code).toBe(0);
		if (!envelope.ok) throw new Error(run.stdout);
		expect(envelope.command).toBe("open");
		expect(envelope.data).toMatchObject({
			address: service.address,
			project: { uid: "019b3fa1-2ce8-7000-8000-000000000001", key: "ATL", name: "Atlas" },
			started: false,
			opened: false,
		});
		const expires = Date.parse(envelope.data.expires_at);
		expect(expires - Date.now()).toBeGreaterThan(50_000);
		expect(expires - Date.now()).toBeLessThanOrEqual(60_000);

		const unknown = shipfr(["open", "--no-browser", "--project", "NOPE", "--json"], m.home, m);
		expect(unknown.code).toBe(3);
		expect(JSON.parse(unknown.stdout)).toMatchObject({ ok: false, command: "open" });
	});
});
