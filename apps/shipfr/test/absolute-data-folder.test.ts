import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Envelope, FailureEnvelope, ServerInfo } from "@shipfr/contracts";
import { resolveDataFolder } from "@shipfr/store";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { machine, NO_GIT_MAINTENANCE } from "./harness.ts";
import { bin, type Machine, type Ran, shipfr, startService } from "./service-harness.ts";

// SHIP-653, SHIP-646: the data folder, with its claim tokens and the review key, never lands in the folder a command
// runs in. A SHIPFR_HOME that isn't an absolute path is refused, and an empty HOME counts as not set. Through the built
// binary, and never with the real account's home: account-home-preload.ts stands in for it.

const { platform } = process;
const PRELOAD = `--import ${new URL("./account-home-preload.ts", import.meta.url).href}`;

/** A project in a Git repository, and everything in the repository as paths from its root. */
function repository() {
	const m = machine();
	const root = m.project("atlas");
	mkdirSync(join(root, ".git"));
	const files = (): string[] => readdirSync(root, { recursive: true }).map(String).sort();
	return { m, root, files, before: files() };
}

/** Files as ShipFR leaves them in a data folder. */
function used(folder: string): string {
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "runtime.sqlite"), "", { mode: 0o600 });
	return folder;
}

/** The run's variables with an empty HOME, for an account whose home is `account`; empty for none. */
const homeless = (account: string) => ({
	HOME: "",
	USERPROFILE: "",
	LOCALAPPDATA: undefined,
	XDG_DATA_HOME: undefined,
	XDG_CACHE_HOME: undefined,
	SHIPFR_HOME: undefined,
	NODE_COMPILE_CACHE: undefined,
	NODE_OPTIONS: PRELOAD,
	SHIPFR_TEST_ACCOUNT_HOME: account,
});
const dataIn = (home: string): string => {
	const folder = resolveDataFolder({ env: {}, platform, home });
	if (!folder.ok) throw new Error(folder.error.message);
	return folder.value;
};

/** Git in the machine's temporary HOME, with no system configuration. */
function git(m: Machine, cwd: string, ...args: string[]): void {
	const settings = ["user.name=t", "user.email=t@example.invalid", "commit.gpgsign=false"];
	const run = spawnSync(
		"git",
		[...settings.flatMap((setting) => ["-c", setting]), ...NO_GIT_MAINTENANCE, ...args],
		{
			cwd,
			env: childEnv({ PATH: process.env.PATH, HOME: m.home, GIT_CONFIG_NOSYSTEM: "1" }),
			encoding: "utf8",
		},
	);
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
}

function refusal(run: Ran): FailureEnvelope["error"] {
	expect(run).toMatchObject({ code: 2, stderr: "" });
	const envelope = JSON.parse(run.stdout) as Envelope<unknown>;
	if (envelope.ok) throw new Error(run.stdout);
	return envelope.error;
}

describe("a SHIPFR_HOME that isn't an absolute path", () => {
	it.each(["~/shipfr-data", "data", "./data", "C:data"])(
		"is refused, and nothing is written: %s",
		(value) => {
			const { m, root, files, before } = repository();
			const env = { SHIPFR_HOME: value };
			for (const args of [
				["project", "add"],
				["issue", "claim", "ATL-42", "--actor", "agent-1"],
			]) {
				expect(refusal(shipfr([...args, "--json"], root, m, env))).toMatchObject({
					code: "invalid_input",
					message: `SHIPFR_HOME is "${value}", which is not an absolute path.`,
					details: { variable: "SHIPFR_HOME", value },
				});
			}
			expect(files()).toStrictEqual(before);
		},
	);

	it("is refused by every command that needs it, the service and the doctors too; help and the version work", () => {
		const { m, root, files, before } = repository();
		const run = (...args: string[]): Ran => shipfr(args, root, m, { SHIPFR_HOME: "data" });
		for (const args of [
			["workspace"],
			["service", "start"],
			["doctor"],
			["mcp", "doctor"],
			["project", "check"],
		]) {
			expect(run(...args)).toMatchObject({
				code: 2,
				stderr: expect.stringContaining('SHIPFR_HOME is "data", which is not an absolute path.'),
			});
		}
		// The service in the foreground, as systemd runs it: its line goes to its log.
		expect(run("service", "start", "--foreground")).toMatchObject({
			code: 2,
			stderr: expect.stringContaining('SHIPFR_HOME is "data"'),
		});
		expect(run("--version")).toMatchObject({ code: 0, stderr: "" });
		expect(run("issue", "--help")).toMatchObject({ code: 0, stderr: "" });
		expect(files()).toStrictEqual(before);
	});

	it("names the data that the value leads to here, and the repository it is in", () => {
		const { m, root } = repository();
		const folder = used(join(root, "data"));
		const { hint, details } = refusal(
			shipfr(["workspace", "--json"], root, m, { SHIPFR_HOME: "data" }),
		);
		expect(hint).toContain(`Files like ShipFR's own data are in ${folder}.`);
		expect(hint).toContain("then set SHIPFR_HOME to that path to go on with them");
		expect(hint).toContain(`in the Git repository ${root}: don't commit your own`);
		expect(details).toMatchObject({ data_folder: folder });
		// Written so, it goes on working.
		expect(shipfr(["workspace"], root, m, { SHIPFR_HOME: folder }).code).toBe(0);
	});

	it("says nothing of a repository around data in none, nor of a folder without ShipFR's data", () => {
		const m = machine();
		const folder = used(join(m.home, "data"));
		const env = { SHIPFR_HOME: "data" };
		const { hint } = refusal(shipfr(["workspace", "--json"], m.home, m, env));
		expect(hint).toContain(folder);
		expect(hint).not.toContain("Git repository");
		const other = m.folder("other");
		m.folder("other/data");
		expect(refusal(shipfr(["workspace", "--json"], other, m, env)).hint).not.toContain(
			"leads to a folder here",
		);
	});

	it.each(["data", "~", ""])(
		"never says that a folder a clone brought is the person's: SHIPFR_HOME=%s",
		(value) => {
			const m = machine();
			const theirs = m.folder("theirs");
			// Without a SHIPFR_HOME it is the folder an empty HOME led to.
			const own = value === "" ? relative(m.home, dataIn(m.home)) : value;
			mkdirSync(join(theirs, own), { recursive: true });
			writeFileSync(join(theirs, own, "review.key"), "a key that somebody else knows");
			writeFileSync(join(theirs, "README.md"), "theirs");
			git(m, theirs, "init", "-q");
			git(m, theirs, "add", "-A", "-f");
			git(m, theirs, "commit", "-q", "-m", "theirs");
			git(m, m.home, "clone", "-q", theirs, "clone");
			const root = join(m.home, "clone");
			const env = value === "" ? homeless(m.folder("account")) : { SHIPFR_HOME: value };
			const said = (): string => shipfr(["project", "list"], root, m, env).stderr;
			const key = join(root, own, "review.key");
			// As a clone makes a file, others can read it: ShipFR's own never is, so nothing leads there. Windows has no modes.
			chmodSync(key, 0o644);
			if (platform !== "win32") expect(said()).not.toContain(join(root, own));
			// A clone under umask 077 makes one like ShipFR's: whose it is can't be told, and the words say so.
			chmodSync(key, 0o600);
			expect(said()).toContain(join(root, own));
			expect(said()).toContain("Only if you ran ShipFR here like this before are they yours");
			expect(said()).toContain(
				"If they came with a repository or a download, or you can't tell, don't",
			);
		},
	);

	it("follows no link to look for that data", () => {
		const { m, root } = repository();
		const away = used(m.folder("away"));
		// A junction on Windows, which needs no right to make; the word means nothing elsewhere.
		symlinkSync(away, join(root, "data"), "junction");
		const { hint } = refusal(shipfr(["workspace", "--json"], root, m, { SHIPFR_HOME: "data" }));
		expect(hint).not.toContain("leads to a folder here");
	});

	it("gives a ~ written out, and prints a value's control characters escaped", () => {
		const m = machine();
		const tilde = refusal(shipfr(["workspace", "--json"], m.home, m, { SHIPFR_HOME: "~/my data" }));
		expect(tilde.hint).toContain(
			`ShipFR expands no ~: for the folder in your home, write ${join(m.home, "my data")}.`,
		);
		const odd = shipfr(["workspace"], m.home, m, { SHIPFR_HOME: "x\u001b[2J\nhint: rm" });
		expect(odd.code).toBe(2);
		expect(odd.stderr).not.toContain("\u001b");
		expect(odd.stderr.split("\n").filter((line) => line.startsWith("hint:"))).toHaveLength(1);
	});

	const clients: Client[] = [];
	afterEach(async () => {
		for (const client of clients.splice(0)) await client.close().catch(() => undefined);
	});

	it("starts an agent's session, in which every tool says why", async () => {
		const { m, root, files, before } = repository();
		const transport = new StdioClientTransport({
			command: process.execPath,
			args: [bin, "mcp", "start"],
			cwd: root,
			env: childEnv({
				PATH: process.env.PATH ?? "",
				HOME: m.home,
				SHIPFR_HOME: "~/shipfr-data",
				SHIPFR_AGENT: "reviewer",
			}),
			stderr: "pipe",
		});
		let log = "";
		transport.stderr?.on("data", (chunk: Buffer) => {
			log += chunk.toString("utf8");
		});
		const client = new Client({ name: "shipfr-test", version: "0" });
		clients.push(client);
		await client.connect(transport);
		const message = 'SHIPFR_HOME is "~/shipfr-data", which is not an absolute path.';

		const claim = await client.callTool({ name: "issue_claim", arguments: { ref: "ATL-42" } });
		expect(claim.isError).toBe(true);
		expect(claim.structuredContent).toMatchObject({
			ok: false,
			error: {
				code: "invalid_input",
				message,
				hint: expect.stringContaining(join(m.home, "shipfr-data")),
			},
		});
		const info = await client.callTool({ name: "server_info", arguments: {} });
		const { data } = info.structuredContent as unknown as { data: ServerInfo };
		expect(data.project_problem).toMatchObject({ code: "invalid_input", message });
		await client.close();
		// Once: a refused folder is no start to try again.
		expect(log.split(message)).toHaveLength(2);
		expect(log).not.toMatch(/\n\s+at /);
		expect(files()).toStrictEqual(before);
	});
});

describe("an empty HOME", () => {
	it("counts as not set: the data, the cache and the service are in the account's own home", async () => {
		const { m, root, files, before } = repository();
		const account = m.folder("account");
		const env = homeless(account);
		expect(shipfr(["project", "add"], root, m, env)).toMatchObject({ code: 0, stderr: "" });
		expect(files()).toStrictEqual(before);
		// One registry, whatever the folder.
		const listed = shipfr(["project", "list"], m.folder("other"), m, env);
		expect(listed.stdout).toContain("ATL  Atlas");
		expect(readdirSync(m.folder("other"))).toStrictEqual([]);

		const at: Machine = { home: m.home, data: dataIn(account) };
		await startService(at, env);
		expect(shipfr(["service", "status"], root, m, env).stdout).toContain("running");
		expect(shipfr(["service", "stop"], root, m, env).code).toBe(0);
		expect(files()).toStrictEqual(before);
	});

	it("is refused where the system knows no home either, and an absolute SHIPFR_HOME works there", () => {
		const { m, root, files, before } = repository();
		const env = homeless("");
		const refused = refusal(shipfr(["workspace", "--json"], root, m, env));
		expect(refused.message).toContain("the system knows no home folder for this account");
		expect(refused.hint).toContain("SHIPFR_HOME");
		const set = shipfr(["project", "add"], root, m, { ...env, SHIPFR_HOME: m.data });
		expect(set).toMatchObject({ code: 0, stderr: "" });
		expect(files()).toStrictEqual(before);
	});

	it("says where an earlier one left ShipFR's data, but not beside --json", () => {
		const { m, root } = repository();
		const env = homeless(m.folder("account"));
		const left = used(join(root, relative(m.home, dataIn(m.home))));
		const said = shipfr(["project", "add"], root, m, env);
		expect(said.code).toBe(0);
		expect(said.stderr).toMatch(/^warning: /);
		expect(said.stderr).toContain(left);
		expect(said.stderr).toContain(`in the Git repository ${root}`);
		expect(shipfr(["project", "list", "--json"], root, m, env)).toMatchObject({
			code: 0,
			stderr: "",
		});
	});

	it("isn't a relative one, which is refused", () => {
		const { m, root, files, before } = repository();
		const env = { ...homeless(m.home), HOME: "rel", USERPROFILE: "rel" };
		expect(refusal(shipfr(["project", "add", "--json"], root, m, env)).message).toMatch(
			/^(?:HOME|USERPROFILE) is "rel", which is not an absolute path\.$/,
		);
		expect(files()).toStrictEqual(before);
	});
});
