import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type {
	Envelope,
	ProjectList,
	ServiceSet,
	ServiceStart,
	ServiceStatus,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort, portUnavailable } from "../../../test/ports.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import { machine } from "./harness.ts";
import { bin, type Machine, serviceFiles, shipfr, startService, track } from "./service-harness.ts";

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

/** One GET with curl, as the owner or as the second user, from this machine's address `from` when it is given. */
function get(
	as: "owner" | "second",
	url: string,
	headers: Record<string, string> = {},
	from?: string,
): Answer {
	const args = [
		"-sS",
		...(from === undefined ? [] : ["--interface", from]),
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
				"is refused on loopback when it calls from this machine's network address; the owner is served",
				here === undefined ? "this machine has no network address besides loopback" : undefined,
			),
			spawns,
			async () => {
				const { address } = await startService(machine());
				expect(get("second", `${address}/v1/service`, {}, here)).toStrictEqual(owner);
				expect(get("second", `${address}/`, {}, here)).toStrictEqual(owner);
				expect(get("owner", `${address}/v1/service`, {}, here).status).toBe(200);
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

// Two cases need root, or network interfaces of the test's own. Both are had without either in private user, process and
// network namespaces: this user is their root and runs the service, and UID 1 there (a subordinate UID, another user to
// the kernel) is the second user. Every process and interface ends with the namespaces.

const AS_ROOT_OF_ITS_OWN = [
	"--map-auto",
	"--map-root-user",
	"--net",
	"--pid",
	"--fork",
	"--kill-child",
	"--mount-proc",
	"--",
	"bash",
	"-c",
];

/**
 * What each script in the namespaces starts with; `$PORT` is free there, since the network is the script's alone. This
 * machine is 192.168.77.10, and `elsewhere` runs a command on another one, 192.168.77.30, at the other end of a cable.
 */
const PRELUDE = `
set -e
PORT=4300
second() { setpriv --reuid 1 --regid 1 --clear-groups "$@"; }
ip link set lo up
unshare --net sleep 300 &
OTHER=$!
until [ "$(readlink /proc/$OTHER/ns/net)" != "$(readlink /proc/$$/ns/net)" ]; do sleep 0.05; done
elsewhere() { nsenter --target $OTHER --net "$@"; }
ip link add lan0 type veth peer name lan1 netns $OTHER
ip addr add 192.168.77.10/24 dev lan0
ip link set lan0 up
elsewhere ip addr add 192.168.77.30/24 dev lan1
elsewhere ip link set lan1 up
ip link add docker0 type bridge
ip addr add 172.17.0.1/16 dev docker0
`;

/** Why there are no namespaces to test with here; undefined when there are. */
function noNamespaces(): string | undefined {
	if (skip !== undefined) return skip;
	if (noPython !== undefined) return noPython;
	const run = spawnSync("unshare", [...AS_ROOT_OF_ITS_OWN, `${PRELUDE} second id -u`], {
		encoding: "utf8",
		cwd: "/",
	});
	return run.status === 0 && run.stdout.trim() === "1"
		? undefined
		: `unshare can't make a network with a second user: ${(run.stderr || String(run.error)).trim()}`;
}

const skipNamespaces = noNamespaces();

/**
 * `createIssue` as the board's page sends it, on `count` connections opened at once: `python3 -c CALLS <port> <count>
 * <close|wait> <from> <to> <title>`. `close` closes each once its request is sent; `wait` prints each answer's status.
 * The spaces after the JSON are more than the service reads at once, so it judges the request with the close unread.
 */
const CALLS = `
import json, socket, sys
port, count, how, source, to, title = int(sys.argv[1]), int(sys.argv[2]), *sys.argv[3:7]
open_ = [socket.create_connection((to, port), source_address=(source, 0)) for _ in range(count)]
for s in open_:
    body = json.dumps({"scope": {"cwd": "/", "project": "ATL"}, "title": title}).encode() + b" " * 100000
    host = "%s:%d" % (to, port)
    s.sendall(("POST /v1/createIssue HTTP/1.1\\r\\nHost: %s\\r\\nOrigin: http://%s\\r\\nContent-Type: application/json\\r\\nContent-Length: %d\\r\\n\\r\\n" % (host, host, len(body))).encode() + body)
    if how == "close": s.close()
if how == "wait":
    for s in open_:
        s.settimeout(20)
        print(title, "from", source, s.recv(4096).split(b" ")[1].decode())
`;

/** Runs `script` in the namespaces with a project ATL of `m`'s, and returns what it printed and the issues' titles. */
function inNamespaces(m: Machine, script: string): { printed: string[]; issues: string[] } {
	const atlas = join(m.home, "atlas");
	mkdirSync(atlas);
	const made = shipfr(["project", "add", "--init", "--key", "ATL", "--name", "Atlas"], atlas, m);
	expect(made.code, made.stderr).toBe(0);
	const run = spawnSync("unshare", [...AS_ROOT_OF_ITS_OWN, `${PRELUDE}\n${script}`], {
		cwd: m.home,
		encoding: "utf8",
		env: childEnv({
			PATH: process.env.PATH,
			HOME: m.home,
			SHIPFR_HOME: m.data,
			NODE: process.execPath,
			BIN: bin,
			CALLS,
		}),
	});
	expect(run.stderr).toBe("");
	expect(run.status, run.stdout).toBe(0);
	const issues = join(atlas, ".shipfr", "issues");
	return {
		printed: run.stdout.trim().split("\n"),
		issues: readdirSync(issues).map(
			(file) => /^title: "?(.*?)"?$/m.exec(readFileSync(join(issues, file), "utf8"))?.[1] ?? file,
		),
	};
}

describe.skipIf(skipNamespaces !== undefined)(
	skipped("a second user of a machine of the test's own (ADR 0033)", skipNamespaces),
	() => {
		it(
			"can't write to root's project by closing its connections at once; root's own calls work",
			spawns,
			() => {
				// The kernel gives a closed caller's socket to UID 0, which is root's. The service is stopped (SIGSTOP) while
				// each round sends and closes, so it always finds them closed.
				const { printed, issues } = inNamespaces(
					machine(),
					`
"$NODE" "$BIN" service start --port $PORT --json > started.json
PID=$(python3 -I -c 'import json; print(json.load(open("started.json"))["data"]["status"]["pid"])')
for round in 1 2 3 4; do
	kill -STOP $PID
	second python3 -I -c "$CALLS" $PORT 50 close 127.0.0.1 127.0.0.1 second
	kill -CONT $PID
	python3 -I -c "$CALLS" $PORT 1 wait 127.0.0.1 127.0.0.1 root
done
second python3 -I -c "$CALLS" $PORT 1 wait 127.0.0.1 127.0.0.1 second
"$NODE" "$BIN" service stop > /dev/null
`,
				);
				expect(printed).toStrictEqual([
					...Array<string>(4).fill("root from 127.0.0.1 200"),
					"second from 127.0.0.1 403",
				]);
				expect(issues).toStrictEqual(Array<string>(4).fill("root"));
			},
		);

		// docker0 is as Docker leaves its bridge with no container running: Node's list of interfaces leaves it out.
		const ADDRESSES = ["127.0.0.1", "192.168.77.10", "172.17.0.1"];
		const everyAddress = (to: string): string => `
for from in ${ADDRESSES.join(" ")}; do
	second python3 -I -c "$CALLS" $PORT 1 wait $from ${to} second
	python3 -I -c "$CALLS" $PORT 1 wait $from ${to} owner
done
`;
		const ownerOnly = ADDRESSES.flatMap((from) => [
			`second from ${from} 403`,
			`owner from ${from} 200`,
		]);

		it(
			"is refused from every address of this machine, an interface's that is down too; the owner is served",
			spawns,
			() => {
				const { printed, issues } = inNamespaces(
					machine(),
					`
"$NODE" "$BIN" service start --port $PORT > /dev/null
${everyAddress("127.0.0.1")}
"$NODE" "$BIN" service stop > /dev/null
`,
				);
				expect(printed).toStrictEqual(ownerOnly);
				expect(issues).toStrictEqual(["owner", "owner", "owner"]);
			},
		);

		it(
			"is refused the same with the network setting on; the owner and another computer are served",
			spawns,
			() => {
				// Once more where a program may bind any address, so that a bind doesn't tell this machine's from another's.
				const calls = `
${everyAddress("192.168.77.10")}
elsewhere python3 -I -c "$CALLS" $PORT 1 wait 192.168.77.30 192.168.77.10 computer
`;
				const { printed, issues } = inNamespaces(
					machine(),
					`
"$NODE" "$BIN" service set --network --port $PORT > /dev/null
"$NODE" "$BIN" service start > /dev/null
${calls}
echo 1 > /proc/sys/net/ipv4/ip_nonlocal_bind
${calls}
"$NODE" "$BIN" service stop > /dev/null
`,
				);
				const served = [...ownerOnly, "computer from 192.168.77.30 200"];
				expect(printed).toStrictEqual([...served, ...served]);
				expect(issues.sort()).toStrictEqual([
					"computer",
					"computer",
					...Array<string>(6).fill("owner"),
				]);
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
