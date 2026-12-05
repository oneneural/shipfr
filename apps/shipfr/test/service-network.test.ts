import { request } from "node:http";
import { networkInterfaces } from "node:os";
import type {
	Envelope,
	IssueList,
	ServiceSet,
	ServiceStart,
	ServiceStatus,
	WebOpen,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { bindTestPort } from "../../../test/ports.ts";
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
			if (envelope.error.details.reason === "port_in_use") return undefined;
			throw new Error(run.stdout);
		}
		const { status } = envelope.data;
		if (status.pid === null) throw new Error(run.stdout);
		track(status.pid, m);
		return { port, status };
	});
}

describe.skipIf(here === undefined)(
	"the board from another machine on the network (ADR 0022)",
	() => {
		it(
			"signs in with a one-time link at the network address, then reads and edits issues; nothing else gets in",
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

				// Nothing without a sign-in: no cookie, a made-up cookie.
				const fromPage = (cookie?: string): Record<string, string> => ({
					"content-type": "application/json",
					origin: network,
					"sec-fetch-site": "same-origin",
					...(cookie === undefined ? {} : { cookie }),
				});
				const listBody = JSON.stringify({ scope: { cwd: "/", project: "ATL" } });
				const list = (headers: Record<string, string>, extra: Record<string, string> = {}) =>
					send(port, "/v1/listIssues", {
						method: "POST",
						headers: { ...headers, ...extra },
						body: listBody,
					});
				expect((await list(fromPage())).status).toBe(401);
				expect((await list(fromPage(`shipfr_session_${port}=${"x".repeat(43)}`))).status).toBe(401);

				// On this machine, `shipfr open --no-browser` prints the link for the other machine too.
				const open = shipfr(["open", "--no-browser", "--json"], atlas, m);
				const opened = JSON.parse(open.stdout) as Envelope<WebOpen>;
				if (!opened.ok) throw new Error(open.stdout);
				const link = opened.data.network_urls.find((url) => url.startsWith(`${network}/`));
				expect(link).toMatch(
					new RegExp(`^${network}/signin\\?code=[A-Za-z0-9_-]{43}&to=%2Fprojects%2FATL$`),
				);
				const text = shipfr(["open", "--no-browser"], atlas, m).stdout;
				expect(text).toContain("From another machine on your network:\n");
				expect(text).toContain(`${network}/signin?code=`);

				// The other machine opens it: one cookie for the network address.
				const signIn = await send(
					port,
					new URL(link as string).pathname + new URL(link as string).search,
				);
				expect(signIn.status).toBe(303);
				expect(signIn.headers.location).toBe("/projects/ATL");
				const cookie = String(signIn.headers["set-cookie"]).split(";")[0] as string;
				expect(cookie).toMatch(new RegExp(`^shipfr_session_${port}=[A-Za-z0-9_-]{43}$`));

				// It reads the issues and edits one.
				const read = await list(fromPage(cookie));
				expect(read.status).toBe(200);
				const issues = (JSON.parse(read.body) as { value: IssueList }).value;
				expect(issues.issues.map((issue) => issue.id)).toContain("ATL-42");
				const edit = await send(port, "/v1/editIssue", {
					method: "POST",
					headers: fromPage(cookie),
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

				// The link worked once; a foreign page, a foreign host and a token-only route are still refused.
				const again = await send(
					port,
					new URL(link as string).pathname + new URL(link as string).search,
				);
				expect(again.headers["set-cookie"]).toBeUndefined();
				const reason = (answer: Answer) =>
					(JSON.parse(answer.body) as { error: { details: { reason: string } } }).error.details
						.reason;
				const foreignPage = await list(fromPage(cookie), { origin: "http://evil.example" });
				expect([foreignPage.status, reason(foreignPage)]).toStrictEqual([403, "origin"]);
				const rebound = await list(fromPage(cookie), { host: `evil.example:${port}` });
				expect([rebound.status, reason(rebound)]).toStrictEqual([403, "host"]);
				// A peer that isn't this machine's loopback can't pass as it by naming 127.0.0.1 or localhost.
				for (const loopbackHost of [`127.0.0.1:${port}`, `localhost:${port}`]) {
					const spoofed = await list(fromPage(cookie), {
						host: loopbackHost,
						origin: `http://${loopbackHost}`,
					});
					expect([spoofed.status, reason(spoofed)]).toStrictEqual([403, "host"]);
					const page = await send(port, "/", { headers: { host: loopbackHost } });
					expect([page.status, reason(page)]).toStrictEqual([403, "host"]);
				}
				const claim = await send(port, "/v1/claimIssue", {
					method: "POST",
					headers: fromPage(cookie),
					body: "{}",
				});
				expect(claim.status).toBe(403);
			},
		);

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
