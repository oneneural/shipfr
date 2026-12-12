import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Envelope, ProjectList, WebOpen } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
import { program } from "../../../test/program.ts";
import { machine } from "./harness.ts";
import { portTaken, serviceFiles, shipfr, startService, track, until } from "./service-harness.ts";

/**
 * A stand-in for the person's browser: `$BROWSER` gets the link as its only argument, and this writes it down. ShipFR
 * starts it without a shell, so on Windows it is an .exe (test/program.ts).
 */
function recordingBrowser(root: string): { program: string; opened: () => string | undefined } {
	const file = join(root, "opened.txt");
	const started = program(
		join(root, "browser"),
		`process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(file)}, process.argv[2] ?? "");`,
	);
	return {
		program: started,
		opened: () => (existsSync(file) ? readFileSync(file, "utf8") : undefined),
	};
}

/**
 * Each request on a connection of its own: a test's service may get the port an earlier test's service had, and a
 * kept-alive connection to that one would be reset.
 */
const FRESH = { connection: "close" } as const;

/** What a browser does with a URL: one GET, not following a redirect, and any cookie it would keep. */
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

/** The web app's call for the projects, from its own page, with no cookie and no token. */
async function listFromPage(address: string): Promise<Response> {
	return fetch(`${address}/v1/listProjects`, {
		method: "POST",
		headers: {
			...FRESH,
			"content-type": "application/json",
			origin: address,
			"sec-fetch-site": "same-origin",
		},
		body: "{}",
	});
}

describe("shipfr open", () => {
	it("starts the service from a project folder and opens the browser on that project, with no sign-in", async () => {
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
		// The board's own address: no code, no sign-in (ADR 0023).
		expect(browser.opened()).toBe(`${address}/projects/ATL`);
		const page = await visit(`${address}/projects/ATL`);
		expect(page).toStrictEqual({ status: 200, location: null });

		const listed = (await (await listFromPage(address)).json()) as {
			ok: boolean;
			value: ProjectList;
		};
		expect(listed.ok).toBe(true);
		expect(listed.value.projects.map((p) => p.key)).toStrictEqual(["ATL"]);

		// An old sign-in link, with or without its code, goes to its page and sets nothing.
		for (const old of [`/signin?code=${"c".repeat(43)}&to=%2Fprojects%2FATL`, "/signin"]) {
			expect(await visit(`${address}${old}`)).toStrictEqual({
				status: 303,
				location: old === "/signin" ? "/" : "/projects/ATL",
			});
		}
	});

	it("prints the address with --no-browser, opens nothing, and uses the running service", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
		const service = await startService(m);
		const browser = recordingBrowser(m.root);

		// From a folder outside any project: the address opens the workspace.
		const run = shipfr(["open", "--no-browser"], m.folder("notes"), m, {
			BROWSER: browser.program,
		});
		expect(run.code).toBe(0);
		expect(run.stderr).toBe("");
		expect(run.stdout).toBe(`Open ShipFR in your browser at:\n${service.address}/\n`);
		expect(browser.opened()).toBeUndefined();
		expect(serviceFiles(m).read()?.pid).toBe(service.pid);
		expect((await listFromPage(service.address)).status).toBe(200);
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
			url: `${service.address}/projects/ATL`,
			address: service.address,
			network_urls: [],
			project: { uid: "019b3fa1-2ce8-7000-8000-000000000001", key: "ATL", name: "Atlas" },
			started: false,
			opened: false,
		});
		expect(envelope.data).not.toHaveProperty("expires_at");

		const unknown = shipfr(["open", "--no-browser", "--project", "NOPE", "--json"], m.home, m);
		expect(unknown.code).toBe(3);
		expect(JSON.parse(unknown.stdout)).toMatchObject({ ok: false, command: "open" });
	});
});
