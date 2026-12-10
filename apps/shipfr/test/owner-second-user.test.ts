import { spawnSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import type {
	Envelope,
	ProjectList,
	ServiceSet,
	ServiceStart,
	ServiceStatus,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { bindTestPort, portUnavailable } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { type Machine, serviceFiles, shipfr, startService, track } from "./service-harness.ts";

// ADR 0033: only the service's own OS user reaches it from this machine. A second user, made without root as a user
// namespace's UID 1000 (kernel UID 100000 + 1000 from /etc/subuid), connects from the same machine with curl and is
// refused, token or not, on loopback and on this machine's network address. Skipped, with the reason, where
// `unshare --map-users=auto` or curl isn't there (macOS, Windows, a container without subordinate UIDs).

const AS_SECOND_USER = [
	"--user",
	"--map-users=auto",
	"--map-groups=auto",
	"--setuid",
	"1000",
	"--setgid",
	"1000",
	"--",
];

/** Why there is no second user to test with here; undefined when there is. */
function noSecondUser(): string | undefined {
	if (process.platform !== "linux") return "the second user is made with Linux's unshare";
	const curl = spawnSync("curl", ["--version"], { encoding: "utf8" });
	if (curl.status !== 0) return "curl is not installed";
	const id = spawnSync("unshare", [...AS_SECOND_USER, "id", "-u"], { encoding: "utf8", cwd: "/" });
	if (id.status !== 0 || id.stdout.trim() !== "1000") {
		return `unshare --map-users=auto can't make a second user: ${(id.stderr || String(id.error)).trim()}`;
	}
	return undefined;
}

const skip = noSecondUser();
const python = spawnSync("python3", ["--version"]).status === 0;
const noPython = python ? undefined : "python3 is not installed";

/**
 * The second user's writes as another page would forge them, each on its own connection reset (RST) as soon as it is
 * sent, so the service reads the request from a socket that no longer knows its peer. Python, since the second user
 * can't reach this test's Node (it lives in the owner's home).
 */
const RESET_WRITES = `
import socket, struct, sys
port = int(sys.argv[1])
for i in range(int(sys.argv[2])):
    body = ('{"key":"R%s"}' % chr(65 + i)).encode()
    s = socket.create_connection(("127.0.0.1", port))
    s.sendall(b"POST /v1/createProject HTTP/1.1\\r\\nHost: 127.0.0.1:%d\\r\\nOrigin: http://127.0.0.1:%d\\r\\nContent-Type: application/json\\r\\nContent-Length: %d\\r\\n\\r\\n" % (port, port, len(body)) + body)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    s.close()
`;
const here = Object.values(networkInterfaces())
	.flat()
	.find((i) => i !== undefined && i.family === "IPv4" && !i.internal)?.address;

interface Answer {
	readonly status: number;
	readonly reason: string | undefined;
}

/** One GET with curl, as the owner or as the second user. */
function get(as: "owner" | "second", url: string, headers: Record<string, string> = {}): Answer {
	const args = [
		"-sS",
		"--max-time",
		"20",
		"-w",
		"\n%{http_code}",
		...Object.entries(headers).flatMap(([name, value]) => ["-H", `${name}: ${value}`]),
		url,
	];
	const run =
		as === "owner"
			? spawnSync("curl", args, { encoding: "utf8", cwd: "/" })
			: spawnSync("unshare", [...AS_SECOND_USER, "curl", ...args], { encoding: "utf8", cwd: "/" });
	if (run.status !== 0) throw new Error(`curl failed: ${run.stderr}`);
	const at = run.stdout.lastIndexOf("\n");
	const body = run.stdout.slice(0, at);
	let reason: string | undefined;
	try {
		reason = (JSON.parse(body) as { error?: { details?: { reason?: string } } }).error?.details
			?.reason;
	} catch {
		reason = undefined;
	}
	return { status: Number(run.stdout.slice(at + 1)), reason };
}

/** Whether the second user can read a file (its exit code from cat). */
function secondUserReads(path: string): boolean {
	return spawnSync("unshare", [...AS_SECOND_USER, "cat", path], { cwd: "/" }).status === 0;
}

const owner: Answer = { status: 403, reason: "owner" };

describe.skipIf(skip !== undefined)(
	skipped("a second user on this machine (ADR 0033)", skip),
	() => {
		it(
			"is refused on loopback, with the token or without, and can't read service.json; the owner is served",
			spawns,
			async () => {
				const m = machine();
				const started = await startService(m);
				const base = started.address;
				const record = serviceFiles(m).read();
				if (record === null) throw new Error("no service.json");
				const token = { authorization: `Bearer ${record.token}` };

				// The owner, as before: the browser's routes without a token, the rest with it, and the pages.
				expect(get("owner", `${base}/v1/service`)).toStrictEqual({
					status: 200,
					reason: undefined,
				});
				expect(get("owner", `${base}/v1/service`, token).status).toBe(200);
				expect(get("owner", `${base}/`).status).toBe(200);

				// The second user: refused everywhere, even holding the owner's token.
				expect(get("second", `${base}/v1/service`)).toStrictEqual(owner);
				expect(get("second", `${base}/v1/service`, token)).toStrictEqual(owner);
				expect(get("second", `${base}/`)).toStrictEqual(owner);
				expect(get("second", `http://localhost:${started.port}/projects/ATL`)).toStrictEqual(owner);

				// Nor can they read the token: service.json is 0600 in a 0700 folder, whatever the folders above allow.
				const files = serviceFiles(m);
				for (const open of [m.home, m.data]) chmodSync(open, 0o755);
				expect(statSync(files.folder).mode & 0o777).toBe(0o700);
				expect(statSync(files.record).mode & 0o777).toBe(0o600);
				expect(secondUserReads(files.record)).toBe(false);

				const status = JSON.parse(
					shipfr(["service", "status", "--json"], m.home, m).stdout,
				) as Envelope<ServiceStatus>;
				if (!status.ok) throw new Error("status failed");
				expect(status.data.owner_check).toBe("enforced");
				expect(shipfr(["service", "status"], m.home, m).stdout).toContain(
					"Owner check  enforced\n",
				);
			},
		);

		it.skipIf(!python)(
			skipped("can't write by resetting its connection once the request is sent", noPython),
			spawns,
			async () => {
				const m = machine();
				const started = await startService(m);
				const writes = spawnSync(
					"unshare",
					[...AS_SECOND_USER, "python3", "-I", "-c", RESET_WRITES, String(started.port), "20"],
					{ encoding: "utf8", cwd: "/" },
				);
				expect(writes.stderr).toBe("");
				expect(writes.status).toBe(0);
				// A request on an open connection after them, refused as every one is.
				expect(get("second", `${started.address}/v1/service`)).toStrictEqual(owner);
				const list = JSON.parse(
					shipfr(["project", "list", "--json"], m.home, m).stdout,
				) as Envelope<ProjectList>;
				if (!list.ok) throw new Error("project list failed");
				expect(list.data.projects).toStrictEqual([]);
			},
		);

		it.skipIf(here === undefined)(
			skipped(
				"is refused at this machine's network address with the network setting on; the owner is served there",
				here === undefined ? "this machine has no network address besides loopback" : undefined,
			),
			spawns,
			async () => {
				const m = machine();
				const { port } = await startOnNetwork(m);
				const lan = `http://${here}:${port}`;
				expect(get("owner", `${lan}/v1/service`).status).toBe(200);
				expect(get("owner", `${lan}/projects/ATL`).status).toBe(200);
				expect(get("second", `${lan}/v1/service`)).toStrictEqual(owner);
				expect(get("second", `${lan}/projects/ATL`)).toStrictEqual(owner);
				expect(get("second", `http://127.0.0.1:${port}/v1/service`)).toStrictEqual(owner);
			},
		);
	},
);

/** Saves a test port and the network setting, then starts the service on them, moving on when a port is taken. */
function startOnNetwork(m: Machine): Promise<{ port: number }> {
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
		if (envelope.data.status.pid === null) throw new Error(run.stdout);
		track(envelope.data.status.pid, m);
		return { port };
	});
}
