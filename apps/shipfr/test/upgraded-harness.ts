import {
	chmodSync,
	constants,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope } from "@shipfr/contracts";
import type { ServiceRecord } from "@shipfr/store";
import { afterEach, expect } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { processesNow } from "../../../test/services.ts";
import { shipfrShim } from "../../../test/shipfr-shim.ts";
import { machine } from "./harness.ts";
import { alive, bin, ranAs, serviceFiles, shipfr, track, until } from "./service-harness.ts";

// What the tests of SHIP-685 share (`upgraded-away*.test.ts`). An upgrade can remove the Node, or ShipFR's own folder,
// that an open session runs from. Every version here is an entry file of its own that loads this build's binary, so its
// folder can go while the process runs on.

export type M = ReturnType<typeof machine>;

export const windows = process.platform === "win32";
export const notWindows = windows ? "Windows runs no script by its first line" : undefined;
export const onlyWindows = windows ? undefined : "only Windows keeps a running program's file";

const clients: Client[] = [];
const machines: M[] = [];
// Runs before harness.ts removes the machines, since that file is loaded first. Its own teardown knows a service by its
// entry in this checkout, and these have theirs in the machine's folder. A session that closes can start one more, to
// release its claim.
afterEach(async () => {
	for (const client of clients.splice(0)) await client.close().catch(() => undefined);
	const roots = machines.splice(0).map(({ root }) => root.toLowerCase());
	const left = (): number[] =>
		processesNow()
			.filter(({ command }) => command.includes(" service start --foreground"))
			.filter(({ command }) => roots.some((root) => command.toLowerCase().includes(root)))
			.map(({ pid }) => pid);
	for (const pid of left()) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// It exited just now.
		}
		await until(() => !alive(pid));
	}
	expect(left(), "services of the test's machines still running").toStrictEqual([]);
});

/** The file every version's entry adds its name to as it starts, with the command it was given. */
export const startsFile = (m: M): string => join(m.root, "starts");
/** Which versions started a service, in order. */
export const servicesOf = (m: M): string[] =>
	(existsSync(startsFile(m)) ? readFileSync(startsFile(m), "utf8") : "")
		.split("\n")
		.filter((line) => line.endsWith(" service start --foreground"))
		.map((line) => line.split(" ")[0] ?? "");

export const loads = (m: M, name: string): string =>
	`require("node:fs").appendFileSync(${JSON.stringify(startsFile(m))}, ${JSON.stringify(`${name} `)} + process.argv.slice(2).join(" ") + "\\n");
import(${JSON.stringify(pathToFileURL(bin).href)});
`;

/** A version of ShipFR in a folder of its own: its entry. `first` runs before it loads ShipFR. */
export function version(m: M, name: string, first = ""): string {
	const entry = join(m.root, name, "bin.cjs");
	mkdirSync(dirname(entry), { recursive: true });
	writeFileSync(entry, `${first}${loads(m, name)}`);
	return entry;
}

/** A folder with a `shipfr` that runs the version `name`, as an install leaves one on the PATH. */
export function install(
	m: M,
	name: string,
	folder = join(m.root, `${name}-bin`),
	first = "",
): string {
	mkdirSync(folder, { recursive: true });
	shipfrShim(folder, version(m, name, first));
	return folder;
}

/** A Node of its own, which can go while this one stays. */
export function ownNode(m: M): string {
	const folder = join(m.root, "node-a");
	mkdirSync(folder);
	const node = join(folder, windows ? "node.exe" : "node");
	copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
	chmodSync(node, 0o755);
	return node;
}

/** What a PATH holds besides the folders under test: the shell, and on Windows the Node a shim starts. */
const SYSTEM = windows ? [dirname(process.execPath)] : ["/usr/bin", "/bin"];

export function environment(m: M, folders: readonly string[]): Record<string, string> {
	return childEnv({
		PATH: [...folders, ...SYSTEM].join(delimiter),
		HOME: m.home,
		SHIPFR_HOME: m.data,
		NO_COLOR: "1",
	});
}

export async function session(
	m: M,
	cwd: string,
	{ node = process.execPath, entry, path }: { node?: string; entry: string; path: string[] },
): Promise<Client> {
	const client = new Client({ name: "shipfr-test", version: "0" });
	await client.connect(
		new StdioClientTransport({
			command: node,
			args: [entry, "mcp", "start", "--actor", "agent-1"],
			cwd,
			env: environment(m, path),
			stderr: "ignore",
		}),
	);
	clients.push(client);
	return client;
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
	const { structuredContent } = await client.callTool({ name, arguments: args });
	return structuredContent as unknown as Envelope<Record<string, unknown>>;
}

/** The running service, tracked so it is stopped after the test. */
export function running(m: M): ServiceRecord {
	const record = JSON.parse(readFileSync(serviceFiles(m).record, "utf8")) as ServiceRecord;
	track(record.pid, m);
	return record;
}

function stop(m: M): void {
	const run = shipfr(["service", "stop"], m.home, m);
	expect(run.code, ranAs(run)).toBe(0);
}

/** A machine with a registered project. */
export function prepared(): { m: M; project: string } {
	const m = machine();
	machines.push(m);
	const project = m.project("atlas");
	expect(shipfr(["project", "add"], project, m).code).toBe(0);
	return { m, project };
}

/** A session on ShipFR `old` whose first call has started the service, which is then stopped. */
export async function worked(
	m: M,
	project: string,
	options: { node?: string; path: string[] },
): Promise<{ client: Client; entry: string }> {
	const entry = version(m, "old");
	const client = await session(m, project, { ...options, entry });
	expect(await call(client, "project_show")).toMatchObject({ ok: true });
	running(m);
	const claimed = await call(client, "issue_claim", { ref: "ATL-42" });
	expect(claimed, JSON.stringify(claimed)).toMatchObject({ ok: true });
	stop(m);
	return { client, entry };
}

/** The session's claim is still the one it took: it renews it, and it is the first one of the issue. */
export async function keepsClaim(client: Client): Promise<void> {
	const renewed = await call(client, "issue_renew", { ref: "ATL-42" });
	expect(renewed, JSON.stringify(renewed)).toMatchObject({
		ok: true,
		data: { claim: { actor: "agent-1", epoch: 1 } },
	});
}

export const failed = (reason: Record<string, unknown>) => ({
	ok: false,
	error: { code: "service.start_failed", details: reason },
});

/** The start of an entry that removes its own folder, then loads ShipFR. */
export const leaving = 'require("node:fs").rmSync(__dirname, { recursive: true });\n';

/**
 * The start of an entry whose service says in its record that it is another version, with another API: what a client
 * judges a service by. The record is changed as it is written, so nobody reads the true one first.
 */
export const pretending = (change: { version: string; api_version: string }): string => `
const fs = require("node:fs/promises");
const { open } = fs;
fs.open = async (...args) => {
	const handle = await open(...args);
	const write = handle.writeFile.bind(handle);
	handle.writeFile = (data, ...rest) => {
		const text = Buffer.from(data).toString("utf8");
		if (!text.includes('"api_version"') || !text.includes('"token"')) return write(data, ...rest);
		return write(JSON.stringify({ ...JSON.parse(text), ...${JSON.stringify(change)} }), ...rest);
	};
	return handle;
};
require("node:module").syncBuiltinESMExports();
`;
