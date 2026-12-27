import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type {
	Envelope,
	IssueList,
	IssueShow,
	ProjectDetail,
	ProjectList,
	ServiceSet,
	ServiceStart,
	ServiceStatus,
	SettingsShow,
	WebOpen,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { bindTestPort, portUnavailable } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { type Machine, shipfr, track } from "./service-harness.ts";

// SHIP-318, ADR 0022: the board from another machine on the network. The service listens on this machine's real
// address, and a client reaches it there, as a browser on another machine would. Skipped on a machine with no
// network address besides loopback.

const here = Object.values(networkInterfaces())
	.flat()
	.find((i) => i !== undefined && i.family === "IPv4" && !i.internal)?.address;

interface Answer {
	readonly status: number;
	readonly headers: Readonly<Record<string, string | string[] | undefined>>;
	readonly body: string;
}

/**
 * One request to this machine's address, on its own connection, with exactly the headers given (`host` included, so a
 * test can send a foreign one).
 */
function send(
	port: number,
	path: string,
	{
		method = "GET",
		headers = {},
		body,
	}: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: here,
				port,
				path,
				method,
				agent: false,
				headers: { host: `${here}:${port}`, connection: "close", ...headers },
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk: Buffer) => chunks.push(chunk));
				res.on("end", () =>
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body: Buffer.concat(chunks).toString("utf8"),
					}),
				);
			},
		);
		req.on("error", reject);
		req.end(body);
	});
}

/** Saves the port and the network setting, then starts the service on them, moving to the next test port when taken. */
async function startOnNetwork(m: Machine): Promise<{ port: number; status: ServiceStatus }> {
	return bindTestPort(async (port) => {
		const set = shipfr(
			["service", "set", "--port", String(port), "--network", "--json"],
			m.home,
			m,
		);
		expect((JSON.parse(set.stdout) as Envelope<ServiceSet>).ok).toBe(true);
		const run = shipfr(["service", "start", "--json"], m.home, m);
		const envelope = JSON.parse(run.stdout) as Envelope<ServiceStart>;
		if (!envelope.ok) {
			if (portUnavailable(envelope.error.details.reason)) return undefined;
			throw new Error(run.stdout);
		}
		const { status } = envelope.data;
		if (status.pid === null) throw new Error(run.stdout);
		track(status.pid, m);
		return { port, status };
	});
}

describe.skipIf(here === undefined)(
	skipped(
		"the board from another machine on the network (ADR 0022)",
		here === undefined ? "this machine has no network address besides loopback" : undefined,
	),
	() => {
		it(
			"opens the board at the network address with no sign-in, reads and edits issues; nothing else gets in",
			spawns,
			async () => {
				const m = machine();
				const atlas = m.project("atlas");
				expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
				const { port, status } = await startOnNetwork(m);
				const network = `http://${here}:${port}`;

				// The service runs where the setting says, on 127.0.0.1 for this machine and on the network address too.
				expect(status.address).toBe(`http://127.0.0.1:${port}`);
				expect(status.network).toContain(network);
				const shown = JSON.parse(
					shipfr(["service", "status", "--json"], m.home, m).stdout,
				) as Envelope<ServiceStatus>;
				if (!shown.ok) throw new Error("status failed");
				expect(shown.data).toMatchObject({
					running: true,
					network: status.network,
					settings: { port, network: true },
				});
				expect(shipfr(["service", "status"], m.home, m).stdout).toContain(
					`Network      ${network}\n`,
				);

				// On this machine, `shipfr open --no-browser` prints the board's address for the other machine too.
				const open = shipfr(["open", "--no-browser", "--json"], atlas, m);
				const opened = JSON.parse(open.stdout) as Envelope<WebOpen>;
				if (!opened.ok) throw new Error(open.stdout);
				expect(opened.data.network_urls).toContain(`${network}/projects/ATL`);
				const text = shipfr(["open", "--no-browser"], atlas, m).stdout;
				expect(text).toContain(`From another machine on your network:\n`);
				expect(text).toContain(`${network}/projects/ATL\n`);

				// The other machine opens it: the page, with no cookie set (ADR 0023).
				const page = await send(port, "/projects/ATL");
				expect(page.status).toBe(200);
				expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
				expect(page.headers["set-cookie"]).toBeUndefined();
				// An old sign-in link redirects to its page.
				const old = await send(port, `/signin?code=${"c".repeat(43)}&to=%2Fprojects%2FATL`);
				expect([old.status, old.headers.location]).toStrictEqual([303, "/projects/ATL"]);
				expect(old.headers["set-cookie"]).toBeUndefined();

				// From the page, with no cookie and no token, it reads the issues and edits one.
				const fromPage: Record<string, string> = {
					"content-type": "application/json",
					origin: network,
					"sec-fetch-site": "same-origin",
				};
				const listBody = JSON.stringify({ scope: { cwd: "/", project: "ATL" } });
				const list = (extra: Record<string, string> = {}) =>
					send(port, "/v1/listIssues", {
						method: "POST",
						headers: { ...fromPage, ...extra },
						body: listBody,
					});
				const read = await list();
				expect(read.status).toBe(200);
				const issues = (JSON.parse(read.body) as { value: IssueList }).value;
				expect(issues.issues.map((issue) => issue.id)).toContain("ATL-42");
				const edit = await send(port, "/v1/editIssue", {
					method: "POST",
					headers: fromPage,
					body: JSON.stringify({
						scope: { cwd: "/", project: "ATL" },
						ref: "ATL-42",
						title: "Add email sign-in, from the laptop",
					}),
				});
				expect(edit.status).toBe(200);
				expect(shipfr(["issue", "show", "ATL-42"], atlas, m).stdout).toContain(
					"Add email sign-in, from the laptop",
				);
				// Its description too (SHIP-427), as the local user's, made on the web.
				const issue = await send(port, "/v1/showIssue", {
					method: "POST",
					headers: fromPage,
					body: JSON.stringify({ scope: { cwd: "/", project: "ATL" }, ref: "ATL-42" }),
				});
				const { revision } = (JSON.parse(issue.body) as { value: IssueShow }).value.issue;
				const described = await send(port, "/v1/editIssue", {
					method: "POST",
					headers: fromPage,
					body: JSON.stringify({
						scope: { cwd: "/", project: "ATL" },
						ref: "ATL-42",
						description: "Written on the laptop.",
						expected_revision: revision,
					}),
				});
				expect(described.status, described.body).toBe(200);
				expect(shipfr(["issue", "show", "ATL-42"], atlas, m).stdout).toContain(
					"Written on the laptop.",
				);
				expect(shipfr(["activity", "--limit", "1"], atlas, m).stdout).toMatch(
					/edited ATL-42 \(body\).*via web/,
				);

				// And a comment (SHIP-428), whose author a page there can't name either.
				const comment = (author?: unknown) =>
					send(port, "/v1/addComment", {
						method: "POST",
						headers: fromPage,
						body: JSON.stringify({
							scope: { cwd: "/", project: "ATL" },
							ref: "ATL-42",
							body: "Said on the laptop.",
							...(author === undefined ? {} : { author }),
						}),
					});
				expect((await comment({ actor: "mallory", via: "web" })).status).toBe(400);
				const said = await comment();
				expect(said.status, said.body).toBe(200);
				const comments = shipfr(["issue", "comments", "ATL-42"], atlas, m).stdout;
				expect(comments).toContain("Said on the laptop.");
				expect(comments).not.toContain("mallory");

				// A foreign page, a cross-site request, a foreign host and a token-only route are still refused.
				const reason = (answer: Answer) =>
					(JSON.parse(answer.body) as { error: { details: { reason: string } } }).error.details
						.reason;
				const foreignPage = await list({ origin: "http://evil.example" });
				expect([foreignPage.status, reason(foreignPage)]).toStrictEqual([403, "origin"]);
				const crossSite = await list({ "sec-fetch-site": "cross-site" });
				expect([crossSite.status, reason(crossSite)]).toStrictEqual([403, "origin"]);
				const rebound = await list({ host: `evil.example:${port}` });
				expect([rebound.status, reason(rebound)]).toStrictEqual([403, "host"]);
				// A peer that isn't this machine's loopback can't pass as it by naming 127.0.0.1 or localhost.
				for (const loopbackHost of [`127.0.0.1:${port}`, `localhost:${port}`]) {
					const spoofed = await list({ host: loopbackHost, origin: `http://${loopbackHost}` });
					expect([spoofed.status, reason(spoofed)]).toStrictEqual([403, "host"]);
					const loopbackPage = await send(port, "/", { headers: { host: loopbackHost } });
					expect([loopbackPage.status, reason(loopbackPage)]).toStrictEqual([403, "host"]);
				}
				for (const path of ["/v1/claimIssue", "/v1/service/stop"]) {
					const tokenOnly = await send(port, path, {
						method: "POST",
						headers: fromPage,
						body: "{}",
					});
					expect([tokenOnly.status, reason(tokenOnly)]).toStrictEqual([401, "token"]);
				}
				// The service is still up: the page couldn't stop it.
				const after = JSON.parse(
					shipfr(["service", "status", "--json"], m.home, m).stdout,
				) as Envelope<ServiceStatus>;
				expect(after).toMatchObject({ ok: true, data: { running: true, pid: status.pid } });
			},
		);

		it(
			"lets only this machine's loopback page add a folder or change mounts, at the revision it read (ADR 0034)",
			spawns,
			async () => {
				const m = machine();
				const atlas = m.project("atlas");
				mkdirSync(join(atlas, "docs"));
				writeFileSync(join(atlas, "docs", "README.md"), "# Docs\n");
				const other = m.project("atlas", "atlas-other");
				const descriptor = join(other, ".shipfr", "project.md");
				writeFileSync(
					descriptor,
					readFileSync(descriptor, "utf8")
						.replace("019b3fa1-2ce8-7000-8000-000000000001", "019b3fa1-2ce8-7000-8000-0000000000ff")
						.replace('key: "ATL"', 'key: "OTH"'),
				);
				expect(shipfr(["project", "add"], atlas, m).code).toBe(0);
				const { port } = await startOnNetwork(m);
				const network = `http://${here}:${port}`;
				const loopback = `http://127.0.0.1:${port}`;
				const registry = readFileSync(join(m.data, "config.json"), "utf8");
				const atlasDescriptor = readFileSync(join(atlas, ".shipfr", "project.md"), "utf8");
				const shown = JSON.parse(
					shipfr(["project", "show", "--json"], atlas, m).stdout,
				) as Envelope<ProjectDetail>;
				if (!shown.ok) throw new Error("no project");
				const revision = shown.data.descriptor.revision;
				const writes: readonly [string, unknown][] = [
					["/v1/addProject", { cwd: "/", path: other }],
					[
						"/v1/mountDocs",
						{ scope: { cwd: "/", project: "ATL" }, path: "docs", expected_revision: revision },
					],
					[
						"/v1/unmountDocs",
						{ scope: { cwd: "/", project: "ATL" }, key: "docs", expected_revision: revision },
					],
				];

				// A page at the network address (this machine's own, here) is refused each, and nothing is written.
				for (const [path, body] of writes) {
					const refused = await send(port, path, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							origin: network,
							"sec-fetch-site": "same-origin",
						},
						body: JSON.stringify(body),
					});
					expect(refused.status, path).toBe(403);
					expect(JSON.parse(refused.body), path).toMatchObject({
						error: { code: "service.refused", details: { reason: "local_only" } },
					});
				}
				expect(readFileSync(join(m.data, "config.json"), "utf8")).toBe(registry);
				expect(readFileSync(join(atlas, ".shipfr", "project.md"), "utf8")).toBe(atlasDescriptor);
				const status = await send(port, "/v1/service", { headers: { origin: network } });
				expect((JSON.parse(status.body) as { value: ServiceStatus }).value.local).toBe(false);

				// The page on 127.0.0.1 adds the folder and mounts docs, as the user the service runs as.
				const fromLoopback = async (path: string, body: unknown) => {
					const response = await fetch(`${loopback}${path}`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							origin: loopback,
							"sec-fetch-site": "same-origin",
						},
						body: JSON.stringify(body),
					});
					return { status: response.status, body: (await response.json()) as unknown };
				};
				const loopbackStatus = await fetch(`${loopback}/v1/service`);
				expect(((await loopbackStatus.json()) as { value: ServiceStatus }).value.local).toBe(true);
				const [addPath, addBody] = writes[0] ?? ["", {}];
				expect((await fromLoopback(addPath, addBody)).status).toBe(200);
				const [mountPath, mountBody] = writes[1] ?? ["", {}];
				const mounted = await fromLoopback(mountPath, mountBody);
				expect(mounted.status).toBe(200);
				// The unmount names the revision read before the mount: stale, refused, nothing written.
				const [unmountPath, unmountBody] = writes[2] ?? ["", {}];
				const mountedDescriptor = readFileSync(join(atlas, ".shipfr", "project.md"), "utf8");
				const stale = await fromLoopback(unmountPath, unmountBody);
				expect(stale.status).toBe(409);
				expect(stale.body).toMatchObject({ error: { code: "conflict.stale_revision" } });
				expect(readFileSync(join(atlas, ".shipfr", "project.md"), "utf8")).toBe(mountedDescriptor);
				const now = (mounted.body as { value: { revision: string } }).value.revision;
				const unmounted = await fromLoopback(unmountPath, {
					...(unmountBody as object),
					expected_revision: now,
				});
				expect(unmounted.status).toBe(200);
				expect(readFileSync(join(atlas, ".shipfr", "project.md"), "utf8")).toBe(atlasDescriptor);
				const listed = JSON.parse(
					shipfr(["project", "list", "--json"], m.home, m).stdout,
				) as Envelope<ProjectList>;
				if (!listed.ok) throw new Error("no list");
				expect(listed.data.projects.map((project) => project.key).sort()).toStrictEqual([
					"ATL",
					"OTH",
				]);
			},
		);

		it(
			"shows a page on the network the limits, but no path on this machine (ADR 0034)",
			spawns,
			async () => {
				const m = machine();
				expect(shipfr(["project", "add"], m.project("atlas"), m).code).toBe(0);
				expect(shipfr(["settings", "set", "limits.document_bytes", "2MiB"], m.home, m).code).toBe(
					0,
				);
				const { port } = await startOnNetwork(m);
				const network = `http://${here}:${port}`;
				const fromPage: Record<string, string> = {
					"content-type": "application/json",
					origin: network,
					"sec-fetch-site": "same-origin",
				};
				const call = (method: string) =>
					send(port, `/v1/${method}`, { method: "POST", headers: fromPage, body: "{}" });

				// The settings, as the real core reads them, with no path: not `config.json`, not the data folder.
				const settings = await call("showSettings");
				expect(settings.status).toBe(200);
				const shown = JSON.parse(settings.body) as { ok: boolean; value: SettingsShow };
				expect(shown.ok).toBe(true);
				expect(
					shown.value.entries.find((entry) => entry.name === "limits.document_bytes")?.value,
				).toBe(2 * 1024 * 1024);
				expect(Object.keys(shown.value).sort()).toStrictEqual(["entries", "settings"]);
				expect(settings.body).not.toContain(m.data);
				expect(settings.body).not.toContain("config.json");

				// The CLI, through the same service with its token, is still told where they are.
				const cli = JSON.parse(
					shipfr(["settings", "show", "--json"], m.home, m).stdout,
				) as Envelope<SettingsShow>;
				if (!cli.ok) throw new Error("settings show failed");
				expect(cli.data.path).toBe(join(m.data, "config.json"));

				// The data folder and the home are this machine's alone.
				for (const method of ["workspace", "home"]) {
					const refused = await call(method);
					expect(refused.status).toBe(403);
					expect(JSON.parse(refused.body)).toMatchObject({
						error: { code: "service.refused", details: { reason: "local_only" } },
					});
					expect(refused.body).not.toContain(m.data);
				}
			},
		);

		it("with network listening off, another machine can't connect at all", spawns, async () => {
			const m = machine();
			const { port } = await bindTestPort(async (candidate) => {
				expect(shipfr(["service", "set", "--port", String(candidate)], m.home, m).code).toBe(0);
				const run = shipfr(["service", "start", "--json"], m.home, m);
				const envelope = JSON.parse(run.stdout) as Envelope<ServiceStart>;
				if (!envelope.ok) {
					if (portUnavailable(envelope.error.details.reason)) return undefined;
					throw new Error(run.stdout);
				}
				if (envelope.data.status.pid !== null) track(envelope.data.status.pid, m);
				return { port: candidate };
			});
			await expect(send(port, "/")).rejects.toMatchObject({ code: "ECONNREFUSED" });
			await expect(
				send(port, "/v1/listProjects", {
					method: "POST",
					headers: { "content-type": "application/json", origin: `http://${here}:${port}` },
					body: "{}",
				}),
			).rejects.toMatchObject({ code: "ECONNREFUSED" });
		});

		it("never moves to another port when its port is taken", spawns, async () => {
			const m = machine();
			const { port } = await startOnNetwork(m);
			// A second machine's service, set to the same port.
			const other = machine();
			expect(
				shipfr(["service", "set", "--port", String(port), "--network"], other.home, other).code,
			).toBe(0);
			const run = shipfr(["service", "start", "--json"], other.home, other);
			const envelope = JSON.parse(run.stdout) as Envelope<ServiceStart>;
			expect(envelope).toMatchObject({
				ok: false,
				error: {
					code: "service.start_failed",
					message: `Port ${port} is in use by another program, so the service could not listen on 0.0.0.0:${port}.`,
					details: { reason: "port_in_use", port, host: "0.0.0.0" },
				},
			});
			const text = shipfr(["service", "start"], other.home, other);
			expect(text.code).toBe(6);
			expect(text.stderr).toContain(`error: Port ${port} is in use by another program`);
			// The settings stay as saved; with no port, the address would change at every start.
			const auto = JSON.parse(
				shipfr(["service", "set", "--port", "auto", "--json"], other.home, other).stdout,
			) as Envelope<ServiceSet>;
			expect(auto).toMatchObject({
				ok: true,
				data: {
					previous: { port, network: true },
					settings: { port: null, network: true },
					restart_needed: false,
				},
				meta: { warnings: [{ code: "service.port_not_set" }] },
			});
		});

		it(
			"says a running service needs a restart for a changed setting, and changes nothing else",
			spawns,
			async () => {
				const m = machine();
				const { port, status } = await startOnNetwork(m);
				const same = JSON.parse(
					shipfr(["service", "set", "--port", String(port), "--json"], m.home, m).stdout,
				) as Envelope<ServiceSet>;
				expect(same).toMatchObject({
					ok: true,
					data: { restart_needed: false },
					meta: { warnings: [] },
				});
				const off = shipfr(["service", "set", "--no-network"], m.home, m);
				expect(off.stdout).toBe(
					`Saved the service's settings: port ${port}, network off.\nThe running service uses them once it restarts.\n`,
				);
				expect(off.stderr).toContain("(service.restart_needed)");
				const shown = JSON.parse(
					shipfr(["service", "status", "--json"], m.home, m).stdout,
				) as Envelope<ServiceStatus>;
				expect(shown).toMatchObject({
					ok: true,
					data: { pid: status.pid, network: status.network, settings: { port, network: false } },
				});
			},
		);
	},
);
