// `pnpm release:upgrade <the last release's tarball> [this one's]`: a real agent session of each release against the
// other's service (SHIP-421, ADR 0035), in throwaway homes. It needs a released tarball, so it isn't part of
// `pnpm check`; docs/releasing.md has it as a step.
//
// With `--record`, it writes instead what the last release's session sends its own service and is answered, to
// test/fixtures/sessions/<version>.json, which old-session.test.ts replays on every later build.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { windowsEnv } from "./installed.ts";
import { packedTarball } from "./offline-install.ts";

const app = join(import.meta.dirname, "..");
const args = process.argv.slice(2).filter((arg) => arg !== "--record");
const record = process.argv.includes("--record");
const [last, next] = args;
if (last === undefined) {
	process.stderr.write(
		"Usage: pnpm release:upgrade <the last release's .tgz> [this release's .tgz] [--record]\n",
	);
	process.exit(2);
}

const root = mkdtempSync(join(tmpdir(), "shipfr-upgrade-"));
const port = process.env.SHIPFR_SMOKE_PORT ?? "4390";
interface Envelope {
	readonly ok: boolean;
	readonly data?: Record<string, never>;
	readonly error?: { readonly code: string; readonly message: string };
	readonly meta?: { readonly warnings: readonly { readonly message: string }[] };
}

interface Release {
	readonly bin: string;
	readonly version: string;
}

/** A tarball unpacked: its `dist/bin.js` runs as it is, since the package bundles all it needs. */
function unpack(tarball: string, name: string): Release {
	const folder = join(root, name);
	mkdirSync(folder);
	const tar = spawnSync("tar", ["-xzf", resolve(tarball), "-C", folder], { encoding: "utf8" });
	if (tar.status !== 0) throw new Error(`can't unpack ${tarball}: ${tar.stderr}`);
	const { version } = JSON.parse(readFileSync(join(folder, "package", "package.json"), "utf8"));
	return { bin: join(folder, "package", "dist", "bin.js"), version };
}

/** A throwaway home with one project, ATL, and one release's service running in it. */
function machine(name: string, release: Release) {
	const home = join(root, name);
	const project = join(home, "atlas");
	mkdirSync(join(project, "docs"), { recursive: true });
	const env = {
		PATH: process.env.PATH ?? "",
		HOME: home,
		SHIPFR_HOME: join(home, "data"),
		SHIPFR_ACTOR: "agent-1",
		...windowsEnv(root, home),
	};
	const run = (by: Release, ...command: string[]): Envelope => {
		const ran = spawnSync(process.execPath, [by.bin, ...command, "--json"], {
			cwd: project,
			env,
			encoding: "utf8",
		});
		return JSON.parse(ran.stdout) as Envelope;
	};
	const service = (): { version: string; port: number; pid: number; api_version?: string } =>
		JSON.parse(readFileSync(join(home, "data", "service", "service.json"), "utf8"));
	must(run(release, "project", "add", "--init", "--key", "ATL", "--name", "Atlas"));
	must(run(release, "service", "start", "--port", port));
	return { home, project, env, run, service };
}

function must(envelope: Envelope): Envelope {
	if (!envelope.ok) throw new Error(JSON.stringify(envelope.error));
	return envelope;
}

type Call = (tool: string, input: object) => Promise<Envelope>;

/** The first half of an agent's session: it makes an issue, claims it and works on it. */
async function begin(call: Call): Promise<void> {
	must(await call("project_show", {}));
	must(await call("issue_create", { title: "One", body: "What it is." }));
	must(await call("issue_claim", { ref: "ATL-1" }));
	must(await call("issue_context", { ref: "ATL-1" }));
	must(await call("issue_comment", { ref: "ATL-1", body: "Started." }));
}

/** The second half, with the claim it holds: each call's answer, for the caller to judge. */
async function finish(call: Call): Promise<Envelope[]> {
	const shown = await call("issue_show", { ref: "ATL-1" });
	const issue = shown.data?.issue as { revision?: string } | undefined;
	const answers = [shown, await call("issue_renew", { ref: "ATL-1" })];
	const edit = { ref: "ATL-1", expected_revision: issue?.revision ?? "sha256:0", priority: "high" };
	answers.push(await call("issue_edit", edit));
	for (const [tool, input] of [
		["issue_list", {}],
		["issue_ready", {}],
		["search", { query: "One" }],
		["doc_mount", { path: "docs" }],
		["doc_create", { path: "docs/notes.md", body: "# Notes\n" }],
		["doc_list", {}],
		["execution_list", {}],
		["issue_release", { ref: "ATL-1" }],
	] as const) {
		answers.push(await call(tool, input));
	}
	return answers;
}

async function connect(
	release: Release,
	at: ReturnType<typeof machine>,
	recordTo?: string,
): Promise<{ call: Call; close: () => Promise<void> }> {
	const recorder = new URL("./record-fetch.ts", import.meta.url).href;
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [...(recordTo === undefined ? [] : ["--import", recorder]), release.bin, "mcp", "start"],
		cwd: at.project,
		env: { ...at.env, ...(recordTo === undefined ? {} : { SHIPFR_RECORD_FILE: recordTo }) },
		stderr: "ignore",
	});
	const client = new Client({ name: "shipfr-upgrade", version: "0" });
	await client.connect(transport);
	return {
		call: async (name, input) =>
			(await client.callTool({ name, arguments: { ...input } }))
				.structuredContent as unknown as Envelope,
		close: () => client.close(),
	};
}

let failures = 0;
function check(condition: boolean, what: string): void {
	process.stdout.write(`${condition ? "ok  " : "FAIL"} ${what}\n`);
	if (!condition) failures += 1;
}
const refused = (answers: readonly Envelope[]): Envelope[] => answers.filter(({ ok }) => !ok);

/** The last release's session, across its service's replacement by this release's. */
async function lastAcross(old: Release, now: Release): Promise<void> {
	const at = machine("across", old);
	try {
		const session = await connect(old, at);
		await begin(session.call);
		const { api_version: api } = at.service();
		const kept = must(at.run(now, "service", "start"));
		check(
			at.service().version === old.version && kept.meta?.warnings.length === 1,
			`shipfr ${now.version} leaves ${old.version}'s service while a claim is live: ${kept.meta?.warnings[0]?.message}`,
		);
		must(at.run(now, "service", "stop"));
		must(at.run(now, "service", "start", "--port", port));
		const failed = refused(await finish(session.call));
		if (api === undefined) {
			check(
				failed.length > 0 &&
					failed.every(({ error }) => error?.code === "service.version_mismatch"),
				`${old.version}'s session refuses another release's service, as releases before SHIP-421 do; its requests are replayed by old-session.test.ts`,
			);
		} else {
			const first = failed[0]?.error;
			check(
				failed.length === 0,
				`${old.version}'s session keeps working against ${now.version}'s service ${first === undefined ? "" : `(${first.code}: ${first.message})`}`,
			);
		}
		await session.close();
	} finally {
		at.run(now, "service", "stop");
	}
}

/** This release's session, on the last release's service. */
async function nextOnLast(old: Release, now: Release): Promise<void> {
	const at = machine("behind", old);
	try {
		const before = at.service();
		const listed = at.run(now, "issue", "list");
		check(listed.ok, `${now.version}'s CLI works through ${old.version}'s service`);
		const session = await connect(now, at);
		await begin(session.call);
		const failed = refused(await finish(session.call));
		check(
			failed.length === 0,
			`${now.version}'s session works, whichever service it meets ${JSON.stringify(failed[0]?.error ?? "")}`,
		);
		const after = at.service();
		if (before.api_version === undefined) {
			check(after.pid === before.pid, `it leaves ${old.version}'s service running`);
		} else {
			check(
				after.version === now.version && after.port === before.port,
				`it replaced ${old.version}'s service, on the same port`,
			);
		}
		await session.close();
	} finally {
		at.run(now, "service", "stop");
	}
}

/** Writes the last release's session as a fixture: no path, token or name of this machine in it. */
async function recordSession(old: Release): Promise<void> {
	const at = machine("record", old);
	const lines = join(root, "calls.jsonl");
	try {
		const session = await connect(old, at, lines);
		await begin(session.call);
		for (const envelope of await finish(session.call)) must(envelope);
		await session.close();
	} finally {
		at.run(old, "service", "stop");
	}
	const calls = readFileSync(lines, "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line) as { body: { holder?: { token?: string } } });
	let text = JSON.stringify({ version: old.version, calls }, null, "\t").replaceAll(
		at.home,
		"{home}",
	);
	for (const { body } of calls) {
		if (body.holder?.token !== undefined) text = text.replaceAll(body.holder.token, "a".repeat(43));
	}
	const file = join(app, "test", "fixtures", "sessions", `${old.version}.json`);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${text}\n`);
	process.stdout.write(`Wrote ${file} (${calls.length} calls).\n`);
}

try {
	const old = unpack(last, "last");
	if (record) await recordSession(old);
	else {
		const now = unpack(packedTarball(app, next), "next");
		await lastAcross(old, now);
		await nextOnLast(old, now);
	}
} finally {
	rmSync(root, { recursive: true, force: true });
}
process.exitCode = failures === 0 ? 0 : 1;
